#!/bin/bash
# Start TradeReplay Pro Web Server locally on Android
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PORT="${PORT:-5173}"
HOST="${HOST:-0.0.0.0}"

if command -v ollama >/dev/null 2>&1; then
  if ! curl -s -m 1 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "Starting local Ollama server for Gemma 4 E2B..."
    nohup ollama serve > "${TMPDIR:-/tmp}/ollama.log" 2>&1 &
    sleep 2
  fi
fi

echo "Starting TradeReplay Pro on http://localhost:${PORT} (all interfaces)..."
HOST="$HOST" PORT="$PORT" node server.mjs
