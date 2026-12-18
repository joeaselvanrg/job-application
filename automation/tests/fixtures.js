/**
 * Offline pages for browser tests. Every request is answered from here or
 * aborted, so the tests never reach LinkedIn, Naukri, Indeed, or any
 * employer. Redirects are done in the page (location.replace) because a 3xx
 * fulfilment would make Chromium fetch the target from the real network.
 * Company names, job IDs, and URLs are invented.
 */

const PROFILE_EMAIL = require("../../profile.json").personal.email;
const NAV = `<nav><a href="https://www.linkedin.com/mynetwork/">Network</a> <a href="https://www.linkedin.com/messaging/">Messaging</a></nav>`;
const DESCRIPTION = "We are hiring a Java developer to build REST APIs and microservices with Spring Boot, Hibernate, MySQL, Docker and AWS. Experience: 1-2 years of professional experience in Java backend development. You will write unit tests with JUnit and Mockito, review code, and work in an agile team.";

function page(title, body, head = "") {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
}

function linkedinCard(id, title, company, location, extra = []) {
  return `<div role="button" componentkey="job-card-component-ref-${id}"><div componentkey="job-card-component-ref-${id}"><div>
    <p><span>${title} (Verified job)</span><span aria-hidden="true">${title}</span></p>
    <div><p>${company}</p></div><p>${location}</p>
    <button type="button" aria-label="Dismiss ${title} job"></button>
    ${extra.map((line) => `<p>${line}</p>`).join("")}
  </div></div></div>`;
}

function linkedinSearch() {
  return page("Java Developer | LinkedIn", `${NAV}<main>
    <p>3 results</p><p>Kochi (40 km)</p>
    <div componentkey="SearchResultsMainContent">
      ${linkedinCard("4100000001", "Java Developer", "Example Corp", "Kochi (On-site)", ["Posted 2 days ago", "Easy Apply"])}
      <p>We found more results related to your search that may not be exact matches, but could still be a great fit.</p>
      ${linkedinCard("4100000010", "Senior Golang Developer", "Other Labs", "Kochi", ["Posted 6 days ago"])}
      ${linkedinCard("4100000011", "Associate Software Engineer - Backend", "Sample Systems", "Kochi (Hybrid)", ["Posted 1 day ago"])}
    </div></main>`);
}

function linkedinJob({ title, company, location = "Kochi, Kerala, India", apply, script = "", extraTop = "" }) {
  return page(`${title} | ${company} | LinkedIn`, `${NAV}<main>
    <div><a href="https://www.linkedin.com/company/example/life/" aria-label="Company, ${company}.">${company}</a></div>
    <p>${title}</p>
    <p>${location} · 2 days ago · 30 people clicked apply</p>
    ${extraTop}
    <div>${apply}<button type="button">Save</button></div>
    <section><h2>About the job</h2><div>${DESCRIPTION}</div></section>
    <section><h2>More jobs</h2><a href="https://www.linkedin.com/jobs/search-results/?currentJobId=4100000099">Another Java Developer</a></section>
  </main><script>${script}</script>`);
}

function safetyLink(url) {
  return `<a href="https://www.linkedin.com/safety/go/?url=${encodeURIComponent(url)}&urlhash=abcd" aria-label="Apply on company website">Apply</a>`;
}

function easyApplyScript(resumes, confirm) {
  return `
  window.__clicks = [];
  const steps = [
    '<h3>Contact info</h3>' +
      '<label for="fn">First name</label><input id="fn" required value="Joea">' +
      '<label for="ln">Last name</label><input id="ln" required>' +
      '<label for="em">Email address</label><select id="em" required><option>Select an option</option><option>${PROFILE_EMAIL}</option></select>' +
      '<label for="ph">Mobile phone number</label><input id="ph" type="text" required>' +
      '<button type="button" data-next>Next</button>',
    '<h3>Resume</h3><fieldset><legend>Resume</legend>' +
      ${JSON.stringify(resumes)}.map((name, i) => '<div><input type="radio" name="resume" id="r' + i + '" value="' + i + '"><label for="r' + i + '">' + name + ' Last used on 12/10/2026</label></div>').join('') +
      '</fieldset><label for="up">Upload resume</label><input type="file" id="up"><button type="button" data-next>Next</button>',
    '<h3>Additional questions</h3><label for="q1">How did you hear about us?</label><input id="q1"><button type="button" data-next>Review</button>',
    '<h3>Review your application</h3><p>Review your application before you submit it.</p><button type="button" data-submit>Submit application</button>'
  ];
  let step = 0;
  function render(dialog) {
    dialog.querySelector('.body').innerHTML = steps[step];
  }
  document.querySelector('[data-easy]').addEventListener('click', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML = '<h2>Apply to Sample Systems</h2><button type="button" aria-label="Dismiss">x</button><div class="body"></div>';
    document.body.appendChild(dialog);
    render(dialog);
    dialog.addEventListener('click', (event) => {
      const target = event.target;
      if (target.hasAttribute('data-next')) {
        const missing = [...dialog.querySelectorAll('[required]')].filter((el) => !el.value || el.value === 'Select an option');
        if (step === 1 && !dialog.querySelector('input[name=resume]:checked')) missing.push('resume');
        if (missing.length) {
          if (!dialog.querySelector('[role=alert]')) dialog.querySelector('.body').insertAdjacentHTML('beforeend', '<p role="alert">Please enter a valid answer</p>');
          return;
        }
        window.__clicks.push('next:' + step);
        step += 1;
        render(dialog);
      }
      if (target.hasAttribute('data-submit')) {
        window.__submitted = true;
        ${confirm ? "dialog.querySelector('.body').innerHTML = '<h3>Your application was sent to Sample Systems</h3>';" : ""}
      }
    });
  });`;
}

const GREENHOUSE_FORM = (withNotice) => page("Job Application for Java Developer at Example Corp", `
  <div class="company-name">at Example Corp</div><h1>Java Developer</h1>
  <form id="application_form" method="post" action="/example/jobs/apply-submit">
    <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
    <label for="last_name">Last Name *</label><input id="last_name" name="last_name" required>
    <label for="email">Email *</label><input id="email" name="email" type="email" required>
    <label for="phone">Phone *</label><input id="phone" name="phone" type="tel" required>
    <label for="resume">Resume/CV *</label><input id="resume" name="resume" type="file" required>
    <label for="li">LinkedIn Profile</label><input id="li" name="linkedin">
    ${withNotice ? '<label for="np">What is your notice period? *</label><input id="np" name="notice" required>' : ""}
    <input type="submit" value="Submit Application">
  </form>
  <p>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</p>`);

const GREENHOUSE_JOB = (id) => page("Job Application for Java Developer at Example Corp", `
  <div class="company-name">at Example Corp</div><h1>Java Developer</h1><div class="location">Kochi, India</div>
  <div id="content"><p>${DESCRIPTION}</p></div>
  <a href="https://boards.greenhouse.io/example/jobs/${id}/apply">Apply for this job</a>
  <p>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</p>`);

function serve(rawUrl) {
  const url = new URL(rawUrl);
  const host = url.hostname;
  const route = `${host}${url.pathname.replace(/\/+$/, "")}`;
  if (host === "www.linkedin.com") {
    if (url.pathname.startsWith("/jobs/search-results")) return linkedinSearch();
    if (url.pathname.startsWith("/mynetwork/grow")) {
      return page("Grow | LinkedIn", `${NAV}<main><h1>Grow your network</h1><button type="button" onclick="window.__clicked=true">Connect</button><button type="button" onclick="window.__clicked=true">Easy Apply</button></main>`);
    }
    if (url.pathname.startsWith("/feed")) return page("Feed | LinkedIn", `${NAV}<main><h1>Feed</h1></main>`);
    const view = url.pathname.match(/^\/jobs\/view\/(\d+)/);
    if (view) {
      const id = view[1];
      if (id === "4100000001") return linkedinJob({ title: "Java Developer", company: "Example Corp", apply: safetyLink("https://boards.greenhouse.io/example/jobs/7001?gh_src=li") });
      if (id === "4100000002") return page("Loading", `<script>location.replace("https://www.linkedin.com/mynetwork/grow/")</script>`);
      if (id === "4100000003") return page("Loading", `<script>location.replace("https://www.linkedin.com/jobs/view/4100000099/")</script>`);
      if (id === "4100000099") return linkedinJob({ title: "Another Java Developer", company: "Other Labs", apply: safetyLink("https://boards.greenhouse.io/example/jobs/7009") });
      if (id === "4100000004") return linkedinJob({ title: "Java Developer", company: "Example Corp", apply: safetyLink("https://boards.greenhouse.io/example/jobs/7004") });
      if (id === "4100000005") return linkedinJob({ title: "Java Backend Engineer", company: "Example Corp", apply: safetyLink("https://careers.example.com/careers/search?q=java") });
      if (id === "4100000006") return page("Security Verification | LinkedIn", "<main><h1>Let's do a quick security check</h1></main>");
      if (id === "4100000007") return linkedinJob({ title: "Java Developer", company: "Example Corp", apply: "", extraTop: "<p>No longer accepting applications</p>" });
      if (id === "4400000001") return linkedinJob({ title: "Java Developer", company: "Sample Systems", apply: '<button type="button" data-easy aria-label="Easy Apply to Java Developer at Sample Systems">Easy Apply</button>', script: easyApplyScript(["joeaselvan_resume.pdf", "old_resume.pdf"], true) });
      if (id === "4400000002") return linkedinJob({ title: "Java Developer", company: "Sample Systems", apply: '<button type="button" data-easy aria-label="Easy Apply to Java Developer at Sample Systems">Easy Apply</button>', script: easyApplyScript(["joeaselvan_resume.pdf", "joeaselvan_resume.pdf"], true) });
      if (id === "4400000003") return linkedinJob({ title: "Java Developer", company: "Sample Systems", apply: '<button type="button" data-easy aria-label="Easy Apply to Java Developer at Sample Systems">Easy Apply</button>', script: easyApplyScript(["joeaselvan_resume.pdf"], false) });
    }
    return null;
  }
  if (host === "boards.greenhouse.io") {
    if (route === "boards.greenhouse.io/example/jobs/7001") return GREENHOUSE_JOB("7001");
    if (route === "boards.greenhouse.io/example/jobs/7001/apply") return GREENHOUSE_FORM(true);
    if (route === "boards.greenhouse.io/example/jobs/7004") return GREENHOUSE_JOB("7004");
    if (route === "boards.greenhouse.io/example/jobs/7004/apply") return GREENHOUSE_FORM(false);
    return null;
  }
  if (host === "careers.example.com" && url.pathname.startsWith("/careers/search")) {
    return page("Search Jobs | Example Corp", `<h1>Search jobs</h1><form role="search"><input name="q" aria-label="Search jobs"></form>
      <h3>Lead Java Engineer</h3><h3>Senior Python Developer</h3><h3>Data Analyst</h3>`);
  }
  if (host === "www.naukri.com") {
    const chatJob = url.pathname.match(/^\/job-listings-java-developer-chat-systems-kochi-1-to-3-years-(181225900004|181225900005)$/);
    if (chatJob) {
      const questions = chatJob[1] === "181225900004"
        ? [{ text: "Where are you located?" }, { text: "What is your notice period?", options: ["Immediate", "15 days", "30 days"] }]
        : [{ text: "How many years of experience do you have in Backend Development?" }];
      return page("Java Developer - Chat Systems - Kochi", `<header><h1 class="styles_jd-header-title__x1">Java Developer</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Chat Systems</a></div>
        <div class="styles_jhc__exp__z1"><span>1-3 Yrs</span></div><div class="styles_jhc__location__w1"><a>Kochi</a></div></header>
        <button id="apply-button" type="button">Apply</button><span id="already-applied" style="display:none">Applied</span>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>
        <div class="chatbot_Drawer chatbot_right" style="display:none"><div class="chatbot_DrawerContentWrapper">
          <ul class="list" id="chatList"></ul>
          <div class="footerWrapper" id="chatFooter"></div>
          <div id="sendMsg_x" class="send disabled"><div class="sendMsg">Save</div></div>
        </div></div>
        <script>
          const questions = ${JSON.stringify(questions)};
          let step = 0;
          window.__chatAnswers = [];
          window.__chatSubmitted = false;
          const list = document.getElementById('chatList');
          const footer = document.getElementById('chatFooter');
          const send = document.getElementById('sendMsg_x');
          const bot = (text, loader) => { const li = document.createElement('li'); li.className = 'botItem chatbot_ListItem' + (loader ? ' loader' : ''); li.innerHTML = '<div class="botMsg msg"><div><span>' + text + '</span></div></div>'; list.appendChild(li); return li; };
          const ask = () => {
            const loader = bot('...', true);
            setTimeout(() => {
              loader.remove();
              const q = questions[step];
              bot(q.text);
              send.className = 'send disabled';
              footer.innerHTML = q.options
                ? q.options.map((o, i) => '<div class="ssrc__radio-btn-container"><input type="radio" name="opt" id="opt' + i + '" value="' + o + '"><label for="opt' + i + '">' + o + '</label></div>').join('')
                : '<div class="textArea" contenteditable="true"></div>';
              footer.querySelectorAll('input').forEach((input) => input.addEventListener('change', () => { send.className = 'send'; }));
              const box = footer.querySelector('.textArea');
              if (box) box.addEventListener('input', () => { send.className = box.textContent.trim() ? 'send' : 'send disabled'; });
            }, 300);
          };
          document.getElementById('apply-button').addEventListener('click', () => {
            document.querySelector('.chatbot_Drawer').style.display = 'block';
            bot('Hi, kindly answer all the recruiter questions to apply.');
            ask();
          });
          send.addEventListener('click', () => {
            if (send.className.includes('disabled')) return;
            const checked = footer.querySelector('input:checked');
            const box = footer.querySelector('.textArea');
            const answer = checked ? checked.value : box.textContent.trim();
            window.__chatAnswers.push(answer);
            const li = document.createElement('li'); li.className = 'userItem chatbot_ListItem'; li.textContent = answer; list.appendChild(li);
            footer.innerHTML = '';
            step += 1;
            if (step < questions.length) return ask();
            document.querySelector('.chatbot_Drawer').style.display = 'none';
            document.getElementById('apply-button').style.display = 'none';
            document.getElementById('already-applied').style.display = 'inline';
            window.__chatSubmitted = true;
          });
        </script>`);
    }
    if (url.pathname.startsWith("/java-developer-jobs-in-kochi")) {
      return page("Java Developer Jobs In Kochi - Naukri.com", `<div class="srp-jobtuple-wrapper" data-job-id="181225900003">
        <a class="title" href="https://www.naukri.com/job-listings-java-developer-sample-systems-kochi-1-to-3-years-181225900003">Java Developer</a>
        <a class="comp-name">Sample Systems</a><span class="expwdth">1-3 Yrs</span><span class="locWdth">Kochi</span>
        <span class="job-desc">Java, Spring Boot, REST</span><span class="job-post-day">2 Days Ago</span></div>`);
    }
    if (url.pathname.startsWith("/job-listings-java-developer-sample-systems-kochi-1-to-3-years-181225900003")) {
      return page("Java Developer - Sample Systems - Kochi", `<header><h1 class="styles_jd-header-title__x1">Java Developer</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Sample Systems</a></div>
        <div class="styles_jhc__exp__z1"><span>1-3 Yrs</span></div><div class="styles_jhc__location__w1"><a>Kochi</a></div></header>
        <button id="apply-button" type="button" onclick="window.__naukriApplied=true">Apply</button>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>`);
    }
    return null;
  }
  if (host === "in.indeed.com") {
    if (url.pathname === "/jobs" && url.searchParams.get("l") === "Chennai") {
      return page("Just a moment...", `<h1>Additional Verification Required</h1><p>Your Ray ID for this request is 0000000000000000</p><a href="/">Return home</a>`);
    }
    if (url.pathname === "/jobs") {
      return page("Java Developer Jobs in Kochi - Indeed", `<ul><li><div class="job_seen_beacon">
        <h2><a class="jcs-JobTitle" data-jk="abcdef0123456789" href="/rc/clk?jk=abcdef0123456789"><span title="Java Developer">Java Developer</span></a></h2>
        <span data-testid="company-name">Example Corp</span><div data-testid="text-location">Kochi, Kerala</div>
        <span>Easily apply</span></div></li></ul>`);
    }
    if (url.pathname === "/viewjob" && url.searchParams.get("jk") === "abcdef0123456789") {
      return page("Java Developer - Kochi, Kerala - Indeed.com", `<h1 data-testid="jobsearch-JobInfoHeader-title">Java Developer - job post</h1>
        <div data-testid="inlineHeader-companyName"><a>Example Corp</a></div><div data-testid="inlineHeader-companyLocation">Kochi, Kerala</div>
        <button id="indeedApplyButton" type="button">Apply now</button><div id="jobDescriptionText">${DESCRIPTION}</div>`);
    }
    return null;
  }
  return null;
}

async function installRoutes(context) {
  const requests = [];
  const unmatched = [];
  context.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));
  await context.route("**/*", async (route) => {
    const request = route.request();
    let body = null;
    try {
      body = request.method() === "GET" ? serve(request.url()) : null;
    } catch (error) {
      body = null;
    }
    if (body == null) {
      unmatched.push(`${request.method()} ${request.url()}`);
      await route.abort();
      return;
    }
    await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
  });
  return { requests, unmatched };
}

module.exports = { serve, installRoutes };
