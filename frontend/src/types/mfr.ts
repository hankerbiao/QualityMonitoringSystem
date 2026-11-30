export interface MFRFilters {
  dateFrom: string;
  dateTo: string;
}

export interface MFRTrendItem {
  key: string;
  period: string;
  faultCount: number;
  fleetCount: number | null;
  mfrRate: number | null;
}

export interface MFRDailyTrendItem {
  period: string;
  faultCount: number;
}

export interface MFRFaultDetail {
  deviceSn: string;
  faultDate: string;
  serviceOrder: string;
  changeId: string;
  changeType: string;
  occurredAt: string;
  partNumber: string;
  partName: string;
  customer: string;
}

export interface MFRDashboard {
  filters: MFRFilters;
  summary: {
    faultCount: number;
    fleetCount: number | null;
    mfrRate: number | null;
    denominatorSource: string;
    shipmentDeviceCount: number;
  };
  trend: MFRTrendItem[];
  dailyTrend: MFRDailyTrendItem[];
}

export interface MFRExport extends MFRDashboard {
  faultDetails: MFRFaultDetail[];
}
