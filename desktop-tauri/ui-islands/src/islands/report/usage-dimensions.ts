/* 趋势 / 对比共用的五维身份、展示名与全范围顺序 */

import { t } from '../../i18n'
import { SLICE_COLORS, type StatsGroup, type StatsSlice, type StatsSummary } from '../report-charts'

export type TrendDimension = 'models' | 'clients' | 'apiKeys' | 'providers' | 'accounts'
export type DimensionRow = StatsSlice & Pick<StatsGroup, 'totalTokens' | 'filterValue' | 'source' | 'state'>

export const TREND_DIMENSIONS: readonly { value: TrendDimension; label: string }[] = [
  { value: 'models', label: t('模型') },
  { value: 'clients', label: t('客户端') },
  { value: 'apiKeys', label: t('API Key') },
  { value: 'providers', label: t('提供商') },
  { value: 'accounts', label: t('账号') },
]

export function dimensionRows(summary: StatsSummary | null | undefined, dimension: TrendDimension): DimensionRow[] {
  return (summary?.[dimension] || []) as DimensionRow[]
}

/**
 * 身份键只认后端给的稳定字段：模型用 model，Key 用 filterValue，其余用 id。
 * 展示名（label）可能重复、也可能被改名，绝不能拿它当身份。
 */
export function dimensionIdentity(row: DimensionRow | undefined, dimension: TrendDimension): string {
  const raw = dimension === 'models'
    ? row?.model || row?.id
    : dimension === 'apiKeys' ? row?.filterValue || row?.id : row?.id
  const text = String(raw ?? '').trim()
  return text || `__unknown_${dimension}__`
}

export function dimensionLabel(row: DimensionRow | undefined, dimension: TrendDimension): string {
  if (dimension === 'models') return String(row?.label || row?.model || t('未知模型'))
  if (dimension === 'clients') {
    if (!row?.id) return t('未记录客户端')
    return row.id === 'other' ? t('其它') : String(row.label || row.id)
  }
  if (dimension === 'apiKeys') {
    if (row?.source === 'none') return t('免鉴权调用')
    if (row?.source === 'env') return t('环境变量 Key')
    if (row?.source === 'local_direct') return t('本机直连')
    // dailyTrend 的 apiKeys 明细只带 id/label，不带 source；此时 label 已是
    // 后端算好的展示名，照用即可，不能一律当成「历史未记录 Key」。
    if (row?.source != null && row.source !== 'key') return t('历史未记录 Key')
    return String(row?.label || row?.id || t('未命名'))
  }
  if (dimension === 'providers') return String(row?.label || row?.id || t('未知'))
  return String(row?.label || row?.id || t('未知账号'))
}

/** 同名不同身份时补 id 后缀，让列表里能分开；身份本身仍然独立。 */
export function dimensionNames(rows: DimensionRow[], dimension: TrendDimension): Map<string, string> {
  const labels = new Map<string, string>()
  const counts = new Map<string, number>()
  for (const row of rows) {
    const id = dimensionIdentity(row, dimension)
    if (labels.has(id)) continue
    const label = dimensionLabel(row, dimension)
    labels.set(id, label)
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  const names = new Map<string, string>()
  for (const [id, label] of labels) {
    const suffix = (counts.get(label) || 0) > 1 && !id.startsWith('__unknown_')
      ? ` · ${id.replace(/^key:/, '')}` : ''
    names.set(id, `${label}${suffix}`)
  }
  return names
}

export type CanonicalDimension = {
  rows: DimensionRow[]
  colors: Map<string, string>
  order: Map<string, number>
}

/**
 * 颜色与堆叠顺序只由**全范围 Token 排名**决定：切指标、切单日筛选、
 * 甚至某些行当前不画，都不会让剩下的行重新分色。
 */
export function canonicalDimension(rows: DimensionRow[], dimension: TrendDimension): CanonicalDimension {
  const unique = new Map<string, DimensionRow>()
  for (const row of rows) {
    const id = dimensionIdentity(row, dimension)
    if (!unique.has(id)) unique.set(id, row)
  }
  const sorted = [...unique.entries()]
    .map(([id, row]) => ({
      id,
      row,
      tokens: Number(row.totalTokens ?? row.tokens) || 0,
      requests: Number(row.requests) || 0,
    }))
    .sort((left, right) => right.tokens - left.tokens
      || right.requests - left.requests
      || left.id.localeCompare(right.id))
  const colors = new Map<string, string>()
  const order = new Map<string, number>()
  sorted.forEach((item, index) => {
    colors.set(item.id, SLICE_COLORS[index % SLICE_COLORS.length])
    order.set(item.id, index)
  })
  return { rows: sorted.map(item => item.row), colors, order }
}
