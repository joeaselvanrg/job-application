/**
 * Score discovered jobs and build the apply queue. Does not open a browser.
 *
 *   npm run match
 *   npm run match -- --retry   (re-queue login/redirect failures)
 */

const { collectJobs } = require("./job_collector");
const { buildShortlist } = require("./job_matcher");
const { buildQueue } = require("./browser_queue");

async function runMatch(options = {}) {
  const collected = await collectJobs({ retry: options.retry === true, importPaths: options.importPaths });
  console.log(`Collected ${collected.count} jobs from data/discovered-jobs.json. Duplicates removed ${collected.removedDuplicates}. Unverified ${collected.removedUnverified}. Already processed ${collected.removedProcessed}.`);
  const shortlist = await buildShortlist();
  console.log(`Shortlisted ${shortlist.jobs.length}. Rejected ${shortlist.rejected}. Waiting for job-page details ${shortlist.awaitingDetails}.`);
  for (const job of shortlist.jobs) {
    console.log(`${String(job.matchScore).padStart(3, " ")}  ${String(job.eligibility).padEnd(8, " ")}  ${String(job.platform || "").padEnd(8, " ")}  ${job.jobTitle} — ${job.company}`);
  }
  const queue = await buildQueue({ retry: options.retry === true });
  console.log(`Queued ${queue.count}. Skipped ${queue.skipped} already attempted. Wrote data/browser-queue.json.`);
  return { collected, shortlist, queue };
}

module.exports = { runMatch };

if (require.main === module) {
  runMatch({ retry: process.argv.includes("--retry") }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
