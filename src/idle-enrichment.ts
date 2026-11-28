import type { Store } from "./database.js";
import { enrichPendingJobs } from "./quality.js";

const idleDelayMs = 30_000;
const busyRetryDelayMs = 5_000;
const sqliteBusy = 5;

export interface IdleEnrichmentStatus {
  state: "idle" | "running" | "paused" | "waiting";
  activeBatch: number;
  lastStartedAt?: string;
  lastFinishedAt?: string;
  lastResult?: { processed: number; stored: number; skipped: number; failed: number; cancelled: number };
}

/** Processes persistent enrichment work only while discovery is idle. */
export function createIdleEnrichmentRunner(store: Store) {
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const status: IdleEnrichmentStatus = { state: "idle", activeBatch: 0 };

  const schedule = (delay: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), delay);
    timer.unref?.();
  };
  const run = async () => {
    if (stopped || controller) return;
    let delay = idleDelayMs;
    try {
      store.recoverStaleDiscoveryRuns();
      if (store.hasActiveDiscoveryRun()) {
        status.state = "paused";
        return;
      }
      const pending = store.eligibleEnrichmentCount();
      if (!pending) {
        status.state = store.pendingEnrichmentCount() ? "waiting" : "idle";
        return;
      }

      controller = new AbortController();
      status.state = "running";
      status.activeBatch = Math.min(20, pending);
      status.lastStartedAt = new Date().toISOString();
      status.lastResult = await enrichPendingJobs({ store, limit: 20, signal: controller.signal });

      if (stopped) return;
      if (store.hasActiveDiscoveryRun()) {
        status.state = "paused";
      } else {
        const coolingDown = !store.eligibleEnrichmentCount() && store.pendingEnrichmentCount();
        status.state = coolingDown ? "waiting" : "idle";
      }
      if (status.lastResult.processed) delay = 1_000;
    } catch (error) {
      // SQLite stores the primary result code in the low byte of extended codes.
      if (error instanceof Error && "errcode" in error && typeof error.errcode === "number" && (error.errcode & 0xff) === sqliteBusy) {
        delay = busyRetryDelayMs;
      } else if (!stopped && !controller?.signal.aborted) {
        console.error("Idle enrichment failed:", error);
      }
    } finally {
      if (controller) {
        status.lastFinishedAt = new Date().toISOString();
        controller = undefined;
        status.activeBatch = 0;
        if (status.state === "running") status.state = "idle";
      }
      schedule(delay);
    }
  };
  const pause = () => { status.state = "paused"; controller?.abort(new Error("Paused for discovery")); };
  const kick = () => {
    if (store.hasActiveDiscoveryRun()) { status.state="paused"; return {status:"paused" as const,eligibleCount:store.eligibleEnrichmentCount()}; }
    if (controller) return {status:"running" as const,eligibleCount:status.activeBatch};
    const eligibleCount=store.eligibleEnrichmentCount();
    if (!eligibleCount) { status.state=store.pendingEnrichmentCount()?"waiting":"idle";return {status:status.state,eligibleCount:0}; }
    schedule(0);return {status:"scheduled" as const,eligibleCount};
  };
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); controller?.abort(new Error("Server stopped")); };
  schedule(1_000);
  return { status: () => ({ ...status }), pause, kick, wake: () => schedule(0), stop };
}
