import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { enrichJob } from "../src/enrichment.js";
import { profileFingerprint, scoreJob } from "../src/scoring.js";
import { evaluateJob } from "../src/core.js";
import { validateAiAssessment } from "../src/ai-scoring.js";
import { Store } from "../src/database.js";
import { loadProfile } from "../src/config.js";
import { processJob } from "../src/processing.js";
import type { JobPosting, ProfileConfig } from "../src/types.js";

const profile: ProfileConfig = { country: "Netherlands", countryAliases: ["netherlands", "amsterdam"], remoteAliases: [], roleFamilies: { research: ["researcher"] }, excludeTitleTerms: ["intern"], expiryAfterMissedScans: 3, technicalEvidenceTerms: { research: ["python", "statistics"] }, preferredRoleFamilies: ["research"], skills: [{ term: "python", weight: 5 }], desiredSeniority: ["mid"], preferredLocations: ["amsterdam"], locationPenalties: { amsterdam: 10 }, preferredWorkArrangements: ["hybrid"], dealBreakers: ["unpaid"] };
const base: any = { company: "Acme", title: "Researcher", location: "Amsterdam", description: "Use Python and statistics to build models", url: "https://example.com/job", roleFamily: "research", workArrangement: "hybrid", raw: {} };

test("rules scoring is deterministic, explainable and enforces hard exclusions", () => {
  const first = scoreJob(base, profile), second = scoreJob(base, profile);
  assert.equal(first.score, second.score); assert.ok(first.score > 60); assert.deepEqual(first.breakdown.matchedSkills, ["python"]);
  const penalties=first.ledger.components.find(component=>component.key==="penalties");assert.equal(penalties?.awarded,-10);assert.match(penalties?.explanation??"",/Location penalty: −10 for amsterdam/);assert.equal(evaluateJob(base,profile).matchState,"strong","location ranking penalties do not redefine strong-match eligibility");
  assert.equal(scoreJob({ ...base, title: "Research Intern" }, profile).rejected, "Excluded title term: intern");
  assert.equal(scoreJob({ ...base, title: "AI Engineering Manager" }, { ...profile, excludedSeniority: ["senior"] }).rejected, "Excluded seniority: senior");
  assert.equal(profileFingerprint(profile), profileFingerprint({ ...profile }));
});

test("scoring v6 preserves unknown date evidence and exposes exact arithmetic", () => {
  const result = scoreJob({ ...base, postedAt: undefined }, profile);
  assert.equal(result.ledger.version, "6");
  assert.equal(result.ledger.components.reduce((sum, component) => sum + Math.max(0, component.maximum), 0), 100);
  const freshness = result.ledger.components.find(component => component.key === "freshness");
  assert.equal(freshness?.awarded, 2);
  assert.match(freshness?.explanation ?? "", /not supplied/i);
  const senior = scoreJob({ ...base, title: "Senior Researcher" }, profile);
  assert.equal(senior.ledger.hardExcluded, false);
  assert.ok(senior.score > 0, "senior exclusion follows profile settings");
  assert.equal(scoreJob({ ...base, postedAt: "2099-01-01" }, profile).ledger.components.find(component => component.key === "freshness")?.awarded, 2);
  assert.deepEqual(scoreJob({ ...base, description: "What you will do: use CPython. About us: we teach Python." }, profile).ledger.matchedSkills, []);
});

test("applied AI and decision analytics distinguish job duties from generic titles and company boilerplate", async () => {
  const profile = await loadProfile();
  const job = { company: "Example", title: "LLM Engineer", location: "Utrecht", url: "https://example.test/jobs/a", raw: {} };
  for (const title of ["LLM Engineer", "NLP Engineer", "Ingenieur Computervisie", "AI Onderzoeker"]) {
    const match = evaluateJob({ ...job, title }, profile);
    assert.equal(match.roleFamily, "ai-engineer");
    assert.equal(match.matchState, "strong");
  }
  for (const title of ["Forecasting Analyst", "Voorspellingsanalist", "Simulatie Engineer"]) {
    assert.equal(evaluateJob({ ...job, title }, profile).roleFamily, "decision-analytics");
  }
  const title = "Prijsanalist";
  const vague = evaluateJob({ ...job, title, description: "About us: we build prijsmodellen with Python and statistics." }, profile);
  assert.equal(vague.matchState, "possible");
  assert.equal(vague.evidence?.confirmedFit, undefined);
  const description = "Jouw werkzaamheden: je bouwt prijsmodellen met Python en SQL voor Nederlandse winkels.";
  assert.equal(evaluateJob({ ...job, title, description }, profile).evidence?.confirmedFit, true);
  assert.equal(evaluateJob({ ...job, title, description, location: "Remote, Europe" }, profile).evidence, null);
  assert.equal(evaluateJob({ ...job, title, description, countryCode: "DE" }, profile).matchState, "excluded");
  assert.equal(evaluateJob({ ...job, title: "Senior LLM Engineer" }, profile).matchState, "excluded");
});

test("a corroborated description can outrank a weaker exact title and survive a listing refresh", async () => {
  const profile = await loadProfile(), store = new Store(":memory:");
  const job = { company: "Example", title: "Technical Specialist", location: "Utrecht", url: "https://example.test/jobs/a", raw: {} };
  const description = "What you will do: build large language models with Python, SQL, statistics and optimization. "
    + "You will evaluate results with the applied team and deploy the resulting systems for customers.";
  const ids = (rows: unknown[]) => rows.map(row => (row as { id: string }).id);
  try {
    store.startRun("scoring");
    const options = { store, profile, sourceId: "test", provider: "browser" as const, scanId: "scoring" };
    const confirmed = processJob({ ...job, description, structuredRoleTerms: ["AI"] }, options);
    const exact = processJob({ ...job, title: "AI Engineer", url: "https://example.test/jobs/b" }, options);
    const uncertain = processJob({ ...job, title: "Technical Analyst", url: "https://example.test/jobs/c", location: "Europe" }, options);
    store.db.prepare("UPDATE jobs SET overall_score=99 WHERE id=?").run(uncertain.id!);
    assert.equal(confirmed.decision.evidence?.confirmedFit, true);
    assert.equal(confirmed.decision.roleFamily, "ai-engineer");
    assert.equal(exact.decision.matchState, "strong");
    assert.deepEqual(ids(store.jobs()), [confirmed.id, exact.id, uncertain.id]);
    assert.deepEqual(ids((store.overview() as any).sections.needsReview), [exact.id]);

    const refreshed = processJob(job, { ...options, enrichmentStatus: "pending", candidate: { sourceId: "test", company: job.company } });
    assert.equal(refreshed.id, confirmed.id);
    assert.equal(refreshed.decision.evidence?.confirmedFit, true);
    assert.equal(store.pendingEnrichmentCount(), 0);
    assert.equal(store.jobCount({ q: "large language models Utrecht" }), 1);
  } finally { store.close(); }
});

test("enrichment prefers public JobPosting data and fails softly", async () => {
  const result = await enrichJob({ ...base, description: undefined }, { fetchJson: async () => ({}), fetchText: async () => `<script type="application/ld+json">{"@type":"JobPosting","description":"${"Build statistical Python systems. ".repeat(8)}"}</script>` });
  assert.equal(result.status, "complete"); assert.match(result.job.description!, /statistical Python/);
  const failed = await enrichJob({ ...base, description: undefined }, { fetchJson: async () => ({}), fetchText: async () => { throw new Error("blocked"); } });
  assert.equal(failed.status, "failed"); assert.equal(failed.error, "blocked");
});

test("AI assessments require validated structured output", () => {
  assert.equal(validateAiAssessment({ score: 81.2, rationale: "Strong fit", strengths: ["Python"], concerns: [], missingInformation: [] }).score, 81);
  assert.throws(() => validateAiAssessment({ score: 120, rationale: "bad", strengths: [], concerns: [], missingInformation: [] }));
});

test("application stage dates follow actual moves and survive notes and reminder edits", t => {
  const dir = mkdtempSync(join(tmpdir(), "diego-quality-")), store = new Store(join(dir, "test.sqlite"));
  const start = new Date("2026-11-20T12:00:00Z");
  const day = 86_400_000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  try {
    store.startRun("run"); const job: JobPosting = { ...base, id: "aaaaaaaaaaaaaaaaaaaaaaaa", provider: "greenhouse", sourceId: "fixture", canonicalUrl: base.url, roleFamily: "research", matchEvidence: { roleFamily: "research", roleTerm: "researcher", locationTerm: "amsterdam" }, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), status: "active" };
    store.upsertJob(job, "bbbbbbbbbbbbbbbbbbbbbbbb", "run");
    store.upsertApplication(job.id, { stage: "saved", notes: "Interesting" });
    t.mock.timers.tick(day);
    const applied = new Date().toISOString();
    store.upsertApplication(job.id, { stage: "applied", notes: "Sent" });
    const current = () => store.applications()[0] as { stage: string; stage_changed_at: string | null; applied_at: string; next_follow_up_at: string | null };
    assert.equal(current().stage_changed_at, applied);

    t.mock.timers.tick(day);
    store.upsertApplication(job.id, { stage: "interview" });
    assert.equal(current().stage_changed_at, new Date().toISOString());
    t.mock.timers.tick(day);
    const movedBack = new Date().toISOString();
    store.upsertApplication(job.id, { stage: "applied" });
    t.mock.timers.tick(day);
    store.upsertApplication(job.id, { notes: "Recruiter replied", nextFollowUpAt: "2026-11-28" });
    assert.equal(current().stage, "applied");
    assert.equal(current().stage_changed_at, movedBack);
    assert.equal(current().applied_at, applied);
    assert.equal(current().next_follow_up_at, "2026-11-28");
    assert.equal(store.applicationHistory(job.id).length, 4);
    assert.equal((store.job(job.id) as any).review_state, "reviewed");

    store.db.prepare("DELETE FROM application_transitions WHERE job_id=?").run(job.id);
    assert.equal(current().stage_changed_at, null);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("follow-up recommendations can be dismissed and reset on the next stage", t => {
  const dir = mkdtempSync(join(tmpdir(), "diego-follow-up-")), store = new Store(join(dir, "test.sqlite"));
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-02T12:00:00Z") });
  try {
    store.startRun("run");
    const job: JobPosting = { ...base, id: "cccccccccccccccccccccccc", provider: "greenhouse", sourceId: "fixture", canonicalUrl: base.url, roleFamily: "research", matchEvidence: { roleFamily: "research", roleTerm: "researcher", locationTerm: "amsterdam" }, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), status: "active" };
    store.upsertJob(job, "dddddddddddddddddddddddd", "run");
    store.upsertApplication(job.id, { stage: "screening" });
    t.mock.timers.tick(9 * 86_400_000);
    assert.equal((store.applications()[0] as any).follow_up_recommendation?.due_date, "2026-11-11");
    assert.equal((store.stats() as any).followUpsDue, 1);
    store.upsertApplication(job.id, { dismissFollowUpRecommendation: true });
    assert.equal((store.applications()[0] as any).follow_up_recommendation, null);
    store.upsertApplication(job.id, { notes: "Still waiting" });
    assert.equal((store.applications()[0] as any).follow_up_recommendation, null, "ordinary edits preserve dismissal");
    store.upsertApplication(job.id, { stage: "offer" });
    t.mock.timers.tick(5 * 86_400_000);
    assert.ok((store.applications()[0] as any).follow_up_recommendation, "a stage change starts a fresh recommendation window");
    store.upsertApplication(job.id, { nextFollowUpAt: "2026-11-20" });
    assert.equal((store.applications()[0] as any).follow_up_recommendation, null, "manual dates are authoritative");
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
