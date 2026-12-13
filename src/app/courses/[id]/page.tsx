// ABOUTME: Course detail page showing tee times for a single course.
// ABOUTME: Fetches course info and tee times, supports date selection and refresh.
"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { DatePicker } from "@/components/date-picker";
import { TeeTimeList } from "@/components/tee-time-list";
import { CourseHeader } from "@/components/course-header";
import { todayCT } from "@/lib/format";
import courseCatalog from "@/config/courses.json";
import { mapsUrl } from "@/config/areas";

export default function CoursePage() {
  const { id } = useParams<{ id: string }>();
  const [dates, setDates] = useState<string[]>(() => [todayCT()]);
  const [course, setCourse] = useState<{
    id: string;
    name: string;
    city: string;
    booking_url: string;
    last_polled: string | null;
    display_notes: string | null;
    disabled: number;
  } | null>(null);
  const [teeTimes, setTeeTimes] = useState<
    { course_id: string; date: string; time: string; price: number | null; holes: number; open_slots: number; course_name: string; course_city: string; booking_url: string; polled_at: string | null }[]
  >([]);
  // The spinner shows until a fetch for the current course + dates has finished;
  // refreshes of an already-loaded selection keep the existing list on screen.
  const requestKey = `${id}|${dates.join(",")}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  // Fetches on mount, on course/date change, and on each refresh. A response that
  // arrives after the selection has changed is discarded so it cannot overwrite newer data.
  useEffect(() => {
    let cancelled = false;

    async function fetchData() {
      try {
        const [courseRes, ...timesResults] = await Promise.all([
          fetch(`/api/courses/${id}`),
          ...dates.map((date) =>
            fetch(`/api/tee-times?date=${date}&courses=${id}`).then((r) => r.json())
          ),
        ]);
        const courseData: { course?: typeof course } = await courseRes.json();
        const merged = (timesResults as { teeTimes?: typeof teeTimes }[]).flatMap((r) => r.teeTimes ?? []);
        merged.sort((a: { date: string; time: string }, b: { date: string; time: string }) =>
          `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)
        );

        if (cancelled) return;
        setCourse(courseData.course ?? null);
        setTeeTimes(merged);
      } catch (err) {
        if (!cancelled) console.error("Failed to fetch course data:", err);
      } finally {
        if (!cancelled) setLoadedKey(requestKey);
      }
    }

    fetchData();

    return () => {
      cancelled = true;
    };
  }, [id, dates, requestKey, refreshCount]);

  if (!course && !loading) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-6 lg:max-w-3xl lg:py-8">
        <p className="text-gray-500">Course not found.</p>
      </main>
    );
  }

  const catalogEntry = courseCatalog.find((c) => c.id === id) as { address?: string; state?: string; googlePlaceId?: string } | undefined;

  return (
    <main className="mx-auto max-w-2xl px-4 py-6 lg:max-w-3xl lg:py-8">
      {course && (
        <CourseHeader
          course={course}
          address={catalogEntry?.address}
          mapsUrl={catalogEntry?.address ? mapsUrl(course.name, course.city, catalogEntry.state ?? "MN", catalogEntry.googlePlaceId) : undefined}
          dates={dates}
          onRefreshed={() => setRefreshCount((n) => n + 1)}
        />
      )}

      {(course?.disabled || course?.display_notes) && (
        <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
          {course.display_notes ?? "Tee times for this course aren\u2019t available here. Select \u2018Book online\u2019 to view and book them directly."}
        </div>
      )}

      <div className="mt-4">
        <DatePicker selected={dates} onChange={setDates} disabled={!!course?.disabled} />
      </div>

      <div className="mt-6">
        {course?.disabled ? (
          <div className="py-8 text-center text-gray-400">
            <p className="text-lg font-medium lg:text-xl">Tee times cannot be retrieved for this course.</p>
          </div>
        ) : (
          <TeeTimeList teeTimes={teeTimes} loading={loading} selectedDateCount={dates.length} />
        )}
      </div>
    </main>
  );
}
