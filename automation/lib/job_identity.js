/**
 * Job identity: platform detection, job IDs read from URL structure (never
 * from arbitrary digits), canonical URLs, and the keys used to detect the
 * same job across platforms (platform job ID, canonical URL, company/title).
 */

function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizeKey(value) {
  return clean(value).replace(/\/+$/, "").toLowerCase();
}

function parseUrl(value) {
  try {
    return new URL(clean(value));
  } catch (error) {
    return null;
  }
}

function platformFromUrl(value) {
  const parsed = parseUrl(value);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (/(^|\.)linkedin\.com$/.test(host)) return "linkedin";
  if (/(^|\.)naukri\.com$/.test(host)) return "naukri";
  if (/(^|\.)indeed\.[a-z.]+$/.test(host)) return "indeed";
  return "company_careers";
}

function jobIdFromUrl(value, platform = null) {
  const parsed = parseUrl(value);
  if (!parsed) return "";
  const kind = platform || platformFromUrl(value);
  const pathname = parsed.pathname;
  if (kind === "linkedin") {
    const view = pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d{6,})(?:\/|$)/);
    if (view) return view[1];
    const current = parsed.searchParams.get("currentJobId");
    return current && /^\d{6,}$/.test(current) && /^\/jobs\//.test(pathname) ? current : "";
  }
  if (kind === "indeed") {
    const jk = parsed.searchParams.get("jk") || parsed.searchParams.get("vjk");
    return jk && /^[a-z0-9]{10,}$/i.test(jk) ? jk.toLowerCase() : "";
  }
  if (kind === "naukri") {
    const listing = pathname.match(/job-listings-.*-(\d{9,})\/?$/);
    return listing ? listing[1] : "";
  }
  const ghJid = parsed.searchParams.get("gh_jid");
  if (ghJid && /^\d+$/.test(ghJid)) return `gh:${ghJid}`;
  if (/greenhouse\.io$/i.test(parsed.hostname)) {
    const match = pathname.match(/\/jobs\/(\d+)/);
    if (match) return `gh:${match[1]}`;
  }
  if (/lever\.co$/i.test(parsed.hostname)) {
    const match = pathname.match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    if (match) return `lever:${match[1].toLowerCase()}`;
  }
  return "";
}

const TRACKING_PARAMS = /^(utm_|trk|trackingid|refid|ebp|from|src|source|gh_src|lever-source|ref|position|pagenum|origin|originalsubdomain|alternatechannel|currentjobid|eid|spa|sid)/i;

function canonicalUrl(value) {
  const text = clean(value);
  if (!text) return "";
  const parsed = parseUrl(text);
  if (!parsed) return text.replace(/\/+$/, "");
  const platform = platformFromUrl(text);
  const id = jobIdFromUrl(text, platform);
  if (platform === "linkedin" && id) return `https://www.linkedin.com/jobs/view/${id}`;
  if (platform === "indeed" && id) return `https://${parsed.hostname.toLowerCase()}/viewjob?jk=${id}`;
  if (platform === "naukri" && id) return `https://www.naukri.com${parsed.pathname.replace(/\/+$/, "")}`;
  const kept = [...parsed.searchParams.entries()]
    .filter(([key]) => key === "gh_jid" || !TRACKING_PARAMS.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  const search = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${pathname}${search}`;
}

const COMPANY_SUFFIXES = /\b(private limited|pvt ltd|pvt|ltd|limited|inc|incorporated|llp|llc|corp|corporation|in india|india)\s*$/i;

function normalizeCompany(value) {
  let text = clean(value).toLowerCase().replace(/[.,]/g, " ").replace(/&/g, " and ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(COMPANY_SUFFIXES, "").trim();
    if (next === text || !next) break;
    text = next;
  }
  return text;
}

function normalizeTitle(value) {
  return clean(value)
    .toLowerCase()
    .replace(/\(verified job\)/g, " ")
    .replace(/\bsr\.?(?=\s)/g, "senior")
    .replace(/\bjr\.?(?=\s)/g, "junior")
    .replace(/back[\s-]end/g, "backend")
    .replace(/front[\s-]end/g, "frontend")
    .replace(/[–—]/g, "-")
    .replace(/[^a-z0-9+#.\s-]/g, " ")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value) {
  return normalizeTitle(value).split(/[\s-]+/).filter(Boolean);
}

function titlesMatch(expected, actual) {
  const a = normalizeTitle(expected);
  const b = normalizeTitle(actual);
  if (!a || !b) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.includes(shorter) && shorter.length / longer.length >= 0.6) return true;
  const setA = new Set(tokens(a));
  const setB = new Set(tokens(b));
  const shared = [...setA].filter((token) => setB.has(token)).length;
  const union = new Set([...setA, ...setB]).size;
  return union > 0 && shared / union >= 0.8;
}

function companiesMatch(expected, actual) {
  const a = normalizeCompany(expected);
  const b = normalizeCompany(actual);
  if (!a || !b) return false;
  if (a === b) return true;
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\s)${escape(a)}(\\s|$)`).test(b) || new RegExp(`(^|\\s)${escape(b)}(\\s|$)`).test(a);
}

function roleKey(job) {
  const company = normalizeCompany(job.company);
  const title = normalizeTitle(job.jobTitle || job.title);
  return company && title ? `role:${company}|${title}` : "";
}

function jobKeys(job) {
  if (!job) return [];
  const url = job.url || job.jobUrl || "";
  const platform = clean(job.platform) || platformFromUrl(url) || "";
  const keys = [];
  const id = clean(job.jobId) || jobIdFromUrl(url, platform || null);
  if (id && platform) keys.push(`id:${platform}:${String(id).toLowerCase()}`);
  const canonical = canonicalUrl(url);
  if (canonical) keys.push(`url:${canonical.toLowerCase()}`);
  const role = roleKey(job);
  if (role) keys.push(role);
  return keys;
}

function dedupeByKeys(jobs) {
  const seen = new Set();
  const unique = [];
  let removed = 0;
  for (const job of jobs) {
    const keys = jobKeys(job);
    if (keys.some((key) => seen.has(key))) {
      removed += 1;
      continue;
    }
    keys.forEach((key) => seen.add(key));
    unique.push(job);
  }
  return { unique, removed };
}

module.exports = {
  clean,
  normalizeKey,
  platformFromUrl,
  jobIdFromUrl,
  canonicalUrl,
  normalizeCompany,
  normalizeTitle,
  titlesMatch,
  companiesMatch,
  roleKey,
  jobKeys,
  dedupeByKeys,
};
