"""TradeReplay Pro — MetaTrader 5 read-only connector.

Reads the account saved in TradeReplay Pro's Live Trade → Add account form and pushes
account / open-position / closed-deal snapshots to TradeReplay Pro's local server.
No order functions are called: this connector cannot trade.

Windows with the MT5 terminal installed:
    pip install MetaTrader5 requests
    python mt5/connector.py

Leave it running. It re-reads the saved account every few seconds, so you can add
or change the account in TradeReplay Pro while it runs, and it reports login problems
back to TradeReplay Pro's Add account dialog instead of failing silently.

The account's investor (read-only) password is used once: TradeReplay Pro deletes it as soon as this
connector logs in, then the connector attaches to the MT5 terminal that stays logged in.
The server token is read from TRADEREPLAY_MT5_TOKEN, or from ~/.tradereplay/mt5-token.txt.
"""

from __future__ import annotations

import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

try:
    import requests
except ImportError:
    raise SystemExit("Install the two packages once: pip install MetaTrader5 requests")

BASE = os.environ.get("TRADEREPLAY_URL", "http://127.0.0.1:5173").rstrip("/")
TOKEN_FILE = Path(os.environ.get("TRADEREPLAY_MT5_TOKEN_FILE", Path.home() / ".tradereplay" / "mt5-token.txt"))
PUSH_EVERY = float(os.environ.get("TRADEREPLAY_MT5_PUSH_SECONDS", "3"))
HISTORY_DAYS = int(os.environ.get("TRADEREPLAY_MT5_HISTORY_DAYS", "365"))
ONCE = "--once" in sys.argv


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(1)


def log(message: str) -> None:
    print(message, flush=True)


def read_token() -> str:
    token = os.environ.get("TRADEREPLAY_MT5_TOKEN", "").strip()
    if not token:
        try:
            token = TOKEN_FILE.read_text(encoding="utf-8").strip()
        except OSError:
            token = ""
    if len(token) != 64:
        fail(
            "No TradeReplay Pro MT5 token found.\n"
            "Restart TradeReplay Pro: it writes the token to " + str(TOKEN_FILE) + " (or set TRADEREPLAY_MT5_TOKEN)."
        )
    return token


def report(token: str, message: str) -> None:
    """Show the reason in TradeReplay Pro's UI; a missing account is not an error worth repeating."""
    print(message, file=sys.stderr)
    try:
        requests.post(
            f"{BASE}/api/mt5/push",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"error": message},
            timeout=10,
        )
    except requests.RequestException:
        pass


def load_account(token: str):
    """The account TradeReplay Pro saved, or None when none is saved yet."""
    try:
        r = requests.get(
            f"{BASE}/api/mt5/account",
            headers={"X-TradeReplay Pro": "1", "Authorization": f"Bearer {token}"},
            timeout=10,
        )
    except requests.RequestException as exc:
        raise RuntimeError(
            f"Cannot reach TradeReplay Pro at {BASE} ({exc}). Start TradeReplay Pro with `npm start` on this computer, "
            "or set TRADEREPLAY_URL to its address."
        ) from exc
    if r.status_code == 401:
        fail("TradeReplay Pro rejected the token. Restart TradeReplay Pro so it writes a new one to " + str(TOKEN_FILE) + ".")
    if r.status_code != 200:
        raise RuntimeError(f"TradeReplay Pro refused the account request: HTTP {r.status_code} {r.text[:160]}")
    account = (r.json() or {}).get("account")
    if not account or not account.get("login"):
        return None
    if account.get("platform") != "MT5":
        raise RuntimeError("This connector talks to MetaTrader 5. MetaTrader 4 is not supported.")
    return account


def snapshot(mt5, account: dict) -> dict:
    info = mt5.account_info()
    if info is None:
        raise RuntimeError(f"MT5 account_info failed: {mt5.last_error()}")

    positions = []
    for p in mt5.positions_get() or []:
        positions.append(
            {
                "symbol": p.symbol,
                "side": "buy" if p.type == 0 else "sell",
                "volume": float(p.volume),
                "profit": float(p.profit) + float(p.swap),
                "openPrice": float(p.price_open),
                "price": float(p.price_current),
                "time": int(p.time),
            }
        )

    start = datetime.now() - timedelta(days=HISTORY_DAYS)
    if account.get("startDate"):
        try:
            start = datetime.fromisoformat(account["startDate"])
        except ValueError:
            pass

    # A position can be entered before the selected start date and closed inside it, so read a
    # little further back. The extra deals are only used for their entry price and commission;
    # trades whose final close is before `start` are dropped below.
    lookback = start - timedelta(days=30)
    deals_raw = mt5.history_deals_get(lookback, datetime.now()) or []

    # One closed position = one trade. Summing every deal of the position captures the entry
    # commission, exit commission, swap and fee; pairing single closing deals lost the entry side.
    groups = {}
    for d in deals_raw:
        if d.position_id == 0 or d.type not in (0, 1):
            continue
        g = groups.setdefault(
            d.position_id,
            {
                "symbol": d.symbol,
                "side": None,
                "inVolume": 0.0,
                "inNotional": 0.0,
                "outVolume": 0.0,
                "outNotional": 0.0,
                "pnl": 0.0,
                "openTime": None,
                "closeTime": None,
            },
        )
        volume = abs(float(d.volume))
        if d.entry in (0, 2) and volume > 0:
            g["inVolume"] += volume
            g["inNotional"] += volume * float(d.price)
            if g["side"] is None and d.type in (0, 1):
                g["side"] = "buy" if d.type == 0 else "sell"
            if g["openTime"] is None or d.time < g["openTime"]:
                g["openTime"] = int(d.time)
        if d.entry in (1, 2, 3) and volume > 0:
            g["outVolume"] += volume
            g["outNotional"] += volume * float(d.price)
            g["closeTime"] = max(g["closeTime"] or 0, int(d.time))
        g["pnl"] += float(d.profit) + float(d.commission) + float(d.swap) + float(d.fee)

    start_ts = start.timestamp()
    deals = []
    for position_id, g in groups.items():
        # Only fully closed positions count as a trade; an open remainder still carries risk.
        if g["side"] is None or g["inVolume"] <= 0 or g["closeTime"] is None:
            continue
        if g["outVolume"] + 1e-6 < g["inVolume"]:
            continue
        if g["closeTime"] < start_ts:
            continue
        deals.append(
            {
                "ticket": str(position_id),
                "symbol": g["symbol"],
                "side": g["side"],
                "volume": round(g["inVolume"], 8),
                "pnl": round(g["pnl"], 8),
                "time": g["closeTime"],
                "openTime": g["openTime"],
                "entry": g["inNotional"] / g["inVolume"] if g["inVolume"] else None,
                "exit": g["outNotional"] / g["outVolume"] if g["outVolume"] else None,
            }
        )
    deals.sort(key=lambda d: d["time"])

    return {
        "account": {
            "login": str(info.login),
            "server": info.server,
            "currency": info.currency,
            "balance": float(info.balance),
            "equity": float(info.equity),
            "margin": float(info.margin),
            "freeMargin": float(info.margin_free),
        },
        "positions": positions,
        "deals": deals[-2000:],
    }


def connect(mt5, account: dict):
    """Initialise the terminal for this login. Returns an error string, or None on success."""
    mt5.shutdown()
    password = account.get("password")
    if password:
        args = {"login": int(account["login"]), "password": password, "server": account["server"]}
    else:
        # TradeReplay Pro deletes the investor password after the first sync, so later starts attach to
        # the MT5 terminal the user already has open (it stays logged in to the account).
        args = {}
    if not mt5.initialize(**args):
        code, text = mt5.last_error()
        if not password:
            return (
                "TradeReplay Pro no longer stores the investor password (it deletes it after the first sync). "
                "Open MetaTrader 5 and log in, or re-enter the investor password in TradeReplay Pro → Add account."
            )
        if code == -6:
            return f"MT5 rejected {account['login']} on {account['server']}: wrong server name, login or investor password."
        if code == -10005:
            return "MT5 terminal is not running. Open MetaTrader 5 on this computer and log in once, then leave it open."
        return f"MT5 login failed on {account['server']} ({code}: {text}). Check the server name and investor password."
    info = mt5.account_info()
    info = mt5.account_info()
    if info is None:
        if not password:
            return (
                f"MT5 has no account logged in. Open MetaTrader 5 and log in to {account['login']} on "
                f"{account['server']}, or re-enter its investor password in TradeReplay Pro → Add account."
            )
        return f"MT5 accepted the login but returned no account data ({mt5.last_error()})."
    if str(info.login) != str(account["login"]):
        return (
            f"MT5 is logged in to {info.login} ({info.server}), but TradeReplay Pro expects {account['login']} "
            f"({account['server']}). Switch the terminal to that account, or re-enter its investor password in TradeReplay Pro → Add account."
        )
    return None


def push(token: str, body: dict) -> None:
    r = requests.post(
        f"{BASE}/api/mt5/push",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json=body,
        timeout=15,
    )
    if r.status_code != 200:
        raise RuntimeError(f"TradeReplay Pro refused the snapshot: HTTP {r.status_code} {r.text[:160]}")


def main() -> None:
    token = read_token()
    try:
        import MetaTrader5 as mt5
    except ImportError:
        report(token, "Python is missing the MetaTrader5 package. Double-click mt5\\start-connector.bat once to install it.")
        fail("Install the package first: pip install MetaTrader5 requests")

    log(f"Connector for {BASE} — waiting for an account in TradeReplay Pro → Live Trade.")
    current = None  # (login, server, password) of the live MT5 session
    last_error = None
    while True:
        try:
            account = load_account(token)
            if account is None:
                if last_error != "no-account":
                    log("No account saved yet. Add one in TradeReplay Pro → Live Trade → Add account.")
                last_error = "no-account"
                current = None
                time.sleep(PUSH_EVERY)
                continue
            key = (account["login"], account["server"])
            if key != current:
                problem = connect(mt5, account)
                if problem:
                    report(token, problem)
                    last_error = problem
                    current = None
                    time.sleep(PUSH_EVERY)
                    continue
                log(f"Connected to {account['server']} / {account['login']} (read-only). Pushing every {PUSH_EVERY:g}s.")
                current = key
                last_error = None
            push(token, snapshot(mt5, account))
            last_error = None
            if ONCE:
                log("Pushed one snapshot.")
                return
        except requests.RequestException as exc:
            if last_error != "offline":
                log(f"Cannot reach TradeReplay Pro at {BASE} ({exc}). Retrying…")
            last_error = "offline"
            current = None  # reconnect when the server is back
        except RuntimeError as exc:
            if last_error != str(exc):
                report(token, str(exc))
            last_error = str(exc)
        except KeyboardInterrupt:
            raise
        except Exception as exc:  # keep the connector alive through terminal hiccups
            report(token, f"Connector error: {exc}")
            last_error = str(exc)
            current = None
        time.sleep(PUSH_EVERY)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nstopped")
