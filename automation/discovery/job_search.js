/**
 * Fresh job discovery on every run. Searches each configured platform with
 * the roles, locations, and filters from instructions.md (no company list),
 * keeps only cards with software titles that are not senior or another
 * stack, opens job pages to read the real description and experience
 * requirement (strictly validated; a redirect is recorded, never followed),
 * removes duplicates across platforms, and writes data/discovered-jobs.json.
 *
 * Discovery never applies, never clicks Apply, and never types credentials.
 *
 *   npm run discover
 *   npm run discover -- --platform linkedin --max-queries 2 --max-details 5
 *   npm run discover -- --platform naukri,indeed --no-wait-login
 */

const fs = require("fs/promises");
const path = require("path");

const { loadCriteria, buildQueries } = require("./search_queries");
const { extractExperience, extractTechnologies, postedAgeDays, DATE_WINDOW_DAYS } = require("./job_text");
const { seniorityGate } = require("../../job_matcher");
const { dedupeByKeys } = require("../lib/job_identity");
const { JobHistory, loadProcessedKeys, recordDiscovered } = require("../application/application_logger");
const { openSession } = require("../browser/session_manager");
const { createPlatform, DISCOVERY_PLATFORMS } = require("../platforms");

const ROOT = path.resolve(__dirname, "..", "..");
const OUTPUT_PATH = path.join(ROOT, "data", "discovered-jobs.json");
const REFRESH_DAYS = 3;

const SOFTWARE_TITLE = /\b(developer|engineer|engineering|programmer|sde|swe|software|backend|back-end|java|spring)\b/i;
const OTHER_STACK = /\b(golang|go developer|python|\.net|dotnet|c#|php|ruby|node(\.js)?|react|angular|vue|front[- ]?end|ios|android|flutter|salesforce|sap|qa|tester|test engineer|testing|data engineer|data scientist|data analyst|machine learning|ml engineer|devops|sre|embedded|mainframe|cobol|network engineer|hardware|mechanical|civil|electrical)\b/i;
const OUR_STACK = /\b(java|spring|backend|back-end|j2ee|microservices?)\b/i;
const STOP_STATUSES = new Set(["captcha_detected", "login_required"]);

function titlePrefilter(title) {
  const text = String(title || "").trim();
  if (!text) return { keep: false, reason: "The card has no title." };
  const senior = seniorityGate(text);
  if (senior) return { keep: false, reason: senior.note };
  if (!SOFTWARE_TITLE.test(text)) return { keep: false, reason: "Not a software development title." };
  if (OTHER_STACK.test(text) && !OUR_STACK.test(text)) return { keep: false, reason: "Title names a different stack and not Java/backend." };
  return { keep: true, reason: "" };
}

function readArgs(argv) {
  const value = (name) => {
    const index = argv.indexOf(name);
    if (index >= 0) return argv[index + 1];
    const inline = argv.find((arg) => arg.startsWith(`${name}=`));
    return inline ? inline.slice(name.length + 1) : undefined;
  };
  const number = (name) => {
    const parsed = Number(value(name));
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
  };
  const platform = value("--platform");
  const platforms = platform ? platform.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean) : null;
  const unknown = (platforms || []).filter((name) => !DISCOVERY_PLATFORMS.includes(name));
  if (unknown.length) throw new Error(`Unknown platform: ${unknown.join(", ")}. Use: ${DISCOVERY_PLATFORMS.join(", ")}.`);
  return {
    platforms,
    maxDetails: number("--max-details"),
    maxQueries: number("--max-queries"),
    waitForLogin: !argv.includes("--no-wait-login"),
    headless: argv.includes("--headless"),
  };
}

function ageDays(iso) {
  const time = Date.parse(iso || "");
  return Number.isFinite(time) ? (Date.now() - time) / 86400000 : Infinity;
}

function applyDetails(job, details, criteria) {
  const description = details.description || "";
  const cardExperience = job.experienceRequirement || details.experienceRequirement || "";
  const fromText = extractExperience(description);
  Object.assign(job, {
    jobTitle: details.jobTitle || job.jobTitle,
    company: details.company || job.company,
    location: details.location || job.location,
    description,
    postedAt: details.postedAt || job.postedText || "",
    easyApply: details.easyApply || job.easyApply || false,
    externalApplyUrl: details.externalApplyUrl || "",
    applicationType: details.applicationMethod && details.applicationMethod !== "none" ? details.applicationMethod : job.applicationType || "",
    experienceRequirement: [cardExperience, fromText].filter(Boolean).join(" | "),
    technologies: extractTechnologies(`${job.jobTitle} ${description} ${job.snippet || ""}`, criteria.skills),
    detailsFetchedAt: new Date().toISOString(),
    detailStatus: "job_page_verified",
  });
}

async function discoverOnPlatform({ platform, criteria, queries, options, history, processed, log }) {
  const { context, page } = await openSession(platform, { headless: options.headless, log });
  const notes = [];
  try {
    const adapter = createPlatform(platform, { page, context, criteria, log });
    let auth;
    try {
      auth = await adapter.authenticate({ wait: options.waitForLogin && adapter.discoveryRequiresLogin });
    } catch (error) {
      auth = { status: "login_required", reason: error.message.split("\n")[0] };
    }
    if (auth.status !== "logged_in") {
      if (adapter.discoveryRequiresLogin) return { platform, status: auth.status, reason: auth.reason, jobs: [], rejected: [], searched: 0, notes };
      notes.push(`${adapter.label}: not logged in; searching public listings.`);
    }

    const limit = options.maxQueries ?? criteria.maxQueriesPerPlatform;
    const selected = limit ? queries.slice(0, limit) : queries;
    const found = [];
    let blocked = null;
    for (const query of selected) {
      log(`[${platform}] "${query.keywords}" in ${query.locationLabel}`);
      let result;
      try {
        result = await adapter.searchJobs(query);
      } catch (error) {
        notes.push(`${platform} search "${query.keywords}" in ${query.locationLabel} failed: ${error.message.split("\n")[0]}`);
        continue;
      }
      (result.notes || []).forEach((note) => notes.push(note));
      found.push(...result.jobs);
      log(`  ${result.jobs.length} card(s)${result.status === "ok" ? "" : ` — ${result.status}: ${result.reason}`}`);
      if (STOP_STATUSES.has(result.status)) {
        blocked = result;
        break;
      }
      await adapter.pause(criteria.searchDelayMs);
    }

    const { unique } = dedupeByKeys(found);
    const kept = [];
    const rejected = [];
    const windowDays = DATE_WINDOW_DAYS[criteria.datePosted];
    for (const job of unique) {
      const age = postedAgeDays(job.postedText || job.postedAt);
      if (windowDays && age != null && age > windowDays) {
        rejected.push({ ...job, skipReason: `Posted "${job.postedText || job.postedAt}", outside the ${criteria.datePosted} date window.` });
        continue;
      }
      const filter = titlePrefilter(job.jobTitle);
      if (filter.keep) kept.push(job);
      else rejected.push({ ...job, skipReason: filter.reason });
    }

    const budget = options.maxDetails ?? criteria.maxDetailsPerRun;
    let opened = 0;
    for (const job of kept) {
      if (blocked) break;
      if (processed.has(job)) {
        job.detailStatus = "already_processed";
        continue;
      }
      const known = history.find(job);
      if (known && known.description && ageDays(known.detailsFetchedAt) < REFRESH_DAYS) {
        for (const field of ["description", "experienceRequirement", "technologies", "location", "postedAt", "easyApply", "externalApplyUrl", "applicationType", "detailsFetchedAt"]) {
          if (known[field] !== undefined) job[field] = known[field];
        }
        job.detailStatus = "from_history";
        continue;
      }
      if (opened >= budget) {
        job.detailStatus = "card_only";
        continue;
      }
      opened += 1;
      let extracted;
      try {
        extracted = await adapter.extractJobDetails(job);
      } catch (error) {
        job.detailStatus = "error";
        job.detailReason = error.message.split("\n")[0];
        continue;
      }
      const { validation, details } = extracted;
      log(`  [${validation.status}] ${job.jobTitle} — ${job.company || "?"}`);
      if (!validation.ok) {
        job.detailStatus = validation.status;
        job.detailReason = validation.reason;
        if (STOP_STATUSES.has(validation.status)) blocked = validation;
        continue;
      }
      applyDetails(job, details, criteria);
      await adapter.pause(criteria.searchDelayMs);
    }
    if (blocked) notes.push(`${adapter.label} stopped: ${blocked.reason}`);
    return {
      platform,
      status: blocked ? blocked.status : "ok",
      reason: blocked ? blocked.reason : "",
      jobs: kept.filter((job) => job.detailStatus !== "already_processed"),
      rejected,
      searched: selected.length,
      detailsOpened: opened,
      notes,
    };
  } finally {
    await context.close().catch(() => {});
  }
}

async function readPrevious(outputPath) {
  try {
    const parsed = JSON.parse(await fs.readFile(outputPath, "utf8"));
    return Array.isArray(parsed.jobs) ? parsed.jobs : [];
  } catch (error) {
    return [];
  }
}

async function discover(options = {}) {
  const log = options.log || console.log;
  const criteria = loadCriteria();
  if (criteria.problems.length) throw new Error(criteria.problems.join(" "));
  const platforms = options.platforms || criteria.platforms;
  const queries = buildQueries(criteria);
  const history = await JobHistory.load();
  const processed = await loadProcessedKeys();
  const outputPath = options.outputPath || OUTPUT_PATH;
  const summary = [];
  const fresh = [];
  for (const platform of platforms) {
    log(`\n=== Discovering on ${platform}`);
    let result;
    try {
      result = await discoverOnPlatform({ platform, criteria, queries, options, history, processed, log });
    } catch (error) {
      result = { platform, status: "error", reason: error.message.split("\n")[0], jobs: [], rejected: [], searched: 0, notes: [] };
    }
    summary.push({
      platform,
      status: result.status,
      reason: result.reason,
      searches: result.searched,
      kept: result.jobs.length,
      rejectedByTitle: result.rejected.length,
      detailsOpened: result.detailsOpened || 0,
      notes: result.notes,
    });
    fresh.push(...result.jobs);
  }

  const now = new Date().toISOString();
  const previous = (await readPrevious(outputPath)).filter((job) => !platforms.includes(job.platform) && ageDays(job.lastSeenAt || job.dateDiscovered) < REFRESH_DAYS);
  const { unique, removed } = dedupeByKeys([...fresh, ...previous]);
  for (const job of unique) {
    const known = history.find(job);
    job.dateDiscovered = (known && known.dateDiscovered) || job.dateDiscovered || now;
    if (fresh.includes(job)) job.lastSeenAt = now;
    job.status = "discovered";
  }
  const payload = {
    generatedAt: now,
    criteria: { roles: criteria.roles, locations: criteria.locations.map((item) => item.label), platforms, datePosted: criteria.datePosted },
    summary,
    count: unique.length,
    crossPlatformDuplicatesRemoved: removed,
    jobs: unique,
  };
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await recordDiscovered(unique, { history });
  return payload;
}

function printDiscovery(payload) {
  console.log("\nDiscovery summary");
  for (const item of payload.summary) {
    console.log(`  ${item.platform}: ${item.status}${item.reason ? ` (${item.reason})` : ""}; ${item.searches} search(es), ${item.kept} kept, ${item.rejectedByTitle} dropped by title or date window, ${item.detailsOpened} job page(s) opened`);
    item.notes.forEach((note) => console.log(`    note: ${note}`));
  }
  console.log(`  ${payload.count} unique jobs (${payload.crossPlatformDuplicatesRemoved} cross-platform duplicates removed).`);
  console.log("Wrote data/discovered-jobs.json. Next: npm run match");
  console.log("Nothing was applied to.");
}

async function main() {
  const options = readArgs(process.argv);
  printDiscovery(await discover(options));
}

module.exports = { discover, titlePrefilter, readArgs, applyDetails, OUTPUT_PATH };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
