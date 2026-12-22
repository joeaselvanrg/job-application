# Handoff: continue this project in Cursor

## What this project is
A Node.js + Playwright tool that finds jobs (LinkedIn, Naukri, Indeed), scores them against `profile.json` / `instructions.md`, and applies, **always stopping for a human `SUBMIT`** before anything is sent. Read `README.md` and `docs/ARCHITECTURE.md` first.

Commands (Windows PowerShell, use `npm.cmd`):
- `npm.cmd run pipeline -- --platform linkedin`  discover + match (no applying)
- `npm.cmd run apply -- --platform linkedin --limit 3 --retry`  apply from `data/browser-queue.json`
- `npm.cmd run login`  sign in to LinkedIn by hand in the opened browser
- `npm.cmd test`  self-checks + unit + offline Chromium browser tests (~2 min; can be split, see Tests)

Branch: `feature/job-agent-updates` (based on `origin/main`). `main` already has the earlier Naukri-confirmation / auto-advance work. Everything listed under "Done this session" is **uncommitted**: review with `git diff`, then commit.

## Hard rules (do not break)
1. Never type or store passwords, never solve CAPTCHA / OTP / MFA. The user signs in by hand in the open browser window.
2. Nothing is submitted without the user typing `SUBMIT` for that application. "submitted" is recorded only when the site shows a confirmation (Naukri: result page with `multiApplyResp={"<jobId>":200}`; other sites: confirmation text or a `/thanks` page).
3. Never guess answers (DOB, gender, CTC, consent boxes, legal declarations). Unknown questions are asked in the terminal; answers may be saved to `instructions.local.md`.
4. Never commit private files. Git-ignored: `profile.json`, `resume.pdf`, `applications.csv`, `instructions.local.md`, `logs/`, `data/sessions/`, `data/browser-profile/`. `data/browser-profile` and `data/sessions/*` hold login cookies.
5. Company sites: only ever pick "Apply Manually" (never Autofill / "Use My Last Application"). On a careers listing open only the single entry whose title matches the job.
6. Tests must not touch the real `applications.csv` / `data/job-history.json` (`npm test` verifies this) or the real network (fixtures in `automation/tests/fixtures.js`).

## Key files
- `automation/playwright_runner.js`  queue loop; `holdForUser` (Enter = next job, `RETRY` = continue this one, `STOP`); snapshots of stuck pages.
- `automation/application/application_engine.js`  `processJob`, `runExternal` (company sites), `runForm` (step-by-step form filling), `settleAfterApply` (waits for single-page forms), `resumeFrom` (continue on the current page).
- `automation/application/page_snapshot.js`  saves unrecognised pages to `logs/unrecognised/*.json`.
- `automation/platforms/{linkedin,naukri,indeed,company_careers}.js`  per-site adapters.
- `automation/external_apply.js`  `classifyDestination` (login / captcha / job page / form / listing / expired).
- `automation/application_filler.js`  label -> answer rules (`catalogDecision`), reads `profile.json`, `instructions.md`, `instructions.local.md`.
- `automation/application/approval_gate.js`  terminal prompts and the final SUBMIT gate.

## Done this session (uncommitted)
- LinkedIn login check no longer relies on removed nav links (`linkedin.js` `isLoggedIn`); `authenticate({wait:false})` now retries ~15 s (`base_platform.js`, `criteria.loginCheckMs`).
- LinkedIn Easy Apply form is a native `<dialog>`: detected and read (`linkedin.js`).
- Candidate-portal `/login`, `/auth/login` URLs count as `login_required` so the run waits for the user (`external_apply.js` `isLogin`).
- Single-page career sites (Ripplehire): wait up to `formWaitMs` (10 s) for the form after Apply (`settleAfterApply`).
- Workday full-page "Start Your Application": clicks "Apply Manually" (`company_careers.js` `chooseEntryMode`, also when no Apply button is found).
- "Email ID", "Contact no", "Mobile no" labels are recognised (`application_filler.js`).
- `RETRY` continues from the company page the user is on; stuck pages are saved to `logs/unrecognised/`.
- Tests added for all of the above. Last full run: 25 unit, 40 browser tests passing.

## Known problems / next work (in priority order)
1. **Workday multi-step form** (Trellint, Barclays): after the user signs in the run ends as `unrelated_page`. Needs a Workday adapter: My Information -> My Experience -> Application Questions -> Voluntary Disclosures -> Review, using `data-automation-id` selectors; sign-in/create-account always by the user. Build it from the files the runner now writes to `logs/unrecognised/`.
2. **Ripplehire (UST) and Darwinbox (M2P)**: forms have DOB / gender / total-experience selects. DOB and gender are not in `profile.json`; they must be asked, never guessed. Verify against live pages.
3. **hackajob (Archer)**: login wall; verify `RETRY` continues after sign-in.
4. **BT Group** (`jobs.bt.com/.../65567-en_GB/`): a real job page is classified as a listing (`external_redirect_failed`). Check `isCompanyJobSearch` and the Apply-button finder.
5. **Societe Generale / Career Update / EngRadar**: no Apply control found, or the click opens nothing. EngRadar is an aggregator, not the employer.
6. `LinkedIn` job `4504097991` (OwnThriveProner): a half-finished Easy Apply draft may exist on LinkedIn; harmless.
7. Not yet live-verified: the 15 s login grace, the `<dialog>` Easy Apply fill through to the SUBMIT gate, the Workday start page, `RETRY` resume.
8. Later: commit the work; tidy `README.md` with the new `RETRY` / snapshot behaviour.

## Tests (split to run fast)
Run these in parallel instead of one long `npm test`:
```
node automation/tests/unit.test.js
node automation/application_filler.js --self-check   (also: external_apply, job_collector, job_matcher, browser_queue, browser_runner, discovery/search_queries, application/answer_store)
node automation/tests/browser.test.js                (offline Chromium, ~1.5 min; slowest part)
```
`browser.test.js` has no built-in sharding; it is one sequential file.

## Local setup notes
- This folder is a git worktree. The private files above were copied from the old folder `D:\jo\job-aplication-automation` (branch `bugfix`, still holds an old commit `3f3a413` with cookies; **never push `bugfix`**).
- If LinkedIn says "not logged in": close every "Chrome for Testing" window, then `npm.cmd run login` and sign in by hand.
- Do not run two browser sessions on the same profile; `apply` force-stops a Playwright browser already on it.
