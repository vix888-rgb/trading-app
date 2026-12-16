# trading-app

## Trading Signal Desk

Installable trading signal dashboard (PWA). It shows consensus signals from analysis agents and strategies for gold, BTC, and FX, plus a scanner, trade plan, and position-size helper.

Signals are not financial advice. They are statistical opinions from historical data, not recommendations or guarantees.

Open the GitHub Pages site, then install it from the browser: Share > Add to Home Screen on iPhone, or the install icon in Chrome or Edge on desktop.

A GitHub Actions scan rebuilds and publishes `data.json` about every 10 minutes. New BUY or SELL signals on the 1h, 4h, and 1D timeframes send a phone alert. The page reloads the snapshot every 5 minutes while it is open.

## FL Engine

A separate chart app lives at `/engine/` ([open it](https://vix888-rgb.github.io/trading-app/engine/)). It does not replace this desk.

BTC and ETH load live from Binance. Gold, silver, FX and the indices load live OTC spot from [biquote](https://biquote.io) (broker-style bid/ask, not Pax Gold and not futures), polled about every 1.5 seconds. If that feed fails, the page falls back to the Yahoo files in `engine/data` and shows a DELAYED badge. Each symbol can store a Vantage bid offset on the phone. The economic calendar is the current Forex Factory week. No API key is stored in the page.

Signals are calculated only after a candle closes. The backtest numbers on the Signals tab are computed from those candles in the browser. They are not financial advice.
