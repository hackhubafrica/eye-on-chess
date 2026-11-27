"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import api from "../../lib/api";
import { useAuthStore } from "../../stores/auth";

interface MarketItem {
  pair: "BTC/USDC" | "ETH/USDC" | "SOL/USDC" | "USDC/USD" | "USDC/KES";
  base: string;
  quote: string;
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24hBase: number;
  history: Array<{ time: string; price: number }>;
  bids: Array<{ price: number; size: number }>;
  asks: Array<{ price: number; size: number }>;
}

interface MarketsResponse {
  markets: MarketItem[];
  rateSource: "live" | "reference";
  feeBps: number;
  updatedAt: string;
}

interface ExchangeBalanceItem {
  currency: string;
  symbol: string;
  decimals: number;
  balanceAtomic: string;
  balanceFormatted: string;
  heldAtomic: string;
  heldFormatted: string;
}

interface ExchangeOrderItem {
  id: string;
  pair: string;
  baseCurrency: string;
  quoteCurrency: string;
  side: "BUY" | "SELL";
  orderType: "MARKET" | "LIMIT";
  baseAmountFormatted: string;
  quoteAmountFormatted: string;
  executionPrice: number;
  feeFormatted: string;
  feeCurrency: string;
  status: "FILLED" | "OPEN" | "CANCELLED";
  createdAt: string;
}

interface OrdersResponse {
  orders: ExchangeOrderItem[];
  balances: ExchangeBalanceItem[];
}

export default function ExchangePage() {
  const router = useRouter();
  const { user, isLoading, fetchMe } = useAuthStore();
  const [marketsData, setMarketsData] = useState<MarketsResponse | null>(null);
  const [ordersData, setOrdersData] = useState<OrdersResponse | null>(null);
  const [selectedPair, setSelectedPair] = useState<MarketItem["pair"]>("BTC/USDC");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [amount, setAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadExchange = useCallback(async () => {
    try {
      const [marketsRes, ordersRes] = await Promise.all([
        api.get<MarketsResponse>("/api/v1/exchange/markets"),
        api.get<OrdersResponse>("/api/v1/exchange/orders"),
      ]);
      setMarketsData(marketsRes.data);
      setOrdersData(ordersRes.data);
      setError("");
    } catch {
      setError("Could not load market exchange data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  useEffect(() => {
    if (!isLoading && !user) router.push("/login");
    if (user) void loadExchange();
  }, [isLoading, user, router, loadExchange]);

  const activeMarket = useMemo(() => {
    if (!marketsData?.markets.length) return null;
    return marketsData.markets.find((m) => m.pair === selectedPair) ?? marketsData.markets[0];
  }, [marketsData, selectedPair]);

  useEffect(() => {
    if (activeMarket && orderType === "LIMIT" && !limitPrice) {
      setLimitPrice(String(activeMarket.price));
    }
  }, [activeMarket, orderType, limitPrice]);

  const baseBalance = useMemo(
    () => ordersData?.balances.find((b) => b.currency === activeMarket?.base) ?? null,
    [ordersData, activeMarket]
  );
  const quoteBalance = useMemo(
    () => ordersData?.balances.find((b) => b.currency === activeMarket?.quote) ?? null,
    [ordersData, activeMarket]
  );

  const effectivePrice =
    orderType === "LIMIT" && Number(limitPrice) > 0
      ? Number(limitPrice)
      : (activeMarket?.price ?? 0);

  const numericAmount = Number(amount);
  const estimatedQuoteTotal =
    Number.isFinite(numericAmount) && numericAmount > 0 && effectivePrice > 0
      ? numericAmount * effectivePrice
      : 0;
  const feeBps = marketsData?.feeBps ?? 10;
  const estimatedFee =
    side === "BUY"
      ? (Number.isFinite(numericAmount) && numericAmount > 0 ? numericAmount * (feeBps / 10_000) : 0)
      : estimatedQuoteTotal * (feeBps / 10_000);

  function applyBalancePercentage(pct: number) {
    if (!activeMarket) return;
    if (side === "SELL") {
      const available = Number(baseBalance?.balanceFormatted ?? 0);
      if (available <= 0) return;
      const val = (available * pct) / 100;
      setAmount(val.toFixed(Math.min(6, baseBalance?.decimals ?? 6)).replace(/\.?0+$/, ""));
    } else {
      const availableQuote = Number(quoteBalance?.balanceFormatted ?? 0);
      if (availableQuote <= 0 || effectivePrice <= 0) return;
      const maxBase = (availableQuote * pct) / 100 / effectivePrice;
      setAmount(maxBase.toFixed(Math.min(6, baseBalance?.decimals ?? 6)).replace(/\.?0+$/, ""));
    }
  }

  async function handleSubmitOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeMarket) return;
    setSubmitting(true);
    setError("");
    setMessage("");

    try {
      const { data } = await api.post<{ order: ExchangeOrderItem }>(
        "/api/v1/exchange/orders",
        {
          pair: activeMarket.pair,
          side,
          orderType,
          amount: amount.trim(),
          ...(orderType === "LIMIT" ? { limitPrice: limitPrice.trim() } : {}),
        },
        { headers: { "Idempotency-Key": crypto.randomUUID() } }
      );
      setAmount("");
      setMessage(
        `${data.order.side} ${data.order.baseAmountFormatted} ${data.order.baseCurrency} (${data.order.status.toLowerCase()}) at ${data.order.executionPrice.toLocaleString()} ${data.order.quoteCurrency}.`
      );
      await loadExchange();
    } catch (err: unknown) {
      const apiErr = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(apiErr || "Order submission failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    setCancellingId(orderId);
    setError("");
    setMessage("");
    try {
      await api.delete(`/api/v1/exchange/orders/${orderId}`);
      setMessage("Limit order cancelled and funds unlocked.");
      await loadExchange();
    } catch (err: unknown) {
      const apiErr = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(apiErr || "Could not cancel order.");
    } finally {
      setCancellingId("");
    }
  }

  if (isLoading || !user || loading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-gray-400">Loading market exchange...</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 p-4 pt-8 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-800 pb-4">
        <div>
          <p className="text-xs text-gray-400">Multi-Currency Spot Market</p>
          <h1 className="text-2xl font-bold tracking-tight">Market Exchange</h1>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link
            href="/wallet"
            className="rounded-lg border border-gray-700 px-4 py-2 font-medium text-gray-200 hover:bg-gray-800 transition-colors whitespace-nowrap shrink-0"
          >
            Wallet & External Custody
          </Link>
          {user.role === "ADMIN" && (
            <Link
              href="/escrow"
              className="rounded-lg border border-gray-700 px-4 py-2 font-medium text-gray-200 hover:bg-gray-800 transition-colors whitespace-nowrap shrink-0"
            >
              Escrow Console
            </Link>
          )}
          <Link href="/play" className="text-gray-400 hover:text-white whitespace-nowrap shrink-0">
            Back to Play
          </Link>
        </div>
      </header>

      {(error || message) && (
        <p
          role={error ? "alert" : "status"}
          className={`rounded-lg border px-4 py-3 text-sm ${
            error
              ? "border-red-800 bg-red-950/40 text-red-300"
              : "border-emerald-800 bg-emerald-950/40 text-emerald-300"
          }`}
        >
          {error || message}
        </p>
      )}

      {/* Market Pair Selector Strip */}
      <div className="flex flex-wrap items-center gap-2">
        {(marketsData?.markets ?? []).map((market) => {
          const active = activeMarket?.pair === market.pair;
          return (
            <button
              key={market.pair}
              type="button"
              onClick={() => {
                setSelectedPair(market.pair);
                setLimitPrice(String(market.price));
              }}
              className={`rounded-lg border px-4 py-2 text-left transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? "border-blue-500 bg-gray-800 text-white"
                  : "border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700"
              }`}
            >
              <div className="flex items-center gap-3 text-xs">
                <span className="font-semibold text-white">{market.pair}</span>
                <span className="font-mono tabular-nums text-gray-200">
                  {market.price.toLocaleString()}
                </span>
                <span
                  className={`font-mono tabular-nums ${
                    market.change24hPct >= 0 ? "text-emerald-400" : "text-red-400"
                  }`}
                >
                  {market.change24hPct >= 0 ? "+" : ""}
                  {market.change24hPct.toFixed(2)}%
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {activeMarket && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left 8 cols: Market Stats + Chart + Order Book */}
          <div className="lg:col-span-8 space-y-6 min-w-0">
            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-gray-800 pb-4 mb-4">
                <div>
                  <h2 className="text-xl font-bold text-white">{activeMarket.pair}</h2>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {marketsData?.rateSource === "live" ? "Live spot feed" : "Reference market rate"} · Fee{" "}
                    {(feeBps / 100).toFixed(2)}%
                  </p>
                </div>
                <div className="flex flex-wrap gap-6 text-xs">
                  <div>
                    <p className="text-gray-400">Last Price</p>
                    <p className="text-base font-semibold font-mono tabular-nums text-white">
                      {activeMarket.price.toLocaleString()} {activeMarket.quote}
                    </p>
                  </div>
                  <div>
                    <p className="text-gray-400">24h High</p>
                    <p className="text-sm font-mono tabular-nums text-gray-200">
                      {activeMarket.high24h.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-gray-400">24h Low</p>
                    <p className="text-sm font-mono tabular-nums text-gray-200">
                      {activeMarket.low24h.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-gray-400">24h Volume</p>
                    <p className="text-sm font-mono tabular-nums text-gray-200">
                      {activeMarket.volume24hBase.toLocaleString()} {activeMarket.base}
                    </p>
                  </div>
                </div>
              </div>

              <div className="h-64 w-full" aria-label={`${activeMarket.pair} price chart`}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={activeMarket.history}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id="exchangePriceFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#1f2937" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="time"
                      stroke="#6b7280"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={24}
                    />
                    <YAxis
                      domain={["auto", "auto"]}
                      stroke="#6b7280"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                    />
                    <Tooltip
                      formatter={(value) => [
                        `${Number(value ?? 0).toLocaleString()} ${activeMarket.quote}`,
                        activeMarket.pair,
                      ]}
                      contentStyle={{
                        backgroundColor: "#111827",
                        borderColor: "#374151",
                        borderRadius: "0.5rem",
                        fontSize: "0.75rem",
                        color: "#f9fafb",
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="price"
                      stroke="#60a5fa"
                      strokeWidth={2}
                      fill="url(#exchangePriceFill)"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Order Book Depth */}
            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5">
              <h3 className="text-sm font-semibold text-gray-200 mb-3">Order Book Depth</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div>
                  <div className="flex justify-between text-xs text-gray-400 border-b border-gray-800 pb-2 mb-1">
                    <span>Bid Price ({activeMarket.quote})</span>
                    <span>Size ({activeMarket.base})</span>
                  </div>
                  <div className="divide-y divide-gray-800/70 text-xs font-mono tabular-nums">
                    {activeMarket.bids.map((row, idx) => (
                      <div key={idx} className="flex justify-between py-1.5">
                        <span className="text-emerald-400">{row.price.toLocaleString()}</span>
                        <span className="text-gray-200">{row.size}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs text-gray-400 border-b border-gray-800 pb-2 mb-1">
                    <span>Ask Price ({activeMarket.quote})</span>
                    <span>Size ({activeMarket.base})</span>
                  </div>
                  <div className="divide-y divide-gray-800/70 text-xs font-mono tabular-nums">
                    {activeMarket.asks.map((row, idx) => (
                      <div key={idx} className="flex justify-between py-1.5">
                        <span className="text-red-400">{row.price.toLocaleString()}</span>
                        <span className="text-gray-200">{row.size}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Right 4 cols: Order Ticket */}
          <aside className="lg:col-span-4 space-y-6">
            <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-gray-950 p-1 border border-gray-800">
                <button
                  type="button"
                  onClick={() => setSide("BUY")}
                  className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                    side === "BUY" ? "bg-emerald-600 text-white" : "text-gray-400 hover:text-white"
                  }`}
                >
                  Buy {activeMarket.base}
                </button>
                <button
                  type="button"
                  onClick={() => setSide("SELL")}
                  className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                    side === "SELL" ? "bg-red-600 text-white" : "text-gray-400 hover:text-white"
                  }`}
                >
                  Sell {activeMarket.base}
                </button>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-400">Order Type</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setOrderType("MARKET")}
                    className={`px-2.5 py-1 rounded text-xs font-medium ${
                      orderType === "MARKET"
                        ? "bg-gray-800 text-white"
                        : "text-gray-400 hover:text-white"
                    }`}
                  >
                    Market
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOrderType("LIMIT");
                      setLimitPrice(String(activeMarket.price));
                    }}
                    className={`px-2.5 py-1 rounded text-xs font-medium ${
                      orderType === "LIMIT"
                        ? "bg-gray-800 text-white"
                        : "text-gray-400 hover:text-white"
                    }`}
                  >
                    Limit
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-2.5 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-gray-400">Available {activeMarket.quote}</span>
                  <span className="font-mono tabular-nums text-white">
                    {quoteBalance?.balanceFormatted ?? "0"} {activeMarket.quote}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">Available {activeMarket.base}</span>
                  <span className="font-mono tabular-nums text-white">
                    {baseBalance?.balanceFormatted ?? "0"} {activeMarket.base}
                  </span>
                </div>
              </div>

              <form onSubmit={handleSubmitOrder} className="space-y-4">
                {orderType === "LIMIT" && (
                  <label className="flex flex-col gap-1 text-xs text-gray-400">
                    Limit Price ({activeMarket.quote})
                    <input
                      type="text"
                      inputMode="decimal"
                      value={limitPrice}
                      onChange={(e) => setLimitPrice(e.target.value)}
                      className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono tabular-nums"
                      required
                    />
                  </label>
                )}

                <label className="flex flex-col gap-1 text-xs text-gray-400">
                  Amount ({activeMarket.base})
                  <input
                    aria-label="Order amount"
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                    className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono tabular-nums"
                    required
                  />
                </label>

                <div className="grid grid-cols-4 gap-2">
                  {[25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => applyBalancePercentage(pct)}
                      className="rounded border border-gray-800 bg-gray-950 py-1.5 text-xs text-gray-300 hover:border-gray-700 hover:text-white tabular-nums"
                    >
                      {pct}%
                    </button>
                  ))}
                </div>

                <div className="border-t border-gray-800 pt-3 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-gray-400">Estimated Total</span>
                    <span className="font-mono tabular-nums text-white">
                      {estimatedQuoteTotal.toLocaleString(undefined, { maximumFractionDigits: 4 })}{" "}
                      {activeMarket.quote}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Estimated Fee ({(feeBps / 100).toFixed(2)}%)</span>
                    <span className="font-mono tabular-nums text-gray-300">
                      {estimatedFee.toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                      {side === "BUY" ? activeMarket.base : activeMarket.quote}
                    </span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className={`w-full rounded-lg py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-50 ${
                    side === "BUY"
                      ? "bg-emerald-600 hover:bg-emerald-500"
                      : "bg-red-600 hover:bg-red-500"
                  }`}
                >
                  {submitting
                    ? "Submitting..."
                    : `Place ${side === "BUY" ? "Buy" : "Sell"} ${activeMarket.base} Order`}
                </button>
              </form>
            </section>
          </aside>
        </div>
      )}

      {/* Orders & Trade History */}
      <section aria-label="Order history" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-gray-200">Your Orders & Trade History</h2>
          <button
            type="button"
            onClick={() => void loadExchange()}
            className="text-xs text-gray-400 hover:text-white"
          >
            Refresh
          </button>
        </div>
        {ordersData?.orders.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-gray-800 text-gray-400">
                  <th className="py-2 pr-3 font-medium">Pair</th>
                  <th className="py-2 pr-3 font-medium">Side / Type</th>
                  <th className="py-2 pr-3 text-right font-medium">Amount</th>
                  <th className="py-2 pr-3 text-right font-medium">Price</th>
                  <th className="py-2 pr-3 text-right font-medium">Total</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {ordersData.orders.map((order) => (
                  <tr key={order.id}>
                    <td className="py-2.5 pr-3 font-medium text-white">{order.pair}</td>
                    <td className="py-2.5 pr-3">
                      <span className={order.side === "BUY" ? "text-emerald-400" : "text-red-400"}>
                        {order.side}
                      </span>
                      <span className="ml-1.5 text-gray-500">· {order.orderType}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-white">
                      {order.baseAmountFormatted} {order.baseCurrency}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-gray-300">
                      {order.executionPrice.toLocaleString()} {order.quoteCurrency}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-gray-300">
                      {order.quoteAmountFormatted} {order.quoteCurrency}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={
                          order.status === "FILLED"
                            ? "text-emerald-400"
                            : order.status === "OPEN"
                              ? "text-amber-300"
                              : "text-gray-400"
                        }
                      >
                        {order.status}
                      </span>
                    </td>
                    <td className="py-2.5 text-right">
                      {order.status === "OPEN" ? (
                        <button
                          type="button"
                          onClick={() => void handleCancelOrder(order.id)}
                          disabled={cancellingId === order.id}
                          className="text-red-400 hover:text-red-300 disabled:opacity-50"
                        >
                          {cancellingId === order.id ? "Cancelling..." : "Cancel"}
                        </button>
                      ) : (
                        <span className="text-gray-600">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-gray-500 py-4">
            No orders placed yet. Deposit funds via your wallet or place an order above.
          </p>
        )}
      </section>
    </main>
  );
}
