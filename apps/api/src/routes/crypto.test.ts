import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  getPrisma,
  getRedis,
  authHeader,
  TEST_USER,
  type FastifyInstance,
  createApp,
} from "../test/setup.js";
import { cryptoRoutes } from "./crypto.js";

const TEST_ACCOUNT = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
);

describe("cryptoRoutes", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createApp(async (instance) => {
      await instance.register(cryptoRoutes);
    });
  });

  afterAll(() => app.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists supported currencies and escrow addresses", async () => {
    const prisma = getPrisma();
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({
      id: "singleton",
      evmAddress: TEST_ACCOUNT.address,
      solanaAddress: "So11111111111111111111111111111111111111112",
      bitcoinAddress: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      exchangeFeeBps: 10,
    });

    const res = await app.inject({ method: "GET", url: "/crypto/currencies" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.currencies.map((c: { code: string }) => c.code)).toEqual([
      "USD",
      "KES",
      "USDC",
      "ETH",
      "BTC",
      "SOL",
    ]);
    expect(body.escrowAddresses.EVM).toBe(TEST_ACCOUNT.address);
  });

  it("verifies an EVM wallet using EIP-191 personal_sign challenge", async () => {
    const prisma = getPrisma();
    const redis = getRedis();

    const challengeRes = await app.inject({
      method: "POST",
      url: "/crypto/wallets/challenge",
      headers: authHeader(),
      payload: { network: "EVM", address: TEST_ACCOUNT.address, chainId: 1 },
    });

    expect(challengeRes.statusCode).toBe(200);
    const challenge = JSON.parse(challengeRes.body);
    expect(redis.setex).toHaveBeenCalledTimes(1);

    const signature = await TEST_ACCOUNT.signMessage({ message: challenge.message });

    redis.get.mockResolvedValue(
      JSON.stringify({
        network: "EVM",
        address: TEST_ACCOUNT.address,
        message: challenge.message,
      })
    );
    prisma.externalWallet.upsert.mockResolvedValue({
      id: "ew-1",
      userId: TEST_USER.id,
      network: "EVM",
      chainId: 1,
      address: TEST_ACCOUNT.address,
      label: "Main MetaMask",
      verified: true,
      verificationMethod: "EIP191_SIGNATURE",
    });

    const connectRes = await app.inject({
      method: "POST",
      url: "/crypto/wallets/connect",
      headers: authHeader(),
      payload: {
        network: "EVM",
        address: TEST_ACCOUNT.address,
        chainId: 1,
        label: "Main MetaMask",
        nonce: challenge.nonce,
        signature,
      },
    });

    expect(connectRes.statusCode).toBe(201);
    const body = JSON.parse(connectRes.body);
    expect(body.wallet.verified).toBe(true);
    expect(body.wallet.verificationMethod).toBe("EIP191_SIGNATURE");
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid EVM wallet signature", async () => {
    const redis = getRedis();
    redis.get.mockResolvedValue(
      JSON.stringify({
        network: "EVM",
        address: TEST_ACCOUNT.address,
        message: "EyeOnChess Challenge",
      })
    );

    const res = await app.inject({
      method: "POST",
      url: "/crypto/wallets/connect",
      headers: authHeader(),
      payload: {
        network: "EVM",
        address: TEST_ACCOUNT.address,
        nonce: "nonce-12345678",
        signature: `0x${"11".repeat(65)}`,
      },
    });

    expect(res.statusCode).toBe(401);
  });

  it("records a pending escrow deposit notice with valid txHash", async () => {
    const prisma = getPrisma();
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({
      evmAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      solanaAddress: "",
      bitcoinAddress: "",
      exchangeFeeBps: 10,
    });
    prisma.externalWallet.findUnique.mockResolvedValue({
      id: "ew-1",
      userId: TEST_USER.id,
      network: "EVM",
      address: TEST_ACCOUNT.address,
    });
    prisma.escrowTransfer.findUnique.mockResolvedValue(null);
    prisma.escrowTransfer.create.mockResolvedValue({
      id: "tr-1",
      userId: TEST_USER.id,
      direction: "DEPOSIT_TO_ESCROW",
      network: "EVM",
      currency: "USDC",
      amountAtomic: 250_000_000n,
      fromAddress: TEST_ACCOUNT.address,
      toAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      txHash: `0x${"ab".repeat(32)}`,
      status: "PENDING_RECEIPT",
    });

    const res = await app.inject({
      method: "POST",
      url: "/crypto/escrow/deposits",
      headers: { ...authHeader(), "idempotency-key": "dep-key-00001" },
      payload: {
        network: "EVM",
        currency: "USDC",
        amount: "250",
        externalWalletId: "ew-1",
        txHash: `0x${"ab".repeat(32)}`,
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.transfer.amountFormatted).toBe("250");
    expect(body.transfer.status).toBe("PENDING_RECEIPT");
  });

  it("locks user balance when requesting an escrow disbursement", async () => {
    const prisma = getPrisma();
    prisma.externalWallet.findUnique.mockResolvedValue({
      id: "ew-1",
      userId: TEST_USER.id,
      network: "EVM",
      address: TEST_ACCOUNT.address,
    });
    prisma.escrowTreasuryConfig.findUnique.mockResolvedValue({
      evmAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      solanaAddress: "",
      bitcoinAddress: "",
    });
    prisma.escrowTransfer.findUnique.mockResolvedValue(null);
    prisma.escrowTransfer.create.mockResolvedValue({
      id: "tr-w-1",
      userId: TEST_USER.id,
      direction: "DISBURSEMENT_FROM_ESCROW",
      network: "EVM",
      currency: "USDC",
      amountAtomic: 100_000_000n,
      fromAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      toAddress: TEST_ACCOUNT.address,
      status: "PENDING_DISBURSEMENT",
    });
    prisma.currencyBalance.upsert.mockResolvedValue({ id: "cb-1" });
    prisma.currencyBalance.updateMany.mockResolvedValue({ count: 1 });
    prisma.currencyLedgerEntry.findUnique.mockResolvedValue(null);
    prisma.currencyLedgerEntry.create.mockResolvedValue({ id: "cle-1" });

    const res = await app.inject({
      method: "POST",
      url: "/crypto/escrow/withdrawals",
      headers: { ...authHeader(), "idempotency-key": "wdr-key-00001" },
      payload: {
        network: "EVM",
        currency: "USDC",
        amount: "100",
        externalWalletId: "ew-1",
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.transfer.status).toBe("PENDING_DISBURSEMENT");
    expect(prisma.currencyBalance.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          balanceAtomic: { decrement: 100_000_000n },
          heldAtomic: { increment: 100_000_000n },
        },
      })
    );
  });
});
