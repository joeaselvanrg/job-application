/**
 * Runs one queued job end to end:
 *
 *   open job page -> strict validation (redirects stop here, nothing clicked)
 *   -> identify Easy Apply / external / direct -> open the application
 *   -> for each form step: read fields, plan answers, fill known ones,
 *      ask you unknown required questions in the terminal (optionally saving
 *      the answer), press Next/Continue/Review
 *   -> final step: approval gate -> Submit only on explicit SUBMIT
 *   -> submitted only when the platform shows a confirmation.
 */

const path = require("path");

const { capture, formButtons, isReviewStage, formSignature, clickButton } = require("./form_detector");
const { buildSummary } = require("./approval_gate");
const { canStore, saveAnswer, ANSWERS_PATH } = require("./answer_store");
const { planApplication, optionLabels, cleanLabel } = require("../application_filler");
const { createPlatform, platformForJob } = require("../platforms");
const { CompanyCareersPlatform } = require("../platforms/company_careers");

const MAX_STEPS = 12;

async function selectOption(page, field, value) {
  if (field.type === "select") {
    const target = page.locator(`[data-runner-id="${field.selector}"]`);
    const optionValue = await target.evaluate((element, label) => {
      const option = [...element.options].find((item) => (item.label || item.textContent || "").trim() === label);
      return option ? option.value : null;
    }, value);
    if (optionValue == null) throw new Error(`Option "${value}" was not found in "${field.label}".`);
    await target.selectOption(optionValue);
    return;
  }
  const id = field.optionIds && field.optionIds[value];
  if (id == null) throw new Error(`Option "${value}" was not found in "${field.label}".`);
  const target = page.locator(`[data-runner-id="${id}"]`);
  try {
    await target.check({ timeout: 5000 });
  } catch (error) {
    await target.evaluate((element) => {
      const label = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
      (label || element.closest("label") || element).click();
    });
  }
}

async function fillText(page, field, value) {
  if (String(field.value || "") === String(value)) return;
  const target = page.locator(`[data-runner-id="${field.selector}"]`);
  await target.fill(String(value));
  const autocomplete = await target.evaluate((element) => element.getAttribute("role") === "combobox" || element.getAttribute("aria-autocomplete") === "list").catch(() => false);
  if (autocomplete) {
    await page.waitForTimeout(900);
    const option = page.getByRole("option", { name: String(value), exact: true }).first();
    if (await option.count()) await option.click();
  }
  await target.blur().catch(() => {});
}

async function applyActions(page, actions, log = () => {}) {
  for (const action of actions) {
    const field = action.field;
    if (action.action === "keep" || action.action === "skip") continue;
    if (action.action === "fill") await fillText(page, field, action.value);
    else if (action.action === "select") {
      if (String(field.value || "") !== String(action.value)) await selectOption(page, field, action.value);
    } else if (action.action === "check") {
      const target = page.locator(`[data-runner-id="${field.selector}"]`);
      try {
        await target.check({ timeout: 5000 });
      } catch (error) {
        await target.evaluate((element) => {
          const label = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
          (label || element.closest("label") || element).click();
        });
      }
    } else if (action.action === "upload") {
      await page.locator(`[data-runner-id="${field.selector}"]`).setInputFiles(action.value);
    } else {
      continue;
    }
    log(`  ${action.action} ${field.label} = ${action.action === "upload" ? path.basename(action.value) : action.value}`);
  }
}

async function waitForStepChange(page, previous, rootSelectors, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const snapshot = await capture(page, { rootSelectors }).catch(() => null);
    if (snapshot && formSignature(snapshot) !== previous) return snapshot;
  }
  return null;
}

const ASKABLE_TYPES = new Set(["text", "textarea", "email", "tel", "url", "number", "date", "search", "select", "radio"]);

function typedDecision(field, raw, options) {
  const text = String(raw || "").trim();
  if (field.type === "select" || field.type === "radio") {
    const chosen = (/^\d+$/.test(text) && options[Number(text) - 1]) || options.find((option) => option.trim().toLowerCase() === text.toLowerCase());
    if (!chosen) return { error: `"${text}" is not one of the listed options.` };
    return { action: "select", field, value: chosen, reason: "You chose this option in the terminal." };
  }
  if (field.type === "number" && !/^\d+(\.\d+)?$/.test(text)) return { error: `"${text}" is not a plain number.` };
  return { action: "fill", field, value: text, reason: "You typed this answer in the terminal." };
}

/**
 * Asks you each open question in the terminal. Consent boxes, passwords,
 * checkboxes and file fields are left for the browser.
 */
async function askForAnswers({ page, stops, interaction, candidate, job, answersPath, log }) {
  const askable = stops.filter((stop) => stop.field && !["consent", "password"].includes(stop.kind) && ASKABLE_TYPES.has(stop.field.type || "text"));
  const answered = [];
  for (const [position, stop] of askable.entries()) {
    const options = optionLabels(stop.field);
    let decision = null;
    for (let attempt = 0; attempt < 3 && !decision; attempt += 1) {
      const raw = await interaction.askAnswer({ job, field: stop.field, reason: stop.reason, options, index: position + 1, total: askable.length });
      if (!String(raw || "").trim()) break;
      const result = typedDecision(stop.field, raw, options);
      if (result.error) log(`  ${result.error} Try again.`);
      else decision = result;
    }
    if (!decision) continue;
    try {
      await applyActions(page, [decision], log);
    } catch (error) {
      log(`  Could not enter "${decision.value}" in ${stop.field.label}: ${error.message}`);
      continue;
    }
    answered.push(decision);
    const savable = stop.kind !== "resume_selection" && canStore(stop.field.label) && typeof interaction.askSave === "function";
    if (savable && (await interaction.askSave(stop.field.label))) {
      const saved = saveAnswer(stop.field.label, decision.value, answersPath || ANSWERS_PATH);
      if (saved.saved) {
        candidate.instructions.set(cleanLabel(stop.field.label), decision.value);
        log(`  saved "${saved.key}: ${saved.value}" to instructions.local.md`);
      }
    }
  }
  return answered;
}

function useTyped(entry, decision) {
  Object.assign(entry, { action: decision.action, value: decision.value, display: decision.value, verify: false, reason: decision.reason });
}

function mergeAnswers(existing, latest) {
  const merged = new Map(existing.map((answer) => [`${answer.label}|${answer.type}`, answer]));
  for (const answer of latest) merged.set(`${answer.label}|${answer.type}`, answer);
  return [...merged.values()];
}

function pageStopStatus(reason) {
  if (/password|login/i.test(reason)) return "login_required";
  if (/security check|captcha/i.test(reason)) return "captcha_detected";
  if (/job-search page/i.test(reason)) return "external_redirect_failed";
  return "application_form_not_found";
}

async function approvalStep({ adapter, page, job, answers, interaction, log, platform, finalButton, note, submit }) {
  const summary = buildSummary({ job, platform, page, answers, finalButton, note });
  const baseline = await adapter.confirmationCount(page).catch(() => 0);
  const decision = await interaction.approve(summary);
  const review = { ...summary, decision };
  log(`[approval] ${decision}`);
  if (decision === "submit") {
    const result = await submit();
    return { ...result, review };
  }
  if (decision === "manual") {
    const manual = await interaction.waitForManualSubmit(summary);
    if (manual !== "done") return { status: "skipped_by_user", reason: "You chose to handle it yourself and did not confirm a submission.", review };
    const confirmation = await adapter.waitForConfirmation(page, baseline, 5000);
    if (confirmation) return { status: "submitted", reason: `You submitted it yourself; ${adapter.label} shows "${confirmation}".`, review };
    return { status: "manual_submit_unconfirmed", reason: "You said you submitted it, but no confirmation message was visible, so it is not recorded as submitted.", review };
  }
  if (decision === "unavailable") {
    return { status: "approval_pending", reason: "Reached the final review, but there was no interactive terminal to approve it. Nothing was submitted.", review };
  }
  return { status: "skipped_by_user", reason: "You skipped this application at the final review. Nothing was submitted.", review };
}

const THANKS_PATH = /\/(thanks|thank[-_]?you|application[-_]submitted)\/?$/i;

function onThanksPage(page) {
  try {
    return THANKS_PATH.test(new URL(page.url()).pathname);
  } catch (error) {
    return false;
  }
}

/** Pauses for you. If you finish and submit the form in the browser meanwhile, that is reported as confirmed. */
async function pauseForUser({ adapter, page, interaction, details }) {
  const baseline = await adapter.confirmationCount(page).catch(() => 0);
  const wasThanks = onThanksPage(page);
  const decision = await interaction.resolveStop({ page, ...details });
  const confirmed = !page.isClosed() && ((await adapter.confirmationCount(page).catch(() => 0)) > baseline || (!wasThanks && onThanksPage(page)));
  return { decision, confirmed };
}

async function runForm({ adapter, page, job, candidate, interaction, log = () => {}, platform, rootSelectors = [], answersPath }) {
  let answers = [];
  let previous = "";
  const resolved = new Set();
  const typed = new Map();
  const submittedByUser = () => ({ status: "submitted", reason: `You submitted it yourself; the site shows its confirmation page (${page.url().split("?")[0]}).`, review: buildSummary({ job, platform, page, answers }) });
  for (let step = 1; step <= MAX_STEPS; step += 1) {
    const snapshot = await capture(page, { rootSelectors });
    const signature = formSignature(snapshot);
    if (previous && signature === previous) {
      const errors = (snapshot.errors || []).join("; ");
      const { decision, confirmed } = await pauseForUser({ adapter, page, interaction, details: { job, stop: { field: null, reason: `The form did not move to the next step. ${errors || "No error message was shown."}` } } });
      if (confirmed) return submittedByUser();
      if (decision !== "continue") {
        return { status: "application_stopped_validation", reason: `The form did not advance${errors ? `: ${errors}` : "."}`, review: buildSummary({ job, platform, page, answers }) };
      }
      previous = "";
      continue;
    }

    const plan = planApplication({ page: snapshot, candidate });
    log(`[step ${step}] ${snapshot.fields.length} field(s) on ${snapshot.url}`);
    if (plan.status === "stopped" && !plan.stop.field) {
      const buttons = formButtons(snapshot);
      const blocked = /password|login|security check|job-search/i.test(plan.stop.reason);
      const reviewOnly = !blocked && buttons.final && !snapshot.fields.filter((field) => field.type !== "hidden").length;
      if (!reviewOnly) {
        return { status: pageStopStatus(plan.stop.reason), reason: plan.stop.reason, review: buildSummary({ job, platform, page, answers }) };
      }
    }

    for (const answer of plan.answers) {
      if (typed.has(answer.label)) useTyped(answer, typed.get(answer.label));
      else if (answer.action === "stop" && resolved.has(answer.label)) {
        Object.assign(answer, { action: "keep", verify: true, value: answer.value || "(answered by you in the browser)", reason: "You answered this in the browser." });
      }
    }
    let stops = plan.stops.filter((decision) => !resolved.has(decision.field?.label) && !typed.has(decision.field?.label));
    answers = mergeAnswers(answers, plan.answers);
    await applyActions(page, plan.actions.filter((action) => !typed.has(action.field?.label)), log);

    if (stops.length && interaction.interactive && typeof interaction.askAnswer === "function") {
      const answered = await askForAnswers({ page, stops, interaction, candidate, job, answersPath, log });
      for (const decision of answered) {
        typed.set(decision.field.label, decision);
        const entry = answers.find((answer) => answer.label === decision.field.label);
        if (entry) useTyped(entry, decision);
      }
      stops = stops.filter((decision) => !typed.has(decision.field?.label));
      if (answered.length && !stops.length) {
        previous = "";
        continue;
      }
    }

    if (stops.length) {
      const first = stops[0];
      const { decision, confirmed } = await pauseForUser({ adapter, page, interaction, details: { job, stop: { field: first.field?.label, reason: first.reason }, stops } });
      if (confirmed) return submittedByUser();
      if (decision !== "continue") {
        const kind = first.kind === "resume_selection" ? "resume_selection_required" : first.kind === "consent" ? "consent_required" : "application_stopped_unknown_question";
        return { status: kind, reason: `${first.field?.label || "(page)"}: ${first.reason}`, review: buildSummary({ job, platform, page, answers }) };
      }
      stops.forEach((decision) => resolved.add(decision.field?.label));
      previous = "";
      continue;
    }

    const buttons = formButtons(snapshot);
    const atReview = isReviewStage(snapshot);
    if (buttons.final && (atReview || !buttons.advance)) {
      return approvalStep({
        adapter,
        page,
        job,
        answers,
        interaction,
        log,
        platform,
        finalButton: buttons.final,
        submit: () => adapter.submitApplication(page, buttons.final),
      });
    }
    if (buttons.advance) {
      log(`  click ${buttons.advance.aria || buttons.advance.text}`);
      previous = signature;
      await clickButton(page, buttons.advance);
      await waitForStepChange(page, previous, rootSelectors);
      continue;
    }
    return { status: "application_form_incomplete", reason: "No Next, Review, or Submit button was found on this step.", review: buildSummary({ job, platform, page, answers }) };
  }
  return { status: "application_stopped_validation", reason: `The form had more than ${MAX_STEPS} steps.`, review: buildSummary({ job, platform, page, answers }) };
}

/**
 * Career sites often put a sign-in or "create account" wall in front of the form
 * (Workday, Oracle HCM) or a security check. The run never types credentials and
 * never solves checks: with a person at the terminal it waits while they do it
 * in the open browser window, then carries on. Without one it stops.
 */
async function waitForUserToClear({ careers, target, job, classified, interaction, criteria, log }) {
  const blocked = (result) => result === "login_required" || result === "captcha_detected";
  if (!blocked(classified.result)) return classified;
  if (!interaction.interactive) return classified;
  const timeoutMs = criteria.userWaitMs ?? 10 * 60 * 1000;
  const pollMs = criteria.userPollMs ?? 3000;
  const what = classified.result === "login_required" ? "Sign in or create your account yourself" : "Complete the security check yourself";
  log(`[external] ${what} in the open browser window (the run never types credentials). Waiting up to ${Math.round(timeoutMs / 60000) || "a few"} minute(s)...`);
  const deadline = Date.now() + timeoutMs;
  let current = classified;
  while (Date.now() < deadline) {
    await target.waitForTimeout(pollMs).catch(() => {});
    current = await careers.classifyPage(target, job).catch(() => current);
    if (!blocked(current.result)) {
      log(`[external] Continuing: ${current.result}.`);
      await target.waitForTimeout(800).catch(() => {});
      return careers.classifyPage(target, job).catch(() => current);
    }
  }
  return { ...current, reason: `${current.reason} Timed out waiting for you.` };
}

/**
 * Single-page career sites (Ripplehire, Darwinbox, ...) change the URL hash when you press Apply and draw the form a moment later.
 * Reading the page straight away still sees the job description, so keep looking until the form (or a login wall) shows up.
 */
async function settleAfterApply({ careers, target, job, classified, criteria = {}, log }) {
  const deadline = Date.now() + (criteria.formWaitMs ?? 10000);
  let current = classified;
  while (current.result === "job_page_found" && Date.now() < deadline) {
    await target.waitForTimeout(700).catch(() => {});
    const next = await careers.classifyPage(target, job).catch(() => null);
    if (!next) break;
    current = next;
  }
  if (current !== classified) log(`[external] ${current.result} — ${current.reason} (${current.finalUrl})`);
  return current;
}

async function runExternal({ context, page, job, candidate, criteria = {}, interaction, log }) {
  const careers = new CompanyCareersPlatform({ page, context, criteria, log });
  let target = page;
  let classified = await careers.classifyPage(target, job);
  log(`[external] ${classified.result} — ${classified.reason} (${classified.finalUrl})`);
  if (classified.result === "external_redirect_failed") {
    // A careers LISTING: open the one entry whose title is this job's title. Anything else stays untouched.
    const found = await careers.openListedJob(target, job);
    log(`[external] listing — ${found.reason}`);
    if (found.status !== "opened") return { status: "external_redirect_failed", reason: found.reason, finalUrl: classified.finalUrl };
    classified = await careers.classifyPage(target, job);
    log(`[external] ${classified.result} — ${classified.reason} (${classified.finalUrl})`);
  }
  classified = await waitForUserToClear({ careers, target, job, classified, interaction, criteria, log });
  // Up to three rounds: job page -> Apply -> (sign-in wall -> back on the job page) -> Apply -> form.
  for (let round = 0; round < 3 && classified.result === "job_page_found"; round += 1) {
    const opened = await careers.openApplication(job, classified.header, target);
    if (opened.status !== "form_opened") {
      // The earlier click may already have switched this single-page site to its form.
      const now = await settleAfterApply({ careers, target, job, classified: await careers.classifyPage(target, job), criteria, log });
      if (now.result !== "application_form_found") return { status: opened.status, reason: opened.reason, finalUrl: target.url() };
      classified = now;
      break;
    }
    target = opened.page;
    classified = await careers.classifyPage(target, job);
    log(`[external] ${classified.result} — ${classified.reason} (${classified.finalUrl})`);
    classified = await settleAfterApply({ careers, target, job, classified, criteria, log });
    classified = await waitForUserToClear({ careers, target, job, classified, interaction, criteria, log });
  }
  if (classified.result !== "application_form_found") return { status: classified.result, reason: classified.reason, finalUrl: classified.finalUrl };
  careers.page = target;
  const result = await runForm({ adapter: careers, page: target, job, candidate, interaction, log, platform: "company_careers", answersPath: criteria.answersPath });
  return { ...result, finalUrl: target.url() };
}

async function processJob({ context, page, job, candidate, criteria = {}, interaction, resumeFrom = null, log = console.log }) {
  const platform = platformForJob(job);
  candidate.jobContext = { location: job.location || "", company: job.company || "", title: job.jobTitle || job.title || "" };
  const adapter = createPlatform(platform, { page, context, criteria, log });
  const done = (outcome, applicationType) => ({
    result: outcome.status,
    reason: outcome.reason,
    finalUrl: outcome.finalUrl || page.url(),
    applicationType: applicationType || outcome.applicationType || "",
    review: outcome.review,
  });

  if (resumeFrom && !resumeFrom.isClosed()) {
    // Continue where you left off (after signing in or finishing a step): the page is already open, so nothing is reopened.
    log(`[resume] Continuing on ${resumeFrom.url().split("?")[0]}`);
    return done(await runExternal({ context, page: resumeFrom, job, candidate, criteria, interaction, log }), "external");
  }

  if (platform === "company_careers") {
    await adapter.openJob(job);
    return done(await runExternal({ context, page, job, candidate, criteria, interaction, log }), "external");
  }

  await adapter.openJob(job);
  const validation = await adapter.validateJobPage(job);
  log(`[${validation.status}] ${validation.reason}`);
  if (!validation.ok) return done({ status: validation.status, reason: validation.reason, finalUrl: validation.finalUrl });

  const method = adapter.identifyApplicationMethod(validation.header);
  log(`[method] ${method}`);
  if (method === "none") return done({ status: "no_apply_method", reason: "No apply control was found on the verified job page." });
  if (criteria.easyApplyOnly && method !== "easy_apply") return done({ status: "skipped_not_easy_apply", reason: "instructions.md says Easy Apply only." }, method);
  if (method === "external" && criteria.includeExternal === false) return done({ status: "skipped_external", reason: "External applications are turned off in instructions.md." }, method);

  const opened = await adapter.openApplication(job, validation.header);
  log(`[open] ${opened.status} — ${opened.reason}`);
  if (opened.status === "direct_apply") {
    const outcome = await approvalStep({
      adapter,
      page,
      job,
      answers: [],
      interaction,
      log,
      platform,
      finalButton: opened.button,
      note: opened.reason,
      submit: () => adapter.clickDirectApply(page, opened.button, { candidate, log, interaction, job, answersPath: criteria.answersPath }),
    });
    return done(outcome, opened.applicationType);
  }
  if (opened.status === "form_opened") {
    const outcome = await runForm({ adapter, page: opened.page, job, candidate, interaction, log, platform, rootSelectors: adapter.applyRootSelectors, answersPath: criteria.answersPath });
    return done({ ...outcome, finalUrl: opened.page.url() }, opened.applicationType);
  }
  if (opened.status === "external_opened") {
    return done(await runExternal({ context, page: opened.page, job, candidate, criteria, interaction, log }), "external");
  }
  return done({ status: opened.status, reason: opened.reason }, method);
}

module.exports = { processJob, runForm, runExternal, applyActions, mergeAnswers, approvalStep, typedDecision };
