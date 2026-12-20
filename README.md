<div align="center">

<img src="public/logo-mark.svg" alt="Backframe BF logo" width="84" height="84" />

# Backframe

**Institutional-grade charting, bar-by-bar market replay, trade analytics, and Atlas AI coaching — all in one zero-dependency workspace.**

<p>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Node.js-22%2B-2563EB?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+" /></a>
  <a href="#atlas-ai--encrypted-vault"><img src="https://img.shields.io/badge/AI_Vault-AES--256--GCM-10B981?style=for-the-badge&logo=shield&logoColor=white" alt="AES-256-GCM Vault" /></a>
  <a href="#project-layout"><img src="https://img.shields.io/badge/Rust-Engine-F59E0B?style=for-the-badge&logo=rust&logoColor=white" alt="Rust Engine" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569?style=for-the-badge" alt="MIT License" /></a>
</p>

<p>
  <a href="#demo-video">Demo Video</a> &nbsp;·&nbsp;
  <a href="#screenshots">Screenshots</a> &nbsp;·&nbsp;
  <a href="#atlas-ai--encrypted-vault">Atlas AI &amp; Vault</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
  <a href="#live-trade-metatrader-read-only">MT5 Bridge</a> &nbsp;·&nbsp;
  <a href="#how-the-numbers-are-calculated">Metrics</a>
</p>

<br />

<img src="docs/assets/backframe-hero-chart.png" alt="Backframe live charting workspace showing BTCUSDT 1h candlesticks, EMA, Trading Sessions, Volume, RSI, Markets panel, and Atlas AI greeting" width="100%" />

</div>

---

## Demo Video

Watch a 14-second walkthrough of **Backframe** in action — live charting, **Bar Replay**, **Atlas AI Companion**, **Trading Dashboard**, **Analytics**, and **Ask AI to Improve**.

<div align="center">

<!-- Looping animated preview renders directly inside GitHub READMEs -->
<img src="docs/assets/backframe-demo.gif" alt="Backframe animated walkthrough preview" width="100%" />

<br />
<br />

<!-- Full-resolution H.264 MP4 video (1280×800 · 30fps · 714 KB) -->
<video src="docs/assets/backframe-demo.mp4" controls muted loop playsinline width="100%" poster="docs/assets/backframe-hero-chart.png">
  Your viewer does not support inline video — <a href="docs/assets/backframe-demo.mp4">download the full 1280×800 MP4 demo video</a>.
</video>

<p><sub>Direct link: <a href="docs/assets/backframe-demo.mp4"><code>docs/assets/backframe-demo.mp4</code></a> (H.264, 1280×800, 30 fps, 714 KB)</sub></p>

</div>

---

## Highlights

- **Zero-dependency server** — runs on **Node.js 22+** with `node server.mjs` (plus optional Rust engine & Tauri desktop packaging), and `public/` deploys as a standalone static site.
- **Dual chart workspaces (`Backtest` & `Live`)** — separate symbols, timeframes, indicators, drawings, layouts, and replay docks stored independently.
- **Institutional bar-by-bar replay** — movable replay dock advancing market time by step (`1s` → `1D`) with sub-bar micro-candle filling, SL/TP wick simulation, and persistent playback cursor.
- **15,000+ searchable instruments** — crypto, forex, indices, commodities, US equities & ETFs, heatmaps, screener, news, and option chains.
- **Atlas AI Companion & Proactive Coach** — full live control over charts, sessions, replay, paper orders, strategies, and journal notes, guided by strict key-level & risk rules in [`AGENT.md`](AGENT.md).
- **Hands-free Voice & `"Hey Atlas"` wake word** — low-latency sentence-chunked natural voice replies plus optional continuous wake-word listening.
- **AES-256-GCM Encrypted AI Vault (`ai-vault.enc`)** — your OpenRouter API key, chat history, and coaching notes stay encrypted on disk using `scrypt` key derivation and automatically power both **Atlas** and **Analytics → Ask AI to Improve**.
- **Read-only MetaTrader 5 Live Trade bridge** — sync account balance, equity, open positions, and closed-trade analytics without ever holding order-execution permissions.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-replay.png" alt="Backframe Bar Replay Mode over BTCUSDT 1h" width="100%" />
      <br /><sub><b>Bar-by-Bar Replay Mode</b> — movable scrub dock, 1M step playback &amp; historical candle isolation</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-atlas-ai.png" alt="Atlas AI Companion floating over live chart" width="100%" />
      <br /><sub><b>Atlas AI Companion</b> — live chart awareness, wake word, voice replies &amp; instant actions</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-dashboard.png" alt="Backframe Trading Dashboard and recent sessions" width="100%" />
      <br /><sub><b>Trading Dashboard</b> — backtesting &amp; prop firm sessions, search, streaks &amp; live P&amp;L KPIs</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-analytics.png" alt="Backframe Analytics and Performance dashboard" width="100%" />
      <br /><sub><b>Analytics &amp; Performance</b> — equity curve, RR histograms, drawdown &amp; simulation tabs</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-ask-ai.png" alt="Analytics Ask AI to Improve powered by encrypted vault" width="100%" />
      <br /><sub><b>Ask AI to Improve</b> — automatically reuses your unlocked <code>ai-vault.enc</code> key &amp; <code>AGENT.md</code></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-settings-vault.png" alt="Settings Atlas AI and Encrypted Key Vault card" width="100%" />
      <br /><sub><b>Settings → Encrypted Key Vault</b> — add/replace/remove key, lock/reset vault &amp; voice toggles</sub>
    </td>
  </tr>
</table>

<div align="center">
  <img src="docs/assets/backframe-mobile.png" alt="Backframe mobile responsive Atlas AI view" width="320" />
  <br /><sub><b>Mobile Responsive (390×844)</b> — full-width Atlas drawer, touch crosshair drawing &amp; pinch zoom</sub>
</div>

---

## Atlas AI & Encrypted Vault

**Atlas** is built directly into Backframe as a prop-desk mentor and execution copilot, enforcing the institutional key-level and risk-management specification in [`AGENT.md`](AGENT.md).

### Capabilities
- **Live app control** — draw clean support/resistance lines, supply/demand zones, and trendlines; clear stale AI drawings; switch symbol/timeframe/mode; create/open/update/delete sessions; play/pause/step replay; place orders and manage SL/TP; add strategies and journal notes.
- **Key-level discipline (`AGENT.md`)** — max **2–4 clean levels/zones** near current price, ATR-sized zones anchored to rejection wicks, explicit color coding, and no mid-range clutter.
- **Proactive coaching check-ins** — watches for new drawings (offers to validate wick touches), open positions without a Stop Loss (urgent risk nudge), symbol/timeframe changes, and idle sessions.
- **Natural voice + `"Hey Atlas"` wake word** — prefers neural/natural browser voices, speaks sentence-by-sentence with minimal latency, and supports optional hands-free `"Hey Atlas …"` voice commands.
- **Unified Ask AI** — unlocking your vault powers both the floating **Atlas** panel and **Dashboard → Analytics → Ask AI to Improve**.

### Encrypted Storage (`ai-vault.enc`)
- Stored server-side at `<dataDir>/ai-vault.enc` (`~/.tradereplay/ai-vault.enc` by default) with `0o600` file permissions and atomic writes.
- Encrypted with **AES-256-GCM** using a 32-byte key derived via **scrypt** (`N=16384, r=8, p=1`) from your vault passcode.
- API keys, chat messages, and coaching memory notes are **never** stored in plaintext or browser `localStorage`, and locking wipes the decrypted key from memory.
- Manage everything from **Atlas → Vault** or **Settings → Atlas AI & Encrypted Key Vault** (create, unlock with Show/Hide toggle, add/replace/remove key, export/import `.enc`, or reset if forgotten).

---

## Quick Start

Requires **Node.js 22 or newer**. There are no npm packages to install.

```sh
git clone https://github.com/corot2b/TradeReplay-Pro.git
cd TradeReplay-Pro
npm start
```

Open **<http://127.0.0.1:5173>** (or your configured `PORT`).

```sh
# Bind to your LAN so phones & tablets can connect
HOST=0.0.0.0 PORT=8080 npm start

# Or use the bundled helper script
./start.sh
```

Session progress, theme, and layout persist in browser storage, while server data (sync DB, encrypted vault) lives in `~/.tradereplay` (`TRADEREPLAY_DATA_DIR` to override).

### Optional Server Environment Variable

You can either store your OpenRouter key inside the encrypted **Atlas AI Vault** in the app (recommended), or pass it on the server:

```sh
OPENROUTER_API_KEY=your-key npm start
```

Or copy `.env.example` to `.env`, replace the placeholder value, and run:

```sh
node --env-file=.env server.mjs
```

> Never commit API keys or place private secrets inside `public/`.

---

## Touch & Mobile Drawing Controls

Choosing a drawing tool displays a dotted crosshair with live price and timestamp labels. Drag anywhere to move the crosshair relative to its last position, then tap to drop an anchor. In cursor mode, long-press to inspect with the same precision controls and tap once to dismiss. Pinch to zoom around your fingers' midpoint; double-click the price scale to restore auto-fit.

---

## Deploy as a Static Site

The `public/` directory is a complete standalone web app (charts, replay, dashboard, and analytics run without a backend):

1. Repo **Settings → Pages → Source: GitHub Actions**.
2. Trigger **Deploy to GitHub Pages** from the Actions tab.

`.github/workflows/pages.yml` builds `public/` and refreshes bundled market lists via `scripts/update-data.mjs`. Server-only features (encrypted `ai-vault.enc`, AI coaching API, and local MetaTrader 5 bridge) require a connected `node server.mjs` backend.

---

## Live Trade (MetaTrader, read-only)

1. Open **Live Trade → + Add account**.
2. Enter platform, server, login, investor password, and start date.
3. Click **Sync broker** to pull balance, equity, open positions, and closed-trade analytics.

On Windows, the first sync requires **Python 3** once. The local read-only connector (`mt5/`) installs `MetaTrader5`, authenticates through your terminal, and immediately discards the investor password from memory and disk once connected. Nothing in the connector can place, modify, or close live orders. See [`mt5/README.md`](mt5/README.md).

---

## Two Independent Chart Workspaces

The **Backtest** and **Live** tabs operate as two isolated chart workspaces (`tradereplay.workspace` and `tradereplay.workspaceLive`), each preserving its own symbol, timeframe, indicators, drawings, layouts, and compare overlays. Per-workspace capabilities are configured in `public/js/chart-mode.js` (`CHART_FEATURES`).

---

## How the Numbers Are Calculated

All analytics metrics are computed from closed trades in `public/js/metrics.js`:

| Metric | Definition |
| --- | --- |
| **Win rate** | `wins ÷ (wins + losses)`; breakeven trades excluded. |
| **Profit factor** | `gross profit ÷ gross loss`; displays `—` when there are no losing trades. |
| **Expectancy** | `net P&L ÷ total closed trades` (breakeven included). |
| **Average win / loss** | Mean P&L of winning / losing trades. |
| **Max drawdown** | Deepest peak-to-trough equity fall as a `%` of the running peak. |
| **Average drawdown** | Mean depth of every drawdown episode (including open episodes). |
| **Recovery time** | Closed-trade duration from trough back to prior equity peak. |
| **R-multiple** | `P&L ÷ initial risk` (`entry-to-first-stop × size`); trades without an initial stop are excluded. |
| **MAE / MFE** | Maximum adverse / favorable excursion recorded in `R` while the trade was open. |
| **Sessions / Hours / Weekdays** | Grouped by trade **open** time (`Asia` 00–07, `London` 07–12, `New York` 12–21, `Off` 21–24 UTC); monthly/daily use close time. |
| **Streaks** | Longest consecutive win / loss run; breakeven ends a streak. |

Stop-loss, RR, and Monte Carlo simulators use only verified recorded trade excursions, win rates, and standard deviations — nothing is fabricated.

---

## Project Layout

| Path | Description |
| --- | --- |
| `server.mjs` | Zero-dependency HTTP/API server: static files, market history, news, AI routes, MT5 bridge. |
| `public/` | Standalone frontend app (HTML, CSS, vanilla ES modules, IBM Plex fonts, SVG brand assets). |
| `lib/` | Server modules (`ai.mjs`, `ai-vault.mjs`, `backend.mjs`, `auth.mjs`, `trading-engine.mjs`, market data). |
| `AGENT.md` | Institutional coaching & strict key-level specification loaded by Atlas and Analytics Coach. |
| `crates/` | Rust core engine (`tradereplay-engine`). |
| `src-tauri/` | Desktop packaging wrapper (Tauri). |
| `mt5/` | Read-only MetaTrader 5 Python connector (`connector.py`, `boot.mjs`). |
| `community/` | Bundled community indicator & strategy library. |
| `docs/assets/` | Real app screenshots, MP4 demo video, and animated GIF used in this README. |
| `scripts/` | Unit tests (`*.test.mjs`), browser verification, and market-list updaters. |

---

## Checks & Tests

```sh
node --test scripts/*.test.mjs
node scripts/chart-browser-check.mjs   # Chromium on PATH, or CHROMIUM=/path/to/chromium
cargo check -p tradereplay-engine
```

---

## License

MIT — see [LICENSE](LICENSE).
