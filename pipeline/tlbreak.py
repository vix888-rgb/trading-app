"""Trendline break, 15m and 5m (gold since 28 Nov 2026; BTC and the four FX pairs are display-only).

Nothing here changes the agents, the main gated signals, or the main phone-alert list. It reads closed bars the scan already
saved (RAW_PKL). Gold can also be rebuilt from the gold-feed cache when a frame is missing — no new request. It writes:
  * data.json -> "tl15" and "tl5" (gold, unchanged shape) plus "tl15_by_symbol" and "tl5_by_symbol"
  * state/tl15_log.json and state/tl5_log.json for gold, and state/tl15_<SYM>_log.json for each other symbol
  * state/tl_alerts_sent.json (gold line ids already pushed to ntfy)
Phone alerts stay XAUUSD only. Other symbols are display-only: same bar rules, R without the gold spread, no lot and no ntfy.
A missing symbol or timeframe is skipped. A failure here is caught by run.sh and never stops the scan.

Rule (same bar parameters on both timeframes). 15m backtest of 5-27 Nov 2026: 34 trades, +0.45R/trade, PF 2.69, spread $0.30.
5m backtest on the same idea: +0.13R/trade. Small samples, not a proven edge:
  swing = 3-bar fractal (confirmed 3 bars later). Falling line through the last two swing highs (2nd lower, >= 8 bars apart, last one < 150 bars old):
  a close above the line after a close at/below it -> BUY at the next candle open. Rising line through the last two swing lows (2nd higher): close below -> SELL.
  SL = line value at the break -/+ 1.5 x ATR(14). Skip if risk > 3.5 x ATR, widen to 0.7 x ATR if tighter.
  Exit: 1/3 at 1R, 1/3 at 2R, 1/3 at 3R, SL to entry after TP1, flat at the end of the Belgrade day.
  Entries 01:00-20:30 Belgrade, max 3 trades per day, one position at a time. Lot 0.02.
"""
import os, sys, json, pickle, time
import numpy as np, pandas as pd
from datetime import datetime
from zoneinfo import ZoneInfo
_PIPE = os.path.dirname(os.path.abspath(__file__))
if _PIPE not in sys.path: sys.path.insert(0, _PIPE)

TZ = ZoneInfo("Europe/Belgrade")
SYM, TF, STEP_MS = "XAUUSD", "15m", 900_000   # STEP_MS stays the 15m bar so existing callers keep that clock
TFS = ("15m", "5m")
TF_STEP = {"15m": 900_000, "5m": 300_000}
# XAUUSD first, BTC second, then the FX pairs the scan already downloads. Phone alerts are gold only.
SYMS = ("XAUUSD", "BTCUSD", "EURUSD", "USDJPY", "USDCHF", "EURCHF")
DECIMALS = {"XAUUSD": 2, "BTCUSD": 2, "EURUSD": 5, "USDJPY": 3, "USDCHF": 5, "EURCHF": 5}
LOG_NAME = {"15m": "tl15_log.json", "5m": "tl5_log.json"}
DATA_KEY = {"15m": "tl15", "5m": "tl5"}
BY_KEY = {"15m": "tl15_by_symbol", "5m": "tl5_by_symbol"}
COST = 0.30            # spread, price units ($) per trade
LOT = 0.02; OZ = LOT * 100   # 0.02 lot = 2 oz -> $2 per $1 move ($0.20 per pip)
SL_ATR, MIN_ATR, MAX_ATR = 1.5, 0.7, 3.5
NEAR_ATR = 0.5          # pre-alert when the close is this close to the line, on the approach side
WIN = (1.0, 20.5); MAXTR = 3
W = 3; MIN_GAP = 8; MAX_AGE = 150
SWING_KEEP = 8   # recent confirmed swings considered for a live, still-unbroken line
NAME = "15m trendline break (gold)"
RULE = ("Falling line through the last two swing highs (or rising line through the last two swing lows). A 15m close through the line, after a close on the other side, "
        "enters at the next candle open. SL 1.5×ATR(14) beyond the line. TP 1R / 2R / 3R (1/3 each), SL to entry after TP1, flat at day end. "
        "Entries 01:00–20:30 Belgrade, max 3 a day. Backtest 5–27 Nov (34 trades): +0.45R, PF 2.69, 71% wins, spread $0.30 included. Small sample, display only.")
BT_REF = {"n": 34, "win": 71, "avgR": 0.45, "pf": 2.69, "span": "5–26 Nov 2026, 15m", "note": "backtest, not live"}
_RULE5 = ("Falling line through the last two swing highs (or rising line through the last two swing lows). A 5m close through the line, after a close on the other side, "
          "enters at the next candle open. SL 1.5×ATR(14) beyond the line. TP 1R / 2R / 3R (1/3 each), SL to entry after TP1, flat at day end. "
          "Entries 01:00–20:30 Belgrade, max 3 a day. Same bar rules as 15m. backtest: 5m +0.13R/trade vs 15m +0.45R. Small sample, display only.")
_BT5 = {"avgR": 0.13, "span": "5m vs 15m +0.45R", "note": "backtest: 5m +0.13R/trade vs 15m +0.45R", "test": True}
RULES = {"15m": RULE, "5m": _RULE5}
BT = {"15m": BT_REF, "5m": _BT5}
NAMES = {"15m": NAME, "5m": "5m trendline break (gold)"}

def frame(df):
    """Closed 15m bars with Belgrade-time helpers. df has t (ms UTC), o,h,l,c."""
    d = df[["t", "o", "h", "l", "c"]].copy().reset_index(drop=True)
    d = d.dropna().reset_index(drop=True)
    idx = pd.to_datetime(d.t.astype("int64"), unit="ms", utc=True).dt.tz_convert(TZ)
    d["day"] = idx.dt.strftime("%Y-%m-%d").values
    d["hr"] = (idx.dt.hour + idx.dt.minute / 60).values
    d["ts"] = idx
    return d

def wilder(x, p=14):
    n = len(x); out = np.full(n, np.nan)
    if n < p: return out
    out[p - 1] = x[:p].mean()
    for i in range(p, n): out[i] = (out[i - 1] * (p - 1) + x[i]) / p
    return out

def atr14(d):
    h, l, c = d.h.values, d.l.values, d.c.values
    pc = np.r_[c[0], c[:-1]]
    return wilder(np.maximum(h - l, np.maximum(abs(h - pc), abs(l - pc))))

def signals(d):
    """Causal: a signal at bar i is known at the close of bar i."""
    h, l, c = d.h.values, d.l.values, d.c.values; A = atr14(d); n = len(d)
    swh, swl, out = [], [], []
    for i in range(n):
        j = i - W
        if j >= W:
            if h[j] == h[j - W:j + W + 1].max() and h[j] > h[j - W:j].max(): swh.append((j, h[j]))
            if l[j] == l[j - W:j + W + 1].min() and l[j] < l[j - W:j].min(): swl.append((j, l[j]))
        if i < 2 or not np.isfinite(A[i]): continue
        if len(swh) >= 2:
            (a, pa), (b, pb) = swh[-2], swh[-1]
            if pb < pa and b - a >= MIN_GAP and i - b < MAX_AGE:
                f = lambda x: pa + (pb - pa) * (x - a) / (b - a)
                if c[i] > f(i) and c[i - 1] <= f(i - 1):
                    out.append(dict(i=i, side=1, line=f(i), sl=f(i) - SL_ATR * A[i], a=int(a), b=int(b)))
        if len(swl) >= 2:
            (a, pa), (b, pb) = swl[-2], swl[-1]
            if pb > pa and b - a >= MIN_GAP and i - b < MAX_AGE:
                f = lambda x: pa + (pb - pa) * (x - a) / (b - a)
                if c[i] < f(i) and c[i - 1] >= f(i - 1):
                    out.append(dict(i=i, side=-1, line=f(i), sl=f(i) + SL_ATR * A[i], a=int(a), b=int(b)))
    return out, A

def current_lines(d):
    """Falling / rising trendline as it stands on the last closed bar (level to watch)."""
    h, l = d.h.values, d.l.values; n = len(d); swh, swl = [], []
    for i in range(n):
        j = i - W
        if j >= W:
            if h[j] == h[j - W:j + W + 1].max() and h[j] > h[j - W:j].max(): swh.append((j, h[j]))
            if l[j] == l[j - W:j + W + 1].min() and l[j] < l[j - W:j].min(): swl.append((j, l[j]))
    res = {}; i = n - 1
    for nm, sw, ok in (("falling", swh, lambda pa, pb: pb < pa), ("rising", swl, lambda pa, pb: pb > pa)):
        if len(sw) >= 2:
            (a, pa), (b, pb) = sw[-2], sw[-1]
            if ok(pa, pb) and b - a >= MIN_GAP and i - b < MAX_AGE:
                res[nm] = {"now": pa + (pb - pa) * (i - a) / (b - a), "next": pa + (pb - pa) * (i + 1 - a) / (b - a)}
    return res

def simulate(d, E, s, sl, j):
    """Market entry at price E on bar j (bar j is processed fully, SL before TP in a bar). Returns dict."""
    h, l, c, day = d.h.values, d.l.values, d.c.values, d.day.values; n = len(d)
    R0 = abs(E - sl); T = [E + s * R0 * k for k in (1, 2, 3)]
    stop = sl; real = 0.0; rem = 1.0; hit = 0
    for b in range(j, n):
        if day[b] != day[j]:
            return dict(R=real + rem * s * (c[b - 1] - E) / R0, xi=b - 1, hits=hit, kind="eod")
        if (l[b] <= stop) if s > 0 else (h[b] >= stop):
            return dict(R=real + rem * s * (stop - E) / R0, xi=b, hits=hit, kind="sl" if hit == 0 else "be")
        for k in range(hit, 3):
            if (h[b] >= T[k]) if s > 0 else (l[b] <= T[k]):
                real += (1 / 3) * (k + 1); rem -= 1 / 3; hit = k + 1
                if k == 0: stop = E
            else: break
        if hit == 3: return dict(R=real, xi=b, hits=3, kind="tp3")
    return dict(R=real + rem * s * (c[n - 1] - E) / R0, xi=n - 1, hits=hit, kind="open")

def run(d, step_ms=None, sym=SYM):
    """All signals with their outcome. Same filters and order as the backtest (one position at a time, 3 a day, window, risk)."""
    step_ms = STEP_MS if step_ms is None else int(step_ms)
    sigs, A = signals(d); n = len(d)
    o, day, hr = d.o.values, d.day.values, d.hr.values
    res = []; last_exit = -1; cnt = {}
    for sg in sorted(sigs, key=lambda x: x["i"]):
        i, s = sg["i"], sg["side"]
        base = dict(bar_t=int(d.t.iloc[i]), side="BUY" if s > 0 else "SELL", line=float(sg["line"]), atr=float(A[i]))
        if "a" in sg and "b" in sg:
            base["a_t"] = int(d.t.iloc[int(sg["a"])]); base["b_t"] = int(d.t.iloc[int(sg["b"])])
        if i <= last_exit:
            res.append({**base, "status": "skipped", "why": "already in a trade"}); continue
        pending = i + 1 >= n
        if pending:
            nxt = d.ts.iloc[i] + pd.Timedelta(milliseconds=step_ms)
            dd = nxt.strftime("%Y-%m-%d"); hh = nxt.hour + nxt.minute / 60
        else:
            dd, hh = day[i + 1], hr[i + 1]
        if cnt.get(day[i], 0) >= MAXTR:
            res.append({**base, "status": "skipped", "why": "3 trades already today"}); continue
        if dd != day[i] or not (WIN[0] <= hh < WIN[1]):
            res.append({**base, "status": "skipped", "why": "outside 01:00–20:30"}); continue
        E = float(d.c.iloc[i]) if pending else float(o[i + 1]); sl = float(sg["sl"]); a = float(A[i])
        if (s > 0 and sl >= E) or (s < 0 and sl <= E):
            res.append({**base, "status": "skipped", "why": "stop on the wrong side of entry"}); continue
        risk = abs(E - sl)
        if risk > MAX_ATR * a:
            res.append({**base, "status": "skipped", "why": "risk above 3.5×ATR"}); continue
        if risk < MIN_ATR * a: sl = E - s * MIN_ATR * a; risk = MIN_ATR * a
        tp = [E + s * risk * k for k in (1, 2, 3)]
        row = {**base, "entry": E, "approx": pending, "sl": sl, "tp": tp, "risk": risk}
        if sym == SYM:
            row["riskUsd"] = risk * OZ; row["lot"] = LOT
        if pending:
            row.update(status="pending", hits=0, R=None, usd=None, exit_t=None); res.append(row)
            last_exit = n - 1; cnt[day[i]] = cnt.get(day[i], 0) + 1; continue
        j = i + 1; r = simulate(d, E, s, sl, j); net = r["R"] - (COST / risk if sym == SYM else 0.0)
        status = {"sl": "sl", "tp3": "tp3", "be": "tp1be" if r["hits"] == 1 else "tp2be", "eod": "eod", "open": "active"}[r["kind"]]
        row.update(status=status, hits=r["hits"], R=float(net), entry_t=int(d.t.iloc[j]),
                   exit_t=None if r["kind"] == "open" else int(d.t.iloc[r["xi"]]))
        if sym == SYM:
            row["usd"] = float(net * risk * OZ)
        res.append(row); last_exit = r["xi"]; cnt[day[i]] = cnt.get(day[i], 0) + 1
    return res

def fmt_t(ms):
    return datetime.fromtimestamp(ms / 1000, TZ).strftime("%a %d %b %H:%M")

def stats(rows):
    rs = [r["R"] for r in rows if r.get("R") is not None and r["status"] not in ("active", "pending")]
    if not rs: return {"n": 0}
    w = sum(x for x in rs if x > 0); lo = -sum(x for x in rs if x < 0)
    out = {"n": len(rs), "win": round(100 * sum(x > 0 for x in rs) / len(rs)), "avgR": round(float(np.mean(rs)), 2),
           "pf": round(w / lo, 2) if lo > 0 else None, "sumR": round(float(sum(rs)), 2)}
    money = [r["usd"] for r in rows if r.get("usd") is not None and r["status"] not in ("active", "pending")]
    if money: out["usd"] = round(float(sum(money)), 1)
    return out

def public_row(r, step_ms=None, digits=2, money=True):
    step_ms = STEP_MS if step_ms is None else int(step_ms)
    o = {k: r.get(k) for k in ("bar_t", "side", "status", "why", "hits")}
    o["t"] = fmt_t(r["bar_t"] + step_ms)           # signal candle closes here; entry is the next open
    keys = ("entry", "sl", "risk", "riskUsd", "R", "usd") if money else ("entry", "sl", "risk", "R")
    for k in keys:
        if r.get(k) is not None: o[k] = round(float(r[k]), digits)
    if r.get("tp"): o["tp"] = [round(float(x), digits) for x in r["tp"]]
    if r.get("approx"): o["approx"] = True
    if r.get("exit_t"): o["x"] = fmt_t(r["exit_t"] + step_ms)
    return o

def late_ids(path):
    """Trades that entered an old log late (found from git history, 26 Dec 2026). They stay in the log and leave its stats."""
    try: return set(json.load(open(os.path.join(os.path.dirname(path), LATE_NAME))).get(os.path.basename(path), []))
    except Exception: return set()

def update_log(path, rows, now_ms, step_ms=None, tf="15m", sym=SYM, digits=2, money=True, last_close=None):
    """last_close: close time of the newest closed bar. A new trade whose signal bar closed more than ENTRY_FRESH_MS before it was
    never seen live (the sliding bar window re-admitted it), so it is not added to the forward log."""
    step_ms = STEP_MS if step_ms is None else int(step_ms)
    if sym == SYM:
        note = f"forward log of the display-only {tf} trendline break (gold); R and $ at 0.02 lot include a $0.30 spread"
    else:
        note = f"forward log of the display-only {tf} trendline break ({sym}); R only, no phone alert"
    log = {"v": 1, "since": now_ms, "since_txt": fmt_t(now_ms), "note": note, "trades": {}}
    try:
        if os.path.exists(path): log = {**log, **json.load(open(path))}
    except Exception: pass
    tr = log["trades"]
    for r in rows:
        if r["status"] in ("skipped",) or r["bar_t"] < log["since"] - step_ms: continue   # forward only: signal candle must be at/after the first scan
        key = str(r["bar_t"]); old = tr.get(key)
        if old and old.get("status") not in ("pending", "active"): continue            # closed trades are final
        if old is None and last_close is not None and last_close - (r["bar_t"] + step_ms) > ENTRY_FRESH_MS: continue   # re-admitted old break
        row = public_row(r, step_ms, digits, money); row["entry_t"] = r.get("entry_t"); row["exit_t"] = r.get("exit_t")
        tr[key] = row
    log["trades"] = dict(sorted(tr.items(), key=lambda kv: int(kv[0])))
    late = late_ids(path)
    log["stats"] = stats([r for k, r in log["trades"].items() if k not in late])
    log["updated"] = datetime.now(TZ).isoformat(timespec="minutes")
    tmp = path + ".tmp"; json.dump(log, open(tmp, "w"), separators=(",", ":")); os.replace(tmp, path)
    return log

def digits_for(sym):
    return DECIMALS.get(sym, 5)

def log_file(tf, sym):
    if sym == SYM: return LOG_NAME[tf]
    return f"{DATA_KEY[tf]}_{sym}_log.json"

def rule_for(tf, sym):
    if sym == SYM: return RULES[tf]
    return ("Same bar rules as gold: 3-bar swings, 8-bar gap, SL 1.5×ATR, TP 1R/2R/3R, flat at the Belgrade day end, "
            "entries 01:00–20:30, max 3 a day. Display only, no phone alert.")

def _line_at(a, pa, b, pb, x):
    return pa + (pb - pa) * (x - a) / (b - a)

def _broken(side, c, a, pa, b, pb, i):
    """True once a close has gone through the line after the later swing. Uses only bars <= i."""
    for k in range(int(b) + 1, int(i) + 1):
        lv = _line_at(a, pa, b, pb, k)
        if side > 0 and c[k] > lv: return True
        if side < 0 and c[k] < lv: return True
    return False

def trade_gates(d, step_ms, rows):
    """Session window for the next bar, today's filled-trade cap, and whether a position is still open."""
    i = len(d) - 1
    nxt = d.ts.iloc[i] + pd.Timedelta(milliseconds=int(step_ms))
    hh = nxt.hour + nxt.minute / 60.0
    window = nxt.strftime("%Y-%m-%d") == str(d.day.iloc[i]) and WIN[0] <= hh < WIN[1]
    today = str(d.day.iloc[i])
    taken = 0
    busy = False
    for r in rows or []:
        if r.get("status") in ("pending", "active"): busy = True
        if r.get("status") == "skipped" or r.get("bar_t") is None: continue
        if datetime.fromtimestamp(r["bar_t"] / 1000, TZ).strftime("%Y-%m-%d") == today: taken += 1
    return {"window": bool(window), "cap": taken >= MAXTR, "busy": bool(busy)}

def active_setups(d, step_ms, sym=SYM, rows=None):
    """Unbroken qualifying lines on the last bar. At most two per side, nearest to price.

    A line uses only swings confirmed by this bar, and it drops out after a close through it.
    """
    if len(d) < W * 2 + 2: return []
    A = atr14(d)
    i = len(d) - 1
    atr = float(A[i]) if np.isfinite(A[i]) else float("nan")
    if not np.isfinite(atr) or atr <= 0: return []
    price = float(d.c.iloc[i])
    c = d.c.values
    swh, swl = _swings(d)
    cands = []
    for side, sw, falling in ((1, swh[-SWING_KEEP:], True), (-1, swl[-SWING_KEEP:], False)):
        for p in range(len(sw)):
            for q in range(p + 1, len(sw)):
                a, pa = sw[p]; b, pb = sw[q]
                if b - a < MIN_GAP or i - b >= MAX_AGE: continue
                if falling and not pb < pa: continue
                if not falling and not pb > pa: continue
                if _broken(side, c, a, pa, b, pb, i): continue
                now = _line_at(a, pa, b, pb, i)
                cands.append((side, int(a), float(pa), int(b), float(pb), float(now), abs(price - now)))
    picked = []
    for side in (1, -1):
        group = [x for x in cands if x[0] == side]
        group.sort(key=lambda x: (x[6], x[3]))
        picked.extend(group[:2])
    if rows is None: rows = run(d, step_ms, sym)
    gates = trade_gates(d, step_ms, rows)
    gold = sym == SYM
    out = []
    for side, a, pa, b, pb, now, _dist in picked:
        trigger = float(_line_at(a, pa, b, pb, i + 1))
        sl = trigger - side * SL_ATR * atr
        span = abs(trigger - sl)
        tp = [trigger + side * span * k for k in (1, 2, 3)]
        dist = price - now
        item = {"side": "BUY" if side > 0 else "SELL", "a": a, "b": b, "near": abs(dist) <= NEAR_ATR * atr,
                "now": now, "trigger": trigger, "price": price, "dist": float(dist), "distAtr": float(dist / atr),
                "sl": float(sl), "tp": [float(x) for x in tp], "skip": abs(price - sl) > MAX_ATR * atr,
                "atr": atr, **gates}
        if gold:
            item["riskUsd"] = float(span * OZ); item["lot"] = LOT
        out.append(item)
    out.sort(key=lambda r: (0 if r["side"] == "BUY" else 1, abs(r["distAtr"]), r["b"]))
    return out

def public_setup(s, dec, gold):
    o = {k: s[k] for k in ("side", "near", "skip", "window", "cap", "busy")}
    for k in ("now", "trigger", "price", "dist", "sl", "atr"):
        o[k] = round(float(s[k]), dec)
    o["distAtr"] = round(float(s["distAtr"]), 2)
    o["tp"] = [round(float(x), dec) for x in s["tp"]]
    if gold and s.get("riskUsd") is not None:
        o["riskUsd"] = round(float(s["riskUsd"]), 2); o["lot"] = LOT
    return o

def panel(df, state_dir=None, now_ms=None, tf="15m", sym=SYM):
    if tf not in TF_STEP: raise ValueError(f"unsupported timeframe {tf}")
    if sym not in SYMS: raise ValueError(f"unsupported symbol {sym}")
    step_ms = TF_STEP[tf]
    dec = digits_for(sym)
    gold = sym == SYM
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    d = frame(df)
    if len(d) < 60: raise ValueError(f"only {len(d)} closed {tf} bars")
    rows = run(d, step_ms, sym)
    recent = [r for r in rows if r["bar_t"] >= d.t.iloc[-1] - 3 * 86_400_000]   # about the last 3 days
    pub = [public_row(r, step_ms, dec, gold) for r in recent if r["status"] != "skipped"][::-1][:20]
    nskip = sum(r["status"] == "skipped" for r in recent)
    lines = current_lines(d)
    setups = [public_setup(s, dec, gold) for s in active_setups(d, step_ms, sym, rows)]
    log = update_log(os.path.join(state_dir, log_file(tf, sym)), rows, now_ms, step_ms, tf, sym, dec, gold, int(d.t.iloc[-1]) + step_ms) if state_dir else None
    fwd = log["stats"] if log else {"n": 0}
    last = float(d.c.iloc[-1]); a = float(atr14(d)[-1])
    out = {"v": 1, "name": NAMES[tf] if gold else f"{tf} trendline break ({sym})", "rule": rule_for(tf, sym),
           "sym": sym, "tf": tf, "p": dec, "lot": LOT if gold else None, "displayOnly": True, "phone": gold,
           "bt": BT[tf] if gold else {"note": "same bar rules as gold; not a separate backtest", "span": tf},
           "asof": fmt_t(int(d.t.iloc[-1]) + step_ms), "updated": datetime.fromtimestamp(now_ms / 1000, TZ).strftime("%H:%M"),
           "last": round(last, dec), "atr": round(a, dec),
           "lines": {k: {kk: round(float(vv), dec) for kk, vv in v.items()} for k, v in lines.items()},
           "setups": setups,
           "sigs": pub, "skipped": nskip, "fwd": fwd, "since": log["since_txt"] if log else None,
           "n_replay": len(rows)}
    if gold: out["oz"] = OZ
    return out

SENT_NAME = "tl_alerts_sent.json"
LATE_NAME = "tl_late.json"
# An ENTRY alert is only useful while the break is new. The bar window slides, so the one-position and daily-cap
# path can re-admit a days-old break that was never pushed; such a row is recorded as seen, not sent.
ENTRY_FRESH_MS = 45 * 60 * 1000

def px(x):
    return f"{float(x):.2f}"

def alert_prefix(tf):
    return "TL15" if tf == "15m" else "TL5 (TEST)"

def priority_for(tf, kind):
    """15m ENTRY is high. 5m is lower than the matching 15m alert."""
    if tf == "5m":
        return "min" if kind == "pre" else "low"
    return "high" if kind == "entry" else "default"

def line_key(tf, kind, side, a_t, b_t):
    return f"{tf}|{kind}|{side}|{int(a_t)}|{int(b_t)}"

def near_line(close, line, atr):
    return atr > 0 and abs(float(close) - float(line)) <= NEAR_ATR * float(atr)

def risk_skip(close, sl, atr):
    return atr > 0 and abs(float(close) - float(sl)) > MAX_ATR * float(atr)

def pre_message(tf, side, line, price, sl, skip):
    way = "mbi" if side == "BUY" else "nën"
    msg = (f"{alert_prefix(tf)} gati {side} XAUUSD — vija ~{px(line)}, çmimi {px(price)}. "
           f"Prit mbylljen {way} {px(line)}. SL {px(sl)}")
    if skip:
        msg += " skip"
    return msg

def entry_message(tf, side, entry, sl):
    return (f"{alert_prefix(tf)} ENTRY {side} XAUUSD @ {px(entry)}, SL {px(sl)}, "
            f"TP1 1R / TP2 2R / TP3 3R, 0.02 lot, BE pas TP1.")

def _swings(d):
    h, l = d.h.values, d.l.values
    n = len(d)
    swh, swl = [], []
    for i in range(n):
        j = i - W
        if j >= W:
            if h[j] == h[j - W:j + W + 1].max() and h[j] > h[j - W:j].max(): swh.append((j, float(h[j])))
            if l[j] == l[j - W:j + W + 1].min() and l[j] < l[j - W:j].min(): swl.append((j, float(l[j])))
    return swh, swl

def watch_lines(d):
    """Qualified falling/rising lines on the last closed bar, with the level and the swing timestamps."""
    if len(d) < 2:
        return []
    A = atr14(d)
    i = len(d) - 1
    atr = float(A[i]) if np.isfinite(A[i]) else float("nan")
    close = float(d.c.iloc[i])
    swh, swl = _swings(d)
    out = []
    for side, sw, ok, sl_sign in (
        ("BUY", swh, lambda pa, pb: pb < pa, -1.0),
        ("SELL", swl, lambda pa, pb: pb > pa, 1.0),
    ):
        if len(sw) < 2:
            continue
        (a, pa), (b, pb) = sw[-2], sw[-1]
        if not (ok(pa, pb) and b - a >= MIN_GAP and i - b < MAX_AGE):
            continue
        line = pa + (pb - pa) * (i - a) / (b - a)
        sl = line + sl_sign * SL_ATR * atr if np.isfinite(atr) else float("nan")
        out.append({"side": side, "line": float(line), "atr": atr, "close": close, "sl": float(sl),
                    "a_t": int(d.t.iloc[a]), "b_t": int(d.t.iloc[b])})
    return out

def pre_candidates(d, tf):
    """One pre-alert per live line whose close is still on the approach side and within 0.5×ATR."""
    found = []
    for ln in watch_lines(d):
        atr, line, close = ln["atr"], ln["line"], ln["close"]
        if not np.isfinite(atr) or atr <= 0 or not np.isfinite(line):
            continue
        if ln["side"] == "BUY" and close > line:
            continue
        if ln["side"] == "SELL" and close < line:
            continue
        if not near_line(close, line, atr):
            continue
        skip = risk_skip(close, ln["sl"], atr)
        side = ln["side"]
        found.append({
            "id": line_key(tf, "pre", side, ln["a_t"], ln["b_t"]),
            "tf": tf, "kind": "pre", "side": side, "priority": priority_for(tf, "pre"),
            "title": f"{alert_prefix(tf)} gati {side} XAUUSD",
            "body": pre_message(tf, side, line, close, ln["sl"], skip),
        })
    return found

def entry_candidates(d, tf):
    """Confirmed breaks that pass the same session, daily cap, and one-position rules as the panel."""
    step = TF_STEP[tf]
    found, seen = [], set()
    last_close = int(d.t.iloc[-1]) + step
    for r in run(d, step):
        if r.get("status") == "skipped" or r.get("a_t") is None or r.get("entry") is None:
            continue
        eid = line_key(tf, "entry", r["side"], r["a_t"], r["b_t"])
        if eid in seen:
            continue
        seen.add(eid)
        found.append({
            "id": eid, "tf": tf, "kind": "entry", "side": r["side"], "priority": priority_for(tf, "entry"),
            "title": f"{alert_prefix(tf)} ENTRY {r['side']} XAUUSD",
            "body": entry_message(tf, r["side"], r["entry"], r["sl"]),
            "stale": last_close - (int(r["bar_t"]) + step) > ENTRY_FRESH_MS,
        })
    return found

def gold_frames(frames):
    """Gold bars only. A {tf: df} book is the original gold shape; a {sym: {tf: df}} book contributes XAUUSD alone."""
    if not isinstance(frames, dict) or not frames:
        return {}
    if all(k in TF_STEP for k in frames):
        return frames
    book = frames.get(SYM)
    if not isinstance(book, dict):
        return {}
    return {tf: df for tf, df in book.items() if tf in TF_STEP}

def collect_alerts(frames):
    """Phone alerts for XAUUSD only. Other symbols in the book are ignored."""
    items = []
    for tf, df in gold_frames(frames).items():
        if df is None or len(df) < 20:
            continue
        d = frame(df)
        items.extend(pre_candidates(d, tf))
        items.extend(entry_candidates(d, tf))
    return items

def _load_sent(path):
    """None when the file is missing, so the caller can seed instead of sending."""
    if not os.path.exists(path):
        return None
    try:
        doc = json.load(open(path))
    except Exception:
        return None
    ids = doc.get("ids") if isinstance(doc, dict) else None
    if not isinstance(ids, list):
        return None
    return set(str(x) for x in ids)

def _save_sent(path, ids):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc = {"v": 1, "ids": sorted(set(ids))}
    tmp = path + ".tmp"
    json.dump(doc, open(tmp, "w"), separators=(",", ":"))
    os.replace(tmp, path)

def _ntfy(item):
    import alerts
    click = alerts.CLICK.split("#")[0] + ("#tl5" if item["tf"] == "5m" else "#tl")
    alerts.send(item["title"], item["body"], alerts.NTFY_URL, priority=item["priority"], click=click, tags="bell")

def dispatch(frames, state_dir, send_fn=None):
    """Send new TL alerts. The first call (no sent-file) records every current id and sends nothing."""
    path = os.path.join(state_dir, SENT_NAME)
    items = collect_alerts(frames)
    sent = _load_sent(path)
    if sent is None:
        _save_sent(path, [it["id"] for it in items])
        return []
    fresh = [it for it in items if it["id"] not in sent]
    if send_fn is None:
        send_fn = _ntfy
    delivered = []
    old = [it["id"] for it in fresh if it.get("stale")]
    if old:
        sent.update(old)
        _save_sent(path, sent)
    for it in fresh:
        if it.get("stale"):
            continue
        send_fn(it)
        sent.add(it["id"])
        _save_sent(path, sent)
        delivered.append(it)
    return delivered

def scan_frames():
    """Closed 15m and 5m bars for each TL symbol, from the pickle this scan just wrote.

    Gold, if missing there, is rebuilt from the gold-feed cache. That read does not fetch. Other symbols are never requested here.
    """
    from paths import RAW_PKL
    found = {sym: {} for sym in SYMS}
    if os.path.exists(RAW_PKL):
        try:
            raw = pickle.load(open(RAW_PKL, "rb"))[2]
        except Exception:
            raw = {}
        if isinstance(raw, dict):
            for sym in SYMS:
                for tf in TFS:
                    df = raw.get((sym, tf))
                    if df is not None and len(df) >= 60:
                        found[sym][tf] = df
    if any(tf not in found[SYM] for tf in TFS):
        import goldfeed
        built, _terr = goldfeed._build(goldfeed._load(), time.time() * 1000)
        for tf in TFS:
            if tf in found[SYM]: continue
            df = built.get(tf)
            if df is not None and len(df) >= 60:
                found[SYM][tf] = df
    return found

def build(books, state_dir=None, now_ms=None):
    """Panels for every symbol that has bars. A missing frame is skipped, not an error."""
    gold, by, failed = {}, {tf: {} for tf in TFS}, []
    for sym in SYMS:
        got = books.get(sym) if isinstance(books, dict) else None
        if not isinstance(got, dict):
            continue
        for tf in TFS:
            df = got.get(tf)
            if df is None:
                continue
            try:
                p = panel(df, state_dir, now_ms=now_ms, tf=tf, sym=sym)
            except Exception:
                failed.append(sym + " " + tf); continue
            by[tf][sym] = p
            if sym == SYM:
                gold[tf] = p
    return gold, by, failed

def main():
    from paths import STATE, DATA_JSON
    books = scan_frames()
    os.makedirs(STATE, exist_ok=True)
    d = json.load(open(DATA_JSON))
    gold, by, failed = build(books, STATE)
    wrote = []
    for tf in TFS:
        if gold.get(tf):
            d[DATA_KEY[tf]] = gold[tf]
            wrote.append(DATA_KEY[tf])
        d[BY_KEY[tf]] = by[tf]
        names = " ".join(by[tf]) if by[tf] else "none"
        print(BY_KEY[tf], names)
    if not wrote and not any(by[tf] for tf in TFS):
        raise RuntimeError("tl break failed")
    tmp = DATA_JSON + ".tmp"; json.dump(d, open(tmp, "w"), separators=(",", ":"), ensure_ascii=False); os.replace(tmp, DATA_JSON)
    try:
        nsent = dispatch(books, STATE)
        print("tl alerts", len(nsent))
    except Exception:
        print("tl alerts skipped")
    if failed: print("tl partial", " ".join(failed))

if __name__ == "__main__":
    main()
