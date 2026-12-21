# Target architecture (ApplyCove-style, local-first)

Goal: from your profile, continuously discover matching jobs, fill every application truthfully, auto-submit the safe ones, and put everything else in a review inbox. You approve *rules*, not every click.

```
                 +--------------------+
 profile.json -->|  Knowledge layer   |<-- Answer Bank (verified facts, Q->A)
 config.json     |  (single truth)    |<-- Review Inbox answers (learned once)
                 +---------+----------+
                           |
 Scheduler ---> Discovery -+-> Job Intelligence -> Policy engine -> Apply engine -> Tracker
 (cron/loop)    adapters      dedupe, filter,       decide:          per-ATS         SQLite
                naukri        score, explain        auto / review /  strategies      + evidence
                linkedin*                           skip                              |
                indeed*                                                               v
                                                                         Dashboard (local web UI)
                                                                         Notifications (email/Telegram)
```
`*` assisted-apply only (see ANALYSIS section 5).

## Modules

| Layer | Responsibility | Replaces |
|---|---|---|
| `core/config` | Validated `config.json` (roles, locations, caps, auto-submit policy). | regex over `instructions.md` |
| `core/knowledge` | Profile + **Answer Bank**: normalized question key -> answer, source (`profile` / `user`), confidence, last-confirmed date. Skill-years map (`java: 1`, `backend: 1`, ...). Only user-confirmed values are ever used. | `instructions.local.md`, ad-hoc inference |
| `core/store` | SQLite: jobs, attempts, answers, events. One row per job with a state machine. | csv + job-history.json + jobs.json |
| `discovery/` | Platform adapters returning normalized `Job`. Strict query building (title-only search, exact-phrase where supported, multi-page). | `job_search.js` |
| `intelligence/` | Dedupe, role/seniority/experience filters, score with reasons. Optional LLM pass for "is this really a Java backend role?" on borderline titles. | `job_matcher.js` x2 |
| `policy/` | Decides per job: `auto_submit`, `needs_review`, `skip`. Rules: all answers from bank, match score >= N, experience window ok, daily cap, per-company cap, no consent boxes unresolved. | the terminal `SUBMIT` prompt |
| `apply/strategies/` | `naukri_chatbot`, `linkedin_easy_apply` (assisted), `greenhouse`, `lever`, `ashby`, `generic_form`, `manual_only` (Workday, Oracle HCM, login-gated portals). Each strategy implements `detect()` and `run()`. | `application_engine` branches |
| `apply/evidence` | Screenshot + DOM snapshot + step log per attempt. | single overwritten html |
| `ui/` | Local dashboard: Queue, Review Inbox (unknown questions with an input box + "save to bank"), Answer Bank editor, Applications table, Platform health. | terminal prompts |
| `ops/health` | Read-only live smoke test of each platform's key selectors; alerts on drift. | nothing |
| `ops/scheduler` | Runs discover -> match -> apply with caps; exits on CAPTCHA/login and notifies. | manual commands |

## State machine (per job)

`discovered -> filtered_out | shortlisted -> queued -> opened -> form_filled -> (needs_review | ready) -> submitted | submission_unconfirmed -> confirmed`
Terminal side states: `duplicate`, `expired`, `already_applied`, `manual_required` (with reason + link), `blocked_security` (CAPTCHA/login), `error` (with evidence path).

## Policy (the ApplyCove-like part)

Auto-submit only when **all** hold: every required answer comes from the Answer Bank or profile; no consent/legal box left; score >= configured threshold; experience within window; daily cap not reached; platform is `auto` (not `assisted`). Anything else goes to the Review Inbox, never guessed. Default policy is `review_all` until you flip it in `config.json`.

## Hard safety invariants (tests must keep proving these)

1. Never invent salary, notice period, skill years, visa, education, location.
2. Never bypass CAPTCHA/OTP/MFA; never read or export cookies; never type passwords.
3. `submitted` only after a platform confirmation (or the job shows "Applied").
4. A queued job's page must match id/title/company before any click.
5. Tests never submit a real application; live runs use `--dry-run` unless explicitly told otherwise.

## Migration order (no big-bang rewrite)

1. Add Answer Bank + skill-years (biggest unblocker, small change).
2. Fix crashes + add evidence capture.
3. Improve discovery quality.
4. Review Inbox (dashboard) + policy engine.
5. SQLite store with one-time import of the csv/json files.
6. Extra ATS strategies, scheduler, notifications.
