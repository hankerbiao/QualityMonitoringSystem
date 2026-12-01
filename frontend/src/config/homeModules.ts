import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Camera,
  ClipboardCheck,
  Factory,
  Gauge,
  Layers3,
  Thermometer,
  Wrench,
} from 'lucide-react';

export type HomeModuleStatus = 'available' | 'admin-only';
export type HomeModuleAccent = 'blue' | 'amber' | 'emerald' | 'cyan' | 'rose' | 'slate';

export interface HomeModuleDefinition {
  id: string;
  code: string;
  title: string;
  description: string;
  icon: LucideIcon;
  accent: HomeModuleAccent;
  path?: string;
  action?: 'open-settings';
  status: HomeModuleStatus;
}

export const DEFAULT_DASHBOARD_STATUSES: Record<string, HomeModuleStatus> = {
  rty: 'available',
  'station-pass-rate': 'available',
  'repair-quality': 'admin-only',
  'reinsert-rate': 'admin-only',
  lrr: 'available',
  doa: 'available',
  mfr: 'admin-only',
  'incoming-materials': 'available',
  'batch-exception': 'available',
  fa: 'available',
};

export const qualityModules: readonly HomeModuleDefinition[] = [
  {
    id: 'rty',
    code: 'RTY',
    title: 'RTY（整机综合直通率）',
    description: '监控整机综合直通率，支持基地、客户和订单多维下钻及指标预警。',
    icon: Activity,
    accent: 'blue',
    path: '/rty',
    status: 'available',
  },
  {
    id: 'station-pass-rate',
    code: 'STATION RTY',
    title: '工位过站直通率',
    description: '按工位统计过站数量与维修数量，查看各工位直通率和异常工位。',
    icon: Factory,
    accent: 'cyan',
    path: '/station-pass-rate',
    status: 'available',
  },
  {
    id: 'lrr',
    code: 'LRR',
    title: 'LRR（工厂阶段部件故障率）',
    description: '基于订单 BOM 发料与故障看板，按生产订单、销售订单和库存点分析部件故障率。',
    icon: AlertTriangle,
    accent: 'amber',
    path: '/lrr',
    status: 'available',
  },
  {
    id: 'incoming-materials',
    code: 'INCOMING',
    title: '来料质量',
    description: '实时查询 N00 库位的来料异常记录。',
    icon: AlertTriangle,
    accent: 'amber',
    path: '/incoming-materials',
    status: 'available',
  },
  {
    id: 'batch-exception',
    code: 'BATCH EXC',
    title: '批次异常',
    description: '实时查询批次异常系统记录，按基地、机型、订单和处理状态追踪异常闭环。',
    icon: Layers3,
    accent: 'blue',
    path: '/batch-exception',
    status: 'available',
  },
];

export const repairProcessModules: readonly HomeModuleDefinition[] = [
  {
    id: 'repair-quality',
    code: 'REPAIR PASS RATE',
    title: '维修通过率分析',
    description: '基于生产订单实际开始日期分析首修通过表现、复修次数与客户基地分布。',
    icon: Wrench,
    accent: 'emerald',
    path: '/repair-quality',
    status: 'admin-only',
  },
  {
    id: 'reinsert-rate',
    code: 'REINSERT RATE',
    title: '重插率分析',
    description: '按基地、部件及物料号分析月度重插数量和重插率。',
    icon: Wrench,
    accent: 'cyan',
    path: '/reinsert-rate',
    status: 'admin-only',
  },
  {
    id: 'fa',
    code: 'FA',
    title: 'FA看板',
    description: '按产测或 DOA 环节创建 FA 申请，选择故障明细并发送邮件。',
    icon: ClipboardCheck,
    accent: 'blue',
    path: '/fa',
    status: 'available',
  },
];

export const fieldQualityModules: readonly HomeModuleDefinition[] = [
  {
    id: 'doa',
    code: 'DOA',
    title: 'DOA 报修率',
    description: '按出货数统计开箱报修率，支持客户、机型与周期多维下钻。',
    icon: Wrench,
    accent: 'emerald',
    path: '/doa',
    status: 'available',
  },
  {
    id: 'mfr',
    code: 'MFR',
    title: 'MFR（现网月化故障率）',
    description: '结合换件记录与在保设备规模，观察产品现网月化故障表现。',
    icon: BarChart3,
    accent: 'rose',
    path: '/mfr',
    status: 'admin-only',
  },
];

export const toolModules: readonly HomeModuleDefinition[] = [
  {
    id: 'process-records',
    code: 'TRACE',
    title: '关键工位影像追溯',
    description: '按 SN 联查工序、工位、提交时间和现场影像，快速还原装配过程。',
    icon: Camera,
    accent: 'cyan',
    path: '/process-records',
    status: 'available',
  },
  {
    id: 'humiture-report',
    code: '',
    title: '工厂温湿度实时看板(测试)',
    description: '实时查询设备温湿度、上下限和异常趋势。',
    icon: Thermometer,
    accent: 'blue',
    path: '/humiture-report',
    status: 'available',
  },
];

export const managementModules: readonly HomeModuleDefinition[] = [
  {
    id: 'operations',
    code: 'OPS',
    title: '运营监控',
    description: '查看活跃用户、访问趋势、功能使用排行和接口运行状态。',
    icon: Gauge,
    accent: 'blue',
    path: '/operations',
    status: 'available',
  },
];
