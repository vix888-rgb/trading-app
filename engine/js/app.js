import { TFS, TF_MS, SYMBOLS, ADD_PRESETS, DEFAULT_IDS, getSymbol, inferBinanceSpec, formatPrice, formatLots } from "./symbols.js";
import {
  prepare, buildSignals, applyFilters, backtest, defaultFilters, filterPresets, pickBest,
  calendarSpan, trendOf, isStrong,
} from "./compute.js";
import { loadIndex, cachedIndex, loadBundle, loadSeries, loadTail, ticker, biquoteQuote, clearSeries, binanceOlder, publishedBars } from "./data.js";
import { t, setLang, getLang } from "./i18n.js";
import { LESSONS } from "./lessons.js";
import { mountChart } from "./chartview.js";
import { BUILD } from "./version.js";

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
      trail: true, signals: true, fib: true,
      structure: false, ob: false, fvg: false, zones: false, levels: false,
      sweeps: false, sessions: false, h4: false, ema: false, vwap: false,
    },
    labelN: 3,
    drawOpen: false,
    planOpen: false,
    sheet: null,
    layersRev: 2,
    offsets: {},
    filters: defaultFilters(0.1),
    risk: 30,
    balance: 4000,
    alerts: false,
    alarmSymbols: ["XAUUSD"],
    alarmTfs: ["15m", "1h"],
    alerted: [],
    alarmPrimed: {},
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
    const freshLayers = raw.layersRev !== 2;
    return {
      ...base,
      ...raw,
      overlays: freshLayers ? base.overlays : { ...base.overlays, ...(raw.overlays || {}) },
      labelN: freshLayers ? 3 : Math.max(1, Math.min(12, Number(raw.labelN) || 3)),
      drawOpen: freshLayers ? false : !!raw.drawOpen,
      layersRev: 2,
      offsets: raw.offsets && typeof raw.offsets === "object" ? raw.offsets : {},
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
      alarmSymbols: Array.isArray(raw.alarmSymbols) && raw.alarmSymbols.length ? raw.alarmSymbols : base.alarmSymbols,
      alarmTfs: Array.isArray(raw.alarmTfs) && raw.alarmTfs.length ? raw.alarmTfs : [...new Set([raw.tf || base.tf, "15m", "1h"])],
      alerted: Array.isArray(raw.alerted) ? raw.alerted.slice(-800) : [],
      alarmPrimed: raw.alarmPrimed && typeof raw.alarmPrimed === "object" ? raw.alarmPrimed : {},
    };
  } catch {
    return base;
  }
}

function save() {
  try {
    const copy = { ...state };
    for (const key of ["bars", "forming", "htf", "prep", "signals", "filtered", "bt", "compare", "source", "error", "change", "news", "hover", "tickTime", "generatedAt", "sheet"]) {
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
  if (source.basis === "biquote") return t("basisBiquote");
  if (source.basis === "yahoo-fut") return t("basisYahooFut");
  return t("basisYahooFx");
}

function symbolOffset() {
  const n = Number(state.offsets?.[state.symbol]);
  return Number.isFinite(n) ? n : 0;
}

function shiftBar(bar, offset) {
  if (!bar || !offset) return bar;
  return { ...bar, o: bar.o + offset, h: bar.h + offset, l: bar.l + offset, c: bar.c + offset };
}

function freshness() {
  const stamp = state.tickTime || state.quote?.time || state.rawForming?.t || state.bars?.at(-1)?.t;
  if (!stamp) return { cls: "delayed", text: "DELAYED" };
  const sec = Math.max(0, (Date.now() - stamp) / 1000);
  const live = state.source?.kind === "live" && sec < 8;
  if (live) return { cls: "live", text: "LIVE" };
  if (sec < 90) return { cls: "delayed", text: `DELAYED ${Math.max(1, Math.round(sec))}s` };
  return { cls: "delayed", text: `DELAYED ${Math.max(1, Math.round(sec / 60))}m` };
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
  const ohlcBit = state.hover ? `<span class="ohlc" id="ohlc">${ohlcHtml(spec, ohlc)}</span>` : "";
  const fresh = freshness();
  const off = symbolOffset();
  const offBit = off ? ` · Δ ${off > 0 ? "+" : ""}${off.toFixed(spec.decimals)}` : "";
  const note = fresh.cls === "live" ? "" : `<p class="basis">${esc(basisText())}</p>`;
  document.getElementById("quote").innerHTML = `
    <div class="q-line">
      <span class="q-px ${ch == null ? "" : up ? "up" : "dn"}">${price == null ? "—" : esc(formatPrice(spec, price))}</span>
      <span class="q-sub">${ch == null ? "" : `${up ? "+" : ""}${ch.toFixed(2)}%`}</span>
      <span class="badge ${fresh.cls}">${esc(fresh.text)}</span>
      <button type="button" class="iconbtn" data-act="cal" aria-label="${esc(t("calibrate"))}">±</button>
      <span class="fine">${esc(t("disclaimer"))}</span>
    </div>
    <div class="q-sub"><span id="cd">${countdown()}</span> · ${esc(belgrade(stamp))}${esc(offBit)} · ${esc(BUILD)} ${ohlcBit}</div>
    ${note}`;
  const legend = document.getElementById("legend");
  if (legend) {
    const bar = ohlcOf();
    const chTxt = ch == null ? "" : `${up ? "+" : ""}${ch.toFixed(2)}%`;
    legend.innerHTML = bar
      ? `O ${esc(formatPrice(spec, bar.o))} H ${esc(formatPrice(spec, bar.h))} L ${esc(formatPrice(spec, bar.l))} C ${esc(formatPrice(spec, bar.c))} ${esc(chTxt)} <span class="badge ${fresh.cls}">${esc(fresh.text)}</span>`
      : "";
  }
  placeAxis();
  syncChrome();
}

function placeAxis() {
  const el = document.getElementById("axisCd");
  if (!el) return;
  const y = chartApi?.priceY?.(lastPrice());
  el.textContent = countdown();
  if (y == null) { el.hidden = true; return; }
  el.hidden = false;
  const h = document.getElementById("chart")?.clientHeight || 400;
  el.style.top = `${Math.max(8, Math.min(h - 16, y + 12))}px`;
}

function ohlcHtml(spec, bar) {
  if (!bar) return "";
  const f = (v) => esc(formatPrice(spec, v));
  return `${t("o")} ${f(bar.o)}  ${t("h")} ${f(bar.h)}  ${t("l")} ${f(bar.l)}  ${t("c")} ${f(bar.c)}`;
}

function syncChrome() {
  const spec = specOf(state.symbol);
  const sym = document.getElementById("symBtn");
  if (sym) sym.textContent = `${spec.name} ▾`;
  const root = document.getElementById("view-engine");
  if (root) root.classList.toggle("draw", !!state.drawOpen && state.engineView === "chart");
  document.getElementById("drawBtn")?.classList.toggle("on", !!state.drawOpen);
  document.getElementById("layersBtn")?.classList.toggle("on", state.sheet === "layers");
  document.getElementById("alarmBtn")?.classList.toggle("on", !!state.alerts);
  for (const button of document.querySelectorAll("#tfs button")) button.classList.toggle("on", button.dataset.tf === state.tf);
  document.getElementById("sigBtn")?.classList.toggle("on", state.engineView === "signals");
}

function renderWatch() {
  syncChrome();
}

function renderTfs() {
  document.getElementById("tfs").innerHTML = TFS.map((tf) =>
    `<button type="button" class="tf ${tf === state.tf ? "on" : ""}" data-act="tf" data-tf="${tf}">${tf}</button>`
  ).join("");
}

function renderChips() {
  if (state.sheet === "layers") renderSheet();
}

function sheetHead(title) {
  return `<div class="sheet-head"><button type="button" class="iconbtn" data-act="back" aria-label="${esc(t("close"))}">✕</button><h2>${esc(title)}</h2></div>`;
}

function renderSheet() {
  const root = document.getElementById("sheet");
  const body = document.getElementById("sheetBody");
  if (!root || !body) return;
  root.hidden = !state.sheet;
  if (state.sheet === "symbols") {
    body.innerHTML = `${sheetHead(t("symbolsTitle"))}${state.watch.map((id) => {
      const spec = specOf(id);
      return `<button type="button" class="pick ${id === state.symbol ? "on" : ""}" data-act="symbol" data-id="${esc(id)}">${esc(spec.name)}</button>`;
    }).join("")}`;
  } else if (state.sheet === "layers") {
    body.innerHTML = `${sheetHead(t("layers"))}
      <label class="field">${esc(t("labelCount"))}<input id="labelN" type="number" min="1" max="12" step="1" value="${state.labelN}"></label>
      ${OVERLAYS.map((key) => `<label class="layer"><input type="checkbox" data-overlay="${key}" ${state.overlays[key] ? "checked" : ""}><span><b>${esc(t(OVERLAY_KEY[key]))}</b></span></label>`).join("")}
      <div class="row" style="margin-top:10px">
        <button type="button" class="chip ${state.log ? "on" : ""}" data-act="log">${esc(t("log"))}</button>
        <button type="button" class="chip" data-act="now">${esc(t("resetZoom"))}</button>
      </div>
      ${calBlock()}`;
  } else if (state.sheet === "cal") {
    body.innerHTML = calBlock();
  } else if (state.sheet === "alarms") {
    const symbols = [...SYMBOLS, ...state.custom];
    const picked = new Set(state.alarmSymbols || []);
    const times = new Set(state.alarmTfs || []);
    body.innerHTML = `${sheetHead(t("alarmTitle"))}
      <label class="layer"><input id="alarmMaster" type="checkbox" ${state.alerts ? "checked" : ""}><span><b>${esc(t("alarmMaster"))}</b></span></label>
      <p class="muted">${esc(t("alarmHint"))}</p>
      <b>${esc(t("alarmPairs"))}</b>
      <div class="checks">${symbols.map((spec) => `<label><input type="checkbox" data-alarm-symbol="${esc(spec.id)}" ${picked.has(spec.id) ? "checked" : ""}>${esc(spec.name)}</label>`).join("")}</div>
      <b>${esc(t("alarmTimes"))}</b>
      <div class="checks">${TFS.map((tf) => `<label><input type="checkbox" data-alarm-tf="${tf}" ${times.has(tf) ? "checked" : ""}>${tf}</label>`).join("")}</div>`;
  } else body.innerHTML = "";
  syncChrome();
}

function calBlock() {
  const spec = specOf(state.symbol);
  const off = symbolOffset();
  const bid = state.quote?.bid;
  return `${sheetHead(t("calibrate"))}<p class="muted">${esc(spec.name)}</p>
    <p class="muted">${esc(t("calHint"))}</p>
    <p class="muted">${esc(t("offsetNow"))}: <b>${off ? `${off > 0 ? "+" : ""}${off.toFixed(spec.decimals)}` : "0"}</b>
      ${bid ? ` · bid ${esc(formatPrice(spec, bid))}` : ""}</p>
    <div class="grid2">
      <label class="field">${esc(t("vantageBid"))}<input id="vanBid" inputmode="decimal" placeholder="${bid ? esc(formatPrice(spec, bid)) : ""}"></label>
      <label class="field">${esc(t("manualOffset"))}<input id="manOff" inputmode="decimal" value="${off ? off : ""}"></label>
    </div>
    <div class="row" style="margin-top:8px">
      <button type="button" class="chip on" data-act="apply-cal">${esc(t("apply"))}</button>
      <button type="button" class="chip" data-act="apply-off">${esc(t("manualOffset"))}</button>
      <button type="button" class="chip" data-act="reset-off">${esc(t("resetOffset"))}</button>
    </div>`;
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
  const side = sig.dir === 1 ? "buy" : "sell";
  const rCls = sig.rr > 0 ? "up" : sig.rr < 0 ? "dn" : "";
  const nums = sig.waiting
    ? `<span class="px">${esc(t("waiting"))}</span>`
    : `<span class="px">${esc(t("entry"))} ${esc(formatPrice(spec, sig.entry))} · SL ${esc(formatPrice(spec, sig.sl))} · <b class="r ${rCls}">${esc(rFmt(sig.rr))}R</b></span>`;
  const head = `<button type="button" class="plan-tap" data-act="plan"><div class="plan-top"><b class="dir ${side}">${esc(sig.dir === 1 ? t("buy") : t("sell"))}</b><span class="kind">${esc(sig.kind)}</span>${nums}</div></button>`;
  if (!state.planOpen) {
    document.getElementById("plan").innerHTML = `<div class="plan ${side}">${head}</div>`;
    return;
  }
  if (sig.waiting) {
    document.getElementById("plan").innerHTML = `<div class="plan ${side}">${head}<p class="muted">${esc(t("waiting"))}</p>${risk}</div>`;
    return;
  }
  const tps = sig.tps.map((tp, i) => `<div><span>${esc(t("tp"))}${i + 1} ${tp.ratio}</span><strong>${tp.passed ? esc(t("passed")) : esc(formatPrice(spec, tp.price))}</strong></div>`).join("");
  const warn = sig.notional && sig.notional > state.balance * 3
    ? `<p class="warn">${esc(t("leverageWarn"))} ${esc(money(sig.notional))}</p>` : "";
  const approx = sig.approx ? `<p class="muted">${esc(t("approx"))}</p>` : "";
  document.getElementById("plan").innerHTML = `<div class="plan ${side}">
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

function paint(resetView, keep) {
  if (!state.prep) return;
  ensureChart();
  chartApi.setTheme(readTheme());
  chartApi.setLog(state.log);
  chartApi.setChartType?.(state.chartType || "candles", { silent: true });
  chartApi.setMagnet?.(!!state.magnet);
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
    labelN: state.labelN || 3,
  }, { resetView: !!resetView && !keep, keep: keep || null });
}

function openText(point) {
  const form = document.getElementById("textForm");
  const input = document.getElementById("textIn");
  if (!form || !input) return;
  form.hidden = false;
  input.value = "";
  input.focus();
  form.onsubmit = (event) => {
    event.preventDefault();
    const text = input.value.trim();
    form.hidden = true;
    if (!text) return;
    const list = state.drawings[state.symbol] || [];
    list.push({ type: "text", a: point, b: null, text, id: Date.now().toString(36) });
    state.drawings[state.symbol] = list.slice(-80);
    save();
    paint(false);
  };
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
    onHistory: () => { loadOlderHistory(); },
    onAuto: (on) => { state.autoScale = !!on; save(); renderDock(); },
    onText: (point) => { openText(point); },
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

function noteSignals() {
  for (const sig of state.signals || []) {
    if (!state.seen.includes(sig.id)) state.seen.push(sig.id);
  }
  state.seen = state.seen.slice(-400);
}

function alarmKey(symbol, tf, sig) {
  return `${symbol}|${tf}|${sig.id}`;
}

function absorbSignals(symbol, tf, signals) {
  const primed = !!state.alarmPrimed[`${symbol}|${tf}`];
  const windowMs = (TF_MS[tf] || 900000) * 2 + 20000;
  const now = Date.now();
  let fired = null;
  for (const sig of signals || []) {
    if (sig.waiting || !sig.validTarget) continue;
    const key = alarmKey(symbol, tf, sig);
    if (state.alerted.includes(key)) continue;
    state.alerted.push(key);
    if (primed && now - sig.time < windowMs) fired = sig;
  }
  state.alarmPrimed[`${symbol}|${tf}`] = true;
  state.alerted = state.alerted.slice(-800);
  if (fired && state.alerts && (state.alarmSymbols || []).includes(symbol) && (state.alarmTfs || []).includes(tf)) {
    showAlarm(specOf(symbol), tf, fired);
  }
}

let audioCtx = null;
function beep(dir) {
  try {
    audioCtx = audioCtx || new AudioContext();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = dir === 1 ? 880 : 494;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.22);
    osc.stop(audioCtx.currentTime + 0.24);
  } catch { /* autoplay blocked */ }
  try { navigator.vibrate?.(dir === 1 ? [50, 40, 50] : [90]); } catch { /* no vibration */ }
}

let alarmTimer = 0;
function showAlarm(spec, tf, sig) {
  const pop = document.getElementById("alarmPop");
  if (!pop) return;
  const side = sig.dir === 1 ? "buy" : "sell";
  const tps = (sig.tps || []).slice(0, 3).map((tp, i) => `TP${i + 1} ${tp.passed ? "—" : formatPrice(spec, tp.price)}`).join(" · ");
  pop.innerHTML = `<button type="button" class="alarm-card ${side}" data-act="open-alarm" data-id="${esc(spec.id)}" data-tf="${esc(tf)}">
    <b class="${side}">${esc(sig.dir === 1 ? t("buy") : t("sell"))}</b> ${esc(spec.name)} · ${esc(tf)} · ${esc(sig.kind)}
    <div class="rowline">${esc(t("entry"))} ${sig.entry == null ? "—" : esc(formatPrice(spec, sig.entry))} · ${esc(t("sl"))} ${sig.sl == null ? "—" : esc(formatPrice(spec, sig.sl))}</div>
    <div class="rowline">${esc(tps)} · ${esc(t("lots"))} ${esc(formatLots(sig.lots))}</div>
  </button>`;
  pop.hidden = false;
  clearTimeout(alarmTimer);
  alarmTimer = setTimeout(() => { pop.hidden = true; }, 12000);
  beep(sig.dir);
  const title = `${sig.dir === 1 ? t("buy") : t("sell")} ${spec.name} ${tf}`;
  const body = `${t("entry")} ${sig.entry == null ? "—" : formatPrice(spec, sig.entry)} · ${t("sl")} ${sig.sl == null ? "—" : formatPrice(spec, sig.sl)} · ${tps}`;
  const payload = { type: "notify", title, body, tag: alarmKey(spec.id, tf, sig), symbol: spec.id, tf };
  if (navigator.serviceWorker?.controller) navigator.serviceWorker.controller.postMessage(payload);
  else if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body, icon: "./icons/icon-192.png", tag: payload.tag });
  }
}

async function scanAlarms() {
  if (!state.alerts || document.hidden) return;
  const symbols = state.alarmSymbols || [];
  const tfs = state.alarmTfs || [];
  for (const id of symbols) {
    const spec = specOf(id);
    if (!spec) continue;
    for (const tf of tfs) {
      try {
        if (id === state.symbol && tf === state.tf && state.filtered) {
          absorbSignals(id, tf, state.filtered);
          continue;
        }
        const bundle = await loadBundle(spec, tf);
        const off = Number(state.offsets?.[id]) || 0;
        const bars = bundle.closed.map((bar) => shiftBar(bar, off));
        if (bars.length < 30) {
          state.alarmPrimed[`${id}|${tf}`] = true;
          continue;
        }
        const prep = prepare(bars, tf, { htf: bundle.htf, news: state.news || [], ccy: spec.ccy });
        const raw = buildSignals(prep, {
          spec, spread: spec.spread, fibs: state.filters.fibs, target: state.filters.target || "tp1",
          riskUsd: state.risk, usdchf: quoteOf("USDCHF"), eurusd: quoteOf("EURUSD"), price: bars.at(-1)?.c,
          liveBar: bundle.forming ? shiftBar(bundle.forming, off) : null,
        });
        const kept = applyFilters(prep, raw, { ...state.filters, pipSize: spec.pipSize });
        absorbSignals(id, tf, kept);
      } catch { /* skip this pair until the next pass */ }
    }
  }
  save();
}

function fullCompute(notify, resetView, keep) {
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
  for (const sig of state.signals) sig.strong = isStrong(state.prep, sig);
  state.filtered = applyFilters(state.prep, state.signals, state.filters);
  if (!state.filtered.some((sig) => sig.id === state.selectedId)) {
    const last = [...state.filtered].reverse().find((sig) => !sig.waiting) || state.filtered.at(-1);
    state.selectedId = last ? last.id : null;
  }
  state.bt = backtest(state.filtered, state.bars, state.forming);
  state.compare = runCompare();
  noteSignals();
  if (state.alerts) absorbSignals(state.symbol, state.tf, state.filtered);
  paint(resetView, keep);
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
    state.rawClosed = [];
    state.rawForming = null;
    histBusy = false;
    histDone = false;
    seamOff = null;
    showHist(false);
    state.bars = [];
    state.forming = null;
    state.quote = null;
    state.tickTime = null;
    renderQuote();
    try {
    const bundle = await loadBundle(spec, state.tf);
    if (token !== loadToken) return;
    state.rawClosed = bundle.closed;
    state.rawForming = bundle.forming;
    state.quote = null;
    state.tickTime = Date.now();
    state.htf = bundle.htf;
    state.source = bundle.source;
    state.generatedAt = bundle.generatedAt;
    state.change = null;
    materialize(false, resetView);
    refreshLive();
    if (!primed) primed = true;
  } catch (err) {
    if (token !== loadToken) return;
    console.error(err);
    state.error = `${t("loadFail")} ${err && err.message ? err.message : ""}`;
    renderQuote();
  }
}

function materialize(notify, resetView, keep) {
  const off = symbolOffset();
  state.bars = (state.rawClosed || []).map((bar) => shiftBar(bar, off));
  state.forming = state.rawForming ? shiftBar(state.rawForming, off) : null;
  if (state.quote?.bid) quotes[state.symbol] = state.quote.bid + off;
  fullCompute(notify, resetView, keep);
}

let histBusy = false;
let histDone = false;
let histAt = 0;
let seamOff = null;

function showHist(on) {
  const el = document.getElementById("hist");
  if (!el) return;
  el.textContent = t("loadingOlder");
  el.hidden = !on;
}

function medianGap(live, older) {
  const byTime = new Map(live.map((bar) => [bar.t, bar.c]));
  const diffs = [];
  for (const bar of older) {
    if (byTime.has(bar.t)) diffs.push(byTime.get(bar.t) - bar.c);
  }
  if (diffs.length < 3) {
    const step = TF_MS[state.tf] || 900000;
    for (const bar of live.slice(0, 40)) {
      const near = older.find((item) => Math.abs(item.t - bar.t) <= step * 0.51);
      if (near) diffs.push(bar.c - near.c);
    }
  }
  if (!diffs.length) return 0;
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1];
}

function shiftRaw(bar, delta) {
  if (!delta) return bar;
  return { ...bar, o: bar.o + delta, h: bar.h + delta, l: bar.l + delta, c: bar.c + delta };
}

async function loadOlderHistory() {
  if (histBusy || histDone || !state.rawClosed?.length || !chartApi) return;
  if (Date.now() - histAt < 350) return;
  histAt = Date.now();
  const token = loadToken;
  const spec = specOf(state.symbol);
  const first = state.rawClosed[0].t;
  const before = chartApi.logicalRange?.();
  histBusy = true;
  showHist(true);
  try {
    let incoming = [];
    if (spec.source === "binance") {
      incoming = await binanceOlder(spec.code, INTERVAL_OF(state.tf), first);
      if (incoming.length < 20) histDone = true;
    } else {
      const published = await publishedBars(spec.id, state.tf);
      if (!published.length || published[0].t >= first) {
        histDone = true;
        return;
      }
      if (seamOff == null) seamOff = medianGap(state.rawClosed, published);
      const older = published.filter((bar) => bar.t < first).map((bar) => shiftRaw(bar, seamOff));
      incoming = older.slice(-1800);
      if (!incoming.length) histDone = true;
      else if (incoming[0].t <= published[0].t) histDone = true;
    }
    if (token !== loadToken || !incoming.length) return;
    const have = new Set(state.rawClosed.map((bar) => bar.t));
    const fresh = incoming.filter((bar) => bar.t < first && !have.has(bar.t));
    if (!fresh.length) {
      histDone = true;
      return;
    }
    fresh.sort((a, b) => a.t - b.t);
    state.rawClosed = fresh.concat(state.rawClosed);
    const added = fresh.length;
    const keep = before ? { from: before.from + added, to: before.to + added } : null;
    materialize(false, false, keep);
  } catch (err) {
    console.error(err);
    histDone = true;
  } finally {
    if (token === loadToken) {
      histBusy = false;
      showHist(false);
    }
  }
}

function INTERVAL_OF(tf) {
  return { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1D": "1d" }[tf] || "15m";
}

async function refreshLive() {
  const spec = specOf(state.symbol);
  try {
    if (spec.source === "biquote") {
      const quote = await biquoteQuote(spec.code);
      if (specOf(state.symbol).id !== spec.id) return;
      state.quote = quote;
      state.tickTime = quote.time;
      if (quote.dayPct != null) state.change = quote.dayPct;
      const off = symbolOffset();
      quotes[spec.id] = quote.bid + off;
      if (state.rawForming) {
        const px = quote.mid;
        state.rawForming.c = px;
        state.rawForming.h = Math.max(state.rawForming.h, px);
        state.rawForming.l = Math.min(state.rawForming.l, px);
        state.forming = shiftBar(state.rawForming, off);
        chartApi?.updateForming(state.forming);
      }
      if (!state.hover) renderQuote();
      return;
    }
    if (spec.source === "binance") await refreshTicker();
  } catch { /* keep the last price */ }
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
  if (!tail || !state.rawClosed?.length) return;
  const last = state.rawClosed[state.rawClosed.length - 1];
  const extra = tail.closed.filter((bar) => bar.t > last.t);
  if (!extra.length) {
    if (tail.forming) {
      state.rawForming = tail.forming;
      state.forming = shiftBar(tail.forming, symbolOffset());
      chartApi?.updateForming(state.forming);
    }
    return;
  }
  const step = TF_MS[state.tf];
  if (extra[0].t - last.t > step * 2.5) {
    clearSeries(state.symbol);
    await loadActive(false);
    return;
  }
  state.rawClosed.push(...extra);
  state.rawForming = tail.forming;
  materialize(true, false);
}

let historyReady = false;
let applyingHistory = false;

function snapshot() {
  return {
    tab: state.tab || "engine",
    view: state.engineView || "chart",
    sheet: state.sheet || null,
    lesson: state.lesson || null,
  };
}

function commitNav() {
  if (!historyReady || applyingHistory) return;
  history.pushState(snapshot(), "");
}

function unlockScreen() {
  document.body.style.overflow = "";
  document.documentElement.style.overflow = "";
  const sheet = document.getElementById("sheet");
  if (sheet) sheet.hidden = !state.sheet;
  const pop = document.getElementById("alarmPop");
  if (pop && !pop.innerHTML) pop.hidden = true;
}

function showTab(tab, opts = {}) {
  if (!opts.keepSheet && state.sheet && tab !== state.tab) {
    state.sheet = null;
    renderSheet();
  }
  state.tab = tab;
  for (const name of ["engine", "market", "academy", "account"]) {
    document.getElementById(`view-${name}`).hidden = name !== tab;
  }
  for (const button of document.querySelectorAll("#tabbar button")) button.classList.toggle("on", button.dataset.tab === tab);
  syncChrome();
  unlockScreen();
  if (tab === "market") ensureMarket();
  if (tab === "academy") renderAcademy();
  if (tab === "account") renderAccount();
  if (tab === "engine") requestAnimationFrame(() => chartApi?.resize());
  save();
  if (!opts.silent) commitNav();
}

function setEngineView(view, opts = {}) {
  state.engineView = view === "signals" ? "signals" : "chart";
  const root = document.getElementById("view-engine");
  root.classList.toggle("chart", state.engineView === "chart");
  root.classList.toggle("signals", state.engineView === "signals");
  syncChrome();
  unlockScreen();
  if (state.engineView === "chart") requestAnimationFrame(() => chartApi?.resize());
  save();
  if (!opts.silent) commitNav();
}

function goBack() {
  if (applyingHistory) return;
  if (history.state) {
    history.back();
    return;
  }
  applyingHistory = true;
  state.sheet = null;
  state.lesson = null;
  renderSheet();
  showTab("engine", { silent: true, keepSheet: true });
  setEngineView("chart", { silent: true });
  applyingHistory = false;
  unlockScreen();
}

window.addEventListener("popstate", (event) => {
  const data = event.state || { tab: "engine", view: "chart", sheet: null, lesson: null };
  applyingHistory = true;
  state.sheet = data.sheet || null;
  state.lesson = data.lesson || null;
  renderSheet();
  showTab(data.tab || "engine", { silent: true, keepSheet: true });
  setEngineView(data.view || "chart", { silent: true });
  if ((data.tab || "engine") === "academy") renderAcademy();
  applyingHistory = false;
  unlockScreen();
});

function labels() {
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  document.documentElement.lang = state.lang === "sq" ? "sq" : "en";
  const hint = document.getElementById("hint");
  if (hint) hint.textContent = t("toolHint");
  const back = document.getElementById("backChart");
  if (back) back.textContent = `← ${t("backChart")}`;
  renderDock();
}

function renderDock() {
  const bar = document.getElementById("rangebar");
  if (!bar) return;
  const on = state.autoScale !== false;
  bar.innerHTML = `<button type="button" id="autoBtn" data-act="auto" class="${on ? "on" : "off"}" aria-pressed="${on}">${esc(t("autoScale"))}</button>`;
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
    <p class="muted build-ver" id="buildTag">${esc(t("build"))} ${esc(BUILD)}</p>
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
  if (act === "tab") {
    const tab = button.dataset.tab;
    if (tab === state.tab && !state.sheet && !(tab === "engine" && state.engineView !== "chart") && !(tab === "academy" && state.lesson)) return;
    if (tab === "engine" && state.tab === "engine" && (state.engineView !== "chart" || state.sheet)) {
      if (state.sheet || state.engineView !== "chart") goBack();
      else setEngineView("chart");
      return;
    }
    if (state.sheet) {
      state.sheet = null;
      renderSheet();
    }
    showTab(tab);
  } else if (act === "back") goBack();
  else if (act === "engine-view") {
    if (state.sheet) {
      state.sheet = null;
      renderSheet();
    }
    if (button.dataset.view === "signals" && state.engineView === "signals" && state.tab === "engine") goBack();
    else {
      if (state.tab !== "engine") showTab("engine", { silent: true });
      setEngineView(button.dataset.view || "signals");
    }
  } else if (act === "symbols") {
    if (state.sheet === "symbols") goBack();
    else { state.sheet = "symbols"; renderSheet(); commitNav(); }
  } else if (act === "layers") {
    if (state.sheet === "layers") goBack();
    else { state.sheet = "layers"; renderSheet(); commitNav(); }
  } else if (act === "alarms") {
    if (state.sheet === "alarms") goBack();
    else { state.sheet = "alarms"; renderSheet(); commitNav(); }
  } else if (act === "open-alarm") {
    document.getElementById("alarmPop").hidden = true;
    state.symbol = button.dataset.id;
    if (button.dataset.tf) state.tf = button.dataset.tf;
    state.sheet = null;
    state.hover = null;
    save();
    renderSheet();
    renderTfs();
    showTab("engine", { silent: true, keepSheet: true });
    setEngineView("chart", { silent: true });
    commitNav();
    loadActive(true);
  } else if (act === "cal") {
    state.sheet = "cal";
    renderSheet();
    commitNav();
  } else if (act === "close-sheet") {
    goBack();
  } else if (act === "draw-toggle") {
    state.drawOpen = !state.drawOpen;
    if (!state.drawOpen) {
      state.tool = "cursor";
      chartApi?.setTool("cursor");
      document.getElementById("hint").hidden = true;
    }
    save();
    syncChrome();
  } else if (act === "plan") {
    state.planOpen = !state.planOpen;
    renderPlan();
  } else if (act === "apply-cal") {
    const raw = Number(String(document.getElementById("vanBid")?.value || "").replace(",", "."));
    const bid = state.quote?.bid;
    if (raw > 0 && bid > 0) {
      state.offsets[state.symbol] = raw - bid;
      save();
      materialize(false, false);
      renderSheet();
    }
  } else if (act === "apply-off") {
    const raw = Number(String(document.getElementById("manOff")?.value || "").replace(",", "."));
    if (Number.isFinite(raw)) {
      state.offsets[state.symbol] = raw;
      save();
      materialize(false, false);
      renderSheet();
    }
  } else if (act === "reset-off") {
    delete state.offsets[state.symbol];
    save();
    materialize(false, false);
    renderSheet();
  } else if (act === "symbol") {
    state.symbol = button.dataset.id;
    state.hover = null;
    state.sheet = null;
    state.quote = null;
    save();
    renderSheet();
    renderWatch();
    if (state.tab !== "engine") showTab("engine", { silent: true, keepSheet: true });
    setEngineView("chart", { silent: true });
    commitNav();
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
  } else if (act === "auto") {
    const next = state.autoScale === false;
    state.autoScale = next;
    chartApi?.setAuto(next);
    save();
    renderDock();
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
  }   else if (act === "lesson") {
    state.lesson = button.dataset.id;
    renderAcademy();
    commitNav();
  } else if (act === "lesson-back") {
    goBack();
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
  if (el.dataset.overlay) {
    state.overlays[el.dataset.overlay] = el.checked;
    save();
    paint(false);
    return;
  }
  if (el.id === "labelN") {
    const n = Math.max(1, Math.min(12, Number(el.value) || 3));
    state.labelN = n;
    save();
    paint(false);
    return;
  }
  if (el.id === "alarmMaster") {
    enableAlarms(el.checked);
    return;
  }
  if (el.dataset.alarmSymbol) {
    const id = el.dataset.alarmSymbol;
    const set = new Set(state.alarmSymbols || []);
    if (el.checked) set.add(id); else set.delete(id);
    state.alarmSymbols = [...set];
    save();
    return;
  }
  if (el.dataset.alarmTf) {
    const tf = el.dataset.alarmTf;
    const set = new Set(state.alarmTfs || []);
    if (el.checked) set.add(tf); else set.delete(tf);
    state.alarmTfs = [...set];
    save();
    return;
  }
  if (el.id === "vanBid" || el.id === "manOff") return;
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

async function enableAlarms(on) {
  state.alerts = !!on;
  if (on) {
    try { audioCtx = audioCtx || new AudioContext(); await audioCtx.resume(); } catch { /* sound stays off */ }
    if ("Notification" in window && Notification.permission === "default") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") toast(t("alarmHint"));
    } else if (!("Notification" in window)) toast(t("alarmHint"));
  }
  save();
  syncChrome();
  if (state.sheet === "alarms") renderSheet();
  const account = document.getElementById("alertToggle");
  if (account) account.checked = state.alerts;
  if (on) scanAlarms();
}

document.addEventListener("engine-preview-alarm", () => {
  const spec = specOf(state.symbol);
  const sig = (state.filtered || []).find((item) => !item.waiting && item.validTarget);
  if (spec && sig) showAlarm(spec, state.tf, sig);
});

async function toggleAlerts(on) {
  await enableAlarms(on);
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
  setEngineView(state.engineView, { silent: true });
  try { state.news = (await loadIndex()).calendar || []; }
  catch { state.news = []; }
  showTab(state.tab || "engine", { silent: true });
  history.replaceState(snapshot(), "");
  historyReady = true;
  renderWatch();
  renderTfs();
  renderChips();
  renderDrawbar();
  renderFilters();
  renderQuote();
  document.body.addEventListener("click", onClick);
  document.body.addEventListener("change", onChange);
  await loadActive(true);
  if (new URLSearchParams(location.search).has("probe")) {
    window.__fl = {
      logical: () => chartApi?.logicalRange?.() || null,
      setLogical: (range) => chartApi?.chart.timeScale().setVisibleLogicalRange(range),
      first: () => state.rawClosed?.[0]?.t || null,
      count: () => state.rawClosed?.length || 0,
      done: () => histDone,
      busy: () => histBusy,
      seam: () => seamOff,
      auto: () => chartApi?.chart.priceScale("right").options().autoScale,
      span: () => {
        const series = chartApi?.candles;
        if (!series) return null;
        const top = series.coordinateToPrice(30);
        const mid = series.coordinateToPrice(180);
        if (top == null || mid == null) return null;
        return Math.abs(mid - top);
      },
      autoBtn: () => document.getElementById("autoBtn")?.className || "",
    };
  }
  setInterval(() => {
    const el = document.getElementById("cd");
    if (el) el.textContent = countdown();
    placeAxis();
  }, 1000);
  setInterval(() => { refreshLive(); }, 1500);
  setInterval(() => { scanAlarms(); }, 25000);
  navigator.serviceWorker?.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.type !== "open-signal" || !data.symbol) return;
    state.symbol = data.symbol;
    if (data.tf) state.tf = data.tf;
    showTab("engine", { silent: true, keepSheet: true });
    setEngineView("chart", { silent: true });
    commitNav();
    loadActive(true);
  });
  setInterval(async () => {
    if (document.hidden || state.tab !== "engine") return;
    const spec = specOf(state.symbol);
    if (spec.source === "binance" || spec.source === "biquote") {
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
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      location.reload();
    });
    navigator.serviceWorker.register(`./sw.js?v=${BUILD}`, { updateViaCache: "none" }).then((reg) => {
      if (reg.waiting) reg.waiting.postMessage({ type: "skip-waiting" });
      reg.update().catch(() => {});
    }).catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {});
    });
  }
}

boot();
