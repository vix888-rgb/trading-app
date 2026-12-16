// Live Binance candles, and the Yahoo JSON published by the Actions job.
// Binance responses are used only after the candle close time has passed.

import { HTF, TF_MS } from "./symbols.js";
import { resampleWeekly } from "./compute.js";

const cache = new Map();
let indexDoc = null;
let indexAt = 0;

const INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1D": "1d" };
const BQ = "https://biquote.io/api";
const LIMITS = { "1m": 1000, "5m": 1500, "15m": 3000, "1h": 2500, "4h": 1500, "1D": 1000 };

async function fetchJson(url, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function loadIndex(force = false) {
  if (indexDoc && !force && Date.now() - indexAt < 60_000) return indexDoc;
  indexDoc = await fetchJson("./data/index.json");
  indexAt = Date.now();
  return indexDoc;
}

export function cachedIndex() {
  return indexDoc;
}

function rowsToBars(rows) {
  const now = Date.now();
  const map = new Map();
  for (const r of rows) {
    const bar = { t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] || 0, ct: r[6] };
    if (![bar.o, bar.h, bar.l, bar.c].every(Number.isFinite)) continue;
    map.set(bar.t, bar);
  }
  const all = [...map.values()].sort((a, b) => a.t - b.t);
  const closed = [];
  let forming = null;
  for (const bar of all) {
    if (bar.ct >= now) forming = bar;
    else closed.push(bar);
  }
  return { closed, forming };
}

async function binancePage(code, interval, endTime, limit) {
  const url = new URL("https://data-api.binance.vision/api/v3/klines");
  url.searchParams.set("symbol", code);
  url.searchParams.set("interval", interval);
  url.searchParams.set("limit", String(Math.min(1000, limit)));
  if (endTime != null) url.searchParams.set("endTime", String(endTime));
  const rows = await fetchJson(url);
  if (!Array.isArray(rows)) throw new Error(rows.msg || "Binance");
  if (!rows.length) return [];
  const parsed = rowsToBars(rows);
  return parsed.forming ? [...parsed.closed, parsed.forming] : parsed.closed;
}

export async function binanceKlines(code, interval, total) {
  const pages = [];
  let end = null;
  let left = total;
  while (left > 0) {
    const limit = Math.min(1000, left);
    const closed = await binancePage(code, interval, end, limit);
    if (!closed.length) break;
    pages.unshift(...closed);
    end = closed[0].t - 1;
    left -= closed.length;
    if (closed.length < limit) break;
  }
  const map = new Map(pages.map((bar) => [bar.t, bar]));
  const all = [...map.values()].sort((a, b) => a.t - b.t);
  let forming = null;
  const now = Date.now();
  const closed = [];
  for (const bar of all) {
    if (bar.ct >= now) forming = bar;
    else closed.push(bar);
  }
  return { closed, forming };
}

export async function binanceOlder(code, interval, beforeMs) {
  const closed = await binancePage(code, interval, beforeMs - 1, 1000);
  return closed.filter((bar) => bar.t < beforeMs);
}

export async function biquoteQuote(symbol) {
  const row = await fetchJson(`${BQ}/${encodeURIComponent(symbol)}`, 8000);
  const bid = +row.bid;
  const ask = +row.ask;
  if (!(bid > 0)) throw new Error(row.msg || "quote");
  const time = Date.parse(row.timestamp);
  return {
    bid, ask,
    mid: ask > 0 ? (bid + ask) / 2 : bid,
    spread: ask > bid ? ask - bid : 0,
    time: Number.isFinite(time) ? time : Date.now(),
    dayPct: Number.isFinite(+row.dayDiffPercent) ? +row.dayDiffPercent : null,
  };
}

export async function biquoteKlines(symbol, tf, limit) {
  const interval = INTERVAL[tf] || "15m";
  const doc = await fetchJson(`${BQ}/${encodeURIComponent(symbol)}/ohlc?interval=${interval}&limit=${Math.min(limit || 300, 1000)}`);
  const map = new Map();
  for (const bar of doc.bars || []) {
    const t = Date.parse(bar.openTime);
    const o = +bar.open, h = +bar.high, l = +bar.low, c = +bar.close;
    if (!Number.isFinite(t) || ![o, h, l, c].every(Number.isFinite)) continue;
    map.set(t, { t, o, h, l, c, v: +bar.tickVolume || +bar.volume || 0, open: !!bar.isOpen });
  }
  const all = [...map.values()].sort((a, b) => a.t - b.t);
  const step = TF_MS[tf] || 900000;
  const closed = [];
  let forming = null;
  for (const bar of all) {
    if (bar.open || bar.t + step > Date.now()) forming = bar;
    else closed.push(bar);
  }
  return { closed, forming };
}

export async function ticker(code) {
  const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${encodeURIComponent(code)}`;
  const row = await fetchJson(url, 8000);
  if (row.lastPrice == null) throw new Error(row.msg || "ticker");
  return { price: +row.lastPrice, change: +row.priceChangePercent, time: row.closeTime || Date.now() };
}

async function publishedSeries(id, tf, index) {
  const meta = index.series && index.series[id];
  const slot = meta && meta.tfs && meta.tfs[tf];
  if (!slot) throw new Error(`missing ${id} ${tf}`);
  const doc = await fetchJson(`./data/${slot.file}`);
  const tfMs = doc.tfMs || TF_MS[tf];
  const bars = (doc.bars || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0, ct: t + tfMs }));
  let forming = null;
  let closed = bars;
  if (doc.forming && bars.length) {
    forming = bars[bars.length - 1];
    closed = bars.slice(0, -1);
  }
  return { closed, forming, meta };
}

function sourceOf(spec, meta, kind) {
  return {
    kind,
    vendor: kind === "live" ? "Binance" : "Yahoo Finance",
    code: kind === "live" ? spec.code : (meta && meta.code) || spec.code,
    basis: spec.basis,
    note: meta && meta.note || "",
  };
}

export async function loadSeries(spec, tf, limit) {
  const want = limit || LIMITS[tf] || 1000;
  const key = `${spec.id}|${tf}`;
  const hit = cache.get(key);
  const ttl = spec.source === "published" ? 90_000 : 12_000;
  const enough = hit && (spec.source === "biquote" ? hit.closed.length >= 20 : hit.closed.length >= want);
  if (enough && Date.now() - hit.at < ttl) return hit;
  let closed, forming, source, generatedAt;
  if (spec.source === "biquote") {
    try {
      const got = await biquoteKlines(spec.code, tf, want);
      closed = got.closed;
      forming = got.forming;
      source = { kind: "live", vendor: "OTC spot", code: spec.code, basis: "biquote" };
      generatedAt = Date.now();
    } catch (err) {
      const index = await loadIndex(true);
      const got = await publishedSeries(spec.id, tf, index);
      closed = got.closed;
      forming = got.forming;
      source = sourceOf(spec, got.meta, "delayed");
      source.reason = String(err.message || err);
      generatedAt = index.generatedAt;
    }
  } else if (spec.source === "binance") {
    try {
      const got = await binanceKlines(spec.code, INTERVAL[tf], want);
      closed = got.closed;
      forming = got.forming;
      source = sourceOf(spec, null, "live");
      generatedAt = Date.now();
    } catch (err) {
      const index = await loadIndex(true);
      const got = await publishedSeries(spec.id, tf, index);
      closed = got.closed;
      forming = got.forming;
      source = sourceOf(spec, got.meta, "fallback");
      source.reason = String(err.message || err);
      generatedAt = index.generatedAt;
    }
  } else {
    const index = await loadIndex();
    const got = await publishedSeries(spec.id, tf, index);
    closed = got.closed;
    forming = got.forming;
    source = sourceOf(spec, got.meta, got.meta.kind === "fallback" ? "fallback" : "delayed");
    generatedAt = index.generatedAt;
  }
  const packed = { closed, forming, source, generatedAt, at: Date.now(), tf };
  if (!hit || packed.closed.length >= hit.closed.length) cache.set(key, packed);
  return packed;
}

export async function loadBundle(spec, tf) {
  const names = HTF[tf] || [];
  const mainP = loadSeries(spec, tf, LIMITS[tf]);
  const htfP = names.map(async (name) => {
    if (name === "1W") {
      try {
        const daily = await loadSeries(spec, "1D", 800);
        return ["1W", resampleWeekly(daily.closed)];
      } catch {
        return ["1W", []];
      }
    }
    try {
      const got = await loadSeries(spec, name, name === "1D" ? 800 : 1000);
      return [name, got.closed];
    } catch {
      return [name, []];
    }
  });
  const [main, ...rest] = await Promise.all([mainP, ...htfP]);
  const htf = {};
  for (const [name, bars] of rest) htf[name] = bars;
  return { tf, closed: main.closed, forming: main.forming, htf, source: main.source, generatedAt: main.generatedAt };
}

const publishedCache = new Map();

export async function publishedBars(id, tf) {
  const key = `${id}|${tf}`;
  if (publishedCache.has(key)) return publishedCache.get(key);
  const index = await loadIndex();
  const got = await publishedSeries(id, tf, index);
  publishedCache.set(key, got.closed);
  return got.closed;
}

export function clearSeries(id) {
  for (const key of cache.keys()) if (key.startsWith(`${id}|`)) cache.delete(key);
  for (const key of publishedCache.keys()) if (key.startsWith(`${id}|`)) publishedCache.delete(key);
}

export function loadTail(spec, tf) {
  if (spec.source === "binance") return binanceKlines(spec.code, INTERVAL[tf], 3);
  if (spec.source === "biquote") return biquoteKlines(spec.code, tf, 5);
  return Promise.resolve(null);
}
