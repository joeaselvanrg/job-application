/**
 * Plan how to fill an application form. This file does not open a browser,
 * does not log in, and does not submit an application.
 *
 * application/application_engine.js reads the page, passes a snapshot here,
 * and applies only the fill, select, and upload actions in the returned plan.
 * Any stop entry pauses the run for the user; a value the site already
 * filled is kept and listed for review; an unknown optional field is skipped.
 * Consent, passwords, and resume choices are never relaxed.
 *
 * Screening questions match by meaning only when that meaning is unambiguous.
 * Salary, notice period, sponsorship, visa status, and relocation are answered
 * only from an explicit instructions.md line. They are never inferred.
 *
 *   node automation/application_filler.js
 *   node automation/application_filler.js --self-check
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PROFILE_PATH = path.join(ROOT, "profile.json");
const INSTRUCTIONS_PATH = path.join(ROOT, "instructions.md");
const LOCAL_INSTRUCTIONS_PATH = path.join(ROOT, "instructions.local.md");
const RESUME_CANDIDATES = ["resume.pdf", "resume.pdf.pdf"];

const SUBMIT_BUTTONS = /^(submit|submit application|send application|apply|easy apply|review and submit|finish|finish application)$/;
const SECURITY_TEXT = [
  "captcha",
  "recaptcha",
  "hcaptcha",
  "not a robot",
  "verify you are human",
  "one-time password",
  "one time password",
  "verification code",
  "two-factor",
  "two factor",
  "multi-factor",
  "authenticator app",
  "additional verification required",
  "checking your browser",
  "verifying you are human",
];

/** Fixed instructions for self-checks and tests, so saved answers never change their outcome. */
const SELF_CHECK_INSTRUCTIONS = [
  "Resume file: resume.pdf",
  "Saved resume name: joeaselvan_resume.pdf",
  "First name: Joea",
  "Last name: Selvan",
  "Location: Trivandrum, Kerala, India",
  "",
].join("\n");

function readText(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[*_:./]+/g, " ")
    .replace(/[^a-z0-9+@\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasPhrase(text, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(text);
}

function cleanLabel(value) {
  return normalize(value)
    .replace(/\b(optional|required|mandatory)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function labelIs(label, phrases) {
  const cleaned = cleanLabel(label);
  return phrases.some((phrase) => cleaned === phrase);
}

function parseInstructions(text) {
  const entries = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s*([^:#\n][^:]{0,120}):\s*(\S.*)$/);
    if (!match) continue;
    entries.set(normalize(match[1]), match[2].trim());
  }
  return entries;
}

function instructionValue(entries, keys) {
  for (const key of keys) {
    const value = entries.get(normalize(key));
    if (value) return value;
  }
  return null;
}

function resolveResume(configured) {
  const names = configured ? [configured] : RESUME_CANDIDATES;
  for (const name of names) {
    const fullPath = path.isAbsolute(name) ? name : path.join(ROOT, name);
    if (fs.existsSync(fullPath)) return fullPath;
  }
  return null;
}

function latestEducation(profile) {
  const rows = Array.isArray(profile.education) ? profile.education : [];
  const dated = rows
    .map((row) => ({ row, year: Number(String(row.end || "").match(/\d{4}/)?.[0]) }))
    .filter((item) => Number.isFinite(item.year));
  if (!dated.length) return { row: null, ambiguous: false };
  const newest = Math.max(...dated.map((item) => item.year));
  const winners = dated.filter((item) => item.year === newest);
  if (winners.length !== 1) return { row: null, ambiguous: true };
  return { row: winners[0].row, ambiguous: false };
}

function experienceNumber(text) {
  const match = String(text || "").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

function loadCandidate(options = {}) {
  const profile = JSON.parse(fs.readFileSync(options.profilePath || PROFILE_PATH, "utf8"));
  const instructionsText = options.instructionsText != null
    ? options.instructionsText
    : options.instructionsPath
      ? readText(options.instructionsPath)
      : `${readText(INSTRUCTIONS_PATH)}\n${readText(LOCAL_INSTRUCTIONS_PATH)}`;
  const instructions = parseInstructions(instructionsText);
  const personal = profile.personal || {};
  const professional = profile.professional || {};
  const links = profile.links || {};
  const education = latestEducation(profile);
  const educationRow = education.row;
  const experienceText = professional.totalProfessionalExperience || null;
  const configuredResume = instructionValue(instructions, ["resume file"]);
  const location = personal.location || instructionValue(instructions, ["location", "current location", "city", "current city"]);
  return {
    profile,
    instructions,
    resumePath: options.resumePath === undefined ? resolveResume(configuredResume) : options.resumePath,
    configuredResume,
    savedResumeName: instructionValue(instructions, ["saved resume name"]),
    educationAmbiguous: education.ambiguous,
    answers: {
      fullName: personal.fullName || null,
      firstName: instructionValue(instructions, ["first name", "given name"]),
      lastName: instructionValue(instructions, ["last name", "surname", "family name"]),
      email: personal.email || null,
      phone: personal.phone || null,
      location,
      city: location ? String(location).split(",")[0].trim() || null : null,
      country: location && String(location).includes(",") ? String(location).split(",").pop().trim() || null : null,
      addressLine1: instructionValue(instructions, ["address line 1", "address 1", "street address"]),
      addressLine2: instructionValue(instructions, ["address line 2", "address 2"]),
      postcode: instructionValue(instructions, ["postcode", "post code", "postal code", "zip code", "pin code", "pincode"]),
      currentCompany: professional.currentCompany || null,
      currentJobTitle: professional.currentJobTitle || null,
      experienceText,
      experienceYears: experienceNumber(experienceText),
      linkedin: links.linkedin || null,
      github: links.github || null,
      degree: educationRow ? educationRow.degree || null : null,
      institution: educationRow ? educationRow.institution || null : null,
      educationText: educationRow
        ? [educationRow.degree, educationRow.fieldOfStudy, educationRow.institution, educationRow.end].filter(Boolean).join(", ")
        : null,
    },
  };
}

function pageText(page) {
  return normalize([page.title, page.text, ...(page.buttons || [])].filter(Boolean).join(" "));
}

function isSecurityPage(page) {
  if ((page.fields || []).some((field) => field.type === "password")) {
    return "The page asks for a password or login. Login fields are not filled.";
  }
  const text = pageText(page).replace(/(this site is )?protected by recaptcha( and the google privacy policy and terms of service apply)?/g, " ");
  const hit = SECURITY_TEXT.find((phrase) => text.includes(phrase));
  if (hit) return `The page contains a security check (${hit}). It was not bypassed.`;
  return null;
}

function isReviewPage(page) {
  const text = pageText(page);
  const saysReview = hasPhrase(text, "review your application") || hasPhrase(text, "review and submit");
  const editable = (page.fields || []).filter((field) => field.type !== "hidden");
  return saysReview && editable.length === 0;
}

function isApplicationPage(page) {
  const editable = (page.fields || []).filter((field) => field.type !== "hidden");
  if (!editable.length) return false;
  const text = pageText(page);
  return (
    page.stage === "application" ||
    /\b(application|apply|easy apply)\b/.test(text) ||
    editable.some((field) => labelIs(normalize(field.label), ["email", "phone", "full name", "first name", "resume", "cv"]))
  );
}

function isCompanyJobSearch(page) {
  const url = String(page.url || "").toLowerCase();
  if (url.includes("linkedin.com")) return false;
  const text = pageText(page);
  const pathOnly = url.split("?")[0];
  const searchUrl = /jobsearch|job-search|\/jobs\/search|careers\/search|search-results/.test(url);
  const genericCareers = /\/careers\/?$/.test(pathOnly);
  const searchWords = /search jobs|job search|find your next opportunity|no jobs available that match|jobs that match your search/.test(text);
  const manyJobs = (page.listings || []).length >= 2;
  if (searchUrl || genericCareers) return true;
  return searchWords && manyJobs;
}

function isJobPosting(page) {
  const editable = (page.fields || []).filter((field) => field.type !== "hidden");
  if (editable.length) return false;
  const buttons = (page.buttons || []).map(normalize);
  return buttons.some((label) => SUBMIT_BUTTONS.test(label)) || /\b(job description|about the job)\b/.test(pageText(page));
}

function optionLabels(field) {
  return (field.options || []).map((option) => (typeof option === "string" ? option : option.label || option.value || ""));
}

function matchingOptions(options, phrases) {
  const hits = [];
  for (const option of options) {
    const key = normalize(option);
    const matched = phrases.some((phrase) => key === normalize(phrase) || hasPhrase(key, normalize(phrase)));
    if (matched) hits.push(option);
  }
  return [...new Set(hits)];
}

function experiencePhrases(answers) {
  const phrases = [];
  if (answers.experienceText) phrases.push(answers.experienceText);
  if (answers.experienceYears != null) {
    const years = String(answers.experienceYears);
    phrases.push(years, `${years} year`, `${years} years`, `${years}+`, `${years}+ year`, `${years}+ years`);
  }
  return phrases;
}

const DEGREE_PHRASES = {
  "b tech": ["b tech", "btech", "bachelor of technology"],
  diploma: ["diploma"],
};

function knownValue(candidate, key) {
  const value = candidate.answers[key];
  if (value == null || String(value).trim() === "") return null;
  return String(value);
}

function catalogDecision(field, candidate) {
  const type = field.type || "text";
  const rules = [
    { id: "firstName", phrases: ["first name", "given name"], key: "firstName" },
    { id: "lastName", phrases: ["last name", "surname", "family name"], key: "lastName" },
    { id: "fullName", phrases: ["full name", "legal name", "your name", "name"], key: "fullName" },
    { id: "email", phrases: ["email", "e mail", "email address", "email id", "e mail id", "email id address"], key: "email" },
    { id: "phone", phrases: ["phone", "mobile", "phone number", "mobile number", "mobile phone", "mobile phone number", "contact number", "contact no", "mobile no", "telephone"], key: "phone" },
    { id: "location", phrases: ["location", "current location", "city", "current city", "where are you located", "where are you currently located", "where are you based", "what is your current location", "your current location", "which city are you located in", "which city do you live in"], key: "location" },
    { id: "town", phrases: ["town", "town city", "city town", "town or city"], key: "city" },
    { id: "country", phrases: ["country", "country region", "country of residence"], key: "country" },
    { id: "addressLine1", phrases: ["address line 1", "address 1", "street address", "address"], key: "addressLine1" },
    { id: "addressLine2", phrases: ["address line 2", "address 2"], key: "addressLine2" },
    { id: "postcode", phrases: ["postcode", "post code", "postal code", "zip", "zip code", "pin code", "pincode"], key: "postcode" },
    { id: "currentCompany", phrases: ["current company", "current company name", "current employer", "present company", "present employer"], key: "currentCompany" },
    { id: "currentJobTitle", phrases: ["current job title", "current title", "current position", "present title"], key: "currentJobTitle" },
    { id: "experience", phrases: ["years of experience", "total experience", "total years of experience", "overall experience"], key: "experienceText" },
    { id: "linkedin", phrases: ["linkedin", "linkedin url", "linkedin profile"], key: "linkedin" },
    { id: "github", phrases: ["github", "github url", "github profile"], key: "github" },
    { id: "institution", phrases: ["university", "college", "institution"], key: "institution" },
    { id: "education", phrases: ["education", "highest education"], key: "educationText" },
    { id: "degree", phrases: ["degree", "highest degree", "qualification"], key: "degree" },
  ];
  const rule = rules.find((item) => labelIs(field.label, item.phrases));
  if (!rule) return null;

  if (["education", "degree", "institution"].includes(rule.id) && candidate.educationAmbiguous) {
    return stopDecision(field, "More than one education record ends in the same year.");
  }

  if (type === "file") return null;

  let value = knownValue(candidate, rule.key);
  if (!value) {
    return missingDecision(field, `${rule.id} is not in profile.json or instructions.md.`);
  }
  if (rule.id === "phone" && labelIs(field.label, ["mobile phone", "mobile phone number"])) {
    const national = value.replace(/^\+91[-\s]?/, "");
    if (national) value = national;
  }

  if (type === "select" || type === "radio") {
    const phrases = rule.id === "experience"
      ? experiencePhrases(candidate.answers)
      : rule.id === "degree"
        ? DEGREE_PHRASES[normalize(value)] || [value]
        : [value];
    const exact = optionLabels(field).filter((option) => phrases.some((phrase) => normalize(option) === normalize(phrase)));
    const hits = exact.length === 1 ? exact : matchingOptions(optionLabels(field), phrases);
    if (hits.length === 1) {
      return { action: "select", field, value: hits[0], reason: `The option matches ${rule.id} from the profile.` };
    }
    return stopDecision(field, hits.length
      ? `More than one option matches ${rule.id}: ${hits.join(", ")}.`
      : `No option clearly matches ${rule.id} (${value}).`);
  }

  if (type === "checkbox") {
    return stopDecision(field, "A single checkbox is not a clear yes or no from the profile.");
  }

  const written = type === "number" && rule.id === "experience" ? String(candidate.answers.experienceYears) : value;
  if (type === "number" && rule.id === "experience" && candidate.answers.experienceYears == null) {
    return missingDecision(field, "The experience text has no number.");
  }
  return {
    action: "fill",
    field,
    value: written,
    reason: type === "number" && rule.id === "experience"
      ? `Number taken from "${value}".`
      : `Copied from ${rule.id}.`,
  };
}

function countryCodeDecision(field, candidate) {
  const label = normalize(field.label);
  if (!labelIs(label, ["country code", "phone country", "phone country code", "dial code"])) return null;
  const phone = knownValue(candidate, "phone");
  if (!phone || !phone.startsWith("+91")) {
    return missingDecision(field, "The phone number does not state a country code.");
  }
  if (field.type !== "select" && field.type !== "radio") {
    return { action: "fill", field, value: "+91", reason: "Country code taken from the phone number." };
  }
  const hits = matchingOptions(optionLabels(field), ["+91", "india", "india (+91)", "india +91"]);
  if (hits.length === 1) {
    return { action: "select", field, value: hits[0], reason: "The option matches the +91 phone number." };
  }
  return stopDecision(field, hits.length
    ? `More than one country option matches +91: ${hits.join(", ")}.`
    : "No country option clearly matches +91.");
}

function resumeDecision(field, candidate) {
  if (field.type !== "file") return null;
  const label = normalize(field.label);
  if (labelIs(label, ["cover letter"])) {
    return stopDecision(field, "A cover letter is not available.");
  }
  if (!labelIs(label, RESUME_LABELS)) return null;
  if (!candidate.resumePath) {
    return stopDecision(field, `No resume file was found. Expected ${candidate.configuredResume || "resume.pdf"} (instructions.md "Resume file").`);
  }
  return {
    action: "upload",
    field,
    value: candidate.resumePath,
    reason: `Resume file ${path.basename(candidate.resumePath)}.`,
  };
}

const RESUME_LABELS = [
  "resume", "upload resume", "resume upload", "cv", "curriculum vitae", "resume cv", "cv resume",
  "resume or cv", "upload your resume", "upload cv", "upload your cv", "attach resume",
  "attach your resume", "attach resume cv", "upload resume cv", "resume curriculum vitae",
];
const FILE_NAME = /[^\s/\\:|,()]+\.(pdf|docx?|rtf|odt|txt)\b/gi;

function fileNamesIn(text) {
  return (String(text || "").match(FILE_NAME) || []).map((name) => name.toLowerCase());
}

/**
 * A choice between previously uploaded resumes (LinkedIn Easy Apply and
 * similar). Only the saved resume whose filename is exactly the configured
 * "Saved resume name" is chosen; anything else stops and asks.
 */
function resumeChoiceDecision(field, candidate) {
  if (!["radio", "select", "checkbox"].includes(field.type)) return null;
  const options = optionLabels(field).filter((option) => fileNamesIn(option).length);
  if (!options.length) return null;
  const name = String(candidate.savedResumeName || "").trim().toLowerCase();
  const extra = { kind: "resume_selection", never: true, options };
  if (!name) {
    return stopDecision(field, `Saved resumes are offered (${options.join(", ")}) but instructions.md has no "Saved resume name". None was picked.`, extra);
  }
  const matches = options.filter((option) => fileNamesIn(option).includes(name));
  if (matches.length === 1) {
    return { action: "select", field, value: matches[0], resumeChoice: true, reason: `Saved resume ${candidate.savedResumeName} (exact filename match).` };
  }
  return stopDecision(field, matches.length
    ? `${matches.length} saved resumes are named ${candidate.savedResumeName}; it is not clear which one to use.`
    : `The saved resume ${candidate.savedResumeName} is not among the offered resumes (${options.join(", ")}).`, extra);
}

const PRIVACY_CONSENT = /(allow us to (process|store|use)|(process|processing|store|storing|use|collect|collection) (of )?(your|my) personal|consent to (the )?(processing|collection|use|storage) of (your|my) personal|agree to (the )?(processing|collection) of (your|my) personal)/;

/** Only a data-processing consent you explicitly opted into ("Consent to process personal data: yes"). Never legal declarations. */
function privacyConsentDecision(field, candidate) {
  if (field.type !== "checkbox") return null;
  if (!PRIVACY_CONSENT.test(normalize(field.label))) return null;
  if (yesNo(instructionValue(candidate.instructions, ["consent to process personal data", "privacy consent"])) !== "yes") return null;
  if (field.checked) return { action: "keep", field, value: "checked", verify: true, reason: "Already ticked; kept for your review." };
  return { action: "check", field, value: "checked", reason: 'You opted in with "Consent to process personal data: yes". Only data-processing consent boxes are ticked, never legal declarations.' };
}

function yesNo(value) {
  const first = normalize(value).split(" ")[0];
  return first === "yes" || first === "no" ? first : null;
}

const INDIA_PLACES = /\b(india|bengaluru|bangalore|chennai|hyderabad|kochi|cochin|trivandrum|thiruvananthapuram|mumbai|pune|delhi|noida|gurgaon|gurugram|kolkata|ahmedabad|coimbatore|kerala|karnataka|tamil nadu|telangana|maharashtra)\b/;

function employerNames(candidate) {
  const professional = (candidate.profile && candidate.profile.professional) || {};
  return [professional.currentCompany, ...(professional.previousRoles || []).map((role) => role.company)].map(normalize).filter((name) => name.length > 2);
}

/**
 * Yes/No declarations that employers repeat. Answers come only from what you
 * stored (npm run answers) or from your employment history; nothing is guessed.
 */
function declarationDecision(field, candidate) {
  if (!["radio", "select"].includes(field.type || "")) return null;
  const text = cleanLabel(field.label);
  const answer = (value, reason) => fillKnown(field, value === "yes" ? "Yes" : "No", reason, [value]);
  const stored = (keys, name) => {
    const raw = instructionValue(candidate.instructions, keys);
    const value = yesNo(raw);
    if (!value) return stopDecision(field, `${name} is not configured. Run npm run answers (or answer it once when asked) and it is reused.`);
    return answer(value, `Copied from your stored answer "${keys[0]}".`);
  };
  if (/non[ -]?compete|non[ -]?solicit|restrictive covenant/.test(text)) {
    return stored(["signed non-compete", "non-compete agreement", "non compete"], "Signed non-compete");
  }
  if (/\b(at least|over|above|older than|minimum of) 18\b|\b18 (years )?(of age )?(or|and) (older|over|above)\b|\bare you 18\b/.test(text)) {
    return stored(["age 18 or older", "over 18", "at least 18"], "Age 18 or older");
  }
  if (/(authori[sz]ed|eligible|permitted|entitled) to work in the country/.test(text)) {
    const raw = instructionValue(candidate.instructions, TOPIC_KEYS.visa);
    const value = yesNo(raw);
    if (!value) return stopDecision(field, "Work authorization is not configured. Run npm run answers.");
    if (value === "yes") {
      const where = normalize((candidate.jobContext && candidate.jobContext.location) || "");
      if (!INDIA_PLACES.test(where)) {
        return stopDecision(field, `Your stored work authorization is for India, and this job's location ("${(candidate.jobContext && candidate.jobContext.location) || "unknown"}") is not clearly in India. Confirm it.`);
      }
    }
    return answer(value, 'Copied from your stored "Work authorization" (job is located in India).');
  }
  if (/\b(relatives?|family members?)\b/.test(text) && /\b(employed|work(s|ing)?|employees?|pending offers?)\b/.test(text)) {
    return stored(["relatives at employer", "relatives employed at employer", "relatives at company"], "Relatives at the employer");
  }
  if (/\b(previously|formerly)\s+(worked|employed)\b|\bhave you (at any time |ever )?(worked|been employed) (for|at|with)\b|\bformer employee\b/.test(text)) {
    const names = employerNames(candidate);
    const named = names.find((name) => hasPhrase(text, name));
    if (named) return stopDecision(field, `The question names "${named}", an employer in your history. Confirm it.`);
    if (!names.length) return stopDecision(field, "Your employment history is empty in profile.json, so this was not inferred.");
    return answer("no", `None of your employers in profile.json (${names.join(", ")}) is named in the question, per your employment history.`);
  }
  return null;
}

function consentDecision(field) {
  const label = normalize(field.label);
  const consent = PRIVACY_CONSENT.test(label) || ["i agree", "terms", "privacy", "consent", "i certify", "i acknowledge", "i confirm", "i declare", "declaration", "i hereby", "i authorize", "i authorise"]
    .some((phrase) => hasPhrase(label, phrase) || label.startsWith(phrase));
  if (!consent) return null;
  return stopDecision(field, "Consent and legal declarations are never ticked automatically. Decide this one yourself.", { kind: "consent", never: true });
}

const EXPERIENCE_ALLOWED = new Set([
  "how", "many", "what", "is", "your", "do", "you", "have", "please", "enter",
  "specify", "state", "the", "of", "a", "an", "number", "total", "overall",
  "professional", "work", "years", "year", "experience", "experienced",
  "in", "to", "date", "currently", "current", "present", "now",
]);

const TOPIC_KEYS = {
  sponsorship: ["sponsorship", "require sponsorship", "requires sponsorship"],
  visa: ["visa status", "work authorization", "work authorisation", "authorized to work", "authorised to work"],
  currentCtc: ["current ctc", "current salary"],
  expectedCtc: ["expected ctc", "expected salary", "salary expectation"],
  notice: ["notice period"],
  relocation: ["willing to relocate", "relocation"],
};

const TOPIC_WORDS = {
  sponsorship: "sponsor sponsorship sponsored require requires required requiring need needs needed will would you your do does a an the to for now or in future employment work visa",
  visa: "visa status work authorization authorisation authorized authorised permit right legally legal are you your do to the a an have",
  currentCtc: "current present ctc salary compensation remuneration package what is your please enter annual my",
  expectedCtc: "expected desired expectation ctc salary compensation remuneration package what is your please enter annual my",
  notice: "notice period what is your please enter in days day months month the a an",
  relocation: "willing willingness relocate relocation open able can you are to do your a an the",
};

const TOPIC_LABEL = {
  sponsorship: "sponsorship",
  visa: "visa or work authorization",
  currentCtc: "current CTC",
  expectedCtc: "expected CTC",
  notice: "notice period",
  relocation: "relocation",
  salaryUncertain: "salary or CTC",
};

function extraWords(text, allowed) {
  const allow = allowed instanceof Set ? allowed : new Set(allowed.split(" "));
  return text.split(" ").filter((word) => word && !allow.has(word));
}

function salaryTopic(text) {
  const mentions = /\b(ctc|salary|compensation|remuneration)\b/.test(text)
    || (/\b(package|pay)\b/.test(text) && /\b(current|present|expected|desired|annual)\b/.test(text));
  if (!mentions) return null;
  const current = /\b(current|present)\b/.test(text);
  const expected = /\b(expected|desired|expectation)\b/.test(text);
  if (current && expected) return "salaryUncertain";
  if (current) return "currentCtc";
  if (expected) return "expectedCtc";
  return "salaryUncertain";
}

function detectTopics(text) {
  const topics = [];
  const sponsorship = /\b(sponsor|sponsorship|sponsored)\b/.test(text);
  if (sponsorship) topics.push("sponsorship");
  const salary = salaryTopic(text);
  if (salary) topics.push(salary);
  if (/\bnotice period\b/.test(text)) topics.push("notice");
  if (/\b(relocate|relocation)\b/.test(text)) topics.push("relocation");
  const visa = /\b(citizenship|citizen|work permit)\b/.test(text)
    || text.includes("work authorization")
    || text.includes("work authorisation")
    || text.includes("authorized to work")
    || text.includes("authorised to work")
    || text.includes("right to work")
    || (/\b(visa|h-?1b)\b/.test(text) && !sponsorship);
  if (visa) topics.push("visa");
  return topics;
}

function fillKnown(field, value, reason, phrases) {
  const type = field.type || "text";
  if (value == null || String(value).trim() === "") return missingDecision(field, reason);
  if (type === "select" || type === "radio") {
    const hits = matchingOptions(optionLabels(field), phrases || [value]);
    if (hits.length === 1) return { action: "select", field, value: hits[0], reason };
    return stopDecision(field, hits.length
      ? `More than one option matches: ${hits.join(", ")}.`
      : `No option clearly matches "${value}".`);
  }
  if (type === "checkbox") return stopDecision(field, "A single checkbox is not a clear yes or no from the profile.");
  if (type === "number") {
    const numeric = String(value).trim().match(/^\d+(?:\.\d+)?$/);
    if (!numeric) return stopDecision(field, `"${value}" is not a plain number for this field.`);
    return { action: "fill", field, value: numeric[0], reason };
  }
  return { action: "fill", field, value: String(value), reason };
}

function sensitiveDecision(field, candidate, text) {
  const topics = detectTopics(text);
  if (!topics.length) return null;
  if (topics.length > 1 || topics[0] === "salaryUncertain") {
    const label = topics.length > 1 ? topics.map((topic) => TOPIC_LABEL[topic]).join(" and ") : "salary or CTC";
    return stopDecision(field, `This question is ambiguous (${label}). Confirm the answer before continuing.`);
  }
  const topic = topics[0];
  const configured = instructionValue(candidate.instructions, TOPIC_KEYS[topic]);
  const leftover = extraWords(text, TOPIC_WORDS[topic]);
  if (leftover.length) {
    return stopDecision(field, `This ${TOPIC_LABEL[topic]} question is more specific than a configured yes or no (${leftover.join(", ")}). It was not inferred.`);
  }
  if (!configured) {
    return stopDecision(field, `${TOPIC_LABEL[topic]} is not explicitly configured. Confirm the answer before continuing.`);
  }
  return fillKnown(
    field,
    configured,
    `Copied from the configured ${TOPIC_LABEL[topic]} answer.`,
    [configured]
  );
}

function experienceSemanticDecision(field, candidate, text) {
  if (!/\byears?\b/.test(text) || !/\bexperienced?\b/.test(text)) return null;
  const leftover = extraWords(text, EXPERIENCE_ALLOWED);
  if (leftover.length) {
    return stopDecision(field, `This experience question is more specific than total professional experience (${leftover.join(", ")}). It was not inferred.`);
  }
  const answers = candidate.answers;
  if (!answers.experienceText) return missingDecision(field, "totalProfessionalExperience is empty.");
  const type = field.type || "text";
  if (type === "number") {
    if (answers.experienceYears == null) return missingDecision(field, "The experience text has no number.");
    return fillKnown(field, String(answers.experienceYears), `Number taken from "${answers.experienceText}".`);
  }
  const phrases = type === "select" || type === "radio" ? experiencePhrases(answers) : [answers.experienceText];
  return fillKnown(field, answers.experienceText, "The question asks for total professional experience.", phrases);
}

function screeningDecision(field, candidate) {
  const text = cleanLabel(field.label);
  if (!text) return null;
  return sensitiveDecision(field, candidate, text) || experienceSemanticDecision(field, candidate, text);
}

function instructionDecision(field, candidate) {
  const label = cleanLabel(field.label);
  if (!label || !candidate.instructions.has(label)) return null;
  if (field.type === "select" || field.type === "radio" || field.type === "checkbox") {
    const stored = normalize(candidate.instructions.get(label));
    const exact = optionLabels(field).filter((option) => normalize(option) === stored);
    const hits = exact.length === 1 ? exact : matchingOptions(optionLabels(field), [candidate.instructions.get(label)]);
    if (hits.length !== 1) {
      return stopDecision(field, "instructions.md has an answer, but no single option matches it.");
    }
    return { action: "select", field, value: hits[0], reason: "The option matches an instructions.md line with this exact label." };
  }
  return {
    action: "fill",
    field,
    value: candidate.instructions.get(label),
    reason: "Copied from an instructions.md line with this exact label.",
  };
}

function missingDecision(field, reason) {
  if (field.required === false) return { action: "skip", field, value: null, reason };
  return stopDecision(field, reason);
}

function stopDecision(field, reason, extra = {}) {
  return { action: "stop", field, value: null, reason, ...extra };
}

function prefilledValue(field) {
  if (!field) return "";
  if (field.type === "checkbox" && field.checked !== undefined) return field.checked ? String(field.value || "checked") : "";
  return String(field.value || "").trim();
}

/**
 * Softens a stop when that is safe: a value the site already filled is kept
 * (and listed for review at approval), and an unknown optional field is
 * skipped. Stops marked never (consent, password, resume choice) stay stops.
 */
function relaxDecision(decision, field) {
  if (!decision || decision.action !== "stop" || decision.never) return decision;
  const existing = prefilledValue(field);
  if (existing) {
    return { action: "keep", field, value: existing, verify: true, reason: `Already filled by the site; kept for your review. (${decision.reason})` };
  }
  if (field && field.required === false) return { action: "skip", field, value: null, reason: `Optional. ${decision.reason}` };
  return decision;
}

function decideField(field, candidate) {
  if (!field || !String(field.label || "").trim()) {
    return stopDecision(field || { label: "(unlabeled)" }, "The field has no label.");
  }
  if (field.type === "hidden") {
    return { action: "skip", field, value: null, reason: "Hidden field." };
  }
  if (field.type === "password") {
    return stopDecision(field, "Password fields are never filled.", { kind: "password", never: true });
  }
  const privacy = privacyConsentDecision(field, candidate);
  if (privacy) return privacy;
  const consent = consentDecision(field);
  if (consent) return consent;
  if (labelIs(field.label, ["find address", "address lookup", "search address", "start typing an address"])) {
    return { action: "skip", field, value: null, reason: "Address look-up helper; the address fields are filled directly." };
  }
  const resumeChoice = resumeChoiceDecision(field, candidate);
  if (resumeChoice) return resumeChoice;
  const resume = resumeDecision(field, candidate);
  if (resume) return resume;
  const country = countryCodeDecision(field, candidate);
  if (country) return country;
  const catalog = catalogDecision(field, candidate);
  if (catalog) return catalog;
  const instructed = instructionDecision(field, candidate);
  if (instructed) return instructed;
  const declared = declarationDecision(field, candidate);
  if (declared) return declared;
  const screening = screeningDecision(field, candidate);
  if (screening) return screening;
  return stopDecision(field, "No matching answer is stored in profile.json or instructions.md. Confirm this question before continuing.");
}

function logDecision(decision) {
  const label = decision.field?.label || "(unlabeled)";
  if (decision.action === "stop") return `[stop] ${label} — ${decision.reason}`;
  if (decision.action === "skip") return `[skipped] ${label} — ${decision.reason}`;
  if (decision.action === "keep") return `[kept] ${label} = ${decision.value} — ${decision.reason}`;
  return `[selected] ${label} = ${decision.value} — ${decision.reason}`;
}

function answerEntry(decision) {
  const value = decision.value == null ? "" : String(decision.value);
  return {
    label: decision.field?.label || "(unlabeled)",
    type: decision.field?.type || "",
    required: decision.field?.required !== false,
    action: decision.action,
    value,
    display: decision.action === "upload" ? path.basename(value) : value,
    reason: decision.reason,
    verify: Boolean(decision.verify),
    kind: decision.kind || null,
  };
}

function planApplication(input) {
  const page = input.page || {};
  const candidate = input.candidate || loadCandidate();
  const logs = [];
  const actions = [];
  const answers = [];
  const stops = [];
  const finish = (status, stop) => ({
    status,
    stopped: status !== "ready",
    submitBlocked: true,
    logs,
    actions,
    answers,
    stops,
    stop,
  });

  logs.push(`[detected] page ${page.url || "(no url)"}`);
  const security = isSecurityPage(page);
  if (security) {
    logs.push(`[stop] ${security}`);
    return finish("stopped", { field: null, reason: security });
  }
  if (isCompanyJobSearch(page)) {
    const reason = "This is a company job-search page, not the application for this job. No other job was selected.";
    logs.push(`[stop] ${reason}`);
    return finish("stopped", { field: null, reason });
  }
  if (isReviewPage(page)) {
    const reason = "This is the Review/Submit stage. The application was not submitted.";
    logs.push(`[stop] ${reason}`);
    return finish("stopped", { field: null, reason });
  }
  if (!isApplicationPage(page)) {
    const reason = isJobPosting(page)
      ? "This is a job posting, not an application form. Apply was not clicked."
      : "This page does not look like an application form. Nothing was filled.";
    logs.push(`[stop] ${reason}`);
    return finish("stopped", { field: null, reason });
  }

  for (const field of page.fields || []) {
    logs.push(`[detected] ${field.label || "(unlabeled)"} (${field.type || "text"})`);
    const decision = relaxDecision(decideField(field, candidate), field);
    logs.push(logDecision(decision));
    answers.push(answerEntry(decision));
    if (decision.action === "stop") stops.push(decision);
    else if (decision.action !== "skip") actions.push(decision);
  }

  const savedName = String(candidate.savedResumeName || "").toLowerCase();
  const savedResumeShown = savedName && String(page.text || "").toLowerCase().includes(savedName);
  if (actions.some((action) => action.resumeChoice) || (input.preferSavedResume !== false && savedResumeShown)) {
    for (let index = actions.length - 1; index >= 0; index -= 1) {
      if (actions[index].action !== "upload") continue;
      logs.push(`[skipped] ${actions[index].field.label} — the saved resume ${candidate.savedResumeName} is used instead of uploading`);
      const entry = answers.find((answer) => answer.label === actions[index].field.label && answer.action === "upload");
      if (entry) Object.assign(entry, { action: "skip", reason: `Saved resume ${candidate.savedResumeName} is used instead.` });
      actions.splice(index, 1);
    }
  }

  if (stops.length) {
    const first = stops[0];
    logs.push(`[stop] ${stops.length} question(s) need your answer. Nothing was submitted.`);
    return finish("stopped", {
      field: first.field?.label || null,
      reason: first.reason,
      kind: first.kind || "question",
      options: first.options || optionLabels(first.field || {}),
    });
  }

  const submit = (page.buttons || []).find((label) => SUBMIT_BUTTONS.test(normalize(label)));
  if (submit) logs.push(`[skipped] ${submit} — applications are never submitted without approval`);
  logs.push("[stop] The detected fields are planned. Review/Submit was not clicked.");
  return finish("ready", null);
}

function printCandidate(candidate) {
  console.log("Application filler answer sheet");
  console.log(`Resume: ${candidate.resumePath || "not found"}`);
  console.log(`Saved resume name: ${candidate.savedResumeName || "(not configured)"}`);
  const rows = [
    ["Full name", candidate.answers.fullName],
    ["First name", candidate.answers.firstName],
    ["Last name", candidate.answers.lastName],
    ["Email", candidate.answers.email],
    ["Phone", candidate.answers.phone],
    ["Location", candidate.answers.location],
    ["Current company", candidate.answers.currentCompany],
    ["Current job title", candidate.answers.currentJobTitle],
    ["Experience", candidate.answers.experienceText],
    ["LinkedIn", candidate.answers.linkedin],
    ["GitHub", candidate.answers.github],
    ["Education", candidate.answers.educationText],
    ["Degree", candidate.answers.degree],
    ["Willing to relocate", instructionValue(candidate.instructions, ["willing to relocate", "relocation"])],
    ["Sponsorship", instructionValue(candidate.instructions, ["sponsorship", "require sponsorship"])],
    ["Visa or work authorization", instructionValue(candidate.instructions, ["visa status", "work authorization", "authorized to work"])],
    ["Current CTC", instructionValue(candidate.instructions, ["current ctc", "current salary"])],
    ["Expected CTC", instructionValue(candidate.instructions, ["expected ctc", "expected salary"])],
    ["Notice period", instructionValue(candidate.instructions, ["notice period"])],
  ];
  for (const [label, value] of rows) {
    console.log(`${label}: ${value || "(unknown — will skip or stop)"}`);
  }
  console.log("No browser was opened. No application was submitted.");
}

function selfCheck() {
  const candidate = loadCandidate({ instructionsText: "" });
  const withName = loadCandidate({
    instructionsText: "First name: Joea\nLast name: Selvan\nPreferred locations: Kochi\n",
  });
  const savedResume = loadCandidate({ instructionsText: "Saved resume name: joeaselvan_resume.pdf\n" });
  const field = (label, type, extra = {}) => ({ label, type, required: true, ...extra });
  const cases = [
    {
      name: "fills known contact fields and does not submit",
      candidate,
      page: {
        url: "https://example.test/apply",
        title: "Application",
        text: "Application form",
        buttons: ["Submit application"],
        fields: [
          field("Full Name", "text"),
          field("Email", "email"),
          field("Phone", "tel"),
          field("Current Company", "text"),
          field("Current Job Title", "text"),
          field("Years of Experience", "text"),
          field("LinkedIn", "text"),
          field("GitHub", "text"),
          field("Education", "text"),
          field("Degree", "select", { options: ["Bachelor of Technology", "Master of Science"] }),
          field("Resume", "file"),
          field("City", "text", { required: false }),
        ],
      },
      expectStatus: "ready",
      expectActions: ["fill", "fill", "fill", "fill", "fill", "fill", "fill", "fill", "fill", "select", "upload"],
    },
    {
      name: "stops on a required first name",
      candidate,
      page: applicationPage([field("First Name", "text")]),
      expectStatus: "stopped",
      expectStop: "First Name",
    },
    {
      name: "uses an instructions.md first and last name",
      candidate: withName,
      page: applicationPage([field("First Name", "text"), field("Last Name", "text"), field("City", "text", { required: false })]),
      expectStatus: "ready",
      expectValues: ["Joea", "Selvan"],
    },
    {
      name: "stops on an unknown screening question",
      candidate,
      page: applicationPage([
        field("Email", "email"),
        field("Will you now or in the future require sponsorship?", "radio", { options: ["Yes", "No"] }),
      ]),
      expectStatus: "stopped",
      expectStop: "Will you now or in the future require sponsorship?",
    },
    {
      name: "stops when experience options do not clearly match",
      candidate,
      page: applicationPage([field("Years of Experience", "select", { options: ["3-5 years", "6-8 years"] })]),
      expectStatus: "stopped",
    },
    {
      name: "selects an experience option that says 1+ year",
      candidate,
      page: applicationPage([field("Years of Experience", "select", { options: ["1+ year", "3-5 years"] })]),
      expectStatus: "ready",
      expectValues: ["1+ year"],
    },
    {
      name: "stops on captcha before filling",
      candidate,
      page: { url: "https://example.test/apply", title: "Verify", text: "Please complete the reCAPTCHA", fields: [field("Email", "email")], buttons: [] },
      expectStatus: "stopped",
    },
    {
      name: "stops on a review page",
      candidate,
      page: { url: "https://example.test/review", title: "Review your application", text: "Review your application", fields: [], buttons: ["Submit"] },
      expectStatus: "stopped",
    },
    {
      name: "does not treat a company job search as an application",
      candidate,
      page: {
        url: "https://careers.example.com/in-en/careers/jobsearch",
        title: "Search Jobs | Example Corp",
        text: "Search jobs at Example Corp. Access Application. There are currently no jobs available that match your search criteria.",
        buttons: ["Accept All Cookies"],
        listings: ["Lead Backend Developer - Node.js", "Senior Lead- Java"],
        fields: [field("Email", "email")],
      },
      expectStatus: "stopped",
    },
    {
      name: "does not click apply on a job posting",
      candidate,
      page: { url: "https://example.test/job", title: "Java Developer", text: "About the job", fields: [], buttons: ["Easy Apply"] },
      expectStatus: "stopped",
    },
    {
      name: "uses total experience for an unambiguous years question",
      candidate,
      page: applicationPage([
        field("How many years of professional experience?", "text"),
        field("Total years of experience?", "text"),
        field("Years of work experience?", "text"),
      ]),
      expectStatus: "ready",
      expectValues: ["1+ year", "1+ year", "1+ year"],
    },
    {
      name: "does not infer a technology-specific experience question",
      candidate,
      page: applicationPage([field("How many years of Java experience?", "text")]),
      expectStatus: "stopped",
      expectStop: "How many years of Java experience?",
    },
    {
      name: "stops current ctc unless configured",
      candidate,
      page: applicationPage([field("Current CTC?", "text")]),
      expectStatus: "stopped",
      expectStop: "Current CTC?",
    },
    {
      name: "stops relocation unless configured",
      candidate,
      page: applicationPage([field("Are you willing to relocate?", "radio", { options: ["Yes", "No"] })]),
      expectStatus: "stopped",
      expectStop: "Are you willing to relocate?",
    },
    {
      name: "answers relocation only from an explicit preference",
      candidate: loadCandidate({ instructionsText: "Willing to relocate: Yes\n" }),
      page: applicationPage([field("Are you willing to relocate?", "radio", { options: ["Yes", "No"] })]),
      expectStatus: "ready",
      expectValues: ["Yes"],
    },
    {
      name: "stops a city-specific relocation question",
      candidate: loadCandidate({ instructionsText: "Willing to relocate: Yes\n" }),
      page: applicationPage([field("Are you willing to relocate to Bengaluru?", "radio", { options: ["Yes", "No"] })]),
      expectStatus: "stopped",
      expectStop: "Are you willing to relocate to Bengaluru?",
    },
    {
      name: "answers sponsorship only when configured",
      candidate: loadCandidate({ instructionsText: "Sponsorship: No\n" }),
      page: applicationPage([field("Do you require sponsorship?", "radio", { options: ["Yes", "No"] })]),
      expectStatus: "ready",
      expectValues: ["No"],
    },
    {
      name: "does not use current ctc as expected ctc",
      candidate: loadCandidate({ instructionsText: "Current CTC: 5 LPA\n" }),
      page: applicationPage([field("Expected CTC?", "text")]),
      expectStatus: "stopped",
      expectStop: "Expected CTC?",
    },
    {
      name: "answers notice period only when configured",
      candidate: loadCandidate({ instructionsText: "Notice period: 30 days\n" }),
      page: applicationPage([field("Notice period?", "text")]),
      expectStatus: "ready",
      expectValues: ["30 days"],
    },
    {
      name: "does not infer visa status from sponsorship",
      candidate: loadCandidate({ instructionsText: "Sponsorship: No\n" }),
      page: applicationPage([field("Are you authorized to work in India?", "radio", { options: ["Yes", "No"] })]),
      expectStatus: "stopped",
      expectStop: "Are you authorized to work in India?",
    },
    {
      name: "selects the saved resume with the exact configured filename",
      candidate: savedResume,
      page: applicationPage([
        field("Resume", "radio", { options: ["joeaselvan_resume.pdf Last used on 12/10/2026", "old_cv.pdf Uploaded 01/02/2025"] }),
        field("Upload resume", "file"),
      ]),
      expectStatus: "ready",
      expectActions: ["select"],
      expectValues: ["joeaselvan_resume.pdf Last used on 12/10/2026"],
    },
    {
      name: "stops when two saved resumes share the configured name",
      candidate: savedResume,
      page: applicationPage([field("Resume", "radio", { options: ["joeaselvan_resume.pdf Last used on 12/10/2026", "joeaselvan_resume.pdf Uploaded 03/03/2026"] })]),
      expectStatus: "stopped",
      expectStop: "Resume",
      expectKind: "resume_selection",
    },
    {
      name: "stops when the configured saved resume is not offered",
      candidate: savedResume,
      page: applicationPage([field("Resume", "radio", { options: ["old_cv.pdf", "resume_2024.pdf"], required: false })]),
      expectStatus: "stopped",
      expectKind: "resume_selection",
    },
    {
      name: "never picks a saved resume when no name is configured",
      candidate,
      page: applicationPage([field("Resume", "radio", { options: ["a.pdf", "b.pdf"] })]),
      expectStatus: "stopped",
      expectKind: "resume_selection",
    },
    {
      name: "keeps a value the site already filled and flags it",
      candidate,
      page: applicationPage([field("Email", "email"), field("Portfolio website", "text", { value: "https://example.dev" })]),
      expectStatus: "ready",
      expectActions: ["fill", "keep"],
    },
    {
      name: "never keeps a pre-ticked consent box",
      candidate,
      page: applicationPage([field("I agree to the terms and privacy policy", "checkbox", { checked: true, value: "I agree" })]),
      expectStatus: "stopped",
      expectKind: "consent",
    },
    {
      name: "skips an unknown optional question",
      candidate,
      page: applicationPage([field("Email", "email"), field("How did you hear about us?", "text", { required: false })]),
      expectStatus: "ready",
      expectActions: ["fill"],
    },
    {
      name: "a reCAPTCHA footer is not a security stop",
      candidate,
      page: { ...applicationPage([field("Email", "email")]), text: "Application form. This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply." },
      expectStatus: "ready",
    },
  ];

  let failed = 0;
  for (const test of cases) {
    const plan = planApplication({ page: test.page, candidate: test.candidate });
    const problems = [];
    if (plan.status !== test.expectStatus) problems.push(`status ${plan.status}`);
    if (plan.actions.some((action) => action.action === "submit" || SUBMIT_BUTTONS.test(normalize(action.value)))) {
      problems.push("submit action");
    }
    if (test.expectActions && plan.actions.map((action) => action.action).join(",") !== test.expectActions.join(",")) {
      problems.push(`actions ${plan.actions.map((action) => action.action).join(",")}`);
    }
    if (test.expectValues && test.expectValues.some((value, index) => plan.actions[index]?.value !== value)) {
      problems.push(`values ${plan.actions.map((action) => action.value).join(" | ")}`);
    }
    if (test.expectStop && plan.stop?.field !== test.expectStop) problems.push(`stop ${plan.stop?.field}`);
    if (test.expectKind && plan.stop?.kind !== test.expectKind) problems.push(`stop kind ${plan.stop?.kind}`);
    if (problems.length) {
      failed += 1;
      console.log(`FAIL ${test.name}: ${problems.join("; ")}`);
      console.log(plan.logs.join("\n"));
    } else {
      console.log(`PASS ${test.name}`);
    }
  }
  if (!candidate.resumePath) {
    failed += 1;
    console.log("FAIL resume file was not found");
  }
  if (failed) {
    console.log(`${failed} self-check failure(s).`);
    process.exitCode = 1;
    return;
  }
  console.log("Self-check passed. No browser was opened.");
}

function applicationPage(fields) {
  return {
    url: "https://example.test/apply",
    title: "Application",
    text: "Application form",
    buttons: ["Submit"],
    fields,
  };
}

function main() {
  if (process.argv.includes("--self-check")) {
    selfCheck();
    return;
  }
  const urlArg = process.argv.find((arg) => arg.startsWith("--url="));
  if (urlArg) {
    console.log("This command does not open a job URL.");
    console.log("Pass a page snapshot to planApplication() from the Cursor browser session.");
    console.log("No application was submitted.");
    return;
  }
  printCandidate(loadCandidate());
}

module.exports = {
  SUBMIT_BUTTONS,
  SELF_CHECK_INSTRUCTIONS,
  LOCAL_INSTRUCTIONS_PATH,
  loadCandidate,
  planApplication,
  decideField,
  relaxDecision,
  prefilledValue,
  isCompanyJobSearch,
  normalize,
  cleanLabel,
  optionLabels,
};

if (require.main === module) main();
