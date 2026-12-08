import { normalizeText } from "./core.js";
import type { ApplicationStage } from "./types.js";

export interface ApplicationMatchJob {
  id: string;
  company: string;
  title: string;
}

export interface ApplicationMatch extends ApplicationMatchJob {
  stage: ApplicationStage;
  employerMatch: "employer" | "group";
  sameTitle: boolean;
}

// https://www.capgemini.com/about-us/who-we-are/our-brands/sogeti/
const companyGroups = new Map(
  ["capgemini", "capgemini group", "capgemini netherlands", "capgemini nederland",
    "sogeti", "sogeti netherlands", "sogeti nederland"].map(name => [name, "capgemini"]),
);
const placeholders = new Set(["careers", "career", "jobs", "unknown", "confidential", "n a"]);
const legalSuffixes = ["bv", "b v", "nv", "n v", "se", "ltd", "limited", "inc", "llc", "gmbh"];
const legalSuffixPattern = new RegExp(` (?:${legalSuffixes.join("|")})$`);

function companyKey(company: string): string {
  return normalizeText(company).replace(legalSuffixPattern, "");
}

export function applicationEmployerNames(jobs: ApplicationMatchJob[], applications: ApplicationMatchJob[]): string[] {
  const keys = new Set([...companyGroups.keys(), ...jobs.map(job => companyKey(job.company)),
    ...applications.map(application => companyKey(application.company))]);
  return [...keys].filter(key => key && !placeholders.has(key)).flatMap(key =>
    [key, ...legalSuffixes.map(suffix => `${key} ${suffix}`)],
  );
}

export function matchApplications(
  jobs: ApplicationMatchJob[],
  applications: Array<ApplicationMatchJob & { stage: ApplicationStage }>,
  aliases: Array<{ name: string; employer_id: string }>,
): Map<string, ApplicationMatch[]> {
  const identities = new Map<string, string | null>();
  const groups = new Map<string, string | null>();
  for (const { name, employer_id } of aliases) {
    const key = companyKey(name);
    // Ambiguous aliases can still match by literal name, but cannot connect different employers.
    identities.set(key, !identities.has(key) || identities.get(key) === employer_id ? employer_id : null);
    const group = companyGroups.get(key);
    if (group) groups.set(employer_id, !groups.has(employer_id) || groups.get(employer_id) === group ? group : null);
  }

  const employerKeys = (company: string) => {
    const key = companyKey(company);
    if (!key || placeholders.has(key)) return [];
    const identity = identities.get(key);
    const group = companyGroups.get(key) ?? (identity ? groups.get(identity) : undefined);
    return [`name:${key}`, ...(identity ? [`employer:${identity}`] : []), ...(group ? [`group:${group}`] : [])];
  };
  const index = new Map<string, typeof applications>();
  const applicationTitles = new Map<string, string>();
  for (const application of applications) {
    applicationTitles.set(application.id, normalizeText(application.title));
    for (const key of employerKeys(application.company)) {
      if (!index.has(key)) index.set(key, []);
      index.get(key)!.push(application);
    }
  }

  const results = new Map<string, ApplicationMatch[]>();
  for (const job of jobs) {
    const title = normalizeText(job.title);
    const matches = new Map<string, ApplicationMatch>();
    for (const key of employerKeys(job.company)) {
      for (const application of index.get(key) ?? []) {
        if (job.id === application.id || matches.has(application.id)) continue;
        matches.set(application.id, {
          ...application,
          employerMatch: key.startsWith("group:") ? "group" : "employer",
          sameTitle: Boolean(title && title === applicationTitles.get(application.id)),
        });
      }
    }
    if (matches.size) {
      results.set(job.id, [...matches.values()].sort((a, b) =>
        Number(b.sameTitle) - Number(a.sameTitle) ||
        Number(b.employerMatch === "employer") - Number(a.employerMatch === "employer") ||
        a.company.localeCompare(b.company) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
      ));
    }
  }
  return results;
}
