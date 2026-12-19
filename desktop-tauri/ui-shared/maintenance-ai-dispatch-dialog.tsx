import * as React from 'react'
import {
  Alert, Badge, Button, Dialog, DialogBody, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle, Empty, Field, FieldLabel, Input,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Spinner,
  Switch, Textarea, cn,
} from '@ui'
import { t } from '../ui-kit/src/i18n'
import { stamp } from './maintenance-format'
import type {
  AiDispatchConfig, AiDispatchModelGroup, AiDispatchPlan, MaintenanceApi,
} from './maintenance-types'

const DEFAULT_PROMPT = '优先消耗 7 天内即将到期且仍有剩余积分的账号，避免过期浪费；余额充裕且无临期压力的账号排后；余额耗尽或凭证异常的账号沉底。'

function summarizeDraft(draft: AiDispatchConfig): string {
  if (!draft.enabled) return t('每日 AI 调度已关闭')
  const mode = draft.autoApply ? t('自动应用') : t('仅生成建议')
  const model = draft.aiModel.trim() || t('自动选模型')
  return t('每天 {time} · {mode} · {model}', { time: draft.runTime, mode, model })
}

function formatExpiry(ts: number | null | undefined): string {
  if (!ts) return t('无临期积分')
  const diff = ts - Date.now()
  if (diff <= 0) return t('已临近到期')
  const hours = Math.max(1, Math.floor(diff / 3_600_000))
  if (hours < 24) return t('{n} 小时后到期', { n: hours })
  const days = Math.round(hours / 24)
  return t('{n} 天后到期', { n: days })
}

function isUrgentExpiry(ts: number | null | undefined): boolean {
  if (!ts) return false
  return ts - Date.now() <= 7 * 86_400_000
}

export function MaintenanceAiDispatchDialog({
  api,
  onClose,
  onSaved,
  onRunNow,
}: {
  api: MaintenanceApi
  onClose(): void
  onSaved(message?: string): void
  onRunNow?(): Promise<void>
}) {
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [applying, setApplying] = React.useState(false)
  const [running, setRunning] = React.useState(false)
  const [error, setError] = React.useState('')
  const [models, setModels] = React.useState<AiDispatchModelGroup[]>([])
  const [draft, setDraft] = React.useState<AiDispatchConfig | null>(null)
  const [lastPlan, setLastPlan] = React.useState<AiDispatchPlan | null>(null)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const loadConfig = React.useCallback(async (options?: { preserveDraft?: boolean }): Promise<boolean> => {
    if (!api.getAiDispatchConfig) {
      if (mountedRef.current) {
        setError(t('当前网关不支持 AI 调度优化配置，请先更新网关'))
        setLoading(false)
      }
      return false
    }
    try {
      const data = await api.getAiDispatchConfig()
      if (!mountedRef.current) return false
      setModels(data.models || [])
      const serverDraft: AiDispatchConfig = {
        ...data.config,
        runTime: data.config.runTime || '08:30',
        customPrompt: data.config.customPrompt || DEFAULT_PROMPT,
      }
      setDraft(prev => (options?.preserveDraft && prev ? prev : serverDraft))
      setLastPlan(data.lastPlan ?? null)
      const isRunning = Boolean(data.running)
      setRunning(isRunning)
      setError('')
      return isRunning
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      return false
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [api])

  React.useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const selectedProviderGroup = React.useMemo(() => {
    if (!draft?.aiProvider) return null
    return models.find(group => group.provider === draft.aiProvider) ?? null
  }, [draft?.aiProvider, models])

  const availableModels = React.useMemo(() => {
    if (selectedProviderGroup) return selectedProviderGroup.models
    const seen = new Set<string>()
    const merged: string[] = []
    for (const group of models) {
      for (const m of group.models) {
        if (!seen.has(m)) {
          seen.add(m)
          merged.push(m)
        }
      }
    }
    return merged
  }, [models, selectedProviderGroup])

  const handleSave = async () => {
    if (!draft || saving || !api.saveAiDispatchConfig) return
    setSaving(true)
    setError('')
    try {
      await api.saveAiDispatchConfig({
        ...draft,
        runTime: draft.runTime || '08:30',
        customPrompt: draft.customPrompt.trim() || DEFAULT_PROMPT,
      })
      if (!mountedRef.current) return
      onSaved(t('AI 调度优化配置已保存'))
      onClose()
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleApply = async () => {
    if (!api.applyAiDispatchPlan || applying || !lastPlan) return
    setApplying(true)
    setError('')
    try {
      const result = await api.applyAiDispatchPlan()
      if (!mountedRef.current) return
      setLastPlan(result.plan)
      onSaved(t('已将 AI 推荐顺位应用到全局调度队列'))
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) setApplying(false)
    }
  }

  const handleRunAndRefresh = async () => {
    if (!onRunNow || running) return
    setRunning(true)
    setError('')
    try {
      await onRunNow()
      const stillRunning = await loadConfig({ preserveDraft: true })
      if (mountedRef.current && !stillRunning) setRunning(false)
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
        setRunning(false)
      }
    }
  }

  const canApply = Boolean(
    lastPlan
    && !lastPlan.appliedAt
    && lastPlan.changedCount > 0
    && api.applyAiDispatchPlan,
  )

  return (
    <Dialog open onOpenChange={(open, event) => { if (!open) { if (saving || applying) event.cancel(); else onClose() } }}>
      <DialogContent
        className={cn(
          'flex max-h-[min(88dvh,780px)] w-[min(1040px,calc(100vw-32px))] flex-col text-foreground',
          !loading && draft && 'min-[860px]:h-[min(86dvh,720px)]',
        )}
        showCloseButton={!saving && !applying}
      >
        <div className='flex min-h-0 flex-1 flex-col'>
          <DialogHeader className='shrink-0 flex-col items-start gap-1 [&_h2]:m-0 [&_h2]:flex-none [&_p]:m-0'>
            <DialogTitle>{t('AI 到期调度优化')}</DialogTitle>
            <DialogDescription className='text-xs text-muted-foreground'>
              {t('每天在指定时刻查询各账号积分余额与到期时间，调用网关内已有 AI 模型分析并优化调度顺位，优先消耗临期额度。')}
            </DialogDescription>
          </DialogHeader>

          {error ? (
            <div className='shrink-0 border-b border-hairline px-5 py-2.5'>
              <Alert variant='destructive'>{error}</Alert>
            </div>
          ) : null}

          {loading ? (
            <DialogBody className='flex min-h-[220px] flex-1 items-center justify-center'>
              <Empty><Spinner />{t('正在读取 AI 调度配置…')}</Empty>
            </DialogBody>
          ) : draft ? (
            <DialogBody className='min-h-0 flex-1 gap-0 overflow-y-auto p-0 min-[860px]:overflow-hidden'>
              <div className='grid grid-cols-1 divide-y divide-hairline min-[860px]:min-h-0 min-[860px]:flex-1 min-[860px]:grid-cols-[minmax(370px,430px)_minmax(0,1fr)] min-[860px]:grid-rows-[minmax(0,1fr)] min-[860px]:divide-x min-[860px]:divide-y-0'>
                {/* 左栏：定时与模型配置 */}
                <div className='flex min-h-0 flex-col gap-3.5 bg-surface-2/35 p-5 min-[860px]:overflow-y-auto'>
                  <div className='text-xs font-semibold text-subtle'>{t('定时与模型设置')}</div>

                  <div className='flex items-center justify-between gap-3 rounded-md border border-hairline bg-surface px-3.5 py-2.5'>
                    <div className='min-w-0'>
                      <div className='text-xs font-semibold'>{t('开启每日 AI 调度')}</div>
                      <div className='truncate text-[11px] text-muted-foreground'>
                        {draft.enabled ? summarizeDraft(draft) : t('关闭后仍可在自动维护页手动触发分析')}
                      </div>
                    </div>
                    <Switch
                      checked={draft.enabled}
                      disabled={saving}
                      onCheckedChange={enabled => setDraft(prev => (prev ? { ...prev, enabled } : prev))}
                      aria-label={t('开启每日 AI 调度')}
                    />
                  </div>

                  <div className='flex items-center justify-between gap-3 rounded-md border border-hairline bg-surface px-3.5 py-2.5 text-xs'>
                    <div className='min-w-0'>
                      <div className='font-medium'>{t('每天执行时刻')}</div>
                      <div className='text-[11px] text-muted-foreground'>{t('按本机时间每天触发一次，重启不重复执行')}</div>
                    </div>
                    <Input
                      type='time'
                      value={draft.runTime}
                      disabled={saving}
                      onChange={e => setDraft(prev => (prev ? { ...prev, runTime: e.target.value || '08:30' } : prev))}
                      className='h-7 w-[112px] shrink-0 font-mono text-xs'
                      aria-label={t('每天执行时刻')}
                    />
                  </div>

                  <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-2'>
                    <Field>
                      <FieldLabel>{t('分析用提供商')}</FieldLabel>
                      <Select
                        value={draft.aiProvider || '__auto__'}
                        disabled={saving}
                        onValueChange={value => {
                          const nextProvider = !value || value === '__auto__' ? '' : value
                          const group = models.find(g => g.provider === nextProvider)
                          setDraft(prev => (prev ? {
                            ...prev,
                            aiProvider: nextProvider,
                            aiModel: nextProvider
                              ? (group?.models.includes(prev.aiModel) ? prev.aiModel : (group?.defaultModel || ''))
                              : prev.aiModel,
                          } : prev))
                        }}
                      >
                        <SelectTrigger className='h-8 text-xs' aria-label={t('分析用提供商')}>
                          <SelectValue>
                            {draft.aiProvider
                              ? (models.find(g => g.provider === draft.aiProvider)?.providerLabel || draft.aiProvider)
                              : t('自动选择可用提供商')}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value='__auto__'>{t('自动选择可用提供商')}</SelectItem>
                          {models.map(group => (
                            <SelectItem key={group.provider} value={group.provider}>
                              {group.providerLabel} ({group.enabledAccounts})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>

                    <Field>
                      <FieldLabel>{t('分析用模型')}</FieldLabel>
                      <Select
                        value={draft.aiModel || '__auto__'}
                        disabled={saving}
                        onValueChange={value => {
                          const nextModel = !value || value === '__auto__' ? '' : value
                          setDraft(prev => (prev ? { ...prev, aiModel: nextModel } : prev))
                        }}
                      >
                        <SelectTrigger className='h-8 font-mono text-xs' aria-label={t('分析用模型')}>
                          <SelectValue>
                            {draft.aiModel || t('自动挑选轻量模型')}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value='__auto__'>{t('自动挑选轻量模型')}</SelectItem>
                          {availableModels.map(model => (
                            <SelectItem key={model} value={model}>{model}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>

                  <div className='flex flex-col divide-y divide-hairline rounded-md border border-hairline bg-surface'>
                    <div className='flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs'>
                      <div className='min-w-0'>
                        <div className='font-medium'>{t('分析前先刷新余额与到期时间')}</div>
                        <div className='text-[11px] text-muted-foreground'>{t('触发余额查询并等待最新到期快照落库后再交由 AI 评估')}</div>
                      </div>
                      <Switch
                        checked={draft.refreshUsageBeforeAnalyze}
                        disabled={saving}
                        onCheckedChange={v => setDraft(prev => (prev ? { ...prev, refreshUsageBeforeAnalyze: v } : prev))}
                        aria-label={t('分析前先刷新余额与到期时间')}
                      />
                    </div>
                    <div className='flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs'>
                      <div className='min-w-0'>
                        <div className='font-medium'>{t('分析完成后自动应用到调度队列')}</div>
                        <div className='text-[11px] text-muted-foreground'>{t('关闭时只产出方案建议，可先核对再点一键应用')}</div>
                      </div>
                      <Switch
                        checked={draft.autoApply}
                        disabled={saving}
                        onCheckedChange={v => setDraft(prev => (prev ? { ...prev, autoApply: v } : prev))}
                        aria-label={t('分析完成后自动应用到调度队列')}
                      />
                    </div>
                    <div className='flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs'>
                      <div className='min-w-0'>
                        <div className='font-medium'>{t('AI 异常时回退本地临期优先规则')}</div>
                        <div className='text-[11px] text-muted-foreground'>{t('上游模型超时或不可用时自动按到期日由近到远排序兜底')}</div>
                      </div>
                      <Switch
                        checked={draft.fallbackToRule}
                        disabled={saving}
                        onCheckedChange={v => setDraft(prev => (prev ? { ...prev, fallbackToRule: v } : prev))}
                        aria-label={t('AI 异常时回退本地临期优先规则')}
                      />
                    </div>
                  </div>

                  <Field>
                    <div className='flex items-center justify-between gap-2'>
                      <FieldLabel>{t('调度优化策略提示词')}</FieldLabel>
                      {draft.customPrompt !== DEFAULT_PROMPT ? (
                        <Button
                          type='button'
                          variant='link'
                          size='xs'
                          onClick={() => setDraft(prev => (prev ? { ...prev, customPrompt: DEFAULT_PROMPT } : prev))}
                        >
                          {t('恢复默认')}
                        </Button>
                      ) : null}
                    </div>
                    <Textarea
                      rows={3}
                      value={draft.customPrompt}
                      disabled={saving}
                      placeholder={DEFAULT_PROMPT}
                      onChange={e => setDraft(prev => (prev ? { ...prev, customPrompt: e.target.value } : prev))}
                      className='resize-none text-xs leading-relaxed'
                    />
                  </Field>
                </div>

                {/* 右栏：最近一次 AI 调度方案预览与一键应用 */}
                <div className='flex min-h-0 flex-col min-[860px]:overflow-hidden'>
                  <div className='flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-5 py-3.5'>
                    <div className='flex min-w-0 items-center gap-2'>
                      <span className='text-xs font-semibold text-subtle'>{t('最近一次到期分析方案')}</span>
                      {lastPlan ? (
                        <Badge
                          variant={lastPlan.appliedAt ? 'success' : lastPlan.changedCount > 0 ? 'warning' : 'outline'}
                          shape='tag'
                          className='text-[10.5px]'
                        >
                          {lastPlan.appliedAt
                            ? t('已应用')
                            : lastPlan.changedCount > 0
                              ? t('建议调整 {n} 项', { n: lastPlan.changedCount })
                              : t('顺位已最优')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className='flex shrink-0 items-center gap-1.5'>
                      {onRunNow ? (
                        <Button
                          type='button'
                          size='xs'
                          variant='outline'
                          disabled={running || applying}
                          onClick={() => void handleRunAndRefresh()}
                        >
                          {running ? <Spinner /> : null}
                          {running ? t('分析中…') : t('立即分析')}
                        </Button>
                      ) : null}
                      {canApply ? (
                        <Button
                          type='button'
                          size='xs'
                          variant='default'
                          disabled={applying || running}
                          onClick={() => void handleApply()}
                        >
                          {applying ? <Spinner /> : null}
                          {applying ? t('应用中…') : t('一键应用方案')}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className='flex min-h-0 flex-1 flex-col gap-3 px-5 py-4 min-[860px]:overflow-y-auto'>
                    {!lastPlan ? (
                      <Empty className='my-auto py-10'>
                        <span className='text-xs text-muted-foreground'>
                          {t('尚未生成 AI 调度方案，可点击右上角「立即分析」马上试跑一次。')}
                        </span>
                      </Empty>
                    ) : (
                      <>
                        <div className='flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-2 px-3.5 py-2.5'>
                          <div className='text-xs font-medium leading-relaxed'>{lastPlan.summary}</div>
                          <div className='flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground'>
                            <span>{lastPlan.mode === 'ai' ? t('AI 模型：{provider} / {model}', { provider: lastPlan.providerUsed, model: lastPlan.modelUsed }) : t('本地临期优先规则')}</span>
                            <span>·</span>
                            <span>{t('生成于 {time}', { time: stamp(lastPlan.generatedAt) })}</span>
                            {lastPlan.appliedAt ? (
                              <>
                                <span>·</span>
                                <span className='text-emerald-600 dark:text-emerald-400'>{t('已于 {time} 应用', { time: stamp(lastPlan.appliedAt) })}</span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        {lastPlan.warnings.length > 0 ? (
                          <Alert variant='warning' className='text-xs'>
                            {lastPlan.warnings.join('；')}
                          </Alert>
                        ) : null}

                        <div className='flex flex-col gap-1.5'>
                          {lastPlan.items.map(item => {
                            const moved = item.fromRank !== item.toRank
                            const urgent = isUrgentExpiry(item.creditExpiresAt)
                            return (
                              <div
                                key={item.accountId}
                                className={cn(
                                  'flex flex-col gap-1 rounded-md border border-hairline bg-surface px-3 py-2 text-xs',
                                  moved && 'border-primary-bd/70',
                                  !item.enabled && 'opacity-60',
                                )}
                              >
                                <div className='flex items-center justify-between gap-2'>
                                  <div className='flex min-w-0 items-center gap-1.5'>
                                    <span className='font-mono text-[11px] font-semibold text-muted-foreground tabular-nums'>
                                      #{item.toRank}
                                    </span>
                                    <span className='truncate font-medium'>{item.accountName}</span>
                                    <Badge variant='outline' shape='tag' className='shrink-0 text-[10px]'>
                                      {item.providerLabel}
                                    </Badge>
                                    {!item.enabled ? (
                                      <Badge variant='outline' shape='tag' className='shrink-0 text-[10px]'>
                                        {t('已停用')}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className='flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums'>
                                    {moved ? (
                                      <Badge
                                        variant={item.action === 'promote' ? 'success' : 'warning'}
                                        shape='tag'
                                        className='text-[10px]'
                                      >
                                        {`#${item.fromRank} → #${item.toRank}`}
                                      </Badge>
                                    ) : (
                                      <span className='text-muted-foreground'>{t('保持 #{n}', { n: item.fromRank })}</span>
                                    )}
                                  </div>
                                </div>
                                <div className='flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground'>
                                  <span className='min-w-0 flex-1 truncate' title={item.reason}>{item.reason}</span>
                                  <span className={cn('shrink-0 tabular-nums', urgent && 'font-medium text-amber-600 dark:text-amber-400')}>
                                    {item.balanceText} · {formatExpiry(item.creditExpiresAt)}
                                  </span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </DialogBody>
          ) : (
            <DialogBody className='min-h-[120px] flex-1' />
          )}

          <DialogFooter className='shrink-0'>
            <Button type='button' variant='ghost' disabled={saving || applying} onClick={onClose}>{t('关闭')}</Button>
            <Button type='button' variant='default' disabled={loading || saving || !draft} onClick={() => void handleSave()}>
              {saving ? <Spinner /> : null}
              {saving ? t('保存中…') : t('保存配置')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
