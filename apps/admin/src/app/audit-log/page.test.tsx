import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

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

vi.mock("../../components/AuditDashboard", () => ({
  default: ({ refreshTrigger }: { refreshTrigger?: number }) => (
    <div data-testid="audit-dashboard" data-refresh={refreshTrigger ?? 0} />
  ),
}));

import AdminAuditLogPage from "./page";
import {
  escapeCsvCell,
  auditLogsToCsv,
  formatAuditDetailsPretty,
  matchesAuditSearch,
} from "../../lib/auditExport";

const SAMPLE_ADMINS = [
  { id: "admin-1", username: "alice_admin", role: "ADMIN" },
  { id: "admin-2", username: "bob_admin", role: "ADMIN" },
  { id: "user-1", username: "regular_player", role: "USER" },
];

const SAMPLE_LOGS = [
  {
    id: "log-1",
    adminId: "admin-1",
    action: "user.update",
    targetType: "user",
    targetId: "user-12345678",
    details: JSON.stringify({ active: false }),
    ip: "127.0.0.1",
    createdAt: "2026-11-20T10:00:00.000Z",
    admin: { username: "alice_admin" },
  },
  {
    id: "log-2",
    adminId: "admin-2",
    action: "settings.update",
    targetType: "settings",
    targetId: "singleton",
    details: JSON.stringify({ siteName: "EyeOnChess" }),
    ip: "10.0.0.2",
    createdAt: "2026-11-21T12:30:00.000Z",
    admin: { username: "bob_admin" },
  },
];

describe("AdminAuditLogPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminRequest.mockImplementation(async (_method: string, path: string) => {
      if (path.startsWith("/api/v1/admin/users")) {
        return { users: SAMPLE_ADMINS };
      }
      if (path === "/api/v1/admin/audit-log/bulk-delete") {
        return { deletedCount: 2 };
      }
      if (path.includes("adminId=admin-2")) {
        return {
          logs: [SAMPLE_LOGS[1]],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        };
      }
      if (path.includes("search=EyeOnChess")) {
        return {
          logs: [SAMPLE_LOGS[1]],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        };
      }
      return {
        logs: SAMPLE_LOGS,
        pagination: { page: 1, limit: 50, total: 2, totalPages: 1 },
      };
    });
  });

  it("populates the admin filter dropdown and queries filtered logs", async () => {
    render(<AdminAuditLogPage />);

    const adminSelect = screen.getByLabelText("Filter by admin");
    await waitFor(() => {
      expect(screen.getByRole("option", { name: "alice_admin" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "bob_admin" })).toBeInTheDocument();
    });

    expect(screen.queryByRole("option", { name: "regular_player" })).not.toBeInTheDocument();
    expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);

    fireEvent.change(adminSelect, { target: { value: "admin-2" } });

    await waitFor(() => {
      expect(mockAdminRequest).toHaveBeenCalledWith(
        "get",
        expect.stringContaining("adminId=admin-2")
      );
    });

    await waitFor(() => {
      expect(screen.queryByText("user.update")).not.toBeInTheDocument();
      expect(screen.getAllByText("settings.update").length).toBeGreaterThan(0);
    });
  });

  it("filters logs by target ID or details search and queries the backend API", async () => {
    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
      expect(screen.getAllByText("settings.update").length).toBeGreaterThan(0);
    });

    const searchInput = screen.getByLabelText("Search target ID or details");
    fireEvent.change(searchInput, { target: { value: "EyeOnChess" } });

    // Client-side fallback updates immediately
    expect(screen.queryByText("user.update")).not.toBeInTheDocument();
    expect(screen.getAllByText("settings.update").length).toBeGreaterThan(0);

    // Debounced backend API search fires
    await waitFor(() => {
      expect(mockAdminRequest).toHaveBeenCalledWith(
        "get",
        expect.stringContaining("search=EyeOnChess")
      );
    });

    // Clear resets filters and restores all logs
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
    });
  });

  it("highlights the clicked row, opens the detail flyout with formatted JSON, and copies IDs", async () => {
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextSpy },
      writable: true,
      configurable: true,
    });

    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
    });

    const row = screen.getByText("alice_admin", { selector: "td" }).closest("tr");
    expect(row).not.toBeNull();
    fireEvent.click(row!);

    expect(row).toHaveAttribute("aria-selected", "true");

    const dialog = screen.getByRole("dialog", { name: "Audit Event Details" });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText("log-1")).toBeInTheDocument();
    expect(within(dialog).getByText("user-12345678")).toBeInTheDocument();
    expect(within(dialog).getByText("127.0.0.1")).toBeInTheDocument();
    expect(within(dialog).getByText(/"active": false/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Copy ID" }));
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith("log-1");
      expect(mockToast.show).toHaveBeenCalledWith("Event ID copied to clipboard");
    });

    // Close via Escape key
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Audit Event Details" })).not.toBeInTheDocument();
    expect(row).toHaveAttribute("aria-selected", "false");
  });

  it("exports the selected event metadata as a .json file from the flyout", async () => {
    let capturedBlob: Blob | null = null;
    const createObjectURLSpy = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "blob:audit-json";
    });
    const revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLSpy,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLSpy,
      writable: true,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
    });

    const row = screen.getByText("alice_admin", { selector: "td" }).closest("tr");
    fireEvent.click(row!);

    const dialog = screen.getByRole("dialog", { name: "Audit Event Details" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Export as JSON" }));

    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:audit-json");
    expect(mockToast.show).toHaveBeenCalledWith("Audit event exported as JSON");
    expect(capturedBlob).not.toBeNull();

    const jsonText = await capturedBlob!.text();
    expect(JSON.parse(jsonText)).toEqual(SAMPLE_LOGS[0]);

    clickSpy.mockRestore();
  });

  it("filters logs using Date Range inputs and validates start/end order", async () => {
    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
      expect(screen.getAllByText("settings.update").length).toBeGreaterThan(0);
    });

    const startInput = screen.getByLabelText("Start date");
    const endInput = screen.getByLabelText("End date");

    fireEvent.change(startInput, { target: { value: "2026-11-21" } });
    fireEvent.change(endInput, { target: { value: "2026-11-22" } });

    await waitFor(() => {
      const lastCallPath = mockAdminRequest.mock.calls.at(-1)?.[1] as string;
      expect(lastCallPath).toContain("/api/v1/admin/audit-log?");
      expect(lastCallPath).toContain("from=");
      expect(lastCallPath).toContain("to=");
    });

    // Client fallback excludes log-1 (Nov 20)
    expect(screen.queryByText("user.update")).not.toBeInTheDocument();
    expect(screen.getAllByText("settings.update").length).toBeGreaterThan(0);

    // Inverted range displays validation error
    fireEvent.change(startInput, { target: { value: "2026-11-25" } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Start date must be on or before end date."
    );
  });

  it("renders AuditDashboard above filters and deletes selected rows after confirmation", async () => {
    render(<AdminAuditLogPage />);

    expect(screen.getByTestId("audit-dashboard")).toBeInTheDocument();
    const bulkDeleteBtn = screen.getByRole("button", { name: "Bulk Delete" });
    expect(bulkDeleteBtn).toBeDisabled();

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
    });

    // Clicking a row checkbox selects it without opening the detail flyout
    const firstCheckbox = screen.getByLabelText("Select audit log log-1");
    fireEvent.click(firstCheckbox);
    expect(screen.queryByRole("dialog", { name: "Audit Event Details" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bulk Delete (1)" })).toBeEnabled();

    // Select all visible logs via header checkbox
    const selectAllCheckbox = screen.getByLabelText("Select all visible logs");
    fireEvent.click(selectAllCheckbox);
    const activeBulkDeleteBtn = screen.getByRole("button", { name: "Bulk Delete (2)" });
    fireEvent.click(activeBulkDeleteBtn);

    // Confirmation modal appears before executing delete
    expect(screen.getByText("Delete Audit Logs")).toBeInTheDocument();
    expect(
      screen.getByText("Delete 2 selected audit log entries? This action cannot be undone.")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete Selected" }));

    await waitFor(() => {
      expect(mockAdminRequest).toHaveBeenCalledWith(
        "post",
        "/api/v1/admin/audit-log/bulk-delete",
        { ids: ["log-1", "log-2"] }
      );
    });

    expect(mockToast.show).toHaveBeenCalledWith("Deleted 2 audit entries");
    expect(screen.getByTestId("audit-dashboard")).toHaveAttribute("data-refresh", "1");
  });

  it("exports displayed audit logs as a CSV file", async () => {
    let capturedBlob: Blob | null = null;
    const createObjectURLSpy = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return "blob:audit-csv";
    });
    const revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLSpy,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLSpy,
      writable: true,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getAllByText("user.update").length).toBeGreaterThan(0);
    });

    const exportBtn = screen.getByRole("button", { name: "Export CSV" });
    expect(exportBtn).toBeEnabled();
    fireEvent.click(exportBtn);

    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:audit-csv");
    expect(mockToast.show).toHaveBeenCalledWith("Exported 2 audit entries to CSV");
    expect(capturedBlob).not.toBeNull();

    const csvText = await capturedBlob!.text();
    const lines = csvText.split("\r\n");
    expect(lines[0]).toBe("ID,Time,Admin,Action,Target Type,Target ID,Details,IP");
    expect(lines[1]).toBe(
      "log-1,2026-11-20T10:00:00.000Z,alice_admin,user.update,user,user-12345678,active: false,127.0.0.1"
    );
    expect(lines[2]).toBe(
      "log-2,2026-11-21T12:30:00.000Z,bob_admin,settings.update,settings,singleton,siteName: EyeOnChess,10.0.0.2"
    );

    clickSpy.mockRestore();
  });

  it("disables Export CSV when no audit logs are displayed", async () => {
    mockAdminRequest.mockImplementation(async (_method: string, path: string) => {
      if (path.startsWith("/api/v1/admin/users")) {
        return { users: SAMPLE_ADMINS };
      }
      return {
        logs: [],
        pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
      };
    });

    render(<AdminAuditLogPage />);

    await waitFor(() => {
      expect(screen.getByText("No audit entries found.")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();
  });
});

describe("auditExport helpers", () => {
  it("neutralizes spreadsheet formula prefixes and quotes special characters", () => {
    expect(escapeCsvCell("=IMPORTXML(...)")).toBe("'=IMPORTXML(...)");
    expect(escapeCsvCell('hello, "world"')).toBe('"hello, ""world"""');
  });

  it("serializes audit log entries into RFC 4180 CSV", () => {
    const csv = auditLogsToCsv([SAMPLE_LOGS[0]]);
    expect(csv).toBe(
      [
        "ID,Time,Admin,Action,Target Type,Target ID,Details,IP",
        "log-1,2026-11-20T10:00:00.000Z,alice_admin,user.update,user,user-12345678,active: false,127.0.0.1",
      ].join("\r\n")
    );
  });

  it("pretty-prints JSON details and matches search queries", () => {
    expect(formatAuditDetailsPretty('{"active":false}')).toEqual({
      text: '{\n  "active": false\n}',
      isJson: true,
    });
    expect(matchesAuditSearch(SAMPLE_LOGS[0], "123456")).toBe(true);
    expect(matchesAuditSearch(SAMPLE_LOGS[0], "eyeonchess")).toBe(false);
  });
});
