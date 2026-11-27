"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import api from "../../lib/api";
import { useAuthStore } from "../../stores/auth";
import { Skeleton, useToast } from "@eyeonchess/ui";
import GameNoteEditor from "../../components/GameNoteEditor";
import ExportPGN from "../../components/ExportPGN";
import { RESULT_LABELS } from "@eyeonchess/chess";
import {
  type HistoryGameRecord,
  type DatePreset,
  getPresetDateRange,
  localDateBoundsToIso,
  filterGamesByDateRange,
  getOpponentLabel,
  getPlayerOutcome,
  gamesToCsv,
  buildCsvFilename,
} from "../../lib/historyExport";

export default function HistoryPage() {
  const router = useRouter();
  const { user, isLoading, fetchMe } = useAuthStore();
  const toast = useToast();
  const [games, setGames] = useState<HistoryGameRecord[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [activePreset, setActivePreset] = useState<DatePreset>("all");

  const dateRangeError =
    startDate && endDate && startDate > endDate
      ? "Start date must be on or before end date."
      : null;

  const hasActiveDateFilter = Boolean(startDate || endDate);

  useEffect(() => {
    if (!user) fetchMe();
  }, [user, fetchMe]);

  useEffect(() => {
    if (!isLoading && !user) router.push("/login");
  }, [isLoading, user, router]);

  const loadGames = useCallback(async () => {
    if (dateRangeError) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: "20",
      });
      const { from, to } = localDateBoundsToIso(startDate, endDate);
      if (from) params.set("from", from);
      if (to) params.set("to", to);

      const { data } = await api.get(`/api/v1/games/history?${params.toString()}`);
      const fetchedGames: HistoryGameRecord[] = Array.isArray(data.games) ? data.games : [];
      setGames(filterGamesByDateRange(fetchedGames, startDate, endDate));
      setTotalPages(Math.max(1, data.pagination?.totalPages ?? 1));
    } catch {
      toast.show("Failed to load game history", "error");
    } finally {
      setLoading(false);
    }
  }, [page, startDate, endDate, dateRangeError]);

  useEffect(() => {
    if (user) loadGames();
  }, [user, loadGames]);

  function handleSelectPreset(preset: "all" | "7d" | "30d") {
    const range = getPresetDateRange(preset);
    setStartDate(range.startDate);
    setEndDate(range.endDate);
    setActivePreset(preset);
    setPage(1);
  }

  function handleStartDateChange(value: string) {
    setStartDate(value);
    setActivePreset(value || endDate ? "custom" : "all");
    setPage(1);
  }

  function handleEndDateChange(value: string) {
    setEndDate(value);
    setActivePreset(startDate || value ? "custom" : "all");
    setPage(1);
  }

  function handleClearDates() {
    setStartDate("");
    setEndDate("");
    setActivePreset("all");
    setPage(1);
  }

  async function handleExportCsv() {
    if (!user || exporting || dateRangeError) return;

    setExporting(true);
    try {
      const { from, to } = localDateBoundsToIso(startDate, endDate);
      const allFetched: HistoryGameRecord[] = [];
      let currentPage = 1;
      let maxPages = 1;

      do {
        const params = new URLSearchParams({
          page: String(currentPage),
          limit: "50",
        });
        if (from) params.set("from", from);
        if (to) params.set("to", to);

        const { data } = await api.get(`/api/v1/games/history?${params.toString()}`);
        const pageGames: HistoryGameRecord[] = Array.isArray(data.games) ? data.games : [];
        allFetched.push(...pageGames);
        maxPages = Math.max(1, data.pagination?.totalPages ?? 1);
        currentPage += 1;
      } while (currentPage <= maxPages);

      const matchingGames = filterGamesByDateRange(allFetched, startDate, endDate);
      if (matchingGames.length === 0) {
        toast.show("No games match the selected date range", "error");
        return;
      }

      const csv = gamesToCsv(matchingGames, user.id);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = buildCsvFilename(startDate, endDate);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      toast.show(
        `Exported ${matchingGames.length} ${matchingGames.length === 1 ? "game" : "games"} to CSV`
      );
    } catch {
      toast.show("Failed to export game history", "error");
    } finally {
      setExporting(false);
    }
  }

  const resultColors: Record<string, string> = {
    win: "text-green-400",
    loss: "text-red-400",
    draw: "text-gray-400",
    aborted: "text-gray-500",
  };

  if (isLoading || !user) {
    return (
      <main className="flex items-center justify-center min-h-screen">
        <p className="text-gray-400">Loading...</p>
      </main>
    );
  }

  return (
    <main className="flex flex-col items-center min-h-screen p-4 pt-12">
      <div className="max-w-2xl w-full space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">Game History</h1>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={loading || exporting || Boolean(dateRangeError) || games.length === 0}
            className="px-3.5 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-md text-sm font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            {exporting ? "Exporting..." : "Export CSV"}
          </button>
        </div>

        <section
          aria-label="Date range filter"
          className="bg-gray-900 border border-gray-700 rounded-lg p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "all", label: "All time" },
                { id: "7d", label: "Last 7 days" },
                { id: "30d", label: "Last 30 days" },
              ] as const
            ).map((preset) => {
              const isActive = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                    isActive
                      ? "bg-blue-600 border-blue-500 text-white"
                      : "bg-gray-800 border-gray-700 text-gray-300 hover:bg-gray-700"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="history-from-date" className="text-xs text-gray-400">
                From
              </label>
              <input
                id="history-from-date"
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="bg-gray-800 border border-gray-700 rounded-md px-2.5 py-1.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="history-to-date" className="text-xs text-gray-400">
                To
              </label>
              <input
                id="history-to-date"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => handleEndDateChange(e.target.value)}
                className="bg-gray-800 border border-gray-700 rounded-md px-2.5 py-1.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {hasActiveDateFilter && (
              <button
                type="button"
                onClick={handleClearDates}
                className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-md text-xs font-medium text-gray-300 transition-colors whitespace-nowrap"
              >
                Clear
              </button>
            )}
          </div>

          {dateRangeError && (
            <p role="alert" className="text-xs text-red-400">
              {dateRangeError}
            </p>
          )}
        </section>

        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-16 rounded-lg" />
            ))}
          </div>
        ) : games.length === 0 ? (
          <div className="text-center text-gray-500 py-12">
            {hasActiveDateFilter ? (
              <>
                <p>No games found in this date range.</p>
                <button
                  type="button"
                  onClick={handleClearDates}
                  className="mt-3 px-3.5 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-md text-sm font-medium text-gray-300 transition-colors"
                >
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <p>No games played yet.</p>
                <Link href="/play" className="text-blue-400 hover:underline mt-2 inline-block">
                  Play a game
                </Link>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-2">
              {games.map((g) => {
                const pr = getPlayerOutcome(g, user.id);
                return (
                  <div
                    key={g.id}
                    className="bg-gray-900 border border-gray-700 rounded-lg p-4 flex items-center justify-between"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`font-bold ${resultColors[pr]}`}>
                          {pr === "win" ? "W" : pr === "loss" ? "L" : pr === "draw" ? "D" : "—"}
                        </span>
                        <span className="font-medium text-sm truncate">
                          vs {getOpponentLabel(g, user.id)}
                        </span>
                        <span className="text-xs text-gray-500 tabular-nums">{g.timeControl}</span>
                      </div>
                      <div className="text-xs text-gray-400 mt-1">
                        {RESULT_LABELS[g.result || ""] || g.status}
                        {g.termination && ` — ${g.termination.toLowerCase()}`}
                        <span className="ml-2 tabular-nums">
                          {new Date(g.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 ml-2">
                      <ExportPGN gameId={g.id} compact />
                      <GameNoteEditor gameId={g.id} compact />
                      <Link
                        href={`/game/${g.id}/analysis`}
                        className="px-3 py-1 bg-gray-700 hover:bg-gray-600 rounded text-xs font-medium transition-colors"
                      >
                        Analyze
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage(Math.max(1, page - 1))}
                  disabled={page === 1}
                  className="px-3 py-1 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded text-sm"
                >
                  Prev
                </button>
                <span className="text-sm text-gray-400 tabular-nums">
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage(Math.min(totalPages, page + 1))}
                  disabled={page === totalPages}
                  className="px-3 py-1 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded text-sm"
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}

        <div className="text-center">
          <Link href="/play" className="text-gray-400 hover:text-white text-sm">
            &larr; Back to Play
          </Link>
        </div>
      </div>
    </main>
  );
}
