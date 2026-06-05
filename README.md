# Scalping Monitor

Static Binance Spot monitor for high-volume momentum scalping candidates.

Open `index.html` in a browser, enter Binance symbols such as `BTCUSDT, ETHUSDT, SOLUSDT`, and press **Start**.

The monitor uses public Binance REST endpoints:

- `/api/v3/ticker/24hr`
- `/api/v3/ticker` with `1m` and `5m` rolling windows
- `/api/v3/ticker/bookTicker`
- `/api/v3/depth`
- `/api/v3/trades`

It follows the same trade-flow interpretation used in `claude-trader/recent_trades_every_minute.py`: `isBuyerMaker === false` is counted as buy-side taker flow, and `isBuyerMaker === true` is counted as sell-side taker flow.
