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

<img src="docs/assets/dashboard-dark.png" alt="Backframe trading desk in dark mode showing KPI bento cards, Time Invested, Win Rate, Trades by Symbol, and Recent Sessions" width="100%" />

</div>

---

## Demo Video

Watch a 23-second walkthrough of **Backframe** — redesigned **Dark & Light Trading Desk**, active **Sessions** & equity curve, **Analytics**, local **Kitten TTS 2 Pico** voice studio, and the clean **BTCUSDT** chart workspace.

<div align="center">

<!-- Actual H.264 MP4 demo video (1280×800 · 30 fps · 22.9 s · 800 KB) -->
<video src="docs/assets/backframe-demo.mp4" controls muted loop playsinline width="100%" poster="docs/assets/dashboard-dark.png">
  Your viewer does not support inline video — <a href="docs/assets/backframe-demo.mp4">watch or download the 30 fps H.264 MP4 demo video</a>.
</video>

<p><sub>Direct video: <a href="docs/assets/backframe-demo.mp4"><code>docs/assets/backframe-demo.mp4</code></a> (H.264, 1280×800, 30 fps, 22.9 s, ~800 KB)</sub></p>

</div>

---

## Highlights

- **Redesigned Trading Desk (Dark & Light Parity)** — clean bento performance layout with quick-launch cards, KPI stats (`Time Invested`, `History Replayed`, `Trades Taken`, `Overall Win Rate`), `Win Rate` & `Trades by Symbol` charts, and Recent Sessions across full dark and daylight light themes.
- **Distinct Self-Hosted Typography** — **Alfa Slab One** for display headlines, **Acme** for UI and body text, and **Source Code Pro** (`tabular-nums lining-nums`) strictly for numeric figures and metrics.
- **Zero-dependency server** — runs on **Node.js 22+** with `node server.mjs` (plus optional Rust engine & Tauri desktop packaging), and `public/` deploys as a standalone static site.
- **Clean dual chart workspaces (`Backtest` & `Live`)** — separate symbols, timeframes, indicators, drawings, and replay docks; launches streamlined with **Volume** only and no clutter (Heatmap & Strategy Tester removed).
- **Institutional bar-by-bar replay** — movable replay dock advancing market time by step (`1s` → `1D`) with sub-bar micro-candle filling, SL/TP wick simulation, and persistent playback cursor.
- **15,000+ searchable instruments** — crypto, forex, indices, commodities, US equities & ETFs, screener, news, and option chains.
- **Faster Atlas AI with Visual Chart Markers** — defaults to **`openrouter/free`** (`OpenRouter Free (Default)`), latency-tuned replies with live elapsed timer, clean plain-text greetings, and direct chart markups (**supply/demand zones**, **dashed-halo circles**, **invalidation `✕` crosses**, and **directional arrows**).
- **Persistent AI `memory/` Folder** — saves trader profile, rules, tracked chart levels/markers, and rolling Q&A digest to local files in `memory/` (never storing API keys or passcodes), viewable and editable right inside **Atlas → Memory**.
- **Local Kitten TTS 2 Pico Voice Studio (Web & App)** — offline 24 kHz ONNX voice synthesis with 4 selectable presets (**Eleanor**, **Edith**, **Otis**, **Frank**), sample auditioning, speech speed control, gesture-unlocked Web Audio playback for WebView/app builds, and an optional **Voice Server URL** setting when running inside a packaged desktop or mobile app.
- **Trade Journal with Voice Notes** — log setups, emotions, execution quality, screenshots, and recorded audio memos inside **Journal**.
- **AES-256-GCM Encrypted AI Vault (`ai-vault.enc`)** — your OpenRouter API key stays encrypted on disk using `scrypt` key derivation with **IP-bound persistent unlock** (stays unlocked across hard refreshes and server restarts while your IP is unchanged; automatically re-locks if your IP changes).
- **Read-only MetaTrader 5 Live Trade bridge** — sync account balance, equity, open positions, and closed-trade analytics without ever holding order-execution permissions.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.png" alt="Backframe trading desk in dark mode" width="100%" />
      <br /><sub><b>Trading Desk (Dark Mode)</b> — bento KPIs, Time Invested, Win Rate &amp; Trades by Symbol</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.png" alt="Backframe trading desk in light mode" width="100%" />
      <br /><sub><b>Trading Desk (Light Mode)</b> — crisp daylight canvas with full blue-theme parity</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/sessions-dark.png" alt="Backframe Sessions page showing BTC/USDT Swing Replay and equity curve" width="100%" />
      <br /><sub><b>Sessions Workspace</b> — active replay summary, balance &amp; live equity curve</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/backframe-analytics.png" alt="Backframe Analytics and Performance dashboard" width="100%" />
      <br /><sub><b>Analytics &amp; Performance</b> — equity curve, RR histograms, drawdown &amp; simulation tabs</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/journal-studio.png" alt="Backframe Trade Journal with quick voice memo studio" width="100%" />
      <br /><sub><b>Trade Journal &amp; Voice Notes</b> — setup grading, execution review &amp; audio memos</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/chart-live.png" alt="Clean Backframe BTCUSDT chart workspace" width="100%" />
      <br /><sub><b>Clean Chart Workspace</b> — streamlined toolbar with Volume &amp; replay controls</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/atlas-voice-dark.png" alt="Atlas AI Voice Studio with local Kitten TTS 2 Pico voices" width="100%" />
      <br /><sub><b>Atlas → Kitten TTS 2 Pico Voices</b> — audition Eleanor, Edith, Otis, or Frank offline</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/atlas-memory-dark.png" alt="Atlas AI Memory tab inspecting local memory folder files" width="100%" />
      <br /><sub><b>Atlas → Memory Folder</b> — live view of <code>profile.md</code>, <code>rules.md</code>, <code>levels.json</code> &amp; <code>conversations.md</code></sub>
    </td>
  </tr>
</table>

<div align="center">
  <img src="docs/assets/atlas-vault-dark.png" alt="Atlas AI Encrypted Vault showing IP-bound lock protection" width="84%" />
  <br /><sub><b>Atlas → Encrypted Vault</b> — IP-bound AES-256-GCM unlock with <code>openrouter/free</code> default</sub>
</div>

<br />

<div align="center">
  <img src="docs/assets/mobile-dashboard.png" alt="Backframe mobile responsive trading desk at 390x844" width="320" />
  <br /><sub><b>Mobile Responsive (390×844)</b> — stacked single-column desk, touch crosshair drawing &amp; pinch zoom</sub>
</div>

---

## Atlas AI, Memory Folder & Encrypted Vault

**Atlas** is built directly into Backframe as a prop-desk mentor and execution copilot, enforcing the institutional key-level and risk-management specification in [`AGENT.md`](AGENT.md).

### Capabilities
- **Visual chart markups** — draw labeled **supply/demand zones** (`draw_zone`), **dashed-halo attention circles** (`draw_circle`), **invalidation `✕` cross marks** (`draw_cross`), **directional target arrows** (`draw_arrow`), clean S/R lines, and trendlines; clear stale AI drawings on demand.
- **Fast, latency-tuned replies** — defaults to **`openrouter/free`** (`OpenRouter Free (Default)`), trimmed context window, `provider: { sort: 'latency' }`, bounded `max_tokens`, live elapsed thinking timer, per-reply latency badge, and clean plain-text greeting bubbles.
- **Persistent `memory/` folder** — automatically creates and maintains `memory/INDEX.md`, `profile.md`, `rules.md`, `levels.json`, and `conversations.md` with automatic secret redaction so API keys and passcodes never touch disk in plaintext. Manage rules and clear scoped memory directly from **Atlas → Memory**.
- **Local Kitten TTS 2 Pico voices (Web & App)** — runs 4 English 24 kHz ONNX voices locally (**Eleanor**, **Edith**, **Otis**, **Frank**) with sample playback, default voice selector, speed slider, gesture-unlocked Web Audio playback for WebView/mobile apps, and an optional **Voice Server URL** setting inside **Atlas → Voice** when pointing packaged apps at a running Backframe voice server.
- **Proactive coaching & full app control** — switch symbol/timeframe/mode, manage replay and sessions, inspect drawings for wick alignment, and flag missing Stop Losses.
- **Unified Ask AI** — unlocking your vault powers both the floating **Atlas** panel and **Dashboard → Analytics → Ask AI to Improve**.

### Encrypted Storage (`ai-vault.enc`)
- Stored server-side at `<dataDir>/ai-vault.enc` (`~/.tradereplay/ai-vault.enc` by default) with `0o600` file permissions and atomic writes.
- Encrypted with **AES-256-GCM** using a 32-byte key derived via **scrypt** (`N=16384, r=8, p=1`) from your vault passcode.
- **IP-bound persistent unlock** — once unlocked, the encrypted session grant stays active across hard refreshes and server restarts for the same client IP address; if your IP address changes, the vault automatically locks and asks for your passcode again.
- API keys and vault secrets are **never** stored in `memory/` or plaintext files, and clicking Lock wipes the unlock grant and decrypted key from memory.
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
| `public/` | Standalone frontend app (HTML, CSS, vanilla ES modules, self-hosted Alfa Slab One / Acme / Source Code Pro fonts, SVG brand assets, bundled Kitten TTS 2 Pico ONNX model &amp; WASM runtime). |
| `lib/` | Server modules (`ai.mjs`, `ai-memory.mjs`, `ai-vault.mjs`, `backend.mjs`, `auth.mjs`, `trading-engine.mjs`, market data). |
| `memory/` | Persistent local AI memory folder (`INDEX.md`, `profile.md`, `rules.md`, `levels.json`, `conversations.md`) — secrets redacted. |
| `models/kitten-tts-2-pico/` | Local ONNX model and voice assets for offline Kitten TTS 2 Pico speech synthesis. |
| `AGENT.md` | Institutional coaching & strict key-level specification loaded by Atlas and Analytics Coach. |
| `crates/` | Rust core engine (`tradereplay-engine`) with CSP `media-src` support and `/api/tts` proxy routes. |
| `src-tauri/` | Desktop packaging wrapper (Tauri). |
| `mt5/` | Read-only MetaTrader 5 Python connector (`connector.py`, `boot.mjs`). |
| `community/` | Bundled community indicator & strategy library. |
| `docs/assets/` | Fresh app screenshots and 30 fps H.264 MP4 demo video (`backframe-demo.mp4`) used in this README. |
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
