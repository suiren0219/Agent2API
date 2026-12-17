/**
 * 报表积分的共享契约：读数（creditValue）与覆盖（creditCoverage）。
 *
 * 口径约定（与后端 request_stats 一致）：
 *   - `credit: number | null`：null / 缺省 = 没有可信读数，**不是 0**；
 *     真实 0 是合法读数（保留为 0）。
 *   - `creditKnownRequests` / `creditMissingRequests`：已结束生产请求里
 *     有读数 / 缺读数的条数；两者都缺失表示旧响应，覆盖情况不可用。
 *   - 缺失部分不按 Token 估算。
 */

export type CreditUsage = {
  credit?: number | null
  creditKnownRequests?: number
  creditMissingRequests?: number
  requests?: number
}

export type CreditCoverage = {
  known: number
  missing: number
  total: number
  partial: boolean
  /** 后端没给覆盖字段（旧响应）：覆盖情况不可判断，不等于读数未知 */
  unknown: boolean
}

/** 积分读数：有限非负数才有效；null / 缺省 / 非法值一律返回 null，绝不冒充 0。 */
export function creditValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null
}

export function creditCoverage(row: CreditUsage | null | undefined): CreditCoverage {
  const knownRaw = row?.creditKnownRequests
  const missingRaw = row?.creditMissingRequests
  const hasKnown = typeof knownRaw === 'number' && Number.isFinite(knownRaw)
  const hasMissing = typeof missingRaw === 'number' && Number.isFinite(missingRaw)
  const unknown = !hasKnown && !hasMissing
  const known = hasKnown ? Math.max(0, Math.round(knownRaw)) : 0
  const missing = hasMissing ? Math.max(0, Math.round(missingRaw)) : 0
  const total = known + missing
  return {
    known,
    missing,
    total,
    partial: !unknown && known > 0 && missing > 0,
    unknown,
  }
}

function currentLocale(): string {
  const host = typeof window === 'undefined'
    ? undefined
    : (window as unknown as { wbI18n?: { locale?: () => string } }).wbI18n
  return host?.locale?.() || 'zh-CN'
}

const formatters = new Map<string, Intl.NumberFormat>()

function formatter(): Intl.NumberFormat {
  const locale = currentLocale()
  let cached = formatters.get(locale)
  if (!cached) {
    cached = new Intl.NumberFormat(locale, { maximumFractionDigits: 8 })
    formatters.set(locale, cached)
  }
  return cached
}

/** 积分读数最多保留 8 位小数并裁掉尾零；null / 非法值给「—」。 */
export function formatCredit(value: unknown): string {
  const numeric = creditValue(value)
  if (numeric === null) return '—'
  return formatter().format(numeric)
}
