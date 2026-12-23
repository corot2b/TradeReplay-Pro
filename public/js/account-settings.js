// Account & Settings view for Backframe Dashboard:
// - Login / Create account / Log out actions
// - Profile photo uploader (validated PNG/JPEG/WebP resized to 256×256)
// - Nickname
// - Password & Security (Old / New / Confirm password)
// - Account timezone (used across all FXR / Backframe functionalities)
// - Delete my account (72-hour cancellation window)
// - Reset my account (with optional keep-published-indicators toggle)

import { aiVaultFetch } from './ai-vault-client.js';
import {
  AI_PROVIDERS,
  DEFAULT_AI_PROVIDER,
  OPENCODE_API_ENDPOINTS,
  defaultModelFor,
  normalizeModelForProvider,
  normalizeOpenCodeEndpoint,
  normalizeProvider,
  providerHint,
  providerModels,
  providerRequiresKey,
} from './ai-models.js';
import {
  cancelAccountDeletion,
  changeAccountPassword,
  getAuthHeaders,
  getCurrentUser,
  getLocalProfilePrefs,
  isBackendActive,
  logoutAccount,
  openLoginModal,
  resetAccountWorkspace,
  scheduleAccountDeletion,
  updateAccountProfile,
} from './backend-sync.js';

const aiVaultReq = (sub, opts) => aiVaultFetch(sub, opts);

export const ACCOUNT_TIMEZONES = [
  ['UTC', 'UTC (Coordinated Universal Time)'],
  ['local', 'Browser Local Time'],
  ['Asia/Kolkata', 'Asia/Kolkata (IST, UTC+5:30)'],
  ['America/New_York', 'America/New_York (ET)'],
  ['America/Chicago', 'America/Chicago (CT)'],
  ['America/Denver', 'America/Denver (MT)'],
  ['America/Los_Angeles', 'America/Los_Angeles (PT)'],
  ['America/Toronto', 'America/Toronto (ET)'],
  ['America/Sao_Paulo', 'America/Sao_Paulo (BRT)'],
  ['Europe/London', 'Europe/London (GMT/BST)'],
  ['Europe/Paris', 'Europe/Paris (CET/CEST)'],
  ['Europe/Berlin', 'Europe/Berlin (CET/CEST)'],
  ['Europe/Zurich', 'Europe/Zurich (CET/CEST)'],
  ['Asia/Dubai', 'Asia/Dubai (GST, UTC+4)'],
  ['Asia/Karachi', 'Asia/Karachi (PKT, UTC+5)'],
  ['Asia/Dhaka', 'Asia/Dhaka (BST, UTC+6)'],
  ['Asia/Bangkok', 'Asia/Bangkok (ICT, UTC+7)'],
  ['Asia/Singapore', 'Asia/Singapore (SGT, UTC+8)'],
  ['Asia/Hong_Kong', 'Asia/Hong_Kong (HKT, UTC+8)'],
  ['Asia/Tokyo', 'Asia/Tokyo (JST, UTC+9)'],
  ['Australia/Sydney', 'Australia/Sydney (AEST/AEDT)'],
  ['Pacific/Auckland', 'Pacific/Auckland (NZST/NZDT)'],
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SAFE_AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,/;

export function getActiveProfileDisplay() {
  const user = getCurrentUser();
  const local = getLocalProfilePrefs();
  const displayName = user?.displayName || local.displayName || user?.username || 'Trader';
  const rawAvatar = user?.avatarUrl || local.avatarUrl || null;
  const avatarUrl = rawAvatar && SAFE_AVATAR_RE.test(rawAvatar) ? rawAvatar : null;
  const timezone = user?.timezone || local.timezone || 'UTC';
  const initial = (displayName || 'T').trim().slice(0, 1).toUpperCase() || 'T';
  return { user, displayName, avatarUrl, timezone, initial };
}

function resizeImageFile(file) {
  return new Promise((resolve, reject) => {
    const allowed = new Set(['image/png', 'image/jpeg', 'image/webp']);
    if (!allowed.has(file.type)) {
      reject(new Error('Please choose a PNG, JPEG, or WebP image file.'));
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      reject(new Error('Image file must be under 6 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('The selected file is not a valid image.'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, ((img.naturalWidth || img.width) - side) / 2);
        const sy = Math.max(0, ((img.naturalHeight || img.height) - side) / 2);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        let out = canvas.toDataURL('image/webp', 0.86);
        if (!SAFE_AVATAR_RE.test(out)) out = canvas.toDataURL('image/jpeg', 0.85);
        if (out.length > 420000) out = canvas.toDataURL('image/jpeg', 0.7);
        resolve(out);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function showDangerModal({ title, description, requirePassword = false, keepIndicatorsToggle = false, confirmLabel, onConfirm }) {
  document.querySelector('.fxr-danger-modal')?.remove();
  const modal = document.createElement('div');
  modal.className = 'vault-modal fxr-danger-modal';
  modal.innerHTML = `
    <div class="vault-modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="max-width:460px;">
      <div class="ds-modal-head">
        <h3>${esc(title)}</h3>
        <button type="button" class="ds-modal-close" data-dm="close" aria-label="Close">×</button>
      </div>
      <div class="ds-body">
        <p class="fxr-settings-desc" style="color:#D4D4D8;">${esc(description)}</p>
        ${keepIndicatorsToggle ? `
          <label class="fxr-reset-chk">
            <input type="checkbox" id="dm-keep-ind">
            <span>Keep my published indicators</span>
          </label>
        ` : ''}
        ${requirePassword ? `
          <label class="dash-field">
            <span>Confirm with your current password</span>
            <input type="password" id="dm-pw" class="ds-input" autocomplete="current-password" placeholder="Enter your current password">
          </label>
        ` : ''}
        <p class="fxr-settings-msg" id="dm-msg" role="alert"></p>
      </div>
      <div class="ds-footer">
        <button type="button" class="ds-btn-cancel" data-dm="close">Cancel</button>
        <button type="button" class="fxr-pill-red" id="dm-confirm" style="background:#DC2626;color:#FFFFFF;border-color:#DC2626;cursor:pointer;">${esc(confirmLabel)}</button>
      </div>
    </div>
  `;
  const close = () => {
    document.removeEventListener('keydown', onEsc);
    modal.remove();
  };
  const onEsc = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onEsc);
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  modal.querySelectorAll('[data-dm="close"]').forEach((b) => b.addEventListener('click', close));
  const msgEl = modal.querySelector('#dm-msg');
  const confirmBtn = modal.querySelector('#dm-confirm');
  confirmBtn.addEventListener('click', async () => {
    msgEl.textContent = '';
    msgEl.className = 'fxr-settings-msg';
    const password = modal.querySelector('#dm-pw')?.value || '';
    const keepIndicators = Boolean(modal.querySelector('#dm-keep-ind')?.checked);
    if (requirePassword && !password) {
      msgEl.textContent = 'Enter your current password to continue.';
      msgEl.classList.add('err');
      return;
    }
    confirmBtn.disabled = true;
    try {
      await onConfirm({ password, keepIndicators });
      close();
    } catch (err) {
      msgEl.textContent = err?.message || 'Action failed.';
      msgEl.classList.add('err');
      confirmBtn.disabled = false;
    }
  });
  document.body.append(modal);
  if (requirePassword) modal.querySelector('#dm-pw')?.focus();
}

export function renderAccountSettingsHtml({ storage, synced, svgIcon }) {
  const { user, displayName, avatarUrl, timezone, initial } = getActiveProfileDisplay();
  const deleteScheduledAt = user?.deleteScheduledAt ? Number(user.deleteScheduledAt) : 0;
  const hoursLeft = deleteScheduledAt > Date.now()
    ? Math.max(1, Math.ceil((deleteScheduledAt - Date.now()) / 3600000))
    : 0;

  return `
    <h1 class="fxr-page-title">Settings</h1>
    <div class="fxr-settings-stack">
      ${hoursLeft > 0 ? `
        <div class="fxr-delete-banner" role="alert">
          <span><strong>Account deletion scheduled.</strong> Your account will be permanently deleted in approximately ${hoursLeft} hour${hoursLeft === 1 ? '' : 's'}.</span>
          <button type="button" class="fxr-pill-dark" id="fxr-cancel-delete">Cancel deletion</button>
        </div>
      ` : ''}

      <section class="fxr-card fxr-settings-card">
        <div class="fxr-auth-cta-row">
          <div>
            <h3 class="fxr-card-title">${synced && user ? `Signed in as ${esc(displayName)}` : 'Account Sign In'}</h3>
            <p class="fxr-settings-desc" style="margin-top:4px;">
              ${synced && user
                ? `@${esc(user.username)}${user.email ? ` · ${esc(user.email)}` : ''} · Synced to your account`
                : 'Log in or create an account to sync your profile, charts, drawings, sessions, and trades.'}
            </p>
          </div>
          <div class="fxr-btn-row-end">
            ${synced && user
              ? `<button type="button" class="fxr-pill-red" id="fxr-settings-logout">Log out</button>`
              : `<button type="button" class="fxr-pill-dark" id="fxr-login-sync">Log in</button>
                 <button type="button" class="fxr-pill-blue" id="fxr-signup-sync">Create account</button>`}
          </div>
        </div>
      </section>

      <section class="fxr-card fxr-settings-card">
        <h3 class="fxr-card-title">Profile</h3>
        <div class="fxr-photo-uploader">
          <div class="fxr-photo-preview" id="fxr-avatar-preview">
            ${avatarUrl ? `<img src="${esc(avatarUrl)}" alt="${esc(displayName)}">` : esc(initial)}
          </div>
          <div class="fxr-photo-actions">
            <strong style="font-size:13.5px;color:var(--text-strong);">Profile photo</strong>
            <span class="fxr-muted">PNG, JPEG, or WebP · automatically cropped square (256×256)</span>
            <div class="fxr-btn-row">
              <label class="fxr-pill-dark" style="cursor:pointer;">
                <span>Upload photo</span>
                <input type="file" id="fxr-avatar-file" accept="image/png,image/jpeg,image/webp" hidden>
              </label>
              <button type="button" class="fxr-pill-dark" id="fxr-avatar-remove" ${avatarUrl ? '' : 'hidden'}>Remove photo</button>
            </div>
          </div>
        </div>
        <form id="fxr-profile-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="fxr-settings-grid">
            <label class="dash-field">
              <span>Nickname</span>
              <input id="fxr-nickname-input" name="displayName" type="text" maxlength="48" value="${esc(displayName)}" placeholder="Your nickname" required>
            </label>
            <label class="dash-field">
              <span>Username</span>
              <input type="text" value="${user ? `@${esc(user.username)}` : 'Local profile (not signed in)'}" disabled style="opacity:0.65;">
            </label>
          </div>
          <div class="fxr-btn-row-end" style="justify-content:space-between;">
            <p class="fxr-settings-msg" id="fxr-profile-msg" role="status"></p>
            <button type="submit" class="fxr-pill-blue">Save profile</button>
          </div>
        </form>
      </section>

      <section class="fxr-card fxr-settings-card">
        <div>
          <h3 class="fxr-card-title">Password &amp; Security</h3>
          <p class="fxr-settings-desc" style="margin-top:4px;">Keep your account secure by regularly changing your password.</p>
        </div>
        <form id="fxr-password-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="fxr-settings-grid-3">
            <label class="dash-field">
              <span>Old password</span>
              <div class="fxr-pw-row">
                <input name="oldPassword" type="password" autocomplete="current-password" placeholder="Old password" ${synced ? 'required' : ''}>
                <button type="button" class="auth-pw-toggle" data-st-pw-toggle>Show</button>
              </div>
            </label>
            <label class="dash-field">
              <span>New password</span>
              <div class="fxr-pw-row">
                <input name="newPassword" type="password" autocomplete="new-password" minlength="6" placeholder="New password" ${synced ? 'required' : ''}>
                <button type="button" class="auth-pw-toggle" data-st-pw-toggle>Show</button>
              </div>
            </label>
            <label class="dash-field">
              <span>Confirm password</span>
              <div class="fxr-pw-row">
                <input name="confirmPassword" type="password" autocomplete="new-password" minlength="6" placeholder="Confirm password" ${synced ? 'required' : ''}>
                <button type="button" class="auth-pw-toggle" data-st-pw-toggle>Show</button>
              </div>
            </label>
          </div>
          <div class="fxr-btn-row-end" style="justify-content:space-between;">
            <p class="fxr-settings-msg" id="fxr-password-msg" role="status">${synced ? '' : 'Log in above to manage your password.'}</p>
            <button type="submit" class="fxr-pill-blue">Update password</button>
          </div>
        </form>
      </section>

      <section class="fxr-card fxr-settings-card">
        <div>
          <h3 class="fxr-card-title">Account timezone</h3>
          <p class="fxr-settings-desc" style="margin-top:4px;">This timezone will be used across all functionalities in Backframe.</p>
        </div>
        <div class="fxr-settings-grid" style="align-items:end;">
          <label class="dash-field">
            <span>Timezone</span>
            <select id="fxr-account-tz" aria-label="Account timezone">
              ${ACCOUNT_TIMEZONES.map(([val, lbl]) => `<option value="${esc(val)}" ${timezone === val ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
            </select>
          </label>
          <p class="fxr-settings-msg" id="fxr-tz-msg" role="status" style="padding-bottom:8px;"></p>
        </div>
      </section>

      <section class="fxr-card fxr-settings-card" id="fxr-ai-vault-card">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <h3 class="fxr-card-title">Atlas Key Vault</h3>
            <p class="fxr-settings-desc" style="margin-top:4px;">Your OpenRouter API key, chats, and coaching notes stay encrypted with AES-256-GCM — on your server in <code>ai-vault.enc</code> or locally in this browser when no backend is running.</p>
          </div>
          <span class="fxr-ai-badge-pill" id="fxr-ai-vault-pill">Checking…</span>
        </div>
        <div id="fxr-ai-vault-body" style="display:flex;flex-direction:column;gap:12px;"></div>
        <div class="fxr-ai-prefs-row">
          <label class="fxr-reset-chk"><input type="checkbox" id="fxr-ai-pref-voice"><span>Voice replies (low-latency natural voice)</span></label>
          <label class="fxr-reset-chk"><input type="checkbox" id="fxr-ai-pref-wake"><span>Wake word &ldquo;Hey Atlas&rdquo; hands-free mic</span></label>
          <label class="fxr-reset-chk"><input type="checkbox" id="fxr-ai-pref-proactive"><span>Proactive live coaching check-ins</span></label>
        </div>
        <p class="fxr-settings-msg" id="fxr-ai-vault-msg" role="status"></p>
      </section>

      <section class="fxr-card fxr-settings-card">
        <h3 class="fxr-card-title">Workspace &amp; Backup</h3>
        <p class="fxr-muted" data-storage-status style="margin:0;">${esc(storage.location)} · ${esc(storage.state === 'error' ? storage.error : storage.state)}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button type="button" class="fxr-pill-dark" data-fxr-act="theme">Toggle Light / Dark Mode</button>
          <button type="button" class="fxr-pill-dark" id="fxr-export-all">${svgIcon('download', 14)}<span>Export Workspace JSON</span></button>
          <button type="button" class="fxr-pill-dark" id="fxr-import-all"><span>Import / Merge Backup JSON</span></button>
          <input type="file" id="fxr-import-file" accept=".json,application/json" hidden>
          <button type="button" class="fxr-pill-dark" id="fxr-reset-paper">Reset paper account</button>
          ${synced && user ? `<button type="button" class="fxr-pill-red" id="fxr-settings-logout-2">Log out</button>` : ''}
        </div>
        <p class="fxr-muted" id="fxr-import-status" style="margin:0;" hidden></p>
      </section>

      <section class="fxr-card fxr-settings-card fxr-danger-card">
        <div style="display:flex;flex-direction:column;gap:8px;">
          <h3 class="fxr-card-title">Delete my account</h3>
          <p class="fxr-settings-desc">This permanently deletes your login and profile. You'll have 72 hours to cancel via an emailed link before it becomes irreversible. If you have an active subscription, cancel it first.</p>
          <div>
            <button type="button" class="fxr-pill-red" id="fxr-delete-account-btn">Delete my account</button>
          </div>
        </div>
        <div style="border-top:1px solid #232936;padding-top:14px;display:flex;flex-direction:column;gap:8px;">
          <h3 class="fxr-card-title">Reset my account</h3>
          <p class="fxr-settings-desc">This permanently erases your sessions and their notes, your journal's trading accounts, trades and broker connections, trade notes, attachments and tags, review notes, comments and shares, your order presets, notifications, your charts and drawings, your indicators (published ones included, unless you choose to keep them when you confirm) and indicator comments, your strategies with their notes and trades, your Marketplace publications, reviews and imports, your Copilot chats, and your Battles profile, stats, rating, borders, match history, friends, requests and chats. It also disconnects any live trading broker; you can connect it again after. Blocks, and conversations with blocked users, stay in place. You keep your login, username, email and subscription, so you can start over on the same account. This cannot be undone, and there is no cancellation window.</p>
          <div>
            <button type="button" class="fxr-pill-red" id="fxr-reset-account-btn">Reset my account</button>
          </div>
        </div>
        <p class="fxr-settings-msg" id="fxr-danger-msg" role="status"></p>
      </section>
    </div>
  `;
}

export function bindAccountSettingsEvents(main, { dashboard, onProfileUpdated }) {
  const setMsg = (el, text, kind = '') => {
    if (!el) return;
    el.textContent = text;
    el.className = `fxr-settings-msg ${kind}`;
  };

  main.querySelector('#fxr-login-sync')?.addEventListener('click', () => { void openLoginModal('login'); });
  main.querySelector('#fxr-signup-sync')?.addEventListener('click', () => { void openLoginModal('signup'); });
  main.querySelector('#fxr-settings-logout')?.addEventListener('click', () => { void logoutAccount(); });
  main.querySelector('#fxr-settings-logout-2')?.addEventListener('click', () => { void logoutAccount(); });

  main.querySelector('#fxr-cancel-delete')?.addEventListener('click', async () => {
    const dangerMsg = main.querySelector('#fxr-danger-msg');
    try {
      await cancelAccountDeletion();
      dashboard.render();
    } catch (err) {
      setMsg(dangerMsg, err?.message || 'Could not cancel deletion.', 'err');
    }
  });

  // Password show/hide toggles
  main.querySelectorAll('[data-st-pw-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = btn.parentElement?.querySelector('input');
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });

  // Profile photo uploader
  const avatarFile = main.querySelector('#fxr-avatar-file');
  const avatarPreview = main.querySelector('#fxr-avatar-preview');
  const avatarRemove = main.querySelector('#fxr-avatar-remove');
  const profileMsg = main.querySelector('#fxr-profile-msg');

  avatarFile?.addEventListener('change', async () => {
    const file = avatarFile.files?.[0];
    avatarFile.value = '';
    if (!file) return;
    try {
      const dataUrl = await resizeImageFile(file);
      await updateAccountProfile({ avatarUrl: dataUrl });
      if (avatarPreview) avatarPreview.innerHTML = `<img src="${esc(dataUrl)}" alt="Profile photo">`;
      if (avatarRemove) avatarRemove.hidden = false;
      onProfileUpdated?.();
      setMsg(profileMsg, 'Profile photo updated.', 'ok');
    } catch (err) {
      setMsg(profileMsg, err?.message || 'Could not upload photo.', 'err');
    }
  });

  avatarRemove?.addEventListener('click', async () => {
    try {
      await updateAccountProfile({ avatarUrl: null });
      const { initial } = getActiveProfileDisplay();
      if (avatarPreview) avatarPreview.textContent = initial;
      avatarRemove.hidden = true;
      onProfileUpdated?.();
      setMsg(profileMsg, 'Profile photo removed.', 'ok');
    } catch (err) {
      setMsg(profileMsg, err?.message || 'Could not remove photo.', 'err');
    }
  });

  // Nickname save
  main.querySelector('#fxr-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const dn = String(main.querySelector('#fxr-nickname-input')?.value || '').trim();
    if (!dn) {
      setMsg(profileMsg, 'Enter a nickname.', 'err');
      return;
    }
    try {
      await updateAccountProfile({ displayName: dn });
      onProfileUpdated?.();
      setMsg(profileMsg, 'Profile saved.', 'ok');
    } catch (err) {
      setMsg(profileMsg, err?.message || 'Could not save profile.', 'err');
    }
  });

  // Password change
  const pwForm = main.querySelector('#fxr-password-form');
  const pwMsg = main.querySelector('#fxr-password-msg');
  pwForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isBackendActive()) {
      void openLoginModal('login');
      return;
    }
    const oldPassword = pwForm.elements.oldPassword.value;
    const newPassword = pwForm.elements.newPassword.value;
    const confirmPassword = pwForm.elements.confirmPassword.value;
    if (!oldPassword || !newPassword || !confirmPassword) {
      setMsg(pwMsg, 'Fill in all three password fields.', 'err');
      return;
    }
    if (newPassword.length < 6) {
      setMsg(pwMsg, 'New password must be at least 6 characters.', 'err');
      return;
    }
    if (newPassword !== confirmPassword) {
      setMsg(pwMsg, 'New password and confirm password do not match.', 'err');
      return;
    }
    try {
      await changeAccountPassword({ oldPassword, newPassword, confirmPassword });
      pwForm.reset();
      setMsg(pwMsg, 'Password updated successfully.', 'ok');
    } catch (err) {
      setMsg(pwMsg, err?.message || 'Could not change password.', 'err');
    }
  });

  // Account timezone
  const tzSelect = main.querySelector('#fxr-account-tz');
  const tzMsg = main.querySelector('#fxr-tz-msg');
  tzSelect?.addEventListener('change', async () => {
    const tz = tzSelect.value;
    try {
      await updateAccountProfile({ timezone: tz });
      dashboard.filters.timezone = tz;
      dashboard.draftFilters.timezone = tz;
      setMsg(tzMsg, `Timezone set to ${tz === 'local' ? 'Browser Local' : tz}.`, 'ok');
    } catch (err) {
      setMsg(tzMsg, err?.message || 'Could not update timezone.', 'err');
    }
  });

  // Delete my account (72-hour cancellation window)
  main.querySelector('#fxr-delete-account-btn')?.addEventListener('click', () => {
    const dangerMsg = main.querySelector('#fxr-danger-msg');
    if (!isBackendActive()) {
      setMsg(dangerMsg, 'Log in first to schedule deletion of your account.', 'err');
      return;
    }
    showDangerModal({
      title: 'Delete my account',
      description: "This permanently deletes your login and profile. You'll have 72 hours to cancel before it becomes irreversible. If you have an active subscription, cancel it first.",
      requirePassword: true,
      confirmLabel: 'Schedule deletion',
      onConfirm: async ({ password }) => {
        await scheduleAccountDeletion({ password });
        dashboard.render();
      },
    });
  });

  // Reset my account (wipes sessions, journal, strategies, drawings, paper, optional keep indicators)
  main.querySelector('#fxr-reset-account-btn')?.addEventListener('click', () => {
    showDangerModal({
      title: 'Reset my account',
      description: 'This permanently erases your sessions, notes, journal, trades, broker connections, charts, drawings, strategies, and related workspace data. You keep your login, username, email, and subscription. This cannot be undone, and there is no cancellation window.',
      keepIndicatorsToggle: true,
      confirmLabel: 'Reset everything',
      onConfirm: async ({ keepIndicators }) => {
        await resetAccountWorkspace({ keepIndicators });
        location.reload();
      },
    });
  });

  // ---- Atlas AI & Encrypted Vault Settings card ----
  const aiCard = main.querySelector('#fxr-ai-vault-card');
  if (aiCard) {
    const pillEl = aiCard.querySelector('#fxr-ai-vault-pill');
    const bodyEl = aiCard.querySelector('#fxr-ai-vault-body');
    const msgEl = aiCard.querySelector('#fxr-ai-vault-msg');
    const prefVoice = aiCard.querySelector('#fxr-ai-pref-voice');
    const prefWake = aiCard.querySelector('#fxr-ai-pref-wake');
    const prefProactive = aiCard.querySelector('#fxr-ai-pref-proactive');

    const getBool = (k, def) => {
      try {
        const v = localStorage.getItem(k);
        return v === null ? def : v === '1';
      } catch { return def; }
    };
    const syncPrefsUi = () => {
      if (prefVoice) prefVoice.checked = getBool('bf_ai_voice_on', true);
      if (prefWake) prefWake.checked = getBool('bf_ai_wake_on', false);
      if (prefProactive) prefProactive.checked = getBool('bf_ai_proactive_on', true);
    };
    syncPrefsUi();
    prefVoice?.addEventListener('change', () => window.__bfAiCompanion?.setVoice?.(prefVoice.checked));
    prefWake?.addEventListener('change', () => window.__bfAiCompanion?.setWakeWord?.(prefWake.checked));
    prefProactive?.addEventListener('change', () => window.__bfAiCompanion?.setProactive?.(prefProactive.checked));

    const modelOptsFor = (provider, selected, endpoint = 'console') => {
      const prov = normalizeProvider(provider);
      const list = providerModels(prov, endpoint);
      const known = new Set(list.map((m) => m[0]));
      const active = normalizeModelForProvider(prov, selected || '') || defaultModelFor(prov);
      const rows = list.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`);
      // OpenCode CLI only allows free models from the shared catalog, never a custom id.
      if (providerRequiresKey(prov) && active && !known.has(active)) {
        rows.unshift(`<option value="${esc(active)}" selected>${esc(active)} (custom)</option>`);
      }
      return rows.join('');
    };

    const endpointOpts = (selected) => {
      const active = normalizeOpenCodeEndpoint(selected);
      return OPENCODE_API_ENDPOINTS.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`).join('');
    };

    const providerOpts = (selected) => {
      const active = normalizeProvider(selected);
      return AI_PROVIDERS.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`).join('');
    };

    let lastVaultStatus = null;
    const syncProviderUi = (form, { resetModel = false } = {}) => {
      if (!form) return;
      const providerSel = form.querySelector('select[name="provider"]');
      const provider = normalizeProvider(providerSel?.value);
      const needsKey = providerRequiresKey(provider);
      const isOpenCodeApi = provider === 'opencode-api';
      const endpointSel = form.querySelector('select[name="opencodeEndpoint"]');
      const endpoint = normalizeOpenCodeEndpoint(endpointSel?.value || lastVaultStatus?.opencodeEndpoint);
      const endpointField = form.querySelector('[data-ai-endpoint-field]');
      if (endpointField) endpointField.hidden = !isOpenCodeApi;
      const keyField = form.querySelector('[data-ai-key-field]');
      if (keyField) {
        keyField.hidden = !needsKey;
        const keyLbl = keyField.querySelector('span');
        const keyInp = keyField.querySelector('input');
        const isUpdate = form.id === 'fxr-ai-st-update';
        const hasSavedForProvider = isUpdate && normalizeProvider(lastVaultStatus?.provider) === provider && Boolean(lastVaultStatus?.hasKey);
        if (keyLbl) {
          keyLbl.textContent = isOpenCodeApi
            ? (hasSavedForProvider ? `Replace OpenCode API Key (${lastVaultStatus.keyMask || 'saved'})` : 'OpenCode API Key (Console / Go)')
            : (hasSavedForProvider ? `Replace OpenRouter API Key (${lastVaultStatus.keyMask || 'saved'})` : 'OpenRouter API Key');
        }
        if (keyInp) {
          keyInp.placeholder = hasSavedForProvider
            ? (isOpenCodeApi ? 'Paste new oc_sk_... key to replace' : 'Paste new sk-or-... key to replace')
            : (isOpenCodeApi ? 'oc_sk_...' : 'sk-or-v1-...');
        }
      }
      const hintEl = form.querySelector('[data-ai-provider-hint]');
      if (hintEl) hintEl.textContent = providerHint(provider);
      const labelEl = form.querySelector('[data-ai-model-label]');
      if (labelEl) {
        labelEl.textContent = provider === 'opencode'
          ? 'OpenCode Free Model'
          : isOpenCodeApi
            ? 'OpenCode API Model'
            : 'OpenRouter Model';
      }
      const modelSel = form.querySelector('select[name="model"]');
      if (modelSel) {
        const ids = providerModels(provider, endpoint).map((m) => m[0]);
        const configured = normalizeModelForProvider(provider, modelSel.value);
        const current = resetModel
          ? defaultModelFor(provider)
          : (needsKey ? configured : (ids.includes(configured) ? configured : defaultModelFor(provider)));
        modelSel.innerHTML = modelOptsFor(provider, current, endpoint);
        modelSel.value = ids.includes(current) || (needsKey && current) ? current : defaultModelFor(provider);
      }
      const saveBtn = form.querySelector('[data-ai-save-btn]');
      if (saveBtn) {
        saveBtn.textContent = form.id === 'fxr-ai-st-setup'
          ? (!needsKey ? 'Create Encrypted Vault' : 'Create Encrypted Vault & Save Key')
          : (!needsKey ? 'Save Settings' : 'Save Key & Settings');
      }
    };

    const bindPwToggles = (scope) => {
      scope.querySelectorAll('[data-ai-pw-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const inp = btn.parentElement?.querySelector('input');
          if (!inp) return;
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          btn.textContent = show ? 'Hide' : 'Show';
        });
      });
    };

    const notifyCompanion = () => { void window.__bfAiCompanion?.sync?.(); };

    const renderVaultState = (st) => {
      if (!st) return;
      lastVaultStatus = st;
      const vaultLabel = st.storageMode === 'browser' ? 'Browser vault' : 'ai-vault.enc';
      if (pillEl) {
        if (!st.exists) { pillEl.textContent = 'Not set up'; pillEl.className = 'fxr-ai-badge-pill'; }
        else if (!st.unlocked) { pillEl.textContent = `Locked · ${vaultLabel}`; pillEl.className = 'fxr-ai-badge-pill warn'; }
        else if (st.provider === 'opencode' || st.keyless) { pillEl.textContent = 'Unlocked · OpenCode (Free)'; pillEl.className = 'fxr-ai-badge-pill ok'; }
        else if (st.provider === 'opencode-api' && st.hasKey) { pillEl.textContent = `Unlocked · OpenCode API · ${st.keyMask || 'Ready'}`; pillEl.className = 'fxr-ai-badge-pill ok'; }
        else if (st.hasKey) { pillEl.textContent = `Unlocked · ${st.keyMask || 'Ready'}`; pillEl.className = 'fxr-ai-badge-pill ok'; }
        else { pillEl.textContent = 'Unlocked · No API key'; pillEl.className = 'fxr-ai-badge-pill warn'; }
      }
      if (!bodyEl) return;

      if (!st.exists) {
        const setupProvider = DEFAULT_AI_PROVIDER;
        bodyEl.innerHTML = `
          <form id="fxr-ai-st-setup" style="display:flex;flex-direction:column;gap:12px;">
            <div class="fxr-settings-grid">
              <label class="dash-field">
                <span>Vault Passcode (min 6 chars)</span>
                <div class="fxr-pw-row">
                  <input name="passcode" type="password" minlength="6" required placeholder="Create vault passcode">
                  <button type="button" class="auth-pw-toggle" data-ai-pw-toggle>Show</button>
                </div>
              </label>
              <label class="dash-field">
                <span>AI Provider</span>
                <select name="provider">${providerOpts(setupProvider)}</select>
              </label>
            </div>
            <div class="fxr-settings-grid">
              <label class="dash-field" data-ai-endpoint-field hidden>
                <span>OpenCode Plan / Endpoint</span>
                <select name="opencodeEndpoint">${endpointOpts(st.opencodeEndpoint)}</select>
              </label>
              <label class="dash-field" data-ai-key-field hidden>
                <span>OpenRouter API Key</span>
                <div class="fxr-pw-row">
                  <input name="apiKey" type="password" placeholder="sk-or-v1-..." autocomplete="off">
                  <button type="button" class="auth-pw-toggle" data-ai-pw-toggle>Show</button>
                </div>
              </label>
              <label class="dash-field">
                <span data-ai-model-label>OpenCode Free Model</span>
                <select name="model">${modelOptsFor(setupProvider, defaultModelFor(setupProvider), st.opencodeEndpoint)}</select>
              </label>
            </div>
            <div class="fxr-settings-grid">
              <label class="dash-field">
                <span>Your Name (for Atlas greetings)</span>
                <input name="traderName" maxlength="48" value="${esc(st.traderName || '')}" placeholder="e.g. Alex">
              </label>
              <p class="fxr-muted" data-ai-provider-hint style="margin:0;font-size:12px;align-self:end;padding-bottom:8px;">${esc(providerHint(setupProvider))}</p>
            </div>
            <div class="fxr-btn-row-end">
              <button type="submit" class="fxr-pill-blue" data-ai-save-btn>${setupProvider === 'opencode' ? 'Create Encrypted Vault' : 'Create Encrypted Vault &amp; Save Key'}</button>
            </div>
          </form>
        `;
        bindPwToggles(bodyEl);
        const setupForm = bodyEl.querySelector('#fxr-ai-st-setup');
        syncProviderUi(setupForm);
        setupForm?.querySelector('select[name="provider"]')?.addEventListener('change', () => syncProviderUi(setupForm, { resetModel: true }));
        setupForm?.querySelector('select[name="opencodeEndpoint"]')?.addEventListener('change', () => syncProviderUi(setupForm, { resetModel: true }));
        setupForm?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const provider = normalizeProvider(fd.get('provider'));
          const needsKey = providerRequiresKey(provider);
          const apiKey = String(fd.get('apiKey') || '').trim();
          const opencodeEndpoint = normalizeOpenCodeEndpoint(fd.get('opencodeEndpoint'));
          if (needsKey && !apiKey) {
            setMsg(
              msgEl,
              provider === 'opencode-api'
                ? 'Enter your OpenCode Console or Go API key (oc_sk_...).'
                : 'Enter your OpenRouter API key, or choose OpenCode API / OpenCode CLI.',
              'err',
            );
            return;
          }
          try {
            const res = await aiVaultReq('vault/setup', {
              method: 'POST',
              body: {
                passcode: String(fd.get('passcode') || ''),
                provider,
                opencodeEndpoint,
                apiKey: needsKey ? apiKey : '',
                model: String(fd.get('model') || defaultModelFor(provider)),
                traderName: String(fd.get('traderName') || ''),
              },
            });
            const modeLabel = res.status?.storageMode === 'browser' ? 'browser vault' : 'ai-vault.enc';
            const provName = normalizeProvider(res.status?.provider) === 'opencode'
              ? 'OpenCode free models'
              : normalizeProvider(res.status?.provider) === 'opencode-api'
                ? 'OpenCode API'
                : 'OpenRouter';
            setMsg(msgEl, `Encrypted ${modeLabel} created and unlocked (${provName}).`, 'ok');
            renderVaultState(res.status);
            notifyCompanion();
          } catch (err) {
            setMsg(msgEl, err.message, 'err');
          }
        });
        return;
      }

      if (!st.unlocked) {
        bodyEl.innerHTML = `
          <form id="fxr-ai-st-unlock" style="display:flex;flex-direction:column;gap:12px;">
            <div class="fxr-settings-grid" style="align-items:end;">
              <label class="dash-field">
                <span>Vault Passcode</span>
                <div class="fxr-pw-row">
                  <input name="passcode" type="password" required placeholder="Enter passcode for ai-vault.enc">
                  <button type="button" class="auth-pw-toggle" data-ai-pw-toggle>Show</button>
                </div>
              </label>
              <div style="display:flex;gap:8px;flex-wrap:wrap;padding-bottom:1px;">
                <button type="submit" class="fxr-pill-blue">Unlock Vault</button>
                <button type="button" class="fxr-pill-red" id="fxr-ai-st-reset">Reset Vault</button>
              </div>
            </div>
          </form>
          <p class="fxr-muted" style="margin:0;font-size:12px;">Forgot your passcode? Click <strong>Reset Vault</strong> to wipe the old unreadable file and create a new one with OpenCode (free) or your OpenRouter key.</p>
        `;
        bindPwToggles(bodyEl);
        bodyEl.querySelector('#fxr-ai-st-unlock')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          try {
            const res = await aiVaultReq('vault/unlock', {
              method: 'POST',
              body: { passcode: String(fd.get('passcode') || '') },
            });
            setMsg(msgEl, `Vault unlocked${normalizeProvider(res.status?.provider) === 'opencode' ? ' — OpenCode free models ready.' : ' — OpenRouter key active for Atlas & Analytics Ask AI.'}`, 'ok');
            renderVaultState(res.status);
            notifyCompanion();
          } catch (err) {
            setMsg(msgEl, err.message, 'err');
          }
        });
        bodyEl.querySelector('#fxr-ai-st-reset')?.addEventListener('click', () => {
          showDangerModal({
            title: 'Reset Encrypted AI Vault',
            description: 'This permanently deletes the existing ai-vault.enc file (stored API key, chats, and AI notes) so you can create a fresh vault with a new passcode.',
            confirmLabel: 'Delete & Reset Vault',
            onConfirm: async () => {
              const res = await aiVaultReq('vault/reset', { method: 'POST', body: { confirm: true } });
              setMsg(msgEl, 'Old vault cleared. Create a new passcode and choose OpenCode (free) or OpenRouter below.', 'ok');
              renderVaultState(res.status);
              notifyCompanion();
            },
          });
        });
        return;
      }

      const curProvider = normalizeProvider(st.provider || 'openrouter');
      const curIsOpenCode = curProvider === 'opencode';
      const curIsOpenCodeApi = curProvider === 'opencode-api';
      const curNeedsKey = providerRequiresKey(curProvider);
      const curEndpoint = normalizeOpenCodeEndpoint(st.opencodeEndpoint);
      bodyEl.innerHTML = `
        <form id="fxr-ai-st-update" style="display:flex;flex-direction:column;gap:12px;">
          <div class="fxr-settings-grid">
            <label class="dash-field">
              <span>AI Provider</span>
              <select name="provider">${providerOpts(curProvider)}</select>
            </label>
            <label class="dash-field">
              <span data-ai-model-label>${curIsOpenCode ? 'OpenCode Free Model' : curIsOpenCodeApi ? 'OpenCode API Model' : 'OpenRouter Model'}</span>
              <select name="model">${modelOptsFor(curProvider, st.model, curEndpoint)}</select>
            </label>
          </div>
          <div class="fxr-settings-grid">
            <label class="dash-field" data-ai-endpoint-field ${curIsOpenCodeApi ? '' : 'hidden'}>
              <span>OpenCode Plan / Endpoint</span>
              <select name="opencodeEndpoint">${endpointOpts(curEndpoint)}</select>
            </label>
            <label class="dash-field" data-ai-key-field ${!curNeedsKey ? 'hidden' : ''}>
              <span>${curIsOpenCodeApi ? (st.hasKey ? `Replace OpenCode API Key (${esc(st.keyMask || 'saved')})` : 'OpenCode API Key (Console / Go)') : (st.hasKey ? `Replace OpenRouter API Key (${esc(st.keyMask || 'saved')})` : 'Add OpenRouter API Key')}</span>
              <div class="fxr-pw-row">
                <input name="apiKey" type="password" placeholder="${st.hasKey ? (curIsOpenCodeApi ? 'Paste new oc_sk_... key to replace' : 'Paste new sk-or-... key to replace') : (curIsOpenCodeApi ? 'oc_sk_...' : 'sk-or-v1-...')}" autocomplete="off">
                <button type="button" class="auth-pw-toggle" data-ai-pw-toggle>Show</button>
              </div>
            </label>
            <p class="fxr-muted" data-ai-provider-hint style="margin:0;font-size:12px;align-self:end;padding-bottom:8px;">${esc(providerHint(curProvider))}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:center;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${st.hasKey && curNeedsKey ? `<button type="button" class="fxr-pill-red" id="fxr-ai-st-remove-key">Remove API Key</button>` : ''}
              <button type="button" class="fxr-pill-dark" id="fxr-ai-st-lock">Lock Vault</button>
              <button type="button" class="fxr-pill-dark" id="fxr-ai-st-open-atlas">Open Atlas</button>
              <button type="button" class="fxr-pill-red" id="fxr-ai-st-reset">Reset Vault</button>
            </div>
            <button type="submit" class="fxr-pill-blue" data-ai-save-btn>${!curNeedsKey ? 'Save Settings' : 'Save Key & Settings'}</button>
          </div>
        </form>
      `;
      bindPwToggles(bodyEl);
      const updateForm = bodyEl.querySelector('#fxr-ai-st-update');
      syncProviderUi(updateForm, { resetModel: false });
      updateForm?.querySelector('select[name="provider"]')?.addEventListener('change', () => syncProviderUi(updateForm, { resetModel: true }));
      updateForm?.querySelector('select[name="opencodeEndpoint"]')?.addEventListener('change', () => syncProviderUi(updateForm, { resetModel: true }));
      updateForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const provider = normalizeProvider(fd.get('provider'));
        const needsKey = providerRequiresKey(provider);
        const opencodeEndpoint = normalizeOpenCodeEndpoint(fd.get('opencodeEndpoint'));
        const keyVal = needsKey ? String(fd.get('apiKey') || '').trim() : '';
        const model = normalizeModelForProvider(provider, fd.get('model'));
        try {
          const res = await aiVaultReq('vault/update', {
            method: 'POST',
            body: {
              provider,
              opencodeEndpoint,
              ...(keyVal ? { apiKey: keyVal } : {}),
              model,
            },
          });
          const modeLabel = res.status?.storageMode === 'browser' ? 'your browser vault' : 'ai-vault.enc';
          setMsg(msgEl, `Saved & re-encrypted inside ${modeLabel}.`, 'ok');
          renderVaultState(res.status);
          notifyCompanion();
        } catch (err) {
          setMsg(msgEl, err.message, 'err');
        }
      });
      bodyEl.querySelector('#fxr-ai-st-remove-key')?.addEventListener('click', () => {
        showDangerModal({
          title: 'Remove API Key',
          description: 'Removes the active provider API key from your encrypted vault. Your encrypted chat history and coaching notes stay safe.',
          confirmLabel: 'Remove Key',
          onConfirm: async () => {
            const res = await aiVaultReq('vault/update', { method: 'POST', body: { apiKey: '__CLEAR__' } });
            setMsg(msgEl, 'API key removed from encrypted vault.', 'ok');
            renderVaultState(res.status);
            notifyCompanion();
          },
        });
      });
      bodyEl.querySelector('#fxr-ai-st-lock')?.addEventListener('click', async () => {
        try {
          const res = await aiVaultReq('vault/lock', { method: 'POST' });
          setMsg(msgEl, 'Vault locked. Key cleared from server memory.', 'ok');
          renderVaultState(res.status);
          notifyCompanion();
        } catch (err) {
          setMsg(msgEl, err.message, 'err');
        }
      });
      bodyEl.querySelector('#fxr-ai-st-open-atlas')?.addEventListener('click', () => {
        window.__bfAiCompanion?.open?.();
      });
      bodyEl.querySelector('#fxr-ai-st-reset')?.addEventListener('click', () => {
        showDangerModal({
          title: 'Reset Encrypted AI Vault',
          description: 'Permanently deletes ai-vault.enc (API key, chats, and AI notes) so you can start fresh with a new passcode.',
          confirmLabel: 'Delete & Reset Vault',
          onConfirm: async () => {
            const res = await aiVaultReq('vault/reset', { method: 'POST', body: { confirm: true } });
            setMsg(msgEl, 'Vault reset. Create a new passcode below.', 'ok');
            renderVaultState(res.status);
            notifyCompanion();
          },
        });
      });
    };

    void aiVaultReq('vault/status')
      .then((st) => renderVaultState(st))
      .catch(() => {
        if (pillEl) pillEl.textContent = 'Unavailable';
        if (bodyEl) bodyEl.innerHTML = `<p class="fxr-muted" style="margin:0;">Connect to the Backframe server to manage your encrypted AI vault.</p>`;
      });
  }
}
