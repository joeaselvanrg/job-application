/**
 * Terminal matcher. Reads profile.json and data/jobs.json, applies the experience
 * hard filter from the root scorer, and writes data/shortlisted-jobs.json.
 * It does not open a browser and does not change a LinkedIn profile.
 *
 *   node automation/job_matcher.js
 */

const fs = require("fs/promises");
const path = require("path");

const { scoreJob, candidateYears, preferredPlaces } = require("../job_matcher");

const ROOT = path.resolve(__dirname, "..");
const PROFILE_PATH = path.join(ROOT, "profile.json");
const INSTRUCTIONS_PATH = path.join(ROOT, "instructions.md");
const JOBS_PATH = path.join(ROOT, "data", "jobs.json");
const SHORTLIST_PATH = path.join(ROOT, "data", "shortlisted-jobs.json");
const SHORTLIST_LIMIT = 20;

function normalizeKey(value) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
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

async function readText(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function buildShortlist(options = {}) {
  const profilePath = options.profilePath || PROFILE_PATH;
  const jobsPath = options.jobsPath || JOBS_PATH;
  const instructionsPath = options.instructionsPath || INSTRUCTIONS_PATH;
  const outputPath = options.outputPath || SHORTLIST_PATH;
  const [profileText, jobsText, instructions] = await Promise.all([
    fs.readFile(profilePath, "utf8"),
    fs.readFile(jobsPath, "utf8"),
    readText(instructionsPath),
  ]);
  const profile = JSON.parse(profileText);
  const parsedJobs = JSON.parse(jobsText);
  const jobs = Array.isArray(parsedJobs) ? parsedJobs : parsedJobs.jobs;
  if (!Array.isArray(jobs)) throw new Error("data/jobs.json must be a list of job objects");

  const { unique, removed } = dedupeJobs(jobs);
  const years = candidateYears(profile);
  const { places, allowRemote } = preferredPlaces(instructions);
  const scored = await Promise.all(unique.map(async (job) => {
    const result = scoreJob(job, years, places, allowRemote);
    return {
      ...job,
      eligibility: result.eligibility === "reject" ? "rejected" : result.eligibility,
      experienceMatch: result.experienceMatch,
      matchScore: result.score,
      reason: result.reason,
    };
  }));
  const rejected = scored.filter((job) => job.eligibility === "rejected");
  const shortlisted = scored
    .map((job, index) => ({ job, index }))
    .filter(({ job }) => job.eligibility === "eligible" || job.eligibility === "stretch")
    .sort(compareShortlist)
    .slice(0, options.limit || SHORTLIST_LIMIT)
    .map(({ job }) => job);
  const payload = {
    generatedAt: new Date().toISOString(),
    rejected: rejected.length,
    duplicatesRemoved: removed,
    jobs: shortlisted,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function compareShortlist(a, b) {
  const rank = { eligible: 0, stretch: 1 };
  const category = rank[a.job.eligibility] - rank[b.job.eligibility];
  if (category !== 0) return category;
  const score = Number(b.job.matchScore) - Number(a.job.matchScore);
  if (score !== 0) return score;
  return a.index - b.index;
}

function printShortlist(payload) {
  console.log(`Shortlisted ${payload.jobs.length} jobs. Rejected ${payload.rejected}. Duplicates removed ${payload.duplicatesRemoved}. Limit ${SHORTLIST_LIMIT}.`);
  for (const job of payload.jobs) {
    console.log(`${String(job.matchScore).padStart(3, " ")}  ${job.eligibility.padEnd(9, " ")}  ${job.jobTitle} — ${job.company}`);
  }
  console.log("Wrote data/shortlisted-jobs.json");
  console.log("No browser was opened.");
}

async function selfCheck() {
  const directory = await fs.mkdtemp(path.join(require("os").tmpdir(), "job-matcher-"));
  const jobsPath = path.join(directory, "jobs.json");
  const outputPath = path.join(directory, "shortlisted-jobs.json");
  const jobs = [
    {
      company: "Example",
      jobTitle: "Java Developer",
      location: "Kochi, India",
      url: "https://example.test/jobs/1/",
      experienceRequirement: "1-2 years",
      technologies: ["Java", "Spring Boot", "backend"],
      easyApply: true,
    },
    {
      company: "Example",
      jobTitle: "Java Developer",
      location: "Kochi, India",
      url: "https://example.test/jobs/1",
      experienceRequirement: "1-2 years",
      technologies: ["Java"],
      easyApply: true,
    },
    {
      company: "Senior Co",
      jobTitle: "Java Developer",
      location: "Kochi, India",
      url: "https://example.test/jobs/2",
      experienceRequirement: "10+ years",
      technologies: ["Java", "Spring Boot"],
      easyApply: false,
    },
  ];
  await fs.writeFile(jobsPath, JSON.stringify(jobs));
  const payload = await buildShortlist({
    jobsPath,
    outputPath,
    profilePath: PROFILE_PATH,
    instructionsPath: INSTRUCTIONS_PATH,
  });
  const titles = payload.jobs.map((job) => job.url);
  if (payload.jobs.length !== 1 || payload.rejected !== 1 || payload.duplicatesRemoved !== 1) {
    console.log(`FAIL shortlist counts ${payload.jobs.length} ${payload.rejected} ${payload.duplicatesRemoved}`);
    process.exitCode = 1;
    return;
  }
  if (payload.jobs[0].eligibility !== "eligible" || titles.some((url) => url.includes("/jobs/2"))) {
    console.log("FAIL rejected or duplicate job was shortlisted");
    process.exitCode = 1;
    return;
  }
  const ordered = [
    { job: { eligibility: "stretch", matchScore: 74, jobTitle: "first stretch" }, index: 0 },
    { job: { eligibility: "eligible", matchScore: 67, jobTitle: "lower eligible" }, index: 1 },
    { job: { eligibility: "eligible", matchScore: 97, jobTitle: "top eligible" }, index: 2 },
    { job: { eligibility: "stretch", matchScore: 74, jobTitle: "second stretch" }, index: 3 },
    { job: { eligibility: "eligible", matchScore: 81, jobTitle: "mid eligible" }, index: 4 },
  ].sort(compareShortlist).map((item) => item.job.matchScore + item.job.eligibility);
  const expectedOrder = ["97eligible", "81eligible", "67eligible", "74stretch", "74stretch"];
  if (ordered.join(",") !== expectedOrder.join(",")) {
    console.log(`FAIL sort order ${ordered.join(",")}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS shortlist keeps one eligible job and drops the duplicate and the 10+ year role");
  console.log("Self-check passed. No browser was opened.");
}

async function main() {
  if (process.argv.includes("--self-check")) {
    await selfCheck();
    return;
  }
  const payload = await buildShortlist();
  printShortlist(payload);
}

module.exports = { buildShortlist, dedupeJobs };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
