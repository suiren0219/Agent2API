import * as React from 'react'
import { Badge, Card, CardContent, CardHeader, CardTitle, Empty, Meter, MetricCard, MetricGrid, MetricLabel, MetricValue } from '@ui'
import {
  coverageOf, creditCoverageText, creditValue, formatCredit, formatInt, formatPercent, formatTokens,
  type MetricKind, type StatsGroup, type StatsSummary,
} from '../report-charts'
import { t } from '../../i18n'
import { formatCost, usePricingDisplay } from '../model-pricing'
import { measured, sumUsage } from './usage-data'
import { CompactValue } from './compact-value'

function ProviderCreditPoolStrip({ rows }: { rows: StatsGroup[] }) {
  return (
    <div className='report-credit-pool-strip'>
      <span className='report-credit-pool-strip-label' title={t('各提供商独立计量，读数不可直接换算或抵扣')}>
        {t('提供商积分池')}
      </span>
      <div className='report-credit-pool-chips'>
        {rows.map(row => {
          const amount = creditValue(row.credit)
          const coverage = coverageOf(row)
          const covTip = `${row.label || row.id || t('未知')} · ${t('已记录 {known}/{total} 次', { known: formatInt(coverage.known), total: formatInt(coverage.total) })}${coverage.missing > 0 ? ` · ${t('缺失 {n} 次', { n: formatInt(coverage.missing) })}` : ''}`
          return (
            <span className='report-credit-chip' key={row.id || '__unknown__'} title={covTip}>
              <span className='report-credit-chip-name'>{row.label || row.id || t('未知')}</span>
              <strong className={amount === null ? 'metric-unknown' : 'text-credit'}>
                {amount === null ? '—' : formatCredit(amount)}
              </strong>
              <small className={coverage.missing > 0 ? 'is-missing' : undefined}>
                {formatInt(coverage.known)}/{formatInt(coverage.total)}
              </small>
            </span>
          )
        })}
      </div>
    </div>
  )
}

export const ProviderCreditPoolTable = React.memo(function ProviderCreditPoolTable({ rows }: { rows: StatsGroup[] | null }) {
  if (!rows) return null
  return (
    <Card render={<section />} className='report-card report-credit-pool-table-card' aria-label={t('提供商积分池明细')}>
      <CardHeader className='report-card-header'>
        <CardTitle>{t('提供商积分池明细')}</CardTitle>
        <span className='report-card-meta'>{t('各提供商独立计量，读数不可直接换算或抵扣')}</span>
      </CardHeader>
      <CardContent className='report-card-content'>
        {rows.length ? (
          <div className='report-dense-table-wrap'>
            <table className='report-dense-table'>
              <thead>
                <tr>
                  <th>{t('提供商')}</th>
                  <th className='is-num'>{t('积分消耗')}</th>
                  <th className='is-num'>{t('已记录请求')}</th>
                  <th className='is-num'>{t('缺失读数')}</th>
                  <th>{t('积分覆盖率')}</th>
                  <th className='is-num'>{t('总请求数')}</th>
                  <th className='is-num'>{t('总 Token')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const amount = creditValue(row.credit)
                  const coverage = coverageOf(row)
                  const pct = coverage.total > 0 ? (coverage.known / coverage.total) * 100 : null
                  return (
                    <tr key={row.id || '__unknown__'}>
                      <td className='font-medium text-foreground'>{row.label || row.id || t('未知')}</td>
                      <td className={`is-num font-semibold ${amount === null ? 'metric-unknown' : 'text-credit'}`}>
                        {amount === null ? '—' : formatCredit(amount)}
                      </td>
                      <td className='is-num text-foreground'>{formatInt(coverage.known)}</td>
                      <td className={`is-num ${coverage.missing > 0 ? 'text-warning font-medium' : 'text-muted-foreground'}`}>
                        {formatInt(coverage.missing)}
                      </td>
                      <td>
                        <div className='report-cov-cell'>
                          <Meter
                            value={pct}
                            variant={pct === null ? 'muted' : pct >= 99.9 ? 'success' : pct >= 50 ? 'warning' : 'destructive'}
                            className='flex-1'
                            trackClassName='h-1.5 bg-surface-2'
                            aria-label={pct === null ? '—' : `${pct.toFixed(1)}%`}
                          />
                          <span className='report-cov-pct'>{pct === null ? '—' : `${pct.toFixed(0)}%`}</span>
                        </div>
                      </td>
                      <td className='is-num text-muted-foreground'>{formatInt(row.requests)}</td>
                      <td className='is-num text-muted-foreground'>{formatTokens(row.totalTokens ?? row.tokens)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty style={{ padding: '18px 0' }}>{t('所选范围内还没有提供商记录')}</Empty>
        )}
      </CardContent>
    </Card>
  )
})

export const ReportOverview = React.memo(function ReportOverview({ summary, loading, metric = 'tokens', providers, liveConcurrency }: {
  summary: StatsSummary | null
  loading: React.ReactNode
  metric?: MetricKind
  providers?: StatsGroup[] | null
  liveConcurrency?: { totalInFlight: number; activeKeys: number; enabledKeys: number } | null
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
  const failed = Math.max(0, requests - success)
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
  const creditCovPct = creditCoverage.total > 0 ? `${Math.round((creditCoverage.known / creditCoverage.total) * 100)}%` : '—'

  type Cell = {
    key: string
    label: string
    value: React.ReactNode
    sub: React.ReactNode
    creditState?: 'known' | 'partial' | 'unknown'
    active?: boolean
    tone?: 'ok' | 'warn' | 'bad'
  }
  const byKey: Record<string, Cell> = {
    tokens: {
      key: 'tokens',
      label: t('总 Token'),
      value: <CompactValue value={overview?.tokens} />,
      sub: t('输入 + 输出'),
      active: metric === 'tokens',
    },
    requests: {
      key: 'requests',
      label: t('总请求数'),
      value: <CompactValue value={requests} />,
      sub: t('{n} 次请求', { n: formatInt(requests) }),
      active: metric === 'requests',
    },
    credit: {
      key: 'credit',
      label: t('总积分消耗'),
      value: credit === null ? '—' : formatCredit(credit),
      sub: (
        <span className='report-credit-triad' title={creditCoverageText({ ...overview, requests })}>
          <span>{t('已知')} <b>{formatInt(creditCoverage.known)}</b></span>
          <span className={creditCoverage.missing > 0 ? 'is-missing' : undefined}>
            {t('缺失')} <b>{formatInt(creditCoverage.missing)}</b>
          </span>
          <span className='is-pct'>{creditCovPct}</span>
        </span>
      ),
      creditState,
      active: metric === 'credit',
    },
    cost: {
      key: 'cost',
      label: t('预估费用'),
      value: formatCost(costUsd, pricing.currency, pricing.exchangeRate),
      sub: costSub,
    },
    success: {
      key: 'success',
      label: t('成功请求数'),
      value: <CompactValue value={success} />,
      sub: t('成功率 {rate} · 失败 {n} 次', { rate: requests ? formatPercent(success / requests) : '—', n: formatInt(failed) }),
      tone: requests > 0 ? (success / requests < 0.85 ? 'bad' : success / requests < 0.96 ? 'warn' : 'ok') : undefined,
    },
    cache: {
      key: 'cache',
      label: t('缓存读取'),
      value: cached === null ? '—' : <CompactValue value={cached} />,
      sub: cached === null ? t('历史明细不完整') : t('占输入 Token 的 {rate}', { rate }),
    },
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
      {summary ? cells.map(cell => <MetricCard className={`report-stat${cell.active ? ' is-metric-active' : ''}`} key={cell.key}>
        <MetricLabel className='flex items-center justify-between gap-1'>
          <span>{cell.label}</span>
          {cell.active ? <Badge variant='brand' shape='tag' className='h-4 px-1 text-[9.5px]'>{t('当前口径')}</Badge> : null}
        </MetricLabel>
        <MetricValue className={
          cell.creditState
            ? (cell.creditState === 'unknown' ? 'text-muted-foreground' : 'text-credit')
            : cell.tone === 'bad'
              ? 'text-destructive'
              : cell.tone === 'warn'
                ? 'text-warning'
                : undefined
        }>
          {cell.value}
        </MetricValue>
        <div className='report-stat-caption'>{cell.sub}</div>
      </MetricCard>) : loading}
    </MetricGrid>
    {summary ? <div className='report-overview-secondary'>
      {liveConcurrency ? (
        <span className={`report-live-conc${liveConcurrency.totalInFlight > 0 ? ' is-active' : ''}`}>
          <i className='report-live-dot' aria-hidden='true' />
          {t('实时并发')} <strong>{formatInt(liveConcurrency.totalInFlight)}</strong>
          <small>
            {liveConcurrency.activeKeys > 0
              ? t('（{active} / {enabled} 把 Key 在途）', { active: formatInt(liveConcurrency.activeKeys), enabled: formatInt(liveConcurrency.enabledKeys) })
              : t('（{enabled} 把启用中 Key）', { enabled: formatInt(liveConcurrency.enabledKeys) })}
          </small>
        </span>
      ) : null}
      <span>{t('活跃天数')} <strong>{formatInt(overview?.activeDays)}</strong><small>/ {formatInt(summary.dailyTrend?.length || 0)}</small></span>
      <span>{t('当前连续天数')} <strong>{formatInt(overview?.streak)}</strong></span>
      <span className='report-top-model'>{t('Top 模型')} <strong title={overview?.topModel?.model}>{overview?.topModel?.model || '—'}</strong>
        {overview?.topModel ? <small>{formatTokens(overview.topModel.tokens)} · {formatPercent(overview.topModel.percentage)}</small> : null}</span>
    </div> : null}
    {summary && providers && providers.length ? <ProviderCreditPoolStrip rows={providers} /> : null}
  </Card>
})
