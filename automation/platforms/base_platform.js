/**
 * Common interface for job platforms:
 *
 *   authenticate({ wait })        check or wait for a login the user performs
 *   searchJobs(query)             read job cards for one search
 *   extractJobDetails(job)        open the job page, verify it, read details
 *   identifyApplicationMethod(h)  easy_apply | external | direct | none
 *   openApplication(job, header)  click the platform's apply control
 *   inspectApplicationForm()      read the visible form fields
 *
 * validateJobPage() is shared: a queued job is accepted only when the final
 * URL, title, company, and page type all match. Anything else (a redirect to
 * a feed, network, or search page, a different job, a page that cannot be
 * read) returns a non-ok status and nothing on the page is clicked.
 */

const { clean, jobIdFromUrl, titlesMatch, companiesMatch } = require("../lib/job_identity");
const { capture, clickButton, confirmationIn, CONFIRMATION_TEXT } = require("../application/form_detector");

const SECURITY_TEXT = /(captcha|verify you are (a )?human|are you a robot|quick security check|security verification|unusual activity|one[- ]time password|enter the (code|otp)|verification code|two[- ]step verification|press and hold|additional verification required|checking your browser|verifying you are human|^just a moment\.\.\.|your ray id)/im;
const BENIGN_SECURITY_TEXT = /(this site is )?protected by recaptcha[^.\n]*\.?|recaptcha (privacy|terms)[^.\n]*/gi;
const SECURITY_URL = /captcha|challenge|checkpoint\/challenge|\/cdn-cgi\//i;

class BasePlatform {
  constructor(options = {}) {
    this.page = options.page || null;
    this.context = options.context || null;
    this.criteria = options.criteria || {};
    this.log = options.log || console.log;
    this.name = "base";
    this.label = "Platform";
    this.homeUrl = "";
    this.discoveryRequiresLogin = true;
    this.applyRootSelectors = [];
    this.loginUrlPattern = /\/(login|signin|sign-in|authwall|uas\/login)|[?&](login|signin)=/i;
  }

  async goto(url) {
    try {
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    } catch (error) {
      if (!/ERR_ABORTED|interrupted by another navigation|frame was detached/i.test(error.message)) throw error;
      await this.page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
    }
  }

  async pause(ms) {
    if (ms > 0) await this.page.waitForTimeout(ms);
  }

  async bodyText() {
    return this.page.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
  }

  async securityGate() {
    const url = this.page.url();
    const text = `${await this.page.title().catch(() => "")}\n${(await this.bodyText()).slice(0, 4000)}`.replace(BENIGN_SECURITY_TEXT, " ");
    if (SECURITY_URL.test(url) || SECURITY_TEXT.test(text)) {
      return {
        status: "captcha_detected",
        reason: `${this.label} is showing a security check (CAPTCHA, OTP, or verification) at ${url}. Complete it yourself in the browser; it was not bypassed.`,
      };
    }
    return null;
  }

  isLoginUrl(url) {
    return this.loginUrlPattern.test(String(url || ""));
  }

  async loginGate() {
    const url = this.page.url();
    if (this.isLoginUrl(url)) {
      return { status: "login_required", reason: `${this.label} asked for a login (${url}). Run: npm run login -- --platform ${this.name}` };
    }
    return null;
  }

  async isLoggedIn() {
    return true;
  }

  async authenticate(options = {}) {
    const wait = options.wait !== false;
    const timeoutMs = options.timeoutMs || 10 * 60 * 1000;
    await this.goto(this.homeUrl);
    await this.pause(1500);
    const deadline = Date.now() + timeoutMs;
    // A quick check still gives a saved session time to render: pages like LinkedIn's feed build their nav after load.
    const graceUntil = Date.now() + (this.criteria.loginCheckMs ?? 15000);
    let announced = false;
    while (true) {
      if (await this.isLoggedIn()) return { status: "logged_in", reason: `${this.label} session is active.` };
      const security = await this.securityGate();
      if (!wait) {
        if (security || Date.now() >= graceUntil) {
          return security || { status: "login_required", reason: `Not logged in to ${this.label}. Run: npm run login -- --platform ${this.name}` };
        }
        await this.pause(1000);
        continue;
      }
      if (!announced) {
        this.log(`Log in to ${this.label} yourself in the opened browser (complete any CAPTCHA/OTP yourself). Waiting up to ${Math.round(timeoutMs / 60000)} minutes...`);
        announced = true;
      }
      if (Date.now() > deadline) return { status: "login_required", reason: `Timed out waiting for a ${this.label} login.` };
      await this.pause(3000);
    }
  }

  async searchJobs() {
    throw new Error(`${this.label} adapter does not implement searchJobs()`);
  }

  async readHeader() {
    throw new Error(`${this.label} adapter does not implement readHeader()`);
  }

  unrelatedPageReason() {
    return null;
  }

  headerReady() {
    return true;
  }

  async waitForJobHeader(timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    let header = null;
    while (Date.now() < deadline) {
      header = await this.readHeader().catch(() => null);
      const late = Date.now() + 4000 > deadline;
      if (header && header.title && ((header.company && this.headerReady(header)) || late)) return header;
      await this.pause(500);
    }
    return header;
  }

  async openJob(job) {
    await this.goto(job.url || job.jobUrl);
    await this.page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
    await this.pause(1200);
  }

  async validateJobPage(job) {
    const expectedUrl = job.url || job.jobUrl || "";
    const finalUrl = this.page.url();
    const gate = (await this.securityGate()) || (await this.loginGate());
    if (gate) return { ok: false, ...gate, finalUrl };
    const unrelated = this.unrelatedPageReason(finalUrl, job);
    if (unrelated) {
      return {
        ok: false,
        status: "job_url_redirected",
        reason: `Opened ${expectedUrl} but ${this.label} redirected to ${finalUrl} (${unrelated}). Nothing was clicked and no other job was selected.`,
        finalUrl,
      };
    }
    const expectedId = clean(job.jobId) || jobIdFromUrl(expectedUrl, this.name === "base" ? null : this.name);
    const actualId = jobIdFromUrl(finalUrl, this.name === "base" ? null : this.name);
    if (expectedId && actualId && expectedId !== actualId) {
      return {
        ok: false,
        status: "job_url_redirected",
        reason: `Opened job ${expectedId} but the browser shows job ${actualId} (${finalUrl}). Nothing was clicked.`,
        finalUrl,
      };
    }
    const header = await this.waitForJobHeader();
    if (!header || !header.title) {
      return { ok: false, status: "job_page_unverified", reason: `Could not read a job title on ${finalUrl}, so the page was not treated as the job.`, finalUrl, header };
    }
    if (job.jobTitle && !titlesMatch(job.jobTitle, header.title)) {
      return { ok: false, status: "job_identity_mismatch", reason: `Expected "${job.jobTitle}" but the page shows "${header.title}".`, finalUrl, header };
    }
    if (job.company) {
      if (!header.company) {
        return { ok: false, status: "job_page_unverified", reason: `Could not read the company on ${finalUrl} to confirm "${job.company}".`, finalUrl, header };
      }
      if (!companiesMatch(job.company, header.company)) {
        return { ok: false, status: "job_identity_mismatch", reason: `Expected company "${job.company}" but the page shows "${header.company}".`, finalUrl, header };
      }
    }
    if (header.closed) return { ok: false, status: "job_expired", reason: `${this.label} says the job is no longer accepting applications.`, finalUrl, header };
    if (header.applied) return { ok: false, status: "already_applied", reason: `${this.label} shows this job as already applied.`, finalUrl, header };
    return { ok: true, status: "job_page_verified", reason: `Verified "${header.title}" at ${header.company || "the listed company"}.`, finalUrl, header };
  }

  detailsFromHeader(header) {
    return {
      jobTitle: header.title,
      company: header.company,
      location: header.location || "",
      description: header.description || "",
      postedAt: header.postedAt || "",
      easyApply: Boolean(header.easyApply),
      externalApplyUrl: header.externalApplyUrl || "",
    };
  }

  async extractJobDetails(job) {
    await this.openJob(job);
    const validation = await this.validateJobPage(job);
    if (!validation.header) return { validation, details: null };
    return { validation, details: { ...this.detailsFromHeader(validation.header), applicationMethod: this.identifyApplicationMethod(validation.header) } };
  }

  identifyApplicationMethod(header) {
    if (!header) return "none";
    if (header.easyApply) return "easy_apply";
    if (header.externalApplyUrl || header.applyLabel) return "external";
    return "none";
  }

  async openApplication() {
    throw new Error(`${this.label} adapter does not implement openApplication()`);
  }

  async inspectApplicationForm(page = this.page) {
    return capture(page, { rootSelectors: this.applyRootSelectors });
  }

  confirmationMatches(text) {
    const pattern = new RegExp(CONFIRMATION_TEXT.source, "gi");
    return (String(text || "").match(pattern) || []).length;
  }

  async confirmationCount(page = this.page) {
    const text = await page.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
    return this.confirmationMatches(text);
  }

  async waitForConfirmation(page = this.page, baseline = 0, timeoutMs = this.criteria.confirmationTimeoutMs || 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const text = await page.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
      if (this.confirmationMatches(text) > baseline) return confirmationIn(text);
      await page.waitForTimeout(1000).catch(() => {});
    }
    return null;
  }

  async submitApplication(page, button) {
    const baseline = await this.confirmationCount(page);
    await clickButton(page, button);
    const confirmation = await this.waitForConfirmation(page, baseline);
    if (confirmation) return { status: "submitted", reason: `${this.label} confirmed: "${confirmation}".` };
    return { status: "submission_unconfirmed", reason: "The final button was clicked but no confirmation message appeared. Check the browser before treating this as submitted." };
  }
}

module.exports = { BasePlatform, SECURITY_TEXT };
