# Backframe

Free, open-source charting, backtesting, market replay and trade analytics in one page. It runs on
your machine with `node server.mjs`, and `public/` can be hosted as a plain static site.

## Run it

Requires **Node.js 22 or newer**. There is nothing to install — the app has no npm dependencies.

```sh
npm start
```

Then open <http://127.0.0.1:5173>. Set `PORT` and `HOST` to change the address (for example
`HOST=0.0.0.0 PORT=8080 npm start` on a server or phone). The bundled `./start.sh` does the same with
`HOST=0.0.0.0`, so other devices on your network can open it.

Your work (sessions, replay progress, theme, layout) is saved in the browser's local storage. With
`npm start` the server also keeps its data in `~/.tradereplay` (`TRADEREPLAY_DATA_DIR` to change it).

### AI Coach (OpenRouter)

AI Coach uses OpenRouter's `openrouter/free` router. Start the server with your own key:

```sh
OPENROUTER_API_KEY=your-key npm start
```

Alternatively, copy `.env.example` to `.env`, set your replacement key, and run
`node --env-file=.env server.mjs` (Node.js 22+).

The Rust server accepts the same environment variable. Keys stay on the server; never put them in
`public/` or commit them. No local model is started; the app always calls the OpenRouter free router.
The static site needs a connection to a configured Backframe server for AI coaching.

### Touch drawing controls

Choosing a drawing tool shows a dotted crosshair with price and date/time labels. Drag anywhere
in the chart to move it relative to its last position, then tap to place an anchor there. Lifting
and dragging somewhere else continues from the last crosshair position. The first anchor keeps a
horizontal dotted guide until the drawing is finished. In cursor mode, long-press to inspect with
the same relative controls; tap once to dismiss. Pinch to zoom around the midpoint of your fingers.
The price scale stays fixed during pinch zoom; double-click its axis to restore automatic fitting.

## Put it online

The `public/` folder is a complete static site: charts, replay, the dashboard and session analytics
work in the browser with no server. Publish it with GitHub Pages:

1. Repo **Settings → Pages → Source: GitHub Actions**.
2. Run **Deploy to GitHub Pages** from the Actions tab.

On GitHub's free plan Pages only works for public repositories; a private repository needs a paid
plan or another static host (Render, Railway, Vercel, Netlify) pointed at `public/`.

`.github/workflows/pages.yml` deploys `public/` and refreshes the bundled US market lists
(`scripts/update-data.mjs`) on each deploy.

A static site cannot reach a local MetaTrader terminal, so the Live Trade broker sync below needs
`node server.mjs` running on the same computer as MetaTrader. Everything else works either way.

## Live Trade (MetaTrader, read-only)

**Live Trade → + Add account** asks for five things: platform, server, login, investor password and
start date. Press **Sync broker** and the account appears with balance, equity, open positions and
closed-trade analytics.

The first sync on a Windows PC needs **Python 3** once. The server then starts a small read-only
connector (`mt5/`), installs the `MetaTrader5` package on first run and logs in through the
MetaTrader terminal. The investor password is deleted from memory and from
`~/.tradereplay/mt5-account.json` as soon as the login succeeds; only the account stays registered.
Nothing in the connector can place, change or close an order. See [mt5/README.md](mt5/README.md).

## How the numbers are calculated

Every figure on the dashboard and Live Trade comes from closed trades in `public/js/metrics.js`:

| Figure | Definition |
| --- | --- |
| Win rate | wins ÷ (wins + losses); breakeven trades are excluded. |
| Profit factor | gross profit ÷ gross loss; no losing trades shows `—`, not a made-up number. |
| Expectancy | net P&L ÷ every closed trade (breakeven included). |
| Average win / loss | mean result of the winning / losing trades. |
| Max drawdown | deepest peak-to-trough equity fall, as a % of the running peak. |
| Average drawdown | mean depth of each drawdown episode (an episode still open at the end counts too). |
| Recovery time | closed-trade time from a drawdown's trough back to its peak. |
| R-multiple | P&L ÷ the initial risk (entry-to-first-stop × size); trades without a first stop are left out. |
| MAE / MFE | how far price ran against / for the trade, in R, recorded while the position was open. |
| Sessions, hours, weekdays | grouped by the trade's **open** time; monthly and daily figures use the close time. |
| Streaks | longest run of wins / losses; a breakeven trade ends a run. |

Sessions use exclusive UTC windows: Asia 00–07, London 07–12, New York 12–21, out of session
21–24. The London/New York overlap counts as New York. Time-based buckets always follow the open
time, so a trade opened in Asia and closed in New York counts as Asia.

The Stop Loss and RR simulators only run on trades that have a recorded initial stop and real MAE/MFE
excursions. When that data does not exist the tab says so instead of inventing values. The Monte
Carlo simulator is seeded with the real win rate, average win/loss and their standard deviations;
nothing is hardcoded.

## Two chart workspaces (Backtest and Live)

The **Backtest** and **Live** tabs in the header are two separate charts, not one chart in two
modes. Each keeps its own symbol, timeframe, chart type, indicators, drawings, compares and layout
(`tradereplay.workspace` and `tradereplay.workspaceLive`), so changing one never moves the other.
The choice is shared with the dashboard's Backtesting / Live Trade switch.

Features are enabled per chart in `public/js/chart-mode.js` (`CHART_FEATURES`): replay and the
movable replay dock belong to the backtest chart, MT5 open-position lines to the live chart. When a
feature is meant for both, switch it on for both there. The replay dock is dragged by its grip and
its position is stored per workspace, like the favorite drawing tools bar.

## What is in the app

- Candlestick and line charts, many timeframes, indicators, drawing tools, layouts and pop-out charts.
- Changing timeframe keeps the same visible UTC time range, so candles and drawings line up across
  intervals (turn off **Keep the same time range when changing interval** in Chart Settings to jump
  to the latest candles instead).
- Bar-by-bar replay with paper trading, stop loss / take profit and a Monte Carlo simulator.
- The replay dock moves market time forward by a time step (1s, 10s, 1M … 1D) per real second, so a
  5M step on a 5m chart closes one candle per five ticks; finer bars move the forming candle while
  they exist, and nothing is invented when the source has none.
- Backtesting sessions with a name, balance presets, strategy and asset (chosen from the searchable
  symbol finder). The **Session period**
  sets an initial date and either an automatic or a custom end date; creating the session opens the
  chart replay at that initial date and pauses it at the end date. Candles before the initial date
  are never shown, and the replay's candle, clock, price and step are saved every second so opening
  the session again continues from the same second. **Create session** appears only
  once every required field is filled, with **Cancel** beside it.
- Every date, time, colour and select field opens an in-app picker, never the browser's own popup.
- Dashboard with sessions, trades, analytics, drawdown and performance by time and weekday.
- Community indicators and strategies in the **Community** tab.
- Market news, calendars, screener, heatmaps and option chains.
- Live Trade: read-only MetaTrader account overview and trade analysis.

## Project layout

| Path | What it is |
| --- | --- |
| `server.mjs` | The local web server: static files, market data, news, Live Trade bridge. |
| `public/` | The app itself (HTML, CSS, JS, fonts). This is the static site. |
| `lib/` | Server-side modules (market lists, history, screener, news, community, proxy). |
| `mt5/` | The read-only MetaTrader connector (`connector.py`, `boot.mjs`, manual launcher). |
| `community/` | The bundled community script library. |
| `scripts/update-data.mjs` | Refreshes the US stock and ETF lists used by the static site. |

## Checks

```sh
node --test scripts/*.test.mjs
node scripts/chart-browser-check.mjs # Chromium on PATH, or set CHROMIUM=/path/to/chromium
cargo check -p tradereplay-engine
```

The browser check covers all drawing tools with mouse and relative touch input, anchor guides,
and dotted trade levels.

## License

MIT. See [LICENSE](LICENSE).
