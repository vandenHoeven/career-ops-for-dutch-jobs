import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadDiegoProfile, loadProfile } from "../src/config.js";
import { createDashboardApi } from "../src/dashboard-api.js";
import { dashboardSettings } from "../src/dashboard-settings.js";
import { Store } from "../src/database.js";
import { processJob } from "../src/processing.js";
import { roleSearches } from "../src/role-search.js";
import type { RawJob } from "../src/types.js";

test("settings keep both profiles and the application history, and roll back failed reclassification", async t => {
  const folder = mkdtempSync(join(tmpdir(), "career-ops-settings-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "workspace.sqlite");
  const store = new Store(path);
  const diego = await loadDiegoProfile();
  const job: RawJob = {
    title: "Data Scientist", company: "Example", location: "Amsterdam", url: "https://example.com/vacancies/1",
    description: "Python, SQL, machine learning and statistics.", raw: {},
  };
  store.startRun("fixture", "fixture");
  const { id } = processJob(job, { store, profile: diego, sourceId: "fixture", provider: "greenhouse", scanId: "fixture" });
  assert.ok(id);
  store.upsertApplication(id, { stage: "saved", notes: "Keep this note" });
  const initialJob = store.job(id) as { overall_score: number; profile_fingerprint: string };
  const server = createDashboardApi(store);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/v1`;
    const put = (change: object) => fetch(`${base}/settings`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(change),
    });
    const initial = await dashboardSettings(store);
    assert.equal(initial.showWelcome, true);
    assert.equal(initial.mode, "diego");
    assert.deepEqual(initial.profiles.diego, diego);
    assert.equal(initial.profiles.custom.locationPreferences, undefined);
    const custom = {
      ...initial.profiles.custom,
      preferredRoleFamilies: ["data-science"],
      dealBreakers: ["statistics"],
      skills: [{ term: "SQL", weight: 5 }],
    };
    const change = { revision: initial.revision, mode: "custom", profile: custom, completeWelcome: true };
    assert.equal((await put({ ...change, profile: { ...custom, preferredRoleFamilies: [] } })).status, 400);
    store.startDiscoveryRun("settings-test-discovery", undefined, 10, undefined, "fresh");
    assert.equal((await put(change)).status, 409);
    store.interruptDiscoveryRun("settings-test-discovery");
    store.db.exec("CREATE TRIGGER reject_settings BEFORE UPDATE ON dashboard_profile BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END");
    assert.equal((await put(change)).status, 500);
    assert.equal((await dashboardSettings(store)).revision, initial.revision);
    assert.equal((store.job(id) as typeof initialJob).profile_fingerprint, initialJob.profile_fingerprint);
    store.db.exec("DROP TRIGGER reject_settings");

    const response = await put(change);
    assert.equal(response.status, 200);
    const saved = await response.json() as typeof initial & { updated: number };
    assert.equal(saved.showWelcome, false);
    assert.equal(saved.updated, 1);
    assert.equal(saved.easyQueue, false);
    assert.equal((store.job(id) as typeof initialJob).overall_score, 0);
    assert.deepEqual([...new Set(roleSearches(await loadProfile(store.db)).map(search => search.roleFamily))], ["data-science"]);
    assert.equal((await put(change)).status, 409);
    const restored = await put({ revision: saved.revision, mode: "diego" });
    assert.equal(restored.status, 200);
    assert.equal((store.job(id) as typeof initialJob).overall_score, initialJob.overall_score);
    assert.deepEqual(await loadProfile(store.db), diego);
    assert.equal((store.applications()[0] as { notes: string }).notes, "Keep this note");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
  const reopened = new Store(path);
  try {
    const settings = await dashboardSettings(reopened);
    assert.equal(settings.mode, "diego");
    assert.equal(settings.showWelcome, false);
    assert.deepEqual(settings.profiles.custom.skills, [{ term: "SQL", weight: 5 }]);
  } finally {
    reopened.close();
  }
});

test("a database from before Settings opens in Diego mode without a welcome redirect", async () => {
  const folder = mkdtempSync(join(tmpdir(), "career-ops-existing-"));
  const path = join(folder, "workspace.sqlite");
  const old = new Store(path);
  old.db.exec("DROP TABLE dashboard_profile");
  old.close();
  const upgraded = new Store(path);
  try {
    const settings = await dashboardSettings(upgraded);
    assert.equal(settings.mode, "diego");
    assert.equal(settings.showWelcome, false);
    assert.deepEqual(await loadProfile(upgraded.db), await loadDiegoProfile());
  } finally {
    upgraded.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
