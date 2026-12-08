import { createHash } from "node:crypto";
import type {
  MatchEvidence,
  ProfileConfig,
  RawJob,
  WorkArrangement,
} from "./types.js";
import { hardExclusion } from "./scoring.js";
import { assessLocation } from './locations.js';
import { phrase, jobSpecificText } from './text.js';

const trackingParams = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "source",
  "ref",
]);

export function canonicalizeUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()])
    if (trackingParams.has(key.toLowerCase())) url.searchParams.delete(key);
  url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  url.searchParams.sort();
  return url.toString();
}

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function includesNormalizedTerm(value: string, term: string): boolean {
  const normalizedTerm = normalizeText(term);
  if (!normalizedTerm) return false;
  return normalizedTerm.length <= 3
    ? value.split(" ").includes(normalizedTerm)
    : value.includes(normalizedTerm);
}

export function detectWorkArrangement(
  job: Pick<RawJob, "title" | "location" | "description">,
): WorkArrangement {
  const value = normalizeText(
    `${job.title} ${job.location} ${job.description ?? ""}`,
  );
  if (/\bhybrid\b|\bhybride\b/.test(value)) return "hybrid";
  if (/\bremote\b|\bthuiswerk/.test(value)) return "remote";
  if (/\bon site\b|\bonsite\b|\bop locatie\b/.test(value)) return "onsite";
  return "unknown";
}

export function matchJob(job: RawJob, profile: ProfileConfig): MatchEvidence | null {
  if (hardExclusion(job, profile)) return null;
  return roleEvidence(job, profile, assessLocation(job, profile));
}

function roleEvidence(job: RawJob, profile: ProfileConfig, location: ReturnType<typeof assessLocation>): MatchEvidence | null {
  if (location.state !== "netherlands") return null;
  const title = normalizeText(job.title);
  const description = normalizeText(jobSpecificText(job.description ?? ""));
  const jobText = normalizeText(`${jobSpecificText(job.summary ?? "")} ${description}`);
  const allText = `${title} ${jobText}`;
  const structured = normalizeText((job.structuredRoleTerms ?? []).join(" "));
  const infer = plausibleTitle(job, profile);
  const fieldsInspected = [
    "title",
    ...(job.summary ? ["summary"] : []),
    ...(job.description ? ["description"] : []),
    ...(job.structuredRoleTerms?.length ? ["structured metadata"] : []),
  ];
  const matches: Array<{ evidence: MatchEvidence; quality: number; technicalCount: number }> = [];
  const families = new Set([...Object.keys(profile.roleFamilies), ...Object.keys(profile.descriptionRoleTerms ?? {}), ...Object.keys(profile.structuredRoleTerms ?? {})]);
  for (const roleFamily of families) {
    const technical = profile.technicalEvidenceTerms?.[roleFamily] ?? [];
    const technicalTerms = technical.filter(term => includesNormalizedTerm(allText, term));
    const required = (profile.evidenceRequiredTitleTerms?.[roleFamily] ?? []).map(normalizeText);
    const exact = (profile.roleFamilies[roleFamily] ?? [])
      .filter(term => phrase(title, term) && !required.includes(normalizeText(term)))
      .sort((a, b) => b.length - a.length)[0];
    const common = { roleFamily, locationTerm: location.evidence[0] ?? "Netherlands", technicalTerms, fieldsInspected };
    if (exact && (roleFamily !== "research" || !technical.length || technicalTerms.length)) {
      matches.push({ evidence: { ...common, roleTerm: exact, matchedFrom: "title", confidence: "high" }, quality: 3, technicalCount: technicalTerms.length });
    }
    if (!infer || technicalTerms.length < (profile.minimumDescriptionTechnicalEvidence ?? 1)) continue;

    const descriptionTerms = profile.descriptionRoleTerms?.[roleFamily] ?? [];
    const corroborated = descriptionTerms.find(term => phrase(description, term) && technical.some(signal =>
      phrase(description, signal) && !phrase(term, signal) && !phrase(signal, term)
    ));
    const structuredTerm = profile.structuredRoleTerms?.[roleFamily]?.find(term => includesNormalizedTerm(structured, term));
    const roleTerm = corroborated ?? descriptionTerms.find(term => includesNormalizedTerm(jobText, term)) ?? structuredTerm;
    if (!roleTerm) continue;
    const fromStructured = Boolean(structuredTerm && (corroborated || roleTerm === structuredTerm));
    matches.push({
      evidence: { ...common, roleTerm: fromStructured ? structuredTerm! : roleTerm,
        matchedFrom: fromStructured ? "structured" : "description",
        confidence: corroborated || fromStructured ? "medium" : "low",
        ...(corroborated ? { confirmedFit: true } : {}) },
      quality: corroborated ? 2 : 1,
      technicalCount: technicalTerms.length,
    });
  }
  matches.sort((a, b) => b.quality - a.quality || b.technicalCount - a.technicalCount || b.evidence.roleTerm.length - a.evidence.roleTerm.length);
  return matches[0]?.evidence ?? null;
}

export function isPlausibleRecallCandidate(
  job: RawJob,
  profile: ProfileConfig,
): boolean {
  if (hardExclusion(job, profile)) return false;
  return plausibleTitle(job, profile);
}

export function plausibleTitle(job: RawJob, profile: ProfileConfig): boolean {
  const value = normalizeText(`${job.title} ${(job.structuredRoleTerms ?? []).join(' ')}`);
  if (/\b(sales|account executive|marketing|recruiter|customer success|legal counsel)\b/.test(value)) return false;
  const signals = [
    ...(profile.broadCandidateTitleTerms ?? ['analyst','analist','researcher','onderzoeker','scientist','engineer','ontwikkelaar','specialist','consultant']),
    ...Object.values(profile.roleFamilies).flat(),
    ...Object.values(profile.descriptionRoleTerms ?? {}).flat(),
    ...Object.values(profile.structuredRoleTerms ?? {}).flat(),
  ];
  return signals.some((term) => includesNormalizedTerm(value, term));
}

export interface JobDecision {
  matchState: 'strong' | 'possible' | 'excluded'; retain: boolean;
  reasons: string[]; location: ReturnType<typeof assessLocation>;
  evidence: MatchEvidence | null; roleFamily: string; fieldsInspected: string[];
}
export function evaluateJob(job: RawJob, profile: ProfileConfig): JobDecision {
  const location = assessLocation(job, profile), exclusion = hardExclusion(job, profile);
  const evidence = exclusion ? null : roleEvidence(job, profile, location);
  const titleFamily = Object.entries(profile.roleFamilies).find(([,terms])=>terms.some(t=>phrase(job.title,t)))?.[0];
  const roleFamily = evidence?.roleFamily ?? titleFamily ?? 'unclassified';
  const fieldsInspected = ['title','location',...(job.countryCode?['countryCode']:[]),...(job.summary?['summary']:[]),...(job.description?['description']:[]),...(job.structuredRoleTerms?.length?['structured metadata']:[])];
  if(exclusion || location.state==='foreign') return {matchState:'excluded',retain:false,reasons:[exclusion ? exclusion.startsWith('Excluded title')?'excluded_title':exclusion.startsWith('Excluded seniority')?'excluded_seniority':'deal_breaker':'foreign_location'], location,evidence,roleFamily,fieldsInspected};
  const plausible = Boolean(evidence || titleFamily || plausibleTitle(job,profile));
  const reasons = [...(location.state==='unknown'?['unknown_location']:[]),...(!evidence?[roleFamily==='unclassified'?'unmatched_role':'insufficient_evidence']:[])];
  const strong = Boolean(evidence && location.state==='netherlands' && evidence.confidence==='high');
  if(evidence && !strong && location.state==='netherlands')reasons.push('inferred_role');
  return {matchState:strong?'strong':plausible?'possible':'excluded',retain:plausible,reasons:plausible?reasons:['unmatched_role'],location,evidence,roleFamily,fieldsInspected};
}

export function fingerprint(job: RawJob): string {
  const key = [
    normalizeText(job.company),
    normalizeText(job.title),
    normalizeText(job.location),
  ].join("|");
  return createHash("sha256").update(key).digest("hex").slice(0, 24);
}

export function stableJobId(provider: string, job: RawJob): string {
  const precise = job.externalId
    ? `${provider}:${normalizeText(job.company)}:${job.externalId}`
    : canonicalizeUrl(job.url);
  return createHash("sha256").update(precise).digest("hex").slice(0, 24);
}

export function canonicalApplicationUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(canonicalizeUrl(value));
    if (url.protocol === "https:" || url.protocol === "http:") {
      if (url.pathname !== "/" || url.search) return url.href;
    }
  } catch { /* A missing or malformed application link supplies no identity. */ }
}

export function deduplicate(jobs: RawJob[]): {
  jobs: RawJob[];
  duplicateCount: number;
} {
  const seenUrl = new Set<string>(),
    seenExternal = new Set<string>(),
    seenApplication = new Map<string, Set<string>>();
  const result: RawJob[] = [];
  for (const job of jobs) {
    let url: string;
    try {
      url = canonicalizeUrl(job.url);
    } catch {
      continue;
    }
    const host = new URL(url).hostname;
    const external = job.externalId ? stableJobId(host, job) : "";
    const application = canonicalApplicationUrl(job.applyUrl);
    const priorApplication = application ? seenApplication.get(application) : undefined;
    if (
      seenUrl.has(url) ||
      (external && seenExternal.has(external)) ||
      (priorApplication !== undefined && (!external || !priorApplication.has(host)))
    )
      continue;
    seenUrl.add(url);
    if (external) seenExternal.add(external);
    if (application && external) {
      const hosts = priorApplication ?? new Set<string>();
      hosts.add(host);
      seenApplication.set(application, hosts);
    } else if (application) seenApplication.set(application, new Set());
    result.push(job);
  }
  return { jobs: result, duplicateCount: jobs.length - result.length };
}
