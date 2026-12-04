// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DoaDashboard, DoaFilters } from "../../types/doa";
import { DoaReportSection } from "./DoaReportSection";

const baseFilters: DoaFilters = {
  dateFrom: "2026-10-01",
  dateTo: "2026-10-31",
  customer: "",
  model: "",
  customers: [],
  models: [],
  timeGranularity: "day",
};

function makeDashboard(overrides: Partial<DoaDashboard> = {}): DoaDashboard {
  return {
    filters: baseFilters,
    summary: {
      shippedCount: 1000,
      repairCount: 25,
      repairRate: 2.5,
      replacementCount: 15,
      replacementRate: 1.5,
      replacementRecordCount: 12,
      matchedRepairRecords: 20,
      excludedRepairRecords: 0,
      unmatchedRepairRecords: 0,
      missingQuantityRecords: 0,
      invalidDeclarationDateRecords: 0,
      invalidDeclarationDateQuantity: 0,
      latestDataAt: null,
    },
    trend: [
      {
        period: "2026-10-01",
        key: "2026-10-01",
        shippedCount: 400,
        repairCount: 8,
        repairRate: 2.0,
        replacementCount: 4,
        replacementRate: 1.0,
        repairServerCount: 6,
      },
      {
        period: "2026-10-02",
        key: "2026-10-02",
        shippedCount: 600,
        repairCount: 17,
        repairRate: 2.83,
        replacementCount: 11,
        replacementRate: 1.83,
        repairServerCount: 12,
      },
    ],
    byCustomer: [
      {
        key: "客户 A",
        shippedCount: 100,
        repairCount: 10,
        repairRate: 10,
        replacementCount: 1,
        replacementRate: 1,
      },
      {
        key: "客户 B",
        shippedCount: 500,
        repairCount: 20,
        repairRate: 4,
        replacementCount: 15,
        replacementRate: 3,
      },
    ],
    byModel: [
      {
        key: "Model-X1",
        shippedCount: 200,
        repairCount: 6,
        repairRate: 3,
        replacementCount: 4,
        replacementRate: 2,
      },
    ],
    removedPartTypes: [
      { key: "内存", count: 50 },
      { key: "硬盘", count: 30 },
      { key: "电源", count: 10 },
      { key: "风扇", count: 10 },
    ],
    removedPartNumbers: [
      { key: "PN-MEM-001", count: 40 },
      { key: "PN-SSD-002", count: 25 },
      { key: "PN-PSU-003", count: 15 },
    ],
    unmatchedOrders: [],
    ...overrides,
  };
}

describe("DoaReportSection", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("toggles trend series and shows peak summary strip", () => {
    render(
      <MemoryRouter>
        <DoaReportSection
          data={makeDashboard()}
          filters={baseFilters}
          loading={false}
          onQuickFilter={vi.fn()}
        />
      </MemoryRouter>,
    );

    const trendCard = screen
      .getByRole("heading", { name: "报修与换件趋势" })
      .closest<HTMLElement>("div.border")!;
    expect(within(trendCard).getByText("2.83%")).toBeTruthy();
    expect(within(trendCard).getByText("1.83%")).toBeTruthy();
    expect(within(trendCard).getByText("2.50%")).toBeTruthy();

    const shippedToggle = within(trendCard).getByRole("button", { name: "出货量" });
    expect(shippedToggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(shippedToggle);
    expect(shippedToggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("supports sorting ranking by count and rate and triggers quick filter", () => {
    const onQuickFilter = vi.fn();
    render(
      <MemoryRouter>
        <DoaReportSection
          data={makeDashboard()}
          filters={baseFilters}
          loading={false}
          onQuickFilter={onQuickFilter}
        />
      </MemoryRouter>,
    );

    const rankingCard = screen
      .getByRole("heading", { name: "维度排行" })
      .closest<HTMLElement>("div.border")!;

    // Default sort is repairRate: 客户 A (10%) before 客户 B (4%)
    expect(
      within(rankingCard)
        .getByText("客户 A")
        .compareDocumentPosition(within(rankingCard).getByText("客户 B")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Sort by repairCount: 客户 B (20) before 客户 A (10)
    fireEvent.click(within(rankingCard).getByRole("button", { name: "报修数" }));
    expect(
      within(rankingCard)
        .getByText("客户 B")
        .compareDocumentPosition(within(rankingCard).getByText("客户 A")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Expand and apply quick filter
    fireEvent.click(within(rankingCard).getByRole("button", { name: "客户 B 查看详情" }));
    fireEvent.click(within(rankingCard).getByRole("button", { name: "仅看此客户" }));
    expect(onQuickFilter).toHaveBeenCalledWith("customer", "客户 B");
  });

  it("renders removed part types with share, cumulative percentage, and Top 3 badge", () => {
    render(
      <MemoryRouter>
        <DoaReportSection
          data={makeDashboard()}
          filters={baseFilters}
          loading={false}
          onQuickFilter={vi.fn()}
        />
      </MemoryRouter>,
    );

    const typeCard = screen
      .getByRole("heading", { name: "换下部件类型分布" })
      .closest<HTMLElement>("article")!;
    expect(within(typeCard).getByText("Top 3 占 90.0%")).toBeTruthy();
    expect(within(typeCard).getByText("100 条 · 4 类")).toBeTruthy();
    expect(within(typeCard).getByText("50.0%")).toBeTruthy();
    expect(within(typeCard).getByText("80%")).toBeTruthy();
  });

  it("filters and copies removed part numbers", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MemoryRouter>
        <DoaReportSection
          data={makeDashboard()}
          filters={baseFilters}
          loading={false}
          onQuickFilter={vi.fn()}
        />
      </MemoryRouter>,
    );

    const pnCard = screen
      .getByRole("heading", { name: "换下部件 PN 排名" })
      .closest<HTMLElement>("article")!;
    expect(within(pnCard).getByText("Top 1 占 50.0%")).toBeTruthy();

    const searchInput = within(pnCard).getByRole("searchbox", { name: "搜索换下部件 PN" });
    fireEvent.change(searchInput, { target: { value: "SSD" } });
    expect(within(pnCard).getByText("PN-SSD-002")).toBeTruthy();
    expect(within(pnCard).queryByText("PN-MEM-001")).toBeNull();
    expect(within(pnCard).getByText("命中 1 / 3 项")).toBeTruthy();

    fireEvent.click(within(pnCard).getByRole("button", { name: "复制 PN PN-SSD-002" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("PN-SSD-002"));
    expect(within(pnCard).getByText("已复制")).toBeTruthy();
  });
});
