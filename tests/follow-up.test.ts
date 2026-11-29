import test from "node:test";
import assert from "node:assert/strict";
import { addBusinessDays, businessDaysAfter, followUpRecommendation, manualFollowUpIsDue } from "../src/follow-up.js";

test("recommended follow-up thresholds count Amsterdam business days", () => {
  assert.equal(addBusinessDays("2026-11-20", 7), "2026-12-01", "weekends are skipped");
  assert.equal(addBusinessDays("2026-03-27", 1), "2026-03-30", "DST weekend does not alter the date");
  assert.equal(businessDaysAfter("2026-12-01", "2026-12-07"), 4);

  const due = followUpRecommendation({ stage: "screening", stage_changed_at: "2026-11-20T12:00:00Z" }, new Date("2026-12-01T12:00:00Z"));
  assert.deepEqual(due, {
    due_date: "2026-12-01",
    stage: "screening",
    threshold_business_days: 7,
    overdue_business_days: 0,
    reason: "No stage change for 7 business days",
  });
});

test("recommendations respect stage eligibility, manual reminders, and dismissal", () => {
  const now = new Date("2026-12-10T12:00:00Z"), changed = "2026-11-20T12:00:00Z";
  assert.equal(followUpRecommendation({ stage: "applied", stage_changed_at: changed }, now), null);
  assert.equal(followUpRecommendation({ stage: "interview", stage_changed_at: changed, next_follow_up_at: "2026-12-12" }, now), null);
  assert.equal(followUpRecommendation({ stage: "interview", stage_changed_at: changed, follow_up_recommendation_dismissed_at: "2026-11-21T12:00:00Z" }, now), null);
  assert.ok(followUpRecommendation({ stage: "offer", stage_changed_at: changed, follow_up_recommendation_dismissed_at: "2026-11-19T12:00:00Z" }, now));
  assert.equal(followUpRecommendation({ stage: "assessment" }, now), null, "legacy records without stage history are not inferred");
  assert.equal(manualFollowUpIsDue("2026-12-10", now), true);
  assert.equal(manualFollowUpIsDue("2026-12-11", now), false);
});
