/**
 * Persistent Playwright runner for data/browser-queue.json.
 * Field decisions come from application_filler.js and external_apply.js.
 * This file does not click Submit and does not solve CAPTCHA, OTP, MFA, or login.
 *
 *   node automation/playwright_runner.js --login
 *   node automation/playwright_runner.js --limit 1
 *   node automation/playwright_runner.js --limit 5
 */

const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");

const { loadCandidate, planApplication } = require("./application_filler");
const { classifyDestination, detectExternalApply } = require("./external_apply");

const ROOT = path.resolve(__dirname, "..");
const QUEUE_PATH = path.join(ROOT, "data", "browser-queue.json");
const PROFILE_DIR = path.join(ROOT, "data", "browser-profile");
const APPLICATIONS_PATH = path.join(ROOT, "applications.csv");
const CSV_HEADER = [
  "timestamp",
  "company",
  "jobTitle",
  "jobUrl",
  "url",
  "applicationType",
  "status",
  "currentUrl",
  "finalUrl",
  "score",
  "reason",
];
const LOCK_NAMES = ["SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile"];
const FINAL_BUTTON = /^(submit|submit application|send application|review and submit|finish|finish application|apply|easy apply|review)$/i;
const ADVANCE_BUTTON = /^(next|continue)( to next step)?$/i;
const HOLD_OPEN = new Set([
  "application_in_progress",
  "application_stopped_review",
  "application_stopped_submit",
  "application_stopped_unknown_question",
  "application_stopped_security",
  "captcha_detected",
  "login_required",
  "error",
]);
const STOP_QUEUE = HOLD_OPEN;

function readArgs(argv) {
  const login = argv.includes("--login");
  const delayFlag = argv.indexOf("--delay");
  const delayInline = argv.find((arg) => arg.startsWith("--delay="));
  const delay = delayFlag >= 0 ? Number(argv[delayFlag + 1]) : delayInline ? Number(delayInline.slice("--delay=".length)) : 0;
  const limitFlag = argv.indexOf("--limit");
  const limitInline = argv.find((arg) => arg.startsWith("--limit="));
  let limit = null;
  if (limitFlag >= 0) limit = Number(argv[limitFlag + 1]);
  else if (limitInline) limit = Number(limitInline.slice("--limit=".length));
  return { login, delay: Number.isFinite(delay) && delay > 0 ? delay : 0, limit };
}

function csvCell(value) {
  const text = String(value ?? "");
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const source = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') inQuotes = false;
      else cell += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((item) => item.some((value) => String(value).trim()));
  if (filled.length < 2) return [];
  const header = filled[0].map((value) => value.trim());
  return filled.slice(1).map((item) => {
    const record = {};
    header.forEach((key, index) => {
      record[key] = (item[index] || "").trim();
    });
    return record;
  });
}

function normalizeRow(row) {
  const url = row.jobUrl || row.url || "";
  const currentUrl = row.currentUrl || row.finalUrl || "";
  return {
    timestamp: row.timestamp || "",
    company: row.company || "",
    jobTitle: row.jobTitle || row.title || "",
    jobUrl: url,
    url,
    applicationType: row.applicationType || "",
    status: row.status || "",
    currentUrl,
    finalUrl: row.finalUrl || currentUrl,
    score: row.score ?? "",
    reason: row.reason || "",
  };
}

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

function commandUsesProfile(commandLine) {
  const command = String(commandLine || "").toLowerCase();
  const variants = [PROFILE_DIR.toLowerCase(), PROFILE_DIR.toLowerCase().replace(/\\/g, "/")];
  return variants.some((value) => command.includes(value));
}

function isPlaywrightExecutable(executablePath) {
  return String(executablePath || "").toLowerCase().includes("ms-playwright");
}

async function listBrowserProcesses() {
  const script = [
    "Get-CimInstance Win32_Process |",
    "Where-Object { $_.Name -match '^(chrome|chromium|msedge)(\\.exe)?$' } |",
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

async function prepareProfile() {
  console.log("checking Playwright processes");
  await fs.mkdir(PROFILE_DIR, { recursive: true });
  let processes;
  try {
    processes = await listBrowserProcesses();
  } catch (error) {
    throw new Error(`Could not check Playwright processes, so the browser was not launched. ${error.message}`);
  }
  const onProfile = processes.filter((item) => commandUsesProfile(item.CommandLine));
  const playwrightOnProfile = onProfile.filter((item) => isPlaywrightExecutable(item.ExecutablePath));
  const otherOnProfile = onProfile.filter((item) => !isPlaywrightExecutable(item.ExecutablePath));
  if (otherOnProfile.length) {
    const names = otherOnProfile.map((item) => `${item.Name || "browser"} pid ${item.ProcessId}`).join(", ");
    throw new Error(`Another browser is using this profile (${names}). It was not closed. Close that window, then run this command again.`);
  }
  if (playwrightOnProfile.length) {
    console.log("stale Playwright process found");
    console.log("stopping stale process");
    for (const item of playwrightOnProfile) {
      await killPid(item.ProcessId);
    }
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const still = (await listBrowserProcesses()).filter((item) => commandUsesProfile(item.CommandLine));
      if (!still.length) break;
      if (still.some((item) => !isPlaywrightExecutable(item.ExecutablePath))) {
        throw new Error("Another browser is using this profile. It was not closed.");
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const remaining = (await listBrowserProcesses()).filter((item) => commandUsesProfile(item.CommandLine));
    if (remaining.length) {
      throw new Error("A browser is still using this profile. The browser was not launched.");
    }
  }
  let removed = false;
  for (const name of LOCK_NAMES) {
    try {
      await fs.unlink(path.join(PROFILE_DIR, name));
      removed = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (removed) console.log("removing stale lock");
  console.log("launching Playwright Chromium");
}

async function recordResult(entry) {
  const rows = parseCsv(await fs.readFile(APPLICATIONS_PATH, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  })).map(normalizeRow);
  const key = String(entry.url || entry.jobUrl || "").replace(/\/+$/, "").toLowerCase();
  const normalized = normalizeRow(entry);
  const index = rows.findIndex((row) => String(row.url || "").replace(/\/+$/, "").toLowerCase() === key);
  if (index >= 0) rows[index] = { ...rows[index], ...normalized };
  else rows.push(normalized);
  const body = [CSV_HEADER.join(","), ...rows.map((row) => CSV_HEADER.map((column) => csvCell(row[column])).join(","))].join("\n");
  await fs.writeFile(APPLICATIONS_PATH, `${body}\n`, "utf8");
}

async function loadQueue() {
  const parsed = JSON.parse(await fs.readFile(QUEUE_PATH, "utf8"));
  const jobs = Array.isArray(parsed) ? parsed : parsed.jobs;
  if (!Array.isArray(jobs) || !jobs.length) throw new Error("data/browser-queue.json has no jobs");
  return jobs;
}

async function capture(page) {
  return page.evaluate(() => {
    const applicationRoot = () => {
      const known = document.querySelector(".jobs-easy-apply-modal, [data-test-modal-id='easy-apply-modal']");
      if (known) return known;
      const dialog = [...document.querySelectorAll("[role='dialog'], [aria-modal='true']")].find((node) => /easy apply|contact info|phone number|upload resume|apply to /i.test(node.innerText || ""));
      if (dialog) return dialog;
      const dismiss = [...document.querySelectorAll("button")].find((element) => /^(dismiss|close)$/i.test((element.getAttribute("aria-label") || element.innerText || "").replace(/\s+/g, " ").trim()));
      let node = dismiss ? dismiss.parentElement : null;
      for (let depth = 0; depth < 8 && node; depth += 1) {
        const text = node.innerText || "";
        if (/apply to /i.test(text) && /contact info|email address|phone|resume|\d\s*\/\s*\d+\s*pages/i.test(text)) return node;
        node = node.parentElement;
      }
      return null;
    };
    const root = applicationRoot() || document.body;
    root.querySelectorAll("[data-runner-id]").forEach((element) => element.removeAttribute("data-runner-id"));
    let nextId = 0;
    const mark = (element) => {
      const id = String(nextId);
      nextId += 1;
      element.setAttribute("data-runner-id", id);
      return id;
    };
    const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
    const labelFor = (element) => {
      if (element.id) {
        const linked = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
        if (linked) return textOf(linked).slice(0, 180);
      }
      const wrapping = element.closest("label");
      if (wrapping) return textOf(wrapping).replace(textOf(element), "").trim().slice(0, 180);
      const aria = element.getAttribute("aria-label");
      if (aria) return aria.trim().slice(0, 180);
      const labelledBy = element.getAttribute("aria-labelledby");
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean).join(" ");
        if (text) return text.slice(0, 180);
      }
      let node = element.parentElement;
      for (let depth = 0; depth < 4 && node && root.contains(node); depth += 1) {
        const label = [...node.children].find((child) => /^(LABEL|LEGEND|SPAN|H2|H3|P)$/.test(child.tagName) && !child.contains(element));
        const text = textOf(label);
        if (text) return text.slice(0, 180);
        node = node.parentElement;
      }
      return element.getAttribute("placeholder") || element.getAttribute("name") || "";
    };
    const visible = (element) => !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const fields = [];
    const radios = new Map();
    for (const element of root.querySelectorAll("input, textarea, select")) {
      if (element.closest("header, nav, [role='search']")) continue;
      const type = element.tagName === "TEXTAREA" ? "textarea" : element.tagName === "SELECT" ? "select" : (element.getAttribute("type") || "text").toLowerCase();
      if (["hidden", "submit", "button", "image", "reset"].includes(type)) continue;
      if (!visible(element) && type !== "file") continue;
      const required = element.required || element.getAttribute("aria-required") === "true";
      if (type === "radio" || type === "checkbox") {
        const group = element.closest("[role='radiogroup'], [role='group'], fieldset") || element.parentElement;
        const labelledBy = group?.getAttribute("aria-labelledby") || element.getAttribute("aria-labelledby");
        const labelled = labelledBy
          ? labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean).join(" ")
          : "";
        let question = labelled || textOf(group?.querySelector("legend"));
        let node = group?.parentElement || element.parentElement;
        for (let depth = 0; depth < 6 && !question && node; depth += 1) {
          const heading = [...node.children].find((child) => !child.contains(element) && !child.querySelector("input, textarea, select") && textOf(child).length > 8);
          question = textOf(heading);
          node = node.parentElement;
        }
        question = question.slice(0, 180);
        const name = `${type}:${question || element.getAttribute("name") || fields.length}`;
        if (!radios.has(name)) {
          const field = { label: question || labelFor(element), type, required, options: [], optionIds: {} };
          radios.set(name, field);
          fields.push(field);
        }
        const field = radios.get(name);
        const option = labelFor(element) || element.value;
        field.options.push(option);
        field.optionIds[option] = mark(element);
        if (required) field.required = true;
        continue;
      }
      fields.push({
        label: labelFor(element),
        type: type === "textarea" ? "textarea" : type,
        required,
        selector: mark(element),
        options: element.tagName === "SELECT" ? [...element.options].map((option) => option.label || option.textContent || "").map((label) => label.trim()).filter(Boolean) : [],
      });
    }
    const buttons = [...root.querySelectorAll("button, [role='button'], a")]
      .map((element) => element.getAttribute("aria-label") || textOf(element))
      .map((text) => text.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 80);
    const links = [...root.querySelectorAll("a")].map((element) => ({
      text: textOf(element),
      aria: element.getAttribute("aria-label") || "",
      href: element.href,
    })).filter((link) => link.href).slice(0, 40);
    const listings = [...document.querySelectorAll("h2, h3")].map(textOf).filter(Boolean).slice(0, 30);
    return {
      url: location.href,
      title: document.title,
      text: textOf(root).slice(0, 20000),
      buttons,
      links,
      listings,
      fields,
    };
  });
}

function jobIdOf(url) {
  return String(url || "").match(/(\d{6,})/)?.[1] || "";
}

function linkedInGate(url) {
  if (/checkpoint|challenge|captcha/i.test(url)) {
    return { result: "captcha_detected", reason: "A LinkedIn security check is visible. It was not bypassed." };
  }
  if (/\/login|authwall|uas\/login/i.test(url)) {
    return { result: "login_required", reason: "LinkedIn login is required. Credentials were not entered." };
  }
  return null;
}

async function linkedInLoggedIn(page) {
  const url = page.url();
  const gate = linkedInGate(url);
  if (gate?.result === "captcha_detected") return "captcha";
  if (gate?.result === "login_required") return "login";
  const password = await page.locator("input[type='password']").count();
  if (password) return "login";
  if (/linkedin\.com\/(feed|jobs|in)\b/i.test(url)) return "ready";
  return "unknown";
}

async function waitForManualLogin(page) {
  console.log("Log in to LinkedIn in the opened browser. Credentials are not typed by this script.");
  const deadline = Date.now() + 10 * 60 * 1000;
  let warned = false;
  while (Date.now() < deadline) {
    if (page.isClosed()) return { result: "login_required", reason: "The browser was closed before LinkedIn login finished." };
    const state = await linkedInLoggedIn(page).catch(() => "unknown");
    if (state === "captcha" && !warned) {
      warned = true;
      console.log("A LinkedIn security check is visible. It was not bypassed.");
    }
    if (state === "ready") {
      console.log("LinkedIn session is ready.");
      return null;
    }
    await page.waitForTimeout(500);
  }
  return { result: "login_required", reason: "LinkedIn login was not completed. Credentials were not entered." };
}

async function ensureSession(page) {
  await page.goto("https://www.linkedin.com/feed/", { waitUntil: "domcontentloaded", timeout: 45000 });
  const state = await linkedInLoggedIn(page);
  if (state === "captcha") {
    console.log("A LinkedIn security check is visible. It was not bypassed.");
    return waitForManualLogin(page);
  }
  if (state === "ready") return null;
  return waitForManualLogin(page);
}

function browserClosed(context) {
  const browser = context.browser();
  if (!browser || !browser.isConnected()) return Promise.resolve();
  return new Promise((resolve) => {
    browser.once("disconnected", resolve);
  });
}

function looksLikeReview(snapshot) {
  const blob = `${snapshot.title || ""} ${(snapshot.buttons || []).join(" ")} ${snapshot.text || ""}`.toLowerCase();
  return blob.includes("review your application") || blob.includes("review and submit");
}

function statusFromPlan(plan) {
  const reason = plan.stop?.field
    ? `${plan.stop.field}: ${plan.stop?.reason || "The application stopped."}`
    : plan.stop?.reason || "The application stopped.";
  if (plan.status === "ready") {
    return { result: "application_in_progress", reason: "Known fields are planned. Review/Submit was not clicked." };
  }
  if (/review\/submit/i.test(reason)) {
    return { result: "application_stopped_review", reason: "Stopped at Review/Submit. The application was not submitted." };
  }
  if (/captcha|one-time password|two-factor|multi-factor|verification code|security check/i.test(reason)) {
    return { result: "captcha_detected", reason };
  }
  if (/password or login|asks for a password|login fields/i.test(reason)) {
    return { result: "login_required", reason };
  }
  if (/job-search page/i.test(reason)) return { result: "external_redirect_failed", reason };
  if (/job posting/i.test(reason)) {
    return { result: "job_page_found", reason: "This is a job posting, not an application form. Apply was not clicked." };
  }
  if (/consent/i.test(reason)) return { result: "application_stopped_unknown_question", reason };
  return { result: "application_stopped_unknown_question", reason };
}

async function applyActions(page, actions) {
  for (const action of actions) {
    if (!["fill", "select", "upload"].includes(action.action)) {
      return {
        result: "application_stopped_unknown_question",
        reason: `Refusing to run "${action.action}". Only fill, select, and upload are applied.`,
      };
    }
    if (FINAL_BUTTON.test(String(action.value || "").trim())) {
      return { result: "application_stopped_submit", reason: "Refusing to submit the application." };
    }
    const field = action.field || {};
    try {
      if (action.action === "upload") {
        if (!field.selector) {
          return { result: "application_stopped_unknown_question", reason: `The resume field "${field.label || "(unlabeled)"}" has no file input.` };
        }
        await page.locator(`[data-runner-id="${field.selector}"]`).first().setInputFiles(action.value);
      } else if (action.action === "select" && field.optionIds && field.optionIds[action.value]) {
        await page.locator(`[data-runner-id="${field.optionIds[action.value]}"]`).first().check();
      } else if (action.action === "select" && field.selector) {
        const target = page.locator(`[data-runner-id="${field.selector}"]`).first();
        const tag = await target.evaluate((element) => element.tagName);
        if (tag === "SELECT") await target.selectOption({ label: String(action.value) });
        else await target.fill(String(action.value));
      } else if (action.action === "fill" && field.selector) {
        await page.locator(`[data-runner-id="${field.selector}"]`).first().fill(String(action.value));
      } else {
        return {
          result: "application_stopped_unknown_question",
          reason: `The field "${field.label || "(unlabeled)"}" could not be matched on the page.`,
        };
      }
    } catch (error) {
      return {
        result: "application_stopped_unknown_question",
        reason: `Could not ${action.action} "${field.label || "(unlabeled)"}". ${error.message}`,
      };
    }
    console.log(`[selected] ${field.label} = ${action.action === "upload" ? "resume" : action.value}`);
  }
  return null;
}

async function clickAdvance(page) {
  const marked = await page.evaluate(() => {
    const labelOf = (element) => (element.getAttribute("aria-label") || element.innerText || "").replace(/\s+/g, " ").trim();
    const dismiss = [...document.querySelectorAll("button")].find((element) => /^(dismiss|close)$/i.test(labelOf(element)));
    let root = dismiss ? dismiss.parentElement : null;
    for (let depth = 0; depth < 20 && root; depth += 1) {
      const text = root.innerText || "";
      if (/apply to /i.test(text) && /\d\s*\/\s*\d+\s*pages/i.test(text)) break;
      root = root.parentElement;
    }
    if (!root || !/apply to /i.test(root.innerText || "")) return "";
    const button = [...root.querySelectorAll("button")].find((element) => /^(next|continue)( to next step)?$/i.test(labelOf(element)));
    if (!button) return "";
    button.setAttribute("data-runner-advance", "1");
    return labelOf(button);
  });
  if (!marked) return null;
  const before = await page.evaluate(() => {
    const match = document.body.innerText.match(/(\d+)\s*\/\s*\d+\s*pages/i);
    return match ? match[1] : "";
  });
  await page.locator("[data-runner-advance='1']").click();
  await page.waitForFunction((previous) => {
    const match = document.body.innerText.match(/(\d+)\s*\/\s*\d+\s*pages/i);
    return match && match[1] !== previous;
  }, before, { timeout: 8000 }).catch(() => {});
  return marked;
}

async function runForm(page, candidate) {
  let previousSignature = "";
  for (let step = 0; step < 4; step += 1) {
    const snapshot = await capture(page);
    const signature = JSON.stringify((snapshot.fields || []).map((field) => [field.label, field.type]));
    if (step > 0 && signature === previousSignature) {
      return {
        result: "application_in_progress",
        finalUrl: page.url(),
        reason: "The form did not advance. Submit was not clicked.",
      };
    }
    previousSignature = signature;
    if (looksLikeReview(snapshot)) {
      return {
        result: "application_stopped_review",
        finalUrl: page.url(),
        reason: "Stopped at Review/Submit. The application was not submitted.",
      };
    }
    const gate = linkedInGate(snapshot.url || "");
    if (gate && /linkedin\.com/i.test(snapshot.url || "")) return { ...gate, finalUrl: page.url() };
    const plan = planApplication({ page: snapshot, candidate });
    console.log(plan.logs.join("\n"));
    const mapped = statusFromPlan(plan);
    if (plan.status !== "ready") {
      console.log((snapshot.text || "").slice(0, 1200));
      return { ...mapped, finalUrl: page.url() };
    }
    console.log("[detected] application_form_found");
    const failed = await applyActions(page, plan.actions);
    if (failed) return { ...failed, finalUrl: page.url() };
    const after = await capture(page);
    if (looksLikeReview(after)) {
      return {
        result: "application_stopped_review",
        finalUrl: page.url(),
        reason: "Stopped at Review/Submit. The application was not submitted.",
      };
    }
    const names = (after.buttons || []).map((label) => label.replace(/\s+/g, " ").trim());
    const hasAdvance = names.some((label) => ADVANCE_BUTTON.test(label));
    const finalName = names.find((label) => FINAL_BUTTON.test(label));
    if (!hasAdvance && finalName) {
      const review = /review/i.test(finalName) || looksLikeReview(after);
      return {
        result: review ? "application_stopped_review" : "application_stopped_submit",
        finalUrl: page.url(),
        reason: review
          ? "Stopped at Review/Submit. The application was not submitted."
          : `Stopped at ${finalName}. The application was not submitted.`,
      };
    }
    const advanced = await clickAdvance(page);
    if (!advanced) {
      return {
        result: "application_in_progress",
        finalUrl: page.url(),
        reason: "Known fields were filled. There was no Next or Continue button. Submit was not clicked.",
      };
    }
    console.log(`[detected] advanced with ${advanced}. Submit was not clicked.`);
  }
  return {
    result: "application_in_progress",
    finalUrl: page.url(),
    reason: "Stopped after the visible form steps. The application was not submitted.",
  };
}

async function findEasyApply(page, queued) {
  const jobId = jobIdOf(queued.url);
  if (!jobId || !page.url().includes(jobId)) return null;
  const own = page.getByRole("button", { name: /^easy apply to this job$/i });
  if (await own.count() === 1) return own.first();
  const any = page.getByRole("button", { name: /^easy apply\b/i });
  if (await any.count() === 1) return any.first();
  return null;
}

async function openEasyApply(page, queued) {
  await page.getByRole("button", { name: /^easy apply\b/i }).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  const button = await findEasyApply(page, queued);
  if (!button) {
    return { ok: false, reason: "Easy Apply was not clearly this job's button. Apply was not clicked." };
  }
  await button.click();
  const opened = await page.getByText(/\d+\s*\/\s*\d+\s*pages/i).first().waitFor({ state: "visible", timeout: 15000 }).then(() => true).catch(() => false);
  if (!opened) return { ok: false, reason: "Easy Apply did not open an application form. Apply was not clicked again." };
  return { ok: true };
}

async function openExternal(context, page, linkedInPage, queued) {
  const jobId = jobIdOf(queued.url);
  if (jobId && !page.url().includes(jobId)) {
    return { page, href: null, reason: "The open page is not the queued job. No external link was followed." };
  }
  const detected = detectExternalApply(linkedInPage);
  const href = detected.applyUrl || queued.externalApplyUrl || null;
  if (href && /linkedin\.com\/jobs\/(search|view)/i.test(href) && !href.includes(jobId)) {
    return { page, href: null, reason: "The external link pointed at a different LinkedIn job. It was not opened." };
  }
  const popupPromise = context.waitForEvent("page", { timeout: 8000 }).catch(() => null);
  const link = page.getByRole("link", { name: /apply on company website/i }).first();
  if (await link.count()) {
    await link.click();
    const popup = await popupPromise;
    const target = popup || page;
    await target.waitForLoadState("domcontentloaded", { timeout: 45000 }).catch(() => {});
    return { page: target, href: target.url() };
  }
  if (!href) return { page, href: null, reason: "Apply on company website was shown, but no destination link was available." };
  await page.goto(href, { waitUntil: "domcontentloaded", timeout: 45000 });
  return { page, href: page.url() };
}

async function runExternal(context, page, snapshot, queued, candidate) {
  const opened = await openExternal(context, page, snapshot, queued);
  if (!opened.href) {
    return {
      result: "external_redirect_failed",
      finalUrl: page.url(),
      reason: opened.reason || "Apply on company website was shown, but no destination link was available.",
    };
  }
  const destination = await capture(opened.page);
  const classified = classifyDestination(destination);
  console.log(`[detected] final URL ${destination.url || opened.href}`);
  console.log(`[detected] ${classified.result} — ${classified.reason}`);
  if (classified.result !== "application_form_found") return { ...classified, finalUrl: opened.page.url() };
  return runForm(opened.page, candidate);
}

async function processJob(context, page, queued, candidate) {
  const jobId = jobIdOf(queued.url);
  await page.goto(queued.url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.locator("h1, .job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title").first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  const gate = linkedInGate(page.url());
  if (gate) return { ...gate, finalUrl: page.url() };
  if (jobId && !page.url().includes(jobId)) {
    return {
      result: "job_page_found",
      finalUrl: page.url(),
      reason: "The opened page is not the queued job. Apply was not clicked.",
    };
  }
  const snapshot = await capture(page);
  const easyApply = await findEasyApply(page, queued);
  if (easyApply || queued.applicationType === "easy_apply") {
    const opened = await openEasyApply(page, queued);
    if (!opened.ok) return { result: "job_page_found", finalUrl: page.url(), reason: opened.reason };
    return runForm(page, candidate);
  }
  const external = detectExternalApply(snapshot);
  if (external.offsite || external.applyUrl || queued.applicationType === "external") {
    return runExternal(context, page, snapshot, queued, candidate);
  }
  return {
    result: "job_page_found",
    finalUrl: page.url(),
    reason: "The page does not clearly say Easy Apply or Apply on company website. Apply was not clicked.",
  };
}

function resultEntry(queued, outcome) {
  const currentUrl = outcome.finalUrl || "";
  return {
    timestamp: new Date().toISOString(),
    company: queued.company || "",
    jobTitle: queued.title || "",
    jobUrl: queued.url || "",
    url: queued.url || "",
    applicationType: queued.applicationType || "",
    status: outcome.result || "error",
    currentUrl,
    finalUrl: currentUrl,
    score: queued.score ?? "",
    reason: outcome.reason || "",
  };
}

async function launchBrowser() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch (error) {
    throw new Error("Playwright is not installed. Run: npm install && npx playwright install chromium");
  }
  await prepareProfile();
  try {
    return await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: false,
      viewport: { width: 1280, height: 900 },
    });
  } catch (error) {
    if (/in use|processsingleton|singleton|profile/i.test(error.message || "")) {
      throw new Error(`The Playwright profile is already in use. ${error.message}`);
    }
    throw error;
  }
}

async function main() {
  const { login, delay, limit } = readArgs(process.argv);
  if (!login && !(Number.isFinite(limit) && limit >= 1)) {
    console.error("Use node automation/playwright_runner.js --login");
    console.error("or node automation/playwright_runner.js --limit 1");
    process.exitCode = 1;
    return;
  }
  const context = await launchBrowser();
  const page = context.pages()[0] || await context.newPage();
  let handedOff = false;
  try {
    const session = await ensureSession(page);
    if (session) {
      console.log(`[stop] ${session.result} — ${session.reason}`);
      handedOff = true;
      console.log("The browser was left open. Close it when you are finished. Nothing was submitted.");
      await browserClosed(context);
      return;
    }
    console.log(`LinkedIn profile saved in ${PROFILE_DIR}`);
    if (login && !Number.isFinite(limit)) {
      console.log("Close the browser when you are finished.");
      handedOff = true;
      await browserClosed(context);
      return;
    }
    const queue = await loadQueue();
    const candidate = loadCandidate();
    const jobs = queue.slice(0, limit);
    for (let index = 0; index < jobs.length; index += 1) {
      const queued = jobs[index];
      console.log(`[detected] ${queued.priority || index + 1} ${queued.title} — ${queued.company}`);
      await recordResult(resultEntry(queued, {
        result: "application_started",
        finalUrl: queued.url,
        reason: "Opened from the browser queue. Nothing was submitted.",
      }));
      let outcome;
      try {
        outcome = await processJob(context, page, queued, candidate);
      } catch (error) {
        console.error(error.stack || error.message);
        outcome = { result: "error", finalUrl: page.url(), reason: error.message };
      }
      const entry = resultEntry(queued, outcome);
      await recordResult(entry);
      console.log(`[result] ${entry.status} ${entry.currentUrl}`);
      if (entry.reason) console.log(`[reason] ${entry.reason}`);
      if (STOP_QUEUE.has(entry.status)) {
        console.log("[stop] The queue stopped. No further jobs were opened.");
        if (HOLD_OPEN.has(entry.status)) {
          handedOff = true;
          console.log("The browser was left open. Close it when you are finished. Nothing was submitted.");
          await browserClosed(context);
        }
        break;
      }
      for (const extra of context.pages()) {
        if (extra !== page) await extra.close().catch(() => {});
      }
      if (delay && index < jobs.length - 1) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  } finally {
    if (!handedOff) await context.close().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
