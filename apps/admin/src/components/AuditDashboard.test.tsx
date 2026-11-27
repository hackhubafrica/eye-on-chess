import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mockAdminRequest = vi.fn();

vi.mock("../lib/adminApi", () => ({
  adminRequest: (...args: unknown[]) => mockAdminRequest(...args),
}));

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="recharts-responsive-container" style={{ width: 320, height: 180 }}>
        {children}
      </div>
    ),
  };
});

import AuditDashboard from "./AuditDashboard";

describe("AuditDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders 24h KPIs, Events per hour AreaChart, and Top Admin Actions BarChart", async () => {
    mockAdminRequest.mockResolvedValue({
      totalEvents24h: 14,
      activeAdmins24h: 3,
      peakHour: { label: "14:00", count: 5 },
      eventsPerHour: [
        { hour: "2026-11-27T13:00:00Z", label: "13:00", count: 2 },
        { hour: "2026-11-27T14:00:00Z", label: "14:00", count: 5 },
      ],
      topActions: [
        { action: "user.update", count: 9 },
        { action: "settings.update", count: 5 },
      ],
    });

    render(<AuditDashboard />);

    expect(await screen.findByText("14")).toBeInTheDocument();
    expect(screen.getByText("14:00 (5)")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("Events per hour")).toBeInTheDocument();
    expect(screen.getByText("Top Admin Actions")).toBeInTheDocument();
    expect(screen.getAllByTestId("recharts-responsive-container")).toHaveLength(2);
  });

  it("renders empty states when 0 events occurred in the last 24 hours", async () => {
    mockAdminRequest.mockResolvedValue({
      totalEvents24h: 0,
      activeAdmins24h: 0,
      peakHour: null,
      eventsPerHour: [],
      topActions: [],
    });

    render(<AuditDashboard />);

    expect(
      await screen.findByText("No audit events recorded in the last 24 hours.")
    ).toBeInTheDocument();
    expect(screen.getByText("No admin actions recorded in the last 24 hours.")).toBeInTheDocument();
  });
});
