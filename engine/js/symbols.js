// Symbol specs, pip math, and position size.
// Lot value follows the desk: gold 0.01 lot = $0.10 per pip (pip = $0.10 of price).
// BTC: 1 price unit = $1 per 1 BTC. FX: standard 100,000 contract, USD quote = $10/pip.

export const TF_MS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1D": 86_400_000,
  "1W": 604_800_000,
};

export const TFS = ["1m", "5m", "15m", "1h", "4h", "1D"];

export const HTF = {
  "1m": ["15m", "1h"],
  "5m": ["1h", "4h"],
  "15m": ["1h", "4h"],
  "1h": ["4h", "1D"],
  "4h": ["1D", "1W"],
  "1D": ["1W"],
};

// basis:
//   paxg      live Binance PAXGUSDT (1 token ≈ 1 oz allocated gold)
//   eurusdt   live Binance EURUSDT (EUR/USDT, close to EURUSD)
//   yahoo-fx  Yahoo mid, published on a delay
//   yahoo-fut Yahoo futures, published on a delay
export const SYMBOLS = [
  { id: "XAUUSD", name: "XAUUSD", source: "binance", code: "PAXGUSDT", pipMode: "gold", pipSize: 0.1, spread: 0.3, asset: "metal", ccy: ["USD"], decimals: 2, basis: "paxg" },
  { id: "BTCUSD", name: "BTCUSD", source: "binance", code: "BTCUSDT", pipMode: "unit", pipSize: 1, spread: 8, asset: "crypto", ccy: ["USD"], decimals: 2, basis: "binance" },
  { id: "EURUSD", name: "EURUSD", source: "binance", code: "EURUSDT", pipMode: "fx-usd", pipSize: 0.0001, spread: 0.0001, asset: "fx", ccy: ["EUR", "USD"], decimals: 5, basis: "eurusdt" },
  { id: "USDJPY", name: "USDJPY", source: "published", code: "JPY=X", pipMode: "fx-jpy", pipSize: 0.01, spread: 0.012, asset: "fx", ccy: ["USD", "JPY"], decimals: 3, basis: "yahoo-fx" },
  { id: "USDCHF", name: "USDCHF", source: "published", code: "CHF=X", pipMode: "fx-chf", pipSize: 0.0001, spread: 0.00012, asset: "fx", ccy: ["USD", "CHF"], decimals: 5, basis: "yahoo-fx" },
  { id: "EURCHF", name: "EURCHF", source: "published", code: "EURCHF=X", pipMode: "fx-quote-chf", pipSize: 0.0001, spread: 0.00016, asset: "fx", ccy: ["EUR", "CHF"], decimals: 5, basis: "yahoo-fx" },
  { id: "GBPUSD", name: "GBPUSD", source: "published", code: "GBPUSD=X", pipMode: "fx-usd", pipSize: 0.0001, spread: 0.00012, asset: "fx", ccy: ["GBP", "USD"], decimals: 5, basis: "yahoo-fx" },
  { id: "XAGUSD", name: "XAGUSD", source: "published", code: "SI=F", pipMode: "silver", pipSize: 0.01, spread: 0.03, asset: "metal", ccy: ["USD"], decimals: 3, basis: "yahoo-fut" },
  { id: "ETHUSD", name: "ETHUSD", source: "binance", code: "ETHUSDT", pipMode: "unit", pipSize: 0.1, spread: 0.5, asset: "crypto", ccy: ["USD"], decimals: 2, basis: "binance" },
  { id: "US100", name: "US100", source: "published", code: "NQ=F", pipMode: "index", pipSize: 1, spread: 2, asset: "index", ccy: ["USD"], decimals: 1, basis: "yahoo-fut" },
  { id: "US30", name: "US30", source: "published", code: "YM=F", pipMode: "index", pipSize: 1, spread: 3, asset: "index", ccy: ["USD"], decimals: 1, basis: "yahoo-fut" },
];

export const DEFAULT_IDS = SYMBOLS.map((s) => s.id);

export const ADD_PRESETS = [
  { id: "SOLUSD", name: "SOLUSD", source: "binance", code: "SOLUSDT", pipMode: "unit", pipSize: 0.01, spread: 0.02, asset: "crypto", ccy: ["USD"], decimals: 2, basis: "binance" },
  { id: "XRPUSD", name: "XRPUSD", source: "binance", code: "XRPUSDT", pipMode: "unit", pipSize: 0.0001, spread: 0.0002, asset: "crypto", ccy: ["USD"], decimals: 4, basis: "binance" },
  { id: "BNBUSDT", name: "BNBUSDT", source: "binance", code: "BNBUSDT", pipMode: "unit", pipSize: 0.01, spread: 0.05, asset: "crypto", ccy: ["USD"], decimals: 2, basis: "binance" },
];

const BY_ID = new Map([...SYMBOLS, ...ADD_PRESETS].map((s) => [s.id, s]));

export function getSymbol(id) {
  return BY_ID.get(id) || null;
}

export function inferBinanceSpec(code, price) {
  const symbol = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!symbol.endsWith("USDT") || symbol.length < 5) return null;
  let pipSize = 0.0001;
  let decimals = 4;
  if (price >= 1000) { pipSize = 1; decimals = 2; }
  else if (price >= 50) { pipSize = 0.1; decimals = 2; }
  else if (price >= 1) { pipSize = 0.01; decimals = 3; }
  else if (price >= 0.1) { pipSize = 0.0001; decimals = 4; }
  else { pipSize = 0.000001; decimals = 6; }
  const id = symbol.replace(/USDT$/, "USD");
  return {
    id, name: id, source: "binance", code: symbol, pipMode: "unit", pipSize,
    spread: pipSize * 2, asset: "crypto", ccy: ["USD"], decimals, basis: "binance", custom: true,
  };
}

export function pipValuePerLot(spec, price, usdchf) {
  const px = Number(price);
  switch (spec.pipMode) {
    case "gold": return 10;
    case "silver": return 50;
    case "unit": return spec.pipSize;
    case "fx-usd": return 10;
    case "index": return 1;
    case "fx-jpy": return px > 0 ? 1000 / px : null;
    case "fx-chf": return px > 0 ? 10 / px : null;
    case "fx-quote-chf": {
      const q = usdchf > 0 ? usdchf : null;
      return q ? 10 / q : null;
    }
    default: return null;
  }
}

export function notionalUsd(spec, lots, price, usdchf, eurusd) {
  if (!(lots > 0) || !(price > 0)) return null;
  switch (spec.pipMode) {
    case "gold": return lots * 100 * price;
    case "silver": return lots * 5000 * price;
    case "unit": return lots * price;
    case "index": return lots * price;
    case "fx-usd": return lots * 100000 * price;
    case "fx-jpy": return lots * 100000;
    case "fx-chf": return lots * 100000;
    case "fx-quote-chf": {
      const eur = eurusd > 0 ? eurusd : 1.08;
      return lots * 100000 * eur;
    }
    default: return null;
  }
}

export function positionSize(spec, { entry, sl, riskUsd, price, usdchf, eurusd }) {
  const risk = Math.abs(entry - sl);
  const slPips = risk / spec.pipSize;
  const pv = pipValuePerLot(spec, price || entry, usdchf);
  if (!(slPips > 0) || !(pv > 0) || !(riskUsd > 0)) {
    return { slPips, pipValue: pv, lots: null, notional: null, approx: spec.pipMode === "fx-quote-chf" && !(usdchf > 0) };
  }
  const lots = riskUsd / (slPips * pv);
  const notional = notionalUsd(spec, lots, price || entry, usdchf, eurusd);
  return {
    slPips,
    pipValue: pv,
    lots,
    notional,
    approx: spec.pipMode === "fx-quote-chf" && !(usdchf > 0),
  };
}

export function formatPrice(spec, value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals,
  });
}

export function formatLots(lots) {
  if (lots == null || !Number.isFinite(lots)) return "—";
  if (lots >= 1) return lots.toFixed(2);
  if (lots >= 0.01) return lots.toFixed(3);
  return lots.toFixed(4);
}
