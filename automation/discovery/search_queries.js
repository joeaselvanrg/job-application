/**
 * Search criteria for discovery, read fresh on every run from instructions.md
 * ("Key: value" lines) and profile.json. There is no company list and no
 * job list here; queries are built only from the configured roles,
 * locations, and filters.
 *
 *   node automation/discovery/search_queries.js
 *   node automation/discovery/search_queries.js --self-check
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const PROFILE_PATH = path.join(ROOT, "profile.json");
const INSTRUCTIONS_PATH = path.join(ROOT, "instructions.md");
const SUPPORTED_PLATFORMS = ["linkedin", "naukri", "indeed"];

const LOCATION_QUERIES = {
  bangalore: "Bengaluru, Karnataka, India",
  bengaluru: "Bengaluru, Karnataka, India",
  chennai: "Chennai, Tamil Nadu, India",
  kochi: "Kochi, Kerala, India",
  cochin: "Kochi, Kerala, India",
  hyderabad: "Hyderabad, Telangana, India",
  trivandrum: "Thiruvananthapuram, Kerala, India",
  thiruvananthapuram: "Thiruvananthapuram, Kerala, India",
  pune: "Pune, Maharashtra, India",
  mumbai: "Mumbai, Maharashtra, India",
  noida: "Noida, Uttar Pradesh, India",
  gurgaon: "Gurugram, Haryana, India",
  gurugram: "Gurugram, Haryana, India",
  delhi: "Delhi, India",
  coimbatore: "Coimbatore, Tamil Nadu, India",
};

const DATE_POSTED = {
  "past 24 hours": "day",
  "24 hours": "day",
  day: "day",
  "past day": "day",
  "past week": "week",
  week: "week",
  "past month": "month",
  month: "month",
  any: "any",
  "any time": "any",
};

function readText(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function readSettings(text) {
  const settings = new Map();
  let fenced = false;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = line.match(/^\s*(?:[-*]\s*)?([A-Za-z][A-Za-z /()-]{1,60}):\s*(\S.*)$/);
    if (!match) continue;
    const key = normalize(match[1]);
    if (!settings.has(key)) settings.set(key, match[2].trim());
  }
  return settings;
}

function splitList(value) {
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function yes(value) {
  return /^(yes|true|on|1)$/i.test(String(value || "").trim());
}

function integer(value, fallback) {
  const number = Number(String(value || "").trim());
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

function parseLocation(label) {
  const text = label.trim();
  const remote = /^remote\b/i.test(text);
  if (remote) {
    const where = text.replace(/^remote\s*[-–(]?\s*/i, "").replace(/\)$/, "").trim();
    return { label: text, query: where || "India", remote: true };
  }
  return { label: text, query: LOCATION_QUERIES[normalize(text)] || text, remote: false };
}

function candidateYears(profile) {
  const match = String(profile?.professional?.totalProfessionalExperience || "").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

function profileSkills(profile) {
  const groups = profile?.technicalSkills || {};
  return [...new Set(Object.values(groups).flat().filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

function loadCriteria(options = {}) {
  const profile = options.profile || JSON.parse(readText(options.profilePath || PROFILE_PATH) || "{}");
  const text = options.instructionsText != null ? options.instructionsText : readText(options.instructionsPath || INSTRUCTIONS_PATH);
  const settings = readSettings(text);
  const get = (...keys) => keys.map((key) => settings.get(key)).find((value) => value != null);
  const roles = splitList(get("target roles"));
  const locations = splitList(get("preferred locations", "target locations")).map(parseLocation);
  const platformLine = get("platforms");
  const platforms = platformLine
    ? splitList(platformLine).map(normalize).filter((name) => SUPPORTED_PLATFORMS.includes(name))
    : [...SUPPORTED_PLATFORMS];
  const years = candidateYears(profile);
  const problems = [];
  if (!roles.length) problems.push("instructions.md has no \"Target roles:\" line.");
  if (!locations.length) problems.push("instructions.md has no \"Preferred locations:\" line.");
  if (!platforms.length) problems.push(`instructions.md "Platforms:" lists no supported platform (${SUPPORTED_PLATFORMS.join(", ")}).`);
  if (years == null) problems.push("profile.json has no numeric professional.totalProfessionalExperience.");
  return {
    roles,
    locations,
    platforms,
    candidateYears: years,
    datePosted: DATE_POSTED[normalize(get("date posted"))] || "week",
    easyApplyOnly: yes(get("easy apply only")),
    includeExternal: get("include external applications") == null ? true : yes(get("include external applications")),
    maxPagesPerSearch: Math.max(1, integer(get("max pages per search"), 1)),
    maxDetailsPerRun: integer(get("max job details per run"), 40),
    maxQueriesPerPlatform: integer(get("max searches per platform"), 0),
    searchDelayMs: integer(get("search delay ms"), 2500),
    redirectPolicy: /stop/i.test(get("redirect policy") || "") ? "stop" : "continue",
    maxConsecutiveRedirects: Math.max(1, integer(get("max consecutive redirects"), 2)),
    resumeFile: get("resume file") || "resume.pdf",
    savedResumeName: get("saved resume name") || null,
    skills: profileSkills(profile),
    problems,
  };
}

/**
 * One query per role and location (role-major, so a query limit still covers
 * every location for the highest-priority roles). With combineRoles, one
 * OR-joined query per location for platforms that support boolean search.
 */
function buildQueries(criteria, options = {}) {
  const base = {
    datePosted: criteria.datePosted,
    easyApplyOnly: criteria.easyApplyOnly,
    experienceYears: criteria.candidateYears,
    maxPages: criteria.maxPagesPerSearch,
  };
  const at = (location) => ({ location: location.query, locationLabel: location.label, remote: location.remote });
  if (options.combineRoles) {
    return criteria.locations.map((location) => ({
      ...base,
      roles: [...criteria.roles],
      keywords: criteria.roles.map((role) => `"${role}"`).join(" OR "),
      ...at(location),
    }));
  }
  const queries = [];
  for (const role of criteria.roles) {
    for (const location of criteria.locations) queries.push({ ...base, roles: [role], keywords: role, ...at(location) });
  }
  return queries;
}

function printableCriteria(criteria) {
  return { ...criteria, skills: `${criteria.skills.length} skills from profile.json` };
}

function selfCheck() {
  const failures = [];
  const fixture = loadCriteria({
    profile: { professional: { totalProfessionalExperience: "1+ year" }, technicalSkills: { languages: ["Java"], frameworks: ["Spring Boot"] } },
    instructionsText: [
      "Target roles: Java Developer, Spring Boot Developer",
      "Preferred locations: Bangalore, Remote India",
      "Platforms: linkedin, naukri, unknownsite",
      "Date posted: past 24 hours",
      "Easy Apply only: yes",
      "```",
      "Target roles: Ignored Example",
      "```",
    ].join("\n"),
  });
  if (fixture.roles.join("|") !== "Java Developer|Spring Boot Developer") failures.push(`roles ${fixture.roles}`);
  if (fixture.platforms.join(",") !== "linkedin,naukri") failures.push(`platforms ${fixture.platforms}`);
  if (fixture.locations[0].query !== "Bengaluru, Karnataka, India" || !fixture.locations[1].remote || fixture.locations[1].query !== "India") failures.push("locations");
  if (fixture.datePosted !== "day" || !fixture.easyApplyOnly || fixture.candidateYears !== 1) failures.push("filters");
  const queries = buildQueries(fixture);
  if (queries.length !== 4 || queries[0].keywords !== "Java Developer" || queries[1].locationLabel !== "Remote India") failures.push("queries");
  if (buildQueries(fixture, { combineRoles: true })[0].keywords !== "\"Java Developer\" OR \"Spring Boot Developer\"") failures.push("combined query");
  const empty = loadCriteria({ profile: {}, instructionsText: "" });
  if (empty.problems.length !== 3) failures.push(`problems ${empty.problems.length}`);

  const live = loadCriteria();
  if (live.problems.length) failures.push(`live config: ${live.problems.join(" ")}`);
  if (buildQueries(live).some((query) => query.roles.length !== 1 || !live.roles.includes(query.keywords))) {
    failures.push("a live query contains something other than a configured role");
  }
  if (failures.length) {
    failures.forEach((failure) => console.log(`FAIL ${failure}`));
    process.exitCode = 1;
    return;
  }
  console.log("PASS search criteria come from instructions.md and profile.json");
  console.log("Self-check passed. No browser was opened.");
}

function main() {
  if (process.argv.includes("--self-check")) {
    selfCheck();
    return;
  }
  const criteria = loadCriteria();
  console.log(JSON.stringify(printableCriteria(criteria), null, 2));
  console.log(`${buildQueries(criteria).length} searches per platform (${criteria.roles.length} roles x ${criteria.locations.length} locations).`);
}

module.exports = { loadCriteria, buildQueries, parseLocation, readSettings, LOCATION_QUERIES, SUPPORTED_PLATFORMS };

if (require.main === module) main();
