/**
 * Browser queue for shortlisted jobs. This command does not launch a browser.
 * A session supplies open() and openApplication(); those methods must not click
 * Submit. External pages go through external_apply.js. Forms go through
 * application_filler.js by way of reviewExternalJob().
 *
 *   node automation/browser_runner.js --limit 3
 *   node automation/browser_runner.js --self-check
 */

const fs = require("fs/promises");
const path = require("path");

const { loadCandidate, planApplication } = require("./application_filler");
const { detectExternalApply, reviewExternalJob, saveResult } = require("./external_apply");

const ROOT = path.resolve(__dirname, "..");
const SHORTLIST_PATH = path.join(ROOT, "data", "shortlisted-jobs.json");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");
const STOP_RESULTS = new Set([
  "captcha_detected",
  "login_required",
  "application_stopped_unknown_question",
]);

function readLimit(argv) {
  const index = argv.indexOf("--limit");
  if (index >= 0 && argv[index + 1]) return Number(argv[index + 1]);
  const inline = argv.find((arg) => arg.startsWith("--limit="));
  if (inline) return Number(inline.slice("--limit=".length));
  return Number.POSITIVE_INFINITY;
}

function normalizeUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

async function loadShortlist(filePath) {
  const payload = JSON.parse(await fs.readFile(filePath, "utf8"));
  const jobs = Array.isArray(payload) ? payload : payload.jobs;
  if (!Array.isArray(jobs)) throw new Error("shortlisted-jobs.json must contain a jobs array");
  return jobs;
}

function parseCsvLine(line) {
  const cells = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') inQuotes = false;
      else cell += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else cell += char;
  }
  cells.push(cell);
  return cells;
}

async function recordedStatuses(csvPath) {
  const statuses = new Map();
  let text = "";
  try {
    text = await fs.readFile(csvPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return statuses;
    throw error;
  }
  const lines = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return statuses;
  const header = parseCsvLine(lines[0]).map((cell) => cell.trim());
  const urlIndex = header.indexOf("url");
  const statusIndex = header.indexOf("status");
  if (urlIndex < 0 || statusIndex < 0) return statuses;
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const url = normalizeUrl(cells[urlIndex]);
    const status = (cells[statusIndex] || "").trim();
    if (url && status) statuses.set(url, status);
  }
  return statuses;
}

function routeFor(job, page) {
  const external = detectExternalApply(page || {});
  if (external.offsite || external.applyUrl) return { kind: "external", external };
  const buttons = ((page && page.buttons) || []).join(" ").toLowerCase();
  if (/\beasy apply\b/.test(buttons) || job.easyApply === true) return { kind: "easy_apply", external };
  if (job.easyApply === false) return { kind: "external", external };
  return { kind: "unknown", external };
}

async function processJob(job, browser, options) {
  if (job.eligibility === "reject") {
    return { result: "skipped_rejected", reason: "Rejected by the job matcher.", job, actions: [], submitBlocked: true };
  }
  const linkedInPage = await browser.open(job.url);
  const route = routeFor(job, linkedInPage);
  if (route.kind === "unknown") {
    return {
      result: "application_stopped_unknown_question",
      finalUrl: linkedInPage.url || job.url,
      reason: "The page does not clearly say Easy Apply or Apply on company website.",
      job,
      actions: [],
      submitBlocked: true,
      logs: ["[stop] Apply type is ambiguous."],
    };
  }
  let destinationPage = linkedInPage;
  if (route.kind === "external") {
    if (!route.external.applyUrl) {
      return {
        result: "external_redirect_failed",
        finalUrl: linkedInPage.url || job.url,
        reason: "Apply on company website was detected, but no external URL was found. No other job was selected.",
        job,
        actions: [],
        submitBlocked: true,
        logs: ["[stop] external_redirect_failed — no external URL"],
      };
    }
    destinationPage = await browser.open(route.external.applyUrl);
  } else {
    destinationPage = await browser.openApplication(linkedInPage);
  }
  const outcome = reviewExternalJob({
    job,
    linkedInPage,
    destinationPage,
  }, { candidate: options.candidate || loadCandidate() });
  if (outcome.actions.some((action) => action.action === "submit")) {
    throw new Error("The filler returned a submit action.");
  }
  return outcome;
}

async function runQueue(options = {}) {
  const jobs = options.jobs || await loadShortlist(options.shortlistPath || SHORTLIST_PATH);
  const limit = Number.isFinite(options.limit) ? options.limit : Number.POSITIVE_INFINITY;
  const statuses = options.statuses || await recordedStatuses(options.csvPath || APPLICATIONS_PATH);
  const summary = [];
  let attempted = 0;
  for (const job of jobs) {
    if (attempted >= limit) break;
    const url = normalizeUrl(job.url);
    if (job.eligibility === "reject") {
      summary.push({ job, result: "skipped_rejected", reason: "Rejected by the job matcher." });
      continue;
    }
    const previous = statuses.get(url);
    if (previous) {
      summary.push({ job, result: "skipped_recorded", reason: `Already recorded as ${previous}.` });
      continue;
    }
    attempted += 1;
    if (!options.browser) {
      const preview = routeFor(job, {});
      summary.push({
        job,
        result: "queued",
        reason: preview.kind === "easy_apply" ? "Easy Apply is stored on the job." : "External company application is stored on the job.",
      });
      continue;
    }
    const outcome = await processJob(job, options.browser, options);
    summary.push(outcome);
    if (options.record !== false && outcome.result !== "queued" && outcome.result !== "skipped_rejected") {
      saveResult(outcome, { csvPath: options.csvPath, logPath: options.logPath });
      if (url) statuses.set(url, outcome.result);
    }
    if (STOP_RESULTS.has(outcome.result)) break;
  }
  return summary;
}

function printSummary(summary) {
  if (!summary.length) {
    console.log("No shortlisted jobs are waiting.");
    return;
  }
  for (const item of summary) {
    const job = item.job || {};
    const score = job.matchScore == null ? "" : `${String(job.matchScore).padStart(3, " ")}  `;
    console.log(`${score}${item.result}  ${job.jobTitle || "(no title)"} — ${job.company || "(no company)"}`);
    if (item.reason) console.log(`    ${item.reason}`);
  }
}

async function selfCheck() {
  const os = require("os");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "browser-runner-"));
  const csvPath = path.join(directory, "applications.csv");
  const logPath = path.join(directory, "external-apply.log");
  const candidate = loadCandidate();
  const eligibleExternal = {
    company: "Accenture in India",
    jobTitle: "Backend Developer - Java",
    url: "https://www.linkedin.com/jobs/view/4469241056/",
    eligibility: "eligible",
    matchScore: 74,
    easyApply: false,
  };
  const eligibleForm = {
    company: "Infosys",
    jobTitle: "Java Developer",
    url: "https://www.linkedin.com/jobs/view/4480476028/",
    eligibility: "eligible",
    matchScore: 97,
    easyApply: true,
  };
  const rejected = {
    company: "IBM",
    jobTitle: "Software Developer (Java Backend)",
    url: "https://www.linkedin.com/jobs/view/4488238521/",
    eligibility: "reject",
    matchScore: 34,
    easyApply: false,
  };
  const pages = {
    [eligibleExternal.url]: {
      url: eligibleExternal.url,
      text: "Responses managed off LinkedIn",
      buttons: ["Apply on company website"],
      links: [{ text: "Apply on company website", href: "https://www.accenture.com/in-en/careers/jobsearch" }],
    },
    "https://www.accenture.com/in-en/careers/jobsearch": {
      url: "https://www.accenture.com/in-en/careers/jobsearch",
      title: "Search Jobs | Accenture",
      text: "Search jobs at Accenture. There are currently no jobs available that match your search criteria.",
      listings: ["Other Role", "Another Role"],
      fields: [{ label: "Email", type: "email" }],
    },
    [eligibleForm.url]: {
      url: eligibleForm.url,
      text: "About the job",
      buttons: ["Easy Apply"],
    },
  };
  const formPage = {
    url: "https://www.linkedin.com/jobs/view/4480476028/apply",
    title: "Application",
    stage: "application",
    text: "Application form",
    buttons: ["Submit"],
    fields: [
      { label: "Email", type: "email", required: true },
      { label: "Phone", type: "tel", required: true },
      { label: "Do you require sponsorship?", type: "radio", required: true, options: ["Yes", "No"] },
    ],
  };
  const opened = [];
  const browser = {
    async open(url) {
      opened.push(url);
      return pages[url];
    },
    async openApplication() {
      opened.push("easy-apply-form");
      return formPage;
    },
  };
  const first = await runQueue({
    jobs: [rejected, eligibleExternal, eligibleForm],
    browser,
    candidate,
    record: true,
    csvPath,
    logPath,
    statuses: new Map(),
    limit: 3,
  });
  const results = first.map((item) => item.result);
  const openedRejected = opened.includes(rejected.url);
  const submitted = first.some((item) => (item.actions || []).some((action) => action.action === "submit"));
  if (openedRejected || submitted || results[0] !== "skipped_rejected" || results[1] !== "external_redirect_failed") {
    console.log(`FAIL first pass ${results.join(",")} opened=${opened.join("|")}`);
    process.exitCode = 1;
    return;
  }
  if (results[2] !== "application_stopped_unknown_question" || !opened.includes("easy-apply-form")) {
    console.log(`FAIL form stop ${results.join(",")}`);
    process.exitCode = 1;
    return;
  }
  const before = opened.length;
  const second = await runQueue({
    jobs: [eligibleExternal, eligibleForm],
    browser,
    candidate,
    record: true,
    csvPath,
    logPath,
    limit: 3,
  });
  if (opened.length !== before || second.some((item) => item.result !== "skipped_recorded")) {
    console.log(`FAIL retry ${second.map((item) => item.result).join(",")}`);
    process.exitCode = 1;
    return;
  }
  const queued = await runQueue({
    jobs: [eligibleForm, eligibleExternal, rejected],
    browser: null,
    limit: 1,
    statuses: new Map(),
  });
  if (queued.length !== 1 || queued[0].result !== "queued" || queued[0].job.url !== eligibleForm.url) {
    console.log("FAIL limit preview");
    process.exitCode = 1;
    return;
  }
  const fillerStillPlans = planApplication({ page: formPage, candidate });
  if (!fillerStillPlans.submitBlocked) {
    console.log("FAIL filler submit guard");
    process.exitCode = 1;
    return;
  }
  console.log("PASS runner skips rejects, records the external redirect, stops on the unknown question, and does not retry");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  const limit = readLimit(process.argv);
  if (Number.isNaN(limit) || limit < 1) {
    console.error("Use --limit with a positive number, for example: node automation/browser_runner.js --limit 3");
    process.exitCode = 1;
    return;
  }
  let jobs;
  try {
    jobs = await loadShortlist(SHORTLIST_PATH);
  } catch (error) {
    if (error.code === "ENOENT") {
      console.error("data/shortlisted-jobs.json is missing. Run: node automation/job_matcher.js");
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  const summary = await runQueue({ jobs, limit, browser: null, record: false });
  printSummary(summary);
  console.log("No browser session is attached. LinkedIn was not opened. Nothing was submitted.");
}

module.exports = { runQueue, processJob, routeFor };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
