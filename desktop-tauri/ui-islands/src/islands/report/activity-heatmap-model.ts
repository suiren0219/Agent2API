import { t } from '../../i18n'
import { formatCost } from '../model-pricing'
import {
  RANGE_LABEL,
  coverageOf,
  creditValue,
  dayLabel,
  formatCredit,
  formatTokens,
  type HeatmapMonth,
  type HeatmapRangeData,
  type HeatmapWeek,
  type MetricKind,
  type StatsDay,
  type StatsSummary,
} from '../report-charts'

export type HeatmapMetric = 'tokens' | 'requests' | 'credit' | 'cost'
export type HeatmapGranularity = 'auto' | 'day' | 'week' | 'month'

export type HeatmapCell = {
  key: string
  label: string
  requests: number
  tokens: number
  costUsd: number
  credit: number | null
  creditKnown: number
  creditMissing: number
  level: 0 | 1 | 2 | 3 | 4
  /** 有请求但积分读数未知：画灰格，不冒充 0 */
  unknown?: boolean
  future?: boolean
  pad?: boolean
}

export type PowertoolsGridView = {
  cells: HeatmapCell[]
  ticks: string[]
  subtitle: string
}

export type YearRowView = {
  year: number
  cells: HeatmapCell[]
}

const METRIC_STORAGE_KEY = 'workbuddy-desktop-report-heatmap-metric'
const GRANULARITY_STORAGE_KEY = 'workbuddy-desktop-report-heatmap-granularity'

const pad2 = (n: number) => String(n).padStart(2, '0')
const fmtMonthDay = (d: Date) => `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`
const fmtClock = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`

export function readHeatmapMetric(): HeatmapMetric {
  try {
    const saved = localStorage.getItem(METRIC_STORAGE_KEY)
    if (saved === 'tokens' || saved === 'requests' || saved === 'credit' || saved === 'cost') return saved
  } catch { /* ignore */ }
  return 'tokens'
}

export function saveHeatmapMetric(metric: HeatmapMetric): void {
  try { localStorage.setItem(METRIC_STORAGE_KEY, metric) } catch { /* ignore */ }
}

export function readHeatmapGranularity(): HeatmapGranularity {
  try {
    const saved = localStorage.getItem(GRANULARITY_STORAGE_KEY)
    if (saved === 'auto' || saved === 'day' || saved === 'week' || saved === 'month') return saved
  } catch { /* ignore */ }
  return 'auto'
}

export function saveHeatmapGranularity(value: HeatmapGranularity): void {
  try { localStorage.setItem(GRANULARITY_STORAGE_KEY, value) } catch { /* ignore */ }
}

export function metricOf(
  metric: HeatmapMetric,
  item: { requests: number; tokens: number; costUsd: number; credit: number | null },
): number {
  if (metric === 'requests') return item.requests
  if (metric === 'cost') return item.costUsd
  if (metric === 'credit') return item.credit ?? 0
  return item.tokens
}

export function globalToHeatmapMetric(metric: MetricKind): HeatmapMetric {
  if (metric === 'credit') return 'credit'
  if (metric === 'requests') return 'requests'
  return 'tokens'
}

function quantize(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (!(value > 0) || !(max > 0)) return 0
  const lvl = Math.ceil((value / max) * 4)
  return Math.min(4, Math.max(1, lvl)) as 1 | 2 | 3 | 4
}

function parseYmd(text: string | undefined): Date | null {
  const m = String(text ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0)
}

function dayOfYear(d: Date): number {
  const start = new Date(d.getFullYear(), 0, 1, 12, 0, 0, 0)
  return Math.floor((d.getTime() - start.getTime()) / 86_400_000)
}

function emptyTotals() {
  return { requests: 0, tokens: 0, costUsd: 0, credit: null as number | null, creditKnown: 0, creditMissing: 0 }
}

function buildFromRangeSlots(
  rangeData: HeatmapRangeData,
  rangeKey: string | undefined,
  metric: HeatmapMetric,
): PowertoolsGridView {
  const slots = Math.max(7, Math.min(371, Math.round(Number(rangeData.slots) || 371)))
  const startMs = Number(rangeData.startMs) || 0
  const endMs = Number(rangeData.endMs) || startMs + 86_400_000
  const spanMs = Math.max(60_000, endMs - startMs)
  const stepMs = spanMs / slots
  const showClock = spanMs <= 2 * 86_400_000 + 60_000

  const bySlot = new Map<number, ReturnType<typeof emptyTotals>>()
  for (const item of Array.isArray(rangeData.buckets) ? rangeData.buckets : []) {
    const idx = Math.floor(Number(item.i))
    if (!Number.isFinite(idx) || idx < 0 || idx >= slots) continue
    const credit = creditValue(item.credit)
    bySlot.set(idx, {
      requests: Number(item.requests) || 0,
      tokens: Number(item.tokens) || 0,
      costUsd: Number(item.costUsd) || 0,
      credit,
      creditKnown: credit == null ? 0 : 1,
      creditMissing: credit == null ? 1 : 0,
    })
  }

  let max = 0
  for (const entry of bySlot.values()) {
    max = Math.max(max, metricOf(metric, entry))
  }

  const cells: HeatmapCell[] = []
  for (let i = 0; i < slots; i += 1) {
    const slot = bySlot.get(i) ?? emptyTotals()
    const s = new Date(startMs + i * stepMs)
    const e = new Date(startMs + (i + 1) * stepMs)
    const label = stepMs >= 86_400_000
      ? `${s.getFullYear()}-${pad2(s.getMonth() + 1)}-${pad2(s.getDate())}`
      : showClock
        ? `${fmtMonthDay(s)} ${fmtClock(s)} – ${fmtClock(e)}`
        : `${fmtMonthDay(s)} ${fmtClock(s)} – ${fmtMonthDay(e)} ${fmtClock(e)}`
    const unknown = metric === 'credit' && slot.requests > 0 && slot.credit == null
    cells.push({
      key: `slot-${i}`,
      label,
      requests: slot.requests,
      tokens: slot.tokens,
      costUsd: slot.costUsd,
      credit: slot.credit,
      creditKnown: slot.creditKnown,
      creditMissing: slot.creditMissing,
      level: unknown ? 0 : quantize(metricOf(metric, slot), max),
      unknown,
    })
  }

  const tickIndices = [0, Math.floor(slots * 0.25), Math.floor(slots * 0.5), Math.floor(slots * 0.75), slots - 1]
  const ticks = tickIndices.map((idx, pos) => {
    const ms = pos === tickIndices.length - 1 ? Math.max(startMs, endMs - 60_000) : startMs + idx * stepMs
    const d = new Date(ms)
    return showClock ? fmtClock(d) : fmtMonthDay(d)
  })
  const rangeText = (rangeKey && RANGE_LABEL[rangeKey]) || t('所选区间')
  const subtitle = showClock
    ? t('{range} · 按时段细分', { range: rangeText })
    : t('{range} · 按精细时段细分', { range: rangeText })
  return { cells, ticks, subtitle }
}

function buildFromDailyList(
  days: StatsDay[],
  metric: HeatmapMetric,
  subtitle: string,
): PowertoolsGridView | null {
  if (!days.length) return null
  const firstDate = parseYmd(days[0].date)
  const padFront = firstDate ? firstDate.getDay() : 0
  const totalsOf = (day: StatsDay) => {
    const coverage = coverageOf(day)
    return {
      requests: Number(day.requests) || 0,
      tokens: Number(day.tokens ?? day.totalTokens) || 0,
      costUsd: Number(day.costUsd) || 0,
      credit: creditValue(day.credit),
      creditKnown: coverage.known,
      creditMissing: coverage.missing,
    }
  }
  const max = days.reduce((peak, day) => Math.max(peak, metricOf(metric, totalsOf(day))), 0)

  const cells: HeatmapCell[] = []
  for (let i = 0; i < padFront; i += 1) {
    cells.push({ key: `pad-start-${i}`, label: '', requests: 0, tokens: 0, costUsd: 0, credit: null, creditKnown: 0, creditMissing: 0, level: 0, pad: true })
  }
  for (const day of days) {
    const totals = totalsOf(day)
    const dateStr = String(day.date || '')
    const unknown = metric === 'credit' && totals.requests > 0 && totals.credit == null
    cells.push({
      key: dateStr || `day-${cells.length}`,
      label: dateStr ? `${dayLabel(dateStr)} · ${dateStr}` : '',
      ...totals,
      level: unknown ? 0 : quantize(metricOf(metric, totals), max),
      unknown,
    })
  }
  while (cells.length % 7 !== 0) {
    cells.push({ key: `pad-end-${cells.length}`, label: '', requests: 0, tokens: 0, costUsd: 0, credit: null, creditKnown: 0, creditMissing: 0, level: 0, pad: true })
  }

  const lastIdx = days.length - 1
  const tickPos = [0, Math.floor(lastIdx * 0.25), Math.floor(lastIdx * 0.5), Math.floor(lastIdx * 0.75), lastIdx]
  const ticks = tickPos.map(idx => {
    const d = parseYmd(days[idx]?.date)
    return d ? fmtMonthDay(d) : String(days[idx]?.date || '')
  })
  return { cells, ticks, subtitle }
}

/** 构造「跟随筛选」或「按天(1年)」的 Powertools 53×7 网格视图 */
export function buildPowertoolsGrid(
  summary: StatsSummary | null,
  granularity: 'auto' | 'day',
  metric: HeatmapMetric,
): PowertoolsGridView | null {
  if (!summary) return null
  // 积分口径只认按天聚合（heatmapRange 分桶没有 credit 字段），回落到按天列表。
  if (metric !== 'credit' && granularity === 'auto' && summary.heatmapRange && summary.heatmapRange.slots > 0) {
    return buildFromRangeSlots(summary.heatmapRange, summary.range, metric)
  }
  const days = Array.isArray(summary.heatmap) ? summary.heatmap : []
  if (granularity === 'auto' && summary.range !== 'all' && Array.isArray(summary.dailyTrend) && summary.dailyTrend.length > 0 && summary.dailyTrend.length < 365) {
    // 明细不可用（如已关闭请求日志）时，用按天趋势兜底呈现所选区间
    const rangeText = (summary.range && RANGE_LABEL[summary.range]) || t('所选区间')
    return buildFromDailyList(summary.dailyTrend, metric, t('{range} · 按天汇总', { range: rangeText }))
  }
  return buildFromDailyList(days, metric, t('近 1 年 · 按天（每列 1 周）'))
}

function accumulateBucketCredit(
  target: ReturnType<typeof emptyTotals>,
  item: { requests?: number; credit?: number | null; creditKnownRequests?: number; creditMissingRequests?: number },
): void {
  const credit = creditValue(item.credit)
  const cov = coverageOf(item)
  if (credit != null) {
    target.credit = (target.credit ?? 0) + credit
  }
  if (!cov.unknown) {
    target.creditKnown += cov.known
    target.creditMissing += cov.missing
  } else {
    const reqs = Math.max(0, Number(item.requests) || 0)
    if (credit != null) target.creditKnown += reqs || 1
    else target.creditMissing += reqs
  }
}

/** 构造「按周」跨年矩阵（每年 1 行 × 52 周） */
export function buildWeeklyMatrix(summary: StatsSummary | null, metric: HeatmapMetric): YearRowView[] {
  if (!summary) return []
  const now = new Date()
  const currentYear = now.getFullYear()
  const currentWeek = Math.min(52, Math.floor(dayOfYear(now) / 7) + 1)

  const map = new Map<string, ReturnType<typeof emptyTotals>>()
  const years = new Set<number>()

  const sourceWeeks: HeatmapWeek[] = Array.isArray(summary.heatmapWeeks) && summary.heatmapWeeks.length > 0
    ? summary.heatmapWeeks
    : (Array.isArray(summary.heatmap) ? summary.heatmap : []).reduce<HeatmapWeek[]>((acc, day) => {
      const d = parseYmd(day.date)
      if (!d) return acc
      const reqs = Number(day.requests) || 0
      const toks = Number(day.tokens ?? day.totalTokens) || 0
      const cost = Number(day.costUsd) || 0
      const credit = creditValue(day.credit)
      if (!reqs && !toks && !cost && credit == null) return acc
      acc.push({
        year: d.getFullYear(),
        week: Math.min(52, Math.floor(dayOfYear(d) / 7) + 1),
        requests: reqs,
        tokens: toks,
        costUsd: cost,
        credit,
        creditKnownRequests: day.creditKnownRequests,
        creditMissingRequests: day.creditMissingRequests,
      })
      return acc
    }, [])

  for (const item of sourceWeeks) {
    const y = Number(item.year)
    const w = Math.min(52, Math.max(1, Number(item.week)))
    if (!Number.isFinite(y) || y < 2000) continue
    years.add(y)
    const key = `${y}-${w}`
    const prev = map.get(key) ?? emptyTotals()
    prev.requests += Number(item.requests) || 0
    prev.tokens += Number(item.tokens) || 0
    prev.costUsd += Number(item.costUsd) || 0
    accumulateBucketCredit(prev, item)
    map.set(key, prev)
  }

  years.add(currentYear)
  const minYear = Math.min(...years)
  const maxYear = Math.max(...years)
  const yearList: number[] = []
  for (let y = minYear; y <= maxYear; y += 1) yearList.push(y)

  let max = 0
  for (const entry of map.values()) max = Math.max(max, metricOf(metric, entry))

  return yearList.map(year => {
    const cells: HeatmapCell[] = []
    for (let w = 1; w <= 52; w += 1) {
      const future = year > currentYear || (year === currentYear && w > currentWeek)
      const val = map.get(`${year}-${w}`) ?? emptyTotals()
      const unknown = metric === 'credit' && val.requests > 0 && val.credit == null
      cells.push({
        key: `${year}-W${pad2(w)}`,
        label: t('{year} 年第 {week} 周', { year, week: w }),
        ...val,
        level: future || unknown ? 0 : quantize(metricOf(metric, val), max),
        unknown,
        future,
      })
    }
    return { year, cells }
  })
}

/** 构造「按月」跨年色块矩阵（每年 1 行 × 12 月） */
export function buildMonthlyMatrix(summary: StatsSummary | null, metric: HeatmapMetric): YearRowView[] {
  if (!summary) return []
  const now = new Date()
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth() + 1

  const map = new Map<string, ReturnType<typeof emptyTotals>>()
  const years = new Set<number>()

  const sourceMonths: HeatmapMonth[] = Array.isArray(summary.heatmapMonths) && summary.heatmapMonths.length > 0
    ? summary.heatmapMonths
    : (Array.isArray(summary.heatmap) ? summary.heatmap : []).reduce<HeatmapMonth[]>((acc, day) => {
      const d = parseYmd(day.date)
      if (!d) return acc
      const reqs = Number(day.requests) || 0
      const toks = Number(day.tokens ?? day.totalTokens) || 0
      const cost = Number(day.costUsd) || 0
      const credit = creditValue(day.credit)
      if (!reqs && !toks && !cost && credit == null) return acc
      acc.push({
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        requests: reqs,
        tokens: toks,
        costUsd: cost,
        credit,
        creditKnownRequests: day.creditKnownRequests,
        creditMissingRequests: day.creditMissingRequests,
      })
      return acc
    }, [])

  for (const item of sourceMonths) {
    const y = Number(item.year)
    const m = Math.min(12, Math.max(1, Number(item.month)))
    if (!Number.isFinite(y) || y < 2000) continue
    years.add(y)
    const key = `${y}-${m}`
    const prev = map.get(key) ?? emptyTotals()
    prev.requests += Number(item.requests) || 0
    prev.tokens += Number(item.tokens) || 0
    prev.costUsd += Number(item.costUsd) || 0
    accumulateBucketCredit(prev, item)
    map.set(key, prev)
  }

  years.add(currentYear)
  const minYear = Math.min(...years)
  const maxYear = Math.max(...years)
  const yearList: number[] = []
  for (let y = minYear; y <= maxYear; y += 1) yearList.push(y)

  let max = 0
  for (const entry of map.values()) max = Math.max(max, metricOf(metric, entry))

  return yearList.map(year => {
    const cells: HeatmapCell[] = []
    for (let m = 1; m <= 12; m += 1) {
      const future = year > currentYear || (year === currentYear && m > currentMonth)
      const val = map.get(`${year}-${m}`) ?? emptyTotals()
      const unknown = metric === 'credit' && val.requests > 0 && val.credit == null
      cells.push({
        key: `${year}-${pad2(m)}`,
        label: t('{year} 年 {month} 月', { year, month: m }),
        ...val,
        level: future || unknown ? 0 : quantize(metricOf(metric, val), max),
        unknown,
        future,
      })
    }
    return { year, cells }
  })
}

export function formatMonthCellText(
  metric: HeatmapMetric,
  cell: HeatmapCell,
  currency: 'usd' | 'cny',
  exchangeRate: number,
): string {
  if (metric === 'credit') {
    if (cell.unknown || cell.credit == null) return '—'
    if (!(cell.credit > 0)) return '—'
    return formatCredit(cell.credit)
  }
  const value = metricOf(metric, cell)
  if (!(value > 0)) return '—'
  if (metric === 'cost') return formatCost(cell.costUsd, currency, exchangeRate)
  return formatTokens(Math.round(value))
}
