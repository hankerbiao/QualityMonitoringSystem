// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DoaRepairsPage from './DoaRepairsPage';
import { doaApi } from '../api/doaApi';

vi.mock('../api/doaApi', () => ({
  doaApi: {
    getRepairs: vi.fn(),
    getAllRepairs: vi.fn(),
    buildQuery: vi.fn().mockReturnValue(''),
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const replacedItem = {
  id: 'DOA-1',
  doaCode: 'KX202609070026',
  salesOrder: 'XNC2644540',
  materialSerial: '6102286904498433',
  acceptedAt: '2026-09-08 09:05',
  declarationDate: '2026-09-07',
  customer: '北京字节跳动网络技术有限公司',
  model: '6A15 X3',
  repairCount: 1,
  countedRepairCount: 1,
  remark: '',
  defectPhenomenon: '故障类型：Disk；Guest OS Disk Lost',
  removedPartPn: 'B5400014；B5400015；B5400016',
  removedPartDesc: '3.84T SSD；SAS线缆；背板',
  repairPerson: '王泽群',
  hasChange: true,
  missingQuantity: false,
  data: { service_uid: 'SH202609070228', problem_conclusion: '硬盘报错，更换硬盘' },
};

const unreplacedItem = {
  id: 'DOA-2',
  doaCode: 'KX202609070030',
  salesOrder: 'XNC2644599',
  materialSerial: '6102286904499999',
  acceptedAt: '2026-09-08 11:00',
  declarationDate: '2026-09-07',
  customer: '北京字节跳动网络技术有限公司',
  model: '6A15 X3',
  repairCount: 1,
  countedRepairCount: 0,
  remark: '有多起报修',
  defectPhenomenon: '烤机后重启恢复正常',
  removedPartPn: '',
  removedPartDesc: '',
  repairPerson: '李明',
  hasChange: false,
  missingQuantity: false,
  data: { service_uid: 'SH202609070300' },
};

describe('DoaRepairsPage', () => {
  it('renders composite columns and slide-over detail drawer with navigation in replacementOnly mode', async () => {
    vi.mocked(doaApi.getRepairs).mockResolvedValue({
      items: [replacedItem, unreplacedItem],
      total: 2,
      totalRepairCount: 2,
      page: 1,
      limit: 50,
      has_more: false,
    });

    render(
      <MemoryRouter initialEntries={['/doa/repairs?replacementOnly=true']}>
        <DoaRepairsPage />
      </MemoryRouter>,
    );

    await screen.findByText('KX202609070026');
    expect(screen.getByText('DOA 换件不良明细')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '单据与设备' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '不良现象' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '换下部件' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '维修人' })).toBeTruthy();

    // PN chips show first 2 + overflow badge
    expect(screen.getByText('B5400014')).toBeTruthy();
    expect(screen.getByText('B5400015')).toBeTruthy();
    expect(screen.getByText('+1')).toBeTruthy();
    expect(screen.getByText('故障类型：Disk；Guest OS Disk Lost')).toBeTruthy();
    expect(screen.getByText('王泽群')).toBeTruthy();

    // Clicking the row opens right-side drawer with structured sections and collapsed raw fields
    fireEvent.click(screen.getByText('KX202609070026'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('B5400016')).toBeTruthy();
    expect(within(dialog).getByText('硬盘报错，更换硬盘')).toBeTruthy();
    expect(within(dialog).queryByText('SH202609070228')).toBeNull();

    // Expanding raw fields reveals gateway raw data
    fireEvent.click(within(dialog).getByText(/原始网关字段/));
    expect(within(dialog).getByText('SH202609070228')).toBeTruthy();

    // Navigating to next item switches drawer content
    fireEvent.click(within(dialog).getByRole('button', { name: '下一条记录' }));
    expect(within(dialog).getByRole('heading', { name: /KX202609070030/ })).toBeTruthy();
    expect(within(dialog).getByText('李明')).toBeTruthy();
  });

  it('shows all 4 fields and change-status quick filters on DOA repair detail page', async () => {
    vi.mocked(doaApi.getRepairs).mockResolvedValue({
      items: [replacedItem, unreplacedItem],
      total: 2,
      totalRepairCount: 2,
      page: 1,
      limit: 50,
      has_more: false,
    });

    render(
      <MemoryRouter initialEntries={['/doa/repairs']}>
        <DoaRepairsPage />
      </MemoryRouter>,
    );

    await screen.findByText('KX202609070026');
    expect(screen.getByText('DOA 报修明细')).toBeTruthy();
    expect(screen.getByText('烤机后重启恢复正常')).toBeTruthy();
    expect(screen.getByText('李明')).toBeTruthy();
    expect(screen.getAllByText('已换件').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('未换件').length).toBeGreaterThanOrEqual(1);

    // Quick filter triggers backend query with hasChange=false
    const filterGroup = screen.getByRole('group', { name: '换件状态筛选' });
    fireEvent.click(within(filterGroup).getByRole('button', { name: '未换件' }));
    await waitFor(() => {
      expect(doaApi.getRepairs).toHaveBeenLastCalledWith(
        expect.anything(),
        1,
        50,
        false,
        false,
        expect.objectContaining({ hasChange: false }),
      );
    });
  });
});
