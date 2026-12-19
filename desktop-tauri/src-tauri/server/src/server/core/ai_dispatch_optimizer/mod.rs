//! AI 到期调度优化（每日定点 + 手动触发）：
//! - 定时查询各账号积分余额与到期时间，调用本网关已有 AI 模型分析并生成账号/提供商调度重排方案
//! - 支持「仅产出建议（人工确认一键应用）」与「自动应用到全局优先级队列」
//! - 定时调度与执行记录完全融入「自动维护」页，共用 maintenance_runs / maintenance_items 表

pub mod collector;
pub mod config;
pub mod runner;

use serde_json::{json, Value};

use crate::server::core::account_store::AccountStore;
use crate::server::core::maintenance::types::Detail;
use crate::server::core::upstream::UpstreamService;

pub const TASK_ID: &str = "aiDispatchOptimizer";

pub use config::{
    load_config, load_state, save_config, set_enabled, AiDispatchConfig, AiDispatchPlan,
    AiDispatchPlanItem, AiDispatchState,
};
pub use runner::{apply_last_plan, is_running, launch_run, spawn};

pub fn task_card() -> Value {
    config::task_card_json(runner::is_running())
}

pub fn config_payload(store: &AccountStore) -> Value {
    let cfg = config::load_config();
    let state = config::load_state();
    let models = collector::list_model_options(store);
    json!({
        "config": cfg,
        "models": models,
        "lastPlan": state.last_plan,
        "running": runner::is_running(),
    })
}

pub fn run_full_task(
    store: AccountStore,
    upstream: UpstreamService,
    manual: bool,
) -> Result<Detail, String> {
    runner::launch_run(store, upstream, manual)
}
