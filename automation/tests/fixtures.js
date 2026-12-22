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


const WORKDAY_BASE = "acme.wd5.myworkdayjobs.com/en-US/careers";
const WORKDAY_JOB = page("Java Developer - Acme Careers", `<header><h1>Java Developer</h1></header>
  <div id="content"><p>${DESCRIPTION}</p></div><div id="slot"></div>
  <script>
    setTimeout(() => {
      document.getElementById('slot').innerHTML = '<a data-automation-id="adventureButton" href="#" role="button">Apply</a>';
      document.querySelector('[data-automation-id="adventureButton"]').addEventListener('click', (event) => {
        event.preventDefault();
        document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true"><h2>Start Your Application</h2>' +
          '<button type="button" id="auto">Autofill with Resume</button>' +
          '<button type="button" id="manual">Apply Manually</button>' +
          '<button type="button" id="last">Use My Last Application</button></div>');
        document.getElementById('manual').addEventListener('click', () => { window.__manual = true; location.href = '/en-US/careers/job/Kochi/Java-Developer_R1/apply/signin'; });
        document.getElementById('auto').addEventListener('click', () => { window.__autofill = true; });
        document.getElementById('last').addEventListener('click', () => { window.__last = true; });
      });
    }, 2200);
  </script>`);
const WORKDAY_SIGNIN = page("Sign In - Acme Careers", `<h1>Sign In</h1><p>Create Account or sign in to continue your application.</p>
  <label for="e">Email Address</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password">
  <button type="button" id="signin" onclick="document.body.innerHTML = document.getElementById('tpl').innerHTML">Sign In</button>
  <template id="tpl"><h1>My Information</h1><form id="application_form" method="post" action="/submit">
    <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
    <label for="last_name">Last Name *</label><input id="last_name" name="last_name" required>
    <label for="email">Email *</label><input id="email" name="email" type="email" required>
    <label for="phone">Phone *</label><input id="phone" name="phone" type="tel" required>
    <label for="resume">Resume/CV *</label><input id="resume" name="resume" type="file" required>
    <input type="submit" value="Submit Application"></form></template>`);

const WINSPIRE = {
  listing: (links) => page("Careers - Winspire Tech", `<h1>Careers</h1><h2>Open positions</h2>${links}`),
  job: (title) => page(`${title} - Winspire Tech`, `<h1>${title}</h1><div class="company-name">Winspire Tech</div><div id="content"><p>${DESCRIPTION}</p></div>
    <a href="/careers/java-developer-junior/apply">Apply Now</a>`),
  form: () => page("Apply - Java Developer - Junior - Winspire Tech", `<h1>Java Developer - Junior</h1><form id="application_form" method="post" action="/submit">
    <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
    <label for="last_name">Last Name *</label><input id="last_name" name="last_name" required>
    <label for="email">Email *</label><input id="email" name="email" type="email" required>
    <label for="phone">Phone *</label><input id="phone" name="phone" type="tel" required>
    <label for="resume">Resume/CV *</label><input id="resume" name="resume" type="file" required>
    <input type="submit" value="Submit Application"></form>`),
};

const INFOR_ID = "d080f4ee-68b9-4f1a-a1dc-93bc04d7ca62";
const INFOR_TITLE = "Software Engineer, Associate ( Support , Troubleshooting )";
const yn = (name, q) => `<div class="q"><p>${q}</p><div><label><input type="radio" name="${name}" value="Yes" required> Yes</label> <label><input type="radio" name="${name}" value="No" required> No</label></div></div>`;
const INFOR_JOB = page(`${INFOR_TITLE} | Infor`, `<h1>${INFOR_TITLE}</h1><div class="location">Hyderabad, India</div><div id="content"><p>${DESCRIPTION}</p></div>
  <a href="/en/postings/${INFOR_ID}/apply">Apply</a>`);
const INFOR_FORM = page(`Apply - ${INFOR_TITLE} | Infor`, `<h1>${INFOR_TITLE}</h1><form id="application_form" method="post" action="/submit">
  <h2>1.Personal Details</h2><p>We'll need these details in order to be able to contact you.</p>
  <label for="fn">First Name</label><input id="fn" name="fn" required>
  <label for="ln">Last Name</label><input id="ln" name="ln" required>
  <label for="em">Email Address</label><input id="em" name="em" type="email" required>
  <label for="ph">Phone</label><input id="ph" name="ph" type="tel" required>
  <label for="co">Country</label><select id="co" name="co" required><option>Select</option><option selected>India</option><option>British Indian Ocean Territory</option><option>Italy</option></select>
  <label for="fa">Find Address</label><input id="fa" name="fa" placeholder="Start typing an address">
  <label for="a1">Address Line 1</label><input id="a1" name="a1" required>
  <label for="a2">Address Line 2</label><input id="a2" name="a2">
  <label for="tw">Town</label><input id="tw" name="tw" required>
  <label for="pc">Postcode</label><input id="pc" name="pc" required>
  <h2>2. Profile</h2><label for="cv">Résumé / CV</label><p>Accepted file formats are .pdf and .docx</p>
  <input id="cv" name="cv" type="file" required style="display:none"><button type="button" onclick="document.getElementById('cv').click()">Attach Résumé / CV</button>
  <h2>3.Questions</h2>
  ${yn("q1", "Are you at least 18 years old?")}
  ${yn("q2", "Are you legally authorised to work in the country in which the role you are applying for is based?")}
  ${yn("q3", "Do you have relatives who are currently employed by Infor or a Koch affiliated company (ex. Georgia-Pacific, INVISTA, Flint Hills Resources, Molex, Guardian Industries, SRG Global, etc.) or who have pending offers?")}
  ${yn("q4", "Have you at any time signed a non-compete, non-solicitation, confidential information or similar agreement with any previous employer?")}
  ${yn("q5", "Have you previously worked for Infor or an Infor affiliated company (ex. Koch, Georgia-Pacific, INVISTA, Flint Hills Resources, Molex, Guardian Industries, SRG Global, etc.)?")}
  <h2>4. Submit Application</h2><p>You can <a href="https://www.infor.com/en-gb/about/privacy">view our privacy notice</a> for more information.</p>
  <label><input type="checkbox" name="consent" required> (Required) Allow us to process your personal information. *</label>
  <a href="#">Save application for later</a><input type="submit" value="Submit Application"></form>`);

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
  if (host === "acme.wd5.myworkdayjobs.com") {
    if (route === `${WORKDAY_BASE}/job/Kochi/Java-Developer_R1`) return WORKDAY_JOB;
    if (route === `${WORKDAY_BASE}/job/Kochi/Java-Developer_R1/apply/signin`) return WORKDAY_SIGNIN;
    if (route === `${WORKDAY_BASE}/job/Kochi/No-Button_R2`) return page("Java Developer - Acme Careers", `<h1>Java Developer</h1><p>${DESCRIPTION}</p>`);
    return null;
  }
  if (host === "late.example.com") {
    if (url.pathname === "/start/job") return page("Software Engineer - Barclays-like", `<h1>Java Developer</h1><div class="company-name">Acme</div><div id="content"><p>${DESCRIPTION}</p></div><a href="/start/apply">Apply</a>`);
    if (url.pathname === "/start/apply") {
      return page("Start Your Application", `<h2>Start Your Application</h2><p>Autofill with Resume or Apply Manually</p>
        <button type="button" onclick="window.__mode='autofill'">Autofill with Resume</button>
        <button type="button" id="manual">Apply Manually</button>
        <button type="button" onclick="window.__mode='last'">Use My Last Application</button>
        <script>document.getElementById('manual').addEventListener('click', () => { window.__mode = 'manual'; document.body.innerHTML = '<h1>Java Developer</h1><form id="application_form" onsubmit="return false">' +
          '<label for="fn">First name *</label><input id="fn" required><label for="ln">Last name *</label><input id="ln" required>' +
          '<label for="em">Email *</label><input id="em" type="email" required><label for="ph">Phone *</label><input id="ph" type="tel" required>' +
          '<label for="cv">Resume/CV *</label><input id="cv" type="file" required><input type="submit" value="Submit Application"></form>'; });</script>`);
    }
    // Ripplehire-style single page: Apply changes the hash, and the form is drawn about 2.5 seconds later.
    return page("Careers at Late", `<h1>Java Developer</h1><div class="company-name">Acme</div><div id="content"><p>${DESCRIPTION}</p></div>
      <button type="button" id="ap">Apply</button>
      <script>document.getElementById('ap').addEventListener('click', () => { location.hash = '#apply/job/1'; setTimeout(() => {
        document.body.innerHTML = '<h1>You are applying for Java Developer</h1><form id="application_form" onsubmit="return false">' +
          '<label for="fn">First name *</label><input id="fn" required><label for="ln">Last name *</label><input id="ln" required>' +
          '<label for="em">Email ID *</label><input id="em" type="email" required><label for="ph">Contact number *</label><input id="ph" type="tel" required>' +
          '<label for="cv">Resume/CV *</label><input id="cv" type="file" required><input type="submit" value="Submit Application"></form>';
      }, 2500); });</script>`);
  }
  if (host === "careers.infor.com") {
    if (route === `careers.infor.com/en/postings/${INFOR_ID}`) return INFOR_JOB;
    if (route === `careers.infor.com/en/postings/${INFOR_ID}/apply`) return INFOR_FORM;
    if (route === `careers.infor.com/en/postings/${INFOR_ID}/applications/thanks`) return page("Infor", "<h1>All done</h1>");
    return null;
  }
  if (host === "winspire.example.com") {
    if (route === "winspire.example.com/careers" && url.searchParams.get("v") === "amb") return WINSPIRE.listing(`<div><a href="/careers/java-developer-junior"><h3>Java Developer - Junior</h3></a></div><div><a href="/careers/java-developer-junior-2"><h3>Java Developer - Junior</h3></a></div>`);
    if (route === "winspire.example.com/careers") return WINSPIRE.listing(`<div><a href="/careers/java-developer-junior"><h3>Java Developer - Junior</h3></a></div><div><a href="/careers/python-developer"><h3>Senior Python Developer</h3></a></div><div><a href="/careers/data-analyst"><h3>Data Analyst</h3></a></div>`);
    if (route === "winspire.example.com/careers-ambiguous") return WINSPIRE.listing(`<div><a href="/careers/java-developer-junior"><h3>Java Developer - Junior</h3></a></div><div><a href="/careers/java-developer-junior-2"><h3>Java Developer - Junior</h3></a></div>`);
    if (route === "winspire.example.com/careers/java-developer-junior") return WINSPIRE.job("Java Developer - Junior");
    if (route === "winspire.example.com/careers/java-developer-junior/apply") return WINSPIRE.form();
    return null;
  }
  if (host === "careers.example.com" && url.pathname.startsWith("/careers/search")) {
    return page("Search Jobs | Example Corp", `<h1>Search jobs</h1><form role="search"><input name="q" aria-label="Search jobs"></form>
      <h3>Lead Java Engineer</h3><h3>Senior Python Developer</h3><h3>Data Analyst</h3>`);
  }
  if (host === "www.naukri.com") {
    const chatJob = url.pathname.match(/^\/job-listings-java-developer-chat-systems-kochi-1-to-3-years-(181225900004|181225900005|181225900006|181225900007)$/);
    if (chatJob) {
      const questions = ["181225900004", "181225900007"].includes(chatJob[1])
        ? [{ text: "Where are you located?" }, { text: "What is your notice period?", options: ["Immediate", "15 days", "30 days"] }]
        : chatJob[1] === "181225900006"
          ? [{ text: "Would you be open to committing to a one-year employment bond with the company?", options: ["Yes", "No"], outside: true }]
          : [{ text: "How many years of experience do you have in Backend Development?" }];
      return page("Java Developer - Chat Systems - Kochi", `<header><h1 class="styles_jd-header-title__x1">Java Developer</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Chat Systems</a></div>
        <div class="styles_jhc__exp__z1"><span>1-3 Yrs</span></div><div class="styles_jhc__location__w1"><a>Kochi</a></div></header>
        <button id="apply-button" type="button">Apply</button><span id="already-applied" style="display:none">Applied</span>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>
        <div class="chatbot_Drawer chatbot_right" style="display:none"><div class="chatbot_DrawerContentWrapper">
          <ul class="list" id="chatList"></ul>
          <div class="singleselect-radiobutton" id="outsideOpts"></div><div class="footerWrapper" id="chatFooter"></div>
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
              const holder = q.outside ? document.getElementById('outsideOpts') : footer;
              holder.innerHTML = q.options
                ? q.options.map((o, i) => '<div class="ssrc__radio-btn-container"><input type="radio" name="opt" id="opt' + i + '" value="' + o + '"><label for="opt' + i + '">' + o + '</label></div>').join('')
                : '<div class="textArea" contenteditable="true"></div>';
              holder.querySelectorAll('input').forEach((input) => input.addEventListener('change', () => { send.className = 'send'; }));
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
            const checked = document.querySelector('#outsideOpts input:checked, #chatFooter input:checked');
            const box = footer.querySelector('.textArea');
            const answer = checked ? checked.value : box.textContent.trim();
            window.__chatAnswers.push(answer);
            const li = document.createElement('li'); li.className = 'userItem chatbot_ListItem'; li.textContent = answer; list.appendChild(li);
            footer.innerHTML = '';
            document.getElementById('outsideOpts').innerHTML = '';
            step += 1;
            if (step < questions.length) return ask();
            document.querySelector('.chatbot_Drawer').style.display = 'none';
            if (${chatJob[1] === "181225900007"}) return location.assign('/myapply/saveApply?applytype=single&multiApplyResp=' + encodeURIComponent('{"181225900007":200}'));
            document.getElementById('apply-button').style.display = 'none';
            document.getElementById('already-applied').style.display = 'inline';
            window.__chatSubmitted = true;
          });
        </script>`);
    }
    const companySite = url.pathname.match(/^\/job-listings-java-developer-acme-kochi-1-to-3-years-(181225900010|181225900011|181225900012|181225900013)$/);
    if (companySite) {
      const target = companySite[1] === "181225900010" ? "Java-Developer_R1" : "No-Button_R2";
      const companyHref = companySite[1] === "181225900013" ? "https://late.example.com/start/job" : companySite[1] === "181225900012" ? "https://late.example.com/candidate/#detail/job/1" : `https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Kochi/${target}`;
      return page("Java Developer - Acme - Kochi", `<header><h1 class="styles_jd-header-title__x1">Java Developer</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Acme</a></div>
        <div class="styles_jhc__exp__z1"><span>1-3 Yrs</span></div><div class="styles_jhc__location__w1"><a>Kochi</a></div></header>
        <a id="company-site-button" target="_blank" href="${companyHref}">Apply on company site</a>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>`);
    }
    const winspire = url.pathname.match(/^\/job-listings-java-developer-junior-winspire-tech-bengaluru-0-to-5-years-(151226500922|151226500923)$/);
    if (winspire) {
      const target = winspire[1] === "151226500922" ? "careers/" : "careers/?v=amb";
      return page("Java Developer - Junior - Winspire Tech - Bengaluru", `<header><h1 class="styles_jd-header-title__x1">Java Developer - Junior</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Winspire Tech</a></div>
        <div class="styles_jhc__exp__z1"><span>0-5 Yrs</span></div><div class="styles_jhc__location__w1"><a>Bengaluru</a></div></header>
        <a id="company-site-button" target="_blank" href="https://winspire.example.com/${target}">Apply on company site</a>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>`);
    }
    if (url.pathname === "/myapply/saveApply") return page("Naukri", "<main><h1>Jobs you may like</h1></main>");
    const redirecting = url.pathname.match(/^\/job-listings-java-developer-redirect-systems-kochi-1-to-3-years-(181225900020|181225900021)$/);
    if (redirecting) {
      const response = encodeURIComponent(JSON.stringify({ [redirecting[1]]: redirecting[1] === "181225900020" ? 200 : 403 }));
      return page("Java Developer - Redirect Systems - Kochi", `<header><h1 class="styles_jd-header-title__x1">Java Developer</h1>
        <div class="styles_jd-header-comp-name__y1"><a href="#">Redirect Systems</a></div>
        <div class="styles_jhc__exp__z1"><span>1-3 Yrs</span></div><div class="styles_jhc__location__w1"><a>Kochi</a></div></header>
        <button id="apply-button" type="button" onclick="location.assign('/myapply/saveApply?applytype=single&multiApplyResp=${response}')">Apply</button>
        <section class="styles_job-desc-container"><div class="styles_JDC__dang-inner-html__q1">${DESCRIPTION}</div></section>`);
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
