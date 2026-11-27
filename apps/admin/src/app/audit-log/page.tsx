"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { adminRequest } from "../../lib/adminApi";
import { ConfirmModal, Skeleton, useToast } from "@eyeonchess/ui";
import AuditDashboard from "../../components/AuditDashboard";
import {
  type AuditLogExportEntry,
  formatAuditDetails,
  formatAuditDetailsPretty,
  matchesAuditSearch,
  matchesAuditDateRange,
  localDateBoundsToIso,
  auditLogsToCsv,
  auditLogEntryToJson,
} from "../../lib/auditExport";

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

interface AdminOption {
  id: string;
  username: string;
}

interface AdminUserRow {
  id: string;
  username: string;
  role: string;
}

const ACTION_COLORS: Record<string, string> = {
  "user.update": "text-blue-400",
  "user.delete": "text-red-400",
  "game.delete": "text-red-400",
  "settings.update": "text-yellow-400",
};

export default function AdminAuditLogPage() {
  const toast = useToast();
  const [logs, setLogs] = useState<AuditLogExportEntry[]>([]);
  const [admins, setAdmins] = useState<AdminOption[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState("");
  const [adminFilter, setAdminFilter] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [selectedLog, setSelectedLog] = useState<AuditLogExportEntry | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [metricsRefreshKey, setMetricsRefreshKey] = useState(0);
  const [copiedField, setCopiedField] = useState<"id" | "targetId" | null>(null);
  const [loading, setLoading] = useState(true);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const dateRangeError =
    startDate && endDate && startDate > endDate
      ? "Start date must be on or before end date."
      : null;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    adminRequest("get", "/api/v1/admin/users?limit=100")
      .then((data) => {
        const users: AdminUserRow[] = Array.isArray(data?.users) ? data.users : [];
        const adminUsers = users
          .filter((u) => u.role === "ADMIN")
          .map((u) => ({ id: u.id, username: u.username }));
        setAdmins((prev) => {
          const map = new Map<string, AdminOption>();
          for (const item of [...prev, ...adminUsers]) {
            map.set(item.id, item);
          }
          return Array.from(map.values()).sort((a, b) => a.username.localeCompare(b.username));
        });
      })
      .catch(() => {
        // Fallback: admins will still populate from loaded audit entries
      });
  }, []);

  const loadLogs = useCallback(async () => {
    if (dateRangeError) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: "50" });
      if (actionFilter) params.set("action", actionFilter);
      if (adminFilter) params.set("adminId", adminFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      const { from, to } = localDateBoundsToIso(startDate, endDate);
      if (from) params.set("from", from);
      if (to) params.set("to", to);

      const data = await adminRequest("get", `/api/v1/admin/audit-log?${params}`);
      const fetchedLogs: AuditLogExportEntry[] = Array.isArray(data?.logs) ? data.logs : [];
      setLogs(fetchedLogs);
      setPagination(data?.pagination ?? null);

      setAdmins((prev) => {
        const map = new Map<string, AdminOption>();
        for (const item of prev) map.set(item.id, item);
        for (const entry of fetchedLogs) {
          if (entry.adminId && entry.admin?.username && !map.has(entry.adminId)) {
            map.set(entry.adminId, { id: entry.adminId, username: entry.admin.username });
          }
        }
        return Array.from(map.values()).sort((a, b) => a.username.localeCompare(b.username));
      });
    } catch {
      toast.show("Failed to load audit logs", "error");
    } finally {
      setLoading(false);
    }
  }, [page, actionFilter, adminFilter, debouncedSearch, startDate, endDate, dateRangeError]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    if (!selectedLog) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setSelectedLog(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedLog]);

  useEffect(() => {
    setCopiedField(null);
  }, [selectedLog?.id]);

  const displayedLogs = useMemo(() => {
    if (dateRangeError) return [];
    return logs.filter((entry) => {
      if (adminFilter && entry.adminId && entry.adminId !== adminFilter) {
        return false;
      }
      if (!matchesAuditSearch(entry, searchInput)) {
        return false;
      }
      if (!matchesAuditDateRange(entry, startDate, endDate)) {
        return false;
      }
      return true;
    });
  }, [logs, adminFilter, searchInput, startDate, endDate, dateRangeError]);

  const allVisibleSelected =
    displayedLogs.length > 0 && displayedLogs.every((entry) => selectedIds.includes(entry.id));
  const someVisibleSelected =
    displayedLogs.some((entry) => selectedIds.includes(entry.id)) && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const hasActiveFilters = Boolean(
    actionFilter || adminFilter || searchInput.trim() || startDate || endDate
  );

  function handleActionFilterChange(value: string) {
    setActionFilter(value);
    setSelectedIds([]);
    setPage(1);
  }

  function handleAdminFilterChange(value: string) {
    setAdminFilter(value);
    setSelectedIds([]);
    setPage(1);
  }

  function handleSearchChange(value: string) {
    setSearchInput(value);
    setSelectedIds([]);
    setPage(1);
  }

  function handleStartDateChange(value: string) {
    setStartDate(value);
    setSelectedIds([]);
    setPage(1);
  }

  function handleEndDateChange(value: string) {
    setEndDate(value);
    setSelectedIds([]);
    setPage(1);
  }

  function handleClearFilters() {
    setActionFilter("");
    setAdminFilter("");
    setSearchInput("");
    setDebouncedSearch("");
    setStartDate("");
    setEndDate("");
    setSelectedIds([]);
    setPage(1);
  }

  function handleSelectLog(entry: AuditLogExportEntry) {
    setSelectedLog((prev) => (prev?.id === entry.id ? null : entry));
  }

  function handleToggleRow(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function handleToggleSelectAll() {
    if (allVisibleSelected) {
      const visibleSet = new Set(displayedLogs.map((l) => l.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const next = new Set(selectedIds);
      for (const entry of displayedLogs) {
        next.add(entry.id);
      }
      setSelectedIds(Array.from(next));
    }
  }

  async function handleBulkDelete() {
    if (selectedIds.length === 0 || bulkDeleting) return;
    setBulkDeleting(true);
    try {
      const data = await adminRequest("post", "/api/v1/admin/audit-log/bulk-delete", {
        ids: selectedIds,
      });
      const deletedCount =
        typeof data?.deletedCount === "number" ? data.deletedCount : selectedIds.length;
      if (selectedLog && selectedIds.includes(selectedLog.id)) {
        setSelectedLog(null);
      }
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      setMetricsRefreshKey((k) => k + 1);
      toast.show(`Deleted ${deletedCount} audit ${deletedCount === 1 ? "entry" : "entries"}`);
      await loadLogs();
    } catch {
      toast.show("Failed to delete selected audit logs", "error");
    } finally {
      setBulkDeleting(false);
    }
  }

  async function handleCopyId(field: "id" | "targetId", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast.show(
        field === "id" ? "Event ID copied to clipboard" : "Target ID copied to clipboard"
      );
    } catch {
      toast.show("Failed to copy ID", "error");
    }
  }

  function handleExportCsv() {
    if (loading || displayedLogs.length === 0) return;

    const csv = auditLogsToCsv(displayedLogs);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `eyeonchess-audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toast.show(
      `Exported ${displayedLogs.length} audit ${displayedLogs.length === 1 ? "entry" : "entries"} to CSV`
    );
  }

  function handleExportEntryJson(entry: AuditLogExportEntry) {
    const json = auditLogEntryToJson(entry);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `eyeonchess-audit-${entry.id}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toast.show("Audit event exported as JSON");
  }

  const prettyDetails = selectedLog
    ? formatAuditDetailsPretty(selectedLog.details)
    : { text: "", isJson: false };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h1 className="text-2xl font-bold">Audit Log</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setConfirmBulkDelete(true)}
            disabled={loading || selectedIds.length === 0}
            className="px-3.5 py-2 bg-red-600 hover:bg-red-700 disabled:bg-gray-800 disabled:text-gray-500 border border-transparent disabled:border-gray-700 disabled:cursor-not-allowed rounded text-sm font-medium text-white whitespace-nowrap shrink-0 tabular-nums transition-colors"
          >
            {selectedIds.length > 0 ? `Bulk Delete (${selectedIds.length})` : "Bulk Delete"}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={loading || displayedLogs.length === 0}
            className="px-3.5 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 disabled:opacity-50 disabled:cursor-not-allowed rounded text-sm font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            Export CSV
          </button>
        </div>
      </div>

      <AuditDashboard refreshTrigger={metricsRefreshKey} />

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <select
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => handleActionFilterChange(e.target.value)}
          className="px-3 py-2 bg-gray-800 border border-gray-700 rounded text-sm"
        >
          <option value="">All Actions</option>
          <option value="user.update">User Updates</option>
          <option value="user.delete">User Deletes</option>
          <option value="game.delete">Game Deletes</option>
          <option value="settings.update">Settings Changes</option>
        </select>

        <select
          aria-label="Filter by admin"
          value={adminFilter}
          onChange={(e) => handleAdminFilterChange(e.target.value)}
          className="px-3 py-2 bg-gray-800 border border-gray-700 rounded text-sm"
        >
          <option value="">All Admins</option>
          {admins.map((admin) => (
            <option key={admin.id} value={admin.id}>
              {admin.username}
            </option>
          ))}
        </select>

        <input
          type="search"
          aria-label="Search target ID or details"
          placeholder="Search target ID or details..."
          value={searchInput}
          onChange={(e) => handleSearchChange(e.target.value)}
          className="flex-1 min-w-[220px] px-3 py-2 bg-gray-800 border border-gray-700 rounded text-sm placeholder:text-gray-500 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <div className="flex flex-wrap items-center gap-2" aria-label="Date range filter">
          <label htmlFor="audit-from-date" className="text-xs text-gray-400 whitespace-nowrap">
            Date Range
          </label>
          <input
            id="audit-from-date"
            type="date"
            aria-label="Start date"
            value={startDate}
            max={endDate || undefined}
            onChange={(e) => handleStartDateChange(e.target.value)}
            className="px-2.5 py-2 bg-gray-800 border border-gray-700 rounded text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-500" aria-hidden="true">
            to
          </span>
          <input
            id="audit-to-date"
            type="date"
            aria-label="End date"
            value={endDate}
            min={startDate || undefined}
            onChange={(e) => handleEndDateChange(e.target.value)}
            className="px-2.5 py-2 bg-gray-800 border border-gray-700 rounded text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={handleClearFilters}
            className="px-3 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs font-medium text-gray-300 whitespace-nowrap transition-colors"
          >
            Clear
          </button>
        )}
      </div>

      {dateRangeError && (
        <p role="alert" className="text-xs text-red-400 mb-4">
          {dateRangeError}
        </p>
      )}

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 10 }).map((_, i) => (
            <Skeleton key={i} className="h-10 rounded" />
          ))}
        </div>
      ) : displayedLogs.length === 0 ? (
        <div className="py-6">
          <p className="text-gray-500">No audit entries found.</p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="mt-3 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs font-medium text-gray-300 transition-colors"
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-400 border-b border-gray-800">
                  <th className="px-3 py-2 w-10">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      aria-label="Select all visible logs"
                      checked={allVisibleSelected}
                      onChange={handleToggleSelectAll}
                      className="h-4 w-4 rounded border-gray-600 bg-gray-800 text-blue-600 focus:ring-blue-500"
                    />
                  </th>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Admin</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Target</th>
                  <th className="px-3 py-2">Details</th>
                  <th className="px-3 py-2">IP</th>
                </tr>
              </thead>
              <tbody>
                {displayedLogs.map((log) => {
                  const isSelected = selectedLog?.id === log.id;
                  const isChecked = selectedIds.includes(log.id);
                  return (
                    <tr
                      key={log.id}
                      tabIndex={0}
                      aria-selected={isSelected}
                      onClick={() => handleSelectLog(log)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectLog(log);
                        }
                      }}
                      className={`border-b border-gray-800/50 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500 ${
                        isSelected
                          ? "bg-blue-950/40 ring-1 ring-inset ring-blue-500/50"
                          : "hover:bg-gray-900/50"
                      }`}
                    >
                      <td
                        className="px-3 py-2"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Select audit log ${log.id}`}
                          checked={isChecked}
                          onChange={() => handleToggleRow(log.id)}
                          className="h-4 w-4 rounded border-gray-600 bg-gray-800 text-blue-600 focus:ring-blue-500"
                        />
                      </td>
                      <td className="px-3 py-2 text-gray-400 whitespace-nowrap tabular-nums">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-medium">{log.admin.username}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`font-mono text-xs ${
                            ACTION_COLORS[log.action] || "text-gray-300"
                          }`}
                        >
                          {log.action}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-gray-400 tabular-nums">
                        {log.targetType}
                        {log.targetId && (
                          <span className="text-gray-500 ml-1">{log.targetId.slice(0, 8)}...</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-gray-500 text-xs max-w-xs truncate">
                        {formatAuditDetails(log.details)}
                      </td>
                      <td className="px-3 py-2 text-gray-500 font-mono text-xs tabular-nums">
                        {log.ip || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="lg:hidden space-y-2">
            {displayedLogs.map((log) => {
              const isSelected = selectedLog?.id === log.id;
              const isChecked = selectedIds.includes(log.id);
              return (
                <div
                  key={log.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectLog(log)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleSelectLog(log);
                    }
                  }}
                  className={`rounded-lg p-3 border cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                    isSelected
                      ? "bg-blue-950/40 border-blue-500/60"
                      : "bg-gray-900 border-gray-800 hover:border-gray-700"
                  }`}
                >
                  <div className="flex justify-between items-start gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Select mobile audit log ${log.id}`}
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                        onChange={() => handleToggleRow(log.id)}
                        className="h-4 w-4 rounded border-gray-600 bg-gray-800 text-blue-600 focus:ring-blue-500"
                      />
                      <span
                        className={`font-mono text-xs ${ACTION_COLORS[log.action] || "text-gray-300"}`}
                      >
                        {log.action}
                      </span>
                    </div>
                    <span className="text-xs text-gray-500 tabular-nums">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-xs text-gray-400 mt-1">
                    by {log.admin.username} &middot; {log.targetType}
                    {log.targetId && ` ${log.targetId.slice(0, 8)}...`}
                  </p>
                  {log.details && (
                    <p className="text-xs text-gray-500 mt-1 truncate">
                      {formatAuditDetails(log.details)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {pagination && pagination.totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 mt-4">
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  setPage(Math.max(1, page - 1));
                }}
                disabled={page === 1}
                className="px-3 py-1 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded text-sm"
              >
                Prev
              </button>
              <span className="text-sm text-gray-400 tabular-nums">
                {page} / {pagination.totalPages}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  setPage(Math.min(pagination.totalPages, page + 1));
                }}
                disabled={page === pagination.totalPages}
                className="px-3 py-1 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded text-sm"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}

      {selectedLog && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            data-testid="audit-flyout-backdrop"
            className="fixed inset-0 bg-black/60 transition-opacity"
            onClick={() => setSelectedLog(null)}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="audit-flyout-title"
            className="relative z-10 w-full max-w-md h-full bg-gray-900 border-l border-gray-800 p-5 overflow-y-auto flex flex-col gap-5"
          >
            <div className="flex items-center justify-between gap-3 border-b border-gray-800 pb-3">
              <h2 id="audit-flyout-title" className="text-base font-semibold text-white">
                Audit Event Details
              </h2>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExportEntryJson(selectedLog)}
                  className="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs font-medium text-gray-200 whitespace-nowrap transition-colors"
                >
                  Export as JSON
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedLog(null)}
                  className="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs font-medium text-gray-300 transition-colors"
                >
                  Close
                </button>
              </div>
            </div>

            <dl className="space-y-3 text-sm">
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-gray-400">Event ID</dt>
                <dd className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-gray-200 break-all tabular-nums">
                    {selectedLog.id}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyId("id", selectedLog.id)}
                    className="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs font-medium text-gray-200 whitespace-nowrap shrink-0 transition-colors"
                  >
                    {copiedField === "id" ? "Copied" : "Copy ID"}
                  </button>
                </dd>
              </div>

              <div className="flex flex-col gap-1">
                <dt className="text-xs text-gray-400">Action</dt>
                <dd
                  className={`font-mono text-xs font-medium ${
                    ACTION_COLORS[selectedLog.action] || "text-gray-200"
                  }`}
                >
                  {selectedLog.action}
                </dd>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-gray-400">Admin</dt>
                  <dd className="text-gray-200 font-medium">{selectedLog.admin.username}</dd>
                </div>

                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-gray-400">IP Address</dt>
                  <dd className="font-mono text-xs text-gray-300 tabular-nums">
                    {selectedLog.ip || "—"}
                  </dd>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <dt className="text-xs text-gray-400">Timestamp</dt>
                <dd className="text-xs text-gray-200 tabular-nums">
                  <span>{new Date(selectedLog.createdAt).toLocaleString()}</span>
                  <span className="block text-gray-500 font-mono mt-0.5">
                    {new Date(selectedLog.createdAt).toISOString()}
                  </span>
                </dd>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-gray-400">Target Type</dt>
                  <dd className="text-gray-200">{selectedLog.targetType}</dd>
                </div>

                <div className="flex flex-col gap-1">
                  <dt className="text-xs text-gray-400">Target ID</dt>
                  <dd className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-gray-200 break-all tabular-nums">
                      {selectedLog.targetId || "—"}
                    </span>
                    {selectedLog.targetId && (
                      <button
                        type="button"
                        onClick={() => handleCopyId("targetId", selectedLog.targetId!)}
                        className="px-2 py-0.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded text-xs text-gray-200 whitespace-nowrap shrink-0 transition-colors"
                      >
                        {copiedField === "targetId" ? "Copied" : "Copy"}
                      </button>
                    )}
                  </dd>
                </div>
              </div>
            </dl>

            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-gray-400">
                {prettyDetails.isJson ? "Details (Formatted JSON)" : "Details"}
              </h3>
              {prettyDetails.text ? (
                <pre className="bg-gray-950 border border-gray-800 rounded p-3 text-xs font-mono text-gray-200 overflow-x-auto whitespace-pre-wrap break-words">
                  {prettyDetails.text}
                </pre>
              ) : (
                <p className="text-xs text-gray-500">No details recorded.</p>
              )}
            </div>
          </aside>
        </div>
      )}

      <ConfirmModal
        open={confirmBulkDelete}
        title="Delete Audit Logs"
        message={`Delete ${selectedIds.length} selected audit log ${
          selectedIds.length === 1 ? "entry" : "entries"
        }? This action cannot be undone.`}
        confirmLabel="Delete Selected"
        confirmVariant="danger"
        loading={bulkDeleting}
        onConfirm={handleBulkDelete}
        onCancel={() => setConfirmBulkDelete(false)}
      />
    </div>
  );
}
