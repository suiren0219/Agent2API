# key-concurrency-monitor — Agent2API 每-key 并发只读监控

单文件脚本 `key_conc.py`（纯 Python 标准库，无第三方依赖）。只读 SQLite + tail nginx 日志 + ss，
**不写库、不改网关/nginx 行为、不读取请求正文**，用于实时查看「每个 API key 的并发数」。

![面板预览](preview.png)

## 用法

```bash
SCRIPT=/root/scripts/key-concurrency-monitor/key_conc.py

python3 $SCRIPT                 # 单次快照
python3 $SCRIPT --watch         # 面板模式，每 3s 刷新（q 退出，Ctrl-C 亦可）
python3 $SCRIPT --watch 5       # 每 5s 刷新
python3 $SCRIPT --window 3600 --recent 120   # 用 1h 窗口看峰值/异常
python3 $SCRIPT --no-nginx      # 不读 nginx 日志（纯 DB 模式）
python3 $SCRIPT --no-color      # 强制去色（管道输出时也会自动去色）
python3 $SCRIPT --db /path/agent2api.db      # 指定库路径（默认 /root/agent2api/data/agent2api.db）
```

参数：`--window`(默认 300s 峰值/异常窗口) `--recent`(默认 60s 完成速率/趋势窗口)
`--stale`(默认 600s，status=0 行超过该年龄算疑似残留) `--watch [秒]` `--no-nginx` `--no-color` `--db`。

常驻建议放 tmux：`tmux new -s kc 'python3 /root/scripts/key-concurrency-monitor/key_conc.py --watch 3'`

## 面板 UI

```
╭─ ● Agent2API Key 并发监控 ────────────────────────────── 2026-12-19 00:27:07 · 单次 · 窗口 300s ─╮
│ 在途 1 │ 完成/60s 2 │ 峰值/300s 3 │ Little 0.4 │ 499断联/300s 0 │ 5xx 0 │ TCP 443:0 3065:0       │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ KEY   在途  残留  完成/60s  均耗时  Little  峰值  趋势60s                              异常/300s │
│ 1        1     0         2   10.7s     0.4     2  ·▅▅▅▅▅▅▅·············▅▅▅▅▅▅▅▅·····▅  -         │
│ 网       0     0         0       -     0.0     1  ···································  404×4     │
│ 合计     1     0         2       -     0.4     3  ·▅▅▅▅▅▅▅·············▅▅▅▅▅▅▅▅·····▅  404×4     │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ 在途=status=0新鲜行 · 残留=疑似断联 · 峰值=区间重叠法 · Little=速率×均耗时 · 趋势=逐秒并发       │
│ 只读: SQLite mode=ro · nginx tail · ss · 仅聚合计数 / 不读正文 / 不写库 / 不改网关               │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
```

- 顶部：标题栏 + 时间/刷新模式 + KPI 条（在途 · 完成 · 峰值 · Little · 499断联 · 5xx · TCP）
- 主表：每 key 一行，按在途/完成排序，最多显示前 14 个 key（其余折叠提示）
- **趋势 sparkline**：由区间重叠法逐秒重建的最近 `--recent` 秒并发（`·`=0，`▁…█` 按该 key 最大并发归一化，单并发约半高）
- 颜色：青=key/峰值 · 绿=在途 · 红=残留/5xx · 黄=异常/499 · 灰=次要说明
- `--watch` 才进入面板模式：备用屏（不污染滚动记录）、隐藏光标、`\x1b[H` 原位重绘不闪屏、`q` 或 Ctrl-C 退出
- 宽度自适应：最小 76 列，窄终端自动隐藏 sparkline；管道/非 TTY 输出自动去色，`--no-color` 可强制关闭

## 指标口径（准确 vs 近似）

| 列 | 口径 | 可信度 |
|---|---|---|
| **在途** | `status=0` 且 `ts` 距今 < `--stale`(600s) 的行数 = 已开始、尚未完成统计的请求 | 主指标，软件层面准确；见下方边界说明 |
| **残留** | `status=0` 但年龄 > `--stale` 的行数（疑似断联/异常残留） | 断联/异常观察信号；网关清理器 1h 兜底 |
| **完成/60s** | 近 `--recent` 秒 `status<>0` 的已完成行数 | 准确（来自网关统计） |
| **均耗时** | 近 `--recent` 秒完成请求的 `duration_ms` 均值（含 404 瞬时拒绝） | 准确 |
| **Little** | `完成速率 × 均耗时`（Little 定律稳态估计） | 近似，与「在途」互相印证 |
| **峰值/300s** | **区间重叠算法**：已完成请求按 `[ts, ts+duration_ms]`、在途请求按 `[ts, now]` 扫重叠，取峰值 | 准确（只统计窗口内 *开始* 的请求，跨窗长流可能少计） |
| **异常/300s** | 窗口内非 2xx 状态码计数（top2） | 准确 |
| **nginx 完成/499/5xx** | `tail -n 1500` 两个 access_log，过滤 `/v1` 路径 | 独立第二信号（DB 故障时仍可用）；499=客户端主动断开 |
| **TCP** | `ss established`：客户端 443 + 网关 3065 连接数 | 仅活跃度参考：HTTP/2 多路复用下连接数≠并发；`client_ip` 现全为 `172.20.0.1`（nginx→容器网桥）无法按 key 归属 |

### 为什么这样设计（对应已知的坑）

- **不把 `status=0` 直接当可靠在途**：曾经 15~18 行 duration=0 实际只有 1 连接，是故障期统计事务回滚留下的残留（假 408）。
  现在统计已修复、24h 内残留=0，但「断联/异常残留」仍会短期出现 → 按年龄分成「在途 / 残留」两列，不混算。
- **nginx 访问日志只在请求结束时写**：不拿它当在途，只做完成速率和 499 断联信号。
- **HTTP/2**：`ss` 连接数 ≠ 请求并发数，仅放页脚做参考，不冒充并发。
- **`debug_traffic` 表**：仅 `debugMode=true` 才写，当前 false，不用。
- **SQLite 读法**：用 `file:...?mode=ro` URI 只读直连（WAL 安全，不拷贝三件套、无 malformed 风险），每轮连接即关。
- **面板 API 方案未选**：8792 需登录 Cookie、接口是前端内部接口未文档化、SSE 断线重连复杂；DB+nginx 已覆盖且更稳。
- **nginx 日志改动非必须**：A 思路（`$request_time`）是可选增强，不提供也能工作（见下）。

### 开销（实测）

单次运行：**0.12s 墙钟 / 0.06s CPU / 15.8MB RSS**。
2 条 SQL 全走索引（`idx_requests_ts` 覆盖索引 + `idx_requests_status` 部分索引，EXPLAIN 已确认），
`tail -n 1500` ×2 日志 + 一次 `ss`。`--watch 3` 即每 3s 重跑一轮，可忽略。
窗口行数上限 `LIMIT 20000`，触发时页脚会警告截断。

## 断联观察（2026-12-18 实测画像）

- DB 24h：`200×1587 / 404×73 / 400×8 / 429×2 / 408×1`；断联类错误仅 2 条（`408 客户端在响应完成前断开连接`×1、`200 但响应流未完整下发`×1）
- nginx wbapi 499（客户端主动断开）：**稳定 3~7 条/天**，近 15 天连续；其中 80% 打 `/v1/responses`，少量 `/v1/chat/completions`（老客户端中断）
- 近 15 天 5xx：仅 12/4~12/6 的 502 与今天 traeapi 1 条 504
- 结论：**断联以客户端主动中断（499）为主，网关侧无异常**。
  工具里看三个信号：页脚 `499断联`、每 key `异常` 列、`残留` 列；若 `残留` 持续增长才说明网关侧有挂死。

## 可选增强：nginx 日志加 `$request_time`（不改也能用）

当前日志是 combined，只有完成时刻和状态码。若想让 nginx 日志成为第二真相源（独立于 DB 给出
每条请求的精确耗时，配合 499 能看出断联发生在第几秒），可做下面的最小改动。**脚本现在就能解析
追加字段后的日志（解析 combined 前缀），无需同步改脚本。**

### 改动点

1) `/www/server/nginx/conf/nginx.conf` 的 http 块（a2a_aba_json 的 log_format 附近）加一段**新**格式
   （不动现有格式；**不要记 `$http_authorization`**，防 Key 泄漏）：

```nginx
log_format api_ext '$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" rt=$request_time ms=$msec us=$upstream_status uht=$upstream_header_time';
```

2) 两个 vhost 的 `access_log` 指定该格式（wbapi.conf 有三个位置，因为 location 级 access_log 覆盖 server 级）：
   - `/www/server/panel/vhost/nginx/wbapi.conf` 第 29、50、73 行：`access_log /www/wwwlogs/wbapi.log;` → `access_log /www/wwwlogs/wbapi.log api_ext;`
   - `/www/server/panel/vhost/nginx/traeapi.conf` 第 16 行：`access_log /www/wwwlogs/traeapi.log;` → `access_log /www/wwwlogs/traeapi.log api_ext;`
   - 其余 `access_log off;` / `a2a-aba-capture` 行不要动

### 验证

```bash
nginx -t                                              # 必须 syntax ok
nginx -s reload                                       # 平滑重载，无中断
curl -sk -m 5 https://127.0.0.1/v1/models -o /dev/null; \
tail -n 2 /www/wwwlogs/wbapi.log                      # 应看到行尾多了 rt=0.0xx ms=... us=...
python3 /root/scripts/key-concurrency-monitor/key_conc.py   # 脚本输出仍正常
```

### 回滚

把上述 4 处 `access_log ... api_ext;` 改回 `access_log ...;`，`nginx -t && nginx -s reload` 即可。
`log_format api_ext` 留着无害，也可一并删。日志文件与路径不变，无数据丢失。

> 备注：`client_ip` 目前全是 `172.20.0.1`（网关没配 `AGENT2API_TRUSTED_PROXIES`）。如果想按真实 IP 归属，
> 需在 compose 给 agent2api 加 `AGENT2API_TRUSTED_PROXIES=172.20.0.1` 并重启容器——这会改网关配置，
> 本次未做、也不建议在排查期顺手改。
