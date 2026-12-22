/**
 * Employer career sites (Greenhouse, Lever, Workday, Ashby, custom pages)
 * reached through an external Apply link or queued directly. There is no
 * company list: this adapter only works on the URL it is given. It does not
 * search, because discovery comes from the job platforms.
 *
 * classifyPage() reuses external_apply.classifyDestination, so a careers
 * search page is reported as external_redirect_failed and no other job is
 * picked from it.
 */

const { BasePlatform } = require("./base_platform");
const { titlesMatch } = require("../lib/job_identity");
const { classifyDestination } = require("../external_apply");

const APPLY_CONTROL = /^(apply|apply now|apply for this job|apply for this position|apply to this job|apply for job|apply to job|apply here|i'?m interested|i'?m interested in this job|start application|start your application|apply online|apply today|quick apply)(\s*[>\u203a\u2192\u00bb])?$/i;
// "Apply Manually" is the only entry mode chosen on Workday-style dialogs: autofill and "last application" depend on an account.
const ENTRY_MODE_MANUAL = /^apply manually$/i;
const DEFAULT_APPLY_WAIT_MS = 15000;

function readCareersHeader() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  let posting = null;
  for (const script of document.querySelectorAll("script[type='application/ld+json']")) {
    try {
      const data = JSON.parse(script.textContent);
      const items = Array.isArray(data) ? data : data["@graph"] || [data];
      posting = items.find((item) => item && /JobPosting/i.test(String(item["@type"]))) || posting;
    } catch (error) {
      // Malformed structured data is ignored.
    }
  }
  const meta = (name) => document.querySelector(`meta[property='${name}'], meta[name='${name}']`)?.getAttribute("content") || "";
  const h1 = textOf([...document.querySelectorAll("h1")].find((element) => textOf(element)));
  const place = posting && posting.jobLocation ? [].concat(posting.jobLocation).map((item) => item?.address?.addressLocality || item?.address?.addressRegion || "").filter(Boolean).join(", ") : "";
  const validThrough = posting && posting.validThrough ? Date.parse(posting.validThrough) : NaN;
  const company = (posting && (posting.hiringOrganization?.name || posting.hiringOrganization))
    || textOf(document.querySelector(".company-name, [class*='company-name'], .main-header-logo img"))
    || document.querySelector(".main-header-logo img, header img[alt]")?.getAttribute("alt")
    || meta("og:site_name")
    || "";
  const body = String(document.body ? document.body.innerText : "");
  return {
    title: (posting && posting.title) || h1 || meta("og:title") || "",
    company: String(company).replace(/\s+logo$/i, "").trim(),
    location: place || textOf(document.querySelector(".location, [class*='location']")),
    description: textOf(document.querySelector("#content, .content, [class*='description'], main")).slice(0, 12000) || body.slice(0, 12000),
    closed: (Number.isFinite(validThrough) && validThrough < Date.now()) || /no longer accepting applications|job is no longer available|position has been filled|this job has expired/i.test(body.slice(0, 6000)),
    applied: false,
    easyApply: false,
  };
}

function markApplyControl(pattern) {
  const textOf = (element) => String(element?.innerText || element?.textContent || element?.value || "").replace(/\s+/g, " ").trim();
  const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  const regex = new RegExp(pattern, "i");
  document.querySelectorAll("[data-runner-apply]").forEach((element) => element.removeAttribute("data-runner-apply"));
  const candidates = [...document.querySelectorAll("a, button, [role='button'], input[type='button'], input[type='submit']")].filter(visible);
  const control = candidates.find((element) => element.getAttribute("data-automation-id") === "adventureButton")
    || candidates.find((element) => regex.test(textOf(element)) || regex.test((element.getAttribute("aria-label") || "").trim()));
  if (!control) return null;
  control.setAttribute("data-runner-apply", "careers");
  return { text: textOf(control), href: control.href || "" };
}

class CompanyCareersPlatform extends BasePlatform {
  constructor(options = {}) {
    super(options);
    this.name = "company_careers";
    this.label = "Company careers site";
    this.discoveryRequiresLogin = false;
  }

  async authenticate() {
    return { status: "logged_in", reason: "Career sites are used without a saved login; any login page stops the run." };
  }

  async searchJobs() {
    return { status: "unsupported", reason: "Career sites are not searched directly; jobs are found on LinkedIn, Naukri, and Indeed.", jobs: [] };
  }

  async readHeader() {
    return this.page.evaluate(readCareersHeader);
  }

  unrelatedPageReason(url) {
    return null;
  }

  async classifyPage(page = this.page, job = {}) {
    const snapshot = await this.inspectApplicationForm(page);
    const header = await page.evaluate(readCareersHeader).catch(() => null);
    const sameTitle = header && header.title && job.jobTitle && titlesMatch(job.jobTitle, header.title);
    return { ...classifyDestination({ ...snapshot, jobTitle: sameTitle ? header.title : "" }), snapshot, header, sameTitle: Boolean(sameTitle) };
  }

  identifyApplicationMethod(header) {
    return header ? "external" : "none";
  }

  /** Career pages render their Apply control late (single-page apps), so poll instead of looking once. */
  async findApplyControl(page, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const control = await page.evaluate(markApplyControl, APPLY_CONTROL.source).catch(() => null);
      if (control) return control;
      if (Date.now() >= deadline) return null;
      await page.waitForTimeout(500).catch(() => {});
    }
  }

  /** Picks "Apply Manually" when the site asks how to start. Never autofill or "last application". */
  async chooseEntryMode(page) {
    // Workday shows this either as a pop-up or as a full "Start Your Application" page.
    const dialog = page.locator("[role='dialog'], [aria-modal='true']").first();
    const scope = (await dialog.isVisible().catch(() => false)) ? dialog : page;
    const manual = scope.getByRole("button", { name: ENTRY_MODE_MANUAL }).or(scope.getByRole("link", { name: ENTRY_MODE_MANUAL })).first();
    if (!(await manual.isVisible().catch(() => false))) return null;
    await manual.click({ timeout: 8000 }).catch(() => {});
    return "Apply Manually";
  }

  /**
   * On a careers listing, finds links whose text is this job's title. Exactly one
   * match is opened in the same tab; none or several stop, so another job is never chosen.
   */
  async openListedJob(page, job) {
    const title = job.jobTitle || job.title || "";
    if (!title) return { status: "not_found", reason: "The job has no title to look for on the careers page." };
    const entries = await page.evaluate(() => {
      const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
      const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
      const seen = new Set();
      return [...document.querySelectorAll("a[href]")].filter(visible).map((anchor) => ({ text: textOf(anchor).slice(0, 160), href: anchor.href }))
        .filter((item) => item.text && /^https?:/i.test(item.href) && !seen.has(item.href) && seen.add(item.href));
    }).catch(() => []);
    const matches = entries.filter((item) => titlesMatch(title, item.text));
    if (!matches.length) return { status: "not_found", reason: `No entry titled "${title}" is listed on this careers page. No other job was selected.` };
    if (matches.length > 1) return { status: "ambiguous", reason: `More than one entry on this careers page matches "${title}" (ambiguous), so none was opened.` };
    await page.goto(matches[0].href, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(1000).catch(() => {});
    return { status: "opened", reason: `Opened the single listed entry "${matches[0].text}" (${matches[0].href}).` };
  }

  async openApplication(job, header, page = this.page) {
    const control = await this.findApplyControl(page, this.criteria.applyControlWaitMs ?? DEFAULT_APPLY_WAIT_MS);
    if (!control) {
      // Already on the "Start Your Application" page: choose Apply Manually instead of looking for another Apply button.
      const mode = await this.chooseEntryMode(page);
      if (mode) {
        await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1500).catch(() => {});
        return { status: "form_opened", applicationType: "external", page, reason: `Chose "${mode}" on the start page.` };
      }
      return { status: "no_apply_method", reason: "The job page has no Apply button." };
    }
    const popup = page.context().waitForEvent("page", { timeout: 8000 }).catch(() => null);
    const startUrl = page.url();
    await page.locator("[data-runner-apply='careers']").first().click();
    const opened = await Promise.race([
      popup,
      page.waitForURL((url) => url.toString() !== startUrl, { timeout: 8000 }).then(() => page).catch(() => null),
      page.locator("[role='dialog'], [aria-modal='true']").first().waitFor({ state: "visible", timeout: 8000 }).then(() => page).catch(() => null),
    ]);
    const target = opened || page;
    await target.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
    await target.waitForTimeout(1000);
    const mode = await this.chooseEntryMode(target);
    if (mode) {
      await target.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
      await target.waitForTimeout(1500);
    }
    return { status: "form_opened", applicationType: "external", page: target, reason: `Clicked "${control.text}"${mode ? ` and chose "${mode}"` : ""} on the job page.` };
  }
}

module.exports = { CompanyCareersPlatform, readCareersHeader, APPLY_CONTROL };
