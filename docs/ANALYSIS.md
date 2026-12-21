# Project analysis: job-aplication-automation

Reviewed 2026-12-21. Read: all of `automation/`, `instructions*.md`, `profile.json` structure, `applications.csv`, `logs/applications.log`, `data/job-history.json`, `data/discovered-jobs.json`. Ran: unit tests and self-checks (Node 22).
Not done: Chromium browser tests (browser download was blocked in my sandbox) and any live run against Naukri/LinkedIn/Indeed.

## 1. Verdict

The code is not broken. It is **well-guarded but starved and under-capable**. Safety and bookkeeping are solid; almost nothing reaches "submitted" because of the gaps below.

| Measure | Value |
|---|---|
| Jobs ever seen (job-history) | 127 |
| Never processed (status `discovered`) | 109 |
| Attempted (applications.csv) | 13 |
| Actually submitted | **1** (Naukri, Creative Hands HR) |
| Current queue / shortlist | **0 / 0** |

Test suite: 17 of 18 unit tests pass and 6 of 8 self-checks pass. The failures I saw are all `resume.pdf` not being present in my copy, so they are environmental, not code bugs.

## 2. Why applications are not going through (ranked by impact)

1. **Discovery supply is poor.** The last run found 33 jobs, all Naukri. Roughly 22 are not Java at all (AI Engineer, CMS Developer, Service Engineer, Credit Verification...), because Naukri's keyword search is loose. The ~6 real Java roles were already attempted, so the queue is empty. Indeed has 12 jobs seen and 0 applied. LinkedIn: 4 attempted, 0 applied.
2. **No per-skill experience / personal-fact answer bank.** Stops seen in the log: "How many years of experience do you have in Backend Development?" and "Entire Education is from English Medium?". The code deliberately refuses to infer these (correct), but nothing lets you answer once and reuse. Only 6 answers exist in `instructions.local.md`. Every Naukri chatbot has several such questions, so every job stops.
3. **Approval design kills throughput.** Each job needs a terminal `SUBMIT`. When run unattended the result is `approval_pending`. There is no way to say "auto-submit when every answer comes from my verified bank".
4. **Terminal-only question handling.** Unknown questions are asked in the terminal. A background or scheduled run cannot ask anyone. There is no review inbox.
5. **Naukri path gaps.**
   - 4 of 13 attempts ended `no_apply_method`: the job page has only "Apply on company site" that leads to Workday and similar, or no button the selectors recognize.
   - Naukri's first Apply click opens the chatbot; the older code path told you to answer it yourself (`application_started`). The chatbot answerer exists now but is unproven live.
   - One crash: `Cannot read properties of null (reading 'querySelectorAll')` on `/myapply/showAcp`. `form_detector.js` assumes a root node always exists. Fix: guard null roots and treat non-form pages as a classified outcome.
   - Source comment says selectors "have not been verified on a live run yet". Naukri hashes class names, so drift is likely.
6. **LinkedIn redirects to `/mynetwork/grow/`.** Both LinkedIn "job_page_found" rows show it. Likely session or automation detection. LinkedIn automation also risks the account (see section 5).
7. **External ATS (Workday, Oracle HCM, company portals)** need account creation and multi-page forms. The engine correctly refuses to create accounts or fill passwords, so these should route to a manual list, not fail silently.
8. **`submission_unconfirmed` noise.** A job was recorded `submission_unconfirmed` and then `submitted` two minutes later after re-check. Confirmation should be re-checked on the job page by default before recording a final state.

## 3. Structural / maintenance problems

- Config is parsed from prose in `instructions.md` with regexes (`Key: value`). One edited sentence can silently change behavior. Move to a validated `config.json`.
- Three stores for the same facts: `applications.csv`, `data/job-history.json`, `data/jobs.json` (plus root `jobs.json`). Use one SQLite database.
- Two `job_matcher.js` files (root scorer and `automation/job_matcher.js`) and `match.js` / `job_collector.js` / `browser_queue.js` as flat files. Layering is documented in the README but not reflected in the folders.
- `data/browser-profile-old/` and `data/browser-profile/` hold stale Chrome profiles (including `Login Data`). They are git-ignored, but delete the old one.
- `profile.personal.location` is `null`, so "Where are you located?" depends on `instructions.local.md`. Put location, per-skill years and education facts into the profile.
- Tests use fixtures only. Nothing detects live-site DOM changes. Add a `smoke` command that opens each platform read-only and checks the key selectors exist.
- Per-step evidence is only a single overwritten HTML snapshot (`logs/naukri-chatbot.html`). Keep a screenshot + HTML + step log per attempt.

## 4. What is already good (keep it)

- Strict job-page validation before any click (id/title/company); redirect detection.
- Never guesses salary, notice, visa, skill years; consent boxes never auto-ticked.
- `submitted` only on confirmation; cross-platform dedupe; tests that prove `applications.csv` is untouched.

## 5. Platform risk you should decide on

- **Naukri:** automation is the most workable path. Keep.
- **LinkedIn / Indeed:** both prohibit automated applying in their terms; accounts can be restricted, and Indeed sits behind Cloudflare. The code stops at CAPTCHA (correct, never bypass). Recommendation: use them for *discovery and assisted apply* (prefill + you click Submit), and put full auto-submit effort into Naukri and direct ATS forms (Greenhouse, Lever, Ashby, SmartRecruiters), which are designed for application forms.
- Tools like ApplyCove work as hosted services with the same constraints; the realistic gain comes from a good answer bank, good discovery and a review inbox, not from evading platform defenses.
