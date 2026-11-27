export interface HistoryGameRecord {
  id: string;
  status: string;
  result: string | null;
  termination: string | null;
  timeControl: string;
  isVsBot: boolean;
  botElo: number | null;
  createdAt: string;
  endedAt: string | null;
  whiteId: string | null;
  blackId: string | null;
  white: { username: string; rating: number } | null;
  black: { username: string; rating: number } | null;
}

export type DatePreset = "all" | "7d" | "30d" | "custom";

export function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getPresetDateRange(
  preset: "all" | "7d" | "30d",
  now = new Date()
): { startDate: string; endDate: string } {
  if (preset === "all") {
    return { startDate: "", endDate: "" };
  }
  const daysBack = preset === "7d" ? 6 : 29;
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
  return {
    startDate: formatLocalDateInput(start),
    endDate: formatLocalDateInput(end),
  };
}

function parseLocalDateStart(dateStr: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d;
}

function parseLocalDateEnd(dateStr: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 23, 59, 59, 999);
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
    const start = parseLocalDateStart(startDate);
    if (start) result.from = start.toISOString();
  }
  if (endDate) {
    const end = parseLocalDateEnd(endDate);
    if (end) result.to = end.toISOString();
  }
  return result;
}

export function filterGamesByDateRange<T extends { createdAt: string }>(
  games: T[],
  startDate: string,
  endDate: string
): T[] {
  const start = startDate ? parseLocalDateStart(startDate) : null;
  const end = endDate ? parseLocalDateEnd(endDate) : null;
  if (!start && !end) return games;

  const startMs = start ? start.getTime() : null;
  const endMs = end ? end.getTime() : null;

  return games.filter((game) => {
    const createdMs = new Date(game.createdAt).getTime();
    if (Number.isNaN(createdMs)) return false;
    if (startMs !== null && createdMs < startMs) return false;
    if (endMs !== null && createdMs > endMs) return false;
    return true;
  });
}

export function getPlayerColor(game: HistoryGameRecord, userId: string): "White" | "Black" | "" {
  if (game.whiteId === userId) return "White";
  if (game.blackId === userId) return "Black";
  return "";
}

export function getOpponentLabel(game: HistoryGameRecord, userId: string): string {
  if (game.isVsBot) return `Bot (${game.botElo ?? "?"})`;
  if (game.whiteId === userId) return game.black?.username || "?";
  return game.white?.username || "?";
}

export function getPlayerOutcome(
  game: HistoryGameRecord,
  userId: string
): "win" | "loss" | "draw" | "aborted" {
  if (!game.result || game.result === "ABORTED") return "aborted";
  if (game.result === "DRAW") return "draw";
  const playerIsWhite = game.whiteId === userId;
  if (
    (game.result === "WHITE_WIN" && playerIsWhite) ||
    (game.result === "BLACK_WIN" && !playerIsWhite)
  ) {
    return "win";
  }
  return "loss";
}

const OUTCOME_CSV_LABELS: Record<"win" | "loss" | "draw" | "aborted", string> = {
  win: "Win",
  loss: "Loss",
  draw: "Draw",
  aborted: "Aborted",
};

/**
 * Escapes a value per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export const CSV_HEADERS = [
  "Game ID",
  "Date",
  "Color",
  "Opponent",
  "Result",
  "Termination",
  "Time Control",
] as const;

export function gamesToCsv(games: HistoryGameRecord[], userId: string): string {
  const headerLine = CSV_HEADERS.map(escapeCsvCell).join(",");
  const rows = games.map((game) => {
    const parsedDate = new Date(game.createdAt);
    const formattedDate = Number.isNaN(parsedDate.getTime())
      ? game.createdAt
      : parsedDate.toISOString();
    const outcome = OUTCOME_CSV_LABELS[getPlayerOutcome(game, userId)];
    const termination = game.termination ? game.termination.toLowerCase() : "";

    return [
      game.id,
      formattedDate,
      getPlayerColor(game, userId),
      getOpponentLabel(game, userId),
      outcome,
      termination,
      game.timeControl,
    ]
      .map(escapeCsvCell)
      .join(",");
  });

  return [headerLine, ...rows].join("\r\n");
}

export function buildCsvFilename(startDate: string, endDate: string): string {
  if (startDate && endDate) {
    return `eyeonchess-history-${startDate}-to-${endDate}.csv`;
  }
  if (startDate) {
    return `eyeonchess-history-from-${startDate}.csv`;
  }
  if (endDate) {
    return `eyeonchess-history-until-${endDate}.csv`;
  }
  return "eyeonchess-history-all.csv";
}
