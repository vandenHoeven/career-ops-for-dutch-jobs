import type { ApplicationStage } from "./types.js";

export const FOLLOW_UP_TIME_ZONE = "Europe/Amsterdam";

export const FOLLOW_UP_THRESHOLDS: Partial<Record<ApplicationStage, number>> = {
  screening: 7,
  interview: 5,
  second_interview: 5,
  assessment: 7,
  offer: 3,
};

export interface FollowUpRecommendation {
  due_date: string;
  stage: ApplicationStage;
  threshold_business_days: number;
  overdue_business_days: number;
  reason: string;
}

type ApplicationTiming = {
  stage: ApplicationStage;
  stage_changed_at?: string | null;
  next_follow_up_at?: string | null;
  follow_up_recommendation_dismissed_at?: string | null;
};

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: FOLLOW_UP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function parts(value: Date): [number, number, number] {
  const values = Object.fromEntries(dateFormatter.formatToParts(value).map(part => [part.type, part.value]));
  return [Number(values.year), Number(values.month), Number(values.day)];
}

export function amsterdamDate(value = new Date()): string {
  const [year, month, day] = parts(value);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dateOnly(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : amsterdamDate(parsed);
}

function asUtcDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function isBusinessDay(value: Date): boolean {
  const day = value.getUTCDay();
  return day !== 0 && day !== 6;
}

export function addBusinessDays(value: string, days: number): string {
  const date = asUtcDate(value);
  for (let added = 0; added < days;) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (isBusinessDay(date)) added += 1;
  }
  return date.toISOString().slice(0, 10);
}

export function businessDaysAfter(value: string, through: string): number {
  const date = asUtcDate(value), end = asUtcDate(through);
  let count = 0;
  while (date < end) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date <= end && isBusinessDay(date)) count += 1;
  }
  return count;
}

export function followUpRecommendation(application: ApplicationTiming, now = new Date()): FollowUpRecommendation | null {
  const threshold = FOLLOW_UP_THRESHOLDS[application.stage];
  if (!threshold || application.next_follow_up_at || !application.stage_changed_at) return null;
  const changed = new Date(application.stage_changed_at);
  if (Number.isNaN(changed.getTime())) return null;
  const dismissed = application.follow_up_recommendation_dismissed_at
    ? new Date(application.follow_up_recommendation_dismissed_at)
    : null;
  if (dismissed && !Number.isNaN(dismissed.getTime()) && dismissed >= changed) return null;
  const dueDate = addBusinessDays(amsterdamDate(changed), threshold);
  const today = amsterdamDate(now);
  if (today < dueDate) return null;
  return {
    due_date: dueDate,
    stage: application.stage,
    threshold_business_days: threshold,
    overdue_business_days: businessDaysAfter(dueDate, today),
    reason: `No stage change for ${threshold} business days`,
  };
}

export function manualFollowUpIsDue(value: string | null | undefined, now = new Date()): boolean {
  const due = value ? dateOnly(value) : null;
  return Boolean(due && due <= amsterdamDate(now));
}
