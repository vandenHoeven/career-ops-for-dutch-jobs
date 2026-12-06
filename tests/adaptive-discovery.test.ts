import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rankAdaptiveArms, recencyReward, validateDiscoveryDuration } from "../src/adaptive-discovery.js";
import { buildAdaptiveForecastPreview, scheduledRefillBetween, type AdaptiveRunEvidence } from "../src/adaptive-forecast.js";
import { Store } from "../src/database.js";
import { discover } from "../src/discovery.js";
import type { DiscoverySource } from "../src/types.js";

test("recency rewards only verified recent posting dates",()=>{
  const now=Date.parse("2026-11-13T12:00:00Z"),days=(value:number)=>new Date(now-value*86_400_000).toISOString();
  assert.deepEqual(recencyReward(days(7),now),{reward:1,band:"0-7"});
  assert.deepEqual(recencyReward(days(8),now),{reward:0,band:"8-30"});
  assert.deepEqual(recencyReward(days(31),now),{reward:0,band:"31-60"});
  assert.deepEqual(recencyReward(days(61),now),{reward:0,band:"older"});
  assert.deepEqual(recencyReward(new Date(now+86_400_000).toISOString(),now),{reward:0,band:"unknown"});
  assert.deepEqual(recencyReward(undefined,now),{reward:0,band:"unknown"});
});

test("adaptive ranking favors fast useful arms while retaining exploration",()=>{
  const rows=rankAdaptiveArms([
    {armId:"board:https://fast.test/jobs",sourceId:"fast",label:"Fast",pulls:40,workerMs:600_000,reward:20,failures:0,duplicates:1,lastAt:"2026-11-12T12:00:00Z"},
    {armId:"board:https://slow.test/jobs",sourceId:"slow",label:"Slow",pulls:40,workerMs:2_400_000,reward:4,failures:9,duplicates:21,lastAt:"2026-11-12T12:00:00Z"},
    {armId:"feed:new:embedded",sourceId:"new",label:"New",pulls:0,workerMs:0,reward:0,failures:0,duplicates:0},
  ],Date.parse("2026-11-13T12:00:00Z"));
  assert.ok(rows.find(row=>row.sourceId==="fast")!.score>rows.find(row=>row.sourceId==="slow")!.score);
  assert.ok(rows.find(row=>row.sourceId==="new")!.score>0,"untried sources retain an exploration score");
  assert.match(rows.find(row=>row.sourceId==="slow")!.reason,/failures|repeated results/);
});

test("discovery duration accepts only dashboard presets",()=>{
  assert.equal(validateDiscoveryDuration(20),20);
  assert.throws(()=>validateDiscoveryDuration(7),/5, 10, 20, or 30/);
});

test("dynamic pulls append queue ordinals and count only real candidate duplicates",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-queue-")),store=new Store(join(dir,"test.sqlite"));
  try{assert.equal(store.claimTimedDiscoveryRun("run",300_000).claimed,true);const candidate=(company:string)=>({sourceId:"fixture",company,jobs:[]});
    assert.deepEqual(store.enqueueDiscoveryCandidates("run",[{id:"a",candidate:candidate("A")},{id:"b",candidate:candidate("B")}]),{queued:2,duplicates:0});
    assert.deepEqual(store.enqueueDiscoveryCandidates("run",[{id:"b",candidate:candidate("B")},{id:"c",candidate:candidate("C")}]),{queued:1,duplicates:1});
    assert.deepEqual((store.db.prepare("SELECT ordinal,candidate_id FROM discovery_queue WHERE run_id='run' ORDER BY ordinal").all() as any[]).map(row=>[row.ordinal,row.candidate_id]),[[0,"a"],[1,"b"],[2,"c"]]);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("run outcomes separate new strong matches from reward-eligible matches",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-outcome-")),store=new Store(join(dir,"test.sqlite"));
  try{store.claimTimedDiscoveryRun("run",300_000);const candidate={sourceId:"jobspy-indeed",company:"Example",provider:"browser" as const,searchArmId:"jobspy:indeed:test"};
    store.recordDiscoveryOutcome("run","fresh",candidate,new Date(Date.now()-2*86_400_000).toISOString(),{isNew:true,matchState:"strong"});
    store.recordDiscoveryOutcome("run","unknown",candidate,undefined,{isNew:true,matchState:"strong"});
    const row=store.db.prepare("SELECT new_strong_count,useful_match_count,weighted_reward,unknown_date_count,metrics_version FROM discovery_runs WHERE id='run'").get() as any;assert.equal(row.new_strong_count,2);assert.equal(row.useful_match_count,1);assert.equal(row.weighted_reward,1);assert.equal(row.unknown_date_count,1);assert.equal(row.metrics_version,2);
    const startedAt = new Date().toISOString();
    store.recordDiscoveryPull({ runId: "run", armId: candidate.searchArmId, sourceId: candidate.sourceId,
      label: "Indeed", startedAt, durationMs: 10, cursor: 0, requested: 10, returned: 3, eligible: 3, duplicates: 1, failures: 1 });
    store.recordDiscoveryAttempt({ runId: "run", sourceId: candidate.sourceId, company: candidate.company,
      startedAt, durationMs: 50, result: "timeout", retryable: true, jobsFetched: 0, netherlandsJobs: 0,
      profileMatches: 0, candidate });
    const [source] = (store.discoveryRun("run") as any).sources;
    assert.equal(source.pull_errors, 1);
    assert.equal(source.collection_errors, 1);
    assert.equal(source.useful_match_count, 1);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("only strong matches posted within seven days earn discovery value",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-seven-day-")),store=new Store(join(dir,"test.sqlite"));
  try{store.claimTimedDiscoveryRun("run",300_000);const candidate={sourceId:"feed",company:"Example"},now=Date.now();
    store.recordDiscoveryOutcome("run","fresh",candidate,new Date(now-6*86_400_000).toISOString(),{isNew:true,matchState:"strong"});
    store.recordDiscoveryOutcome("run","stale",candidate,new Date(now-8*86_400_000).toISOString(),{isNew:true,matchState:"strong"});
    const outcomes=store.db.prepare("SELECT job_id,reward FROM discovery_outcomes WHERE run_id='run' ORDER BY job_id").all() as any[],run=store.db.prepare("SELECT strategy_version,new_strong_count,useful_match_count,weighted_reward FROM discovery_runs WHERE id='run'").get() as any;
    assert.deepEqual(outcomes.map(row=>[row.job_id,row.reward]),[["fresh",1],["stale",0]]);assert.deepEqual({...run},{strategy_version:4,new_strong_count:2,useful_match_count:1,weighted_reward:1});
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("adaptive forecast includes interrupted exposure and produces nonlinear duration choices",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-forecast-")),store=new Store(join(dir,"test.sqlite"));
  try{const now=new Date().toISOString(),fresh=new Date(Date.now()-86_400_000).toISOString();
    for(const [id,status,duration,count] of [["complete","completed",300_000,3],["interrupted","interrupted",120_000,1]] as const){store.claimTimedDiscoveryRun(id,1_200_000);store.recordDiscoveryPull({runId:id,armId:"source:feed",sourceId:"feed",label:"Feed",startedAt:now,durationMs:10_000,cursor:0,requested:10,returned:10,eligible:10});for(let index=0;index<count;index++)store.recordDiscoveryOutcome(id,`${id}-${index}`,{sourceId:"feed",company:"Example"},fresh,{isNew:true,matchState:"strong"});store.db.prepare("UPDATE discovery_runs SET status=?,finished_at=?,duration_ms=? WHERE id=?").run(status,new Date().toISOString(),duration,id);}
    const forecast=store.adaptiveForecast(10),rows=forecast.durations;
    assert.equal(forecast.trainingRuns,2);assert.equal(forecast.target,"new-strong-posted-within-7-days");assert.equal(forecast.selectedForecast.durationMinutes,10);assert.equal(rows.filter((row:any)=>row.bestValue).length,1);assert.ok(rows[3].expectedFreshStrongMatches<rows[0].expectedFreshStrongMatches*6,"long runs saturate instead of scaling linearly");assert.ok(rows.every((row:any)=>row.probabilityAtLeastOne>=0&&row.probabilityAtLeastOne<=100&&row.probabilityAtLeastFive>=0&&row.probabilityAtLeastFive<=100));
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("a later observation cannot erase new and strong run attribution",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-monotonic-")),store=new Store(join(dir,"test.sqlite"));
  try{store.claimTimedDiscoveryRun("run",300_000);const candidate={sourceId:"jobspy-indeed",company:"Example",provider:"browser" as const,searchArmId:"jobspy:indeed:test"},posted=new Date(Date.now()-2*86_400_000).toISOString();
    store.recordDiscoveryOutcome("run","job",candidate,posted,{isNew:true,matchState:"strong"});
    store.recordDiscoveryOutcome("run","job",candidate,undefined,{isNew:false,matchState:"strong"});
    const outcome=store.db.prepare("SELECT is_new,new_strong,reward FROM discovery_outcomes WHERE run_id='run' AND job_id='job'").get() as any,row=store.db.prepare("SELECT new_strong_count,useful_match_count,weighted_reward FROM discovery_runs WHERE id='run'").get() as any;
    assert.deepEqual({...outcome},{is_new:1,new_strong:1,reward:1});assert.deepEqual({...row},{new_strong_count:1,useful_match_count:1,weighted_reward:1});
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("source ranking charges downstream candidate processing time",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-cost-")),store=new Store(join(dir,"test.sqlite"));
  try{store.claimTimedDiscoveryRun("run",300_000);const now=new Date().toISOString();
    for(const sourceId of ["fast","slow"]){store.recordDiscoveryPull({runId:"run",armId:`source:${sourceId}`,sourceId,label:sourceId,startedAt:now,durationMs:10,cursor:0,requested:10,returned:10,eligible:10});store.recordDiscoveryOutcome("run",`${sourceId}-job`,{sourceId,company:sourceId},new Date(Date.now()-86_400_000).toISOString(),{isNew:true,matchState:"strong"});}
    const insert=store.db.prepare("INSERT INTO discovery_attempts(run_id,source_id,company,started_at,duration_ms,result,retryable,jobs_fetched,netherlands_jobs,profile_matches,candidate_json) VALUES(?,?,?,?,?,'matched',0,1,1,1,?)");
    insert.run("run","fast","Fast",now,1_000,JSON.stringify({sourceId:"fast",company:"Fast"}));insert.run("run","slow","Slow",now,60_000,JSON.stringify({sourceId:"slow",company:"Slow"}));
    const ranks=store.adaptiveArmRanking([{id:"fast",label:"Fast"},{id:"slow",label:"Slow"}]),fast=ranks.find((row:any)=>row.sourceId==="fast"),slow=ranks.find((row:any)=>row.sourceId==="slow");
    assert.ok(fast && slow);
    assert.ok(fast.expectedRewardPerMinute>slow.expectedRewardPerMinute);assert.ok(fast.workerMs<slow.workerMs);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("forecast and timing projections reuse run history without consulting source rankings", t => {
  const store = new Store(":memory:");
  try {
    const asOf = Date.parse("2026-11-28T13:00:00Z");
    const ranking = t.mock.method(store, "adaptiveArmRanking");
    const prepare = t.mock.method(store.db, "prepare");
    const result = store.adaptiveForecastPreview(20, asOf);
    assert.equal(ranking.mock.callCount(), 0);
    const sql = prepare.mock.calls.map(call => call.arguments[0]);
    assert.equal(sql.filter(query => query.includes("WITH eligible AS MATERIALIZED")).length, 1);
    assert.equal(sql.filter(query => query.includes("WHERE f.model_version=?")).length, 1);
    assert.equal(result.forecast.selectedForecast.durationMinutes, 20);
    assert.equal(result.forecast.explanation.algorithm, "Scheduled vacancy battery model");
    assert.equal(result.forecast.battery.lastRun, null);
    assert.equal(result.forecast.explanation.bestValueReason, "marginal-yield");
    assert.deepEqual(result.waitingOptions.map(row => row.hours), [0, 4, 18, 28]);
    assert.deepEqual(result.waitingOptions.filter(row => row.recommended).map(row => row.label), ["Now"]);
  } finally { store.close(); }
});

test("the vacancy battery drains on observed catches, refills, and expires vacancies after seven days", () => {
  const asOf = Date.parse("2026-11-28T13:00:00Z");
  const day = 86_400_000;
  const run = (finished: number, found: number, failures = 0): AdaptiveRunEvidence => ({
    started_at: new Date(finished - 600_000).toISOString(),
    finished_at: new Date(finished).toISOString(),
    duration_ms: 600_000, operations: 10, failures, fresh_strong: found,
  });
  const runs = Array.from({ length: 14 }, (_, index) => run(asOf - (14 - index) * day, 8));
  const calibration = { label: "early" as const, samples: 0, coverage80: null };
  const dailySupply={weekdayRate:8,weekendRate:2,weekdayDays:20,weekendDays:8,observedVacancies:176,firstDay:"2026-10-24",lastDay:"2026-11-20",halfLifeDays:28};
  const predict = (history: AdaptiveRunEvidence[], time = asOf) => buildAdaptiveForecastPreview(10, { runs: history, calibration, dailySupply }, time);

  const before = predict(runs);
  const after = predict([...runs, run(asOf, 8)]);
  assert.equal(after.forecast.battery.lastRun?.found, 8);
  assert.ok(after.forecast.battery.available < before.forecast.battery.available);
  assert.ok(after.waitingOptions[1].available > after.waitingOptions[0].available);
  assert.deepEqual(predict([...runs, run(asOf + 600_000, 50)]), before, "future outcomes are unavailable");
  const failed = predict([...runs, run(asOf, 0, 10)]);
  assert.equal(failed.forecast.battery.available, before.forecast.battery.available, "a failed run cannot drain vacancies");
  assert.ok(failed.forecast.selectedForecast.captureFraction < before.forecast.selectedForecast.captureFraction);
  assert.equal(after.forecast.selectedForecast.captureFraction, 1 - .5 ** (1 / 6));
  const filled = predict(runs, asOf + 7 * day);
  assert.ok(Math.abs(filled.forecast.battery.available - (dailySupply.weekdayRate*5+dailySupply.weekendRate*2)) <= .4);
  assert.ok(filled.waitingOptions.every(row => row.available === filled.forecast.battery.available));
});

test("morning and evening options follow Amsterdam local time across daylight saving", () => {
  const asOf = Date.parse("2026-03-28T17:00:00Z");
  const { waitingOptions } = buildAdaptiveForecastPreview(10, {
    runs: [], calibration: { label: "early", samples: 0, coverage80: null },
  }, asOf);
  assert.deepEqual(waitingOptions.slice(1).map(row => row.startsAt), [
    "2026-03-29T06:00:00.000Z", "2026-03-29T16:00:00.000Z", "2026-03-30T06:00:00.000Z",
  ]);
});

test("vacancy refill is linear from 08:00 to 18:00 Amsterdam time", () => {
  const supply={weekdayRate:10,weekendRate:2};
  const monday08=Date.parse("2026-11-30T07:00:00Z"),monday13=Date.parse("2026-11-30T12:00:00Z"),monday18=Date.parse("2026-11-30T17:00:00Z"),tuesday08=Date.parse("2026-12-01T07:00:00Z");
  assert.equal(scheduledRefillBetween(supply,monday08,monday13),5);
  assert.equal(scheduledRefillBetween(supply,monday08,monday18),10);
  assert.equal(scheduledRefillBetween(supply,monday18,tuesday08),0);
  assert.equal(scheduledRefillBetween(supply,Date.parse("2026-11-28T07:00:00Z"),Date.parse("2026-11-28T17:00:00Z")),2);
  assert.equal(scheduledRefillBetween(supply,Date.parse("2026-03-29T06:00:00Z"),Date.parse("2026-03-29T16:00:00Z")),2,"Amsterdam daylight saving is applied");
});

test("mature posting dates estimate separate weekday and weekend refill",()=>{
  const store=new Store(":memory:"),asOf=Date.parse("2026-11-30T12:00:00Z");
  try{
    store.claimTimedDiscoveryRun("generation",600_000);
    store.db.prepare("UPDATE discovery_runs SET started_at='2026-11-20T08:00:00Z',finished_at='2026-11-20T08:10:00Z',status='completed',duration_ms=600000 WHERE id='generation'").run();
    store.startRun("supply-history","test");
    const add=(id:string,postedAt:string,firstSeenAt:string)=>{
      const job={id,provider:"browser" as const,sourceId:"fixture",company:"Fixture",title:"Data Scientist",location:"Netherlands",url:`https://example.test/${id}`,canonicalUrl:`https://example.test/${id}`,postedAt,workArrangement:"onsite" as const,roleFamily:"data-science",matchEvidence:{roleFamily:"data-science",roleTerm:"data scientist",locationTerm:"netherlands"},firstSeenAt,lastSeenAt:firstSeenAt,status:"active" as const,raw:{}};
      store.upsertJob(job,id,"supply-history");store.updateMatch(id,"strong",[]);
    };
    add("aaaaaaaaaaaaaaaaaaaaaaa1","2026-11-20","2026-11-20T12:00:00Z");
    add("aaaaaaaaaaaaaaaaaaaaaaa2","2026-11-22","2026-11-22T12:00:00Z");
    add("aaaaaaaaaaaaaaaaaaaaaaa3","2026-11-29","2026-11-29T12:00:00Z");
    const battery=store.adaptiveForecast(10,asOf).battery;
    assert.equal(battery.refillEvidence.source,"historical-posting-dates");
    assert.equal(battery.refillEvidence.observedVacancies,2,"the newest seven posting days remain immature");
    assert.deepEqual([battery.refillEvidence.weekdayDays,battery.refillEvidence.weekendDays],[2,2]);
    assert.ok(battery.weekdayRefill>0&&battery.weekendRefill>0);
  }finally{store.close();}
});

test("candidate scoring batches shared source history instead of repeating full rankings",()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-batch-")),store=new Store(join(dir,"test.sqlite"));
  try{store.claimTimedDiscoveryRun("run",300_000);const now=new Date().toISOString(),candidates=[{sourceId:"feed",company:"One",jobs:[]},{sourceId:"feed",company:"Two",jobs:[]},{sourceId:"boards",company:"Board",boardUrl:"https://example.test/jobs",provider:"browser" as const}];
    store.recordDiscoveryPull({runId:"run",armId:"source:feed",sourceId:"feed",label:"Feed",startedAt:now,durationMs:100,cursor:0,requested:2,returned:2,eligible:2});
    const insert=store.db.prepare("INSERT INTO discovery_attempts(run_id,source_id,company,board_url,started_at,duration_ms,result,retryable,jobs_fetched,netherlands_jobs,profile_matches,candidate_json) VALUES(?,?,?,?,?,?,'matched',0,1,1,1,?)");insert.run("run","boards","Board","https://example.test/jobs",now,500,JSON.stringify(candidates[2]));
    const original=store.adaptiveArmRanking.bind(store);let rankingCalls=0;(store as any).adaptiveArmRanking=(rows:any[])=>{rankingCalls++;return original(rows)};
    const scores=store.adaptiveCandidateScores(candidates);assert.equal(scores.length,3);assert.equal(scores[0],scores[1]);assert.ok(scores.every(Number.isFinite));assert.equal(rankingCalls,1);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("adaptive discovery does not repeat a JobSpy search arm inside its cooldown",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-adaptive-cooldown-")),store=new Store(join(dir,"test.sqlite")),arm={id:"jobspy:indeed:one",label:"indeed · Netherlands · data",metadata:{query:"data",location:"Netherlands"}};let called=0;
  const source:DiscoverySource={id:"jobspy-indeed",label:"JobSpy indeed",license:"fixture",kind:"job-feed",listArms:async()=>[arm],discoverArm:async()=>{called++;return {candidates:[],nextCursor:1,total:1,arm}},discover:async()=>({candidates:[],nextCursor:1,total:1})};
  try{store.claimTimedDiscoveryRun("prior",300_000);store.recordDiscoveryPull({runId:"prior",armId:arm.id,sourceId:source.id,label:arm.label,startedAt:new Date().toISOString(),durationMs:10,cursor:0,requested:10,returned:0,eligible:0});store.db.prepare("UPDATE discovery_runs SET status='completed',finished_at=? WHERE id='prior'").run(new Date().toISOString());
    const result=await discover({store,sources:[source],durationMinutes:5,timeBudgetMs:1_000,context:{fetchJson:async()=>({}),fetchText:async()=>""}});assert.equal(result.processed,0);assert.equal(called,0);const trace:any=store.discoveryTrace(result.id);assert.ok(trace.items.some((event:any)=>event.event_type==='adaptive-source-exhausted'&&event.metadata?.reason==='cooling-down'));
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("the first three targeted pulls favor different available role families", async () => {
  const store = new Store(":memory:");
  const families = ["ai-engineer", "ai-engineer", "decision-analytics", "data-science"];
  const arms = families.map((roleFamily, index) => ({ id: `arm-${index}`, label: `Arm ${index}`, metadata: { roleFamily } }));
  const searched: string[] = [];
  const source: DiscoverySource = {
    id: "jobspy-fixture", label: "JobSpy Fixture", license: "fixture", kind: "job-feed",
    listArms: async () => arms,
    discover: async () => { throw new Error("Expected a targeted pull"); },
    discoverArm: async (_context, arm) => {
      searched.push(String(arm.metadata?.roleFamily));
      return { candidates: [], nextCursor: 0, arm };
    },
  };
  try {
    await discover({ store, sources: [source], durationMinutes: 5, timeBudgetMs: 1_000,
      context: { fetchJson: async () => ({}), fetchText: async () => "" } });
    assert.deepEqual(searched.slice(0, 3), ["ai-engineer", "decision-analytics", "data-science"]);
  } finally { store.close(); }
});
