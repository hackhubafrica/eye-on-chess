import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="recharts-responsive-container" style={{ width: 176, height: 176 }}>
        {children}
      </div>
    ),
  };
});

import WinLossDrawPieCard from "./WinLossDrawPieCard";

describe("WinLossDrawPieCard", () => {
  it("renders donut chart, center total, and percentage legend", () => {
    render(<WinLossDrawPieCard title="Win / Loss / Draw Breakdown" wins={6} draws={2} losses={2} />);

    expect(screen.getByText("Win / Loss / Draw Breakdown")).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("10 games")).toBeInTheDocument();

    expect(screen.getByText("Wins")).toBeInTheDocument();
    expect(screen.getByText("60.0%")).toBeInTheDocument();
    expect(screen.getByText("Draws")).toBeInTheDocument();
    expect(screen.getByText("Losses")).toBeInTheDocument();
    expect(screen.getAllByText("20.0%")).toHaveLength(2);
    expect(screen.getByTestId("recharts-responsive-container")).toBeInTheDocument();
  });

  it("renders empty state when total games is 0", () => {
    render(<WinLossDrawPieCard wins={0} draws={0} losses={0} />);

    expect(
      screen.getByText("Play a completed game to see your win/loss/draw breakdown.")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("recharts-responsive-container")).not.toBeInTheDocument();
  });

  it("renders loading skeleton when loading is true", () => {
    const { container } = render(<WinLossDrawPieCard wins={0} draws={0} losses={0} loading />);
    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
  });
});
