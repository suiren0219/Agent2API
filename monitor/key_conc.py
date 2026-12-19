#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
key_conc.py — Agent2API 网关「每个 API key 的实时并发」只读监控 (终端面板)

三个只读信号源, 不写库、不改网关/nginx 行为、不读取请求正文:
  1. SQLite requests 表 (URI mode=ro 只读, WAL):
     - 在途并发   = status=0 且开始时间距今 < --stale 秒的行 (已开始、尚未完成统计)
     - 疑似残留   = status=0 但更老的行 (疑似断联/异常残留, 网关清理器 1h 兜底)
     - 峰值并发   = 区间重叠法: 已完成请求按 [ts, ts+duration_ms]、在途按 [ts, now] 扫描重叠
     - 趋势曲线   = 最近 recent 秒逐秒并发(由同一组区间重建) → sparkline
     - Little估计 = 完成速率 × 平均耗时 (稳态近似, 与在途互相印证)
  2. nginx access 日志 (tail): 独立第二信号 (网关统计故障时仍可用) + 499 客户端断联可见
  3. ss TCP 连接: 客户端(443)与网关(3065)连接总量; HTTP/2 多路复用下连接数 != 并发数, 仅参考

用法:
  python3 key_conc.py                 # 单次快照
  python3 key_conc.py --watch         # 面板模式, 每 3s 刷新 (q 退出, Ctrl-C 亦可)
  python3 key_conc.py --watch 5       # 每 5s 刷新
  python3 key_conc.py --window 600 --recent 120
  python3 key_conc.py --no-color      # 强制去色 (管道输出时也会自动去色)
"""

import argparse
import os
import re
import select
import shutil
import sqlite3
import subprocess
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime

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
NGINX_RE = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\S+)')
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SPARK_CHARS = "▁▂▃▄▅▆▇█"


# ---------- 显示宽度 (CJK 按 2 列; 忽略 ANSI 转义) ----------

def _vis(s: str) -> str:
    return _ANSI_RE.sub("", s)


def dw(s: str) -> int:
    return sum(2 if ord(ch) > 0x2E7F else 1 for ch in _vis(s))


def pad(s: str, width: int, align: str = "l") -> str:
    gap = max(0, width - dw(s))
    return (" " * gap + s) if align == "r" else (s + " " * gap)


def clip(s: str, width: int) -> str:
    if dw(s) <= width:
        return s
    out, w = [], 0
    for ch in s:
        cw = 2 if ord(ch) > 0x2E7F else 1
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


# ---------- 数据采集 ----------

def collect_db(args):
    now_ms = int(time.time() * 1000)
    ws = now_ms - int(args.window * 1000)
    rs = now_ms - int(args.recent * 1000)

    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True, timeout=2.0)
    try:
        cur = con.cursor()
        # 已完成请求 (窗口内开始); 走 idx_requests_ts 索引, 参数绑定
        completed = cur.execute(
            "SELECT ts, duration_ms, status, api_key_name, is_test FROM requests "
            "WHERE ts >= ? AND status <> 0 LIMIT ?", (ws, LIMIT_COMPLETED)).fetchall()
        # 在途/残留 (status=0); 走部分索引 idx_requests_status
        running = cur.execute(
            "SELECT ts, api_key_name FROM requests WHERE status = 0 LIMIT ?",
            (LIMIT_RUNNING,)).fetchall()
    finally:
        con.close()

    keys = defaultdict(lambda: {
        "done_w": 0, "done_r": 0, "dur_sum": 0, "dur_n": 0,
        "inflight": 0, "stale": 0, "oldest_stale_ms": 0,
        "intervals": [], "err": Counter(),
    })
    truncated = len(completed) >= LIMIT_COMPLETED
    all_intervals = []

    for ts, dur, status, name, is_test in completed:
        if is_test:
            continue
        k = keys[name or "(未知)"]
        k["done_w"] += 1
        if ts >= rs:
            k["done_r"] += 1
            d = dur if dur and dur > 0 else 0
            k["dur_sum"] += d
            k["dur_n"] += 1
        if not (200 <= status < 300):
            k["err"][status] += 1
        end = ts + (dur if dur and dur > 0 else 0)
        k["intervals"].append((ts, min(end, now_ms)))

    for ts, name in running:
        k = keys[name or "(未知)"]
        age_ms = now_ms - ts
        if age_ms <= args.stale * 1000:
            k["inflight"] += 1
            k["intervals"].append((ts, now_ms))  # 在途请求: 区间延伸到当前时刻
        else:
            k["stale"] += 1
            k["oldest_stale_ms"] = max(k["oldest_stale_ms"], age_ms)

    for k in keys.values():
        all_intervals.extend(k["intervals"])

    ws_ms = now_ms - int(args.window * 1000)
    return {
        "now_ms": now_ms, "ws_ms": ws_ms, "keys": dict(keys),
        "truncated": truncated, "global_intervals": all_intervals,
    }


def collect_nginx(logs, recent_s, window_s):
    """独立第二信号: /v1 路径的完成速率 + 499 断联 + 5xx。日志缺失时降级。"""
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
            r = subprocess.run(["tail", "-n", "1500", path],
                               capture_output=True, text=True, timeout=5)
        except Exception:
            notes.append(f"{base}:读取失败")
            continue
        for line in r.stdout.splitlines():
            m = NGINX_RE.match(line)
            if not m:
                continue
            req_path, status = m.group(4), int(m.group(5))
            if not req_path.startswith("/v1"):
                continue
            if 300 <= status < 400:
                continue  # 跳过重定向噪音
            try:
                t = datetime.strptime(m.group(2), "%d/%b/%Y:%H:%M:%S %z").timestamp()
            except ValueError:
                continue
            seen += 1
            if now - t <= recent_s:
                done_r += 1
            if status == 499 and now - t <= window_s:
                e499 += 1
            if 500 <= status < 600 and now - t <= window_s:
                e5xx += 1
    return {"enabled": True, "done_r": done_r, "e499": e499, "e5xx": e5xx,
            "seen": seen, "notes": notes}


def collect_tcp():
    """TCP 连接总量: 客户端侧(443) + 网关侧(3065)。
    注: requests.client_ip 目前全是 172.20.0.1 (nginx→容器网桥), 无法按 key 归属;
    HTTP/2 多路复用下连接数 != 请求并发数, 仅作活跃度参考。"""
    try:
        r = subprocess.run(["ss", "-Htn", "state", "established"],
                           capture_output=True, text=True, timeout=5)
        if r.returncode != 0:
            return None
    except Exception:
        return None
    c443 = 0
    gw = 0
    for line in r.stdout.splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        local, peer = parts[3], parts[4]
        try:
            _lip, lport = local.rsplit(":", 1)
            _pip, pport = peer.rsplit(":", 1)
        except ValueError:
            continue
        if lport == "443":
            c443 += 1
        if lport == "3065" or pport == "3065":
            gw += 1
    return {"c443": c443, "gw": gw}


# ---------- 派生指标: 区间重叠峰值 + sparkline ----------

def peak_conc(intervals, ws_ms, now_ms):
    """窗口内重叠峰值: 已完成 [ts, ts+dur]、在途 [ts, now] 扫描线。"""
    events = []
    for s, e in intervals:
        s2, e2 = max(s, ws_ms), min(e, now_ms)
        if e2 <= s2:
            continue
        events.append((s2, 1))
        events.append((e2, -1))
    events.sort()
    cur = best = 0
    for _t, d in events:
        cur += d
        if cur > best:
            best = cur
    return best


def sparkline(intervals, now_ms, width, span_s):
    """由同一组区间重建最近 span_s 秒逐秒并发, 返回 width 列 sparkline。"""
    if width <= 0:
        return ""
    span_ms = max(1, int(span_s * 1000))
    t0 = now_ms - span_ms
    diff = [0] * (width + 1)
    for s, e in intervals:
        s2, e2 = max(s, t0), min(e, now_ms)
        if e2 <= s2:
            continue
        b0 = (s2 - t0) * width // span_ms
        b1 = (e2 - t0) * width // span_ms
        b0 = min(max(b0, 0), width - 1)
        b1 = min(max(b1, 0), width - 1)
        diff[b0] += 1
        diff[b1 + 1] -= 1
    vals, cur = [], 0
    for i in range(width):
        cur += diff[i]
        vals.append(cur)
    mx = max(vals) if vals else 0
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

    data_rows = []   # [(cells, intervals)]
    for name, k, dur_avg, est in shown:
        et, ec = err_txt(k["err"])
        cells = [
            (name, "1;36" if k["inflight"] else "1"),
            (str(k["inflight"]), "1;32" if k["inflight"] else "2"),
            (str(k["stale"]), "1;31" if k["stale"] else "2"),
            (str(k["done_r"]), "1"),
            (fmt_dur(dur_avg), "0" if dur_avg is not None else "2"),
            (f"{est:.1f}", "0"),
            (str(peak_conc(k["intervals"], ws_ms, now_ms)), "1;36"),
            ("", None),  # spark 占位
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
        ("", None),  # spark 占位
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
        all_rows = [c for c, _ in data_rows] + [total_cells]
    else:
        headers.pop(SPARK_I)
        aligns.pop(SPARK_I)
        widths.pop(SPARK_I)
        for cells, _iv in data_rows:
            cells.pop(SPARK_I)
        total_cells.pop(SPARK_I)
        all_rows = [c for c, _ in data_rows] + [total_cells]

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
        out.append("╭─ " + pad(left, total_w - 6) + " ─╮")

    # ---- KPI 条 ----
    kp = [
        S("2", "在途") + " " + S("1;32" if tot_inflight else "2", str(tot_inflight)),
        S("2", f"完成/{int(args.recent)}s") + " " + S("1", str(tot_done_r)),
        S("2", f"峰值/{int(args.window)}s") + " " + S("1;36", str(global_peak)),
        S("2", "Little") + " " + S("1", f"{tot_est:.1f}"),
    ]
    if ng["enabled"]:
        kp.append(S("2", f"499断联/{int(args.window)}s") + " " +
                  S("1;33" if ng["e499"] else "2", str(ng["e499"])))
        kp.append(S("2", "5xx") + " " + S("1;31" if ng["e5xx"] else "2", str(ng["e5xx"])))
    else:
        kp.append(S("2", "nginx off"))
    if tcp:
        kp.append(S("2", "TCP") + " " + S("2", f"443:{tcp['c443']} 3065:{tcp['gw']}"))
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

    if data_rows:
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
            f"警告: 窗口行数达到上限 {LIMIT_COMPLETED}, 统计已截断, 请调小 --window", inner_w))))
    if ng["enabled"] and ng.get("notes"):
        out.append(frame(S("33", clip("nginx: " + " ".join(ng["notes"]), inner_w))))

    legend1 = ("在途=status=0新鲜行 · 残留=疑似断联 · 峰值=区间重叠法 · "
               "Little=速率×均耗时 · 趋势=逐秒并发")
    legend2 = "只读: SQLite mode=ro · nginx tail · ss · 仅聚合计数 / 不读正文 / 不写库 / 不改网关"
    out.append(frame(S("2", clip(legend1, inner_w))))
    out.append(frame(S("2", clip(legend2, inner_w))))
    out.append("╰" + "─" * (total_w - 2) + "╯")
    return "\n".join(out) + "\n"


# ---------- 主流程 ----------

def main():
    ap = argparse.ArgumentParser(description="Agent2API 每-key 并发只读监控 (终端面板)")
    ap.add_argument("--db", default=DB_DEFAULT, help="agent2api.db 路径 (只读打开)")
    ap.add_argument("--window", type=float, default=300, help="峰值/异常统计窗口秒 (默认300)")
    ap.add_argument("--recent", type=float, default=60, help="完成速率/趋势窗口秒 (默认60)")
    ap.add_argument("--stale", type=float, default=600, help="status=0 行超过该秒数视为疑似残留 (默认600)")
    ap.add_argument("--watch", type=float, nargs="?", const=3.0, default=None,
                    help="面板模式持续刷新, 可选间隔秒 (默认3); 按 q 退出")
    ap.add_argument("--no-nginx", action="store_true", help="不读 nginx 日志")
    ap.add_argument("--no-color", action="store_true", help="禁用 ANSI 颜色")
    args = ap.parse_args()
    if args.recent > args.window:
        args.recent = args.window

    tty_out = sys.stdout.isatty()
    use_color = (not args.no_color) and tty_out and not os.environ.get("NO_COLOR")
    watch = args.watch is not None
    interactive = watch and sys.stdin.isatty()
    old_term = None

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
        while True:
            err = None
            try:
                snap = collect_db(args)
                ng = collect_nginx([] if args.no_nginx else NGINX_LOGS, args.recent, args.window)
                ng["enabled"] = not args.no_nginx
                tcp = collect_tcp()
                out = render(snap, ng, tcp, args, use_color=use_color)
            except Exception as e:  # 单轮失败不退出 watch
                out, err = None, f"{type(e).__name__}: {e}"

            if watch and tty_out:
                lines = out.splitlines() if out else [f"[采集失败] {err}"]
                frame_txt = "\x1b[H" + "\n".join(l + "\x1b[K" for l in lines) + "\x1b[J"
                sys.stdout.write(frame_txt)
            else:
                if err:
                    print(f"[采集失败] {err}")
                    if not watch:
                        sys.exit(1)
                else:
                    print(out, end="")
            sys.stdout.flush()
            if not watch:
                break

            deadline = time.time() + max(0.5, args.watch)
            quit_now = False
            while time.time() < deadline:
                remain = max(0.0, deadline - time.time())
                if interactive:
                    try:
                        r, _, _ = select.select([sys.stdin], [], [], min(0.1, remain))
                    except Exception:
                        r = []
                    if r:
                        ch = sys.stdin.read(1)
                        if ch in ("q", "Q"):
                            quit_now = True
                            break
                else:
                    time.sleep(min(0.1, remain))
            if quit_now:
                break
    except KeyboardInterrupt:
        pass
    finally:
        restore_input()
        if watch and tty_out:
            sys.stdout.write("\x1b[?25h\x1b[?1049l")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
