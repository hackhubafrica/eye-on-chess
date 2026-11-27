import { randomUUID } from "node:crypto";
import { FastifyInstance } from "fastify";
import { verifyMessage } from "viem";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { authMiddleware } from "../middleware/auth.js";
import { apiError } from "../lib/errorCodes.js";
import {
  SUPPORTED_CURRENCIES,
  InsufficientCurrencyBalanceError,
  formatAtomicToDecimal,
  holdCurrencyBalance,
  isSupportedCurrency,
  isValidTxHash,
  normalizeAndValidateAddress,
  parseDecimalToAtomic,
  type SupportedCurrencyCode,
  type SupportedNetwork,
} from "../lib/cryptoCurrency.js";
import {
  connectExternalWalletBodySchema,
  escrowDepositBodySchema,
  escrowWithdrawalBodySchema,
  idParamSchema,
  walletChallengeBodySchema,
} from "../lib/schemas.js";

function sanitizeLabel(input: string): string {
  return input
    .replace(/[<>]/g, "")
    .replace(/javascript:/gi, "")
    .replace(/on\w+=/gi, "")
    .trim();
}

async function getEscrowAddresses() {
  const config = await prisma.escrowTreasuryConfig.findUnique({
    where: { id: "singleton" },
  });
  return {
    evmAddress: config?.evmAddress || "",
    solanaAddress: config?.solanaAddress || "",
    bitcoinAddress: config?.bitcoinAddress || "",
    exchangeFeeBps: config?.exchangeFeeBps ?? 10,
  };
}

function getReceivingAddressForNetwork(
  config: { evmAddress: string; solanaAddress: string; bitcoinAddress: string },
  network: SupportedNetwork
): string {
  if (network === "EVM") return config.evmAddress;
  if (network === "SOLANA") return config.solanaAddress;
  return config.bitcoinAddress;
}

export async function cryptoRoutes(app: FastifyInstance) {
  // Public currency + escrow receiving address directory
  app.get("/crypto/currencies", async () => {
    const escrowConfig = await getEscrowAddresses();
    return {
      currencies: Object.values(SUPPORTED_CURRENCIES),
      escrowAddresses: {
        EVM: escrowConfig.evmAddress,
        SOLANA: escrowConfig.solanaAddress,
        BITCOIN: escrowConfig.bitcoinAddress,
      },
      exchangeFeeBps: escrowConfig.exchangeFeeBps,
    };
  });

  // Authenticated external wallet & multi-currency portfolio routes
  app.register(async (authed) => {
    authed.addHook("preHandler", authMiddleware);

    authed.get("/crypto/wallets", async (request) => {
      const userId = request.user.userId;
      const [wallets, balances, transfers, ledgerEntries, escrowConfig] = await Promise.all([
        prisma.externalWallet.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
        }),
        prisma.currencyBalance.findMany({
          where: { userId },
        }),
        prisma.escrowTransfer.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 50,
          include: { externalWallet: { select: { id: true, label: true, address: true } } },
        }),
        prisma.currencyLedgerEntry.findMany({
          where: { userId, accountScope: "USER_BALANCE" },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        getEscrowAddresses(),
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
            name: meta.name,
            symbol: meta.symbol,
            kind: meta.kind,
            decimals: meta.decimals,
            networks: meta.networks,
            balanceAtomic: balanceAtomic.toString(),
            balanceFormatted: formatAtomicToDecimal(balanceAtomic, meta.decimals),
            heldAtomic: heldAtomic.toString(),
            heldFormatted: formatAtomicToDecimal(heldAtomic, meta.decimals),
          };
        }
      );

      return {
        wallets,
        balances: normalizedBalances,
        escrowAddresses: {
          EVM: escrowConfig.evmAddress,
          SOLANA: escrowConfig.solanaAddress,
          BITCOIN: escrowConfig.bitcoinAddress,
        },
        transfers: transfers.map((t) => {
          const decimals = isSupportedCurrency(t.currency)
            ? SUPPORTED_CURRENCIES[t.currency].decimals
            : 8;
          return {
            ...t,
            amountAtomic: t.amountAtomic.toString(),
            amountFormatted: formatAtomicToDecimal(t.amountAtomic, decimals),
          };
        }),
        ledgerEntries: ledgerEntries.map((entry) => {
          const decimals = isSupportedCurrency(entry.currency)
            ? SUPPORTED_CURRENCIES[entry.currency].decimals
            : 8;
          return {
            ...entry,
            amountAtomic: entry.amountAtomic.toString(),
            amountFormatted: formatAtomicToDecimal(entry.amountAtomic, decimals),
          };
        }),
      };
    });

    authed.post(
      "/crypto/wallets/challenge",
      { schema: { body: walletChallengeBodySchema } },
      async (request, reply) => {
        const { network, address, chainId } = request.body as {
          network: SupportedNetwork;
          address: string;
          chainId?: number;
        };

        const normalized = normalizeAndValidateAddress(network, address);
        if (!normalized) {
          return apiError(reply, 400, "VALIDATION_FAILED", `Invalid ${network} wallet address`);
        }

        const nonce = randomUUID();
        const message = [
          "EyeOnChess External Wallet Verification",
          `Network: ${network}`,
          ...(chainId ? [`Chain ID: ${chainId}`] : []),
          `Address: ${normalized}`,
          `User ID: ${request.user.userId}`,
          `Nonce: ${nonce}`,
          `Issued At: ${new Date().toISOString()}`,
        ].join("\n");

        await redis.setex(
          `wallet_challenge:${request.user.userId}:${nonce}`,
          300,
          JSON.stringify({ network, address: normalized, message })
        );

        return { nonce, address: normalized, message };
      }
    );

    authed.post(
      "/crypto/wallets/connect",
      { schema: { body: connectExternalWalletBodySchema } },
      async (request, reply) => {
        const userId = request.user.userId;
        const { network, address, chainId, label, nonce, signature } = request.body as {
          network: SupportedNetwork;
          address: string;
          chainId?: number;
          label?: string;
          nonce?: string;
          signature?: string;
        };

        const normalized = normalizeAndValidateAddress(network, address);
        if (!normalized) {
          return apiError(reply, 400, "VALIDATION_FAILED", `Invalid ${network} wallet address`);
        }

        let verified = false;
        let verificationMethod = "ADDRESS_ONLY";

        if (signature || nonce) {
          if (!signature || !nonce) {
            return apiError(
              reply,
              400,
              "VALIDATION_FAILED",
              "Both nonce and signature are required for signed verification"
            );
          }
          if (network !== "EVM") {
            return apiError(
              reply,
              400,
              "VALIDATION_FAILED",
              "Cryptographic signature verification is only supported for EVM wallets"
            );
          }

          const challengeKey = `wallet_challenge:${userId}:${nonce}`;
          const rawChallenge = await redis.get(challengeKey);
          if (!rawChallenge) {
            return apiError(
              reply,
              400,
              "WALLET_CHALLENGE_EXPIRED",
              "Wallet verification challenge expired or already used"
            );
          }

          const challenge = JSON.parse(rawChallenge) as {
            network: string;
            address: string;
            message: string;
          };
          if (challenge.address !== normalized || challenge.network !== network) {
            return apiError(
              reply,
              400,
              "WALLET_CHALLENGE_MISMATCH",
              "Signature challenge does not match wallet address"
            );
          }

          const sigOk = await verifyMessage({
            address: normalized as `0x${string}`,
            message: challenge.message,
            signature: signature as `0x${string}`,
          }).catch(() => false);

          if (!sigOk) {
            return apiError(
              reply,
              401,
              "WALLET_SIGNATURE_INVALID",
              "Wallet signature verification failed"
            );
          }

          await redis.del(challengeKey);
          verified = true;
          verificationMethod = "EIP191_SIGNATURE";
        }

        const safeLabel = label ? sanitizeLabel(label).slice(0, 60) : null;

        const wallet = await prisma.externalWallet.upsert({
          where: {
            userId_network_address: {
              userId,
              network,
              address: normalized,
            },
          },
          create: {
            userId,
            network,
            chainId: chainId ?? null,
            address: normalized,
            label: safeLabel,
            verified,
            verificationMethod,
            lastUsedAt: new Date(),
          },
          update: {
            chainId: chainId ?? undefined,
            ...(safeLabel !== null ? { label: safeLabel } : {}),
            ...(verified ? { verified: true, verificationMethod } : {}),
            lastUsedAt: new Date(),
          },
        });

        return reply.status(201).send({ wallet });
      }
    );

    authed.delete<{ Params: { id: string } }>(
      "/crypto/wallets/:id",
      { schema: { params: idParamSchema } },
      async (request, reply) => {
        const existing = await prisma.externalWallet.findUnique({
          where: { id: request.params.id },
        });
        if (!existing || existing.userId !== request.user.userId) {
          return apiError(reply, 404, "WALLET_NOT_FOUND", "External wallet not found");
        }

        await prisma.externalWallet.delete({ where: { id: existing.id } });
        return { success: true };
      }
    );

    authed.post(
      "/crypto/escrow/deposits",
      { schema: { body: escrowDepositBodySchema } },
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

        const { network, currency, amount, externalWalletId, fromAddress, txHash } =
          request.body as {
            network: SupportedNetwork;
            currency: SupportedCurrencyCode;
            amount: string;
            externalWalletId?: string;
            fromAddress?: string;
            txHash: string;
          };

        const meta = SUPPORTED_CURRENCIES[currency];
        if (!meta.networks.includes(network)) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `${currency} is not supported on ${network}`
          );
        }

        const amountAtomic = parseDecimalToAtomic(amount, meta.decimals);
        if (!amountAtomic) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `Invalid ${currency} amount (max ${meta.decimals} decimals)`
          );
        }

        if (!isValidTxHash(network, txHash)) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `Invalid transaction hash format for ${network}`
          );
        }

        const escrowConfig = await getEscrowAddresses();
        const escrowToAddress = getReceivingAddressForNetwork(escrowConfig, network);
        if (!escrowToAddress) {
          return apiError(
            reply,
            400,
            "ESCROW_NOT_CONFIGURED",
            `Operator has not configured an escrow receiving address for ${network} yet`
          );
        }

        let resolvedFromAddress = "";
        let resolvedWalletId: string | null = null;
        if (externalWalletId) {
          const wallet = await prisma.externalWallet.findUnique({
            where: { id: externalWalletId },
          });
          if (!wallet || wallet.userId !== userId || wallet.network !== network) {
            return apiError(reply, 404, "WALLET_NOT_FOUND", "Connected external wallet not found");
          }
          resolvedFromAddress = wallet.address;
          resolvedWalletId = wallet.id;
        } else if (fromAddress) {
          const normalized = normalizeAndValidateAddress(network, fromAddress);
          if (!normalized) {
            return apiError(reply, 400, "VALIDATION_FAILED", `Invalid ${network} sender address`);
          }
          resolvedFromAddress = normalized;
        } else {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            "Select a connected wallet or provide a sender address"
          );
        }

        const existing = await prisma.escrowTransfer.findUnique({
          where: { idempotencyKey },
        });
        if (existing) {
          if (existing.userId !== userId || existing.amountAtomic !== amountAtomic) {
            return apiError(
              reply,
              409,
              "IDEMPOTENCY_CONFLICT",
              "Idempotency key was already used for a different request"
            );
          }
          return reply.status(200).send({
            transfer: {
              ...existing,
              amountAtomic: existing.amountAtomic.toString(),
              amountFormatted: formatAtomicToDecimal(existing.amountAtomic, meta.decimals),
            },
            replayed: true,
          });
        }

        const transfer = await prisma.escrowTransfer.create({
          data: {
            userId,
            externalWalletId: resolvedWalletId,
            direction: "DEPOSIT_TO_ESCROW",
            network,
            currency,
            amountAtomic,
            fromAddress: resolvedFromAddress,
            toAddress: escrowToAddress,
            txHash: txHash.trim(),
            status: "PENDING_RECEIPT",
            idempotencyKey,
          },
        });

        return reply.status(202).send({
          transfer: {
            ...transfer,
            amountAtomic: transfer.amountAtomic.toString(),
            amountFormatted: formatAtomicToDecimal(transfer.amountAtomic, meta.decimals),
          },
        });
      }
    );

    authed.post(
      "/crypto/escrow/withdrawals",
      { schema: { body: escrowWithdrawalBodySchema } },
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

        const { network, currency, amount, externalWalletId } = request.body as {
          network: SupportedNetwork;
          currency: SupportedCurrencyCode;
          amount: string;
          externalWalletId: string;
        };

        const meta = SUPPORTED_CURRENCIES[currency];
        if (!meta.networks.includes(network)) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `${currency} is not supported on ${network}`
          );
        }

        const amountAtomic = parseDecimalToAtomic(amount, meta.decimals);
        if (!amountAtomic) {
          return apiError(
            reply,
            400,
            "VALIDATION_FAILED",
            `Invalid ${currency} amount (max ${meta.decimals} decimals)`
          );
        }

        const wallet = await prisma.externalWallet.findUnique({
          where: { id: externalWalletId },
        });
        if (!wallet || wallet.userId !== userId || wallet.network !== network) {
          return apiError(reply, 404, "WALLET_NOT_FOUND", "Connected external wallet not found");
        }

        const escrowConfig = await getEscrowAddresses();
        const escrowFromAddress =
          getReceivingAddressForNetwork(escrowConfig, network) || `ESCROW_TREASURY_${network}`;

        try {
          const outcome = await prisma.$transaction(async (tx) => {
            const existing = await tx.escrowTransfer.findUnique({
              where: { idempotencyKey },
            });
            if (existing) {
              if (existing.userId !== userId || existing.amountAtomic !== amountAtomic) {
                return { conflict: true as const };
              }
              return { conflict: false as const, transfer: existing, replayed: true };
            }

            const transfer = await tx.escrowTransfer.create({
              data: {
                userId,
                externalWalletId: wallet.id,
                direction: "DISBURSEMENT_FROM_ESCROW",
                network,
                currency,
                amountAtomic,
                fromAddress: escrowFromAddress,
                toAddress: wallet.address,
                status: "PENDING_DISBURSEMENT",
                idempotencyKey,
              },
            });

            await holdCurrencyBalance(tx, {
              userId,
              currency,
              amountAtomic,
              type: "ESCROW_WITHDRAW_LOCK",
              idempotencyKey: `escrow-withdraw-lock:${transfer.id}`,
              referenceId: transfer.id,
            });

            return { conflict: false as const, transfer, replayed: false };
          });

          if (outcome.conflict) {
            return apiError(
              reply,
              409,
              "IDEMPOTENCY_CONFLICT",
              "Idempotency key was already used for a different request"
            );
          }

          return reply.status(outcome.replayed ? 200 : 202).send({
            transfer: {
              ...outcome.transfer,
              amountAtomic: outcome.transfer.amountAtomic.toString(),
              amountFormatted: formatAtomicToDecimal(outcome.transfer.amountAtomic, meta.decimals),
            },
          });
        } catch (err) {
          if (err instanceof InsufficientCurrencyBalanceError) {
            return apiError(reply, 400, "INSUFFICIENT_BALANCE", err.message);
          }
          throw err;
        }
      }
    );
  });
}
