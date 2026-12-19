#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
key_conc.py — Agent2API 网关「每个 API key 的实时并发」只读监控 (终端面板)

三个只读信号源, 不写库、不改网关/nginx 行为、不读取请求正文:
  1. SQLite requests 表 (URI mode=ro + PRAGMA query_only=ON + 单读事务快照):
     - 在途并发   = status=0 且 is_test=0 且开始时间距今 <= --stale 秒的行
     - 疑似残留   = status=0 且 is_test=0 但更老的行 (网关清理器 1h 兜底)
     - 峰值并发   = 区间重叠扫描线: 已完成 [ts, ts+duration_ms]、在途 [ts, now]
     - 趋势曲线   = 最近 recent 秒各时间桶真实最大并发重叠 → sparkline
     - Little估计 = 完成速率(按完成时刻落入 recent 窗口) × 平均耗时
  2. nginx access 日志 (tail): 独立第二信号 (DB 异常时仍独立工作) + 499/5xx 统计
  3. ss TCP 连接: 客户端侧(默认 443)与网关监听侧(默认 3065)已建立连接数

用法:
  python3 key_conc.py                 # 单次快照
  python3 key_conc.py --watch         # 面板模式, 每 3s 刷新 (q 退出, Ctrl-C 亦可)
  python3 key_conc.py --watch 5       # 每 5s 刷新
  python3 key_conc.py --window 600 --recent 120
  python3 key_conc.py --no-color      # 强制去色 (管道输出时也会自动去色)
"""

import argparse
import math
import os
import re
import select
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

try:
    import termios
    import tty
except ImportError:  # 非 POSIX 环境
    termios = None
    tty = None

DB_DEFAULT = "/root/agent2api/data/agent2api.db"
NGINX_LOGS = ["/www/wwwlogs/wbapi.log", "/www/wwwlogs/traeapi.log"]
LIMIT_COMPLETED = 20000   # 窗口查询行数上限, 防止异常大窗口拖垮机器
LIMIT_RUNNING = 5000
MAX_KEY_COL_WIDTH = 24
NGINX_RE = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\S+)')
_ANSI_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]")
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
SPARK_CHARS = "▁▂▃▄▅▆▇█"


# ---------- 显示宽度与终端安全过滤 ----------

def _vis(s: str) -> str:
    return _ANSI_RE.sub("", s)


def sanitize_label(s) -> str:
    """移除任意 ANSI/OSC 转义与控制字符, 防止数据库内容注入终端序列或破坏边框。"""
    if not s:
        return "(未知)"
    cleaned = _CTRL_RE.sub("", _ANSI_RE.sub("", str(s))).strip()
    return cleaned or "(未知)"


def _char_width(ch: str) -> int:
    if unicodedata.combining(ch) or unicodedata.category(ch) in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def dw(s: str) -> int:
    return sum(_char_width(ch) for ch in _vis(s))


def pad(s: str, width: int, align: str = "l") -> str:
    gap = max(0, width - dw(s))
    return (" " * gap + s) if align == "r" else (s + " " * gap)


def clip(s: str, width: int) -> str:
    plain = _vis(s)
    if width <= 0:
        return ""
    if dw(plain) <= width:
        return plain
    if width == 1:
        return "…"
    out, w = [], 0
    for ch in plain:
        cw = _char_width(ch)
        if w + cw > width - 1:
            break
        out.append(ch)
        w += cw
    return "".join(out) + "…"


def fmt_dur(ms) -> str:
    if ms is None:
        return "-"
    s = ms / 1000.0
    if s >= 100:
        return f"{s:.0f}s"
    if s >= 10:
        return f"{s:.1f}s"
    return f"{s:.2f}s"


def _sqlite_ro_uri(db_path: str) -> str:
    """对路径进行严格 file:// URI 编码后再拼 ?mode=ro, 防止 ?/# 注入绕过只读模式。"""
    resolved = Path(db_path).expanduser().resolve(strict=False)
    return f"{resolved.as_uri()}?mode=ro"


# ---------- 数据采集 ----------

def collect_db(args, now_ms=None):
    if now_ms is None:
        now_ms = int(time.time() * 1000)
    ws = now_ms - int(args.window * 1000)
    rs = now_ms - int(args.recent * 1000)
    # 向前多回看一个 stale 窗口, 避免在窗口前启动但持续到窗口内完成的长推理请求被漏统
    lookback_ws = ws - int(args.stale * 1000)

    con = sqlite3.connect(_sqlite_ro_uri(args.db), uri=True, timeout=2.0, isolation_level=None)
    try:
        cur = con.cursor()
        cur.execute("PRAGMA query_only = ON")
        cur.execute("BEGIN")
        try:
            completed = cur.execute(
                "SELECT ts, duration_ms, status, api_key_name FROM requests "
                "WHERE ts >= ? AND status <> 0 AND is_test = 0 "
                "ORDER BY ts DESC LIMIT ?",
                (lookback_ws, LIMIT_COMPLETED),
            ).fetchall()
            running = cur.execute(
                "SELECT ts, api_key_name FROM requests "
                "WHERE status = 0 AND is_test = 0 "
                "ORDER BY ts DESC LIMIT ?",
                (LIMIT_RUNNING,),
            ).fetchall()
        finally:
            cur.execute("ROLLBACK")
    finally:
        con.close()

    keys = defaultdict(lambda: {
        "done_w": 0, "done_r": 0, "dur_sum": 0, "dur_n": 0,
        "inflight": 0, "stale": 0, "oldest_stale_ms": 0,
        "intervals": [], "err": Counter(),
    })
    truncated = len(completed) >= LIMIT_COMPLETED or len(running) >= LIMIT_RUNNING
    all_intervals = []

    for ts, dur, status, name in completed:
        d = dur if dur and dur > 0 else 0
        start = min(ts, now_ms)
        end = min(start + d, now_ms)
        if end < ws:
            continue
        k = keys[sanitize_label(name)]
        k["done_w"] += 1
        # 按完成时刻统计 recent 窗口速率与均耗时, 不漏掉耗时超过 --recent 的长推理/流式请求
        if end >= rs:
            k["done_r"] += 1
            k["dur_sum"] += d
            k["dur_n"] += 1
        if not (200 <= status < 300):
            k["err"][status] += 1
        k["intervals"].append((start, max(end, start + 1)))

    stale_ms = int(args.stale * 1000)
    for ts, name in running:
        k = keys[sanitize_label(name)]
        age_ms = max(0, now_ms - ts)
        if age_ms <= stale_ms:
            k["inflight"] += 1
            start = min(ts, now_ms)
            k["intervals"].append((start, max(now_ms, start + 1)))
        else:
            k["stale"] += 1
            k["oldest_stale_ms"] = max(k["oldest_stale_ms"], age_ms)

    for k in keys.values():
        all_intervals.extend(k["intervals"])

    return {
        "now_ms": now_ms, "ws_ms": ws, "keys": dict(keys),
        "truncated": truncated, "global_intervals": all_intervals,
        "error": None,
    }


def _is_v1_path(req_path: str) -> bool:
    base = req_path.split("?", 1)[0]
    return base == "/v1" or base.startswith("/v1/")


def collect_nginx(logs, recent_s, window_s, now=None):
    """独立第二信号: /v1 路径的完成速率 + 499 断联 + 5xx。日志缺失或无权限时降级并上报提示。"""
    if now is None:
        now = time.time()
    done_r = 0
    e499 = 0
    e5xx = 0
    seen = 0
    notes = []
    for path in logs:
        base = os.path.basename(path)
        if not os.path.exists(path):
            notes.append(f"{base}:缺失")
            continue
        try:
            r = subprocess.run(
                ["tail", "-n", "1500", "--", path],
                capture_output=True, text=True, errors="replace", timeout=5,
            )
            if r.returncode != 0:
                notes.append(f"{base}:读取失败(rc={r.returncode})")
                continue
        except Exception:
            notes.append(f"{base}:读取失败")
            continue
        for line in r.stdout.splitlines():
            m = NGINX_RE.match(line)
            if not m:
                continue
            req_path, status = m.group(4), int(m.group(5))
            if not _is_v1_path(req_path):
                continue
            if 300 <= status < 400:
                continue  # 跳过重定向噪音
            try:
                t = datetime.strptime(m.group(2), "%d/%b/%Y:%H:%M:%S %z").timestamp()
            except ValueError:
                continue
            seen += 1
            age = now - t
            if 0 <= age <= recent_s:
                done_r += 1
            if status == 499 and 0 <= age <= window_s:
                e499 += 1
            if 500 <= status < 600 and 0 <= age <= window_s:
                e5xx += 1
    return {
        "enabled": True, "done_r": done_r, "e499": e499, "e5xx": e5xx,
        "seen": seen, "notes": notes,
    }


def parse_ss_established(stdout: str, client_port: str = "443", gw_port: str = "3065"):
    """解析 `ss -Htn state established` 输出（4 列: Recv-Q Send-Q Local Peer，兼容 5 列带 State）。"""
    c_client = 0
    c_gw = 0
    for line in stdout.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        local, peer = parts[-2], parts[-1]
        try:
            _lip, lport = local.rsplit(":", 1)
            _pip, _pport = peer.rsplit(":", 1)
        except ValueError:
            continue
        if lport == client_port:
            c_client += 1
        # 仅统计本地监听侧 lport == gw_port, 避免 loopback/docker-proxy 双端重复计数
        if lport == gw_port:
            c_gw += 1
    return {"c443": c_client, "gw": c_gw, "client_port": client_port, "gw_port": gw_port}


def collect_tcp(client_port: str = "443", gw_port: str = "3065"):
    """TCP 连接总量: 客户端侧(默认 443) + 网关监听侧(默认 3065)。"""
    try:
        r = subprocess.run(
            ["ss", "-Htn", "state", "established"],
            capture_output=True, text=True, errors="replace", timeout=5,
        )
        if r.returncode != 0:
            return None
    except Exception:
        return None
    return parse_ss_established(r.stdout, client_port=client_port, gw_port=gw_port)


# ---------- 派生指标: 区间重叠峰值 + 真实分桶并发 sparkline ----------

def peak_conc(intervals, ws_ms, now_ms):
    """窗口内重叠峰值: 已完成 [ts, ts+dur]、在途 [ts, now] 扫描线 (-1 优先于 +1 处理首尾相接)。"""
    events = []
    for s, e in intervals:
        s2, e2 = max(s, ws_ms), min(e, now_ms)
        if e2 <= s2:
            continue
        events.append((s2, 1))
        events.append((e2, -1))
    events.sort(key=lambda x: (x[0], x[1]))
    cur = best = 0
    for _t, d in events:
        cur += d
        if cur > best:
            best = cur
    return best


def sparkline_values(intervals, now_ms, width, span_s):
    """计算每个时间桶内的真实最大同时重叠并发数（串行不重叠请求不会叠加）。"""
    if width <= 0:
        return []
    span_ms = max(1, int(span_s * 1000))
    t0 = now_ms - span_ms
    events = []
    for s, e in intervals:
        s2, e2 = max(s, t0), min(e, now_ms)
        if e2 <= s2:
            continue
        events.append((s2, 1))
        events.append((e2, -1))
    if not events:
        return [0] * width
    events.sort(key=lambda x: (x[0], x[1]))

    vals = [0] * width
    cur = 0
    idx = 0
    n = len(events)
    for b in range(width):
        b_start = t0 + (b * span_ms) // width
        b_end = t0 + ((b + 1) * span_ms) // width
        # 处理所有在 b_start 及之前发生的事件 (得到桶起始时刻的并发值)
        while idx < n and events[idx][0] <= b_start:
            cur += events[idx][1]
            idx += 1
        bucket_max = cur
        # 扫过桶内 (b_start, b_end) 的每一次状态变化
        while idx < n and events[idx][0] < b_end:
            t = events[idx][0]
            while idx < n and events[idx][0] == t:
                cur += events[idx][1]
                idx += 1
            if cur > bucket_max:
                bucket_max = cur
        vals[b] = bucket_max
    return vals


def sparkline(intervals, now_ms, width, span_s):
    """由真实分桶并发最大值渲染 width 列 sparkline。"""
    vals = sparkline_values(intervals, now_ms, width, span_s)
    if not vals:
        return ""
    mx = max(vals)
    if mx <= 0:
        return "·" * width
    denom = max(mx, 2)
    out = []
    for v in vals:
        if v <= 0:
            out.append("·")
        else:
            out.append(SPARK_CHARS[min(7, int(v / denom * 7 + 0.999))])
    return "".join(out)


# ---------- 渲染 (终端面板) ----------

def render(snap, ng, tcp, args, use_color=True):
    now_ms, ws_ms = snap["now_ms"], snap["ws_ms"]
    keys = snap["keys"]

    size = shutil.get_terminal_size(fallback=(100, 30))
    total_w = max(76, min(size.columns, 118))
    inner_w = total_w - 4

    def S(code, s):
        if not use_color or not code or code == "0":
            return s
        return f"\x1b[{code}m{s}\x1b[0m"

    def frame(content=""):
        return "│ " + pad(content, inner_w) + " │"

    def sep():
        return "├" + "─" * (total_w - 2) + "┤"

    # ---- 汇总 ----
    per = []
    tot_inflight = tot_stale = tot_done_r = 0
    tot_est = 0.0
    tot_err = Counter()
    oldest_stale = 0
    for name, k in keys.items():
        dur_avg = (k["dur_sum"] / k["dur_n"]) if k["dur_n"] else None
        est = (k["done_r"] / args.recent) * (k["dur_sum"] / k["dur_n"] / 1000.0) if k["dur_n"] else 0.0
        per.append((name, k, dur_avg, est))
        tot_inflight += k["inflight"]
        tot_stale += k["stale"]
        tot_done_r += k["done_r"]
        tot_est += est
        tot_err.update(k["err"])
        oldest_stale = max(oldest_stale, k["oldest_stale_ms"])
    per.sort(key=lambda x: (-x[1]["inflight"], -x[1]["done_w"]))

    global_peak = peak_conc(snap["global_intervals"], ws_ms, now_ms)

    def err_txt(counter):
        items = counter.most_common(2)
        if not items:
            return "-", "2"
        txt = ",".join(f"{c}×{n}" for c, n in items)
        code = "1;31" if any(500 <= c < 600 for c, _ in items) else "33"
        return txt, code

    # ---- 行定义 ----
    headers = ["KEY", "在途", "残留", f"完成/{int(args.recent)}s", "均耗时", "Little",
               "峰值", f"趋势{int(args.recent)}s", f"异常/{int(args.window)}s"]
    aligns = ["l", "r", "r", "r", "r", "r", "r", "l", "l"]
    SPARK_I = 7

    MAX_KEYS = 14
    shown = per[:MAX_KEYS]
    hidden_n = len(per) - len(shown)

    data_rows = []
    for name, k, dur_avg, est in shown:
        et, ec = err_txt(k["err"])
        display_name = clip(sanitize_label(name), MAX_KEY_COL_WIDTH)
        cells = [
            (display_name, "1;36" if k["inflight"] else "1"),
            (str(k["inflight"]), "1;32" if k["inflight"] else "2"),
            (str(k["stale"]), "1;31" if k["stale"] else "2"),
            (str(k["done_r"]), "1"),
            (fmt_dur(dur_avg), "0" if dur_avg is not None else "2"),
            (f"{est:.1f}", "0"),
            (str(peak_conc(k["intervals"], ws_ms, now_ms)), "1;36"),
            ("", None),
            (et, ec),
        ]
        data_rows.append([cells, k["intervals"]])

    tet, tec = err_txt(tot_err)
    total_cells = [
        ("合计", "1"),
        (str(tot_inflight), "1;32" if tot_inflight else "2"),
        (str(tot_stale), "1;31" if tot_stale else "2"),
        (str(tot_done_r), "1"),
        ("-", "2"),
        (f"{tot_est:.1f}", "0"),
        (str(global_peak), "1;36"),
        ("", None),
        (tet, tec),
    ]

    # ---- 列宽: 先算除 spark 外的列, 剩余宽度给 spark ----
    ncol = len(headers)
    widths = [0] * ncol
    for i in range(ncol):
        if i == SPARK_I:
            continue
        w = dw(headers[i])
        for cells, _iv in data_rows:
            w = max(w, dw(cells[i][0]))
        w = max(w, dw(total_cells[i][0]))
        widths[i] = w

    fixed = sum(widths[i] for i in range(ncol) if i != SPARK_I) + 2 * (ncol - 1)
    spark_w = inner_w - fixed
    show_spark = spark_w >= 8

    if show_spark:
        widths[SPARK_I] = spark_w
        for cells, iv in data_rows:
            cells[SPARK_I] = (sparkline(iv, now_ms, spark_w, args.recent), "36")
        total_cells[SPARK_I] = (sparkline(snap["global_intervals"], now_ms, spark_w, args.recent), "36")
    else:
        headers.pop(SPARK_I)
        aligns.pop(SPARK_I)
        widths.pop(SPARK_I)
        for cells, _iv in data_rows:
            cells.pop(SPARK_I)
        total_cells.pop(SPARK_I)

    out = []

    # ---- 顶部标题框线 ----
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    mode_txt = f"刷新 {args.watch:g}s · q退出" if args.watch else "单次"
    left = "● Agent2API Key 并发监控"
    right = f"{ts} · {mode_txt} · 窗口 {int(args.window)}s"
    pre, suf = f"╭─ {left} ", f" {right} ─╮"
    fill = total_w - dw(pre) - dw(suf)
    if fill >= 0:
        out.append(pre + "─" * fill + suf)
    else:
        out.append("╭─ " + pad(clip(left, total_w - 6), total_w - 6) + " ─╮")

    # ---- KPI 条 ----
    kp = [
        S("2", "在途") + " " + S("1;32" if tot_inflight else "2", str(tot_inflight)),
        S("2", f"完成/{int(args.recent)}s") + " " + S("1", str(tot_done_r)),
        S("2", f"峰值/{int(args.window)}s") + " " + S("1;36", str(global_peak)),
        S("2", "Little") + " " + S("1", f"{tot_est:.1f}"),
    ]
    if ng["enabled"]:
        kp.append(S("2", f"ng/{int(args.recent)}s") + " " + S("1", str(ng["done_r"])))
        kp.append(S("2", f"499/{int(args.window)}s") + " " +
                  S("1;33" if ng["e499"] else "2", str(ng["e499"])))
        kp.append(S("2", "5xx") + " " + S("1;31" if ng["e5xx"] else "2", str(ng["e5xx"])))
    else:
        kp.append(S("2", "nginx off"))
    if tcp:
        cp = tcp.get("client_port", "443")
        gp = tcp.get("gw_port", "3065")
        kp.append(S("2", "TCP") + " " + S("2", f"{cp}:{tcp['c443']} {gp}:{tcp['gw']}"))
    while len(kp) > 1 and dw(" │ ".join(kp)) > inner_w:
        kp.pop()
    out.append(frame(" │ ".join(kp)))
    out.append(sep())

    # ---- 表头 ----
    hparts = [pad(S("2", h), widths[i], aligns[i]) for i, h in enumerate(headers)]
    out.append(frame("  ".join(hparts).rstrip()))

    # ---- 数据行 ----
    def fmt_row(cells):
        parts = []
        for i, (txt, code) in enumerate(cells):
            s = S(code, txt) if code else txt
            parts.append(pad(s, widths[i], aligns[i]))
        return frame("  ".join(parts).rstrip())

    if snap.get("error"):
        out.append(frame(S("1;31", clip(f"DB 采集异常（已降级展示 nginx/TCP）: {snap['error']}", inner_w))))
    elif data_rows:
        for cells, _iv in data_rows:
            out.append(fmt_row(cells))
    else:
        out.append(frame(S("2", "(窗口内无活动)")))
    if hidden_n > 0:
        out.append(frame(S("2", f"… 另有 {hidden_n} 个 key 未显示（按在途/完成排序取前 {MAX_KEYS}）")))
    out.append(fmt_row(total_cells))
    out.append(sep())

    # ---- 提示 + 图例 ----
    if oldest_stale:
        m = oldest_stale / 60000.0
        out.append(frame(S("33", clip(
            f"⚠ 疑似残留最老 {m:.0f}min (超 --stale {int(args.stale)}s 阈值, 网关清理器 1h 兜底)", inner_w))))
    if snap["truncated"]:
        out.append(frame(S("1;31", clip(
            f"警告: 窗口行数达到上限 ({LIMIT_COMPLETED}/{LIMIT_RUNNING}), 统计已截断, 请调小 --window", inner_w))))
    if ng["enabled"] and ng.get("notes"):
        out.append(frame(S("33", clip("nginx: " + " ".join(ng["notes"]), inner_w))))

    legend1 = ("在途=status=0新鲜行 · 残留=疑似断联 · 峰值=区间重叠法 · "
               "Little=完成速率×均耗时 · 趋势=分桶最大并发")
    legend2 = "只读: SQLite mode=ro(query_only) · nginx tail · ss · 仅聚合计数 / 不读正文 / 不写库"
    out.append(frame(S("2", clip(legend1, inner_w))))
    out.append(frame(S("2", clip(legend2, inner_w))))
    out.append("╰" + "─" * (total_w - 2) + "╯")
    return "\n".join(out) + "\n"


def _validate_args(ap: argparse.ArgumentParser, args):
    for name, val, allow_zero in (
        ("--window", args.window, False),
        ("--recent", args.recent, False),
        ("--stale", args.stale, True),
    ):
        if not math.isfinite(val) or (val < 0 if allow_zero else val <= 0):
            ap.error(f"{name} 必须为有限{'非负' if allow_zero else '正'}数")
    if args.watch is not None and (not math.isfinite(args.watch) or args.watch <= 0):
        ap.error("--watch 必须为有限正数")
    if args.recent > args.window:
        args.recent = args.window


# ---------- 主流程 ----------

def main():
    ap = argparse.ArgumentParser(description="Agent2API 每-key 并发只读监控 (终端面板)")
    ap.add_argument("--db", default=DB_DEFAULT, help="agent2api.db 路径 (只读打开)")
    ap.add_argument("--window", type=float, default=300, help="峰值/异常统计窗口秒 (默认300)")
    ap.add_argument("--recent", type=float, default=60, help="完成速率/趋势窗口秒 (默认60)")
    ap.add_argument("--stale", type=float, default=600, help="status=0 行超过该秒数视为疑似残留 (默认600)")
    ap.add_argument("--watch", type=float, nargs="?", const=3.0, default=None,
                    help="面板模式持续刷新, 可选间隔秒 (默认3); 按 q 退出")
    ap.add_argument("--nginx-log", action="append", default=None,
                    help="nginx access 日志路径（可重复指定）")
    ap.add_argument("--client-port", default="443", help="TCP 统计客户端监听端口 (默认443)")
    ap.add_argument("--gw-port", default="3065", help="TCP 统计网关监听端口 (默认3065)")
    ap.add_argument("--no-nginx", action="store_true", help="不读 nginx 日志")
    ap.add_argument("--no-color", action="store_true", help="禁用 ANSI 颜色")
    args = ap.parse_args()
    _validate_args(ap, args)

    nginx_logs = [] if args.no_nginx else (args.nginx_log if args.nginx_log else NGINX_LOGS)
    tty_out = sys.stdout.isatty()
    use_color = (not args.no_color) and tty_out and not os.environ.get("NO_COLOR")
    watch = args.watch is not None
    interactive = watch and sys.stdin.isatty()
    old_term = None
    stop_flag = False
    resize_flag = False

    def _on_stop(_sig, _frame):
        nonlocal stop_flag
        stop_flag = True

    def _on_resize(_sig, _frame):
        nonlocal resize_flag
        resize_flag = True

    signal.signal(signal.SIGTERM, _on_stop)
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, _on_stop)
    if hasattr(signal, "SIGWINCH"):
        signal.signal(signal.SIGWINCH, _on_resize)

    def setup_input():
        nonlocal old_term
        if interactive and termios is not None:
            try:
                fd = sys.stdin.fileno()
                old_term = termios.tcgetattr(fd)
                tty.setcbreak(fd)
            except Exception:
                old_term = None

    def restore_input():
        if old_term is not None and termios is not None:
            try:
                termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, old_term)
            except Exception:
                pass

    try:
        if watch and tty_out:
            sys.stdout.write("\x1b[?1049h\x1b[?25l")  # 备用屏 + 隐藏光标
            sys.stdout.flush()
            setup_input()
        while not stop_flag:
            resize_flag = False
            now_ms = int(time.time() * 1000)
            db_failed = False
            try:
                snap = collect_db(args, now_ms=now_ms)
            except Exception as e:
                db_failed = True
                snap = {
                    "now_ms": now_ms,
                    "ws_ms": now_ms - int(args.window * 1000),
                    "keys": {},
                    "truncated": False,
                    "global_intervals": [],
                    "error": f"{type(e).__name__}: {e}",
                }

            try:
                ng = collect_nginx(nginx_logs, args.recent, args.window)
                ng["enabled"] = not args.no_nginx
            except Exception as e:
                ng = {"enabled": not args.no_nginx, "done_r": 0, "e499": 0, "e5xx": 0,
                      "seen": 0, "notes": [f"异常:{type(e).__name__}"]}

            try:
                tcp = collect_tcp(client_port=args.client_port, gw_port=args.gw_port)
            except Exception:
                tcp = None

            out = render(snap, ng, tcp, args, use_color=use_color)

            if watch and tty_out:
                lines = out.splitlines()
                frame_txt = "\x1b[H" + "\n".join(l + "\x1b[K" for l in lines) + "\x1b[J"
                sys.stdout.write(frame_txt)
            else:
                print(out, end="")
                if db_failed and not watch:
                    sys.stdout.flush()
                    sys.exit(1)
            sys.stdout.flush()
            if not watch:
                break

            deadline = time.monotonic() + max(0.5, args.watch)
            while not stop_flag and not resize_flag and time.monotonic() < deadline:
                remain = max(0.0, deadline - time.monotonic())
                if interactive:
                    try:
                        r, _, _ = select.select([sys.stdin], [], [], min(0.1, remain))
                    except Exception:
                        r = []
                    if r:
                        ch = sys.stdin.read(1)
                        if not ch:
                            interactive = False  # EOF: 防止 100% CPU 空转
                        elif ch in ("q", "Q"):
                            stop_flag = True
                            break
                else:
                    time.sleep(min(0.1, remain))
    except KeyboardInterrupt:
        pass
    finally:
        restore_input()
        if watch and tty_out:
            sys.stdout.write("\x1b[?25h\x1b[?1049l")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
