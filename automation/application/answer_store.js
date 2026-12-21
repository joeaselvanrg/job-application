/**
 * Screening answers you give are stored in instructions.local.md (git-ignored,
 * so CTC and similar answers never reach the repository) under
 * "## Saved screening answers" as plain `Label: answer` lines. The form filler
 * reads instructions.md and then this file. Only answers you typed are
 * written here.
 *
 *   npm run answers   asks the common screening questions (notice period,
 *                     CTC, sponsorship, work authorization, relocation)
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const { loadCandidate, normalize, cleanLabel, LOCAL_INSTRUCTIONS_PATH } = require("../application_filler");

const ROOT = path.resolve(__dirname, "..", "..");
const ANSWERS_PATH = LOCAL_INSTRUCTIONS_PATH;
const FILE_TITLE = "# Private screening answers\n\nThis file is git-ignored. It is read after instructions.md, so lines here win.";
const SECTION = "## Saved screening answers";
const SECTION_NOTE = "Answers you gave with `npm run answers` or while applying. Each line is used for form questions with that topic or that exact label. Edit or delete lines freely.";

const COMMON_QUESTIONS = [
  { key: "Notice period", hint: "for example Immediate, 15 days, 30 days" },
  { key: "Current CTC", hint: "for example 3.6 LPA" },
  { key: "Expected CTC", hint: "for example 5 LPA" },
  { key: "Sponsorship", hint: "do you need visa sponsorship? Yes or No" },
  { key: "Work authorization", hint: "for example Yes (authorized to work in India)" },
  { key: "Willing to relocate", hint: "Yes or No" },
  { key: "Age 18 or older", hint: "Yes or No" },
  { key: "Relatives at employer", hint: "do you have relatives at the companies you apply to? Yes or No (answered for every employer)" },
  { key: "Signed non-compete", hint: "have you signed a non-compete / non-solicitation / confidentiality agreement with a previous employer? Yes or No" },
  { key: "Consent to process personal data", hint: "Yes = tick \"allow us to process my personal information\" boxes automatically (legal declarations are never ticked)" },
  { key: "Address line 1", hint: "only if forms ask for a street address" },
  { key: "Address line 2", hint: "optional" },
  { key: "Postcode", hint: "PIN code, only if forms ask" },
];

/** A key whose parsed form equals the filler's cleaned form label. */
function storageKey(label) {
  return String(label || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/:/g, " ")
    .replace(/\b(optional|required|mandatory)\b/gi, " ")
    .replace(/[*()]/g, " ")
    .replace(/^[\s#>\-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function canStore(label) {
  const key = storageKey(label);
  return Boolean(key) && key.length <= 120 && normalize(key) === cleanLabel(label);
}

function readLines(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").split(/\r?\n/) : [];
}

function sectionRange(lines) {
  const start = lines.findIndex((line) => line.trim() === SECTION);
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,2}\s/.test(lines[index]) || lines[index].trim() === "---") {
      end = index;
      break;
    }
  }
  return { start, end };
}

function lineKey(line) {
  const match = String(line).match(/^\s*([^:#\n][^:]{0,120}):\s*(\S.*)$/);
  return match ? normalize(match[1]) : null;
}

/** Writes (or replaces, or with an empty value removes) one saved answer. */
function saveAnswer(label, value, filePath = ANSWERS_PATH) {
  const key = storageKey(label);
  const answer = String(value == null ? "" : value).replace(/[\r\n]+/g, " ").trim();
  if (!canStore(label)) return { saved: false, reason: "This label cannot be stored as a single instructions line." };
  const lines = readLines(filePath);
  let range = sectionRange(lines);
  if (!range) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) lines.push("", "---");
    else lines.push(FILE_TITLE);
    lines.push("", SECTION, "", SECTION_NOTE, "");
    range = sectionRange(lines);
  }
  const target = normalize(key);
  const kept = [];
  for (let index = range.start + 1; index < range.end; index += 1) {
    if (lineKey(lines[index]) !== target) kept.push(lines[index]);
  }
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  if (answer && kept.length && !lineKey(kept[kept.length - 1])) kept.push("");
  if (answer) kept.push(`${key}: ${answer}`);
  const next = [...lines.slice(0, range.start + 1), ...kept, "", ...lines.slice(range.end)];
  fs.writeFileSync(filePath, `${next.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "")}\n`);
  return { saved: true, key, value: answer };
}

function savedAnswers(filePath = ANSWERS_PATH) {
  const lines = readLines(filePath);
  const range = sectionRange(lines);
  if (!range) return [];
  return lines.slice(range.start + 1, range.end).filter((line) => lineKey(line)).map((line) => {
    const index = line.indexOf(":");
    return { key: line.slice(0, index).trim(), value: line.slice(index + 1).trim() };
  });
}

async function questionnaire({ filePath = ANSWERS_PATH, input = process.stdin, output = process.stdout } = {}) {
  const candidate = filePath === ANSWERS_PATH ? loadCandidate() : loadCandidate({ instructionsPath: filePath });
  const rl = readline.createInterface({ input, output });
  const queued = [];
  const waiting = [];
  let closed = false;
  rl.on("line", (line) => (waiting.length ? waiting.shift()(line) : queued.push(line)));
  rl.on("close", () => {
    closed = true;
    while (waiting.length) waiting.shift()("");
  });
  const ask = (question) => {
    output.write(question);
    if (queued.length) return Promise.resolve(String(queued.shift()).trim());
    if (closed) return Promise.resolve("");
    return new Promise((resolve) => waiting.push((line) => resolve(String(line || "").trim())));
  };
  output.write("Screening answers. Type the true answer, press Enter to keep the current one, or type CLEAR to remove it.\n");
  output.write("Only answer what is true for you. Questions left empty make the run ask you again when a form needs them.\n\n");
  try {
    for (const question of COMMON_QUESTIONS) {
      const current = candidate.instructions.get(normalize(question.key)) || "";
      const answer = await ask(`${question.key} (${question.hint})${current ? ` [${current}]` : ""}: `);
      if (!answer) continue;
      const result = saveAnswer(question.key, /^clear$/i.test(answer) ? "" : answer, filePath);
      output.write(result.value ? `  saved ${result.key}: ${result.value}\n` : `  removed ${question.key}\n`);
    }
  } finally {
    rl.close();
  }
  const saved = savedAnswers(filePath);
  output.write(`\n${saved.length} saved answer(s) in ${path.relative(ROOT, filePath) || filePath}:\n`);
  for (const item of saved) output.write(`  ${item.key}: ${item.value}\n`);
}

function selfCheck() {
  const os = require("os");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "answers-")), "instructions.md");
  fs.writeFileSync(file, "# Rules\n\nNotice period: 60 days\n\n## Queue policy\n\nRedirect policy: continue\n");
  const failures = [];
  const check = (name, ok) => {
    if (!ok) failures.push(name);
  };
  saveAnswer("Notice period", "30 days", file);
  saveAnswer("Are you willing to work from our Kochi office? *", "Yes", file);
  saveAnswer("Notice period", "Immediate", file);
  const text = fs.readFileSync(file, "utf8");
  const candidate = loadCandidate({ instructionsPath: file });
  check("section created once", text.split(SECTION).length === 2);
  check("replaced, not duplicated", (text.match(/^Notice period: /gm) || []).length === 2 && text.includes("Notice period: Immediate"));
  check("later saved line wins over the earlier one", candidate.instructions.get("notice period") === "Immediate");
  check("exact label is readable by the filler", candidate.instructions.get(cleanLabel("Are you willing to work from our Kochi office? *")) === "Yes");
  check("other sections untouched", text.includes("## Queue policy\n\nRedirect policy: continue"));
  check("label with a colon is stored without it", canStore("Notice period: in days") && storageKey("Notice period: in days") === "Notice period in days");
  saveAnswer("Notice period", "", file);
  check("empty value removes the line", !/^Notice period: Immediate/m.test(fs.readFileSync(file, "utf8")));
  if (failures.length) {
    console.error(`Answer store self-check failed: ${failures.join("; ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("Answer store self-check passed (7 checks).");
}

module.exports = { ANSWERS_PATH, COMMON_QUESTIONS, storageKey, canStore, saveAnswer, savedAnswers, questionnaire };

if (require.main === module) {
  if (process.argv.includes("--self-check")) selfCheck();
  else questionnaire().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
