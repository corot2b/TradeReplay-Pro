import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VAULT_VERSION,
  sanitizeProfileId,
  createSalt,
  deriveVaultKey,
  encryptPayload,
  decryptPayload,
  createKeyCheck,
  verifyKeyCheck,
  validateVaultExport,
  b64ToBytes,
  bytesToB64,
} from '../public/js/vault-crypto.js';

import {
  FIB_DEFAULT_LEVELS,
  fibOf,
  activeLevels,
  parseLevel,
  levelPrice,
  setLevel,
  setOption,
} from '../public/js/fib.js';

test('sanitizeProfileId produces safe folder slugs and blocks traversal', () => {
  assert.equal(sanitizeProfileId('My Trading Vault'), 'my-trading-vault');
  assert.equal(sanitizeProfileId('../../etc/passwd'), 'etc-passwd');
  assert.equal(sanitizeProfileId('   '), 'profile');
  assert.equal(sanitizeProfileId('A'.repeat(50)).length, 24);
  assert.match(sanitizeProfileId('User_01!@#'), /^[a-z0-9_-]+$/);
});

test('deriveVaultKey + encryptPayload/decryptPayload round-trip with AES-256-GCM', async () => {
  const salt = createSalt();
  const key = await deriveVaultKey('strong-passphrase', salt, 10000);
  assert.equal(key.extractable, false);

  const payload = { sessions: [{ id: 's1', balance: 50000 }], note: 'secret backtest' };
  const env = await encryptPayload(key, payload);
  assert.equal(env.v, VAULT_VERSION);
  assert.equal(env.alg, 'AES-256-GCM');
  assert.ok(!env.ct.includes('secret backtest'));

  const out = await decryptPayload(key, env);
  assert.deepEqual(out, payload);

  // Fresh IV per write
  const env2 = await encryptPayload(key, payload);
  assert.notEqual(env.iv, env2.iv);
  assert.notEqual(env.ct, env2.ct);
});

test('decryptPayload rejects wrong password and tampered ciphertext', async () => {
  const salt = createSalt();
  const key = await deriveVaultKey('correct-horse', salt, 10000);
  const wrongKey = await deriveVaultKey('wrong-password', salt, 10000);
  const env = await encryptPayload(key, { x: 42 });

  await assert.rejects(() => decryptPayload(wrongKey, env));

  const bytes = b64ToBytes(env.ct);
  bytes[0] ^= 0xff;
  await assert.rejects(() => decryptPayload(key, { ...env, ct: bytesToB64(bytes) }));
});

test('createKeyCheck / verifyKeyCheck verify without storing plaintext password', async () => {
  const salt = createSalt();
  const key = await deriveVaultKey('vault-pin-99', salt, 10000);
  const wrongKey = await deriveVaultKey('vault-pin-00', salt, 10000);
  const check = await createKeyCheck(key);

  assert.equal(await verifyKeyCheck(key, check), true);
  assert.equal(await verifyKeyCheck(wrongKey, check), false);
});

test('validateVaultExport accepts valid .bfvault envelope and rejects invalid ones', async () => {
  const salt = createSalt();
  const key = await deriveVaultKey('export-pass', salt, 10000);
  const valid = {
    format: 'backframe-encrypted-vault',
    v: VAULT_VERSION,
    displayName: 'Phone Profile',
    salt,
    check: await createKeyCheck(key),
    data: await encryptPayload(key, { ok: true }),
  };
  assert.equal(validateVaultExport(valid), true);
  assert.equal(validateVaultExport({ ...valid, format: 'other' }), false);
  assert.equal(validateVaultExport({ ...valid, displayName: '   ' }), false);
  assert.equal(validateVaultExport({ ...valid, data: { alg: 'NONE', iv: '', ct: '' } }), false);
});

test('fib.js exposes 23 preset levels, 5 enabled defaults, and style fields', () => {
  assert.equal(FIB_DEFAULT_LEVELS.length, 23);
  const cfg = fibOf({});
  assert.deepEqual(activeLevels(cfg).map((l) => l.value), [0, 0.5, 0.705, 0.79, 1]);
  assert.equal(cfg.lineWidth, 2);
  assert.equal(cfg.lineStyle, 'solid');
  assert.equal(cfg.useOneColor, false);
  assert.equal(cfg.bgOpacity, 12);

  assert.equal(parseLevel('61.8%'), 0.618);
  assert.equal(levelPrice(200, 100, 0.5), 150);

  const toggled = setOption(setLevel(cfg, 1, { on: true }), 'useOneColor', true);
  assert.equal(toggled.useOneColor, true);
  assert.equal(toggled.levels[1].on, true);
});
