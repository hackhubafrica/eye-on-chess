export interface AuditLogExportEntry {
  id: string;
  adminId?: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: string | null;
  ip: string | null;
  createdAt: string;
  admin: { username: string };
}

export function formatAuditDetails(details: string | null): string {
  if (!details) return "";
  try {
    const parsed = JSON.parse(details);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.entries(parsed)
        .map(([k, v]) => `${k}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : v}`)
        .join(", ");
    }
    return String(parsed);
  } catch {
    return details;
  }
}

export function formatAuditDetailsPretty(details: string | null): { text: string; isJson: boolean } {
  if (!details) return { text: "", isJson: false };
  try {
    const parsed = JSON.parse(details);
    return { text: JSON.stringify(parsed, null, 2), isJson: true };
  } catch {
    return { text: details, isJson: false };
  }
}

export function matchesAuditSearch(entry: AuditLogExportEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const targetMatch = (entry.targetId ?? "").toLowerCase().includes(needle);
  const rawDetailsMatch = (entry.details ?? "").toLowerCase().includes(needle);
  const formattedDetailsMatch = formatAuditDetails(entry.details).toLowerCase().includes(needle);
  return targetMatch || rawDetailsMatch || formattedDetailsMatch;
}

/**
 * Escapes a CSV cell per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export const AUDIT_CSV_HEADERS = [
  "ID",
  "Time",
  "Admin",
  "Action",
  "Target Type",
  "Target ID",
  "Details",
  "IP",
] as const;

export function auditLogsToCsv(logs: AuditLogExportEntry[]): string {
  const headerLine = AUDIT_CSV_HEADERS.map(escapeCsvCell).join(",");
  const rows = logs.map((log) => {
    const parsedTime = new Date(log.createdAt);
    const isoTime = Number.isNaN(parsedTime.getTime())
      ? log.createdAt
      : parsedTime.toISOString();

    return [
      log.id,
      isoTime,
      log.admin?.username || "",
      log.action,
      log.targetType,
      log.targetId || "",
      formatAuditDetails(log.details),
      log.ip || "",
    ]
      .map(escapeCsvCell)
      .join(",");
  });

  return [headerLine, ...rows].join("\r\n");
}

function parseLocalDateBound(dateStr: string, bound: "start" | "end"): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d =
    bound === "start"
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d;
}

export function localDateBoundsToIso(
  startDate: string,
  endDate: string
): { from?: string; to?: string } {
  const result: { from?: string; to?: string } = {};
  if (startDate) {
    const start = parseLocalDateBound(startDate, "start");
    if (start) result.from = start.toISOString();
  }
  if (endDate) {
    const end = parseLocalDateBound(endDate, "end");
    if (end) result.to = end.toISOString();
  }
  return result;
}

export function matchesAuditDateRange(
  entry: AuditLogExportEntry,
  startDate: string,
  endDate: string
): boolean {
  const start = startDate ? parseLocalDateBound(startDate, "start") : null;
  const end = endDate ? parseLocalDateBound(endDate, "end") : null;
  if (!start && !end) return true;

  const createdMs = new Date(entry.createdAt).getTime();
  if (Number.isNaN(createdMs)) return false;
  if (start && createdMs < start.getTime()) return false;
  if (end && createdMs > end.getTime()) return false;
  return true;
}

export function auditLogEntryToJson(entry: AuditLogExportEntry): string {
  return JSON.stringify(entry, null, 2);
}

