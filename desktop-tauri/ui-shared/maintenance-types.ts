export type MaintenanceTaskId =
  | 'credentialMaintenance'
  | 'aiDispatchOptimizer'
  | 'accountWarmup'
  | 'modelRefresh'
  | 'updateCheck'
  | 'pluginCatalogCheck'
  | 'magpiePluginCheck'

export type AiDispatchConfig = {
  enabled: boolean
  runTime: string
  refreshUsageBeforeAnalyze: boolean
  autoApply: boolean
  aiProvider: string
  aiModel: string
  fallbackToRule: boolean
  customPrompt: string
}

export type AiDispatchModelGroup = {
  provider: string
  providerLabel: string
  enabledAccounts: number
  defaultModel: string
  models: string[]
}

export type AiDispatchPlanItem = {
  accountId: string
  accountName: string
  provider: string
  providerLabel: string
  enabled: boolean
  fromRank: number
  toRank: number
  creditExpiresAt: number | null
  balanceText: string
  action: 'promote' | 'demote' | 'keep'
  reason: string
}

export type AiDispatchPlan = {
  generatedAt: number
  appliedAt: number | null
  mode: 'ai' | 'rule_fallback'
  providerUsed: string
  modelUsed: string
  summary: string
  warnings: string[]
  providerOrder: string[]
  orderedAccountIds: string[]
  changedCount: number
  items: AiDispatchPlanItem[]
}

export type AiDispatchConfigPayload = {
  config: AiDispatchConfig
  models: AiDispatchModelGroup[]
  lastPlan?: AiDispatchPlan | null
  running?: boolean
}

export type MaintenanceSource = 'automatic' | 'manual' | 'passive'
export type MaintenanceResultStatus = 'refreshed' | 'skipped' | 'failed'
export type MaintenanceRunStatus = 'running' | 'completed' | 'partial' | 'failed' | 'skipped' | 'interrupted'

export type WarmupScheduleMode = 'weekly' | 'daily' | 'hourly' | 'on_reset'
export type WarmupWindowTarget = 'weekly' | '5h' | 'either'

export type ProviderWarmupRule = {
  enabled: boolean
  accountScope: 'all_enabled' | 'selected'
  accountIds: string[]
  targets: Record<string, string>
}

export type WarmupConfig = {
  enabled: boolean
  windowTarget: WarmupWindowTarget
  scheduleMode: WarmupScheduleMode
  weeklyDays: number[]
  runTime: string
  everyDays: number
  everyHours: number
  cooldownHours: number
  onlyFullWindow: boolean
  prompt: string
  providers: Record<string, ProviderWarmupRule>
}

export type WarmupGroupOption = {
  id: string
  name: string
  defaultModel: string
  models: string[]
}

export type WarmupAccountOption = {
  id: string
  name: string
  enabled: boolean
  hasUnstartedWeekly: boolean
  hasUnstarted5h: boolean
}

export type WarmupProviderOption = {
  id: string
  label: string
  accounts: WarmupAccountOption[]
  groups: WarmupGroupOption[]
}

export type WarmupConfigPayload = {
  config: WarmupConfig
  providers: WarmupProviderOption[]
}

export type MaintenanceTask = {
  id: MaintenanceTaskId
  enabled: boolean
  interval: number
  min: number
  max: number
  running: boolean
  lastRunAt: number | null
  lastResult: string | null
  lastError: string | null
  nextRunAt: number | null
  retryAt: number | null
  checkMode?: 'follow' | 'custom'
  autoUpdate?: boolean
  saved?: boolean
  scheduleSummary?: string
  warmupConfig?: WarmupConfig
  aiDispatchConfig?: AiDispatchConfig
  aiDispatchPlan?: AiDispatchPlan | null
}

export type MaintenanceItem = {
  id: string
  provider: string
  providerLabel: string
  accountId: string | null
  accountName: string | null
  status: MaintenanceResultStatus
  message: string | null
  count: number | null
  refreshedAt: number | null
  expiresBefore: number | null
  expiresAfter: number | null
  credentialChanged: boolean | null
  durationMs: number | null
  fixed: boolean | null
  retryAt: number | null
  forced: boolean
  currentVersion?: string | null
  latestVersion?: string | null
  changeLabel?: string | null
  warmupGroup?: string | null
  warmupModel?: string | null
  warmupPrompt?: string | null
}

export type MaintenanceRun = {
  id: string
  taskId: MaintenanceTaskId
  source: MaintenanceSource
  retryOf: string | null
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  status: MaintenanceRunStatus
  refreshed: number
  skipped: number
  failed: number
  total: number
  error: string | null
  metadata: MaintenanceItem | null
}

export type MaintenanceDetail = MaintenanceRun & { results: MaintenanceItem[] }
export type MaintenanceQuery = {
  taskId: MaintenanceTaskId | ''
  source: 'automatic' | 'manual' | ''
  status: 'failed' | 'success' | ''
  keyword: string
  offset: number
  limit: number
}
export type MaintenanceOverview = {
  tasks: MaintenanceTask[]
  latest: Partial<Record<MaintenanceTaskId, MaintenanceRun>>
  records: { items: MaintenanceRun[]; total: number; offset: number; limit: number }
  retentionDays: number
  maxRecords: number
}
export type MaintenanceTaskPatch = {
  enabled?: boolean
  interval?: number
  checkMode?: 'follow' | 'custom'
  autoUpdate?: boolean
}
export type MaintenanceApi = {
  overview(query: MaintenanceQuery): Promise<MaintenanceOverview>
  detail(id: string): Promise<MaintenanceDetail>
  run(taskId: MaintenanceTaskId): Promise<MaintenanceDetail>
  retry(id: string, itemId?: string): Promise<MaintenanceDetail>
  save(taskId: MaintenanceTaskId, patch: MaintenanceTaskPatch): Promise<MaintenanceTask>
  getWarmupConfig?(): Promise<WarmupConfigPayload>
  saveWarmupConfig?(config: WarmupConfig): Promise<{ config: WarmupConfig; task?: MaintenanceTask }>
  getAiDispatchConfig?(): Promise<AiDispatchConfigPayload>
  saveAiDispatchConfig?(config: AiDispatchConfig): Promise<{ config: AiDispatchConfig; task?: MaintenanceTask }>
  applyAiDispatchPlan?(): Promise<{ applied: boolean; plan: AiDispatchPlan; task?: MaintenanceTask }>
}

export const MAINTENANCE_TASKS: readonly MaintenanceTaskId[] = [
  'credentialMaintenance',
  'aiDispatchOptimizer',
  'accountWarmup',
  'modelRefresh',
  'updateCheck',
  'pluginCatalogCheck',
  'magpiePluginCheck',
]
