/**
 * Apply to queued jobs (data/browser-queue.json) on their own platforms, one
 * browser profile per platform. For each job: strict job-page validation,
 * application method detection, form filling from profile.json /
 * instructions.md / resume, and a final approval gate. Nothing is submitted
 * without typing SUBMIT for that specific application, and "submitted" is
 * recorded only when the platform shows a confirmation.
 *
 * This runner never types credentials and never solves CAPTCHA, OTP, or MFA.
 *
 *   npm run apply                         (1 job)
 *   npm run apply -- --limit 3
 *   npm run apply -- --platform linkedin --limit 2
 *   npm run apply -- --retry              (re-queue login/redirect failures)
 *   npm run apply -- --approve-batch      (you approve the whole batch up front:
 *                                          complete forms are submitted, jobs that
 *                                          need you are skipped, security checks
 *                                          stop the run)
 */

const fs = require("fs/promises");
const path = require("path");

const { loadCandidate } = require("./application_filler");
const { loadCriteria } = require("./discovery/search_queries");
const { loadProcessedKeys, recordOutcome, JobHistory } = require("./application/application_logger");
const { processJob } = require("./application/application_engine");
const { createCliInteraction, createBatchInteraction } = require("./application/approval_gate");
const { openSession } = require("./browser/session_manager");
const { SNAPSHOT_STATUSES, employerPage, saveSnapshot } = require("./application/page_snapshot");
const { browserClosed } = require("./browser/browser_manager");
const { createPlatform, platformForJob } = require("./platforms");

const ROOT = path.resolve(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "data", "browser-queue.json");

const HOLD_OPEN = new Set([
  "application_stopped_unknown_question",
  "resume_selection_required",
  "consent_required",
  "application_stopped_validation",
  "application_form_incomplete",
  "approval_pending",
  "submission_unconfirmed",
  "manual_submit_unconfirmed",
  "application_started",
  "captcha_detected",
  "login_required",
]);

function readArgs(argv) {
  const value = (name) => {
    const index = argv.indexOf(name);
    if (index >= 0) return argv[index + 1];
    const inline = argv.find((arg) => arg.startsWith(`${name}=`));
    return inline ? inline.slice(name.length + 1) : undefined;
  };
  const limit = Number(value("--limit"));
  const delay = Number(value("--delay"));
  const platform = value("--platform");
  return {
    login: argv.includes("--login"),
    retry: argv.includes("--retry"),
    approveBatch: argv.includes("--approve-batch"),
    limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1,
    delayMs: Number.isFinite(delay) && delay >= 0 ? delay : 4000,
    platforms: platform ? platform.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean) : null,
  };
}

/**
 * Whether the queue continues after a job. Redirects follow instructions.md
 * ("Redirect policy", "Max consecutive redirects"); security checks, missing
 * logins, and anything waiting on the user pause the queue with the browser
 * left open (see holdForUser).
 */
const BATCH_STOP_ALL = new Set(["captcha_detected", "login_required"]);

function queueDecision(status, state, criteria = {}, options = {}) {
  if (status === "job_url_redirected") {
    state.consecutiveRedirects = (state.consecutiveRedirects || 0) + 1;
    if (criteria.redirectPolicy === "stop") return { stop: true, holdOpen: false, reason: "Redirect policy is \"stop\" in instructions.md." };
    const limit = criteria.maxConsecutiveRedirects || 2;
    if (state.consecutiveRedirects >= limit) {
      return { stop: true, holdOpen: false, reason: `${state.consecutiveRedirects} job links in a row redirected away from the job; stopping so the platform is not hammered.` };
    }
    return { stop: false, holdOpen: false, reason: "Redirect recorded; continuing with the next queued job." };
  }
  state.consecutiveRedirects = 0;
  if (options.batch) {
    if (BATCH_STOP_ALL.has(status)) return { stop: true, holdOpen: true, reason: "A login or security check appeared. The whole run stops; the browser stays open for you." };
    return { stop: false, holdOpen: false, reason: "" };
  }
  if (HOLD_OPEN.has(status)) return { stop: true, holdOpen: true, reason: "This application needs you; the browser stays open." };
  return { stop: false, holdOpen: false, reason: "" };
}

/**
 * An application needs you: the browser stays open and the run waits. At a
 * terminal, Enter moves on to the next job; without one, the run ends when
 * the window is closed. Returns "next", "stop", or "closed".
 */
async function holdForUser({ context, interaction, remaining, log = console.log }) {
  const closing = new AbortController();
  const closed = browserClosed(context).then(() => {
    closing.abort();
    return "closed";
  });
  if (interaction.interactive && typeof interaction.waitForNext === "function") {
    return Promise.race([closed, interaction.waitForNext({ remaining, signal: closing.signal })]);
  }
  log("The browser is left open for you. Close the window when you are done.");
  return closed;
}

async function readQueue(queuePath = QUEUE_PATH) {
  try {
    const parsed = JSON.parse(await fs.readFile(queuePath, "utf8"));
    return Array.isArray(parsed) ? parsed : parsed.jobs || [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function runLogin() {
  const { context, page } = await openSession("linkedin");
  const adapter = createPlatform("linkedin", { page, context });
  const result = await adapter.authenticate({ wait: true });
  console.log(`linkedin: ${result.status} — ${result.reason}`);
  await context.close().catch(() => {});
}

async function main() {
  const args = readArgs(process.argv);
  if (args.login) {
    await runLogin();
    return;
  }
  const criteria = loadCriteria();
  const candidate = loadCandidate();
  if (!candidate.resumePath) console.log(`Warning: resume file ${candidate.configuredResume || "resume.pdf"} was not found; resume fields will stop the run.`);
  const queue = await readQueue();
  if (!queue.length) {
    console.log("data/browser-queue.json is empty. Run: npm run discover, then npm run match.");
    return;
  }
  const processed = await loadProcessedKeys({ retry: args.retry });
  const pending = queue
    .filter((job) => !processed.has(job))
    .filter((job) => !args.platforms || args.platforms.includes(platformForJob(job)))
    .slice(0, args.limit);
  if (!pending.length) {
    console.log("Every queued job already has a recorded outcome. Use --retry to re-queue login or redirect failures.");
    return;
  }

  const interaction = args.approveBatch ? createBatchInteraction() : createCliInteraction();
  if (args.approveBatch) console.log(`Batch approval is on for ${pending.length} job(s): complete forms are submitted; jobs that need you are skipped.`);
  const history = await JobHistory.load();
  const state = { consecutiveRedirects: 0 };
  const groups = new Map();
  for (const job of pending) {
    const platform = platformForJob(job);
    if (!groups.has(platform)) groups.set(platform, []);
    groups.get(platform).push(job);
  }

  let stopAll = false;
  let remaining = pending.length;
  for (const [platform, jobs] of groups) {
    if (stopAll) break;
    console.log(`\n=== ${platform}: ${jobs.length} job(s)`);
    const session = await openSession(platform, { log: console.log });
    const { context } = session;
    let { page } = session;
    try {
      if (platform !== "company_careers") {
        const auth = await createPlatform(platform, { page, context, criteria }).authenticate({ wait: false });
        if (auth.status !== "logged_in") {
          console.log(`${platform}: ${auth.reason}`);
          remaining -= jobs.length;
          console.log(`Skipped ${jobs.length} ${platform} job(s); nothing was recorded for them.`);
          continue;
        }
      }
      jobsLoop: for (const job of jobs) {
        remaining -= 1;
        let tries = 0;
        let resume = null;
        retryJob: for (;;) {
        console.log(`\n--- ${job.jobTitle || job.title} — ${job.company} (${job.url})`);
        let outcome;
        try {
          outcome = await processJob({ context, page, job, candidate, criteria, interaction, resumeFrom: resume, log: console.log });
        } catch (error) {
          if (/Target (page, context or browser )?(has been )?closed|browser has been closed/i.test(error.message)) {
            outcome = { result: "browser_closed", reason: "The browser was closed during the run.", finalUrl: "" };
          } else {
            outcome = { result: "error", reason: error.message.split("\n")[0], finalUrl: page.isClosed() ? "" : page.url() };
          }
        }
        await recordOutcome(job, outcome, { history });
        console.log(`[result] ${outcome.result} — ${outcome.reason}`);
        if (SNAPSHOT_STATUSES.has(outcome.result)) {
          const saved = await saveSnapshot({ context, page, job, outcome }).catch(() => null);
          if (saved) console.log(`[snapshot] Saved what this page looked like to ${path.relative(ROOT, saved)}`);
        }
        if (outcome.result === "browser_closed") return;
        const decision = queueDecision(outcome.result, state, criteria, { batch: args.approveBatch });
        if (decision.reason) console.log(decision.reason);
        if (decision.stop) {
          const next = decision.holdOpen ? await holdForUser({ context, interaction, remaining }) : "stop";
          if (next === "closed") return;
          if (next === "retry" && tries < 3) {
            // You signed in or finished a step in the browser: open the same job again; the saved login is reused.
            tries += 1;
            if (page.isClosed()) page = await context.newPage();
            resume = employerPage({ context, page, platform });
            for (const extra of context.pages()) if (extra !== page && extra !== resume) await extra.close().catch(() => {});
            console.log(resume ? `Continuing this application from the page you are on (${new URL(resume.url()).hostname})...` : "Filling this application again...");
            continue retryJob;
          }
          if (next === "stop" || next === "retry") {
            stopAll = true;
            break jobsLoop;
          }
        }
        if (page.isClosed()) page = await context.newPage();
        for (const extra of context.pages()) if (extra !== page) await extra.close().catch(() => {});
        if (remaining) console.log(`Going to the next job (${remaining} left)...`);
        await page.waitForTimeout(args.delayMs);
        break;
        }
      }
    } finally {
      await context.close().catch(() => {});
    }
  }
  console.log("\nDone. Outcomes are in applications.csv and data/job-history.json.");
}

module.exports = { HOLD_OPEN, readArgs, queueDecision, holdForUser, readQueue };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
