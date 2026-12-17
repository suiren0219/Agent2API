import * as React from 'react'
import { Badge, Button, Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, Empty, SegmentedControl, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@ui'
import { formatInt, formatTokens, type CustomRange, type StatsGroup, type StatsSummary } from '../report-charts'
import { creditCoverage, creditValue, formatCredit, type CreditCoverage, type CreditUsage } from '../../../../ui-shared/credit-usage'
import { openRequestLogs, sourceName } from './source-stats'
import { t } from '../../i18n'

type DetailData = NonNullable<StatsSummary['apiKeyDetail']> & CreditUsage
type DetailRow = StatsGroup & CreditUsage
type DetailSort = 'credit' | 'tokens' | 'requests'

function creditOf(row: StatsGroup): number | null {
  return creditValue((row as DetailRow).credit)
}

function coverageText(coverage: CreditCoverage): string {
  if (coverage.unknown) return t('积分覆盖数据不可用')
  if (coverage.total === 0) return t('所选范围内没有已结束的生产请求')
  if (coverage.missing > 0) {
    return t('{known}/{total} 条已结束请求有积分读数，{missing} 条缺失', {
      known: coverage.known, total: coverage.total, missing: coverage.missing,
    })
  }
  return t('{total} 条已结束请求均有积分读数', { total: coverage.total })
}

/** 紫色积分读数；null = 未知灰「—」，真实 0 保留为「0」，覆盖不完整时加 *。 */
function CreditCell({ row }: { row: StatsGroup }) {
  const credit = creditOf(row)
  const coverage = creditCoverage(row as DetailRow)
  return (
    <span className={credit === null ? 'text-muted-foreground' : 'text-credit'} title={coverageText(coverage)}>
      {credit === null ? '—' : formatCredit(credit)}
      {coverage.missing > 0 ? <sup className='ml-0.5 text-[10px]'>*</sup> : null}
    </span>
  )
}

export function ApiKeyUsageDialog({ target, range, dates, onClose }: {
  target: StatsGroup; range: string; dates?: CustomRange; onClose: () => void
}) {
  const [data, setData] = React.useState<StatsSummary | null>(null)
  const [error, setError] = React.useState('')
  const [sort, setSort] = React.useState<DetailSort>('credit')
  const filterValue = target.filterValue || 'unknown'
  React.useEffect(() => {
    let cancelled = false
    setData(null)
    setError('')
    const api = (window as unknown as { workbuddyDesktop?: {
      getStatsSummary(range: string, dates?: CustomRange, options?: { apiKey?: string; view?: string }): Promise<StatsSummary>
    } }).workbuddyDesktop
    if (!api) { setError(t('后端桥不可用')); return }
    void api.getStatsSummary(range, dates, { apiKey: filterValue, view: 'sourceDetail' }).then(value => {
      if (!cancelled) setData(value)
    }).catch(failure => {
      if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { cancelled = true }
  }, [range, dates?.start, dates?.end, filterValue])
  const detail = data?.apiKeyDetail as DetailData | null | undefined
  const detailCredit = creditValue(detail?.credit)
  const detailCoverage = creditCoverage(detail || {})
  const totalTokens = Number(detail?.totalTokens) || 0
  const sortOptions = React.useMemo(() => [
    { value: 'credit', label: t('按积分') },
    { value: 'tokens', label: t('按 Token') },
    { value: 'requests', label: t('按请求数') },
  ], [])
  const showRows = (source: StatsGroup[] | undefined, clients: boolean) => {
    const compareCredit = (leftValue: number | null, rightValue: number | null): number => {
      if (leftValue === null && rightValue === null) return 0
      if (leftValue === null) return 1
      if (rightValue === null) return -1
      return rightValue - leftValue
    }
    // 排序作用在「当前 Key 范围」的分布明细上；未知积分排在有读数的行之后
    const rows = [...(source || [])].sort((left, right) => {
      const main = sort === 'credit'
        ? compareCredit(creditOf(left), creditOf(right))
        : sort === 'requests'
          ? (Number(right.requests) || 0) - (Number(left.requests) || 0)
          : (Number(right.totalTokens) || 0) - (Number(left.totalTokens) || 0)
      return main
        || (Number(right.totalTokens) || 0) - (Number(left.totalTokens) || 0)
        || (Number(right.requests) || 0) - (Number(left.requests) || 0)
        || String(left.model || left.id || '').localeCompare(String(right.model || right.id || ''))
    })
    return rows.length ? (
      <Table><TableHeader><TableRow>
        <TableHead>{clients ? t('客户端') : t('模型')}</TableHead>
        <TableHead className='text-right'>{t('请求数')}</TableHead>
        <TableHead className='text-right'>{t('总 Token')}</TableHead>
        <TableHead className='text-right'>{t('Token 占比')}</TableHead>
        <TableHead className='text-right' title={t('积分占比的分母是当前 API Key 范围内已上报的积分合计')}>{t('积分')}</TableHead>
        <TableHead className='text-right'>{t('积分占比')}</TableHead>
        <TableHead className='text-right'>{t('操作')}</TableHead>
      </TableRow></TableHeader><TableBody>{rows.map((row, index) => {
        const rowCredit = creditOf(row)
        const creditShare = rowCredit === null || detailCredit === null || detailCredit === 0
          ? '—' : `${(rowCredit / detailCredit * 100).toFixed(1)}%`
        return (
          <TableRow key={row.id || row.model || index}>
            <TableCell>{clients ? sourceName(row, 'clients') : row.label || row.model || t('未知模型')}</TableCell>
            <TableCell className='text-right'>{formatInt(row.requests)}</TableCell>
            <TableCell className='text-right'>{formatTokens(row.totalTokens)}</TableCell>
            <TableCell className='text-right'>{totalTokens ? `${((Number(row.totalTokens) || 0) / totalTokens * 100).toFixed(1)}%` : '—'}</TableCell>
            <TableCell className='text-right'><CreditCell row={row} /></TableCell>
            <TableCell className='text-right'>{creditShare}</TableCell>
            <TableCell className='text-right'><Button variant='ghost' size='sm' onClick={() => {
              openRequestLogs({ apiKey: filterValue, startDate: data?.startDate, endDate: data?.endDate,
                ...(clients ? { client: row.id || '' } : { model: row.model || '' }) })
              onClose()
            }}>{t('请求日志')}</Button></TableCell>
          </TableRow>
        )
      })}</TableBody></Table>
    ) : <Empty>{t('没有可恢复的维度明细')}</Empty>
  }
  const totalCreditClass = detailCredit === null ? 'text-muted-foreground' : 'text-credit'
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className='max-w-[900px]'>
        <DialogHeader><DialogTitle>{t('API Key 用量详情')} · {sourceName(target, 'apiKeys')}</DialogTitle></DialogHeader>
        <DialogBody>
          <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
            <span>{data?.startDate} ～ {data?.endDate}</span>
            <span>{t('请求数')} {detail ? formatInt(detail.requests) : '—'}</span>
            <span>{t('总 Token')} {detail ? formatTokens(detail.totalTokens) : '—'}</span>
            <span>{t('总积分')} <span className={totalCreditClass}>{detailCredit === null ? '—' : formatCredit(detailCredit)}</span></span>
            <span>{coverageText(detailCoverage)}</span>
            {target.source !== 'key' ? <Badge variant='outline'>{sourceName(target, 'apiKeys')}</Badge> : null}
          </div>
          <div className='mt-3 flex flex-wrap items-center gap-2 text-xs'>
            <span className='text-muted-foreground'>{t('分布排序')}</span>
            <SegmentedControl options={sortOptions} value={sort} onValueChange={value => setSort(value as DetailSort)}
              aria-label={t('分布排序')} />
          </div>
          {error ? <Empty className='text-destructive'>{error}</Empty> : !data ? <Empty>{t('正在加载…')}</Empty> : (
            <>
              {detail?.detailsComplete === false ? <p className='text-xs text-warning'>{t('历史明细不完整，输入、输出与缓存读数无法恢复')}</p> : null}
              <h3 className='mt-4 mb-2 font-semibold'>{t('客户端分布')}</h3>
              {showRows(detail?.clients, true)}
              <h3 className='mt-4 mb-2 font-semibold'>{t('模型分布')}</h3>
              {showRows(detail?.models, false)}
              <p className='mt-3 text-xs text-muted-foreground'>{t('分布来自保留的日报来源明细；无法恢复的历史不反推客户端或模型。积分只累计上游上报的有效读数，缺失部分不按 Token 估算。')}</p>
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
