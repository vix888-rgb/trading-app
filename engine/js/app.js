import { TFS, TF_MS, SYMBOLS, ADD_PRESETS, DEFAULT_IDS, getSymbol, inferBinanceSpec, formatPrice, formatLots } from "./symbols.js";
import {
  prepare, buildSignals, applyFilters, backtest, defaultFilters, filterPresets, pickBest,
  calendarSpan, trendOf,
} from "./compute.js";
import { loadIndex, cachedIndex, loadBundle, loadSeries, loadTail, ticker, clearSeries } from "./data.js";
import { t, setLang, getLang } from "./i18n.js";
import { LESSONS } from "./lessons.js";
import { mountChart } from "./chartview.js";

const KEY = "fl-engine-v1";
const OVERLAYS = ["trail", "structure", "ob", "fvg", "zones", "levels", "signals", "sweeps", "sessions", "h4", "ema", "vwap", "fib"];
const OVERLAY_KEY = {
  trail: "ovTrail", structure: "ovStructure", ob: "ovOb", fvg: "ovFvg", zones: "ovZones",
  levels: "ovLevels", signals: "ovSignals", sweeps: "ovSweeps", sessions: "ovSessions",
  h4: "ovH4", ema: "ovEma", vwap: "ovVwap", fib: "ovFib",
};
const PRESET_KEY = {
  current: "pCurrent", off: "pOff", htf: "pHtf", session: "pSession", news: "pNews", atr: "pAtr", compression: "pComp",
  sweep: "pSweep", rr: "pRr", strong: "pStrong", combo: "pCombo", all: "pAll",
};
const THEMES = [
  ["gold", "#0c0b09", "#e0b44c"],
  ["midnight", "#070b14", "#8eb7ff"],
  ["forest", "#07110d", "#d6b15e"],
  ["oled", "#000000", "#e0b44c"],
  ["light", "#f6f3ec", "#8a6412"],
];

const quotes = {};
let state = loadState();
let chartApi = null;
let loadToken = 0;
let primed = false;
let toastTimer = 0;
let marketRows = null;
let marketAt = 0;

function loadState() {
  const base = {
    lang: "sq",
    theme: "gold",
    tab: "engine",
    engineView: "chart",
    symbol: "XAUUSD",
    tf: "15m",
    watch: [...DEFAULT_IDS],
    custom: [],
    overlays: {
      trail: true, structure: true, ob: true, fvg: true, zones: true, levels: true, signals: true,
      sweeps: false, sessions: false, h4: false, ema: false, vwap: false, fib: true,
    },
    filters: defaultFilters(0.1),
    risk: 30,
    balance: 4000,
    alerts: false,
    drawings: {},
    tool: "cursor",
    log: false,
    seen: [],
    lesson: null,
    highOnly: true,
  };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!raw || typeof raw !== "object") return base;
    return {
      ...base,
      ...raw,
      overlays: { ...base.overlays, ...(raw.overlays || {}) },
      filters: {
        ...base.filters,
        ...(raw.filters || {}),
        sessions: { ...base.filters.sessions, ...(raw.filters && raw.filters.sessions) },
        fibs: Array.isArray(raw.filters && raw.filters.fibs) && raw.filters.fibs.length === 3 ? raw.filters.fibs.map(Number) : base.filters.fibs,
      },
      watch: Array.isArray(raw.watch) && raw.watch.length ? raw.watch : base.watch,
      custom: Array.isArray(raw.custom) ? raw.custom : [],
      drawings: raw.drawings && typeof raw.drawings === "object" ? raw.drawings : {},
      seen: Array.isArray(raw.seen) ? raw.seen.slice(-400) : [],
    };
  } catch {
    return base;
  }
}

function save() {
  try {
    const copy = { ...state };
    for (const key of ["bars", "forming", "htf", "prep", "signals", "filtered", "bt", "compare", "source", "error", "change", "news", "hover", "tickTime", "generatedAt"]) {
      delete copy[key];
    }
    localStorage.setItem(KEY, JSON.stringify(copy));
  } catch { /* private mode or a full disk */ }
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function specOf(id) {
  return getSymbol(id) || state.custom.find((item) => item.id === id) || SYMBOLS[0];
}

function quoteOf(id) {
  if (quotes[id] > 0) return quotes[id];
  const index = cachedIndex();
  const value = index && index.quotes && index.quotes[id];
  return value > 0 ? value : null;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function readTheme() {
  return { bg: cssVar("--bg"), muted: cssVar("--muted"), grid: cssVar("--grid"), line: cssVar("--line"), gold: cssVar("--gold") };
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = cssVar("--bg");
  chartApi?.setTheme(readTheme());
}

function belgrade(ms) {
  if (!ms) return "—";
  return new Intl.DateTimeFormat(getLang() === "sq" ? "sq-AL" : "en-GB", {
    timeZone: "Europe/Belgrade",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}

function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function rFmt(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}`;
}
function pfFmt(value) {
  if (value == null) return "—";
  if (value === Infinity) return "∞";
  return value.toFixed(2);
}
function pct(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}
function money(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function signalOpt() {
  const spec = specOf(state.symbol);
  return {
    spec,
    spread: spec.spread,
    fibs: state.filters.fibs,
    target: state.filters.target || "tp1",
    riskUsd: state.risk,
    usdchf: quoteOf("USDCHF"),
    eurusd: quoteOf("EURUSD"),
    price: quoteOf(spec.id) || state.bars?.at(-1)?.c,
    liveBar: state.forming,
  };
}

function basisText() {
  const source = state.source;
  if (!source) return "";
  if (source.kind === "fallback") return t("basisFallback");
  if (source.basis === "paxg") return t("basisPaxg");
  if (source.basis === "eurusdt") return t("basisEurusdt");
  if (source.basis === "binance") return t("basisBinance");
  if (source.basis === "yahoo-fut") return t("basisYahooFut");
  return t("basisYahooFx");
}

function lastPrice() {
  if (state.forming) return state.forming.c;
  return state.bars?.at(-1)?.c ?? null;
}

function changePct() {
  const spec = specOf(state.symbol);
  if (spec.source === "binance" && state.change != null) return state.change;
  const bars = state.bars;
  if (!bars || bars.length < 2) return null;
  const prev = bars[bars.length - 2].c;
  const last = lastPrice();
  if (!(prev > 0) || last == null) return null;
  return ((last - prev) / prev) * 100;
}

function countdown() {
  const step = TF_MS[state.tf] || 900000;
  const open = state.forming ? state.forming.t : (state.bars?.at(-1) ? state.bars.at(-1).t + step : Math.floor(Date.now() / step) * step);
  const left = Math.max(0, open + step - Date.now());
  const min = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function ohlcOf() {
  if (state.hover) return state.hover;
  const bar = state.forming || state.bars?.at(-1);
  if (!bar) return null;
  return { o: bar.o, h: bar.h, l: bar.l, c: bar.c };
}

function renderQuote() {
  const spec = specOf(state.symbol);
  const price = lastPrice();
  const ch = changePct();
  const up = ch != null && ch >= 0;
  const ohlc = ohlcOf();
  const stamp = state.tickTime || state.bars?.at(-1)?.t;
  const kind = state.source?.kind || "delayed";
  const err = document.getElementById("err");
  err.hidden = !state.error;
  err.textContent = state.error || "";
  document.getElementById("quote").innerHTML = `
    <div class="q-top">
      <span class="q-sym">${esc(spec.name)}</span>
      <span class="q-tf">${esc(state.tf)}</span>
      <span class="badge ${esc(kind)}">${esc(kind === "live" ? t("live") : kind === "fallback" ? t("fallback") : t("delayed"))}</span>
    </div>
    <div class="q-px ${ch == null ? "" : up ? "up" : "dn"}">${price == null ? "—" : esc(formatPrice(spec, price))}</div>
    <div class="q-sub">${ch == null ? "" : `${up ? "+" : ""}${ch.toFixed(2)}%`} · ${esc(t("countdown"))} <span id="cd">${countdown()}</span> · ${esc(t("dataTime"))} ${esc(belgrade(stamp))}</div>
    <div class="ohlc" id="ohlc">${ohlcHtml(spec, ohlc)}</div>
    <div class="fine">${esc(t("disclaimer"))}</div>
    <p class="basis">${esc(basisText())}</p>`;
}

function ohlcHtml(spec, bar) {
  if (!bar) return "";
  const f = (v) => esc(formatPrice(spec, v));
  return `${t("o")} ${f(bar.o)}  ${t("h")} ${f(bar.h)}  ${t("l")} ${f(bar.l)}  ${t("c")} ${f(bar.c)}`;
}

function renderWatch() {
  document.getElementById("watch").innerHTML = state.watch.map((id) => {
    const spec = specOf(id);
    return `<button type="button" class="sym ${id === state.symbol ? "on" : ""}" data-act="symbol" data-id="${esc(id)}">${esc(spec.name)}</button>`;
  }).join("");
}

function renderTfs() {
  const extra = `<button type="button" class="tf ${state.log ? "on" : ""}" data-act="log">${esc(t("log"))}</button>
    <button type="button" class="tf" data-act="now">${esc(t("resetZoom"))}</button>`;
  document.getElementById("tfs").innerHTML = TFS.map((tf) =>
    `<button type="button" class="tf ${tf === state.tf ? "on" : ""}" data-act="tf" data-tf="${tf}">${tf}</button>`
  ).join("") + extra;
}

function renderChips() {
  document.getElementById("chips").innerHTML = OVERLAYS.map((key) =>
    `<button type="button" class="chip ${state.overlays[key] ? "on" : ""}" data-act="overlay" data-key="${key}">${esc(t(OVERLAY_KEY[key]))}</button>`
  ).join("");
}

function renderDrawbar() {
  const tools = [
    ["cursor", "M4 4l6 14 2-6 6-2z"],
    ["hline", "M4 12h16"],
    ["trend", "M5 17L19 7"],
    ["rect", "M6 7h12v10H6z"],
    ["fib", "M7 17V7h4M13 7v10h4"],
    ["undo", "M8 8H4v4M4 8c3 0 5 2 8 6 2-3 4-4 8-4"],
    ["clear", "M7 7l10 10M17 7L7 17"],
    ["share", "M12 4v10M8 8l4-4 4 4M6 14v4h12v-4"],
  ];
  document.getElementById("drawbar").innerHTML = tools.map(([id, d]) =>
    `<button type="button" class="tool ${state.tool === id ? "on" : ""}" data-act="tool" data-tool="${id}" aria-label="${esc(t(id === "fib" ? "fibDraw" : id === "share" ? "share" : id))}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="${d}"/></svg></button>`
  ).join("");
}

function selectedSignal() {
  return (state.filtered || []).find((sig) => sig.id === state.selectedId) || null;
}

function renderPlan() {
  const spec = specOf(state.symbol);
  const sig = selectedSignal();
  const risk = `<div class="steps"><button type="button" class="step" data-act="risk" data-delta="-5">−</button><b>${esc(money(state.risk))}</b><button type="button" class="step" data-act="risk" data-delta="5">+</button></div>`;
  if (!sig) {
    document.getElementById("plan").innerHTML = `<div class="plan"><div class="plan-top"><span>${esc(t("planEmpty"))}</span>${risk}</div></div>`;
    return;
  }
  if (sig.waiting) {
    document.getElementById("plan").innerHTML = `<div class="plan"><div class="plan-top"><b class="dir ${sig.dir === 1 ? "buy" : "sell"}">${esc(sig.dir === 1 ? t("buy") : t("sell"))}</b><span>${esc(sig.kind)}</span>${risk}</div><p class="muted">${esc(t("waiting"))}</p></div>`;
    return;
  }
  const tps = sig.tps.map((tp, i) => `<div><span>${esc(t("tp"))}${i + 1} ${tp.ratio}</span><strong>${tp.passed ? esc(t("passed")) : esc(formatPrice(spec, tp.price))}</strong></div>`).join("");
  const warn = sig.notional && sig.notional > state.balance * 3
    ? `<p class="warn">${esc(t("leverageWarn"))} ${esc(money(sig.notional))}</p>` : "";
  const approx = sig.approx ? `<p class="muted">${esc(t("approx"))}</p>` : "";
  document.getElementById("plan").innerHTML = `<div class="plan">
    <div class="plan-top">
      <b class="dir ${sig.dir === 1 ? "buy" : "sell"}">${esc(sig.dir === 1 ? t("buy") : t("sell"))}</b>
      <span>${esc(sig.kind)}</span>
      <span class="muted">${esc(belgrade(sig.time))}</span>
      ${risk}
    </div>
    <div class="plan-nums">
      <div><span>${esc(t("entry"))}</span><strong>${esc(formatPrice(spec, sig.entry))}</strong></div>
      <div><span>${esc(t("sl"))}</span><strong>${esc(formatPrice(spec, sig.sl))}</strong></div>
      <div><span>${esc(t("rr"))}</span><strong>${esc(rFmt(sig.rr))}</strong></div>
      <div><span>${esc(t("lots"))}</span><strong>${esc(formatLots(sig.lots))}</strong></div>
      ${tps}
      <div><span>${esc(t("pips"))}</span><strong>${sig.slPips == null ? "—" : sig.slPips.toFixed(1)}</strong></div>
    </div>
    ${sig.lag > 0 ? `<p class="muted">${esc(t("kindLag", { n: sig.lag }))}</p>` : ""}
    ${warn}${approx}
  </div>`;
}

function switchHtml(key, title, body, extra = "") {
  const checked = state.filters[key] ? "checked" : "";
  return `<div class="switch"><input id="f-${key}" type="checkbox" data-filter="${key}" ${checked}><span><label for="f-${key}"><b>${esc(title)}</b><small>${esc(body)}</small></label>${extra}</span></div>`;
}

function renderFilters() {
  const sessions = state.filters.sessions;
  const sessionBits = `<span class="sessions">
    <label><input type="checkbox" data-session="asia" ${sessions.asia ? "checked" : ""}> ${esc(t("asia"))}</label>
    <label><input type="checkbox" data-session="london" ${sessions.london ? "checked" : ""}> ${esc(t("london"))}</label>
    <label><input type="checkbox" data-session="ny" ${sessions.ny ? "checked" : ""}> ${esc(t("ny"))}</label>
  </span>`;
  const fibs = state.filters.fibs;
  document.getElementById("filters").innerHTML = `
    <h2 style="font-size:15px;margin:4px 0 8px">${esc(t("filters"))}</h2>
    ${switchHtml("htf", t("fHtfT"), t("fHtf"))}
    ${switchHtml("session", t("fSessionT"), t("fSession"), sessionBits)}
    ${switchHtml("news", t("fNewsT"), t("fNews"))}
    ${switchHtml("atr", t("fAtrT"), t("fAtr"))}
    ${switchHtml("compression", t("fCompT"), t("fComp"))}
    ${switchHtml("sweep", t("fSweepT"), t("fSweep"))}
    ${switchHtml("minrr", t("fRrT"), t("fRr"))}
    ${switchHtml("strong", t("fStrongT"), t("fStrong"))}
    <details class="adv"><summary>${esc(t("advanced"))}</summary>
      <div class="grid2">
        <label class="field">${esc(t("minRR"))}<input id="minRR" type="number" min="0" max="5" step="0.05" value="${state.filters.minRR}"></label>
        <label class="field">${esc(t("target"))}
          <select id="target">
            ${["tp1", "tp2", "tp3"].map((id) => `<option value="${id}" ${state.filters.target === id ? "selected" : ""}>${id.toUpperCase()}</option>`).join("")}
          </select>
        </label>
        <label class="field">${esc(t("newsMin"))}<input id="newsMin" type="number" min="5" max="120" step="5" value="${state.filters.newsMin}"></label>
        <label class="field">${esc(t("compMult"))}<input id="compMult" type="number" min="0.5" max="6" step="0.1" value="${state.filters.compMult}"></label>
        <label class="field">${esc(t("sweepLook"))}<input id="sweepLook" type="number" min="2" max="40" step="1" value="${state.filters.sweepLookback}"></label>
        <label class="field">${esc(t("atrRel"))}
          <select id="atrMode">
            <option value="rel" ${state.filters.atrMode !== "pip" ? "selected" : ""}>${esc(t("atrRel"))}</option>
            <option value="pip" ${state.filters.atrMode === "pip" ? "selected" : ""}>${esc(t("atrPip"))}</option>
          </select>
        </label>
        <label class="field">Fib 1<input id="fib1" type="number" step="0.001" value="${fibs[0]}"></label>
        <label class="field">Fib 2<input id="fib2" type="number" step="0.001" value="${fibs[1]}"></label>
        <label class="field">Fib 3<input id="fib3" type="number" step="0.001" value="${fibs[2]}"></label>
      </div>
    </details>`;
}

function renderStats() {
  const box = document.getElementById("stats");
  const cmp = state.compare;
  if (!cmp) { box.innerHTML = ""; return; }
  const shown = state.bt?.stats ? [{ id: "current", stats: state.bt.stats }, ...cmp.rows] : cmp.rows;
  const rows = shown.map((row) => {
    const best = cmp.best && cmp.best.best && cmp.best.best.id === row.id;
    const s = row.stats;
    return `<tr class="${best ? "best" : ""}"><td>${esc(t(PRESET_KEY[row.id]))}</td><td>${s.n}</td><td>${pct(s.winRate)}</td><td>${pfFmt(s.pf)}</td><td>${rFmt(s.avgR)}</td><td>${s.maxDD.toFixed(2)}</td></tr>`;
  }).join("");
  let verdict = t("bestSmall");
  if (cmp.best && !cmp.best.small && cmp.best.best) {
    verdict = cmp.best.best.id === "off"
      ? t("bestOff")
      : t("bestLine", { n: cmp.best.minN, name: t(PRESET_KEY[cmp.best.best.id]) });
  }
  const cur = state.bt?.stats;
  const small = cur && cur.n > 0 && cur.n < 30 ? `<p class="muted">${esc(t("small"))}</p>` : "";
  const span = cur && cur.from ? `<p class="muted">${esc(t("range", { from: belgrade(cur.from), to: belgrade(cur.to) }))}</p>` : "";
  const ddCash = cur && cur.maxDD > 0 ? `<p class="muted">${esc(t("ddCash", { risk: money(state.risk), cash: money(cur.maxDD * state.risk) }))}</p>` : "";
  let news = "";
  if (!state.news?.length) news = `<p class="muted">${esc(t("newsEmpty"))}</p>`;
  else if (cmp.newsWindow) {
    news = `<p class="muted">${esc(t("newsWindow", { off: cmp.newsWindow.off.n, news: cmp.newsWindow.news.n }))}</p>`;
  }
  const head = cur ? `<p><b>${cur.n}</b> ${esc(t("n"))} · ${esc(t("wins"))} ${pct(cur.winRate)} · ${esc(t("pf"))} ${pfFmt(cur.pf)} · ${esc(t("avgR"))} ${rFmt(cur.avgR)} · ${esc(t("maxDD"))} ${cur.maxDD.toFixed(2)}R</p>` : "";
  box.innerHTML = `<div class="card"><h2>${esc(t("statsTitle"))}</h2>${head}${span}${small}${ddCash}
    <p class="muted">${esc(t("rules"))}</p>
    <h2>${esc(t("compare"))}</h2>
    <div class="scroll"><table><thead><tr><th></th><th>${esc(t("n"))}</th><th>${esc(t("wins"))}</th><th>PF</th><th>R</th><th>DD</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p>${esc(verdict)}</p>
    <p class="muted">${esc(t("compareNote"))}</p>${news}</div>`;
}

function outcomePill(trade) {
  if (!trade) return "";
  if (trade.skipped) return `<span class="pill">${esc(t("busy"))}</span>`;
  const key = trade.outcome === "win" ? "winWord" : trade.outcome === "loss" ? "lossWord" : trade.outcome === "expire" ? "expireWord" : "openWord";
  const cls = trade.outcome === "win" ? "win" : trade.outcome === "loss" ? "loss" : trade.outcome === "open" ? "open" : "";
  const r = trade.r == null ? "" : ` ${rFmt(trade.r)}R`;
  return `<span class="pill ${cls}">${esc(t(key))}${esc(r)}</span>`;
}

function renderList() {
  const spec = specOf(state.symbol);
  const trades = new Map((state.bt?.trades || []).map((trade) => [trade.signal.id, trade]));
  const rows = [...(state.filtered || [])].reverse().map((sig) => {
    const trade = trades.get(sig.id);
    const tp = sig.tps?.map((item, i) => `${i + 1}:${item.passed ? t("passed") : formatPrice(spec, item.price)} (${item.rr == null ? "—" : item.rr.toFixed(2)}R)`).join(" · ") || t("waiting");
    return `<button type="button" class="sig ${sig.id === state.selectedId ? "on" : ""}" data-act="select" data-id="${esc(sig.id)}">
      <div class="top"><b class="dir ${sig.dir === 1 ? "buy" : "sell"}">${esc(sig.dir === 1 ? t("buy") : t("sell"))}</b><span>${esc(sig.kind)}</span><span class="muted">${esc(belgrade(sig.time))}</span>${outcomePill(trade)}</div>
      <div class="muted">${esc(tp)}</div>
      <div class="muted">${sig.entry == null ? esc(t("waiting")) : `${esc(t("entry"))} ${esc(formatPrice(spec, sig.entry))} · SL ${esc(formatPrice(spec, sig.sl))} · ${sig.slPips == null ? "" : sig.slPips.toFixed(1) + " " + t("pips")} · ${esc(formatLots(sig.lots))} ${esc(t("lots"))}`}</div>
    </button>`;
  }).join("");
  document.getElementById("sigList").innerHTML = rows || `<p class="muted">${esc(t("planEmpty"))}</p>`;
}

function paint(resetView) {
  if (!state.prep) return;
  ensureChart();
  chartApi.setTheme(readTheme());
  chartApi.setLog(state.log);
  chartApi.setTool(state.tool === "share" || state.tool === "undo" || state.tool === "clear" ? "cursor" : state.tool);
  chartApi.setModel({
    spec: specOf(state.symbol),
    bars: state.bars,
    forming: state.forming,
    prep: state.prep,
    signals: state.filtered || [],
    trades: state.bt?.trades || [],
    selectedId: state.selectedId,
    overlays: state.overlays,
    drawings: state.drawings[state.symbol] || [],
  }, { resetView: !!resetView });
}

function ensureChart() {
  if (chartApi) return;
  chartApi = mountChart(document.getElementById("chart"), document.getElementById("overlay"), {
    formatTime: (sec) => belgrade(sec * 1000),
    onCross: (bar) => {
      state.hover = bar;
      const el = document.getElementById("ohlc");
      if (el) el.innerHTML = ohlcHtml(specOf(state.symbol), ohlcOf());
    },
    onDraft: (on) => { document.getElementById("hint").hidden = !on; },
    onDrawing: (drawing) => {
      const list = state.drawings[state.symbol] || [];
      list.push({ ...drawing, id: Date.now().toString(36) });
      state.drawings[state.symbol] = list.slice(-40);
      save();
      paint(false);
    },
  });
  document.getElementById("hint").textContent = t("toolHint");
}

function runCompare() {
  const presets = filterPresets(state.filters);
  const rows = presets.map((preset) => ({
    id: preset.id,
    stats: backtest(applyFilters(state.prep, state.signals, preset.filters), state.bars, null).stats,
  }));
  const span = calendarSpan(state.news || []);
  let newsWindow = null;
  if (span) {
    const inside = state.signals.filter((sig) => sig.time >= span.from && sig.time <= span.to);
    const off = { ...defaultFilters(state.filters.pipSize), fibs: state.filters.fibs, target: state.filters.target };
    const on = { ...off, news: true, newsMin: state.filters.newsMin };
    newsWindow = {
      off: backtest(applyFilters(state.prep, inside, off), state.bars, null).stats,
      news: backtest(applyFilters(state.prep, inside, on), state.bars, null).stats,
    };
  }
  return { rows, best: pickBest(rows), newsWindow };
}

function noteSignals(notify) {
  const fresh = [];
  const now = Date.now();
  const windowMs = (TF_MS[state.tf] || 900000) * 2 + 15000;
  const passing = new Set(state.filtered || []);
  for (const sig of state.signals || []) {
    const isNew = !state.seen.includes(sig.id);
    if (isNew) state.seen.push(sig.id);
    if (notify && isNew && !sig.waiting && passing.has(sig) && now - sig.time < windowMs) fresh.push(sig);
  }
  state.seen = state.seen.slice(-400);
  if (!fresh.length || !state.alerts || !("Notification" in window) || Notification.permission !== "granted") return;
  const sig = fresh[fresh.length - 1];
  const spec = specOf(state.symbol);
  new Notification(t("alertTitle"), {
    body: `${spec.name} ${state.tf} · ${sig.dir === 1 ? t("buy") : t("sell")} · ${sig.kind}`,
    icon: "./icons/icon-192.png",
    tag: sig.id,
  });
}

function fullCompute(notify, resetView) {
  const spec = specOf(state.symbol);
  if (!state.bars || state.bars.length < 10) {
    state.error = t("noData");
    renderQuote();
    return;
  }
  state.error = null;
  state.filters.pipSize = spec.pipSize;
  if (state.bars.at(-1)) quotes[spec.id] = state.forming?.c || state.bars.at(-1).c;
  state.prep = prepare(state.bars, state.tf, { htf: state.htf || {}, news: state.news || [], ccy: spec.ccy });
  state.signals = buildSignals(state.prep, signalOpt());
  state.filtered = applyFilters(state.prep, state.signals, state.filters);
  if (!state.filtered.some((sig) => sig.id === state.selectedId)) {
    const last = [...state.filtered].reverse().find((sig) => !sig.waiting) || state.filtered.at(-1);
    state.selectedId = last ? last.id : null;
  }
  state.bt = backtest(state.filtered, state.bars, state.forming);
  state.compare = runCompare();
  noteSignals(!!notify);
  paint(resetView);
  renderPlan();
  renderStats();
  renderList();
  renderQuote();
  save();
}

async function loadActive(resetView) {
  const token = ++loadToken;
  const spec = specOf(state.symbol);
  state.error = null;
  state.hover = null;
  renderQuote();
  try {
    const bundle = await loadBundle(spec, state.tf);
    if (token !== loadToken) return;
    state.bars = bundle.closed;
    state.forming = bundle.forming;
    state.htf = bundle.htf;
    state.source = bundle.source;
    state.generatedAt = bundle.generatedAt;
    state.change = null;
    if (spec.source === "binance") refreshTicker();
    fullCompute(false, resetView);
    if (!primed) primed = true;
  } catch (err) {
    if (token !== loadToken) return;
    console.error(err);
    state.error = `${t("loadFail")} ${err && err.message ? err.message : ""}`;
    renderQuote();
  }
}

async function refreshTicker() {
  const spec = specOf(state.symbol);
  if (spec.source !== "binance") return;
  try {
    const row = await ticker(spec.code);
    quotes[spec.id] = row.price;
    state.change = row.change;
    state.tickTime = row.time;
    if (!state.hover) renderQuote();
  } catch { /* keep the candle price */ }
}

async function mergeTail(tail) {
  if (!tail || !state.bars?.length) return;
  const last = state.bars[state.bars.length - 1];
  const extra = tail.closed.filter((bar) => bar.t > last.t);
  if (!extra.length) {
    if (tail.forming) {
      state.forming = tail.forming;
      chartApi?.updateForming(tail.forming);
    }
    return;
  }
  const step = TF_MS[state.tf];
  if (extra[0].t - last.t > step * 2.5) {
    clearSeries(state.symbol);
    await loadActive(false);
    return;
  }
  state.bars.push(...extra);
  state.forming = tail.forming;
  fullCompute(true, false);
}

function showTab(tab) {
  state.tab = tab;
  for (const name of ["engine", "market", "academy", "account"]) {
    document.getElementById(`view-${name}`).hidden = name !== tab;
  }
  document.getElementById("engineSeg").hidden = tab !== "engine";
  for (const button of document.querySelectorAll("#tabbar button")) button.classList.toggle("on", button.dataset.tab === tab);
  if (tab === "market") ensureMarket();
  if (tab === "academy") renderAcademy();
  if (tab === "account") renderAccount();
  if (tab === "engine") requestAnimationFrame(() => chartApi?.resize());
  save();
}

function setEngineView(view) {
  state.engineView = view;
  document.getElementById("view-engine").classList.toggle("chart", view === "chart");
  document.getElementById("view-engine").classList.toggle("signals", view === "signals");
  for (const button of document.querySelectorAll("#engineSeg button")) button.classList.toggle("on", button.dataset.view === view);
  if (view === "chart") requestAnimationFrame(() => chartApi?.resize());
  save();
}

function labels() {
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  document.getElementById("langBtn").textContent = state.lang === "sq" ? "EN" : "SQ";
  document.documentElement.lang = state.lang === "sq" ? "sq" : "en";
  const hint = document.getElementById("hint");
  if (hint) hint.textContent = t("toolHint");
}

function applyLanguage() {
  setLang(state.lang);
  labels();
  renderWatch();
  renderTfs();
  renderChips();
  renderDrawbar();
  renderQuote();
  renderPlan();
  renderFilters();
  renderStats();
  renderList();
  if (state.tab === "market") renderMarket(marketRows || [], true);
  if (state.tab === "academy") renderAcademy();
  if (state.tab === "account") renderAccount();
}

function trendCell(value) {
  if (value > 0) return `<span class="dir buy">▲</span>`;
  if (value < 0) return `<span class="dir sell">▼</span>`;
  return `<span class="muted">●</span>`;
}

function renderMarket(rows, done) {
  const body = (rows || []).map((row) => {
    const sr = row.sr;
    const sup = sr && sr.support[0] ? formatPrice(specOf(row.id), sr.support[0].mid) : "—";
    const res = sr && sr.resistance[0] ? formatPrice(specOf(row.id), sr.resistance[0].mid) : "—";
    return `<tr data-act="symbol" data-id="${esc(row.id)}" style="cursor:pointer">
      <td>${esc(row.id)}</td>
      <td>${trendCell(row.trends["15m"])}</td>
      <td>${trendCell(row.trends["1h"])}</td>
      <td>${trendCell(row.trends["4h"])}</td>
      <td>${trendCell(row.trends["1D"])}</td>
      <td>${esc(sup)}</td>
      <td>${esc(res)}</td>
    </tr>`;
  }).join("");
  const events = (state.news || [])
    .filter((event) => !state.highOnly || event.impact === "High")
    .slice()
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const impactName = { High: "impactHigh", Medium: "impactMed", Low: "impactLow" };
  const cal = events.map((event) => `<tr>
    <td>${esc(belgrade(Date.parse(event.date)))}</td>
    <td>${esc(event.country || "")}</td>
    <td>${esc(t(impactName[event.impact] || "impactLow"))}</td>
    <td>${esc(event.title || "")}</td>
  </tr>`).join("");
  document.getElementById("view-market").innerHTML = `<div class="pad">
    <div class="card"><h2>${esc(t("trendTitle"))}</h2>
      <p class="muted">${esc(t("trendNote"))} ${esc(t("tapRow"))}</p>
      ${done ? "" : `<p class="muted">${esc(t("marketLoading"))}</p>`}
      <div class="scroll"><table><thead><tr><th></th><th>15m</th><th>1h</th><th>4h</th><th>1D</th><th>${esc(t("support"))}</th><th>${esc(t("resistance"))}</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="muted">${esc(t("srNote"))}</p>
    </div>
    <div class="card"><h2>${esc(t("calendar"))}</h2>
      <div class="row" style="margin-bottom:8px">
        <button type="button" class="chip ${state.highOnly ? "on" : ""}" data-act="impact" data-mode="high">${esc(t("highOnly"))}</button>
        <button type="button" class="chip ${state.highOnly ? "" : "on"}" data-act="impact" data-mode="all">${esc(t("allImpacts"))}</button>
      </div>
      <p class="muted">${esc(t("newsTitles"))}</p>
      ${cal ? `<div class="scroll"><table><tbody>${cal}</tbody></table></div>` : `<p class="muted">${esc(t("noEvents"))}</p>`}
    </div>
    <p class="fine">${esc(t("disclaimer"))}</p>
  </div>`;
}

async function ensureMarket() {
  if (marketRows && Date.now() - marketAt < 120000) {
    renderMarket(marketRows, true);
    return;
  }
  renderMarket([], false);
  const rows = [];
  for (const id of state.watch) {
    const spec = specOf(id);
    const trends = {};
    let sr = null;
    try {
      const pack = {};
      await Promise.all(["15m", "1h", "4h", "1D"].map(async (tf) => {
        const got = await loadSeries(spec, tf, 420);
        pack[tf] = got.closed.slice(-420);
      }));
      for (const tf of ["15m", "1h", "4h", "1D"]) trends[tf] = trendOf(pack[tf] || []);
      if (pack["1h"] && pack["1h"].length > 40) sr = prepare(pack["1h"], "1h").zones;
    } catch (err) {
      trends.error = String(err.message || err);
    }
    rows.push({ id, trends, sr });
    marketRows = rows.slice();
    if (state.tab === "market") renderMarket(rows, false);
  }
  marketAt = Date.now();
  marketRows = rows;
  if (state.tab === "market") renderMarket(rows, true);
}

function renderAcademy() {
  const root = document.getElementById("view-academy");
  if (state.lesson) {
    const lesson = LESSONS.find((item) => item.id === state.lesson) || LESSONS[0];
    const paras = (lesson.body[state.lang] || lesson.body.sq).map((p) => `<p>${esc(p)}</p>`).join("");
    root.innerHTML = `<div class="pad"><button type="button" class="chip" data-act="lesson-back">${esc(t("back"))}</button>
      <h2>${esc(lesson.title[state.lang] || lesson.title.sq)}</h2><div class="prose">${paras}</div>
      <p class="fine">${esc(t("disclaimer"))}</p></div>`;
    return;
  }
  root.innerHTML = `<div class="pad">${LESSONS.map((lesson) =>
    `<button type="button" class="lesson" data-act="lesson" data-id="${esc(lesson.id)}"><b>${esc(lesson.title[state.lang] || lesson.title.sq)}</b></button>`
  ).join("")}<p class="fine">${esc(t("disclaimer"))}</p></div>`;
}

function pipHelp(spec) {
  const map = { gold: "pipGold", silver: "pipSilver", "fx-usd": "pipFx", "fx-jpy": "pipJpy", "fx-chf": "pipChf", "fx-quote-chf": "pipChf", unit: "pipUnit", index: "pipIndex" };
  return t(map[spec.pipMode] || "pipUnit");
}

function renderAccount() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
  const symbols = [...SYMBOLS, ...ADD_PRESETS, ...state.custom];
  const known = new Map(symbols.map((item) => [item.id, item]));
  const list = state.watch.map((id) => {
    const spec = known.get(id) || specOf(id);
    return `<div class="row src"><b class="grow">${esc(spec.name)}</b><span class="muted">${esc(spec.code)}</span><button type="button" class="chip" data-act="remove" data-id="${esc(id)}">${esc(t("remove"))}</button></div><p class="muted">${esc(pipHelp(spec))}</p><p class="muted">${esc(spec.basis === "paxg" ? t("basisPaxg") : spec.basis === "eurusdt" ? t("basisEurusdt") : spec.basis === "yahoo-fut" ? t("basisYahooFut") : spec.basis === "yahoo-fx" ? t("basisYahooFx") : t("basisBinance"))}</p>`;
  }).join("");
  const addable = symbols.filter((item) => !state.watch.includes(item.id));
  rootAccount(standalone, list, addable);
}

function rootAccount(standalone, list, addable) {
  document.getElementById("view-account").innerHTML = `<div class="pad">
    <div class="card"><h2>${esc(t("language"))}</h2>
      <div class="seg"><button type="button" class="${state.lang === "sq" ? "on" : ""}" data-act="lang" data-lang="sq">Shqip</button>
      <button type="button" class="${state.lang === "en" ? "on" : ""}" data-act="lang" data-lang="en">English</button></div>
    </div>
    <div class="card"><h2>${esc(t("theme"))}</h2><div class="themes">${THEMES.map(([id, bg, gold]) =>
      `<button type="button" class="swatch ${state.theme === id ? "on" : ""}" data-act="theme" data-theme="${id}" style="background:${bg};color:${gold}" aria-label="${id}">●</button>`
    ).join("")}</div></div>
    <div class="card"><h2>${esc(t("risk"))}</h2>
      <p class="muted">${esc(t("accountRisk"))}</p>
      <div class="grid2">
        <label class="field">${esc(t("risk"))} $<input id="riskInput" type="number" min="1" max="500" step="1" value="${state.risk}"></label>
        <label class="field">${esc(t("balance"))} $<input id="balanceInput" type="number" min="100" step="100" value="${state.balance}"></label>
      </div>
    </div>
    <div class="card"><h2>${esc(t("alerts"))}</h2>
      <label class="row"><input id="alertToggle" type="checkbox" ${state.alerts ? "checked" : ""}> <span>${esc(t("alerts"))}</span></label>
      <p class="muted">${esc(t("alertsHelp"))}</p>
      <p class="muted">${esc(standalone ? t("installed") : t("install"))}</p>
    </div>
    <div class="card"><h2>${esc(t("watch"))}</h2>
      <div class="row"><input id="addSym" class="grow" placeholder="${esc(t("addPh"))}"><button type="button" class="chip on" data-act="add">${esc(t("add"))}</button></div>
      <div class="scroller" style="padding:8px 0">${addable.map((item) => `<button type="button" class="chip" data-act="add-known" data-id="${esc(item.id)}">${esc(item.name)}</button>`).join("")}</div>
      ${list}
    </div>
    <div class="card"><h2>${esc(t("sources"))}</h2>
      <p class="muted">${esc(t("basisPaxg"))}</p>
      <p class="muted">${esc(t("basisEurusdt"))}</p>
      <p class="muted">${esc(t("basisBinance"))}</p>
      <p class="muted">${esc(t("basisYahooFx"))}</p>
      <p class="muted">${esc(t("basisYahooFut"))}</p>
      <p class="muted">${state.generatedAt ? esc(belgrade(state.generatedAt)) : ""}</p>
    </div>
    <p class="fine">${esc(t("disclaimerLong"))}</p>
  </div>`;
}

function readNumbers() {
  const minRR = document.getElementById("minRR");
  if (minRR) state.filters.minRR = Number(minRR.value);
  const newsMin = document.getElementById("newsMin");
  if (newsMin) state.filters.newsMin = Number(newsMin.value);
  const compMult = document.getElementById("compMult");
  if (compMult) state.filters.compMult = Number(compMult.value);
  const sweepLook = document.getElementById("sweepLook");
  if (sweepLook) state.filters.sweepLookback = Number(sweepLook.value);
  const atrMode = document.getElementById("atrMode");
  if (atrMode) state.filters.atrMode = atrMode.value;
  const target = document.getElementById("target");
  if (target) state.filters.target = target.value;
  const fibs = ["fib1", "fib2", "fib3"].map((id) => document.getElementById(id)).filter(Boolean).map((el) => Number(el.value));
  if (fibs.length === 3 && fibs.every((n) => n > 0.2 && n < 8)) state.filters.fibs = fibs;
  const risk = document.getElementById("riskInput");
  if (risk && Number(risk.value) > 0) state.risk = Number(risk.value);
  const balance = document.getElementById("balanceInput");
  if (balance && Number(balance.value) > 0) state.balance = Number(balance.value);
}

async function addSymbol(raw) {
  let code = String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!code) return;
  if (code.endsWith("USD") && !code.endsWith("USDT")) code = `${code.slice(0, -3)}USDT`;
  if (!code.endsWith("USDT")) code += "USDT";
  const known = [...SYMBOLS, ...ADD_PRESETS, ...state.custom].find((item) => item.code === code || item.id === code);
  if (known) {
    if (!state.watch.includes(known.id)) state.watch.push(known.id);
    save();
    renderWatch();
    if (state.tab === "account") renderAccount();
    return;
  }
  try {
    const row = await ticker(code);
    const spec = inferBinanceSpec(code, row.price);
    if (!spec) throw new Error("bad");
    state.custom.push(spec);
    state.watch.push(spec.id);
    quotes[spec.id] = row.price;
    save();
    renderWatch();
    renderAccount();
  } catch {
    toast(t("addBad"));
  }
}

function onClick(event) {
  const button = event.target.closest("[data-act]");
  if (!button) return;
  const act = button.dataset.act;
  if (act === "tab") showTab(button.dataset.tab);
  else if (act === "engine-view") setEngineView(button.dataset.view);
  else if (act === "symbol") {
    state.symbol = button.dataset.id;
    state.hover = null;
    save();
    renderWatch();
    if (state.tab !== "engine") showTab("engine");
    setEngineView("chart");
    loadActive(true);
  } else if (act === "tf") {
    state.tf = button.dataset.tf;
    state.hover = null;
    save();
    renderTfs();
    loadActive(true);
  } else if (act === "overlay") {
    const key = button.dataset.key;
    state.overlays[key] = !state.overlays[key];
    save();
    renderChips();
    paint(false);
  } else if (act === "log") {
    state.log = !state.log;
    save();
    renderTfs();
    chartApi?.setLog(state.log);
  } else if (act === "now") {
    chartApi?.resize();
    paint(true);
  } else if (act === "tool") {
    const tool = button.dataset.tool;
    if (tool === "share") { share(); return; }
    if (tool === "undo") {
      const list = state.drawings[state.symbol] || [];
      list.pop();
      state.drawings[state.symbol] = list;
      save();
      paint(false);
      return;
    }
    if (tool === "clear") {
      if (confirm(t("clearAsk"))) {
        state.drawings[state.symbol] = [];
        save();
        paint(false);
      }
      return;
    }
    state.tool = tool;
    save();
    renderDrawbar();
    chartApi?.setTool(tool);
    document.getElementById("hint").hidden = tool === "cursor" || tool === "hline";
  } else if (act === "risk") {
    state.risk = Math.min(500, Math.max(1, state.risk + Number(button.dataset.delta)));
    save();
    fullCompute(false, false);
  } else if (act === "select") {
    state.selectedId = button.dataset.id;
    const sig = selectedSignal();
    setEngineView("chart");
    renderPlan();
    renderList();
    paint(false);
    if (sig) chartApi?.scrollTo(Math.floor(sig.time / 1000), (TF_MS[state.tf] || 900000) / 1000);
  } else if (act === "impact") {
    state.highOnly = button.dataset.mode === "high";
    save();
    renderMarket(marketRows || [], true);
  } else if (act === "lesson") {
    state.lesson = button.dataset.id;
    renderAcademy();
  } else if (act === "lesson-back") {
    state.lesson = null;
    renderAcademy();
  } else if (act === "lang-toggle") {
    state.lang = state.lang === "sq" ? "en" : "sq";
    save();
    applyLanguage();
  } else if (act === "lang") {
    state.lang = button.dataset.lang;
    save();
    applyLanguage();
  } else if (act === "theme") {
    state.theme = button.dataset.theme;
    save();
    applyTheme();
    renderAccount();
  } else if (act === "remove") {
    if (state.watch.length < 2) return;
    state.watch = state.watch.filter((id) => id !== button.dataset.id);
    if (!state.watch.includes(state.symbol)) state.symbol = state.watch[0];
    save();
    renderWatch();
    renderAccount();
  } else if (act === "add") {
    addSymbol(document.getElementById("addSym")?.value);
  } else if (act === "add-known") {
    const spec = [...SYMBOLS, ...ADD_PRESETS, ...state.custom].find((item) => item.id === button.dataset.id);
    if (!spec) return;
    if (!state.watch.includes(spec.id)) state.watch.push(spec.id);
    save();
    renderWatch();
    renderAccount();
  }
}

function onChange(event) {
  const el = event.target;
  if (el.dataset.filter) {
    state.filters[el.dataset.filter] = el.checked;
    fullCompute(false, false);
    return;
  }
  if (el.dataset.session) {
    state.filters.sessions[el.dataset.session] = el.checked;
    fullCompute(false, false);
    return;
  }
  if (el.id === "alertToggle") {
    toggleAlerts(el.checked);
    return;
  }
  readNumbers();
  fullCompute(false, false);
}

async function toggleAlerts(on) {
  if (!on) { state.alerts = false; save(); return; }
  if (!("Notification" in window)) { toast(t("alertsUnsupported")); state.alerts = false; renderAccount(); return; }
  const perm = await Notification.requestPermission();
  state.alerts = perm === "granted";
  if (!state.alerts) toast(t("alertsDenied"));
  save();
  renderAccount();
}

async function share() {
  if (!chartApi) return;
  const spec = specOf(state.symbol);
  const canvas = chartApi.screenshot(`${spec.name} ${state.tf}`, t("disclaimer"));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const file = new File([blob], `fl-${spec.name}-${state.tf}.png`, { type: "image/png" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "FL Engine", text: t("disclaimer") });
      return;
    }
  } catch (err) {
    if (err && err.name === "AbortError") return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = file.name;
  link.click();
  toast(t("saved"));
}

async function boot() {
  applyTheme();
  setLang(state.lang);
  labels();
  setEngineView(state.engineView);
  try { state.news = (await loadIndex()).calendar || []; }
  catch { state.news = []; }
  showTab(state.tab || "engine");
  renderWatch();
  renderTfs();
  renderChips();
  renderDrawbar();
  renderFilters();
  renderQuote();
  document.body.addEventListener("click", onClick);
  document.body.addEventListener("change", onChange);
  await loadActive(true);
  setInterval(() => { const el = document.getElementById("cd"); if (el) el.textContent = countdown(); }, 1000);
  setInterval(async () => {
    if (document.hidden || state.tab !== "engine") return;
    const spec = specOf(state.symbol);
    if (spec.source === "binance") {
      refreshTicker();
      try { await mergeTail(await loadTail(spec, state.tf)); } catch { /* next tick */ }
    }
  }, 8000);
  setInterval(async () => {
    const spec = specOf(state.symbol);
    if (spec.source === "binance" || document.hidden) return;
    try {
      const index = await loadIndex(true);
      state.news = index.calendar || state.news;
      if (index.generatedAt && index.generatedAt !== state.generatedAt) {
        clearSeries(spec.id);
        await loadActive(false);
      }
    } catch { /* keep the snapshot */ }
  }, 60000);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
}

boot();
