import * as React from 'react'
import { Tooltip, TooltipContent, TooltipProvider } from '@ui'
import type { TooltipContentProps } from 'recharts'
import {
  coverageTextOf, dayLabel, formatCredit, formatInt, formatPercent, formatSpeedRate, formatTokens,
  formatUsagePercent, hourText, metricLabel,
  type CoverageState, type DonutDatum, type MetricKind, type StatsUsage,
} from '../report-charts'
import { t } from '../../i18n'
import type { CacheTrendRow, CompareRow, DailyTrendRow, MetricSlice } from './chart-data'
import { measured } from './usage-data'
import type { CreditPoint } from './credit-data'

export type ChartTooltipProps = Pick<TooltipContentProps, 'active' | 'payload' | 'coordinate'> & {
  container: React.RefObject<HTMLDivElement | null>
}

function ChartTooltip({ active, coordinate, container, children, compact = false }: Omit<ChartTooltipProps, 'payload'> & {
  children: React.ReactNode; compact?: boolean
}) {
  const [dismissed, setDismissed] = React.useState(false)
  React.useEffect(() => { setDismissed(false) }, [active, coordinate?.x, coordinate?.y])
  const anchor = React.useMemo(() => ({
    contextElement: container.current || undefined,
    getBoundingClientRect: () => {
      const box = container.current?.getBoundingClientRect()
      if (!box || !box.width || !box.height) return new DOMRect(-1000, -1000, 1, 1)
      return new DOMRect(box.left + (coordinate?.x || 0), box.top + (coordinate?.y || 0), 1, 1)
    },
  }), [container, coordinate?.x, coordinate?.y])
  return <TooltipProvider>
    <Tooltip open={Boolean(active) && !dismissed} disableHoverablePopup onOpenChange={open => setDismissed(!open)}>
      <TooltipContent anchor={anchor} side='right' sideOffset={12} variant='plain'
        className={`report-chart-tooltip${compact ? ' report-chart-tooltip-compact' : ''}`}>
        {children}
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
}

export function TokenValue({ value, compact = true }: { value: number | null | undefined; compact?: boolean }) {
  if (measured(value) === null) return <span className='report-tooltip-value'>—</span>
  const full = formatInt(value)
  const short = formatTokens(value)
  return <span className='report-tooltip-value'><strong>{full}</strong>{compact && short !== full ? <small>{short}</small> : null}</span>
}

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className='report-tooltip-row'><span className='report-tooltip-name'>{label}</span>{children}</div>
}

function rateText(value: number | null | undefined) {
  return measured(value) === null ? '—' : formatPercent(value)
}

function RequestSummary({ row }: { row: StatsUsage }) {
  const requests = measured(row.requests)
  const success = measured(row.success)
  const failures = measured(row.failures) ?? (requests !== null && success !== null ? Math.max(0, requests - success) : null)
  return <div className='report-tooltip-requests'>
    <span>{t('请求数')} <strong>{requests === null ? '—' : formatInt(requests)}</strong></span>
    <span>{t('成功')} <strong>{success === null ? '—' : formatInt(success)}</strong></span>
    <span>{t('失败')} <strong>{failures === null ? '—' : formatInt(failures)}</strong></span>
    <span>{t('成功率')} <strong>{rateText(row.successRate ?? (requests && success !== null ? success / requests : null))}</strong></span>
  </div>
}

function TokenSummary({ row, cache = true }: { row: StatsUsage; cache?: boolean }) {
  return <div className='report-tooltip-summary'>
    <DataRow label={t('总 Token')}><TokenValue value={row.totalTokens} /></DataRow>
    <div className='report-tooltip-pairs'>
      <DataRow label={t('输入')}><TokenValue value={row.promptTokens} compact={false} /></DataRow>
      <DataRow label={t('输出')}><TokenValue value={row.completionTokens} compact={false} /></DataRow>
      {cache ? <>
        <DataRow label={t('缓存读取')}><TokenValue value={row.cacheReadTokens} compact={false} /></DataRow>
        <DataRow label={t('命中率')}><strong>{rateText(row.cacheRate)}</strong></DataRow>
      </> : null}
    </div>
    <RequestSummary row={row} />
  </div>
}

/* ─── 三口径通用读数（积分 unknown 保持灰色「—」，不冒充 0） ─── */

function MetricValue({ value, metric }: { value: number | null; metric: MetricKind }) {
  if (value == null) {
    return <b className='report-chart-tooltip-value metric-unknown'>—</b>
  }
  if (metric === 'credit') {
    return <b className='report-chart-tooltip-value text-credit'>{formatCredit(value)}</b>
  }
  if (metric === 'requests') {
    return <b className='report-chart-tooltip-value'>{formatInt(value)}</b>
  }
  return <TokenValue value={value} />
}

function TooltipRow({ name, value, fill, unknown = false }: {
  name: string; value: React.ReactNode; fill?: string; unknown?: boolean
}) {
  return (
    <div className={`report-tooltip-row${unknown ? ' metric-unknown' : ''}`}>
      {fill ? <span className='report-tooltip-dot' style={{ background: fill }} /> : null}
      <span className='report-tooltip-name'>{name}</span>
      {value}
    </div>
  )
}

function CoverageLine({ state }: { state: CoverageState }) {
  if (state.total === 0 || (state.known > 0 && state.missing === 0 && !state.unknown)) return null
  return <div className='report-tooltip-note'>{coverageTextOf(state)}</div>
}

function ModelRows({ rows, metric }: { rows: MetricSlice[]; metric: MetricKind }) {
  // 积分口径要把 unknown 行也列出来（显示 —），不能因为「没有数值」就藏掉；
  // Token / 请求口径仍只列有读数的行。
  const visible = rows.filter(row => metric === 'credit' ? (row.value ?? 0) > 0 || row.value == null : (row.value ?? 0) > 0)
  const hidden = rows.length - visible.length
  return (
    <>
      {visible.length ? <div className='report-tooltip-breakdown' /> : null}
      {visible.slice(0, 12).map(row => (
        <TooltipRow name={row.name} fill={row.fill} key={row.id} unknown={row.value == null}
          value={<MetricValue value={row.value} metric={metric} />} />
      ))}
      {hidden > 0 ? <div className='report-tooltip-note'>{t('…另有 {n} 项为零或缺少读数', { n: hidden })}</div> : null}
    </>
  )
}

export function DailyTooltip(props: ChartTooltipProps & { metric?: MetricKind; breakdownLabel?: string }) {
  const metric: MetricKind = props.metric || 'tokens'
  const row = props.payload?.find(item => item.payload)?.payload as DailyTrendRow | undefined
  if (!props.active || !row) return null
  return <ChartTooltip {...props}>
    <div className='report-tooltip-title'>{dayLabel(row.date)}<span>{row.date}</span></div>
    <TooltipRow name={metricLabel(metric)} value={<MetricValue value={row.totalValue} metric={metric} />} />
    {metric !== 'requests' ? (
      <TooltipRow name={t('总请求数')} value={<b className='report-tooltip-value'>{formatInt(row.requests)}</b>} />
    ) : null}
    {metric === 'credit' ? <CoverageLine state={{
      known: row.known, missing: row.missing, total: row.known + row.missing,
      partial: row.known > 0 && row.missing > 0,
      unknown: false,
      readingUnknown: row.totalValue == null,
    }} /> : null}
    <TokenSummary row={row.usage} />
    <ModelRows rows={row.slices} metric={metric} />
    {row.usage.tokenDetailsComplete === false ? <p className='report-tooltip-note'>{t('历史明细不完整，输入、输出与缓存读数无法恢复')}</p> : null}
    <p className='report-tooltip-note'>{t('缓存读取属于输入，不重复计入总 Token')}</p>
  </ChartTooltip>
}

export function CompareTooltip(props: ChartTooltipProps & { metric: MetricKind }) {
  const row = props.payload?.find(item => item.payload)?.payload as CompareRow | undefined
  if (!props.active || !row) return null
  return <ChartTooltip {...props} compact>
    <div className='report-tooltip-title'>{row.full}</div>
    <TooltipRow name={metricLabel(props.metric)} unknown={row.unknown}
      value={<MetricValue value={row.value} metric={props.metric} />} />
    <TooltipRow name={t('占比')} unknown={row.unknown}
      value={<b className='report-tooltip-value'>{row.share == null ? '—' : formatUsagePercent(row.share)}</b>} />
    {props.metric !== 'requests' ? (
      <TooltipRow name={t('总请求数')} value={<b className='report-tooltip-value'>{formatInt(row.requests)}</b>} />
    ) : null}
    {props.metric === 'credit' ? <CoverageLine state={row.coverage} /> : null}
  </ChartTooltip>
}

export function CreditTooltip({ row, ...props }: ChartTooltipProps & { row?: CreditPoint }) {
  if (!props.active || !row) return null
  return <ChartTooltip {...props} compact>
    <div className='report-tooltip-title'>{dayLabel(row.date)}<span>{row.date}</span></div>
    <DataRow label={t('实测积分')}><strong>{row.value === null ? t('未测得') : formatCredit(row.value)}</strong></DataRow>
    {row.resets > 0 && <p className='report-tooltip-note'>{t('已用额度回落 {n} 次，读数偏低', { n: row.resets })}</p>}
    {row.partial && <p className='report-tooltip-note'>{t('当天有账号只有一条余额记录，读数不完整')}</p>}
  </ChartTooltip>
}

export function CacheTooltip(props: ChartTooltipProps & { metric?: MetricKind }) {
  const metric: MetricKind = props.metric || 'tokens'
  const row = props.payload?.find(item => item.payload)?.payload as CacheTrendRow | undefined
  if (!props.active || !row) return null
  const end = `${String(Number(row.hour.slice(11, 13)) + 1).padStart(2, '0')}:00`
  const hasAny = row.used || row.tokensPerSec !== null
  return <ChartTooltip {...props}>
    <div className='report-tooltip-title'>{hourText(row.hour)} — {end}<span>{dayLabel(row.hour.slice(0, 10))}</span></div>
    {hasAny ? <>
      <div className='report-tooltip-cache-rate'><span>{t('命中率')} <strong>{row.used ? formatPercent(row.rate) : '—'}</strong></span>
        <span>{row.used ? t('读取 {hit} ÷ 输入 {input}', { hit: formatInt(row.hitTokens), input: formatInt(row.inputTokens) }) : t('无输入')}</span></div>
      {row.hasSpeedField || row.tokensPerSec !== null ? (
        <div className='report-tooltip-cache-rate report-tooltip-speed-rate'>
          <span>{t('输出速度')} <strong>{formatSpeedRate(row.tokensPerSec)}</strong></span>
          <span>{row.speedSamples > 0 ? t('{n} 条流式请求', { n: formatInt(row.speedSamples) }) : t('无有效流式测速')}</span>
        </div>
      ) : null}
      <TokenSummary row={row.usageSummary} cache={false} />
      <TooltipRow name={metricLabel(metric)} value={<MetricValue value={row.usage} metric={metric} />} />
      {metric !== 'requests' ? (
        <TooltipRow name={t('总请求数')} value={<b className='report-tooltip-value'>{formatInt(row.requests)}</b>} />
      ) : null}
      {metric === 'credit' ? <CoverageLine state={row.coverage} /> : null}
      <ModelRows rows={row.models} metric={metric} />
    </> : <p className='report-tooltip-note'>{t('无数据')}</p>}
  </ChartTooltip>
}

export function DonutTooltip(props: ChartTooltipProps & { metric?: MetricKind }) {
  const metric: MetricKind = props.metric || 'tokens'
  const row = props.payload?.find(item => item.payload)?.payload as DonutDatum | undefined
  if (!props.active || !row) return null
  return <ChartTooltip {...props} compact>
    <div className='report-tooltip-title'>{row.name}<span>{formatUsagePercent(row.percentage)}</span></div>
    <TooltipRow name={metricLabel(metric)} unknown={row.unknown}
      value={<MetricValue value={row.value} metric={metric} />} />
    <DataRow label={t('总请求数')}><strong>{formatInt(row.requests)}</strong></DataRow>
    {metric === 'credit' && row.coverageText
      ? <p className='report-tooltip-note'>{row.coverageText}</p> : null}
    {row.mergedSources ? <p className='report-tooltip-note'>{t('已合并：{sources}', { sources: row.mergedSources.join('、') })}</p> : null}
    {row.members ? <p className='report-tooltip-note'>{t('仅在饼图合并，右侧列表完整保留每个项目')}</p> : null}
  </ChartTooltip>
}
