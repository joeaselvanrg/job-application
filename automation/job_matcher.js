/**
 * Terminal matcher. Reads profile.json and data/jobs.json, applies the experience
 * and seniority hard filters from the root scorer, and writes
 * data/shortlisted-jobs.json. Jobs whose page has not been read yet
 * (card_only) wait for the next discovery run instead of being guessed.
 * It does not open a browser and does not change a LinkedIn profile.
 *
 *   node automation/job_matcher.js
 */

const fs = require("fs/promises");
const path = require("path");

const { scoreJob, candidateYears, preferredPlaces } = require("../job_matcher");
const { dedupeByKeys } = require("./lib/job_identity");
const { JobHistory, HISTORY_PATH, UNPROCESSED_STATUSES } = require("./application/application_logger");

const ROOT = path.resolve(__dirname, "..");
const PROFILE_PATH = path.join(ROOT, "profile.json");
const INSTRUCTIONS_PATH = path.join(ROOT, "instructions.md");
const JOBS_PATH = path.join(ROOT, "data", "jobs.json");
const SHORTLIST_PATH = path.join(ROOT, "data", "shortlisted-jobs.json");
const SHORTLIST_LIMIT = 20;

const JAVA_TITLE = /\b(java|spring|j2ee)\b/i;
const GENERIC_SOFTWARE_TITLE = /\b(software|backend|back[- ]end|developer|programmer|sde|swe|application engineer)\b/i;
const OTHER_FOCUS = /\b(ai|ml|machine learning|genai|llm|data|full ?stack|front[- ]?end|ui|ux|cms|wordpress|web designer|designer|python|\.net|dotnet|c#|php|node|react|angular|android|ios|flutter|test|testing|qa|devops|sre|embedded|firmware|network|salesforce|sap|mainframe)\b/i;

/** The instructions.md target is Backend Java roles; other stacks are not kept. */
function roleFit(job) {
  const title = String(job.jobTitle || job.title || "");
  if (JAVA_TITLE.test(title)) return { fit: true };
  const technologies = (job.technologies || []).map((item) => String(item).toLowerCase());
  const javaInPosting = technologies.includes("java") || technologies.includes("spring boot");
  if (GENERIC_SOFTWARE_TITLE.test(title) && !OTHER_FOCUS.test(title) && javaInPosting) return { fit: true };
  if (OTHER_FOCUS.test(title)) return { fit: false, reason: `Not a Backend Java role: the title is focused on ${title.match(OTHER_FOCUS)[0]}.` };
  if (!GENERIC_SOFTWARE_TITLE.test(title)) return { fit: false, reason: "Not a Backend Java role: the title is not a software development role." };
  return { fit: false, reason: "Not a Backend Java role: the job page does not mention Java or Spring Boot." };
}

function dedupeJobs(jobs) {
  return dedupeByKeys(jobs);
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

  const { unique: deduped, removed } = dedupeJobs(jobs);
  const awaitingDetails = deduped.filter((job) => job.detailStatus === "card_only");
  const unique = deduped.filter((job) => job.detailStatus !== "card_only");
  const years = candidateYears(profile);
  const { places, allowRemote } = preferredPlaces(instructions);
  const scored = await Promise.all(unique.map(async (job) => {
    const result = scoreJob(job, years, places, allowRemote);
    const fit = roleFit(job);
    return {
      ...job,
      eligibility: result.eligibility === "reject" || !fit.fit ? "rejected" : result.eligibility,
      experienceMatch: result.experienceMatch,
      matchScore: result.score,
      reason: fit.fit ? result.reason : `${fit.reason} ${result.reason}`,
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
    awaitingDetails: awaitingDetails.length,
    jobs: shortlisted,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  const historyPath = options.historyPath === undefined ? HISTORY_PATH : options.historyPath;
  if (historyPath) {
    const history = await JobHistory.load(historyPath);
    const listed = new Set(shortlisted);
    for (const job of scored) {
      const existing = history.find(job);
      const hasOutcome = existing && !UNPROCESSED_STATUSES.has(existing.status);
      history.upsert(job, hasOutcome ? {} : { status: listed.has(job) ? "shortlisted" : "discovered" });
    }
    await history.save();
  }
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
  console.log(`Shortlisted ${payload.jobs.length} jobs. Rejected ${payload.rejected}. Duplicates removed ${payload.duplicatesRemoved}. Waiting for job-page details ${payload.awaitingDetails}. Limit ${SHORTLIST_LIMIT}.`);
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
    {
      company: "Lead Co",
      jobTitle: "Senior Java Developer",
      location: "Chennai, India",
      url: "https://example.test/jobs/3",
      experienceRequirement: "1-3 years",
      technologies: ["Java", "Spring Boot"],
    },
    {
      company: "Stretch Co",
      jobTitle: "Java Backend Engineer",
      location: "Hyderabad, India",
      url: "https://example.test/jobs/4",
      experienceRequirement: "2-3 years",
      technologies: ["Java", "Spring Boot", "backend"],
    },
    {
      company: "Card Co",
      jobTitle: "Java Developer",
      location: "Bengaluru, India",
      url: "https://example.test/jobs/5",
      detailStatus: "card_only",
    },
  ];
  await fs.writeFile(jobsPath, JSON.stringify(jobs));
  const payload = await buildShortlist({
    jobsPath,
    outputPath,
    profilePath: PROFILE_PATH,
    instructionsPath: INSTRUCTIONS_PATH,
    historyPath: null,
  });
  const titles = payload.jobs.map((job) => job.url);
  if (payload.jobs.length !== 2 || payload.rejected !== 2 || payload.duplicatesRemoved !== 1 || payload.awaitingDetails !== 1) {
    console.log(`FAIL shortlist counts ${payload.jobs.length} ${payload.rejected} ${payload.duplicatesRemoved} ${payload.awaitingDetails}`);
    process.exitCode = 1;
    return;
  }
  if (payload.jobs[1].eligibility !== "stretch" || !payload.jobs[1].url.endsWith("/jobs/4")) {
    console.log("FAIL 2-3 years should be a stretch and rank after eligible jobs");
    process.exitCode = 1;
    return;
  }
  if (payload.jobs[0].eligibility !== "eligible" || titles.some((url) => url.includes("/jobs/2") || url.includes("/jobs/3"))) {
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
  console.log("PASS shortlist keeps eligible and 2-3 year stretch jobs, drops the duplicate, the 10+ year role, and the senior title, and waits for card-only jobs");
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

module.exports = { buildShortlist, dedupeJobs, roleFit };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
