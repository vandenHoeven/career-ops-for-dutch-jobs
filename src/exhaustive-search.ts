import type { DiscoverySource, DiscoverySourceArm, ProfileConfig } from "./types.js";

export const DEFAULT_EXHAUSTIVE_MINUTES = 60;
export const MAX_SESSION_PULLS = 2_000;
export const DIRECTORY_BATCHES = 2;
const LOW_YIELD_PAGES = 3;

export interface ExhaustiveLimits { duplicatePages:number; directoryBatches:number; }
export function exhaustiveLimits(values?: Partial<ExhaustiveLimits>): ExhaustiveLimits {
  const duplicatePages = values?.duplicatePages ?? LOW_YIELD_PAGES;
  const directoryBatches = values?.directoryBatches ?? DIRECTORY_BATCHES;
  if (!Number.isInteger(duplicatePages) || duplicatePages<2 || duplicatePages>10 ||
      !Number.isInteger(directoryBatches) || directoryBatches<1 || directoryBatches>20) {
    throw Object.assign(new Error("Set 2–10 duplicate pages and 1–20 directory batches"),{statusCode:400});
  }
  return {duplicatePages,directoryBatches};
}

export function exhaustiveDuration(value: unknown): number {
  const minutes = value ?? DEFAULT_EXHAUSTIVE_MINUTES;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
    throw Object.assign(new Error("Exhaustive Search requires a session budget from 1 to 180 minutes"), {statusCode:400});
  }
  return minutes;
}

export interface SearchUnit {
  sourceId: string;
  arm?: DiscoverySourceArm;
  directory: boolean;
  cursor: number;
  pulls: number;
  duplicatePages: number;
  repeatedPages?: number;
  signature?: string;
  retryAt?: number;
  failures?: number;
  status: "pending" | "exhausted" | "capped" | "low-yield" | "directory-budget";
  issue?: string;
}

export interface ExhaustiveCheckpoint {
  asOf: string;
  profile: ProfileConfig;
  units: SearchUnit[];
  sourceRetryAt: Record<string, number>;
  limits?: ExhaustiveLimits;
  stop?: "coverage-complete" | "coverage-limited" | "likely-saturated" | "budget" | "blocked" | "cancelled";
}

export async function planExhaustive(
  profile: ProfileConfig, sources: DiscoverySource[], asOf: string, directoryCursor: (id:string) => number,
  limits?: ExhaustiveLimits,
): Promise<ExhaustiveCheckpoint> {
  const units: SearchUnit[] = [];
  for (const source of sources) {
    const directory = source.kind === "board-directory" && !["benchmark-employers","known-netherlands"].includes(source.id);
    try {
      const arms = await source.listArms?.();
      for (const arm of arms?.length ? arms : [undefined]) {
        units.push({sourceId:source.id,arm,directory,cursor:directory ? directoryCursor(source.id) : 0,
          pulls:0,duplicatePages:0,status:"pending"});
      }
    } catch (error) {
      units.push({sourceId:source.id,directory,cursor:0,pulls:0,duplicatePages:0,status:"pending",
        issue:error instanceof Error ? error.message : String(error)});
    }
  }
  return {asOf,profile,units,sourceRetryAt:{},limits};
}

export function selectExhaustiveUnit(checkpoint: ExhaustiveCheckpoint, now: number): SearchUnit | undefined {
  const pending = checkpoint.units.filter(unit => unit.status === "pending");
  const core = pending.filter(unit => !unit.directory);
  const available = (core.length ? core : pending).filter(unit =>
    (unit.retryAt ?? 0) <= now && (checkpoint.sourceRetryAt[unit.sourceId] ?? 0) <= now);
  return available.sort((a,b) => a.pulls-b.pulls)[0];
}

export function finishExhaustivePull(
  unit:SearchUnit, page:{nextCursor:number; total?:number; end?:string; candidates:number; added:number; signature?:string},
  limits:ExhaustiveLimits=exhaustiveLimits(),
) {
  unit.pulls++;
  unit.retryAt = undefined;
  unit.failures = 0;
  unit.issue = undefined;
  unit.repeatedPages = page.signature && page.signature === unit.signature ? (unit.repeatedPages??0)+1 : 0;
  if (page.end === "provider-cap") unit.status = "capped";
  else if (page.end === "end-of-results" || page.end === "no-results" ||
    (page.total !== undefined && page.nextCursor >= page.total)) unit.status = "exhausted";
  else if (page.nextCursor <= unit.cursor || unit.repeatedPages >= 2) {
    unit.status = "capped";
    unit.issue = "Provider page repeated or cursor did not advance";
  } else if (unit.directory && unit.pulls >= limits.directoryBatches) unit.status = "directory-budget";
  else if (unit.arm && page.candidates > 0) {
    unit.duplicatePages = page.added === 0 && !unit.repeatedPages ? unit.duplicatePages+1 : 0;
    if (unit.duplicatePages >= limits.duplicatePages) unit.status = "low-yield";
  }
  if (unit.status === "pending" || page.nextCursor > unit.cursor) unit.cursor = page.nextCursor;
  unit.signature = page.signature;
}
