import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { mockApiGet, mockToastShow } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
  mockToastShow: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({}),
  useSearchParams: () => ({ get: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const mockAuthState = {
  user: { id: "1", username: "testuser", email: "test@test.com", rating: 1200 },
  isLoading: false,
  fetchMe: vi.fn(),
};

vi.mock("../../stores/auth", () => ({
  useAuthStore: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(mockAuthState) : mockAuthState,
}));

vi.mock("../../lib/api", () => ({
  default: {
    get: mockApiGet,
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@eyeonchess/ui", () => ({
  Skeleton: ({ className }: { className?: string }) => (
    <div data-testid="skeleton" className={className} />
  ),
  useToast: () => ({ show: mockToastShow, clear: vi.fn() }),
}));

vi.mock("../../components/GameNoteEditor", () => ({
  default: () => <div data-testid="game-note-editor" />,
}));

vi.mock("../../components/ExportPGN", () => ({
  default: () => <div data-testid="export-pgn" />,
}));

vi.mock("@eyeonchess/chess", () => ({
  RESULT_LABELS: {
    WHITE_WIN: "White wins",
    BLACK_WIN: "Black wins",
    DRAW: "Draw",
    ABORTED: "Aborted",
  },
}));

import HistoryPage from "./page";
import { escapeCsvCell, gamesToCsv } from "../../lib/historyExport";

const SAMPLE_GAMES = [
  {
    id: "game-1",
    status: "COMPLETED",
    result: "WHITE_WIN",
    termination: "CHECKMATE",
    timeControl: "RAPID",
    isVsBot: false,
    botElo: null,
    createdAt: "2026-11-10T14:30:00.000Z",
    endedAt: "2026-11-10T14:45:00.000Z",
    whiteId: "1",
    blackId: "2",
    white: { username: "testuser", rating: 1200 },
    black: { username: "alice", rating: 1250 },
  },
  {
    id: "game-2",
    status: "COMPLETED",
    result: "WHITE_WIN",
    termination: "RESIGNATION",
    timeControl: "BLITZ",
    isVsBot: true,
    botElo: 1400,
    createdAt: "2026-11-20T18:00:00.000Z",
    endedAt: "2026-11-20T18:10:00.000Z",
    whiteId: null,
    blackId: "1",
    white: null,
    black: { username: "testuser", rating: 1200 },
  },
];

describe("HistoryPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiGet.mockReturnValue(new Promise(() => {}));
  });

  it("renders the Game History heading", () => {
    render(<HistoryPage />);
    expect(screen.getByText("Game History")).toBeInTheDocument();
  });

  it("shows loading skeletons while loading", () => {
    render(<HistoryPage />);
    const skeletons = screen.getAllByTestId("skeleton");
    expect(skeletons.length).toBeGreaterThan(0);
  });

  it("renders back to play link", () => {
    render(<HistoryPage />);
    const link = screen.getByText(/Back to Play/);
    expect(link).toHaveAttribute("href", "/play");
  });

  it("applies custom date inputs and quick presets to query the API with fallback filtering", async () => {
    mockApiGet.mockResolvedValue({
      data: {
        games: SAMPLE_GAMES,
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      },
    });

    render(<HistoryPage />);

    await waitFor(() => {
      expect(screen.getByText(/vs alice/)).toBeInTheDocument();
      expect(screen.getByText(/vs Bot \(1400\)/)).toBeInTheDocument();
    });

    const fromInput = screen.getByLabelText("From");
    const toInput = screen.getByLabelText("To");

    fireEvent.change(fromInput, { target: { value: "2026-11-15" } });
    fireEvent.change(toInput, { target: { value: "2026-11-25" } });

    await waitFor(() => {
      const lastCallUrl = mockApiGet.mock.calls.at(-1)?.[0] as string;
      expect(lastCallUrl).toContain("/api/v1/games/history?");
      expect(lastCallUrl).toContain("from=");
      expect(lastCallUrl).toContain("to=");
    });

    // Fallback filters out game-1 (Nov 10) even if mocked API returned both
    expect(screen.queryByText(/vs alice/)).not.toBeInTheDocument();
    expect(screen.getByText(/vs Bot \(1400\)/)).toBeInTheDocument();

    // Quick preset populates dates and queries again
    const callsBeforePreset = mockApiGet.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    expect((fromInput as HTMLInputElement).value).not.toBe("");
    expect((toInput as HTMLInputElement).value).not.toBe("");
    await waitFor(() => {
      expect(mockApiGet.mock.calls.length).toBeGreaterThan(callsBeforePreset);
    });

    // Clear resets inputs back to All time
    const callsBeforeClear = mockApiGet.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((fromInput as HTMLInputElement).value).toBe("");
    expect((toInput as HTMLInputElement).value).toBe("");
    await waitFor(() => {
      expect(mockApiGet.mock.calls.length).toBeGreaterThan(callsBeforeClear);
    });
  });

  it("shows validation error when start date is after end date", async () => {
    mockApiGet.mockResolvedValue({
      data: {
        games: SAMPLE_GAMES,
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      },
    });

    render(<HistoryPage />);
    await waitFor(() => {
      expect(screen.getByText(/vs alice/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-25" } });
    await waitFor(() => {
      expect(mockApiGet.mock.calls.length).toBeGreaterThan(1);
    });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-10" } });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Start date must be on or before end date."
    );
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();
  });

  it("exports all matching pages to CSV when Export CSV is clicked", async () => {
    mockApiGet
      // Initial page load
      .mockResolvedValueOnce({
        data: {
          games: [SAMPLE_GAMES[0]],
          pagination: { page: 1, limit: 20, total: 2, totalPages: 2 },
        },
      })
      // Export fetch page 1
      .mockResolvedValueOnce({
        data: {
          games: [SAMPLE_GAMES[0]],
          pagination: { page: 1, limit: 50, total: 2, totalPages: 2 },
        },
      })
      // Export fetch page 2
      .mockResolvedValueOnce({
        data: {
          games: [SAMPLE_GAMES[1]],
          pagination: { page: 2, limit: 50, total: 2, totalPages: 2 },
        },
      });

    let capturedBlob: Blob | null = null;
    const createObjectURLSpy = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "blob:history-csv";
    });
    const revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLSpy,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLSpy,
      writable: true,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<HistoryPage />);

    await waitFor(() => {
      expect(screen.getByText(/vs alice/)).toBeInTheDocument();
    });

    const exportButton = screen.getByRole("button", { name: "Export CSV" });
    expect(exportButton).toBeEnabled();
    fireEvent.click(exportButton);

    await waitFor(() => {
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    });

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:history-csv");
    expect(mockToastShow).toHaveBeenCalledWith("Exported 2 games to CSV");
    expect(capturedBlob).not.toBeNull();

    const csvText = await capturedBlob!.text();
    const lines = csvText.split("\r\n");
    expect(lines[0]).toBe("Game ID,Date,Color,Opponent,Result,Termination,Time Control");
    expect(lines[1]).toContain("game-1,2026-11-10T14:30:00.000Z,White,alice,Win,checkmate,RAPID");
    expect(lines[2]).toContain(
      "game-2,2026-11-20T18:00:00.000Z,Black,Bot (1400),Loss,resignation,BLITZ"
    );

    clickSpy.mockRestore();
  });
});

describe("historyExport helpers", () => {
  it("escapes commas, quotes, and formula injection characters", () => {
    expect(escapeCsvCell('=cmd|" /C calc"!A0')).toBe(`"'=cmd|"" /C calc""!A0"`);
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("alice, jr")).toBe('"alice, jr"');
  });

  it("serializes full game records to CSV", () => {
    const csv = gamesToCsv([SAMPLE_GAMES[0]], "1");
    expect(csv).toBe(
      [
        "Game ID,Date,Color,Opponent,Result,Termination,Time Control",
        "game-1,2026-11-10T14:30:00.000Z,White,alice,Win,checkmate,RAPID",
      ].join("\r\n")
    );
  });
});
