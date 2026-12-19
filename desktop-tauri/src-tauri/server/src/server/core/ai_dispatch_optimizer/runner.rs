use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::server::core::account_store::AccountStore;
use crate::server::core::key_scope::KeyScope;
use crate::server::core::maintenance::storage::Recorder;
use crate::server::core::maintenance::types::{self as maint_types, Detail, Item};
use crate::server::core::upstream::aggregate::aggregate_frame_stream;
use crate::server::core::upstream::sse::FramePolicy;
use crate::server::core::upstream::usage::RequestTelemetry;
use crate::server::core::upstream::{ForwardOutcome, ForwardRequest, UpstreamService};
use crate::server::core::{providers, usage_query};
use crate::server::logging;

use super::collector::{self, AccountDispatchFact};
use super::config::{
    self, AiDispatchConfig, AiDispatchPlan, AiDispatchPlanItem,
};

const AI_TIMEOUT: Duration = Duration::from_secs(60);
const USAGE_WAIT_MAX: Duration = Duration::from_secs(12);
const TICK_INTERVAL: Duration = Duration::from_secs(20);

static RUNNING: AtomicBool = AtomicBool::new(false);

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

struct RunningGuard;

impl RunningGuard {
    fn try_acquire() -> Option<Self> {
        RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiRawResponse {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    warnings: Vec<String>,
    #[serde(default)]
    provider_order: Vec<String>,
    #[serde(default)]
    account_order: HashMap<String, Vec<String>>,
    #[serde(default)]
    ordered_account_ids: Vec<String>,
    #[serde(default)]
    reasons: HashMap<String, String>,
}

pub fn launch_run(
    store: AccountStore,
    upstream: UpstreamService,
    manual: bool,
) -> Result<Detail, String> {
    let Some(guard) = RunningGuard::try_acquire() else {
        return Err("AI 调度优化正在执行中，请稍候".to_string());
    };
    let source = if manual { "manual" } else { "automatic" };
    let recorder = match Recorder::start(super::TASK_ID, source, None) {
        Ok(rec) => rec,
        Err(error) => {
            drop(guard);
            return Err(error);
        }
    };
    let started = Detail {
        run: recorder.run.clone(),
        results: Vec::new(),
    };
    crate::spawn_task(async move {
        let _guard = guard;
        let _ = crate::server::core::runtime_capacity::background_scope(execute_run(
            store, upstream, source, recorder,
        ))
        .await;
    });
    Ok(started)
}

/// 手动一键应用最近一次 AI 生成的调度方案到全局账号优先级。
pub fn apply_last_plan(store: &AccountStore) -> Result<Value, String> {
    if is_running() {
        return Err("AI 调度优化正在分析中，请等待本次分析完成后再应用".to_string());
    }
    let state = config::load_state();
    let Some(mut plan) = state.last_plan else {
        return Err("暂无可应用的 AI 调度方案，请先执行一次分析".to_string());
    };
    if plan.ordered_account_ids.is_empty() {
        return Err("方案中不包含可应用的账号顺序".to_string());
    }
    let snapshot = store.list_accounts();
    let current_accounts = crate::server::core::routing::accounts_of(&snapshot);
    let merged = reconcile_grouped_account_ids(&plan.ordered_account_ids, &current_accounts);
    store
        .reorder_accounts(&merged)
        .map_err(|error| format!("应用调度顺位失败：{error:?}"))?;

    let now = logging::now_ms();
    plan.applied_at = Some(now);
    plan.ordered_account_ids = merged;
    let applied_plan = plan.clone();
    config::update_state(|s| {
        s.last_plan = Some(plan);
    });
    logging::log(
        "[AiDispatch]",
        &format!("已手动应用 AI 调度方案（变更 {} 个账号顺位）", applied_plan.changed_count),
    );
    Ok(json!({
        "applied": true,
        "plan": applied_plan,
        "task": super::task_card(),
    }))
}

async fn execute_run(
    store: AccountStore,
    upstream: UpstreamService,
    source: &'static str,
    recorder: Recorder,
) -> Result<Detail, String> {
    let started = Instant::now();
    let cfg = config::load_config();
    let now_start = logging::now_ms();

    // 1. 可选先刷新各账号的余额与积分到期快照（非阻塞式发起 + 温和等待落库）
    if cfg.refresh_usage_before_analyze {
        if let Ok(resp) = usage_query::start_queries(&store, None, false) {
            let count = resp
                .get("queries")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            if count > 0 {
                let wait_until = Instant::now() + USAGE_WAIT_MAX;
                while Instant::now() < wait_until {
                    let states = usage_query::jobs::states(&store);
                    let any_pending = states.iter().any(|row| {
                        matches!(
                            row.get("status").and_then(Value::as_str),
                            Some("queued" | "running")
                        )
                    });
                    if !any_pending {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(600)).await;
                }
            }
        }
    }

    let now_ms = logging::now_ms();
    let store_for_collect = store.clone();
    let (facts, snapshots) = tokio::task::spawn_blocking(move || {
        let facts = collector::collect_account_facts(&store_for_collect, now_ms);
        let snapshots = maint_types::accounts(&store_for_collect);
        (facts, snapshots)
    })
    .await
    .unwrap_or_else(|_| (Vec::new(), HashMap::new()));

    if facts.is_empty() {
        let meta = make_meta_item(
            "skipped",
            "暂无账号",
            "当前没有可分析的账号，请先在账号页添加账号。".to_string(),
            started.elapsed(),
        );
        let detail = recorder.finish(Vec::new(), Some(meta));
        finish_state(source, now_start, &cfg, None, "暂无可分析账号".to_string(), None, true);
        return detail;
    }

    // 2. 调用 AI 模型或按规则兜底生成优化方案
    let (plan_result, ai_warning) = match try_analyze_with_ai(&store, &upstream, &cfg, &facts, now_ms).await {
        Ok(plan) => (Ok(plan), None),
        Err(ai_err) => {
            if cfg.fallback_to_rule {
                let mut fallback = build_rule_plan(&facts, now_ms);
                fallback.warnings.push(format!("AI 模型分析未完成（{ai_err}），已自动回退为本地到期优先规则"));
                (Ok(fallback), Some(ai_err))
            } else {
                (Err(ai_err), None)
            }
        }
    };

    let mut plan = match plan_result {
        Ok(plan) => plan,
        Err(error) => {
            let meta = make_meta_item("failed", "AI 分析失败", error.clone(), started.elapsed());
            let detail = recorder.finish(Vec::new(), Some(meta));
            finish_state(
                source,
                now_start,
                &cfg,
                None,
                format!("分析失败：{error}"),
                Some(error.clone()),
                false,
            );
            logging::log_with_level("[AiDispatch]", &format!("AI 调度优化失败：{error}"), "error");
            return detail;
        }
    };

    // 3. 若开启自动应用且确实存在顺位变化，先与当前实时账号清单按组对齐，再原子写回全局优先级队列
    let mut apply_error: Option<String> = None;
    if cfg.auto_apply && plan.changed_count > 0 {
        let store_for_reorder = store.clone();
        let preferred_ids = plan.ordered_account_ids.clone();
        let reorder_res = tokio::task::spawn_blocking(move || {
            let snapshot = store_for_reorder.list_accounts();
            let current_accounts = crate::server::core::routing::accounts_of(&snapshot);
            let merged = reconcile_grouped_account_ids(&preferred_ids, &current_accounts);
            store_for_reorder
                .reorder_accounts(&merged)
                .map(|_| merged)
                .map_err(|error| format!("自动应用顺位失败：{error:?}"))
        })
        .await
        .map_err(|error| format!("自动应用顺位任务中断：{error}"))
        .and_then(|res| res);
        match reorder_res {
            Ok(merged) => {
                plan.ordered_account_ids = merged;
                plan.applied_at = Some(logging::now_ms());
            }
            Err(msg) => {
                plan.warnings.push(msg.clone());
                apply_error = Some(msg);
            }
        }
    }

    // 4. 逐账号写入 maintenance_items（复用自动维护原生明细表格与弹窗）
    let applied = plan.applied_at.is_some();
    let elapsed = started.elapsed();
    let mut items = Vec::with_capacity(plan.items.len());
    for (idx, row) in plan.items.iter().enumerate() {
        let changed = row.from_rank != row.to_rank;
        let status = if apply_error.is_some() && changed {
            "failed"
        } else if changed {
            "refreshed"
        } else {
            "skipped"
        };
        let change_label = if changed {
            if applied {
                format!("顺位 #{} → #{}", row.from_rank, row.to_rank)
            } else {
                format!("建议 #{} → #{}", row.from_rank, row.to_rank)
            }
        } else {
            format!("保持 #{}", row.from_rank)
        };
        let expiry_hint = row
            .credit_expires_at
            .map(|ts| format_expiry_countdown(ts, now_ms))
            .unwrap_or_else(|| "无临期积分".to_string());
        let msg = format!(
            "{} · {} · {}",
            row.balance_text, expiry_hint, row.reason
        );
        let raw = json!({
            "provider": row.provider,
            "providerLabel": row.provider_label,
            "accountId": row.account_id,
            "status": status,
            "changeLabel": change_label,
            "message": msg,
            "durationMs": elapsed.as_millis().min(i64::MAX as u128) as i64,
        });
        items.push(maint_types::item(&raw, idx, &snapshots));
    }

    let mode_tag = if plan.mode == "ai" {
        format!("AI({})", plan.model_used)
    } else {
        "本地规则兜底".to_string()
    };
    let apply_tag = if plan.changed_count == 0 {
        "当前顺位已最优".to_string()
    } else if applied {
        format!("已自动调整 {} 个账号顺位", plan.changed_count)
    } else {
        format!("建议调整 {} 个账号顺位（待确认应用）", plan.changed_count)
    };
    let meta_msg = format!("{mode_tag} · {apply_tag}：{}", plan.summary);
    let meta_status = if apply_error.is_some() {
        "failed"
    } else if plan.changed_count > 0 || ai_warning.is_none() {
        "refreshed"
    } else {
        "skipped"
    };
    let meta = make_meta_item(meta_status, &apply_tag, meta_msg.clone(), elapsed);
    let detail = recorder.finish(items, Some(meta));

    let succeeded = apply_error.is_none();
    finish_state(
        source,
        now_start,
        &cfg,
        Some(plan),
        meta_msg.clone(),
        apply_error.or(ai_warning),
        succeeded,
    );
    logging::log("[AiDispatch]", &format!("AI 调度优化（{}）：{meta_msg}", if source == "manual" { "手动" } else { "定时" }));
    detail
}

fn finish_state(
    source: &str,
    now_ms: i64,
    cfg: &AiDispatchConfig,
    plan: Option<AiDispatchPlan>,
    summary: String,
    error: Option<String>,
    succeeded: bool,
) {
    config::update_state(|state| {
        state.last_run_at = now_ms;
        if succeeded {
            state.last_success_at = now_ms;
        }
        if source == "automatic" {
            state.last_auto_date = config::local_date_string(now_ms);
        }
        state.next_run_at =
            config::compute_next_daily_run_at(cfg, &state.last_auto_date, now_ms).unwrap_or(0);
        state.last_result = Some(summary);
        state.last_error = error;
        if let Some(plan) = plan {
            state.last_plan = Some(plan);
        }
    });
}

fn make_meta_item(status: &str, change_label: &str, message: String, elapsed: Duration) -> Item {
    let raw = json!({
        "provider": "ai-dispatch",
        "providerLabel": "AI 调度分析",
        "status": status,
        "changeLabel": change_label,
        "message": message,
        "durationMs": elapsed.as_millis().min(i64::MAX as u128) as i64,
    });
    maint_types::item(&raw, 0, &HashMap::new())
}

async fn try_analyze_with_ai(
    store: &AccountStore,
    upstream: &UpstreamService,
    cfg: &AiDispatchConfig,
    facts: &[AccountDispatchFact],
    now_ms: i64,
) -> Result<AiDispatchPlan, String> {
    let Some((provider, model)) =
        collector::resolve_ai_target(store, &cfg.ai_provider, &cfg.ai_model)
    else {
        return Err("尚未找到可用于分析的对话模型，请在配置中指定模型或先刷新模型目录".to_string());
    };

    let facts_json = collector::compact_facts_for_prompt(facts, now_ms);
    let system_prompt = "你是 Agent2API 多提供商网关的智能调度优化专家。\
你会收到当前全部账号的剩余额度、积分到期时间、健康状态与当前顺位。\
请严格按以下规则输出唯一一个合法 JSON 对象（不要输出 markdown 代码块或其他解释）：\
{\"summary\":\"一句话中文总结本次调度优化核心原因\",\"warnings\":[\"可选风险提示\"],\"providerOrder\":[\"按推荐先后排列的provider列表\"],\"accountOrder\":{\"provider\":[\"该家内部按推荐先后排列的accountId\"]},\"reasons\":{\"accountId\":\"不超过24字的中文理由\"}}\
硬性要求：\
1. 同一个 provider 下的账号必须连续排列，不能跨 provider 交叉穿插；\
2. 必须包含输入中的所有启用和禁用账号（不可凭空编造或遗漏 id），禁用/异常/需重登/余额耗尽的账号放在对应组末尾；\
3. 有即将到期积分（尤其是 7 天内）且仍有余量的账号应尽量提前，以防积分过期浪费。";

    let user_prompt = format!(
        "用户偏好：{}\n\n当前账号与到期数据：\n{}",
        cfg.custom_prompt,
        serde_json::to_string(&facts_json).unwrap_or_default()
    );

    let max_tokens = (1200 + facts.len() * 60).clamp(1200, 4096);
    let text = call_gateway_model(upstream, &provider, &model, system_prompt, &user_prompt, max_tokens).await?;
    let parsed = parse_ai_json(&text)?;
    let ordered_ids = normalize_grouped_order(facts, &parsed.provider_order, &parsed.account_order, &parsed.ordered_account_ids);
    let clean_summary = sanitize_llm_text(&parsed.summary, 200);
    let clean_warnings: Vec<String> = parsed
        .warnings
        .iter()
        .take(8)
        .map(|w| sanitize_llm_text(w, 160))
        .filter(|w| !w.is_empty())
        .collect();
    let clean_reasons: HashMap<String, String> = parsed
        .reasons
        .iter()
        .map(|(k, v)| (k.clone(), sanitize_llm_text(v, 80)))
        .filter(|(_, v)| !v.is_empty())
        .collect();
    Ok(build_plan_from_order(
        facts,
        ordered_ids,
        "ai",
        &provider,
        &model,
        if clean_summary.is_empty() {
            "AI 已结合积分到期与余量重新评估调度顺序".to_string()
        } else {
            clean_summary
        },
        clean_warnings,
        &clean_reasons,
        now_ms,
    ))
}

fn sanitize_llm_text(raw: &str, max_chars: usize) -> String {
    let safe = maint_types::safe_message(raw);
    let collapsed = safe
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.chars().take(max_chars).collect()
}

async fn call_gateway_model(
    upstream: &UpstreamService,
    provider: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: usize,
) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + AI_TIMEOUT;
    let telemetry = Arc::new(RequestTelemetry::new());
    let body = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ],
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "stream": false,
    });
    let allowed_providers = (!provider.trim().is_empty()).then(|| KeyScope::provider_only(provider));
    let ignore_model_gate = allowed_providers.is_some();
    let request = ForwardRequest {
        body,
        stream: false,
        dedupe_key: String::new(),
        client_headers: Default::default(),
        telemetry: telemetry.clone(),
        allowed_providers,
        pinned_account: None,
        ignore_model_gate,
        proxy_override: None,
    };

    let outcome = match tokio::time::timeout_at(deadline, upstream.forward(request)).await {
        Err(_) => return Err(format!("AI 分析请求超时（{} 秒）", AI_TIMEOUT.as_secs())),
        Ok(Err(error)) => return Err(maint_types::safe_message(&error.message)),
        Ok(Ok(outcome)) => outcome,
    };

    let completion_body = match outcome {
        ForwardOutcome::Completion { body } => body,
        ForwardOutcome::Stream { stream, .. } => {
            match tokio::time::timeout_at(
                deadline,
                aggregate_frame_stream(stream.boxed(), telemetry, FramePolicy::default()),
            )
            .await
            {
                Err(_) => return Err(format!("AI 分析流式聚合超时（{} 秒）", AI_TIMEOUT.as_secs())),
                Ok(Err(error)) => return Err(maint_types::safe_message(&error.message)),
                Ok(Ok(agg)) => agg.body,
            }
        }
        ForwardOutcome::Native(_) => {
            return Err("所选模型返回了非标准文本响应，请换用常规对话模型".to_string());
        }
    };

    extract_completion_text(&completion_body)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "AI 模型未返回可解析的文本内容".to_string())
}

fn extract_completion_text(body: &Value) -> Option<String> {
    let content = body
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|msg| msg.get("content"))?;
    if let Some(text) = content.as_str() {
        return Some(text.to_string());
    }
    if let Some(parts) = content.as_array() {
        let joined = parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        if !joined.is_empty() {
            return Some(joined);
        }
    }
    None
}

fn parse_ai_json(raw: &str) -> Result<AiRawResponse, String> {
    let trimmed = raw.trim();
    if let Ok(parsed) = serde_json::from_str::<AiRawResponse>(trimmed) {
        return Ok(parsed);
    }
    // 兼容模型包裹 ```json ... ``` 或前后带说明文字
    let start = trimmed.find('{');
    let end = trimmed.rfind('}');
    if let (Some(s), Some(e)) = (start, end) {
        if e > s {
            if let Ok(parsed) = serde_json::from_str::<AiRawResponse>(&trimmed[s..=e]) {
                return Ok(parsed);
            }
        }
    }
    Err("AI 返回内容不是合法的 JSON 调度方案".to_string())
}

fn is_exhausted(f: &AccountDispatchFact) -> bool {
    !f.unlimited && f.remaining.is_some_and(|r| r <= 0.0)
}

/// 确定性健康分层：0=健康启用，1=启用但异常/需重登/余额查询失败/已耗尽，2=已禁用。
fn health_tier(f: &AccountDispatchFact) -> u8 {
    if !f.enabled {
        2
    } else if f.needs_relogin || f.usage_error.is_some() || is_exhausted(f) {
        1
    } else {
        0
    }
}

/// 严格按「提供商分组连续 + 健康分层沉底」不变量清洗并补全 AI 给出的账号顺序，确保不丢号、无幻觉、
/// 禁用/异常/耗尽账号永不排在健康账号之前。
fn normalize_grouped_order(
    facts: &[AccountDispatchFact],
    ai_provider_order: &[String],
    ai_account_order: &HashMap<String, Vec<String>>,
    ai_flat_ids: &[String],
) -> Vec<String> {
    let mut by_provider: HashMap<&str, Vec<&AccountDispatchFact>> = HashMap::new();
    let mut original_providers: Vec<&str> = Vec::new();
    for fact in facts {
        if !by_provider.contains_key(fact.provider.as_str()) {
            original_providers.push(fact.provider.as_str());
        }
        by_provider.entry(fact.provider.as_str()).or_default().push(fact);
    }

    // 确定 provider 顺序：先按 ai_provider_order，若未给则按 ai_flat_ids 首现顺序，再补齐原顺序
    let mut provider_order: Vec<&str> = Vec::new();
    let mut seen_providers: HashSet<&str> = HashSet::new();
    for p in ai_provider_order {
        if let Some((&key, _)) = by_provider.get_key_value(p.as_str()) {
            if seen_providers.insert(key) {
                provider_order.push(key);
            }
        }
    }
    let id_to_provider: HashMap<&str, &str> = facts
        .iter()
        .map(|f| (f.id.as_str(), f.provider.as_str()))
        .collect();
    for id in ai_flat_ids {
        if let Some(&p) = id_to_provider.get(id.as_str()) {
            if seen_providers.insert(p) {
                provider_order.push(p);
            }
        }
    }
    for p in original_providers {
        if seen_providers.insert(p) {
            provider_order.push(p);
        }
    }
    // 确定性安全约束：至少含 1 个健康账号的提供商永远排在全组异常/停用的提供商之前（组内保留 AI 偏好顺序）。
    provider_order.sort_by_key(|provider| {
        by_provider
            .get(provider)
            .and_then(|members| members.iter().map(|m| health_tier(m)).min())
            .unwrap_or(2)
    });

    // 每组内部按 ai_account_order[p] -> ai_flat_ids -> 原顺序 排好，再按健康分层稳定分区
    let mut result = Vec::with_capacity(facts.len());
    for provider in provider_order {
        let Some(members) = by_provider.get(provider) else {
            continue;
        };
        let member_by_id: HashMap<&str, &AccountDispatchFact> =
            members.iter().map(|m| (m.id.as_str(), *m)).collect();
        let mut seen_ids: HashSet<&str> = HashSet::new();
        let mut group_ordered: Vec<&AccountDispatchFact> = Vec::with_capacity(members.len());
        if let Some(list) = ai_account_order.get(provider) {
            for id in list {
                if let Some(&fact) = member_by_id.get(id.as_str()) {
                    if seen_ids.insert(fact.id.as_str()) {
                        group_ordered.push(fact);
                    }
                }
            }
        }
        for id in ai_flat_ids {
            if let Some(&fact) = member_by_id.get(id.as_str()) {
                if seen_ids.insert(fact.id.as_str()) {
                    group_ordered.push(fact);
                }
            }
        }
        for &member in members {
            if seen_ids.insert(member.id.as_str()) {
                group_ordered.push(member);
            }
        }
        group_ordered.sort_by_key(|f| health_tier(f));
        for fact in group_ordered {
            result.push(fact.id.clone());
        }
    }
    result
}

/// 将方案中的推荐顺位与当前实时账号清单对齐，同时严格保持同一提供商下账号连续分组（新增账号归入同组末尾）。
fn reconcile_grouped_account_ids(preferred: &[String], current_accounts: &[Value]) -> Vec<String> {
    let mut by_provider: HashMap<String, Vec<String>> = HashMap::new();
    let mut current_providers: Vec<String> = Vec::new();
    let mut id_to_provider: HashMap<String, String> = HashMap::new();
    for acc in current_accounts {
        let Some(id) = crate::server::core::routing::account_id(acc) else {
            continue;
        };
        let provider = crate::server::core::routing::provider_of(acc).to_string();
        if !by_provider.contains_key(&provider) {
            current_providers.push(provider.clone());
        }
        by_provider.entry(provider.clone()).or_default().push(id.to_string());
        id_to_provider.insert(id.to_string(), provider);
    }

    let mut provider_order: Vec<String> = Vec::new();
    let mut seen_providers: HashSet<String> = HashSet::new();
    for id in preferred {
        if let Some(provider) = id_to_provider.get(id) {
            if seen_providers.insert(provider.clone()) {
                provider_order.push(provider.clone());
            }
        }
    }
    for provider in current_providers {
        if seen_providers.insert(provider.clone()) {
            provider_order.push(provider);
        }
    }

    let mut out = Vec::with_capacity(id_to_provider.len());
    for provider in provider_order {
        let Some(members) = by_provider.get(&provider) else {
            continue;
        };
        let valid: HashSet<&str> = members.iter().map(String::as_str).collect();
        let mut seen = HashSet::new();
        for id in preferred {
            if valid.contains(id.as_str()) && seen.insert(id.as_str()) {
                out.push(id.clone());
            }
        }
        for id in members {
            if seen.insert(id.as_str()) {
                out.push(id.clone());
            }
        }
    }
    out
}

/// 本地确定性「临期优先」调度规则：
/// 健康启用账号 > 异常/耗尽/禁用账号；有临期积分者按到期时间由近到远；同组提供商按组内最急迫到期时间排序。
pub fn build_rule_plan(facts: &[AccountDispatchFact], now_ms: i64) -> AiDispatchPlan {
    let mut by_provider: HashMap<&str, Vec<&AccountDispatchFact>> = HashMap::new();
    for f in facts {
        by_provider.entry(f.provider.as_str()).or_default().push(f);
    }

    let account_score = |f: &AccountDispatchFact| -> (u8, i64, usize) {
        let tier = health_tier(f);
        let bucket = match tier {
            2 => 3,
            1 => 2,
            _ if f.credit_expires_at.is_some() => 0,
            _ => 1,
        };
        let expiry = f.credit_expires_at.unwrap_or(i64::MAX);
        (bucket, expiry, f.current_rank)
    };

    let mut groups: Vec<(&str, Vec<&AccountDispatchFact>)> = by_provider.into_iter().collect();
    for (_, list) in &mut groups {
        list.sort_by_key(|f| account_score(f));
    }
    groups.sort_by_key(|(_, list)| {
        list.first()
            .map(|f| account_score(f))
            .unwrap_or((9, i64::MAX, usize::MAX))
    });

    let mut ordered_ids = Vec::with_capacity(facts.len());
    let mut reasons: HashMap<String, String> = HashMap::new();
    let mut expiring_count = 0usize;
    for (_, list) in &groups {
        for f in list {
            ordered_ids.push(f.id.clone());
            let reason = if !f.enabled {
                "账号已停用，排至末尾".to_string()
            } else if f.needs_relogin {
                "需要重新登录，自动降权".to_string()
            } else if is_exhausted(f) {
                "余额已耗尽，自动沉底".to_string()
            } else if f.usage_error.is_some() {
                "余额查询异常，自动降权".to_string()
            } else if let Some(ts) = f.credit_expires_at {
                expiring_count += 1;
                format!("{}，优先消耗防过期", format_expiry_countdown(ts, now_ms))
            } else {
                "无临期积分压力，常规顺位".to_string()
            };
            reasons.insert(f.id.clone(), reason);
        }
    }

    let summary = if expiring_count > 0 {
        format!("检测到 {expiring_count} 个账号含到期积分，已按到期时间由近到远排前")
    } else {
        "当前未检测到临期积分包，按账号健康度与既有顺序保持稳定".to_string()
    };

    build_plan_from_order(
        facts,
        ordered_ids,
        "rule_fallback",
        "local-rule",
        "expiry-first",
        summary,
        Vec::new(),
        &reasons,
        now_ms,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_plan_from_order(
    facts: &[AccountDispatchFact],
    ordered_ids: Vec<String>,
    mode: &str,
    provider_used: &str,
    model_used: &str,
    summary: String,
    warnings: Vec<String>,
    reasons: &HashMap<String, String>,
    now_ms: i64,
) -> AiDispatchPlan {
    let by_id: HashMap<&str, &AccountDispatchFact> =
        facts.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut provider_order = Vec::new();
    let mut seen_providers = HashSet::new();
    let mut items = Vec::with_capacity(ordered_ids.len());
    let mut changed_count = 0usize;

    for (idx, id) in ordered_ids.iter().enumerate() {
        let Some(fact) = by_id.get(id.as_str()) else {
            continue;
        };
        if seen_providers.insert(fact.provider.as_str()) {
            provider_order.push(fact.provider.clone());
        }
        let to_rank = idx + 1;
        let action = if to_rank < fact.current_rank {
            changed_count += 1;
            "promote"
        } else if to_rank > fact.current_rank {
            changed_count += 1;
            "demote"
        } else {
            "keep"
        };
        let reason = reasons
            .get(id)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| match action {
                "promote" => "提前消耗临期或高优额度".to_string(),
                "demote" => "让位给更临期账号".to_string(),
                _ => "顺位合适，保持不变".to_string(),
            });
        items.push(AiDispatchPlanItem {
            account_id: fact.id.clone(),
            account_name: fact.name.clone(),
            provider: fact.provider.clone(),
            provider_label: fact.provider_label.clone(),
            enabled: fact.enabled,
            from_rank: fact.current_rank,
            to_rank,
            credit_expires_at: fact.credit_expires_at,
            balance_text: fact.balance_text.clone(),
            action: action.to_string(),
            reason,
        });
    }

    AiDispatchPlan {
        generated_at: now_ms,
        applied_at: None,
        mode: mode.to_string(),
        provider_used: if provider_used.is_empty() {
            "auto".to_string()
        } else {
            providers::label_of(provider_used)
        },
        model_used: model_used.to_string(),
        summary,
        warnings,
        provider_order,
        ordered_account_ids: ordered_ids,
        changed_count,
        items,
    }
}

fn format_expiry_countdown(ts_ms: i64, now_ms: i64) -> String {
    let diff = ts_ms.saturating_sub(now_ms);
    if diff <= 0 {
        return "已临近到期".to_string();
    }
    let hours = diff / 3_600_000;
    if hours < 24 {
        format!("约 {} 小时后到期", hours.max(1))
    } else {
        let days = (hours + 12) / 24;
        format!("约 {days} 天后到期")
    }
}

/// 后台每日定点调度循环（由 ServerState::bootstrap 启动一次）。
pub fn spawn(store: AccountStore, upstream: UpstreamService) {
    crate::spawn_task(async move {
        tokio::time::sleep(Duration::from_secs(18)).await;
        loop {
            let cfg = config::load_config();
            if cfg.enabled
                && !is_running()
                && crate::server::core::runtime_capacity::low_memory_block_reason().is_none()
            {
                let now = logging::now_ms();
                let state = config::load_state();
                if config::is_due(&cfg, &state, now) {
                    if let Err(error) = launch_run(store.clone(), upstream.clone(), false) {
                        logging::verbose("[AiDispatch]", &format!("跳过本次定时调度优化：{error}"));
                    }
                }
            }
            tokio::time::sleep(TICK_INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_fact(
        id: &str,
        provider: &str,
        rank: usize,
        expires_at: Option<i64>,
        remaining: Option<f64>,
        enabled: bool,
    ) -> AccountDispatchFact {
        AccountDispatchFact {
            id: id.to_string(),
            name: id.to_string(),
            provider: provider.to_string(),
            provider_label: provider.to_string(),
            enabled,
            priority: rank as i64,
            current_rank: rank,
            needs_relogin: false,
            usage_error: None,
            unlimited: false,
            remaining,
            balance_text: remaining.map(|v| format!("余 {v:.0}")).unwrap_or_else(|| "未知".into()),
            credit_expires_at: expires_at,
            hours_until_expiry: expires_at.map(|ts| (ts - 1_000_000) as f64 / 3_600_000.0),
            expiring_packs: Vec::new(),
        }
    }

    #[test]
    fn rule_plan_promotes_soonest_expiring_provider_and_keeps_grouping() {
        let now = 1_000_000i64;
        let facts = vec![
            sample_fact("a1", "p1", 1, None, Some(500.0), true),
            sample_fact("a2", "p1", 2, Some(now + 10 * 86_400_000), Some(300.0), true),
            sample_fact("b1", "p2", 3, Some(now + 2 * 86_400_000), Some(200.0), true),
            sample_fact("b2", "p2", 4, Some(now + 20 * 86_400_000), Some(400.0), true),
        ];
        let plan = build_rule_plan(&facts, now);
        assert_eq!(plan.provider_order, vec!["p2", "p1"]);
        assert_eq!(plan.ordered_account_ids, vec!["b1", "b2", "a2", "a1"]);
        assert_eq!(plan.changed_count, 4);
    }

    #[test]
    fn parse_ai_json_handles_fenced_block_and_reconciles_missing_accounts() {
        let raw = "```json\n{\"summary\":\"优先临期\",\"providerOrder\":[\"p2\"],\"accountOrder\":{\"p2\":[\"b2\",\"ghost\"]},\"reasons\":{\"b2\":\"快到期\"}}\n```";
        let parsed = parse_ai_json(raw).unwrap();
        let now = 1_000_000i64;
        let facts = vec![
            sample_fact("a1", "p1", 1, None, Some(500.0), true),
            sample_fact("b1", "p2", 2, None, Some(200.0), true),
            sample_fact("b2", "p2", 3, Some(now + 86_400_000), Some(100.0), true),
        ];
        let order = normalize_grouped_order(
            &facts,
            &parsed.provider_order,
            &parsed.account_order,
            &parsed.ordered_account_ids,
        );
        assert_eq!(order, vec!["b2", "b1", "a1"]);
    }

    #[test]
    fn normalize_grouped_order_deterministically_sinks_unhealthy_and_disabled() {
        let mut p1_bad = sample_fact("p1-bad", "p1", 1, Some(2_000_000), Some(100.0), true);
        p1_bad.needs_relogin = true;
        let mut p1_err = sample_fact("p1-err", "p1", 2, Some(2_000_000), Some(100.0), true);
        p1_err.usage_error = Some("timeout".into());
        let p1_ok = sample_fact("p1-ok", "p1", 3, None, Some(50.0), true);
        let p1_off = sample_fact("p1-off", "p1", 4, Some(2_000_000), Some(100.0), false);
        let p2_zero = sample_fact("p2-zero", "p2", 5, Some(2_000_000), Some(0.0), true);

        let facts = vec![p1_bad, p1_err, p1_ok, p1_off, p2_zero];
        // 即使 LLM 企图把全组耗尽的 p2 排第一、并把禁用/异常号排在健康号之前，清洗后也必须按健康层沉底
        let mut ai_accounts = HashMap::new();
        ai_accounts.insert(
            "p1".to_string(),
            vec!["p1-off".into(), "p1-bad".into(), "p1-err".into(), "p1-ok".into()],
        );
        let order = normalize_grouped_order(
            &facts,
            &["p2".into(), "p1".into()],
            &ai_accounts,
            &[],
        );
        assert_eq!(order, vec!["p1-ok", "p1-bad", "p1-err", "p1-off", "p2-zero"]);
    }

    #[test]
    fn build_rule_plan_demotes_usage_error_accounts() {
        let now = 1_000_000i64;
        let mut errored = sample_fact("a1", "p1", 1, Some(now + 1000), Some(100.0), true);
        errored.usage_error = Some("upstream 500".into());
        let healthy = sample_fact("a2", "p1", 2, None, Some(100.0), true);
        let plan = build_rule_plan(&[errored, healthy], now);
        assert_eq!(plan.ordered_account_ids, vec!["a2", "a1"]);
        assert!(plan.items[1].reason.contains("异常"));
    }

    #[test]
    fn reconcile_grouped_account_ids_keeps_new_accounts_inside_their_provider_group() {
        let preferred = vec!["b1".into(), "a1".into(), "deleted".into()];
        let current = vec![
            json!({ "id": "a1", "provider": "pA" }),
            json!({ "id": "a2", "provider": "pA" }),
            json!({ "id": "b1", "provider": "pB" }),
            json!({ "id": "b2", "provider": "pB" }),
        ];
        let merged = reconcile_grouped_account_ids(&preferred, &current);
        assert_eq!(merged, vec!["b1", "b2", "a1", "a2"]);
    }
}
