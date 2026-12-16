// Candles, lines, and markers live in lightweight-charts.
// Zones, the trail cloud, labels, and drawings are painted on a canvas above the pane.

import { TRAIL_MULT } from "./compute.js";

const FIB_DRAW = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const seen = new Set();

function warn(err) {
  const message = String(err && err.stack || err);
  if (seen.has(message)) return;
  seen.add(message);
  console.error(message);
}

const NEON = {
  buy: "#39FF14",
  buyGlow: "#00F0FF",
  sell: "#FF2BD6",
  sellGlow: "#FF1744",
};

function traceArrow(ctx, x, y, dir, h, w) {
  const head = h * 0.58;
  const shaft = w * 0.36;
  ctx.beginPath();
  if (dir === 1) {
    ctx.moveTo(x, y);
    ctx.lineTo(x - w, y + head);
    ctx.lineTo(x - shaft, y + head);
    ctx.lineTo(x - shaft, y + h);
    ctx.lineTo(x + shaft, y + h);
    ctx.lineTo(x + shaft, y + head);
    ctx.lineTo(x + w, y + head);
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x - w, y - head);
    ctx.lineTo(x - shaft, y - head);
    ctx.lineTo(x - shaft, y - h);
    ctx.lineTo(x + shaft, y - h);
    ctx.lineTo(x + shaft, y - head);
    ctx.lineTo(x + w, y - head);
  }
  ctx.closePath();
}

function paintNeonArrow(ctx, x, y, dir, hot, hr, vr) {
  const h = (hot ? 46 : 36) * vr;
  const w = (hot ? 18 : 14) * hr;
  const buy = dir === 1;
  const fill = buy ? NEON.buy : NEON.sell;
  const glow = buy ? NEON.buyGlow : NEON.sellGlow;
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16 * hr;
  ctx.fillStyle = glow;
  traceArrow(ctx, x, y, dir, h * 1.08, w * 1.12);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.shadowColor = fill;
  ctx.shadowBlur = 10 * hr;
  ctx.fillStyle = fill;
  ctx.strokeStyle = "#ffffff";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(1.5, 1.6 * hr);
  traceArrow(ctx, x, y, dir, h, w);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

class NeonPane {
  constructor(host) {
    this.host = host;
    this._renderer = { draw: (target) => this.draw(target) };
  }
  zOrder() { return "top"; }
  renderer() { return this._renderer; }
  draw(target) {
    const host = this.host;
    const model = host.model;
    const chart = host.chart;
    const series = host.series;
    if (!model || !chart || !series || !model.overlays?.signals) return;
    const bars = model.bars || [];
    const byTime = new Map(bars.map((bar) => [Math.floor(bar.t / 1000), bar]));
    let vis = null;
    try { vis = chart.timeScale().getVisibleRange(); } catch (err) { warn(err); }
    const signals = (model.signals || []).filter((sig) => !sig.waiting).filter((sig) => {
      if (!vis) return true;
      const sec = Math.floor(sig.time / 1000);
      return sec >= Number(vis.from) - 60 && sec <= Number(vis.to) + 60;
    }).slice(-60);
    if (!signals.length) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hr = scope.horizontalPixelRatio || 1;
      const vr = scope.verticalPixelRatio || 1;
      const gap = 8 * vr;
      for (const sig of signals) {
        const sec = Math.floor(sig.time / 1000);
        const bar = byTime.get(sec);
        if (!bar) continue;
        const shown = host.chartType === "ha" ? host.wick?.get(sec) : null;
        const tip = sig.dir === 1 ? (shown ? shown.l : bar.l) : (shown ? shown.h : bar.h);
        const xCss = chart.timeScale().timeToCoordinate(sec);
        const yCss = series.priceToCoordinate(tip);
        if (xCss == null || yCss == null) continue;
        const y = sig.dir === 1 ? yCss * vr + gap : yCss * vr - gap;
        paintNeonArrow(ctx, xCss * hr, y, sig.dir, sig.id === model.selectedId, hr, vr);
        if (sig.strong) {
          ctx.save();
          ctx.fillStyle = sig.dir === 1 ? NEON.buy : NEON.sell;
          ctx.shadowColor = sig.dir === 1 ? NEON.buyGlow : NEON.sellGlow;
          ctx.shadowBlur = 8 * hr;
          ctx.font = `700 ${Math.round(13 * vr)}px -apple-system, sans-serif`;
          ctx.fillText("+", xCss * hr + 16 * hr, y + (sig.dir === 1 ? 10 * vr : 4 * vr));
          ctx.restore();
        }
      }
    });
  }
}

class NeonArrows {
  constructor() {
    this.model = null;
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    this.view = new NeonPane(this);
    this.chartType = "candles";
    this.wick = new Map();
  }
  attached(param) {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }
  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }
  updateAllViews() {}
  paneViews() { return [this.view]; }
  sync(model) {
    this.model = model;
    this.requestUpdate?.();
  }
}

class PlanPane {
  constructor(host) {
    this.host = host;
    this._renderer = { draw: (target) => this.draw(target) };
  }
  zOrder() { return "top"; }
  renderer() { return this._renderer; }
  draw(target) {
    const host = this.host;
    const model = host.model;
    const chart = host.chart;
    const series = host.series;
    if (!model || !chart || !series) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hr = scope.horizontalPixelRatio || 1;
      const vr = scope.verticalPixelRatio || 1;
      const width = scope.bitmapSize?.width || 0;
      const checks = [];
      if (model.overlays?.zones && model.prep?.range) {
        const range = model.prep.range;
        const yH = series.priceToCoordinate(range.high);
        const yE = series.priceToCoordinate(range.eq);
        const yL = series.priceToCoordinate(range.low);
        if ([yH, yE, yL].every((v) => v != null)) {
          ctx.fillStyle = "rgba(226,75,75,0.10)";
          ctx.fillRect(0, Math.min(yH, yE) * vr, width, Math.abs(yE - yH) * vr);
          ctx.fillStyle = "rgba(31,169,113,0.10)";
          ctx.fillRect(0, Math.min(yE, yL) * vr, width, Math.abs(yL - yE) * vr);
          ctx.save();
          ctx.strokeStyle = "rgba(224,180,76,0.85)";
          ctx.setLineDash([4 * hr, 4 * hr]);
          ctx.beginPath();
          ctx.moveTo(0, yE * vr);
          ctx.lineTo(width, yE * vr);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = `700 ${Math.round(11 * vr)}px -apple-system, sans-serif`;
          ctx.fillStyle = "rgba(255,110,110,1)";
          ctx.fillText("Premium", 6 * hr, Math.min(yH, yE) * vr + 13 * vr);
          ctx.fillStyle = "rgba(80,220,140,1)";
          ctx.fillText("Discount", 6 * hr, Math.max(yE, yL) * vr - 5 * vr);
          ctx.fillStyle = "#e0b44c";
          ctx.fillText("EQ", 6 * hr, yE * vr - 3 * vr);
          ctx.restore();
          checks.push({ price: range.eq, y: yE, label: "EQ" });
        }
      }
      if (model.overlays?.fib !== false) {
        const list = (model.signals || []).filter((sig) => !sig.waiting && sig.tps && sig.tps.length);
        const sig = list.find((item) => item.id === model.selectedId) || list[list.length - 1];
        if (sig) {
          const x1 = chart.timeScale().timeToCoordinate(Math.floor(sig.time / 1000));
          const lines = [
            { price: sig.entry, color: "#e0b44c", label: "E" },
            { price: sig.sl, color: "#e24b4b", label: "SL" },
            ...sig.tps.map((tp, i) => ({ price: tp.price, color: "rgba(31,169,113,0.95)", label: `TP${i + 1}` })),
          ];
          ctx.save();
          ctx.lineWidth = Math.max(1, hr);
          ctx.font = `700 ${Math.round(11 * vr)}px -apple-system, sans-serif`;
          ctx.textBaseline = "bottom";
          for (const line of lines) {
            if (line.price == null || !Number.isFinite(line.price)) continue;
            const y = series.priceToCoordinate(line.price);
            if (y == null) continue;
            const yb = y * vr;
            const xb = x1 == null ? 0 : x1 * hr;
            ctx.strokeStyle = line.color;
            ctx.beginPath();
            ctx.moveTo(Math.max(0, xb), yb);
            ctx.lineTo(width, yb);
            ctx.stroke();
            ctx.fillStyle = line.color;
            ctx.fillText(line.label, Math.max(0, xb) + 4 * hr, yb - 2 * vr);
            checks.push({ price: line.price, y, label: line.label });
          }
          ctx.restore();
        }
      }
      host.lineYs = checks;
    });
  }
}

class PlanLevels {
  constructor() {
    this.model = null;
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    this.view = new PlanPane(this);
    this.lineYs = [];
  }
  attached(param) {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }
  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }
  updateAllViews() {}
  paneViews() { return [this.view]; }
  sync(model) {
    this.model = model;
    this.requestUpdate?.();
  }
}

export function mountChart(el, overlay, hooks) {
  const LW = window.LightweightCharts;
  const chart = LW.createChart(el, {
    layout: {
      background: { type: "solid", color: "#0c0b09" },
      textColor: "#a89f8c",
      fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
    },
    grid: { vertLines: { color: "#221f1a" }, horzLines: { color: "#221f1a" } },
    crosshair: { mode: LW.CrosshairMode.Normal },
    rightPriceScale: { borderColor: "#322e24", scaleMargins: { top: 0.18, bottom: 0.16 } },
    timeScale: { borderColor: "#322e24", timeVisible: true, secondsVisible: false, rightOffset: 5, barSpacing: 7 },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: {
      mouseWheel: true,
      pinch: true,
      axisPressedMouseMove: { time: true, price: true },
      axisDoubleClickReset: { time: true, price: true },
    },
    kineticScroll: { touch: true, mouse: false },
    localization: { timeFormatter: (time) => hooks.formatTime(Number(time)) },
  });
  const candles = chart.addCandlestickSeries({
    upColor: "#1fa971", downColor: "#e24b4b",
    borderUpColor: "#1fa971", borderDownColor: "#e24b4b",
    wickUpColor: "#1fa971", wickDownColor: "#e24b4b",
    priceLineColor: "#e0b44c",
  });
  const ema50 = chart.addLineSeries({ color: "#e0b44c", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const ema200 = chart.addLineSeries({ color: "#7aa2ff", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const vwapLine = chart.addLineSeries({ color: "#c084fc", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const lineSeries = chart.addLineSeries({ color: "#e0b44c", lineWidth: 2, visible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const areaSeries = chart.addAreaSeries({
    lineColor: "#e0b44c", topColor: "rgba(224,180,76,0.35)", bottomColor: "rgba(224,180,76,0.02)",
    lineWidth: 2, visible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
  });
  const neon = new NeonArrows();
  const plan = new PlanLevels();
  candles.attachPrimitive(neon);
  candles.attachPrimitive(plan);
  let chartType = "candles";
  let magnet = false;
  let levelSeries = candles;

  const ctx = overlay.getContext("2d");
  let model = null;
  let theme = {};
  let tool = "cursor";
  let draft = null;
  let priceLines = [];
  let raf = 0;
  let lastCandleTime = 0;
  let lastRowCount = 0;
  let manualScale = false;
  let placed = [];

  function capN() {
    return Math.max(1, Math.min(12, model?.labelN || 3));
  }

  function mark(x, y, text, color) {
    if (x == null || y == null || !text) return;
    let yy = y;
    for (let i = 0; i < 8; i++) {
      if (!placed.some((p) => Math.abs(p.x - x) < 32 && Math.abs(p.y - yy) < 11)) break;
      yy += 11;
    }
    placed.push({ x, y: yy });
    ctx.fillStyle = color;
    ctx.font = "10px -apple-system, sans-serif";
    ctx.fillText(text, x + 2, yy);
  }

  function resize() {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w < 2 || h < 2) return;
    const savedTime = visibleTime();
    const savedPrice = manualScale ? captureRange() : null;
    chart.resize(w, h);
    if (savedTime) {
      try { chart.timeScale().setVisibleRange(savedTime); } catch (err) { warn(err); }
    }
    if (savedPrice) {
      try {
        const scale = priceScale();
        if (scale?.Ao) {
          scale.Ro({ Wn: false });
          scale.Ao(savedPrice.Th(), true);
          chart.priceScale("right").applyOptions({ autoScale: false });
        }
      } catch (err) { warn(err); }
    }
    const box = pane();
    const dpr = window.devicePixelRatio || 1;
    const ow = Math.max(1, box.w);
    const oh = Math.max(1, box.h);
    overlay.width = Math.round(ow * dpr);
    overlay.height = Math.round(oh * dpr);
    overlay.style.width = `${ow}px`;
    overlay.style.height = `${oh}px`;
    overlay.style.pointerEvents = "none";
    placeAxisHit();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlay();
  }

  function schedule() {
    drawOverlay();
  }

  chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    drawOverlay();
    if (range && range.from < 40) hooks.onHistory?.();
  });
  function snapPoint(time, price, y) {
    if (!magnet || !model?.bars?.length) return { time, price };
    let best = null;
    let bestDt = Infinity;
    for (const bar of model.bars) {
      const dt = Math.abs(bar.t / 1000 - time);
      if (dt < bestDt) { bestDt = dt; best = bar; }
    }
    if (!best) return { time, price };
    const sec = Math.floor(best.t / 1000);
    let chosen = price;
    let bestDy = 14;
    for (const value of [best.o, best.h, best.l, best.c]) {
      const yy = candles.priceToCoordinate(value);
      if (yy == null) continue;
      const dy = Math.abs(yy - y);
      if (dy <= bestDy) { bestDy = dy; chosen = value; }
    }
    return { time: sec, price: chosen };
  }

  chart.subscribeClick((param) => {
    if (tool === "cursor" || tool === "magnet" || !param.point || param.time == null) return;
    const raw = hostSeries().coordinateToPrice(param.point.y);
    if (raw == null) return;
    const point = snapPoint(Number(param.time), raw, param.point.y);
    if (tool === "hline") {
      draft = null;
      hooks.onDrawing({ type: "hline", a: point, b: null });
      return;
    }
    if (tool === "text") {
      draft = null;
      hooks.onText(point);
      return;
    }
    if (!draft) {
      draft = point;
      hooks.onDraft(true);
      return;
    }
    hooks.onDrawing({ type: tool, a: draft, b: point });
    draft = null;
    hooks.onDraft(false);
  });
  chart.subscribeCrosshairMove((param) => {
    if (!param.time || !param.seriesData) { hooks.onCross(null); return; }
    const row = param.seriesData.get(hostSeries()) || param.seriesData.get(candles);
    if (!row) { hooks.onCross(null); return; }
    const open = row.open ?? row.value;
    const close = row.close ?? row.value;
    hooks.onCross({ time: Number(param.time) * 1000, o: open, h: row.high ?? close, l: row.low ?? close, c: close });
  });

  new ResizeObserver(resize).observe(el);

  function setTool(next) {
    tool = next;
    if (next === "cursor") draft = null;
    const drawing = next !== "cursor" && next !== "magnet";
    chart.applyOptions({
      handleScroll: { mouseWheel: true, pressedMouseMove: !drawing, horzTouchDrag: !drawing, vertTouchDrag: false },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: !drawing, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
    });
  }

  function hostSeries() {
    if (chartType === "line") return lineSeries;
    if (chartType === "area") return areaSeries;
    return candles;
  }

  function bindNeon() {
    const next = hostSeries();
    for (const prim of [neon, plan]) {
      if (prim.series === next) continue;
      try { candles.detachPrimitive(prim); } catch (err) { /* not attached */ }
      try { lineSeries.detachPrimitive(prim); } catch (err) { /* not attached */ }
      try { areaSeries.detachPrimitive(prim); } catch (err) { /* not attached */ }
      next.attachPrimitive(prim);
    }
  }

  function heikinRows(bars, forming) {
    const src = bars.slice();
    if (forming && (!src.length || forming.t > src[src.length - 1].t)) src.push(forming);
    const rows = [];
    const map = new Map();
    let prevO = null;
    let prevC = null;
    for (const b of src) {
      const close = (b.o + b.h + b.l + b.c) / 4;
      const open = prevO == null ? (b.o + b.c) / 2 : (prevO + prevC) / 2;
      const high = Math.max(b.h, open, close);
      const low = Math.min(b.l, open, close);
      const time = Math.floor(b.t / 1000);
      rows.push({ time, open, high, low, close });
      map.set(time, { h: high, l: low });
      prevO = open;
      prevC = close;
    }
    neon.wick = map;
    return rows;
  }

  function showSeries(rows) {
    const closes = rows.map((row) => ({ time: row.time, value: row.close }));
    const candleOn = chartType === "candles" || chartType === "ha";
    candles.applyOptions({ visible: candleOn, priceLineVisible: candleOn, lastValueVisible: candleOn });
    lineSeries.applyOptions({ visible: chartType === "line", priceLineVisible: chartType === "line", lastValueVisible: chartType === "line" });
    areaSeries.applyOptions({ visible: chartType === "area", priceLineVisible: chartType === "area", lastValueVisible: chartType === "area" });
    candles.setData(candleOn ? rows : []);
    lineSeries.setData(chartType === "line" ? closes : []);
    areaSeries.setData(chartType === "area" ? closes : []);
    neon.chartType = chartType;
    bindNeon();
  }

  function setTheme(next) {
    theme = next;
    chart.applyOptions({
      layout: { background: { type: "solid", color: next.bg }, textColor: next.muted },
      grid: { vertLines: { color: next.grid }, horzLines: { color: next.grid } },
      rightPriceScale: { borderColor: next.line },
      timeScale: { borderColor: next.line },
    });
    candles.applyOptions({ priceLineColor: next.gold });
    ema50.applyOptions({ color: next.gold });
    drawOverlay();
  }

  function setLog(on) {
    chart.priceScale("right").applyOptions({
      mode: on ? LW.PriceScaleMode.Logarithmic : LW.PriceScaleMode.Normal,
    });
  }

  function candleRows(bars, forming) {
    const rows = bars.map((b) => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c }));
    if (forming && rows.length && Math.floor(forming.t / 1000) > rows[rows.length - 1].time) {
      rows.push({ time: Math.floor(forming.t / 1000), open: forming.o, high: forming.h, low: forming.l, close: forming.c });
    }
    return rows;
  }

  function lineRows(bars, values) {
    const rows = [];
    const n = Math.min(bars.length, values.length);
    for (let i = 0; i < n; i++) {
      if (values[i] == null || !Number.isFinite(values[i])) continue;
      rows.push({ time: Math.floor(bars[i].t / 1000), value: values[i] });
    }
    return rows;
  }

  function visibleTime() {
    try { return chart.timeScale().getVisibleRange(); } catch (err) { warn(err); return null; }
  }

  function restoreView(saved, resetView) {
    try {
      if (resetView) {
        const n = lastRowCount || 0;
        chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 130), to: n + 5 });
        return;
      }
      if (saved?.time) {
        let from = Number(saved.time.from);
        let to = Number(saved.time.to);
        if (saved.stickRight && saved.last != null && lastCandleTime > saved.last) {
          const shift = lastCandleTime - saved.last;
          from += shift;
          to += shift;
        }
        chart.timeScale().setVisibleRange({ from, to });
      }
      if (saved?.price && manualScale) {
        const scale = priceScale();
        if (scale?.Ao) {
          scale.Ro({ Wn: false });
          scale.Ao(saved.price.Th(), true);
          chart.priceScale("right").applyOptions({ autoScale: false });
        }
      }
    } catch (err) { warn(err); }
  }

  function setModel(next, opt = {}) {
    model = next;
    const rows = chartType === "ha" ? heikinRows(next.bars, next.forming) : candleRows(next.bars, next.forming);
    if (chartType !== "ha") neon.wick = new Map();
    if (!rows.length) return;
    const saved = opt.resetView ? null : {
      time: visibleTime(),
      price: manualScale ? captureRange() : null,
      stickRight: (() => {
        const logical = logicalRange();
        return !!(logical && lastRowCount && logical.to >= lastRowCount - 1);
      })(),
      last: lastCandleTime || null,
    };
    showSeries(rows);
    lastCandleTime = rows[rows.length - 1].time;
    lastRowCount = rows.length;
    const spec = next.spec;
    candles.applyOptions({
      priceFormat: { type: "price", precision: spec.decimals, minMove: 10 ** -spec.decimals },
    });
    ema50.setData(next.overlays.ema ? lineRows(next.bars, next.prep.ema50) : []);
    ema200.setData(next.overlays.ema ? lineRows(next.bars, next.prep.ema200) : []);
    vwapLine.setData(next.overlays.vwap ? lineRows(next.bars, next.prep.vwap) : []);
    candles.setMarkers([]);
    neon.sync(next);
    plan.sync(next);
    paintLevels();
    restoreView(saved, !!opt.resetView);
    requestAnimationFrame(() => restoreView(saved, !!opt.resetView));
    setTimeout(() => restoreView(saved, !!opt.resetView), 80);
    drawOverlay();
  }

  function logicalRange() {
    return chart.timeScale().getVisibleLogicalRange();
  }

  function paintLevels() {
    for (const line of priceLines) {
      try { levelSeries.removePriceLine(line); } catch (err) { warn(err); }
    }
    priceLines = [];
    levelSeries = hostSeries();
    if (!model.overlays.levels && !model.overlays.h4) return;
    const lv = model.prep.levels;
    const add = (price, title, color) => {
      if (price == null || !Number.isFinite(price)) return;
      priceLines.push(levelSeries.createPriceLine({
        price, title, color,
        lineWidth: 1,
        lineStyle: LW.LineStyle.Dashed,
        axisLabelVisible: true,
        axisLabelColor: color,
        axisLabelTextColor: "#0c0b09",
      }));
    };
    if (model.overlays.levels) {
      add(lv.pdh, "PDH", "#ff6b6b");
      add(lv.pdl, "PDL", "#3dd68c");
      add(lv.mondayHigh, "MonH", "#c084fc");
      add(lv.mondayLow, "MonL", "#a78bfa");
      add(lv.pwh, "PWH", "#6ea2ff");
      add(lv.pwl, "PWL", "#67e8f9");
    }
    if (model.overlays.h4) {
      add(lv.h4h, "4H", "rgba(224,180,76,0.9)");
      add(lv.h4l, "4H", "rgba(224,180,76,0.9)");
    }
  }

  function updateForming(bar) {
    if (!model || !bar) return;
    const time = Math.floor(bar.t / 1000);
    if (time < lastCandleTime) return;
    model.forming = bar;
    if (chartType === "ha") {
      const rows = heikinRows(model.bars, bar);
      if (rows.length) candles.update(rows[rows.length - 1]);
    } else if (chartType === "line") {
      lineSeries.update({ time, value: bar.c });
    } else if (chartType === "area") {
      areaSeries.update({ time, value: bar.c });
    } else {
      candles.update({ time, open: bar.o, high: bar.h, low: bar.l, close: bar.c });
    }
    lastCandleTime = time;
    neon.sync(model);
    schedule();
  }

  function pane() {
    let pw = 56;
    let th = 28;
    try { pw = chart.priceScale("right").width(); } catch (err) { warn(err); }
    try { th = chart.timeScale().height(); } catch (err) { warn(err); }
    return { w: el.clientWidth - pw, h: el.clientHeight - th };
  }

  function xOf(sec) {
    return chart.timeScale().timeToCoordinate(sec);
  }
  function yOf(price) {
    return candles.priceToCoordinate(price);
  }

  function drawOverlay() {
    if (!model) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    ctx.clearRect(0, 0, w, h);
    placed = [];
    const box = pane();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, Math.max(0, box.w), Math.max(0, box.h));
    ctx.clip();
    try {
      if (model.overlays.sessions) drawSessions(box);
      if (model.overlays.ob) drawZones(model.prep.obs, "ob");
      if (model.overlays.fvg) drawZones(model.prep.gaps, "fvg");
      if (model.overlays.trail) drawTrail(box);
      if (model.overlays.structure) drawEvents();
      if (model.overlays.sweeps) drawSweeps();
      drawUser(box);
      if (draft) drawDraft(box);
    } catch (err) {
      warn(err);
    }
    ctx.restore();
  }

  function visibleRange() {
    const range = chart.timeScale().getVisibleRange();
    if (!range) return null;
    return { from: Number(range.from), to: Number(range.to) };
  }

  function drawSessions() {
    const vis = visibleRange();
    if (!vis) return;
    const colors = { asia: "rgba(140,160,190,0.05)", london: "rgba(224,180,76,0.05)", ny: "rgba(80,140,255,0.05)" };
    const strokes = { asia: "rgba(140,160,190,0.28)", london: "rgba(224,180,76,0.28)", ny: "rgba(110,162,255,0.28)" };
    const boxes = model.prep.boxes.slice(-capN());
    for (const box of boxes) {
      const x1 = xOf(Math.floor(box.start / 1000));
      const x2 = xOf(Math.floor(box.end / 1000));
      const y1 = yOf(box.high);
      const y2 = yOf(box.low);
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
      if (x2 < 0 && x1 < 0) continue;
      ctx.fillStyle = colors[box.name];
      ctx.strokeStyle = strokes[box.name];
      ctx.lineWidth = 1;
      const left = Math.min(x1, x2);
      const width = Math.max(2, Math.abs(x2 - x1));
      ctx.fillRect(left, Math.min(y1, y2), width, Math.abs(y2 - y1));
      ctx.strokeRect(left, Math.min(y1, y2), width, Math.abs(y2 - y1));
    }
  }

  function drawRange(box) {
    const range = model.prep.range;
    if (!range) return;
    const yH = yOf(range.high);
    const yE = yOf(range.eq);
    const yL = yOf(range.low);
    if (yH == null || yE == null || yL == null) return;
    ctx.fillStyle = "rgba(226,75,75,0.10)";
    ctx.fillRect(0, Math.min(yH, yE), box.w, Math.abs(yE - yH));
    ctx.fillStyle = "rgba(31,169,113,0.10)";
    ctx.fillRect(0, Math.min(yE, yL), box.w, Math.abs(yL - yE));
    ctx.strokeStyle = "rgba(224,180,76,0.45)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, yE);
    ctx.lineTo(box.w, yE);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "700 11px -apple-system, sans-serif";
    ctx.fillStyle = "rgba(255,110,110,1)";
    ctx.fillText("Premium", 6, Math.min(yH, yE) + 13);
    ctx.fillStyle = "rgba(80,220,140,1)";
    ctx.fillText("Discount", 6, Math.max(yE, yL) - 5);
    mark(6, yE - 3, "EQ", theme.gold || "#e0b44c");
  }

  function drawZones(items, kind) {
    const vis = visibleRange();
    if (!vis) return;
    const bars = model.prep.bars;
    let shown = 0;
    const limit = capN();
    for (let n = items.length - 1; n >= 0 && shown < limit; n--) {
      const zone = items[n];
      const endIndex = zone.mitigated ?? zone.filled;
      if (endIndex != null && endIndex < bars.length - 1 && Math.floor(bars[endIndex].t / 1000) < vis.from) continue;
      const x1 = xOf(Math.floor(bars[zone.i].t / 1000));
      const endTime = endIndex != null && bars[endIndex] ? Math.floor(bars[endIndex].t / 1000) : vis.to;
      const x2 = xOf(endTime);
      const y1 = yOf(zone.top);
      const y2 = yOf(zone.bottom);
      if (x1 == null || y1 == null || y2 == null) continue;
      const bull = zone.dir === 1;
      ctx.fillStyle = kind === "ob"
        ? (bull ? "rgba(31,169,113,0.07)" : "rgba(226,75,75,0.07)")
        : (bull ? "rgba(110,162,255,0.07)" : "rgba(176,120,255,0.07)");
      const right = x2 == null ? el.clientWidth : x2;
      const top = Math.min(y1, y2);
      ctx.fillRect(x1, top, Math.max(4, right - x1), Math.abs(y2 - y1));
      mark(x1, top + 10, kind === "ob" ? "OB" : "FVG", bull ? "rgba(31,169,113,0.85)" : "rgba(226,75,75,0.85)");
      shown++;
    }
  }

  function trailPoint(i, bar) {
    const prep = model.prep;
    const base = prep.trail.trail[i];
    const dir = prep.trail.dir[i];
    const a = prep.atrTrail[i];
    if (base == null || !dir || a == null) return null;
    return { dir, trail: base, band: a * 0.85 };
  }

  function liveTrail() {
    const prep = model.prep;
    const forming = model.forming;
    const i = prep.bars.length - 1;
    if (!forming || i < 0) return null;
    const a = prep.atrTrail[i];
    const prev = prep.trail.trail[i];
    let dir = prep.trail.dir[i];
    if (a == null || prev == null || !dir) return null;
    const c = forming.c;
    const nup = c - TRAIL_MULT * a;
    const ndn = c + TRAIL_MULT * a;
    let trail;
    if (dir === 1) {
      trail = Math.max(nup, prev);
      if (c < trail) { dir = -1; trail = ndn; }
    } else {
      trail = Math.min(ndn, prev);
      if (c > trail) { dir = 1; trail = nup; }
    }
    return { time: Math.floor(forming.t / 1000), dir, trail, band: a * 0.85 };
  }

  function drawTrail(box) {
    const prep = model.prep;
    const vis = visibleRange();
    if (!vis) return;
    const pts = [];
    for (let i = 0; i < prep.bars.length; i++) {
      const sec = Math.floor(prep.bars[i].t / 1000);
      if (sec < vis.from - 3600) continue;
      if (sec > vis.to + 3600) break;
      const p = trailPoint(i);
      if (!p) continue;
      pts.push({ time: sec, ...p });
    }
    const live = liveTrail();
    if (live) pts.push(live);
    if (pts.length < 2) return;
    ctx.lineWidth = 1;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const x1 = xOf(a.time);
      const x2 = xOf(b.time);
      const yT1 = yOf(a.trail);
      const yT2 = yOf(b.trail);
      const yB1 = yOf(a.dir === 1 ? a.trail - a.band : a.trail + a.band);
      const yB2 = yOf(b.dir === 1 ? b.trail - b.band : b.trail + b.band);
      if ([x1, x2, yT1, yT2, yB1, yB2].some((v) => v == null)) continue;
      const bull = b.dir === 1;
      ctx.fillStyle = bull ? "rgba(70,140,230,0.38)" : "rgba(190,55,55,0.40)";
      ctx.beginPath();
      ctx.moveTo(x1, yT1);
      ctx.lineTo(x2, yT2);
      ctx.lineTo(x2, yB2);
      ctx.lineTo(x1, yB1);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = bull ? "rgba(120,170,255,0.9)" : "rgba(226,90,90,0.9)";
      ctx.beginPath();
      ctx.moveTo(x1, yT1);
      ctx.lineTo(x2, yT2);
      ctx.stroke();
    }
  }

  function drawEvents() {
    const vis = visibleRange();
    if (!vis) return;
    const bars = model.prep.bars;
    let shown = 0;
    for (let n = model.prep.events.length - 1; n >= 0 && shown < capN(); n--) {
      const ev = model.prep.events[n];
      const sec = Math.floor(bars[ev.i].t / 1000);
      if (sec < vis.from || sec > vis.to) continue;
      const x = xOf(sec);
      const y = yOf(ev.swing);
      const label = ev.kind === "CHoCH+" ? "CHoCH+" : ev.kind;
      mark(x, ev.dir === 1 ? y - 4 : y + 10, label, ev.dir === 1 ? "#1fa971" : "#e24b4b");
      shown++;
    }
  }

  function drawSweeps() {
    const vis = visibleRange();
    if (!vis) return;
    const bars = model.prep.bars;
    let shown = 0;
    for (let n = model.prep.sweeps.length - 1; n >= 0 && shown < capN(); n--) {
      const sw = model.prep.sweeps[n];
      const sec = Math.floor(bars[sw.i].t / 1000);
      if (sec < vis.from || sec > vis.to) continue;
      const x = xOf(sec);
      const y = yOf(sw.dir === 1 ? bars[sw.i].l : bars[sw.i].h);
      if (x == null || y == null) continue;
      mark(x, sw.dir === 1 ? y + 10 : y - 2, "×", "#e0b44c");
      shown++;
    }
  }

  function drawSignalFibs(box) {
    const vis = visibleRange();
    if (!vis) return;
    const list = model.signals.filter((s) => !s.waiting && s.tps && s.tps.length);
    const selected = list.find((s) => s.id === model.selectedId) || list[list.length - 1];
    if (selected) drawFib(selected, true, box);
  }

  function drawFib(sig, strong, box) {
    const x1 = xOf(Math.floor(sig.time / 1000));
    if (x1 == null) return;
    const x2 = box.w;
    ctx.lineWidth = 1;
    const lines = [
      { price: sig.entry, color: strong ? "#e0b44c" : "rgba(224,180,76,0.35)", label: "E" },
      { price: sig.sl, color: strong ? "#e24b4b" : "rgba(226,75,75,0.35)", label: "SL" },
      ...sig.tps.map((tp, i) => ({
        price: tp.price,
        color: strong ? "rgba(31,169,113,0.95)" : "rgba(31,169,113,0.28)",
        label: `TP${i + 1}`,
      })),
    ];
    for (const line of lines) {
      const y = yOf(line.price);
      if (y == null) continue;
      ctx.strokeStyle = line.color;
      ctx.setLineDash(strong ? [] : [3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.max(0, x1), y);
      ctx.lineTo(x2, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (strong) mark(Math.max(0, x1), y - 2, line.label, line.color);
    }
  }

  function drawUser(box) {
    for (const d of model.drawings || []) strokeDrawing(d, box, false);
  }

  function drawDraft(box) {
    if (!draft) return;
    const y = yOf(draft.price);
    const x = xOf(draft.time);
    if (x == null || y == null) return;
    ctx.fillStyle = "#e0b44c";
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  function strokeDrawing(d, box, ghost) {
    ctx.strokeStyle = ghost ? "rgba(224,180,76,0.5)" : "#e0b44c";
    ctx.fillStyle = "rgba(224,180,76,0.12)";
    ctx.lineWidth = 1.3;
    if (d.type === "hline") {
      const y = yOf(d.a.price);
      if (y == null) return;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(box.w, y);
      ctx.stroke();
      return;
    }
    if (d.type === "text") {
      const x = xOf(d.a.time);
      const y = yOf(d.a.price);
      if (x == null || y == null) return;
      ctx.fillStyle = "#fff";
      ctx.font = "12px -apple-system, sans-serif";
      ctx.fillText(d.text || "", x, y);
      return;
    }
    if (!d.b) return;
    const x1 = xOf(d.a.time);
    const x2 = xOf(d.b.time);
    const y1 = yOf(d.a.price);
    const y2 = yOf(d.b.price);
    if ([x1, x2, y1, y2].some((v) => v == null)) return;
    if (d.type === "trend" || d.type === "ray" || d.type === "measure") {
      let xEnd = x2;
      let yEnd = y2;
      if (d.type === "ray" && Math.abs(x2 - x1) > 0.5) {
        const span = (box.w - x1) / (x2 - x1);
        const scale = Math.max(span, 1);
        xEnd = x1 + (x2 - x1) * scale;
        yEnd = y1 + (y2 - y1) * scale;
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(xEnd, yEnd);
      ctx.stroke();
      if (d.type === "measure") {
        const bars = model?.bars || [];
        const lo = Math.min(d.a.time, d.b.time);
        const hi = Math.max(d.a.time, d.b.time);
        const count = bars.filter((bar) => bar.t / 1000 >= lo && bar.t / 1000 <= hi).length;
        const delta = Math.abs(d.a.price - d.b.price);
        const digits = model?.spec?.decimals ?? 2;
        ctx.fillStyle = "#fff";
        ctx.font = "10px -apple-system, sans-serif";
        ctx.fillText(`Δ ${delta.toFixed(digits)} · ${count}`, (x1 + x2) / 2, (y1 + y2) / 2 - 4);
      }
    } else if (d.type === "rect") {
      ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    } else if (d.type === "fib") {
      ctx.font = "10px -apple-system, sans-serif";
      for (const level of FIB_DRAW) {
        const price = d.b.price + (d.a.price - d.b.price) * level;
        const y = yOf(price);
        if (y == null) continue;
        ctx.beginPath();
        ctx.moveTo(Math.min(x1, x2), y);
        ctx.lineTo(Math.max(x1, x2), y);
        ctx.stroke();
        ctx.fillStyle = "#e0b44c";
        ctx.fillText(String(level), Math.max(x1, x2) + 4, y - 2);
      }
    }
  }

  function screenshot(title, footer) {
    const shot = chart.takeScreenshot();
    const out = document.createElement("canvas");
    out.width = shot.width;
    out.height = shot.height + 36;
    const g = out.getContext("2d");
    g.fillStyle = theme.bg || "#0c0b09";
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(shot, 0, 0);
    const dw = shot.width;
    const dh = shot.height * (el.clientHeight ? (el.clientWidth / el.clientWidth) : 1);
    g.drawImage(overlay, 0, 0, overlay.width, overlay.height, 0, 0, dw, shot.height);
    g.fillStyle = "#e0b44c";
    g.font = "15px -apple-system, sans-serif";
    const line = `${title}  ·  ${footer}`;
    g.fillText(line, 12, shot.height + 24);
    return out;
  }

  function setChartType(next, opt = {}) {
    chartType = next === "ha" || next === "line" || next === "area" ? next : "candles";
    if (model && !opt.silent) setModel(model, {});
  }

  function setAuto(on) {
    manualScale = !on;
    if (on) {
      const reset = () => null;
      candles.applyOptions({ autoscaleInfoProvider: reset });
      lineSeries.applyOptions({ autoscaleInfoProvider: reset });
      areaSeries.applyOptions({ autoscaleInfoProvider: reset });
    }
    chart.priceScale("right").applyOptions({ autoScale: !!on });
  }

  function markManual() {
    if (manualScale) return;
    manualScale = true;
    hooks.onAuto?.(false);
  }

  function setMagnet(on) {
    magnet = !!on;
  }

  function setRange(ms) {
    if (!model?.bars?.length) return;
    if (!ms) {
      chart.timeScale().fitContent();
      return;
    }
    const last = model.bars[model.bars.length - 1].t / 1000;
    const step = model.bars.length > 1 ? (model.bars.at(-1).t - model.bars.at(-2).t) / 1000 : 900;
    try {
      chart.timeScale().setVisibleRange({ from: last - ms / 1000, to: last + step * 4 });
    } catch (err) { warn(err); }
  }

  function priceY(price) {
    if (price == null) return null;
    return candles.priceToCoordinate(price);
  }

  function priceScale() {
    try { return chart.priceScale("right").Ii?.() || null; } catch (err) { warn(err); return null; }
  }

  function captureRange() {
    const scale = priceScale();
    const range = scale?.Ih?.();
    if (!range?.Th) return null;
    return range.Th();
  }

  function applyFactor(snap, factor) {
    const scale = priceScale();
    if (!scale || !snap?.Th) return false;
    const next = snap.Th();
    next.Oh(Math.max(0.08, Math.min(30, factor)));
    scale.Ro({ Wn: false });
    scale.Ao(next, true);
    chart.priceScale("right").applyOptions({ autoScale: false });
    drawOverlay();
    return true;
  }

  function placeAxisHit() {
    const hit = el.parentElement?.querySelector("#axisTouch");
    if (!hit) return;
    let pw = 56;
    let th = 28;
    try { pw = chart.priceScale("right").width() || 56; } catch (err) { warn(err); }
    try { th = chart.timeScale().height() || 28; } catch (err) { warn(err); }
    hit.style.width = `${Math.max(48, pw)}px`;
    hit.style.bottom = `${th}px`;
  }

  const axisHit = el.parentElement?.querySelector("#axisTouch");
  let axisGesture = null;
  let pinchGesture = null;
  let lastAxisTap = 0;

  function localY(clientY) {
    return clientY - el.getBoundingClientRect().top;
  }

  function beginAxis(clientY) {
    const snap = captureRange();
    if (!snap) return;
    axisGesture = { y: localY(clientY), snap, moved: false, h: pane().h || el.clientHeight };
  }

  function dragAxis(clientY) {
    if (!axisGesture) return;
    const y = localY(clientY);
    if (Math.abs(y - axisGesture.y) > 3) axisGesture.moved = true;
    const fromBottom0 = Math.max(12, axisGesture.h - axisGesture.y);
    const fromBottom = Math.max(12, axisGesture.h - y);
    applyFactor(axisGesture.snap, fromBottom0 / fromBottom);
    if (axisGesture.moved) markManual();
  }

  function endAxis() {
    const moved = !!axisGesture?.moved;
    axisGesture = null;
    if (moved) {
      hooks.onAuto?.(false);
      return;
    }
    const now = Date.now();
    if (now - lastAxisTap < 320) {
      setAuto(true);
      hooks.onAuto?.(true);
      lastAxisTap = 0;
    } else lastAxisTap = now;
  }

  if (axisHit) {
    axisHit.addEventListener("touchstart", (ev) => {
      if (ev.touches.length !== 1) return;
      ev.preventDefault();
      ev.stopPropagation();
      beginAxis(ev.touches[0].clientY);
    }, { passive: false });
    axisHit.addEventListener("touchmove", (ev) => {
      if (!axisGesture || ev.touches.length !== 1) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragAxis(ev.touches[0].clientY);
    }, { passive: false });
    axisHit.addEventListener("touchend", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      endAxis();
    }, { passive: false });
    axisHit.addEventListener("touchcancel", () => { axisGesture = null; });
  }

  const wrap = el.parentElement;
  wrap?.addEventListener("touchstart", (ev) => {
    if (ev.touches.length !== 2) return;
    const snap = captureRange();
    if (!snap) return;
    pinchGesture = {
      dy: Math.abs(ev.touches[0].clientY - ev.touches[1].clientY),
      snap,
    };
  }, { passive: true });
  wrap?.addEventListener("touchmove", (ev) => {
    if (!pinchGesture || ev.touches.length !== 2) return;
    const dy = Math.abs(ev.touches[0].clientY - ev.touches[1].clientY);
    const factor = pinchGesture.dy / Math.max(16, dy);
    if (Math.abs(factor - 1) > 0.04) {
      applyFactor(pinchGesture.snap, factor);
      markManual();
    }
  }, { passive: true });
  wrap?.addEventListener("touchend", (ev) => {
    if (ev.touches.length < 2) pinchGesture = null;
  });

  function scrollTo(sec, step) {
    const width = step > 0 ? step : 900;
    try {
      chart.timeScale().setVisibleRange({ from: sec - width * 50, to: sec + width * 18 });
    } catch (err) { warn(err); }
  }

  resize();
  return {
    setModel, setTheme, setTool, setLog, setAuto, setChartType, setRange, setMagnet, priceY, logicalRange,
    planYs: () => plan.lineYs || [],
    updateForming, resize, screenshot, scrollTo, chart, candles,
  };
}
