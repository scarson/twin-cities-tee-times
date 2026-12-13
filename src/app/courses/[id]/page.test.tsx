// @vitest-environment jsdom
// ABOUTME: Tests for the course detail page's data loading and loading-state transitions.
// ABOUTME: Covers the initial spinner, not-found state, date changes, and spinner-free refresh.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import React from "react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "course-a" }),
}));

vi.mock("@/config/courses.json", () => ({
  default: [{ id: "course-a", name: "Alpha Golf Club", city: "Minneapolis" }],
}));

vi.mock("@/components/tee-time-list", () => ({
  TeeTimeList: ({ teeTimes, loading }: { teeTimes: { time: string }[]; loading: boolean }) =>
    React.createElement(
      "div",
      { "data-testid": "tee-time-list" },
      loading ? "LOADING" : teeTimes.map((t) => t.time).join(",") || "EMPTY"
    ),
}));

vi.mock("@/components/course-header", () => ({
  CourseHeader: ({ course, onRefreshed }: { course: { name: string }; onRefreshed: () => void }) =>
    React.createElement("button", { onClick: onRefreshed }, `Refresh ${course.name}`),
}));

vi.mock("@/components/date-picker", () => ({
  DatePicker: ({ onChange }: { onChange: (dates: string[]) => void }) =>
    React.createElement("button", { onClick: () => onChange(["2099-01-02"]) }, "Pick date"),
}));

import CoursePage from "./page";

const course = {
  id: "course-a",
  name: "Alpha Golf Club",
  city: "Minneapolis",
  booking_url: "https://example.com/a",
  last_polled: null,
  display_notes: null,
  disabled: 0,
};

type Deferred = { resolve: (value: unknown) => void; promise: Promise<unknown> };
function deferred(): Deferred {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { resolve, promise };
}

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body } as Response;
}

const mockFetch = vi.fn();
global.fetch = mockFetch;

beforeEach(() => {
  mockFetch.mockReset();
  window.scrollTo = vi.fn();
});

/** Routes fetches: course lookups return `course`, tee-time lookups return `times` for the given date. */
function routeFetches(timesByDate: Record<string, { date: string; time: string }[]>, courseBody: unknown = { course }) {
  mockFetch.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/courses/")) return jsonResponse(courseBody);
    const date = new URL(url, "http://x").searchParams.get("date") ?? "";
    return jsonResponse({ teeTimes: timesByDate[date] ?? [] });
  });
}

describe("CoursePage", () => {
  it("shows the spinner until the first fetch completes, then the tee times", async () => {
    const gate = deferred();
    mockFetch.mockImplementation(async (url: string) => {
      await gate.promise;
      if (url.startsWith("/api/courses/")) return jsonResponse({ course });
      return jsonResponse({ teeTimes: [{ date: "d", time: "08:00" }] });
    });

    render(React.createElement(CoursePage));
    expect(screen.getByTestId("tee-time-list").textContent).toBe("LOADING");

    await act(async () => { gate.resolve(undefined); });

    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("08:00"));
  });

  it("shows 'Course not found' when the course lookup returns no course", async () => {
    routeFetches({}, {});

    render(React.createElement(CoursePage));

    expect(await screen.findByText("Course not found.")).toBeTruthy();
  });

  it("leaves the loading state after a failed fetch", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch.mockRejectedValue(new Error("network down"));

    render(React.createElement(CoursePage));

    expect(await screen.findByText("Course not found.")).toBeTruthy();
    expect(consoleError).toHaveBeenCalledWith("Failed to fetch course data:", expect.any(Error));
    consoleError.mockRestore();
  });

  it("shows the spinner again while a newly selected date loads", async () => {
    routeFetches({ "2099-01-02": [{ date: "2099-01-02", time: "09:30" }] });

    render(React.createElement(CoursePage));
    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("EMPTY"));

    const gate = deferred();
    mockFetch.mockImplementation(async (url: string) => {
      await gate.promise;
      if (url.startsWith("/api/courses/")) return jsonResponse({ course });
      return jsonResponse({ teeTimes: [{ date: "2099-01-02", time: "09:30" }] });
    });

    fireEvent.click(screen.getByText("Pick date"));
    expect(screen.getByTestId("tee-time-list").textContent).toBe("LOADING");

    await act(async () => { gate.resolve(undefined); });
    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("09:30"));
  });

  it("ignores a slow response for a date that is no longer selected", async () => {
    // The first load issues two requests (course + today's tee times); hold both back
    const firstGate = deferred();
    let callCount = 0;
    mockFetch.mockImplementation(async (url: string) => {
      const isFirstLoad = ++callCount <= 2;
      if (isFirstLoad) await firstGate.promise;
      if (url.startsWith("/api/courses/")) return jsonResponse({ course });
      const date = new URL(url, "http://x").searchParams.get("date");
      return jsonResponse({ teeTimes: [{ date, time: isFirstLoad ? "STALE" : "NEW" }] });
    });

    render(React.createElement(CoursePage));
    fireEvent.click(screen.getByText("Pick date"));
    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("NEW"));

    await act(async () => { firstGate.resolve(undefined); });

    expect(screen.getByTestId("tee-time-list").textContent).toBe("NEW");
  });

  it("refreshes without showing the spinner", async () => {
    routeFetches({});

    render(React.createElement(CoursePage));
    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("EMPTY"));

    const gate = deferred();
    mockFetch.mockImplementation(async (url: string) => {
      await gate.promise;
      if (url.startsWith("/api/courses/")) return jsonResponse({ course });
      return jsonResponse({ teeTimes: [{ date: "d", time: "10:10" }] });
    });

    fireEvent.click(screen.getByText("Refresh Alpha Golf Club"));
    expect(screen.getByTestId("tee-time-list").textContent).toBe("EMPTY");

    await act(async () => { gate.resolve(undefined); });
    await waitFor(() => expect(screen.getByTestId("tee-time-list").textContent).toBe("10:10"));
  });
});
