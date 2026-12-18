// Pure-black UI modal for On-Device Encrypted Profiles & Login.
// Every profile keeps its own AES-256-GCM encrypted folder on this phone/device.

import {
  createProfile, deleteProfile, exportEncryptedVault, getVaultStatus,
  importEncryptedVault, initVaultAutosave, listProfiles, lockVault,
  onVaultChange, saveActiveVaultNow, unlockProfile,
} from './vault-store.js';

let modal = null;
let selectedId = null;
let mode = 'unlock'; // 'unlock' | 'create' | 'active'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function setMsg(text, kind = '') {
  const el = modal?.querySelector('.vault-msg');
  if (!el) return;
  el.textContent = text;
  el.className = `vault-msg ${kind}`;
}

function updateHeaderBadge() {
  const st = getVaultStatus();
  const btn = document.getElementById('vault-btn');
  if (!btn) return;
  const dot = btn.querySelector('.vault-badge-dot');
  const lbl = btn.querySelector('.vault-badge-label');
  if (dot) dot.classList.toggle('unlocked', st.unlocked);
  if (lbl) lbl.textContent = st.unlocked ? st.displayName : 'Vault';
  btn.title = st.unlocked
    ? `Encrypted profile unlocked: ${st.displayName} (${st.folder})`
    : 'Encrypted on-device profiles & login';
}

async function render() {
  if (!modal) return;
  const profiles = await listProfiles();
  const st = getVaultStatus();
  if (!selectedId && profiles.length) selectedId = st.profileId || profiles[0].id;
  if (st.unlocked && mode === 'unlock') mode = 'active';
  if (!profiles.length && mode === 'unlock') mode = 'create';

  const card = modal.querySelector('.vault-modal-card');
  const activeProfileRow = profiles.find((p) => p.id === selectedId) || null;

  card.innerHTML = `
    <div class="ds-modal-head">
      <h3>Device Encrypted Profiles</h3>
      <button type="button" class="ds-modal-close" data-v="close" aria-label="Close">×</button>
    </div>
    <div class="ds-tabs" role="tablist">
      <button type="button" class="ds-tab${mode === 'unlock' || mode === 'active' ? ' on' : ''}" data-vtab="unlock">${st.unlocked ? 'Active Vault' : 'Sign In'}</button>
      <button type="button" class="ds-tab${mode === 'create' ? ' on' : ''}" data-vtab="create">New Profile</button>
    </div>
    <div class="ds-body">
      <div class="vault-status-box">
        <strong>${st.unlocked ? `Unlocked: ${esc(st.displayName)}` : 'Locked · AES-256-GCM On-Device Storage'}</strong>
        <span>${st.unlocked ? `Folder: ${esc(st.folder)}` : 'Each profile stores encrypted trading data in its own isolated folder.'}</span>
      </div>
      ${mode === 'create' ? `
        <form id="vault-create-form" style="display:flex;flex-direction:column;gap:12px;">
          <label style="display:flex;flex-direction:column;gap:6px;font-size:13px;color:#A1A1AA;">
            Profile Name
            <input class="ds-input" name="name" maxlength="40" placeholder="e.g. Personal, Funded, Demo" autocomplete="username" required>
          </label>
          <label style="display:flex;flex-direction:column;gap:6px;font-size:13px;color:#A1A1AA;">
            Encryption Password (min 4 chars)
            <input class="ds-input" name="password" type="password" minlength="4" placeholder="Used to encrypt this profile's folder" autocomplete="new-password" required>
          </label>
          <label class="ds-row-left" style="font-size:12px;color:#A1A1AA;cursor:pointer;">
            <input type="checkbox" class="ds-check" name="seed" checked>
            Copy current chart, watchlists &amp; sessions into this new folder
          </label>
          <button type="submit" class="ds-btn-ok" style="width:100%;">Create Encrypted Profile</button>
        </form>
      ` : st.unlocked && mode === 'active' ? `
        <div class="vault-profiles">
          ${profiles.map((p) => `
            <div class="vault-profile-row${p.id === st.profileId ? ' active' : ''}" data-vid="${esc(p.id)}">
              <div class="vault-avatar">${esc((p.displayName || '?')[0].toUpperCase())}</div>
              <div class="vault-profile-meta">
                <div class="vault-profile-name">${esc(p.displayName)}${p.id === st.profileId ? ' · Active' : ''}</div>
                <div class="vault-profile-sub">${esc(p.folder)}</div>
              </div>
            </div>`).join('')}
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button type="button" class="ds-btn-ghost" data-v="save">Save Encrypted Now</button>
          <button type="button" class="ds-btn-ghost" data-v="export">Export .bfvault</button>
          <button type="button" class="ds-btn-ghost" data-v="switch">Switch Profile</button>
          <button type="button" class="ds-btn-ghost" style="color:#EF4444;" data-v="lock">Lock Vault</button>
        </div>
      ` : `
        <div class="vault-profiles">
          ${profiles.map((p) => `
            <div class="vault-profile-row${p.id === selectedId ? ' active' : ''}" data-vid="${esc(p.id)}">
              <div class="vault-avatar">${esc((p.displayName || '?')[0].toUpperCase())}</div>
              <div class="vault-profile-meta">
                <div class="vault-profile-name">${esc(p.displayName)}</div>
                <div class="vault-profile-sub">${esc(p.folder)}</div>
              </div>
            </div>`).join('')}
        </div>
        <form id="vault-unlock-form" style="display:flex;flex-direction:column;gap:10px;">
          <input class="ds-input" name="password" type="password" placeholder="Password for ${esc(activeProfileRow?.displayName || 'profile')}" autocomplete="current-password" required>
          <div style="display:flex;gap:8px;">
            <button type="submit" class="ds-btn-ok" style="flex:1;">Unlock Profile</button>
            ${activeProfileRow ? `<button type="button" class="ds-btn-ghost" data-v="delete" style="color:#EF4444;">Delete</button>` : ''}
          </div>
        </form>
      `}
      <div class="vault-msg"></div>
    </div>
    <div class="ds-footer">
      <label class="ds-btn-ghost" style="display:inline-flex;align-items:center;cursor:pointer;">
        Import .bfvault
        <input id="vault-import-file" type="file" accept=".bfvault,.json" hidden>
      </label>
      <button type="button" class="ds-btn-cancel" data-v="close">Done</button>
    </div>
  `;
}

function ensureModal() {
  if (modal) return modal;
  modal = document.createElement('div');
  modal.className = 'vault-modal';
  modal.hidden = true;
  modal.innerHTML = '<div class="vault-modal-card" role="dialog" aria-label="Encrypted Profiles"></div>';
  document.body.append(modal);

  modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeVaultModal(); });
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeVaultModal();
    e.stopPropagation();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) { closeVaultModal(); e.stopPropagation(); }
  });

  modal.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-vtab]');
    if (tab) {
      mode = tab.dataset.vtab === 'create' ? 'create' : (getVaultStatus().unlocked ? 'active' : 'unlock');
      await render();
      return;
    }
    const row = e.target.closest('[data-vid]');
    if (row) {
      selectedId = row.dataset.vid;
      if (getVaultStatus().unlocked && selectedId !== getVaultStatus().profileId) mode = 'unlock';
      await render();
      return;
    }
    const btn = e.target.closest('[data-v]');
    if (!btn) return;
    const act = btn.dataset.v;
    try {
      if (act === 'close') closeVaultModal();
      else if (act === 'save') { await saveActiveVaultNow(); setMsg('Encrypted snapshot saved to device folder.', 'ok'); }
      else if (act === 'lock') { lockVault(); mode = 'unlock'; await render(); setMsg('Vault locked.', 'ok'); }
      else if (act === 'switch') { mode = 'unlock'; await render(); }
      else if (act === 'export') {
        const payload = await exportEncryptedVault(selectedId);
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${payload.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'profile'}.bfvault`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        setMsg('Encrypted .bfvault backup exported.', 'ok');
      } else if (act === 'delete' && selectedId) {
        const pw = modal.querySelector('#vault-unlock-form [name="password"]')?.value || '';
        if (!pw) { setMsg('Enter the profile password first to confirm deletion.', 'err'); return; }
        await deleteProfile(selectedId, pw);
        selectedId = null;
        await render();
        setMsg('Profile folder deleted.', 'ok');
      }
    } catch (err) {
      setMsg(err?.message || 'Action failed.', 'err');
    }
  });

  modal.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if (e.target.id === 'vault-create-form') {
        const fd = new FormData(e.target);
        const st = await createProfile(fd.get('name'), fd.get('password'), { seedCurrentWorkspace: !!fd.get('seed') });
        selectedId = st.profileId;
        mode = 'active';
        await render();
        setMsg(`Created & unlocked encrypted folder: ${st.folder}`, 'ok');
      } else if (e.target.id === 'vault-unlock-form') {
        const fd = new FormData(e.target);
        if (!selectedId) throw new Error('Select a profile first.');
        const st = await unlockProfile(selectedId, fd.get('password'));
        mode = 'active';
        await render();
        setMsg(`Unlocked ${st.displayName}. Reloading workspace…`, 'ok');
        setTimeout(() => location.reload(), 450);
      }
    } catch (err) {
      setMsg(err?.message || 'Could not complete request.', 'err');
    }
  });

  modal.addEventListener('change', async (e) => {
    if (e.target.id !== 'vault-import-file') return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const pw = modal.querySelector('input[type="password"]')?.value || '';
      if (!pw) {
        setMsg('Type the backup file password in the password field above, then re-select the .bfvault file.', 'err');
        e.target.value = '';
        return;
      }
      const st = await importEncryptedVault(raw, pw);
      selectedId = st.profileId;
      mode = 'active';
      await render();
      setMsg(`Imported ${st.displayName} into ${st.folder}`, 'ok');
      setTimeout(() => location.reload(), 500);
    } catch (err) {
      setMsg(err?.message || 'Import failed.', 'err');
    }
    e.target.value = '';
  });

  return modal;
}

export async function openVaultModal() {
  ensureModal();
  mode = getVaultStatus().unlocked ? 'active' : 'unlock';
  modal.hidden = false;
  await render();
}

export function closeVaultModal() {
  if (modal) modal.hidden = true;
}

export function initVaultUI() {
  initVaultAutosave();
  onVaultChange(updateHeaderBadge);
  document.getElementById('vault-btn')?.addEventListener('click', () => { void openVaultModal(); });
  updateHeaderBadge();
}
