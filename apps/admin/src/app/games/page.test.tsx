import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";

const mockToast = { show: vi.fn(), clear: vi.fn() };
const mockAdminRequest = vi.fn();

vi.mock("@eyeonchess/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@eyeonchess/ui")>();
  return {
    ...actual,
    useToast: () => mockToast,
  };
});

vi.mock("../../lib/adminApi", () => ({
  adminRequest: (...args: unknown[]) => mockAdminRequest(...args),
}));

import AdminGamesPage from "./page";

describe("AdminGamesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminRequest.mockResolvedValue({
      games: [
        {
          id: "g1",
          status: "ACTIVE",
          result: null,
          timeControl: "BLITZ",
          createdAt: "2026-10-01T10:00:00Z",
          white: { username: "alice" },
          black: { username: "bob" },
        },
        {
          id: "g2",
          status: "COMPLETED",
          result: "WHITE_WIN",
          timeControl: "RAPID",
          createdAt: "2026-10-01T09:00:00Z",
          white: { username: "carol" },
          black: { username: "dave" },
        },
        {
          id: "g3",
          status: "COMPLETED",
          result: "DRAW",
          timeControl: "RAPID",
          createdAt: "2026-10-01T08:00:00Z",
          white: { username: "eve" },
          black: { username: "frank" },
        },
        {
          id: "g4",
          status: "ABORTED",
          result: "ABORTED",
          timeControl: "BULLET",
          createdAt: "2026-10-01T07:00:00Z",
          white: { username: "grace" },
          black: { username: "heidi" },
        },
      ],
      pagination: { page: 1, limit: 20, total: 4, totalPages: 1 },
    });
  });

  it("renders status totals summary row in mobile cards view", async () => {
    render(<AdminGamesPage />);

    const summary = await waitFor(() => screen.getByLabelText("Game status summary"));
    const utils = within(summary);

    expect(utils.getByText("WAITING").parentElement).toHaveTextContent("0");
    expect(utils.getByText("ACTIVE").parentElement).toHaveTextContent("1");
    expect(utils.getByText("COMPLETED").parentElement).toHaveTextContent("2");
    expect(utils.getByText("ABORTED").parentElement).toHaveTextContent("1");
  });
});
