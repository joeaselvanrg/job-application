/**
 * Classify an external "Apply on company website" destination.
 * This file does not open a browser, does not log in, and does not submit.
 *
 * A browser driver loads the LinkedIn job, reads the external URL, opens that
 * URL, and passes the loaded page here. A company job-search page is recorded
 * as external_redirect_failed and the shortlist continues. A real application
 * form is passed to application_filler.js.
 *
 *   node automation/external_apply.js --self-check
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadCandidate, planApplication, isCompanyJobSearch, SELF_CHECK_INSTRUCTIONS } = require("./application_filler");
const { parseCsv, toCsv } = require("./lib/csv");
const { canonicalUrl, jobKeys } = require("./lib/job_identity");

const ROOT = path.resolve(__dirname, "..");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");
const LOG_PATH = path.join(ROOT, "logs", "external-apply.log");
const BENIGN_CAPTCHA_TEXT = /(this site is )?protected by recaptcha[^.\n]*\.?|recaptcha (privacy|terms)[^.\n]*/g;

const CAPTCHA_TEXT = [
  "captcha",
  "recaptcha",
  "hcaptcha",
  "not a robot",
  "verify you are human",
  "one-time password",
  "one time password",
  "verification code",
  "two-factor",
  "two factor",
  "multi-factor",
  "authenticator app",
  "additional verification required",
  "checking your browser",
  "verifying you are human",
];

const EXPIRED_TEXT = [
  "this job is no longer available",
  "job is no longer available",
  "posting has expired",
  "this job has expired",
  "no longer accepting applications",
  "position has been filled",
  "requisition is closed",
  "this position has been closed",
  "job not found",
];

const APPLICATION_LABELS = [
  "email",
  "email address",
  "first name",
  "last name",
  "full name",
  "phone",
  "phone number",
  "mobile",
  "resume",
  "cv",
  "curriculum vitae",
  "linkedin",
];

function pageBlob(page) {
  return [page.title, page.text, ...(page.buttons || [])].filter(Boolean).join(" ").toLowerCase();
}

function detectExternalApply(page) {
  const source = page || {};
  const blob = pageBlob(source);
  const offsite = /responses managed off linkedin/.test(blob) || /apply on company website/.test(blob);
  const link = (source.links || []).find((item) => /apply on company website/.test(`${item.text || ""} ${item.label || ""} ${item.aria || ""}`.toLowerCase()));
  return {
    offsite,
    applyUrl: link?.href || source.externalApplyUrl || null,
  };
}

function isCaptcha(page) {
  const blob = pageBlob(page).replace(BENIGN_CAPTCHA_TEXT, " ");
  return CAPTCHA_TEXT.find((phrase) => blob.includes(phrase)) || null;
}

function isLogin(page) {
  const title = String(page.title || "").toLowerCase();
  const blob = pageBlob(page);
  const password = (page.fields || []).some((field) => field.type === "password");
  const signIn = /sign in|log in|login|create an account|authentication required/.test(blob);
  if (password && signIn) return true;
  // Candidate portals (peopleHum, Darwinbox, ...) send you to /login or /auth/login first, often with no password box yet.
  let path = "";
  try {
    path = new URL(page.url).pathname.toLowerCase();
  } catch (error) {
    path = "";
  }
  if (/(^|\/)(log-?in|sign-?in|signin|auth\/login|candidate-login)\/?$/.test(path) && !isApplicationForm(page)) return true;
  // A stale "Sign In" title must not hide a form that has already appeared (single-page apps rarely retitle).
  return /^(sign in|log in|login)\b/.test(title) && !(page.fields || []).some(isApplicationField);
}

function isExpired(page) {
  const blob = pageBlob(page);
  return EXPIRED_TEXT.find((phrase) => blob.includes(phrase)) || null;
}

function fieldLabel(field) {
  return String(field.label || "").toLowerCase().replace(/[*]+/g, " ").replace(/\s+/g, " ").trim();
}

function isApplicationField(field) {
  if (!field || field.type === "hidden" || field.type === "password") return false;
  const label = fieldLabel(field);
  if (field.type === "file" && /\b(resume|cv|curriculum vitae)\b/.test(label)) return true;
  return APPLICATION_LABELS.some((phrase) => label === phrase || label.startsWith(`${phrase} `));
}

function isApplicationForm(page) {
  const fields = (page.fields || []).filter(isApplicationField);
  if (!fields.length) return false;
  const blob = pageBlob(page);
  const resume = fields.some((field) => field.type === "file");
  const explicit = page.stage === "application" || /application form|apply for this job|submit your application/.test(blob);
  return resume || fields.length >= 2 || explicit;
}

function isSpecificJobPage(page) {
  const url = String(page.url || "").toLowerCase();
  const blob = pageBlob(page);
  const listings = page.listings || [];
  const jobUrl = /jobdetails|\/job\/|\/jobs\/view\/|\/jobs\/\d+|requisition|jobid=|gh_jid=|\/careers\/job\b|lever\.co\/[^/]+\/[0-9a-f-]{36}|ashbyhq\.com\/[^/]+\/[0-9a-f-]{36}/.test(url);
  if (page.jobTitle || jobUrl) return true;
  const describesJob = /about the job|job description|responsibilities|qualifications/.test(blob);
  return describesJob && listings.length <= 1;
}

function classifyDestination(page) {
  const source = page || {};
  const finalUrl = source.url || "";
  const captcha = isCaptcha(source);
  if (captcha) {
    return { result: "captcha_detected", finalUrl, reason: `The page contains a security check (${captcha}). It was not bypassed.` };
  }
  if (isLogin(source)) {
    return { result: "login_required", finalUrl, reason: "The page asks for login. Credentials were not entered." };
  }
  const expired = isExpired(source);
  if (expired) {
    return { result: "job_expired", finalUrl, reason: `The job looks unavailable (${expired}).` };
  }
  if (isCompanyJobSearch(source)) {
    return {
      result: "external_redirect_failed",
      finalUrl,
      reason: "The external link opened a company job-search or careers page. No other job was selected.",
    };
  }
  if (isApplicationForm(source)) {
    return { result: "application_form_found", finalUrl, reason: "The page is an application form for this job." };
  }
  if (isSpecificJobPage(source)) {
    return { result: "job_page_found", finalUrl, reason: "The specific job page opened, and it has no application form yet." };
  }
  return { result: "unrelated_page", finalUrl, reason: "The page is not the job or its application form." };
}

function resultFromPlan(plan) {
  if (plan.status === "ready") {
    return { result: "application_form_found", reason: "Known fields are planned. Review/Submit was not clicked." };
  }
  const reason = plan.stop?.reason || "The application stopped.";
  if (plan.stop?.field) {
    return { result: "application_stopped_unknown_question", reason };
  }
  if (/security check|captcha|one-time password|two-factor|multi-factor/.test(reason)) {
    return { result: "captcha_detected", reason };
  }
  if (/password|login/.test(reason)) return { result: "login_required", reason };
  if (/job-search page/.test(reason)) return { result: "external_redirect_failed", reason };
  if (/review\/submit/.test(reason.toLowerCase())) {
    return { result: "application_form_found", reason };
  }
  return { result: "application_stopped_unknown_question", reason };
}

function reviewExternalJob(input, options = {}) {
  const job = input.job || {};
  const destination = input.destinationPage || {};
  const external = detectExternalApply(input.linkedInPage || {});
  const classified = classifyDestination(destination);
  const logs = [
    `[detected] ${job.jobTitle || "(no title)"} — ${job.company || "(no company)"}`,
    `[detected] external apply ${external.offsite ? "yes" : "no"} ${external.applyUrl || ""}`.trim(),
    `[detected] final URL ${destination.url || "(none)"}`,
    `[detected] ${classified.result} — ${classified.reason}`,
  ];
  if (classified.result !== "application_form_found") {
    return {
      ...classified,
      job,
      externalApplyUrl: external.applyUrl,
      actions: [],
      submitBlocked: true,
      logs,
    };
  }
  const plan = planApplication({ page: destination, candidate: options.candidate || input.candidate || loadCandidate() });
  const mapped = resultFromPlan(plan);
  logs.push(...plan.logs);
  logs.push(`[result] ${mapped.result} — ${mapped.reason}`);
  return {
    result: mapped.result,
    finalUrl: destination.url || classified.finalUrl,
    reason: mapped.reason,
    job,
    externalApplyUrl: external.applyUrl,
    actions: plan.actions,
    submitBlocked: true,
    stop: plan.stop,
    logs,
  };
}

function reviewShortlist(items, options = {}) {
  const results = [];
  for (const item of items) {
    const outcome = reviewExternalJob(item, options);
    results.push(outcome);
    if (options.record) saveResult(outcome, options);
    if (outcome.result === "application_stopped_unknown_question") break;
  }
  return results;
}

function readCsv(filePath) {
  return fs.existsSync(filePath) ? parseCsv(fs.readFileSync(filePath, "utf8")) : [];
}

function saveResult(outcome, options = {}) {
  const { CSV_HEADER, normalizeRow } = require("./application/application_logger");
  const csvPath = options.csvPath || APPLICATIONS_PATH;
  const logPath = options.logPath || LOG_PATH;
  const job = outcome.job || {};
  const row = normalizeRow({
    timestamp: new Date().toISOString(),
    platform: job.platform,
    company: job.company,
    jobTitle: job.jobTitle,
    jobId: job.jobId,
    jobUrl: canonicalUrl(job.url || job.jobUrl || ""),
    location: job.location,
    applicationType: "external",
    status: outcome.result,
    finalUrl: outcome.finalUrl,
    reason: outcome.reason,
  });
  const rows = readCsv(csvPath).map(normalizeRow);
  const keys = jobKeys({ ...row, url: row.jobUrl }).filter((key) => !key.startsWith("role:"));
  const index = keys.length ? rows.findIndex((item) => jobKeys({ ...item, url: item.jobUrl }).some((key) => keys.includes(key))) : -1;
  if (index >= 0) rows[index] = { ...rows[index], ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== "")) };
  else rows.push(row);
  fs.mkdirSync(path.dirname(csvPath), { recursive: true });
  fs.writeFileSync(csvPath, `${toCsv(CSV_HEADER, rows)}\n`, "utf8");
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(
    logPath,
    `${row.timestamp} ${row.status} ${row.finalUrl} ${row.jobUrl} ${row.reason}\n`,
    "utf8"
  );
  return row;
}

function selfCheck() {
  const beforeCsv = fs.existsSync(APPLICATIONS_PATH) ? fs.readFileSync(APPLICATIONS_PATH, "utf8") : null;
  const candidate = loadCandidate({ instructionsText: SELF_CHECK_INSTRUCTIONS });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "external-apply-"));
  const csvPath = path.join(directory, "applications.csv");
  const logPath = path.join(directory, "external-apply.log");
  const linkedIn = {
    text: "Responses managed off LinkedIn",
    buttons: ["Apply on company website"],
    links: [{ text: "Apply on company website", href: "https://careers.example.com/in-en/careers/jobdetails?id=R0001_en" }],
  };
  const searchPage = {
    url: "https://careers.example.com/in-en/careers/jobsearch",
    title: "Search Jobs | Example Corp",
    text: "Search jobs at Example Corp. Access Application. There are currently no jobs available that match your search criteria.",
    buttons: ["Accept All Cookies", "Reject All", "Lead Backend Developer - Node.js"],
    listings: ["Lead Backend Developer - Node.js", "Senior Lead- Java"],
    fields: [{ label: "Find your next opportunity", type: "text" }, { label: "Email", type: "email" }],
  };
  const formPage = {
    url: "https://jobs.example.com/apply/123",
    title: "Application",
    stage: "application",
    text: "Application form",
    buttons: ["Submit"],
    fields: [
      { label: "Email", type: "email", required: true },
      { label: "Phone", type: "tel", required: true },
      { label: "Resume", type: "file", required: true },
    ],
  };
  const unknownPage = {
    url: "https://jobs.example.com/apply/456",
    title: "Application",
    stage: "application",
    text: "Application form",
    buttons: ["Submit"],
    fields: [
      { label: "Email", type: "email", required: true },
      { label: "Do you require sponsorship?", type: "radio", required: true, options: ["Yes", "No"] },
    ],
  };
  const cases = [
    ["company job search", searchPage, "external_redirect_failed"],
    ["login", { url: "https://jobs.example.com/login", title: "Sign in", text: "Sign in to your account", fields: [{ label: "Password", type: "password" }] }, "login_required"],
    ["captcha", { url: "https://jobs.example.com/apply/1", title: "Verify", text: "Please complete the reCAPTCHA", fields: [] }, "captcha_detected"],
    ["recaptcha footer is not a challenge", { url: "https://boards.greenhouse.io/example/jobs/7001", title: "Backend Developer", jobTitle: "Backend Developer", text: "Backend Developer. This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.", fields: [], listings: [] }, "job_page_found"],
    ["lever job page", { url: "https://jobs.lever.co/example/0a1b2c3d-1111-2222-3333-444455556666", title: "Example - Java Developer", text: "Java Developer. Apply for this job.", fields: [], listings: ["Java Developer", "Benefits"] }, "job_page_found"],
    ["expired", { url: "https://jobs.example.com/job/9", title: "Job", text: "This job is no longer available.", fields: [] }, "job_expired"],
    ["unrelated", { url: "https://example.com/about", title: "About us", text: "We build software.", fields: [] }, "unrelated_page"],
    ["specific job without a form", { url: "https://jobs.example.com/jobdetails?id=1", title: "Backend Developer", jobTitle: "Backend Developer", text: "About the job. Responsibilities.", fields: [], listings: [] }, "job_page_found"],
  ];
  let failed = 0;
  for (const [name, destinationPage, expected] of cases) {
    const outcome = reviewExternalJob({
      job: { url: "https://www.linkedin.com/jobs/view/4000000100/", company: "Example", jobTitle: name },
      linkedInPage: linkedIn,
      destinationPage,
      candidate,
    });
    if (outcome.result !== expected || outcome.actions.length || outcome.submitBlocked !== true) {
      failed += 1;
      console.log(`FAIL ${name}: ${outcome.result}`);
    } else {
      console.log(`PASS ${name}`);
    }
  }

  const filled = reviewExternalJob({
    job: { url: "https://www.linkedin.com/jobs/view/4000000102/", company: "Example", jobTitle: "Form" },
    linkedInPage: linkedIn,
    destinationPage: formPage,
    candidate,
  });
  const filledActions = filled.actions.map((action) => action.action).join(",");
  if (filled.result !== "application_form_found" || filledActions !== "fill,fill,upload" || filled.actions.some((action) => action.action === "submit")) {
    failed += 1;
    console.log(`FAIL application form: ${filled.result} ${filledActions}`);
  } else {
    console.log("PASS application form");
  }

  const results = reviewShortlist([
    {
      job: { url: "https://www.linkedin.com/jobs/view/4000000101/", company: "Example Corp", jobTitle: "Backend Developer - Java" },
      linkedInPage: linkedIn,
      destinationPage: searchPage,
    },
    {
      job: { url: "https://www.linkedin.com/jobs/view/4000000102/", company: "Example", jobTitle: "Form" },
      linkedInPage: linkedIn,
      destinationPage: unknownPage,
    },
    {
      job: { url: "https://www.linkedin.com/jobs/view/4000000103/", company: "Later", jobTitle: "Should not run" },
      linkedInPage: linkedIn,
      destinationPage: formPage,
    },
  ], { candidate, record: true, csvPath, logPath });
  const saved = readCsv(csvPath);
  if (results.length !== 2 || results[0].result !== "external_redirect_failed" || results[1].result !== "application_stopped_unknown_question") {
    failed += 1;
    console.log(`FAIL shortlist: ${results.map((item) => item.result).join(",")}`);
  } else if (saved.length !== 2 || saved[0].status !== "external_redirect_failed" || !saved[0].finalUrl.includes("jobsearch")) {
    failed += 1;
    console.log("FAIL saved results");
  } else if (!fs.readFileSync(logPath, "utf8").includes("external_redirect_failed")) {
    failed += 1;
    console.log("FAIL log");
  } else {
    console.log("PASS shortlist records the redirect failure and stops on the unknown question");
  }

  const afterCsv = fs.existsSync(APPLICATIONS_PATH) ? fs.readFileSync(APPLICATIONS_PATH, "utf8") : null;
  if (beforeCsv !== afterCsv) {
    failed += 1;
    console.log("FAIL the project applications.csv was changed");
  }
  if (failed) {
    console.log(`${failed} self-check failure(s).`);
    process.exitCode = 1;
    return;
  }
  console.log("Self-check passed. No browser was opened.");
}

function main() {
  if (process.argv.includes("--self-check")) {
    selfCheck();
    return;
  }
  if (process.argv.some((arg) => arg.startsWith("--url"))) {
    console.log("This command does not open a browser or a job URL.");
    console.log("Pass a loaded page to reviewExternalJob().");
    return;
  }
  console.log("External apply classifier is ready. No browser was opened.");
}

module.exports = {
  detectExternalApply,
  classifyDestination,
  reviewExternalJob,
  reviewShortlist,
  saveResult,
};

if (require.main === module) main();
