import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ExchangePage from "./page";
import api from "../../lib/api";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock("../../stores/auth", () => ({
  useAuthStore: () => ({
    user: { id: "u-1", username: "trader", email: "trader@example.com", role: "USER" },
    isLoading: false,
    fetchMe: vi.fn(),
  }),
}));

vi.mock("../../lib/api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ children }: { children: React.ReactNode }) => <div data-testid="price-chart">{children}</div>,
  Area: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

describe("ExchangePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (api.get as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === "/api/v1/exchange/markets") {
        return Promise.resolve({
          data: {
            rateSource: "reference",
            feeBps: 10,
            updatedAt: "2026-11-27T12:00:00Z",
            markets: [
              {
                pair: "BTC/USDC",
                base: "BTC",
                quote: "USDC",
                price: 94500,
                change24hPct: 2.34,
                high24h: 95200,
                low24h: 92100,
                volume24hBase: 142.8,
                history: [{ time: "11:00", price: 94500 }],
                bids: [{ price: 94400, size: 1.2 }],
                asks: [{ price: 94600, size: 0.9 }],
              },
            ],
          },
        });
      }
      return Promise.resolve({
        data: {
          orders: [
            {
              id: "ord-1",
              pair: "BTC/USDC",
              baseCurrency: "BTC",
              quoteCurrency: "USDC",
              side: "BUY",
              orderType: "LIMIT",
              baseAmountFormatted: "0.05",
              quoteAmountFormatted: "4000",
              executionPrice: 80000,
              feeFormatted: "0.00005",
              feeCurrency: "BTC",
              status: "OPEN",
              createdAt: "2026-11-27T12:00:00Z",
            },
          ],
          balances: [
            {
              currency: "USDC",
              symbol: "USDC",
              decimals: 6,
              balanceAtomic: "10000000000",
              balanceFormatted: "10000",
              heldAtomic: "0",
              heldFormatted: "0",
            },
            {
              currency: "BTC",
              symbol: "BTC",
              decimals: 8,
              balanceAtomic: "10000000",
              balanceFormatted: "0.1",
              heldAtomic: "0",
              heldFormatted: "0",
            },
          ],
        },
      });
    });
  });

  it("renders markets, chart, order ticket, and submits a BUY order", async () => {
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: {
        order: {
          id: "ord-2",
          pair: "BTC/USDC",
          baseCurrency: "BTC",
          quoteCurrency: "USDC",
          side: "BUY",
          orderType: "MARKET",
          baseAmountFormatted: "0.02",
          quoteAmountFormatted: "1890",
          executionPrice: 94500,
          feeFormatted: "0.00002",
          feeCurrency: "BTC",
          status: "FILLED",
          createdAt: "2026-11-27T12:01:00Z",
        },
      },
    });

    render(<ExchangePage />);

    await waitFor(() => expect(screen.getByText("Market Exchange")).toBeInTheDocument());
    expect(screen.getByTestId("price-chart")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Order amount"), { target: { value: "0.02" } });
    fireEvent.click(screen.getByRole("button", { name: "Place Buy BTC Order" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        "/api/v1/exchange/orders",
        {
          pair: "BTC/USDC",
          side: "BUY",
          orderType: "MARKET",
          amount: "0.02",
        },
        expect.objectContaining({ headers: expect.any(Object) })
      )
    );
  });
});
