"use client";

import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { adminRequest } from "../lib/adminApi";
import { Skeleton } from "@eyeonchess/ui";

export interface AuditHourlyPoint {
  hour: string;
  label: string;
  count: number;
}

export interface TopAuditAction {
  action: string;
  count: number;
}

export interface AuditMetricsData {
  totalEvents24h: number;
  activeAdmins24h: number;
  peakHour: { label: string; count: number } | null;
  eventsPerHour: AuditHourlyPoint[];
  topActions: TopAuditAction[];
}

export interface AuditDashboardProps {
  refreshTrigger?: number;
}

export default function AuditDashboard({ refreshTrigger = 0 }: AuditDashboardProps) {
  const [metrics, setMetrics] = useState<AuditMetricsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);

    adminRequest("get", "/api/v1/admin/audit-log/metrics")
      .then((data) => {
        if (active) setMetrics(data);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [refreshTrigger]);

  if (loading) {
    return (
      <section aria-label="Audit Dashboard" className="space-y-3 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-lg" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg" />
        </div>
      </section>
    );
  }

  if (error || !metrics) {
    return (
      <section
        aria-label="Audit Dashboard"
        className="bg-gray-900 border border-gray-800 rounded-lg p-4 mb-6"
      >
        <p className="text-xs text-gray-400">Unable to load 24-hour audit metrics.</p>
      </section>
    );
  }

  return (
    <section aria-label="Audit Dashboard" className="space-y-3 mb-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
          <p className="text-xs text-gray-400 mb-1">24h Events</p>
          <p className="text-2xl font-bold text-blue-400 tabular-nums">
            {metrics.totalEvents24h}
          </p>
        </div>

        <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
          <p className="text-xs text-gray-400 mb-1">Peak Hour (UTC)</p>
          <p className="text-2xl font-bold text-white tabular-nums">
            {metrics.peakHour ? `${metrics.peakHour.label} (${metrics.peakHour.count})` : "—"}
          </p>
        </div>

        <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
          <p className="text-xs text-gray-400 mb-1">Active Admins (24h)</p>
          <p className="text-2xl font-bold text-emerald-400 tabular-nums">
            {metrics.activeAdmins24h}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-gray-300">Events per hour</h2>
            <span className="text-xs text-gray-500">Last 24 hours</span>
          </div>
          {metrics.totalEvents24h === 0 ? (
            <p className="text-sm text-gray-500 py-14 text-center">
              No audit events recorded in the last 24 hours.
            </p>
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={metrics.eventsPerHour}
                  margin={{ top: 6, right: 8, left: -12, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="auditHourlyFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#1f2937" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="#6b7280"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={24}
                  />
                  <YAxis
                    allowDecimals={false}
                    stroke="#6b7280"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    formatter={(value) => [String(value ?? 0), "Events"]}
                    contentStyle={{
                      backgroundColor: "#111827",
                      borderColor: "#374151",
                      borderRadius: "0.5rem",
                      fontSize: "0.75rem",
                      color: "#f9fafb",
                    }}
                    itemStyle={{ color: "#f9fafb" }}
                  />
                  <Area
                    type="monotone"
                    dataKey="count"
                    stroke="#60a5fa"
                    strokeWidth={2}
                    fill="url(#auditHourlyFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-gray-300">Top Admin Actions</h2>
            <span className="text-xs text-gray-500">Last 24 hours</span>
          </div>
          {metrics.topActions.length === 0 ? (
            <p className="text-sm text-gray-500 py-14 text-center">
              No admin actions recorded in the last 24 hours.
            </p>
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={metrics.topActions}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 8, bottom: 0 }}
                >
                  <CartesianGrid stroke="#1f2937" strokeDasharray="3 3" horizontal={false} />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    stroke="#6b7280"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="action"
                    width={118}
                    stroke="#9ca3af"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    formatter={(value) => [String(value ?? 0), "Count"]}
                    contentStyle={{
                      backgroundColor: "#111827",
                      borderColor: "#374151",
                      borderRadius: "0.5rem",
                      fontSize: "0.75rem",
                      color: "#f9fafb",
                    }}
                    itemStyle={{ color: "#f9fafb" }}
                  />
                  <Bar
                    dataKey="count"
                    fill="#3b82f6"
                    radius={[0, 4, 4, 0]}
                    barSize={16}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
