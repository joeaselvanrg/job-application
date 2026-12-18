const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "assertion failed");
}

function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message || "values differ"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function finish(label, hooks = {}) {
  let failed = 0;
  if (hooks.before) await hooks.before();
  try {
    for (const item of tests) {
      try {
        await item.fn();
        console.log(`PASS ${item.name}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL ${item.name}\n     ${error.message}`);
      }
    }
  } finally {
    if (hooks.after) await hooks.after();
  }
  console.log(`${label}: ${tests.length - failed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

module.exports = { test, assert, equal, finish };
