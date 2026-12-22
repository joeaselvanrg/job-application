/**
 * When a company site stops the run on a page it does not understand, save what
 * the page looked like (URL, title, headings, visible buttons, form fields, the
 * first lines of text) to logs/unrecognised/. logs/ is git-ignored. These files
 * are what a new site-specific rule is written from.
 */

const fs = require("fs/promises");
const path = require("path");

const { capture } = require("./form_detector");

const DIR = path.resolve(__dirname, "..", "..", "logs", "unrecognised");
const SNAPSHOT_STATUSES = new Set([
  "unrelated_page",
  "no_apply_method",
  "application_not_opened",
  "external_redirect_failed",
  "application_form_not_found",
  "application_form_incomplete",
]);
const OWN_SITES = /(^|\.)(linkedin|naukri|indeed)\.(com|co\.in)$/i;

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch (error) {
    return "";
  }
}

/** The page a person would be looking at: the newest tab that is not the job board itself. */
function employerPage({ context, page, platform }) {
  const others = context.pages().filter((item) => !item.isClosed() && item !== page && !OWN_SITES.test(hostOf(item.url())) && /^https?:/i.test(item.url()));
  if (others.length) return others[others.length - 1];
  if (platform === "company_careers" && !page.isClosed()) return page;
  return null;
}

async function saveSnapshot({ context, page, job = {}, outcome = {}, dir = DIR }) {
  const target = employerPage({ context, page, platform: job.platform === "company_careers" ? "company_careers" : "" }) || (page.isClosed() ? null : page);
  if (!target) return null;
  const info = await target.evaluate(() => {
    const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    return {
      url: location.href,
      title: document.title,
      headings: [...document.querySelectorAll("h1, h2, h3")].filter(visible).slice(0, 10).map((item) => textOf(item).slice(0, 120)),
      buttons: [...document.querySelectorAll("button, a, [role='button'], input[type='submit']")].filter(visible).slice(0, 40)
        .map((item) => textOf(item).slice(0, 80) || item.getAttribute("aria-label") || item.value || "").filter(Boolean),
      text: textOf(document.body).slice(0, 1500),
    };
  }).catch(() => null);
  if (!info) return null;
  const snapshot = await capture(target, {}).catch(() => null);
  const record = {
    savedAt: new Date().toISOString(),
    job: { company: job.company, title: job.jobTitle || job.title, url: job.url },
    result: outcome.result,
    reason: outcome.reason,
    ...info,
    fields: snapshot ? snapshot.fields.map((field) => ({ type: field.type, label: field.label, required: field.required })) : [],
  };
  await fs.mkdir(dir, { recursive: true });
  const name = `${record.savedAt.replace(/[:.]/g, "-")}-${hostOf(info.url).replace(/[^a-z0-9.-]/gi, "_")}.json`;
  const file = path.join(dir, name);
  await fs.writeFile(file, JSON.stringify(record, null, 2), "utf8");
  return file;
}

module.exports = { SNAPSHOT_STATUSES, employerPage, saveSnapshot };
