/**
 * Fast terminal pipeline. Does not open a browser and does not wait for one.
 *
 *   node automation/pipeline.js
 */

const { collectJobs } = require("./job_collector");
const { buildShortlist } = require("./job_matcher");
const { buildQueue } = require("./browser_queue");

function printCollection(payload) {
  console.log(`Collected ${payload.count} jobs. Duplicates removed ${payload.removedDuplicates}. Already processed ${payload.removedProcessed}.`);
}

function printShortlist(payload) {
  console.log(`Shortlisted ${payload.jobs.length} jobs. Rejected ${payload.rejected}.`);
  for (const job of payload.jobs) {
    console.log(`${String(job.matchScore).padStart(3, " ")}  ${String(job.eligibility).padEnd(9, " ")}  ${job.jobTitle} — ${job.company}`);
  }
}

function printQueue(payload) {
  console.log(`Queued ${payload.count} jobs. Skipped ${payload.skipped} already attempted.`);
  for (const job of payload.jobs) {
    console.log(`${String(job.priority).padStart(2, " ")}  ${String(job.score).padStart(3, " ")}  ${job.applicationType.padEnd(10, " ")}  ${job.title} — ${job.company}`);
  }
}

async function runPipeline() {
  const started = Date.now();
  const collected = await collectJobs();
  printCollection(collected);
  const shortlist = await buildShortlist();
  printShortlist(shortlist);
  const queue = await buildQueue();
  printQueue(queue);
  console.log(`Pipeline finished in ${Date.now() - started}ms.`);
  console.log("Wrote data/jobs.json, data/shortlisted-jobs.json, and data/browser-queue.json.");
  console.log("No browser was opened.");
  return { collected, shortlist, queue };
}

async function main() {
  await runPipeline();
}

module.exports = { runPipeline };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
