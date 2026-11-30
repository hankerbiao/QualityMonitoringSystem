// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { mfrApi } from '../api/mfrApi';
import type { MFRDashboard, MFRExport, MFRFilters } from '../types/mfr';
import { formatLocalDate } from '../utils/dateRange';
import MFRPage from './MFRPage';

const xlsx = vi.hoisted(() => ({
  book_new: vi.fn(() => ({})),
  json_to_sheet: vi.fn((rows: unknown) => rows),
  aoa_to_sheet: vi.fn((rows: unknown) => rows),
  book_append_sheet: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('xlsx', () => ({ utils: xlsx, writeFile: xlsx.writeFile }));
vi.mock('../api/mfrApi', () => ({ mfrApi: { getDashboard: vi.fn(), getExport: vi.fn() } }));
vi.mock('../components/shared/DashboardSwitcher', () => ({ DashboardSwitcher: () => null }));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
  ComposedChart: ({ children, data }: { children: ReactNode; data: Array<{ period: string }> }) =>
    <div data-testid="trend-chart" data-periods={data.map(item => item.period).join(',')}>{children}</div>,
  Bar: ({ dataKey, onClick }: { dataKey: string; onClick?: (item: object, index: number) => void }) =>
    <span data-testid={dataKey}>{onClick && <button onClick={() => onClick({}, 0)}>测试趋势柱</button>}</span>,
  CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));

const fixture = (filters: MFRFilters): MFRDashboard => ({
  filters,
  summary: { faultCount: 12, fleetCount: 400, mfrRate: 3, denominatorSource: 'kk_sales_order_deliveries', shipmentDeviceCount: 400 },
  trend: [{ period: '2026-01', key: '2026-01', faultCount: 12, fleetCount: 400, mfrRate: 3 }],
  dailyTrend: filters.dateFrom.slice(0, 7) === filters.dateTo.slice(0, 7)
    ? [{ period: filters.dateFrom, faultCount: 4 }, { period: filters.dateTo, faultCount: 8 }]
    : [],
});

const fault = (overrides: Partial<MFRExport['faultDetails'][number]> = {}): MFRExport['faultDetails'][number] => ({
  deviceSn: 'SN1', faultDate: '2026-01-10', serviceOrder: 'S1', changeId: 'C1', changeType: '换下',
  occurredAt: '2026-01-10T12:00:00', partNumber: 'PN1', partName: '部件', customer: '客户', ...overrides,
});

describe('MFR dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true, value(this: HTMLDialogElement) { this.open = true; },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true, value(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); },
    });
    vi.mocked(mfrApi.getDashboard).mockImplementation(async filters => fixture(filters));
    vi.mocked(mfrApi.getExport).mockImplementation(async filters => ({
      ...fixture(filters), faultDetails: [fault()],
    }));
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  it('shows the dashboard loading state until the request completes', async () => {
    let resolve!: (value: MFRDashboard) => void;
    vi.mocked(mfrApi.getDashboard).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    render(<MemoryRouter><MFRPage /></MemoryRouter>);
    expect(screen.getByRole('status', { name: '正在加载 MFR 看板数据' })).toBeTruthy();
    expect(screen.queryByText('质量概览')).toBeNull();
    resolve(fixture({ dateFrom: '2026-01-01', dateTo: '2026-01-31' }));
    expect(await screen.findByText('质量概览')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('loads the current month and describes one fault per qualifying swap-out record', async () => {
    render(<MemoryRouter><MFRPage /></MemoryRouter>);
    await screen.findAllByText('期末在保台数');
    const today = new Date();
    expect(mfrApi.getDashboard).toHaveBeenCalledWith({
      dateFrom: formatLocalDate(new Date(today.getFullYear(), today.getMonth(), 1)), dateTo: formatLocalDate(today),
    });
    expect(screen.getAllByText('故障次数').length).toBeGreaterThan(0);
    expect(screen.queryByText(/DOA/i)).toBeNull();
    expect(screen.queryByRole('button', { name: '机型' })).toBeNull();
    const help = screen.getByRole('button', { name: '查看故障次数说明' });
    fireEvent.focus(help);
    expect(screen.getByRole('tooltip').textContent).toContain('每条记录计一次故障');
    fireEvent.blur(help);
    expect(screen.getByTestId('trend-chart').getAttribute('data-periods')).toContain(formatLocalDate(today));
  });

  it('exports statistics and per-record fault details without DOA fields', async () => {
    render(<MemoryRouter><MFRPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '导出统计数据' }));
    await waitFor(() => expect(xlsx.writeFile).toHaveBeenCalled());
    expect(mfrApi.getExport).toHaveBeenCalledWith(expect.objectContaining({ dateFrom: expect.any(String), dateTo: expect.any(String) }));
    expect(xlsx.book_append_sheet.mock.calls.map(call => call[2])).toEqual(['质量概览', '月度明细', '故障明细']);
    expect(xlsx.aoa_to_sheet).toHaveBeenCalledWith(expect.arrayContaining([
      ['换件日期', '机器 SN（part_sn）', '服务单号', '换件记录 ID', '换件类型', '换件时间', '物料编码', '部件名称', '客户'],
    ]));
    expect(xlsx.json_to_sheet).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ 统计月份: '2026-01', 故障次数: 12, 在保台数: 400 }),
    ]));
  });

  it('counts and shows every swap-out row in monthly detail, including repeats for one machine', async () => {
    const filters = { dateFrom: '2026-01-01', dateTo: '2026-01-31' };
    vi.mocked(mfrApi.getDashboard).mockResolvedValueOnce(fixture(filters));
    vi.mocked(mfrApi.getExport).mockResolvedValueOnce({
      ...fixture(filters), faultDetails: [fault(), fault({ changeId: 'C2', occurredAt: '2026-01-11T09:00:00' })],
    });
    render(<MemoryRouter><MFRPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '查看 2026-01 故障明细' }));
    const dialog = await screen.findByRole('dialog', { name: '2026-01 换下记录明细' });
    expect(await within(dialog).findByText('2 次故障 · 1 台整机')).toBeTruthy();
    expect(within(dialog).getAllByText('SN1')).toHaveLength(2);
    expect(within(dialog).queryByText(/DOA/i)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '导出筛选结果' }));
    expect(xlsx.aoa_to_sheet.mock.calls.at(-1)?.[0]).toHaveLength(3);
  });

  it('supports retry after an API error', async () => {
    vi.mocked(mfrApi.getDashboard).mockRejectedValueOnce(new Error('接口不可用'));
    render(<MemoryRouter><MFRPage /></MemoryRouter>);
    expect((await screen.findByRole('alert')).textContent).toContain('接口不可用');
    expect(screen.queryByText('质量概览')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('质量概览')).toBeTruthy();
  });
});
