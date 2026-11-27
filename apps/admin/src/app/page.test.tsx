import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";

const mockAdminRequest = vi.fn();

vi.mock("../lib/adminApi", () => ({
  adminRequest: (...args: unknown[]) => mockAdminRequest(...args),
}));

import AdminDashboard from "./page";

const BASE_DASHBOARD = {
  stats: {
    totalUsers: 12,
    activeUsers: 10,
    verifiedUsers: 9,
    newUsersWeek: 2,
    totalGames: 20,
    activeGames: 1,
    completedGames: 18,
    abortedGames: 1,
    gamesToday: 3,
    gamesWeek: 8,
    gamesMonth: 15,
    botGames: 12,
    humanGames: 8,
    analysisQueueDepth: 0,
    onlineCount: 2,
    enabledBots: 5,
    totalBots: 6,
  },
  resultDistribution: [
    { result: "WHITE_WIN", count: 9 },
    { result: "BLACK_WIN", count: 6 },
    { result: "DRAW", count: 3 },
  ],
  timeControlDistribution: [{ timeControl: "RAPID", count: 20 }],
  topBots: [{ name: "Woody", avatar: "♟️", elo: 800, games: 10 }],
  recentAudit: [
    {
      action: "USER_ROLE_UPDATED_SUPER_LONG_AUDIT_EVENT_NAME",
      admin: "superadmin_long_username",
      createdAt: new Date(Date.now() - 5 * 60000).toISOString(),
    },
  ],
  settings: {
    siteName: "EyeOnChess",
    registrationOpen: true,
    maxUsers: 0,
    requireEmailVerification: false,
  },
};

describe("AdminDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders Recent Audit inside a horizontally scrollable table on mobile", async () => {
    mockAdminRequest.mockResolvedValue(BASE_DASHBOARD);
    render(<AdminDashboard />);

    expect(await screen.findByText("Recent Audit")).toBeInTheDocument();

    const scrollContainer = screen.getByLabelText("Recent audit table");
    expect(scrollContainer).toHaveClass("overflow-x-auto");
    expect(scrollContainer.parentElement).toHaveClass("min-w-0");

    const table = within(scrollContainer).getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Action" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Admin" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Time" })).toBeInTheDocument();
    expect(
      within(table).getByText("USER_ROLE_UPDATED_SUPER_LONG_AUDIT_EVENT_NAME")
    ).toBeInTheDocument();
    expect(within(table).getByText("superadmin_long_username")).toBeInTheDocument();
    expect(within(table).getByText("5m ago")).toBeInTheDocument();
  });

  it("renders empty state when there are no recent audit entries", async () => {
    mockAdminRequest.mockResolvedValue({
      ...BASE_DASHBOARD,
      recentAudit: [],
    });
    render(<AdminDashboard />);

    expect(await screen.findByText("Recent Audit")).toBeInTheDocument();
    expect(screen.getByText("No actions yet")).toBeInTheDocument();
    expect(screen.queryByLabelText("Recent audit table")).not.toBeInTheDocument();
  });
});
