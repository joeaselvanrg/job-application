/**
 * Normalize discovered jobs in the terminal. Does not open a browser.
 *
 *   node automation/job_collector.js
 */

const fs = require("fs/promises");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SOURCE_PATHS = [path.join(ROOT, "jobs.json"), path.join(ROOT, "data", "jobs.json")];
const OUTPUT_PATH = path.join(ROOT, "data", "jobs.json");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function canonicalUrl(value) {
  const text = clean(value);
  if (!text) return "";
  try {
    const parsed = new URL(text);
    parsed.hash = "";
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin}${pathname}${parsed.search}`;
  } catch (error) {
    return text.replace(/\/+$/, "");
  }
}

function normalizeKey(value) {
  return clean(value).replace(/\/+$/, "").toLowerCase();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const source = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') inQuotes = false;
      else cell += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((item) => item.some((value) => String(value).trim()));
  if (filled.length < 2) return [];
  const header = filled[0].map((value) => value.trim());
  return filled.slice(1).map((item) => {
    const record = {};
    header.forEach((key, index) => {
      record[key] = clean(item[index]);
    });
    return record;
  });
}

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

async function loadProcessedKeys(csvPath = APPLICATIONS_PATH) {
  let text = "";
  try {
    text = await fs.readFile(csvPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { urls: new Set(), roles: new Set() };
    throw error;
  }
  const urls = new Set();
  const roles = new Set();
  for (const row of parseCsv(text)) {
    if (!clean(row.status)) continue;
    const url = canonicalUrl(row.url);
    if (url) urls.add(normalizeKey(url));
    const role = `${normalizeKey(row.company)}|${normalizeKey(row.jobTitle || row.title)}`;
    if (role !== "|") roles.add(role);
  }
  return { urls, roles };
}

function normalizeJob(job) {
  if (!job || typeof job !== "object") return null;
  const company = clean(job.company);
  const jobTitle = clean(job.jobTitle || job.title);
  const url = canonicalUrl(job.url);
  if (!company && !jobTitle && !url) return null;
  return {
    company,
    jobTitle,
    location: clean(job.location),
    url,
    experienceRequirement: clean(job.experienceRequirement || job.experience),
    technologies: Array.isArray(job.technologies) ? job.technologies.map(clean).filter(Boolean) : [],
    easyApply: typeof job.easyApply === "boolean" ? job.easyApply : null,
    platform: clean(job.platform) || null,
    externalApplyUrl: canonicalUrl(job.externalApplyUrl || job.externalUrl) || null,
  };
}

function dedupeJobs(jobs) {
  const seenUrls = new Set();
  const seenRoles = new Set();
  const unique = [];
  let removed = 0;
  for (const job of jobs) {
    const url = normalizeKey(job.url);
    const role = `${normalizeKey(job.company)}|${normalizeKey(job.jobTitle)}`;
    if ((url && seenUrls.has(url)) || (role !== "|" && seenRoles.has(role))) {
      removed += 1;
      continue;
    }
    if (url) seenUrls.add(url);
    if (role !== "|") seenRoles.add(role);
    unique.push(job);
  }
  return { unique, removed };
}

async function collectJobs(options = {}) {
  const sourcePaths = options.sourcePaths || SOURCE_PATHS;
  const outputPath = options.outputPath || OUTPUT_PATH;
  const lists = await Promise.all(sourcePaths.map((filePath) => readJsonList(filePath)));
  const normalized = lists.flat().map(normalizeJob).filter(Boolean);
  const { unique, removed } = dedupeJobs(normalized);
  const processed = await loadProcessedKeys(options.applicationsPath || APPLICATIONS_PATH);
  const jobs = [];
  let removedProcessed = 0;
  for (const job of unique) {
    const url = normalizeKey(job.url);
    const role = `${normalizeKey(job.company)}|${normalizeKey(job.jobTitle)}`;
    if ((url && processed.urls.has(url)) || (role !== "|" && processed.roles.has(role))) {
      removedProcessed += 1;
      continue;
    }
    jobs.push(job);
  }
  const payload = {
    generatedAt: new Date().toISOString(),
    count: jobs.length,
    removedDuplicates: removed,
    removedProcessed,
    jobs,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function printCollection(payload) {
  console.log(`Collected ${payload.count} jobs. Duplicates removed ${payload.removedDuplicates}. Already processed ${payload.removedProcessed}.`);
  console.log("Wrote data/jobs.json");
  console.log("No browser was opened.");
}

async function selfCheck() {
  const os = require("os");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "job-collector-"));
  const sourcePath = path.join(directory, "source.json");
  const outputPath = path.join(directory, "jobs.json");
  const csvPath = path.join(directory, "applications.csv");
  await fs.writeFile(sourcePath, JSON.stringify([
    { company: " Example ", jobTitle: "Java Developer", location: "Kochi", url: "https://example.test/jobs/1/", experienceRequirement: " 1-2 years " },
    { company: "Example", title: "Java Developer", location: "Kochi", url: "https://example.test/jobs/1" },
    { company: "Done Co", jobTitle: "Done Role", url: "https://example.test/jobs/9", experienceRequirement: "3+ years" },
  ]));
  await fs.writeFile(csvPath, "url,company,jobTitle,status\nhttps://example.test/jobs/9,Done Co,Done Role,external_redirect_failed\n");
  const payload = await collectJobs({ sourcePaths: [sourcePath], outputPath, applicationsPath: csvPath });
  if (payload.count !== 1 || payload.removedDuplicates !== 1 || payload.removedProcessed !== 1) {
    console.log(`FAIL collector ${payload.count} ${payload.removedDuplicates} ${payload.removedProcessed}`);
    process.exitCode = 1;
    return;
  }
  if (payload.jobs[0].experienceRequirement !== "1-2 years" || payload.jobs[0].url !== "https://example.test/jobs/1") {
    console.log("FAIL normalized fields");
    process.exitCode = 1;
    return;
  }
  console.log("PASS collector normalizes, dedupes, and drops processed jobs");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  printCollection(await collectJobs());
}

module.exports = { collectJobs, loadProcessedKeys, canonicalUrl };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
