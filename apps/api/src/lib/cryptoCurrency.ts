import { getAddress, isAddress } from "viem";
import type { Prisma } from "@prisma/client";

export type SupportedCurrencyCode = "USD" | "KES" | "USDC" | "ETH" | "BTC" | "SOL";
export type SupportedNetwork = "EVM" | "SOLANA" | "BITCOIN";
export type MarketPairCode = "BTC/USDC" | "ETH/USDC" | "SOL/USDC" | "USDC/USD" | "USDC/KES";

export interface CurrencyMetadata {
  code: SupportedCurrencyCode;
  name: string;
  symbol: string;
  kind: "FIAT" | "STABLECOIN" | "CRYPTO";
  decimals: number;
  networks: SupportedNetwork[];
  usdReferenceRate: number;
}

export const SUPPORTED_CURRENCIES: Record<SupportedCurrencyCode, CurrencyMetadata> = {
  USD: {
    code: "USD",
    name: "US Dollar",
    symbol: "$",
    kind: "FIAT",
    decimals: 2,
    networks: ["EVM"],
    usdReferenceRate: 1,
  },
  KES: {
    code: "KES",
    name: "Kenyan Shilling",
    symbol: "KES",
    kind: "FIAT",
    decimals: 2,
    networks: ["EVM"],
    usdReferenceRate: 1 / 129.5,
  },
  USDC: {
    code: "USDC",
    name: "USD Coin",
    symbol: "USDC",
    kind: "STABLECOIN",
    decimals: 6,
    networks: ["EVM", "SOLANA"],
    usdReferenceRate: 1,
  },
  ETH: {
    code: "ETH",
    name: "Ethereum",
    symbol: "ETH",
    kind: "CRYPTO",
    decimals: 8,
    networks: ["EVM"],
    usdReferenceRate: 3320,
  },
  BTC: {
    code: "BTC",
    name: "Bitcoin",
    symbol: "BTC",
    kind: "CRYPTO",
    decimals: 8,
    networks: ["BITCOIN"],
    usdReferenceRate: 94500,
  },
  SOL: {
    code: "SOL",
    name: "Solana",
    symbol: "SOL",
    kind: "CRYPTO",
    decimals: 8,
    networks: ["SOLANA"],
    usdReferenceRate: 218.5,
  },
};

export interface MarketPairConfig {
  pair: MarketPairCode;
  base: SupportedCurrencyCode;
  quote: SupportedCurrencyCode;
  referencePrice: number;
  change24hPct: number;
  volume24hBase: number;
}

export const MARKET_PAIRS: Record<MarketPairCode, MarketPairConfig> = {
  "BTC/USDC": {
    pair: "BTC/USDC",
    base: "BTC",
    quote: "USDC",
    referencePrice: 94500,
    change24hPct: 2.34,
    volume24hBase: 142.8,
  },
  "ETH/USDC": {
    pair: "ETH/USDC",
    base: "ETH",
    quote: "USDC",
    referencePrice: 3320,
    change24hPct: 1.85,
    volume24hBase: 2840.5,
  },
  "SOL/USDC": {
    pair: "SOL/USDC",
    base: "SOL",
    quote: "USDC",
    referencePrice: 218.5,
    change24hPct: -0.92,
    volume24hBase: 18420,
  },
  "USDC/USD": {
    pair: "USDC/USD",
    base: "USDC",
    quote: "USD",
    referencePrice: 1.0,
    change24hPct: 0.01,
    volume24hBase: 512000,
  },
  "USDC/KES": {
    pair: "USDC/KES",
    base: "USDC",
    quote: "KES",
    referencePrice: 129.5,
    change24hPct: 0.15,
    volume24hBase: 194000,
  },
};

export const PRICE_SCALE = 100_000_000n; // 1e8

export class InsufficientCurrencyBalanceError extends Error {
  constructor(currency: string) {
    super(`Insufficient ${currency} balance`);
    this.name = "InsufficientCurrencyBalanceError";
  }
}

export function isSupportedCurrency(value: string): value is SupportedCurrencyCode {
  return value in SUPPORTED_CURRENCIES;
}

export function isSupportedNetwork(value: string): value is SupportedNetwork {
  return value === "EVM" || value === "SOLANA" || value === "BITCOIN";
}

export function isSupportedPair(value: string): value is MarketPairCode {
  return value in MARKET_PAIRS;
}

export function parseDecimalToAtomic(raw: string | number, decimals: number): bigint | null {
  const str = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) return null;
  const [whole, frac = ""] = str.split(".");
  if (frac.length > decimals) return null;
  const padded = frac.padEnd(decimals, "0");
  const combined = `${whole}${padded}`.replace(/^0+(?=\d)/, "");
  const parsed = BigInt(combined || "0");
  return parsed > 0n ? parsed : null;
}

export function formatAtomicToDecimal(atomic: bigint | string | number, decimals: number): string {
  const val = typeof atomic === "bigint" ? atomic : BigInt(atomic);
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const frac = abs % divisor;
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  const base = fracStr.length > 0 ? `${whole.toString()}.${fracStr}` : whole.toString();
  return negative ? `-${base}` : base;
}

export function normalizeAndValidateAddress(
  network: SupportedNetwork,
  rawAddress: string
): string | null {
  const trimmed = rawAddress.trim();
  if (network === "EVM") {
    if (!isAddress(trimmed)) return null;
    return getAddress(trimmed);
  }
  if (network === "SOLANA") {
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed) ? trimmed : null;
  }
  if (network === "BITCOIN") {
    return /^(bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(trimmed)
      ? trimmed
      : null;
  }
  return null;
}

export function isValidTxHash(network: SupportedNetwork, rawTxHash: string): boolean {
  const trimmed = rawTxHash.trim();
  if (network === "EVM") return /^0x[a-fA-F0-9]{64}$/.test(trimmed);
  if (network === "SOLANA") return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(trimmed);
  if (network === "BITCOIN") return /^[a-fA-F0-9]{64}$/.test(trimmed);
  return false;
}

export function scalePriceToBigInt(price: number): bigint {
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("Invalid price");
  }
  return BigInt(Math.round(price * Number(PRICE_SCALE)));
}

export function computeExchangeAmounts(input: {
  baseCurrency: SupportedCurrencyCode;
  quoteCurrency: SupportedCurrencyCode;
  side: "BUY" | "SELL";
  baseAmountAtomic: bigint;
  executionPriceScaled: bigint;
  feeBps: number;
}): {
  quoteAmountAtomic: bigint;
  feeAtomic: bigint;
  netReceivedAtomic: bigint;
} {
  const baseDecimals = SUPPORTED_CURRENCIES[input.baseCurrency].decimals;
  const quoteDecimals = SUPPORTED_CURRENCIES[input.quoteCurrency].decimals;
  const baseUnit = 10n ** BigInt(baseDecimals);
  const quoteUnit = 10n ** BigInt(quoteDecimals);

  const quoteAmountAtomic =
    (input.baseAmountAtomic * input.executionPriceScaled * quoteUnit) / (baseUnit * PRICE_SCALE);

  if (quoteAmountAtomic <= 0n) {
    throw new Error("Trade amount is too small for minimum tick size");
  }

  const feeBps = BigInt(Math.max(0, Math.min(500, input.feeBps)));
  if (input.side === "BUY") {
    const feeAtomic = (input.baseAmountAtomic * feeBps) / 10_000n;
    const netReceivedAtomic = input.baseAmountAtomic - feeAtomic;
    if (netReceivedAtomic <= 0n) {
      throw new Error("Trade amount too small after fee");
    }
    return { quoteAmountAtomic, feeAtomic, netReceivedAtomic };
  }

  const feeAtomic = (quoteAmountAtomic * feeBps) / 10_000n;
  const netReceivedAtomic = quoteAmountAtomic - feeAtomic;
  if (netReceivedAtomic <= 0n) {
    throw new Error("Trade amount too small after fee");
  }
  return { quoteAmountAtomic, feeAtomic, netReceivedAtomic };
}

export async function ensureCurrencyBalance(
  tx: Prisma.TransactionClient,
  userId: string,
  currency: SupportedCurrencyCode
) {
  return tx.currencyBalance.upsert({
    where: { userId_currency: { userId, currency } },
    create: { userId, currency },
    update: {},
  });
}

export async function postCurrencyLedger(
  tx: Prisma.TransactionClient,
  input: {
    userId: string | null;
    accountScope: "USER_BALANCE" | "ESCROW_VAULT" | "EXCHANGE_FEE";
    currency: SupportedCurrencyCode;
    amountAtomic: bigint;
    type: string;
    idempotencyKey: string;
    referenceId?: string;
  }
) {
  if (input.amountAtomic === 0n) {
    throw new Error("Ledger amount must be non-zero");
  }

  const existing = await tx.currencyLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return existing;

  if (input.accountScope === "USER_BALANCE" && input.userId) {
    await ensureCurrencyBalance(tx, input.userId, input.currency);
    const updated = await tx.currencyBalance.updateMany({
      where: {
        userId: input.userId,
        currency: input.currency,
        ...(input.amountAtomic < 0n ? { balanceAtomic: { gte: -input.amountAtomic } } : {}),
      },
      data: { balanceAtomic: { increment: input.amountAtomic } },
    });
    if (updated.count !== 1) {
      if (input.amountAtomic < 0n) {
        throw new InsufficientCurrencyBalanceError(input.currency);
      }
      throw new Error("Currency balance update failed");
    }
  }

  return tx.currencyLedgerEntry.create({
    data: {
      userId: input.userId,
      accountScope: input.accountScope,
      currency: input.currency,
      amountAtomic: input.amountAtomic,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.referenceId,
    },
  });
}

export async function holdCurrencyBalance(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    currency: SupportedCurrencyCode;
    amountAtomic: bigint;
    type: string;
    idempotencyKey: string;
    referenceId?: string;
  }
) {
  if (input.amountAtomic <= 0n) {
    throw new Error("Hold amount must be positive");
  }
  await ensureCurrencyBalance(tx, input.userId, input.currency);

  const updated = await tx.currencyBalance.updateMany({
    where: {
      userId: input.userId,
      currency: input.currency,
      balanceAtomic: { gte: input.amountAtomic },
    },
    data: {
      balanceAtomic: { decrement: input.amountAtomic },
      heldAtomic: { increment: input.amountAtomic },
    },
  });
  if (updated.count !== 1) {
    throw new InsufficientCurrencyBalanceError(input.currency);
  }

  const existing = await tx.currencyLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return existing;

  return tx.currencyLedgerEntry.create({
    data: {
      userId: input.userId,
      accountScope: "USER_BALANCE",
      currency: input.currency,
      amountAtomic: -input.amountAtomic,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.referenceId,
    },
  });
}

export async function consumeHeldCurrencyBalance(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    currency: SupportedCurrencyCode;
    amountAtomic: bigint;
    type: string;
    idempotencyKey: string;
    referenceId?: string;
  }
) {
  if (input.amountAtomic <= 0n) throw new Error("Held release amount must be positive");
  const updated = await tx.currencyBalance.updateMany({
    where: {
      userId: input.userId,
      currency: input.currency,
      heldAtomic: { gte: input.amountAtomic },
    },
    data: {
      heldAtomic: { decrement: input.amountAtomic },
    },
  });
  if (updated.count !== 1) {
    throw new Error(`Insufficient held ${input.currency} balance`);
  }

  const existing = await tx.currencyLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return existing;

  return tx.currencyLedgerEntry.create({
    data: {
      userId: input.userId,
      accountScope: "ESCROW_VAULT",
      currency: input.currency,
      amountAtomic: -input.amountAtomic,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.referenceId,
    },
  });
}

export async function refundHeldCurrencyBalance(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    currency: SupportedCurrencyCode;
    amountAtomic: bigint;
    type: string;
    idempotencyKey: string;
    referenceId?: string;
  }
) {
  if (input.amountAtomic <= 0n) throw new Error("Refund amount must be positive");
  const updated = await tx.currencyBalance.updateMany({
    where: {
      userId: input.userId,
      currency: input.currency,
      heldAtomic: { gte: input.amountAtomic },
    },
    data: {
      heldAtomic: { decrement: input.amountAtomic },
      balanceAtomic: { increment: input.amountAtomic },
    },
  });
  if (updated.count !== 1) {
    throw new Error(`Insufficient held ${input.currency} balance to refund`);
  }

  const existing = await tx.currencyLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return existing;

  return tx.currencyLedgerEntry.create({
    data: {
      userId: input.userId,
      accountScope: "USER_BALANCE",
      currency: input.currency,
      amountAtomic: input.amountAtomic,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      referenceId: input.referenceId,
    },
  });
}

interface SpotRateCacheEntry {
  rates: Record<MarketPairCode, number>;
  fetchedAt: number;
  source: "live" | "reference";
}

let spotCache: SpotRateCacheEntry | null = null;

export async function getMarketSpotRates(): Promise<{
  rates: Record<MarketPairCode, number>;
  source: "live" | "reference";
}> {
  const now = Date.now();
  if (spotCache && now - spotCache.fetchedAt < 15_000) {
    return { rates: spotCache.rates, source: spotCache.source };
  }

  const fallbackRates: Record<MarketPairCode, number> = {
    "BTC/USDC": MARKET_PAIRS["BTC/USDC"].referencePrice,
    "ETH/USDC": MARKET_PAIRS["ETH/USDC"].referencePrice,
    "SOL/USDC": MARKET_PAIRS["SOL/USDC"].referencePrice,
    "USDC/USD": MARKET_PAIRS["USDC/USD"].referencePrice,
    "USDC/KES": MARKET_PAIRS["USDC/KES"].referencePrice,
  };

  if (process.env.NODE_ENV === "test" || process.env.DISABLE_EXTERNAL_RATES === "1") {
    return { rates: fallbackRates, source: "reference" };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch("https://api.coinbase.com/v2/exchange-rates?currency=USD", {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = (await res.json()) as { data?: { rates?: Record<string, string> } };
    const usdRates = payload.data?.rates ?? {};
    const btcPerUsd = Number(usdRates.BTC);
    const ethPerUsd = Number(usdRates.ETH);
    const solPerUsd = Number(usdRates.SOL);
    const kesPerUsd = Number(usdRates.KES);

    const rates: Record<MarketPairCode, number> = {
      "BTC/USDC": btcPerUsd > 0 ? Number((1 / btcPerUsd).toFixed(2)) : fallbackRates["BTC/USDC"],
      "ETH/USDC": ethPerUsd > 0 ? Number((1 / ethPerUsd).toFixed(2)) : fallbackRates["ETH/USDC"],
      "SOL/USDC": solPerUsd > 0 ? Number((1 / solPerUsd).toFixed(2)) : fallbackRates["SOL/USDC"],
      "USDC/USD": 1.0,
      "USDC/KES": kesPerUsd > 0 ? Number(kesPerUsd.toFixed(2)) : fallbackRates["USDC/KES"],
    };

    spotCache = { rates, fetchedAt: now, source: "live" };
    return { rates, source: "live" };
  } catch {
    spotCache = { rates: fallbackRates, fetchedAt: now, source: "reference" };
    return { rates: fallbackRates, source: "reference" };
  }
}

export function buildMarketSnapshot(
  config: MarketPairConfig,
  spotPrice: number
): {
  pair: MarketPairCode;
  base: SupportedCurrencyCode;
  quote: SupportedCurrencyCode;
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24hBase: number;
  history: Array<{ time: string; price: number }>;
  bids: Array<{ price: number; size: number }>;
  asks: Array<{ price: number; size: number }>;
} {
  const decimals = spotPrice >= 100 ? 2 : 4;
  const round = (n: number) => Number(n.toFixed(decimals));
  const now = new Date();
  const currentUtcHour = now.getUTCHours();

  const history: Array<{ time: string; price: number }> = [];
  for (let i = 23; i >= 0; i--) {
    const hour = (currentUtcHour - i + 24) % 24;
    const wave = Math.sin((24 - i) * 0.45) * 0.012 + Math.cos((24 - i) * 0.22) * 0.006;
    const trendFactor = 1 - (config.change24hPct / 100) * (i / 24);
    const pointPrice = i === 0 ? spotPrice : round(spotPrice * trendFactor * (1 + wave));
    history.push({
      time: `${String(hour).padStart(2, "0")}:00`,
      price: pointPrice,
    });
  }

  const prices = history.map((p) => p.price);
  const high24h = round(Math.max(...prices));
  const low24h = round(Math.min(...prices));

  const bids = Array.from({ length: 6 }, (_, idx) => ({
    price: round(spotPrice * (1 - 0.0008 * (idx + 1))),
    size: Number((config.volume24hBase * (0.004 + idx * 0.0025)).toFixed(4)),
  }));
  const asks = Array.from({ length: 6 }, (_, idx) => ({
    price: round(spotPrice * (1 + 0.0008 * (idx + 1))),
    size: Number((config.volume24hBase * (0.0038 + idx * 0.0022)).toFixed(4)),
  }));

  return {
    pair: config.pair,
    base: config.base,
    quote: config.quote,
    price: round(spotPrice),
    change24hPct: config.change24hPct,
    high24h,
    low24h,
    volume24hBase: config.volume24hBase,
    history,
    bids,
    asks,
  };
}
