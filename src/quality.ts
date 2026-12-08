import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {setImmediate as yieldToEventLoop} from 'node:timers/promises';
import {Store} from './database.js';
import {dataDir,loadProfile} from './config.js';
import {createHttpContext} from './http.js';
import {enrichJob,withEnrichmentSource} from './enrichment.js';
import {processJob} from './processing.js';
import {profileFingerprint, SCORING_VERSION} from './scoring.js';
import { evaluateJob } from "./core.js";
import {createEnrichmentLimiter} from './enrichment-limiter.js';
import type {RawJob,FetchContext,ProfileConfig,ProviderId} from './types.js';
function raw(row:any):RawJob{const payload=JSON.parse(row.raw_json??'{}');return {countryCode:payload._diegoCountryCode??payload.countryCode,structuredRoleTerms:payload._diegoStructuredRoleTerms,workArrangement:row.work_arrangement,externalId:row.external_id??undefined,company:row.company,title:row.title,location:row.location,description:row.description??undefined,summary:row.summary??undefined,url:row.canonical_url,applyUrl:row.apply_url??undefined,postedAt:row.posted_at??undefined,firstObservedAt:row.provider_first_observed_at??undefined,raw:payload};}
function allRows(store:Store):any[]{const rows:any[]=[],statement=store.db.prepare("SELECT * FROM jobs WHERE id>? ORDER BY id LIMIT 500");let after="";for(;;){const batch=statement.all(after) as any[];rows.push(...batch);if(batch.length<500)return rows;after=batch.at(-1).id;}}
function* rescoreBatches(store: Store, profile: ProfileConfig, options: {jobId?: string; outdatedOnly?: boolean; atomic?: boolean}) {
  const write = <T>(callback: () => T) => options.atomic ? callback() : store.transaction(callback);
  const boardFor = store.db.prepare('SELECT board_url FROM source_observations WHERE job_id=? AND board_url IS NOT NULL ORDER BY observed_at DESC LIMIT 1');
  const rescoreRow = (row: any) => {
    const board = boardFor.get(row.id);
    processJob(raw(row), { store, profile, sourceId: row.source_id, provider: row.provider, existingId: row.id,
      enrichmentStatus: row.enrichment_status, enrichmentError: row.enrichment_error,
      candidate: { sourceId: row.source_id, company: row.company, provider: row.provider, boardUrl: board?.board_url as string | undefined } });
  };
  if (options.jobId) {
    const row = store.db.prepare('SELECT * FROM jobs WHERE id=?').get(options.jobId);
    if (row) { write(() => rescoreRow(row)); yield 1; }
  } else {
    const batchSize = 250;
    const outdated = options.outdatedOnly ? 'AND (scoring_version IS NOT ? OR profile_fingerprint IS NOT ?)' : '';
    const version = options.outdatedOnly ? [SCORING_VERSION, profileFingerprint(profile)] : [];
    const select = store.db.prepare(`SELECT * FROM jobs WHERE id>? ${outdated} ORDER BY id LIMIT ?`);
    let after = '';
    for (;;) {
      const rows = write(() => {
        const batch = select.all(after, ...version, batchSize);
        for (const row of batch) rescoreRow(row);
        return batch;
      });
      yield rows.length;
      if (rows.length < batchSize) break;
      after = String(rows.at(-1)!.id);
    }
  }
  if(!options.jobId && !options.outdatedOnly){
   const run='reevaluate-'+randomUUID();store.startRun(run,'reevaluation');
   try{
    const snapshots=store.db.prepare('SELECT d.* FROM job_decisions d WHERE d.id=(SELECT max(x.id) FROM job_decisions x WHERE x.canonical_url=d.canonical_url) AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.canonical_url=d.canonical_url)').all() as any[];
    const seen=new Set<string>();
    for(const row of snapshots){const job=JSON.parse(row.job_json);processJob(job,{store,profile,sourceId:row.source_id,provider:'browser',scanId:run,firstSeenAt:row.observed_at});seen.add(job.url);}
    const observations=store.db.prepare('SELECT v.*,e.canonical_name FROM vacancy_observations v JOIN employers e ON e.id=v.employer_id WHERE NOT EXISTS(SELECT 1 FROM jobs j WHERE j.canonical_url=v.url)').all() as any[];
    for(const row of observations)if(!seen.has(row.url)){
     processJob({company:row.canonical_name,title:row.title,location:row.location,url:row.url,externalId:row.external_id??undefined,raw:{}},{store,profile,sourceId:row.source_id,provider:'browser',scanId:run,firstSeenAt:row.observed_at,candidate:{sourceId:row.source_id,company:row.canonical_name,provider:'browser',jobs:[]},employerId:row.employer_id});seen.add(row.url);
    }
    store.finishRun(run,'completed');
   }catch(error){store.finishRun(run,'partial');throw error;}
  }
}

export async function rescoreJobs(options:{store?:Store;jobId?:string;outdatedOnly?:boolean}={}):Promise<{updated:number}>{
 const store=options.store??new Store(),owned=!options.store;
 try{
  const profile = await loadProfile(store.db);
  let updated = 0;
  for (const count of rescoreBatches(store, profile, options)) {
    updated += count;
    if (count === 250 && !options.jobId) await yieldToEventLoop();
  }
  return {updated};
 }finally{if(owned)store.close();}
}

/** Call within the transaction that commits the matching profile. */
export function reclassifyForProfile(store: Store, profile: ProfileConfig): number {
  let updated = 0;
  store.db.exec("UPDATE jobs SET ai_score = NULL WHERE ai_score IS NOT NULL");
  for (const count of rescoreBatches(store, profile, { atomic: true })) updated += count;
  return updated;
}
export async function enrichJobs(options:{store?:Store;jobId?:string;missing?:boolean}={}):Promise<{processed:number;enriched:number}>{
 const store=options.store??new Store(),owned=!options.store,profile=await loadProfile(store.db),context=createHttpContext({cacheDir:resolve(dataDir,'cache/enrichment'),cacheTtlMs:86400000});let enriched=0,processed=0;
 try{const rows=(options.jobId?[store.job(options.jobId)].filter(Boolean):allRows(store)).filter((row:any)=>!options.missing||!(row.description?.length>=160)).slice(0,100);
  for(const row of rows as any[]){processed++;const started=Date.now(),result=await enrichJob(raw(row),context);
   processJob(result.job,{store,profile,sourceId:row.source_id,provider:row.provider,existingId:row.id,enrichmentStatus:result.status,enrichmentError:result.error,candidate:{sourceId:row.source_id,company:row.company,provider:row.provider}});
   store.recordEnrichment(row.id,result.status,row.canonical_url,result.error,Date.now()-started);if(result.status==='complete')enriched++;
  }return {processed,enriched};
 }finally{if(owned)store.close();}
}
export async function enrichPendingJobs(options:{store?:Store;limit?:number;context?:FetchContext;signal?:AbortSignal;window?:{runId:string;asOf:string;profile:import("./types.js").ProfileConfig}}={}):Promise<{processed:number;stored:number;skipped:number;failed:number;cancelled:number}>{
 const store=options.store??new Store(),owned=!options.store,profile=options.window?.profile??await loadProfile(store.db),context=options.context??createHttpContext({cacheDir:resolve(dataDir,'cache/enrichment'),cacheTtlMs:86400000,timeoutMs:15_000,retries:1}),rows=store.pendingEnrichments(Math.min(options.limit??100,100),options.window),run='enrichment-'+randomUUID(),limiter=createEnrichmentLimiter(),signal=options.signal??new AbortController().signal;
 let stored=0,skipped=0,failed=0,cancelled=0;const affectedRuns=new Set<string>();store.startRun(run,'enrichment');
 const campaignProfiles = new Map<string,typeof profile>();
 try{
  for(let offset=0;offset<rows.length&&!signal.aborted;offset+=2)await Promise.all(rows.slice(offset,offset+2).map(async row=>{
   try{const started=Date.now(),job=JSON.parse(row.job_json) as RawJob,candidate=JSON.parse(row.candidate_json),activeContext:FetchContext={fetchJson:(url,init)=>context.fetchJson(url,{...init,signal:init?.signal?AbortSignal.any([init.signal,signal]):signal}),fetchText:(url,init)=>context.fetchText(url,{...init,signal:init?.signal?AbortSignal.any([init.signal,signal]):signal})},result=await limiter(job.url,signal,()=>enrichJob(withEnrichmentSource(job,candidate),activeContext,Boolean(candidate.publicationDateNeeded)));
    if(signal.aborted){cancelled++;return;}
    const prior=store.db.prepare('SELECT id FROM jobs WHERE canonical_url=?').get(job.url) as any;
    let jobProfile = profile;
    if (!options.window && row.discovery_run_id) {
      const campaignId = String(row.discovery_run_id);
      if (!campaignProfiles.has(campaignId)) {
        const checkpoint = store.db.prepare("SELECT exhaustive_json FROM discovery_runs WHERE id=? AND mode='exhaustive'").get(campaignId)?.exhaustive_json;
        campaignProfiles.set(campaignId,typeof checkpoint==="string" ? JSON.parse(checkpoint).profile : profile);
      }
      jobProfile = campaignProfiles.get(campaignId) ?? profile;
    }
    const processed=processJob(result.job,{store,profile,sourceId:candidate.sourceId,provider:candidate.provider??'browser',scanId:run,existingId:prior?.id,discoveryRunId:row.discovery_run_id,boardUrl:candidate.boardUrl,candidate,employerId:row.employer_id,enrichmentStatus:result.status,enrichmentError:result.error});
    if(row.discovery_run_id&&processed.id)store.recordDiscoveryOutcome(row.discovery_run_id,processed.id,candidate,processed.job.postedAt,{
      matchState:jobProfile===profile ? processed.decision.matchState : evaluateJob(processed.job,jobProfile).matchState,
    });
    if(processed.id)store.recordEnrichment(processed.id,result.status,job.url,result.error,Date.now()-started);
    if(result.status==='unavailable'||result.status==='failed'&&result.retryable===false){store.finishQueuedEnrichment(row.id,'terminal',result.error);failed++;}
    else if(result.status==='failed'){store.finishQueuedEnrichment(row.id,'failed',result.error,result.retryAfterMs);failed++;}
    else {store.finishQueuedEnrichment(row.id,processed.decision.retain?'complete':'skipped');processed.decision.retain?stored++:skipped++;}
    if(row.discovery_run_id)affectedRuns.add(row.discovery_run_id);
   }catch(error){if(signal.aborted){cancelled++;return;}failed++;store.finishQueuedEnrichment(row.id,'failed',error instanceof Error?error.message:String(error));if(row.discovery_run_id)affectedRuns.add(row.discovery_run_id);}
  }));
  for(const runId of affectedRuns){store.updateExhaustiveYield(runId);store.reconcileDiscoveryForecast(runId);}
  store.finishRun(run,signal.aborted?'partial':failed?'partial':'completed');return {processed:rows.length-cancelled,stored,skipped,failed,cancelled};
 }finally{if(owned)store.close();}
}
