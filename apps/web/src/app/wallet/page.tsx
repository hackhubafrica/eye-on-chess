"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import api from "../../lib/api";
import { useAuthStore } from "../../stores/auth";
import {
  connectInjectedEvmWallet,
  hasInjectedEvmWallet,
  sendNativeEvmTransfer,
  signEvmMessage,
} from "../../lib/evmWallet";

interface LedgerEntry {
  id: string;
  amountMinor: number;
  type: string;
  createdAt: string;
}

interface WalletResponse {
  currency: "KES";
  balanceMinor: number;
  entries: LedgerEntry[];
}

interface ExternalWalletItem {
  id: string;
  network: "EVM" | "SOLANA" | "BITCOIN";
  chainId: number | null;
  address: string;
  label: string | null;
  verified: boolean;
  verificationMethod: string;
  createdAt: string;
}

interface CurrencyBalanceItem {
  currency: "USD" | "KES" | "USDC" | "ETH" | "BTC" | "SOL";
  name: string;
  symbol: string;
  kind: "FIAT" | "STABLECOIN" | "CRYPTO";
  decimals: number;
  networks: Array<"EVM" | "SOLANA" | "BITCOIN">;
  balanceAtomic: string;
  balanceFormatted: string;
  heldAtomic: string;
  heldFormatted: string;
}

interface EscrowTransferItem {
  id: string;
  direction: "DEPOSIT_TO_ESCROW" | "DISBURSEMENT_FROM_ESCROW";
  network: "EVM" | "SOLANA" | "BITCOIN";
  currency: string;
  amountFormatted: string;
  fromAddress: string;
  toAddress: string;
  txHash: string | null;
  status: string;
  adminNote: string | null;
  createdAt: string;
}

interface CryptoPortfolioResponse {
  wallets: ExternalWalletItem[];
  balances: CurrencyBalanceItem[];
  escrowAddresses: {
    EVM: string;
    SOLANA: string;
    BITCOIN: string;
  };
  transfers: EscrowTransferItem[];
}

const MOCK_PAYMENTS_ENABLED = process.env.NEXT_PUBLIC_PAYMENTS_MODE === "mock";

function formatKes(amountMinor: number) {
  return `KES ${(amountMinor / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function truncateAddress(addr: string) {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

const ENTRY_LABELS: Record<string, string> = {
  DEPOSIT: "Deposit",
  STAKE_LOCK: "Match stake",
  STAKE_REFUND: "Stake refund",
  MATCH_PAYOUT: "Match payout",
  PLATFORM_FEE: "Platform fee",
};

const TRANSFER_STATUS_META: Record<string, { label: string; colorClass: string }> = {
  PENDING_RECEIPT: { label: "Pending Receipt", colorClass: "text-amber-300" },
  RECEIVED: { label: "Received in Escrow", colorClass: "text-emerald-400" },
  PENDING_DISBURSEMENT: { label: "Pending Disbursement", colorClass: "text-amber-300" },
  DISBURSED: { label: "Disbursed", colorClass: "text-emerald-400" },
  REJECTED: { label: "Rejected", colorClass: "text-red-400" },
};

export default function WalletPage() {
  const router = useRouter();
  const { user, isLoading, fetchMe } = useAuthStore();
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [cryptoData, setCryptoData] = useState<CryptoPortfolioResponse | null>(null);
  const [amountKes, setAmountKes] = useState(50);
  const [loading, setLoading] = useState(true);
  const [funding, setFunding] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  // External wallet connection state
  const [connectingEvm, setConnectingEvm] = useState(false);
  const [linkNetwork, setLinkNetwork] = useState<"EVM" | "SOLANA" | "BITCOIN">("EVM");
  const [linkAddress, setLinkAddress] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [linkingAddress, setLinkingAddress] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");

  // Escrow deposit / disbursement state
  const [escrowTab, setEscrowTab] = useState<"DEPOSIT" | "WITHDRAW">("DEPOSIT");
  const [escrowNetwork, setEscrowNetwork] = useState<"EVM" | "SOLANA" | "BITCOIN">("EVM");
  const [escrowCurrency, setEscrowCurrency] = useState<"USD" | "KES" | "USDC" | "ETH" | "BTC" | "SOL">("USDC");
  const [escrowAmount, setEscrowAmount] = useState("");
  const [selectedWalletId, setSelectedWalletId] = useState("");
  const [manualFromAddress, setManualFromAddress] = useState("");
  const [depositTxHash, setDepositTxHash] = useState("");
  const [submittingEscrow, setSubmittingEscrow] = useState(false);
  const [sendingOnChain, setSendingOnChain] = useState(false);

  const loadWallet = useCallback(async () => {
    try {
      const [walletRes, cryptoRes] = await Promise.allSettled([
        api.get<WalletResponse>("/api/v1/wallet"),
        api.get<CryptoPortfolioResponse>("/api/v1/crypto/wallets"),
      ]);

      if (walletRes.status === "fulfilled") {
        setWallet(walletRes.value.data);
        setError("");
      } else {
        setError("Could not load your wallet. Please retry.");
      }

      if (cryptoRes.status === "fulfilled") {
        setCryptoData(cryptoRes.value.data);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  useEffect(() => {
    if (!isLoading && !user) router.push("/login");
    if (user) void loadWallet();
  }, [isLoading, user, router, loadWallet]);

  // Keep selected currency compatible with selected network
  useEffect(() => {
    if (!cryptoData) return;
    const validCurrencies = cryptoData.balances.filter((b) => b.networks.includes(escrowNetwork));
    if (validCurrencies.length > 0 && !validCurrencies.some((c) => c.currency === escrowCurrency)) {
      setEscrowCurrency(validCurrencies[0].currency);
    }
  }, [escrowNetwork, escrowCurrency, cryptoData]);

  // Keep selected wallet compatible with selected network
  useEffect(() => {
    if (!cryptoData) return;
    const networkWallets = cryptoData.wallets.filter((w) => w.network === escrowNetwork);
    if (networkWallets.length > 0) {
      if (!networkWallets.some((w) => w.id === selectedWalletId)) {
        setSelectedWalletId(networkWallets[0].id);
      }
    } else {
      setSelectedWalletId("");
    }
  }, [escrowNetwork, cryptoData, selectedWalletId]);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 1800);
    } catch {
      setError("Could not copy address to clipboard.");
    }
  }

  async function addMockFunds(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!Number.isInteger(amountKes) || amountKes < 1 || amountKes > 1000) {
      setError("Enter an amount from KES 1 to KES 1,000.");
      return;
    }

    setFunding(true);
    setError("");
    setMessage("");
    try {
      const { data: deposit } = await api.post<{ depositId: string }>(
        "/api/v1/wallet/sandbox-deposits",
        { amountKes },
        { headers: { "Idempotency-Key": crypto.randomUUID() } }
      );
      await api.post(`/api/v1/wallet/sandbox-deposits/${deposit.depositId}/confirm`);
      await loadWallet();
      setMessage(`${formatKes(amountKes * 100)} mock funds added to your wallet.`);
    } catch (requestError: unknown) {
      const responseError = (requestError as { response?: { data?: { error?: string } } })
        .response?.data?.error;
      setError(responseError || "Mock deposit failed. Please retry.");
    } finally {
      setFunding(false);
    }
  }

  async function handleConnectBrowserWallet() {
    setConnectingEvm(true);
    setError("");
    setMessage("");
    try {
      const { address, chainId } = await connectInjectedEvmWallet();
      const { data: challenge } = await api.post<{
        nonce: string;
        address: string;
        message: string;
      }>("/api/v1/crypto/wallets/challenge", {
        network: "EVM",
        address,
        chainId,
      });

      const signature = await signEvmMessage(address, challenge.message);

      await api.post("/api/v1/crypto/wallets/connect", {
        network: "EVM",
        address: challenge.address,
        chainId,
        label: "Browser EVM Wallet",
        nonce: challenge.nonce,
        signature,
      });

      await loadWallet();
      setMessage(`Connected and verified EVM wallet ${truncateAddress(challenge.address)}.`);
    } catch (err: unknown) {
      const apiErr = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(apiErr || (err instanceof Error ? err.message : "Failed to connect browser wallet."));
    } finally {
      setConnectingEvm(false);
    }
  }

  async function handleLinkAddress(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!linkAddress.trim()) {
      setError("Enter an external wallet address to link.");
      return;
    }

    setLinkingAddress(true);
    setError("");
    setMessage("");
    try {
      await api.post("/api/v1/crypto/wallets/connect", {
        network: linkNetwork,
        address: linkAddress.trim(),
        label: linkLabel.trim() || `${linkNetwork} Wallet`,
      });
      setLinkAddress("");
      setLinkLabel("");
      await loadWallet();
      setMessage(`Linked ${linkNetwork} external wallet.`);
    } catch (err: unknown) {
      const apiErr = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(apiErr || "Could not link external wallet address.");
    } finally {
      setLinkingAddress(false);
    }
  }

  async function handleDisconnectWallet(walletId: string) {
    setError("");
    setMessage("");
    try {
      await api.delete(`/api/v1/crypto/wallets/${walletId}`);
      await loadWallet();
      setMessage("External wallet disconnected.");
    } catch {
      setError("Could not disconnect external wallet.");
    }
  }

  async function handleSendOnChainEth() {
    const escrowTo = cryptoData?.escrowAddresses.EVM;
    if (!escrowTo) {
      setError("Operator has not configured an EVM escrow receiving address yet.");
      return;
    }
    if (!escrowAmount.trim() || Number(escrowAmount) <= 0) {
      setError("Enter a valid ETH amount before broadcasting.");
      return;
    }

    setSendingOnChain(true);
    setError("");
    setMessage("");
    try {
      const { address } = await connectInjectedEvmWallet();
      const txHash = await sendNativeEvmTransfer(address, escrowTo, escrowAmount.trim());
      setDepositTxHash(txHash);
      setManualFromAddress(address);
      setMessage(`Transaction broadcast (${truncateAddress(txHash)}). Submit notice below for escrow verification.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to broadcast transaction.");
    } finally {
      setSendingOnChain(false);
    }
  }

  async function handleEscrowSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingEscrow(true);
    setError("");
    setMessage("");
    try {
      if (escrowTab === "DEPOSIT") {
        await api.post(
          "/api/v1/crypto/escrow/deposits",
          {
            network: escrowNetwork,
            currency: escrowCurrency,
            amount: escrowAmount.trim(),
            ...(selectedWalletId ? { externalWalletId: selectedWalletId } : {}),
            ...(manualFromAddress.trim() ? { fromAddress: manualFromAddress.trim() } : {}),
            txHash: depositTxHash.trim(),
          },
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        setEscrowAmount("");
        setDepositTxHash("");
        setMessage("Deposit notice submitted to escrow. Funds will credit once confirmed by the escrow operator.");
      } else {
        if (!selectedWalletId) {
          setError("Connect or link an external wallet on this network to receive disbursements.");
          setSubmittingEscrow(false);
          return;
        }
        await api.post(
          "/api/v1/crypto/escrow/withdrawals",
          {
            network: escrowNetwork,
            currency: escrowCurrency,
            amount: escrowAmount.trim(),
            externalWalletId: selectedWalletId,
          },
          { headers: { "Idempotency-Key": crypto.randomUUID() } }
        );
        setEscrowAmount("");
        setMessage("Disbursement request submitted and funds held in escrow pending operator payout.");
      }
      await loadWallet();
    } catch (err: unknown) {
      const apiErr = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(apiErr || "Escrow transfer submission failed.");
    } finally {
      setSubmittingEscrow(false);
    }
  }

  if (isLoading || !user || loading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-gray-400">Loading wallet...</p>
      </main>
    );
  }

  const activeEscrowAddress = cryptoData?.escrowAddresses[escrowNetwork] || "";
  const networkCurrencies = (cryptoData?.balances ?? []).filter((b) =>
    b.networks.includes(escrowNetwork)
  );
  const networkWallets = (cryptoData?.wallets ?? []).filter((w) => w.network === escrowNetwork);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-8 p-4 pt-8 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-800 pb-4">
        <div>
          <p className="text-xs text-gray-400">Account & Treasury</p>
          <h1 className="text-2xl font-bold tracking-tight">Wallet & External Custody</h1>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link
            href="/exchange"
            className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            Market Exchange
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

      {/* Multi-currency Exchange & Escrow Balances */}
      <section aria-label="Multi-currency balances" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Currency Balances</h2>
          <span className="text-xs text-gray-400">Available for trading & escrow settlement</span>
        </div>
        <div className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-900">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-800 text-xs text-gray-400">
                <th className="px-4 py-3 font-medium">Currency</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Networks</th>
                <th className="px-4 py-3 text-right font-medium">Available</th>
                <th className="px-4 py-3 text-right font-medium">In Escrow / Held</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {(cryptoData?.balances ?? []).map((bal) => (
                <tr key={bal.currency} className="hover:bg-gray-800/40">
                  <td className="px-4 py-3">
                    <span className="font-semibold text-white">{bal.currency}</span>
                    <span className="ml-2 text-xs text-gray-400">{bal.name}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-400">{bal.kind}</td>
                  <td className="px-4 py-3 text-xs text-gray-400">{bal.networks.join(" · ")}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-white">
                    {bal.balanceFormatted} {bal.currency}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-300">
                    {bal.heldFormatted} {bal.currency}
                  </td>
                </tr>
              ))}
              {(!cryptoData || cryptoData.balances.length === 0) && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-sm text-gray-500">
                    Multi-currency balances are unavailable right now.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* External Wallet Connections */}
      <section aria-label="External wallets" className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Connected External Wallets</h2>
            <p className="text-xs text-gray-400 mt-1">
              Connect a browser Web3 wallet with signature verification or link a Solana / Bitcoin / EVM address.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleConnectBrowserWallet()}
            disabled={connectingEvm}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {connectingEvm ? "Connecting..." : "Connect Browser Wallet"}
          </button>
        </div>

        <form onSubmit={handleLinkAddress} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end border-t border-gray-800 pt-4">
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Network
            <select
              aria-label="External wallet network"
              value={linkNetwork}
              onChange={(e) => setLinkNetwork(e.target.value as "EVM" | "SOLANA" | "BITCOIN")}
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
            >
              <option value="EVM">EVM (ETH / USDC)</option>
              <option value="SOLANA">Solana (SOL / USDC)</option>
              <option value="BITCOIN">Bitcoin (BTC)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400 sm:col-span-2">
            Public Address
            <input
              type="text"
              value={linkAddress}
              onChange={(e) => setLinkAddress(e.target.value)}
              placeholder={
                linkNetwork === "EVM"
                  ? "0x..."
                  : linkNetwork === "SOLANA"
                    ? "Solana base58 address"
                    : "bc1... or 1.../3..."
              }
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              aria-label="Wallet label"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
              placeholder="Label (optional)"
              className="h-10 w-full min-w-0 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
            />
            <button
              type="submit"
              disabled={linkingAddress}
              className="h-10 rounded-lg border border-gray-700 bg-gray-800 px-4 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {linkingAddress ? "Linking..." : "Link"}
            </button>
          </div>
        </form>

        {cryptoData?.wallets.length ? (
          <div className="divide-y divide-gray-800 border-t border-gray-800">
            {cryptoData.wallets.map((w) => (
              <div key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-white">{w.label || `${w.network} Wallet`}</span>
                    <span className="text-xs text-gray-500">·</span>
                    <span className="text-xs text-gray-400">{w.network}</span>
                    <span className="text-xs text-gray-500">·</span>
                    <span className={`text-xs ${w.verified ? "text-emerald-400" : "text-gray-400"}`}>
                      {w.verified ? "Signature Verified" : "Address Linked"}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-gray-400 break-all">{w.address}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => void copyText(w.id, w.address)}
                    className="text-xs text-gray-400 hover:text-white"
                  >
                    {copiedKey === w.id ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectWallet(w.id)}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    Disconnect
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500 border-t border-gray-800 pt-4">
            No external wallets connected yet. Connect a browser wallet or link an address above.
          </p>
        )}
      </section>

      {/* Escrow Fund Deposits & Disbursements */}
      <section aria-label="Escrow deposits and disbursements" className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Escrow Funding & Disbursements</h2>
            <p className="text-xs text-gray-400 mt-1">
              Send funds to the operator-managed escrow address to credit your exchange balance, or request disbursement to a connected wallet.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-gray-950 p-1 border border-gray-800">
            <button
              type="button"
              onClick={() => setEscrowTab("DEPOSIT")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                escrowTab === "DEPOSIT"
                  ? "bg-blue-600 text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              Deposit to Escrow
            </button>
            <button
              type="button"
              onClick={() => setEscrowTab("WITHDRAW")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                escrowTab === "WITHDRAW"
                  ? "bg-blue-600 text-white"
                  : "text-gray-400 hover:text-white"
              }`}
            >
              Request Disbursement
            </button>
          </div>
        </div>

        <form onSubmit={handleEscrowSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1 text-xs text-gray-400">
              Network
              <select
                aria-label="Escrow network"
                value={escrowNetwork}
                onChange={(e) => setEscrowNetwork(e.target.value as "EVM" | "SOLANA" | "BITCOIN")}
                className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
              >
                <option value="EVM">EVM</option>
                <option value="SOLANA">Solana</option>
                <option value="BITCOIN">Bitcoin</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-gray-400">
              Currency
              <select
                aria-label="Escrow currency"
                value={escrowCurrency}
                onChange={(e) =>
                  setEscrowCurrency(
                    e.target.value as "USD" | "KES" | "USDC" | "ETH" | "BTC" | "SOL"
                  )
                }
                className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
              >
                {networkCurrencies.map((c) => (
                  <option key={c.currency} value={c.currency}>
                    {c.currency} — {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-gray-400">
              Amount ({escrowCurrency})
              <input
                type="text"
                inputMode="decimal"
                value={escrowAmount}
                onChange={(e) => setEscrowAmount(e.target.value)}
                placeholder="0.00"
                className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono tabular-nums"
                required
              />
            </label>
          </div>

          {escrowTab === "DEPOSIT" ? (
            <div className="space-y-4 border-t border-gray-800 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-xs text-gray-400">Operator Escrow Receiving Address ({escrowNetwork})</p>
                  <p className="mt-1 font-mono text-xs text-white break-all">
                    {activeEscrowAddress || "Not configured yet by operator"}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {activeEscrowAddress && (
                    <button
                      type="button"
                      onClick={() => void copyText("escrow-addr", activeEscrowAddress)}
                      className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-800"
                    >
                      {copiedKey === "escrow-addr" ? "Copied" : "Copy Address"}
                    </button>
                  )}
                  {escrowNetwork === "EVM" &&
                    escrowCurrency === "ETH" &&
                    activeEscrowAddress &&
                    hasInjectedEvmWallet() && (
                      <button
                        type="button"
                        onClick={() => void handleSendOnChainEth()}
                        disabled={sendingOnChain}
                        className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {sendingOnChain ? "Sending..." : "Send with Wallet"}
                      </button>
                    )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-xs text-gray-400">
                  Sender Wallet
                  {networkWallets.length > 0 ? (
                    <select
                      aria-label="Sender wallet"
                      value={selectedWalletId}
                      onChange={(e) => setSelectedWalletId(e.target.value)}
                      className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
                    >
                      {networkWallets.map((w) => (
                        <option key={w.id} value={w.id}>
                          {(w.label || w.network) + " · " + truncateAddress(w.address)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={manualFromAddress}
                      onChange={(e) => setManualFromAddress(e.target.value)}
                      placeholder={`Your ${escrowNetwork} sender address`}
                      className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
                    />
                  )}
                </label>

                <label className="flex flex-col gap-1 text-xs text-gray-400">
                  Transaction Hash
                  <input
                    type="text"
                    value={depositTxHash}
                    onChange={(e) => setDepositTxHash(e.target.value)}
                    placeholder={escrowNetwork === "EVM" ? "0x..." : "On-chain transaction hash"}
                    className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
                    required
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="border-t border-gray-800 pt-4">
              <label className="flex flex-col gap-1 text-xs text-gray-400">
                Destination External Wallet ({escrowNetwork})
                {networkWallets.length > 0 ? (
                  <select
                    aria-label="Destination external wallet"
                    value={selectedWalletId}
                    onChange={(e) => setSelectedWalletId(e.target.value)}
                    className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
                  >
                    {networkWallets.map((w) => (
                      <option key={w.id} value={w.id}>
                        {(w.label || w.network) + " · " + w.address}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="mt-1 text-xs text-amber-300">
                    Link or connect a {escrowNetwork} external wallet above before requesting a disbursement.
                  </p>
                )}
              </label>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submittingEscrow || (escrowTab === "DEPOSIT" && !activeEscrowAddress)}
              className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {submittingEscrow
                ? "Submitting..."
                : escrowTab === "DEPOSIT"
                  ? "Submit Deposit to Escrow"
                  : "Request Escrow Disbursement"}
            </button>
          </div>
        </form>

        {/* Escrow Transfers Log */}
        <div className="border-t border-gray-800 pt-4">
          <h3 className="text-sm font-semibold text-gray-300 mb-3">Escrow Transfers</h3>
          {cryptoData?.transfers.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-gray-800 text-gray-400">
                    <th className="py-2 pr-3 font-medium">Direction</th>
                    <th className="py-2 pr-3 font-medium">Amount</th>
                    <th className="py-2 pr-3 font-medium">Counterparty Address</th>
                    <th className="py-2 pr-3 font-medium">Tx Hash</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {cryptoData.transfers.map((t) => {
                    const statusMeta = TRANSFER_STATUS_META[t.status] ?? {
                      label: t.status,
                      colorClass: "text-gray-300",
                    };
                    return (
                      <tr key={t.id}>
                        <td className="py-2.5 pr-3 text-gray-200">
                          {t.direction === "DEPOSIT_TO_ESCROW"
                            ? "Deposit to Escrow"
                            : "Disbursement"}
                          <span className="ml-1.5 text-gray-500">· {t.network}</span>
                        </td>
                        <td className="py-2.5 pr-3 font-mono tabular-nums text-white">
                          {t.amountFormatted} {t.currency}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-gray-400">
                          {truncateAddress(
                            t.direction === "DEPOSIT_TO_ESCROW" ? t.fromAddress : t.toAddress
                          )}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-gray-400">
                          {t.txHash ? truncateAddress(t.txHash) : "—"}
                        </td>
                        <td className={`py-2.5 font-medium ${statusMeta.colorClass}`}>
                          {statusMeta.label}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-gray-500">No escrow deposits or disbursements recorded yet.</p>
          )}
        </div>
      </section>

      {/* Existing Match Wallet (KES) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 border-t border-gray-800 pt-6">
        <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4" aria-label="Wallet balance">
          <div>
            <p className="text-xs text-gray-400">Chess Stake Balance (KES)</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {formatKes(wallet?.balanceMinor ?? 0)}
            </p>
          </div>

          {MOCK_PAYMENTS_ENABLED && (
            <div className="border-t border-gray-800 pt-4">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">Add mock funds</h3>
                <span className="text-xs font-medium uppercase text-amber-300">Local testing only</span>
              </div>
              <p className="mb-3 text-xs text-gray-400">
                Simulated KES for stake matches. No payment is sent and these funds have no cash value.
              </p>
              <form onSubmit={addMockFunds} className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs text-gray-300">
                  Amount (KES)
                  <input
                    aria-label="Mock deposit amount in KES"
                    type="number"
                    min={1}
                    max={1000}
                    step={1}
                    value={amountKes}
                    onChange={(event) => setAmountKes(Number(event.target.value))}
                    className="h-10 w-36 rounded border border-gray-600 bg-gray-800 px-3 text-white tabular-nums"
                    disabled={funding}
                  />
                </label>
                <button
                  type="submit"
                  disabled={funding}
                  className="h-10 rounded bg-amber-600 px-4 text-sm font-medium text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  {funding ? "Adding..." : "Add mock funds"}
                </button>
              </form>
            </div>
          )}
        </section>

        <section aria-labelledby="ledger-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="ledger-heading" className="text-sm font-semibold">Match Wallet Activity</h2>
            <button
              type="button"
              onClick={() => void loadWallet()}
              className="text-xs text-gray-400 hover:text-white"
            >
              Refresh
            </button>
          </div>
          {wallet?.entries.length ? (
            <ul className="divide-y divide-gray-800">
              {wallet.entries.map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{ENTRY_LABELS[entry.type] || entry.type}</p>
                    <time className="text-xs text-gray-500" dateTime={entry.createdAt}>
                      {new Date(entry.createdAt).toLocaleString()}
                    </time>
                  </div>
                  <span
                    className={`shrink-0 font-medium tabular-nums ${
                      entry.amountMinor > 0 ? "text-green-300" : "text-gray-200"
                    }`}
                  >
                    {entry.amountMinor > 0 ? "+" : "−"}
                    {formatKes(Math.abs(entry.amountMinor))}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-sm text-gray-500">No match wallet activity yet.</p>
          )}
        </section>
      </div>
    </main>
  );
}