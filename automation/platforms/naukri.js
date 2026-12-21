/**
 * Naukri adapter. Search and job pages are public, so discovery does not
 * wait for a login. Naukri's own "Apply" button submits immediately (there is
 * no form to review first), so it is reported as opensSubmission and the
 * engine asks for approval before clicking it. "Apply on company site" is
 * handled as an external application.
 *
 * Selectors use partial class names because Naukri hashes its CSS classes.
 * They have not been verified on a live run yet.
 */

const { BasePlatform } = require("./base_platform");
const { jobIdFromUrl } = require("../lib/job_identity");

const JOB_AGE = { day: "1", week: "7", month: "30" };
const RESULTS_PER_PAGE = 20;

function slug(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * After a successful Apply, Naukri redirects to /myapply/saveApply with a
 * per-job result: multiApplyResp={"<jobId>":200}. True only for this job's ID
 * with code 200; any other page, job, or code is not a confirmation.
 */
function naukriApplyAccepted(url, jobId) {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)naukri\.com$/i.test(parsed.hostname) || !/^\/myapply\/saveApply\/?$/i.test(parsed.pathname)) return false;
    const response = JSON.parse(parsed.searchParams.get("multiApplyResp") || "{}");
    return Boolean(jobId && response) && Number(response[jobId]) === 200;
  } catch (error) {
    return false;
  }
}

function readNaukriCards() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const pick = (root, selectors) => {
    for (const selector of selectors) {
      const element = root.querySelector(selector);
      if (element && textOf(element)) return element;
    }
    return null;
  };
  const tuples = [...document.querySelectorAll(".srp-jobtuple-wrapper, article.jobTuple, .cust-job-tuple, [class*='jobTuple']")];
  const seen = new Set();
  const cards = [];
  for (const tuple of tuples) {
    const anchor = tuple.querySelector("a.title, a[class*='title'][href*='job-listings'], a[href*='job-listings-']");
    if (!anchor || seen.has(anchor.href)) continue;
    seen.add(anchor.href);
    cards.push({
      url: anchor.href,
      jobId: tuple.getAttribute("data-job-id") || "",
      title: textOf(anchor) || anchor.getAttribute("title") || "",
      company: textOf(pick(tuple, ["a.comp-name", ".comp-name", "a.subTitle", "[class*='comp-name']"])),
      location: textOf(pick(tuple, [".locWdth", ".loc-wrap", ".loc", "[class*='location']"])),
      experience: textOf(pick(tuple, [".expwdth", ".exp-wrap", ".exp", "[class*='exp']"])),
      snippet: textOf(pick(tuple, [".job-desc", ".job-description", "[class*='job-desc']"])),
      postedText: textOf(pick(tuple, [".job-post-day", "[class*='post-day']"])),
    });
  }
  const body = String(document.body ? document.body.innerText : "");
  return { cards, noResults: /no results found|we could not find any jobs|0 jobs/i.test(body) && !cards.length };
}

function readNaukriHeader() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const first = (selectors) => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && textOf(element)) return element;
    }
    return null;
  };
  const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  const title = textOf(first(["h1[class*='jd-header-title']", ".jd-header-title", "header h1", "main h1", "h1"]));
  const companyElement = first(["[class*='jd-header-comp-name'] a", "[class*='jd-header-comp-name']", ".jd-header-comp-name a"]);
  const company = textOf(companyElement).replace(/\s*\d+(\.\d+)?\s*\d*\s*reviews?.*$/i, "").trim();
  const location = textOf(first(["[class*='jhc__location']", ".location", "[class*='location']"]));
  const experience = textOf(first(["[class*='jhc__exp']", ".exp", "[class*='exp']"]));
  const description = textOf(first(["[class*='dang-inner-html']", ".job-desc", "section[class*='job-desc']", "[class*='JDC']"]));
  document.querySelectorAll("[data-runner-apply]").forEach((element) => element.removeAttribute("data-runner-apply"));
  const buttons = [...document.querySelectorAll("button, a")].filter(visible).map((element) => ({ element, text: textOf(element), id: element.id || "" }));
  const external = buttons.find((item) => item.id === "company-site-button" || /^apply on company site$/i.test(item.text));
  const direct = buttons.find((item) => item.id === "apply-button" || /^apply$/i.test(item.text));
  const applied = visible(document.querySelector("#already-applied")) || buttons.some((item) => /^applied$/i.test(item.text));
  const signInToApply = buttons.some((item) => item.id === "continue-with-google-button" || /^(login|register) to apply$/i.test(item.text));
  if (external) external.element.setAttribute("data-runner-apply", "external");
  if (direct) direct.element.setAttribute("data-runner-apply", "direct");
  const body = String(document.body ? document.body.innerText : "").slice(0, 5000);
  return {
    title,
    company,
    location,
    experience,
    description: description.slice(0, 12000),
    easyApply: false,
    directApply: Boolean(direct),
    signInToApply: !direct && !external && signInToApply,
    applyLabel: external ? external.text : direct ? direct.text : "",
    externalApplyUrl: external && external.element.href && !/naukri\.com/i.test(external.element.href) ? external.element.href : "",
    closed: /no longer (available|accepting)|job has expired|this job is closed/i.test(body),
    applied,
  };
}

/** Reads Naukri's screening chat: latest bot question and the answer controls. */
function readNaukriChat() {
  const shown = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const applied = shown(document.querySelector("#already-applied"));
  const drawer = document.querySelector(".chatbot_DrawerContentWrapper");
  if (!drawer || !shown(drawer)) return { open: false, applied };
  const items = [...drawer.querySelectorAll("ul.list > li")];
  const loading = items.some((item) => item.classList.contains("loader"));
  const bots = items.filter((item) => item.classList.contains("botItem") && !item.classList.contains("loader")).map(textOf).filter(Boolean);
  document.querySelectorAll("[data-runner-chat]").forEach((element) => element.removeAttribute("data-runner-chat"));
  const options = [];
  const seen = new Set();
  const add = (target, label) => {
    const text = String(label || "").replace(/\s+/g, " ").trim();
    if (!text || seen.has(text) || !shown(target)) return;
    seen.add(text);
    target.setAttribute("data-runner-chat", String(options.length));
    options.push(text);
  };
  const lastItem = items.filter((item) => !item.classList.contains("loader")).pop();
  // Single/multi-select answers are rendered in blocks next to (not inside) the footer and message list.
  const answerBlocks = [...drawer.querySelectorAll(".singleselect-radiobutton, [class*='multiselect' i], [class*='checkbox-container' i]")];
  const scopes = [drawer.querySelector(".footerWrapper"), ...answerBlocks, lastItem].filter(Boolean);
  let multiple = false;
  for (const scope of scopes) {
    for (const input of scope.querySelectorAll("input[type='radio'], input[type='checkbox']")) {
      if (input.type === "checkbox") multiple = true;
      const label = (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)) || input.closest("label") || input.parentElement;
      add(label && shown(label) ? label : input, textOf(label) || input.value);
    }
    for (const chip of scope.querySelectorAll("[class*='chip' i]:not(.chipMsg), [class*='Chip']:not(.chipMsg)")) {
      if (chip.querySelector("[class*='chip' i]")) continue;
      const text = textOf(chip);
      if (text && text.length <= 80) add(chip, text);
    }
  }
  const input = drawer.querySelector(".textArea[contenteditable='true']") || document.querySelector(".chatbot_Drawer .textArea[contenteditable='true']");
  const send = document.querySelector(".chatbot_Drawer [id^='sendMsg_']") || document.querySelector(".chatbot_Drawer .send");
  return {
    open: true,
    applied,
    loading,
    bots,
    question: bots[bots.length - 1] || "",
    options,
    multiple,
    hasText: shown(input),
    sendDisabled: !send || /disabled/.test(send.className),
  };
}

async function saveChatbotSnapshot(page) {
  const fs = require("fs");
  const path = require("path");
  const dir = path.resolve(__dirname, "..", "..", "logs");
  fs.mkdirSync(dir, { recursive: true });
  const html = await page.content().catch(() => "");
  if (html) fs.writeFileSync(path.join(dir, "naukri-chatbot.html"), html);
}

class NaukriPlatform extends BasePlatform {
  constructor(options = {}) {
    super(options);
    this.name = "naukri";
    this.label = "Naukri";
    this.homeUrl = "https://www.naukri.com/mnjuser/homepage";
    this.discoveryRequiresLogin = false;
    this.loginUrlPattern = /naukri\.com\/(nlogin|login|registration)/i;
  }

  async isLoggedIn() {
    const url = this.page.url();
    if (this.isLoginUrl(url)) return false;
    return this.page.evaluate(() => Boolean(document.querySelector("a[href*='/mnjuser/profile'], .nI-gNb-drawer__icon, [class*='view-profile']"))).catch(() => false);
  }

  searchUrl(query, pageIndex = 0) {
    const role = slug(query.keywords);
    const city = query.remote ? "" : slug(String(query.locationLabel || query.location).split(",")[0]);
    const pathName = city ? `${role}-jobs-in-${city}` : `${role}-jobs`;
    const params = new URLSearchParams({ k: query.keywords });
    if (city) params.set("l", String(query.locationLabel || query.location).split(",")[0]);
    if (query.remote) params.set("wfhType", "2");
    if (query.experienceYears != null) params.set("experience", String(Math.floor(query.experienceYears)));
    if (JOB_AGE[query.datePosted]) params.set("jobAge", JOB_AGE[query.datePosted]);
    return `https://www.naukri.com/${pathName}${pageIndex > 0 ? `-${pageIndex + 1}` : ""}?${params.toString()}`;
  }

  async searchJobs(query) {
    const jobs = [];
    for (let pageIndex = 0; pageIndex < (query.maxPages || 1); pageIndex += 1) {
      await this.goto(this.searchUrl(query, pageIndex));
      await this.page.waitForSelector(".srp-jobtuple-wrapper, article.jobTuple, a[href*='job-listings-']", { timeout: 15000 }).catch(() => {});
      const gate = await this.securityGate();
      if (gate) return { status: gate.status, reason: gate.reason, jobs };
      const { cards, noResults } = await this.page.evaluate(readNaukriCards);
      for (const card of cards) {
        jobs.push({
          platform: "naukri",
          jobId: card.jobId || undefined,
          url: card.url,
          jobTitle: card.title,
          company: card.company,
          location: card.location,
          experienceRequirement: card.experience,
          snippet: card.snippet,
          postedText: card.postedText,
          searchQuery: { keywords: query.keywords, location: query.locationLabel },
        });
      }
      if (noResults || cards.length < RESULTS_PER_PAGE) break;
      await this.pause(this.criteria.searchDelayMs || 2500);
    }
    return { status: "ok", reason: "", jobs };
  }

  unrelatedPageReason(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      return "the final URL could not be read";
    }
    if (!/(^|\.)naukri\.com$/i.test(parsed.hostname)) return `the browser left Naukri for ${parsed.hostname}`;
    if (/job-listings-/.test(parsed.pathname)) return null;
    if (/^\/mnjuser/.test(parsed.pathname)) return "the Naukri home page, not the job";
    if (/-jobs(-in-|$|-\d+$)/.test(parsed.pathname)) return "a Naukri search page, not the queued job";
    return `${parsed.pathname} is not a Naukri job page`;
  }

  async readHeader() {
    return this.page.evaluate(readNaukriHeader);
  }

  headerReady(header) {
    return Boolean(header.directApply || header.applyLabel || header.applied || header.closed || header.signInToApply);
  }

  detailsFromHeader(header) {
    return { ...super.detailsFromHeader(header), experienceRequirement: header.experience || "" };
  }

  identifyApplicationMethod(header) {
    if (!header) return "none";
    if (header.externalApplyUrl || /company site/i.test(header.applyLabel || "")) return "external";
    if (header.directApply) return "direct";
    return "none";
  }

  async openApplication(job, header) {
    const method = this.identifyApplicationMethod(header);
    await this.page.evaluate(readNaukriHeader);
    if (method === "direct") {
      return {
        status: "direct_apply",
        applicationType: "naukri_apply",
        opensSubmission: true,
        page: this.page,
        button: { selector: "[data-runner-apply='direct']", text: header.applyLabel || "Apply" },
        reason: "Naukri's Apply button submits the application immediately using your Naukri profile.",
      };
    }
    if (method !== "external") return { status: "no_apply_method", reason: "No Apply button was found on the Naukri job page." };
    const control = this.page.locator("[data-runner-apply='external']").first();
    const popup = this.context.waitForEvent("page", { timeout: 12000 }).catch(() => null);
    const startUrl = this.page.url();
    await control.click();
    const page = await popup;
    if (page) {
      await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
      return { status: "external_opened", applicationType: "external", page, url: page.url(), reason: "Naukri opened the company site in a new tab." };
    }
    if (this.page.url() !== startUrl) return { status: "external_opened", applicationType: "external", page: this.page, url: this.page.url(), reason: "Naukri navigated to the company site." };
    return { status: "application_not_opened", reason: "Clicked \"Apply on company site\" but no page opened." };
  }

  async waitForChat(page, previousCount, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    let chat = null;
    while (Date.now() < deadline) {
      chat = await page.evaluate(readNaukriChat).catch(() => null);
      if (chat && (!chat.open || chat.applied)) return chat;
      if (chat && !chat.loading && chat.bots.length > Math.max(previousCount, 1)) {
        await page.waitForTimeout(600);
        return (await page.evaluate(readNaukriChat).catch(() => null)) || chat;
      }
      await page.waitForTimeout(500);
    }
    return chat;
  }

  /**
   * Answers the screening chat with the same rules as forms: only answers
   * from profile.json and instructions.md; any other question stops.
   */
  async answerChatbot(page, candidate, log = () => {}, extras = {}) {
    const { decideField, optionLabels, cleanLabel } = require("../application_filler");
    const { typedDecision } = require("../application/application_engine");
    const { canStore, saveAnswer, ANSWERS_PATH } = require("../application/answer_store");
    const { interaction, job, answersPath } = extras;
    const answered = [];
    let count = 0;
    for (let turn = 0; turn < 20; turn += 1) {
      const chat = await this.waitForChat(page, count);
      if (!chat) return { status: "stuck", reason: "The screening chat could not be read.", answered };
      if (!chat.open || chat.applied) return { status: "finished", answered };
      if (chat.bots.length <= count) return { status: "stuck", reason: `The chat did not move on after answering "${answered[answered.length - 1]?.question || ""}".`, answered };
      count = chat.bots.length;
      const question = chat.question;
      if (/thank you|successfully applied|application (has been )?(sent|submitted)/i.test(question) && !chat.hasText && !chat.options.length) {
        return { status: "finished", answered };
      }
      if (!chat.options.length && !chat.hasText) return { status: "stuck", reason: `No way to answer "${question}" was found in the chat.`, answered };
      const field = { label: question, type: chat.options.length ? "radio" : "text", options: chat.options, required: true };
      let decision = chat.multiple ? { action: "stop", reason: "It asks for several choices at once; that is never guessed." } : decideField(field, candidate);
      if (!["fill", "select"].includes(decision.action) && !chat.multiple && interaction && interaction.interactive && typeof interaction.askAnswer === "function") {
        // Nothing stored for this question: ask the person at the terminal, never guess.
        const options = optionLabels(field);
        for (let attempt = 0; attempt < 3 && !["fill", "select"].includes(decision.action); attempt += 1) {
          const raw = await interaction.askAnswer({ job, field, reason: decision.reason, options, index: 1, total: 1 });
          if (!String(raw || "").trim()) break;
          const typed = typedDecision(field, raw, options);
          if (typed.error) log(`  ${typed.error} Try again.`);
          else {
            decision = typed;
            if (canStore(question) && typeof interaction.askSave === "function" && (await interaction.askSave(question))) {
              const saved = saveAnswer(question, typed.value, answersPath || ANSWERS_PATH);
              if (saved.saved) {
                candidate.instructions.set(cleanLabel(question), typed.value);
                log(`  saved "${saved.key}: ${saved.value}"`);
              }
            }
          }
        }
      }
      if (!["fill", "select"].includes(decision.action)) return { status: "unanswered", question, reason: decision.reason, answered };
      if (decision.action === "select") {
        await page.locator(`[data-runner-chat="${chat.options.indexOf(decision.value)}"]`).first().click();
      } else {
        const input = page.locator(".chatbot_Drawer .textArea[contenteditable='true']").first();
        await input.click();
        await page.keyboard.type(String(decision.value), { delay: 20 });
      }
      await page.waitForTimeout(500);
      const after = await page.evaluate(readNaukriChat).catch(() => null);
      if (after && after.open && after.bots.length === count && !after.sendDisabled) {
        await page.locator(".chatbot_Drawer [id^='sendMsg_'] .sendMsg, .chatbot_Drawer .sendMsg").first().click();
      }
      answered.push({ question, answer: decision.value });
      log(`  [chat] ${question} -> ${decision.value}`);
    }
    return { status: "stuck", reason: "The chat asked more than 20 questions.", answered };
  }

  async clickDirectApply(page, button, options = {}) {
    const baseline = await this.confirmationCount(page);
    const jobId = jobIdFromUrl(options.job?.url || options.job?.jobUrl || page.url(), "naukri") || String(options.job?.jobId || "");
    const accepted = () => naukriApplyAccepted(page.url(), jobId);
    await page.locator(button.selector).first().click();
    const deadline = Date.now() + (this.criteria.confirmationTimeoutMs || 15000);
    while (Date.now() < deadline) {
      await page.waitForTimeout(1000);
      if (accepted()) return { status: "submitted", reason: "Naukri accepted the application (its result page reports success for this job)." };
      const state = await page.evaluate(() => {
        const shown = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight));
        return {
          applied: shown(document.querySelector("#already-applied")),
          drawer: shown(document.querySelector("[class*='chatbot'], [class*='Chatbot'], .chatbot_DrawerContentWrapper")),
        };
      }).catch(() => ({}));
      if (state.applied) return { status: "submitted", reason: "Naukri now marks the job as \"Applied\"." };
      if (state.drawer) {
        if (!options.candidate) {
          await saveChatbotSnapshot(page);
          return { status: "application_started", reason: "Naukri opened its screening-question chat after Apply. Answer it yourself in the browser; the run did not answer it." };
        }
        const chat = await this.answerChatbot(page, options.candidate, options.log, { interaction: options.interaction, job: options.job, answersPath: options.answersPath });
        const summary = chat.answered.map((item) => `"${item.question}" = ${item.answer}`).join("; ");
        if (chat.status === "unanswered") {
          return { status: "application_stopped_unknown_question", reason: `Naukri screening question "${chat.question}": ${chat.reason}${summary ? ` Answered first: ${summary}.` : ""} Not submitted.` };
        }
        if (chat.status === "stuck") {
          await saveChatbotSnapshot(page);
          return { status: "application_started", reason: `${chat.reason}${summary ? ` Answered: ${summary}.` : ""} Not confirmed as submitted.` };
        }
        // Either the job page shows "Applied" or Naukri redirects to its result page.
        const appliedDeadline = Date.now() + 8000;
        let applied = false;
        while (!applied && Date.now() < appliedDeadline) {
          if (accepted()) return { status: "submitted", reason: `Naukri accepted the application after the screening chat.${summary ? ` Answers: ${summary}.` : ""}` };
          applied = await page.locator("#already-applied").first().isVisible().catch(() => false);
          if (!applied) await page.waitForTimeout(250);
        }
        if (applied) return { status: "submitted", reason: `Naukri marks the job as "Applied" after the screening chat.${summary ? ` Answers: ${summary}.` : ""}` };
        const confirmation = await this.waitForConfirmation(page, baseline, 5000);
        if (confirmation) return { status: "submitted", reason: `Naukri confirmed: "${confirmation}".${summary ? ` Answers: ${summary}.` : ""}` };
        return { status: "submission_unconfirmed", reason: `The screening chat finished but Naukri showed no confirmation.${summary ? ` Answers: ${summary}.` : ""}` };
      }
      if ((await this.confirmationCount(page)) > baseline) {
        const confirmation = await this.waitForConfirmation(page, baseline, 1000);
        if (confirmation) return { status: "submitted", reason: `Naukri confirmed: "${confirmation}".` };
      }
    }
    return { status: "submission_unconfirmed", reason: "Apply was clicked but Naukri showed no confirmation. Check the browser." };
  }
}

module.exports = { NaukriPlatform, naukriApplyAccepted, readNaukriCards, readNaukriHeader, readNaukriChat, slug };
