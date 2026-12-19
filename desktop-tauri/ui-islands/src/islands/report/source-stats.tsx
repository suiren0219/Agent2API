import * as React from 'react'
import { Badge, Button, Card, CardHeader, CardTitle, Empty, Input, Meter, SegmentedControl, type SegmentedControlOption } from '@ui'
import {
  formatCredit, formatInt, formatPercent, formatTokens, type CustomRange, type StatsGroup, type StatsSummary,
} from '../report-charts'
import { creditCoverage, creditValue, type CreditCoverage, type CreditUsage } from '../../../../ui-shared/credit-usage'
import { formatCost, usePricingDisplay } from '../model-pricing'
import { t } from '../../i18n'
import { ClientIcon } from '../requests/request-brand'
import { SourceDetailPane } from './source-inspector-detail'

export type SourceKind = 'apiKeys' | 'clientIps' | 'clients' | 'models'
export type RequestDrilldown = { client?: string; clientIp?: string; apiKey?: string; startDate?: string; endDate?: string; model?: string }
export type LiveKeyInfo = {
  id: string
  name: string
  enabled: boolean
  inFlight: number
  maxConcurrent: number | null
  exceeded: boolean
  quotaSummary: string
}

const TIP_CLIENTS = t('按每条请求的软件标识和识别规则统计，不依赖 API Key，也不代表设备或用户数。待确认的软件统一计入“其它”；规则修改不重新归类历史请求。')
const TIP_CLIENT_IPS = t('按发起请求的直连客户端 IP 统计生产请求（仅取真实网络连接对端 IP，不信任可伪造的转发头）。未记录 IP 的历史请求统一归入“未记录 IP”。')
const TIP_KEYS = t('按访问网关的 API Key 统计生产请求，不包含助手对话和模型测试。停用、删除 Key 不会删除历史用量；密钥值不会进入报表。历史没有记录身份的请求单列，不能追溯到某把 Key。')
const TIP_MODELS = t('按实际承载请求的模型统计用量、请求数与实测积分，点击任意模型可快速下钻对应请求日志。')

export function sourceName(row: StatsGroup, kind: SourceKind): string {
  if (kind === 'models') {
    return String(row.label || row.model || row.id || t('未知模型'))
  }
  if (kind === 'clients') {
    if (!row.id) return t('未记录客户端')
    return row.id === 'other' ? t('其它') : String(row.label || row.id)
  }
  if (kind === 'clientIps') {
    if (!row.id) return t('未记录 IP')
    return String(row.label || row.id)
  }
  if (row.source === 'none') return t('免鉴权调用')
  if (row.source === 'env') return t('环境变量 Key')
  if (row.source === 'local_direct') return t('本机直连')
  if (row.source !== 'key') return t('历史未记录 Key')
  return String(row.label || row.id || t('未命名'))
}

export function openRequestLogs(query: RequestDrilldown): void {
  const app = window as unknown as {
    wbRequestsPanel?: { openFiltered?: (query: RequestDrilldown) => void }
  }
  app.wbRequestsPanel?.openFiltered?.(query)
}

export function sourceIdentityKey(row: StatsGroup, kind: SourceKind): string {
  if (kind === 'models') return row.model || row.id || '__unknown__'
  if (kind === 'apiKeys') return row.filterValue || row.id || 'unknown'
  if (kind === 'clientIps') return row.filterValue || row.id || '__unknown__'
  return row.id || '__unknown__'
}

export function successTextTone(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  if (value < 0.5) return 'text-destructive'
  if (value < 0.9) return 'text-warning'
  return ''
}

export function KeyStateBadge({ row }: { row: StatsGroup }) {
  if (row.source !== 'key') return null
  const label = row.state === 'enabled' ? t('启用') : row.state === 'disabled' ? t('停用') : t('已删除')
  return <Badge shape='tag' variant={row.state === 'enabled' ? 'success' : 'outline'}>{label}</Badge>
}

export function SourceAvatar({ row, kind, size = 18 }: { row: StatsGroup; kind: SourceKind; size?: number }) {
  if (kind === 'clients') {
    return (
      <span className='report-source-avatar' style={{ width: size, height: size }}>
        <ClientIcon client={row.id || ''} label={row.label || row.id || ''} size={Math.max(14, size - 4)} />
      </span>
    )
  }
  if (kind === 'models') {
    return (
      <span className='report-source-avatar' style={{ width: size, height: size }} aria-hidden='true'>
        <svg width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round'>
          <path d='M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z' />
          <path d='M12 12 4 7.5M12 12l8-4.5M12 12v9' />
        </svg>
      </span>
    )
  }
  if (kind === 'clientIps') {
    return (
      <span className='report-source-avatar' style={{ width: size, height: size }} aria-hidden='true'>
        <svg width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round'>
          <circle cx='12' cy='12' r='9' />
          <path d='M3.6 9h16.8M3.6 15h16.8' />
          <path d='M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18' />
        </svg>
      </span>
    )
  }
  return (
    <span className='report-source-avatar' style={{ width: size, height: size }} aria-hidden='true'>
      <svg width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round'>
        <circle cx='7.5' cy='15.5' r='4.5' />
        <path d='m21 2-9.6 9.6' />
        <path d='m15.5 7.5 3 3L21 8l-3-3' />
      </svg>
    </span>
  )
}

export type SourceSort = 'credit' | 'tokens' | 'requests' | 'cost' | 'concurrency'
type KeyStateFilter = 'all' | 'enabled' | 'disabled' | 'deleted'

/** 报表积分的行读数与覆盖（结构读取，不改后端契约）。 */
export function sourceCreditOf(row: StatsGroup): number | null {
  return creditValue((row as StatsGroup & CreditUsage).credit)
}

export function sourceCreditCoverage(row: StatsGroup): CreditCoverage {
  return creditCoverage(row as StatsGroup & CreditUsage)
}

export function sourceCoverageTip(coverage: CreditCoverage): string {
  if (coverage.unknown) return t('积分覆盖数据不可用')
  if (coverage.total === 0) return t('所选范围内没有已结束的生产请求')
  if (coverage.missing > 0) {
    return t('积分覆盖 {known}/{total} 条已结束请求，{missing} 条缺失读数；缺失部分不按 Token 估算', {
      known: coverage.known, total: coverage.total, missing: coverage.missing,
    })
  }
  return t('积分覆盖完整：{total} 条已结束请求均有读数', { total: coverage.total })
}

function rowTokensOf(row: StatsGroup): number {
  return Number(row.totalTokens ?? row.tokens) || 0
}

function lookupLiveKey(row: StatsGroup, liveKeys?: ReadonlyMap<string, LiveKeyInfo>): LiveKeyInfo | undefined {
  if (!liveKeys || !liveKeys.size) return undefined
  if (row.id && liveKeys.has(row.id)) return liveKeys.get(row.id)
  if (row.filterValue && liveKeys.has(row.filterValue)) return liveKeys.get(row.filterValue)
  return undefined
}

function ConcurrencyInline({ info, enabled }: { info?: LiveKeyInfo; enabled: boolean }) {
  if (!info) return <span className='text-muted-foreground'>—</span>
  const cur = enabled ? Math.max(0, info.inFlight) : 0
  const max = info.maxConcurrent && info.maxConcurrent > 0 ? info.maxConcurrent : null
  const ratio = max ? Math.min(100, Math.round((cur / max) * 100)) : 0
  const isFull = Boolean(max && enabled && cur >= max)
  const isBusy = Boolean(max && enabled && !isFull && ratio >= 75)
  const tone = !enabled ? 'muted' : isFull ? 'warn' : isBusy ? 'warn' : cur > 0 ? 'live' : 'idle'
  return (
    <div className='report-conc-cell' title={max ? t('当前在途 {cur} / 并发上限 {max}', { cur, max }) : t('当前在途 {cur}（未设并发上限）', { cur })}>
      <div className='report-conc-head'>
        <i className={`report-conc-dot is-${tone}`} aria-hidden='true' />
        <span className={`font-mono text-[11.5px] font-semibold tabular-nums${isFull ? ' text-warning' : cur > 0 ? ' text-foreground' : ' text-muted-foreground'}`}>
          {max ? `${cur} / ${max}` : `${cur}`}
        </span>
        {!max ? <span className='text-[10px] text-muted-foreground'>{t('不限')}</span> : null}
        {isFull ? <Badge shape='tag' variant='warning' className='h-4 px-1 text-[9.5px]'>{t('已满')}</Badge> : null}
      </div>
      {max ? (
        <div className='report-conc-track'>
          <div className={`report-conc-fill is-${tone}`} style={{ width: `${ratio}%` }} />
        </div>
      ) : null}
    </div>
  )
}

function sortRows(rows: StatsGroup[], sort: SourceSort, liveKeys?: ReadonlyMap<string, LiveKeyInfo>): StatsGroup[] {
  const compareCredit = (leftValue: number | null, rightValue: number | null): number => {
    if (leftValue === null && rightValue === null) return 0
    if (leftValue === null) return 1
    if (rightValue === null) return -1
    return rightValue - leftValue
  }
  return [...rows].sort((left, right) => {
    const main = sort === 'concurrency'
      ? (lookupLiveKey(right, liveKeys)?.inFlight ?? -1) - (lookupLiveKey(left, liveKeys)?.inFlight ?? -1)
      : sort === 'credit'
        ? compareCredit(sourceCreditOf(left), sourceCreditOf(right))
        : sort === 'requests'
          ? (Number(right.requests) || 0) - (Number(left.requests) || 0)
          : sort === 'cost'
            ? (Number(right.costUsd) || 0) - (Number(left.costUsd) || 0)
            : rowTokensOf(right) - rowTokensOf(left)
    return main
      || rowTokensOf(right) - rowTokensOf(left)
      || (Number(right.requests) || 0) - (Number(left.requests) || 0)
      || String(left.filterValue || left.model || left.id || '').localeCompare(String(right.filterValue || right.model || right.id || ''))
  })
}

function formatRelativeLastUsed(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return t('刚刚')
  if (diffSec < 3600) return t('{n} 分钟前', { n: Math.floor(diffSec / 60) })
  if (diffSec < 86400) return t('{n} 小时前', { n: Math.floor(diffSec / 3600) })
  return t('{n} 天前', { n: Math.floor(diffSec / 86400) })
}

export const ApiKeyQuickCard = React.memo(function ApiKeyQuickCard({
  summary,
  metric,
  liveKeys,
  onOpenAll,
}: {
  summary: StatsSummary | null
  metric: 'tokens' | 'requests' | 'credit'
  liveKeys?: ReadonlyMap<string, LiveKeyInfo>
  onOpenAll: () => void
}) {
  const pricing = usePricingDisplay()
  const [search, setSearch] = React.useState('')
  const [inFlightOnly, setInFlightOnly] = React.useState(false)
  const [sortOverride, setSortOverride] = React.useState<'auto' | SourceSort>('auto')

  const keyRows = React.useMemo<StatsGroup[]>(() => {
    const statsList = Array.isArray(summary?.apiKeys) ? summary.apiKeys : []
    if (!liveKeys || !liveKeys.size) return statsList
    // 把尚未产生历史统计但正在运行或已启用的 Key 也合进来，保证“每把 Key = 一个用户”不漏人
    const seen = new Set<string>()
    for (const row of statsList) {
      if (row.id) seen.add(row.id)
      if (row.filterValue) seen.add(row.filterValue)
    }
    const extra: StatsGroup[] = []
    liveKeys.forEach(info => {
      if (seen.has(info.id) || seen.has(`key:${info.id}`)) return
      if (!info.enabled && info.inFlight <= 0) return
      extra.push({
        id: info.id,
        filterValue: `key:${info.id}`,
        label: info.name || info.id,
        source: 'key',
        state: info.enabled ? 'enabled' : 'disabled',
        requests: 0,
        success: 0,
        failures: 0,
        totalTokens: 0,
        costUsd: 0,
        credit: null,
        creditKnownRequests: 0,
        creditMissingRequests: 0,
      })
    })
    return extra.length ? [...statsList, ...extra] : statsList
  }, [summary?.apiKeys, liveKeys])

  const effectiveSort: SourceSort = sortOverride === 'auto'
    ? (metric === 'credit' ? 'credit' : metric === 'requests' ? 'requests' : 'tokens')
    : sortOverride

  const filtered = React.useMemo(() => {
    const needle = search.trim().toLowerCase()
    return keyRows.filter(row => {
      const live = lookupLiveKey(row, liveKeys)
      if (inFlightOnly && !(live && live.inFlight > 0)) return false
      if (!needle) return true
      const name = sourceName(row, 'apiKeys').toLowerCase()
      const id = String(row.id || row.filterValue || '').toLowerCase()
      return name.includes(needle) || id.includes(needle)
    })
  }, [keyRows, liveKeys, inFlightOnly, search])

  const sorted = React.useMemo(() => sortRows(filtered, effectiveSort, liveKeys), [filtered, effectiveSort, liveKeys])
  if (!summary || !keyRows.length) return null

  const totalInFlight = keyRows.reduce((sum, row) => sum + (lookupLiveKey(row, liveKeys)?.inFlight ?? 0), 0)
  const activeKeyCount = keyRows.filter(row => (lookupLiveKey(row, liveKeys)?.inFlight ?? 0) > 0).length
  const enabledCount = keyRows.filter(row => row.source === 'key' && row.state === 'enabled').length
  const totalMetric = sorted.reduce((sum, row) => {
    if (effectiveSort === 'concurrency') return sum + (lookupLiveKey(row, liveKeys)?.inFlight ?? 0)
    if (effectiveSort === 'credit') return sum + (sourceCreditOf(row) ?? 0)
    if (effectiveSort === 'cost') return sum + (Number(row.costUsd) || 0)
    return sum + (effectiveSort === 'requests' ? (Number(row.requests) || 0) : rowTokensOf(row))
  }, 0)

  const sortOptions: readonly SegmentedControlOption<'auto' | SourceSort>[] = [
    { value: 'auto', label: t('随口径') },
    { value: 'concurrency', label: t('按并发') },
    { value: 'credit', label: t('按积分') },
    { value: 'tokens', label: t('按 Token') },
    { value: 'requests', label: t('按请求') },
  ]

  return (
    <Card render={<section />} className='report-card report-keys-quick-card' aria-label={t('用户（API Key）实时并发与消耗')}>
      <CardHeader className='report-card-header'>
        <CardTitle>{t('用户（API Key）并发与消耗')}</CardTitle>
        <span className='report-card-meta'>
          {t('{total} 个用户 · {enabled} 把启用中 · 当前在途 {conc}', {
            total: formatInt(keyRows.length),
            enabled: formatInt(enabledCount),
            conc: formatInt(totalInFlight),
          })}
        </span>
        <div className='report-header-actions'>
          <SegmentedControl<'auto' | SourceSort>
            options={sortOptions}
            value={sortOverride}
            onValueChange={setSortOverride}
            aria-label={t('用户消耗排序')}
          />
          <Button
            type='button'
            variant='outline'
            size='xs'
            onClick={() => {
              const app = window as unknown as { wbApp?: { showPage?: (page: string) => void } }
              app.wbApp?.showPage?.('keys')
            }}
          >
            {t('管理 Key')}
          </Button>
          <Button type='button' variant='ghost' size='xs' onClick={onOpenAll}>
            {t('全部维度透视 →')}
          </Button>
        </div>
      </CardHeader>

      <div className='report-source-filterbar'>
        <Input
          value={search}
          onChange={event => setSearch(event.target.value)}
          placeholder={t('搜索用户 / API Key 名称…')}
          className='report-source-search h-7 text-xs'
          aria-label={t('搜索用户或 API Key')}
        />
        <Button
          type='button'
          variant={inFlightOnly ? 'default' : 'outline'}
          size='xs'
          onClick={() => setInFlightOnly(prev => !prev)}
        >
          {t('仅看在途 ({n})', { n: formatInt(activeKeyCount) })}
        </Button>
        <span className='report-source-filter-count'>
          {t('每把 Key 视作独立用户 · 点击行直接看该用户调用日志')}
        </span>
      </div>

      {sorted.length ? (
        <div className='report-keys-quick-wrap'>
          <table className='report-dense-table report-source-table'>
            <thead>
              <tr>
                <th>{t('用户 / API Key')}</th>
                <th>{t('实时并发')}</th>
                <th>{t('配额限制')}</th>
                <th className='is-num'>{t('请求 / 成功率')}</th>
                <th className='is-num'>{t('Token / 缓存')}</th>
                <th className='is-num'>{t('积分 / 覆盖')}</th>
                <th className='is-num'>{t('预估费用')}</th>
                <th className='is-num'>{t('最近调用')}</th>
                <th className='is-act'>{t('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(row => {
                const key = sourceIdentityKey(row, 'apiKeys')
                const name = sourceName(row, 'apiKeys')
                const live = lookupLiveKey(row, liveKeys)
                const enabled = row.source !== 'key' || row.state === 'enabled'
                const rowCredit = sourceCreditOf(row)
                const coverage = sourceCreditCoverage(row)
                const rowTok = rowTokensOf(row)
                const creditUnknown = effectiveSort === 'credit' && rowCredit === null
                const metricVal = effectiveSort === 'concurrency'
                  ? (live?.inFlight ?? 0)
                  : effectiveSort === 'credit'
                    ? (rowCredit ?? 0)
                    : effectiveSort === 'cost'
                      ? (Number(row.costUsd) || 0)
                      : effectiveSort === 'requests'
                        ? (Number(row.requests) || 0)
                        : rowTok
                const pct = totalMetric > 0 && !creditUnknown ? (metricVal / totalMetric) * 100 : 0
                const successRate = typeof row.successRate === 'number' && Number.isFinite(row.successRate)
                  ? row.successRate
                  : (Number(row.requests) > 0 && row.success != null ? Number(row.success) / Number(row.requests) : null)
                const cacheRateText = typeof row.cacheRate === 'number' && Number.isFinite(row.cacheRate)
                  ? formatPercent(row.cacheRate)
                  : '—'
                return (
                  <tr key={key} className='report-source-row' onClick={() => openRequestLogs({
                    startDate: summary.startDate,
                    endDate: summary.endDate,
                    apiKey: row.filterValue || 'unknown',
                  })}>
                    <td className='report-source-name-cell'>
                      <div className='flex items-center gap-2 min-w-0'>
                        <SourceAvatar row={row} kind='apiKeys' size={18} />
                        <div className='min-w-0 flex-1'>
                          <div className='flex items-center gap-1.5 min-w-0'>
                            <span className='truncate font-medium text-foreground' title={name}>{name}</span>
                            <KeyStateBadge row={row} />
                          </div>
                          <div className='mt-0.5 flex items-center gap-1.5'>
                            <Meter value={pct} className='w-16' trackClassName='h-1 bg-surface-2' aria-label={`${name} ${pct.toFixed(1)}%`} />
                            <span className='text-[10.5px] text-muted-foreground tabular-nums'>{creditUnknown ? '—' : `${pct.toFixed(1)}%`}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <ConcurrencyInline info={live} enabled={enabled} />
                    </td>
                    <td>
                      {live ? (
                        <div className='flex items-center gap-1.5 text-[11px] tabular-nums'>
                          {live.exceeded ? <Badge shape='tag' variant='warning' className='h-4 px-1 text-[9.5px]'>{t('超额')}</Badge> : null}
                          <span className={live.quotaSummary ? 'text-foreground' : 'text-muted-foreground'}>
                            {live.quotaSummary || t('不限')}
                          </span>
                        </div>
                      ) : <span className='text-muted-foreground'>—</span>}
                    </td>
                    <td className='is-num'>
                      <div className='font-medium text-foreground'>{formatInt(row.requests)}</div>
                      <div className={`text-[10.5px] ${successTextTone(successRate) || 'text-muted-foreground'}`}>
                        {successRate === null ? '—' : formatPercent(successRate)}
                      </div>
                    </td>
                    <td className='is-num'>
                      <div className='text-foreground'>{formatTokens(rowTok)}</div>
                      <div className='text-[10.5px] text-muted-foreground'>{t('缓存 {rate}', { rate: cacheRateText })}</div>
                    </td>
                    <td className='is-num' title={sourceCoverageTip(coverage)}>
                      <div className={`font-semibold ${rowCredit === null ? 'metric-unknown' : 'text-credit'}`}>
                        {rowCredit === null ? '—' : formatCredit(rowCredit)}
                      </div>
                      <div className='text-[10px] text-muted-foreground tabular-nums'>
                        {formatInt(coverage.known)}/{formatInt(coverage.total)}
                        {coverage.missing > 0 ? <span className='text-warning'> · -{formatInt(coverage.missing)}</span> : null}
                      </div>
                    </td>
                    <td className='is-num text-muted-foreground'>
                      {row.costUsd ? formatCost(row.costUsd, pricing.currency, pricing.exchangeRate) : '—'}
                    </td>
                    <td className='is-num text-muted-foreground text-[11px]'>
                      {formatRelativeLastUsed(row.lastUsedAt)}
                    </td>
                    <td className='is-act'>
                      <Button
                        type='button'
                        variant='ghost'
                        size='xs'
                        onClick={event => {
                          event.stopPropagation()
                          openRequestLogs({
                            startDate: summary.startDate,
                            endDate: summary.endDate,
                            apiKey: row.filterValue || 'unknown',
                          })
                        }}
                      >
                        {t('查日志')}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty style={{ padding: '18px 0' }}>
          {inFlightOnly ? t('当前没有正在并发运行的 Key') : t('没有匹配的用户 Key')}
        </Empty>
      )}
    </Card>
  )
})

export const SourceStatsPanel = React.memo(function SourceStatsPanel({
  summary,
  range,
  dates,
  origin,
  liveKeys,
}: {
  summary: StatsSummary
  range: string
  dates?: CustomRange
  origin?: string
  liveKeys?: ReadonlyMap<string, LiveKeyInfo>
}) {
  const pricing = usePricingDisplay()
  const keyRows = Array.isArray(summary.apiKeys) ? summary.apiKeys : null
  const clientIpRows = Array.isArray(summary.clientIps) ? summary.clientIps : null
  const clientRows = Array.isArray(summary.clients) ? summary.clients : null
  const modelRows = Array.isArray(summary.models) ? summary.models : null

  const [kind, setKind] = React.useState<SourceKind>(() => (
    keyRows ? 'apiKeys' : clientRows ? 'clients' : clientIpRows ? 'clientIps' : 'models'
  ))
  const [sort, setSort] = React.useState<SourceSort>('credit')
  const [search, setSearch] = React.useState('')
  const [keyState, setKeyState] = React.useState<KeyStateFilter>('all')
  const [selectedByKind, setSelectedByKind] = React.useState<Record<SourceKind, string | null>>({
    apiKeys: null,
    clientIps: null,
    clients: null,
    models: null,
  })

  const activeKind: SourceKind = kind === 'apiKeys' && keyRows
    ? 'apiKeys'
    : kind === 'clientIps' && clientIpRows
      ? 'clientIps'
      : kind === 'clients' && clientRows
        ? 'clients'
        : kind === 'models' && modelRows
          ? 'models'
          : keyRows ? 'apiKeys' : clientRows ? 'clients' : clientIpRows ? 'clientIps' : 'models'

  const tabOptions = React.useMemo<readonly SegmentedControlOption<SourceKind>[]>(() => {
    const list: SegmentedControlOption<SourceKind>[] = []
    if (keyRows) list.push({ value: 'apiKeys', label: t('API Key'), count: keyRows.length })
    if (modelRows) list.push({ value: 'models', label: t('模型'), count: modelRows.length })
    if (clientIpRows) list.push({ value: 'clientIps', label: t('客户端 IP'), count: clientIpRows.length })
    if (clientRows) list.push({ value: 'clients', label: t('客户端'), count: clientRows.length })
    return list
  }, [keyRows?.length, modelRows?.length, clientIpRows?.length, clientRows?.length])

  const sortOptions = React.useMemo<readonly SegmentedControlOption<SourceSort>[]>(() => [
    { value: 'credit', label: t('按积分') },
    { value: 'tokens', label: t('按 Token') },
    { value: 'requests', label: t('按请求数') },
    { value: 'cost', label: t('按费用') },
  ], [])

  const keyStateOptions = React.useMemo<readonly SegmentedControlOption<KeyStateFilter>[]>(() => [
    { value: 'all', label: t('全部') },
    { value: 'enabled', label: t('启用') },
    { value: 'disabled', label: t('停用') },
    { value: 'deleted', label: t('已删除') },
  ], [])

  const rawList = activeKind === 'apiKeys'
    ? (keyRows || [])
    : activeKind === 'clientIps'
      ? (clientIpRows || [])
      : activeKind === 'models'
        ? (modelRows || [])
        : (clientRows || [])

  const filteredList = React.useMemo(() => {
    const needle = search.trim().toLowerCase()
    return rawList.filter(row => {
      if (activeKind === 'apiKeys' && keyState !== 'all') {
        if (row.source !== 'key' || row.state !== keyState) return false
      }
      if (!needle) return true
      const name = sourceName(row, activeKind).toLowerCase()
      const id = String(row.id || row.model || row.filterValue || '').toLowerCase()
      return name.includes(needle) || id.includes(needle)
    })
  }, [rawList, activeKind, keyState, search])

  const sorted = React.useMemo(() => sortRows(filteredList, sort, liveKeys), [filteredList, sort, liveKeys])

  const totalMetric = React.useMemo(
    () => sorted.reduce((sum, row) => {
      if (sort === 'credit') return sum + (sourceCreditOf(row) ?? 0)
      if (sort === 'cost') return sum + (Number(row.costUsd) || 0)
      return sum + (sort === 'requests' ? (Number(row.requests) || 0) : rowTokensOf(row))
    }, 0),
    [sorted, sort],
  )
  const totalTokensSum = React.useMemo(
    () => rawList.reduce((sum, row) => sum + rowTokensOf(row), 0),
    [rawList],
  )

  const currentSelectionKey = selectedByKind[activeKind]
  const selected = React.useMemo(() => {
    if (!sorted.length) return null
    if (currentSelectionKey) {
      const matched = sorted.find(row => sourceIdentityKey(row, activeKind) === currentSelectionKey)
      if (matched) return matched
    }
    if (activeKind === 'apiKeys') {
      return sorted.find(row => row.source === 'key' && row.state === 'enabled') || sorted[0]
    }
    return sorted[0]
  }, [sorted, currentSelectionKey, activeKind])

  const isKey = activeKind === 'apiKeys'
  const isIp = activeKind === 'clientIps'
  const isModel = activeKind === 'models'
  const queryOf = (row: StatsGroup, extra: Partial<RequestDrilldown> = {}): RequestDrilldown => ({
    startDate: summary.startDate,
    endDate: summary.endDate,
    ...(isKey
      ? { apiKey: row.filterValue || 'unknown' }
      : isIp
        ? { clientIp: row.filterValue || (row.id || '__unknown__') }
        : isModel
          ? { model: row.model || row.id || '' }
          : { client: row.id || '' }),
    ...extra,
  })

  const activeTip = isKey ? TIP_KEYS : isIp ? TIP_CLIENT_IPS : isModel ? TIP_MODELS : TIP_CLIENTS

  return (
    <>
      <Card render={<section />} className='report-card report-source-panel'>
        <CardHeader className='report-card-header'>
          <CardTitle>{t('API 用量与调用来源')}</CardTitle>
          {tabOptions.length > 1 ? (
            <SegmentedControl<SourceKind>
              options={tabOptions}
              value={activeKind}
              onValueChange={next => {
                setKind(next)
                setSearch('')
              }}
              aria-label={t('选择来源维度')}
            />
          ) : (
            <span className='report-card-meta'>{t('{n} 项', { n: formatInt(sorted.length) })}</span>
          )}
          <span className='tip-q' data-tip={activeTip} />
          <div className='report-header-actions'>
            <SegmentedControl<SourceSort>
              options={sortOptions}
              value={sort}
              onValueChange={setSort}
              aria-label={t('统计排序')}
            />
          </div>
        </CardHeader>

        <div className='report-source-filterbar'>
          <Input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder={isKey ? t('搜索 API Key 名称…') : isIp ? t('搜索客户端 IP…') : isModel ? t('搜索模型名称…') : t('搜索客户端…')}
            className='report-source-search h-7 text-xs'
            aria-label={t('筛选当前维度列表')}
          />
          {isKey ? (
            <SegmentedControl<KeyStateFilter>
              options={keyStateOptions}
              value={keyState}
              onValueChange={setKeyState}
              aria-label={t('按 Key 状态筛选')}
            />
          ) : null}
          <span className='report-source-filter-count'>
            {sorted.length === rawList.length
              ? t('共 {n} 项', { n: formatInt(rawList.length) })
              : t('匹配 {matched} / {total} 项', { matched: formatInt(sorted.length), total: formatInt(rawList.length) })}
          </span>
        </div>

        {sorted.length && selected ? (
          <div className='report-source-workbench'>
            <div className='report-source-table-pane'>
              <table className='report-dense-table report-source-table' role='grid' aria-label={t('来源用量明细表')}>
                <thead>
                  <tr>
                    <th>{isKey ? t('用户 / API Key') : isIp ? t('客户端 IP') : isModel ? t('模型') : t('客户端')}</th>
                    {isKey ? <th>{t('并发')}</th> : null}
                    <th className='is-num'>{t('请求 / 成功率')}</th>
                    <th className='is-num'>{t('Token')}</th>
                    <th className='is-num'>{t('缓存率')}</th>
                    <th className='is-num'>{t('费用')}</th>
                    <th className='is-num'>{t('积分 / 覆盖')}</th>
                    <th className='is-act'>{t('日志')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map(row => {
                    const key = sourceIdentityKey(row, activeKind)
                    const active = key === sourceIdentityKey(selected, activeKind)
                    const rowCredit = sourceCreditOf(row)
                    const coverage = sourceCreditCoverage(row)
                    const creditUnknown = sort === 'credit' && rowCredit === null
                    const rowTok = rowTokensOf(row)
                    const metricVal = sort === 'credit'
                      ? (rowCredit ?? 0)
                      : sort === 'cost'
                        ? (Number(row.costUsd) || 0)
                        : sort === 'requests'
                          ? (Number(row.requests) || 0)
                          : rowTok
                    const pct = totalMetric > 0 && !creditUnknown ? (metricVal / totalMetric) * 100 : 0
                    const name = sourceName(row, activeKind)
                    const successRate = typeof row.successRate === 'number' && Number.isFinite(row.successRate)
                      ? row.successRate
                      : (Number(row.requests) > 0 && row.success != null ? Number(row.success) / Number(row.requests) : null)
                    return (
                      <tr
                        key={key}
                        data-selected={active || undefined}
                        className='report-source-row'
                        onClick={() => setSelectedByKind(prev => ({ ...prev, [activeKind]: key }))}
                      >
                        <td className='report-source-name-cell'>
                          <div className='flex items-center gap-2 min-w-0'>
                            <SourceAvatar row={row} kind={activeKind} size={18} />
                            <div className='min-w-0 flex-1'>
                              <div className='flex items-center gap-1.5 min-w-0'>
                                <span className={`truncate font-medium text-foreground${isIp || isModel ? ' font-mono text-[11.5px]' : ''}`} title={name}>
                                  {name}
                                </span>
                                {isKey ? <KeyStateBadge row={row} /> : null}
                              </div>
                              <div className='mt-0.5 flex items-center gap-1.5'>
                                <Meter value={pct} className='w-16' trackClassName='h-1 bg-surface-2' aria-label={`${name} ${pct.toFixed(1)}%`} />
                                <span className='text-[10.5px] text-muted-foreground tabular-nums'>{creditUnknown ? '—' : `${pct.toFixed(1)}%`}</span>
                              </div>
                            </div>
                          </div>
                        </td>
                        {isKey ? (
                          <td>
                            <ConcurrencyInline info={lookupLiveKey(row, liveKeys)} enabled={row.source !== 'key' || row.state === 'enabled'} />
                          </td>
                        ) : null}
                        <td className='is-num'>
                          <div className='font-medium text-foreground'>{formatInt(row.requests)}</div>
                          <div className={`text-[10.5px] ${successTextTone(successRate) || 'text-muted-foreground'}`}>
                            {successRate === null ? '—' : formatPercent(successRate)}
                          </div>
                        </td>
                        <td className='is-num text-foreground'>{formatTokens(rowTok)}</td>
                        <td className='is-num text-muted-foreground'>
                          {typeof row.cacheRate === 'number' && Number.isFinite(row.cacheRate) ? formatPercent(row.cacheRate) : '—'}
                        </td>
                        <td className='is-num text-muted-foreground'>
                          {row.costUsd ? formatCost(row.costUsd, pricing.currency, pricing.exchangeRate) : '—'}
                        </td>
                        <td className='is-num' title={sourceCoverageTip(coverage)}>
                          <div className={`font-semibold ${rowCredit === null ? 'metric-unknown' : 'text-credit'}`}>
                            {rowCredit === null ? '—' : formatCredit(rowCredit)}
                          </div>
                          <div className='text-[10px] text-muted-foreground tabular-nums'>
                            {formatInt(coverage.known)}/{formatInt(coverage.total)}
                            {coverage.missing > 0 ? <span className='text-warning'> · -{formatInt(coverage.missing)}</span> : null}
                          </div>
                        </td>
                        <td className='is-act'>
                          <Button
                            type='button'
                            variant='ghost'
                            size='xs'
                            onClick={event => {
                              event.stopPropagation()
                              openRequestLogs(queryOf(row))
                            }}
                          >
                            {t('查日志')}
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <SourceDetailPane
              kind={activeKind}
              selected={selected}
              totalTokensSum={totalTokensSum}
              summary={summary}
              range={range}
              dates={dates}
              origin={origin}
              liveKey={isKey ? lookupLiveKey(selected, liveKeys) : undefined}
              onDrilldown={extra => openRequestLogs(queryOf(selected, extra))}
            />
          </div>
        ) : (
          <Empty style={{ padding: '24px 0' }}>
            {rawList.length ? t('没有匹配的记录，请调整搜索词或状态筛选') : t('所选范围内暂无请求')}
          </Empty>
        )}
      </Card>
      <p className='report-source-note'>
        {t('只统计已结束的生产请求；失败请求仍计入请求数，Token 用量沿用现有成功请求口径。')}
        {' '}
        {t('积分只累计上游上报的有效读数；缺失读数不按 Token 估算，带 -N 表示缺失条数。')}
      </p>
    </>
  )
})
