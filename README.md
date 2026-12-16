# trading-app

## Trading Signal Desk

Installable trading signal dashboard (PWA). It shows consensus signals from analysis agents and strategies for gold, BTC, and FX, plus a scanner, trade plan, and position-size helper.

Signals are not financial advice. They are statistical opinions from historical data, not recommendations or guarantees.

Open the GitHub Pages site, then install it from the browser: Share > Add to Home Screen on iPhone, or the install icon in Chrome or Edge on desktop.

A GitHub Actions scan rebuilds and publishes `data.json` about every 10 minutes. New BUY or SELL signals on the 1h, 4h, and 1D timeframes send a phone alert. The page reloads the snapshot every 5 minutes while it is open.

## FL Engine

A separate chart app lives at `/engine/` ([open it](https://vix888-rgb.github.io/trading-app/engine/)). It does not replace this desk.

BTC, ETH, gold (PAXGUSDT), and EUR (EURUSDT) load live from Binance in the browser. USDJPY, USDCHF, EURCHF, GBPUSD, silver, US100, and US30 are Yahoo candles written to `engine/data` about every 30 minutes by `.github/workflows/engine-candles.yml`. Silver and the indices are futures. The economic calendar is the current Forex Factory week via faireconomy.media. No API key is stored in the page.

Signals are calculated only after a candle closes. The backtest numbers on the Signals tab are computed from those candles in the browser. They are not financial advice.
