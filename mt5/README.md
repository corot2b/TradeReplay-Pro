# Live Trade — MetaTrader sync

Enter five things in **Live Trade → + Add account**: platform, server, login, investor password,
start date → **Sync broker**. That is the whole flow; the account appears with balance, equity, open
positions and closed-trade analysis.

TradeReplay Pro starts everything else by itself:

1. Pressing **Sync broker** starts the read-only connector on this PC (`server.mjs` → `mt5/boot.mjs`).
2. The first run finds Python 3 and installs `MetaTrader5` + `requests` once.
3. The connector logs into the broker with your login / investor password / server, launching the
   MetaTrader terminal in the background if it is not open.
4. As soon as the login succeeds, the **investor password is deleted** from `~/.tradereplay/mt5-account.json`
   and from memory. Only the account stays registered (platform, server, login, start date).
5. Later starts attach to the terminal that is already logged in, so no password is needed again.

The dialog stays open while this happens and shows the real outcome — *Connected*, or the exact
reason (`wrong server name, login or investor password`, `terminal is not running`, `Python 3 is not
installed`, …) instead of a silent failure.

## The one prerequisite

Python 3 must exist on the PC that runs TradeReplay Pro **once**. If it does not, the dialog says so:

> Python 3 is not installed on this computer. Install it once from python.org/downloads (tick
> "Add python.exe to PATH"), then press Sync broker again.

After that, adding accounts is only the five fields. `mt5/start-connector.bat` does the same install
by hand if you prefer to see the output.

## Why a helper program

MetaTrader's login protocol is not public: the only client that can log in with login / investor
password / server is MetaTrader itself (other replay platforms run MT5 terminals in their cloud). A web page
cannot do it alone, so one small read-only process does the login and pushes snapshots to TradeReplay Pro's
local server. It calls `initialize`, `account_info`, `positions_get`, `history_deals_get` and
`shutdown` — nothing else. No order function exists in it, so it cannot trade.

## Limits

- Same computer as MetaTrader (snapshots are accepted from `127.0.0.1` only, with a bearer token).
- Windows (the `MetaTrader5` package is Windows-only).
- If nothing arrives for 15 seconds the view says "MT5 Not Connected" and keeps the last snapshot.
- Removing an account in TradeReplay Pro also deletes the saved config.
