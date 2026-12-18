/**
 * Application tracking: applications.csv (one row per job, newest status)
 * and data/job-history.json (every job seen on any platform, so the same job
 * found on another platform is never applied to twice).
 */

const fs = require("fs/promises");
const path = require("path");

const { parseCsv, toCsv } = require("../lib/csv");
const { clean, canonicalUrl, jobIdFromUrl, jobKeys, platformFromUrl } = require("../lib/job_identity");

const ROOT = path.resolve(__dirname, "..", "..");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");
const HISTORY_PATH = path.join(ROOT, "data", "job-history.json");
const LOG_PATH = path.join(ROOT, "logs", "applications.log");

const CSV_HEADER = [
  "timestamp",
  "platform",
  "company",
  "jobTitle",
  "jobId",
  "jobUrl",
  "location",
  "experienceRequirement",
  "score",
  "applicationType",
  "status",
  "dateDiscovered",
  "dateApplied",
  "finalUrl",
  "reason",
];

const SUBMITTED_STATUSES = new Set(["submitted", "application_submitted", "already_applied"]);
const RETRYABLE_STATUSES = new Set([
  "login_required",
  "captcha_detected",
  "error",
  "application_started",
  "job_url_redirected",
  "browser_closed",
  "application_stopped_unknown_question",
  "resume_selection_required",
  "consent_required",
]);
const UNPROCESSED_STATUSES = new Set(["", "discovered", "shortlisted", "queued"]);
const HISTORY_FIELDS = [
  "platform",
  "jobId",
  "url",
  "company",
  "jobTitle",
  "location",
  "experienceRequirement",
  "applicationType",
  "externalApplyUrl",
  "easyApply",
  "technologies",
  "description",
  "searchQuery",
  "matchScore",
  "eligibility",
  "postedAt",
  "detailsFetchedAt",
  "detailStatus",
];

async function readText(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function normalizeRow(row = {}) {
  const jobUrl = clean(row.jobUrl || row.url);
  const platform = clean(row.platform) || (jobUrl ? platformFromUrl(jobUrl) || "" : "");
  return {
    timestamp: clean(row.timestamp),
    platform,
    company: clean(row.company),
    jobTitle: clean(row.jobTitle || row.title),
    jobId: clean(row.jobId) || (jobUrl ? jobIdFromUrl(jobUrl, platform || null) : ""),
    jobUrl,
    location: clean(row.location),
    experienceRequirement: clean(row.experienceRequirement),
    score: clean(row.score ?? row.matchScore),
    applicationType: clean(row.applicationType),
    status: clean(row.status),
    dateDiscovered: clean(row.dateDiscovered),
    dateApplied: clean(row.dateApplied),
    finalUrl: clean(row.finalUrl || row.currentUrl),
    reason: clean(row.reason),
  };
}

async function readApplications(csvPath = APPLICATIONS_PATH) {
  return parseCsv(await readText(csvPath)).map(normalizeRow);
}

async function writeApplications(rows, csvPath = APPLICATIONS_PATH) {
  await fs.mkdir(path.dirname(csvPath), { recursive: true });
  await fs.writeFile(csvPath, `${toCsv(CSV_HEADER, rows.map(normalizeRow))}\n`, "utf8");
}

function hasValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && String(value).trim() !== "";
}

class JobHistory {
  constructor(filePath, jobs = []) {
    this.path = filePath;
    this.jobs = jobs;
    this.reindex();
  }

  static async load(filePath = HISTORY_PATH) {
    const text = await readText(filePath);
    let jobs = [];
    if (text.trim()) {
      const parsed = JSON.parse(text);
      jobs = Array.isArray(parsed) ? parsed : Array.isArray(parsed.jobs) ? parsed.jobs : [];
    }
    return new JobHistory(filePath, jobs);
  }

  reindex() {
    this.byKey = new Map();
    for (const record of this.jobs) {
      for (const key of jobKeys(record)) if (!this.byKey.has(key)) this.byKey.set(key, record);
    }
  }

  find(job) {
    for (const key of jobKeys(job)) {
      if (this.byKey.has(key)) return this.byKey.get(key);
    }
    return null;
  }

  upsert(job, patch = {}) {
    const now = new Date().toISOString();
    let record = this.find(job);
    if (!record) {
      record = { status: "discovered", dateDiscovered: job.dateDiscovered || now };
      this.jobs.push(record);
    }
    for (const field of HISTORY_FIELDS) {
      const value = field === "jobTitle" ? job.jobTitle || job.title : field === "url" ? job.url || job.jobUrl : field === "matchScore" ? job.matchScore ?? job.score : job[field];
      if (hasValue(value)) record[field] = value;
    }
    if (record.url) record.url = canonicalUrl(record.url);
    if (!record.platform && record.url) record.platform = platformFromUrl(record.url);
    if (!record.jobId && record.url) record.jobId = jobIdFromUrl(record.url, record.platform) || undefined;
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) record[key] = value;
    }
    record.lastUpdatedAt = now;
    for (const key of jobKeys(record)) if (!this.byKey.has(key)) this.byKey.set(key, record);
    return record;
  }

  async save() {
    if (!this.path) return;
    await fs.mkdir(path.dirname(this.path), { recursive: true });
    await fs.writeFile(this.path, `${JSON.stringify({ updatedAt: new Date().toISOString(), count: this.jobs.length, jobs: this.jobs }, null, 2)}\n`, "utf8");
  }
}

function isProcessedStatus(status, retry = false) {
  const value = clean(status);
  if (UNPROCESSED_STATUSES.has(value)) return false;
  if (retry && RETRYABLE_STATUSES.has(value)) return false;
  return true;
}

/**
 * Keys of every job that already has an outcome. By default any recorded
 * status blocks the job from being queued again; retry=true re-allows
 * transient statuses such as login_required or job_url_redirected.
 */
async function loadProcessedKeys(options = {}) {
  const csvPath = options.applicationsPath || options.csvPath || APPLICATIONS_PATH;
  const historyPath = options.historyPath === undefined ? HISTORY_PATH : options.historyPath;
  const retry = options.retry === true;
  const statusByKey = new Map();
  const add = (job, status) => {
    if (!isProcessedStatus(status, retry)) return;
    for (const key of jobKeys(job)) if (!statusByKey.has(key)) statusByKey.set(key, clean(status));
  };
  for (const row of await readApplications(csvPath)) add({ ...row, url: row.jobUrl }, row.status);
  if (historyPath) {
    const history = await JobHistory.load(historyPath);
    for (const record of history.jobs) add(record, record.status);
  }
  return {
    statusByKey,
    statusOf(job) {
      for (const key of jobKeys(job)) if (statusByKey.has(key)) return statusByKey.get(key);
      return null;
    },
    has(job) {
      return this.statusOf(job) !== null;
    },
  };
}

function reviewForHistory(review) {
  if (!review) return undefined;
  return {
    decision: review.decision || null,
    applicationUrl: review.applicationUrl || null,
    resume: review.resume || null,
    finalButton: review.finalButton || null,
    entered: (review.entered || []).map((answer) => ({ label: answer.label, value: answer.display || answer.value })),
    prefilled: (review.prefilled || []).map((answer) => ({ label: answer.label, value: answer.value })),
    unanswered: (review.unanswered || []).map((answer) => ({ label: answer.label, reason: answer.reason })),
  };
}

async function recordOutcome(job, outcome, options = {}) {
  const now = new Date().toISOString();
  const status = clean(outcome.result) || "error";
  const submitted = status === "submitted";
  const historyPath = options.historyPath === undefined ? HISTORY_PATH : options.historyPath;
  const history = options.history || (historyPath ? await JobHistory.load(historyPath) : null);
  const url = job.url || job.jobUrl || "";
  let record = null;
  if (history) {
    const existing = history.find(job);
    record = history.upsert(job, {
      status,
      finalUrl: outcome.finalUrl || undefined,
      reason: outcome.reason || undefined,
      applicationType: outcome.applicationType || undefined,
      dateApplied: submitted ? now : undefined,
      lastReview: reviewForHistory(outcome.review),
      attempts: status === "application_started" ? ((existing && existing.attempts) || 0) + 1 : undefined,
    });
    if (options.saveHistory !== false) await history.save();
  }

  const csvPath = options.csvPath || APPLICATIONS_PATH;
  const rows = await readApplications(csvPath);
  const next = normalizeRow({
    timestamp: now,
    platform: job.platform || platformFromUrl(url) || "",
    company: job.company,
    jobTitle: job.jobTitle || job.title,
    jobId: job.jobId,
    jobUrl: canonicalUrl(url),
    location: job.location,
    experienceRequirement: job.experienceRequirement,
    score: job.score ?? job.matchScore,
    applicationType: outcome.applicationType || job.applicationType,
    status,
    dateDiscovered: (record && record.dateDiscovered) || job.dateDiscovered,
    dateApplied: submitted ? now : "",
    finalUrl: outcome.finalUrl,
    reason: outcome.reason,
  });
  const keys = jobKeys({ ...next, url: next.jobUrl }).filter((key) => !key.startsWith("role:"));
  const index = rows.findIndex((row) => jobKeys({ ...row, url: row.jobUrl }).some((key) => keys.includes(key)));
  if (index >= 0) {
    const merged = { ...rows[index] };
    for (const column of CSV_HEADER) {
      if (column === "status" || column === "timestamp" || hasValue(next[column])) merged[column] = next[column];
    }
    if (!next.reason && status !== rows[index].status) merged.reason = "";
    rows[index] = merged;
  } else {
    rows.push(next);
  }
  await writeApplications(rows, csvPath);

  const logPath = options.logPath === undefined ? LOG_PATH : options.logPath;
  if (logPath) {
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.appendFile(logPath, `${now} ${status} ${next.platform} ${next.jobUrl} ${next.finalUrl} ${next.reason}\n`, "utf8");
  }
  return rows[index >= 0 ? index : rows.length - 1];
}

async function recordDiscovered(jobs, options = {}) {
  const history = options.history || await JobHistory.load(options.historyPath === undefined ? HISTORY_PATH : options.historyPath);
  const now = new Date().toISOString();
  for (const job of jobs) {
    const existing = history.find(job);
    const keep = existing && isProcessedStatus(existing.status);
    history.upsert(job, { status: keep ? existing.status : job.status || "discovered", lastSeenAt: now });
  }
  await history.save();
  return history;
}

module.exports = {
  APPLICATIONS_PATH,
  HISTORY_PATH,
  LOG_PATH,
  CSV_HEADER,
  SUBMITTED_STATUSES,
  RETRYABLE_STATUSES,
  UNPROCESSED_STATUSES,
  normalizeRow,
  readApplications,
  writeApplications,
  JobHistory,
  isProcessedStatus,
  loadProcessedKeys,
  recordOutcome,
  recordDiscovered,
};
