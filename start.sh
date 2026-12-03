#!/bin/bash
# Start TradeReplay Pro Web Server locally on Android
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PORT="${PORT:-5173}"
HOST="${HOST:-0.0.0.0}"

echo "Starting TradeReplay Pro on http://localhost:${PORT} (all interfaces)..."
HOST="$HOST" PORT="$PORT" node server.mjs
