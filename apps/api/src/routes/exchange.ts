import { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { authMiddleware } from "../middleware/auth.js";
import { apiError } from "../lib/errorCodes.js";
import {
  InsufficientCurrencyBalanceError,
  MARKET_PAIRS,
  PRICE_SCALE,
  SUPPORTED_CURRENCIES,
  buildMarketSnapshot,
  computeExchangeAmounts,
  formatAtomicToDecimal,
  getMarketSpotRates,
  holdCurrencyBalance,
  isSupportedCurrency,
  isSupportedPair,
  parseDecimalToAtomic,
  postCurrencyLedger,
  refundHeldCurrencyBalance,
  scalePriceToBigInt,
  type MarketPairCode,
  type SupportedCurrencyCode,
} from "../lib/cryptoCurrency.js";
import { createExchangeOrderBodySchema, idParamSchema } from "../lib/schemas.js";

function serializeOrder(order: {
  id: string;
  userId: string;
  pair: string;
  baseCurrency: string;
  quoteCurrency: string;
  side: string;
  orderType: string;
  baseAmountAtomic: bigint;
  quoteAmountAtomic: bigint;
  executionPriceScaled: bigint;
  feeAtomic: bigint;
  status: string;
  createdAt: Date;
  filledAt: Date | null;
}) {
  const baseDecimals = isSupportedCurrency(order.baseCurrency)
    ? SUPPORTED_CURRENCIES[order.baseCurrency].decimals
    : 8;
  const quoteDecimals = isSupportedCurrency(order.quoteCurrency)
    ? SUPPORTED_CURRENCIES[order.quoteCurrency].decimals
    : 6;
  const feeDecimals = order.side === "BUY" ? baseDecimals : quoteDecimals;

  return {
    id: order.id,
    pair: order.pair,
    baseCurrency: order.baseCurrency,
    quoteCurrency: order.quoteCurrency,
    side: order.side,
    orderType: order.orderType,
    baseAmountAtomic: order.baseAmountAtomic.toString(),
    baseAmountFormatted: formatAtomicToDecimal(order.baseAmountAtomic, baseDecimals),
    quoteAmountAtomic: order.quoteAmountAtomic.toString(),
    quoteAmountFormatted: formatAtomicToDecimal(order.quoteAmountAtomic, quoteDecimals),
    executionPrice: Number(order.executionPriceScaled) / Number(PRICE_SCALE),
    feeAtomic: order.feeAtomic.toString(),
    feeFormatted: formatAtomicToDecimal(order.feeAtomic, feeDecimals),
    feeCurrency: order.side === "BUY" ? order.baseCurrency : order.quoteCurrency,
    status: order.status,
    createdAt: order.createdAt,
    filledAt: order.filledAt,
  };
}

export async function exchangeRoutes(app: FastifyInstance) {
  app.get("/exchange/markets", async () => {
    const [{ rates, source }, escrowConfig] = await Promise.all([
      getMarketSpotRates(),
      prisma.escrowTreasuryConfig.findUnique({ where: { id: "singleton" } }),
    ]);

    const markets = (Object.keys(MARKET_PAIRS) as MarketPairCode[]).map((pair) =>
      buildMarketSnapshot(MARKET_PAIRS[pair], rates[pair])
    );

    return {
      markets,
      rateSource: source,
      feeBps: escrowConfig?.exchangeFeeBps ?? 10,
      updatedAt: new Date().toISOString(),
    };
  });

  app.register(async (authed) => {
    authed.addHook("preHandler", authMiddleware);

    authed.get("/exchange/orders", async (request) => {
      const userId = request.user.userId;
      const [orders, balances] = await Promise.all([
        prisma.exchangeOrder.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        prisma.currencyBalance.findMany({
          where: { userId },
        }),
      ]);

      const balanceMap = new Map(balances.map((b) => [b.currency, b]));
      const normalizedBalances = (Object.keys(SUPPORTED_CURRENCIES) as SupportedCurrencyCode[]).map(
        (code) => {
          const meta = SUPPORTED_CURRENCIES[code];
          const row = balanceMap.get(code);
          const balanceAtomic = row?.balanceAtomic ?? 0n;
          const heldAtomic = row?.heldAtomic ?? 0n;
          return {
            currency: code,
            symbol: meta.symbol,
            decimals: meta.decimals,
            balanceAtomic: balanceAtomic.toString(),
            balanceFormatted: formatAtomicToDecimal(balanceAtomic, meta.decimals),
            heldAtomic: heldAtomic.toString(),
            heldFormatted: formatAtomicToDecimal(heldAtomic, meta.decimals),
          };
        }
      );

      return {
        orders: orders.map(serializeOrder),
        balances: normalizedBalances,
      };
    });

    authed.post(
      "/exchange/orders",
      { schema: { body: createExchangeOrderBodySchema } },
      async (request, reply) => {
        const userId = request.user.userId;
        const idempotencyKey = request.headers["idempotency-key"];
        if (
          typeof idempotencyKey !== "string" ||
          idempotencyKey.length < 8 ||
          idempotencyKey.length > 128
        ) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            "A valid Idempotency-Key header is required"
          );
        }

        const { pair, side, orderType, amount, limitPrice } = request.body as {
          pair: MarketPairCode;
          side: "BUY" | "SELL";
          orderType: "MARKET" | "LIMIT";
          amount: string;
          limitPrice?: string;
        };

        if (!isSupportedPair(pair)) {
          return apiError(reply, 400, "VALIDATION_FAILED", "Unsupported market pair");
        }

        const pairCfg = MARKET_PAIRS[pair];
        const baseMeta = SUPPORTED_CURRENCIES[pairCfg.base];
        const baseAmountAtomic = parseDecimalToAtomic(amount, baseMeta.decimals);
        if (!baseAmountAtomic) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `Invalid ${pairCfg.base} order amount`
          );
        }

        const [{ rates }, escrowConfig] = await Promise.all([
          getMarketSpotRates(),
          prisma.escrowTreasuryConfig.findUnique({ where: { id: "singleton" } }),
        ]);

        const spotPrice = rates[pair];
        const feeBps = escrowConfig?.exchangeFeeBps ?? 10;

        let targetPrice = spotPrice;
        let shouldFillImmediately = orderType === "MARKET";

        if (orderType === "LIMIT") {
          const parsedLimit = Number(limitPrice);
          if (!Number.isFinite(parsedLimit) || parsedLimit <= 0) {
            return apiError(
              reply,
              400,
              "VALIDATION_FAILED",
              "Limit orders require a valid positive limitPrice"
            );
          }
          if (side === "BUY" && parsedLimit >= spotPrice) {
            shouldFillImmediately = true;
            targetPrice = spotPrice;
          } else if (side === "SELL" && parsedLimit <= spotPrice) {
            shouldFillImmediately = true;
            targetPrice = spotPrice;
          } else {
            shouldFillImmediately = false;
            targetPrice = parsedLimit;
          }
        }

        const executionPriceScaled = scalePriceToBigInt(targetPrice);
        let amounts: {
          quoteAmountAtomic: bigint;
          feeAtomic: bigint;
          netReceivedAtomic: bigint;
        };

        try {
          amounts = computeExchangeAmounts({
            baseCurrency: pairCfg.base,
            quoteCurrency: pairCfg.quote,
            side,
            baseAmountAtomic,
            executionPriceScaled,
            feeBps,
          });
        } catch (err) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            err instanceof Error ? err.message : "Invalid trade parameters"
          );
        }

        try {
          const outcome = await prisma.$transaction(async (tx) => {
            const existing = await tx.exchangeOrder.findUnique({
              where: { idempotencyKey },
            });
            if (existing) {
              if (existing.userId !== userId || existing.baseAmountAtomic !== baseAmountAtomic) {
                return { conflict: true as const };
              }
              return { conflict: false as const, order: existing, replayed: true };
            }

            const order = await tx.exchangeOrder.create({
              data: {
                userId,
                pair,
                baseCurrency: pairCfg.base,
                quoteCurrency: pairCfg.quote,
                side,
                orderType,
                baseAmountAtomic,
                quoteAmountAtomic: amounts.quoteAmountAtomic,
                executionPriceScaled,
                feeAtomic: amounts.feeAtomic,
                status: shouldFillImmediately ? "FILLED" : "OPEN",
                idempotencyKey,
                filledAt: shouldFillImmediately ? new Date() : null,
              },
            });

            if (shouldFillImmediately) {
              if (side === "BUY") {
                await postCurrencyLedger(tx, {
                  userId,
                  accountScope: "USER_BALANCE",
                  currency: pairCfg.quote,
                  amountAtomic: -amounts.quoteAmountAtomic,
                  type: "EXCHANGE_DEBIT",
                  idempotencyKey: `exchange:${order.id}:debit`,
                  referenceId: order.id,
                });
                await postCurrencyLedger(tx, {
                  userId,
                  accountScope: "USER_BALANCE",
                  currency: pairCfg.base,
                  amountAtomic: amounts.netReceivedAtomic,
                  type: "EXCHANGE_CREDIT",
                  idempotencyKey: `exchange:${order.id}:credit`,
                  referenceId: order.id,
                });
                if (amounts.feeAtomic > 0n) {
                  await postCurrencyLedger(tx, {
                    userId: null,
                    accountScope: "EXCHANGE_FEE",
                    currency: pairCfg.base,
                    amountAtomic: amounts.feeAtomic,
                    type: "EXCHANGE_FEE",
                    idempotencyKey: `exchange:${order.id}:fee`,
                    referenceId: order.id,
                  });
                }
              } else {
                await postCurrencyLedger(tx, {
                  userId,
                  accountScope: "USER_BALANCE",
                  currency: pairCfg.base,
                  amountAtomic: -baseAmountAtomic,
                  type: "EXCHANGE_DEBIT",
                  idempotencyKey: `exchange:${order.id}:debit`,
                  referenceId: order.id,
                });
                await postCurrencyLedger(tx, {
                  userId,
                  accountScope: "USER_BALANCE",
                  currency: pairCfg.quote,
                  amountAtomic: amounts.netReceivedAtomic,
                  type: "EXCHANGE_CREDIT",
                  idempotencyKey: `exchange:${order.id}:credit`,
                  referenceId: order.id,
                });
                if (amounts.feeAtomic > 0n) {
                  await postCurrencyLedger(tx, {
                    userId: null,
                    accountScope: "EXCHANGE_FEE",
                    currency: pairCfg.quote,
                    amountAtomic: amounts.feeAtomic,
                    type: "EXCHANGE_FEE",
                    idempotencyKey: `exchange:${order.id}:fee`,
                    referenceId: order.id,
                  });
                }
              }
            } else {
              const lockCurrency = side === "BUY" ? pairCfg.quote : pairCfg.base;
              const lockAmount = side === "BUY" ? amounts.quoteAmountAtomic : baseAmountAtomic;
              await holdCurrencyBalance(tx, {
                userId,
                currency: lockCurrency,
                amountAtomic: lockAmount,
                type: "EXCHANGE_LIMIT_HOLD",
                idempotencyKey: `exchange:${order.id}:hold`,
                referenceId: order.id,
              });
            }

            return { conflict: false as const, order, replayed: false };
          });

          if (outcome.conflict) {
            return apiError(
              reply,
              409,
              "IDEMPOTENCY_CONFLICT",
              "Idempotency key was already used for a different request"
            );
          }

          return reply.status(outcome.replayed ? 200 : 201).send({
            order: serializeOrder(outcome.order),
            replayed: outcome.replayed,
          });
        } catch (err) {
          if (err instanceof InsufficientCurrencyBalanceError) {
            return apiError(reply, 400, "INSUFFICIENT_BALANCE", err.message);
          }
          throw err;
        }
      }
    );

    authed.delete<{ Params: { id: string } }>(
      "/exchange/orders/:id",
      { schema: { params: idParamSchema } },
      async (request, reply) => {
        const userId = request.user.userId;
        const orderId = request.params.id;

        const outcome = await prisma.$transaction(async (tx) => {
          const order = await tx.exchangeOrder.findUnique({ where: { id: orderId } });
          if (!order || order.userId !== userId) {
            return "not-found" as const;
          }
          if (order.status !== "OPEN") {
            return "not-open" as const;
          }

          const updated = await tx.exchangeOrder.updateMany({
            where: { id: order.id, userId, status: "OPEN" },
            data: { status: "CANCELLED" },
          });
          if (updated.count !== 1) return "not-open" as const;

          const unlockCurrency = (
            order.side === "BUY" ? order.quoteCurrency : order.baseCurrency
          ) as SupportedCurrencyCode;
          const unlockAmount =
            order.side === "BUY" ? order.quoteAmountAtomic : order.baseAmountAtomic;

          await refundHeldCurrencyBalance(tx, {
            userId,
            currency: unlockCurrency,
            amountAtomic: unlockAmount,
            type: "EXCHANGE_LIMIT_CANCEL",
            idempotencyKey: `exchange:${order.id}:cancel`,
            referenceId: order.id,
          });

          return "cancelled" as const;
        });

        if (outcome === "not-found") {
          return apiError(reply, 404, "ORDER_NOT_FOUND", "Open order not found");
        }
        if (outcome === "not-open") {
          return apiError(reply, 400, "ORDER_NOT_OPEN", "Only open limit orders can be cancelled");
        }

        return { success: true };
      }
    );
  });
}
