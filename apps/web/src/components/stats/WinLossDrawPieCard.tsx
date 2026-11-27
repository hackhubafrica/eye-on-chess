"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { Skeleton } from "@eyeonchess/ui";

export interface WinLossDrawPieCardProps {
  wins: number;
  losses: number;
  draws: number;
  loading?: boolean;
  title?: string;
  className?: string;
}

const SLICE_CONFIG = [
  { key: "wins", name: "Wins", color: "#22c55e" },
  { key: "draws", name: "Draws", color: "#9ca3af" },
  { key: "losses", name: "Losses", color: "#ef4444" },
] as const;

export default function WinLossDrawPieCard({
  wins,
  losses,
  draws,
  loading = false,
  title = "Game Record",
  className = "",
}: WinLossDrawPieCardProps) {
  if (loading) {
    return <Skeleton className={`h-52 rounded-lg ${className}`.trim()} />;
  }

  const total = wins + losses + draws;
  const counts: Record<"wins" | "draws" | "losses", number> = { wins, draws, losses };

  const slices = SLICE_CONFIG.map((slice) => {
    const value = counts[slice.key];
    const pct = total > 0 ? ((value / total) * 100).toFixed(1) : "0.0";
    return {
      name: slice.name,
      value,
      pct,
      color: slice.color,
    };
  });

  const chartData = slices.filter((slice) => slice.value > 0);

  return (
    <section
      aria-label={title}
      className={`bg-gray-800 border border-gray-700 rounded-lg p-4 text-left ${className}`.trim()}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <h3 className="text-sm font-semibold text-gray-300">{title}</h3>
        {total > 0 && (
          <span className="text-xs text-gray-400 tabular-nums">
            {total} {total === 1 ? "game" : "games"}
          </span>
        )}
      </div>

      {total === 0 ? (
        <p className="text-sm text-gray-400 py-8 text-center">
          Play a completed game to see your win/loss/draw breakdown.
        </p>
      ) : (
        <div className="flex flex-col sm:flex-row items-center gap-4">
          <div className="relative w-44 h-44 shrink-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={chartData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={72}
                  paddingAngle={chartData.length > 1 ? 2 : 0}
                  stroke="none"
                  isAnimationActive={false}
                >
                  {chartData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value, name) => {
                    const count = typeof value === "number" ? value : Number(value ?? 0);
                    const pct = total > 0 ? ((count / total) * 100).toFixed(1) : "0.0";
                    return [`${count} (${pct}%)`, String(name ?? "")];
                  }}
                  contentStyle={{
                    backgroundColor: "#111827",
                    borderColor: "#374151",
                    borderRadius: "0.5rem",
                    fontSize: "0.75rem",
                    color: "#f9fafb",
                  }}
                  itemStyle={{ color: "#f9fafb" }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
              aria-hidden="true"
            >
              <span className="text-xl font-bold text-white tabular-nums">{total}</span>
              <span className="text-xs text-gray-400">{total === 1 ? "game" : "games"}</span>
            </div>
          </div>

          <div className="flex-1 w-full space-y-2.5">
            {slices.map((item) => (
              <div key={item.name} className="flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: item.color }}
                    aria-hidden="true"
                  />
                  <span className="text-gray-300 font-medium">{item.name}</span>
                </div>
                <div className="flex items-center gap-2 tabular-nums shrink-0">
                  <span className="text-gray-200 font-semibold">{item.value}</span>
                  <span className="text-gray-400 text-xs w-12 text-right">{item.pct}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
