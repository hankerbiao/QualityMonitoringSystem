// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DoaFilters, DoaTrendItem } from "../../types/doa";
import { DoaPeriodTable } from "./DoaPeriodTable";

const filters: DoaFilters = {
  dateFrom: "2026-10-01",
  dateTo: "2026-10-03",
  customer: "",
  model: "",
  customers: [],
  models: [],
  timeGranularity: "day",
};

const sampleTrend: DoaTrendItem[] = [
  {
    period: "2026-10-01",
    key: "2026-10-01",
    shippedCount: 100,
    repairCount: 0,
    repairRate: 0,
    replacementCount: 0,
    replacementRate: 0,
    repairServerCount: 0,
  },
  {
    period: "2026-10-02",
    key: "2026-10-02",
    shippedCount: 200,
    repairCount: 4,
    repairRate: 2.0,
    replacementCount: 2,
    replacementRate: 1.0,
    repairServerCount: 3,
  },
  {
    period: "2026-10-03",
    key: "2026-10-03",
    shippedCount: 50,
    repairCount: 3,
    repairRate: 6.0,
    replacementCount: 1,
    replacementRate: 2.0,
    repairServerCount: 2,
  },
];

describe("DoaPeriodTable", () => {
  afterEach(() => {
    cleanup();
  });

  it("filters zero-repair periods and updates totals row", () => {
    render(
      <MemoryRouter>
        <DoaPeriodTable
          trend={sampleTrend}
          filters={filters}
          loading={false}
          canExportAudit
          exporting={false}
          onExportAudit={vi.fn()}
        />
      </MemoryRouter>,
    );

    const table = screen.getByRole("table");
    expect(within(table).getByText("2026-10-01")).toBeTruthy();
    expect(within(table).getByText("合计")).toBeTruthy();
    // Total shipped = 350, total repairCount = 7 => 2.00%
    expect(within(table).getByText("350")).toBeTruthy();

    const toggle = screen.getByRole("button", { name: /仅看有报修/ });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(within(table).queryByText("2026-10-01")).toBeNull();
    expect(within(table).getByText("2026-10-02")).toBeTruthy();
    expect(within(table).getByText("2026-10-03")).toBeTruthy();
    expect(within(table).getByText("筛选合计")).toBeTruthy();
    // Filtered shipped = 250
    expect(within(table).getByText("250")).toBeTruthy();
  });

  it("sorts periods by rate and toggles direction", () => {
    render(
      <MemoryRouter>
        <DoaPeriodTable
          trend={sampleTrend}
          filters={filters}
          loading={false}
          exporting={false}
          onExportAudit={vi.fn()}
        />
      </MemoryRouter>,
    );

    const table = screen.getByRole("table");
    const rateSortBtn = within(table).getByRole("button", { name: "报修率" });
    fireEvent.click(rateSortBtn);

    // Descending: 2026-10-03 (6%) before 2026-10-02 (2%) before 2026-10-01 (0%)
    expect(
      within(table)
        .getByText("2026-10-03")
        .compareDocumentPosition(within(table).getByText("2026-10-02")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Toggle to ascending: 2026-10-01 (0%) before 2026-10-03 (6%)
    fireEvent.click(rateSortBtn);
    expect(
      within(table)
        .getByText("2026-10-01")
        .compareDocumentPosition(within(table).getByText("2026-10-03")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
