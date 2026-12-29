import { PAPER_DEFAULTS } from './paper.js';
import { computeMetrics } from './metrics.js';

export function evaluatePropChallenge(acct, session) {
  if (!session || session.mode !== 'prop') return null;
  const startBalance = Number(session.balance) > 0 ? Number(session.balance) : PAPER_DEFAULTS.balance;
  const maxDrawdownPct = Number(session.maxDrawdownPct) > 0 ? Number(session.maxDrawdownPct) : 10;
  const targetPct = Number(session.targetPct) > 0 ? Number(session.targetPct) : 8;
  // Match the dashboard's maximum drawdown from closed-equity peaks, and
  // include current marked equity so open losses still trigger enforcement.
  const history = acct?.trades?.length >= (session.trades?.length || 0) ? acct.trades : (session.trades || []);
  const curve = computeMetrics(history, { startBalance });
  const equity = Number.isFinite(acct?.equity) ? acct.equity : curve.balance;
  const profitPct = ((equity - startBalance) / startBalance) * 100;
  const drawdownPct = Math.max(curve.maxDdPct, ((curve.equityHigh - equity) / curve.equityHigh) * 100);
  const status = drawdownPct >= maxDrawdownPct ? 'breached' : profitPct >= targetPct ? 'passed' : 'active';
  return {
    status,
    startBalance,
    equity,
    profitPct: Number(profitPct.toFixed(2)),
    drawdownPct: Number(drawdownPct.toFixed(2)),
    maxDrawdownPct,
    targetPct,
    reason: status === 'breached'
      ? `Prop drawdown limit (${maxDrawdownPct}%) reached`
      : status === 'passed'
        ? `Prop profit target (+${targetPct}%) achieved`
        : null,
  };
}
