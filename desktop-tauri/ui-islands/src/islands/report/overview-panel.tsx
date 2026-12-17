import * as React from 'react'
import { Card, MetricCard, MetricGrid, MetricLabel, MetricValue } from '@ui'
import {
  coverageOf, creditCoverageText, creditValue, formatCredit, formatInt, formatPercent, formatTokens,
  type MetricKind, type StatsGroup, type StatsSummary,
} from '../report-charts'
import { t } from '../../i18n'
import { formatCost, usePricingDisplay } from '../model-pricing'
import { measured, sumUsage } from './usage-data'
import { CompactValue } from './compact-value'

function ProviderCreditPools({ rows }: { rows: StatsGroup[] }) {
  return (
    <div className='report-credit-pools'>
      <div className='report-credit-pools-head'>
        <strong>{t('提供商积分池')}</strong>
        <span>{t('各提供商独立计量，读数不可直接换算或抵扣')}</span>
      </div>
      <div className='report-credit-pool-grid'>
        {rows.map(row => {
          const amount = creditValue(row.credit)
          const coverage = coverageOf(row)
          return (
            <div className='report-credit-pool' key={row.id || '__unknown__'}>
              <span className='report-credit-pool-name' title={row.label || row.id}>{row.label || row.id || t('未知')}</span>
              <span className={amount === null ? 'metric-unknown' : 'text-credit'}>{amount === null ? '—' : formatCredit(amount)}</span>
              <span className='report-credit-pool-coverage'>
                {t('已记录 {known}/{total} 次', { known: formatInt(coverage.known), total: formatInt(coverage.total) })}
                {coverage.missing > 0 ? ` · ${t('缺失 {n} 次', { n: formatInt(coverage.missing) })}` : ''}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export const ReportOverview = React.memo(function ReportOverview({ summary, loading, metric = 'tokens', providers }: {
  summary: StatsSummary | null; loading: React.ReactNode; metric?: MetricKind; providers?: StatsGroup[] | null
}) {
  const pricing = usePricingDisplay()
  const overview = summary?.overview
  const fallback = sumUsage((summary?.clients || []).map(row => ({ ...row })))
  const sourceComplete = summary?.clients && summary.clients.reduce((sum, row) => sum + (row.requests || 0), 0) === overview?.requests
  const cached = measured(overview?.cacheReadTokens) ?? (sourceComplete ? measured(fallback.cacheReadTokens) : null)
  const input = measured(overview?.promptTokens) ?? (sourceComplete ? measured(fallback.promptTokens) : null)
  const rate = input && cached !== null ? formatPercent(cached / input) : '—'
  const requests = overview?.requests || 0
  const success = overview?.successful || 0
  const costUsd = Number(overview?.costUsd) || 0
  const unpriced = Number(overview?.unpricedRequests) || 0
  const costSub = unpriced > 0
    ? t('另有 {n} 次未匹配到定价', { n: formatInt(unpriced) })
    : pricing.currency === 'cny'
      ? t('约合 ${usd} · 汇率 {rate}', { usd: costUsd.toFixed(2), rate: pricing.exchangeRate.toFixed(2) })
      : t('按模型官方/自定义单价估算')
  const credit = creditValue(overview?.credit)
  const creditCoverage = coverageOf({ ...overview, requests })
  const creditState = credit === null ? 'unknown' : creditCoverage.partial ? 'partial' : 'known'

  type Cell = { key: string; label: string; value: React.ReactNode; sub: string; creditState?: 'known' | 'partial' | 'unknown' }
  const byKey: Record<string, Cell> = {
    tokens: { key: 'tokens', label: t('总 Token'), value: <CompactValue value={overview?.tokens} />, sub: t('输入 + 输出') },
    requests: { key: 'requests', label: t('总请求数'), value: <CompactValue value={requests} />, sub: t('{n} 次请求', { n: formatInt(requests) }) },
    credit: {
      key: 'credit', label: t('总积分消耗'),
      value: credit === null ? '—' : formatCredit(credit),
      sub: creditCoverageText({ ...overview, requests }),
      creditState,
    },
    cost: { key: 'cost', label: t('预估费用'), value: formatCost(costUsd, pricing.currency, pricing.exchangeRate), sub: costSub },
    success: { key: 'success', label: t('成功请求数'), value: <CompactValue value={success} />, sub: t('成功率 {rate} · 失败 {n} 次', { rate: requests ? formatPercent(success / requests) : '—', n: formatInt(Math.max(0, requests - success)) }) },
    cache: { key: 'cache', label: t('缓存读取'), value: cached === null ? '—' : <CompactValue value={cached} />, sub: cached === null ? t('历史明细不完整') : t('占输入 Token 的 {rate}', { rate }) },
  }
  // 当前口径排第一，其余两档随后，保持读数上下文不丢。
  const order = metric === 'credit'
    ? ['credit', 'requests', 'tokens', 'cost', 'success', 'cache']
    : metric === 'requests'
      ? ['requests', 'tokens', 'credit', 'cost', 'success', 'cache']
      : ['tokens', 'credit', 'requests', 'cost', 'success', 'cache']
  const cells = order.map(key => byKey[key]).filter(Boolean)
  return <Card render={<section />} className='report-overview-block' aria-label={t('统计概览')}>
    <MetricGrid className='report-overview-grid' id='report-overview'>
      {summary ? cells.map(cell => <MetricCard className='report-stat' key={cell.key}>
        <MetricLabel>{cell.label}</MetricLabel>
        <MetricValue className={cell.creditState ? (cell.creditState === 'unknown' ? 'text-muted-foreground' : 'text-credit') : undefined}>
          {cell.value}
        </MetricValue>
        <div className='report-stat-caption'>{cell.sub}</div>
      </MetricCard>) : loading}
    </MetricGrid>
    {summary ? <div className='report-overview-secondary'>
      <span>{t('活跃天数')} <strong>{formatInt(overview?.activeDays)}</strong><small>/ {formatInt(summary.dailyTrend?.length || 0)}</small></span>
      <span>{t('当前连续天数')} <strong>{formatInt(overview?.streak)}</strong></span>
      <span className='report-top-model'>{t('Top 模型')} <strong title={overview?.topModel?.model}>{overview?.topModel?.model || '—'}</strong>
        {overview?.topModel ? <small>{formatTokens(overview.topModel.tokens)} · {formatPercent(overview.topModel.percentage)}</small> : null}</span>
    </div> : null}
    {summary && providers && providers.length ? <ProviderCreditPools rows={providers} /> : null}
  </Card>
})
