"use client";

import { useCallback, useEffect, useState } from "react";
import { Skeleton, useToast } from "@eyeonchess/ui";
import { adminRequest } from "../../lib/adminApi";
import {
  connectInjectedEvmWallet,
  hasInjectedEvmWallet,
  sendNativeEvmTransfer,
} from "../../lib/evmWallet";

interface EscrowConfig {
  evmAddress: string;
  solanaAddress: string;
  bitcoinAddress: string;
  exchangeFeeBps: number;
  updatedAt: string | null;
}

interface CurrencySummaryItem {
  currency: string;
  name: string;
  availableFormatted: string;
  heldFormatted: string;
  pendingReceiptCount: number;
  pendingReceiptFormatted: string;
  pendingDisbursementCount: number;
  pendingDisbursementFormatted: string;
  totalReceivedFormatted: string;
  totalDisbursedFormatted: string;
  usdEstimate: number;
}

interface EscrowTransferRow {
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
  user: { id: string; username: string; email: string };
}

interface EscrowResponse {
  config: EscrowConfig;
  overview: {
    totalUsdHeld: number;
    pendingReceipts: number;
    pendingDisbursements: number;
    totalTransfers: number;
  };
  currencySummary: CurrencySummaryItem[];
  transfers: EscrowTransferRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function truncateAddress(addr: string) {
  if (!addr) return "—";
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

const STATUS_COLORS: Record<string, string> = {
  PENDING_RECEIPT: "text-amber-300",
  RECEIVED: "text-emerald-400",
  PENDING_DISBURSEMENT: "text-amber-300",
  DISBURSED: "text-emerald-400",
  REJECTED: "text-red-400",
};

export default function AdminEscrowPage() {
  const showToast = useToast((s) => s.show);
  const [data, setData] = useState<EscrowResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("");
  const [directionFilter, setDirectionFilter] = useState("");
  const [currencyFilter, setCurrencyFilter] = useState("");

  // Config form
  const [evmAddress, setEvmAddress] = useState("");
  const [solanaAddress, setSolanaAddress] = useState("");
  const [bitcoinAddress, setBitcoinAddress] = useState("");
  const [exchangeFeeBps, setExchangeFeeBps] = useState(10);
  const [savingConfig, setSavingConfig] = useState(false);

  // Action modal state
  const [activeTransfer, setActiveTransfer] = useState<{
    transfer: EscrowTransferRow;
    mode: "RECEIVE" | "DISBURSE" | "REJECT";
  } | null>(null);
  const [actionTxHash, setActionTxHash] = useState("");
  const [actionNote, setActionNote] = useState("");
  const [submittingAction, setSubmittingAction] = useState(false);
  const [sendingWalletTx, setSendingWalletTx] = useState(false);

  // Manual adjustment form
  const [manualUserId, setManualUserId] = useState("");
  const [manualAction, setManualAction] = useState<"CREDIT_FROM_ESCROW" | "DISBURSE_FROM_USER">(
    "CREDIT_FROM_ESCROW"
  );
  const [manualCurrency, setManualCurrency] = useState("USDC");
  const [manualAmount, setManualAmount] = useState("");
  const [manualTxHash, setManualTxHash] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);

  const loadEscrow = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      if (directionFilter) params.set("direction", directionFilter);
      if (currencyFilter) params.set("currency", currencyFilter);
      const query = params.toString();
      const res = (await adminRequest(
        "get",
        `/api/v1/admin/escrow${query ? `?${query}` : ""}`
      )) as EscrowResponse;
      setData(res);
      setEvmAddress(res.config.evmAddress);
      setSolanaAddress(res.config.solanaAddress);
      setBitcoinAddress(res.config.bitcoinAddress);
      setExchangeFeeBps(res.config.exchangeFeeBps);
    } catch {
      showToast("Failed to load escrow console", "error");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, directionFilter, currencyFilter, showToast]);

  useEffect(() => {
    void loadEscrow();
  }, [loadEscrow]);

  async function handleConnectOperatorWallet() {
    try {
      const { address } = await connectInjectedEvmWallet();
      setEvmAddress(address);
      showToast("Connected operator EVM wallet address", "success");
    } catch (err: unknown) {
      showToast(
        err instanceof Error ? err.message : "Could not connect browser wallet",
        "error"
      );
    }
  }

  async function handleSaveConfig(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingConfig(true);
    try {
      await adminRequest("patch", "/api/v1/admin/escrow/config", {
        evmAddress: evmAddress.trim(),
        solanaAddress: solanaAddress.trim(),
        bitcoinAddress: bitcoinAddress.trim(),
        exchangeFeeBps: Number(exchangeFeeBps),
      });
      showToast("Escrow receiving configuration saved", "success");
      await loadEscrow();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      showToast(msg || "Failed to save escrow config", "error");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleSendDisbursementOnChain() {
    if (!activeTransfer) return;
    setSendingWalletTx(true);
    try {
      const { address } = await connectInjectedEvmWallet();
      const txHash = await sendNativeEvmTransfer(
        address,
        activeTransfer.transfer.toAddress,
        activeTransfer.transfer.amountFormatted
      );
      setActionTxHash(txHash);
      showToast("Payout broadcast via connected wallet", "success");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Wallet transfer failed", "error");
    } finally {
      setSendingWalletTx(false);
    }
  }

  async function handleConfirmTransferAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeTransfer) return;
    setSubmittingAction(true);

    const endpoint =
      activeTransfer.mode === "RECEIVE"
        ? `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/receive`
        : activeTransfer.mode === "DISBURSE"
          ? `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/disburse`
          : `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/reject`;

    try {
      await adminRequest("post", endpoint, {
        ...(actionTxHash.trim() ? { txHash: actionTxHash.trim() } : {}),
        ...(actionNote.trim() ? { adminNote: actionNote.trim() } : {}),
      });
      showToast(
        activeTransfer.mode === "RECEIVE"
          ? "Deposit confirmed and user balance credited"
          : activeTransfer.mode === "DISBURSE"
            ? "Funds marked as disbursed"
            : "Transfer rejected",
        "success"
      );
      setActiveTransfer(null);
      setActionTxHash("");
      setActionNote("");
      await loadEscrow();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      showToast(msg || "Escrow action failed", "error");
    } finally {
      setSubmittingAction(false);
    }
  }

  async function handleManualAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmittingManual(true);
    try {
      await adminRequest("post", "/api/v1/admin/escrow/disburse-manual", {
        userId: manualUserId.trim(),
        action: manualAction,
        currency: manualCurrency,
        amount: manualAmount.trim(),
        ...(manualTxHash.trim() ? { txHash: manualTxHash.trim() } : {}),
        ...(manualNote.trim() ? { adminNote: manualNote.trim() } : {}),
      });
      showToast("Manual escrow settlement recorded", "success");
      setManualAmount("");
      setManualTxHash("");
      setManualNote("");
      await loadEscrow();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      showToast(msg || "Manual settlement failed", "error");
    } finally {
      setSubmittingManual(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Escrow Treasury & Disbursements</h1>
          <p className="text-xs text-gray-400 mt-1">
            Configure receiving addresses, verify incoming deposits, and disburse outbound payouts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadEscrow()}
          className="px-4 py-2 text-sm bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-lg text-white whitespace-nowrap shrink-0"
        >
          Refresh
        </button>
      </div>

      {/* KPI Cards */}
      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <p className="text-xs text-gray-400">Est. Total Held Value</p>
            <p className="text-2xl font-bold text-white tabular-nums mt-1">
              ${(data?.overview.totalUsdHeld ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <p className="text-xs text-gray-400">Pending Receipts</p>
            <p className="text-2xl font-bold text-amber-300 tabular-nums mt-1">
              {data?.overview.pendingReceipts ?? 0}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <p className="text-xs text-gray-400">Pending Disbursements</p>
            <p className="text-2xl font-bold text-blue-400 tabular-nums mt-1">
              {data?.overview.pendingDisbursements ?? 0}
            </p>
          </div>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <p className="text-xs text-gray-400">Total Transfers</p>
            <p className="text-2xl font-bold text-emerald-400 tabular-nums mt-1">
              {data?.overview.totalTransfers ?? 0}
            </p>
          </div>
        </div>
      )}

      {/* Receiving Addresses Config */}
      <section className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Escrow Receiving Accounts</h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Public addresses displayed to users for depositing into your managed escrow custody.
            </p>
          </div>
          {hasInjectedEvmWallet() && (
            <button
              type="button"
              onClick={() => void handleConnectOperatorWallet()}
              className="px-3 py-1.5 text-xs bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-lg text-gray-200 whitespace-nowrap shrink-0"
            >
              Use Connected EVM Wallet
            </button>
          )}
        </div>

        <form onSubmit={handleSaveConfig} className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            EVM Escrow Address (ETH / USDC / USD / KES)
            <input
              type="text"
              value={evmAddress}
              onChange={(e) => setEvmAddress(e.target.value)}
              placeholder="0x..."
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Solana Escrow Address (SOL / USDC)
            <input
              type="text"
              value={solanaAddress}
              onChange={(e) => setSolanaAddress(e.target.value)}
              placeholder="Solana base58 address"
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Bitcoin Escrow Address (BTC)
            <input
              type="text"
              value={bitcoinAddress}
              onChange={(e) => setBitcoinAddress(e.target.value)}
              placeholder="bc1..."
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Exchange Fee (bps — 10 = 0.10%)
            <input
              type="number"
              min={0}
              max={500}
              value={exchangeFeeBps}
              onChange={(e) => setExchangeFeeBps(Number(e.target.value))}
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white tabular-nums"
            />
          </label>
          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={savingConfig}
              className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 rounded-lg text-white disabled:opacity-50"
            >
              {savingConfig ? "Saving..." : "Save Escrow Accounts"}
            </button>
          </div>
        </form>
      </section>

      {/* Balances by Currency */}
      <section className="bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-800">
          <h2 className="text-base font-semibold text-white">Escrow Liability & Liquidity by Currency</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-gray-800 text-gray-400">
                <th className="px-4 py-3 font-medium">Currency</th>
                <th className="px-4 py-3 text-right font-medium">User Available</th>
                <th className="px-4 py-3 text-right font-medium">Held / Pending Out</th>
                <th className="px-4 py-3 text-right font-medium">Pending Receipts</th>
                <th className="px-4 py-3 text-right font-medium">Total Received</th>
                <th className="px-4 py-3 text-right font-medium">Total Disbursed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {(data?.currencySummary ?? []).map((row) => (
                <tr key={row.currency} className="hover:bg-gray-800/40">
                  <td className="px-4 py-3 font-medium text-white">
                    {row.currency} <span className="text-gray-400 font-normal">· {row.name}</span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-white">
                    {row.availableFormatted}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-300">
                    {row.heldFormatted}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-gray-300">
                    {row.pendingReceiptFormatted} ({row.pendingReceiptCount})
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-400">
                    {row.totalReceivedFormatted}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-gray-300">
                    {row.totalDisbursedFormatted}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Transfers Queue */}
      <section className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-white">Incoming Receipts & Outbound Disbursements</h2>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 rounded-lg border border-gray-700 bg-gray-950 px-3 text-xs text-white"
            >
              <option value="">All Statuses</option>
              <option value="PENDING_RECEIPT">Pending Receipt</option>
              <option value="PENDING_DISBURSEMENT">Pending Disbursement</option>
              <option value="RECEIVED">Received</option>
              <option value="DISBURSED">Disbursed</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <select
              aria-label="Filter by direction"
              value={directionFilter}
              onChange={(e) => setDirectionFilter(e.target.value)}
              className="h-9 rounded-lg border border-gray-700 bg-gray-950 px-3 text-xs text-white"
            >
              <option value="">All Directions</option>
              <option value="DEPOSIT_TO_ESCROW">Deposits</option>
              <option value="DISBURSEMENT_FROM_ESCROW">Disbursements</option>
            </select>
            <select
              aria-label="Filter by currency"
              value={currencyFilter}
              onChange={(e) => setCurrencyFilter(e.target.value)}
              className="h-9 rounded-lg border border-gray-700 bg-gray-950 px-3 text-xs text-white"
            >
              <option value="">All Currencies</option>
              <option value="USDC">USDC</option>
              <option value="ETH">ETH</option>
              <option value="BTC">BTC</option>
              <option value="SOL">SOL</option>
              <option value="USD">USD</option>
              <option value="KES">KES</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-gray-800 text-gray-400">
                <th className="py-2.5 pr-3 font-medium">User</th>
                <th className="py-2.5 pr-3 font-medium">Direction</th>
                <th className="py-2.5 pr-3 font-medium">Amount</th>
                <th className="py-2.5 pr-3 font-medium">External Address</th>
                <th className="py-2.5 pr-3 font-medium">Tx Hash</th>
                <th className="py-2.5 pr-3 font-medium">Status</th>
                <th className="py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {(data?.transfers ?? []).map((t) => (
                <tr key={t.id} className="hover:bg-gray-800/40">
                  <td className="py-3 pr-3">
                    <p className="font-medium text-white">{t.user?.username ?? "User"}</p>
                    <p className="text-gray-400">{t.user?.email ?? ""}</p>
                  </td>
                  <td className="py-3 pr-3 text-gray-200">
                    {t.direction === "DEPOSIT_TO_ESCROW" ? "Receive Deposit" : "Disbursement"}
                    <span className="ml-1 text-gray-500">· {t.network}</span>
                  </td>
                  <td className="py-3 pr-3 font-mono tabular-nums text-white">
                    {t.amountFormatted} {t.currency}
                  </td>
                  <td className="py-3 pr-3 font-mono text-gray-400">
                    {truncateAddress(
                      t.direction === "DEPOSIT_TO_ESCROW" ? t.fromAddress : t.toAddress
                    )}
                  </td>
                  <td className="py-3 pr-3 font-mono text-gray-400">
                    {t.txHash ? truncateAddress(t.txHash) : "—"}
                  </td>
                  <td className={`py-3 pr-3 font-medium ${STATUS_COLORS[t.status] ?? "text-gray-300"}`}>
                    {t.status}
                  </td>
                  <td className="py-3 text-right space-x-2 whitespace-nowrap">
                    {t.status === "PENDING_RECEIPT" && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTransfer({ transfer: t, mode: "RECEIVE" });
                            setActionTxHash(t.txHash ?? "");
                            setActionNote("");
                          }}
                          className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                        >
                          Confirm Receipt
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTransfer({ transfer: t, mode: "REJECT" });
                            setActionTxHash("");
                            setActionNote("");
                          }}
                          className="px-2.5 py-1 rounded bg-red-600/80 hover:bg-red-600 text-white"
                        >
                          Reject
                        </button>
                      </>
                    )}
                    {t.status === "PENDING_DISBURSEMENT" && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTransfer({ transfer: t, mode: "DISBURSE" });
                            setActionTxHash("");
                            setActionNote("");
                          }}
                          className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white"
                        >
                          Disburse
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTransfer({ transfer: t, mode: "REJECT" });
                            setActionTxHash("");
                            setActionNote("");
                          }}
                          className="px-2.5 py-1 rounded bg-red-600/80 hover:bg-red-600 text-white"
                        >
                          Refund
                        </button>
                      </>
                    )}
                    {t.status !== "PENDING_RECEIPT" && t.status !== "PENDING_DISBURSEMENT" && (
                      <span className="text-gray-500">Settled</span>
                    )}
                  </td>
                </tr>
              ))}
              {(!data || data.transfers.length === 0) && (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-gray-500">
                    No escrow transfers match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Manual Escrow Settlement */}
      <section className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-white">Direct Escrow Credit / Disbursement</h2>
          <p className="text-xs text-gray-400 mt-0.5">
            Manually credit a user from escrow or disburse from a user balance with an audit trail.
          </p>
        </div>
        <form onSubmit={handleManualAdjustment} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            User ID
            <input
              type="text"
              value={manualUserId}
              onChange={(e) => setManualUserId(e.target.value)}
              placeholder="User ID"
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Operation
            <select
              aria-label="Manual operation"
              value={manualAction}
              onChange={(e) =>
                setManualAction(e.target.value as "CREDIT_FROM_ESCROW" | "DISBURSE_FROM_USER")
              }
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
            >
              <option value="CREDIT_FROM_ESCROW">Credit User from Escrow</option>
              <option value="DISBURSE_FROM_USER">Disburse / Debit User</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Currency
            <select
              aria-label="Manual currency"
              value={manualCurrency}
              onChange={(e) => setManualCurrency(e.target.value)}
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
            >
              <option value="USDC">USDC</option>
              <option value="ETH">ETH</option>
              <option value="BTC">BTC</option>
              <option value="SOL">SOL</option>
              <option value="USD">USD</option>
              <option value="KES">KES</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Amount
            <input
              type="text"
              value={manualAmount}
              onChange={(e) => setManualAmount(e.target.value)}
              placeholder="0.00"
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono tabular-nums"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Tx Hash / Note
            <input
              type="text"
              value={manualTxHash}
              onChange={(e) => setManualTxHash(e.target.value)}
              placeholder="Optional tx hash"
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <button
            type="submit"
            disabled={submittingManual}
            className="h-10 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 text-sm font-medium text-white disabled:opacity-50"
          >
            {submittingManual ? "Executing..." : "Execute"}
          </button>
        </form>
      </section>

      {/* Action Modal */}
      {activeTransfer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Process Escrow Transfer"
        >
          <div className="w-full max-w-md rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
            <h3 className="text-lg font-semibold text-white">
              {activeTransfer.mode === "RECEIVE"
                ? "Confirm Deposit Receipt"
                : activeTransfer.mode === "DISBURSE"
                  ? "Disburse Funds from Escrow"
                  : "Reject Escrow Transfer"}
            </h3>
            <div className="text-xs text-gray-300 space-y-1 rounded border border-gray-800 bg-gray-950 p-3">
              <p>
                User: <span className="text-white font-medium">{activeTransfer.transfer.user.username}</span>
              </p>
              <p>
                Amount:{" "}
                <span className="font-mono tabular-nums text-white">
                  {activeTransfer.transfer.amountFormatted} {activeTransfer.transfer.currency}
                </span>{" "}
                ({activeTransfer.transfer.network})
              </p>
              <p className="font-mono break-all text-gray-400">
                {activeTransfer.transfer.direction === "DEPOSIT_TO_ESCROW" ? "From: " : "To: "}
                {activeTransfer.transfer.direction === "DEPOSIT_TO_ESCROW"
                  ? activeTransfer.transfer.fromAddress
                  : activeTransfer.transfer.toAddress}
              </p>
            </div>

            {activeTransfer.mode === "DISBURSE" &&
              activeTransfer.transfer.network === "EVM" &&
              activeTransfer.transfer.currency === "ETH" &&
              hasInjectedEvmWallet() && (
                <button
                  type="button"
                  onClick={() => void handleSendDisbursementOnChain()}
                  disabled={sendingWalletTx}
                  className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2 text-xs font-medium text-white disabled:opacity-50"
                >
                  {sendingWalletTx
                    ? "Broadcasting via Wallet..."
                    : "Send ETH Payout via Connected Wallet"}
                </button>
              )}

            <form onSubmit={handleConfirmTransferAction} className="space-y-3">
              {activeTransfer.mode !== "REJECT" && (
                <label className="flex flex-col gap-1 text-xs text-gray-400">
                  {activeTransfer.mode === "DISBURSE"
                    ? "Outbound Payout Tx Hash (required)"
                    : "Verified Tx Hash"}
                  <input
                    type="text"
                    value={actionTxHash}
                    onChange={(e) => setActionTxHash(e.target.value)}
                    placeholder="Transaction hash"
                    className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
                    required={activeTransfer.mode === "DISBURSE"}
                  />
                </label>
              )}

              <label className="flex flex-col gap-1 text-xs text-gray-400">
                Operator Note (optional)
                <input
                  type="text"
                  value={actionNote}
                  onChange={(e) => setActionNote(e.target.value)}
                  placeholder="Settlement reference or reason"
                  className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTransfer(null)}
                  className="px-4 py-2 text-xs rounded-lg border border-gray-700 text-gray-300 hover:bg-gray-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAction}
                  className={`px-4 py-2 text-xs font-medium rounded-lg text-white disabled:opacity-50 ${
                    activeTransfer.mode === "REJECT"
                      ? "bg-red-600 hover:bg-red-500"
                      : "bg-blue-600 hover:bg-blue-500"
                  }`}
                >
                  {submittingAction ? "Processing..." : "Confirm"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
