/**
 * Full pipeline: discover -> match -> (optionally) apply.
 *
 *   npm run pipeline                          discover + match
 *   npm run pipeline -- --apply --limit 2     then apply with approval
 *   npm run pipeline -- --offline             match only from the last discovery
 *   npm run pipeline -- --platform linkedin --max-queries 2 --max-details 5
 */

const { spawnSync } = require("child_process");
const path = require("path");

const { discover, readArgs } = require("./discovery/job_search");
const { runMatch } = require("./match");

async function runPipeline(argv = process.argv) {
  const started = Date.now();
  if (!argv.includes("--offline")) {
    const payload = await discover(readArgs(argv));
    for (const item of payload.summary) console.log(`  ${item.platform}: ${item.status}; ${item.kept} kept`);
    console.log(`Discovered ${payload.count} unique jobs.`);
  } else {
    console.log("Offline: using the last data/discovered-jobs.json.");
  }
  const result = await runMatch({ retry: argv.includes("--retry") });
  console.log(`Pipeline (discover + match) finished in ${Math.round((Date.now() - started) / 1000)}s.`);
  if (argv.includes("--apply")) {
    const index = argv.indexOf("--limit");
    const limit = index >= 0 ? argv[index + 1] : "1";
    const child = spawnSync(process.execPath, [path.join(__dirname, "playwright_runner.js"), "--limit", String(limit)], { stdio: "inherit" });
    if (child.status) process.exitCode = child.status;
  } else {
    console.log("Next: npm run apply (one job at a time, with final approval).");
  }
  return result;
}

module.exports = { runPipeline };

if (require.main === module) {
  runPipeline().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
