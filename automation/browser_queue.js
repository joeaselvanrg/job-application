/**
 * Build the browser execution queue from the shortlist. Does not open a browser.
 *
 *   node automation/browser_queue.js
 */

const fs = require("fs/promises");
const path = require("path");

const { loadProcessedKeys, canonicalUrl } = require("./job_collector");

const ROOT = path.resolve(__dirname, "..");
const SHORTLIST_PATH = path.join(ROOT, "data", "shortlisted-jobs.json");
const OUTPUT_PATH = path.join(ROOT, "data", "browser-queue.json");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeKey(value) {
  return clean(value).replace(/\/+$/, "").toLowerCase();
}

function applicationType(job) {
  if (job.easyApply === true) return "easy_apply";
  if (job.externalApplyUrl || job.easyApply === false) return "external";
  return "unknown";
}

async function buildQueue(options = {}) {
  const shortlistPath = options.shortlistPath || SHORTLIST_PATH;
  const outputPath = options.outputPath || OUTPUT_PATH;
  const text = await fs.readFile(shortlistPath, "utf8");
  const parsed = JSON.parse(text);
  const jobs = Array.isArray(parsed) ? parsed : parsed.jobs;
  if (!Array.isArray(jobs)) throw new Error("shortlisted-jobs.json must contain a jobs array");
  const processed = await loadProcessedKeys(options.applicationsPath || APPLICATIONS_PATH);
  const queued = [];
  let skipped = 0;
  for (const job of jobs) {
    const url = canonicalUrl(job.url);
    const role = `${normalizeKey(job.company)}|${normalizeKey(job.jobTitle || job.title)}`;
    if ((url && processed.urls.has(normalizeKey(url))) || (role !== "|" && processed.roles.has(role))) {
      skipped += 1;
      continue;
    }
    queued.push({
      url,
      company: clean(job.company),
      title: clean(job.jobTitle || job.title),
      score: Number(job.matchScore) || 0,
      eligibility: job.eligibility || null,
      applicationType: applicationType(job),
      externalApplyUrl: canonicalUrl(job.externalApplyUrl || job.externalUrl) || null,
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
    console.log(`${String(job.priority).padStart(2, " ")}  ${String(job.score).padStart(3, " ")}  ${job.applicationType.padEnd(10, " ")}  ${job.title} — ${job.company}`);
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
      { company: "Infosys", jobTitle: "Java Developer", url: "https://example.test/jobs/1", matchScore: 97, eligibility: "eligible", easyApply: true },
      { company: "Done Co", jobTitle: "Done Role", url: "https://example.test/jobs/9", matchScore: 81, eligibility: "eligible", easyApply: false },
    ],
  }));
  await fs.writeFile(csvPath, "url,company,jobTitle,status\nhttps://example.test/jobs/9,Done Co,Done Role,login_required\n");
  const payload = await buildQueue({ shortlistPath, outputPath, applicationsPath: csvPath });
  if (payload.count !== 1 || payload.skipped !== 1 || payload.jobs[0].priority !== 1 || payload.jobs[0].applicationType !== "easy_apply") {
    console.log(`FAIL queue ${JSON.stringify(payload.jobs)}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS queue skips attempted jobs and keeps Easy Apply priority");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  printQueue(await buildQueue());
}

module.exports = { buildQueue };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
