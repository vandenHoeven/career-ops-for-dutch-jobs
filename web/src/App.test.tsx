import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import App,{countdownSeconds} from "./AppV2";
import { rankAdaptiveArms } from "../../src/adaptive-discovery.js";
import { buildAdaptiveForecast } from "../../src/adaptive-forecast.js";

const forecastRows=[5,10,20,30].map((durationMinutes,index)=>({durationMinutes,expectedFreshStrongMatches:index+1,likelyRange:{lower:index,upper:index+3,level:.8},probabilityAtLeastOne:50+index*10,probabilityAtLeastFive:10+index*25,expectedPerMinute:.3,marginalMatches:1,marginalPerMinute:.2,bestValue:durationMinutes===20}));
const preview = {
  forecast: {
    durations: forecastRows, confidence: "early estimate", trainingRuns: 8,
    battery: { available: 6, dailyRefill: 2 }, warnings: ["Evidence is still sparse."],
  },
  waitingOptions: [
    { hours: 0, startsAt: "2026-11-28T13:00:00.000Z", label: "Now", bestDurationMinutes: 20, expectedFreshStrongMatches: 3, available: 6 },
    { hours: 4, startsAt: "2026-11-28T17:00:00.000Z", label: "Sat 18:00", bestDurationMinutes: 20, expectedFreshStrongMatches: 4, available: 7 },
  ],
  sources: [{ armId: "feed:linkedin-guest:embedded", label: "LinkedIn Guest", reason: "Strong recent-match efficiency", evidence: "limited", expectedRewardPerMinute: 1.25 }],
};

describe("discovery countdown",()=>{
  it("keeps moving from the deadline when the API fallback is stale",()=>{
    const deadline="2026-11-16T15:30:00.000Z";
    expect(countdownSeconds(deadline,1473,Date.parse("2026-11-16T15:05:27.000Z"))).toBe(1473);
    expect(countdownSeconds(deadline,1473,Date.parse("2026-11-16T15:05:28.000Z"))).toBe(1472);
  });
});
const response=(value:any,status=200)=>Promise.resolve({ok:status>=200&&status<300,status,json:()=>Promise.resolve(value)});

describe("dashboard routes",()=>{
  for(const [path,label] of [["/","Overview"],["/jobs","Jobs"],["/applications","Applications"],["/employers","Employers"],["/discovery?tab=sources","Source health"],["/discovery","Discovery"],["/analytics","Search performance"],["/settings","Settings"]])it(`renders ${label}`,()=>{vi.stubGlobal("fetch",vi.fn(()=>new Promise(()=>{})));const html=renderToString(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);expect(html).toContain("Diego");expect(html).toContain(label)});

  it.each(["paged", "continuous"])("opens a matching application and restores the %s Jobs list", async mode => {
    const tracked = { id: "tracked", company: "Example", title: "Data Analyst", stage: "rejected" };
    const other = { ...tracked, id: "other", title: "Data Engineer", stage: "saved" };
    const job = {
      id: "discovered", company: "Example B.V.", title: "Data Analyst",
      applicationMatches: [
        { ...tracked, employerMatch: "employer", sameTitle: true },
        { ...other, employerMatch: "employer", sameTitle: false },
      ],
    };
    const fetch = vi.fn((path: string) => {
      if (path.startsWith("/api/v1/jobs?")) return response({ items: [job], total: 70 });
      if (path === "/api/v1/jobs/tracked") return response({ ...tracked, application: { stage: tracked.stage } });
      if (path === "/api/v1/jobs/tracked/trace") return response({ dates: [], observations: [], enrichmentEvents: [] });
      return response({ items: [] });
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      const path = "/jobs?view=active&company=Example&" + (mode === "continuous" ? "size=continuous" : "page=1");
      sessionStorage.removeItem("jobs:loaded");
      await act(async () => root.render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>));
      if (mode === "continuous") {
        const more = Array.from(node.querySelectorAll("button")).find(button => button.textContent === "Load 50 more")!;
        await act(async () => more.click());
      }
      const cell = node.querySelector(".application-matches")!;
      expect(cell.querySelector("summary")?.textContent).toBe("+1 more");
      await act(async () => cell.querySelector("summary")!.click());
      expect(cell.querySelector("details")?.open).toBe(true);
      expect(cell.querySelector('a[href="/jobs/other"]')?.textContent).toContain("Same employer");
      const link = cell.querySelector<HTMLAnchorElement>('a[href="/jobs/tracked"]')!;
      expect(link.textContent).toContain("Potential duplicate job");
      expect(link.textContent).toContain("Rejected");
      await act(async () => link.click());
      expect(fetch.mock.calls.some(([path]) => path === "/api/v1/jobs/discovered")).toBe(false);
      expect(node.textContent).toContain("Status history");
      const back = Array.from(node.querySelectorAll("button")).find(button => button.textContent?.includes("Back"))!;
      await act(async () => back.click());
      if (mode === "paged") expect(node.textContent).toContain("Page 2 of 2");
      const listRequest = fetch.mock.calls.filter(([path]) => path.startsWith("/api/v1/jobs?")).at(-1)![0];
      expect(listRequest).toContain("company=Example");
      expect(listRequest).toContain("includeApplicationMatches=true");
      expect(listRequest).toContain(mode === "continuous" ? "limit=100" : "offset=50");
      expect(sessionStorage.getItem("jobs:focus")).toBe(job.id);
    } finally {
      await act(async () => root.unmount());
      sessionStorage.removeItem("jobs:loaded");
      sessionStorage.removeItem("jobs:focus");
    }
  });

  it("compares timed runs and opens the selected source breakdown", async () => {
    const older = { id: "old", started_at: "2026-11-20T10:00:00Z", status: "completed",
      time_budget_ms: 300_000, duration_ms: 240_000, useful_match_count: 2, new_strong_count: 3, metrics_version: 1 };
    const latest = { ...older, id: "latest", started_at: "2026-11-21T10:00:00Z", time_budget_ms: 600_000,
      duration_ms: 600_000, useful_match_count: 3, metrics_version: 2 };
    const fetch = vi.fn((path: string) => {
      if (path === "/api/v1/discovery/runs") return response({ items: [{ ...latest, id: "active", status: "running" }, latest, older] });
      if (path === "/api/v1/discovery/runs/old") return response({ ...older,
        sources: [{ source_id: "feed", label: "Test feed", returned_count: 20, duplicate_count: 6, processed_candidates: 12, useful_match_count: 2, pull_errors: 1, collection_errors: 2 }] });
      if (path.includes("/runs/old/trace")) return response({ items: [
        { sequence: 1, level: "info", event_type: "adaptive-source-exhausted", message: "Feed cooling down", metadata: { reason: "cooling-down" } },
        { sequence: 2, level: "error", event_type: "adaptive-source-failed", message: "Feed timed out" },
      ], nextAfter: 2, droppedCount: 0 });
      if (path.startsWith("/api/v1/jobs?")) return response({ items: [], total: 7 });
      if (path.includes("/discovery/status")) return response({ active: false, run: null });
      if (path === "/api/v1/coverage/trace") return response({ rejectionReasons: [], enrichment: [] });
      if (path === "/api/v1/coverage/benchmark") return response({ byRegion: [], bySector: [], bySize: [], byOwnership: [] });
      return response({ items: [] });
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/analytics"]}><App /></MemoryRouter>));
      expect(node.textContent).toContain("7 jobs");
      expect(fetch.mock.calls.some(([path]) => path.startsWith("/api/v1/jobs?reviewState=new&status=active&locationAccess=easy&matchState=strong"))).toBe(true);
      const rows = Array.from(node.querySelectorAll("tbody tr"));
      expect(rows).toHaveLength(2);
      expect(rows[0].children[4].textContent).toBe("0.30");
      expect(rows[1].children[4].textContent).toBe("0.50");
      await act(async () => rows[1].querySelector("a")!.click());
      expect(node.textContent).toContain("Test feed");
      expect(node.textContent).toContain("1 search · 2 collection");
      expect(node.textContent).toContain("Feed cooling down");
      expect(node.textContent).toContain("Feed timed out");
      expect(node.textContent).toContain("legacy duplicate counting");
    } finally { await act(async () => root.unmount()); }
  });

  it("starts Employers with recent matches and lets the user broaden the list", async () => {
    const fetch = vi.fn((path: string) => {
      if (path.startsWith("/api/v1/employers?")) return response({
        total: 1, items: [{ id: "company", canonical_name: "Example", profile_matches_30d: 2, vacancies_30d: 4 }],
      });
      if (path === "/api/v1/employers/company") return response({
        canonical_name: "Example", jobs: [{ id: "job", title: "Data Scientist", status: "active" }],
        boards: [{ id: "board", board_url: "https://example.test/careers", status: "healthy" }],
        observations: [], attempts: [],
      });
      return response({ active: false, run: null });
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/employers"]}><App /></MemoryRouter>));
      const employerRequests = () => fetch.mock.calls.map(([path]) => path).filter((path) => path.startsWith("/api/v1/employers?"));
      expect(employerRequests().at(-1)).toContain("sort=matches");
      expect(employerRequests().at(-1)).toContain("matches=true");
      expect(node.querySelector('a[href="/employers/company"]')?.textContent).toBe("Example");
      await act(async () => node.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
      expect(employerRequests().at(-1)).not.toContain("matches=true");
      await act(async () => node.querySelector<HTMLAnchorElement>('a[href="/employers/company"]')!.click());
      expect(node.querySelector('a[href="/jobs/job"]')?.textContent).toBe("Data Scientist");
      expect(node.querySelector('a[href="https://example.test/careers"]')).toBeTruthy();
      expect(node.querySelector("details")?.open).toBe(false);
    } finally { await act(async () => root.unmount()); }
  });

  it("opens Jobs with the new strong easy-to-reach review queue",async()=>{
    const requests:string[]=[];
    vi.stubGlobal("fetch",vi.fn((input:unknown)=>{requests.push(String(input));return response(String(input).includes("/discovery/status")?{active:false,run:null}:{items:[],total:0})}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);
    await act(async()=>{root.render(<MemoryRouter initialEntries={["/jobs"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});
    const jobsRequest=requests.find(url=>url.includes("/api/v1/jobs?"))!;
    expect(jobsRequest).toContain("reviewState=new");expect(jobsRequest).toContain("status=active");expect(jobsRequest).toContain("locationAccess=easy");expect(jobsRequest).toContain("matchState=strong");
    expect(node.querySelector(".quick-views .active")?.textContent).toBe("New matches");expect(node.querySelector(".location-focus .active")?.textContent).toBe("Easy");
    await act(async()=>root.unmount());
  });

  it("links Overview Needs review to the same queue",async()=>{
    const overview={stats:{needsReview:0,savedPreparing:0,recentlyApplied:0,followUpsDue:0},sections:{needsReview:[],saved:[],followUps:[],recentlyApplied:[]},recentJobs:[],recentRuns:[]};
    vi.stubGlobal("fetch",vi.fn((input:unknown)=>response(String(input).includes("/api/v1/overview")?overview:{active:false,run:null})));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);
    await act(async()=>{root.render(<MemoryRouter initialEntries={["/"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});
    const link=Array.from(node.querySelectorAll<HTMLAnchorElement>(".inbox-section a")).find(item=>item.closest(".inbox-section")?.textContent?.includes("Needs review"))!;
    expect(link.getAttribute("href")).toBe("/jobs?view=new&reviewState=new&status=active&locationAccess=easy&matchState=strong");
    await act(async()=>root.unmount());
  });

  it("places manual vacancy collection on Discovery",()=>{vi.stubGlobal("fetch",vi.fn(()=>new Promise(()=>{})));const html=renderToString(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>);expect(html).toContain("Add a vacancy by URL");expect(html).toContain("Add &amp; save")});

  it("shows timed adaptive controls and their freshness objective",async()=>{
    vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input),value=url.includes("/plan")?preview:url.includes("/status")?{active:false,run:null}:url.includes("/enrichment/queue")?{summary:{eligibleNow:0,coolingDown:0},runnerStatus:{state:"idle",activeBatch:0}}:{items:[]};return response(value)}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);await act(async()=>{root.render(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});
    expect(node.textContent).toContain("Choose processing time");expect(node.textContent).toContain("5 minutes");expect(node.textContent).toContain("30 minutes");expect(node.textContent).toContain("fresh strong");expect(node.textContent).toContain("Best value");expect(node.textContent).toContain("LinkedIn Guest");expect(node.textContent).toContain("1.25 fresh strong/min");expect(node.textContent).not.toContain("Candidate budget");await act(async()=>root.unmount());
  });

  it("switches durations and opens the algorithm dialog without making another request", async () => {
    const asOf = Date.parse("2026-11-28T13:00:00Z");
    const example = buildAdaptiveForecast(10, {
      runs: [], calibration: { label: "early", samples: 0, coverage80: null },
    }, asOf);
    const sources = rankAdaptiveArms([{ armId: "source:linkedin-guest", sourceId: "linkedin-guest", label: "LinkedIn Guest", pulls: 8, failures: 1, duplicates: 2, workerMs: 120_000, reward: 3 }], asOf);
    const explained = { ...preview, sources, scheduler: { explorationPriorSeconds: 75, targetedPulls: 3, searchCooldownMinutes: 30 },
      generatedAt: new Date(asOf).toISOString(), forecast: { ...example, durations: forecastRows.map(row => ({ ...row, effectiveMinutes: row.durationMinutes / 2, captureFraction: .5 })) } };
    const requests = vi.fn((input: unknown) => response(String(input).includes("/plan") ? explained : { items: [] }));
    vi.stubGlobal("fetch", requests);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.body.appendChild(document.createElement("div")), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/discovery"]}><App /></MemoryRouter>));
      const radio = node.querySelectorAll<HTMLInputElement>('input[name="duration"]')[2];
      await act(async () => radio.click());
      expect(node.querySelector('.adaptive-forecast article strong')?.textContent).toBe("~3");
      const dialog = node.querySelector("dialog")!;
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
      const trigger = node.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
      await act(async () => trigger.click());
      expect(dialog.open).toBe(true);
      expect(dialog.textContent).toContain("20 minutes · 3 expected fresh strong matches");
      expect(dialog.textContent).toContain("Scheduled vacancy battery model");
      expect(dialog.textContent).toContain("Weekday refill");
      expect(node.querySelector('[aria-label="Source ranking"] details')?.textContent).toContain("8 pulls");
      expect(document.activeElement?.textContent).toBe("Close");
      await act(async () => { dialog.dispatchEvent(new Event("cancel", { cancelable: true })); });
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(trigger);
      expect(requests.mock.calls.filter(([input]) => String(input).includes("/plan"))).toHaveLength(1);
      expect(requests.mock.calls.some(([input]) => String(input).endsWith("/runs/none"))).toBe(false);
    } finally { await act(async () => root.unmount()); node.remove(); }
  });

  it("offers retry after eight seconds without disabling discovery", async () => {
    vi.useFakeTimers();
    let plans = 0, firstSignal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn((input: unknown, options?: RequestInit) => {
      if (!String(input).includes("/plan")) return response({ items: [] });
      if (++plans === 1) { firstSignal = options?.signal; return new Promise(() => {}); }
      return response(preview);
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/discovery"]}><App /></MemoryRouter>));
      expect(node.textContent).toContain("Loading forecast");
      expect(Array.from(node.querySelectorAll("button")).find(button => button.textContent?.includes("Start 10-minute"))?.disabled).toBe(false);
      await act(async () => vi.advanceTimersByTimeAsync(8_000));
      expect(firstSignal?.aborted).toBe(true);
      expect(node.textContent).toContain("The forecast request timed out.");
      expect(node.textContent).not.toContain("Loading forecast");
      const retry = Array.from(node.querySelectorAll("button")).find(button => button.textContent === "Retry")!;
      await act(async () => retry.click());
      expect(plans).toBe(2);
      expect(node.textContent).toContain("~2 fresh strong");
    } finally { await act(async () => root.unmount()); vi.useRealTimers(); }
  });

  it("refreshes the forecast when a run finishes and retains the previous estimate if refresh fails", async () => {
    vi.useFakeTimers();
    let checks = 0, plans = 0;
    const active = { id: "finishing", status: "running", adaptive: { remainingSeconds: 60 } };
    vi.stubGlobal("fetch", vi.fn((input: unknown) => {
      const url = String(input);
      if (url.includes("/status")) return response(++checks === 1 ? { active: true, run: active } : { active: false, run: null });
      if (url.includes("/plan")) return ++plans === 1 ? response(preview) : response({ error: "Evidence unavailable" }, 500);
      return response({ items: [] });
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/discovery"]}><App /></MemoryRouter>));
      expect(plans).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(plans).toBe(2);
      expect(node.textContent).toContain("Evidence unavailable Showing the last forecast.");
      expect(node.textContent).toContain("~2 fresh strong");
    } finally { await act(async () => root.unmount()); vi.useRealTimers(); }
  });

  it("starts discovery with duration only and renders the live scheduler",async()=>{
    let startBody:any,started=false;const running={id:"run-1",status:"running",phase:"processing",phase_message:"Adaptive processing",processed_count:6,useful_match_count:2,recent_7_count:1,recent_30_count:1,recent_60_count:0,unknown_date_count:1,weighted_reward:1.4,adaptive:{durationMinutes:10,remainingSeconds:420,currentConcurrency:6,deadlineAt:"2026-11-13T12:00:00.000Z",pulls:[{started_at:"2026-11-13",label:"Indeed",returned:10,eligible:4,duration_ms:500}]},active_tasks:[]};
    vi.stubGlobal("fetch",vi.fn((input:any,init?:RequestInit)=>{const url=String(input);if(url.includes("/plan"))return new Promise(()=>{});if(url.endsWith("/api/v1/discovery")&&init?.method==="POST"){startBody=JSON.parse(String(init.body));started=true;return response({id:"run-1",status:"starting"},202)}const value=url.includes("/runs/run-1/trace")?{items:[],nextAfter:0,droppedCount:0}:url.includes("/runs/run-1")?running:url.includes("/status")?{active:started,run:started?running:null}:url.includes("/enrichment/queue")?{summary:{eligibleNow:0,coolingDown:0},runnerStatus:{state:"idle"}}:{items:[]};return response(value)}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);await act(async()=>{root.render(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});const button=Array.from(node.querySelectorAll("button")).find(item=>item.textContent?.includes("Start 10-minute"))!;await act(async()=>{button.click();await new Promise(resolve=>setTimeout(resolve,20))});
    expect(startBody).toEqual({durationMinutes:10});expect(node.textContent).toContain("Adaptive processing");expect(node.textContent).toContain("6 adaptive workers");expect(node.textContent).toContain("2 fresh strong matches ≤7 days");expect(node.textContent).toContain("Recent scheduler decisions");expect(node.textContent).toContain("Indeed");await act(async()=>root.unmount());
  });

  it("starts Exhaustive Search with its own default budget",async()=>{
    let requestBody:unknown;
    vi.stubGlobal("fetch",vi.fn((input:unknown,init?:RequestInit)=>{
      const url = String(input);
      if (url.endsWith("/api/v1/discovery") && init?.method==="POST") {
        requestBody=JSON.parse(String(init.body));
        return response({id:"exhaustive-fixture",status:"starting",mode:"exhaustive"},202);
      }
      if (url.includes("/plan")) return new Promise(()=>{});
      return response(url.endsWith("/status")?{active:false,run:null}:{items:[]});
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    const node=document.createElement("div"),root=createRoot(node);
    try {
      await act(async()=>root.render(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>));
      const modes=node.querySelector("select")!;
      await act(async()=>{
        modes.value="exhaustive";
        modes.dispatchEvent(new Event("change",{bubbles:true}));
      });
      const start=Array.from(node.querySelectorAll("button")).find(button=>button.textContent==="Start Exhaustive Search")!;
      await act(async()=>start.click());
      expect(requestBody).toEqual({mode:"exhaustive",durationMinutes:60});
    } finally {await act(async()=>root.unmount());}
  });

  it("keeps the discovery banner visible while navigating through Advanced to Search Performance",async()=>{
    const running={id:"run-global",status:"running",phase:"processing",processed_count:8,new_strong_count:2,adaptive:{remainingSeconds:180}};
    vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input);if(url.includes("/discovery/status"))return response({active:true,run:running});if(url.includes("/api/v1/jobs"))return response({items:[],total:0});if(url.includes("/api/v1/stats"))return response({total:0,companies:0,failures:0,duplicates:0,byRole:[]});if(url.includes("/api/v1/coverage"))return response({byProvider:[]});return response({items:[]})}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);await act(async()=>{root.render(<MemoryRouter initialEntries={["/jobs"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});
    const banner=node.querySelector<HTMLAnchorElement>(".discovery-running-banner")!;expect(banner).toBeTruthy();expect(banner.getAttribute("href")).toBe("/discovery");expect(banner.textContent).toContain("8 processed");expect(banner.textContent).toContain("2 new strong");expect(banner.textContent).not.toContain("Cancel");
    const advanced=node.querySelector<HTMLAnchorElement>('aside a[href="/advanced"]')!;
    expect(node.querySelector('aside a[href="/employers"], aside a[href="/analytics"]')).toBeNull();
    await act(async()=>{advanced.click();await new Promise(resolve=>setTimeout(resolve,20))});
    expect(node.querySelector('.advanced-tabs a[href="/employers"]')?.textContent).toBe("Employers");
    const analytics=node.querySelector<HTMLAnchorElement>('.advanced-tabs a[href="/analytics"]')!;
    await act(async()=>{analytics.click();await new Promise(resolve=>setTimeout(resolve,20))});expect(node.querySelector("h1")?.textContent).toBe("Search performance");expect(node.querySelector(".discovery-running-banner")?.textContent).toContain("Discovery running");await act(async()=>root.unmount());
  });

  it("removes the discovery banner after the run finishes",async()=>{
    vi.useFakeTimers();let activeChecks=0;const running={id:"run-finishing",status:"running",phase:"processing",processed_count:3,new_strong_count:1,adaptive:{remainingSeconds:30}};
    vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input);if(url.includes("/discovery/status")){const run=activeChecks++===0?running:null;return response({active:Boolean(run),run})}if(url.includes("/api/v1/jobs"))return response({items:[],total:0});return response({items:[]})}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);
    try{await act(async()=>{root.render(<MemoryRouter initialEntries={["/jobs"]}><App/></MemoryRouter>);await vi.advanceTimersByTimeAsync(0)});expect(node.querySelector(".discovery-running-banner")).toBeTruthy();await act(async()=>{await vi.advanceTimersByTimeAsync(2000)});expect(node.querySelector(".discovery-running-banner")).toBeNull();await act(async()=>root.unmount())}finally{vi.useRealTimers()}
  });

  it("shows enrichment status and allows manually running due work",async()=>{
    let processCalls=0;vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input);if(url.includes("/enrichment/queue/process")){processCalls++;return response({status:"scheduled",eligibleCount:3},202)}const value=url.includes("/plan")?preview:url.includes("/status")?{active:false,run:null}:url.includes("/enrichment/queue")?{summary:{eligibleNow:3,coolingDown:7},runnerStatus:{state:"waiting"}}:{items:[]};return response(value)}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);await act(async()=>{root.render(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});expect(node.textContent).toContain("waiting");expect(node.textContent).toContain("3 ready");const button=Array.from(node.querySelectorAll("button")).find(item=>item.textContent==="Run due now")!;await act(async()=>{button.click();await new Promise(resolve=>setTimeout(resolve,10))});expect(processCalls).toBe(1);expect(node.textContent).toContain("Starting 3 due descriptions.");await act(async()=>root.unmount());
  });

  it("labels adaptive history outcomes and source yield without an ambiguous slash",async()=>{
    const history={id:"history-1",status:"completed",display_status:"Completed",started_at:"2026-11-13T10:00:00Z",time_budget_ms:300000,processed_count:12,queued_count:12,new_strong_count:3,useful_match_count:2,weighted_reward:1.4,error_count:0,metrics_version:2,selection_policy_label:"Adaptive time window",completion_summary:"5 minutes · 3 new strong · 2 reward-eligible · 1.4 weighted reward",status_reasons:[]},detail={...history,sources:[{source_id:"jobspy-indeed",label:"Indeed · Netherlands · data analyst",pulls:2,returned_count:18,queued_count:7,duplicate_count:11,acquisition_ms:16000,processed_candidates:7,jobs_fetched:7,new_strong_count:3,useful_match_count:2,weighted_reward:1.4}]};
    vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input),value=url.includes("/runs/history-1")?detail:url.endsWith("/discovery/runs")?{items:[history]}:url.includes("/plan")?preview:url.includes("/status")?{active:false,run:null}:url.includes("/enrichment/queue")?{summary:{eligibleNow:0,coolingDown:0},runnerStatus:{state:"idle"}}:{items:[]};return response(value)}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);await act(async()=>{root.render(<MemoryRouter initialEntries={["/discovery"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,25))});expect(node.textContent).toContain("5 minutes · 2 fresh strong (≤7 days) · 3 strong total");expect(node.textContent).toContain("Unique queued");expect(node.textContent).toContain("True duplicates");expect(node.textContent).not.toContain("5 min / 1.4");await act(async()=>root.unmount());
  });

  it("renders the exact application workflow and collapsible outcomes",async()=>{
    localStorage.clear();
    const items=[
      {job_id:"a",title:"Researcher",company:"Acme",stage:"interview",document_count:0},
      {job_id:"b",title:"Engineer",company:"Beta",stage:"second_interview",document_count:1},
      {job_id:"c",title:"Lead",company:"Gamma",stage:"hired",document_count:2},
      {job_id:"d",title:"Analyst",company:"Delta",stage:"rejected",document_count:0},
      {job_id:"e",title:"Scientist",company:"Echo",stage:"withdrawn",document_count:0},
    ];
    vi.stubGlobal("fetch",vi.fn((input:any)=>{const url=String(input);if(url.endsWith("/api/v1/applications"))return response({items});if(url.includes("/discovery/status"))return response({active:false,run:null});return response({items:[]})}));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);const node=document.createElement("div"),root=createRoot(node);
    await act(async()=>{root.render(<MemoryRouter initialEntries={["/applications"]}><App/></MemoryRouter>);await new Promise(resolve=>setTimeout(resolve,20))});
    expect(Array.from(node.querySelectorAll(".kanban>section>header h2")).map(item=>item.textContent)).toEqual(["Saved","Preparing","Applied","Screening","First interview","Second interview","Assessment","Offer","Rejected","Withdrawn"]);
    expect(node.querySelector('[data-stage="interview"]')?.textContent).toContain("First interview");expect(node.querySelector('[data-stage="second_interview"]')?.textContent).toContain("Second interview");expect(node.querySelector('[data-stage="offer"]')?.textContent).toContain("Hired");
    const rejected=node.querySelector<HTMLElement>('[data-stage="rejected"]')!,collapse=node.querySelector<HTMLButtonElement>('button[aria-label="Collapse Rejected"]')!;await act(async()=>{collapse.click();await new Promise(resolve=>setTimeout(resolve,0))});expect(rejected.classList.contains("collapsed")).toBe(true);expect(JSON.parse(localStorage.getItem("application-closed-columns")??"{}").rejected).toBe(true);
    await act(async()=>root.unmount());
  });

  it("shows the latest stage date after board moves and keeps reminders in the table", async () => {
    let item = { job_id: "a", title: "Researcher", company: "Acme", stage: "applied", document_count: 0,
      stage_changed_at: "2026-11-21T12:00:00Z", applied_at: "2026-11-21T12:00:00Z", next_follow_up_at: "2026-11-29T12:00:00Z" };
    const legacy = { ...item, job_id: "b", title: "Analyst", stage: "saved", stage_changed_at: null };
    const moves: string[] = [];
    const transitionDates = ["2026-11-24T12:00:00Z", "2026-11-27T12:00:00Z"];
    vi.stubGlobal("fetch", vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/applications")) return response({ items: [item, legacy] });
      if (url.endsWith("/api/v1/jobs/a/application") && init?.method === "PATCH") {
        const { stage } = JSON.parse(String(init.body));
        item = { ...item, stage, stage_changed_at: transitionDates[moves.length] };
        moves.push(stage);
      }
      return response({ items: [] });
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    const card = (stage: string) => node.querySelector(`[data-stage="${stage}"] .application-card`)!;
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/applications"]}><App /></MemoryRouter>));
      expect(card("applied").textContent).toContain("Moved to Applied");
      expect(card("applied").textContent).not.toContain("Follow-up");
      expect(card("saved").textContent).toContain("Stage date unavailable");

      let dragged = "";
      const dataTransfer = { setData: (_type: string, id: string) => { dragged = id; }, getData: () => dragged };
      const drag = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
      await act(async () => {
        card("applied").dispatchEvent(drag("dragstart"));
        node.querySelector('[data-stage="screening"]')!.dispatchEvent(drag("drop"));
      });
      expect(card("screening").querySelector("time")?.dateTime).toBe(transitionDates[0]);

      const select = card("screening").querySelector("select")!;
      await act(async () => { select.value = "interview"; select.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(moves).toEqual(["screening", "interview"]);
      expect(card("interview").textContent).toContain("Moved to First interview");
      expect(card("interview").querySelector("time")?.dateTime).toBe(transitionDates[1]);

      const table = Array.from(node.querySelectorAll("button")).find(button => button.textContent === "Table")!;
      await act(async () => table.click());
      expect(node.querySelector(".application-table")?.textContent).toContain("Follow-up");
      expect(node.querySelector(".application-table")?.textContent).toContain("29 Nov");
    } finally { await act(async () => root.unmount()); }
  });

  it("shows recommended follow-up actions and sends set and dismiss updates", async () => {
    const updates: any[] = [];
    const item = { job_id: "a", title: "Researcher", company: "Acme", stage: "screening", document_count: 0, stage_changed_at: "2026-11-10T12:00:00Z", follow_up_recommendation: { due_date: "2026-11-19", stage: "screening", threshold_business_days: 7, overdue_business_days: 6, reason: "No stage change for 7 business days" } };
    vi.stubGlobal("fetch", vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/applications")) return response({ items: [item] });
      if (url.endsWith("/api/v1/jobs/a/application") && init?.method === "PATCH") updates.push(JSON.parse(String(init.body)));
      if (url.includes("/discovery/status")) return response({ active: false, run: null });
      return response({});
    }));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const node = document.createElement("div"), root = createRoot(node);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/applications"]}><App /></MemoryRouter>));
      expect(node.querySelector(".follow-up-recommendation")?.textContent).toContain("6 business days overdue");
      await act(async () => Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Set for today")!.click());
      await act(async () => Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent === "Dismiss")!.click());
      expect(updates[0].nextFollowUpAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(updates[1]).toEqual({ dismissFollowUpRecommendation: true });
    } finally { await act(async () => root.unmount()); }
  });
});
