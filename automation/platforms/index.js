const { LinkedInPlatform } = require("./linkedin");
const { NaukriPlatform } = require("./naukri");
const { IndeedPlatform } = require("./indeed");
const { CompanyCareersPlatform } = require("./company_careers");
const { platformFromUrl } = require("../lib/job_identity");

const ADAPTERS = {
  linkedin: LinkedInPlatform,
  naukri: NaukriPlatform,
  indeed: IndeedPlatform,
  company_careers: CompanyCareersPlatform,
};

const DISCOVERY_PLATFORMS = ["linkedin", "naukri", "indeed"];

function createPlatform(name, options = {}) {
  const Adapter = ADAPTERS[name];
  if (!Adapter) throw new Error(`No adapter for platform "${name}". Available: ${Object.keys(ADAPTERS).join(", ")}.`);
  return new Adapter(options);
}

function platformForJob(job) {
  return job.platform && ADAPTERS[job.platform] ? job.platform : platformFromUrl(job.url || job.jobUrl) || "company_careers";
}

module.exports = { ADAPTERS, DISCOVERY_PLATFORMS, createPlatform, platformForJob };
