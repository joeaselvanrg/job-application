/**
 * Build the apply queue (data/browser-queue.json) from the shortlist. Jobs
 * that already have an outcome in applications.csv or data/job-history.json
 * on any platform are skipped. Does not open a browser.
 *
 *   node automation/browser_queue.js
 *   node automation/browser_queue.js --retry   (re-queue login/redirect failures)
 */

const fs = require("fs/promises");
const path = require("path");

const { clean, canonicalUrl } = require("./lib/job_identity");
const { loadProcessedKeys } = require("./application/application_logger");

const ROOT = path.resolve(__dirname, "..");
const SHORTLIST_PATH = path.join(ROOT, "data", "shortlisted-jobs.json");
const OUTPUT_PATH = path.join(ROOT, "data", "browser-queue.json");

function applicationType(job) {
  if (job.applicationType) return job.applicationType;
  if (job.easyApply === true) return "easy_apply";
  if (job.externalApplyUrl || job.easyApply === false) return "external";
  return "unknown";
}

async function buildQueue(options = {}) {
  const shortlistPath = options.shortlistPath || SHORTLIST_PATH;
  const outputPath = options.outputPath || OUTPUT_PATH;
  const parsed = JSON.parse(await fs.readFile(shortlistPath, "utf8"));
  const jobs = Array.isArray(parsed) ? parsed : parsed.jobs;
  if (!Array.isArray(jobs)) throw new Error("shortlisted-jobs.json must contain a jobs array");
  const processed = await loadProcessedKeys({
    applicationsPath: options.applicationsPath,
    historyPath: options.historyPath,
    retry: options.retry === true,
  });
  const queued = [];
  let skipped = 0;
  for (const job of jobs) {
    if (processed.has(job)) {
      skipped += 1;
      continue;
    }
    const title = clean(job.jobTitle || job.title);
    queued.push({
      platform: job.platform || null,
      jobId: job.jobId || null,
      url: canonicalUrl(job.url),
      company: clean(job.company),
      jobTitle: title,
      title,
      location: clean(job.location),
      experienceRequirement: clean(job.experienceRequirement),
      score: Number(job.matchScore) || 0,
      matchScore: Number(job.matchScore) || 0,
      eligibility: job.eligibility || null,
      applicationType: applicationType(job),
      easyApply: typeof job.easyApply === "boolean" ? job.easyApply : null,
      externalApplyUrl: clean(job.externalApplyUrl || job.externalUrl) || null,
      dateDiscovered: job.dateDiscovered || null,
      priority: queued.length + 1,
    });
  }
  const payload = {
    generatedAt: new Date().toISOString(),
    count: queued.length,
    skipped,
    jobs: queued,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function printQueue(payload) {
  console.log(`Queued ${payload.count} jobs. Skipped ${payload.skipped} already attempted.`);
  for (const job of payload.jobs) {
    console.log(`${String(job.priority).padStart(2, " ")}  ${String(job.score).padStart(3, " ")}  ${String(job.platform || "").padEnd(8, " ")}  ${job.applicationType.padEnd(10, " ")}  ${job.title} — ${job.company}`);
  }
  console.log("Wrote data/browser-queue.json");
  console.log("No browser was opened.");
}

async function selfCheck() {
  const os = require("os");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "browser-queue-"));
  const shortlistPath = path.join(directory, "shortlisted-jobs.json");
  const outputPath = path.join(directory, "browser-queue.json");
  const csvPath = path.join(directory, "applications.csv");
  await fs.writeFile(shortlistPath, JSON.stringify({
    jobs: [
      { platform: "linkedin", company: "Sample Systems", jobTitle: "Java Developer", url: "https://www.linkedin.com/jobs/view/4000000401/", matchScore: 97, eligibility: "eligible", easyApply: true },
      { company: "Done Co", jobTitle: "Done Role", url: "https://example.test/jobs/9", matchScore: 81, eligibility: "eligible", easyApply: false },
      { platform: "indeed", company: "Applied Co", jobTitle: "Backend Developer", url: "https://in.indeed.com/viewjob?jk=abcdef0123456789", matchScore: 80, eligibility: "eligible" },
    ],
  }));
  await fs.writeFile(csvPath, [
    "url,company,jobTitle,status",
    "https://example.test/jobs/9,Done Co,Done Role,login_required",
    "https://www.naukri.com/job-listings-backend-developer-applied-co-kochi-181225900002,Applied Co Pvt Ltd,Backend Developer,submitted",
  ].join("\n"));
  const payload = await buildQueue({ shortlistPath, outputPath, applicationsPath: csvPath, historyPath: null });
  const retry = await buildQueue({ shortlistPath, outputPath, applicationsPath: csvPath, historyPath: null, retry: true });
  const failures = [];
  if (payload.count !== 1 || payload.skipped !== 2 || payload.jobs[0].priority !== 1 || payload.jobs[0].applicationType !== "easy_apply") {
    failures.push(`queue ${JSON.stringify(payload.jobs)}`);
  }
  if (retry.count !== 2 || retry.jobs.some((job) => job.company === "Applied Co")) failures.push("retry should re-queue login_required but never a submitted job on another platform");
  if (failures.length) {
    failures.forEach((failure) => console.log(`FAIL ${failure}`));
    process.exitCode = 1;
    return;
  }
  console.log("PASS queue skips attempted jobs (also across platforms) and keeps Easy Apply priority");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  printQueue(await buildQueue({ retry: process.argv.includes("--retry") }));
}

module.exports = { buildQueue };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
