# Job matcher

`job_matcher.js` is the scoring engine. It gives each job a score from 0 to 100. In the multi-platform flow, `npm run match` calls it from `automation/job_matcher.js` on the jobs that `npm run discover` wrote to `data/discovered-jobs.json`. It can still be run alone with `node job_matcher.js` on a `jobs.json` file. It reads:

- `profile.json` for years of experience and for the fact that this profile is a Java, Spring Boot, REST, SQL, and microservices backend profile
- `instructions.md` for the `Preferred locations:` line
- `applications.csv` and `data/job-history.json` for jobs that already have an outcome
- the discovered jobs to score

The matcher sets `eligibility`, `experienceMatch`, `matchScore`, and `reason` on every job. It does not apply to jobs, and it does not change any platform profile.

Candidate years come from `professional.totalProfessionalExperience` in `profile.json`. The current value, `1+ year`, is read as 1 year.

A job that matches an `applications.csv` row or a history entry is not queued again. The match uses the platform job ID, the canonical URL, or the company plus title, so the same role found on two platforms counts once. Jobs that were seen only as search cards, without their job page being opened, are held as "awaiting details" and are not scored as eligible.

## Seniority gate

A title containing Senior, Sr, Lead, Principal, Staff, Architect, Manager, Head, Director or VP is rejected even when the posting states no years, because these titles are above a 1+ year profile. A stated 3+ year requirement is still the first reason given.

## Score

| Category | Points |
| --- | ---: |
| Job title relevance | 20 |
| Experience requirement | 20 |
| Java, Spring Boot, and backend skills | 25 |
| Database, API, and microservices skills | 15 |
| Location and work mode | 10 |
| Other relevant skills | 10 |

The `reason` field records the eligibility decision and the points for each category.

Experience is a hard filter. A strong technology match cannot make a 3-year-or-higher requirement look like a good application.

## Experience filter

The filter reads `experienceRequirement` and uses the highest stated minimum. `1+ years` is a minimum of 1. `3+ years` and `10+ years` have no maximum. If a posting states both `2–3 years required` and `1.5–3 years`, the filter uses 2 years.

| Requirement | Result |
| --- | --- |
| No explicit number | Eligible. The rest of the score is unchanged. |
| 0–2, 0–3, 1–2, or 1–3 years, and any other minimum below 2 | Eligible. `experienceMatch` is true. |
| 2–3 or 2–5 years, and any other minimum of at least 2 and below 3, including 2–8 | Stretch. `experienceMatch` is false. |
| 3+, 4+, 5+, 6+, 7+, 8+, or 10+ years, and any other minimum of 3 or more | Reject. `experienceMatch` is false. |

There is no technology exception for a minimum of 3 years or more.

After the 100-point rubric:

| Eligibility | Final score |
| --- | --- |
| Eligible | The rubric score stays as calculated. 90–100 is excellent, 75–89 is strong, and 60–74 is reasonable. |
| Stretch | The rubric score is capped at 74. 50–74 is a possible stretch, not an excellent match. |
| Reject | The rubric score is halved and then capped at 49. Do not recommend the job. |

## 1. Job title — 20

The matcher looks only at `jobTitle`.

| Points | Rule |
| ---: | --- |
| 20 | The title contains Java, and also backend, Spring, developer, or engineer. |
| 16 | The title contains Java and none of those role words. |
| 14 | The title is a backend developer or backend engineer role and does not say Java. |
| 8 | The title is a general software engineer or developer role. |
| 4 | The title contains developer or engineer and none of the words above. |
| 0 | The title is not a software development role. |

Seniority words such as Senior or Lead do not change the title score. They are handled by the seniority gate above.

## 2. Experience points — 20

These points are only the experience slice of the rubric. The hard filter above decides whether the job can be recommended.

For this slice, the lowest stated minimum and the highest stated maximum are used. `1+ years` does not erase a maximum stated elsewhere. If the only statement is `N+ years`, there is no maximum.

| Points | Rule |
| ---: | --- |
| 20 | 1 year of experience falls inside the stated range. |
| 16 | The minimum is up to 0.5 years above 1 year. |
| 12 | The minimum is more than 0.5 and up to 1 year above 1 year. |
| 6 | The minimum is more than 1 and up to 2 years above 1 year. |
| 3 | The minimum is more than 2 and less than 5 years above 1 year. |
| 0 | The minimum is 5 or more years above 1 year. |
| 16 | No number is stated, and the title says Engineer I, Associate, Junior, entry level, or fresher. |
| 12 | No number is stated, and the title is not one of those early-career titles. |

## 3. Java, Spring Boot, and backend — 25

The matcher searches the title, experience text, location, and `technologies` together. `Springboot` is treated as Spring Boot. Short names match as whole words, so JavaScript does not count as Java and GitLab does not count as Git.

| Points | Rule |
| ---: | --- |
| 10 | Java is named, and either the title says Java or Java is not listed as one peer among Python, Golang, Node, C#, .NET, Kotlin, Scala, Rust, or Swift. |
| 6 | Java is only one of those peer languages, and the title does not say Java. |
| 8 | Spring Boot is named. |
| 6 | Spring is named and Spring Boot is not. This is not added on top of the Spring Boot points. |
| 3 | Hibernate or JPA is named. |
| 4 | Backend, back-end, or server-side work is named. |

The category is capped at 25. A skill that is not named scores 0. This category is specifically about the Java backend stack, so silence is not given partial credit.

## 4. Database, API, and microservices — 15

This category has three parts, 5 points each.

| Part | Full points when the posting names | Neutral points when it does not |
| --- | --- | ---: |
| API | REST, RESTful, API, or APIs | 3 |
| Database | SQL, MySQL, Postgres, PostgreSQL, Oracle, MSSQL, database, databases, relational, NoSQL, MongoDB, or Elasticsearch | 3 |
| Microservices | microservices | 3 |

The profile already has REST APIs, SQL, and microservices, so a named part scores 5 and an unstated part scores 3. A named part would score 0 only if the profile did not cover it.

## 5. Location and work mode — 10

Default preferred cities are Bengaluru, Bangalore, Chennai, Kochi, Cochin, and Hyderabad. On-site, hybrid, and remote all score the same when the city is preferred. Work mode is read from the `location` text.

| Points | Rule |
| ---: | --- |
| 10 | A preferred city appears in the location. |
| 10 | The location says remote and India, and it does not name another country. |
| 8 | The location says remote and does not name a country. |
| 6 | The location is in India and not in a preferred city. |
| 3 | The location is somewhere else, or it was not stated. |

To replace the default cities, add one line to `instructions.md`:

```text
Preferred locations: Bengaluru, Chennai, Kochi, Hyderabad, Remote India
```

`Remote` or `Remote India` keeps the remote-in-India rule. Bengaluru also matches Bangalore, and Kochi also matches Cochin.

## 6. Other relevant skills — 10

These groups are the extra tools on the profile. Each group scores once.

| Group | Words that count | Points |
| --- | --- | ---: |
| Testing | JUnit, Mockito, unit test, unit testing, integration test, integration testing | 2 |
| Git | Git | 2 |
| Maven | Maven | 2 |
| Docker | Docker | 2 |
| CI/CD | CI/CD, Jenkins, GitLab | 2 |
| Cloud | AWS, GCP, Google Cloud | 2 |
| Agile | Agile, Scrum | 2 |
| Redis | Redis | 2 |
| NATS | NATS | 2 |
| Messaging, when NATS is not named | Kafka, RabbitMQ | 1 |
| Azure, when AWS or GCP is not named | Azure | 1 |

If none of these words appear, the score is 5. The posting did not ask for extra tools. If any of them appear, the score is `4 + overlaps`, capped at 10.

## jobs.json

Each job uses these fields:

- `company`
- `jobTitle`
- `location`
- `platform`
- `url`
- `experienceRequirement`
- `technologies`
- `easyApply`
- `eligibility` — `eligible`, `stretch`, or `reject`
- `experienceMatch` — true only when the requirement is eligible or unstated
- `matchScore`
- `reason`
- `status`

`status` stays `inspected` until `applications.csv` records something else. `matchScore` and `reason` are produced by the script.

Discovered jobs also carry `jobId`, `canonicalUrl`, `applicationType` (Easy Apply or external) and `detailStatus`. Technologies and experience text are limited to what the opened job page showed.
