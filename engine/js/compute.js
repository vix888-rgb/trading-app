// Closed-bar market structure, signals, and backtest.
//
// Nothing here reads a candle that has not closed, except an optional live
// entry bar whose OPEN is already fixed. Pivot swings are used only after
// `right` bars have closed. A signal is stamped on the bar that confirms it,
// never on an earlier bar. Exits that print on a forming entry candle stay,
// because a candle's high only rises and its low only falls.
//
// Trade assumptions (also shown in the app):
// - Entry is the next candle's open, worsened by the symbol spread.
// - Stop is beyond the protected swing (the latest confirmed swing against the trade).
// - TP1/TP2/TP3 are Fibonacci extensions of that swing: origin = protected swing,
//   1.0 = the broken swing, then 1.618 / 2.0 / 2.618 (configurable).
// - One position at a time. If stop and target print on the same candle, the stop wins.
// - Still open after 80 closed candles: expired at that close.
// - Win = target hit before the stop. Expired trades count in R, not as wins.

import { TF_MS, positionSize } from "./symbols.js";

export const PIVOT = 3;
export const ALIGN_BARS = 3;
export const WARMUP = 30;
export const MAX_HOLD = 80;
export const TRAIL_ATR = 10;
export const TRAIL_MULT = 2.4;

export const SESSIONS = {
  asia: [0, 8],
  london: [7, 16],
  ny: [12, 21],
};

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  weekday: "short",
});

function pad(n) { return String(n).padStart(2, "0"); }

export function nyParts(ms) {
  const parts = nyFmt.formatToParts(new Date(ms));
  const g = (t) => parts.find((p) => p.type === t)?.value;
  let hour = Number(g("hour"));
  if (hour === 24) hour = 0;
  return {
    year: Number(g("year")),
    month: Number(g("month")),
    day: Number(g("day")),
    hour,
    minute: Number(g("minute")),
    weekday: g("weekday"),
  };
}

function addDays(y, m, d, n) {
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
}

export function forexDayId(ms) {
  const p = nyParts(ms);
  let y = p.year, m = p.month, d = p.day;
  if (p.hour >= 17) [y, m, d] = addDays(y, m, d, 1);
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function weekId(dayId) {
  const [y, m, d] = dayId.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = dt.getUTCDay();
  const delta = wd === 0 ? -6 : 1 - wd;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function shiftDay(dayId, n) {
  const [y, m, d] = dayId.split("-").map(Number);
  const [yy, mm, dd] = addDays(y, m, d, n);
  return `${yy}-${pad(mm)}-${pad(dd)}`;
}

export function ema(values, n) {
  const out = new Array(values.length).fill(null);
  if (n < 1) return out;
  const k = 2 / (n + 1);
  let sum = 0;
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) { out[i] = prev; continue; }
    if (prev == null) {
      sum += v;
      if (i === n - 1) { prev = sum / n; out[i] = prev; }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

export function atr(bars, n = 14) {
  const out = new Array(bars.length).fill(null);
  if (!bars.length) return out;
  let prevClose = bars[0].c;
  let seed = 0;
  let prev = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tr = i === 0
      ? b.h - b.l
      : Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
    prevClose = b.c;
    if (i < n) {
      seed += tr;
      if (i === n - 1) { prev = seed / n; out[i] = prev; }
    } else {
      prev = (prev * (n - 1) + tr) / n;
      out[i] = prev;
    }
  }
  return out;
}

export function smartTrail(bars, atrArr, mult = TRAIL_MULT) {
  const trail = new Array(bars.length).fill(null);
  const dir = new Array(bars.length).fill(0);
  let up = null;
  let dn = null;
  let d = 0;
  for (let i = 0; i < bars.length; i++) {
    const a = atrArr[i];
    if (a == null) continue;
    const c = bars[i].c;
    const nup = c - mult * a;
    const ndn = c + mult * a;
    if (d === 0) {
      up = nup; dn = ndn; d = 1;
    } else if (d === 1) {
      up = Math.max(nup, up);
      if (c < up) { d = -1; dn = ndn; }
      else dn = ndn;
    } else {
      dn = Math.min(ndn, dn);
      if (c > dn) { d = 1; up = nup; }
      else up = nup;
    }
    dir[i] = d;
    trail[i] = d === 1 ? up : dn;
  }
  return { trail, dir };
}

export function vwap(bars) {
  const out = new Array(bars.length).fill(null);
  const hasVol = bars.some((b) => b.v > 0);
  let day = null;
  let pv = 0;
  let vv = 0;
  let tpSum = 0;
  let n = 0;
  let last = null;
  for (let i = 0; i < bars.length; i++) {
    const id = forexDayId(bars[i].t);
    if (id !== day) { day = id; pv = 0; vv = 0; tpSum = 0; n = 0; last = null; }
    const tp = (bars[i].h + bars[i].l + bars[i].c) / 3;
    if (hasVol) {
      const v = bars[i].v || 0;
      if (v > 0) { pv += tp * v; vv += v; last = pv / vv; }
      out[i] = last;
    } else {
      tpSum += tp; n += 1; out[i] = tpSum / n;
    }
  }
  return { values: out, equalWeight: !hasVol };
}

export function pivotSwings(bars, len = PIVOT) {
  const highs = [];
  const lows = [];
  for (let i = len; i < bars.length - len; i++) {
    let isH = true;
    let isL = true;
    const hi = bars[i].h;
    const lo = bars[i].l;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (bars[j].h >= hi) isH = false;
      if (bars[j].l <= lo) isL = false;
      if (!isH && !isL) break;
    }
    if (isH) highs.push({ i, price: hi, confirm: i + len });
    if (isL) lows.push({ i, price: lo, confirm: i + len });
  }
  return { highs, lows };
}

export function structureEvents(bars, swings, atrArr) {
  const { highs, lows } = swings;
  const events = [];
  let hi = 0;
  let lo = 0;
  let trend = 0;
  let activeHigh = null;
  let activeLow = null;
  for (let i = 1; i < bars.length; i++) {
    while (hi < highs.length && highs[hi].confirm <= i) {
      const p = highs[hi++];
      activeHigh = { i: p.i, price: p.price, confirm: p.confirm, broken: false };
    }
    while (lo < lows.length && lows[lo].confirm <= i) {
      const p = lows[lo++];
      activeLow = { i: p.i, price: p.price, confirm: p.confirm, broken: false };
    }
    const a = atrArr[i];
    if (a == null) continue;
    const minBreak = a * 0.05;
    const c = bars[i].c;
    const prev = bars[i - 1].c;
    if (activeHigh && !activeHigh.broken && c > activeHigh.price + minBreak) {
      const fresh = prev <= activeHigh.price;
      const just = activeHigh.confirm === i;
      if (fresh || just) {
        let kind = trend < 0 ? "CHoCH" : "BOS";
        const body = Math.abs(bars[i].c - bars[i].o);
        if (kind === "CHoCH" && body >= a) kind = "CHoCH+";
        events.push({
          i, dir: 1, kind,
          swing: activeHigh.price,
          swingIndex: activeHigh.i,
          protected: activeLow ? { i: activeLow.i, price: activeLow.price } : null,
        });
        activeHigh.broken = true;
        trend = 1;
      }
    }
    if (activeLow && !activeLow.broken && c < activeLow.price - minBreak) {
      const fresh = prev >= activeLow.price;
      const just = activeLow.confirm === i;
      if (fresh || just) {
        let kind = trend > 0 ? "CHoCH" : "BOS";
        const body = Math.abs(bars[i].c - bars[i].o);
        if (kind === "CHoCH" && body >= a) kind = "CHoCH+";
        events.push({
          i, dir: -1, kind,
          swing: activeLow.price,
          swingIndex: activeLow.i,
          protected: activeHigh ? { i: activeHigh.i, price: activeHigh.price } : null,
        });
        activeLow.broken = true;
        trend = -1;
      }
    }
  }
  return events;
}

export function fairValueGaps(bars) {
  const gaps = [];
  for (let i = 2; i < bars.length; i++) {
    const a = bars[i - 2];
    const c = bars[i];
    if (c.l > a.h) gaps.push({ i, dir: 1, top: c.l, bottom: a.h, filled: null });
    else if (c.h < a.l) gaps.push({ i, dir: -1, top: a.l, bottom: c.h, filled: null });
  }
  for (const g of gaps) {
    for (let j = g.i + 1; j < bars.length; j++) {
      if (g.dir === 1 && bars[j].l <= g.bottom) { g.filled = j; break; }
      if (g.dir === -1 && bars[j].h >= g.top) { g.filled = j; break; }
    }
  }
  return gaps;
}

export function orderBlocks(bars, events) {
  const obs = [];
  for (const ev of events) {
    const stop = Math.max(0, ev.i - 30);
    let found = null;
    for (let j = ev.i - 1; j >= stop; j--) {
      const b = bars[j];
      if (ev.dir === 1 && b.c < b.o) { found = j; break; }
      if (ev.dir === -1 && b.c > b.o) { found = j; break; }
    }
    if (found == null) continue;
    const b = bars[found];
    obs.push({ i: found, dir: ev.dir, top: b.h, bottom: b.l, mitigated: null, eventIndex: ev.i });
  }
  for (const ob of obs) {
    for (let j = ob.eventIndex; j < bars.length; j++) {
      if (ob.dir === 1 && bars[j].c < ob.bottom) { ob.mitigated = j; break; }
      if (ob.dir === -1 && bars[j].c > ob.top) { ob.mitigated = j; break; }
    }
  }
  return obs;
}

export function liquiditySweeps(bars, swings, atrArr) {
  const highs = swings.highs;
  const lows = swings.lows;
  const out = [];
  let hi = 0;
  let lo = 0;
  const seenH = [];
  const seenL = [];
  for (let i = 1; i < bars.length; i++) {
    while (hi < highs.length && highs[hi].confirm < i) seenH.push(highs[hi++]);
    while (lo < lows.length && lows[lo].confirm < i) seenL.push(lows[lo++]);
    const a = atrArr[i] || 0;
    const pad = Math.max(a * 0.02, 0);
    const b = bars[i];
    let swingH = null;
    for (let k = seenH.length - 1; k >= 0; k--) {
      const p = seenH[k];
      if (i - p.i > 48) break;
      if (b.h > p.price + pad && b.c < p.price) { swingH = p; break; }
    }
    if (swingH) out.push({ i, dir: -1, price: swingH.price, swingIndex: swingH.i });
    let swingL = null;
    for (let k = seenL.length - 1; k >= 0; k--) {
      const p = seenL[k];
      if (i - p.i > 48) break;
      if (b.l < p.price - pad && b.c > p.price) { swingL = p; break; }
    }
    if (swingL) out.push({ i, dir: 1, price: swingL.price, swingIndex: swingL.i });
  }
  return out;
}

function recentSweepIndex(sweeps, n) {
  const recent = { 1: new Array(n).fill(-1), "-1": new Array(n).fill(-1) };
  const last = { 1: -1, "-1": -1 };
  let s = 0;
  for (let i = 0; i < n; i++) {
    while (s < sweeps.length && sweeps[s].i <= i) {
      last[sweeps[s].dir] = sweeps[s].i;
      s++;
    }
    recent[1][i] = last[1];
    recent["-1"][i] = last["-1"];
  }
  return recent;
}

export function sessionBoxes(bars, tfMs) {
  if (tfMs > TF_MS["1h"]) return [];
  const groups = new Map();
  for (const b of bars) {
    const d = new Date(b.t);
    const key = d.toISOString().slice(0, 10);
    const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
    for (const [name, span] of Object.entries(SESSIONS)) {
      if (hour < span[0] || hour >= span[1]) continue;
      const k = `${key}|${name}`;
      let g = groups.get(k);
      if (!g) g = { name, day: key, start: b.t, end: b.t + tfMs, high: b.h, low: b.l };
      else {
        g.end = b.t + tfMs;
        g.high = Math.max(g.high, b.h);
        g.low = Math.min(g.low, b.l);
        g.start = Math.min(g.start, b.t);
      }
      groups.set(k, g);
    }
  }
  return [...groups.values()];
}

export function periodLevels(bars, tfMs) {
  const empty = { pdh: null, pdl: null, mondayHigh: null, mondayLow: null, pwh: null, pwl: null, pmh: null, pml: null, h4h: null, h4l: null };
  if (bars.length < 2) return empty;
  const days = new Map();
  const weeks = new Map();
  const months = new Map();
  for (const b of bars) {
    const id = forexDayId(b.t);
    bump(days, id, b);
    bump(weeks, weekId(id), b);
    bump(months, id.slice(0, 7), b);
  }
  const lastId = forexDayId(bars[bars.length - 1].t);
  const dayKeys = [...days.keys()].sort();
  const di = dayKeys.indexOf(lastId);
  const prevDay = di > 0 ? days.get(dayKeys[di - 1]) : null;
  const mondayKey = weekId(lastId);
  let monday = null;
  if (days.has(mondayKey) && mondayKey !== lastId) monday = days.get(mondayKey);
  else monday = days.get(shiftDay(mondayKey, -7)) || null;
  const weekKeys = [...weeks.keys()].sort();
  const wi = weekKeys.indexOf(weekId(lastId));
  const prevWeek = wi > 0 ? weeks.get(weekKeys[wi - 1]) : null;
  const monthKeys = [...months.keys()].sort();
  const month = lastId.slice(0, 7);
  const mi = monthKeys.indexOf(month);
  const prevMonth = mi > 0 ? months.get(monthKeys[mi - 1]) : null;
  let h4 = null;
  if (tfMs <= TF_MS["4h"]) {
    const step = TF_MS["4h"];
    const lastClose = bars[bars.length - 1].t + tfMs;
    const start = Math.floor(lastClose / step) * step - step;
    let high = -Infinity;
    let low = Infinity;
    let n = 0;
    for (const b of bars) {
      if (b.t < start || b.t >= start + step) continue;
      high = Math.max(high, b.h);
      low = Math.min(low, b.l);
      n++;
    }
    if (n > 0) h4 = { high, low };
  }
  return {
    pdh: prevDay ? prevDay.high : null,
    pdl: prevDay ? prevDay.low : null,
    mondayHigh: monday ? monday.high : null,
    mondayLow: monday ? monday.low : null,
    pwh: prevWeek ? prevWeek.high : null,
    pwl: prevWeek ? prevWeek.low : null,
    pmh: prevMonth ? prevMonth.high : null,
    pml: prevMonth ? prevMonth.low : null,
    h4h: h4 ? h4.high : null,
    h4l: h4 ? h4.low : null,
  };
}

function bump(map, key, b) {
  let g = map.get(key);
  if (!g) g = { high: b.h, low: b.l };
  else { g.high = Math.max(g.high, b.h); g.low = Math.min(g.low, b.l); }
  map.set(key, g);
}

export function dealingRange(swings) {
  const h = swings.highs.length ? swings.highs[swings.highs.length - 1] : null;
  const l = swings.lows.length ? swings.lows[swings.lows.length - 1] : null;
  if (!h || !l || h.price <= l.price) return null;
  return {
    high: h.price,
    low: l.price,
    eq: (h.price + l.price) / 2,
    from: Math.min(h.i, l.i),
  };
}

export function supportResistance(bars, swings, atrLast) {
  if (!bars.length) return { resistance: [], support: [] };
  const price = bars[bars.length - 1].c;
  const tol = Math.max((atrLast || 0) * 0.25, price * 0.0008);
  const points = [
    ...swings.highs.map((p) => ({ price: p.price, i: p.i })),
    ...swings.lows.map((p) => ({ price: p.price, i: p.i })),
  ].sort((a, b) => a.price - b.price);
  const zones = [];
  for (const p of points) {
    const z = zones[zones.length - 1];
    if (z && Math.abs(p.price - z.mid) <= tol) {
      z.prices.push(p.price);
      z.touches += 1;
      z.last = Math.max(z.last, p.i);
      z.mid = z.prices.reduce((s, x) => s + x, 0) / z.prices.length;
      z.low = Math.min(z.low, p.price);
      z.high = Math.max(z.high, p.price);
    } else {
      zones.push({ mid: p.price, low: p.price, high: p.price, prices: [p.price], touches: 1, last: p.i });
    }
  }
  const resistance = zones.filter((z) => z.mid > price).sort((a, b) => a.mid - b.mid).slice(0, 4);
  const support = zones.filter((z) => z.mid < price).sort((a, b) => b.mid - a.mid).slice(0, 4);
  return { resistance, support };
}

export function biasPoints(bars, tfMs) {
  if (!bars || bars.length < 40) return [];
  const nFast = bars.length >= 220 ? 50 : 20;
  const nSlow = bars.length >= 220 ? 200 : 50;
  const closes = bars.map((b) => b.c);
  const fast = ema(closes, nFast);
  const slow = ema(closes, nSlow);
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    if (fast[i] == null || slow[i] == null) continue;
    let bias = 0;
    if (bars[i].c > fast[i] && fast[i] > slow[i]) bias = 1;
    else if (bars[i].c < fast[i] && fast[i] < slow[i]) bias = -1;
    out.push({ closeT: bars[i].t + tfMs, bias });
  }
  return out;
}

export function biasAt(points, time) {
  if (!points || !points.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  let ans = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].closeT <= time) { ans = points[mid].bias; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

export function trendOf(bars) {
  if (!bars || bars.length < 40) return 0;
  const points = biasPoints(bars, TF_MS["1h"]);
  const last = points.length ? points[points.length - 1].bias : 0;
  return last;
}

export function resampleWeekly(dailyBars) {
  if (!dailyBars || !dailyBars.length) return [];
  const buckets = new Map();
  for (const b of dailyBars) {
    const d = new Date(b.t);
    const wd = d.getUTCDay();
    const delta = wd === 0 ? 6 : wd - 1;
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - delta);
    if (!buckets.has(start)) buckets.set(start, []);
    buckets.get(start).push(b);
  }
  const now = Date.now();
  const out = [];
  for (const [start, rows] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    if (start + TF_MS["1W"] > now) continue;
    out.push({
      t: start,
      o: rows[0].o,
      h: Math.max(...rows.map((r) => r.h)),
      l: Math.min(...rows.map((r) => r.l)),
      c: rows[rows.length - 1].c,
      v: rows.reduce((s, r) => s + (r.v || 0), 0),
    });
  }
  return out;
}

export function prepare(bars, tf, aux = {}) {
  const tfMs = TF_MS[tf];
  const atr14 = atr(bars, 14);
  const atrTrail = atr(bars, TRAIL_ATR);
  const trail = smartTrail(bars, atrTrail, TRAIL_MULT);
  const swings = pivotSwings(bars, PIVOT);
  const events = structureEvents(bars, swings, atr14);
  const sweeps = liquiditySweeps(bars, swings, atr14);
  const gaps = fairValueGaps(bars);
  const obs = orderBlocks(bars, events);
  const levels = periodLevels(bars, tfMs);
  const range = dealingRange(swings);
  const boxes = sessionBoxes(bars, tfMs);
  const closes = bars.map((b) => b.c);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const vw = vwap(bars);
  const htf = {};
  for (const [name, series] of Object.entries(aux.htf || {})) {
    if (series && series.length) htf[name] = biasPoints(series, TF_MS[name] || TF_MS["1D"]);
  }
  const zones = supportResistance(bars, swings, atr14[atr14.length - 1]);
  return {
    bars, tf, tfMs, atr14, atrTrail, trail, swings, events, sweeps, gaps, obs, levels, range, boxes,
    ema50, ema200, vwap: vw.values, vwapEqual: vw.equalWeight, htf, zones,
    news: aux.news || [], ccy: aux.ccy || ["USD"],
    recentSweep: recentSweepIndex(sweeps, bars.length),
  };
}

function rrOf(dir, entry, sl, tp) {
  const risk = dir === 1 ? entry - sl : sl - entry;
  if (!(risk > 0)) return null;
  const reward = dir === 1 ? tp - entry : entry - tp;
  return reward / risk;
}

function makeSignal(prep, ev, i, opt) {
  const { bars, atr14 } = prep;
  const dir = ev.dir;
  const prot = ev.protected;
  if (!prot) return null;
  const origin = prot.price;
  const broken = ev.swing;
  const range = dir === 1 ? broken - origin : origin - broken;
  if (!(range > 0)) return null;
  const a = atr14[i];
  if (a == null) return null;
  const buf = Math.max((opt.spec?.pipSize || 0) * 2, a * 0.08);
  const sl = dir === 1 ? origin - buf : origin + buf;
  const spread = opt.spread ?? opt.spec?.spread ?? 0;
  let entry = null;
  let entryIndex = i + 1;
  let pending = false;
  if (entryIndex < bars.length) {
    entry = bars[entryIndex].o;
  } else if (opt.liveBar) {
    entry = opt.liveBar.o;
    pending = true;
  } else {
    return {
      id: `${prep.tf}:${bars[ev.i].t}:${dir}:${i}`,
      i, eventIndex: ev.i, lag: i - ev.i, dir, kind: ev.kind,
      time: bars[i].t, eventTime: bars[ev.i].t, entryIndex,
      entry: null, sl, tps: [], tp: null, rr: null, validTarget: false,
      pending: true, waiting: true, origin, broken, slPips: null, lots: null,
      notional: null, pipValue: null, approx: false, spread,
    };
  }
  entry = dir === 1 ? entry + spread : entry - spread;
  const risk = dir === 1 ? entry - sl : sl - entry;
  if (!(risk > 0)) return null;
  if (risk < spread * 2) return null;
  const fibs = (opt.fibs && opt.fibs.length ? opt.fibs : [1.618, 2, 2.618]).map(Number);
  const tps = fibs.map((ratio) => {
    const price = dir === 1 ? origin + ratio * range : origin - ratio * range;
    const rr = rrOf(dir, entry, sl, price);
    return { ratio, price, rr, passed: rr == null || rr <= 0 };
  });
  const targetKey = opt.target || "tp1";
  const idx = targetKey === "tp3" ? 2 : targetKey === "tp2" ? 1 : 0;
  const chosen = tps[Math.min(idx, tps.length - 1)];
  const validTarget = !!(chosen && chosen.rr != null && chosen.rr > 0);
  const price = opt.price || entry;
  const size = opt.spec ? positionSize(opt.spec, {
    entry, sl, riskUsd: opt.riskUsd, price, usdchf: opt.usdchf, eurusd: opt.eurusd,
  }) : null;
  return {
    id: `${prep.tf}:${bars[ev.i].t}:${dir}:${i}`,
    i,
    eventIndex: ev.i,
    lag: i - ev.i,
    dir,
    kind: ev.kind,
    time: bars[i].t,
    eventTime: bars[ev.i].t,
    entryIndex,
    entry,
    sl,
    tps,
    tp: validTarget ? chosen.price : null,
    rr: validTarget ? chosen.rr : null,
    validTarget,
    pending,
    origin,
    broken,
    slPips: size ? size.slPips : Math.abs(entry - sl) / (opt.spec?.pipSize || 1),
    lots: size ? size.lots : null,
    notional: size ? size.notional : null,
    pipValue: size ? size.pipValue : null,
    approx: size ? size.approx : false,
    spread,
  };
}

export function buildSignals(prep, opt = {}) {
  const { bars, trail, events } = prep;
  const signals = [];
  let pending = null;
  let e = 0;
  for (let i = 0; i < bars.length; i++) {
    while (e < events.length && events[e].i === i) pending = events[e++];
    if (!pending) continue;
    if (i < WARMUP) continue;
    if (i - pending.i > ALIGN_BARS) { pending = null; continue; }
    if (trail.dir[i] !== pending.dir) continue;
    if (pending.dir === 1 && bars[i].c <= pending.swing) continue;
    if (pending.dir === -1 && bars[i].c >= pending.swing) continue;
    const sig = makeSignal(prep, pending, i, opt);
    pending = null;
    if (sig) signals.push(sig);
  }
  return signals;
}

function median(values) {
  const a = values.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function newsBlocks(events, ccys, windowMin) {
  const set = new Set(ccys || []);
  const blocks = [];
  for (const e of events || []) {
    if (e.impact !== "High") continue;
    if (set.size && !set.has(e.country)) continue;
    const t = Date.parse(e.date);
    if (!Number.isFinite(t)) continue;
    const w = (windowMin || 30) * 60_000;
    blocks.push({ t, from: t - w, to: t + w, title: e.title, country: e.country });
  }
  blocks.sort((a, b) => a.t - b.t);
  return blocks;
}

export function calendarSpan(events) {
  const times = (events || []).map((e) => Date.parse(e.date)).filter(Number.isFinite);
  if (!times.length) return null;
  return { from: Math.min(...times) - 12 * 3600_000, to: Math.max(...times) + 12 * 3600_000 };
}

function htfDecision(prep, sig) {
  const time = sig.time + prep.tfMs;
  const names = Object.keys(prep.htf || {});
  const biases = [];
  for (const name of names) {
    const b = biasAt(prep.htf[name], time);
    if (b != null) biases.push(b);
  }
  if (!biases.length) return false;
  if (biases.some((b) => b === -sig.dir)) return false;
  return biases.some((b) => b === sig.dir);
}

function sessionOk(sig, filters) {
  const d = new Date(sig.time);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const enabled = filters.sessions || { london: true, ny: true, asia: false };
  let any = false;
  for (const [name, span] of Object.entries(SESSIONS)) {
    if (!enabled[name]) continue;
    any = true;
    if (hour >= span[0] && hour < span[1]) return true;
  }
  return !any ? false : false;
}

function compressed(prep, i, filters) {
  // The bars before the signal, not the break candle itself.
  const look = filters.compLookback || 10;
  const mult = filters.compMult ?? 2;
  const a = prep.atr14[i];
  if (a == null || i < look) return true;
  let hi = -Infinity;
  let lo = Infinity;
  for (let k = i - look; k < i; k++) {
    hi = Math.max(hi, prep.bars[k].h);
    lo = Math.min(lo, prep.bars[k].l);
  }
  return hi - lo < mult * a;
}

function atrOk(prep, i, filters, pipSize) {
  const a = prep.atr14[i];
  if (a == null) return false;
  if (filters.atrMode === "pip") {
    const pips = a / pipSize;
    return pips >= (filters.atrMinPip ?? 0) && pips <= (filters.atrMaxPip ?? Infinity);
  }
  const from = Math.max(0, i - 99);
  const med = median(prep.atr14.slice(from, i + 1));
  if (!(med > 0)) return false;
  const rel = a / med;
  return rel >= (filters.atrMinRel ?? 0.55) && rel <= (filters.atrMaxRel ?? 3);
}

function sweepOk(prep, sig, lookback) {
  const last = prep.recentSweep[sig.dir]?.[sig.i];
  if (last == null || last < 0) return false;
  return sig.i - last <= lookback && sig.i - last >= 0;
}

function fvgOk(prep, sig) {
  const i = sig.i;
  const b = prep.bars[i];
  const p = prep.bars[i - 1];
  for (const g of prep.gaps) {
    if (g.i > i) break;
    if (g.dir !== sig.dir) continue;
    if (g.filled != null && g.filled <= i) continue;
    if (g.i >= i - 2) return true;
    if (b.h >= g.bottom && b.l <= g.top) return true;
    if (p && p.h >= g.bottom && p.l <= g.top) return true;
  }
  return false;
}

function overlapsNews(blocks, bar, tfMs) {
  const a = bar.t;
  const b = bar.t + tfMs;
  for (const blk of blocks) {
    if (blk.from > b) break;
    if (a <= blk.to && b >= blk.from) return true;
  }
  return false;
}

export function signalPasses(prep, sig, filters) {
  const failed = [];
  if (filters.htf && !htfDecision(prep, sig)) failed.push("htf");
  if (filters.session && !sessionOk(sig, filters)) failed.push("session");
  if (filters.news) {
    const span = calendarSpan(prep.news);
    if (span && sig.time >= span.from && sig.time <= span.to) {
      const blocks = newsBlocks(prep.news, prep.ccy, filters.newsMin || 30);
      if (overlapsNews(blocks, prep.bars[sig.i], prep.tfMs)) failed.push("news");
    }
  }
  if (filters.atr && !atrOk(prep, sig.i, filters, filters.pipSize || 1)) failed.push("atr");
  if (filters.compression && compressed(prep, sig.i, filters)) failed.push("compression");
  if (filters.sweep && !sweepOk(prep, sig, filters.sweepLookback || 12)) failed.push("sweep");
  if (filters.strong && !(htfDecision(prep, sig) && (sweepOk(prep, sig, filters.sweepLookback || 12) || fvgOk(prep, sig)))) {
    failed.push("strong");
  }
  if (!sig.waiting && !sig.validTarget) failed.push("target");
  if (!sig.waiting && filters.minrr && !(sig.rr >= (filters.minRR ?? 0.4))) failed.push("rr");
  return failed;
}

export function isStrong(prep, sig) {
  if (!sig || sig.waiting) return false;
  if (sig.kind === "CHoCH+") return true;
  return !!(htfDecision(prep, sig) && (sweepOk(prep, sig, 12) || fvgOk(prep, sig)));
}

export function applyFilters(prep, signals, filters) {
  return signals.filter((sig) => signalPasses(prep, sig, filters).length === 0);
}

function simulate(bars, dir, entry, sl, tp, fromIndex, liveBar) {
  const risk = dir === 1 ? entry - sl : sl - entry;
  const start = fromIndex;
  const last = bars.length - 1;
  const end = Math.min(last, start + MAX_HOLD - 1);
  const consider = [];
  for (let j = start; j <= end && j < bars.length; j++) consider.push({ bar: bars[j], index: j, live: false });
  if (start >= bars.length && liveBar) consider.push({ bar: liveBar, index: start, live: true });
  else if (liveBar && start === bars.length) consider.push({ bar: liveBar, index: start, live: true });

  for (let n = 0; n < consider.length; n++) {
    const { bar, index, live } = consider[n];
    const hit = touch(dir, bar, sl, tp);
    if (hit.sl && hit.tp) {
      const fill = dir === 1 ? Math.min(bar.o, sl) : Math.max(bar.o, sl);
      return done("loss", fill, index, risk, dir, entry, live && index === start);
    }
    if (hit.sl) {
      const fill = dir === 1 ? (bar.o < sl ? bar.o : sl) : (bar.o > sl ? bar.o : sl);
      return done("loss", fill, index, risk, dir, entry, false);
    }
    if (hit.tp) {
      const fill = dir === 1 ? (bar.o > tp ? bar.o : tp) : (bar.o < tp ? bar.o : tp);
      return done("win", fill, index, risk, dir, entry, false);
    }
    if (live) {
      const mark = bar.c;
      return { outcome: "open", exit: mark, index, r: (dir === 1 ? mark - entry : entry - mark) / risk, live: true };
    }
  }
  if (!consider.length) return null;
  const tail = consider[consider.length - 1];
  if (tail.index - start + 1 >= MAX_HOLD && !tail.live) {
    return done("expire", tail.bar.c, tail.index, risk, dir, entry, false);
  }
  const mark = tail.bar.c;
  return { outcome: "open", exit: mark, index: tail.index, r: (dir === 1 ? mark - entry : entry - mark) / risk, live: false };
}

function touch(dir, bar, sl, tp) {
  if (dir === 1) return { sl: bar.l <= sl, tp: bar.h >= tp };
  return { sl: bar.h >= sl, tp: bar.l <= tp };
}

function done(outcome, exit, index, risk, dir, entry, live) {
  const r = (dir === 1 ? exit - entry : entry - exit) / risk;
  return { outcome, exit, index, r, live: !!live };
}

export function backtest(signals, bars, liveBar) {
  const trades = [];
  let busyUntil = -1;
  for (const sig of signals) {
    if (!sig.validTarget || sig.tp == null) continue;
    if (sig.entryIndex <= busyUntil) {
      trades.push({ signal: sig, skipped: true, reason: "busy" });
      continue;
    }
    const sim = simulate(bars, sig.dir, sig.entry, sig.sl, sig.tp, sig.entryIndex, liveBar);
    if (!sim) continue;
    const trade = {
      signal: sig,
      skipped: false,
      outcome: sim.outcome,
      exit: sim.exit,
      exitIndex: sim.index,
      r: sim.r,
      entryTime: sig.entryIndex < bars.length ? bars[sig.entryIndex].t : (liveBar ? liveBar.t : sig.time),
      exitTime: sim.index < bars.length ? bars[sim.index].t : (liveBar ? liveBar.t : sig.time),
    };
    trades.push(trade);
    if (sim.outcome === "open") busyUntil = Number.POSITIVE_INFINITY;
    else busyUntil = sim.index;
  }
  return { trades, stats: statsOf(trades) };
}

export function statsOf(trades) {
  const taken = trades.filter((t) => !t.skipped);
  const closed = taken.filter((t) => t.outcome === "win" || t.outcome === "loss" || t.outcome === "expire");
  const wins = closed.filter((t) => t.outcome === "win");
  const losses = closed.filter((t) => t.outcome === "loss");
  const expired = closed.filter((t) => t.outcome === "expire");
  const open = taken.filter((t) => t.outcome === "open");
  let gp = 0;
  let gl = 0;
  let sum = 0;
  let eq = 0;
  let peak = 0;
  let maxDD = 0;
  for (const t of closed) {
    sum += t.r;
    if (t.r >= 0) gp += t.r;
    else gl += -t.r;
    eq += t.r;
    peak = Math.max(peak, eq);
    maxDD = Math.max(maxDD, peak - eq);
  }
  const n = closed.length;
  const pf = n === 0 ? null : gl === 0 ? (gp > 0 ? Infinity : 0) : gp / gl;
  return {
    n,
    wins: wins.length,
    losses: losses.length,
    expired: expired.length,
    open: open.length,
    skipped: trades.filter((t) => t.skipped).length,
    winRate: n ? wins.length / n : null,
    pf,
    avgR: n ? sum / n : null,
    netR: n ? sum : 0,
    maxDD,
    from: closed.length ? closed[0].entryTime : null,
    to: closed.length ? closed[closed.length - 1].exitTime : null,
  };
}

export function defaultFilters(pipSize = 1) {
  return {
    htf: false,
    session: false,
    sessions: { asia: false, london: true, ny: true },
    news: false,
    newsMin: 30,
    atr: false,
    atrMode: "rel",
    atrMinRel: 0.55,
    atrMaxRel: 3,
    atrMinPip: 5,
    atrMaxPip: 200,
    compression: false,
    compLookback: 10,
    compMult: 2,
    sweep: false,
    sweepLookback: 12,
    minrr: false,
    minRR: 0.4,
    strong: false,
    fibs: [1.618, 2, 2.618],
    target: "tp1",
    pipSize,
  };
}

export function filterPresets(base) {
  const off = defaultFilters(base.pipSize);
  const row = (id, patch) => ({
    id,
    filters: {
      ...off,
      ...patch,
      fibs: [...(base.fibs || off.fibs)],
      target: base.target || off.target,
      pipSize: base.pipSize,
      sessions: { ...(patch.sessions || base.sessions || off.sessions) },
    },
  });
  return [
    row("off", {}),
    row("htf", { htf: true }),
    row("session", { session: true }),
    row("news", { news: true, newsMin: base.newsMin }),
    row("atr", { atr: true, atrMode: base.atrMode, atrMinRel: base.atrMinRel, atrMaxRel: base.atrMaxRel, atrMinPip: base.atrMinPip, atrMaxPip: base.atrMaxPip }),
    row("compression", { compression: true, compLookback: base.compLookback, compMult: base.compMult }),
    row("sweep", { sweep: true, sweepLookback: base.sweepLookback }),
    row("rr", { minrr: true, minRR: base.minRR }),
    row("strong", { strong: true, sweepLookback: base.sweepLookback }),
    row("combo", { htf: true, sweep: true, minrr: true, compression: true, minRR: base.minRR, sweepLookback: base.sweepLookback, compLookback: base.compLookback, compMult: base.compMult }),
    row("all", {
      htf: true, session: true, news: true, atr: true, compression: true, sweep: true, minrr: true, strong: true,
      newsMin: base.newsMin, atrMode: base.atrMode, atrMinRel: base.atrMinRel, atrMaxRel: base.atrMaxRel,
      atrMinPip: base.atrMinPip, atrMaxPip: base.atrMaxPip, compLookback: base.compLookback, compMult: base.compMult,
      sweepLookback: base.sweepLookback, minRR: base.minRR, sessions: base.sessions,
    }),
  ];
}

export function pickBest(rows) {
  const ranked = (minN) => rows.filter((r) => r.stats && r.stats.n >= minN && r.stats.avgR != null);
  let pool = ranked(15);
  let bar = 15;
  if (!pool.length) { pool = ranked(8); bar = 8; }
  if (!pool.length) return { best: null, minN: bar, small: true };
  pool.sort((a, b) => b.stats.avgR - a.stats.avgR || (b.stats.pf === Infinity ? 1 : 0) - (a.stats.pf === Infinity ? 1 : 0));
  return { best: pool[0], minN: bar, small: false };
}

export function utcSessions(time) {
  const d = new Date(time);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const names = [];
  for (const [name, span] of Object.entries(SESSIONS)) {
    if (hour >= span[0] && hour < span[1]) names.push(name);
  }
  return names;
}
