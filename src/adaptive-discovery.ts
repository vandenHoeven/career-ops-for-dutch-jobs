import type { DiscoveryCandidate } from "./types.js";

export const DISCOVERY_DURATIONS = [5, 10, 20, 30] as const;
export type DiscoveryDurationMinutes = typeof DISCOVERY_DURATIONS[number];
export const ADAPTIVE_STRATEGY_VERSION = 4;
export const ADAPTIVE_TARGETED_PULLS = 3;
export const ADAPTIVE_SEARCH_COOLDOWN_MS = 30 * 60_000;

export const ADAPTIVE_EXPLORATION_PRIOR_MS = 5 * 15_000;

export function validateDiscoveryDuration(value: unknown): DiscoveryDurationMinutes {
  const minutes = Number(value ?? 10);
  if (!DISCOVERY_DURATIONS.includes(minutes as DiscoveryDurationMinutes))
    throw Object.assign(new Error("Discovery duration must be 5, 10, 20, or 30 minutes"), { statusCode: 400 });
  return minutes as DiscoveryDurationMinutes;
}

export function discoveryArmId(candidate: Pick<DiscoveryCandidate,"sourceId"|"boardUrl"|"company"|"provider">): string {
  if ((candidate as DiscoveryCandidate).searchArmId) return (candidate as DiscoveryCandidate).searchArmId!;
  if (candidate.boardUrl) { try { const url=new URL(candidate.boardUrl);return `board:${url.origin}${url.pathname.replace(/\/$/,"")}`; } catch {/* fall through */} }
  return `feed:${candidate.sourceId}:${candidate.provider??"embedded"}`;
}

export function recencyReward(postedAt?: string, asOf = Date.now()): { reward:number; band:"0-7"|"8-30"|"31-60"|"older"|"unknown" } {
  if (!postedAt || !Number.isFinite(Date.parse(postedAt))) return { reward:0,band:"unknown" };
  const posted=Date.parse(postedAt);
  if(posted>asOf)return {reward:0,band:"unknown"};
  const days=(asOf-posted)/86_400_000;
  if(days<=7)return {reward:1,band:"0-7"};
  if(days<=30)return {reward:0,band:"8-30"};
  if(days<=60)return {reward:0,band:"31-60"};
  return {reward:0,band:"older"};
}

export interface AdaptiveEvidence { armId:string;sourceId:string;label:string;pulls:number;workerMs:number;reward:number;failures:number;duplicates:number;lastAt?:string; }
export interface AdaptiveRank extends AdaptiveEvidence {
  expectedRewardPerMinute: number;
  confidenceBonus: number;
  score: number;
  reason: string;
  evidence: "sparse" | "limited" | "established";
  adjustments: { hoursSincePull: number | null; recoveryHours: number; reliability: number; duplicateMultiplier: number; recoveryMultiplier: number };
}

export function rankAdaptiveArms(rows:AdaptiveEvidence[],now=Date.now()):AdaptiveRank[]{
  const totalPulls=rows.reduce((sum,row)=>sum+row.pulls,0),globalMs=rows.reduce((sum,row)=>sum+row.workerMs,0),globalReward=rows.reduce((sum,row)=>sum+row.reward,0),globalRate=globalReward/Math.max(60_000,globalMs);
  return rows.map(row=>{
    const priorReward=globalRate*ADAPTIVE_EXPLORATION_PRIOR_MS,rate=(row.reward+priorReward)/Math.max(1,row.workerMs+ADAPTIVE_EXPLORATION_PRIOR_MS),confidenceBonus=globalRate*Math.sqrt(2*Math.log(totalPulls+2)/(row.pulls+1));
    const failureRate=Math.min(1,row.failures/Math.max(1,row.pulls)),duplicateRate=Math.min(1,row.duplicates/Math.max(1,row.pulls));
    const recoveryHours = row.armId.startsWith("feed:") ? 6 : 24;
    const hoursSincePull = row.lastAt ? Math.max(0, (now - Date.parse(row.lastAt)) / 3_600_000) : null;
    const hours = hoursSincePull ?? 168;
    const reliability = 1 - failureRate;
    const duplicateMultiplier = Math.max(.15, 1 - duplicateRate);
    const recoveryMultiplier = Math.max(.15, 1 - Math.exp(-hours / recoveryHours));
    const score = Math.max(0, (rate + confidenceBonus) * reliability * duplicateMultiplier * recoveryMultiplier);
    const evidence:AdaptiveRank["evidence"]=row.pulls>=50?"established":row.pulls>=10?"limited":"sparse";
    const reason=evidence==="sparse"?"Exploration: limited evidence":failureRate>.2?"Deprioritized by failures":duplicateRate>.5?"Deprioritized by repeated results":hours<2?"Recently searched; yield has not recovered":"Strong recent-match efficiency";
    return {...row,expectedRewardPerMinute:Number((rate*60_000).toFixed(3)),confidenceBonus:Number((confidenceBonus*60_000).toFixed(3)),score:Number((score*60_000).toFixed(6)),reason,evidence,
      adjustments: { hoursSincePull, recoveryHours, reliability, duplicateMultiplier, recoveryMultiplier }};
  }).sort((a,b)=>b.score-a.score||a.armId.localeCompare(b.armId));
}
