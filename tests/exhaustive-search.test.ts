import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover } from "../src/discovery.js";
import { Store } from "../src/database.js";
import { HttpError } from "../src/http.js";
import type { DiscoverySource, FetchContext, RawJob } from "../src/types.js";

const noNetwork:FetchContext = {
  async fetchText() { throw new Error("Unexpected request"); },
  async fetchJson() { throw new Error("Unexpected request"); },
};
const arm = {id:"fixture:data",label:"Data science",metadata:{roleFamily:"data-science"}};
const job = (number:number,postedAt=new Date(Date.now()-86_400_000).toISOString()):RawJob => ({
  company:"Fixture",externalId:String(number),title:"Data Scientist",location:"Utrecht, Netherlands",
  description:"Develop machine learning models using Python, SQL, and modern statistical techniques. ".repeat(3),
  url:`https://www.example.test/jobs/${number}`,postedAt,raw:{},
});
const source = (getJob:(cursor:number)=>Promise<RawJob>, total=4,
  onPull?:(cursor:number,asOf?:string)=>void):DiscoverySource => ({
  id:"jobspy-indeed",label:"Indeed fixture",kind:"job-feed",license:"fixture",
  async listArms() {return [arm];},
  async discover() {throw new Error("Expected an arm");},
  async discoverArm(_context,_arm,_limit,cursor=0,window) {
    onPull?.(cursor,window?.asOf);
    return {candidates:[{sourceId:"jobspy-indeed",company:"Fixture",provider:"browser",jobs:[await getJob(cursor)]}],
      nextCursor:cursor+1,total,arm};
  },
});

test("paired replay recovers distinct later requisitions while preserving the timed mode",async t=>{
  for (const mode of ["adaptive","exhaustive"] as const) {
    const store = new Store(":memory:");
    const calls:number[] = [];
    try {
      const start = performance.now();
      const result = await discover({store,mode,timeBudgetMs:2_000,context:noNetwork,
        sources:[source(async cursor=>job(cursor),4,cursor=>calls.push(cursor))]});
      const row = store.db.prepare("SELECT useful_match_count FROM discovery_runs WHERE id=?").get(result.id);
      assert.equal(result.status,"completed");
      assert.equal(row?.useful_match_count,mode==="adaptive"?1:4);
      assert.deepEqual(calls,mode==="adaptive"?[0]:[0,1,2,3]);
      t.diagnostic(`${mode}: ${calls.length} pulls, ${row?.useful_match_count} fresh strong, ${Math.round(performance.now()-start)} ms`);
    } finally {store.close();}
  }
});

test("the budget persists the next cursor and resume uses the original window and job identities",async()=>{
  const dir = mkdtempSync(join(tmpdir(),"diego-exhaustive-"));
  const path = join(dir,"campaign.sqlite");
  let store = new Store(path);
  const calls:{cursor:number;asOf?:string}[] = [];
  const old = new Date(Date.now()-8*86_400_000).toISOString();
  const future = new Date(Date.now()+86_400_000).toISOString();
  let stall = true;
  const fixture = source(async cursor=>{
    if (cursor===1 && stall) return new Promise<RawJob>(()=>{});
    return cursor===1 ? job(0) : job(cursor,cursor===2?old:cursor===3?future:undefined);
  },5,(cursor,asOf)=>calls.push({cursor,asOf}));
  try {
    const first = await discover({store,mode:"exhaustive",timeBudgetMs:300,context:noNetwork,sources:[fixture]});
    assert.equal(first.status,"partial");
    const before = store.discoveryRun(first.id) as any;
    assert.equal(before.exhaustive.stop,"budget");
    assert.ok(before.exhaustive.asOf);
    store.close();
    store = new Store(path);
    stall = false;
    const resumed = await discover({store,runId:first.id,resume:true,mode:"exhaustive",timeBudgetMs:2_000,context:noNetwork,sources:[fixture]});
    const after = store.discoveryRun(first.id) as any;
    assert.equal(resumed.id,first.id);
    assert.equal(resumed.status,"completed");
    assert.equal(after.exhaustive.asOf,before.exhaustive.asOf);
    assert.deepEqual(calls.map(call=>call.cursor),[0,1,1,2,3,4]);
    assert.equal(new Set(calls.map(call=>call.asOf)).size,1);
    assert.equal(after.useful_match_count,2);
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM jobs").get()?.n,4);
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

test("configured saturation requires several healthy pages with only previously seen vacancies",async()=>{
  const store = new Store(":memory:");
  const calls:number[] = [];
  const seen = [job(0),job(1),job(2)];
  const fixture = source(async cursor=>seen[cursor%seen.length],20,cursor=>calls.push(cursor));
  try {
    const result = await discover({store,mode:"exhaustive",exhaustiveLimits:{duplicatePages:3},
      timeBudgetMs:2_000,context:noNetwork,sources:[fixture]});
    assert.equal(result.status,"completed");
    const detail = store.discoveryRun(result.id) as any;
    assert.equal(detail.exhaustive.stop,"likely-saturated");
    assert.deepEqual(calls,[0,1,2,3,4,5]);
    assert.equal(detail.useful_match_count,3);
  } finally {store.close();}
});

test("a rate-limited search stays incomplete and resume respects Retry-After",async()=>{
  const store = new Store(":memory:");
  const calls:number[] = [];
  try {
    const fixture = source(async cursor=> {
      calls.push(cursor);
      throw new HttpError("Fixture rate limit",429,true,60_000);
    });
    const first = await discover({store,mode:"exhaustive",timeBudgetMs:1_000,sources:[fixture],context:noNetwork});
    const resumed = await discover({store,mode:"exhaustive",runId:first.id,resume:true,timeBudgetMs:1_000,sources:[fixture],context:noNetwork});
    const detail = store.discoveryRun(first.id) as any;
    assert.equal(first.status,"partial");
    assert.equal(resumed.status,"partial");
    assert.deepEqual(calls,[0]);
    assert.equal(detail.exhaustive.stop,"blocked");
    assert.match(detail.exhaustive.gaps[0].reason,/rate limit/);
  } finally {store.close();}
});

test("coverage addresses core sources before a bounded directory pass",async()=>{
  const store = new Store(":memory:");
  const calls:string[] = [];
  const finite = (id:string,kind:DiscoverySource["kind"],total:number):DiscoverySource => ({
    id,label:id,kind,license:"fixture",async discover(_context,cursor){
      calls.push(`${id}:${cursor}`);
      return {candidates:[],nextCursor:cursor+1,total};
    },
  });
  try {
    const result = await discover({store,mode:"exhaustive",timeBudgetMs:2_000,context:noNetwork,
      sources:[finite("directory","board-directory",10),finite("known-netherlands","board-directory",2),finite("national","job-feed",1)]});
    assert.equal(result.status,"completed");
    assert.deepEqual(calls,["known-netherlands:0","national:0","known-netherlands:1","directory:0","directory:1"]);
  } finally {store.close();}
});

test("a recent Greenhouse edit triggers a verified publication-date lookup for a strong match",async()=>{
  const store = new Store(":memory:");
  const calls:string[] = [];
  const fixture:DiscoverySource = {
    id:"known-netherlands",label:"Known boards",kind:"board-directory",license:"fixture",
    async discover() {return {nextCursor:1,total:1,candidates:[{sourceId:"known-netherlands",
      company:"Fixture",provider:"greenhouse",boardUrl:"https://job-boards.greenhouse.io/fixture"}]};},
  };
  const context:FetchContext = {...noNetwork,async fetchJson(url) {
    calls.push(url);
    return url.endsWith("/1") ? {first_published:job(1).postedAt}
      : {jobs:[{id:1,title:job(1).title,location:{name:job(1).location},absolute_url:job(1).url,
        content:job(1).description,updated_at:new Date().toISOString()}]};
  }};
  try {
    const result = await discover({store,mode:"exhaustive",timeBudgetMs:2_000,context,sources:[fixture]});
    assert.equal(result.status,"completed");
    const detail = store.discoveryRun(result.id) as any;
    assert.equal(detail.useful_match_count,1);
    assert.equal(detail.exhaustive.pendingDescriptions,0);
    assert.deepEqual(calls,["https://boards-api.greenhouse.io/v1/boards/fixture/jobs?content=true",
      "https://boards-api.greenhouse.io/v1/boards/fixture/jobs/1"]);
  } finally {store.close();}
});

test("enrichment can confirm a new vacancy initially missing its location and date",async()=>{
  const store = new Store(":memory:");
  const sample = job(1);
  const fixture = source(async()=>({...sample,description:undefined,location:"",postedAt:undefined}),1);
  const context:FetchContext = {...noNetwork,async fetchText() {
    return `<script type="application/ld+json">${JSON.stringify({
      "@type":"JobPosting",title:sample.title,description:sample.description,url:sample.url,
      datePosted:sample.postedAt,jobLocation:{address:{addressLocality:"Utrecht",addressCountry:"NL"}},
    })}</script>`;
  }};
  try {
    const result = await discover({store,mode:"exhaustive",timeBudgetMs:2_000,context,sources:[fixture]});
    assert.equal(result.status,"completed");
    const detail = store.discoveryRun(result.id) as any;
    assert.equal(detail.useful_match_count,1);
  } finally {store.close();}
});
