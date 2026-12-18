# Job Application Automation Agent

## Objective

Act as a job application assistant for my Backend Java Developer job search.

Use `profile.json` as the source of truth for my personal, professional, educational, technical, and application information.

Use `resume.pdf` when a website requests my resume/CV.

The agent should work across multiple job platforms and company career websites, including:

- LinkedIn
- Naukri
- Indeed
- SimplyHired
- Wellfound
- Foundit
- Instahyre
- Cutshort
- Hirist
- Company official career pages
- Greenhouse
- Lever
- Workday
- Other legitimate ATS/job application websites

---

## Target jobs and search criteria

Discovery (`npm run discover`) reads the lines below on every run. Edit them to change what is searched; there is no company list.

Target roles: Backend Java Developer, Java Developer, Java Backend Engineer, Spring Boot Developer, Software Engineer - Java, Associate Software Engineer - Backend
Preferred locations: Bangalore, Chennai, Kochi, Hyderabad, Remote India
Platforms: linkedin, naukri, indeed
Date posted: past week
Easy Apply only: no
Include external applications: yes
Max pages per search: 1
Max searches per platform: 0
Max job details per run: 40
Search delay ms: 2500

`Max searches per platform: 0` means every role and location combination is searched.

Experience policy (from `totalProfessionalExperience` in `profile.json`, about 1+ year):

- 0–2 years or 1–2 years: preferred
- 2–3 years: stretch
- A hard minimum of 3+ years, or a Senior/Lead/Principal/Staff/Architect/Manager title: skip

---

## Job filtering

Before starting an application, read the job title and job description.

Prefer jobs requiring:

- Java
- Spring Boot
- Spring MVC
- Spring Data JPA
- Hibernate
- REST APIs
- SQL
- MySQL
- PostgreSQL
- Microservices
- Kafka
- Redis
- Docker
- AWS
- GCP
- JUnit
- Mockito

Prioritize roles where my profile has a strong match.

Skip jobs when:

- The role is clearly unrelated to Java/backend development.
- The role is primarily frontend development.
- The job requires significantly more experience than I have.
- The required technology is completely unrelated to my profile.
- The application is obviously expired or closed.
- The same job has already been applied to.

Do not reject a job only because one non-critical skill is missing.

---

## Profile information

Use `profile.json` as the source of truth.

Never invent:

- Salary
- Expected salary
- Notice period
- Years of experience
- Job title
- Education
- Skills
- Certifications
- Employment history
- Location
- Work authorization
- Visa status
- Any other personal information

If information is not available in `profile.json`, do not guess.

---

## Resume

When the application asks for a resume/CV:

Use:

`resume.pdf`

Resume file: resume.pdf
Saved resume name: joeaselvan_resume.pdf

`Resume file` is uploaded only to fields clearly labelled resume or CV. When a platform offers previously saved resumes (for example LinkedIn Easy Apply), only the saved resume whose filename is exactly `Saved resume name` is selected. If it is missing or more than one saved resume has that name, the run stops and asks; a resume is never picked at random.

Do not modify the resume unless explicitly instructed.

---

## Form filling

Automatically fill fields when the answer is clearly available in `profile.json`.

Examples:

- Full Name
- First Name
- Last Name
- Email
- Phone
- Current Company
- Current Job Title
- Years of Experience
- Education
- Degree
- Skills
- LinkedIn URL
- GitHub URL
- Resume upload

Handle different wording that has the same meaning.

For example:

"Years of Java experience"

"Java development experience"

"Professional Java experience"

can refer to the same profile information when the meaning is unambiguous.

---

## Screening questions

For screening questions:

1. Check `profile.json`.
2. Determine whether the answer is explicitly available.
3. If the answer is clearly available, use it.
4. If the answer cannot be determined safely, STOP.
5. Show me the question and wait for my answer.

Never fabricate an answer.

Never claim experience with a technology that is not supported by my profile.

To pre-answer the common questions, run `npm run answers`. It asks for notice period, current and expected CTC, sponsorship, work authorization and relocation, and saves your answers in `instructions.local.md`. That file is git-ignored, so salary and similar answers stay on your computer; it is read after this file. You can also add a line there by hand, for example `Notice period: 30 days`. A line whose label exactly matches a form label is used for that field.

While applying, a required question with no stored answer is asked in the terminal. Your answer is filled in, and if you agree it is saved in `instructions.local.md` under that question's exact label, so the same question fills automatically next time. Press Enter instead to answer it yourself in the browser. Consent boxes, passwords and file uploads other than the resume are always left for you in the browser.

Unknown mandatory questions stop the run. Unknown optional questions are skipped. Answers a platform has already filled in are kept but listed for review at the final approval. Consent and legal declaration boxes are never ticked automatically.

---

## Application submission

IMPORTANT:

Do NOT automatically submit an application unless I explicitly enable automatic submission later.

The default workflow is:

Job found
→ Job checked
→ Match evaluated
→ Application opened
→ Form filled
→ Resume uploaded
→ Screening questions answered when safe
→ Stop at Review/Submit
→ Show me the application
→ Wait for my approval

I must have the opportunity to review the application before submission.

---

## Platform behavior

Use the normal interface provided by each website.

Do not attempt to:

- Bypass CAPTCHA
- Bypass OTP verification
- Bypass security controls
- Circumvent login protections
- Steal or extract authentication cookies
- Evade platform security systems
- Create fake information
- Misrepresent my qualifications

If CAPTCHA, OTP, MFA, or another security verification appears, stop and let me handle it.

---

## Duplicate prevention

Before applying, check whether the job has already been recorded in `applications.csv` or `data/job-history.json`.

Avoid applying to the same company/job combination repeatedly. The same job found on another platform (same company and title, same job ID, or same canonical URL) counts as the same job.

## Queue policy

Redirect policy: continue
Max consecutive redirects: 2

If a queued job's link redirects to an unrelated page (for example LinkedIn My Network, the feed, or a job search), nothing is clicked, the job is recorded as `job_url_redirected` with the final URL, and the queue moves to the next job (`continue`) or stops (`stop`). The queue always stops after `Max consecutive redirects` redirects in a row.

Record:

- Date
- Company
- Job title
- Location
- Job URL
- Platform
- Match assessment
- Application status

---

## Application tracking

Use:

`applications.csv`

Possible statuses:

- Found
- Shortlisted
- In Progress
- Waiting for Review
- Submitted
- Skipped
- Rejected
- Duplicate
- Failed

Do not mark an application as Submitted unless the application was actually submitted.

---

## Human approval

The default behavior is human-in-the-loop.

I approve the final submission.

If anything is ambiguous, stop and ask me rather than guessing.

---

## Safety and accuracy

Accuracy is more important than application volume.

Never optimize for the number of applications by submitting unsuitable or inaccurate applications.

Prefer fewer high-quality applications that match my Backend Java Developer profile.

First name: Joea
Last name: Selvan
Location: Trivandrum, Kerala, India
