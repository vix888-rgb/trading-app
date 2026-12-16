#!/usr/bin/env python3
"""Publish delayed Yahoo candles and the free economic calendar for /engine/.

No API key. Crypto and tokenized gold are loaded live in the browser from
Binance; this job covers FX, silver, and index futures, plus Yahoo fallbacks
for gold and EUR. Files land in engine/data and are copied to GitHub Pages
with the rest of the site.

A bar is marked forming when its window has not ended. The page does not
turn a forming bar into a signal.
"""
import json, os, time, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "engine", "data")
NY = ZoneInfo("America/New_York")
UA = {"User-Agent": "Mozilla/5.0"}
CAL_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"

# id, yahoo symbol, kind, asset, decimals, pip-ish rounding
SERIES = [
    ("USDJPY", "JPY=X", "delayed", "fx", 3),
    ("USDCHF", "CHF=X", "delayed", "fx", 5),
    ("EURCHF", "EURCHF=X", "delayed", "fx", 5),
    ("GBPUSD", "GBPUSD=X", "delayed", "fx", 5),
    ("XAGUSD", "SI=F", "delayed", "metal", 3),
    ("US100", "NQ=F", "delayed", "index", 2),
    ("US30", "YM=F", "delayed", "index", 2),
    ("XAUUSD", "GC=F", "fallback", "metal", 2),
    ("EURUSD", "EURUSD=X", "fallback", "fx", 5),
]

RANGES = {
    "1m": ("1m", "7d", 10000),
    "5m": ("5m", "60d", 20000),
    "15m": ("15m", "60d", 8000),
    "1h": ("60m", "2y", 18000),
    "1D": ("1d", "10y", 4000),
}
TF_MS = {"1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1D": 86_400_000}


def get(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def closed_market(ms, asset):
    if asset == "index":
        return False
    dt = datetime.fromtimestamp(ms / 1000, NY)
    wd = dt.weekday()
    minutes = dt.hour * 60 + dt.minute
    sunday_open = 18 * 60 if asset == "metal" else 17 * 60
    if wd == 4 and minutes >= 17 * 60:
        return True
    if wd == 5:
        return True
    if wd == 6 and minutes < sunday_open:
        return True
    return False


def clean(rows, asset, decimals):
    out = []
    seen = set()
    for t, o, h, l, c, v in rows:
        if t in seen:
            continue
        if not all(_finite(x) for x in (o, h, l, c)):
            continue
        if h < l or o <= 0 or c <= 0:
            continue
        if closed_market(t, asset):
            continue
        seen.add(t)
        out.append([
            int(t),
            round(float(o), decimals),
            round(float(h), decimals),
            round(float(l), decimals),
            round(float(c), decimals),
            int(v or 0),
        ])
    out.sort(key=lambda r: r[0])
    return out


def _finite(x):
    return isinstance(x, (int, float)) and x == x and x not in (float("inf"), float("-inf"))


def yahoo(symbol, interval, rng):
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        f"{symbol}?interval={interval}&range={rng}&includePrePost=true"
    )
    doc = get(url)
    err = doc.get("chart", {}).get("error")
    if err:
        raise RuntimeError(str(err)[:160])
    result = doc["chart"]["result"][0]
    stamps = result.get("timestamp") or []
    quote = result["indicators"]["quote"][0]
    rows = []
    for i, sec in enumerate(stamps):
        o, h, l, c = quote["open"][i], quote["high"][i], quote["low"][i], quote["close"][i]
        vol = (quote.get("volume") or [None])[i] if quote.get("volume") else 0
        if None in (o, h, l, c):
            continue
        rows.append((int(sec) * 1000, o, h, l, c, vol or 0))
    meta = result.get("meta") or {}
    price = meta.get("regularMarketPrice")
    return rows, price


def resample_4h(hourly, now):
    step = TF_MS["4h"]
    buckets = {}
    for row in hourly:
        start = row[0] - (row[0] % step)
        buckets.setdefault(start, []).append(row)
    out = []
    for start in sorted(buckets):
        if start + step > now:
            continue
        rows = buckets[start]
        last_hour = start + 3 * TF_MS["1h"]
        have_last = any(r[0] == last_hour for r in rows)
        if not have_last and len(rows) < 3:
            continue
        out.append([
            start,
            rows[0][1],
            max(r[2] for r in rows),
            min(r[3] for r in rows),
            rows[-1][4],
            sum(r[5] for r in rows),
        ])
    return out


def split_forming(bars, tf, now):
    if not bars:
        return bars, False
    if bars[-1][0] + TF_MS[tf] > now:
        return bars, True
    return bars, False


def write_json(path, doc):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    os.replace(tmp, path)


def load_old():
    path = os.path.join(OUT, "index.json")
    if not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return {}


def publish():
    os.makedirs(OUT, exist_ok=True)
    now = int(time.time() * 1000)
    old = load_old()
    old_series = (old.get("series") or {})
    series = {}
    quotes = {}
    errors = []
    for sid, code, kind, asset, decimals in SERIES:
        entry = {
            "vendor": "Yahoo Finance",
            "code": code,
            "kind": kind,
            "asset": asset,
            "note": (
                "Yahoo futures, delayed, not cash/spot."
                if asset in ("metal", "index") and code.endswith("=F")
                else "Yahoo mid price, delayed about 30 minutes."
            ),
            "tfs": {},
        }
        hourly = None
        for tf, (interval, rng, cap) in RANGES.items():
            try:
                rows, price = yahoo(code, interval, rng)
                if price:
                    quotes[sid] = round(float(price), decimals)
                bars = clean(rows, asset, decimals)[-cap:]
                if tf == "1h":
                    hourly = bars
                if len(bars) < 20:
                    raise RuntimeError(f"short {tf} history ({len(bars)})")
                bars, forming = split_forming(bars, tf, now)
                name = f"{sid}_{tf}.json"
                write_json(os.path.join(OUT, name), {"tf": tf, "tfMs": TF_MS[tf], "forming": forming, "bars": bars})
                entry["tfs"][tf] = {
                    "file": name, "bars": len(bars), "start": bars[0][0], "end": bars[-1][0], "forming": forming,
                }
                time.sleep(0.15)
            except Exception as exc:
                errors.append(f"{sid} {tf}: {exc}")
                prev = ((old_series.get(sid) or {}).get("tfs") or {}).get(tf)
                if prev and os.path.exists(os.path.join(OUT, prev.get("file", ""))):
                    entry["tfs"][tf] = prev
        if hourly:
            try:
                bars = resample_4h(hourly, now)
                bars = clean(bars, asset, decimals)
                if len(bars) >= 20:
                    name = f"{sid}_4h.json"
                    write_json(os.path.join(OUT, name), {"tf": "4h", "tfMs": TF_MS["4h"], "forming": False, "bars": bars})
                    entry["tfs"]["4h"] = {"file": name, "bars": len(bars), "start": bars[0][0], "end": bars[-1][0], "forming": False}
            except Exception as exc:
                errors.append(f"{sid} 4h: {exc}")
        if entry["tfs"]:
            series[sid] = entry
    calendar = []
    try:
        calendar = get(CAL_URL)
        if not isinstance(calendar, list):
            calendar = []
    except Exception as exc:
        errors.append(f"calendar: {exc}")
        calendar = old.get("calendar") or []
    doc = {
        "generatedAt": now,
        "calendarSource": "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
        "calendarNote": "Forex Factory week via faireconomy.media. Titles are English. Coverage is this week only.",
        "calendar": calendar,
        "quotes": quotes,
        "series": series,
        "errors": errors,
    }
    write_json(os.path.join(OUT, "index.json"), doc)
    print(f"published {len(series)} symbols, calendar {len(calendar)}, errors {len(errors)}")
    for err in errors:
        print(" ", err)


if __name__ == "__main__":
    publish()
