/**
 * Unit tests that need no browser and never touch the real applications.csv
 * or data/job-history.json (temporary files only).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { test, assert, equal, finish } = require("./harness");
const identity = require("../lib/job_identity");
const { loadCriteria, buildQueries } = require("../discovery/search_queries");
const { titlePrefilter } = require("../discovery/job_search");
const { extractExperience, extractTechnologies } = require("../discovery/job_text");
const { scoreJob, candidateYears, preferredPlaces } = require("../../job_matcher");
const { recordOutcome, loadProcessedKeys, readApplications, JobHistory } = require("../application/application_logger");
const { queueDecision, holdForUser, HOLD_OPEN } = require("../playwright_runner");
const { buildSummary, createCliInteraction } = require("../application/approval_gate");
const { LinkedInPlatform } = require("../platforms/linkedin");
const { naukriApplyAccepted } = require("../platforms/naukri");
const { loadCandidate, decideField } = require("../application_filler");
const { typedDecision } = require("../application/application_engine");

const ROOT = path.resolve(__dirname, "..", "..");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "job-agent-unit-"));
}

test("job IDs come from URL structure, never from arbitrary digits", () => {
  equal(identity.jobIdFromUrl("https://www.linkedin.com/jobs/view/4500146194/?trk=x"), "4500146194");
  equal(identity.jobIdFromUrl("https://www.linkedin.com/jobs/view/java-developer-at-example-4500146194"), "4500146194");
  equal(identity.jobIdFromUrl("https://www.linkedin.com/mynetwork/grow/?skipRedirect=123456789"), "");
  equal(identity.jobIdFromUrl("https://www.linkedin.com/feed/update/urn:li:activity:7538878343325249536/"), "");
  equal(identity.jobIdFromUrl("https://www.linkedin.com/jobs/search-results/?currentJobId=4500146194"), "4500146194");
  equal(identity.jobIdFromUrl("https://in.indeed.com/viewjob?jk=ABCDEF0123456789&from=serp"), "abcdef0123456789");
  equal(identity.jobIdFromUrl("https://www.naukri.com/job-listings-java-developer-example-kochi-1-to-3-years-181225900001"), "181225900001");
  equal(identity.jobIdFromUrl("https://boards.greenhouse.io/example/jobs/7001?gh_src=abc"), "gh:7001");
});

test("canonical URLs drop tracking and normalize per platform", () => {
  equal(identity.canonicalUrl("https://www.linkedin.com/jobs/view/4500146194/?trackingId=a&refId=b"), "https://www.linkedin.com/jobs/view/4500146194");
  equal(identity.canonicalUrl("https://in.indeed.com/rc/clk?jk=abcdef0123456789&from=serp"), "https://in.indeed.com/viewjob?jk=abcdef0123456789");
  equal(identity.canonicalUrl("https://jobs.example.com/apply/9/?utm_source=x&ref=y&team=be"), "https://jobs.example.com/apply/9?team=be");
});

test("the same job on two platforms is one job (company suffixes ignored)", () => {
  const { unique, removed } = identity.dedupeByKeys([
    { platform: "linkedin", url: "https://www.linkedin.com/jobs/view/4100000001/", company: "Example Corp", jobTitle: "Java Developer" },
    { platform: "naukri", url: "https://www.naukri.com/job-listings-java-developer-example-1-to-3-years-181225900009", company: "Example Corp Pvt Ltd", jobTitle: "Java Developer" },
    { platform: "indeed", url: "https://in.indeed.com/viewjob?jk=abcdef0123456789", company: "Example Corp", jobTitle: "Python Developer" },
  ]);
  equal(unique.length, 2, "unique jobs");
  equal(removed, 1, "removed");
});

test("title and company matching for page validation", () => {
  assert(identity.titlesMatch("Backend Engineer (Mobile)", "Backend Engineer – Mobile"), "punctuation variants match");
  assert(identity.titlesMatch("Sr. Java Developer", "Senior Java Developer"), "sr matches senior");
  assert(!identity.titlesMatch("Java Developer", "Python Developer"), "different roles do not match");
  assert(identity.companiesMatch("Example Corp", "Example Corp Private Limited"), "suffix ignored");
  assert(!identity.companiesMatch("Example Corp", "Other Labs"), "different companies");
});

test("LinkedIn accepts only /jobs/view/<id> and names redirect targets", () => {
  const adapter = new LinkedInPlatform({});
  equal(adapter.unrelatedPageReason("https://www.linkedin.com/jobs/view/4100000001/"), null);
  assert(/My Network/.test(adapter.unrelatedPageReason("https://www.linkedin.com/mynetwork/grow/")), "mynetwork");
  assert(/feed/.test(adapter.unrelatedPageReason("https://www.linkedin.com/feed/")), "feed");
  assert(/job search/.test(adapter.unrelatedPageReason("https://www.linkedin.com/jobs/search/?keywords=java")), "jobs/search");
  assert(/job search/.test(adapter.unrelatedPageReason("https://www.linkedin.com/jobs/search-results/?currentJobId=4100000001")), "search-results");
  assert(/left LinkedIn/.test(adapter.unrelatedPageReason("https://example.com/")), "other host");
});

test("search criteria come only from instructions.md and profile.json", () => {
  const criteria = loadCriteria();
  equal(criteria.problems.length, 0, `problems: ${criteria.problems.join(" ")}`);
  assert(criteria.roles.includes("Backend Java Developer") && criteria.roles.includes("Associate Software Engineer - Backend"), "roles");
  equal(criteria.locations.map((item) => item.label).join(","), "Bangalore,Chennai,Kochi,Hyderabad,Remote India");
  equal(criteria.candidateYears, 1);
  equal(criteria.savedResumeName, "joeaselvan_resume.pdf");
  const queries = buildQueries(criteria);
  equal(queries.length, criteria.roles.length * criteria.locations.length, "one query per role and location");
  assert(queries.every((query) => criteria.roles.includes(query.keywords)), "keywords are configured roles only");
  const url = new LinkedInPlatform({}).searchUrl(queries[0]);
  assert(url.includes("f_TPR=r604800") && url.includes("keywords=Backend+Java+Developer") && !/company|f_C=/.test(url), `search URL ${url}`);
});

test("no hardcoded companies, job URLs, or static job lists in production code", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["tests", "node_modules"].includes(entry.name)) walk(full);
      } else if (entry.name.endsWith(".js")) files.push(full);
    }
  };
  walk(path.join(ROOT, "automation"));
  files.push(path.join(ROOT, "job_matcher.js"));
  const offenders = [];
  for (const file of files) {
    const production = fs.readFileSync(file, "utf8").split(/(?:async\s+)?function selfCheck\b/)[0];
    if (/\b(accenture|infosys|wipro|tcs|cognizant|american express|orion innovation|capgemini)\b/i.test(production)) offenders.push(`${path.relative(ROOT, file)}: company name`);
    if (/linkedin\.com\/jobs\/view\/\d{6,}/.test(production)) offenders.push(`${path.relative(ROOT, file)}: fixed job URL`);
  }
  const collector = fs.readFileSync(path.join(ROOT, "automation", "job_collector.js"), "utf8");
  if (/path\.join\(ROOT,\s*"jobs\.json"\)/.test(collector)) offenders.push("job_collector.js reads the static jobs.json");
  equal(offenders.join("; "), "");
});

test("title prefilter drops senior and other-stack titles before opening pages", () => {
  assert(titlePrefilter("Java Developer").keep, "Java Developer");
  assert(titlePrefilter("Software Engineer - Java").keep, "Software Engineer - Java");
  assert(titlePrefilter("Associate Software Engineer - Backend").keep, "Associate SE Backend");
  assert(!titlePrefilter("Senior Backend Developer – Web (API Developer)").keep, "senior");
  assert(!titlePrefilter("Lead II - Software Engineering - .Net Azure").keep, "lead");
  assert(!titlePrefilter("Golang Developer").keep, "golang");
  assert(!titlePrefilter("Technical Architect").keep, "architect");
  assert(titlePrefilter("Java Full Stack Developer (React)").keep, "Java stays even with React");
});

test("experience text is read from the description only when it is a requirement", () => {
  const text = "Example Corp was founded 25 years ago. Backend Engineer – Mobile. India | Experience: 8–12 years | Hybrid. We use Java, Spring Boot and Kafka.";
  const experience = extractExperience(text);
  assert(/8–12 years/.test(experience) && !/25 years/.test(experience), experience);
  equal(extractTechnologies("Java, Spring Boot, JavaScript", []).join(","), "Java,Spring Boot,Spring");
});

test("experience and seniority policy: 1-2 eligible, 2-3 stretch, 3+ or senior rejected", () => {
  const profile = JSON.parse(fs.readFileSync(path.join(ROOT, "profile.json"), "utf8"));
  const { places, allowRemote } = preferredPlaces(fs.readFileSync(path.join(ROOT, "instructions.md"), "utf8"));
  const years = candidateYears(profile);
  const score = (jobTitle, experienceRequirement) => scoreJob({ jobTitle, experienceRequirement, location: "Kochi, India", technologies: ["Java", "Spring Boot"] }, years, places, allowRemote).eligibility;
  equal(score("Java Developer", "1-2 years"), "eligible");
  equal(score("Java Developer", "0-2 years"), "eligible");
  equal(score("Java Developer", "2-3 years"), "stretch");
  equal(score("Java Developer", "3+ years"), "reject");
  equal(score("Senior Java Developer", "1-2 years"), "reject");
});

test("history blocks reapplying, including the same job on another platform", async () => {
  const dir = tempDir();
  const options = { csvPath: path.join(dir, "applications.csv"), historyPath: path.join(dir, "history.json"), logPath: null };
  const job = { platform: "linkedin", jobId: "4100000001", url: "https://www.linkedin.com/jobs/view/4100000001/", company: "Example Corp", jobTitle: "Java Developer", location: "Kochi" };
  await recordOutcome(job, { result: "submitted", reason: "LinkedIn confirmed", finalUrl: job.url, applicationType: "easy_apply" }, options);
  const processed = await loadProcessedKeys({ applicationsPath: options.csvPath, historyPath: options.historyPath });
  assert(processed.has({ platform: "naukri", url: "https://www.naukri.com/job-listings-java-developer-example-181225900009", company: "Example Corp Pvt Ltd", jobTitle: "Java Developer" }), "cross-platform duplicate blocked");
  assert(!processed.has({ platform: "indeed", url: "https://in.indeed.com/viewjob?jk=abcdef0123456789", company: "Example Corp", jobTitle: "Python Developer" }), "different job allowed");
  const rows = await readApplications(options.csvPath);
  equal(rows.length, 1);
  equal(rows[0].status, "submitted");
  assert(rows[0].dateApplied && rows[0].platform === "linkedin" && rows[0].jobId === "4100000001", "row columns");
  const history = await JobHistory.load(options.historyPath);
  equal(history.jobs[0].status, "submitted");
});

test("only a confirmed submission gets a date applied; redirects are retryable", async () => {
  const dir = tempDir();
  const options = { csvPath: path.join(dir, "applications.csv"), historyPath: path.join(dir, "history.json"), logPath: null };
  const job = { platform: "linkedin", url: "https://www.linkedin.com/jobs/view/4100000002/", company: "Example Corp", jobTitle: "Java Developer" };
  await recordOutcome(job, { result: "submission_unconfirmed", reason: "no confirmation", finalUrl: job.url }, options);
  let rows = await readApplications(options.csvPath);
  equal(rows[0].dateApplied, "", "unconfirmed has no date applied");
  await recordOutcome(job, { result: "job_url_redirected", reason: "redirected", finalUrl: "https://www.linkedin.com/mynetwork/grow/" }, options);
  rows = await readApplications(options.csvPath);
  equal(rows.length, 1, "one row per job");
  equal(rows[0].finalUrl, "https://www.linkedin.com/mynetwork/grow/");
  assert((await loadProcessedKeys({ applicationsPath: options.csvPath, historyPath: options.historyPath })).has(job), "processed by default");
  assert(!(await loadProcessedKeys({ applicationsPath: options.csvPath, historyPath: options.historyPath, retry: true })).has(job), "re-queued with --retry");
});

test("legacy applications.csv columns are migrated when read", async () => {
  const dir = tempDir();
  const csvPath = path.join(dir, "applications.csv");
  fs.writeFileSync(csvPath, "timestamp,company,jobTitle,jobUrl,url,applicationType,status,currentUrl,finalUrl,score,reason\n2026-12-01,Example Corp,Java Developer,,https://www.linkedin.com/jobs/view/4100000003/,external,job_page_found,https://www.linkedin.com/mynetwork/grow/,,74,old\n");
  const rows = await readApplications(csvPath);
  equal(rows[0].jobUrl, "https://www.linkedin.com/jobs/view/4100000003/");
  equal(rows[0].finalUrl, "https://www.linkedin.com/mynetwork/grow/");
  equal(rows[0].platform, "linkedin");
  equal(rows[0].jobId, "4100000003");
});

test("queue policy: continue after a redirect, stop after the configured limit", () => {
  const state = {};
  const criteria = { redirectPolicy: "continue", maxConsecutiveRedirects: 2 };
  equal(queueDecision("job_url_redirected", state, criteria).stop, false);
  equal(queueDecision("job_url_redirected", state, criteria).stop, true);
  equal(queueDecision("job_url_redirected", {}, { redirectPolicy: "stop" }).stop, true);
  const reset = { consecutiveRedirects: 1 };
  queueDecision("skipped_by_user", reset, criteria);
  equal(reset.consecutiveRedirects, 0);
  assert(HOLD_OPEN.has("application_stopped_unknown_question") && HOLD_OPEN.has("captcha_detected"), "hold open statuses");
});

test("Naukri result page confirms only this job ID with code 200", () => {
  const url = (response) => `https://www.naukri.com/myapply/saveApply?strJobsarr=[151226032632]&applytype=single&multiApplyResp=${encodeURIComponent(response)}&jobTitle=Java%20Developer`;
  equal(naukriApplyAccepted(url('{"151226032632":200}'), "151226032632"), true);
  equal(naukriApplyAccepted(url('{"151226032632":403}'), "151226032632"), false, "refused");
  equal(naukriApplyAccepted(url('{"999999999999":200}'), "151226032632"), false, "another job");
  equal(naukriApplyAccepted(url("not json"), "151226032632"), false);
  equal(naukriApplyAccepted("https://www.naukri.com/myapply/saveApply", "151226032632"), false);
  equal(naukriApplyAccepted(url('{"151226032632":200}').replace("www.naukri.com", "example.com"), "151226032632"), false);
});

test("a held job goes to the next one on Enter, ends on STOP, and ends when the browser is closed", async () => {
  const { EventEmitter } = require("events");
  const { PassThrough } = require("stream");
  const hold = (act, remaining = 2) => {
    const input = new PassThrough();
    const context = new EventEmitter();
    const interaction = createCliInteraction({ interactive: true, input, output: new PassThrough() });
    const result = holdForUser({ context, interaction, remaining, log() {} });
    act({ input, context });
    return result;
  };
  equal(await hold(({ input }) => input.write("\n")), "next");
  equal(await hold(({ input }) => input.write("STOP\n")), "stop");
  equal(await hold(({ input }) => input.write("retry\n")), "retry", "fill the same job again");
  equal(await hold(({ input }) => input.write("RETRY\n"), 0), "retry", "also on the last job");
  equal(await hold(({ input }) => input.write("\n"), 0), "stop", "last job");
  equal(await hold(({ context }) => context.emit("close")), "closed");
});

test("a candidate-portal /login or /auth/login page is login_required, not an unrelated page", () => {
  const { classifyDestination } = require("../external_apply");
  for (const url of ["https://hris.example.com/ehire/candidate-application/login?data=abc", "https://m2p.darwinbox.in/ms/candidatev2/main/auth/login", "https://jobs.example.com/signin"]) {
    equal(classifyDestination({ url, title: "Welcome", text: "Enter your email", fields: [{ type: "email", label: "Email" }] }).result, "login_required", url);
  }
  const form = classifyDestination({ url: "https://jobs.example.com/login-help/apply", title: "Apply", text: "Apply for this job", fields: [{ type: "text", label: "First name" }, { type: "text", label: "Last name" }] });
  assert(form.result !== "login_required", "an application form is never treated as a login page");
});

test("approval gate never approves without an interactive terminal", async () => {
  const output = { text: "", write(chunk) { this.text += chunk; } };
  const gate = createCliInteraction({ interactive: false, output });
  const summary = buildSummary({
    job: { company: "Example Corp", jobTitle: "Java Developer", url: "https://www.linkedin.com/jobs/view/4100000001/" },
    platform: "linkedin",
    answers: [
      { label: "Email", action: "fill", display: "a@b.c", value: "a@b.c" },
      { label: "Resume", action: "upload", display: "resume.pdf", value: "/x/resume.pdf" },
      { label: "Portfolio", action: "keep", value: "https://example.dev" },
      { label: "How did you hear about us?", action: "skip" },
      { label: "Notice period?", action: "stop", reason: "not configured" },
    ],
    finalButton: { text: "Submit application" },
  });
  equal(await gate.approve(summary), "unavailable");
  equal(await gate.resolveStop({ stop: { field: "Notice period?", reason: "x" } }), "stop");
  assert(/FINAL REVIEW — NOT SUBMITTED/.test(output.text) && /Notice period\?/.test(output.text) && /uploaded resume\.pdf/.test(output.text), "summary printed");
  equal(summary.prefilled.length, 1);
  equal(summary.unanswered.length, 1);
});

test("posted-age text is read so the date window can be enforced", () => {
  const { postedAgeDays } = require("../discovery/job_text");
  equal(postedAgeDays("Just now"), 0);
  equal(postedAgeDays("Few hours ago"), 0);
  equal(postedAgeDays("5 hours ago"), 0);
  equal(postedAgeDays("1 day ago"), 1);
  equal(postedAgeDays("2 days ago"), 2);
  equal(postedAgeDays("3+ weeks ago"), 21);
  equal(postedAgeDays("1 week ago"), 7);
  equal(postedAgeDays("30+ days ago"), 30);
  equal(postedAgeDays(""), null);
});

test("terminal answers: option by number or text, numbers validated, consent never asked", async () => {
  const radio = { label: "Are you willing to relocate?", type: "radio", options: ["Yes", "Yes, with relocation support", "No"] };
  equal(typedDecision(radio, "2", radio.options).value, "Yes, with relocation support");
  equal(typedDecision(radio, "yes", radio.options).value, "Yes");
  assert(typedDecision(radio, "Maybe", radio.options).error, "unknown option rejected");
  assert(typedDecision({ label: "Years", type: "number" }, "two", []).error, "non-number rejected");
  equal(typedDecision({ label: "City", type: "text" }, " Kochi ", []).value, "Kochi");
  const output = { text: "", write(chunk) { this.text += chunk; } };
  const gate = createCliInteraction({ interactive: false, output });
  equal(await gate.askAnswer({ field: { label: "Notice period" } }), "", "no terminal, no answer");
  equal(await gate.askSave("Notice period"), false);
  const candidate = loadCandidate({ instructionsText: "Are you willing to relocate: Yes\n" });
  equal(decideField({ ...radio, required: true }, candidate).value, "Yes", "exact stored option wins over a longer option");
});

test("resume settings: configured file and exact saved resume name", () => {
  const candidate = loadCandidate();
  equal(candidate.savedResumeName, "joeaselvan_resume.pdf");
  equal(candidate.configuredResume, "resume.pdf");
  assert(candidate.resumePath && path.basename(candidate.resumePath) === "resume.pdf", "resume.pdf resolved");
});

const DECL = [
  "Age 18 or older: yes", "Relatives at employer: no", "Signed non-compete: no", "Work authorization: yes",
  "Consent to process personal data: yes", "Address line 1: 12 Test Street", "Postcode: 695001",
].join("\n");
function declCandidate(extra = "", context = { location: "Bengaluru, Karnataka" }) {
  const c = loadCandidate({ instructionsText: `${require("../application_filler").SELF_CHECK_INSTRUCTIONS}${extra}\n${DECL}\nLocation: Trivandrum, Kerala, India\n` });
  c.jobContext = context;
  return c;
}
const yesNo = (label) => ({ label, type: "radio", required: true, options: ["Yes", "No"], optionIds: {}, selected: [] });

test("declarations: 18+, relatives, non-compete come only from answers you stored; employer history gives 'previously worked'", () => {
  const c = declCandidate();
  const d = (label) => decideField(yesNo(label), c);
  equal(d("Are you at least 18 years old?").value, "Yes");
  equal(d("Do you have relatives who are currently employed by Infor or a Koch affiliated company (ex. Georgia-Pacific, INVISTA) or who have pending offers?").value, "No");
  equal(d("Have you at any time signed a non-compete, non-solicitation, confidential information or similar agreement with any previous employer?").value, "No");
  const worked = d("Have you previously worked for Infor or an Infor affiliated company (ex. Koch, Georgia-Pacific)?");
  equal(worked.value, "No");
  assert(/employment history/i.test(worked.reason), worked.reason);
  // Not stored => stop, never guessed.
  const bare = loadCandidate({ instructionsText: require("../application_filler").SELF_CHECK_INSTRUCTIONS });
  equal(decideField(yesNo("Are you at least 18 years old?"), bare).action, "stop");
  equal(decideField(yesNo("Do you have relatives employed by Acme?"), bare).action, "stop");
  // An employer from your own history named in the question is never auto-answered.
  const own = bare.profile.professional.currentCompany;
  equal(decideField(yesNo(`Have you previously worked for ${own}?`), declCandidate()).action, "stop");
});

test("declarations: 'legally authorised to work in the country the role is based in' needs an Indian job location", () => {
  const q = "Are you legally authorised to work in the country in which the role you are applying for is based?";
  equal(decideField(yesNo(q), declCandidate()).value, "Yes");
  equal(decideField(yesNo(q), declCandidate("", { location: "London, UK" })).action, "stop");
  equal(decideField(yesNo(q), declCandidate("", {})).action, "stop");
});

test("address fields: town and country come from your stated location; address lines only from stored answers; accents in Résumé are normalised", () => {
  const c = declCandidate();
  const text = (label, extra = {}) => decideField({ label, type: "text", required: true, ...extra }, c);
  equal(text("Town").value, "Trivandrum");
  equal(text("Address Line 1").value, "12 Test Street");
  equal(text("Postcode").value, "695001");
  equal(text("Address Line 2", { required: false }).action, "skip");
  equal(text("Find Address", { required: false }).action, "skip");
  equal(decideField({ label: "Country", type: "select", required: true, options: ["India", "British Indian Ocean Territory", "Italy"] }, c).value, "India");
  const resume = decideField({ label: "Résumé / CV", type: "file", required: true }, c);
  equal(resume.action === "upload" || /No resume file was found/.test(resume.reason), true, resume.reason);
});

test("privacy consent: ticked only when you opted in; other legal declarations are never ticked", () => {
  const box = (label) => ({ label, type: "checkbox", required: true, options: ["on"], optionIds: {}, selected: [], checked: false, selector: "x" });
  const privacy = "(Required) Allow us to process your personal information. *";
  const on = decideField(box(privacy), declCandidate());
  equal(on.action, "check");
  const off = decideField(box(privacy), loadCandidate({ instructionsText: require("../application_filler").SELF_CHECK_INSTRUCTIONS }));
  equal(off.action, "stop");
  equal(off.kind, "consent");
  equal(decideField(box("I certify that all information provided is true"), declCandidate()).action, "stop");
  equal(decideField(box("I agree to the terms and conditions"), declCandidate()).action, "stop");
});

finish("Unit tests");
