// ABOUTME: Simulated-clock tests of how the Chronogolf lane shares its time budget across dates.
// ABOUTME: Drives runCronPoll with the real poller, adapter, and SQLite; only HTTP and the clock are faked.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTestDb, seedCourse } from "@/test/d1-test-helper";

// Each test simulates hours of cron runs, which a busy machine can stretch past the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const LANE_CRON = "*/5 * * * *";
const MINUTE_MS = 60_000;
const START_MS = Date.parse("2027-06-08T05:00:00-05:00"); // Tuesday 5am CT: the lane polls every 5 min until 10am
// The lane starts with nothing polled; within this hour it has reached every course and date.
const CAUGHT_UP_MS = START_MS + 60 * MINUTE_MS;
const DATES = Array.from({ length: 7 }, (_, i) => `2027-06-${String(8 + i).padStart(2, "0")}`);

/** SQLite reads the machine clock for 'now', so substitute the simulated time into each statement. */
function onSimulatedClock(db: D1Database): D1Database {
  return {
    prepare: (sql: string) => db.prepare(sql.replaceAll("'now'", `'${new Date().toISOString()}'`)),
    batch: db.batch,
  } as D1Database;
}

/** Fake Chronogolf: a course's sheet has `openSlots` times on every date, served 24 per page. */
function fakeChronogolf(
  openSlots: number | ((courseId: string) => number),
  isRateLimited: (requestNumber: number) => boolean = () => false
) {
  const requests: Array<{ atMs: number; status: number }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const params = new URL(String(input)).searchParams;
    const status = isRateLimited(requests.length + 1) ? 429 : 200;
    requests.push({ atMs: Date.now(), status });
    if (status === 429) return new Response("", { status });

    const firstSlot = (Number(params.get("page")) - 1) * 24;
    const total = typeof openSlots === "number" ? openSlots : openSlots(params.get("course_ids")!);
    const count = Math.max(0, Math.min(24, total - firstSlot));
    const teetimes = Array.from({ length: count }, (_, i) => {
      const minutes = 6 * 60 + (firstSlot + i) * 10;
      return {
        start_time: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`,
        date: params.get("start_date"),
        max_player_size: 4,
        course: { bookable_holes: [18] },
        default_price: { green_fee: 45, bookable_holes: 18 },
      };
    });
    return Response.json({ status: "open", teetimes });
  });
  return requests;
}

/**
 * Fire the lane on its 5-minute schedule for `hours`. Returns every poll it
 * logged and when each of the `inactiveCount` closed courses was reactivated.
 */
async function runLane(courseCount: number, hours: number, inactiveCount = 0) {
  // The adapter registry keeps pacing state between runs; a fresh module graph isolates tests.
  vi.resetModules();
  const { runCronPoll } = await import("./cron-handler");

  const db = createTestDb();
  const courseIds = Array.from({ length: courseCount }, (_, i) => `course-${String(i).padStart(2, "0")}`);
  const inactiveIds = Array.from({ length: inactiveCount }, (_, i) => `inactive-${String(i).padStart(2, "0")}`);
  for (const id of [...courseIds, ...inactiveIds]) {
    await seedCourse(db, {
      id,
      is_active: inactiveIds.includes(id) ? 0 : 1,
      platform: "chronogolf",
      platform_config: JSON.stringify({ courseId: id }),
      last_had_tee_times: new Date(START_MS).toISOString(),
    });
  }

  const reactivatedAtMs = new Map<string, number>();
  const env = { DB: onSimulatedClock(db) } as CloudflareEnv;
  for (let firing = START_MS; firing < START_MS + hours * 60 * MINUTE_MS; firing += 5 * MINUTE_MS) {
    await vi.advanceTimersByTimeAsync(Math.max(0, firing - Date.now()));
    let done = false;
    const run = runCronPoll(env, LANE_CRON, { scheduledTimeMs: firing }).finally(() => { done = true; });
    while (!done) await vi.advanceTimersByTimeAsync(5000);
    await run;

    const { results: active } = await db.prepare("SELECT id FROM courses WHERE is_active = 1").all<{ id: string }>();
    for (const { id } of active) {
      if (inactiveIds.includes(id) && !reactivatedAtMs.has(id)) reactivatedAtMs.set(id, Date.now());
    }
  }

  const { results: polls } = await db
    .prepare("SELECT course_id, date, polled_at, status FROM poll_log ORDER BY polled_at, id")
    .all<{ course_id: string; date: string; polled_at: string; status: string }>();
  return { courseIds, inactiveIds, polls, reactivatedAtMs };
}

/** Longest wait between polls, in minutes, over all courses for one date, from `fromMs` to the end of the simulation. */
function longestGapMinutes(
  { courseIds, polls }: Awaited<ReturnType<typeof runLane>>,
  date: string,
  fromMs: number
): number {
  return Math.max(
    ...courseIds.map((id) => {
      const times = polls
        .filter((p) => p.course_id === id && p.date === date)
        .map((p) => Date.parse(p.polled_at))
        .filter((polledMs) => polledMs > fromMs);
      const edges = [fromMs, ...times, Date.now()];
      return Math.max(...edges.slice(1).map((t, i) => t - edges[i])) / MINUTE_MS;
    })
  );
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: START_MS });
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Chronogolf lane coverage across dates", () => {
  it("keeps every date polled when the active courses need more time than one run has", async () => {
    // 26 courses x 7 dates x 2 pages = 364 requests, about seven runs' worth.
    fakeChronogolf(40);
    const lane = await runLane(26, 5);

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("chronogolf lane time budget reached"));
    const polledInFirstHour = new Set(
      lane.polls.filter((p) => Date.parse(p.polled_at) <= CAUGHT_UP_MS).map((p) => `${p.course_id}:${p.date}`)
    );
    expect(polledInFirstHour.size).toBe(lane.courseIds.length * DATES.length);

    const gaps = DATES.map((date) => longestGapMinutes(lane, date, CAUGHT_UP_MS));
    expect(gaps[0], "today").toBeLessThanOrEqual(20);
    expect(gaps[1], "tomorrow").toBeLessThanOrEqual(30);
    for (let i = 2; i < DATES.length; i++) {
      expect(gaps[i], `day +${i}`).toBeLessThanOrEqual(120);
    }
  });

  it("keeps every date polled while Chronogolf intermittently answers 429", async () => {
    const requests = fakeChronogolf(40, (n) => n % 50 === 0);
    const lane = await runLane(26, 5);

    expect(lane.polls.some((p) => p.status === "error")).toBe(true);
    for (const date of DATES) {
      expect(longestGapMinutes(lane, date, START_MS), date).toBeLessThanOrEqual(180);
    }
    for (let i = 1; i < requests.length; i++) {
      const minimumSpacing = requests[i - 1].status === 429 ? 61_000 : 4000;
      expect(requests[i].atMs - requests[i - 1].atMs).toBeGreaterThanOrEqual(minimumSpacing);
    }
  });

  it("polls today and tomorrow every run and later dates every 30 minutes when everything fits", async () => {
    fakeChronogolf(10);
    const { courseIds, polls } = await runLane(3, 2);

    expect(warnSpy).not.toHaveBeenCalled();
    for (const id of courseIds) {
      const counts = DATES.map((date) => polls.filter((p) => p.course_id === id && p.date === date).length);
      expect(counts).toEqual([24, 24, 4, 4, 4, 4, 4]);
    }
  });
});

describe("Chronogolf lane reactivation of closed courses", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("brings reopened courses back within about a day while active courses overfill the lane", async () => {
    // Closed courses are found empty by their first probes, then all reopen at 7am.
    // 25 slots need two pages, so the lane overfills with as few rows stored as possible.
    const reopenMs = START_MS + 2 * 60 * MINUTE_MS;
    fakeChronogolf((id) => (id.startsWith("inactive") && Date.now() < reopenMs ? 0 : 25));
    const { inactiveIds, polls, reactivatedAtMs } = await runLane(13, 27, 13);

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("chronogolf lane time budget reached"));
    expect([...reactivatedAtMs.keys()].sort()).toEqual(inactiveIds);
    expect(Math.max(...reactivatedAtMs.values()) - reopenMs).toBeLessThanOrEqual(25 * 60 * MINUTE_MS);
    for (const id of inactiveIds) {
      expect(logSpy).toHaveBeenCalledWith(`Auto-activated course ${id}: tee times detected`);
    }

    // The day's first probes ran before anything reopened, and none repeated until the next day.
    for (const id of inactiveIds) {
      const firstDay = polls.filter((p) => p.course_id === id && Date.parse(p.polled_at) < START_MS + 23 * 60 * MINUTE_MS);
      expect(firstDay.map((p) => [p.date, p.status])).toEqual([[DATES[0], "no_data"], [DATES[1], "no_data"]]);
    }
  });

  it("keeps polling active courses in every run while a backlog of probes draws 429s", async () => {
    fakeChronogolf(
      (id) => (id.startsWith("inactive") ? 0 : 40),
      (n) => n <= 4
    );
    const { courseIds, inactiveIds, polls } = await runLane(13, 1, 13);

    for (let firing = START_MS; firing < START_MS + 60 * MINUTE_MS; firing += 5 * MINUTE_MS) {
      const inRun = polls.filter((p) => {
        const polledMs = Date.parse(p.polled_at);
        return polledMs >= firing && polledMs < firing + 5 * MINUTE_MS;
      });
      expect(inRun.some((p) => courseIds.includes(p.course_id))).toBe(true);
    }
    expect(new Set(polls.map((p) => p.course_id))).toEqual(new Set([...courseIds, ...inactiveIds]));
  });
});
