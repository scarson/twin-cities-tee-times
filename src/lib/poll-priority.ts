// ABOUTME: Per-date polling intervals and the ordering that shares limited polling time across dates.
// ABOUTME: Used by the poller's due check and by the Chronogolf lane, which rarely has time for every due poll.

/**
 * Target minutes between polls of a date. Days 2+ are not polled more often
 * than this. Today and tomorrow are polled on every run regardless, so their
 * values only set their share of the lane when the due polls don't all fit:
 * tomorrow matches the 5-minute peak cron period, and today counts double.
 */
export function pollIntervalMinutes(dayOffset: number): number {
  if (dayOffset === 0) return 2.5;
  if (dayOffset === 1) return 5;
  if (dayOffset <= 7) return 30;
  return 60;
}

/**
 * Order candidate polls by how many of their own intervals they have waited,
 * most first. When time runs out before the list does, every date falls behind
 * in proportion to its interval, and a skipped poll keeps rising until it is
 * served. A never-polled date (`lastPolledMs` 0) counts as waiting since the
 * epoch, so it comes first. Ties keep the given order.
 */
export function orderByUrgency<T extends { dayOffset: number; lastPolledMs: number }>(
  polls: T[],
  nowMs: number
): T[] {
  const urgency = (poll: T): number =>
    (nowMs - poll.lastPolledMs) / pollIntervalMinutes(poll.dayOffset);
  return [...polls].sort((a, b) => urgency(b) - urgency(a));
}
