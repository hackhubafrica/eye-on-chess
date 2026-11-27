import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPrisma, authHeader, TEST_USER, type FastifyInstance, createApp } from "../test/setup.js";
import { exchangeRoutes } from "./exchange.js";

describe("exchangeRoutes", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.DISABLE_EXTERNAL_RATES = "1";
    app = await createApp(async (instance) => {
      await instance.register(exchangeRoutes);
    });
  });

  afterAll(() => app.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns all market pairs with orderbooks and 24h chart series", async () => {
    const prisma = getPrisma();
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({ exchangeFeeBps: 10 });

    const res = await app.inject({ method: "GET", url: "/exchange/markets" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.markets).toHaveLength(5);
    expect(body.markets[0].pair).toBe("BTC/USDC");
    expect(body.markets[0].history).toHaveLength(24);
    expect(body.markets[0].bids).toHaveLength(6);
    expect(body.markets[0].asks).toHaveLength(6);
  });

  it("executes a market BUY order atomically", async () => {
    const prisma = getPrisma();
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({ exchangeFeeBps: 10 });
    prisma.exchangeOrder.findUnique.mockResolvedValue(null);
    prisma.exchangeOrder.create.mockResolvedValue({
      id: "ord-1",
      userId: TEST_USER.id,
      pair: "ETH/USDC",
      baseCurrency: "ETH",
      quoteCurrency: "USDC",
      side: "BUY",
      orderType: "MARKET",
      baseAmountAtomic: 50_000_000n,
      quoteAmountAtomic: 1_660_000_000n,
      executionPriceScaled: 332_000_000_000n,
      feeAtomic: 50_000n,
      status: "FILLED",
      createdAt: new Date(),
      filledAt: new Date(),
    });
    prisma.currencyBalance.upsert.mockResolvedValue({ id: "cb-1" });
    prisma.currencyBalance.updateMany.mockResolvedValue({ count: 1 });
    prisma.currencyLedgerEntry.findUnique.mockResolvedValue(null);
    prisma.currencyLedgerEntry.create.mockResolvedValue({ id: "cle-1" });

    const res = await app.inject({
      method: "POST",
      url: "/exchange/orders",
      headers: { ...authHeader(), "idempotency-key": "ord-buy-0001" },
      payload: {
        pair: "ETH/USDC",
        side: "BUY",
        orderType: "MARKET",
        amount: "0.5",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.order.status).toBe("FILLED");
    expect(body.order.baseAmountFormatted).toBe("0.5");
    expect(prisma.currencyLedgerEntry.create).toHaveBeenCalledTimes(3);
  });

  it("places an OPEN limit order and refunds held funds when cancelled", async () => {
    const prisma = getPrisma();
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({ exchangeFeeBps: 10 });
    prisma.exchangeOrder.findUnique.mockResolvedValue(null);
    prisma.exchangeOrder.create.mockResolvedValue({
      id: "ord-limit-1",
      userId: TEST_USER.id,
      pair: "BTC/USDC",
      baseCurrency: "BTC",
      quoteCurrency: "USDC",
      side: "BUY",
      orderType: "LIMIT",
      baseAmountAtomic: 10_000_000n,
      quoteAmountAtomic: 8_000_000_000n,
      executionPriceScaled: 8_000_000_000_000n,
      feeAtomic: 10_000n,
      status: "OPEN",
      createdAt: new Date(),
      filledAt: null,
    });
    prisma.currencyBalance.upsert.mockResolvedValue({ id: "cb-1" });
    prisma.currencyBalance.updateMany.mockResolvedValue({ count: 1 });
    prisma.currencyLedgerEntry.findUnique.mockResolvedValue(null);
    prisma.currencyLedgerEntry.create.mockResolvedValue({ id: "cle-1" });

    const createRes = await app.inject({
      method: "POST",
      url: "/exchange/orders",
      headers: { ...authHeader(), "idempotency-key": "ord-limit-0001" },
      payload: {
        pair: "BTC/USDC",
        side: "BUY",
        orderType: "LIMIT",
        amount: "0.1",
        limitPrice: "80000",
      },
    });

    expect(createRes.statusCode).toBe(201);
    expect(JSON.parse(createRes.body).order.status).toBe("OPEN");

    prisma.exchangeOrder.findUnique.mockResolvedValue({
      id: "ord-limit-1",
      userId: TEST_USER.id,
      baseCurrency: "BTC",
      quoteCurrency: "USDC",
      side: "BUY",
      baseAmountAtomic: 10_000_000n,
      quoteAmountAtomic: 8_000_000_000n,
      status: "OPEN",
    });
    prisma.exchangeOrder.updateMany.mockResolvedValue({ count: 1 });

    const cancelRes = await app.inject({
      method: "DELETE",
      url: "/exchange/orders/ord-limit-1",
      headers: authHeader(),
    });

    expect(cancelRes.statusCode).toBe(200);
    expect(JSON.parse(cancelRes.body)).toEqual({ success: true });
  });
});
