/**
 * Launches Playwright Chromium on a persistent profile directory. Before
 * launching it stops stale Playwright processes that hold the same profile
 * and removes stale lock files. A regular (non-Playwright) browser using the
 * profile is never closed; the launch is refused instead.
 */

const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");

const LOCK_NAMES = ["SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile"];

function execFileAsync(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

function commandUsesProfile(commandLine, profileDir) {
  const command = String(commandLine || "").toLowerCase();
  const variants = [path.resolve(profileDir).toLowerCase(), path.resolve(profileDir).toLowerCase().replace(/\\/g, "/")];
  return variants.some((value) => {
    let index = command.indexOf(value);
    while (index >= 0) {
      const after = command[index + value.length];
      if (after === undefined || after === '"' || after === " " || after === "'") return true;
      index = command.indexOf(value, index + 1);
    }
    return false;
  });
}

function isPlaywrightExecutable(executablePath) {
  return String(executablePath || "").toLowerCase().includes("ms-playwright");
}

async function listBrowserProcesses() {
  if (process.platform !== "win32") return [];
  const script = [
    "Get-CimInstance Win32_Process |",
    "Where-Object { $_.Name -match '^(chrome|chromium|msedge|chrome-headless-shell)(\\.exe)?$' } |",
    "Select-Object ProcessId, Name, ExecutablePath, CommandLine |",
    "ConvertTo-Json -Compress",
  ].join(" ");
  const stdout = String(await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script])).trim();
  if (!stdout) return [];
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function killPid(pid) {
  await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"]).catch((error) => {
    const text = `${error.message || ""} ${error.stderr || ""}`;
    if (!/not found/i.test(text)) throw error;
  });
}

async function prepareProfile(profileDir, log = console.log) {
  await fs.mkdir(profileDir, { recursive: true });
  let processes;
  try {
    processes = await listBrowserProcesses();
  } catch (error) {
    throw new Error(`Could not check browser processes, so the browser was not launched. ${error.message}`);
  }
  const onProfile = processes.filter((item) => commandUsesProfile(item.CommandLine, profileDir));
  const others = onProfile.filter((item) => !isPlaywrightExecutable(item.ExecutablePath));
  if (others.length) {
    const names = others.map((item) => `${item.Name || "browser"} pid ${item.ProcessId}`).join(", ");
    throw new Error(`Another browser is using ${profileDir} (${names}). It was not closed. Close that window, then run this command again.`);
  }
  const stale = onProfile.filter((item) => isPlaywrightExecutable(item.ExecutablePath));
  if (stale.length) {
    log(`A Playwright browser is already open on ${path.basename(profileDir)}. Close it first, or it will be stopped now.`);
    for (const item of stale) await killPid(item.ProcessId);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const still = (await listBrowserProcesses()).filter((item) => commandUsesProfile(item.CommandLine, profileDir));
      if (!still.length) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  for (const name of LOCK_NAMES) {
    try {
      await fs.unlink(path.join(profileDir, name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

async function launchPersistent(profileDir, options = {}) {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch (error) {
    throw new Error("Playwright is not installed. Run: npm install && npx playwright install chromium");
  }
  await prepareProfile(profileDir, options.log || console.log);
  try {
    return await chromium.launchPersistentContext(profileDir, {
      headless: Boolean(options.headless),
      viewport: { width: 1280, height: 900 },
    });
  } catch (error) {
    if (/in use|processsingleton|singleton|existing browser session/i.test(error.message || "")) {
      throw new Error(`The browser profile ${profileDir} is already in use. Close the other window and retry.`);
    }
    throw error;
  }
}

function browserClosed(context) {
  return new Promise((resolve) => {
    if (!context) resolve();
    else context.once("close", resolve);
  });
}

module.exports = { prepareProfile, launchPersistent, browserClosed, commandUsesProfile };
