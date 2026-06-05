const BINANCE_BASE = "https://api.binance.com";

const els = {
  symbolsInput: document.querySelector("#symbolsInput"),
  refreshInput: document.querySelector("#refreshInput"),
  tradeLimitInput: document.querySelector("#tradeLimitInput"),
  startButton: document.querySelector("#startButton"),
  stopButton: document.querySelector("#stopButton"),
  watchlistBody: document.querySelector("#watchlistBody"),
  connectionStatus: document.querySelector("#connectionStatus"),
  symbolCount: document.querySelector("#symbolCount"),
  totalBuyFlow: document.querySelector("#totalBuyFlow"),
  totalSellFlow: document.querySelector("#totalSellFlow"),
  lastUpdate: document.querySelector("#lastUpdate"),
  detailsPanel: document.querySelector("#detailsPanel"),
};

let timerId = null;
let latestRows = [];
let selectedSymbol = null;
let monitorRunning = false;
const ratioHistory = new Map();
const MAX_HISTORY_POINTS = 60;

function parseSymbols(value) {
  return [...new Set(
    value
      .split(/[,\s]+/)
      .map((symbol) => symbol.trim().toUpperCase())
      .filter(Boolean),
  )];
}

function money(value, maximumFractionDigits = 0) {
  if (!Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits,
  }).format(value);
}

function number(value, maximumFractionDigits = 4) {
  if (!Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(value);
}

function percent(value) {
  if (!Number.isFinite(value)) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function sideClass(value) {
  if (!Number.isFinite(value) || value === 0) return "neutral";
  return value > 0 ? "up" : "down";
}

function setStatus(text, type = "") {
  els.connectionStatus.textContent = text;
  els.connectionStatus.className = `status ${type}`.trim();
}

function nextAlignedDelay(refreshMs) {
  const now = Date.now();
  const remainder = now % refreshMs;
  return remainder === 0 ? 0 : refreshMs - remainder;
}

function formatClockTime(date) {
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function ratioClass(value) {
  return value === null || !Number.isFinite(value)
    ? "neutral"
    : value >= 1
      ? "up"
      : "down";
}

function recordRatioHistory(rows) {
  rows.forEach((row) => {
    const history = ratioHistory.get(row.symbol) || [];
    history.push({
      time: row.updatedAt,
      price: row.lastPrice,
      ratio: row.flowRatio,
      buyFlow: row.buyFlow,
      sellFlow: row.sellFlow,
    });
    ratioHistory.set(row.symbol, history.slice(-MAX_HISTORY_POINTS));
  });
}

function renderRatioHistory(symbol) {
  const history = ratioHistory.get(symbol) || [];
  if (!history.length) {
    return "";
  }

  const visibleHistory = history.slice(-24);
  const finiteFactors = visibleHistory
    .map((point) => point.ratio)
    .filter((ratio) => Number.isFinite(ratio) && ratio > 0)
    .map((ratio) => Math.max(ratio, 1 / ratio));
  const maxFactor = Math.max(2, ...finiteFactors);
  const bars = visibleHistory
    .map((point) => {
      const ratio =
        Number.isFinite(point.ratio) && point.ratio > 0 ? point.ratio : 1;
      const factor = Math.max(ratio, 1 / ratio);
      const height = Math.max(8, Math.min(100, ((factor - 1) / (maxFactor - 1)) * 100));
      const directionClass = ratio >= 1 ? "up" : "down";
      const title = `${formatClockTime(point.time)} price ${number(point.price, 8)} ratio ${point.ratio === null ? "-" : number(point.ratio, 3)}`;
      return `
        <span class="history-slot ${directionClass}" title="${title}">
          <span class="history-bar" style="height: ${height}%"></span>
        </span>
      `;
    })
    .join("");
  const recentRows = history
    .slice(-8)
    .reverse()
    .map(
      (point) => `
        <tr>
          <td>${formatClockTime(point.time)}</td>
          <td>${number(point.price, 8)}</td>
          <td class="${ratioClass(point.ratio)}">${point.ratio === null ? "-" : number(point.ratio, 3)}</td>
          <td class="up">${money(point.buyFlow, 0)}</td>
          <td class="down">${money(point.sellFlow, 0)}</td>
        </tr>
      `,
    )
    .join("");

  return `
    <div class="history-panel">
      <div class="history-head">
        <h2>Buy / Sell Ratio History</h2>
        <span>Last ${history.length} refreshes</span>
      </div>
      <div class="history-chart" aria-label="Buy sell ratio history">${bars}</div>
      <table class="history-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Price</th>
            <th>Ratio</th>
            <th>Buy Flow</th>
            <th>Sell Flow</th>
          </tr>
        </thead>
        <tbody>${recentRows}</tbody>
      </table>
    </div>
  `;
}

async function binance(path, params = {}) {
  const url = new URL(path, BINANCE_BASE);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, value);
    }
  });

  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${response.status} ${response.statusText}: ${text}`);
  }
  return response.json();
}

async function fetchTickerWindow(symbol, windowSize) {
  return binance("/api/v3/ticker", {
    symbol,
    windowSize,
    type: "FULL",
    symbolStatus: "TRADING",
  });
}

async function fetchSymbolSnapshot(symbol, tradeLimit) {
  const [ticker24h, ticker1m, ticker5m, bookTicker, depth, trades] =
    await Promise.all([
      binance("/api/v3/ticker/24hr", { symbol, symbolStatus: "TRADING" }),
      fetchTickerWindow(symbol, "1m"),
      fetchTickerWindow(symbol, "5m"),
      binance("/api/v3/ticker/bookTicker", { symbol, symbolStatus: "TRADING" }),
      binance("/api/v3/depth", { symbol, limit: 100, symbolStatus: "TRADING" }),
      binance("/api/v3/trades", { symbol, limit: tradeLimit }),
    ]);

  const parsedTrades = trades.map((trade) => {
    const price = Number(trade.price);
    const qty = Number(trade.qty);
    const quote = Number(trade.quoteQty || price * qty);
    return {
      price,
      qty,
      quote,
      side: trade.isBuyerMaker ? "sell" : "buy",
      time: trade.time,
    };
  });

  const buyFlow = parsedTrades
    .filter((trade) => trade.side === "buy")
    .reduce((sum, trade) => sum + trade.quote, 0);
  const sellFlow = parsedTrades
    .filter((trade) => trade.side === "sell")
    .reduce((sum, trade) => sum + trade.quote, 0);
  const flowRatio = sellFlow > 0 ? buyFlow / sellFlow : null;
  const buyPressure = buyFlow + sellFlow > 0 ? buyFlow / (buyFlow + sellFlow) : null;

  const bid = Number(bookTicker.bidPrice);
  const ask = Number(bookTicker.askPrice);
  const mid = (bid + ask) / 2;
  const spreadPct = mid > 0 ? ((ask - bid) / mid) * 100 : null;

  const lastPrice = Number(ticker24h.lastPrice);
  const nearRange = lastPrice * 0.001;
  const bidDepth = depth.bids.reduce((sum, [price, qty]) => {
    const levelPrice = Number(price);
    return lastPrice - levelPrice <= nearRange
      ? sum + levelPrice * Number(qty)
      : sum;
  }, 0);
  const askDepth = depth.asks.reduce((sum, [price, qty]) => {
    const levelPrice = Number(price);
    return levelPrice - lastPrice <= nearRange
      ? sum + levelPrice * Number(qty)
      : sum;
  }, 0);
  const bookImbalance =
    bidDepth + askDepth > 0 ? bidDepth / (bidDepth + askDepth) : null;

  return {
    symbol,
    lastPrice,
    change1m: Number(ticker1m.priceChangePercent),
    change5m: Number(ticker5m.priceChangePercent),
    change24h: Number(ticker24h.priceChangePercent),
    quoteVolume24h: Number(ticker24h.quoteVolume),
    tradeCount24h: Number(ticker24h.count),
    spreadPct,
    buyFlow,
    sellFlow,
    flowRatio,
    buyPressure,
    bidDepth,
    askDepth,
    bookImbalance,
    largestTrade: parsedTrades.sort((a, b) => b.quote - a.quote)[0] || null,
    updatedAt: new Date(),
  };
}

function classifySignal(row) {
  const tightSpread = row.spreadPct !== null && row.spreadPct <= 0.12;
  const strongBuyFlow = row.buyPressure !== null && row.buyPressure >= 0.58;
  const strongSellFlow = row.buyPressure !== null && row.buyPressure <= 0.42;

  if (tightSpread && row.change1m > 0 && row.change5m > 0 && strongBuyFlow) {
    return { label: "LONG WATCH", className: "long" };
  }

  if (tightSpread && row.change1m < 0 && row.change5m < 0 && strongSellFlow) {
    return { label: "SHORT WATCH", className: "short" };
  }

  if (!tightSpread) {
    return { label: "WIDE SPREAD", className: "" };
  }

  return { label: "WAIT", className: "" };
}

function renderRows(rows) {
  if (!rows.length) {
    els.watchlistBody.innerHTML =
      '<tr><td colspan="10" class="empty">Add symbols and press Start.</td></tr>';
    return;
  }

  els.watchlistBody.innerHTML = rows
    .map((row) => {
      const signal = classifySignal(row);
      const selectedClass = row.symbol === selectedSymbol ? "selected" : "";
      return `
        <tr data-symbol="${row.symbol}" class="${selectedClass}">
          <td><strong>${row.symbol}</strong></td>
          <td>${number(row.lastPrice, 8)}</td>
          <td class="${sideClass(row.change1m)}">${percent(row.change1m)}</td>
          <td class="${sideClass(row.change5m)}">${percent(row.change5m)}</td>
          <td class="${sideClass(row.change24h)}">${percent(row.change24h)}</td>
          <td>${money(row.quoteVolume24h)}</td>
          <td class="${row.spreadPct > 0.12 ? "warn" : ""}">${percent(row.spreadPct)}</td>
          <td class="${row.buyPressure >= 0.5 ? "up" : "down"}">${row.buyPressure === null ? "-" : `${(row.buyPressure * 100).toFixed(1)}% buy`}</td>
          <td>${row.bookImbalance === null ? "-" : `${(row.bookImbalance * 100).toFixed(1)}% bid`}</td>
          <td><span class="signal ${signal.className}">${signal.label}</span></td>
        </tr>
      `;
    })
    .join("");
}

function renderSummary(rows) {
  const totalBuy = rows.reduce((sum, row) => sum + row.buyFlow, 0);
  const totalSell = rows.reduce((sum, row) => sum + row.sellFlow, 0);
  els.symbolCount.textContent = String(rows.length);
  els.totalBuyFlow.textContent = money(totalBuy);
  els.totalSellFlow.textContent = money(totalSell);
  els.lastUpdate.textContent = new Date().toLocaleTimeString();
}

function renderDetails(symbol) {
  const row = latestRows.find((item) => item.symbol === symbol);
  if (!row) {
    els.detailsPanel.classList.remove("visible");
    els.detailsPanel.innerHTML = "";
    selectedSymbol = null;
    return;
  }

  selectedSymbol = symbol;
  const currentRatioClass = ratioClass(row.flowRatio);
  const largestTradeClass =
    row.largestTrade?.side === "buy" ? "up" : row.largestTrade?.side === "sell" ? "down" : "neutral";
  els.detailsPanel.classList.add("visible");
  els.detailsPanel.innerHTML = `
    <div class="detail-grid">
      <div class="metric"><span>${row.symbol} buy flow</span><strong class="up">${money(row.buyFlow, 2)}</strong></div>
      <div class="metric"><span>${row.symbol} sell flow</span><strong class="down">${money(row.sellFlow, 2)}</strong></div>
      <div class="metric"><span>Buy / sell ratio</span><strong class="${currentRatioClass}">${row.flowRatio === null ? "-" : number(row.flowRatio, 3)}</strong></div>
      <div class="metric"><span>Largest recent trade</span><strong class="${largestTradeClass}">${row.largestTrade ? `${row.largestTrade.side.toUpperCase()} ${money(row.largestTrade.quote, 2)}` : "-"}</strong></div>
      <div class="metric"><span>Bid depth 0.1%</span><strong>${money(row.bidDepth)}</strong></div>
      <div class="metric"><span>Ask depth 0.1%</span><strong>${money(row.askDepth)}</strong></div>
      <div class="metric"><span>24h trades</span><strong>${number(row.tradeCount24h, 0)}</strong></div>
      <div class="metric"><span>Updated</span><strong>${row.updatedAt.toLocaleTimeString()}</strong></div>
    </div>
    ${renderRatioHistory(symbol)}
  `;
}

async function refresh() {
  const symbols = parseSymbols(els.symbolsInput.value);
  const tradeLimit = Number(els.tradeLimitInput.value);

  if (!symbols.length) {
    setStatus("No symbols", "error");
    return;
  }

  setStatus("Updating...", "live");
  const settled = await Promise.allSettled(
    symbols.map((symbol) => fetchSymbolSnapshot(symbol, tradeLimit)),
  );

  const rows = settled
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value)
    .sort((a, b) => Math.abs(b.change5m) - Math.abs(a.change5m));

  const failed = settled.filter((result) => result.status === "rejected");
  latestRows = rows;
  recordRatioHistory(rows);
  if (selectedSymbol && !rows.some((row) => row.symbol === selectedSymbol)) {
    selectedSymbol = null;
    els.detailsPanel.classList.remove("visible");
    els.detailsPanel.innerHTML = "";
  }
  renderRows(rows);
  renderSummary(rows);
  if (selectedSymbol) renderDetails(selectedSymbol);

  if (failed.length) {
    setStatus(`${rows.length} live, ${failed.length} failed`, "error");
    console.warn("Failed Binance requests", failed);
  } else {
    setStatus("Live", "live");
  }
}

function scheduleNextRefresh() {
  if (!monitorRunning) return;

  const refreshMs = Number(els.refreshInput.value);
  const delay = nextAlignedDelay(refreshMs);
  const nextRun = new Date(Date.now() + delay);
  setStatus(`Next ${formatClockTime(nextRun)}`, "live");

  timerId = window.setTimeout(async () => {
    timerId = null;
    await refresh();
    scheduleNextRefresh();
  }, delay);
}

function start() {
  stop();
  monitorRunning = true;
  els.startButton.disabled = true;
  els.stopButton.disabled = false;
  scheduleNextRefresh();
}

function stop() {
  monitorRunning = false;
  if (timerId !== null) {
    window.clearTimeout(timerId);
    timerId = null;
  }
  els.startButton.disabled = false;
  els.stopButton.disabled = true;
  setStatus("Idle");
}

els.startButton.addEventListener("click", start);
els.stopButton.addEventListener("click", stop);
els.watchlistBody.addEventListener("click", (event) => {
  const row = event.target.closest("tr[data-symbol]");
  if (row) renderDetails(row.dataset.symbol);
});
