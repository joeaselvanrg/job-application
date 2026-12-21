# Next-step prompts (paste into Claude Code, in order)

Open Claude Code in `D:\jo\job-aplication-automation`. Read `docs/ANALYSIS.md` and `docs/ARCHITECTURE.md` first.
Each prompt uses the `code-test-loop` skill: write the failing test, implement, run, fix, repeat until green.
Do the prompts **in order**; each one leaves `npm test` green.

Shared preamble (already included in every prompt below):
> Follow the code-test-loop skill. Keep all safety invariants in docs/ARCHITECTURE.md. Never submit a real application during tests or loops; use --dry-run or fixtures. Never guess personal facts. Stop and ask me only for facts only I know.

---

## P0. Baseline and live smoke check
```
Use code-test-loop. Goal: establish a trustworthy baseline.
1. Run npm install, npx playwright install chromium, npm test. Fix anything red (note: tests need resume.pdf; if missing, make the test create a temp fixture instead of failing).
2. Add `npm run smoke`: opens Naukri search + one job page + (if logged in) the apply control in READ-ONLY mode, and reports for each key selector in naukri.js whether it was found. It must never click Apply. Save a screenshot and HTML for each page under logs/smoke/<timestamp>/.
3. Run it and show me which selectors have drifted. Fix them with tests using saved HTML fixtures.
Done when: npm test green, npm run smoke prints a health table with no unexpected MISSING, no application was submitted.
```

## P1. Answer Bank and skill-years (biggest unblocker)
```
Use code-test-loop. Problem: Naukri/other forms stop on "years of experience in Backend Development" and "Entire education from English medium?" because nothing stores such answers.
Build core/knowledge:
- data/answer-bank.json (git-ignored) with entries {key, patterns[], answer, type, source: "user"|"profile", confirmedAt}.
- A skillYears section in profile.json: ask me (via a CLI wizard `npm run bank`) for years per skill: Java, Spring Boot, Spring MVC, Hibernate/JPA, REST APIs, Microservices, SQL, MySQL, PostgreSQL, Maven, Git, JUnit, Mockito, AWS, Backend Development, Software Development. Do NOT fill these yourself; only I know them.
- Matching: normalize the question, match skill-years questions ("how many years of experience in X"), yes/no facts (English medium, willing to relocate, work from office, graduation year, current location, notice period, CTC), with option-aware selection for radios/chips.
- decideField in application_filler.js must consult the bank before returning "stop". Anything not matched still stops.
- Unit tests for each question form seen in logs/applications.log, plus negative tests proving no guessing (unknown skill => stop).
Done when: npm test green and the two logged questions resolve from the bank.
```

## P2. Naukri chatbot hardening
```
Use code-test-loop. Using logs/naukri-chatbot.html and logs/naukri-chatbot-question.html as fixtures, harden NaukriPlatform.answerChatbot:
- Handle radio, chip, checkbox (multi: stop), free text, numeric, and "Skip" options.
- After each answer wait for a new bot message; detect repeated validation errors and stop with a clear reason.
- Re-check "Applied" on the job page before recording a final status (avoid submission_unconfirmed then submitted double rows).
- Save screenshot + HTML per step under logs/evidence/<jobId>/.
- Fix the crash "Cannot read properties of null (reading 'querySelectorAll')" on /myapply/showAcp by guarding null roots in form_detector.capture and classifying non-form pages.
Use a --dry-run mode that fills chat answers but stops before sending the last answer.
Done when: new fixture-based tests pass, npm test green, a live --dry-run on 1 Naukri job reaches the last question without error.
```

## P3. Discovery quality
```
Use code-test-loop. Last run found 33 jobs but ~22 were not Java. Improve discovery:
- Naukri: use title-focused queries (exact phrase where supported), multiple pages (config maxPages), the experience filter 0-3, and drop results whose title lacks java/spring/backend before opening detail pages (saves time).
- Log a per-query funnel: found -> title-filtered -> detail-opened -> shortlisted, with reasons for each drop.
- Add tests with saved search-result fixtures.
- Show me the funnel for a live read-only discovery run.
Done when: >=70% of shortlisted candidates are genuinely Java/backend in the live run, npm test green.
```

## P4. config.json replaces prose parsing
```
Use code-test-loop. Create config.schema.json + config.json (roles, locations, platforms with mode auto|assisted|off, caps, thresholds, policy). Write a loader that validates and prints clear errors. Migrate every `Key: value` line from instructions.md into config.json, keep instructions.md as human notes only, and keep a compatibility reader that warns if the old keys are still present. Update README. Tests for validation and migration.
```

## P5. Policy engine and auto-submit rules
```
Use code-test-loop. Add policy/: given a prepared application (answers with sources, score, platform mode, daily counters) return auto_submit | needs_review | skip with reasons. Rules from docs/ARCHITECTURE.md. Wire it into playwright_runner so --approve-batch is replaced by config policy. Default policy is review_all. Add a daily cap and a per-company cap. Tests must prove: an answer not from the bank can never auto-submit; consent box unresolved => needs_review; cap reached => stop.
```

## P6. SQLite store + migration
```
Use code-test-loop. Add core/store (better-sqlite3): jobs, attempts, answers, events tables and the state machine in ARCHITECTURE.md. One-time `npm run migrate` imports applications.csv, data/job-history.json and data/jobs.json without losing rows (idempotent). Keep CSV export for compatibility. Update the dedupe and the existing tests. Back up the old files first.
```

## P7. Local dashboard and Review Inbox
```
Use code-test-loop. Add a local web UI (Express + simple HTML, no cloud) at http://localhost:4010: Queue, Applications, Review Inbox (each unknown question with an input, "save to answer bank" checkbox, and a Resume button), Answer Bank editor, Platform health (from npm run smoke). The runner must put unknown questions into the inbox and continue with the next job instead of blocking on the terminal. Tests with Playwright against the UI using seeded data. Bind to 127.0.0.1 only.
```

## P8. Direct ATS strategies
```
Use code-test-loop. Add strategies for Greenhouse, Lever and Ashby using saved form fixtures. Reuse the answer bank. Anything needing account creation or a password (Workday, Oracle HCM) must become status manual_required with the link and reason, shown in the dashboard. Never create accounts.
```

## P9. Scheduler and notifications
```
Use code-test-loop. Add `npm run daemon`: every N hours run discover -> match -> apply within caps, stop on CAPTCHA/login with a notification (email or Telegram, config-driven), and send a daily summary (applied, needs review, manual required, failures). Provide a Windows Task Scheduler setup script. Dry-run mode must exist and be the default until I flip config.autoSubmit.
```

## P10. LinkedIn and Indeed decision
```
Investigate (read-only) why LinkedIn redirects to /mynetwork/grow/ after the job URL. Keep LinkedIn and Indeed in assisted mode: discover, open, prefill, then stop for me to click Submit myself. Do not attempt to evade bot detection. Document the outcome in docs/PLATFORMS.md.
```
