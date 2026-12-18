/**
 * One persistent browser profile per platform, so logins are never shared
 * between websites. LinkedIn keeps the existing data/browser-profile; other
 * platforms use data/sessions/<platform>. Credentials are always typed by
 * you in the opened browser, never by this script.
 *
 *   npm run login                          (LinkedIn)
 *   npm run login -- --platform naukri,indeed
 *   npm run sessions                       (check without waiting)
 */

const fs = require("fs");
const path = require("path");

const { launchPersistent } = require("./browser_manager");

const ROOT = path.resolve(__dirname, "..", "..");
const SESSION_PLATFORMS = ["linkedin", "naukri", "indeed"];

function sessionDir(platform) {
  if (platform === "linkedin") return path.join(ROOT, "data", "browser-profile");
  return path.join(ROOT, "data", "sessions", platform);
}

function hasSession(platform) {
  return fs.existsSync(path.join(sessionDir(platform), "Default"));
}

async function openSession(platform, options = {}) {
  if (![...SESSION_PLATFORMS, "company_careers"].includes(platform)) throw new Error(`Unknown platform "${platform}". Use one of: ${SESSION_PLATFORMS.join(", ")}.`);
  const profileDir = sessionDir(platform);
  const context = await launchPersistent(profileDir, { headless: options.headless, log: options.log });
  const page = context.pages()[0] || await context.newPage();
  return { context, page, profileDir };
}

function readPlatforms(argv, fallback = ["linkedin"]) {
  const index = argv.indexOf("--platform");
  const inline = argv.find((arg) => arg.startsWith("--platform="));
  const value = index >= 0 ? argv[index + 1] : inline ? inline.slice("--platform=".length) : null;
  if (!value) return fallback;
  const names = value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const unknown = names.filter((name) => !SESSION_PLATFORMS.includes(name));
  if (unknown.length) throw new Error(`Unknown platform: ${unknown.join(", ")}. Use one of: ${SESSION_PLATFORMS.join(", ")}.`);
  return names;
}

async function main() {
  const { createPlatform } = require("../platforms");
  const statusOnly = process.argv.includes("--status");
  const platforms = readPlatforms(process.argv, statusOnly ? SESSION_PLATFORMS : ["linkedin"]);
  for (const name of platforms) {
    console.log(`\n=== ${name} (${path.relative(ROOT, sessionDir(name))})`);
    const { context, page } = await openSession(name, { log: console.log });
    try {
      const adapter = createPlatform(name, { page, context, log: console.log });
      const result = await adapter.authenticate({ wait: !statusOnly });
      console.log(`${name}: ${result.status} — ${result.reason}`);
    } finally {
      await context.close().catch(() => {});
    }
  }
  console.log("\nSessions are stored per platform. No credentials were typed or copied.");
}

module.exports = { SESSION_PLATFORMS, sessionDir, hasSession, openSession, readPlatforms };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
