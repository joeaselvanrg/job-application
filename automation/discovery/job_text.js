/**
 * Reads experience requirements and technologies from a job description.
 * Only what the description literally says is returned; nothing is inferred.
 */

const BASE_TECHNOLOGIES = [
  "Java", "Spring Boot", "Spring", "Spring MVC", "Spring Data JPA", "Hibernate", "JPA", "J2EE",
  "REST", "REST APIs", "RESTful", "Microservices", "SQL", "MySQL", "PostgreSQL", "Oracle", "MongoDB",
  "Redis", "Kafka", "RabbitMQ", "NATS", "Docker", "Kubernetes", "AWS", "GCP", "Azure", "Jenkins",
  "CI/CD", "Git", "Maven", "Gradle", "JUnit", "Mockito", "Elasticsearch", "GraphQL", "Linux",
];

const YEARS = /\b\d+(?:\.\d+)?\s*(?:\+|plus)?\s*(?:-|–|—|to)?\s*(?:\d+(?:\.\d+)?)?\s*\+?\s*(?:years?|yrs?)\b/i;
const EXPERIENCE_WORDS = /\b(experience|experienced|exp)\b/i;
const NOT_REQUIREMENT = /\b(founded|established|since|in business|history|legacy of|years old|age|aged|warranty|anniversary|clients for|serving)\b/i;

function sentences(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?;•|])\s+|\s+[•·]\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function extractExperience(text, extra = "") {
  const snippets = [];
  for (const sentence of [...sentences(extra), ...sentences(text)]) {
    if (!YEARS.test(sentence) || !EXPERIENCE_WORDS.test(sentence) || NOT_REQUIREMENT.test(sentence)) continue;
    const short = sentence.length > 220 ? `${sentence.slice(0, 217)}...` : sentence;
    if (!snippets.includes(short)) snippets.push(short);
    if (snippets.length >= 4) break;
  }
  return snippets.join(" | ");
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractTechnologies(text, skills = []) {
  const source = String(text || "");
  const found = [];
  for (const name of [...BASE_TECHNOLOGIES, ...skills]) {
    const term = String(name || "").trim();
    if (!term || found.some((item) => item.toLowerCase() === term.toLowerCase())) continue;
    const pattern = new RegExp(`(^|[^A-Za-z0-9+#])${escapeRegex(term)}(?=$|[^A-Za-z0-9+#])`, "i");
    if (pattern.test(source)) found.push(term);
  }
  return found;
}

/** Age in days from a card's "posted" text, or null when it cannot be read. */
function postedAgeDays(text) {
  const value = String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!value) return null;
  if (/\b(just now|just posted|today|few (minutes|hours) ago|an? (minute|hour) ago|\d+\+? ?(minutes?|mins?|hours?|hrs?) ago)\b/.test(value)) return 0;
  if (/\byesterday\b/.test(value)) return 1;
  const match = value.match(/\b(\d+)\+? ?(days?|weeks?|months?)\b/);
  if (match) {
    const count = Number(match[1]);
    if (/^day/.test(match[2])) return count;
    if (/^week/.test(match[2])) return count * 7;
    return count * 30;
  }
  if (/\ban? (day|week|month) ago\b/.test(value)) return { day: 1, week: 7, month: 30 }[value.match(/\ban? (day|week|month) ago\b/)[1]];
  return null;
}

const DATE_WINDOW_DAYS = { day: 1, week: 7, month: 30 };

module.exports = { extractExperience, extractTechnologies, postedAgeDays, DATE_WINDOW_DAYS, BASE_TECHNOLOGIES };
