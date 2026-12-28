// ABOUTME: Tests for the per-date poll intervals and the urgency ordering of candidate polls.
// ABOUTME: Covers relative overdue-ness, never-polled dates, ties, and not-yet-due dates.
import { describe, it, expect } from "vitest";
import { pollIntervalMinutes, orderByUrgency } from "./poll-priority";

const NOW = Date.parse("2027-06-08T14:00:00Z");
const poll = (id: string, dayOffset: number, minutesAgo: number | null) => ({
  id,
  dayOffset,
  lastPolledMs: minutesAgo === null ? 0 : NOW - minutesAgo * 60_000,
});
const orderedIds = (polls: ReturnType<typeof poll>[]) => orderByUrgency(polls, NOW).map((p) => p.id);

describe("pollIntervalMinutes", () => {
  it("lengthens with distance from today", () => {
    expect([0, 1, 2, 7, 8, 13].map(pollIntervalMinutes)).toEqual([2.5, 5, 30, 30, 60, 60]);
  });
});

describe("orderByUrgency", () => {
  it("ranks by how many of its own intervals each poll has waited", () => {
    expect(
      orderedIds([
        poll("today, 2 intervals", 0, 5),
        poll("tomorrow, 4 intervals", 1, 20),
        poll("day 5, 3 intervals", 5, 90),
        poll("day 9, 1 interval", 9, 60),
      ])
    ).toEqual(["tomorrow, 4 intervals", "day 5, 3 intervals", "today, 2 intervals", "day 9, 1 interval"]);
  });

  it("ranks the longest-waiting course first within one date", () => {
    expect(orderedIds([poll("fresh", 0, 5), poll("stale", 0, 50)])).toEqual(["stale", "fresh"]);
  });

  it("puts never-polled dates ahead of anything polled in the last day, nearest date first", () => {
    expect(
      orderedIds([
        poll("today, polled a day ago", 0, 24 * 60),
        poll("day 9, never", 9, null),
        poll("tomorrow, never", 1, null),
        poll("day 3, never", 3, null),
      ])
    ).toEqual(["tomorrow, never", "day 3, never", "day 9, never", "today, polled a day ago"]);
  });

  it("keeps the given order for ties", () => {
    expect(
      orderedIds([
        poll("day 2 a", 2, 60),
        poll("day 2 b", 2, 60),
        poll("day 3 a", 3, 60),
        poll("never, day 4 a", 4, null),
        poll("never, day 4 b", 4, null),
      ])
    ).toEqual(["never, day 4 a", "never, day 4 b", "day 2 a", "day 2 b", "day 3 a"]);
  });

  it("does not reorder the array it is given", () => {
    const polls = [poll("fresh", 0, 5), poll("stale", 0, 50)];
    orderByUrgency(polls, NOW);
    expect(polls.map((p) => p.id)).toEqual(["fresh", "stale"]);
  });
});
