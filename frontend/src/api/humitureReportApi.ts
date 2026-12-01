import { API_BASE_URL } from '../constants';
import { requestData } from './authApi';

interface EquipmentFilters {
  coreCompanyId: string;
  coreFactoryId: string;
  coreLineId: string;
  coreDeviceId: string;
  uuid: string;
}

export interface ReportFilters extends EquipmentFilters {
  status: string;
}

export type ReportTimeCriteria = { timeStart: string; timeEnd: string } | { allTime: true };
export type ReportCriteria = EquipmentFilters & ReportTimeCriteria;

export type ReportExportQuery = ReportCriteria & {
  status: string;
};

export type ReportQuery = ReportExportQuery & {
  current: number;
  pageSize: number;
};

export interface HumitureRow {
  id: string;
  coreLineName: string;
  name: string;
  uuid: string;
  temperature: number | null;
  temperatureLower: number | null;
  temperatureUpper: number | null;
  humidity: number | null;
  humidityLower: number | null;
  humidityUpper: number | null;
  status: number | null;
  statusTime: number | null;
  createTime: string;
}

export interface ReportPage {
  rows: HumitureRow[];
  total: number;
}

export interface ReportStats {
  total: number;
  statusCounts: { status: number | null; count: number }[];
  abnormalTrend: { start: string; end: string; count: number }[];
}

export interface ReportOption {
  id: number;
  name: string;
}

interface ChildOption extends ReportOption {
  parentId: number;
}

export interface StatusOption extends ReportOption {
  color: string;
}

export interface FilterOptions {
  companies: ReportOption[];
  factories: ChildOption[];
  lines: ChildOption[];
  devices: (ChildOption & { uuid: string })[];
  statuses: StatusOption[];
  baseRestricted: boolean;
}

const endpoint = `${API_BASE_URL}/humiture-report`;

function queryReport<T>(route: string, query: ReportCriteria, signal: AbortSignal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== '') params.set(key, String(value));
  }
  return requestData<T>(`${endpoint}/${route}?${params}`, { signal, cache: 'no-store' });
}

export const humitureReportApi = {
  getOptions(signal: AbortSignal) {
    return requestData<FilterOptions>(`${endpoint}/filter-options`, { signal, cache: 'no-store' });
  },
  getReport(query: ReportQuery, signal: AbortSignal) {
    return queryReport<ReportPage>('list', query, signal);
  },
  getExportData(query: ReportExportQuery, signal: AbortSignal) {
    return queryReport<ReportPage>('export-data', query, signal);
  },
  getStats(query: ReportCriteria, signal: AbortSignal) {
    return queryReport<ReportStats>('stats', query, signal);
  },
};
