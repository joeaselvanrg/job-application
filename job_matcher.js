/**
 * Score discovered jobs against profile.json.
 *
 * Reads profile.json, instructions.md, applications.csv, and jobs.json.
 * Writes matchScore and reason back into jobs.json. Does not apply to jobs.
 */

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PROFILE_PATH = path.join(ROOT, "profile.json");
const INSTRUCTIONS_PATH = path.join(ROOT, "instructions.md");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");
const JOBS_PATH = path.join(ROOT, "jobs.json");

const DEFAULT_PLACES = [
  "bengaluru",
  "bangalore",
  "chennai",
  "kochi",
  "cochin",
  "hyderabad",
];
const PLACE_ALIASES = {
  bengaluru: "bangalore",
  bangalore: "bengaluru",
  kochi: "cochin",
  cochin: "kochi",
};
const FOREIGN_MARKERS = [
  "united states",
  "usa",
  "u.s.",
  "united kingdom",
  "london",
  "europe",
  "germany",
  "canada",
  "singapore",
  "australia",
  "dubai",
];
const DIRECT_GROUPS = [
  ["testing", ["junit", "mockito", "unit test", "unit testing", "integration test", "integration testing"]],
  ["git", ["git"]],
  ["maven", ["maven"]],
  ["docker", ["docker"]],
  ["cicd", ["ci/cd", "cicd", "jenkins", "gitlab"]],
  ["cloud", ["aws", "gcp", "google cloud"]],
  ["agile", ["agile", "scrum"]],
  ["redis", ["redis"]],
  ["nats", ["nats"]],
];
const PEER_LANGUAGES = [
  "python",
  "golang",
  "node.js",
  "node",
  "c#",
  ".net",
  "kotlin",
  "scala",
  "rust",
  "swift",
];

function readText(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function candidateYears(profile) {
  const text = String(profile.professional?.totalProfessionalExperience || "");
  const match = text.match(/(\d+(?:\.\d+)?)/);
  if (!match) {
    throw new Error("profile.json has no numeric totalProfessionalExperience");
  }
  return Number(match[1]);
}

function preferredPlaces(instructions) {
  let places = [...DEFAULT_PLACES];
  let allowRemote = true;
  for (const line of instructions.split(/\r?\n/)) {
    if (line.toLowerCase().startsWith("preferred locations:")) {
      places = [];
      allowRemote = false;
      for (const part of line.split(":").slice(1).join(":").split(",")) {
        const token = part.trim().toLowerCase();
        if (!token) continue;
        if (token.startsWith("remote")) {
          allowRemote = true;
          continue;
        }
        places.push(token);
        const alias = PLACE_ALIASES[token];
        if (alias && !places.includes(alias)) places.push(alias);
      }
      break;
    }
  }
  return { places, allowRemote };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") {
      cell += char;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((item) => item.some((value) => value.trim()));
  if (filled.length < 2) return [];
  const header = filled[0].map((value) => value.trim());
  return filled.slice(1).map((item) => {
    const record = {};
    header.forEach((key, index) => {
      record[key] = (item[index] || "").trim();
    });
    return record;
  });
}

function loadApplications() {
  const text = readText(APPLICATIONS_PATH).trim();
  if (!text) return [];
  return parseCsv(text);
}

function applicationStatus(job, applications) {
  const url = String(job.url || "").trim().replace(/\/+$/, "").toLowerCase();
  const company = String(job.company || "").trim().toLowerCase();
  const title = String(job.jobTitle || "").trim().toLowerCase();
  for (const row of applications) {
    const rowUrl = String(row.jobUrl || row.url || "").trim().replace(/\/+$/, "").toLowerCase();
    const rowCompany = String(row.company || "").trim().toLowerCase();
    const rowTitle = String(row.jobTitle || row.job_title || "").trim().toLowerCase();
    const rowStatus = String(row.status || "").trim();
    const sameUrl = url && rowUrl && url === rowUrl;
    const sameRole = company && title && company === rowCompany && title === rowTitle;
    if ((sameUrl || sameRole) && rowStatus) return rowStatus;
  }
  return null;
}

function normalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/springboot/g, "spring boot")
    .replace(/micro[\s-]?services/g, "microservices");
}

function hasWord(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
}

function jobText(job) {
  const technologies = Array.isArray(job.technologies)
    ? job.technologies.join(" ")
    : job.technologies || "";
  return normalize(
    [job.jobTitle, job.experienceRequirement, job.location, technologies].filter(Boolean).join(" ")
  );
}

function titleScore(title) {
  const text = normalize(title);
  const hasJava = hasWord(text, "java");
  const hasBackend = ["backend", "back-end", "back end"].some((token) => text.includes(token));
  const hasSpring = hasWord(text, "spring");
  const hasRole = text.includes("developer") || text.includes("engineer");
  if (hasJava && (hasBackend || hasSpring || hasRole)) {
    return [20, "Title names Java and a development role."];
  }
  if (hasJava) return [16, "Title names Java."];
  if (hasBackend && hasRole) {
    return [14, "Title is a backend development role and does not name Java."];
  }
  if (text.includes("software engineer") || text.includes("developer")) {
    return [8, "Title is a general software role and does not name Java or backend."];
  }
  if (hasRole) return [4, "Title is only loosely related to backend Java development."];
  return [0, "Title does not describe a software development role."];
}

function experienceBounds(requirement) {
  const text = normalize(requirement);
  const ranges = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)/g)];
  const pluses = [...text.matchAll(/(\d+(?:\.\d+)?)\s*\+\s*(?:years?|yrs?)/g)];
  const mins = [
    ...ranges.map((match) => Number(match[1])),
    ...pluses.map((match) => Number(match[1])),
  ];
  const maxes = ranges.map((match) => Number(match[2]));
  if (!mins.length) {
    const single = text.match(/(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/);
    if (!single) return null;
    const value = Number(single[1]);
    return { low: value, high: value, strictMinimum: value };
  }
  return {
    low: Math.min(...mins),
    high: maxes.length ? Math.max(...maxes) : null,
    strictMinimum: Math.max(...mins),
  };
}

function formatWindow(low, high) {
  return high == null ? `${low} years and above` : `${low}–${high} years`;
}

function experienceGate(requirement) {
  const bounds = experienceBounds(requirement);
  if (!bounds) {
    return {
      eligibility: "eligible",
      experienceMatch: true,
      note: "No explicit experience requirement, so the job is scored normally.",
    };
  }
  const minimum = bounds.strictMinimum;
  const window = formatWindow(minimum, bounds.high);
  if (minimum < 2) {
    return {
      eligibility: "eligible",
      experienceMatch: true,
      note: `Experience requirement ${window} is within 0–3 years.`,
    };
  }
  if (minimum < 3) {
    return {
      eligibility: "stretch",
      experienceMatch: false,
      note: `Experience requirement ${window} starts at 2 years, so this is a stretch.`,
    };
  }
  return {
    eligibility: "reject",
    experienceMatch: false,
    note: `Experience requirement ${window} starts at ${minimum} years, so it is not recommended.`,
  };
}

const SENIOR_TITLE = /\b(senior|sr|lead|principal|staff|architect|manager|head|director|vp|vice president)\b/i;

function seniorityGate(title) {
  const match = String(title || "").match(SENIOR_TITLE);
  if (!match) return null;
  return {
    eligibility: "reject",
    experienceMatch: false,
    note: `Title says "${match[0]}", which is above the 1+ year profile.`,
  };
}

function applyExperienceGate(rawScore, eligibility) {
  if (eligibility === "reject") return Math.min(49, Math.round(rawScore * 0.5));
  if (eligibility === "stretch") return Math.min(rawScore, 74);
  return rawScore;
}

function experienceScore(requirement, title, years) {
  const bounds = experienceBounds(requirement);
  if (!bounds) {
    if (/\b(engineer\s+i|associate|junior|entry[\s-]?level|fresher)\b/.test(normalize(title))) {
      return [16, "No numeric minimum; the title reads as an early-career role."];
    }
    return [12, "No numeric experience minimum was stated."];
  }
  const { low, high } = bounds;
  const yearLabel = years === 1 ? "year" : "years";
  if (years + 1e-9 >= low && (high == null || years <= high + 1e-9)) {
    return [20, `The stated range (${formatWindow(low, high)}) includes ${years} ${yearLabel}.`];
  }
  const gap = low - years;
  let points = 0;
  if (gap <= 0.5) points = 16;
  else if (gap <= 1) points = 12;
  else if (gap <= 2) points = 6;
  else if (gap < 5) points = 3;
  const floorNote = bounds.strictMinimum === low
    ? ""
    : ` The hard filter uses the higher stated floor of ${bounds.strictMinimum} years.`;
  const note = `The lowest stated minimum is ${formatWindow(low, high)}; that is ${gap} ${gap === 1 ? "year" : "years"} above ${years} ${yearLabel}.${floorNote}`;
  return [points, note];
}

function javaStackScore(text, title) {
  let points = 0;
  const notes = [];
  const titleHasJava = hasWord(normalize(title), "java");
  const hasJava = hasWord(text, "java");
  const peer = PEER_LANGUAGES.some((language) => hasWord(text, language));
  if (hasJava && (titleHasJava || !peer)) {
    points += 10;
    notes.push("Java is a named requirement");
  } else if (hasJava && peer) {
    points += 6;
    notes.push("Java is one of several accepted languages");
  }
  if (text.includes("spring boot")) {
    points += 8;
    notes.push("Spring Boot");
  } else if (hasWord(text, "spring")) {
    points += 6;
    notes.push("Spring");
  }
  if (hasWord(text, "hibernate") || hasWord(text, "jpa")) {
    points += 3;
    notes.push("Hibernate/JPA");
  }
  if (["backend", "back-end", "back end", "server-side"].some((token) => text.includes(token))) {
    points += 4;
    notes.push("backend work");
  }
  points = Math.min(25, points);
  if (!notes.length) return [0, "Java, Spring, and backend work were not named."];
  return [points, `${notes.join(", ")}.`];
}

function platformScore(text) {
  const checks = [
    ["API", ["rest", "restful", "api", "apis"]],
    ["database", ["sql", "mysql", "postgres", "postgresql", "oracle", "mssql", "database", "databases", "relational", "nosql", "mongodb", "elasticsearch"]],
    ["microservices", ["microservices"]],
  ];
  let points = 0;
  const notes = [];
  for (const [label, tokens] of checks) {
    if (tokens.some((token) => hasWord(text, token))) {
      points += 5;
      notes.push(`${label} named`);
    } else {
      points += 3;
      notes.push(`${label} not stated`);
    }
  }
  return [points, `${notes.join("; ")}.`];
}

function locationScore(location, places, allowRemote) {
  const text = normalize(location);
  for (const place of places) {
    if (text.includes(place)) return [10, `Location includes ${place}.`];
  }
  const remote = text.includes("remote");
  const inIndia = text.includes("india");
  const foreign = FOREIGN_MARKERS.some((marker) => text.includes(marker));
  if (remote && allowRemote && inIndia && !foreign) return [10, "Remote in India."];
  if (remote && allowRemote && !foreign && !inIndia) return [8, "Remote, with no country named."];
  if (inIndia) return [6, "In India, outside the preferred cities."];
  if (text.trim()) return [3, "Location is outside the preferred cities."];
  return [3, "Location was not stated."];
}

function otherSkillsScore(text) {
  const tracked = DIRECT_GROUPS.flatMap(([, tokens]) => tokens).concat(["kafka", "rabbitmq", "azure"]);
  if (!tracked.some((token) => hasWord(text, token))) {
    return [5, "No extra tools were named, so this category stays neutral."];
  }
  let points = 4;
  const matched = [];
  for (const [name, tokens] of DIRECT_GROUPS) {
    if (tokens.some((token) => hasWord(text, token))) {
      points += 2;
      matched.push(name);
    }
  }
  if (!matched.includes("nats") && ["kafka", "rabbitmq"].some((token) => hasWord(text, token))) {
    points += 1;
    matched.push("messaging");
  }
  if (!matched.includes("cloud") && hasWord(text, "azure")) {
    points += 1;
    matched.push("azure");
  }
  return [Math.min(10, points), `Overlap: ${matched.join(", ")}.`];
}

function scoreJob(job, years, places, allowRemote) {
  const text = jobText(job);
  const title = job.jobTitle || "";
  const scorers = [
    ["Title", 20, () => titleScore(title)],
    ["Experience", 20, () => experienceScore(job.experienceRequirement || "", title, years)],
    ["Java/Spring", 25, () => javaStackScore(text, title)],
    ["Data/API", 15, () => platformScore(text)],
    ["Location", 10, () => locationScore(job.location || "", places, allowRemote)],
    ["Other", 10, () => otherSkillsScore(text)],
  ];
  let raw = 0;
  const parts = [];
  for (const [label, maximum, scorer] of scorers) {
    const [points, note] = scorer();
    raw += points;
    parts.push(`${label} ${points}/${maximum}: ${note}`);
  }
  const experience = experienceGate(job.experienceRequirement || "");
  const gate = experience.eligibility === "reject" ? experience : seniorityGate(title) || experience;
  const score = applyExperienceGate(raw, gate.eligibility);
  let band = "Not recommended, regardless of the technology match.";
  if (gate.eligibility === "eligible") {
    if (score >= 90) band = "Excellent eligible match.";
    else if (score >= 75) band = "Strong eligible match.";
    else if (score >= 60) band = "Reasonable eligible match.";
    else band = "Eligible, with a weaker skill or location match.";
  } else if (gate.eligibility === "stretch") {
    band = score >= 50 ? "Possible stretch. Not an excellent match." : "Stretch, with a weak skill or location match.";
  }
  const capNote = score === raw ? "" : ` Skill total was ${raw}/100 and is capped at ${score}/100.`;
  const reason = `${gate.eligibility}. ${band} ${gate.note}${capNote} ${parts.join(" ")}`;
  return { score, reason, eligibility: gate.eligibility, experienceMatch: gate.experienceMatch };
}

function main() {
  const profile = JSON.parse(readText(PROFILE_PATH));
  const instructions = readText(INSTRUCTIONS_PATH);
  const applications = loadApplications();
  const jobs = JSON.parse(readText(JOBS_PATH));
  if (!Array.isArray(jobs)) throw new Error("jobs.json must be a list of job objects");

  const years = candidateYears(profile);
  const { places, allowRemote } = preferredPlaces(instructions);
  for (const job of jobs) {
    const result = scoreJob(job, years, places, allowRemote);
    job.eligibility = result.eligibility;
    job.experienceMatch = result.experienceMatch;
    job.matchScore = result.score;
    job.reason = result.reason;
    const applied = applicationStatus(job, applications);
    if (applied) job.status = applied;
  }

  fs.writeFileSync(JOBS_PATH, `${JSON.stringify(jobs, null, 2)}\n`, "utf8");
  const ranked = [...jobs].sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
  for (const job of ranked) {
    console.log(`${String(job.matchScore).padStart(3, " ")}  ${job.eligibility.padEnd(9, " ")}  ${job.jobTitle} — ${job.company}`);
  }
}

module.exports = {
  scoreJob,
  candidateYears,
  preferredPlaces,
  experienceGate,
  seniorityGate,
};

if (require.main === module) main();
