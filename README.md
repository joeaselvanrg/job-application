# Job Application Automation

A Node.js and Playwright job agent. Each run searches job platforms from scratch for the roles, locations and experience range set in `profile.json` and `instructions.md`. It scores the results, skips anything already processed, and opens one application at a time. Known answers are filled in, and it stops for your approval before any final Submit.

No company list and no fixed job URLs are stored. Every job comes from a search result or a job page that was actually opened.

## Setup

```powershell
npm install
npx playwright install chromium
```

If PowerShell blocks `npm` ("running scripts is disabled"), use `npm.cmd` instead, for example `npm.cmd run discover`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run login -- --platform linkedin` | Opens that platform's own browser profile so you can sign in by hand. Use a comma list for several (`linkedin,naukri,indeed`). |
| `npm run sessions` | Shows which platforms are signed in, without waiting. |
| `npm run criteria` | Prints the search criteria and the searches that will run. |
| `npm run answers` | Asks the common screening questions (notice period, CTC, sponsorship, work authorization, relocation) and saves your answers in `instructions.local.md` (git-ignored, read after `instructions.md`). |
| `npm run discover` | Searches every platform in `Platforms:` and writes `data/discovered-jobs.json`. Options: `--platform linkedin`, `--max-queries N`, `--max-details N`, `--no-wait-login`, `--headless`. |
| `npm run match` | Collects discovered jobs, scores them, and builds the application queue. `--retry` re-queues retryable outcomes, such as redirects. |
| `npm run apply` | Works through the queue. Default `--limit 1`. Options: `--platform`, `--delay ms`, `--retry`. |
| `npm run pipeline` | Discover, then match. Add `--apply --limit N` to continue into applying; `--offline` skips discovery. |
| `npm test` | All self-checks, unit tests and offline browser tests. `-- --no-browser` skips Chromium. |

## Configuration

- `profile.json` holds candidate facts: name, contact details, experience, skills, links.
- `instructions.md` holds the search and application rules. The runner reads lines of the form `Key: value`:
  - `Target roles:`, `Preferred locations:`, `Platforms:`
  - `Date posted:`, `Easy Apply only:`, `Include external applications:`
  - `Max pages per search:`, `Max searches per platform:`, `Max job details per run:`, `Search delay ms:`
  - `Resume file:`, `Saved resume name:`
  - `Redirect policy:`, `Max consecutive redirects:`
  - Screening answers, for example `Notice period: 30 days`, saved by `npm run answers` or while applying into the git-ignored `instructions.local.md`. Questions with no stored answer are never guessed: during `npm run apply` they are asked in the terminal, filled with what you type, and saved for next time if you agree.
- `resume.pdf` is uploaded only to a clearly labelled resume or CV field. On LinkedIn, the saved resume named in `Saved resume name:` is selected only when exactly one option has that filename.

## Layout

```
automation/
  browser/        browser_manager (profile locks), session_manager (per-platform sessions)
  platforms/      base_platform, linkedin, naukri, indeed, company_careers, index (registry)
  discovery/      search_queries (criteria -> searches), job_search (discover), job_text
  application/    form_detector, application_engine, approval_gate, application_logger
  lib/            csv, job_identity (IDs, canonical URLs, cross-platform dedupe)
  application_filler.js   field -> answer planning (stops on unknown or ambiguous questions)
  external_apply.js       external page classification (job page vs careers search vs login)
  job_collector.js, job_matcher.js, browser_queue.js, match.js, pipeline.js, playwright_runner.js
  tests/          unit, offline browser fixtures, run_all
job_matcher.js    scoring engine (see job_matcher.md)
```

Every adapter implements `authenticate`, `searchJobs`, `extractJobDetails`, `identifyApplicationMethod`, `openApplication` and `inspectApplicationForm`. `company_careers` handles external employer and ATS pages (Greenhouse, Lever, Workday and so on) reached from a job listing. It does not search.

## Safety rules enforced in code

- Login, CAPTCHA, OTP, MFA and access blocks stop the run. They are never bypassed, and cookies are never extracted. Each platform keeps its own browser profile under `data/sessions/<platform>` (LinkedIn: `data/browser-profile`).
- Before anything is clicked, the job page is checked against the queued job: job ID, title and company. A redirect to `/mynetwork/`, `/feed/`, `/jobs/search/` or any other non-job page is recorded as `job_url_redirected`, together with the final URL. Nothing is clicked, and no other job is chosen in its place.
- Salary, notice period, visa or sponsorship, work authorization, relocation, years in a specific technology, and consent or legal declarations are never invented. A required question without a stated answer stops the application. Optional unknown questions are left blank.
- The final Submit is clicked only after you type `SUBMIT` at the review prompt, which shows the company, title, URL, every answer, unanswered questions and the resume. `MANUAL` lets you submit in the browser yourself; `SKIP` leaves it. With no terminal attached, the result is `approval_pending`.
- An application is recorded as `submitted` only when the platform shows a confirmation. Otherwise it is recorded as `submission_unconfirmed`. Naukri's redirect to its result page counts as a confirmation only when it reports success for that job ID.
- After a confirmed application the run goes to the next queued job by itself (use `--limit N` for more than one). When a job needs you, the browser stays open: press Enter in the terminal for the next job, or type STOP.

## Tracking

`applications.csv` has the columns Platform, Company, Job title, Job ID, Job URL, Location, Experience requirement, Match score, Application type, Application status, Date discovered, Date applied, Final URL and Failure reason. Rows in the old format are migrated automatically. `data/job-history.json` records every job seen, keyed by platform job ID, canonical URL, and company plus title. A job applied to on one platform is therefore not applied to again on another.

## Company-site applications ("Apply on company site")

Jobs whose Naukri/LinkedIn/Indeed page only offers "Apply on company site" are followed to the employer page (Workday, Greenhouse, Lever, Ashby, custom careers pages):

- The Apply control is waited for (up to `applyControlWaitMs`, default 15 s) because career sites render it late. Workday's "Start Your Application" dialog is answered with **Apply Manually** (never autofill or "last application").
- If the site shows a **sign-in / create-account wall or a security check**, the run tells you and waits (default 10 min, `userWaitMs`) while **you** sign in or solve it in the open browser. It never types credentials, creates accounts, or solves checks. Without an interactive terminal it stops with `login_required` / `captcha_detected`.
- Once the form appears it is filled from `profile.json` / saved answers exactly like other forms, and stops at the final `SUBMIT` approval.
- Tip: sign in to the employer's career site once in the runner's browser profile; later runs on the same site skip the wall.
