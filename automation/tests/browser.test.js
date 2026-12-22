/**
 * Offline browser tests: real Chromium, fake pages (tests/fixtures.js), no
 * network. No real application is ever submitted; the "submit" cases click a
 * button on a local fixture page only to prove that "submitted" is recorded
 * only when a confirmation appears.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { test, assert, equal, finish } = require("./harness");
const { installRoutes } = require("./fixtures");
const { LinkedInPlatform } = require("../platforms/linkedin");
const { NaukriPlatform } = require("../platforms/naukri");
const { IndeedPlatform } = require("../platforms/indeed");
const { processJob } = require("../application/application_engine");
const { loadCandidate, SELF_CHECK_INSTRUCTIONS } = require("../application_filler");
const { recordOutcome, loadProcessedKeys } = require("../application/application_logger");

const criteria = { confirmationTimeoutMs: 1500, searchDelayMs: 0, includeExternal: true, easyApplyOnly: false };
const candidate = loadCandidate({ instructionsText: SELF_CHECK_INSTRUCTIONS });
let browser;
let context;
let page;
let traffic;
const allTraffic = [];

function scripted(answers = {}) {
  const calls = [];
  return {
    calls,
    interactive: true,
    async approve(summary) {
      calls.push({ type: "approve", summary });
      return answers.approve || "skip";
    },
    async resolveStop(details) {
      calls.push({ type: "stop", details });
      return answers.stop || "stop";
    },
    async waitForManualSubmit() {
      return answers.manual || "skip";
    },
    ...(answers.ask
      ? {
          async askAnswer(question) {
            calls.push({ type: "ask", question });
            return answers.ask(question) || "";
          },
          async askSave(label) {
            calls.push({ type: "save", label });
            return Boolean(answers.save);
          },
        }
      : {}),
  };
}

async function freshPage() {
  if (context) await context.close();
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  traffic = await installRoutes(context);
  allTraffic.push(traffic);
  page = await context.newPage();
}

function job(id, extra = {}) {
  return { platform: "linkedin", jobId: id, url: `https://www.linkedin.com/jobs/view/${id}/`, company: "Example Corp", jobTitle: "Java Developer", ...extra };
}

async function run(jobData, answers) {
  const interaction = scripted(answers);
  const outcome = await processJob({ context, page, job: jobData, candidate, criteria, interaction, log: () => {} });
  return { outcome, interaction };
}

function posts() {
  return traffic.requests.filter((line) => !line.startsWith("GET "));
}

test("LinkedIn search reads the 2026 componentkey cards (title, company, location, Easy Apply, exact vs related)", async () => {
  await freshPage();
  const adapter = new LinkedInPlatform({ page, context, criteria, log: () => {} });
  const result = await adapter.searchJobs({ keywords: "Java Developer", location: "Kochi, Kerala, India", locationLabel: "Kochi", datePosted: "week", maxPages: 1 });
  equal(result.status, "ok");
  equal(result.jobs.length, 3, "cards");
  const first = result.jobs[0];
  equal(first.jobId, "4100000001");
  equal(first.url, "https://www.linkedin.com/jobs/view/4100000001/");
  equal(first.jobTitle, "Java Developer");
  equal(first.company, "Example Corp");
  equal(first.location, "Kochi (On-site)");
  assert(first.easyApply && first.exactMatch, "first card flags");
  assert(!result.jobs[1].exactMatch, "related results are marked");
  equal(result.notes.length, 0, "location matched, no retry");
});

test("LinkedIn job page without h1 is verified from title, company link, and top card", async () => {
  await freshPage();
  const adapter = new LinkedInPlatform({ page, context, criteria, log: () => {} });
  const { validation, details } = await adapter.extractJobDetails(job("4100000001"));
  equal(validation.status, "job_page_verified", validation.reason);
  equal(details.company, "Example Corp");
  equal(details.location, "Kochi, Kerala, India");
  equal(details.externalApplyUrl, "https://boards.greenhouse.io/example/jobs/7001?gh_src=li");
  assert(/1-2 years/.test(details.description), "description read from About the job");
  equal(adapter.identifyApplicationMethod(validation.header), "external");
});

test("redirect to /mynetwork/grow/ is job_url_redirected, nothing is clicked, and it is retryable", async () => {
  await freshPage();
  const { outcome, interaction } = await run(job("4100000002"));
  equal(outcome.result, "job_url_redirected");
  assert(outcome.finalUrl.includes("/mynetwork/grow/"), outcome.finalUrl);
  assert(/Nothing was clicked/.test(outcome.reason), outcome.reason);
  equal(await page.evaluate(() => window.__clicked === true), false, "no click on the redirected page");
  equal(interaction.calls.length, 0, "no approval or questions");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-agent-browser-"));
  const options = { csvPath: path.join(dir, "applications.csv"), historyPath: path.join(dir, "history.json"), logPath: null };
  await recordOutcome(job("4100000002"), outcome, options);
  assert((await loadProcessedKeys({ applicationsPath: options.csvPath, historyPath: options.historyPath })).has(job("4100000002")), "recorded");
  assert(!(await loadProcessedKeys({ applicationsPath: options.csvPath, historyPath: options.historyPath, retry: true })).has(job("4100000002")), "retry re-queues");
});

test("redirect to a different job ID is not accepted as the queued job", async () => {
  await freshPage();
  const { outcome } = await run(job("4100000003"));
  equal(outcome.result, "job_url_redirected");
  assert(/4100000099/.test(outcome.reason), outcome.reason);
});

test("title or company mismatch on a real job page stops (job_identity_mismatch)", async () => {
  await freshPage();
  const { outcome } = await run(job("4100000001", { company: "Different Company" }));
  equal(outcome.result, "job_identity_mismatch");
});

test("security check and closed job stop before any click", async () => {
  await freshPage();
  equal((await run(job("4100000006"))).outcome.result, "captcha_detected");
  equal((await run(job("4100000007"))).outcome.result, "job_expired");
});

test("external Greenhouse page: known fields filled, resume uploaded, unknown notice period stops, no submit", async () => {
  await freshPage();
  const { outcome, interaction } = await run(job("4100000001"));
  equal(outcome.result, "application_stopped_unknown_question", outcome.reason);
  assert(/notice period/i.test(outcome.reason), outcome.reason);
  const form = context.pages().find((item) => item.url().includes("/7001/apply"));
  assert(form, "application form opened in a new tab");
  equal(await form.inputValue("#first_name"), "Joea");
  equal(await form.inputValue("#last_name"), "Selvan");
  equal(await form.inputValue("#email"), candidate.answers.email);
  equal(await form.evaluate(() => document.querySelector("#resume").files[0]?.name), "resume.pdf");
  equal(await form.inputValue("#np"), "", "notice period left for the user");
  assert(interaction.calls.every((call) => call.type !== "approve"), "never reached approval");
  equal(posts().length, 0, "no form was posted");
});

test("unknown question is asked in the terminal, filled, saved for next time, and still stops at approval", async () => {
  await freshPage();
  const answersPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "answers-")), "instructions.md");
  fs.writeFileSync(answersPath, "# Rules\n");
  const ownCandidate = { ...candidate, instructions: new Map(candidate.instructions) };
  const interaction = scripted({ ask: ({ field }) => (/notice period/i.test(field.label) ? "30 days" : ""), save: true, approve: "skip" });
  const outcome = await processJob({ context, page, job: job("4100000001"), candidate: ownCandidate, criteria: { ...criteria, answersPath }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const form = context.pages().find((item) => item.url().includes("/7001/apply"));
  equal(await form.inputValue("#np"), "30 days");
  const asked = interaction.calls.filter((call) => call.type === "ask");
  equal(asked.length, 1, "asked once");
  const approval = interaction.calls.find((call) => call.type === "approve").summary;
  assert(approval.entered.some((answer) => /notice period/i.test(answer.label) && answer.display === "30 days"), "typed answer listed at approval");
  assert(/^What is your notice period\?: 30 days$/m.test(fs.readFileSync(answersPath, "utf8")), fs.readFileSync(answersPath, "utf8"));
  equal(posts().length, 0, "no form was posted");
  const again = loadCandidate({ instructionsPath: answersPath });
  const { decideField } = require("../application_filler");
  equal(decideField({ label: "What is your notice period? *", type: "text", required: true }, again).value, "30 days", "saved answer is used next time");
});

test("external form with every answer known reaches the approval gate; SKIP submits nothing", async () => {
  await freshPage();
  const { outcome, interaction } = await run(job("4100000004"), { approve: "skip" });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const approval = interaction.calls.find((call) => call.type === "approve").summary;
  equal(approval.company, "Example Corp");
  equal(approval.finalButton, "Submit Application");
  assert(approval.resume.includes("resume.pdf"), approval.resume);
  assert(approval.entered.some((answer) => answer.label.startsWith("Email")), "answers listed");
  equal(posts().length, 0, "no form was posted");
});

test("external link to a careers search page is external_redirect_failed and no job is picked", async () => {
  await freshPage();
  const { outcome } = await run(job("4100000005", { jobTitle: "Java Backend Engineer" }));
  equal(outcome.result, "external_redirect_failed", outcome.reason);
  assert(outcome.finalUrl.includes("careers.example.com/careers/search"), outcome.finalUrl);
});

test("multi-step Easy Apply: fills contact, picks the exact saved resume, skips optional, stops at approval", async () => {
  await freshPage();
  const { outcome, interaction } = await run(job("4400000001", { company: "Sample Systems" }), { approve: "skip" });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  equal(await page.evaluate(() => window.__submitted === true), false, "Submit was not clicked");
  equal((await page.evaluate(() => window.__clicks)).join(","), "next:0,next:1,next:2");
  const summary = interaction.calls.find((call) => call.type === "approve").summary;
  equal(summary.finalButton, "Submit application");
  assert(/saved resume selected: joeaselvan_resume\.pdf/.test(summary.resume), summary.resume);
  assert(summary.entered.some((answer) => answer.label === "Last name" && answer.display === "Selvan"), "last name");
  assert(summary.entered.some((answer) => answer.label === "Mobile phone number" && answer.display === candidate.answers.phone.replace(/^\+91[-\s]?/, "")), "phone");
  assert(summary.skipped.some((answer) => /hear about us/.test(answer.label)), "optional question skipped");
});

test("Easy Apply with two saved resumes of the same name stops (resume_selection_required)", async () => {
  await freshPage();
  const { outcome } = await run(job("4400000002", { company: "Sample Systems" }));
  equal(outcome.result, "resume_selection_required", outcome.reason);
  equal(await page.evaluate(() => window.__submitted === true), false);
});

test("approved Submit is recorded as submitted only when the fixture shows a confirmation", async () => {
  await freshPage();
  const confirmed = await run(job("4400000001", { company: "Sample Systems" }), { approve: "submit" });
  equal(confirmed.outcome.result, "submitted", confirmed.outcome.reason);
  await freshPage();
  const silent = await run(job("4400000003", { company: "Sample Systems" }), { approve: "submit" });
  equal(silent.outcome.result, "submission_unconfirmed", silent.outcome.reason);
});

test("no interactive approval means approval_pending and no click", async () => {
  await freshPage();
  const { outcome } = await run(job("4400000001", { company: "Sample Systems" }), { approve: "unavailable" });
  equal(outcome.result, "approval_pending");
  equal(await page.evaluate(() => window.__submitted === true), false);
});

test("Naukri: search and job page are read; direct Apply needs approval and is not clicked on SKIP", async () => {
  await freshPage();
  const adapter = new NaukriPlatform({ page, context, criteria, log: () => {} });
  const search = await adapter.searchJobs({ keywords: "Java Developer", location: "Kochi, Kerala, India", locationLabel: "Kochi", datePosted: "week", experienceYears: 1, maxPages: 1 });
  equal(search.jobs.length, 1);
  const found = search.jobs[0];
  equal(found.company, "Sample Systems");
  equal(found.experienceRequirement, "1-3 Yrs");
  const { outcome, interaction } = await run({ ...found, jobId: undefined });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  assert(/submits the application immediately/.test(interaction.calls[0].summary.note), "approval note explains the direct apply");
  equal(await page.evaluate(() => window.__naukriApplied === true), false, "Naukri Apply was not clicked");
});

function naukriChatJob(id) {
  return { platform: "naukri", url: `https://www.naukri.com/job-listings-java-developer-chat-systems-kochi-1-to-3-years-${id}`, company: "Chat Systems", jobTitle: "Java Developer" };
}

test("Naukri screening chat: stored answers are typed or picked, and submitted only when Naukri shows Applied", async () => {
  await freshPage();
  const chatCandidate = loadCandidate({ instructionsText: `${SELF_CHECK_INSTRUCTIONS}Notice period: 30 days\n` });
  const interaction = scripted({ approve: "submit" });
  const outcome = await processJob({ context, page, job: naukriChatJob("181225900004"), candidate: chatCandidate, criteria, interaction, log: () => {} });
  equal(outcome.result, "submitted", outcome.reason);
  const answers = await page.evaluate(() => window.__chatAnswers);
  equal(answers.length, 2);
  equal(answers[0], chatCandidate.answers.location, "location from profile.json");
  equal(answers[1], "30 days", "notice period from the saved answer");
});

test("Naukri screening chat: a question with no stored answer stops that job and nothing is submitted", async () => {
  await freshPage();
  const outcome = await processJob({ context, page, job: naukriChatJob("181225900005"), candidate, criteria, interaction: scripted({ approve: "submit" }), log: () => {} });
  equal(outcome.result, "application_stopped_unknown_question", outcome.reason);
  assert(/Backend Development/.test(outcome.reason), outcome.reason);
  equal(await page.evaluate(() => window.__chatSubmitted), false, "chat not completed");
  equal(await page.evaluate(() => window.__chatAnswers.length), 0, "nothing typed");
});

test("batch approval submits only complete forms and stops the run only on security checks", async () => {
  const { createBatchInteraction } = require("../application/approval_gate");
  const { queueDecision } = require("../playwright_runner");
  const output = { write() {} };
  const batch = createBatchInteraction({ output });
  equal(await batch.approve({ unanswered: [], entered: [], prefilled: [], skipped: [] }), "submit");
  equal(await batch.approve({ unanswered: [{ label: "Notice", reason: "x" }], entered: [], prefilled: [], skipped: [] }), "skip");
  equal(await batch.resolveStop({ stop: { field: "Visa", reason: "x" } }), "stop");
  const state = {};
  equal(queueDecision("application_stopped_unknown_question", state, {}, { batch: true }).stop, false);
  equal(queueDecision("captcha_detected", state, {}, { batch: true }).stop, true);
  equal(queueDecision("job_url_redirected", state, { maxConsecutiveRedirects: 2 }, { batch: true }).stop, false);
  equal(queueDecision("job_url_redirected", state, { maxConsecutiveRedirects: 2 }, { batch: true }).stop, true, "two redirects in a row stop the run");
});

test("Indeed: search card and job page are read and Indeed Apply is detected", async () => {
  await freshPage();
  const adapter = new IndeedPlatform({ page, context, criteria, log: () => {} });
  const search = await adapter.searchJobs({ keywords: "Java Developer", location: "Kochi, Kerala, India", locationLabel: "Kochi", datePosted: "week", maxPages: 1 });
  equal(search.jobs.length, 1);
  equal(search.jobs[0].url, "https://in.indeed.com/viewjob?jk=abcdef0123456789");
  assert(search.jobs[0].easyApply, "Easily apply flag");
  const { validation } = await adapter.extractJobDetails(search.jobs[0]);
  equal(validation.status, "job_page_verified", validation.reason);
  equal(adapter.identifyApplicationMethod(validation.header), "easy_apply");
});

test("Indeed Cloudflare verification page stops discovery as a security check", async () => {
  await freshPage();
  const adapter = new IndeedPlatform({ page, context, criteria, log: () => {} });
  const search = await adapter.searchJobs({ keywords: "Java Developer", location: "Chennai", locationLabel: "Chennai", datePosted: "week", maxPages: 1 });
  equal(search.status, "captcha_detected", search.reason);
  equal(search.jobs.length, 0);
});

function naukriJob(id) {
  return { platform: "naukri", jobId: id, url: `https://www.naukri.com/job-listings-java-developer-acme-kochi-1-to-3-years-${id}`, company: "Acme", jobTitle: "Java Developer" };
}

test("company site (Workday-style): late Apply button, Apply Manually, waits while YOU sign in, then fills and stops at approval", async () => {
  await freshPage();
  const interaction = scripted({ approve: "skip" });
  const logs = [];
  const running = processJob({ context, page, job: naukriJob("181225900010"), candidate, criteria: { ...criteria, applyControlWaitMs: 8000, userWaitMs: 30000, userPollMs: 300 }, interaction, log: (line) => logs.push(line) });
  // Play the human: sign in by hand once the sign-in wall appears. The runner must not type credentials.
  const signedIn = (async () => {
    for (let i = 0; i < 60; i += 1) {
      const wd = context.pages().find((item) => item.url().includes("/apply/signin"));
      if (wd && (await wd.locator("#signin").count().catch(() => 0))) {
        await wd.waitForTimeout(4500);
        assert((await wd.inputValue("#p")) === "", "runner never types a password");
        assert((await wd.inputValue("#e")) === "", "runner never types into the sign-in email box");
        await wd.click("#signin");
        return true;
      }
      await page.waitForTimeout(300);
    }
    return false;
  })();
  const outcome = await running;
  assert(await signedIn, "sign-in wall appeared");
  equal(outcome.result, "skipped_by_user", outcome.reason);
  assert(logs.some((line) => /sign in|log in/i.test(line) && /yourself|waiting/i.test(line)), "told the user to sign in themselves: " + logs.join(" // "));
  const wd = context.pages().find((item) => item.url().includes("myworkdayjobs.com"));
  equal(await wd.inputValue("#first_name"), "Joea");
  equal(await wd.evaluate(() => document.querySelector("#resume").files[0]?.name), "resume.pdf");
  equal(await wd.evaluate(() => Boolean(window.__manual)), false, "page was replaced after manual navigation");
  assert(interaction.calls.some((call) => call.type === "approve"), "reached approval");
  equal(posts().length, 0, "no form was posted");
});

test("company site: without an interactive terminal a sign-in wall is login_required and nothing is typed", async () => {
  await freshPage();
  const interaction = { ...scripted(), interactive: false };
  const outcome = await processJob({ context, page, job: naukriJob("181225900010"), candidate, criteria: { ...criteria, applyControlWaitMs: 8000, userWaitMs: 20000, userPollMs: 300 }, interaction, log: () => {} });
  equal(outcome.result, "login_required", outcome.reason);
  const wd = context.pages().find((item) => item.url().includes("/apply/signin"));
  equal(await wd.inputValue("#p"), "");
});

test("single-page career site (Ripplehire-style): the form drawn a moment after Apply is waited for, then filled", async () => {
  await freshPage();
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, job: naukriJob("181225900012"), candidate, criteria: { ...criteria, applyControlWaitMs: 3000, formWaitMs: 8000 }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const form = context.pages().find((item) => item.url().includes("late.example.com"));
  equal(await form.inputValue("#fn"), "Joea");
  equal(await form.inputValue("#ln"), "Selvan");
  assert(interaction.calls.some((call) => call.type === "approve"), "reached approval");
});

test("Workday-style full-page 'Start Your Application': Apply Manually is chosen, never Autofill or Use My Last Application", async () => {
  await freshPage();
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, job: naukriJob("181225900013"), candidate, criteria: { ...criteria, applyControlWaitMs: 3000, formWaitMs: 5000 }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const form = context.pages().find((item) => item.url().includes("/start/apply"));
  equal(await form.evaluate(() => window.__mode), "manual");
  equal(await form.inputValue("#fn"), "Joea");
});

test("RETRY continues on the page you are already on, without reopening the job", async () => {
  await freshPage();
  await page.goto("https://late.example.com/start/apply");
  await page.click("#manual");
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, resumeFrom: page, job: naukriJob("181225900013"), candidate, criteria: { ...criteria, formWaitMs: 3000 }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  equal(await page.inputValue("#fn"), "Joea");
  assert(!traffic.requests.some((line) => /naukri\.com/.test(line)), "the Naukri job page was not reopened");
});

test("a page the run does not understand is saved to logs for later, without credentials or form values", async () => {
  const { saveSnapshot } = require("../application/page_snapshot");
  await freshPage();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  await page.goto("https://winspire.example.com/careers");
  const file = await saveSnapshot({ context, page, dir, job: { company: "Winspire Tech", jobTitle: "Java Developer - Junior", url: "https://x/1" }, outcome: { result: "unrelated_page", reason: "test" } });
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  equal(saved.url, "https://winspire.example.com/careers");
  assert(saved.headings.includes("Open positions"), "headings recorded");
  assert(saved.buttons.length > 0, "buttons recorded");
  equal(saved.result, "unrelated_page");
});

test("company site: a page that never shows an Apply control is no_apply_method after the wait", async () => {
  await freshPage();
  const outcome = await processJob({ context, page, job: naukriJob("181225900011"), candidate, criteria: { ...criteria, applyControlWaitMs: 1500 }, interaction: scripted(), log: () => {} });
  equal(outcome.result, "no_apply_method", outcome.reason);
});

test("Naukri chat: Yes/No radios outside the footer are read; with no stored answer the terminal is asked, the pick is clicked, and it can be saved", async () => {
  await freshPage();
  const answersPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "answers-")), "instructions.local.md");
  fs.writeFileSync(answersPath, "# Saved\n");
  const ownCandidate = { ...candidate, instructions: new Map(candidate.instructions) };
  const interaction = scripted({ approve: "submit", ask: ({ field }) => (/employment bond/i.test(field.label) ? "No" : ""), save: true });
  const outcome = await processJob({ context, page, job: naukriChatJob("181225900006"), candidate: ownCandidate, criteria: { ...criteria, answersPath }, interaction, log: () => {} });
  equal(outcome.result, "submitted", outcome.reason);
  equal((await page.evaluate(() => window.__chatAnswers))[0], "No");
  const asked = interaction.calls.filter((call) => call.type === "ask");
  equal(asked.length, 1);
  assert(asked[0].question.options.join("|") === "Yes|No", "options were visible to the asker: " + asked[0].question.options.join("|"));
  assert(/employment bond[^\n]*: No/i.test(fs.readFileSync(answersPath, "utf8")), "answer saved for next time");
});

test("Naukri chat: a question nobody answers stops as an unknown question (not 'application_started') and sends nothing", async () => {
  await freshPage();
  const outcome = await processJob({ context, page, job: naukriChatJob("181225900006"), candidate, criteria, interaction: scripted({ approve: "submit" }), log: () => {} });
  equal(outcome.result, "application_stopped_unknown_question", outcome.reason);
  assert(/employment bond/i.test(outcome.reason), outcome.reason);
  equal(await page.evaluate(() => window.__chatSubmitted), false);
});

function winspireJob(id) {
  return { platform: "naukri", jobId: id, url: `https://www.naukri.com/job-listings-java-developer-junior-winspire-tech-bengaluru-0-to-5-years-${id}`, company: "Winspire Tech", jobTitle: "Java Developer - Junior" };
}

test("company careers LISTING: the one entry matching the job title is opened and applied to; other jobs are never touched", async () => {
  await freshPage();
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, job: winspireJob("151226500922"), candidate, criteria: { ...criteria, applyControlWaitMs: 3000 }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const form = context.pages().find((item) => item.url().includes("/java-developer-junior/apply"));
  assert(form, "application form opened");
  equal(await form.inputValue("#first_name"), "Joea");
  assert(!traffic.requests.some((line) => /python-developer|data-analyst/.test(line)), "no other job was opened");
  equal(posts().length, 0);
});

test("company careers LISTING: two entries with the same title are ambiguous, so nothing is opened", async () => {
  await freshPage();
  const outcome = await processJob({ context, page, job: winspireJob("151226500923"), candidate, criteria, interaction: scripted(), log: () => {} });
  equal(outcome.result, "external_redirect_failed", outcome.reason);
  assert(/more than one|ambiguous/i.test(outcome.reason), outcome.reason);
  assert(!traffic.requests.some((line) => /java-developer-junior(-2)?$/.test(line)), "no entry opened");
});

function inforJob() {
  return { platform: "company_careers", url: "https://careers.infor.com/en/postings/d080f4ee-68b9-4f1a-a1dc-93bc04d7ca62", company: "Infor", jobTitle: "Software Engineer, Associate ( Support , Troubleshooting )", location: "Hyderabad, India" };
}

const INFOR_ANSWERS = ["Age 18 or older: yes", "Relatives at employer: no", "Signed non-compete: no", "Work authorization: yes", "Consent to process personal data: yes", "Address line 1: 12 Test Street", "Postcode: 695001", "Location: Trivandrum, Kerala, India"].join("\n");

test("Infor-style employer form: personal details, address, country, résumé, five Yes/No declarations and the data-processing consent are filled; stops at approval", async () => {
  await freshPage();
  const inforCandidate = loadCandidate({ instructionsText: `${SELF_CHECK_INSTRUCTIONS}${INFOR_ANSWERS}\n` });
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, job: inforJob(), candidate: inforCandidate, criteria: { ...criteria, applyControlWaitMs: 3000 }, interaction, log: () => {} });
  equal(outcome.result, "skipped_by_user", outcome.reason);
  const form = context.pages().find((item) => item.url().endsWith("/apply"));
  equal(await form.inputValue("#fn"), "Joea");
  equal(await form.inputValue("#ln"), "Selvan");
  equal(await form.inputValue("#em"), inforCandidate.answers.email);
  equal(await form.inputValue("#co"), "India");
  equal(await form.inputValue("#a1"), "12 Test Street");
  equal(await form.inputValue("#a2"), "", "optional address line left blank");
  equal(await form.inputValue("#fa"), "", "address look-up helper untouched");
  equal(await form.inputValue("#tw"), "Trivandrum");
  equal(await form.inputValue("#pc"), "695001");
  equal(await form.evaluate(() => document.querySelector("#cv").files[0]?.name), "resume.pdf");
  const picked = await form.evaluate(() => ["q1", "q2", "q3", "q4", "q5"].map((name) => document.querySelector(`input[name=${name}]:checked`)?.value));
  equal(picked.join(","), "Yes,Yes,No,No,No");
  equal(await form.evaluate(() => document.querySelector("input[name=consent]").checked), true);
  const approval = interaction.calls.find((call) => call.type === "approve").summary;
  assert(approval.entered.some((answer) => /Allow us to process/i.test(answer.label)), "consent is listed for your review at approval");
  equal(posts().length, 0, "nothing was posted");
});

test("Infor-style form without stored declarations or consent opt-in: nothing is guessed or ticked", async () => {
  await freshPage();
  const bare = loadCandidate({ instructionsText: `${SELF_CHECK_INSTRUCTIONS}Location: Trivandrum, Kerala, India\n` });
  const interaction = scripted({ approve: "skip" });
  const outcome = await processJob({ context, page, job: inforJob(), candidate: bare, criteria: { ...criteria, applyControlWaitMs: 3000 }, interaction, log: () => {} });
  assert(/unknown_question|consent_required/.test(outcome.result), outcome.result + " " + outcome.reason);
  const form = context.pages().find((item) => item.url().endsWith("/apply"));
  equal(await form.evaluate(() => document.querySelector("input[name=consent]").checked), false, "consent not ticked");
  equal(await form.evaluate(() => document.querySelector("input[name=q1]:checked")), null, "18+ question not guessed");
  assert(interaction.calls.every((call) => call.type !== "approve"), "never reached approval");
});

test("Naukri redirect to its result page after Apply is submitted; a refusal code is not", async () => {
  const redirectJob = (id) => ({ platform: "naukri", jobId: id, url: `https://www.naukri.com/job-listings-java-developer-redirect-systems-kochi-1-to-3-years-${id}`, company: "Redirect Systems", jobTitle: "Java Developer" });
  await freshPage();
  const accepted = await run(redirectJob("181225900020"), { approve: "submit" });
  equal(accepted.outcome.result, "submitted", accepted.outcome.reason);
  await freshPage();
  const refused = await run(redirectJob("181225900021"), { approve: "submit" });
  equal(refused.outcome.result, "submission_unconfirmed", refused.outcome.reason);
});

test("Naukri redirect to its result page after the screening chat is submitted", async () => {
  await freshPage();
  const chatCandidate = loadCandidate({ instructionsText: `${SELF_CHECK_INSTRUCTIONS}Notice period: 30 days\n` });
  const outcome = await processJob({ context, page, job: naukriChatJob("181225900007"), candidate: chatCandidate, criteria, interaction: scripted({ approve: "submit" }), log: () => {} });
  equal(outcome.result, "submitted", outcome.reason);
});

test("a form you finish yourself while the run is paused is submitted once the site shows its thanks page", async () => {
  await freshPage();
  const bare = loadCandidate({ instructionsText: `${SELF_CHECK_INSTRUCTIONS}Location: Trivandrum, Kerala, India\n` });
  const interaction = scripted();
  interaction.resolveStop = async ({ page: form }) => {
    await form.goto(`${inforJob().url}/applications/thanks?token=x`);
    return "stop";
  };
  const outcome = await processJob({ context, page, job: inforJob(), candidate: bare, criteria: { ...criteria, applyControlWaitMs: 3000 }, interaction, log: () => {} });
  equal(outcome.result, "submitted", outcome.reason);
});

test("tests never reached the real network", async () => {
  const real = allTraffic.flatMap((item) => item.unmatched).filter((line) => !/favicon\.ico/.test(line));
  equal(real.join(" | "), "", "unserved requests");
});

finish("Browser tests", {
  async before() {
    const { chromium } = require("playwright");
    browser = await chromium.launch({ headless: true });
  },
  async after() {
    if (browser) await browser.close();
  },
});
