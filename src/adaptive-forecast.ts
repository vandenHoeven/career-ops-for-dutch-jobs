import { DISCOVERY_DURATIONS, type DiscoveryDurationMinutes } from "./adaptive-discovery.js";

export const ADAPTIVE_FORECAST_MODEL_VERSION = "fresh-strong-battery-v2";
export const ADAPTIVE_TARGET = "new-strong-posted-within-7-days";
export const ADAPTIVE_HISTORY_DAYS = 56;
export const REFILL_START_HOUR = 8;
export const REFILL_END_HOUR = 18;

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
const freshnessDays = 7;
const halfCaptureMinutes = 60;
const reliabilityRuns = 10;
const dispersion = 2;
const intervalLevel = .8;
const bestValueMatches = 5;
const bestValueProbability = 80;
const waitingMinimumGain = .5;
const waitingMinimumPercent = 20;
const round1 = (value: number) => Math.round(value * 10) / 10;
const amsterdamHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", hourCycle: "h23" });
const amsterdamSlot = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const amsterdamParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export interface AdaptiveRunEvidence {
  started_at: string;
  finished_at: string;
  duration_ms: number | null;
  time_budget_ms?: number | null;
  operations: number;
  failures: number;
  fresh_strong: number;
}

export interface AdaptiveCalibration {
  label: "early" | "calibrated";
  samples: number;
  coverage80: number | null;
}

export interface DailySupplyEvidence {
  weekdayRate: number;
  weekendRate: number;
  weekdayDays: number;
  weekendDays: number;
  observedVacancies: number;
  firstDay: string | null;
  lastDay: string | null;
  halfLifeDays: number;
}

export interface AdaptiveForecastEvidence {
  runs: AdaptiveRunEvidence[];
  calibration: AdaptiveCalibration;
  dailySupply?: DailySupplyEvidence;
}

export interface AdaptiveDurationForecast {
  durationMinutes: DiscoveryDurationMinutes;
  effectiveMinutes: number;
  captureFraction: number;
  expectedFreshStrongMatches: number;
  likelyRange: { lower: number; upper: number; level: .8 };
  probabilityAtLeastOne: number;
  probabilityAtLeastFive: number;
  expectedPerMinute: number;
  marginalMatches: number;
  marginalPerMinute: number;
  bestValue: boolean;
}

interface Run {
  startedAt: number;
  finishedAt: number;
  reliability: number;
  effectiveMinutes: number;
  found: number;
}

interface Arrivals {
  from: number;
  to: number;
  remaining: number;
}

interface LocalDate { year: number; month: number; day: number }
interface SupplySchedule extends DailySupplyEvidence { source: "historical-posting-dates" | "run-yield-fallback" }

const totalRemaining = (stock: Arrivals[]) => stock.reduce((total, batch) => total + batch.remaining, 0);
const capture = (effectiveMinutes: number) => 1 - Math.pow(.5, effectiveMinutes / halfCaptureMinutes);
const localDateKey = ({ year, month, day }: LocalDate) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const addLocalDays = (date: LocalDate, days: number): LocalDate => {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
};
const isWeekend = (date: LocalDate) => [0, 6].includes(new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay());

function partsAt(time: number): LocalDate & { hour: number; minute: number; second: number } {
  const parts = Object.fromEntries(amsterdamParts.formatToParts(time).filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}

function amsterdamInstant(date: LocalDate, hour: number): number {
  const target = Date.UTC(date.year, date.month - 1, date.day, hour);
  let guess = target;
  for (let iteration = 0; iteration < 3; iteration++) {
    const observed = partsAt(guess);
    const representedAsUtc = Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour, observed.minute, observed.second);
    guess += target - representedAsUtc;
  }
  return guess;
}

function refillBatches(schedule: SupplySchedule, from: number, to: number): Arrivals[] {
  if (to <= from) return [];
  const batches: Arrivals[] = [];
  let date = addLocalDays(partsAt(from), -1);
  const finalDate = addLocalDays(partsAt(to), 1);
  const maximumDays = Math.ceil((to - from) / dayMs) + 5;
  for (let count = 0; count < maximumDays && localDateKey(date) <= localDateKey(finalDate); count++, date = addLocalDays(date, 1)) {
    const windowStart = amsterdamInstant(date, REFILL_START_HOUR);
    const windowEnd = amsterdamInstant(date, REFILL_END_HOUR);
    const start = Math.max(from, windowStart);
    const end = Math.min(to, windowEnd);
    if (end <= start) continue;
    const dailyRate = isWeekend(date) ? schedule.weekendRate : schedule.weekdayRate;
    batches.push({ from: start, to: end, remaining: dailyRate * (end - start) / (windowEnd - windowStart) });
  }
  return batches;
}

export function scheduledRefillBetween(supply: Pick<DailySupplyEvidence, "weekdayRate" | "weekendRate">, from: number, to: number): number {
  const schedule: SupplySchedule = { ...supply, weekdayDays: 0, weekendDays: 0, observedVacancies: 0, firstDay: null, lastDay: null, halfLifeDays: 0, source: "historical-posting-dates" };
  return refillBatches(schedule, from, to).reduce((sum, batch) => sum + batch.remaining, 0);
}

function prepareRuns(rows: AdaptiveRunEvidence[], asOf: number): Run[] {
  return rows.flatMap(row => {
    const startedAt = Date.parse(row.started_at);
    const finishedAt = Date.parse(row.finished_at);
    if (!(startedAt >= asOf - ADAPTIVE_HISTORY_DAYS * dayMs && finishedAt >= startedAt && finishedAt <= asOf)) return [];
    if (!row.operations && !row.fresh_strong) return [];
    const elapsed = Number(row.duration_ms) > 0 ? Number(row.duration_ms) : finishedAt - startedAt;
    const budget = Number(row.time_budget_ms) > 0 ? Number(row.time_budget_ms) + 30_000 : Infinity;
    const reliability = row.operations ? Math.max(0, 1 - row.failures / row.operations) : 1;
    return [{ startedAt, finishedAt, reliability, found: row.fresh_strong,
      effectiveMinutes: Math.min(elapsed, budget) / minuteMs * reliability }];
  }).sort((a, b) => a.startedAt - b.startedAt || a.finishedAt - b.finishedAt);
}

function advanceStock(stock: Arrivals[], schedule: SupplySchedule, from: number, to: number): Arrivals[] {
  const cutoff = to - freshnessDays * dayMs;
  const remaining = stock.filter(batch => batch.to > cutoff).map(batch => {
    if (batch.from >= cutoff) return batch;
    return { ...batch, from: cutoff, remaining: batch.remaining * (batch.to - cutoff) / (batch.to - batch.from) };
  });
  return remaining.concat(refillBatches(schedule, Math.max(from, cutoff), to));
}

function replayRuns(runs: Run[], schedule: SupplySchedule, asOf: number) {
  let lastAt = (runs[0]?.startedAt ?? asOf) - freshnessDays * dayMs;
  let stock: Arrivals[] = [];
  for (const run of runs) {
    stock = advanceStock(stock, schedule, lastAt, Math.max(lastAt, run.startedAt));
    const fraction = capture(run.effectiveMinutes);
    stock = advanceStock(stock, schedule, Math.max(lastAt, run.startedAt), Math.max(lastAt, run.finishedAt));
    const available = totalRemaining(stock);
    if (available > 0 && run.found > 0) {
      const left = 1 - Math.min(fraction, run.found / available);
      stock = stock.map(batch => ({ ...batch, remaining: batch.remaining * left }));
    }
    lastAt = Math.max(lastAt, run.finishedAt);
  }
  return { stock, lastAt };
}

function fallbackSchedule(runs: Run[]): SupplySchedule {
  const empty = (rate: number): SupplySchedule => ({ weekdayRate: rate, weekendRate: rate, weekdayDays: 0, weekendDays: 0,
    observedVacancies: 0, firstDay: null, lastDay: null, halfLifeDays: 0, source: "run-yield-fallback" });
  const first=runs[0],last=runs.at(-1),found=runs.reduce((sum,run)=>sum+run.found,0);
  if(!first||!last||!found)return empty(0);
  const observedDays=Math.max(1,(last.finishedAt-first.startedAt)/dayMs+1);
  return empty(found/observedDays);
}

function supplySchedule(evidence: DailySupplyEvidence | undefined, runs: Run[]): SupplySchedule {
  if (!evidence || evidence.weekdayDays + evidence.weekendDays === 0) return fallbackSchedule(runs);
  const fallback = evidence.observedVacancies / Math.max(1, evidence.weekdayDays + evidence.weekendDays);
  return { ...evidence, weekdayRate: evidence.weekdayDays ? evidence.weekdayRate : fallback,
    weekendRate: evidence.weekendDays ? evidence.weekendRate : fallback, source: "historical-posting-dates" };
}

function countDistribution(mean: number) {
  const success = dispersion / (dispersion + mean);
  let probability = success ** dispersion;
  let cumulative = probability;
  let lower = 0;
  let upper = 0;
  const probabilityAtLeastOne = 1 - cumulative;
  let probabilityAtLeastFive = 0;
  for (let count = 1; count <= 4 || cumulative < .9; count++) {
    if (cumulative < .1) lower = count;
    if (cumulative < .9) upper = count;
    probability *= (count - 1 + dispersion) / count * (1 - success);
    cumulative += probability;
    if (count === 4) probabilityAtLeastFive = Math.max(0, 1 - cumulative);
  }
  return { lower, upper, probabilityAtLeastOne, probabilityAtLeastFive };
}

function prepareForecast({ runs, calibration, dailySupply }: AdaptiveForecastEvidence, asOf: number) {
  const history = prepareRuns(runs, asOf);
  const supply = supplySchedule(dailySupply, history);
  const recent = history.slice(-reliabilityRuns);
  const reliability = recent.length ? recent.reduce((sum, run) => sum + run.reliability, 0) / recent.length : 0;
  const { stock, lastAt } = replayRuns(history, supply, asOf);
  return { history, calibration, stock, lastAt, supply, reliability, reliabilitySamples: recent.length };
}

function forecastAt(selected: DiscoveryDurationMinutes, model: ReturnType<typeof prepareForecast>, asOf: number) {
  const { history, calibration, stock, lastAt, supply, reliability, reliabilitySamples } = model;
  const available = totalRemaining(advanceStock(stock, supply, lastAt, asOf));
  const durations: AdaptiveDurationForecast[] = [];
  let previousMinutes = 0;
  let previousMean = 0;
  for (const minutes of DISCOVERY_DURATIONS) {
    const effectiveMinutes = minutes * reliability;
    const captureFraction = capture(effectiveMinutes);
    const mean = available * captureFraction;
    const counts = countDistribution(mean);
    durations.push({ durationMinutes: minutes, effectiveMinutes, captureFraction, expectedFreshStrongMatches: round1(mean),
      likelyRange: { lower: counts.lower, upper: counts.upper, level: intervalLevel },
      probabilityAtLeastOne: round1(counts.probabilityAtLeastOne * 100),
      probabilityAtLeastFive: round1(counts.probabilityAtLeastFive * 100),
      expectedPerMinute: round1(mean / minutes), marginalMatches: round1(mean - previousMean),
      marginalPerMinute: round1((mean - previousMean) / (minutes - previousMinutes)), bestValue: false });
    previousMinutes = minutes;
    previousMean = mean;
  }
  const qualifying = durations.find(item => item.probabilityAtLeastFive >= bestValueProbability);
  const best = qualifying ?? durations[0];
  best.bestValue = true;
  const chosen = durations.find(item => item.durationMinutes === selected)!;
  const previous = history.at(-1);
  const local = partsAt(asOf);
  const todayRate = isWeekend(local) ? supply.weekendRate : supply.weekdayRate;
  return {
    forecast: {
      modelVersion: ADAPTIVE_FORECAST_MODEL_VERSION, durationMinutes: selected, target: ADAPTIVE_TARGET,
      targetDefinition: "Distinct newly discovered strong Netherlands jobs with a verified posting age of seven days or less.",
      durations, selectedForecast: chosen,
      expectedUsefulMatches: { point: chosen.expectedFreshStrongMatches, lower: chosen.likelyRange.lower, upper: chosen.likelyRange.upper },
      confidence: calibration.label === "calibrated" ? "calibrated" : "early estimate", calibration,
      trainingRuns: history.length,
      warnings: todayRate > 0 ? [] : ["The refill rate needs mature posting-date history or runs with observed fresh strong matches."],
      recencyWeights: { "0-7": 1, "8-30": 0, "31-60": 0, older: 0, unknown: 0 },
      battery: { available: round1(available), dailyRefill: round1(todayRate), weekdayRefill: round1(supply.weekdayRate),
        weekendRefill: round1(supply.weekendRate), refillWindow: { startHour: REFILL_START_HOUR, endHour: REFILL_END_HOUR, timeZone: "Europe/Amsterdam" },
        refillEvidence: { source: supply.source, weekdayDays: supply.weekdayDays, weekendDays: supply.weekendDays,
          observedVacancies: supply.observedVacancies, firstDay: supply.firstDay, lastDay: supply.lastDay, halfLifeDays: supply.halfLifeDays },
        freshnessDays, lastRun: previous ? { finishedAt: new Date(previous.finishedAt).toISOString(), found: previous.found } : null },
      explanation: { algorithm: "Scheduled vacancy battery model", historyDays: ADAPTIVE_HISTORY_DAYS, halfCaptureMinutes,
        reliability, reliabilitySamples, dispersion, bestValueMatches, bestValueProbability,
        bestValueReason: qualifying ? "probability" : "marginal-yield", waitingMinimumGain, waitingMinimumPercent },
    },
    best,
    bestMean: available * best.captureFraction,
  };
}

export type AdaptiveForecast = ReturnType<typeof forecastAt>["forecast"];

export function buildAdaptiveForecast(selected: DiscoveryDurationMinutes, evidence: AdaptiveForecastEvidence, asOf: number): AdaptiveForecast {
  return forecastAt(selected, prepareForecast(evidence, asOf), asOf).forecast;
}

export function buildAdaptiveForecastPreview(selected: DiscoveryDurationMinutes, evidence: AdaptiveForecastEvidence, asOf: number) {
  const model = prepareForecast(evidence, asOf);
  const current = forecastAt(selected, model, asOf);
  const times = [asOf];
  for (let time = (Math.floor(asOf / hourMs) + 1) * hourMs; times.length < 4; time += hourMs) {
    if (["08", "18"].includes(amsterdamHour.format(time))) times.push(time);
  }
  const forecasts = times.map((time, index) => index ? forecastAt(selected, model, time) : current);
  const firstWorthWaiting = forecasts.findIndex(({ bestMean }, index) => index > 0
    && bestMean >= current.bestMean + waitingMinimumGain
    && bestMean >= current.bestMean * (1 + waitingMinimumPercent / 100));
  const waitingOptions = times.map((time, index) => {
    const { best, forecast } = forecasts[index];
    return { hours: (time - asOf) / hourMs, startsAt: new Date(time).toISOString(),
      label: index ? amsterdamSlot.format(time) : "Now", bestDurationMinutes: best.durationMinutes,
      expectedFreshStrongMatches: best.expectedFreshStrongMatches, probabilityAtLeastFive: best.probabilityAtLeastFive,
      available: forecast.battery.available, recommended: index === Math.max(0, firstWorthWaiting) };
  });
  return { forecast: current.forecast, waitingOptions };
}

export type AdaptiveWaitingOption = ReturnType<typeof buildAdaptiveForecastPreview>["waitingOptions"][number];
