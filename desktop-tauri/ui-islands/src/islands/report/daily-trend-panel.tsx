import * as React from 'react'
import { Card, CardContent, CardHeader, CardTitle, Empty, SegmentedControl } from '@ui'
import { SearchableSelect } from '../../../../ui-shared/searchable-select'
import { DailyTrendChart, DimensionCompareChart } from './report-recharts'
import { compareData, dailyModelLegend, dailyTrendData } from './chart-data'
import {
  canonicalDimension, dimensionIdentity, dimensionLabel, dimensionNames, dimensionRows,
  TREND_DIMENSIONS, type DimensionRow, type TrendDimension,
} from './usage-dimensions'
import {
  coverageOf, creditValue, formatInt, formatPercent, formatTokens, metricShortLabel, metricText,
  usageEmptyState, type MetricKind, type StatsSummary,
} from '../report-charts'
import { formatCost, usePricingDisplay } from '../model-pricing'
import { t } from '../../i18n'
import { sumUsage } from './usage-data'
import { CompactValue } from './compact-value'

export type TrendMetric = MetricKind
type TrendMode = 'compare' | 'trend'

const MODES = [{ value: 'compare', label: t('对比') }, { value: 'trend', label: t('趋势') }]
const TYPES = [{ value: 'bar', label: t('柱状') }, { value: 'line', label: t('折线') }]

function unknownLabelOf(dimension: TrendDimension): string {
  if (dimension === 'models') return t('未知模型')
  if (dimension === 'clients') return t('未记录客户端')
  if (dimension === 'apiKeys') return t('历史未记录 Key')
  if (dimension === 'accounts') return t('未知账号')
  return t('未知')
}

function emptyTextOf(state: ReturnType<typeof usageEmptyState>, metric: MetricKind): string {
  if (state === 'no-requests') return t('所选范围内还没有请求')
  if (state === 'unknown') return t('所选范围内有请求，但缺少积分读数')
  if (state === 'known-zero') {
    return metric === 'credit'
      ? t('已结束请求的积分读数均为 0')
      : t('所选范围内的{metric}为 0', { metric: metricShortLabel(metric) })
  }
  return t('所选范围内还没有用量')
}

export const ReportDailyTrend = React.memo(function ReportDailyTrend({ summary, loading, metric }: {
  summary: StatsSummary | null; loading: React.ReactNode; metric: MetricKind
}) {
  const pricing = usePricingDisplay()
  const [dimension, setDimension] = React.useState<TrendDimension>('apiKeys')
  const [mode, setMode] = React.useState<TrendMode>('trend')
  const [type, setType] = React.useState<'bar' | 'line'>('bar')
  const [selected, setSelected] = React.useState('__all__')

  const singleDay = !!summary?.startDate && summary.startDate === summary.endDate
  // 换区间就回到该区间的默认展示：单自然日对比、多日趋势。
  React.useEffect(() => { setMode(singleDay ? 'compare' : 'trend') }, [summary?.startDate, summary?.endDate, singleDay])

  const fullRows = React.useMemo(() => dimensionRows(summary, dimension), [summary, dimension])
  const names = React.useMemo(() => dimensionNames(fullRows, dimension), [fullRows, dimension])
  const canonical = React.useMemo(() => canonicalDimension(fullRows, dimension), [fullRows, dimension])
  const dimensionLabelText = TREND_DIMENSIONS.find(item => item.value === dimension)?.label || dimension

  const options = React.useMemo(() => {
    const list: { value: string; label: string }[] = [{ value: '__all__', label: t('全部') }]
    const seen = new Set<string>()
    for (const row of fullRows) {
      const id = dimensionIdentity(row, dimension)
      if (seen.has(id)) continue
      seen.add(id)
      list.push({ value: id, label: names.get(id) || dimensionLabel(row, dimension) })
    }
    if (!list.some(option => option.value === selected)) {
      list.push({ value: selected, label: selected })
    }
    return list
  }, [fullRows, dimension, names, selected])

  const trendData = React.useMemo(() => {
    const all = (summary?.dailyTrend || []) as Parameters<typeof dailyTrendData>[0]
    // 筛选单个维度项时，当天的全部统计（tokens/requests/costUsd/success/credit）都必须按该项重建，
    // 绝不能继承整天的 costUsd/success/failures 或凭空多出「未知」余量。
    const days = selected === '__all__' ? all : all.map(day => {
      const items = (day[dimension] || []).filter(item => dimensionIdentity(item as DimensionRow, dimension) === selected)
      const normalized = items.map(item => ({
        ...item,
        totalTokens: Number(item.totalTokens ?? item.tokens) || 0,
      }))
      const u = sumUsage(normalized)
      const knownValues = items.map(item => creditValue(item.credit)).filter((value): value is number => value != null)
      const hasKnown = items.some(item => item.creditKnownRequests != null)
      const hasMissing = items.some(item => item.creditMissingRequests != null)
      return {
        date: day.date,
        ...u,
        tokens: u.totalTokens ?? 0,
        requests: u.requests ?? 0,
        credit: u.credit !== undefined
          ? u.credit
          : (knownValues.length ? knownValues.reduce((sum, value) => sum + value, 0) : null),
        creditKnownRequests: hasKnown
          ? items.reduce((sum, item) => sum + (Number(item.creditKnownRequests) || 0), 0) : undefined,
        creditMissingRequests: hasMissing
          ? items.reduce((sum, item) => sum + (Number(item.creditMissingRequests) || 0), 0) : undefined,
        [dimension]: items,
      }
    })
    return dailyTrendData(days, dimension, metric, names, canonical.colors, canonical.order, unknownLabelOf(dimension))
  }, [summary, dimension, metric, selected, names, canonical])

  const trendItems = React.useMemo(
    () => (summary?.dailyTrend || []).flatMap(day => (day[dimension] || []) as DimensionRow[]),
    [summary, dimension],
  )
  const compareItems = React.useMemo(() => {
    if (!singleDay) return fullRows
    const day = (summary?.dailyTrend || []).find(item => item.date === summary?.startDate)
    return (day?.[dimension] || []) as DimensionRow[]
  }, [singleDay, summary, dimension, fullRows])
  const compareRequests = singleDay
    ? Number((summary?.dailyTrend || []).find(item => item.date === summary?.startDate)?.requests) || 0
    : fullRows.reduce((sum, row) => sum + (Number(row.requests) || 0), 0)
  const compareRows = React.useMemo(
    () => compareData(compareItems, dimension, metric, names, canonical.colors, canonical.order),
    [compareItems, dimension, metric, names, canonical],
  )
  const selectedTrendItems = selected === '__all__'
    ? trendItems
    : trendItems.filter(item => dimensionIdentity(item, dimension) === selected)
  const trendRequests = selected === '__all__'
    ? summary?.overview?.requests
    : selectedTrendItems.reduce((sum, item) => sum + (Number(item.requests) || 0), 0)
  const trendEmpty = usageEmptyState(selectedTrendItems, metric, trendRequests)
  const compareEmpty = usageEmptyState(compareItems, metric, compareRequests)
  const legend = React.useMemo(() => dailyModelLegend(trendData, canonical.colors), [trendData, canonical])

  // 趋势区读数：当前口径合计 / 日均 / 预估费用 / 成功率
  const seriesForTotals = React.useMemo(() => trendData.map(row => ({
    ...row.usage,
    totalTokens: row.usage.totalTokens ?? 0,
    requests: row.requests,
  })), [trendData])
  const totals = React.useMemo(() => sumUsage(seriesForTotals), [seriesForTotals])
  const metricTotal = metric === 'credit'
    ? (trendData.some(row => row.totalValue != null)
      ? trendData.reduce((sum, row) => sum + (row.totalValue ?? 0), 0)
      : null)
    : metric === 'requests'
      ? trendData.reduce((sum, row) => sum + row.requests, 0)
      : trendData.reduce((sum, row) => sum + (Number(row.usage.totalTokens) || 0), 0)
  const average = metricTotal == null ? null : metricTotal / Math.max(trendData.length, 1)
  const coverage = React.useMemo(() => coverageOf({
    requests: trendData.reduce((sum, row) => sum + row.requests, 0),
    creditKnownRequests: trendData.reduce((sum, row) => sum + row.known, 0),
    creditMissingRequests: trendData.reduce((sum, row) => sum + row.missing, 0),
    credit: metricTotal,
  }), [trendData, metricTotal])

  const title = mode === 'trend'
    ? metric === 'credit' ? t('按天积分趋势') : metric === 'requests' ? t('按天请求趋势') : t('按天 Token 趋势')
    : singleDay
      ? t('单日{dim}对比', { dim: dimensionLabelText })
      : t('区间{dim}对比', { dim: dimensionLabelText })

  const breakdownLabel = dimension === 'models' ? t('模型分布')
    : dimension === 'clients' ? t('客户端分布')
      : dimension === 'apiKeys' ? t('API Key 分布')
        : dimension === 'providers' ? t('提供商分布') : t('账号分布')

  return <Card render={<section />} className='report-card report-daily-card'>
    <CardHeader className='report-card-header'>
      <CardTitle>{title}</CardTitle>
      <span className='report-card-meta'>
        {summary ? `${summary.startDate || '—'} ～ ${summary.endDate || '—'} · ${metricShortLabel(metric)}` : t('按日统计')}
      </span>
      <div className='report-header-actions'>
        <SegmentedControl options={MODES} value={mode}
          onValueChange={value => setMode(value === 'compare' ? 'compare' : 'trend')}
          aria-label={t('趋势展示方式')} />
        <SegmentedControl options={TREND_DIMENSIONS} value={dimension}
          onValueChange={value => { setDimension(value as TrendDimension); setSelected('__all__') }}
          aria-label={t('趋势统计维度')} />
        {mode === 'trend' ? (
          <SegmentedControl options={TYPES} value={type} onValueChange={value => setType(value as 'bar' | 'line')}
            aria-label={t('图表类型')} />
        ) : null}
      </div>
    </CardHeader>
    <CardContent className='report-card-content'>
      {mode === 'trend' ? (
        <div className='report-trend-filters'>
          <SearchableSelect value={selected} options={options} onValueChange={setSelected}
            className='report-trend-select' aria-label={t('筛选统计项目')}
            searchPlaceholder={dimension === 'models' ? t('搜索模型') : t('搜索…')} />
        </div>
      ) : null}
      {summary && mode === 'trend' ? <div className='report-chart-reading'>
        <div>
          <strong>
            {metricTotal == null ? '—' : metric === 'credit'
              ? metricText(metricTotal, 'credit')
              : <CompactValue value={metricTotal} />}
          </strong>
          <span>{metricShortLabel(metric)}</span>
        </div>
        <span>
          {average == null ? '—' : t('日均 {value}', {
            value: metric === 'credit'
              ? `${metricText(average, 'credit')} ${t('积分')}`
              : metric === 'requests'
                ? formatInt(average)
                : `${formatTokens(average)} Token`,
          })}
          {' · '}{t('预估费用 {cost}', { cost: formatCost(Number(totals.costUsd) || 0, pricing.currency, pricing.exchangeRate) })}
          {' · '}{t('成功率 {rate}', { rate: totals.successRate == null ? '—' : formatPercent(totals.successRate) })}
          {metric === 'credit' && coverage.missing > 0 ? ` · ${t('{n} 条请求缺失读数', { n: formatInt(coverage.missing) })}` : null}
        </span>
      </div> : null}
      <div className={mode === 'trend' ? 'chart-wrap' : 'chart-wrap compact'} id='report-daily-trend'>
        {summary ? (
          mode === 'trend' ? (
            trendEmpty === 'none'
              ? <DailyTrendChart rows={trendData} legend={legend} metric={metric} type={type} />
              : <div className='report-chart-empty'><Empty>{emptyTextOf(trendEmpty, metric)}</Empty></div>
          ) : compareEmpty === 'none' ? (
            <DimensionCompareChart rows={compareRows} metric={metric} />
          ) : (
            <div className='report-chart-empty'><Empty>{emptyTextOf(compareEmpty, metric)}</Empty></div>
          )
        ) : loading}
      </div>
    </CardContent>
  </Card>
})
