/**
 * Final human approval. Before any final Submit/Apply click the run shows the
 * company, title, URLs, every answer it entered, values the site prefilled,
 * skipped and unanswered questions, and the resume, then waits for:
 *
 *   SUBMIT  click the final button for this one application
 *   MANUAL  you submit (or not) yourself in the browser
 *   SKIP    leave it unsubmitted
 *
 * Questions the run has no stored answer for are asked here one by one
 * (askAnswer); what you type is filled in and, if you agree, saved.
 *
 * Without an interactive terminal the answer is "unavailable" and nothing is
 * submitted.
 */

const readline = require("readline");

function buildSummary({ job = {}, platform = "", page = null, answers = [], finalButton = null, note = "" }) {
  const entered = answers.filter((answer) => ["fill", "select", "upload", "check"].includes(answer.action));
  const uploads = entered.filter((answer) => answer.action === "upload").map((answer) => answer.display);
  const savedChoice = entered.find((answer) => /saved resume/i.test(answer.reason || ""));
  return {
    platform,
    company: job.company || "",
    title: job.jobTitle || job.title || "",
    jobUrl: job.url || job.jobUrl || "",
    applicationUrl: page && typeof page.url === "function" ? page.url() : "",
    resume: uploads.length
      ? `uploaded ${uploads.join(", ")}`
      : savedChoice
        ? `saved resume selected: ${savedChoice.display}`
        : "not uploaded or selected by this run (check what the form shows)",
    finalButton: finalButton ? finalButton.aria || finalButton.text || "" : "",
    note,
    entered,
    prefilled: answers.filter((answer) => answer.action === "keep"),
    skipped: answers.filter((answer) => answer.action === "skip" && !/hidden field/i.test(answer.reason || "")),
    unanswered: answers.filter((answer) => answer.action === "stop"),
  };
}

function formatSummary(summary) {
  const lines = [
    "",
    "==================== FINAL REVIEW — NOT SUBMITTED ====================",
    `Platform:          ${summary.platform}`,
    `Company:           ${summary.company}`,
    `Job title:         ${summary.title}`,
    `Job URL:           ${summary.jobUrl}`,
    `Application page:  ${summary.applicationUrl}`,
    `Resume:            ${summary.resume}`,
    `Final button:      ${summary.finalButton || "(none)"}`,
  ];
  const section = (title, items, render) => {
    lines.push(`${title}:`);
    if (!items.length) lines.push("  (none)");
    for (const item of items) lines.push(`  - ${render(item)}`);
  };
  section("Answers entered by this run", summary.entered, (item) => `${item.label}: ${item.display}`);
  section("Already filled by the site (please verify)", summary.prefilled, (item) => `${item.label}: ${item.value}`);
  section("Skipped (optional, no stored answer)", summary.skipped, (item) => item.label);
  section("Unanswered", summary.unanswered, (item) => `${item.label} — ${item.reason}`);
  if (summary.note) lines.push(`Note: ${summary.note}`);
  lines.push("=======================================================================");
  return lines.join("\n");
}

function createCliInteraction(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const interactive = options.interactive !== undefined ? options.interactive : Boolean(input.isTTY);
  const write = (text) => output.write(`${text}\n`);
  const ask = (question) => new Promise((resolve) => {
    const rl = readline.createInterface({ input, output });
    rl.question(question, (answer) => {
      rl.close();
      resolve(String(answer || "").trim());
    });
  });

  return {
    interactive,
    async approve(summary) {
      write(formatSummary(summary));
      if (!interactive) {
        write("No interactive terminal, so nothing was submitted. Run npm run apply in a terminal to review it.");
        return "unavailable";
      }
      const answer = await ask(`Type SUBMIT to click "${summary.finalButton || "the final button"}", MANUAL to handle it yourself in the browser, or SKIP: `);
      if (/^submit$/i.test(answer)) return "submit";
      if (/^manual$/i.test(answer)) return "manual";
      return "skip";
    },
    async resolveStop({ job = {}, stop = {}, stops = [] }) {
      write("");
      write(`---- Paused: ${job.jobTitle || job.title || ""} — ${job.company || ""}`);
      const items = stops.length ? stops.map((item) => `${item.field?.label || item.label || "(page)"} — ${item.reason}`) : [`${stop.field || "(page)"} — ${stop.reason}`];
      items.forEach((item) => write(`  - ${item}`));
      write("Nothing was submitted. Known answers were filled; the questions above were left for you.");
      if (!interactive) return "stop";
      const answer = await ask("Answer them yourself in the browser and type CONTINUE, or type STOP to leave this application: ");
      return /^continue$/i.test(answer) ? "continue" : "stop";
    },
    async askAnswer({ job = {}, field = {}, reason = "", options = [], index = 1, total = 1 }) {
      if (!interactive) return "";
      write("");
      write(`---- Question ${index} of ${total} for ${job.jobTitle || job.title || "this job"} — ${job.company || ""}`);
      write(`${field.label} (${field.required === false ? "optional" : "required"}, ${field.type || "text"})`);
      if (reason) write(`Why it asks: ${reason}`);
      options.forEach((option, position) => write(`  ${position + 1}) ${option}`));
      const how = options.length ? "Type the option number or its text" : "Type your answer";
      return ask(`${how}, or press Enter to answer it yourself in the browser: `);
    },
    async askSave(label) {
      if (!interactive) return false;
      const answer = await ask(`Save this answer for "${label}" in instructions.local.md for future applications? (Y/n): `);
      return !/^n(o)?$/i.test(answer);
    },
    async waitForManualSubmit() {
      if (!interactive) return "skip";
      const answer = await ask("Submit it yourself in the browser if you want to, then type DONE (or SKIP if you did not submit): ");
      return /^done$/i.test(answer) ? "done" : "skip";
    },
    /** Keeps the browser open until you answer here ("next", "retry" or "stop") or close it (signal aborts: "stop"). */
    async waitForNext({ remaining = 0, signal } = {}) {
      if (!interactive || signal?.aborted) return "stop";
      const again = "type RETRY to fill this application again (after you signed in or finished a step)";
      const question = remaining
        ? `Finish in the browser if you want to, then ${again}, press Enter for the next job (${remaining} left), or type STOP to end the run: `
        : `Finish in the browser if you want to, then ${again}, or press Enter to end the run: `;
      const rl = readline.createInterface({ input, output });
      const answer = await new Promise((resolve) => {
        rl.once("close", () => resolve("stop"));
        signal?.addEventListener("abort", () => rl.close(), { once: true });
        rl.question(question, resolve);
      });
      rl.close();
      if (/^(retry|r|again)$/i.test(String(answer).trim())) return "retry";
      return remaining && !/^(stop|quit|exit|q)$/i.test(String(answer).trim()) ? "next" : "stop";
    },
  };
}

/**
 * Batch approval (`npm run apply -- --approve-batch`): you approved this batch
 * in advance, so a complete form at its final step is submitted. Anything
 * that needs you (unknown required question, ambiguous resume, consent box)
 * stops that one job; nothing is typed that is not stored.
 */
function createBatchInteraction(options = {}) {
  const output = options.output || process.stdout;
  const write = (text) => output.write(`${text}\n`);
  return {
    interactive: false,
    batch: true,
    async approve(summary) {
      write(formatSummary(summary));
      if (summary.unanswered.length) {
        write("Batch approval: unanswered questions remain, so this one is skipped.");
        return "skip";
      }
      write("Batch approval: submitting this application (approved in advance for this batch).");
      return "submit";
    },
    async resolveStop({ job = {}, stop = {}, stops = [] }) {
      const items = stops.length ? stops.map((item) => `${item.field?.label || "(page)"} — ${item.reason}`) : [`${stop.field || "(page)"} — ${stop.reason}`];
      write(`---- Skipping ${job.jobTitle || job.title || ""} — ${job.company || ""}: needs you`);
      items.forEach((item) => write(`  - ${item}`));
      return "stop";
    },
    async waitForManualSubmit() {
      return "skip";
    },
  };
}

module.exports = { buildSummary, formatSummary, createCliInteraction, createBatchInteraction };
