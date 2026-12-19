/* Agent2API · 报表数据契约、读数口径与热力图布局 */

import { t } from '../i18n'
import { creditCoverage, creditValue, formatCredit as formatCreditText, type CreditUsage } from '../../../ui-shared/credit-usage'
export { creditValue } from '../../../ui-shared/credit-usage'
import { DATE_RANGES, readCustomRange as readDates, saveCustomRange as saveDates, type CustomDates } from '../../../ui-shared/date-range'
export { dayKey, defaultCustomRange, DAY_KEY_RE } from '../../../ui-shared/date-range'

/* ─── 数据形状（后端 /api/stats/summary，字段都可缺省） ─── */

/** 报表的用量口径。三档读数互不冒充：请求数不写进 tokens，积分未知不当 0。 */
export type MetricKind = 'tokens' | 'requests' | 'credit'
export type CreditCounters = {
  /** 上游上报的积分；null / 缺省 = 这一行没有可信读数（不是 0） */
  credit?: number | null
  /** 已结束生产请求里有积分读数的条数 */
  creditKnownRequests?: number
  /** 已结束生产请求里缺少积分读数的条数（失败无读数也算） */
  creditMissingRequests?: number
}

export type StatsUsage = CreditCounters & {
  requests?: number; success?: number | null; failures?: number | null; totalTokens?: number
  successRate?: number | null; promptTokens?: number | null; completionTokens?: number | null
  cacheReadTokens?: number | null; cacheRate?: number | null; tokenDetailsComplete?: boolean
  costUsd?: number; unpricedRequests?: number
}
export type StatsSlice = StatsUsage & {
  id?: string; model?: string; label?: string; filterValue?: string
  tokens?: number; source?: string
}
export type StatsDay = StatsUsage & {
  date?: string; tokens?: number
  models?: StatsSlice[]; clients?: StatsSlice[]; apiKeys?: StatsSlice[]
  providers?: StatsSlice[]; accounts?: StatsSlice[]
}
export type StatsHour = StatsUsage & {
  hour?: string; rate?: number; hitTokens?: number; inputTokens?: number
  tokensPerSec?: number | null; speedDecodeTokens?: number; speedDecodeMs?: number; speedSamples?: number
  models?: StatsSlice[]
}
/** 排行 / 环形图共用的一条：模型维度用 model 当身份，提供商与账号维度用 id */
export type StatsGroup = CreditCounters & {
  id?: string; label?: string; model?: string
  provider?: string; providerLabel?: string
  requests?: number; success?: number; failures?: number; totalTokens?: number; tokens?: number
  successRate?: number | null; promptTokens?: number | null; completionTokens?: number | null
  cacheReadTokens?: number | null; cacheRate?: number | null; lastUsedAt?: number | null
  tokenDetailsComplete?: boolean
  costUsd?: number; unpricedRequests?: number
  source?: string; filterValue?: string; state?: 'enabled' | 'disabled' | 'deleted'
  mergedSources?: string[]
}
export type StatsOverview = StatsUsage & {
  successful?: number; tokens?: number; activeDays?: number; streak?: number
  topModel?: { model?: string; tokens?: number; percentage?: number } | null
}
export type CacheRateWindow = { inputTokens?: number; hitTokens?: number; rate?: number }
export type HeatmapRangeBucket = {
  i: number
  requests?: number
  tokens?: number
  costUsd?: number
  credit?: number | null
}
export type HeatmapRangeData = {
  startMs: number
  endMs: number
  slots: number
  buckets: HeatmapRangeBucket[]
}
export type HeatmapWeek = CreditCounters & {
  year: number
  week: number
  requests?: number
  tokens?: number
  costUsd?: number
}
export type HeatmapMonth = CreditCounters & {
  year: number
  month: number
  requests?: number
  tokens?: number
  costUsd?: number
}
export type StatsSummary = {
  range?: string; startDate?: string; endDate?: string
  origin?: string; hasLocalDirect?: boolean
  currency?: 'usd' | 'cny'; exchangeRate?: number
  fx?: { rate: number; updatedAt: number; stale: boolean; fallback: boolean }
  overview?: StatsOverview
  providers?: StatsGroup[]
  accounts?: StatsGroup[]
  models?: StatsGroup[]
  clients?: StatsGroup[]
  clientIps?: StatsGroup[]
  apiKeys?: StatsGroup[]
  apiKeyDetail?: (CreditCounters & { filterValue?: string; label?: string; requests?: number; totalTokens?: number; costUsd?: number; unpricedRequests?: number; detailsComplete?: boolean; clients?: StatsGroup[]; models?: StatsGroup[] }) | null
  clientDetail?: (CreditCounters & { id?: string; label?: string; requests?: number; totalTokens?: number; costUsd?: number; unpricedRequests?: number; apiKeysComplete?: boolean; modelsComplete?: boolean; apiKeys?: StatsGroup[]; models?: StatsGroup[] }) | null
  heatmap?: StatsDay[]
  heatmapRange?: HeatmapRangeData | null
  heatmapWeeks?: HeatmapWeek[]
  heatmapMonths?: HeatmapMonth[]
  cacheRates?: Record<string, CacheRateWindow>
  cacheTrend24h?: StatsHour[]
  dailyTrend?: StatsDay[]
}

/* ─── 时间范围（档位与后端白名单逐字一致） ─── */

export const RANGES: readonly string[] = DATE_RANGES
export const DEFAULT_RANGE = '7'
export const CUSTOM_RANGE = 'custom'
export const RANGE_KEY = 'workbuddy-desktop-report-range'
export const CUSTOM_RANGE_KEY = 'workbuddy-desktop-report-custom-range'
export const RANGE_LABEL: Record<string, string> = {
  today: t('今天'), yesterday: t('昨天'), 7: t('近 7 天'), 30: t('近 30 天'), month: t('本月'),
  all: t('全部'), custom: t('自定义区间'),
}
export const RANGE_OPTION_LABEL: Record<string, string> = {
  today: t('今天'), yesterday: t('昨天'), 7: t('7 天'), 30: t('30 天'), month: t('本月'),
  all: t('全部'), custom: t('自定义'),
}

/** 只有明确存过合法值才采纳；无值 / 读取抛错 / 值被改坏都回落默认的 7 天 */
export function readRange(): string {
  try {
    const saved = localStorage.getItem(RANGE_KEY)
    return saved !== null && RANGES.includes(saved) ? saved : DEFAULT_RANGE
  } catch {
    return DEFAULT_RANGE
  }
}

export type CustomRange = CustomDates

export function readCustomRange(): CustomRange {
  return readDates(CUSTOM_RANGE_KEY)
}

export function saveCustomRange(range: CustomRange): void {
  saveDates(CUSTOM_RANGE_KEY, range)
}

export const WEEKDAY_ROWS: readonly (readonly [number, string])[] = [[0, t('一')], [2, t('三')], [4, t('五')]]

/* ─── 读数口径 ─────────────────────────────── */

type UnitsBridge = {
  formatInt?: (value: unknown) => string
  formatTokens?: (value: unknown) => string
  formatAxis?: (value: number, max: number) => string
}

function units(): UnitsBridge {
  return (window as unknown as { wbUnits?: UnitsBridge }).wbUnits || {}
}

export function formatInt(value: unknown): string {
  const api = units()
  return api.formatInt ? api.formatInt(value) : (Number(value) || 0).toLocaleString('zh-CN')
}

/** 每次调用都读单位桥，设置页切换中文量级 / 英文缩写后整页口径保持一致。 */
export function formatTokens(value: unknown): string {
  const api = units()
  return api.formatTokens ? api.formatTokens(value) : String(Number(value) || 0)
}

export function axisText(value: number, max: number): string {
  const api = units()
  return api.formatAxis ? api.formatAxis(value, max) : String(value)
}

/** 积分读数带小数（上游实测 0.03～0.31），最多保留 8 位且裁掉尾零；null 给「—」。 */
export function formatCredit(value: unknown): string {
  return formatCreditText(value)
}

/* ─── 用量口径 ─────────────────────────────── */

export function metricLabel(metric: MetricKind): string {
  if (metric === 'credit') return t('总积分消耗')
  if (metric === 'requests') return t('总请求数')
  return t('总 Token')
}

export function metricShortLabel(metric: MetricKind): string {
  if (metric === 'credit') return t('积分')
  if (metric === 'requests') return t('请求数')
  return t('Token')
}

/** 通用读数：credit 的 null 必须原样保留，不能经 Number(null) 变成 0。 */
export function metricValue(
  row: { tokens?: number; totalTokens?: number; requests?: number; credit?: number | null } | undefined,
  metric: MetricKind,
): number | null {
  if (metric === 'credit') return creditValue(row?.credit)
  if (metric === 'requests') return Number(row?.requests) || 0
  return Number(row?.totalTokens ?? row?.tokens) || 0
}

export function metricText(value: number | null | undefined, metric: MetricKind): string {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  if (metric === 'credit') return formatCredit(value)
  if (metric === 'requests') return formatInt(value)
  return formatTokens(value)
}

/** 曲线纵轴：积分保留小数，请求数是整数，Token 沿用设置页的量级口径。 */
export function metricAxisText(value: number, max: number, metric: MetricKind): string {
  if (metric === 'credit') return formatCredit(value)
  if (metric === 'requests') return formatInt(value)
  return axisText(value, max)
}

export type CoverageState = {
  known: number; missing: number; total: number; partial: boolean
  /** 后端没给覆盖字段（旧响应）：覆盖情况不可判断，不等于读数未知 */
  unknown: boolean
  /** 这一行的积分读数本身未知（creditValue(row.credit) === null） */
  readingUnknown: boolean
}

/**
 * 覆盖口径统一从 credit-usage 取。注意 `creditCoverage.unknown` 只表示
 * 覆盖字段缺失；**读数**是否未知必须另看 `creditValue(row.credit) === null`。
 * 旧响应没有计数时只把分母补到 requests，不猜 known / missing。
 */
export function coverageOf(row: (CreditUsage & { requests?: number }) | undefined): CoverageState {
  const base = creditCoverage((row || {}) as CreditUsage)
  const requests = Math.max(0, Number(row?.requests) || 0)
  const known = Math.max(0, Number(base.known) || 0)
  const missing = Math.max(0, Number(base.missing) || 0)
  let total = Math.max(0, Number(base.total) || 0)
  if (total === 0 && known + missing > 0) total = known + missing
  if (base.unknown && total === 0 && requests > 0) total = requests
  return {
    known, missing, total,
    partial: !base.unknown && known > 0 && missing > 0,
    unknown: base.unknown,
    readingUnknown: creditValue(row?.credit) === null,
  }
}

/** 覆盖状态直接出文案：覆盖不可用、读数未知、partial、全已知分别说清。 */
export function coverageTextOf(state: CoverageState): string {
  if (state.unknown) {
    return state.readingUnknown && state.total > 0
      ? t('{n} 次已结束请求缺少积分读数（覆盖情况不可用）', { n: formatInt(state.total) })
      : t('积分读数的覆盖情况不可用')
  }
  if (!state.total) return t('所选范围内还没有请求')
  if (state.readingUnknown || state.known === 0) {
    return t('{n} 次已结束请求缺少积分读数', { n: formatInt(state.missing || state.total) })
  }
  if (state.partial) {
    return t('已知 {known} 次请求的积分 · 另有 {missing} 次缺少读数', {
      known: formatInt(state.known), missing: formatInt(state.missing),
    })
  }
  return t('{n} 次已结束请求均有积分读数', { n: formatInt(state.known) })
}

export function creditCoverageText(row: (CreditUsage & { requests?: number }) | undefined): string {
  return coverageTextOf(coverageOf(row))
}

export type UsageEmptyState = 'none' | 'no-requests' | 'known-zero' | 'unknown'

/** 无请求 / 有请求但已知为零 / 有请求但读数未知，三种空态分开。 */
export function usageEmptyState(list: StatsSlice[] | undefined, metric: MetricKind, requests?: number): UsageEmptyState {
  const rows = Array.isArray(list) ? list : []
  const totalRequests = requests != null
    ? Math.max(0, Number(requests) || 0)
    : rows.reduce((sum, item) => sum + (Number(item?.requests) || 0), 0)
  const knownValues = rows.map(item => metricValue(item, metric)).filter((value): value is number => value != null)
  if (totalRequests === 0 && !knownValues.some(value => value > 0)) return 'no-requests'
  if (metric !== 'credit') {
    return knownValues.some(value => value > 0) ? 'none' : 'known-zero'
  }
  if (knownValues.some(value => value > 0)) return 'none'
  return knownValues.length ? 'known-zero' : 'unknown'
}

/** 无请求 / 已知为零 / 读数未知三种空态，各自给不同的说明。 */
export function metricEmptyText(list: StatsGroup[] | undefined, metric: MetricKind, fallback: string): string {
  const state = usageEmptyState(list, metric)
  if (state === 'no-requests') return t('所选范围内还没有请求记录')
  if (state === 'unknown') return t('所选范围内有请求，但缺少积分读数')
  if (state === 'known-zero') {
    return metric === 'credit'
      ? t('已结束请求的积分读数均为 0')
      : t('所选范围内的{metric}为 0', { metric: metricShortLabel(metric) })
  }
  return fallback
}

/** 后端 rate 是比值而非百分数，且合法地可能超过 1。 */
export function formatPercent(rate: unknown): string {
  return `${((Number(rate) || 0) * 100).toFixed(1)}%`
}

/** 流式输出速度（口径与请求日志 `request-speed.ts` 一致：≥ 100 取整，其余保留 1 位小数）。 */
export function formatSpeedRate(rate: unknown): string {
  const numeric = Number(rate)
  if (!Number.isFinite(numeric) || numeric <= 0) return '—'
  const text = numeric >= 100 ? String(Math.round(numeric)) : numeric.toFixed(1)
  return `${text} tok/s`
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function textWidth(text: string): number {
  return [...text].reduce((sum, ch) => sum + (/[\u2e80-\u9fff]/.test(ch) ? 9.7 : 5.4), 0)
}

/** YYYY-MM-DD 按本地零点解析，避免 UTC 解析改变星期与日界线。 */
export function parseDay(key: unknown): Date {
  const [y, m, d] = String(key || '').split('-').map(Number)
  return new Date(y || 1970, (m || 1) - 1, d || 1)
}

const WEEKDAY_TEXT: readonly string[] = [t('日'), t('一'), t('二'), t('三'), t('四'), t('五'), t('六')]

export function dayLabel(key: unknown): string {
  const date = parseDay(key)
  return t('{m}月{d}日 周{wd}', {
    m: date.getMonth() + 1, d: date.getDate(), wd: WEEKDAY_TEXT[date.getDay()],
  })
}

export function hourText(key: unknown): string {
  const time = String(key || '').slice(11, 13)
  return time ? `${time}:00` : '—'
}

/* ─── 纵轴刻度 ─────────────────────────────── */

const STEP_LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

function niceStep(value: number): number {
  if (!(value > 0)) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const norm = value / pow
  const step = STEP_LADDER.find(item => item >= norm - 1e-9) ?? 10
  return step * pow
}

/** 先选好读的步长再乘四段，避免峰值四等分后产生难读的刻度。 */
export function axisMax(peak: number): number {
  return niceStep(peak / 4) * 4
}

/* ─── 板块一：统计概览 ────────────────────── */

export type OverviewCell = {
  key: string; label: string; value: string; sub: string; mono: boolean
  /** 积分卡的三种状态：known 紫、partial 紫、unknown 灰 */
  creditState?: 'known' | 'partial' | 'unknown'
}

/**
 * 概览始终把三档用量都摆出来，但选中的口径排第一：这样切口径时读数含义
 * 立刻落在视线起点，同时不丢掉另外两档的上下文。积分卡永远带覆盖说明。
 */
export function overviewCells(
  overview: StatsOverview | undefined, range: string, days: number, metric: MetricKind = 'tokens',
): OverviewCell[] {
  const data = overview || {}
  const top = data.topModel
  const requests = Number(data.requests) || 0
  const successful = Number(data.successful) || 0
  // 请求数为 0 时成功率没有意义（0/0），给破折号而不是 0%
  const successRate = requests ? `${((successful / requests) * 100).toFixed(1)}%` : '—'
  const coverage = coverageOf({ ...data, requests })

  const usage: Record<MetricKind, OverviewCell> = {
    tokens: { key: 'tokens', label: t('总 Token'), value: formatTokens(data.tokens), sub: t('输入 + 输出'), mono: false },
    requests: { key: 'requests', label: t('总请求数'), value: formatInt(requests), sub: RANGE_LABEL[range] || '', mono: false },
    credit: {
      key: 'credit', label: t('总积分消耗'), value: formatCredit(data.credit),
      sub: creditCoverageText({ ...data, requests }), mono: false,
      creditState: creditValue(data.credit) === null ? 'unknown' : coverage.partial ? 'partial' : 'known',
    },
  }
  const order: MetricKind[] = metric === 'tokens'
    ? ['tokens', 'credit', 'requests']
    : metric === 'requests' ? ['requests', 'credit', 'tokens'] : ['credit', 'requests', 'tokens']

  const cells: OverviewCell[] = [
    ...order.map(item => usage[item]),
    { key: 'successful', label: t('成功请求数'), value: formatInt(successful), sub: t('成功率 {rate}', { rate: successRate }), mono: false },
    { key: 'activeDays', label: t('活跃天数'), value: formatInt(data.activeDays), sub: t('区间共 {n} 天', { n: days }), mono: false },
    { key: 'streak', label: t('当前连续天数'), value: formatInt(data.streak), sub: t('含今天在内往前数'), mono: false },
  ]
  cells.push(top
    ? {
      key: 'topModel', label: t('Top 模型'), value: String(top.model ?? ''),
      sub: t('{tokens} tokens · 占 {pct}', { tokens: formatTokens(top.tokens), pct: formatPercent(top.percentage) }),
      mono: true,
    }
    : { key: 'topModel', label: t('Top 模型'), value: '—', sub: t('所选范围内还没有模型用量'), mono: false })
  return cells
}

/* ─── 板块二：Top 提供商 / Top 账号排行 ────── */

export type RankRowView = {
  key: string; id: string; name: string
  provider?: string; providerLabel?: string
  full: string; tip: string
  value: number | null
  valueText: string; percentText: string; barWidth: string
  /** 兼容旧调用：Token 口径下与 valueText 相同 */
  tokensText: string
  unknown: boolean; partial: boolean; coverageText: string
  costUsd: number; unpricedRequests: number
  mergedSources?: string[]
}

/** 身份键：优先 id / filterValue / model，**绝不**用展示名代替。 */
export function groupIdentity(item: StatsGroup | undefined): string {
  const raw = item?.filterValue ?? item?.id ?? item?.model ?? ''
  return String(raw).trim() || '__unknown__'
}

function groupName(item: StatsGroup | undefined): string {
  return String(item?.label ?? item?.model ?? item?.id ?? '').trim() || t('未知')
}

/**
 * null 表示契约没有这一维；空数组表示这个区间没有用量。
 * 默认 Token 与旧调用完全兼容；credit 口径下已知 0 与未知行都保留，未知排最后。
 */
export function rankRows(list: StatsGroup[] | undefined, metric: MetricKind = 'tokens'): RankRowView[] | null {
  if (!Array.isArray(list)) return null

  const rows = list.map(item => {
    const id = groupIdentity(item)
    const name = groupName(item)
    const value = metricValue(item, metric)
    const coverage = coverageOf(item)
    const unknown = metric === 'credit' && value == null
    return { item, id, name, value, coverage, unknown }
  }).filter(row => {
    if (metric === 'credit') return true
    return (row.value ?? 0) > 0
  })

  if (!rows.length) return []

  const knownTotal = rows.reduce((sum, row) => sum + (row.unknown ? 0 : row.value ?? 0), 0)
  const total = metric === 'credit'
    ? knownTotal
    : rows.reduce((sum, row) => sum + (row.value ?? 0), 0)
  const share = (value: number) => (total ? (value / total) * 100 : 0)

  const ordered = [...rows].sort((left, right) => {
    if (left.unknown !== right.unknown) return left.unknown ? 1 : -1
    const diff = (right.value ?? 0) - (left.value ?? 0)
    return diff || left.id.localeCompare(right.id)
  })

  return ordered.map(row => {
    const name = row.name
    const full = row.id && row.id !== name && row.id !== '__unknown__'
      ? t('{name}（{id}）', { name, id: row.id })
      : name
    const valueText = metricText(row.value, metric)
    const percent = row.unknown ? null : share(row.value ?? 0)
    const percentText = percent == null ? '—' : `${percent.toFixed(1)}%`
    const coverageText = metric === 'credit' ? creditCoverageText({ ...row.item }) : ''
    let tip: string
    if (metric === 'credit') {
      tip = row.unknown
        ? t('{name}：积分读数未知 · {n} 次已结束请求', { name: full, n: formatInt(row.coverage.total) })
        : t('{name}：{credit} 积分 · 占已知 {pct}%', { name: full, credit: valueText, pct: (percent ?? 0).toFixed(1) })
      if (row.coverage.missing > 0) {
        tip += ` · ${t('另有 {n} 次缺少读数', { n: formatInt(row.coverage.missing) })}`
      }
    } else if (metric === 'requests') {
      tip = t('{name}：{n} 次请求 · 占 {pct}%', { name: full, n: valueText, pct: (percent ?? 0).toFixed(1) })
    } else {
      tip = t('{name}：{tokens} tokens · 占 {pct}%', { name: full, tokens: valueText, pct: (percent ?? 0).toFixed(1) })
    }
    if (row.item.mergedSources) {
      tip = t('{base} · 已合并：{sources}', { base: tip, sources: row.item.mergedSources.join('、') })
    }
    return {
      key: row.id,
      id: row.id === '__unknown__' ? '' : row.id,
      name,
      provider: row.item.provider || undefined,
      providerLabel: row.item.providerLabel || undefined,
      full,
      tip,
      value: row.value,
      valueText,
      tokensText: valueText,
      percentText,
      barWidth: `${(percent ?? 0).toFixed(1)}%`,
      unknown: row.unknown,
      partial: row.coverage.partial,
      coverageText,
      costUsd: Number(row.item.costUsd) || 0,
      unpricedRequests: Number(row.item.unpricedRequests) || 0,
      mergedSources: row.item.mergedSources,
    }
  })
}

export function rankTotalText(list: StatsGroup[], metric: MetricKind = 'tokens'): string {
  if (metric === 'credit') {
    const hasKnown = list.some(item => item?.creditKnownRequests != null)
    const hasMissing = list.some(item => item?.creditMissingRequests != null)
    const coverage = coverageOf({
      requests: list.reduce((sum, item) => sum + (Number(item?.requests) || 0), 0),
      creditKnownRequests: hasKnown
        ? list.reduce((sum, item) => sum + (Number(item?.creditKnownRequests) || 0), 0) : undefined,
      creditMissingRequests: hasMissing
        ? list.reduce((sum, item) => sum + (Number(item?.creditMissingRequests) || 0), 0) : undefined,
      credit: list.some(item => creditValue(item?.credit) != null)
        ? list.reduce((sum, item) => sum + (creditValue(item?.credit) ?? 0), 0)
        : null,
    })
    const knownValues = list.map(item => creditValue(item?.credit)).filter((value): value is number => value != null)
    const amount = knownValues.length
      ? formatCredit(knownValues.reduce((sum, value) => sum + value, 0))
      : '—'
    if (coverage.missing > 0) {
      return t('已知 {credit} 积分 · {missing} 次缺少读数', {
        credit: amount, missing: formatInt(coverage.missing),
      })
    }
    return t('{credit} 积分', { credit: amount })
  }
  if (metric === 'requests') {
    return t('{n} 次请求', {
      n: formatInt(list.reduce((sum, item) => sum + (Number(item?.requests) || 0), 0)),
    })
  }
  return `${formatTokens(list.reduce(
    (sum, item) => sum + (Number(item?.totalTokens ?? item?.tokens) || 0), 0))} tokens`
}

/* ─── 板块三：用量环形图（模型 / 提供商）──── */

export const SLICE_COLORS: readonly string[] = Array.from({ length: 16 }, (_, index) => `var(--report-slice-${index + 1})`)
export const TIP_DOT_FALLBACK = 'var(--chart-other)'

export const DONUT_THRESHOLDS = [0.1, 0.5, 1, 2, 3, 5] as const
export type DonutSettings = { enabled: boolean; threshold: number }
export const DEFAULT_DONUT_SETTINGS: DonutSettings = { enabled: true, threshold: 1 }

export type DonutDatum = {
  key: string; name: string; fill: string; tip: string
  value: number; tokens: number; requests: number; percentage: number
  unknown: boolean; partial: boolean; coverageText: string
  members?: DonutDatum[]
  mergedSources?: string[]
}
export type DonutView = {
  size: number; data: DonutDatum[]; rows: DonutDatum[]; total: number; totalText: string; count: number
  totalLabel: string; metric: MetricKind; coverageText: string
  knownRequests: number; missingRequests: number
}

export function formatUsagePercent(rate: number): string {
  return rate > 0 && rate < 0.001 ? '<0.1%' : formatPercent(rate)
}

type UsageRow = {
  id: string; name: string; tokens: number; requests: number
  value: number | null; coverage: CoverageState; mergedSources?: string[]
}

/** 全范围行（不按当前指标过滤）：颜色与堆叠顺序只认这一份。 */
function canonicalUsageRows(list: StatsGroup[] | undefined): UsageRow[] {
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      id: groupIdentity(item),
      name: groupName(item),
      tokens: Number(item?.totalTokens ?? item?.tokens) || 0,
      requests: Number(item?.requests) || 0,
      value: null,
      coverage: coverageOf(item),
    }))
    .sort((left, right) => right.tokens - left.tokens
      || right.requests - left.requests
      || left.id.localeCompare(right.id))
}

/** 当前指标下可画的已知正数行；积分 unknown / 已知 0 不进扇形。 */
function usageGroups(list: StatsGroup[] | undefined, metric: MetricKind): UsageRow[] {
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      id: groupIdentity(item),
      name: groupName(item),
      tokens: Number(item?.totalTokens ?? item?.tokens) || 0,
      requests: Number(item?.requests) || 0,
      value: metricValue(item, metric),
      coverage: coverageOf(item),
      mergedSources: Array.isArray(item?.mergedSources) && item.mergedSources.length > 1 ? item.mergedSources : undefined,
    }))
    .filter(item => {
      if (metric === 'credit') return item.value != null && item.value > 0
      return (item.value ?? 0) > 0
    })
    .sort((left, right) => (right.value ?? 0) - (left.value ?? 0)
      || right.tokens - left.tokens
      || left.id.localeCompare(right.id))
}

/** 环形图、堆叠柱与悬停读数按同一份**全范围 Token 排名**分色，切指标/筛选都不重排。 */
export function modelColorMap(list: StatsGroup[] | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of canonicalUsageRows(list)) {
    if (map.has(item.id)) continue
    map.set(item.id, SLICE_COLORS[map.size % SLICE_COLORS.length])
  }
  return map
}

/** 同名不同身份的行在展示时补 id 后缀，但数据与颜色始终按身份分开。 */
function uniqueNames(rows: UsageRow[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.name, (counts.get(row.name) || 0) + 1)
  const names = new Map<string, string>()
  for (const row of rows) {
    const suffix = (counts.get(row.name) || 0) > 1 && row.id !== '__unknown__'
      ? ` · ${row.id.replace(/^key:/, '')}` : ''
    names.set(row.id, `${row.name}${suffix}`)
  }
  return names
}

export function donutView(
  list: StatsGroup[] | undefined, unknownLabel: string,
  settings: DonutSettings = DEFAULT_DONUT_SETTINGS, metric: MetricKind = 'tokens',
): DonutView | null {
  const rows = usageGroups(list, metric)
  if (!rows.length) return null
  const total = rows.reduce((sum, item) => sum + (item.value ?? 0), 0)
  if (!total) return null
  const colors = modelColorMap(list)
  const names = uniqueNames(rows)
  const coverage = coverageOf({
    requests: (Array.isArray(list) ? list : []).reduce((sum, item) => sum + (Number(item?.requests) || 0), 0),
    creditKnownRequests: list?.some(item => item?.creditKnownRequests != null)
      ? list.reduce((sum, item) => sum + (Number(item?.creditKnownRequests) || 0), 0) : undefined,
    creditMissingRequests: list?.some(item => item?.creditMissingRequests != null)
      ? list.reduce((sum, item) => sum + (Number(item?.creditMissingRequests) || 0), 0) : undefined,
    credit: list?.some(item => creditValue(item?.credit) != null)
      ? list.reduce((sum, item) => sum + (creditValue(item?.credit) ?? 0), 0) : null,
  })
  const tip = (name: string, value: number | null, requests: number, mergedSources?: string[]) => {
    const base = t('{name} · {value} · {n} 次请求 · {pct}', {
      name,
      value: metric === 'credit'
        ? t('{credit} 积分', { credit: metricText(value, metric) })
        : metric === 'requests'
          ? t('{n} 次请求', { n: metricText(value, metric) })
          : t('{tokens} tokens', { tokens: metricText(value, metric) }),
      n: formatInt(requests), pct: formatUsagePercent(value != null && total ? value / total : 0),
    })
    return mergedSources ? t('{base} · 已合并：{sources}', { base, sources: mergedSources.join('、') }) : base
  }
  const data = rows.map((item, index): DonutDatum => {
    const name = names.get(item.id) || item.name || unknownLabel
    const value = item.value ?? 0
    const percentage = value / total
    return {
      key: item.id, name,
      fill: colors.get(item.id) ?? SLICE_COLORS[index % SLICE_COLORS.length],
      value, tokens: item.tokens, requests: item.requests, percentage,
      unknown: item.coverage.unknown, partial: item.coverage.partial,
      coverageText: metric === 'credit' ? coverageTextOf(item.coverage) : '',
      tip: tip(name, item.value, item.requests, item.mergedSources),
      mergedSources: item.mergedSources,
    }
  })
  const threshold = settings.enabled ? settings.threshold / 100 : 0
  const members = data.filter(item => item.percentage < threshold)
  const visible = data.filter(item => item.percentage >= threshold)
  if (members.length) {
    const value = members.reduce((sum, item) => sum + item.value, 0)
    const tokens = members.reduce((sum, item) => sum + item.tokens, 0)
    const requests = members.reduce((sum, item) => sum + item.requests, 0)
    const name = t('其他（{n} 项）', { n: formatInt(members.length) })
    visible.push({
      key: 'donut-other', name, fill: 'var(--chart-other)', value, tokens, requests,
      percentage: value / total, tip: tip(name, value, requests),
      unknown: false, partial: false, coverageText: '', members,
    })
  }
  const totalLabel = metric === 'credit' ? t('已知积分') : metric === 'requests' ? t('总请求数') : t('总 Token')
  return {
    size: 220, data: visible, rows: data, total, count: rows.length,
    metric, totalLabel,
    totalText: metricText(total, metric),
    knownRequests: coverage.known, missingRequests: coverage.missing,
    coverageText: metric === 'credit' ? coverageTextOf(coverage) : '',
  }
}

/* ─── 板块四：热力图 ──────────────────────── */

const HEAT_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

function heatStepFloor(value: number): number {
  if (!(value > 0)) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  const norm = value / pow
  let best = 1
  for (const item of HEAT_STEPS) if (item <= norm + 1e-9) best = item
  return best * pow
}

/** 档位由窗口峰值等分，步长向下取好读值，保留绝对用量含义；积分允许小数档。 */
export function heatLevelsFor(peak: unknown, metric: MetricKind = 'tokens'): number[] {
  const top = Number(peak) || 0
  if (top <= 0) return metric === 'credit' ? [0, 0.1, 0.2, 0.3, Infinity] : [0, 1, 2, 3, Infinity]
  const step = metric === 'credit'
    ? niceStep(top / 4)
    : Math.max(1, heatStepFloor(top / 4))
  return [0, step, step * 2, step * 3, Infinity]
}

export function heatLevelText(level: number, thresholds: number[], metric: MetricKind = 'tokens'): string {
  if (level === 0) return '0'
  const lower = thresholds[level - 1]
  const upper = thresholds[level]
  const text = (value: number) => metric === 'credit'
    ? formatCredit(value)
    : metric === 'requests' ? formatInt(value) : formatTokens(value)
  if (!Number.isFinite(upper)) return `>${text(lower)}`
  return lower === 0 ? `≤${text(upper)}` : `${text(lower)}–${text(upper)}`
}

export function heatThresholdsOf(days: StatsDay[] | undefined, metric: MetricKind = 'tokens'): number[] {
  const list = Array.isArray(days) ? days : []
  return heatLevelsFor(list.reduce((max, day) => {
    const value = metricValue(day, metric)
    return Math.max(max, value ?? 0)
  }, 0), metric)
}

export type HeatmapGridView = {
  cols: number
  months: { key: string; col: number; text: string }[]
  thresholds: number[]
  cells: ({ key: string; day: StatsDay; level: number; unknown: boolean } | null)[]
}

/** 固定一年，铺满容器宽度；月份标签按周列对齐并避免拥挤重叠。 */
export function heatmapGrid(days: StatsDay[] | undefined, metric: MetricKind = 'tokens'): HeatmapGridView | null {
  const list = Array.isArray(days) ? days : []
  if (!list.length) return null

  const pad = (parseDay(list[0].date).getDay() + 6) % 7
  const raw: (StatsDay | null)[] = new Array(pad).fill(null).concat(list)
  const cols = Math.ceil(raw.length / 7)
  while (raw.length < cols * 7) raw.push(null)

  const thresholds = heatThresholdsOf(list, metric)
  const levelOf = (value: number) => thresholds.findIndex(limit => value <= limit)

  const cells = raw.map(day => {
    if (!day) return null
    const requests = Number(day.requests) || 0
    const value = metricValue(day, metric)
    const unknown = metric === 'credit' && requests > 0 && value == null
    return {
      key: String(day.date),
      day,
      level: unknown ? 0 : levelOf(value ?? 0),
      unknown,
    }
  })

  const months: HeatmapGridView['months'] = []
  let lastMonth = -1
  let lastLabelCol = -9
  for (let col = 0; col < cols; col += 1) {
    const head = raw.slice(col * 7, col * 7 + 7).find(Boolean)
    if (!head) continue
    const month = parseDay(head.date).getMonth()
    if (month === lastMonth) continue
    lastMonth = month
    if (col - lastLabelCol < 3) continue
    lastLabelCol = col
    months.push({
      key: `${month}-${col}`,
      col,
      text: t('{m}月', { m: month + 1 }),
    })
  }

  return { cols, months, thresholds, cells }
}

export function heatLegendItems(thresholds: number[], metric: MetricKind = 'tokens'): { level: number; text: string }[] {
  return [0, 1, 2, 3, 4].map(level => ({ level, text: heatLevelText(level, thresholds, metric) }))
}

/* ─── 板块五：缓存命中率四窗口 ────────────── */

export type CacheRateCell = { key: string; label: string; value: string; sub: string; rate: number | null; hasInput: boolean }

export function cacheRateCells(rates: Record<string, CacheRateWindow> | undefined): CacheRateCell[] {
  const data = rates || {}
  const windows: [string, string][] = [
    ['last10m', t('近 10 分钟')],
    ['last1h', t('近 1 小时')],
    ['last24h', t('近 24 小时')],
    ['last7d', t('近 7 天')],
  ]
  return windows.map(([key, label]) => {
    const item = data[key] || {}
    const input = Number(item.inputTokens) || 0
    const rate = input > 0 && typeof item.rate === 'number' && Number.isFinite(item.rate) ? item.rate : null
    return {
      key,
      label,
      value: input ? formatPercent(item.rate) : '—',
      sub: t('命中 {hit} / 输入 {input}', {
        hit: formatTokens(item.hitTokens), input: formatTokens(input),
      }),
      rate,
      hasInput: input > 0,
    }
  })
}
