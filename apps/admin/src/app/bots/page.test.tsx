import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockToast = { show: vi.fn(), clear: vi.fn() };
const mockAdminRequest = vi.fn();

vi.mock("@eyeonchess/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@eyeonchess/ui")>();
  return {
    ...actual,
    useToast: () => mockToast,
  };
});

vi.mock("../../lib/adminApi", () => ({
  adminRequest: (...args: unknown[]) => mockAdminRequest(...args),
}));

import AdminBotsPage from "./page";

const SAMPLE_BOTS = [
  {
    id: "bot-1",
    botId: "alpha_bot",
    name: "AlphaBot",
    elo: 1200,
    description: "Balanced club player",
    avatar: "🤖",
    tier: "custom",
    category: "intermediate",
    enabled: true,
    sortOrder: 1,
    randomMoveChance: 0.1,
    blunderChance: 0.05,
    captureGreed: 0.4,
    aggressionBias: 0.1,
    maxDepth: 3,
    queenEarly: false,
    pawnPusher: false,
    messages: null,
    preferredOpenings: null,
  },
];

describe("AdminBotsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminRequest.mockImplementation(async (method: string) => {
      if (method === "get") {
        return {
          bots: SAMPLE_BOTS,
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        };
      }
      return {};
    });
  });

  it("renders the bot management list after loading", async () => {
    render(<AdminBotsPage />);

    expect(screen.getByText("Bot Management")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText("AlphaBot").length).toBeGreaterThan(0);
    });
    expect(mockAdminRequest).toHaveBeenCalledWith("get", "/api/v1/admin/bots?page=1&limit=20");
  });

  it("creates a new bot via the Create Bot modal", async () => {
    const user = userEvent.setup();
    render(<AdminBotsPage />);

    await waitFor(() => {
      expect(screen.getAllByText("AlphaBot").length).toBeGreaterThan(0);
    });

    await user.click(screen.getByRole("button", { name: "+ Create Bot" }));
    expect(screen.getByRole("heading", { name: "Create Bot" })).toBeInTheDocument();

    const botIdInput = screen.getByPlaceholderText("my_bot");
    const nameInput = screen.getByText("Name").parentElement!.querySelector("input")!;
    const avatarInput = screen.getByText("Avatar (emoji)").parentElement!.querySelector("input")!;
    const descInput = screen.getByText("Description").parentElement!.querySelector("input")!;

    await user.type(botIdInput, "knight_bot");
    await user.type(nameInput, "Knight Bot");
    await user.type(avatarInput, "🐴");
    await user.type(descInput, "Tactical knight specialist");

    await user.click(screen.getByRole("button", { name: "Create Bot" }));

    await waitFor(() => {
      expect(mockAdminRequest).toHaveBeenCalledWith(
        "post",
        "/api/v1/admin/bots",
        expect.objectContaining({
          botId: "knight_bot",
          name: "Knight Bot",
          avatar: "🐴",
          description: "Tactical knight specialist",
        })
      );
    });

    expect(mockToast.show).toHaveBeenCalledWith("Bot created");
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Create Bot" })).not.toBeInTheDocument();
    });
  });

  it("shows an error toast when bot creation fails", async () => {
    const user = userEvent.setup();
    mockAdminRequest.mockImplementation(async (method: string) => {
      if (method === "get") {
        return {
          bots: SAMPLE_BOTS,
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        };
      }
      if (method === "post") {
        throw { response: { data: { error: "Bot ID already exists" } } };
      }
      return {};
    });

    render(<AdminBotsPage />);
    await waitFor(() => {
      expect(screen.getAllByText("AlphaBot").length).toBeGreaterThan(0);
    });

    await user.click(screen.getByRole("button", { name: "+ Create Bot" }));
    await user.type(screen.getByPlaceholderText("my_bot"), "alpha_bot");
    await user.click(screen.getByRole("button", { name: "Create Bot" }));

    await waitFor(() => {
      expect(mockToast.show).toHaveBeenCalledWith("Bot ID already exists", "error");
    });
    expect(screen.getByRole("heading", { name: "Create Bot" })).toBeInTheDocument();
  });

  it("cancels and confirms bot deletion via the confirmation modal", async () => {
    const user = userEvent.setup();
    render(<AdminBotsPage />);

    await waitFor(() => {
      expect(screen.getAllByText("AlphaBot").length).toBeGreaterThan(0);
    });

    // Click Delete on the first rendered view to open confirmation modal
    await user.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    expect(screen.getByRole("heading", { name: "Delete AlphaBot?" })).toBeInTheDocument();

    // Cancel should close modal without calling delete
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: "Delete AlphaBot?" })).not.toBeInTheDocument();
    expect(mockAdminRequest).not.toHaveBeenCalledWith("delete", expect.anything());

    // Open confirmation modal again and confirm deletion
    await user.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    const modalHeading = screen.getByRole("heading", { name: "Delete AlphaBot?" });
    const modal = modalHeading.closest("div")!;
    await user.click(within(modal).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockAdminRequest).toHaveBeenCalledWith("delete", "/api/v1/admin/bots/bot-1");
    });
    expect(mockToast.show).toHaveBeenCalledWith("Bot deleted");
    // Initial load + reload after delete
    expect(
      mockAdminRequest.mock.calls.filter(([method]) => method === "get").length
    ).toBeGreaterThanOrEqual(2);
  });

  it("shows an error toast when bot deletion fails", async () => {
    const user = userEvent.setup();
    mockAdminRequest.mockImplementation(async (method: string) => {
      if (method === "get") {
        return {
          bots: SAMPLE_BOTS,
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        };
      }
      if (method === "delete") {
        throw { response: { data: { error: "Cannot delete bot" } } };
      }
      return {};
    });

    render(<AdminBotsPage />);
    await waitFor(() => {
      expect(screen.getAllByText("AlphaBot").length).toBeGreaterThan(0);
    });

    await user.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    const modal = screen.getByRole("heading", { name: "Delete AlphaBot?" }).closest("div")!;
    await user.click(within(modal).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockToast.show).toHaveBeenCalledWith("Cannot delete bot", "error");
    });
  });
});
