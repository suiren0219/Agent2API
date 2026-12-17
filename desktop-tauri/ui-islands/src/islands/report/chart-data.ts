import {
  TIP_DOT_FALLBACK, axisMax, coverageOf, creditValue, metricValue, parseDay,
  type CoverageState, type MetricKind, type StatsDay, type StatsHour, type StatsSlice, type StatsUsage,
} from '../report-charts'
import { dimensionIdentity, dimensionLabel, type DimensionRow, type TrendDimension } from './usage-dimensions'
import { t } from '../../i18n'
import { amount, measured } from './usage-data'

export type MetricSlice = {
  id: string; name: string; value: number | null; requests: number; tokens: number; fill: string
  coverage: CoverageState
}
export type DailyTrendRow = {
  date: string
  /** 堆叠柱实际画出的高度（积分口径 = 已知部分之和） */
  total: number
  /** 当天该口径的读数；积分全未知时为 null */
  totalValue: number | null
  requests: number
  known: number
  missing: number
  usage: StatsUsage
  /** 悬停读数要列出的全部行（含未知 / 零） */
  slices: MetricSlice[]
  /** 兼容旧调用：与 slices 相同 */
  models: MetricSlice[]
  /** 真正进入堆叠的行（已知正数，按长跨度上限压缩后） */
  segments: MetricSlice[]
  [key: `slot${number}`]: number
}
export type CompareRow = {
  id: string; name: string; full: string
  value: number | null; barValue: number; share: number | null
  fill: string; requests: number; coverage: CoverageState; unknown: boolean
}
export type CacheTrendRow = {
  hour: string; rate: number | null; totalTokens: number | null; hitTokens: number; inputTokens: number
  tokensPerSec: number | null; speedDecodeTokens: number; speedDecodeMs: number; speedSamples: number
  hasSpeedField: boolean
  usage: number | null; metric: MetricKind; requests: number; coverage: CoverageState
  used: boolean; models: MetricSlice[]; usageSummary: StatsUsage
}
export type ModelLegendRow = { id: string; name: string; fill: string }

function sliceIdentity(item: { model?: string; id?: string; label?: string }): string {
  return String(item?.model || item?.id || item?.label || '').trim() || '__unknown__'
}

export function modelSlices(
  list: Array<{ model?: string; id?: string; label?: string; tokens?: number; requests?: number; credit?: number | null; creditKnownRequests?: number; creditMissingRequests?: number }> | undefined,
  colors: Map<string, string>,
  metric: MetricKind = 'tokens',
): MetricSlice[] {
  const rows = new Map<string, MetricSlice>()
  for (const item of Array.isArray(list) ? list : []) {
    const id = sliceIdentity(item)
    const name = String(item?.label ?? item?.model ?? '').trim() || t('未知模型')
    const value = metricValue(item, metric)
    if (value == null || value <= 0) continue
    const previous = rows.get(id)
    if (previous) {
      previous.value = (previous.value ?? 0) + value
      previous.requests += Number(item?.requests) || 0
      previous.tokens += Number(item?.tokens) || 0
    } else {
      rows.set(id, {
        id, name, value, requests: Number(item?.requests) || 0,
        tokens: Number(item?.tokens) || 0,
        fill: colors.get(id) || TIP_DOT_FALLBACK,
        coverage: coverageOf(item),
      })
    }
  }
  return [...rows.values()].sort((left, right) => (right.value ?? 0) - (left.value ?? 0)
    || left.name.localeCompare(right.name))
}

/** 堆叠柱状图单日可见层数上限：长跨度每根柱子极窄，超过上限合并入「其他」可显著降低 SVG 节点数。 */
const LONG_SPAN_DAYS = 45
const LONG_SPAN_MAX_STACKS = 5
const SHORT_SPAN_MAX_STACKS = 8

function compactBarSegments(segments: MetricSlice[], maxVisible: number): MetricSlice[] {
  if (segments.length <= maxVisible) return segments
  const head = segments.slice(0, maxVisible)
  const rest = segments.slice(maxVisible)
  const restValue = rest.reduce((sum, item) => sum + (item.value ?? 0), 0)
  if (restValue <= 0) return head
  const otherLabel = t('其他')
  const existing = head.find(item => item.name === otherLabel)
  if (existing) {
    existing.value = (existing.value ?? 0) + restValue
    return head
  }
  return [...head, {
    id: '__other__', name: otherLabel, value: restValue, requests: 0,
    tokens: rest.reduce((sum, item) => sum + item.tokens, 0),
    fill: TIP_DOT_FALLBACK,
    coverage: coverageOf(undefined),
  }]
}

function canonicalOrder(order: Map<string, number>, id: string): number {
  return order.get(id) ?? Number.MAX_SAFE_INTEGER
}

/**
 * 逐天序列。关键取舍：
 *   - 颜色与堆叠顺序来自**全范围** order，不按当天读数重排；
 *   - requests 不写进 tokens，三档指标各走自己的字段；
 *   - 积分未知不补成 0，只画已知部分，覆盖缺失在 tooltip / 空态里说明。
 */
export function dailyTrendData(
  series: StatsDay[],
  dimension: TrendDimension,
  metric: MetricKind,
  names: Map<string, string>,
  colors: Map<string, string>,
  order: Map<string, number>,
  unknownLabel = t('未知模型'),
): DailyTrendRow[] {
  const list = Array.isArray(series) ? series : []
  const maxVisible = list.length > LONG_SPAN_DAYS ? LONG_SPAN_MAX_STACKS : SHORT_SPAN_MAX_STACKS
  return list.map(day => {
    const items = ((day[dimension] || []) as DimensionRow[])
    const slices = items.map((item): MetricSlice => {
      const id = dimensionIdentity(item, dimension)
      return {
        id,
        name: names.get(id) || dimensionLabel(item, dimension),
        value: metricValue(item, metric),
        requests: Number(item.requests) || 0,
        tokens: Number(item.tokens) || 0,
        fill: colors.get(id) || TIP_DOT_FALLBACK,
        coverage: coverageOf(item),
      }
    }).sort((left, right) => canonicalOrder(order, left.id) - canonicalOrder(order, right.id)
      || left.name.localeCompare(right.name))

    const declaredTotal = metric === 'credit'
      ? creditValue(day.credit)
      : metric === 'requests' ? Number(day.requests) || 0 : Number(day.tokens) || 0
    let segments = slices.filter(item => item.value != null && item.value > 0)
    const segmentSum = segments.reduce((sum, item) => sum + (item.value ?? 0), 0)
    // 声明的合计为 0 / 缺省但分项有读数时，以分项为准：旧后端漏字段不能把柱子藏掉。
    const dayTotal = (declaredTotal ?? 0) > 0 ? declaredTotal : segmentSum
    if (metric === 'credit') {
      // 未知部分没有数值，不伪造一段柱子；只在已知部分上画。
    } else if (segmentSum < (dayTotal ?? 0)) {
      const id = `__unknown_${dimension}__`
      const missing = (dayTotal ?? 0) - segmentSum
      segments = [...segments, {
        id, name: unknownLabel, value: missing, requests: 0, tokens: 0,
        fill: colors.get(id) || TIP_DOT_FALLBACK, coverage: coverageOf(day),
      }].sort((left, right) => canonicalOrder(order, left.id) - canonicalOrder(order, right.id))
    } else if (segmentSum > (dayTotal ?? 0) && (dayTotal ?? 0) > 0) {
      // 明细比合计还大：以合计画柱，悬停仍保留原始分项。
      segments = [{
        id: `__total_${dimension}__`, name: unknownLabel, value: dayTotal ?? 0, requests: 0, tokens: 0,
        fill: TIP_DOT_FALLBACK, coverage: coverageOf(day),
      }]
    }
    const positiveSegments = compactBarSegments(segments, maxVisible)
    const total = positiveSegments.reduce((sum, item) => sum + (item.value ?? 0), 0)
    const coverage = coverageOf(day)
    const row: DailyTrendRow = {
      date: String(day.date || ''),
      total,
      totalValue: metric === 'credit' ? (declaredTotal ?? (slices.some(item => item.value != null) ? segmentSum : null)) : total,
      requests: Number(day.requests) || 0,
      known: coverage.known, missing: coverage.missing,
      usage: { ...day, totalTokens: amount(day.tokens) },
      slices,
      models: slices,
      segments: positiveSegments,
    }
    positiveSegments.forEach((item, index) => { row[`slot${index}`] = item.value ?? 0 })
    return row
  })
}

export function dailyModelLegend(rows: DailyTrendRow[], colors: Map<string, string>): ModelLegendRow[] {
  const used = new Map<string, ModelLegendRow>()
  for (const row of rows) {
    for (const item of row.slices) used.set(item.id, { id: item.id, name: item.name, fill: item.fill })
  }
  const legend: ModelLegendRow[] = []
  for (const [id, fill] of colors) {
    const item = used.get(id)
    if (!item) continue
    legend.push({ ...item, fill })
    used.delete(id)
  }
  for (const item of used.values()) legend.push(item)
  return legend
}

/** 维度对比：按当前指标排序（积分 unknown 最后），颜色仍取全范围色板。 */
export function compareData(
  items: DimensionRow[],
  dimension: TrendDimension,
  metric: MetricKind,
  names: Map<string, string>,
  colors: Map<string, string>,
  order: Map<string, number>,
): CompareRow[] {
  const rows = items.map(row => {
    const id = dimensionIdentity(row, dimension)
    const value = metricValue(row, metric)
    return {
      id,
      name: names.get(id) || dimensionLabel(row, dimension),
      value,
      requests: Number(row.requests) || 0,
      fill: colors.get(id) || TIP_DOT_FALLBACK,
      coverage: coverageOf(row),
    }
  }).filter(row => metric === 'credit' || (row.value ?? 0) > 0)

  const total = rows.reduce((sum, row) => sum + (row.value ?? 0), 0)
  const isUnknown = (row: { value: number | null; coverage: CoverageState }) =>
    metric === 'credit' && (row.coverage.unknown || row.value == null)
  const ordered = [...rows].sort((left, right) => {
    if (isUnknown(left) !== isUnknown(right)) return isUnknown(left) ? 1 : -1
    const diff = (right.value ?? 0) - (left.value ?? 0)
    return diff || canonicalOrder(order, left.id) - canonicalOrder(order, right.id)
  })

  return ordered.map(row => {
    const unknown = metric === 'credit' && (row.coverage.unknown || row.value == null)
    const full = row.id && row.id !== row.name && !row.id.startsWith('__unknown_')
      ? t('{name}（{id}）', { name: row.name, id: row.id })
      : row.name
    return {
      id: row.id,
      name: row.name,
      full,
      value: row.value,
      barValue: row.value ?? 0,
      share: unknown ? null : (total ? (row.value ?? 0) / total : 0),
      fill: row.fill,
      requests: row.requests,
      coverage: row.coverage,
      unknown,
    }
  })
}

export function cacheTrendData(series: StatsHour[], colors: Map<string, string>, metric: MetricKind = 'tokens'): CacheTrendRow[] {
  return (Array.isArray(series) ? series : []).map(hour => {
    const hitTokens = amount(hour.hitTokens)
    const inputTokens = amount(hour.inputTokens)
    const used = inputTokens > 0
    const rawSpeed = measured(hour.tokensPerSec)
    const speedDecodeTokens = amount(hour.speedDecodeTokens)
    const speedDecodeMs = amount(hour.speedDecodeMs)
    const speedSamples = amount(hour.speedSamples)
    const tokensPerSec = rawSpeed !== null && rawSpeed > 0
      ? rawSpeed
      : speedDecodeTokens > 0 && speedDecodeMs > 0
        ? Math.round((speedDecodeTokens * 1000 / speedDecodeMs) * 10) / 10
        : null
    const hasSpeedField = hour.tokensPerSec !== undefined || hour.speedSamples !== undefined
    const rawUsage = metricValue(hour, metric)
    const usage = rawUsage == null
      ? null
      : (!used && metric !== 'credit' && rawUsage === 0 ? null : rawUsage)
    return {
      hour: String(hour.hour || ''), rate: used ? amount(hour.rate) : null,
      totalTokens: used ? amount(hour.totalTokens) : null, hitTokens, inputTokens,
      tokensPerSec, speedDecodeTokens, speedDecodeMs, speedSamples, hasSpeedField, used,
      usage, metric, requests: Number(hour.requests) || 0, coverage: coverageOf(hour),
      models: modelSlices(hour.models, colors, metric),
      usageSummary: {
        ...hour, promptTokens: inputTokens, cacheReadTokens: hitTokens,
        completionTokens: measured(hour.completionTokens),
        cacheRate: inputTokens ? hitTokens / inputTokens : null,
      },
    }
  })
}

export function chartAxis(peak: number, minimum = 0) {
  const max = Math.max(minimum, axisMax(peak > 0 ? peak : minimum || 1))
  return { max, ticks: Array.from({ length: 5 }, (_, index) => max * index / 4) }
}

export function dateTick(value: string): string {
  const day = parseDay(value)
  return `${day.getMonth() + 1}/${day.getDate()}`
}
