/**
 * npm test                 every self-check, unit tests, offline browser tests
 * npm test -- --no-browser skip the Chromium tests
 *
 * Also verifies that the real applications.csv and data/job-history.json are
 * unchanged by the run.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SELF_CHECKS = [
  "automation/application_filler.js",
  "automation/external_apply.js",
  "automation/job_collector.js",
  "automation/job_matcher.js",
  "automation/browser_queue.js",
  "automation/browser_runner.js",
  "automation/discovery/search_queries.js",
  "automation/application/answer_store.js",
];
const PROTECTED = ["applications.csv", path.join("data", "job-history.json")];

function digest(file) {
  const full = path.join(ROOT, file);
  return fs.existsSync(full) ? crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex") : "missing";
}

function run(label, args) {
  console.log(`\n### ${label}`);
  const child = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit", env: process.env });
  return child.status === 0;
}

const before = PROTECTED.map(digest);
const results = [];
for (const script of SELF_CHECKS) results.push([`self-check ${script}`, run(script, [script, "--self-check"])]);
results.push(["unit tests", run("unit tests", ["automation/tests/unit.test.js"])]);
if (!process.argv.includes("--no-browser")) results.push(["browser tests", run("browser tests (offline Chromium)", ["automation/tests/browser.test.js"])]);
const after = PROTECTED.map(digest);
results.push(["applications.csv and job history untouched", before.every((value, index) => value === after[index])]);

console.log("\n### Summary");
for (const [label, ok] of results) console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
