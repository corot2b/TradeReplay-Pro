import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRR,
  normalizeTimeInput,
  normalizeOutcome,
  normalizeEntry,
  detectTags,
  detectSetupConfirmations,
  applyJournalTemplate,
  buildJournalDraft,
  validateJournalEntry,
  computeJournalStats,
  groupBreakdown,
  computeDataQuality,
  filterJournalEntries,
  mergeJournalBackup,
  buildCalendarMonth,
  formatDuration,
} from '../public/js/journal-core.js';

test('normalizeRR and normalizeTimeInput clean trader shorthand', () => {
  assert.equal(normalizeRR('2,5r'), '2.5');
  assert.equal(normalizeRR(' 3 R '), '3');
  assert.equal(normalizeTimeInput('930'), '09:30');
  assert.equal(normalizeTimeInput('14.05'), '14:05');
  assert.equal(formatDuration(85), '1:25');
});

test('normalizeEntry upgrades legacy Backframe entries without data loss', () => {
  const legacy = { id: 'j-1', pair: 'BTCUSDT 1h', note: 'Swept liquidity then FVG entry', at: 1700000000000 };
  const n = normalizeEntry(legacy);
  assert.equal(n.id, 'j-1');
  assert.equal(n.pair, 'BTCUSDT 1h');
  assert.equal(n.computedOutcome, 'Note');
  assert.equal(n.reviewStatus, 'draft');
  assert.deepEqual(n.voiceNotes, []);
  assert.deepEqual(n.screenshots, []);
});

test('detectSetupConfirmations, detectTags, and buildJournalDraft analyze notes and voice transcripts', () => {
  const note = 'Swept sell side liquidity in NY killzone, saw SMT and FVG entry. Chased second trade and moved stop to BE too early. Lesson: wait for MSS.';
  const setups = detectSetupConfirmations(note);
  assert.ok(setups.includes('Liquidity sweep'));
  assert.ok(setups.includes('SMT'));
  assert.ok(setups.includes('FVG'));

  const tags = detectTags(note);
  assert.ok(tags.includes('Stop management'));
  assert.ok(tags.includes('FOMO / chase'));
  assert.ok(tags.includes('Second-trade risk'));

  const draft = buildJournalDraft({
    pair: 'NQ',
    date: '2026-12-18',
    direction: 'Long',
    pnl: '-200',
    rr: '2',
    note: 'First trade worked.',
    voiceNotes: [{ id: 'vn-1', mime: 'audio/webm', durationSec: 34, transcript: 'Then I chased with FOMO after a liquidity sweep.' }],
  });
  assert.ok(draft.detectedSetupTags.includes('Liquidity sweep'));
  assert.ok(draft.detectedMistakeTags.includes('FOMO / chase'));
  assert.ok(draft.sections['Raw Note & Transcript'].includes('chased with FOMO'));
  assert.ok(draft.sections['What To Improve'].includes('no chase entry'));
});

test('applyJournalTemplate appends prompt cleanly and validateJournalEntry accepts voice-only entries', () => {
  const out = applyJournalTemplate('Quick context', 'loss');
  assert.ok(out.includes('Quick context'));
  assert.ok(out.includes('What made this a valid idea?'));

  assert.equal(validateJournalEntry({ pair: 'BTCUSDT', voiceNotes: [{ id: 'vn-1' }] }).length, 0);
  assert.ok(validateJournalEntry({ pair: '', note: '' }).length >= 2);
});

test('computeJournalStats, groupBreakdown, and computeDataQuality calculate accurate metrics', () => {
  const sample = [
    { id: '1', date: '2026-12-01', pair: 'BTCUSDT', direction: 'Long', pnl: '500', rr: '2.5', setupTags: ['FVG'], entryTime: '09:30', exitTime: '10:15', voiceNotes: [{ id: 'v1' }], reviewStatus: 'reviewed' },
    { id: '2', date: '2026-12-02', pair: 'BTCUSDT', direction: 'Short', pnl: '-200', rr: '1', setupTags: ['Breakout'], mistakeTags: ['FOMO / chase'], entryTime: '10:00', exitTime: '10:20' },
    { id: '3', date: '2026-12-03', pair: 'EURUSD', direction: 'Long', pnl: '300', rr: '3', setupTags: ['FVG'], screenshots: [{ id: 's1' }], note: 'Clean hold' },
    { id: '4', date: '2026-12-04', pair: 'XAUUSD', direction: 'No Trade', outcome: 'Missed', note: 'Missed killzone fill' },
  ];

  const stats = computeJournalStats(sample);
  assert.equal(stats.totalEntries, 4);
  assert.equal(stats.totalTrades, 3);
  assert.equal(stats.wins, 2);
  assert.equal(stats.losses, 1);
  assert.equal(stats.netPnl, 600);
  assert.equal(stats.maxDrawdown, 200);
  assert.equal(stats.profitFactor, 4);
  assert.equal(stats.voiceCount, 1);
  assert.equal(stats.shotCount, 1);
  assert.equal(stats.reviewedCount, 1);
  assert.equal(stats.currentStreak, 1);
  assert.equal(normalizeOutcome({ outcome: 'Missed', pnl: '' }), 'Missed');

  const setups = groupBreakdown(sample, 'setupTag');
  assert.equal(setups[0].label, 'FVG');
  assert.equal(setups[0].stats.netPnl, 800);

  const q = computeDataQuality(sample);
  const voiceQ = q.find((x) => x.label === 'Voice Notes');
  assert.equal(voiceQ.pct, 25);
});

test('filterJournalEntries, mergeJournalBackup, and buildCalendarMonth work idempotently', () => {
  const entries = [
    { id: 'a', date: '2026-12-05', pair: 'BTCUSDT', pnl: '400', note: 'AVWAP bounce', voiceNotes: [{ id: 'v1', transcript: 'felt calm' }] },
    { id: 'b', date: '2026-12-10', pair: 'ETHUSDT', pnl: '-100', note: 'chased breakout' },
  ];
  assert.equal(filterJournalEntries(entries, { media: 'voice' }).length, 1);
  assert.equal(filterJournalEntries(entries, { search: 'felt calm' }).length, 1);
  assert.equal(filterJournalEntries(entries, { outcome: 'Loss' })[0].id, 'b');

  const merged1 = mergeJournalBackup(entries, [{ id: 'a', pair: 'BTCUSDT', pnl: '450' }, { id: 'c', pair: 'SOLUSDT', pnl: '100' }]);
  assert.equal(merged1.added, 1);
  assert.equal(merged1.updated, 1);
  assert.equal(merged1.merged.length, 3);

  const stats = computeJournalStats(entries);
  const cells = buildCalendarMonth(2026, 11, stats.byDay);
  assert.equal(cells.length % 7, 0);
  const dec5 = cells.find((c) => c && c.date === '2026-12-05');
  assert.equal(dec5.stat.netPnl, 400);
});
