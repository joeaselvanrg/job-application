/**
 * Indeed (India) adapter. Search and job pages are public, so discovery does
 * not wait for a login. "Apply now" with Indeed Apply opens Indeed's own
 * multi-step form (smartapply.indeed.com), handled like Easy Apply; "Apply on
 * company site" is handled as an external application. Indeed often shows a
 * Cloudflare check; it is reported as captcha_detected and never bypassed.
 *
 * Selectors have not been verified on a live run yet.
 */

const { BasePlatform } = require("./base_platform");

const FROM_AGE = { day: "1", week: "7", month: "30" };
const RESULTS_PER_PAGE = 10;
const HOST = "https://in.indeed.com";

function readIndeedCards() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const seen = new Set();
  const cards = [];
  for (const anchor of document.querySelectorAll("a[data-jk], a.jcs-JobTitle")) {
    const jk = anchor.getAttribute("data-jk") || (anchor.href.match(/[?&]jk=([a-z0-9]+)/i) || [])[1];
    if (!jk || seen.has(jk)) continue;
    seen.add(jk);
    const card = anchor.closest(".job_seen_beacon, .cardOutline, li, td.resultContent") || anchor.parentElement;
    const title = textOf(anchor.querySelector("span[title]")) || anchor.querySelector("span[title]")?.getAttribute("title") || textOf(anchor);
    cards.push({
      jobId: jk.toLowerCase(),
      title: title.replace(/^new\s+/i, ""),
      company: textOf(card.querySelector("[data-testid='company-name'], .companyName")),
      location: textOf(card.querySelector("[data-testid='text-location'], .companyLocation")),
      easyApply: /easily apply/i.test(textOf(card)),
      snippet: textOf(card.querySelector("[data-testid='jobsnippet_footer'], .job-snippet, [class*='snippet']")),
      postedText: textOf(card.querySelector("[data-testid='myJobsStateDate'], .date")),
    });
  }
  const body = String(document.body ? document.body.innerText : "");
  return { cards, noResults: /did not match any jobs|no jobs found/i.test(body) };
}

function readIndeedHeader() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const first = (selectors) => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && textOf(element)) return element;
    }
    return null;
  };
  const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  const title = textOf(first(["[data-testid='jobsearch-JobInfoHeader-title']", "h1.jobsearch-JobInfoHeader-title", "h1"])).replace(/\s*-\s*job post$/i, "");
  const company = textOf(first(["[data-testid='inlineHeader-companyName']", "[data-company-name='true']", ".jobsearch-CompanyInfoContainer a"]));
  const location = textOf(first(["[data-testid='inlineHeader-companyLocation']", "[data-testid='job-location']", ".jobsearch-JobInfoHeader-subtitle > div:last-child"]));
  const description = textOf(first(["#jobDescriptionText", ".jobsearch-jobDescriptionText"]));
  document.querySelectorAll("[data-runner-apply]").forEach((element) => element.removeAttribute("data-runner-apply"));
  const indeedApply = [...document.querySelectorAll("#indeedApplyButton, button[id*='indeedApply'], .ia-IndeedApplyButton button")].find(visible);
  const companySite = [...document.querySelectorAll("#applyButtonLinkContainer a, a[href*='/applystart'], button, a")]
    .filter(visible)
    .find((element) => /apply on company site/i.test(`${textOf(element)} ${element.getAttribute("aria-label") || ""}`));
  if (indeedApply) indeedApply.setAttribute("data-runner-apply", "easy");
  if (companySite) companySite.setAttribute("data-runner-apply", "external");
  const top = String(document.body ? document.body.innerText : "").slice(0, 4000);
  return {
    title,
    company,
    location,
    description: description.slice(0, 12000),
    easyApply: Boolean(indeedApply),
    applyLabel: indeedApply ? textOf(indeedApply) : companySite ? textOf(companySite) || "Apply on company site" : "",
    externalApplyUrl: companySite && companySite.href ? companySite.href : "",
    closed: /this job has expired|job is no longer available|no longer accepting/i.test(top),
    applied: /\byou applied\b|\bapplied on\b|application submitted/i.test(top),
  };
}

class IndeedPlatform extends BasePlatform {
  constructor(options = {}) {
    super(options);
    this.name = "indeed";
    this.label = "Indeed";
    this.homeUrl = `${HOST}/`;
    this.discoveryRequiresLogin = false;
    this.loginUrlPattern = /secure\.indeed\.com\/(auth|account\/login)|indeed\.com\/account\/login/i;
    this.applyRootSelectors = ["main form", "#ia-container form", ".ia-BasePage-component"];
  }

  async isLoggedIn() {
    if (this.isLoginUrl(this.page.url())) return false;
    return this.page.evaluate(() => Boolean(document.querySelector("[data-gnav-element-name='AccountMenu'], #AccountMenu, a[href*='/myjobs']"))).catch(() => false);
  }

  searchUrl(query, pageIndex = 0) {
    const params = new URLSearchParams({ q: query.keywords, l: query.remote ? "Remote" : query.location.split(",")[0] });
    if (FROM_AGE[query.datePosted]) params.set("fromage", FROM_AGE[query.datePosted]);
    params.set("sort", "date");
    if (pageIndex > 0) params.set("start", String(pageIndex * RESULTS_PER_PAGE));
    return `${HOST}/jobs?${params.toString()}`;
  }

  async searchJobs(query) {
    const jobs = [];
    for (let pageIndex = 0; pageIndex < (query.maxPages || 1); pageIndex += 1) {
      await this.goto(this.searchUrl(query, pageIndex));
      await this.page.waitForSelector("a[data-jk], a.jcs-JobTitle", { timeout: 15000 }).catch(() => {});
      const gate = await this.securityGate();
      if (gate) return { status: gate.status, reason: gate.reason, jobs };
      const { cards, noResults } = await this.page.evaluate(readIndeedCards);
      for (const card of cards) {
        if (query.easyApplyOnly && !card.easyApply) continue;
        jobs.push({
          platform: "indeed",
          jobId: card.jobId,
          url: `${HOST}/viewjob?jk=${card.jobId}`,
          jobTitle: card.title,
          company: card.company,
          location: card.location,
          easyApply: card.easyApply,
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
    if (!/(^|\.)indeed\.[a-z.]+$/i.test(parsed.hostname)) return `the browser left Indeed for ${parsed.hostname}`;
    if (/^\/(viewjob|m\/viewjob)/.test(parsed.pathname) && parsed.searchParams.get("jk")) return null;
    if (/^\/jobs/.test(parsed.pathname)) return "an Indeed search page, not the queued job";
    return `${parsed.pathname} is not an Indeed job page`;
  }

  async readHeader() {
    return this.page.evaluate(readIndeedHeader);
  }

  async openApplication(job, header) {
    const method = this.identifyApplicationMethod(header);
    await this.page.evaluate(readIndeedHeader);
    const which = method === "easy_apply" ? "easy" : method === "external" ? "external" : null;
    if (!which) return { status: "no_apply_method", reason: "No Apply button was found on the Indeed job page." };
    const control = this.page.locator(`[data-runner-apply='${which}']`).first();
    if (!(await control.count())) return { status: "no_apply_method", reason: "The Apply button disappeared before it could be clicked." };
    const popup = this.context.waitForEvent("page", { timeout: 12000 }).catch(() => null);
    const startUrl = this.page.url();
    await control.click();
    let page = await popup;
    if (!page && this.page.url() !== startUrl) page = this.page;
    if (!page) return { status: "application_not_opened", reason: `Clicked ${header.applyLabel || "Apply"} but nothing opened.` };
    await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    if (which === "easy") return { status: "form_opened", applicationType: "easy_apply", page, reason: "Indeed Apply form opened." };
    return { status: "external_opened", applicationType: "external", page, url: page.url(), reason: "Indeed opened the company site." };
  }
}

module.exports = { IndeedPlatform, readIndeedCards, readIndeedHeader };
