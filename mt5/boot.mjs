// TradeReplay Pro starts this file when you press "Sync broker": it finds Python 3, installs the two
// read-only packages the first time, then runs connector.py. If Python is absent it tells the
// Add account dialog exactly what to do instead of failing silently.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.TRADEREPLAY_URL || 'http://127.0.0.1:5173').replace(/\/$/, '');

function token() {
  if (process.env.TRADEREPLAY_MT5_TOKEN) return process.env.TRADEREPLAY_MT5_TOKEN.trim();
  try { return readFileSync(path.join(os.homedir(), '.tradereplay', 'mt5-token.txt'), 'utf8').trim(); } catch { return ''; }
}

async function send(body) {
  const t = token();
  if (!t) return;
  try {
    await fetch(`${BASE}/api/mt5/push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch { /* server not reachable: nothing to tell */ }
}

const PYTHON_HELP =
  'Python 3 is not installed on this computer. Install it once from python.org/downloads (tick "Add python.exe to PATH"), then press Sync broker again.';

// Prefer an explicit path, then whatever Windows has on PATH.
function findPython() {
  const candidates = [[process.env.TRADEREPLAY_PYTHON, []], ['python', []], ['py', ['-3']], ['python3', []]]
    .filter(([bin]) => bin);
  for (const [bin, extra] of candidates) {
    const probe = spawnSync(bin, [...extra, '-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8', windowsHide: true });
    if (probe.status === 0 && String(probe.stdout).trim() === '3') return [bin, extra];
  }
  return null;
}

const py = findPython();
if (!py) {
  await send({ error: PYTHON_HELP });
  process.exit(1);
}

const [bin, extra] = py;
const hasPackages = spawnSync(bin, [...extra, '-c', 'import MetaTrader5, requests'], { windowsHide: true }).status === 0;
if (!hasPackages) {
  // A progress note, not an error: the dialog keeps waiting while pip works.
  await send({ notice: 'Installing the read-only MetaTrader connector (first run only, about a minute)…' });
  const install = spawnSync(
    bin,
    [...extra, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'MetaTrader5', 'requests'],
    { stdio: 'ignore', windowsHide: true, timeout: 300000 },
  );
  if (install.status !== 0) {
    await send({ error: 'Could not install the MetaTrader5 Python package. Check the internet connection and press Sync broker again.' });
    process.exit(1);
  }
}

const connector = spawn(bin, [...extra, path.join(HERE, 'connector.py')], { stdio: 'ignore', windowsHide: true, env: process.env });
connector.on('exit', (code) => process.exit(code ?? 0));
