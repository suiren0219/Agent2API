import { describe, expect, it } from 'vitest'
import { sumUsage } from './usage-data'
import { applyReportMerge } from './report-merge'
import { buildMonthlyMatrix, buildWeeklyMatrix } from './activity-heatmap-model'
import { compareData, dailyTrendData } from './chart-data'
import { canonicalDimension, dimensionNames } from './usage-dimensions'
import type { StatsSummary } from '../report-charts'

describe('报表统计口径：积分汇总、合并规则与热力图矩阵', () => {
  it('sumUsage 在 known=0 时保持 credit=null，绝不伪造 0', () => {
    const unknownRows = sumUsage([
      { requests: 3, totalTokens: 300, credit: null, creditKnownRequests: 0, creditMissingRequests: 3 },
      { requests: 2, totalTokens: 200, credit: null, creditKnownRequests: 0, creditMissingRequests: 2 },
    ])
    expect(unknownRows.credit).toBeNull()
    expect(unknownRows.creditKnownRequests).toBe(0)
    expect(unknownRows.creditMissingRequests).toBe(5)

    const knownZeroRows = sumUsage([
      { requests: 2, totalTokens: 100, credit: 0, creditKnownRequests: 2, creditMissingRequests: 0 },
    ])
    expect(knownZeroRows.credit).toBe(0)
    expect(knownZeroRows.creditKnownRequests).toBe(2)

    const incompleteRows = sumUsage([
      { requests: 2, totalTokens: 100, credit: 1.5, creditKnownRequests: 2, creditMissingRequests: 0 },
      { requests: 1, totalTokens: 50 },
    ])
    expect(incompleteRows.credit).toBeUndefined()
    expect(incompleteRows.creditKnownRequests).toBeUndefined()
  })

  it('applyReportMerge 同时合并 dailyTrend 里的 providers 与 models', () => {
    const summary: StatsSummary = {
      providers: [
        { id: 'p-old', label: 'Old', requests: 2, totalTokens: 200, credit: 1.0, creditKnownRequests: 2, creditMissingRequests: 0 },
        { id: 'p-main', label: 'Main', requests: 3, totalTokens: 300, credit: 2.5, creditKnownRequests: 3, creditMissingRequests: 0 },
      ],
      dailyTrend: [
        {
          date: '2026-12-19',
          requests: 5,
          tokens: 500,
          providers: [
            { id: 'p-old', label: 'Old', requests: 2, tokens: 200, credit: 1.0, creditKnownRequests: 2, creditMissingRequests: 0 },
            { id: 'p-main', label: 'Main', requests: 3, tokens: 300, credit: 2.5, creditKnownRequests: 3, creditMissingRequests: 0 },
          ],
        },
      ],
    }
    const merged = applyReportMerge(
      summary,
      { 'p-old': 'p-main' },
      {},
      { unknownProvider: '未知', unknownModel: '未知模型' },
    )
    expect(merged?.providers).toHaveLength(1)
    expect(merged?.providers?.[0].id).toBe('p-main')
    expect(merged?.providers?.[0].credit).toBeCloseTo(3.5)

    const dayProviders = merged?.dailyTrend?.[0].providers ?? []
    expect(dayProviders).toHaveLength(1)
    expect(dayProviders[0].id).toBe('p-main')
    expect(dayProviders[0].requests).toBe(5)
    expect(dayProviders[0].tokens).toBe(500)
    expect(dayProviders[0].credit).toBeCloseTo(3.5)
  })

  it('按周与按月热力图矩阵正确保留 credit 及覆盖率（含后端数组与 heatmap 回落）', () => {
    const fromBackend: StatsSummary = {
      heatmapWeeks: [
        { year: 2026, week: 10, requests: 4, tokens: 1000, costUsd: 0.5, credit: 6.25, creditKnownRequests: 3, creditMissingRequests: 1 },
        { year: 2026, week: 11, requests: 2, tokens: 400, costUsd: 0.2, credit: null, creditKnownRequests: 0, creditMissingRequests: 2 },
      ],
      heatmapMonths: [
        { year: 2026, month: 3, requests: 6, tokens: 1400, costUsd: 0.7, credit: 6.25, creditKnownRequests: 3, creditMissingRequests: 3 },
      ],
    }
    const weekRows = buildWeeklyMatrix(fromBackend, 'credit')
    const w2026 = weekRows.find(r => r.year === 2026)
    const w10 = w2026?.cells.find(c => c.key === '2026-W10')
    const w11 = w2026?.cells.find(c => c.key === '2026-W11')
    expect(w10?.credit).toBeCloseTo(6.25)
    expect(w10?.creditKnown).toBe(3)
    expect(w10?.creditMissing).toBe(1)
    expect(w10?.unknown).toBe(false)
    expect(w10?.level).toBeGreaterThan(0)
    expect(w11?.credit).toBeNull()
    expect(w11?.unknown).toBe(true)
    expect(w11?.level).toBe(0)

    const monthRows = buildMonthlyMatrix(fromBackend, 'credit')
    const m03 = monthRows.find(r => r.year === 2026)?.cells.find(c => c.key === '2026-03')
    expect(m03?.credit).toBeCloseTo(6.25)
    expect(m03?.creditKnown).toBe(3)
    expect(m03?.creditMissing).toBe(3)
    expect(m03?.unknown).toBe(false)
    expect(m03?.level).toBeGreaterThan(0)

    // 当后端未提供 heatmapWeeks/heatmapMonths 时，从 summary.heatmap 回落聚合也不丢积分
    const fallbackSummary: StatsSummary = {
      heatmap: [
        { date: '2026-03-01', requests: 2, tokens: 200, costUsd: 0.1, credit: 1.5, creditKnownRequests: 2, creditMissingRequests: 0 },
        { date: '2026-03-02', requests: 3, tokens: 300, costUsd: 0.2, credit: 2.0, creditKnownRequests: 1, creditMissingRequests: 2 },
      ],
    }
    const fbMonths = buildMonthlyMatrix(fallbackSummary, 'credit')
    const fbM03 = fbMonths.find(r => r.year === 2026)?.cells.find(c => c.key === '2026-03')
    expect(fbM03?.credit).toBeCloseTo(3.5)
    expect(fbM03?.creditKnown).toBe(3)
    expect(fbM03?.creditMissing).toBe(2)
    expect(fbM03?.unknown).toBe(false)
  })

  it('compareData 不把有合法 credit 但缺覆盖字段的行误判为 unknown，且 dailyTrendData 兼容 totalTokens', () => {
    const items = [
      { id: 'k1', filterValue: 'key:k1', label: 'Key 1', requests: 2, totalTokens: 800, credit: 12.5 },
      { id: 'k2', filterValue: 'key:k2', label: 'Key 2', requests: 1, totalTokens: 200, credit: null },
    ]
    const names = dimensionNames(items, 'apiKeys')
    const canon = canonicalDimension(items, 'apiKeys')
    const compared = compareData(items, 'apiKeys', 'credit', names, canon.colors, canon.order)
    expect(compared[0].id).toBe('key:k1')
    expect(compared[0].unknown).toBe(false)
    expect(compared[0].share).toBeCloseTo(1)
    expect(compared[1].id).toBe('key:k2')
    expect(compared[1].unknown).toBe(true)
    expect(compared[1].share).toBeNull()

    const trend = dailyTrendData(
      [{ date: '2026-12-19', requests: 2, tokens: 800, apiKeys: [items[0]] }],
      'apiKeys',
      'tokens',
      names,
      canon.colors,
      canon.order,
    )
    expect(trend[0].slices[0].tokens).toBe(800)
  })

  it('dimensionNames 对重复身份行去重，不会给唯一展示名误加 id 后缀', () => {
    const names = dimensionNames(
      [
        { id: 'acc1', label: 'Main Account', requests: 1, tokens: 100 },
        { id: 'acc1', label: 'Main Account', requests: 2, tokens: 200 },
      ],
      'accounts',
    )
    expect(names.get('acc1')).toBe('Main Account')
  })
})
