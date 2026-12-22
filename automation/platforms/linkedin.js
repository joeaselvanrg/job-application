/**
 * LinkedIn adapter. Supports the classic jobs UI (job-card anchors, h1 top
 * card, #job-details) and the 2026 UI (componentkey job cards without links,
 * no h1 on /jobs/view/, title and company in document.title, external Apply
 * links wrapped in /safety/go/?url=...).
 *
 * Only /jobs/view/<id> counts as a job page. A queued job that lands on
 * My Network, the feed, a job search page, or a different job ID is reported
 * as job_url_redirected and nothing is clicked.
 */

const { BasePlatform } = require("./base_platform");
const { clean } = require("../lib/job_identity");

const DATE_FILTER = { day: "r86400", week: "r604800", month: "r2592000" };
const INDIA_GEO_ID = "102713980";
const RESULTS_PER_PAGE = 25;

function readCardsInPage() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "");
  const lines = (element) => textOf(element).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter((line) => line && line !== "·");
  const separator = [...document.querySelectorAll("p, span, div, h2, h3")]
    .find((element) => element.children.length <= 2 && /we found more results related to your search/i.test(textOf(element)) && textOf(element).length < 300);
  const before = (element) => !separator || Boolean(element.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING);
  const flags = (all) => ({
    easyApply: all.some((line) => /^easy apply$/i.test(line)),
    applied: all.some((line) => /^applied\b/i.test(line)),
    promoted: all.some((line) => /^promoted\b/i.test(line)),
    postedText: all.find((line) => /^(posted|reposted)\b/i.test(line)) || all.find((line) => /\bago$/i.test(line)) || "",
  });
  const cards = [];
  const seen = new Set();

  const keyed = [...document.querySelectorAll("[componentkey^='job-card-component-ref-']")]
    .filter((element) => !element.parentElement || !element.parentElement.closest(`[componentkey="${element.getAttribute("componentkey")}"]`));
  const tidy = (value) => String(value || "").replace(/\s+/g, " ").trim().replace(/^selected,\s*/i, "").replace(/\s*\(verified job\)$/i, "").trim();
  for (const card of keyed) {
    const jobId = (card.getAttribute("componentkey").match(/(\d{6,})$/) || [])[1];
    if (!jobId || seen.has(jobId)) continue;
    seen.add(jobId);
    const paragraphs = [...card.querySelectorAll("p")]
      .map((p) => {
        const shown = p.querySelector(":scope > span[aria-hidden='true']");
        return tidy(shown && shown.textContent.trim() ? shown.textContent : p.textContent);
      })
      .filter(Boolean);
    const dismiss = card.querySelector("button[aria-label^='Dismiss ']");
    const dismissTitle = dismiss ? tidy(dismiss.getAttribute("aria-label").replace(/^dismiss\s+/i, "").replace(/\s+job$/i, "")) : "";
    const title = dismissTitle || paragraphs[0] || "";
    const titleIndex = paragraphs.indexOf(title);
    const rest = paragraphs.slice(titleIndex >= 0 ? titleIndex + 1 : 1);
    const leaves = [...card.querySelectorAll("*")].filter((element) => !element.children.length).map((element) => element.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
    cards.push({
      jobId,
      title,
      company: rest[0] || "",
      location: rest[1] || "",
      exactMatch: before(card),
      ...flags([...leaves, ...lines(card)]),
    });
  }

  if (!cards.length) {
    const classic = [...document.querySelectorAll("[data-occludable-job-id], [data-job-id], .job-card-container")];
    for (const card of classic) {
      const anchor = card.querySelector("a[href*='/jobs/view/']");
      const jobId = card.getAttribute("data-occludable-job-id") || card.getAttribute("data-job-id") || ((anchor && anchor.href.match(/\/jobs\/view\/(?:[^/]*-)?(\d{6,})/)) || [])[1];
      if (!jobId || !/^\d{6,}$/.test(jobId) || seen.has(jobId)) continue;
      seen.add(jobId);
      const all = lines(card);
      const title = clean(anchor ? (anchor.getAttribute("aria-label") || textOf(anchor)) : all[0]).replace(/\s+with verification$/i, "");
      const company = textOf(card.querySelector(".artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .job-card-container__company-name")).trim();
      const location = textOf(card.querySelector(".artdeco-entity-lockup__caption, .job-card-container__metadata-item")).trim();
      cards.push({ jobId, title, company, location, exactMatch: before(card), ...flags(all) });
    }
  }

  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  const body = textOf(document.body);
  const bodyLines = body.split("\n").map((line) => line.trim()).filter(Boolean);
  const countIndex = bodyLines.findIndex((line) => /^[\d,]+\+? results?$/i.test(line));
  return {
    cards,
    resultCount: countIndex >= 0 ? Number(bodyLines[countIndex].replace(/[^\d]/g, "")) : null,
    locationShown: countIndex >= 0 ? bodyLines[countIndex + 1] || "" : "",
    noResults: /no matching jobs found|no results found|we couldn.t find any jobs/i.test(body),
  };
}

function readHeaderInPage() {
  const textOf = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
  const first = (selectors) => {
    for (const selector of selectors) {
      const element = [...document.querySelectorAll(selector)].find(visible);
      if (element && textOf(element)) return element;
    }
    return null;
  };
  const docTitle = document.title.replace(/^\(\d+\)\s*/, "");
  const titleParts = docTitle.split(" | ").map((part) => part.trim());
  const fromTitle = titleParts.length >= 3 && /linkedin/i.test(titleParts[titleParts.length - 1]) ? { title: titleParts[0], company: titleParts[1] } : {};

  const titleElement = first([".job-details-jobs-unified-top-card__job-title h1", ".jobs-unified-top-card__job-title", ".t-24.job-details-jobs-unified-top-card__job-title", "main h1"]);
  const title = textOf(titleElement) || fromTitle.title || "";
  const companyElement = first([".job-details-jobs-unified-top-card__company-name a", ".job-details-jobs-unified-top-card__company-name", ".jobs-unified-top-card__company-name a", ".jobs-unified-top-card__company-name"]);
  const companyLink = [...document.querySelectorAll("a[href*='/company/']")].find((element) => /^company,/i.test(element.getAttribute("aria-label") || ""));
  const company = textOf(companyElement)
    || (companyLink ? companyLink.getAttribute("aria-label").replace(/^company,\s*/i, "").replace(/\.$/, "").trim() : "")
    || fromTitle.company
    || "";

  const isAbout = (element) => /^about the job$/i.test(textOf(element));
  const aboutHeading = [...document.querySelectorAll("h1, h2, h3, h4")].find(isAbout)
    || [...document.querySelectorAll("p, span, div")].find((element) => element.children.length === 0 && isAbout(element));
  const beforeAbout = (element) => !aboutHeading || Boolean(element.compareDocumentPosition(aboutHeading) & Node.DOCUMENT_POSITION_FOLLOWING);

  let description = textOf(first(["#job-details", ".jobs-description__content", ".jobs-box__html-content"]));
  if (!description && aboutHeading) {
    let node = aboutHeading.parentElement;
    for (let depth = 0; depth < 8 && node; depth += 1) {
      if (textOf(node).length > 200) break;
      node = node.parentElement;
    }
    description = node ? textOf(node).replace(/^about the job\s*/i, "") : "";
  }

  const bodyText = String(document.body ? document.body.innerText : "");
  const aboutIndex = bodyText.search(/\nAbout the job\s*\n/);
  const top = aboutIndex > 0 ? bodyText.slice(0, aboutIndex) : bodyText.slice(0, 3000);
  const topLines = top.split("\n").map((line) => line.trim()).filter(Boolean);
  const metaLine = topLines.find((line) => /\s·\s/.test(line) && /\b(ago|reposted)\b/i.test(line)) || "";
  const metaParts = metaLine.split(/\s·\s/).map((part) => part.trim());
  const classicLocation = textOf(first([".job-details-jobs-unified-top-card__primary-description-container .tvm__text", ".jobs-unified-top-card__bullet"]));
  const jobLocation = classicLocation || (metaParts[0] && !/\bago\b/i.test(metaParts[0]) ? metaParts[0] : "");
  const postedAt = metaParts.find((part) => /\bago\b/i.test(part)) || "";

  const here = window.location.href;
  const hostOf = (href) => {
    try {
      return new URL(href, here).hostname;
    } catch (error) {
      return "";
    }
  };
  const controls = [...document.querySelectorAll("button, a")]
    .filter(visible)
    .filter(beforeAbout)
    .map((element) => ({ element, text: textOf(element), aria: (element.getAttribute("aria-label") || "").trim(), href: element.getAttribute("href") || "" }))
    .filter((item) => /^(easy apply|apply|apply now)$/i.test(item.text) || /^(easy apply to|apply to|apply on company website)/i.test(item.aria) || item.element.classList.contains("jobs-apply-button"));
  const easy = controls.find((item) => /easy apply/i.test(`${item.text} ${item.aria}`) || /\/apply\/?\?.*openSDUIApplyFlow/i.test(item.href));
  const external = controls.find((item) => item !== easy && (/company website/i.test(item.aria) || /safety\/go/i.test(item.href) || (item.href && !/linkedin\.com$/i.test(hostOf(item.href))) || /^apply( now)?$/i.test(item.text)));
  let externalApplyUrl = "";
  if (external && external.href) {
    const absolute = new URL(external.href, here);
    if (/safety\/go/i.test(absolute.pathname)) externalApplyUrl = absolute.searchParams.get("url") || "";
    else if (!/linkedin\.com$/i.test(absolute.hostname)) externalApplyUrl = absolute.href;
  }
  document.querySelectorAll("[data-runner-apply]").forEach((element) => element.removeAttribute("data-runner-apply"));
  if (easy) easy.element.setAttribute("data-runner-apply", "easy");
  if (external) external.element.setAttribute("data-runner-apply", "external");

  return {
    title,
    company,
    location: jobLocation,
    postedAt,
    description: description.slice(0, 12000),
    easyApply: Boolean(easy),
    easyApplyHref: easy && easy.href ? new URL(easy.href, here).href : "",
    applyLabel: external ? external.aria || external.text : easy ? easy.aria || easy.text : "",
    externalApplyUrl,
    closed: /no longer accepting applications/i.test(top),
    applied: /\bapplied \d+\s+\w+\s+ago\b|\bapplication submitted\b|\byou applied\b/i.test(top),
    aboutFound: Boolean(aboutHeading),
  };
}

class LinkedInPlatform extends BasePlatform {
  constructor(options = {}) {
    super(options);
    this.name = "linkedin";
    this.label = "LinkedIn";
    this.homeUrl = "https://www.linkedin.com/feed/";
    this.discoveryRequiresLogin = true;
    this.combineRoles = false;
    this.loginUrlPattern = /linkedin\.com\/(login|signup|authwall|uas\/login|checkpoint\/lg|m\/login)/i;
    this.applyRootSelectors = ["dialog[open]", ".jobs-easy-apply-modal", "[data-test-modal-id='easy-apply-modal']", ".jobs-easy-apply-content"];
  }

  async isLoggedIn() {
    const url = this.page.url();
    if (!/linkedin\.com/i.test(url) || this.isLoginUrl(url)) return false;
    // LinkedIn's 2026 header no longer has the old nav links, so also accept a signed-in area URL with no sign-in form on the page.
    return this.page.evaluate(() => {
      if (document.querySelector("input[name='session_password'], #password, form.login__form")) return false;
      if (document.querySelector("a[href*='/mynetwork/'], a[href*='/messaging/'], .global-nav__me")) return true;
      return /^\/(feed|jobs|mynetwork|messaging|notifications|in)(\/|$)/.test(location.pathname);
    }).catch(() => false);
  }

  searchUrl(query, pageIndex = 0, variant = "location") {
    const params = new URLSearchParams();
    if (variant === "natural") {
      params.set("keywords", query.remote ? `remote ${query.keywords} jobs in India` : `${query.keywords} jobs in ${query.locationLabel || query.location}`);
    } else {
      params.set("keywords", query.keywords);
      params.set("location", query.location);
    }
    if (query.remote) {
      params.set("geoId", INDIA_GEO_ID);
      params.set("f_WT", "2");
    }
    if (DATE_FILTER[query.datePosted]) params.set("f_TPR", DATE_FILTER[query.datePosted]);
    if (query.easyApplyOnly) params.set("f_AL", "true");
    params.set("sortBy", "DD");
    if (pageIndex > 0) params.set("start", String(pageIndex * RESULTS_PER_PAGE));
    return `https://www.linkedin.com/jobs/search-results/?${params.toString()}`;
  }

  locationMatches(meta, query) {
    const shown = clean(meta.locationShown).toLowerCase();
    if (!shown) return true;
    if (query.remote) return /india|remote/.test(shown);
    const wanted = clean(query.locationLabel || query.location).toLowerCase().split(/[ ,]+/)[0];
    const aliases = { bangalore: ["bengaluru", "bangalore"], bengaluru: ["bengaluru", "bangalore"], kochi: ["kochi", "cochin", "ernakulam"], trivandrum: ["thiruvananthapuram", "trivandrum"] };
    return (aliases[wanted] || [wanted]).some((name) => shown.includes(name));
  }

  async scrollResults() {
    let last = -1;
    for (let round = 0; round < 15; round += 1) {
      const count = await this.page.evaluate(() => {
        const card = document.querySelector("[componentkey^='job-card-component-ref-'], [data-occludable-job-id], .job-card-container");
        let node = card ? card.parentElement : null;
        while (node && !(node.scrollHeight > node.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
        (node || document.scrollingElement).scrollBy(0, 900);
        return document.querySelectorAll("[componentkey^='job-card-component-ref-'], [data-occludable-job-id]").length;
      }).catch(() => 0);
      if (count === last) break;
      last = count;
      await this.pause(700);
    }
  }

  async waitForResults() {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const state = await this.page.evaluate(() => ({
        cards: document.querySelectorAll("[componentkey^='job-card-component-ref-'], [data-occludable-job-id], a[href*='/jobs/view/']").length,
        empty: /no matching jobs found|no results found/i.test(document.body ? document.body.innerText : ""),
      })).catch(() => ({ cards: 0, empty: false }));
      if (state.cards || state.empty) return;
      await this.pause(500);
    }
  }

  async loadSearch(query, pageIndex, variant) {
    await this.goto(this.searchUrl(query, pageIndex, variant));
    await this.pause(1500);
    const gate = (await this.securityGate()) || (await this.loginGate());
    if (gate) return { gate };
    await this.waitForResults();
    await this.scrollResults();
    return { result: await this.page.evaluate(readCardsInPage) };
  }

  async searchJobs(query) {
    const jobs = [];
    const notes = [];
    let variant = "location";
    for (let pageIndex = 0; pageIndex < (query.maxPages || 1); pageIndex += 1) {
      let loaded = await this.loadSearch(query, pageIndex, variant);
      if (loaded.gate) return { status: loaded.gate.status, reason: loaded.gate.reason, jobs, notes };
      if (pageIndex === 0 && variant === "location" && !this.locationMatches(loaded.result, query)) {
        notes.push(`LinkedIn showed "${loaded.result.locationShown}" for ${query.locationLabel}; retried with the location in the search text.`);
        variant = "natural";
        loaded = await this.loadSearch(query, pageIndex, variant);
        if (loaded.gate) return { status: loaded.gate.status, reason: loaded.gate.reason, jobs, notes };
        if (!this.locationMatches(loaded.result, query)) notes.push(`LinkedIn still showed "${loaded.result.locationShown}"; results are kept and scored by their own location.`);
      }
      const { cards, noResults, resultCount, locationShown } = loaded.result;
      for (const card of cards) {
        jobs.push({
          platform: "linkedin",
          jobId: card.jobId,
          url: `https://www.linkedin.com/jobs/view/${card.jobId}/`,
          jobTitle: card.title,
          company: card.company,
          location: card.location,
          easyApply: card.easyApply,
          appliedOnPlatform: card.applied,
          promoted: card.promoted,
          exactMatch: card.exactMatch,
          postedText: card.postedText,
          searchQuery: { keywords: query.keywords, location: query.locationLabel, shownLocation: locationShown, resultCount },
        });
      }
      if (noResults || cards.length < RESULTS_PER_PAGE) break;
      await this.pause(this.criteria.searchDelayMs || 2500);
    }
    return { status: "ok", reason: "", jobs, notes };
  }

  unrelatedPageReason(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      return "the final URL could not be read";
    }
    if (!/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return `the browser left LinkedIn for ${parsed.hostname}`;
    const pathname = parsed.pathname;
    if (/^\/jobs\/view\/(?:[^/]*-)?\d{6,}(\/|$)/.test(pathname)) return null;
    if (/^\/mynetwork/.test(pathname)) return "LinkedIn My Network page, not a job";
    if (/^\/feed/.test(pathname)) return "LinkedIn feed, not a job";
    if (/^\/jobs\/(search|search-results|collections)/.test(pathname)) return "a LinkedIn job search page, not the queued job";
    if (/^\/jobs\/?$/.test(pathname)) return "the LinkedIn Jobs home page, not the queued job";
    if (/^\/company\//.test(pathname)) return "a company page, not the job";
    return `${pathname} is not a LinkedIn job page`;
  }

  async readHeader() {
    return this.page.evaluate(readHeaderInPage);
  }

  identifyApplicationMethod(header) {
    if (!header) return "none";
    if (header.easyApply) return "easy_apply";
    if (header.externalApplyUrl || header.applyLabel) return "external";
    return "none";
  }

  async openApplication(job, header) {
    const method = this.identifyApplicationMethod(header);
    if (method === "easy_apply") return this.openEasyApply(header);
    if (method === "external") return this.openExternal(header);
    return { status: "no_apply_method", reason: "No Easy Apply or Apply control was found in the job's top card." };
  }

  async openEasyApply(header) {
    await this.page.evaluate(readHeaderInPage);
    const control = this.page.locator("[data-runner-apply='easy']").first();
    if (!(await control.count())) return { status: "no_apply_method", reason: "The Easy Apply control disappeared before it could be clicked." };
    const startUrl = this.page.url();
    await control.click();
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await this.pause(600);
      const gate = await this.securityGate();
      if (gate) return gate;
      const opened = await this.page.evaluate(() => {
        const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight));
        const dialog = [...document.querySelectorAll("dialog[open], [role='dialog'], [aria-modal='true'], .jobs-easy-apply-modal, [data-test-modal-id='easy-apply-modal']")].find((element) => visible(element) && element.querySelector("input, select, textarea, button"));
        return Boolean(dialog) || /\/apply(\/|\?|$)/.test(location.pathname + location.search);
      }).catch(() => false);
      if (opened || this.page.url() !== startUrl && /\/apply/.test(this.page.url())) {
        await this.pause(800);
        return { status: "form_opened", applicationType: "easy_apply", page: this.page, reason: "Easy Apply form opened." };
      }
    }
    return { status: "application_not_opened", reason: `Clicked Easy Apply (${header.applyLabel || "Easy Apply"}) but no application form appeared.` };
  }

  async openExternal(header) {
    if (header.externalApplyUrl) {
      const page = await this.context.newPage();
      try {
        await page.goto(header.externalApplyUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      } catch (error) {
        if (!/ERR_ABORTED|interrupted by another navigation/i.test(error.message)) throw error;
      }
      await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
      return { status: "external_opened", applicationType: "external", page, url: header.externalApplyUrl, reason: "Opened the employer's application link from LinkedIn's Apply button." };
    }
    await this.page.evaluate(readHeaderInPage);
    const control = this.page.locator("[data-runner-apply='external']").first();
    if (!(await control.count())) return { status: "no_apply_method", reason: "The Apply control disappeared before it could be clicked." };
    const popup = this.context.waitForEvent("page", { timeout: 12000 }).catch(() => null);
    const startUrl = this.page.url();
    await control.click();
    const page = await popup;
    if (page) {
      await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
      return { status: "external_opened", applicationType: "external", page, url: page.url(), reason: "LinkedIn opened the employer's site in a new tab." };
    }
    if (this.page.url() !== startUrl) return { status: "external_opened", applicationType: "external", page: this.page, url: this.page.url(), reason: "LinkedIn navigated to the employer's site." };
    return { status: "application_not_opened", reason: "Clicked Apply but no employer page opened." };
  }
}

module.exports = { LinkedInPlatform, readCardsInPage, readHeaderInPage };
