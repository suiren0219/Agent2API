//! 旧日报行的**积分字段回填**：按仍保留的 `requests` 明细补一次积分覆盖。
//!
//! 积分日总量是 schema v53 才进 `request_daily` 的。v53 之前写出的日报行
//! 三个积分字段都是默认值（0 / 0 / 0），而报表从此只读日报、不再对明细求
//! SUM。升级后的旧行必须先用**仍保留的明细**把「还有据可查」的那部分积分
//! 补进去；已经随明细一起被清掉的历史，没有重算依据，只能如实留在「未知」里。
//!
//! 回填的目标只有：
//!   · 日总量：`credit_sum` / `credit_known_requests` / `credit_stats_version`；
//!   · 五个维度 JSON 里**已存在条目**的 `credit` 字段；
//!   · Key / Client 内部 `clients` / `models` 子组的 `credit`。
//! `requests` / `successful` / `tokens` / `cache_*` / 各维度的请求数与 token
//! 一个都不改（SQL 层只 UPDATE 积分相关列，见 `daily::update_credit_columns`）。
//! 也不做任何 Token → 积分估算。
//!
//! 积分是**和**：两个不同子集的和不可比，所以按「已知读数条数（known）」选择
//! 更完整的一份（见 `merge_credit`），并且整个日行只回填一次 —— 版本号就是
//! 幂等闸门。调用方负责事务，本模块只写语句，不自己 BEGIN。

use std::collections::HashMap;

use rusqlite::{params, Connection};

use super::record::{
    AccountAccum, CreditAccum, DailyEntry, ModelAccum, ProviderAccum, CREDIT_STATS_VERSION,
};
use super::source::{ApiKeyAccum, ClientAccum, ClientIpAccum, UsageAccum};
use super::{daily, source_backfill, RequestStats};

/// 积分重叠合并：按 known 条数选择更完整的一份。
fn merge_credit(existing: &CreditAccum, incoming: &CreditAccum) -> CreditAccum {
    if incoming.known > existing.known {
        *incoming
    } else {
        *existing
    }
}

fn fill_usage(existing: &mut UsageAccum, recovered: &UsageAccum) {
    existing.credit = merge_credit(&existing.credit, &recovered.credit);
}

fn fill_models(existing: &mut [ModelAccum], recovered: &[ModelAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<&str, &ModelAccum> = recovered
        .iter()
        .map(|item| (item.model.as_str(), item))
        .collect();
    for row in existing.iter_mut() {
        if let Some(source) = index.get(row.model.as_str()) {
            row.credit = merge_credit(&row.credit, &source.credit);
        }
    }
}

fn fill_clients(existing: &mut [ClientAccum], recovered: &[ClientAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<&str, &ClientAccum> = recovered
        .iter()
        .map(|item| (item.client.as_str(), item))
        .collect();
    for row in existing.iter_mut() {
        if let Some(source) = index.get(row.client.as_str()) {
            fill_usage(&mut row.usage, &source.usage);
            fill_models(&mut row.models, &source.models);
        }
    }
}

fn fill_ips(existing: &mut [ClientIpAccum], recovered: &[ClientIpAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<&str, &ClientIpAccum> = recovered
        .iter()
        .map(|item| (item.ip.as_str(), item))
        .collect();
    for row in existing.iter_mut() {
        if let Some(source) = index.get(row.ip.as_str()) {
            fill_usage(&mut row.usage, &source.usage);
        }
    }
}

fn fill_providers(existing: &mut [ProviderAccum], recovered: &[ProviderAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<&str, &ProviderAccum> = recovered
        .iter()
        .map(|item| (item.provider.as_str(), item))
        .collect();
    for row in existing.iter_mut() {
        if let Some(source) = index.get(row.provider.as_str()) {
            row.credit = merge_credit(&row.credit, &source.credit);
        }
    }
}

fn fill_accounts(existing: &mut [AccountAccum], recovered: &[AccountAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<&str, &AccountAccum> = recovered
        .iter()
        .map(|item| (item.account_id.as_str(), item))
        .collect();
    for row in existing.iter_mut() {
        if let Some(source) = index.get(row.account_id.as_str()) {
            row.credit = merge_credit(&row.credit, &source.credit);
        }
    }
}

fn fill_keys(existing: &mut [ApiKeyAccum], recovered: &[ApiKeyAccum]) {
    if existing.is_empty() || recovered.is_empty() {
        return;
    }
    let index: HashMap<(&str, &str), &ApiKeyAccum> = recovered
        .iter()
        .map(|item| ((item.identity.id.as_str(), item.identity.source.as_str()), item))
        .collect();
    for row in existing.iter_mut() {
        let Some(source) = index.get(&(row.identity.id.as_str(), row.identity.source.as_str())) else {
            continue;
        };
        fill_usage(&mut row.usage, &source.usage);
        fill_clients(&mut row.clients, &source.clients);
        fill_models(&mut row.models, &source.models);
    }
}

/// 把一份「按剩余明细重算」或「旧日报」的当天累计里的积分字段并进目标日报行（覆盖全部 6 维及子组）。
///
/// 只遍历**已有条目**：不新建维度组，缺维度的差额由报表的余量逻辑归入「未知」组。
pub(super) fn fill_day_credit(day: &mut DailyEntry, recovered: &DailyEntry) {
    day.credit = merge_credit(&day.credit, &recovered.credit);
    fill_models(&mut day.model_tokens, &recovered.model_tokens);
    fill_providers(&mut day.provider_stats, &recovered.provider_stats);
    fill_accounts(&mut day.account_stats, &recovered.account_stats);
    fill_clients(&mut day.client_stats, &recovered.client_stats);
    fill_ips(&mut day.client_ip_stats, &recovered.client_ip_stats);
    fill_keys(&mut day.api_key_stats, &recovered.api_key_stats);
}

pub(super) fn has_pending_credit_backfill(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM request_daily WHERE credit_stats_version < ?1)",
        params![CREDIT_STATS_VERSION],
        |row| row.get(0),
    )
}

/// 在单个已有连接/事务内回填全部 `credit_stats_version < CREDIT_STATS_VERSION` 的日报行（逐日窄列扫描）。
#[allow(dead_code)]
pub(super) fn backfill_credit(conn: &Connection) -> rusqlite::Result<usize> {
    let pending_dates: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT date FROM request_daily WHERE credit_stats_version < ?1 ORDER BY date DESC",
        )?;
        let rows = stmt.query_map(params![CREDIT_STATS_VERSION], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if pending_dates.is_empty() {
        return Ok(0);
    }

    let mut changed = 0;
    for key in pending_dates {
        let Some(mut day) = daily::select_daily_row(conn, &key)? else {
            continue;
        };
        if day.credit_stats_version >= CREDIT_STATS_VERSION {
            continue;
        }
        if let Some(recovered) = source_backfill::recover_day_narrow(conn, &key)? {
            fill_day_credit(&mut day, &recovered.daily);
        }
        day.credit_stats_version = CREDIT_STATS_VERSION;
        daily::update_credit_columns(conn, &day)?;
        changed += 1;
    }
    Ok(changed)
}

impl RequestStats {
    /// 按本地自然日逐日窄列回填积分字段（最近日期优先），每日独立短事务提交后释放锁并让出调度，
    /// 彻底避免全表 46 列大事务冻结前台请求与实时记账。
    pub(super) fn run_credit_backfill_chunked(&self) -> bool {
        let pending_dates: Option<Vec<String>> = {
            let guard = self.guard();
            self.with_conn(&guard, |conn| {
                let mut stmt = conn.prepare(
                    "SELECT date FROM request_daily WHERE credit_stats_version < ?1 ORDER BY date DESC",
                )?;
                let rows =
                    stmt.query_map(params![CREDIT_STATS_VERSION], |row| row.get::<_, String>(0))?;
                rows.collect()
            })
        };
        let Some(pending_dates) = pending_dates else {
            return false;
        };
        let mut all_ok = true;
        for key in pending_dates {
            let recovered = {
                let guard = self.guard();
                self.with_conn(&guard, |conn| source_backfill::recover_day_narrow(conn, &key))
            };
            let Some(recovered) = recovered else {
                all_ok = false;
                continue;
            };
            let written = {
                let guard = self.guard();
                self.with_conn_mut(&guard, |conn| {
                    let tx = conn.transaction()?;
                    if let Some(mut latest_day) = daily::select_daily_row(&tx, &key)? {
                        if latest_day.credit_stats_version < CREDIT_STATS_VERSION {
                            if let Some(ref source) = recovered {
                                fill_day_credit(&mut latest_day, &source.daily);
                            }
                            latest_day.credit_stats_version = CREDIT_STATS_VERSION;
                            daily::update_credit_columns(&tx, &latest_day)?;
                        }
                    }
                    tx.commit()
                })
            };
            if written.is_none() {
                all_ok = false;
            }
            std::thread::yield_now();
        }
        all_ok
    }
}

#[cfg(test)]
mod tests {
    use crate::server::db::test_temp::TempDb;
    use crate::server::request_stats::clock::{date_key, day_of, local_midnight_ms, now_ms, today};
    use crate::server::request_stats::record::{
        AccountAccum, CreditAccum, DailyEntry, ModelAccum, NewRequestEntry, ProviderAccum,
        CREDIT_STATS_VERSION,
    };
    use crate::server::request_stats::source::{
        ApiKeyAccum, ApiKeyIdentity, ClientAccum, RequestSource, UsageAccum,
    };
    use crate::server::request_stats::{daily, sql, RequestStats, Retention};

    fn stats() -> (RequestStats, TempDb) {
        // 每个用例一个独立库：测试默认并行跑，同一个 label 会让它们互相删库。
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let id = SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let (db, guard) = TempDb::open(&format!("credit-{id}"));
        (RequestStats::with_db(Some(db), Retention::default), guard)
    }

    fn source(client: &str, key: &str) -> RequestSource {
        RequestSource {
            client: client.to_string(),
            api_key: if key.is_empty() {
                ApiKeyIdentity::default()
            } else {
                ApiKeyIdentity {
                    id: key.to_string(),
                    name: format!("Key {key}"),
                    source: "key".to_string(),
                }
            },
            ..Default::default()
        }
    }

    fn entry(
        ts: i64,
        id: &str,
        status: i64,
        credit: Option<f64>,
        model: &str,
        provider: &str,
        account: &str,
        client: &str,
        key: &str,
    ) -> NewRequestEntry {
        let mut entry = NewRequestEntry::new(model, status);
        entry.ts = Some(ts);
        entry.id = id.to_string();
        entry.credit = credit;
        entry.provider = Some(provider.to_string());
        entry.account_id = account.to_string();
        entry.account_name = account.to_uppercase();
        entry.upstream_model = model.to_string();
        entry.total_tokens = 10;
        entry.prompt_tokens = 10;
        entry.source = source(client, key);
        entry
    }

    fn overview(summary: &serde_json::Value) -> &serde_json::Value {
        &summary["overview"]
    }

    #[test]
    fn credit_contract_known_zero_null_and_dimension_coverage() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        // 1.25 / 0 / 未上报（null）
        stats.record(entry(
            ts,
            "a",
            200,
            Some(1.25),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        stats.record(entry(
            ts + 1,
            "b",
            200,
            Some(0.0),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        stats.record(entry(
            ts + 2,
            "c",
            200,
            None,
            "m2",
            "p1",
            "acc2",
            "other",
            "k2",
        ));
        // 失败请求：即使带了读数也必须算 unknown，但仍占分母
        stats.record(entry(
            ts + 3,
            "d",
            500,
            Some(9.0),
            "m2",
            "p2",
            "acc2",
            "other",
            "k2",
        ));
        // 测试请求：完全排除（不进分母）
        let mut test = entry(
            ts + 4,
            "e",
            200,
            Some(4.0),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        );
        test.is_test = true;
        stats.record(test);

        let summary = stats.usage_summary("today", None, None, None, None);
        let overview = overview(&summary);
        assert_eq!(overview["requests"].as_i64(), Some(4));
        assert_eq!(overview["successful"].as_i64(), Some(3));
        assert!((overview["credit"].as_f64().unwrap() - 1.25).abs() < 1e-9);
        assert_eq!(overview["creditKnownRequests"].as_i64(), Some(2));
        assert_eq!(overview["creditMissingRequests"].as_i64(), Some(2));

        for (name, field) in [
            ("models", "model"),
            ("providers", "id"),
            ("accounts", "id"),
            ("clients", "id"),
            ("apiKeys", "id"),
        ] {
            let rows = summary[name].as_array().unwrap();
            let requests: i64 = rows
                .iter()
                .map(|row| row["requests"].as_i64().unwrap())
                .sum();
            let known: i64 = rows
                .iter()
                .map(|row| row["creditKnownRequests"].as_i64().unwrap())
                .sum();
            let missing: i64 = rows
                .iter()
                .map(|row| row["creditMissingRequests"].as_i64().unwrap())
                .sum();
            let credit: f64 = rows.iter().filter_map(|row| row["credit"].as_f64()).sum();
            assert_eq!(requests, 4, "{name} 的请求数之和应等于 overview");
            assert_eq!(known, 2, "{name} 的 known 之和应等于 overview");
            assert_eq!(missing, 2, "{name} 的 missing 之和应等于 overview");
            assert!(
                (credit - 1.25).abs() < 1e-9,
                "{name} 的积分之和应等于 overview"
            );
            for row in rows {
                if let Some(id) = row[field].as_str() {
                    assert!(
                        !id.is_empty() || name == "models" || name == "providers",
                        "{name} 的 id 不应为空"
                    );
                }
            }
        }

        // Key 详情：Key 内客户端 / 模型的积分覆盖也要守恒
        let detail = &summary["apiKeyDetail"];
        // 未带 apiKey 过滤时 detail 为 null；直接查带筛选的报表
        assert!(detail.is_null());
        let filtered = stats.usage_summary("today", None, Some("key:k1"), None, None);
        let detail = &filtered["apiKeyDetail"];
        assert_eq!(detail["requests"].as_i64(), Some(2));
        assert!((detail["credit"].as_f64().unwrap() - 1.25).abs() < 1e-9);
        assert_eq!(detail["creditKnownRequests"].as_i64(), Some(2));
        assert_eq!(detail["creditMissingRequests"].as_i64(), Some(0));
        let clients = detail["clients"].as_array().unwrap();
        assert_eq!(clients.len(), 1);
        assert_eq!(clients[0]["creditKnownRequests"].as_i64(), Some(2));
        assert_eq!(clients[0]["creditMissingRequests"].as_i64(), Some(0));
        let models = detail["models"].as_array().unwrap();
        assert_eq!(
            models
                .iter()
                .map(|row| row["requests"].as_i64().unwrap())
                .sum::<i64>(),
            2
        );
        assert_eq!(
            models
                .iter()
                .map(|row| row["creditKnownRequests"].as_i64().unwrap())
                .sum::<i64>(),
            2
        );
    }

    #[test]
    fn duplicate_terminal_does_not_double_count_daily() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        stats.record(entry(
            ts,
            "same",
            200,
            Some(2.0),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        stats.record(entry(
            ts,
            "same",
            200,
            Some(2.0),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        let summary = stats.usage_summary("today", None, None, None, None);
        assert_eq!(overview(&summary)["requests"].as_i64(), Some(1));
        assert!((overview(&summary)["credit"].as_f64().unwrap() - 2.0).abs() < 1e-9);
        assert_eq!(overview(&summary)["creditKnownRequests"].as_i64(), Some(1));
    }

    #[test]
    fn deleting_details_keeps_daily_credit_and_five_dimensions() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        stats.record(entry(
            ts,
            "a",
            200,
            Some(2.5),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        stats.record(entry(
            ts + 1,
            "b",
            500,
            None,
            "m2",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        // 直接删掉明细（模拟按筛选清理 / 保留期裁剪），日报行必须原样保留
        stats
            .db
            .as_ref()
            .unwrap()
            .with_mut(|conn| sql::delete_all_requests(conn))
            .unwrap()
            .unwrap();

        let summary = stats.usage_summary("today", None, None, None, None);
        assert_eq!(overview(&summary)["requests"].as_i64(), Some(2));
        assert!((overview(&summary)["credit"].as_f64().unwrap() - 2.5).abs() < 1e-9);
        assert_eq!(overview(&summary)["creditKnownRequests"].as_i64(), Some(1));
        assert_eq!(
            overview(&summary)["creditMissingRequests"].as_i64(),
            Some(1)
        );
        let trend = summary["dailyTrend"].as_array().unwrap();
        let day = trend.last().unwrap();
        for name in ["models", "providers", "accounts", "clients", "apiKeys"] {
            let rows = day[name].as_array().unwrap();
            assert!(!rows.is_empty(), "dailyTrend.{name} 必须有五维数据");
            assert_eq!(
                rows.iter()
                    .map(|row| row["requests"].as_i64().unwrap())
                    .sum::<i64>(),
                2,
                "dailyTrend.{name} 的请求数之和必须等于当天"
            );
            assert_eq!(
                rows.iter()
                    .map(|row| row["creditKnownRequests"].as_i64().unwrap())
                    .sum::<i64>(),
                1,
                "dailyTrend.{name} 的 known 之和必须等于当天"
            );
        }
        let heat = summary["heatmap"].as_array().unwrap();
        let today_key = day["date"].as_str().unwrap();
        assert!(heat
            .iter()
            .any(|row| { row["date"] == today_key && row["credit"].as_f64() == Some(2.5) }));
    }

    #[test]
    fn backfill_is_idempotent_and_does_not_shrink_or_touch_totals() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        let key = date_key(day_of(ts));
        // 旧日报：5 条请求，0/0 积分，版本 0
        let mut day = DailyEntry::new(key.clone());
        day.credit_stats_version = 0;
        day.requests = 5;
        day.successful = 4;
        day.tokens = 100;
        day.model_tokens = vec![ModelAccum {
            model: "m1".into(),
            requests: 5,
            tokens: 100,
            cost_usd: 0.0,
            unpriced_requests: 0,
            credit: CreditAccum::default(),
        }];
        day.provider_stats = vec![ProviderAccum {
            provider: "p1".into(),
            requests: 5,
            successful: 4,
            tokens: 100,
            cost_usd: 0.0,
            unpriced_requests: 0,
            credit: CreditAccum::default(),
        }];
        day.account_stats = vec![AccountAccum {
            account_id: "acc1".into(),
            account_name: "ACC1".into(),
            provider: String::new(),
            requests: 5,
            successful: 4,
            tokens: 100,
            cost_usd: 0.0,
            unpriced_requests: 0,
            credit: CreditAccum::default(),
        }];
        day.client_stats = vec![ClientAccum {
            client: "zcode".into(),
            label: "ZCode".into(),
            usage: UsageAccum {
                requests: 5,
                successful: 4,
                tokens: 100,
                credit: CreditAccum::default(),
                ..Default::default()
            },
            models: Vec::new(),
        }];
        day.api_key_stats = vec![ApiKeyAccum {
            identity: ApiKeyIdentity {
                id: "k1".into(),
                name: "Key k1".into(),
                source: "key".into(),
            },
            usage: UsageAccum {
                requests: 5,
                successful: 4,
                tokens: 100,
                credit: CreditAccum::default(),
                ..Default::default()
            },
            clients: vec![ClientAccum {
                client: "zcode".into(),
                label: "ZCode".into(),
                usage: UsageAccum {
                    requests: 5,
                    successful: 4,
                    tokens: 100,
                    credit: CreditAccum::default(),
                    ..Default::default()
                },
                models: Vec::new(),
            }],
            models: vec![ModelAccum {
                model: "m1".into(),
                requests: 5,
                tokens: 100,
                cost_usd: 0.0,
                unpriced_requests: 0,
                credit: CreditAccum::default(),
            }],
        }];
        stats
            .db
            .as_ref()
            .unwrap()
            .with_mut(|conn| {
                let tx = conn.transaction().unwrap();
                daily::upsert_daily(&tx, &day).unwrap();
                // 仍保留的两条明细：0.5 + 1.0
                sql::insert_request(
                    &tx,
                    &entry(ts, "a", 200, Some(0.5), "m1", "p1", "acc1", "zcode", "k1").normalize(),
                )
                .unwrap();
                sql::insert_request(
                    &tx,
                    &entry(
                        ts + 1,
                        "b",
                        200,
                        Some(1.0),
                        "m1",
                        "p1",
                        "acc1",
                        "zcode",
                        "k1",
                    )
                    .normalize(),
                )
                .unwrap();
                tx.commit().unwrap();
            })
            .unwrap();

        stats.backfill_credit_dimensions();
        let read = || {
            stats
                .db
                .as_ref()
                .unwrap()
                .with(|conn| daily::select_daily_row(conn, &key))
                .unwrap()
                .unwrap()
                .unwrap()
        };
        let first = read();
        assert_eq!(first.requests, 5, "回填不得改原 requests");
        assert_eq!(first.successful, 4, "回填不得改原成功数");
        assert_eq!(first.tokens, 100, "回填不得改原 tokens");
        assert!((first.credit.sum - 1.5).abs() < 1e-9);
        assert_eq!(first.credit.known, 2);
        assert_eq!(first.credit_stats_version, CREDIT_STATS_VERSION);
        assert_eq!(
            first.model_tokens[0].credit,
            CreditAccum { sum: 1.5, known: 2 }
        );
        // 再跑一次：版本闸门挡住，数字一个不变
        stats.backfill_credit_dimensions();
        let second = read();
        assert_eq!(second.credit, first.credit);
        // 删掉一条明细后再跑：仍然不缩水
        stats
            .db
            .as_ref()
            .unwrap()
            .with_mut(|conn| {
                conn.execute("DELETE FROM requests WHERE id = 'a'", [])
                    .unwrap();
            })
            .unwrap();
        stats.backfill_credit_dimensions();
        let third = read();
        assert_eq!(third.credit, first.credit);
    }

    #[test]
    fn cross_local_day_uses_request_ts() {
        let (stats, _guard) = stats();
        let today = today();
        let yesterday_end = local_midnight_ms(today) - 1;
        stats.record(entry(
            yesterday_end,
            "y",
            200,
            Some(3.0),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        let yesterday = stats.usage_summary("yesterday", None, None, None, None);
        assert_eq!(overview(&yesterday)["requests"].as_i64(), Some(1));
        assert!((overview(&yesterday)["credit"].as_f64().unwrap() - 3.0).abs() < 1e-9);
        let today_summary = stats.usage_summary("today", None, None, None, None);
        assert_eq!(overview(&today_summary)["requests"].as_i64(), Some(0));
        assert!(overview(&today_summary)["credit"].is_null());
        assert_eq!(
            overview(&today_summary)["creditKnownRequests"].as_i64(),
            Some(0)
        );
    }

    #[test]
    fn cache_trend_24h_carries_credit_coverage() {
        let (stats, _guard) = stats();
        // 比 `now` 早 5 秒：避免边界过滤造成偶发失败。
        let ts = now_ms() - 5_000;
        stats.record(entry(
            ts,
            "a",
            200,
            Some(0.25),
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        stats.record(entry(
            ts + 1,
            "b",
            500,
            None,
            "m1",
            "p1",
            "acc1",
            "zcode",
            "k1",
        ));
        let summary = stats.usage_summary("today", None, None, None, None);
        let trend = summary["cacheTrend24h"].as_array().unwrap();
        let (known, missing, credit): (i64, i64, f64) = trend
            .iter()
            .map(|row| {
                (
                    row["creditKnownRequests"].as_i64().unwrap(),
                    row["creditMissingRequests"].as_i64().unwrap(),
                    row["credit"].as_f64().unwrap_or(0.0),
                )
            })
            .fold((0, 0, 0.0), |(k, m, c), (rk, rm, rc)| {
                (k + rk, m + rm, c + rc)
            });
        assert_eq!(known, 1);
        assert_eq!(missing, 1);
        assert!((credit - 0.25).abs() < 1e-9);
        for row in trend {
            let models = row["models"].as_array().unwrap();
            assert_eq!(
                models
                    .iter()
                    .map(|model| model["creditKnownRequests"].as_i64().unwrap())
                    .sum::<i64>(),
                row["creditKnownRequests"].as_i64().unwrap(),
                "cacheTrend24h 的模型 known 之和必须等于该小时"
            );
        }
    }

    #[test]
    fn credit_accum_sanitizes_nan_negative_and_overflow() {
        let mut acc = CreditAccum::sanitized(f64::NAN, -5);
        assert_eq!(acc, CreditAccum { sum: 0.0, known: 0 });
        acc.merge(&CreditAccum { sum: -10.0, known: -3 });
        assert_eq!(acc, CreditAccum { sum: 0.0, known: 0 });
        acc.merge(&CreditAccum { sum: f64::INFINITY, known: 2 });
        assert_eq!(acc.sum, 0.0);
        assert_eq!(acc.known, 2);
        acc.merge(&CreditAccum { sum: 3.5, known: i64::MAX });
        assert!((acc.sum - 3.5).abs() < 1e-9);
        assert_eq!(acc.known, i64::MAX);
        let res = acc.residual(&CreditAccum { sum: 1.0, known: 10 });
        assert!((res.sum - 2.5).abs() < 1e-9);
        assert_eq!(res.known, i64::MAX - 10);
    }

    #[test]
    fn heatmap_weeks_and_months_emit_credit_and_coverage() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        stats.record(entry(ts, "hw1", 200, Some(4.5), "m1", "p1", "acc1", "zcode", "k1"));
        stats.record(entry(ts + 1, "hw2", 200, None, "m1", "p1", "acc1", "zcode", "k1"));
        let summary = stats.usage_summary("all", None, None, None, None);

        for field in ["heatmapWeeks", "heatmapMonths"] {
            let rows = summary[field].as_array().unwrap();
            assert!(!rows.is_empty(), "{field} 不应为空");
            let total_known: i64 = rows
                .iter()
                .map(|r| r["creditKnownRequests"].as_i64().unwrap())
                .sum();
            let total_missing: i64 = rows
                .iter()
                .map(|r| r["creditMissingRequests"].as_i64().unwrap())
                .sum();
            let total_credit: f64 = rows.iter().filter_map(|r| r["credit"].as_f64()).sum();
            assert_eq!(total_known, 1, "{field} known 应守恒");
            assert_eq!(total_missing, 1, "{field} missing 应守恒");
            assert!((total_credit - 4.5).abs() < 1e-9, "{field} credit 应守恒");
        }
    }

    #[test]
    fn rebuild_day_preserves_per_dimension_credits_when_details_partial() {
        let (stats, _guard) = stats();
        let ts = now_ms();
        let day_date = day_of(ts);
        let key = date_key(day_date);
        stats.record(entry(ts, "r1", 200, Some(2.0), "m1", "p1", "acc1", "zcode", "k1"));
        stats.record(entry(ts + 1, "r2", 200, Some(3.0), "m1", "p1", "acc1", "zcode", "k1"));

        // 删掉一条明细后再 rebuild_day：日总计和各维度 credit 均应保留更完整的历史读数 (5.0 / known=2)
        stats
            .db
            .as_ref()
            .unwrap()
            .with_mut(|conn| {
                conn.execute("DELETE FROM requests WHERE id = 'r1'", []).unwrap();
                crate::server::request_stats::aggregate::rebuild_day(conn, day_date).unwrap();
            })
            .unwrap();

        let row = stats
            .db
            .as_ref()
            .unwrap()
            .with(|conn| daily::select_daily_row(conn, &key))
            .unwrap()
            .unwrap()
            .unwrap();
        assert!((row.credit.sum - 5.0).abs() < 1e-9);
        assert_eq!(row.credit.known, 2);
        assert!((row.model_tokens[0].credit.sum - 5.0).abs() < 1e-9);
        assert_eq!(row.model_tokens[0].credit.known, 2);
        assert!((row.provider_stats[0].credit.sum - 5.0).abs() < 1e-9);
        assert!((row.account_stats[0].credit.sum - 5.0).abs() < 1e-9);
        assert!((row.client_stats[0].usage.credit.sum - 5.0).abs() < 1e-9);
        assert!((row.api_key_stats[0].usage.credit.sum - 5.0).abs() < 1e-9);
        assert!((row.api_key_stats[0].models[0].credit.sum - 5.0).abs() < 1e-9);
    }
}
