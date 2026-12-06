"""Gold-only 1H trend (XAUUSD). Does not change the main signals or the desk weights.

Long only when the last completed daily close is above both EMA50 and EMA200.
A completed 1H close above the prior 10-bar high buys the next 1H open.
Stop is entry - 1.5×ATR(20). Exit when a completed 1H close is below the prior 15-bar low.
No phone alert except this module's own ntfy messages, and only for XAUUSD.
"""
import os, sys, json, pickle, time
import numpy as np, pandas as pd
from datetime import datetime
from zoneinfo import ZoneInfo

_PIPE = os.path.dirname(os.path.abspath(__file__))
if _PIPE not in sys.path:
    sys.path.insert(0, _PIPE)

TZ = ZoneInfo("Europe/Belgrade")
SYM = "XAUUSD"
PIP = 0.10                 # $0.10 price = 1 pip; 0.01 lot earns $0.10 per pip = $1 per $1
LOT = 0.01
USD_PER_DOLLAR = 1.0       # 0.01 lot: risk $ equals the stop distance in price
N_HIGH, N_LOW, ATR_N = 10, 15, 20
SL_ATR = 1.5
NEAR_ATR = 0.5
SENT_NAME = "h1_alerts_sent.json"
NAME = "1H Trend (Ari)"
BT = {"n": 461, "win": 28.9, "avgR": 0.37, "pf": 1.54, "span": "6.7y of 5m gold", "note": "backtest, not a promise"}
RULE = ("Long only when the last completed daily close is above EMA50 and EMA200. "
        "Buy the next 1H open after a 1H close above the prior 10-bar high. "
        "Stop 1.5×ATR(20) under the entry. No fixed target: exit when a 1H close is under the prior 15-bar low. "
        "Skip signal bars that close 19:00–24:00 Europe/Belgrade. One position at a time. "
        "Backtest 6.7y: 461 trades, 28.9% wins, +0.37R, PF 1.54.")


def wilder(x, n):
    x = np.asarray(x, dtype=float)
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    out[n - 1] = np.nanmean(x[:n])
    for i in range(n, len(x)):
        out[i] = (out[i - 1] * (n - 1) + x[i]) / n
    return out


def ema(x, n):
    x = np.asarray(x, dtype=float)
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    k = 2.0 / (n + 1.0)
    out[n - 1] = np.nanmean(x[:n])
    for i in range(n, len(x)):
        out[i] = x[i] * k + out[i - 1] * (1.0 - k)
    return out


def atr20(h, l, c):
    pc = np.r_[c[0], c[:-1]]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return wilder(tr, ATR_N)


def _bars(df):
    d = df[["t", "o", "h", "l", "c"]].copy()
    d = d.dropna().reset_index(drop=True)
    d["t"] = d["t"].astype("int64")
    return d


def prepare_h1(df):
    d = _bars(df)
    if len(d) == 0:
        raise ValueError("no closed 1h bars")
    d["close_ms"] = d["t"] + 3_600_000
    bel = pd.to_datetime(d["close_ms"], unit="ms", utc=True).dt.tz_convert(TZ)
    d["ch"] = bel.dt.hour.astype(int)
    d["atr"] = atr20(d.h.values, d.l.values, d.c.values)
    return d


def prepare_daily(df):
    d = _bars(df)
    if len(d) >= 2:
        step = int(pd.Series(d.t).diff().median())
        if not np.isfinite(step) or step <= 0:
            step = 86_400_000
    else:
        step = 86_400_000
    end = d.t.shift(-1)
    end.iloc[-1] = int(d.t.iloc[-1]) + int(step)
    d["end"] = end.astype("int64")
    d["ema50"] = ema(d.c.values, 50)
    d["ema200"] = ema(d.c.values, 200)
    return d


def filter_at(daily, close_ms):
    """Last daily bar that had fully closed by close_ms. None if EMAs are not ready."""
    if daily is None or len(daily) == 0:
        return None
    sub = daily[daily.end <= int(close_ms)]
    if len(sub) == 0:
        return None
    row = sub.iloc[-1]
    e50, e200, c = float(row.ema50), float(row.ema200), float(row.c)
    ready = bool(np.isfinite(e50) and np.isfinite(e200))
    return {
        "on": bool(ready and c > e50 and c > e200),
        "ready": ready,
        "close": c,
        "ema50": e50 if np.isfinite(e50) else None,
        "ema200": e200 if np.isfinite(e200) else None,
        "dist50": (c - e50) if np.isfinite(e50) else None,
        "dist200": (c - e200) if np.isfinite(e200) else None,
        "days": int(len(sub)),
        "end": int(row.end),
    }


def session_blocked(hour):
    """Signal bar closes 19:00–24:00 Belgrade. A 23:00 bar closes at 00:00."""
    h = int(hour)
    return h >= 19 or h == 0


def replay(h, daily):
    """Causal trades. Returns (closed, position, pending)."""
    n = len(h)
    H, L, C, O = h.h.values, h.l.values, h.c.values, h.o.values
    A = h.atr.values
    closed, pos, pending = [], None, None
    for i in range(n):
        if pending is not None and pos is None:
            entry = float(O[i])
            risk = SL_ATR * float(pending["atr"])
            sl = entry - risk
            if risk > 0 and sl < entry:
                pos = {
                    "signal_i": pending["i"], "signal_t": pending["t"], "j": i,
                    "entry_t": int(h.t.iloc[i]), "entry": entry, "sl": sl,
                    "risk": risk, "atr": float(pending["atr"]), "high": pending["hh"],
                    "exit_level": None,
                }
            pending = None
        if pos is not None and i >= pos["j"]:
            if i >= N_LOW:
                pos["exit_level"] = float(L[i - N_LOW:i].min())
            exited = None
            if L[i] <= pos["sl"]:
                exited = ("stop", float(pos["sl"]), -1.0)
            elif pos["exit_level"] is not None and C[i] < pos["exit_level"]:
                exited = ("channel", float(C[i]), (float(C[i]) - pos["entry"]) / pos["risk"])
            if exited:
                why, px, r = exited
                closed.append({**pos, "exit": px, "exit_i": i, "exit_t": int(h.t.iloc[i]), "R": float(r), "why": why})
                pos = None
        if pos is None and pending is None and i >= max(N_HIGH, ATR_N):
            if not (np.isfinite(A[i]) and A[i] > 0):
                continue
            hh = float(H[i - N_HIGH:i].max())
            if C[i] <= hh:
                continue
            if session_blocked(h.ch.iloc[i]):
                continue
            info = filter_at(daily, int(h.close_ms.iloc[i]))
            if not info or not info["on"]:
                continue
            pending = {"i": i, "t": int(h.t.iloc[i]), "atr": float(A[i]), "hh": hh}
    return closed, pos, pending


def levels(h):
    i = len(h) - 1
    if i < 0:
        return None
    high10 = float(h.h.values[max(0, i - N_HIGH + 1):i + 1].max()) if i + 1 >= N_HIGH else None
    low15 = float(h.l.values[max(0, i - N_LOW + 1):i + 1].min()) if i + 1 >= N_LOW else None
    atr = float(h.atr.values[i]) if np.isfinite(h.atr.values[i]) else None
    # Bar that owns the current 10-bar high (for a one-time pre-alert).
    owner = None
    if high10 is not None:
        window = h.h.values[i - N_HIGH + 1:i + 1]
        rel = int(np.where(np.isclose(window, high10))[0][-1])
        owner = int(h.t.iloc[i - N_HIGH + 1 + rel])
    return {"high10": high10, "low15": low15, "atr": atr, "last": float(h.c.values[i]), "high_t": owner, "i": i}


def gati_setup(h, daily, pos, pending):
    """Filter on, flat, and the last close is within 0.5×ATR under the 10-bar high."""
    if pos is not None or pending is not None or len(h) < max(N_HIGH, ATR_N):
        return None
    lv = levels(h)
    if not lv or lv["high10"] is None or not lv["atr"] or lv["atr"] <= 0 or lv["high_t"] is None:
        return None
    info = filter_at(daily, int(h.close_ms.iloc[-1]))
    if not info or not info["on"]:
        return None
    dist = lv["high10"] - lv["last"]
    if dist < 0 or dist > NEAR_ATR * lv["atr"]:
        return None
    return {"id": f"gati|{lv['high_t']}", "high": lv["high10"], "price": lv["last"], "atr": lv["atr"], "distAtr": dist / lv["atr"]}


def money(risk, r=None):
    usd = float(risk) * USD_PER_DOLLAR
    pips = float(risk) / PIP
    out = {"riskUsd": round(usd, 2), "pips": round(pips, 1), "lot": LOT}
    if r is not None:
        out["R"] = round(float(r), 2)
        out["usd"] = round(float(r) * usd, 2)
    return out


def fmt_t(ms):
    return datetime.fromtimestamp(int(ms) / 1000, TZ).strftime("%a %d %b %H:%M")


def public_trade(tr):
    m = money(tr["risk"], tr.get("R"))
    o = {
        "side": "BUY", "why": tr.get("why"), "entry": round(tr["entry"], 2), "sl": round(tr["sl"], 2),
        "t": fmt_t(tr["signal_t"] + 3_600_000), "signal_t": tr["signal_t"],
        "riskUsd": m["riskUsd"], "pips": m["pips"], "lot": LOT,
    }
    if tr.get("exit") is not None:
        o["exit"] = round(tr["exit"], 2)
        o["x"] = fmt_t(tr["exit_t"] + 3_600_000)
        o["R"] = m["R"]
        o["usd"] = m["usd"]
    if tr.get("exit_level") is not None:
        o["exitLevel"] = round(float(tr["exit_level"]), 2)
    return o


def public_open(pos, pending, h):
    if pos is None and pending is None:
        return None
    lv = levels(h)
    last = float(h.c.values[-1])
    if pos is not None:
        r = (last - pos["entry"]) / pos["risk"]
        o = public_trade({**pos, "R": r, "why": "open"})
        o["status"] = "open"
        o["rNow"] = round(r, 2)
        o["last"] = round(last, 2)
        if lv and lv["low15"] is not None:
            o["exitLevel"] = round(lv["low15"], 2)
        return o
    m = money(SL_ATR * pending["atr"])
    return {
        "status": "pending", "side": "BUY", "approx": True,
        "entry": round(float(h.c.values[pending["i"]]), 2), "sl": None,
        "t": fmt_t(pending["t"] + 3_600_000), "signal_t": pending["t"],
        "riskUsd": m["riskUsd"], "pips": m["pips"], "lot": LOT,
        "exitLevel": round(lv["low15"], 2) if lv and lv["low15"] is not None else None,
        "last": round(last, 2), "rNow": None,
    }


def round_filter(info, days_all):
    if not info:
        return {"on": False, "ready": False, "days": int(days_all), "need": 200}
    def r(x):
        return None if x is None or not np.isfinite(x) else round(float(x), 2)
    return {
        "on": bool(info["on"]), "ready": bool(info["ready"]),
        "close": r(info.get("close")), "ema50": r(info.get("ema50")), "ema200": r(info.get("ema200")),
        "dist50": r(info.get("dist50")), "dist200": r(info.get("dist200")),
        "days": int(info.get("days") or 0), "need": 200,
    }


def analyze(h1, daily, now_ms=None):
    h = prepare_h1(h1)
    d = prepare_daily(daily) if daily is not None and len(daily) else None
    if len(h) < max(N_HIGH, ATR_N) + 1:
        raise ValueError(f"only {len(h)} closed 1h bars")
    closed, pos, pending = replay(h, d)
    info = filter_at(d, int(h.close_ms.iloc[-1])) if d is not None else None
    lv = levels(h)
    g = gati_setup(h, d, pos, pending)
    now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
    trades = [public_trade(tr) for tr in closed][::-1][:30]
    return {
        "v": 1, "name": NAME, "sym": SYM, "phone": True, "lot": LOT, "pip": PIP,
        "rule": RULE, "bt": BT,
        "filter": round_filter(info, 0 if d is None else len(d)),
        "levels": {
            "high10": None if not lv or lv["high10"] is None else round(lv["high10"], 2),
            "low15": None if not lv or lv["low15"] is None else round(lv["low15"], 2),
            "atr": None if not lv or lv["atr"] is None else round(lv["atr"], 2),
            "last": None if not lv else round(lv["last"], 2),
            "high_t": None if not lv else lv["high_t"],
        },
        "open": public_open(pos, pending, h),
        "trades": trades,
        "asof": fmt_t(int(h.t.iloc[-1]) + 3_600_000),
        "updated": datetime.fromtimestamp(now_ms / 1000, TZ).strftime("%H:%M"),
        "n": len(closed),
        "_replay": (closed, pos, pending, g),
    }


def alert_items(panel):
    closed, pos, pending, g = panel["_replay"]
    items = []
    seen = set()
    def add(item):
        if item["id"] in seen:
            return
        seen.add(item["id"])
        items.append(item)
    for tr in closed:
        add(_entry_item(tr))
        add(_exit_item(tr))
    if pos is not None:
        add(_entry_item(pos))
    if g is not None:
        add(_gati_item(g))
    return items


def _entry_item(tr):
    m = money(tr["risk"])
    body = (f"1H Trend HYRJE BUY XAUUSD @ {tr['entry']:.2f}, SL {tr['sl']:.2f}, "
            f"rreziku ${m['riskUsd']:.0f} ({m['pips']:.0f} pips) në 0.01 lot.")
    return {"id": f"entry|{int(tr['signal_t'])}", "kind": "entry", "priority": "high",
            "title": "1H Trend HYRJE BUY XAUUSD", "body": body}


def _exit_item(tr):
    m = money(tr["risk"], tr["R"])
    sign = "+" if m["R"] > 0 else ""
    usd = f"+${m['usd']:.0f}" if m["usd"] >= 0 else f"-${abs(m['usd']):.0f}"
    body = (f"1H Trend DALJE XAUUSD @ {tr['exit']:.2f}, rezultati {sign}{m['R']:.2f}R · {usd}.")
    return {"id": f"exit|{int(tr['signal_t'])}", "kind": "exit", "priority": "default",
            "title": "1H Trend DALJE XAUUSD", "body": body}


def _gati_item(g):
    body = (f"1H Trend gati XAUUSD — filtri ON. Maja e 10 qirinjve ~{g['high']:.2f}, "
            f"çmimi {g['price']:.2f} ({g['distAtr']:.2f} ATR). Prit mbylljen mbi {g['high']:.2f}.")
    return {"id": g["id"], "kind": "gati", "priority": "default",
            "title": "1H Trend gati XAUUSD", "body": body}


def _load_sent(path):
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
    tmp = path + ".tmp"
    json.dump({"v": 1, "ids": sorted(set(ids))}, open(tmp, "w"), separators=(",", ":"))
    os.replace(tmp, path)


def _ntfy(item):
    import alerts
    click = alerts.CLICK.split("#")[0] + "#h1"
    alerts.send(item["title"], item["body"], alerts.NTFY_URL, priority=item["priority"], click=click, tags="bell")


def dispatch(panel, state_dir, send_fn=None):
    """First call records history and sends nothing. Later calls send each new id once."""
    path = os.path.join(state_dir, SENT_NAME)
    items = alert_items(panel)
    sent = _load_sent(path)
    if sent is None:
        _save_sent(path, [it["id"] for it in items])
        return []
    fresh = [it for it in items if it["id"] not in sent]
    if send_fn is None:
        send_fn = _ntfy
    delivered = []
    for it in fresh:
        send_fn(it)
        sent.add(it["id"])
        _save_sent(path, sent)
        delivered.append(it)
    return delivered


def _longer(a, b):
    la = 0 if a is None else len(a)
    lb = 0 if b is None else len(b)
    return a if la >= lb else b


def load_frames():
    """Closed XAUUSD 1h and 1d. Prefer the longer series the scan already saved. No new request."""
    from paths import RAW_PKL
    h1 = d1 = None
    try:
        import goldfeed
        built, _terr = goldfeed._build(goldfeed._load(), time.time() * 1000)
        h1, d1 = built.get("1h"), built.get("1d")
    except Exception:
        pass
    if os.path.exists(RAW_PKL):
        try:
            raw = pickle.load(open(RAW_PKL, "rb"))[2]
            if isinstance(raw, dict):
                h1 = _longer(h1, raw.get((SYM, "1h")))
                d1 = _longer(d1, raw.get((SYM, "1d")))
        except Exception:
            pass
    return h1, d1


def panel_public(panel):
    return {k: v for k, v in panel.items() if k != "_replay"}


def main():
    from paths import STATE, DATA_JSON
    h1, d1 = load_frames()
    if h1 is None or d1 is None:
        raise ValueError("no XAUUSD 1h or 1d bars")
    os.makedirs(STATE, exist_ok=True)
    panel = analyze(h1, d1)
    doc = json.load(open(DATA_JSON))
    doc["h1trend"] = panel_public(panel)
    tmp = DATA_JSON + ".tmp"
    json.dump(doc, open(tmp, "w"), separators=(",", ":"), ensure_ascii=False)
    os.replace(tmp, DATA_JSON)
    flt = panel["filter"]
    print("h1trend ok", "ON" if flt.get("on") else "OFF", "days", flt.get("days"), "trades", panel["n"], "open", bool(panel["open"]))
    try:
        nsent = dispatch(panel, STATE)
        print("h1trend alerts", len(nsent))
    except Exception:
        print("h1trend alerts skipped")


if __name__ == "__main__":
    main()
