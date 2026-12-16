import assert from "node:assert/strict";
import {
  forexDayId, periodLevels, prepare, buildSignals, applyFilters, backtest,
  defaultFilters, filterPresets, pickBest,
} from "../engine/js/compute.js";
import { getSymbol, TF_MS } from "../engine/js/symbols.js";

function bar(t, o, h, l, c) {
  return { t, o, h, l, c, v: 1 };
}

function testForexDay() {
  // 2026-12-16 is EST (UTC-5). 21:30 UTC = 16:30 NY (same forex day).
  // 22:30 UTC = 17:30 NY (rolls to the next forex day).
  const a = Date.parse("2026-12-16T21:30:00Z");
  const b = Date.parse("2026-12-16T22:30:00Z");
  assert.notEqual(forexDayId(a), forexDayId(b));
  assert.equal(forexDayId(b), "2026-12-17");
}

function testLevels() {
  const tf = TF_MS["1h"];
  // Wednesday 16 Dec 2026 15:00 UTC = 10:00 NY, forex day 2026-12-16.
  const t0 = Date.parse("2026-12-14T16:00:00Z"); // Monday forex day
  const bars = [];
  for (let i = 0; i < 48; i++) {
    const t = t0 + i * tf;
    const base = 100 + (i % 5);
    bars.push(bar(t, base, base + 2 + (i === 3 ? 10 : 0), base - 2 - (i === 4 ? 8 : 0), base + 0.4));
  }
  // Push into the next forex day so Monday/previous day exist.
  const later = Date.parse("2026-12-16T18:00:00Z");
  bars.push(bar(later, 110, 112, 108, 111));
  const lv = periodLevels(bars, tf);
  assert.ok(lv.pdh != null && lv.pdl != null, "PDH/PDL");
  assert.ok(lv.pdh > lv.pdl);
  assert.ok(lv.h4h != null && lv.h4l != null, "previous 4h");
}

function testGeometryAndRepaint() {
  const spec = getSymbol("BTCUSD");
  const bars = [];
  let price = 100;
  let t = Date.parse("2026-06-01T00:00:00Z");
  for (let i = 0; i < 180; i++) {
    const drift = Math.sin(i / 6) * 2;
    const wave = i > 80 && i < 90 ? -8 : i > 120 && i < 130 ? 10 : 0;
    price = 100 + drift + wave + i * 0.05;
    const o = price - 0.4;
    const c = price + 0.2;
    const h = Math.max(o, c) + 0.8;
    const l = Math.min(o, c) - 0.8;
    bars.push(bar(t, o, h, l, c));
    t += TF_MS["15m"];
  }
  const prep = prepare(bars, "15m");
  const opt = { spec, spread: spec.spread, fibs: [1.618, 2, 2.618], target: "tp1", riskUsd: 30 };
  const signals = buildSignals(prep, opt);
  for (const s of signals) {
    if (s.dir === 1) assert.ok(s.sl < s.entry, "buy stop below entry");
    else assert.ok(s.sl > s.entry, "sell stop above entry");
    const ratios = s.tps.map((x) => x.ratio);
    assert.deepEqual(ratios, [1.618, 2, 2.618]);
    if (s.dir === 1) assert.ok(s.tps[0].price < s.tps[1].price && s.tps[1].price < s.tps[2].price);
    else assert.ok(s.tps[0].price > s.tps[1].price && s.tps[1].price > s.tps[2].price);
  }
  const cut = bars.slice(0, -8);
  const prep2 = prepare(cut, "15m");
  const sig2 = buildSignals(prep2, opt);
  const limit = cut.length - 8;
  const a = signals.filter((s) => s.i < limit).map((s) => s.id);
  const b = sig2.filter((s) => s.i < limit).map((s) => s.id);
  assert.deepEqual(a, b, "signals inside the confirmed window do not repaint");
  const filters = defaultFilters(spec.pipSize);
  const all = applyFilters(prep, signals, filters);
  const swept = applyFilters(prep, signals, { ...filters, sweep: true });
  assert.ok(swept.length <= all.length);
  const bt = backtest(all, bars, null);
  for (const tr of bt.trades) {
    if (tr.skipped || tr.outcome === "open") continue;
    assert.ok(Number.isFinite(tr.r));
  }
  assert.ok(bt.stats.n >= 0);
}

async function klines(symbol, interval, total) {
  const pages = [];
  let end = null;
  let left = total;
  while (left > 0) {
    const limit = Math.min(1000, left);
    let url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    if (end) url += `&endTime=${end}`;
    const rows = await fetch(url).then((r) => r.json());
    if (!Array.isArray(rows) || !rows.length) break;
    pages.unshift(rows);
    end = rows[0][0] - 1;
    left -= rows.length;
    if (rows.length < limit) break;
  }
  const now = Date.now();
  const seen = new Set();
  const bars = [];
  for (const r of pages.flat()) {
    const ct = r[6];
    if (ct >= now) continue;
    if (seen.has(r[0])) continue;
    seen.add(r[0]);
    bars.push({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] });
  }
  bars.sort((a, b) => a.t - b.t);
  return bars;
}

function fmt(stats) {
  const pct = stats.winRate == null ? "—" : (stats.winRate * 100).toFixed(1) + "%";
  const pf = stats.pf == null ? "—" : stats.pf === Infinity ? "inf" : stats.pf.toFixed(2);
  const avg = stats.avgR == null ? "—" : stats.avgR.toFixed(3);
  const dd = stats.maxDD.toFixed(2);
  return `${String(stats.n).padStart(4)}  ${pct.padStart(6)}  ${pf.padStart(6)}  ${avg.padStart(7)}  ${dd.padStart(6)}  W${stats.wins}/L${stats.losses}/E${stats.expired}`;
}

async function runReal(label, spec, tf, total, htfMap) {
  const code = spec.code;
  const interval = tf === "1D" ? "1d" : tf;
  const bars = await klines(code, interval, total);
  const htf = {};
  for (const [name, n] of Object.entries(htfMap)) {
    htf[name] = await klines(code, name === "1D" ? "1d" : name, n);
  }
  const prep = prepare(bars, tf, { htf, ccy: spec.ccy, news: [] });
  const filters = defaultFilters(spec.pipSize);
  const opt = { spec, spread: spec.spread, fibs: filters.fibs, target: "tp1", riskUsd: 30 };
  const signals = buildSignals(prep, opt);
  console.log(`\n${label}  bars=${bars.length}  rawSignals=${signals.length}  events=${prep.events.length}  from=${new Date(bars[0].t).toISOString().slice(0, 16)} to=${new Date(bars.at(-1).t).toISOString().slice(0, 16)}`);
  const presets = filterPresets(filters);
  const rows = [];
  for (const p of presets) {
    const kept = applyFilters(prep, signals, p.filters);
    const { stats } = backtest(kept, bars, null);
    rows.push({ id: p.id, stats });
    console.log(`  ${p.id.padEnd(12)} ${fmt(stats)}`);
  }
  const best = pickBest(rows);
  console.log("  best:", best.small ? "small sample" : `${best.best.id} avgR=${best.best.stats.avgR.toFixed(3)} n=${best.best.stats.n} (min n ${best.minN})`);
  const base = rows.find((r) => r.id === "off");
  assert.ok(base.stats.n > 0, `${label} produced no closed trades`);
  return { rows, best, bars: bars.length, signals: signals.length };
}

testForexDay();
testLevels();
testGeometryAndRepaint();
console.log("unit checks passed");

const xau = getSymbol("XAUUSD");
const btc = getSymbol("BTCUSD");
const xau15 = await runReal("XAUUSD 15m", xau, "15m", 4000, { "1h": 1500, "4h": 800 });
const xau1h = await runReal("XAUUSD 1h", xau, "1h", 4000, { "4h": 1200, "1D": 800 });
await runReal("BTCUSD 15m", btc, "15m", 2500, { "1h": 800, "4h": 500 });

const out = { xau15, xau1h };
console.log("\nDONE", JSON.stringify({
  xau15n: xau15.rows.map((r) => ({ id: r.id, ...r.stats, pf: r.stats.pf })),
  xau1h: xau1h.rows.map((r) => ({ id: r.id, n: r.stats.n, win: r.stats.winRate, pf: r.stats.pf, avg: r.stats.avgR, dd: r.stats.maxDD })),
}));
