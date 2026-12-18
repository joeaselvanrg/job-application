/**
 * Normalize discovered jobs for matching. The only automatic source is
 * data/discovered-jobs.json, written by npm run discover; there is no static
 * job list. A file you collected yourself can be added with --import.
 * Duplicates (same platform job ID, canonical URL, or company + title) and
 * jobs that already have an outcome in applications.csv or
 * data/job-history.json are removed. Does not open a browser.
 *
 *   node automation/job_collector.js
 *   node automation/job_collector.js --import my-jobs.json
 *   node automation/job_collector.js --retry
 */

const fs = require("fs/promises");
const path = require("path");

const { clean, canonicalUrl, dedupeByKeys, jobIdFromUrl, platformFromUrl } = require("./lib/job_identity");
const { loadProcessedKeys } = require("./application/application_logger");

const ROOT = path.resolve(__dirname, "..");
const DISCOVERED_PATH = path.join(ROOT, "data", "discovered-jobs.json");
const OUTPUT_PATH = path.join(ROOT, "data", "jobs.json");
const UNVERIFIED = new Set(["job_url_redirected", "job_identity_mismatch", "job_expired", "already_applied", "job_page_unverified", "error", "captcha_detected", "login_required"]);

async function readJsonList(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    if (!text.trim()) return [];
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.jobs)) return parsed.jobs;
    return [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function normalizeJob(job) {
  if (!job || typeof job !== "object") return null;
  const company = clean(job.company);
  const jobTitle = clean(job.jobTitle || job.title);
  const rawUrl = clean(job.url || job.jobUrl);
  const url = canonicalUrl(rawUrl);
  if (!company && !jobTitle && !url) return null;
  const platform = clean(job.platform) || (url ? platformFromUrl(url) : "") || null;
  return {
    platform,
    jobId: clean(job.jobId) || (url ? jobIdFromUrl(url, platform) : "") || null,
    company,
    jobTitle,
    location: clean(job.location),
    url,
    experienceRequirement: clean(job.experienceRequirement || job.experience),
    technologies: Array.isArray(job.technologies) ? job.technologies.map(clean).filter(Boolean) : [],
    easyApply: typeof job.easyApply === "boolean" ? job.easyApply : null,
    externalApplyUrl: clean(job.externalApplyUrl || job.externalUrl) || null,
    applicationType: clean(job.applicationType) || null,
    postedAt: clean(job.postedAt || job.postedText) || null,
    dateDiscovered: clean(job.dateDiscovered) || null,
    detailStatus: clean(job.detailStatus) || null,
  };
}

async function collectJobs(options = {}) {
  const sourcePaths = options.sourcePaths || [DISCOVERED_PATH, ...(options.importPaths || [])];
  const outputPath = options.outputPath || OUTPUT_PATH;
  const lists = await Promise.all(sourcePaths.map((filePath) => readJsonList(filePath)));
  const normalized = lists.flat().map(normalizeJob).filter(Boolean);
  const verified = normalized.filter((job) => !UNVERIFIED.has(job.detailStatus));
  const { unique, removed } = dedupeByKeys(verified);
  const processed = await loadProcessedKeys({
    applicationsPath: options.applicationsPath,
    historyPath: options.historyPath,
    retry: options.retry === true,
  });
  const jobs = [];
  let removedProcessed = 0;
  for (const job of unique) {
    if (processed.has(job)) {
      removedProcessed += 1;
      continue;
    }
    jobs.push(job);
  }
  const payload = {
    generatedAt: new Date().toISOString(),
    count: jobs.length,
    removedDuplicates: removed,
    removedUnverified: normalized.length - verified.length,
    removedProcessed,
    jobs,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function readImports(argv) {
  const paths = [];
  argv.forEach((arg, index) => {
    if (arg === "--import" && argv[index + 1]) paths.push(path.resolve(argv[index + 1]));
    if (arg.startsWith("--import=")) paths.push(path.resolve(arg.slice("--import=".length)));
  });
  return paths;
}

function printCollection(payload) {
  console.log(`Collected ${payload.count} jobs. Duplicates removed ${payload.removedDuplicates}. Unverified job pages removed ${payload.removedUnverified}. Already processed ${payload.removedProcessed}.`);
  console.log("Wrote data/jobs.json");
  console.log("No browser was opened.");
}

async function selfCheck() {
  const os = require("os");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "job-collector-"));
  const sourcePath = path.join(directory, "source.json");
  const outputPath = path.join(directory, "jobs.json");
  const csvPath = path.join(directory, "applications.csv");
  await fs.writeFile(sourcePath, JSON.stringify({ jobs: [
    { platform: "linkedin", company: " Example ", jobTitle: "Java Developer", location: "Kochi", url: "https://www.linkedin.com/jobs/view/4000000301/?trk=abc", experienceRequirement: " 1-2 years " },
    { platform: "naukri", company: "Example Pvt Ltd", title: "Java Developer", location: "Kochi", url: "https://www.naukri.com/job-listings-java-developer-example-kochi-1-to-3-years-181225900001" },
    { company: "Done Co", jobTitle: "Done Role", url: "https://example.test/jobs/9", experienceRequirement: "3+ years" },
    { platform: "linkedin", company: "Moved Co", jobTitle: "Java Developer", url: "https://www.linkedin.com/jobs/view/4000000302/", detailStatus: "job_url_redirected" },
  ] }));
  await fs.writeFile(csvPath, "url,company,jobTitle,status\nhttps://example.test/jobs/9,Done Co,Done Role,external_redirect_failed\n");
  const payload = await collectJobs({ sourcePaths: [sourcePath], outputPath, applicationsPath: csvPath, historyPath: null });
  const failures = [];
  if (payload.count !== 1 || payload.removedDuplicates !== 1 || payload.removedProcessed !== 1 || payload.removedUnverified !== 1) {
    failures.push(`counts ${payload.count} ${payload.removedDuplicates} ${payload.removedProcessed} ${payload.removedUnverified}`);
  }
  if (payload.jobs[0] && (payload.jobs[0].experienceRequirement !== "1-2 years" || payload.jobs[0].url !== "https://www.linkedin.com/jobs/view/4000000301" || payload.jobs[0].jobId !== "4000000301")) {
    failures.push(`normalized ${JSON.stringify(payload.jobs[0])}`);
  }
  if (failures.length) {
    failures.forEach((failure) => console.log(`FAIL ${failure}`));
    process.exitCode = 1;
    return;
  }
  console.log("PASS collector normalizes, dedupes across platforms, drops unverified and processed jobs");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  printCollection(await collectJobs({ importPaths: readImports(process.argv), retry: process.argv.includes("--retry") }));
}

module.exports = { collectJobs, normalizeJob, canonicalUrl };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
