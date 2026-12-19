import * as React from 'react'
import { StatusDot } from '@ui'
import { t } from '../../i18n'
import { formatCost, type PricingDisplay } from '../model-pricing'
import { ProcessSignalIcon, type SignalIconKind } from './request-signal-icons'

export type RequestSummary = {
  total: number
  completed: number
  ok: number
  failed: number
  running: number
  stream: number
  nonStream: number
  retried: number
  sensitive: number
  privacy: number
  costUsd: number | null
}

function FacetButton({
  label,
  count,
  active,
  icon,
  toneClass = '',
  title,
  onClick,
}: {
  label: string
  count: number
  active: boolean
  icon?: SignalIconKind
  toneClass?: string
  title?: string
  onClick: () => void
}) {
  const classes = ['req-facet-btn']
  if (toneClass) classes.push(toneClass)
  if (active) classes.push('is-active')
  if (count === 0 && !active) classes.push('is-zero')
  return (
    <button
      type='button'
      className={classes.join(' ')}
      aria-pressed={active}
      title={title}
      onClick={onClick}
    >
      {icon ? <ProcessSignalIcon kind={icon} size={11} className='req-facet-ico' /> : null}
      <span>{label}</span>
      <span className='req-facet-cnt'>{count.toLocaleString('zh-CN')}</span>
    </button>
  )
}

export function RequestQuickFacets({
  summary,
  status,
  stream,
  event,
  runningOnly,
  onToggleFailed,
  onToggleNonStream,
  onToggleEvent,
}: {
  summary: RequestSummary
  status: string
  stream: string
  event: string
  runningOnly: boolean
  onToggleFailed: () => void
  onToggleNonStream: () => void
  onToggleEvent: (kind: 'retry' | 'sensitive' | 'privacy') => void
}) {
  return (
    <div className='req-facet-strip' role='group' aria-label={t('快速筛选')}>
      <FacetButton
        label={t('失败')}
        count={summary.failed}
        active={!runningOnly && status === 'error'}
        toneClass='is-danger'
        onClick={onToggleFailed}
      />
      <FacetButton
        label={t('非流式')}
        count={summary.nonStream}
        active={stream === 'non_stream'}
        onClick={onToggleNonStream}
      />
      <FacetButton
        label={t('重试')}
        icon='retry'
        count={summary.retried}
        active={event === 'retry'}
        onClick={() => onToggleEvent('retry')}
      />
      <FacetButton
        label={t('替换')}
        icon='sensitive'
        count={summary.sensitive}
        active={event === 'sensitive'}
        onClick={() => onToggleEvent('sensitive')}
      />
      <FacetButton
        label={t('脱敏/拦截')}
        icon='privacy_mask'
        count={summary.privacy}
        active={event === 'privacy'}
        toneClass='is-danger'
        onClick={() => onToggleEvent('privacy')}
      />
    </div>
  )
}

export function RequestSummaryStrip({
  summary,
  pricing,
  status,
  stream,
  event,
  runningOnly,
  onToggleFailed,
  onToggleNonStream,
  onToggleEvent,
}: {
  summary: RequestSummary
  pricing: PricingDisplay
  status: string
  stream: string
  event: string
  runningOnly: boolean
  onToggleFailed: () => void
  onToggleNonStream: () => void
  onToggleEvent: (kind: 'retry' | 'sensitive' | 'privacy') => void
}) {
  const completed = Math.max(0, summary.completed || (summary.ok + summary.failed))
  const successRate = completed > 0 ? `${((summary.ok / completed) * 100).toFixed(1)}%` : '—'
  const rateTone = completed > 0 && summary.ok / completed < 0.85
    ? 'is-danger'
    : completed > 0 && summary.ok / completed < 0.96
      ? 'is-warn'
      : 'is-ok'
  const streamTotal = summary.stream + summary.nonStream
  const streamPct = streamTotal > 0 ? `${Math.round((summary.stream / streamTotal) * 100)}%` : '—'

  return (
    <div className='req-summary-strip' aria-label={t('请求汇总与快速筛选')}>
      <div className='req-summary-kpis'>
        <span className='req-summary-kpi'>
          <span className='req-summary-k'>{t('成功率')}</span>
          <strong className={`req-summary-v ${rateTone}`}>{successRate}</strong>
          <small className='req-summary-sub'>{summary.ok.toLocaleString('zh-CN')}/{completed.toLocaleString('zh-CN')}</small>
        </span>
        {summary.running > 0 ? (
          <span className='req-summary-kpi is-live'>
            <StatusDot pulse className='size-[5px] bg-info' />
            <span className='req-summary-k'>{t('进行中')}</span>
            <strong className='req-summary-v is-info'>{summary.running.toLocaleString('zh-CN')}</strong>
          </span>
        ) : null}
        <span className='req-summary-kpi'>
          <span className='req-summary-k'>{t('流式')}</span>
          <strong className='req-summary-v'>{streamPct}</strong>
        </span>
        {summary.costUsd !== null && Number.isFinite(summary.costUsd) ? (
          <span className='req-summary-kpi'>
            <span className='req-summary-k'>{t('预估费用')}</span>
            <strong className='req-summary-v'>
              {formatCost(summary.costUsd, pricing.currency, pricing.exchangeRate)}
            </strong>
          </span>
        ) : null}
      </div>

      <RequestQuickFacets
        summary={summary}
        status={status}
        stream={stream}
        event={event}
        runningOnly={runningOnly}
        onToggleFailed={onToggleFailed}
        onToggleNonStream={onToggleNonStream}
        onToggleEvent={onToggleEvent}
      />
    </div>
  )
}
