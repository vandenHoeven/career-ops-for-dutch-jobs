import type { DiscoveryCandidate } from "./types.js";

export const DISCOVERY_DURATIONS = [5, 10, 20, 30] as const;
export type DiscoveryDurationMinutes = typeof DISCOVERY_DURATIONS[number];
export const ADAPTIVE_STRATEGY_VERSION = 4;
export const ADAPTIVE_FORECAST_MODEL_VERSION = "fresh-strong-7d-v3";
export const ADAPTIVE_TARGET = "new-strong-posted-within-7-days";
export const ADAPTIVE_TARGETED_PULLS = 3;
export const ADAPTIVE_SEARCH_COOLDOWN_MS = 30 * 60_000;

export const ADAPTIVE_HISTORY_DAYS = 56;
const saturationMinutes = 20;
const intervalLevel = .8;
const bestValueMatches = 5;
const bestValueProbability = 80;
const waitingMinimumGain = .5;
const waitingMinimumMultiplier = 1.2;
const explorationPriorMs = 5 * 15_000;
const amsterdamWeekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", weekday: "short" });
const round1 = (value: number) => Math.round(value * 10) / 10;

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

export interface AdaptiveDurationForecast {
  durationMinutes: DiscoveryDurationMinutes;
  effectiveMinutes: number;
  expectedFreshStrongMatches: number;
  likelyRange: { lower:number; upper:number; level:0.8 };
  probabilityAtLeastOne: number;
  probabilityAtLeastFive: number;
  expectedPerMinute: number;
  marginalMatches: number;
  marginalPerMinute: number;
  bestValue: boolean;
}

export function negativeBinomialCdf(maximum:number,mean:number,dispersion:number):number{
  if(maximum<0)return 0;
  if(mean<=0)return 1;
  const shape=Math.max(.5,dispersion),success=shape/(shape+mean),failure=1-success;
  let probability=Math.pow(success,shape),total=probability;
  for(let value=1;value<=maximum;value++){
    probability*=((value-1+shape)/value)*failure;
    total+=probability;
  }
  return Math.min(1,Math.max(0,total));
}

export function negativeBinomialQuantile(fraction:number,mean:number,dispersion:number):number{
  if(mean<=0)return 0;
  const shape=Math.max(.5,dispersion),success=shape/(shape+mean),failure=1-success;
  let probability=Math.pow(success,shape),total=probability,value=0;
  const ceiling=Math.max(100,Math.ceil(mean*20+100));
  while(total<fraction&&value<ceiling){value++;probability*=((value-1+shape)/value)*failure;total+=probability;}
  return value;
}

export function rankAdaptiveArms(rows:AdaptiveEvidence[],now=Date.now()):AdaptiveRank[]{
  const totalPulls=rows.reduce((sum,row)=>sum+row.pulls,0),globalMs=rows.reduce((sum,row)=>sum+row.workerMs,0),globalReward=rows.reduce((sum,row)=>sum+row.reward,0),globalRate=globalReward/Math.max(60_000,globalMs);
  return rows.map(row=>{
    const priorReward=globalRate*explorationPriorMs,rate=(row.reward+priorReward)/Math.max(1,row.workerMs+explorationPriorMs),confidenceBonus=globalRate*Math.sqrt(2*Math.log(totalPulls+2)/(row.pulls+1));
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

export interface AdaptiveRunEvidence {
  started_at: string;
  finished_at: string;
  duration_ms: number | null;
  operations: number;
  failures: number;
  fresh_strong: number;
}

export interface AdaptiveCalibration {
  label: "early" | "calibrated";
  samples: number;
  coverage80: number | null;
}

export interface AdaptiveForecastEvidence {
  arms: AdaptiveRank[];
  runs: AdaptiveRunEvidence[];
  calibration: AdaptiveCalibration;
}

export function buildAdaptiveForecast(selected: DiscoveryDurationMinutes, { arms, runs, calibration }: AdaptiveForecastEvidence, asOf: number) {
  const weekday = amsterdamWeekday.format(asOf);
  const elapsedMinutes = (row: AdaptiveRunEvidence) => {
    const elapsed = Number(row.duration_ms) > 0 ? Number(row.duration_ms) : Math.max(0, Date.parse(row.finished_at) - Date.parse(row.started_at));
    return Math.max(.25, elapsed / 60_000);
  };
  const reliability = (row: AdaptiveRunEvidence) => Math.max(.2, 1 - Math.min(1, row.failures / Math.max(1, row.operations)));
  const weights = runs.map(row => Math.pow(.5, Math.max(0, (asOf - Date.parse(row.started_at)) / 86_400_000) / ADAPTIVE_HISTORY_DAYS));
  let weightedFresh = 0, weightedEffectiveMinutes = 0, weightedReliability = 0, weightTotal = 0;
  runs.forEach((row, index) => {
    const weight = weights[index], available = reliability(row);
    weightedFresh += row.fresh_strong * weight;
    weightedEffectiveMinutes += elapsedMinutes(row) * available * weight;
    weightedReliability += available * weight;
    weightTotal += weight;
  });
  const observedReliability = weightTotal ? weightedReliability / weightTotal : .75;
  const baseRate = weightedEffectiveMinutes ? weightedFresh / weightedEffectiveMinutes : 0;
  const weekdayRows = runs.map((row, index) => ({ row, index })).filter(({ row }) => amsterdamWeekday.format(Date.parse(row.started_at)) === weekday);
  const weekdayFresh = weekdayRows.reduce((sum, { row, index }) => sum + row.fresh_strong * weights[index], 0);
  const weekdayMinutes = weekdayRows.reduce((sum, { row, index }) => sum + elapsedMinutes(row) * reliability(row) * weights[index], 0);
  const weekdayRate = weekdayMinutes ? weekdayFresh / weekdayMinutes : baseRate;
  const weekdayFactor = baseRate ? Math.max(.8, Math.min(1.2, (weekdayRate * weekdayRows.length + baseRate * 10) / (baseRate * (weekdayRows.length + 10)))) : 1;

  const previous = runs.at(-1);
  const hoursSincePrevious = previous ? Math.max(0, (asOf - Date.parse(previous.finished_at ?? previous.started_at)) / 3_600_000) : 168;
  const recoveryFactor = .7 + .3 * (1 - Math.exp(-hoursSincePrevious / 8));
  const previousRate = previous ? previous.fresh_strong / (elapsedMinutes(previous) * reliability(previous)) : baseRate;
  const previousFactor = baseRate ? Math.max(.8, Math.min(1.2, .9 + .1 * (previousRate / baseRate))) : 1;
  const provenArms = arms.filter(row => row.pulls > 0).slice(0, 8);
  const armWeight = provenArms.reduce((sum, row) => sum + Math.max(.05, row.expectedRewardPerMinute), 0);
  const sourceRecovery = armWeight ? provenArms.reduce((sum, row) => {
    const hours = row.lastAt ? Math.max(0, (asOf - Date.parse(row.lastAt)) / 3_600_000) : 168;
    const tau = /jobspy|linkedin/.test(row.sourceId) ? 6 : 24;
    return sum + Math.max(.05, row.expectedRewardPerMinute) * (1 - Math.exp(-hours / tau));
  }, 0) / armWeight : 1;
  const sourceAvailabilityFactor = Math.max(.65, Math.min(1.2, sourceRecovery / .75));
  const dispersion = Math.max(2, Math.min(20, runs.length / 2 || 2));

  const durations: AdaptiveDurationForecast[] = DISCOVERY_DURATIONS.map(minutes => {
    const effectiveMinutes = saturationMinutes * (1 - Math.exp(-minutes / saturationMinutes));
    const mean = Math.max(0, baseRate * effectiveMinutes * observedReliability * recoveryFactor * sourceAvailabilityFactor * weekdayFactor * previousFactor);
    return { durationMinutes: minutes, effectiveMinutes, expectedFreshStrongMatches: round1(mean),
      likelyRange: { lower: negativeBinomialQuantile(.1, mean, dispersion), upper: negativeBinomialQuantile(.9, mean, dispersion), level: intervalLevel },
      probabilityAtLeastOne: round1((1 - negativeBinomialCdf(0, mean, dispersion)) * 100),
      probabilityAtLeastFive: round1((1 - negativeBinomialCdf(bestValueMatches - 1, mean, dispersion)) * 100),
      expectedPerMinute: round1(mean / minutes), marginalMatches: 0, marginalPerMinute: 0, bestValue: false };
  });
  let priorPoint = 0, priorMinutes = 0;
  for (const item of durations) {
    item.marginalMatches = round1(item.expectedFreshStrongMatches - priorPoint);
    item.marginalPerMinute = round1(item.marginalMatches / (item.durationMinutes - priorMinutes));
    priorPoint = item.expectedFreshStrongMatches;
    priorMinutes = item.durationMinutes;
  }
  const qualifying = durations.find(item => item.probabilityAtLeastFive >= bestValueProbability);
  const best = qualifying ?? durations.reduce((winner, item) => item.marginalPerMinute > winner.marginalPerMinute ? item : winner, durations[0]);
  best.bestValue = true;
  const chosen = durations.find(item => item.durationMinutes === selected)!;
  const reasons = [previous ? `Last optimized run ended ${hoursSincePrevious < 1 ? `${Math.max(1, Math.round(hoursSincePrevious * 60))} minutes` : `${round1(hoursSincePrevious)} hours`} ago.` : 'No previous optimized run is available.'];
  if (provenArms.length) reasons.push(`The best known sources are ${Math.round(sourceRecovery * 100)}% recovered.`);
  reasons.push(weekdayRows.length >= 4 ? `${weekday} is based on ${weekdayRows.length} compatible run${weekdayRows.length === 1 ? '' : 's'}.` : 'Weekday adjustment is restrained until more compatible runs are observed.');

  return {
    modelVersion: ADAPTIVE_FORECAST_MODEL_VERSION, strategyVersion: ADAPTIVE_STRATEGY_VERSION, durationMinutes: selected, target: ADAPTIVE_TARGET,
    targetDefinition: 'Distinct newly discovered strong Netherlands jobs with a verified posting age of seven days or less.', durations, selectedForecast: chosen,
    expectedUsefulMatches: { point: chosen.expectedFreshStrongMatches, lower: chosen.likelyRange.lower, upper: chosen.likelyRange.upper },
    confidence: calibration.label === 'calibrated' ? 'calibrated' : 'early estimate', calibration, trainingRuns: runs.length,
    trainingPulls: arms.reduce((sum, row) => sum + row.pulls, 0), arms: arms.slice(0, 12), reasons,
    warnings: [runs.length ? 'Only metrics-v2+ expected-reward-per-second runs train this estimate.' : 'No compatible terminal runs yet; forecasts will remain near zero until evidence arrives.'],
    recencyWeights: { '0-7': 1, '8-30': 0, '31-60': 0, older: 0, unknown: 0 },
    diagnostics: { baseFreshStrongPerEffectiveMinute: round1(baseRate), observedReliability: round1(observedReliability * 100),
      recoveryFactor: round1(recoveryFactor), sourceAvailabilityFactor: round1(sourceAvailabilityFactor), weekday,
      weekdaySamples: weekdayRows.length, previousRunYieldFactor: round1(previousFactor) },
    explanation: { algorithm: 'Negative binomial count model', historyDays: ADAPTIVE_HISTORY_DAYS, halfLifeDays: ADAPTIVE_HISTORY_DAYS, saturationMinutes, dispersion,
      hoursSincePrevious: previous ? hoursSincePrevious : null, baseRate, observedReliability, recoveryFactor, sourceRecovery, sourceAvailabilityFactor,
      weekday, weekdaySamples: weekdayRows.length, weekdayFactor, previousRunYieldFactor: previousFactor, bestValueMatches, bestValueProbability,
      bestValueReason: qualifying ? 'probability' : 'marginal-yield', waitingMinimumGain, waitingMinimumPercent: Math.round((waitingMinimumMultiplier - 1) * 100),
      explorationPriorSeconds: explorationPriorMs / 1000, targetedPulls: ADAPTIVE_TARGETED_PULLS, searchCooldownMinutes: ADAPTIVE_SEARCH_COOLDOWN_MS / 60_000 },
  };
}

export type AdaptiveForecast = ReturnType<typeof buildAdaptiveForecast>;

export function buildAdaptiveWaitingOptions(current: AdaptiveForecast, evidence: AdaptiveForecastEvidence, asOf: number) {
  const rows = [{ hours: 0, label: 'Now' }, { hours: 6, label: 'In 6 hours' }, { hours: 12, label: 'In 12 hours' }, { hours: 24, label: 'Tomorrow' }].map(item => {
    const forecast = item.hours ? buildAdaptiveForecast(10, evidence, asOf + item.hours * 3_600_000) : current;
    const best = forecast.durations.find(row => row.bestValue)!;
    return { ...item, bestDurationMinutes: best.durationMinutes, expectedFreshStrongMatches: best.expectedFreshStrongMatches,
      probabilityAtLeastFive: best.probabilityAtLeastFive, recommended: false };
  });
  const now = rows[0];
  const material = rows.slice(1).filter(row => row.expectedFreshStrongMatches >= now.expectedFreshStrongMatches + waitingMinimumGain
    && row.expectedFreshStrongMatches >= now.expectedFreshStrongMatches * waitingMinimumMultiplier);
  const recommended = material.reduce<typeof now | undefined>((best, row) => !best || row.expectedFreshStrongMatches > best.expectedFreshStrongMatches ? row : best, undefined) ?? now;
  recommended.recommended = true;
  return rows;
}

export type AdaptiveWaitingOption = ReturnType<typeof buildAdaptiveWaitingOptions>[number];
