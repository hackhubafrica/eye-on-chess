import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminEscrowPage from "./page";
import { adminRequest } from "../../lib/adminApi";

const mockShowToast = vi.fn();

vi.mock("@eyeonchess/ui", () => ({
  Skeleton: ({ className }: { className?: string }) => <div className={className} />,
  useToast: (selector: (s: { show: typeof mockShowToast }) => unknown) =>
    selector({ show: mockShowToast }),
}));

vi.mock("../../lib/adminApi", () => ({
  adminRequest: vi.fn(),
}));

describe("AdminEscrowPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (adminRequest as ReturnType<typeof vi.fn>).mockImplementation((method: string, url: string) => {
      if (method === "get" && url.startsWith("/api/v1/admin/escrow")) {
        return Promise.resolve({
          config: {
            evmAddress: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
            solanaAddress: "",
            bitcoinAddress: "",
            exchangeFeeBps: 10,
            updatedAt: null,
          },
          overview: {
            totalUsdHeld: 1250,
            pendingReceipts: 1,
            pendingDisbursements: 1,
            totalTransfers: 2,
          },
          currencySummary: [
            {
              currency: "USDC",
              name: "USD Coin",
              availableFormatted: "1000",
              heldFormatted: "250",
              pendingReceiptCount: 1,
              pendingReceiptFormatted: "500",
              pendingDisbursementCount: 1,
              pendingDisbursementFormatted: "250",
              totalReceivedFormatted: "1500",
              totalDisbursedFormatted: "250",
              usdEstimate: 1250,
            },
          ],
          transfers: [
            {
              id: "tr-1",
              direction: "DEPOSIT_TO_ESCROW",
              network: "EVM",
              currency: "USDC",
              amountFormatted: "500",
              fromAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
              toAddress: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
              txHash: `0x${"ab".repeat(32)}`,
              status: "PENDING_RECEIPT",
              adminNote: null,
              createdAt: "2026-11-27T12:00:00Z",
              user: { id: "u-1", username: "alice", email: "alice@example.com" },
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        });
      }
      return Promise.resolve({ ok: true });
    });
  });

  it("renders escrow metrics and confirms a pending deposit receipt", async () => {
    render(<AdminEscrowPage />);

    await waitFor(() =>
      expect(screen.getByText("Escrow Treasury & Disbursements")).toBeInTheDocument()
    );
    expect(screen.getByText("$1,250.00")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Confirm Receipt" }));
    await waitFor(() =>
      expect(screen.getByText("Confirm Deposit Receipt")).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() =>
      expect(adminRequest).toHaveBeenCalledWith(
        "post",
        "/api/v1/admin/escrow/transfers/tr-1/receive",
        expect.objectContaining({ txHash: `0x${"ab".repeat(32)}` })
      )
    );
  });
});
