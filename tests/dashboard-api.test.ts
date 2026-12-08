import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createDashboardApi } from "../src/dashboard-api.js";
import { Store } from "../src/database.js";
import type { JobPosting } from "../src/types.js";
import { loadProfile } from "../src/config.js";
import { DiscoveryWorkerManager } from "../src/discovery-worker-manager.js";

test("dashboard API validates review and application writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "diego-dashboard-")), store = new Store(join(dir, "test.sqlite"));
  store.startRun("run"); const job: JobPosting = { id: "aaaaaaaaaaaaaaaaaaaaaaaa", provider: "greenhouse", sourceId: "fixture", company: "Acme", title: "Data Scientist", location: "Amsterdam", description: "Python machine learning", url: "https://example.com/job", canonicalUrl: "https://example.com/job", workArrangement: "hybrid", roleFamily: "data-science", matchEvidence: { roleFamily: "data-science", roleTerm: "data scientist", locationTerm: "amsterdam" }, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), status: "active", raw: {} };
  store.upsertJob(job, "bbbbbbbbbbbbbbbbbbbbbbbb", "run");store.backfillLocationAccess(await loadProfile()); const server = createDashboardApi(store); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); if (!address || typeof address === "string") throw new Error("No address"); const base = `http://127.0.0.1:${address.port}`;
  try {
    const review = await fetch(`${base}/api/v1/jobs/${job.id}/review`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: "reviewed" }) }); assert.equal(review.status, 200);
    const bad = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "invented" }) }); assert.equal(bad.status, 400);
    const saved = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "saved", notes: "Review later" }) }); assert.equal(saved.status, 200);
    const invalidDismissal = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ dismissFollowUpRecommendation: false }) }); assert.equal(invalidDismissal.status, 400);
    const partial = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "preparing" }) }); assert.equal(partial.status, 200);
    assert.equal((await partial.json() as any).notes, "Review later", "partial application updates preserve omitted fields");
    const applications: any = await (await fetch(`${base}/api/v1/applications`)).json(); assert.equal(applications.items[0].stage, "preparing");
    const applied = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "applied" }) });
    const appliedRecord: any = await applied.json(); assert.equal(applied.status, 200); assert.ok(appliedRecord.appliedAt, "entering a submitted stage records its date automatically");
    const secondInterview = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "second_interview" }) });
    const secondInterviewRecord: any = await secondInterview.json(); assert.equal(secondInterview.status, 200); assert.equal(secondInterviewRecord.stage, "second_interview"); assert.equal(secondInterviewRecord.appliedAt, appliedRecord.appliedAt, "later submitted stages preserve the original applied date");
    const withdrawn = await fetch(`${base}/api/v1/jobs/${job.id}/application`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ stage: "withdrawn" }) }); assert.equal(withdrawn.status, 200);
    const history: any = await (await fetch(`${base}/api/v1/jobs/${job.id}/application/history`)).json(); assert.equal(history.items[0].to_stage, "withdrawn"); assert.equal(history.items[1].to_stage, "second_interview"); assert.ok(history.items[0].occurred_at);
    const list: any = await (await fetch(`${base}/api/v1/jobs?eligibility=all`)).json(); assert.equal(list.total, 1); assert.equal(list.items.length, 1);assert.equal(list.items[0].location_access_tier,'medium');assert.equal(list.items[0].locationAccess.matchedCity,'Amsterdam');
    const search = await (await fetch(`${base}/api/v1/jobs?q=python+scientist+amster`)).json();
    assert.equal(search.total, 1);
    assert.equal(search.items[0].id, job.id);
    const medium:any=await (await fetch(`${base}/api/v1/jobs?eligibility=all&locationAccess=medium`)).json();assert.equal(medium.total,1);
    const easy:any=await (await fetch(`${base}/api/v1/jobs?eligibility=all&locationAccess=easy`)).json();assert.equal(easy.total,0);
    const trace: any = await (await fetch(`${base}/api/v1/jobs/${job.id}/trace`)).json();
    const posted = trace.dates.find((entry: any) => entry.key === "posted");
    assert.equal(posted.value, undefined); assert.equal(posted.source, "not supplied"); assert.equal(posted.precision, "unknown");
    assert.equal(trace.observations.length, 1); assert.equal(trace.observations[0].observed_url, job.canonicalUrl);
    const employers: any = await (await fetch(`${base}/api/v1/employers?limit=10`)).json(); assert.equal(typeof employers.total, "number");
    const benchmark: any = await (await fetch(`${base}/api/v1/coverage/benchmark`)).json(); assert.equal(benchmark.total, 120); assert.match(benchmark.label, /not total Dutch-market coverage/i);
    const sources: any = await (await fetch(`${base}/api/v1/source-performance?type=discovery&window=30d`)).json(); assert.equal(sources.type, "discovery");
    const providers: any = await (await fetch(`${base}/api/v1/source-performance?type=provider&window=lifetime`)).json(); assert.equal(providers.type, "provider");
    const overlap = await fetch(`${base}/api/v1/coverage/overlap?window=lifetime`); assert.equal(overlap.status, 200); assert.equal((await overlap.json() as any).window, "lifetime");
    const forecast=await fetch(`${base}/api/v1/discovery/forecast`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({durationMinutes:5})});assert.equal(forecast.status,200);const forecastBody:any=await forecast.json();assert.equal(forecastBody.durationMinutes,5);assert.equal(forecastBody.forecast.target,"new-strong-posted-within-7-days");assert.equal(forecastBody.objective.weights.unknown,0);assert.equal(forecastBody.objective.weights["8-30"],0);assert.deepEqual(forecastBody.durations,[5,10,20,30]);assert.equal(forecastBody.forecast.durations.length,4);assert.equal(forecastBody.waitingOptions.length,4);
    const plan:any=await (await fetch(`${base}/api/v1/discovery/plan?durationMinutes=10`)).json();assert.equal(plan.durationMinutes,10);assert.match(plan.deadlinePolicy,/Stop launching/);assert.ok(plan.sources.length>0);assert.ok(plan.sources.every((row:any)=>typeof row.score==="number"));
    const invalidDuration=await fetch(`${base}/api/v1/discovery`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({durationMinutes:7})});assert.equal(invalidDuration.status,400);
    const discoveryId="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";store.startDiscoveryRun(discoveryId,undefined,10,undefined,"fresh");store.recordDiscoveryEvent(discoveryId,{phase:"planning",type:"run-started",message:"Fresh run started"});
    const status:any=await (await fetch(`${base}/api/v1/discovery/status`)).json();assert.equal(status.active,true);assert.equal(status.run.id,discoveryId);assert.equal("sources" in status.run,false);
    const duplicate=await fetch(`${base}/api/v1/discovery`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({durationMinutes:10})});assert.equal(duplicate.status,409);const duplicateBody:any=await duplicate.json();assert.equal(duplicateBody.activeRun.id,discoveryId);
    const enrichment:any=await (await fetch(`${base}/api/v1/enrichment/queue`)).json();assert.equal(typeof enrichment.total,"number");assert.equal(typeof enrichment.summary.eligibleNow,"number");assert.equal(enrichment.runnerStatus.state,"paused");
    const processEnrichment=await fetch(`${base}/api/v1/enrichment/queue/process`,{method:"POST"});assert.equal(processEnrichment.status,409);assert.equal((await processEnrichment.json() as any).status,"paused");
    const run:any=await (await fetch(`${base}/api/v1/discovery/runs/${discoveryId}`)).json();assert.equal(run.mode,"fresh");assert.equal(run.phase,"planning");assert.ok("eta" in run);
    const runTrace:any=await (await fetch(`${base}/api/v1/discovery/runs/${discoveryId}/trace?after=0`)).json();assert.equal(runTrace.items[0].event_type,"run-started");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("Jobs can link employer matches to the application board without title-only flags", async () => {
  const store = new Store(":memory:");
  store.startRun("matches");
  const addJob = (number: number, company: string, title: string) => {
    const id = number.toString(16).padStart(24, "0");
    const url = `https://example.com/jobs/${number}`;
    const seen = new Date().toISOString();
    store.upsertJob({
      id, company, title, provider: "greenhouse", sourceId: "fixture", location: "Amsterdam",
      description: "", url, canonicalUrl: url, workArrangement: "hybrid", roleFamily: "data-science",
      matchEvidence: { roleFamily: "data-science", roleTerm: "data analyst", locationTerm: "amsterdam" },
      firstSeenAt: seen, lastSeenAt: seen, status: "active", raw: {},
    }, id, "matches");
    return id;
  };
  const tracked = addJob(1, "Capgemini B.V.", "Data Analyst");
  const otherRole = addJob(2, "Capgemini", "Senior Data Analyst");
  const group = addJob(3, "Sogeti Nederland", "Data Analyst");
  const unrelated = addJob(4, "Example Employer", "Data Analyst");
  const exact = addJob(5, "Capgemini", "Data-Analyst");
  const groupOtherRole = addJob(6, "Sogeti", "Data Engineer");
  const alias = addJob(7, "Capgemini NL", "Data Analyst");
  const placeholder = addJob(8, "Careers", "Data Analyst");
  store.upsertApplication(tracked, { stage: "rejected" });
  store.upsertApplication(otherRole, { stage: "saved" });
  store.upsertApplication(addJob(9, "Careers", "Senior Data Analyst"), { stage: "saved" });
  store.upsertEmployer({ company: "Capgemini", domain: "capgemini.com", sourceId: "fixture" }, "employer", "capgemini", 0);
  store.upsertEmployer({ company: "Capgemini NL", domain: "capgemini.com", sourceId: "fixture" }, "alias", "capgemini nl", 0);

  const server = createDashboardApi(store);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const url = `http://127.0.0.1:${address.port}/api/v1/jobs?matchState=all&eligibility=all`;
    const list = await (await fetch(url + "&includeApplicationMatches=true")).json();
    const matches = (id: string) => list.items.find((item: any) => item.id === id).applicationMatches;
    assert.deepEqual(matches(exact).map(({ id, employerMatch, sameTitle, stage }: any) => [id, employerMatch, sameTitle, stage]), [
      [tracked, "employer", true, "rejected"], [otherRole, "employer", false, "saved"],
    ]);
    assert.equal(matches(alias)[0].employerMatch, "employer");
    assert.equal(matches(group)[0].employerMatch, "group");
    assert.equal(matches(group)[0].sameTitle, true);
    assert.ok(matches(groupOtherRole).every((match: any) => match.employerMatch === "group" && !match.sameTitle));
    assert.deepEqual(matches(tracked).map((match: any) => match.id), [otherRole]);
    assert.deepEqual(matches(unrelated), []);
    assert.deepEqual(matches(placeholder), []);
    const baseline = await (await fetch(url)).json();
    assert.equal(baseline.total, list.total);
    assert.ok(!("applicationMatches" in baseline.items[0]));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test("dashboard startup recovers an orphaned discovery as interrupted",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"diego-dashboard-recovery-")),store=new Store(join(dir,"test.sqlite"));store.claimTimedDiscoveryRun("orphan",300_000);const server=createDashboardApi(store);await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const address=server.address();if(!address||typeof address==="string")throw new Error("No address");
  try{const status:any=await (await fetch(`http://127.0.0.1:${address.port}/api/v1/discovery/status`)).json(),row=store.db.prepare("SELECT status,phase FROM discovery_runs WHERE id='orphan'").get() as any;assert.deepEqual(status,{active:false,run:null});assert.equal(row.status,"interrupted");assert.equal(row.phase,"cancelled");}
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();rmSync(dir,{recursive:true,force:true});}
});

test("loading a plan is read-only and an unavailable forecast still allows discovery to start", async t => {
  const store = new Store(":memory:");
  const start = t.mock.method(DiscoveryWorkerManager.prototype, "start", () => {});
  const server = createDashboardApi(store);
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/v1/discovery`;
    const changes = () => store.db.prepare("SELECT total_changes() n").get()?.n;
    const before = changes();
    const plan = await fetch(`${base}/plan?durationMinutes=5`);
    const body = await plan.json();
    assert.equal(plan.status, 200);
    assert.equal(body.forecast.selectedForecast.durationMinutes, 5);
    assert.ok(Date.parse(body.generatedAt));
    assert.equal(body.forecast.explanation.algorithm, "Scheduled vacancy battery model");
    assert.equal(body.forecast.arms, undefined);
    assert.ok(Array.isArray(body.sources));
    assert.ok(body.scheduler.strategyVersion > 0);
    assert.equal(changes(), before);

    const post = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ durationMinutes: 5 }) };
    const preview = await fetch(`${base}/forecast`, post);
    assert.equal(preview.status, 200);
    await preview.json();
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM discovery_forecast_previews").get()?.n, 1);

    const withForecast = await fetch(base, post);
    const snapshotted = await withForecast.json();
    assert.equal(withForecast.status, 202);
    assert.ok(store.db.prepare("SELECT 1 FROM discovery_forecasts WHERE run_id=?").get(snapshotted.id));
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM discovery_forecast_previews").get()?.n, 1);
    store.interruptDiscoveryRun(snapshotted.id);

    t.mock.method(store, "adaptiveForecast", () => { throw new Error("Evidence unavailable"); });
    const started = await fetch(base, post);
    const run = await started.json();
    assert.equal(started.status, 202);
    assert.equal(start.mock.callCount(), 2);
    assert.deepEqual(start.mock.calls[1].arguments, [run.id, 5]);
    assert.equal(store.db.prepare("SELECT event_type FROM discovery_run_events WHERE run_id=?").get(run.id)?.event_type, "forecast-snapshot-failed");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test("dashboard starts and resumes an Exhaustive Search with the same run ID",async t=>{
  const store = new Store(":memory:");
  const start = t.mock.method(DiscoveryWorkerManager.prototype,"start",()=>{});
  const server = createDashboardApi(store);
  try {
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address = server.address();
    assert.ok(address && typeof address!=="string");
    const base = `http://127.0.0.1:${address.port}/api/v1/discovery`;
    const post = (body:object) => fetch(base,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    const create = await post({mode:"exhaustive"});
    assert.equal(create.status,202);
    const initial = await create.json();
    assert.equal(initial.durationMinutes,60);
    assert.deepEqual(start.mock.calls[0].arguments,[initial.id,60,"exhaustive",false]);
    const first = store.db.prepare("SELECT started_at,mode FROM discovery_runs WHERE id=?").get(initial.id);
    assert.equal(first?.mode,"exhaustive");
    store.interruptDiscoveryRun(initial.id);
    const resume = await post({mode:"exhaustive",resumeId:initial.id,durationMinutes:30});
    assert.equal(resume.status,202);
    assert.equal((await resume.json()).id,initial.id);
    assert.deepEqual(start.mock.calls[1].arguments,[initial.id,30,"exhaustive",true]);
    assert.equal(store.db.prepare("SELECT started_at FROM discovery_runs WHERE id=?").get(initial.id)?.started_at,first?.started_at);
    assert.equal((await post({mode:"exhaustive",resumeId:initial.id})).status,409);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

test("dashboard retries stale discovery recovery after SQLite write contention", async t => {
  const dir = mkdtempSync(join(tmpdir(), "diego-dashboard-busy-"));
  const path = join(dir, "test.sqlite");
  const store = new Store(path);
  const writer = new DatabaseSync(path);
  store.db.exec("PRAGMA busy_timeout=0");
  const recover = t.mock.method(store, "recoverStaleDiscoveryRuns");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = createDashboardApi(store);

  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;

    const runId = "stale";
    const candidate = { sourceId: "fixture", company: "Example" };
    store.startDiscoveryRun(runId, undefined, 10);
    store.enqueueDiscoveryCandidates(runId, [{ id: "candidate", candidate }]);
    store.startDiscoveryTask(runId, "candidate", "worker", candidate);
    store.db.prepare("UPDATE discovery_runs SET heartbeat_at=NULL WHERE id=?").run(runId);

    writer.exec("BEGIN IMMEDIATE");
    t.mock.timers.tick(1_000);
    assert.equal(recover.mock.callCount(), 1);
    assert.equal((recover.mock.calls[0].error as { errcode?: number }).errcode, 5);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const status = await fetch(`${base}/api/v1/discovery/status`);
    assert.equal(status.status, 200);
    assert.equal((await status.json()).run.id, runId);
    assert.equal(recover.mock.callCount(), 1);

    writer.exec("ROLLBACK");
    t.mock.timers.tick(4_999);
    assert.equal(recover.mock.callCount(), 1);
    t.mock.timers.tick(1);
    assert.equal(recover.mock.callCount(), 2);
    assert.equal(recover.mock.calls[1].result, 1);

    const recovered = await fetch(`${base}/api/v1/discovery/status`);
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), { active: false, run: null });
    assert.equal(store.db.prepare("SELECT status FROM discovery_runs WHERE id=?").get(runId)?.status, "interrupted");
    assert.equal(store.db.prepare("SELECT 1 FROM discovery_run_tasks WHERE run_id=?").get(runId), undefined);
    assert.equal(store.pendingDiscoveryCount(runId), 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    writer.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
