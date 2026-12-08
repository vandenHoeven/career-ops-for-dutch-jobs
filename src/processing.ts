import { canonicalApplicationUrl, canonicalizeUrl, detectWorkArrangement, evaluateJob, fingerprint, stableJobId } from './core.js';
import { profileFingerprint, SCORING_VERSION, scoreJob } from './scoring.js';
import { Store } from './database.js';
import type { DiscoveryCandidate, JobPosting, ProfileConfig, ProviderId, RawJob } from './types.js';
import { plainText } from './posting-parser.js';
import { classifyLocationAccess } from './locations.js';

export interface ProcessingOptions {
  store: Store; profile: ProfileConfig; sourceId: string; provider: ProviderId;
  scanId?: string; discoveryRunId?: string; candidateId?: string; boardUrl?: string;
  existingId?: string; enrichmentStatus?: string; enrichmentError?: string;
  firstSeenAt?:string;
  publicationWindowEnd?: string;
  candidate?: DiscoveryCandidate; employerId?: string;
}
function optionalText(value:unknown):string|undefined {
  return typeof value==='string'?value:undefined;
}
function runtimeDate(value:unknown):string|undefined {
  if(typeof value==='string')return value.trim()||undefined;
  return value instanceof Date&&!Number.isNaN(value.valueOf())?value.toISOString():undefined;
}
/** Provider payloads are untrusted at runtime even when their adapters are typed. */
export function normalizeRawJob(job:RawJob):RawJob {
  const value=job as unknown as Record<string,unknown>,arrangement=value.workArrangement;
  return {
    ...job,
    company:optionalText(value.company)??'',
    title:optionalText(value.title)??'',
    location:optionalText(value.location)??'',
    url:optionalText(value.url)??'',
    countryCode:optionalText(value.countryCode),
    externalId:optionalText(value.externalId),
    description:optionalText(value.description),
    applyUrl:optionalText(value.applyUrl),
    postedAt:runtimeDate(value.postedAt),
    firstObservedAt:runtimeDate(value.firstObservedAt),
    summary:optionalText(value.summary),
    validThrough:runtimeDate(value.validThrough),
    workArrangement:arrangement==='onsite'||arrangement==='hybrid'||arrangement==='remote'||arrangement==='unknown'?arrangement:undefined,
    structuredRoleTerms:Array.isArray(value.structuredRoleTerms)?value.structuredRoleTerms.filter((term):term is string=>typeof term==='string'):undefined,
    raw:value.raw??{},
  };
}
/** All ingestion and reevaluation paths use this decision, persistence and scoring boundary. */
export function processJob(job: RawJob, options: ProcessingOptions) {
  job=normalizeRawJob(job);
  if(job.description)job={...job,description:plainText(job.description)};
  const { store, profile } = options, print = fingerprint(job), url = canonicalizeUrl(job.url);
  const priorColumns = 'id,record_kind,description,summary,enrichment_status';
  const stableId = stableJobId(options.provider,job);
  const resolvedId = options.existingId ?? store.jobIdFor(stableId,url,canonicalApplicationUrl(job.applyUrl),options.provider,job.externalId);
  const prior = store.db.prepare(`SELECT ${priorColumns} FROM jobs WHERE id=?`).get(resolvedId) as
        { id: string; record_kind: string; description?: string; summary?: string; enrichment_status?: string } | undefined;
  let enrichmentStatus = options.enrichmentStatus ?? 'not-needed';
  if (prior?.record_kind === 'posting') {
    if ((job.description?.length ?? 0) < 160 && (prior.description?.length ?? 0) > (job.description?.length ?? 0)) {
      job.description = prior.description;
      if (enrichmentStatus === 'pending' && (job.description?.length ?? 0) >= 160) {
        enrichmentStatus = prior.enrichment_status === 'complete' ? 'complete' : 'not-needed';
      }
    }
    if (!job.summary) job.summary = prior.summary ?? undefined;
  }
  if(job.countryCode||job.structuredRoleTerms)job={...job,raw:{...(job.raw as any),...(job.countryCode?{_diegoCountryCode:job.countryCode}:{}),...(job.structuredRoleTerms?{_diegoStructuredRoleTerms:job.structuredRoleTerms}:{})}};
  const decision=evaluateJob(job,profile);
  const now=new Date().toISOString(), posting: JobPosting={...job,id:resolvedId,provider:options.provider,sourceId:options.sourceId,canonicalUrl:url,workArrangement:job.workArrangement??detectWorkArrangement(job),roleFamily:decision.roleFamily,matchEvidence:decision.evidence,matchState:decision.matchState,firstSeenAt:options.firstSeenAt??now,lastSeenAt:now,status:'active'};
  // Lightweight audit rows share job identities so excluded/all views remain inspectable.
  const snapshot=decision.retain?job:{company:job.company,title:job.title,location:job.location,countryCode:job.countryCode,url:job.url,externalId:job.externalId,summary:job.summary?.slice(0,2000),structuredRoleTerms:job.structuredRoleTerms,raw:{countryCode:job.countryCode??(job.raw as any)?._diegoCountryCode??(job.raw as any)?.countryCode,country:(job.raw as any)?.country,jobLocation:(job.raw as any)?.jobLocation,jobLocationType:(job.raw as any)?.jobLocationType,applicantLocationRequirements:(job.raw as any)?.applicantLocationRequirements,_diegoStructuredRoleTerms:job.structuredRoleTerms??(job.raw as any)?._diegoStructuredRoleTerms}};
  const full=decision.retain||prior?.record_kind==='posting';
  let id=options.existingId??prior?.id, write:'new'|'refreshed'|undefined;
  if(options.scanId && !options.existingId) {
    write=store.upsertJob(full?posting:{...posting,...snapshot,description:undefined},print,options.scanId,{discoveryRunId:options.discoveryRunId,candidateId:options.candidateId,boardUrl:options.boardUrl});
    id=resolvedId;
    for(const sourceId of options.candidate?.contributingSources??[])if(sourceId!==options.sourceId)store.db.prepare('INSERT OR IGNORE INTO source_observations(job_id,scan_id,source_id,provider,observed_url,observed_at,board_url) VALUES(?,?,?,?,?,?,?)').run(id,options.scanId,sourceId,options.provider,job.url,now,options.boardUrl??null);
  }
  if(id) {
    store.db.prepare('UPDATE jobs SET location=?,role_family=?,match_evidence_json=?,raw_json=?,record_kind=? WHERE id=?').run(job.location,decision.roleFamily,JSON.stringify(decision.evidence),JSON.stringify(full?job.raw??{}:snapshot.raw),full?'posting':'observation',id);
    const quality=scoreJob({...posting,matchEvidence:posting.matchEvidence??undefined},profile);
    if(decision.matchState==='excluded') {
      quality.score=0; quality.breakdown.hardExcluded=true; quality.breakdown.exclusionReason??=decision.reasons.includes('foreign_location')?'Outside the Netherlands':'Role is outside the current search profile'; quality.breakdown.overallScore=0; quality.breakdown.ruleScore=0;quality.breakdown.components=[];quality.breakdown.formula='Excluded by eligibility rules → not ranked';
    }
    const ai=store.db.prepare('SELECT ai_score FROM jobs WHERE id=?').get(id)?.ai_score,overall=decision.matchState==='excluded'?0:ai==null?quality.score:Math.round(quality.score*.7+Number(ai)*.3);
    quality.breakdown.overallScore=overall;if(ai!=null)quality.breakdown.aiScore=Number(ai);
    const locationAccess=classifyLocationAccess({location:posting.location,workArrangement:posting.workArrangement,raw:posting.raw},profile);
    store.updateJobQuality(id,{description:full?job.description:undefined,enrichmentStatus,enrichmentError:options.enrichmentError,ruleScore:quality.score,overallScore:overall,breakdown:quality.breakdown,scoringVersion:SCORING_VERSION,profileFingerprint:profileFingerprint(profile),seniority:quality.seniority,workArrangement:posting.workArrangement,locationAccess});
    store.updateMatch(id,decision.matchState,decision.reasons);
  }
  // Unrelated/excluded records keep identity and compact evidence, not whole page bodies.
  store.recordDecision({jobId:id,url,sourceId:options.sourceId,runId:options.scanId,profileFingerprint:profileFingerprint(profile),decision,job:snapshot});
  const updatedAt = (job.raw as any)?.updated_at;
  const publicationDateNeeded = Boolean(options.publicationWindowEnd && options.provider==="greenhouse" && !job.postedAt &&
    (!updatedAt || Date.parse(updatedAt)>=Date.parse(options.publicationWindowEnd)-7*86_400_000));
  if(options.candidate && decision.retain && (publicationDateNeeded || !job.description || job.description.length<160) && options.enrichmentStatus!=='complete') {
    const candidate = publicationDateNeeded ? {...options.candidate,publicationDateNeeded:true} : options.candidate;
    store.queueEnrichment(stableJobId(publicationDateNeeded?'publication-date':'enrichment',job),job,candidate,options.employerId,options.discoveryRunId??options.scanId??'reevaluation');
  }
  return {decision,id,write,job};
}
