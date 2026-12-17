import type { StatsUsage } from '../report-charts'

export function amount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function measured(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function sumUsage(rows: StatsUsage[]): StatsUsage {
  const sum = (key: keyof StatsUsage) => rows.reduce((total, row) => total + amount(row[key]), 0)
  const complete = (key: keyof StatsUsage) => rows.every(row => measured(row[key]) !== null)
  const requests = sum('requests')
  const success = complete('success') ? sum('success') : null
  const promptTokens = complete('promptTokens') ? sum('promptTokens') : null
  const completionTokens = complete('completionTokens') ? sum('completionTokens') : null
  const cacheReadTokens = complete('cacheReadTokens') ? sum('cacheReadTokens') : null
  // 积分覆盖与 tokens 同一口径：known 条数齐了才合并 sum（有缺省行的合并结果
  // 不可信，置回未知 = 缺省），missing 恒可加。与后端 CreditAccum 的契约一致 ——
  // 0 是合法读数，缺省是「不可信」，两者不互换。
  const creditComplete = complete('creditKnownRequests')
  return {
    requests, success, totalTokens: sum('totalTokens'),
    failures: success === null ? null : Math.max(0, requests - success),
    successRate: success === null || !requests ? null : success / requests,
    promptTokens, completionTokens, cacheReadTokens,
    cacheRate: promptTokens && cacheReadTokens !== null ? cacheReadTokens / promptTokens : null,
    tokenDetailsComplete: promptTokens !== null && completionTokens !== null && cacheReadTokens !== null,
    costUsd: sum('costUsd'),
    unpricedRequests: sum('unpricedRequests'),
    credit: creditComplete ? sum('credit') : undefined,
    creditKnownRequests: creditComplete ? sum('creditKnownRequests') : undefined,
    creditMissingRequests: sum('creditMissingRequests'),
  }
}
