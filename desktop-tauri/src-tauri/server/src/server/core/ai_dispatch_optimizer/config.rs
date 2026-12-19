use std::sync::{Mutex, OnceLock};

use chrono::{Local, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::server::{access, logging};

pub const CONFIG_KV_KEY: &str = "aiDispatchOptimizer";
pub const STATE_KV_KEY: &str = "aiDispatchOptimizerState";
pub const DEFAULT_RUN_TIME: &str = "08:30";
pub const DEFAULT_CUSTOM_PROMPT: &str = "优先消耗 7 天内即将到期且仍有剩余积分的账号，避免过期浪费；余额充裕且无临期压力的账号排后；余额耗尽或凭证异常的账号沉底。";
pub const MAX_PROMPT_CHARS: usize = 600;
pub const MAX_PROVIDER_CHARS: usize = 128;
pub const MAX_MODEL_CHARS: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDispatchConfig {
    #[serde(default)]
    pub enabled: bool,
    /// 每天执行时刻（HH:mm，本地时区）
    #[serde(default = "default_run_time")]
    pub run_time: String,
    /// 分析前先触发一轮余额与到期时间刷新
    #[serde(default = "default_true")]
    pub refresh_usage_before_analyze: bool,
    /// 分析完成后自动重排全局账号优先级（关闭则仅产出建议，由用户手动一键应用）
    #[serde(default)]
    pub auto_apply: bool,
    /// 指定执行分析的提供商 ID（空串 = 自动挑选可用提供商）
    #[serde(default)]
    pub ai_provider: String,
    /// 指定执行分析的模型 ID（空串 = 自动挑选轻量可用模型）
    #[serde(default)]
    pub ai_model: String,
    /// 当 AI 模型不可用或返回异常时，自动回退为本地确定性「临期优先」规则
    #[serde(default = "default_true")]
    pub fallback_to_rule: bool,
    /// 用户自定义调度偏好提示词
    #[serde(default = "default_custom_prompt")]
    pub custom_prompt: String,
}

fn default_run_time() -> String {
    DEFAULT_RUN_TIME.to_string()
}

fn default_true() -> bool {
    true
}

fn default_custom_prompt() -> String {
    DEFAULT_CUSTOM_PROMPT.to_string()
}

impl Default for AiDispatchConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            run_time: default_run_time(),
            refresh_usage_before_analyze: true,
            auto_apply: false,
            ai_provider: String::new(),
            ai_model: String::new(),
            fallback_to_rule: true,
            custom_prompt: default_custom_prompt(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDispatchPlanItem {
    pub account_id: String,
    pub account_name: String,
    pub provider: String,
    pub provider_label: String,
    pub enabled: bool,
    pub from_rank: usize,
    pub to_rank: usize,
    pub credit_expires_at: Option<i64>,
    pub balance_text: String,
    /// "promote" | "demote" | "keep"
    pub action: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDispatchPlan {
    pub generated_at: i64,
    #[serde(default)]
    pub applied_at: Option<i64>,
    /// "ai" | "rule_fallback"
    pub mode: String,
    pub provider_used: String,
    pub model_used: String,
    pub summary: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub provider_order: Vec<String>,
    #[serde(default)]
    pub ordered_account_ids: Vec<String>,
    #[serde(default)]
    pub changed_count: usize,
    #[serde(default)]
    pub items: Vec<AiDispatchPlanItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDispatchState {
    #[serde(default)]
    pub last_run_at: i64,
    #[serde(default)]
    pub last_success_at: i64,
    #[serde(default)]
    pub last_auto_date: String,
    #[serde(default)]
    pub next_run_at: i64,
    #[serde(default)]
    pub last_result: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub last_plan: Option<AiDispatchPlan>,
}

fn state_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn parse_hhmm(raw: &str) -> Option<(u32, u32)> {
    let mut parts = raw.trim().split(':');
    let hour = parts.next()?.parse::<u32>().ok()?;
    let minute = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() || hour > 23 || minute > 59 {
        return None;
    }
    Some((hour, minute))
}

pub fn local_date_string(ts_ms: i64) -> String {
    Local
        .timestamp_millis_opt(ts_ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

pub fn normalize_config(mut config: AiDispatchConfig) -> Result<AiDispatchConfig, String> {
    let (h, m) = parse_hhmm(&config.run_time)
        .ok_or_else(|| "执行时间格式须为 HH:mm（例如 08:30）".to_string())?;
    config.run_time = format!("{h:02}:{m:02}");
    config.ai_provider = config
        .ai_provider
        .trim()
        .chars()
        .take(MAX_PROVIDER_CHARS)
        .collect();
    config.ai_model = config
        .ai_model
        .trim()
        .chars()
        .take(MAX_MODEL_CHARS)
        .collect();
    let trimmed = config.custom_prompt.trim();
    config.custom_prompt = if trimmed.is_empty() {
        DEFAULT_CUSTOM_PROMPT.to_string()
    } else {
        trimmed.chars().take(MAX_PROMPT_CHARS).collect()
    };
    Ok(config)
}

pub fn load_config() -> AiDispatchConfig {
    access::kv_get(CONFIG_KV_KEY)
        .and_then(|text| serde_json::from_str::<AiDispatchConfig>(&text).ok())
        .and_then(|cfg| normalize_config(cfg).ok())
        .unwrap_or_default()
}

pub fn save_config(config: AiDispatchConfig) -> Result<AiDispatchConfig, String> {
    let normalized = normalize_config(config)?;
    let text = serde_json::to_string(&normalized)
        .map_err(|error| format!("AI 调度优化配置序列化失败：{error}"))?;
    access::kv_put(CONFIG_KV_KEY, &text);
    update_state(|state| {
        let now = logging::now_ms();
        state.next_run_at = compute_next_daily_run_at(&normalized, &state.last_auto_date, now).unwrap_or(0);
    });
    crate::server::core::cloud_sync::auto_sync::notify_change();
    Ok(normalized)
}

pub fn set_enabled(enabled: bool) -> Result<AiDispatchConfig, String> {
    let mut cfg = load_config();
    cfg.enabled = enabled;
    save_config(cfg)
}

pub fn load_state() -> AiDispatchState {
    let _guard = state_lock().lock().ok();
    access::kv_get(STATE_KV_KEY)
        .and_then(|text| serde_json::from_str::<AiDispatchState>(&text).ok())
        .unwrap_or_default()
}

pub fn update_state<F: FnOnce(&mut AiDispatchState)>(f: F) -> AiDispatchState {
    let _guard = state_lock().lock().ok();
    let mut state = access::kv_get(STATE_KV_KEY)
        .and_then(|text| serde_json::from_str::<AiDispatchState>(&text).ok())
        .unwrap_or_default();
    f(&mut state);
    if let Ok(text) = serde_json::to_string(&state) {
        access::kv_put(STATE_KV_KEY, &text);
    }
    state
}

pub fn schedule_summary(cfg: &AiDispatchConfig) -> String {
    if !cfg.enabled {
        return "每日 AI 调度已关闭".to_string();
    }
    let mode = if cfg.auto_apply { "自动应用" } else { "仅生成建议" };
    let model = if cfg.ai_model.is_empty() {
        "自动选模型"
    } else {
        cfg.ai_model.as_str()
    };
    format!("每天 {} · {mode} · {model}", cfg.run_time)
}

/// 解析本地日期与时刻，兼容夏令时春跳（不存在的墙钟时刻顺延至其后首个合法本地时刻）。
fn resolve_local_timestamp_ms(date: chrono::NaiveDate, target_time: NaiveTime) -> Option<i64> {
    let naive = date.and_time(target_time);
    if let Some(dt) = Local.from_local_datetime(&naive).earliest() {
        return Some(dt.timestamp_millis());
    }
    for shift_mins in [30_i64, 60, 90, 120] {
        let shifted = naive + chrono::Duration::minutes(shift_mins);
        if let Some(dt) = Local.from_local_datetime(&shifted).earliest() {
            return Some(dt.timestamp_millis());
        }
    }
    None
}

/// 计算下一次每日定点触发时刻（毫秒）。若今日已自动跑过（`last_auto_date == today`），则顺延到明天。
pub fn compute_next_daily_run_at(
    cfg: &AiDispatchConfig,
    last_auto_date: &str,
    now_ms: i64,
) -> Option<i64> {
    if !cfg.enabled {
        return None;
    }
    let (hour, minute) = parse_hhmm(&cfg.run_time).unwrap_or((8, 30));
    let target_time = NaiveTime::from_hms_opt(hour, minute, 0)?;
    let now_dt = Local.timestamp_millis_opt(now_ms).single()?;
    let today_str = now_dt.format("%Y-%m-%d").to_string();
    let mut date = now_dt.date_naive();
    if last_auto_date == today_str {
        date += chrono::Duration::days(1);
    }
    for _ in 0..=3 {
        if let Some(ts) = resolve_local_timestamp_ms(date, target_time) {
            if ts > now_ms {
                return Some(ts);
            }
        }
        date += chrono::Duration::days(1);
    }
    None
}

/// 判断当前时刻是否到达今日定时触发点（且今日尚未自动执行）。
pub fn is_due_today(cfg: &AiDispatchConfig, last_auto_date: &str, now_ms: i64) -> bool {
    if !cfg.enabled {
        return false;
    }
    let Some((hour, minute)) = parse_hhmm(&cfg.run_time) else {
        return false;
    };
    let Some(target_time) = NaiveTime::from_hms_opt(hour, minute, 0) else {
        return false;
    };
    let Some(now_dt) = Local.timestamp_millis_opt(now_ms).single() else {
        return false;
    };
    let today_str = now_dt.format("%Y-%m-%d").to_string();
    if last_auto_date == today_str {
        return false;
    }
    let Some(target_ts) = resolve_local_timestamp_ms(now_dt.date_naive(), target_time) else {
        return false;
    };
    now_ms >= target_ts
}

/// 基于持久化 `next_run_at` 判断定时调度是否到期：
/// 在今天 `run_time` 之后才开启开关时，`save_config` 已把 `next_run_at` 排到明天，不会意外立即触发。
pub fn is_due(cfg: &AiDispatchConfig, state: &AiDispatchState, now_ms: i64) -> bool {
    if !cfg.enabled {
        return false;
    }
    let today = local_date_string(now_ms);
    if !today.is_empty() && state.last_auto_date == today {
        return false;
    }
    if state.next_run_at > 0 {
        return now_ms >= state.next_run_at;
    }
    is_due_today(cfg, &state.last_auto_date, now_ms)
}

pub fn task_card_json(running: bool) -> Value {
    let cfg = load_config();
    let state = load_state();
    let now = logging::now_ms();
    let today = local_date_string(now);
    let next_run_at = if cfg.enabled {
        let scheduled = if state.next_run_at > 0 && state.last_auto_date != today {
            Some(state.next_run_at)
        } else {
            compute_next_daily_run_at(&cfg, &state.last_auto_date, now)
        };
        scheduled.map(|ts| json!(ts)).unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let ts_or_null = |v: i64| if v > 0 { json!(v) } else { Value::Null };
    json!({
        "id": super::TASK_ID,
        "label": "AI 调度优化",
        "description": "每天定时巡检各账号余额与积分到期时间，由 AI 分析并优化路由调度顺序，避免临期积分浪费。",
        "unit": "minutes",
        "runner": "backend",
        "enabled": cfg.enabled,
        "interval": 1440,
        "min": 60,
        "max": 10080,
        "defaultInterval": 1440,
        "running": running,
        "lastRunAt": ts_or_null(state.last_run_at),
        "lastAttemptAt": ts_or_null(state.last_run_at),
        "lastSuccessAt": ts_or_null(state.last_success_at),
        "lastResult": state.last_result,
        "lastError": state.last_error,
        "retryAt": Value::Null,
        "nextRunAt": next_run_at,
        "canRun": true,
        "scheduleSummary": schedule_summary(&cfg),
        "aiDispatchConfig": cfg,
        "aiDispatchPlan": state.last_plan,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daily_schedule_respects_today_dedupe() {
        let cfg = AiDispatchConfig {
            enabled: true,
            run_time: "08:30".to_string(),
            ..AiDispatchConfig::default()
        };
        let naive = chrono::NaiveDate::from_ymd_opt(2026, 6, 15)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap();
        let now_ms = Local.from_local_datetime(&naive).earliest().unwrap().timestamp_millis();
        assert!(is_due_today(&cfg, "", now_ms));
        assert!(is_due_today(&cfg, "2026-06-14", now_ms));
        assert!(!is_due_today(&cfg, "2026-06-15", now_ms));

        let next = compute_next_daily_run_at(&cfg, "2026-06-15", now_ms).unwrap();
        assert!(next > now_ms);
        assert_eq!(local_date_string(next), "2026-06-16");
    }

    #[test]
    fn enabling_after_run_time_defers_until_persisted_next_run_at() {
        let cfg = AiDispatchConfig {
            enabled: true,
            run_time: "08:30".to_string(),
            ..AiDispatchConfig::default()
        };
        let naive = chrono::NaiveDate::from_ymd_opt(2026, 6, 15)
            .unwrap()
            .and_hms_opt(14, 0, 0)
            .unwrap();
        let now_ms = Local.from_local_datetime(&naive).earliest().unwrap().timestamp_millis();
        let tomorrow_run = compute_next_daily_run_at(&cfg, "", now_ms).unwrap();
        assert_eq!(local_date_string(tomorrow_run), "2026-06-16");

        let state = AiDispatchState {
            next_run_at: tomorrow_run,
            ..AiDispatchState::default()
        };
        assert!(!is_due(&cfg, &state, now_ms));
        assert!(is_due(&cfg, &state, tomorrow_run));
    }

    #[test]
    fn optimizer_kv_keys_are_reserved_and_fields_bounded() {
        assert!(crate::server::db::schema::is_reserved(CONFIG_KV_KEY));
        assert!(crate::server::db::schema::is_reserved(STATE_KV_KEY));
        let normalized = normalize_config(AiDispatchConfig {
            ai_provider: "p".repeat(300),
            ai_model: "m".repeat(500),
            custom_prompt: "x".repeat(900),
            ..AiDispatchConfig::default()
        })
        .unwrap();
        assert_eq!(normalized.ai_provider.chars().count(), MAX_PROVIDER_CHARS);
        assert_eq!(normalized.ai_model.chars().count(), MAX_MODEL_CHARS);
        assert_eq!(normalized.custom_prompt.chars().count(), MAX_PROMPT_CHARS);
    }
}
