"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Skeleton } from "@eyeonchess/ui";
import { useAuthStore } from "../../stores/auth";
import { adminWebRequest } from "../../lib/adminWebApi";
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
}

interface CurrencySummaryItem {
  currency: string;
  name: string;
  availableFormatted: string;
  heldFormatted: string;
  pendingReceiptCount: number;
  pendingReceiptFormatted: string;
  totalReceivedFormatted: string;
  totalDisbursedFormatted: string;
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
}

function truncateAddress(addr: string) {
  if (!addr) return "—";
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

export default function WebEscrowConsolePage() {
  const router = useRouter();
  const { user, isLoading, fetchMe } = useAuthStore();
  const [data, setData] = useState<EscrowResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("");
  const [evmAddress, setEvmAddress] = useState("");
  const [solanaAddress, setSolanaAddress] = useState("");
  const [bitcoinAddress, setBitcoinAddress] = useState("");
  const [exchangeFeeBps, setExchangeFeeBps] = useState(10);
  const [savingConfig, setSavingConfig] = useState(false);

  const [activeTransfer, setActiveTransfer] = useState<{
    transfer: EscrowTransferRow;
    mode: "RECEIVE" | "DISBURSE" | "REJECT";
  } | null>(null);
  const [actionTxHash, setActionTxHash] = useState("");
  const [actionNote, setActionNote] = useState("");
  const [submittingAction, setSubmittingAction] = useState(false);
  const [sendingWalletTx, setSendingWalletTx] = useState(false);

  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  useEffect(() => {
    if (!isLoading && !user) router.push("/login");
  }, [isLoading, user, router]);

  const loadEscrow = useCallback(async () => {
    if (!user || user.role !== "ADMIN") return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      const query = params.toString();
      const res = await adminWebRequest<EscrowResponse>(
        "get",
        `/api/v1/admin/escrow${query ? `?${query}` : ""}`
      );
      setData(res);
      setEvmAddress(res.config.evmAddress);
      setSolanaAddress(res.config.solanaAddress);
      setBitcoinAddress(res.config.bitcoinAddress);
      setExchangeFeeBps(res.config.exchangeFeeBps);
      setError("");
    } catch {
      setError("Could not load escrow treasury console.");
    } finally {
      setLoading(false);
    }
  }, [user, statusFilter]);

  useEffect(() => {
    if (user?.role === "ADMIN") void loadEscrow();
    else if (!isLoading && user) setLoading(false);
  }, [user, isLoading, loadEscrow]);

  async function handleSaveConfig(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingConfig(true);
    setError("");
    setMessage("");
    try {
      await adminWebRequest("patch", "/api/v1/admin/escrow/config", {
        evmAddress: evmAddress.trim(),
        solanaAddress: solanaAddress.trim(),
        bitcoinAddress: bitcoinAddress.trim(),
        exchangeFeeBps: Number(exchangeFeeBps),
      });
      setMessage("Escrow receiving configuration updated.");
      await loadEscrow();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(msg || "Failed to update escrow configuration.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleConnectOperatorWallet() {
    setError("");
    try {
      const { address } = await connectInjectedEvmWallet();
      setEvmAddress(address);
      setMessage(`Connected operator EVM address ${truncateAddress(address)}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not connect wallet.");
    }
  }

  async function handleSendDisbursementOnChain() {
    if (!activeTransfer) return;
    setSendingWalletTx(true);
    setError("");
    try {
      const { address } = await connectInjectedEvmWallet();
      const txHash = await sendNativeEvmTransfer(
        address,
        activeTransfer.transfer.toAddress,
        activeTransfer.transfer.amountFormatted
      );
      setActionTxHash(txHash);
      setMessage("Outbound payout broadcast via connected wallet.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send transaction.");
    } finally {
      setSendingWalletTx(false);
    }
  }

  async function handleConfirmTransferAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeTransfer) return;
    setSubmittingAction(true);
    setError("");
    setMessage("");

    const endpoint =
      activeTransfer.mode === "RECEIVE"
        ? `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/receive`
        : activeTransfer.mode === "DISBURSE"
          ? `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/disburse`
          : `/api/v1/admin/escrow/transfers/${activeTransfer.transfer.id}/reject`;

    try {
      await adminWebRequest("post", endpoint, {
        ...(actionTxHash.trim() ? { txHash: actionTxHash.trim() } : {}),
        ...(actionNote.trim() ? { adminNote: actionNote.trim() } : {}),
      });
      setActiveTransfer(null);
      setActionTxHash("");
      setActionNote("");
      setMessage("Escrow transfer updated.");
      await loadEscrow();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(msg || "Action failed.");
    } finally {
      setSubmittingAction(false);
    }
  }

  if (isLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-gray-400">Loading...</p>
      </main>
    );
  }

  if (user.role !== "ADMIN") {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-4 p-4 text-center">
        <h1 className="text-xl font-bold">Operator Access Required</h1>
        <p className="text-sm text-gray-400">
          Only escrow administrators can manage receiving accounts and disburse funds.
        </p>
        <Link href="/wallet" className="text-sm text-blue-400 hover:underline">
          Return to Wallet
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 p-4 pt-8 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-800 pb-4">
        <div>
          <p className="text-xs text-gray-400">Escrow Operator</p>
          <h1 className="text-2xl font-bold tracking-tight">Escrow Account Management</h1>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/wallet" className="text-gray-300 hover:text-white whitespace-nowrap shrink-0">
            Wallet
          </Link>
          <Link href="/exchange" className="text-gray-300 hover:text-white whitespace-nowrap shrink-0">
            Market Exchange
          </Link>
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

      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
            <p className="text-xs text-gray-400">Est. Escrow Custody</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-white">
              ${(data?.overview.totalUsdHeld ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
            <p className="text-xs text-gray-400">Pending Receipts</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-amber-300">
              {data?.overview.pendingReceipts ?? 0}
            </p>
          </div>
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
            <p className="text-xs text-gray-400">Pending Disbursements</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-blue-400">
              {data?.overview.pendingDisbursements ?? 0}
            </p>
          </div>
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
            <p className="text-xs text-gray-400">Total Transfers</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-emerald-400">
              {data?.overview.totalTransfers ?? 0}
            </p>
          </div>
        </div>
      )}

      <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Escrow Receiving Addresses</h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Set the addresses where users deposit funds into escrow.
            </p>
          </div>
          {hasInjectedEvmWallet() && (
            <button
              type="button"
              onClick={() => void handleConnectOperatorWallet()}
              className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
            >
              Use Connected EVM Wallet
            </button>
          )}
        </div>

        <form onSubmit={handleSaveConfig} className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            EVM Escrow Address
            <input
              type="text"
              value={evmAddress}
              onChange={(e) => setEvmAddress(e.target.value)}
              placeholder="0x..."
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Solana Escrow Address
            <input
              type="text"
              value={solanaAddress}
              onChange={(e) => setSolanaAddress(e.target.value)}
              placeholder="Solana address"
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Bitcoin Escrow Address
            <input
              type="text"
              value={bitcoinAddress}
              onChange={(e) => setBitcoinAddress(e.target.value)}
              placeholder="bc1..."
              className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Exchange Fee (bps)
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
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {savingConfig ? "Saving..." : "Save Configuration"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Escrow Receiving & Disbursing Queue</h2>
          <select
            aria-label="Filter escrow queue"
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
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-gray-800 text-gray-400">
                <th className="py-2 pr-3 font-medium">User</th>
                <th className="py-2 pr-3 font-medium">Direction</th>
                <th className="py-2 pr-3 font-medium">Amount</th>
                <th className="py-2 pr-3 font-medium">Counterparty</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {(data?.transfers ?? []).map((t) => (
                <tr key={t.id}>
                  <td className="py-2.5 pr-3 text-white">{t.user?.username ?? "User"}</td>
                  <td className="py-2.5 pr-3 text-gray-300">
                    {t.direction === "DEPOSIT_TO_ESCROW" ? "Receive" : "Disburse"} · {t.network}
                  </td>
                  <td className="py-2.5 pr-3 font-mono tabular-nums text-white">
                    {t.amountFormatted} {t.currency}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-gray-400">
                    {truncateAddress(
                      t.direction === "DEPOSIT_TO_ESCROW" ? t.fromAddress : t.toAddress
                    )}
                  </td>
                  <td className="py-2.5 pr-3 text-gray-200">{t.status}</td>
                  <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                    {t.status === "PENDING_RECEIPT" && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTransfer({ transfer: t, mode: "RECEIVE" });
                            setActionTxHash(t.txHash ?? "");
                            setActionNote("");
                          }}
                          className="rounded bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500"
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
                          className="rounded bg-red-600 px-2.5 py-1 text-white hover:bg-red-500"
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
                          className="rounded bg-blue-600 px-2.5 py-1 text-white hover:bg-blue-500"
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
                          className="rounded bg-red-600 px-2.5 py-1 text-white hover:bg-red-500"
                        >
                          Refund
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {(!data || data.transfers.length === 0) && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-gray-500">
                    No escrow transfers found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {activeTransfer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-4">
            <h3 className="text-lg font-semibold">
              {activeTransfer.mode === "RECEIVE"
                ? "Confirm Deposit Receipt"
                : activeTransfer.mode === "DISBURSE"
                  ? "Disburse Funds from Escrow"
                  : "Reject Escrow Transfer"}
            </h3>
            {activeTransfer.mode === "DISBURSE" &&
              activeTransfer.transfer.network === "EVM" &&
              activeTransfer.transfer.currency === "ETH" &&
              hasInjectedEvmWallet() && (
                <button
                  type="button"
                  onClick={() => void handleSendDisbursementOnChain()}
                  disabled={sendingWalletTx}
                  className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {sendingWalletTx ? "Sending..." : "Send ETH Payout via Wallet"}
                </button>
              )}
            <form onSubmit={handleConfirmTransferAction} className="space-y-3">
              {activeTransfer.mode !== "REJECT" && (
                <label className="flex flex-col gap-1 text-xs text-gray-400">
                  Transaction Hash
                  <input
                    type="text"
                    value={actionTxHash}
                    onChange={(e) => setActionTxHash(e.target.value)}
                    className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white font-mono"
                    required={activeTransfer.mode === "DISBURSE"}
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 text-xs text-gray-400">
                Operator Note
                <input
                  type="text"
                  value={actionNote}
                  onChange={(e) => setActionNote(e.target.value)}
                  className="h-10 rounded-lg border border-gray-700 bg-gray-950 px-3 text-sm text-white"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTransfer(null)}
                  className="rounded-lg border border-gray-700 px-4 py-2 text-xs text-gray-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAction}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white"
                >
                  {submittingAction ? "Saving..." : "Confirm"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
