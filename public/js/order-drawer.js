// Left-side Buy/Sell order ticket drawer (FXReplay layout) + round floating '+' trigger +
// quick trade-journal note modal. Uses PaperAccount via TradingPanel callbacks.

import { $, esc, store, fixed } from './util.js';
import { t, locale } from './i18n.js';

const PRESET_RISK = [0.2, 1, 2, 3, 5];
const PRESET_TAGS = ['Breakout', 'FVG', 'Liquidity Sweep', 'BOS', 'Pullback', 'Trend', 'Reversal', 'London', 'NY'];

const CHEV_UP = '<svg viewBox="0 0 12 8" width="10" height="7" aria-hidden="true"><path d="M2 6l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEV_DN = '<svg viewBox="0 0 12 8" width="10" height="7" aria-hidden="true"><path d="M2 2l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

/** Contract multiplier per 1 standard lot (100 oz Gold, 5000 oz Silver, 100k FX, 1 else). */
export function contractSizeFor(symbol = '') {
  const s = String(symbol).replace(/^[^:]+:/, '').replace(/=X$/i, '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (/^(XAU|GC|GOLD)/.test(s)) return 100;
  if (/^(XAG|SI|SILVER)/.test(s)) return 5000;
  if (/^(EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY){2}$/.test(s)) return 100000;
  return 1;
}

const fmtCurrency = (v, sign = true) => {
  if (v == null || !Number.isFinite(v)) return '$0.00';
  const body = `$${Math.abs(v).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (!sign) return body;
  if (v < -1e-6) return `-${body}`;
  return `+${body}`;
};

const roundN = (v, d) => Number(Number(v).toFixed(Math.max(0, Math.min(8, d))));

/**
 * Derives side, order type (market/limit/stop), entry, SL and TP from a Long or Short
 * position drawing against the current market price.
 */
export function planFromPositionDrawing(drawing, marketPrice, symbol, roundPrice, tickStep = 0.01, overrideSide = null) {
  if (!drawing || (drawing.type !== 'long' && drawing.type !== 'short')) return null;
  const rawEntry = Number(drawing.p1?.price);
  if (!Number.isFinite(rawEntry) || rawEntry <= 0) return null;
  const rnd = (px) => (roundPrice && symbol ? roundPrice(symbol, px) : px);
  const side = overrideSide === 'buy' || overrideSide === 'sell'
    ? overrideSide
    : (drawing.type === 'long' ? 'buy' : 'sell');
  const entry = rnd(rawEntry);

  const rawTp = Number(drawing.p2?.price);
  const rawSl = Number(drawing.p3 ? drawing.p3.price : rawEntry - (rawTp - rawEntry));
  const candA = Number.isFinite(rawSl) && rawSl > 0 ? rnd(rawSl) : null;
  const candB = Number.isFinite(rawTp) && rawTp > 0 ? rnd(rawTp) : null;
  const isSlSide = (p) => p != null && p > 0 && (side === 'buy' ? p < entry : p > entry);
  const isTpSide = (p) => p != null && p > 0 && (side === 'buy' ? p > entry : p < entry);
  const sl = isSlSide(candA) ? candA : (isSlSide(candB) ? candB : null);
  const tp = isTpSide(candB) ? candB : (isTpSide(candA) ? candA : null);

  let type = 'market';
  if (Number.isFinite(marketPrice) && marketPrice > 0) {
    const roundedNow = rnd(marketPrice);
    const tol = Math.max(tickStep || 0, Math.abs(marketPrice) * 0.00008);
    if (entry === roundedNow || Math.abs(entry - marketPrice) <= tol) {
      type = 'market';
    } else if (side === 'buy') {
      type = entry < marketPrice ? 'limit' : 'stop';
    } else {
      type = entry > marketPrice ? 'limit' : 'stop';
    }
  }
  return { drawingId: drawing.id, side, type, entry, sl, tp };
}

export class OrderDrawer {
  /**
   * @param {{ host: HTMLElement, getView: Function, getAccount: Function, roundPrice: Function,
   *   formatPrice: Function, onPlace: Function, onPreviewChange: Function, toast: Function }} opts
   */
  constructor(opts) {
    this.opts = opts;
    const saved = store.get('orderDrawer', {});
    this.state = {
      side: saved.side === 'sell' ? 'sell' : 'buy',
      balanceBasis: saved.balanceBasis === 'initial' ? 'initial' : 'current',
      riskPct: Number(saved.riskPct) > 0 ? Number(saved.riskPct) : 1,
      riskSizing: false,
      editingRisk: false,
      type: ['market', 'limit', 'stop'].includes(saved.type) ? saved.type : 'market',
      unitMode: saved.unitMode === 'lots' ? 'lots' : 'units',
      sizeInput: saved.sizeInput > 0 ? saved.sizeInput : 1,
      entry: '',
      useSl: false,
      sl: '',
      useTp: false,
      tp: '',
      useBe: Boolean(saved.useBe),
      beR: Number(saved.beR) > 0 ? Number(saved.beR) : 1,
      tags: [],
      openJournal: saved.openJournal !== false,
    };
    this.unitMenuOpen = false;
    this.tagMenuOpen = false;
    this.tagQuery = '';
    this.lastSym = null;
    this.linkedDrawingId = null;
    this._cachedPendingEntry = '';

    this._buildDom(opts.host);
    this._bindEvents();
    this.sync();
  }

  get isOpen() { return !this.el.hidden; }

  _buildDom(host) {
    this.fab = document.createElement('button');
    this.fab.type = 'button';
    this.fab.className = 'order-fab';
    this.fab.title = t('trade.order.openBtn');
    this.fab.setAttribute('aria-label', t('trade.order.openBtn'));
    this.fab.innerHTML = PLUS_ICON;

    this.el = document.createElement('aside');
    this.el.className = 'order-drawer';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', t('trade.order.title'));
    this.el.innerHTML = `
      <div class="od-head">
        <span class="od-head-sym"></span>
        <span class="od-head-px"></span>
        <button type="button" class="od-close" data-od-act="close" title="${esc(t('trade.order.closeBtn'))}" aria-label="${esc(t('trade.order.closeBtn'))}">×</button>
      </div>
      <div class="od-scroll">
        <div class="od-sync-pill" hidden>
          <span class="od-sync-txt"></span>
          <button type="button" data-od-act="resync" title="Re-sync from drawing" aria-label="Re-sync from drawing">↻</button>
          <button type="button" data-od-act="detach" title="Detach drawing link" aria-label="Detach drawing link">×</button>
        </div>
        <div class="od-side" role="group">
          <button type="button" data-od-side="sell">${esc(t('common.sell'))}</button>
          <button type="button" data-od-side="buy">${esc(t('common.buy'))}</button>
        </div>

        <div class="od-balance" role="radiogroup">
          <button type="button" data-od-basis="initial"><span class="od-radio"><i></i></span><span>${esc(t('trade.order.initBalance'))}</span></button>
          <button type="button" data-od-basis="current"><span class="od-radio"><i></i></span><span>${esc(t('trade.order.currBalance'))}</span></button>
        </div>

        <div class="od-sec">
          <div class="od-sec-row">
            <span class="od-lbl">${esc(t('trade.order.riskPct'))}</span>
            <button type="button" class="od-pencil" data-od-act="edit-risk" title="${esc(t('trade.order.editRisk'))}" aria-label="${esc(t('trade.order.editRisk'))}">${PENCIL}</button>
            <div class="od-custom-risk" hidden>
              <input type="number" step="0.1" min="0.01" max="100" data-od-input="customRisk"><span>%</span>
            </div>
          </div>
          <div class="od-risk-chips">
            ${PRESET_RISK.map((r) => `<button type="button" data-od-risk="${r}">${r}%</button>`).join('')}
          </div>
        </div>

        <div class="od-est">
          <div><span>${esc(t('trade.order.estLoss'))}</span><b class="od-est-loss">-$0.00</b></div>
          <div><span>${esc(t('trade.order.estProfit'))}</span><b class="od-est-profit">+$0.00</b></div>
          <div><span>${esc(t('trade.order.rr'))}</span><b class="od-est-rr">—</b></div>
        </div>
        <p class="od-buying-power" role="status" hidden></p>

        <div class="od-sec">
          <div class="od-lbl">${esc(t('trade.order.type'))}</div>
          <div class="od-type" role="tablist">
            <button type="button" data-od-type="market">${esc(t('paper.type.market'))}</button>
            <button type="button" data-od-type="limit">${esc(t('paper.type.limit'))}</button>
            <button type="button" data-od-type="stop">${esc(t('paper.type.stop'))}</button>
          </div>
        </div>

        <div class="od-pair">
          <div class="od-field">
            <div class="od-unit-wrap">
              <button type="button" class="od-unit-btn" data-od-act="unit-menu">
                <span class="od-unit-lbl">${esc(t('trade.order.units'))}</span>${CHEV_DN}
              </button>
              <div class="od-unit-menu" hidden>
                <button type="button" data-od-unit="units">${esc(t('trade.order.units'))}</button>
                <button type="button" data-od-unit="lots"><span class="od-lots-lbl">${esc(t('trade.order.lots'))}</span><small class="od-contract-hint"></small></button>
              </div>
            </div>
            <div class="od-stepper">
              <input type="number" min="0" step="any" data-od-input="size" aria-label="${esc(t('trade.order.units'))}">
              <div class="od-spin">
                <button type="button" data-od-spin="size:1" aria-label="Increase">${CHEV_UP}</button>
                <button type="button" data-od-spin="size:-1" aria-label="Decrease">${CHEV_DN}</button>
              </div>
            </div>
          </div>
          <div class="od-field">
            <span class="od-lbl od-entry-lbl">${esc(t('trade.order.entryPrice'))}</span>
            <div class="od-stepper">
              <input type="number" min="0" step="any" data-od-input="entry" aria-label="${esc(t('trade.order.entryPrice'))}">
              <div class="od-spin">
                <button type="button" data-od-spin="entry:1" aria-label="Increase">${CHEV_UP}</button>
                <button type="button" data-od-spin="entry:-1" aria-label="Decrease">${CHEV_DN}</button>
              </div>
            </div>
          </div>
        </div>

        <div class="od-sec">
          <div class="od-lbl">${esc(t('trade.order.exits'))}</div>
          <div class="od-exits">
            <div class="od-exit-card" data-od-card="sl">
              <div class="od-exit-head">
                <label class="od-switch"><input type="checkbox" data-od-chk="useSl"><span></span><b>${esc(t('trade.order.sl'))}</b></label>
                <small class="od-exit-delta" data-od-delta="sl"></small>
              </div>
              <div class="od-exit-body" hidden>
                <div class="od-stepper">
                  <input type="number" min="0" step="any" data-od-input="sl" placeholder="${esc(t('common.price'))}">
                  <div class="od-spin">
                    <button type="button" data-od-spin="sl:1" aria-label="Increase">${CHEV_UP}</button>
                    <button type="button" data-od-spin="sl:-1" aria-label="Decrease">${CHEV_DN}</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="od-exit-card" data-od-card="tp">
              <div class="od-exit-head">
                <label class="od-switch"><input type="checkbox" data-od-chk="useTp"><span></span><b>${esc(t('trade.order.tp'))}</b></label>
                <small class="od-exit-delta" data-od-delta="tp"></small>
              </div>
              <div class="od-exit-body" hidden>
                <div class="od-stepper">
                  <input type="number" min="0" step="any" data-od-input="tp" placeholder="${esc(t('common.price'))}">
                  <div class="od-spin">
                    <button type="button" data-od-spin="tp:1" aria-label="Increase">${CHEV_UP}</button>
                    <button type="button" data-od-spin="tp:-1" aria-label="Decrease">${CHEV_DN}</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="od-exit-card" data-od-card="be">
              <div class="od-exit-head">
                <label class="od-switch"><input type="checkbox" data-od-chk="useBe"><span></span><b>${esc(t('trade.order.autoBe'))}</b><i class="od-pro">${esc(t('trade.order.pro'))}</i></label>
              </div>
              <div class="od-exit-body od-be-row" hidden>
                <span>${esc(t('trade.order.beTrigger'))}</span>
                <input type="number" min="0.1" max="20" step="0.1" data-od-input="beR" value="1">
                <b>R</b>
              </div>
            </div>
          </div>
        </div>

        <div class="od-sec">
          <div class="od-lbl">${esc(t('trade.order.tags'))}</div>
          <div class="od-tags">
            <div class="od-tag-box" data-od-act="tag-focus">
              <div class="od-tag-chips"></div>
              <input type="text" class="od-tag-input" data-od-input="tagQuery" placeholder="${esc(t('trade.order.tagsPh'))}">
              <span class="od-tag-caret">${CHEV_DN}</span>
            </div>
            <div class="od-tag-drop" hidden></div>
          </div>
        </div>
      </div>

      <div class="od-foot">
        <label class="od-journal-chk">
          <input type="checkbox" data-od-chk="openJournal">
          <span class="od-chk-box"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <span>${esc(t('trade.order.openJournal'))}</span>
        </label>
        <button type="button" class="od-place" data-od-act="place">${esc(t('trade.order.place'))}</button>
      </div>`;

    host.append(this.fab, this.el);
  }

  q(sel) { return this.el.querySelector(sel); }

  _bindEvents() {
    this.fab.addEventListener('click', () => this.open());
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.close(); return; }
      e.stopPropagation();
    });

    this.el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-od-act]')?.dataset.odAct;
      if (act === 'close') { this.close(); return; }
      if (act === 'place') { this._submit(); return; }
      if (act === 'detach') { this.linkedDrawingId = null; this.sync(); return; }
      if (act === 'resync') {
        const d = this._findDrawing(this.linkedDrawingId) || this._activePositionDrawing();
        if (d) { this.applyDrawing(d); this.sync(); }
        return;
      }
      if (act === 'edit-risk') {
        this.state.editingRisk = !this.state.editingRisk;
        this.sync();
        if (this.state.editingRisk) this.q('[data-od-input="customRisk"]')?.focus();
        return;
      }
      if (act === 'unit-menu') { this.unitMenuOpen = !this.unitMenuOpen; this.tagMenuOpen = false; this.sync(); return; }
      if (act === 'tag-focus') { this.tagMenuOpen = true; this.unitMenuOpen = false; this.sync(); this.q('[data-od-input="tagQuery"]')?.focus(); return; }

      const side = e.target.closest('[data-od-side]')?.dataset.odSide;
      if (side && side !== this.state.side) {
        const d = this._findDrawing(this.linkedDrawingId);
        if (d) {
          this.applyDrawing(d, { overrideSide: side });
          this._save();
          this.sync();
          return;
        }
        this.state.side = side;
        this._prefillStops(true);
        this._recalcFromRisk();
        this._save();
        this.sync();
        return;
      }

      const basis = e.target.closest('[data-od-basis]')?.dataset.odBasis;
      if (basis && basis !== this.state.balanceBasis) {
        this.state.balanceBasis = basis;
        this._recalcFromRisk();
        this._save();
        this.sync();
        return;
      }

      const risk = e.target.closest('[data-od-risk]')?.dataset.odRisk;
      if (risk != null) {
        this.state.riskPct = Number(risk);
        this.state.riskSizing = true;
        this.state.editingRisk = false;
        this._recalcFromRisk(true);
        this._save();
        this.sync();
        return;
      }

      const type = e.target.closest('[data-od-type]')?.dataset.odType;
      if (type && type !== this.state.type) {
        if (this.state.type !== 'market' && this.state.entry) this._cachedPendingEntry = this.state.entry;
        this.state.type = type;
        if (type === 'market') this.state.entry = '';
        else if (!this.state.entry) {
          if (this._cachedPendingEntry) this.state.entry = this._cachedPendingEntry;
          else this._prefillEntry();
        }
        this._prefillStops(false);
        this._recalcFromRisk();
        this._save();
        this.sync();
        return;
      }

      const unitMode = e.target.closest('[data-od-unit]')?.dataset.odUnit;
      if (unitMode) {
        this._setUnitMode(unitMode);
        this.unitMenuOpen = false;
        this._save();
        this.sync();
        return;
      }

      const spin = e.target.closest('[data-od-spin]')?.dataset.odSpin;
      if (spin) {
        const [field, dir] = spin.split(':');
        this._stepField(field, Number(dir));
        return;
      }

      const rmTag = e.target.closest('[data-od-rm-tag]')?.dataset.odRmTag;
      if (rmTag) {
        this.state.tags = this.state.tags.filter((x) => x !== rmTag);
        this.sync();
        return;
      }

      const addTag = e.target.closest('[data-od-add-tag]')?.dataset.odAddTag;
      if (addTag) {
        this._toggleTag(addTag);
        return;
      }

      if (!e.target.closest('.od-unit-wrap') && this.unitMenuOpen) { this.unitMenuOpen = false; this.sync(); }
      if (!e.target.closest('.od-tags') && this.tagMenuOpen) { this.tagMenuOpen = false; this.sync(); }
    });

    this.el.addEventListener('change', (e) => {
      const chk = e.target.dataset.odChk;
      if (chk) {
        this.state[chk] = e.target.checked;
        if (chk === 'useSl' && e.target.checked) {
          this._prefillStops(false, 'sl');
          this.state.riskSizing = true;
          this._recalcFromRisk(true);
        }
        if (chk === 'useTp' && e.target.checked) this._prefillStops(false, 'tp');
        this._save();
        this.sync();
      }
    });

    this.el.addEventListener('input', (e) => {
      const inp = e.target.dataset.odInput;
      if (!inp) return;
      if (inp === 'size') {
        const v = Number(e.target.value);
        if (Number.isFinite(v) && v >= 0) {
          this.state.sizeInput = e.target.value;
          this.state.riskSizing = false;
          this._save();
          this._syncDerived(false);
        }
      } else if (inp === 'entry') {
        this.state.entry = e.target.value;
        this._recalcFromRisk();
        this._syncDerived(false);
      } else if (inp === 'sl') {
        this.state.sl = e.target.value;
        this._recalcFromRisk();
        this._syncDerived(false);
      } else if (inp === 'tp') {
        this.state.tp = e.target.value;
        this._syncDerived(false);
      } else if (inp === 'customRisk') {
        const v = Number(e.target.value);
        if (v > 0 && v <= 100) {
          this.state.riskPct = v;
          this.state.riskSizing = true;
          this._recalcFromRisk(true);
          this._save();
          this._syncDerived(false);
        }
      } else if (inp === 'beR') {
        const v = Number(e.target.value);
        if (v > 0) { this.state.beR = v; this._save(); }
      } else if (inp === 'tagQuery') {
        this.tagQuery = e.target.value;
        this.tagMenuOpen = true;
        this._renderTagDropdown();
      }
    });

    this.q('[data-od-input="tagQuery"]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const tag = this.tagQuery.trim();
        if (tag) { this._addCustomTag(tag); this.tagQuery = ''; this.q('[data-od-input="tagQuery"]').value = ''; this.sync(); }
      }
    });
  }

  _activePositionDrawing() {
    const d = this.opts.getView()?.drawings?.selected;
    return d && (d.type === 'long' || d.type === 'short') ? d : null;
  }

  _findDrawing(id) {
    if (!id) return null;
    const d = this.opts.getView()?.drawings?.items?.find((x) => x.id === id);
    return d && (d.type === 'long' || d.type === 'short') ? d : null;
  }

  applyDrawing(drawing, { overrideSide = null, overrideType = null } = {}) {
    const sym = this._symbol();
    const plan = planFromPositionDrawing(
      drawing, this._marketPrice(), sym,
      (s, px) => this.opts.roundPrice(s, px),
      this._tickStep(),
      overrideSide,
    );
    if (!plan) return false;
    this.lastSym = sym;
    this.linkedDrawingId = plan.drawingId;
    this.state.side = plan.side;
    this.state.type = overrideType && ORDER_TYPES[overrideType] ? overrideType : plan.type;
    this._cachedPendingEntry = String(plan.entry);
    this.state.entry = this.state.type === 'market' ? '' : this._cachedPendingEntry;
    this.state.useSl = plan.sl != null;
    this.state.sl = plan.sl != null ? String(plan.sl) : '';
    this.state.useTp = plan.tp != null;
    this.state.tp = plan.tp != null ? String(plan.tp) : '';
    if (this.state.useSl) {
      this.state.riskSizing = true;
      this._recalcFromRisk(true);
    }
    this._save();
    return true;
  }

  syncFromDrawingIfLinked(view, drawing) {
    if (!this.isOpen || !view || view !== this.opts.getView()) return;
    if (!drawing || drawing.id !== this.linkedDrawingId) return;
    const sym = view.state.symbol;
    const curType = this.state.type;
    const plan = planFromPositionDrawing(
      drawing, this._marketPrice(), sym,
      (s, px) => this.opts.roundPrice(s, px),
      this._tickStep(),
      this.state.side,
    );
    if (!plan) return;
    this.state.type = plan.type;
    this._cachedPendingEntry = String(plan.entry);
    this.state.entry = this.state.type === 'market' ? '' : this._cachedPendingEntry;
    if (plan.sl != null) { this.state.useSl = true; this.state.sl = String(plan.sl); }
    if (plan.tp != null) { this.state.useTp = true; this.state.tp = String(plan.tp); }
    if (this.state.useSl) this._recalcFromRisk(true);
    if (curType !== this.state.type) this._save();
    this.sync();
  }

  open(opt = null) {
    const req = typeof opt === 'string' ? { side: opt } : (opt || {});
    const targetDrawing = req.drawing || this._activePositionDrawing();
    if (targetDrawing && (targetDrawing.type === 'long' || targetDrawing.type === 'short')) {
      this.applyDrawing(targetDrawing, { overrideSide: req.side || null, overrideType: req.type || null });
    } else {
      this.linkedDrawingId = null;
      if (req.side === 'buy' || req.side === 'sell') this.state.side = req.side;
      if (req.type && ['market', 'limit', 'stop'].includes(req.type)) this.state.type = req.type;
      if (this.state.type !== 'market' && !this.state.entry) this._prefillEntry();
      if (this.state.useSl && !this.state.sl) this._prefillStops(false, 'sl');
      if (this.state.useTp && !this.state.tp) this._prefillStops(false, 'tp');
    }
    const replay = !!this.opts.getView()?.replay;
    if (replay && this.state.riskSizing && this.state.useSl) {
      const units = this._actualUnits();
      const entry = this._entryPrice();
      const sl = Number(this.state.sl);
      if (entry > 0 && sl > 0 && units > 0) {
        const notional = units * entry;
        const power = this._replayBuyingPower();
        if (Number.isFinite(power) && notional > power) this._setActualUnits(units * power / notional);
      }
    }
    this.el.hidden = false;
    this.fab.hidden = true;
    this.opts.host.classList.add('od-open');
    this.sync();
    const sc = this.q('.od-scroll');
    if (sc) sc.scrollTop = 0;
  }

  close() {
    this.el.hidden = true;
    this.fab.hidden = false;
    this.unitMenuOpen = false;
    this.tagMenuOpen = false;
    this.opts.host.classList.remove('od-open');
    this.opts.onPreviewChange?.();
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  _save() {
    const s = this.state;
    store.set('orderDrawer', {
      side: s.side, balanceBasis: s.balanceBasis, riskPct: s.riskPct, type: s.type,
      unitMode: s.unitMode, sizeInput: Number(s.sizeInput) || 1, useBe: s.useBe, beR: s.beR, openJournal: s.openJournal,
    });
  }

  _marketPrice() {
    const v = this.opts.getView();
    return v?.feed ? v.lastBar?.close : undefined;
  }

  _symbol() { return this.opts.getView()?.state.symbol || ''; }
  _precision() { return this.opts.getView()?.effectivePrecision?.() ?? this.opts.getView()?.meta?.precision ?? 2; }
  _tickStep() {
    const p = this._precision();
    return p >= 4 ? Number((10 ** -p).toFixed(p)) : p === 3 ? 0.1 : p === 2 ? 0.1 : 1;
  }

  _entryPrice() {
    const px = this._marketPrice();
    if (this.state.type === 'market') return px;
    const custom = Number(this.state.entry);
    return custom > 0 ? custom : px;
  }

  _basisBalance() {
    const v = this.opts.getView();
    const acct = this.opts.getAccount(v);
    if (this.state.balanceBasis === 'initial') {
      return (v?.session?.balance > 0 ? v.session.balance : acct?.settings?.balance) || 100000;
    }
    return (acct?.equity > 0 ? acct.equity : acct?.settings?.balance) || 100000;
  }

  _replayBuyingPower() {
    const v = this.opts.getView();
    const acct = this.opts.getAccount(v);
    if (!v?.replay || !acct) return Infinity;
    return Math.max(0, Number(acct.equity) || 0) * Math.max(1, Number(acct.settings?.leverage) || 1);
  }

  _actualUnits() {
    const n = Number(this.state.sizeInput);
    if (!(n > 0)) return 0;
    const cs = contractSizeFor(this._symbol());
    return this.state.unitMode === 'lots' ? n * cs : n;
  }

  _setActualUnits(units) {
    if (!(units > 0) || !Number.isFinite(units)) return;
    const cs = contractSizeFor(this._symbol());
    if (this.state.unitMode === 'lots') {
      const lots = units / cs;
      this.state.sizeInput = lots >= 1 ? roundN(lots, 2) : lots >= 0.01 ? roundN(lots, 2) : Number(lots.toPrecision(2));
    } else {
      this.state.sizeInput = units >= 100 ? Math.round(units) : units >= 1 ? roundN(units, 2) : Number(units.toPrecision(3));
    }
  }

  _setUnitMode(nextMode) {
    if (nextMode === this.state.unitMode) return;
    const units = this._actualUnits();
    this.state.unitMode = nextMode;
    if (units > 0) this._setActualUnits(units);
  }

  _prefillEntry() {
    const px = this._marketPrice();
    const sym = this._symbol();
    if (Number.isFinite(px) && sym) this.state.entry = String(this.opts.roundPrice(sym, px));
  }

  _prefillStops(force = false, which = 'both') {
    const entry = this._entryPrice();
    const sym = this._symbol();
    if (!Number.isFinite(entry) || !sym) return;
    const buy = this.state.side === 'buy';
    if ((which === 'both' || which === 'sl') && (force || !this.state.sl)) {
      this.state.sl = String(this.opts.roundPrice(sym, entry * (buy ? 0.995 : 1.005)));
    }
    if ((which === 'both' || which === 'tp') && (force || !this.state.tp)) {
      this.state.tp = String(this.opts.roundPrice(sym, entry * (buy ? 1.01 : 0.99)));
    }
  }

  _recalcFromRisk(force = false) {
    if (!force && !this.state.riskSizing) return;
    if (!this.state.useSl) return;
    const entry = this._entryPrice();
    const sl = Number(this.state.sl);
    if (!(entry > 0) || !(sl > 0) || Math.abs(entry - sl) < 1e-12) return;
    const riskMoney = this._basisBalance() * (this.state.riskPct / 100);
    const units = riskMoney / Math.abs(entry - sl);
    if (units > 0 && Number.isFinite(units)) this._setActualUnits(units);
  }

  _stepField(field, dir) {
    const sym = this._symbol();
    if (field === 'size') {
      const cur = Number(this.state.sizeInput) || 0;
      const step = this.state.unitMode === 'lots' ? (cur >= 1 ? 0.1 : 0.01) : (cur < 1 ? 0.1 : 1);
      this.state.sizeInput = Math.max(step, roundN(cur + dir * step, 4));
      this.state.riskSizing = false;
      this._save();
      this.sync();
      return;
    }
    if (field === 'entry' && this.state.type === 'market') return;
    const step = this._tickStep();
    const base = Number(this.state[field]) || this._entryPrice() || 0;
    if (!(base > 0)) return;
    const next = Math.max(step, this.opts.roundPrice(sym, base + dir * step));
    this.state[field] = String(next);
    if (field === 'entry' || field === 'sl') this._recalcFromRisk();
    this.sync();
  }

  _savedTags() {
    const extra = store.get('orderTags', []);
    return [...new Set([...PRESET_TAGS, ...(Array.isArray(extra) ? extra : [])])];
  }

  _toggleTag(tag) {
    if (this.state.tags.includes(tag)) this.state.tags = this.state.tags.filter((x) => x !== tag);
    else this.state.tags = [...this.state.tags, tag];
    this.sync();
  }

  _addCustomTag(tag) {
    const clean = tag.slice(0, 28);
    if (!clean) return;
    const custom = store.get('orderTags', []);
    if (!PRESET_TAGS.includes(clean) && !custom.includes(clean)) {
      store.set('orderTags', [clean, ...custom].slice(0, 30));
    }
    if (!this.state.tags.includes(clean)) this.state.tags = [...this.state.tags, clean];
  }

  /** Called by chart drag / close pill when preview lines are moved or removed directly on chart. */
  applyChartPreview(kind, price, liveDrag = false) {
    const sym = this._symbol();
    if (!sym) return;
    if (kind === 'prev-entry') {
      if (this.state.type === 'market') this.state.type = 'limit';
      this.state.entry = String(this.opts.roundPrice(sym, price));
      this._recalcFromRisk();
    } else if (kind === 'prev-sl') {
      this.state.useSl = price != null;
      if (price != null) this.state.sl = String(this.opts.roundPrice(sym, price));
      this._recalcFromRisk();
    } else if (kind === 'prev-tp') {
      this.state.useTp = price != null;
      if (price != null) this.state.tp = String(this.opts.roundPrice(sym, price));
    }
    this.sync(!liveDrag);
  }

  /** Chart preview horizontal line specs while the order drawer is open. */
  getPreviewLines(view) {
    if (!this.isOpen || !view || view !== this.opts.getView() || !view.feed || !view.lastBar) return [];
    const s = this.state;
    const out = [];
    const { estLoss, estProfit } = this._estimates();
    if (s.type !== 'market') {
      const entry = this._entryPrice();
      if (entry > 0) {
        out.push({
          id: 'prev:entry', kind: 'prev-entry', price: entry, color: '#E3B264', style: 'dashed', drag: true,
          title: `${s.type === 'limit' ? t('paper.type.limit') : t('paper.type.stop')} ${this.opts.formatPrice(view, entry)}`,
        });
      }
    }
    if (s.useSl && Number(s.sl) > 0) {
      out.push({
        id: 'prev:sl', kind: 'prev-sl', price: Number(s.sl), color: '#FB6B76', style: 'dashed', drag: true,
        title: `SL ${estLoss != null ? fmtCurrency(estLoss) : ''}`.trim(),
        pnlText: estLoss != null ? fmtCurrency(estLoss) : '',
      });
    }
    if (s.useTp && Number(s.tp) > 0) {
      out.push({
        id: 'prev:tp', kind: 'prev-tp', price: Number(s.tp), color: '#34D399', style: 'dashed', drag: true,
        title: `TP ${estProfit != null ? fmtCurrency(estProfit) : ''}`.trim(),
        pnlText: estProfit != null ? fmtCurrency(estProfit) : '',
      });
    }
    return out;
  }

  _estimates() {
    const s = this.state;
    const units = this._actualUnits();
    const entry = this._entryPrice();
    const dir = s.side === 'buy' ? 1 : -1;
    const slNum = s.useSl ? Number(s.sl) : null;
    const tpNum = s.useTp ? Number(s.tp) : null;
    const estLoss = slNum > 0 && entry > 0 && units > 0 ? (slNum - entry) * units * dir : null;
    const estProfit = tpNum > 0 && entry > 0 && units > 0 ? (tpNum - entry) * units * dir : null;
    const rr = estLoss != null && estLoss < 0 && estProfit != null && estProfit > 0 ? estProfit / -estLoss : null;
    const notional = entry > 0 && units > 0 ? entry * units : null;
    const replayPower = this._replayBuyingPower();
    const leverage = Number(this.opts.getLeverage?.()) || 1;
    return { units, entry, estLoss, estProfit, rr, notional, replayPower, leverage };
  }

  _renderTagDropdown() {
    const drop = this.q('.od-tag-drop');
    if (!drop) return;
    drop.hidden = !this.tagMenuOpen;
    if (!this.tagMenuOpen) return;
    const q = this.tagQuery.trim().toLowerCase();
    const all = this._savedTags().filter((x) => !q || x.toLowerCase().includes(q));
    const exact = all.some((x) => x.toLowerCase() === q);
    const items = all.map((tag) => `<button type="button" class="${this.state.tags.includes(tag) ? 'on' : ''}" data-od-add-tag="${esc(tag)}"><span>${esc(tag)}</span>${this.state.tags.includes(tag) ? '<i>✓</i>' : ''}</button>`).join('');
    const custom = q && !exact ? `<button type="button" class="od-tag-create" data-od-add-tag="${esc(this.tagQuery.trim())}">+ "${esc(this.tagQuery.trim())}"</button>` : '';
    drop.innerHTML = items + custom || `<div class="od-tag-empty">Type a tag and press Enter</div>`;
  }

  _syncDerived(updateInputs = true, notify = true) {
    const s = this.state;
    const view = this.opts.getView();
    const sym = view?.state.symbol || '';
    if (sym && sym !== this.lastSym) {
      this.lastSym = sym;
      this.linkedDrawingId = null;
      this._cachedPendingEntry = '';
      if (s.type !== 'market') this._prefillEntry();
      if (s.useSl) this._prefillStops(true, 'sl');
      if (s.useTp) this._prefillStops(true, 'tp');
    }

    const px = this._marketPrice();
    const headSym = this.q('.od-head-sym');
    const headPx = this.q('.od-head-px');
    if (headSym) headSym.textContent = sym ? sym.replace(/^[^:]+:/, '') : 'Order';
    if (headPx) headPx.textContent = Number.isFinite(px) ? this.opts.formatPrice(view, px) : '—';

    const { units, entry, estLoss, estProfit, rr, notional, replayPower, leverage } = this._estimates();
    this.q('.od-est-loss').textContent = estLoss != null ? fmtCurrency(estLoss) : '-$0.00';
    this.q('.od-est-profit').textContent = estProfit != null ? fmtCurrency(estProfit) : '+$0.00';
    this.q('.od-est-rr').textContent = rr != null ? `1:${fixed(rr, rr >= 10 ? 1 : 2)}` : '—';
    const powerNote = this.q('.od-buying-power');
    if (powerNote) {
      const over = Number.isFinite(replayPower) && notional != null && notional > replayPower + 1e-8;
      powerNote.hidden = !over;
      powerNote.textContent = over
        ? `Estimated position value ${fmtCurrency(notional)} exceeds replay buying power ${fmtCurrency(replayPower)} (${leverage}× equity). Reduce size or increase leverage in Account settings.`
        : '';
    }

    const slDelta = this.q('[data-od-delta="sl"]');
    const tpDelta = this.q('[data-od-delta="tp"]');
    if (slDelta) slDelta.textContent = estLoss != null ? fmtCurrency(estLoss) : '';
    if (tpDelta) tpDelta.textContent = estProfit != null ? fmtCurrency(estProfit) : '';

    if (updateInputs) {
      const sizeEl = this.q('[data-od-input="size"]');
      if (sizeEl && document.activeElement !== sizeEl) sizeEl.value = s.sizeInput;
      const entryEl = this.q('[data-od-input="entry"]');
      if (entryEl) {
        entryEl.disabled = s.type === 'market';
        if (s.type === 'market') entryEl.value = Number.isFinite(px) ? this.opts.formatPrice(view, px).replace(/,/g, '') : '';
        else if (document.activeElement !== entryEl) entryEl.value = s.entry || (Number.isFinite(entry) ? String(this.opts.roundPrice(sym, entry)) : '');
      }
      const slEl = this.q('[data-od-input="sl"]');
      if (slEl && document.activeElement !== slEl) slEl.value = s.sl;
      const tpEl = this.q('[data-od-input="tp"]');
      if (tpEl && document.activeElement !== tpEl) tpEl.value = s.tp;
      const beEl = this.q('[data-od-input="beR"]');
      if (beEl && document.activeElement !== beEl) beEl.value = s.beR;
    }

    if (notify && this.isOpen) this.opts.onPreviewChange?.();
  }

  sync(notify = true) {
    const s = this.state;
    const sym = this._symbol();
    const cs = contractSizeFor(sym);

    const syncPill = this.q('.od-sync-pill');
    if (syncPill) {
      const linked = this._findDrawing(this.linkedDrawingId);
      if (!linked) {
        this.linkedDrawingId = null;
        syncPill.hidden = true;
      } else {
        syncPill.hidden = false;
        const posName = linked.type === 'long' ? 'Long Position' : 'Short Position';
        const modeTxt = s.type === 'limit' ? t('paper.type.limit') : s.type === 'stop' ? t('paper.type.stop') : t('paper.type.market');
        syncPill.querySelector('.od-sync-txt').textContent = `${posName} · ${modeTxt}`;
      }
    }

    this.el.querySelectorAll('[data-od-side]').forEach((b) => b.classList.toggle('on', b.dataset.odSide === s.side));
    this.el.querySelectorAll('[data-od-basis]').forEach((b) => b.classList.toggle('on', b.dataset.odBasis === s.balanceBasis));
    this.el.querySelectorAll('[data-od-risk]').forEach((b) => b.classList.toggle('on', Number(b.dataset.odRisk) === s.riskPct));
    this.el.querySelectorAll('[data-od-type]').forEach((b) => b.classList.toggle('on', b.dataset.odType === s.type));

    const customRiskWrap = this.q('.od-custom-risk');
    if (customRiskWrap) {
      customRiskWrap.hidden = !s.editingRisk;
      const crInput = customRiskWrap.querySelector('input');
      if (crInput && document.activeElement !== crInput) crInput.value = s.riskPct;
    }

    this.q('.od-unit-lbl').textContent = s.unitMode === 'lots' ? t('trade.order.lots') : t('trade.order.units');
    this.q('.od-contract-hint').textContent = cs > 1 ? `1L = ${cs.toLocaleString(locale)}` : '';
    const unitMenu = this.q('.od-unit-menu');
    unitMenu.hidden = !this.unitMenuOpen;
    unitMenu.querySelectorAll('[data-od-unit]').forEach((b) => b.classList.toggle('on', b.dataset.odUnit === s.unitMode));

    for (const [chk, card] of [['useSl', 'sl'], ['useTp', 'tp'], ['useBe', 'be']]) {
      const box = this.q(`[data-od-chk="${chk}"]`);
      if (box) box.checked = Boolean(s[chk]);
      const body = this.q(`[data-od-card="${card}"] .od-exit-body`);
      if (body) body.hidden = !s[chk];
      this.q(`[data-od-card="${card}"]`)?.classList.toggle('on', Boolean(s[chk]));
    }
    this.q('[data-od-chk="openJournal"]').checked = Boolean(s.openJournal);

    const chipsEl = this.q('.od-tag-chips');
    chipsEl.innerHTML = s.tags.map((tag) => `<span class="od-tag-chip">${esc(tag)}<button type="button" data-od-rm-tag="${esc(tag)}" aria-label="Remove tag">×</button></span>`).join('');
    this._renderTagDropdown();
    this._syncDerived(true, notify);
  }

  _submit() {
    const view = this.opts.getView();
    if (!view) return;
    const s = this.state;
    const units = this._actualUnits();
    if (!(units > 0)) { this.opts.toast(t('paper.err.qty')); return; }
    const order = {
      side: s.side,
      type: s.type,
      qty: roundN(units, 8),
      price: s.type === 'market' ? null : Number(s.entry),
      sl: s.useSl && Number(s.sl) > 0 ? Number(s.sl) : null,
      tp: s.useTp && Number(s.tp) > 0 ? Number(s.tp) : null,
      beR: s.useBe && Number(s.beR) > 0 ? Number(s.beR) : null,
      tags: [...s.tags],
    };
    const res = this.opts.onPlace?.(view, order);
    if (!res?.ok) return;
    const entryUsed = res.fills?.[0]?.price ?? order.price ?? this._marketPrice();
    const shouldOpenJournal = s.openJournal;
    this.close();
    if (shouldOpenJournal) {
      this._openJournalModal({
        symbol: view.state.symbol,
        side: s.side,
        qty: order.qty,
        entry: entryUsed,
        sl: order.sl,
        tp: order.tp,
        tags: [...s.tags],
      });
    }
  }

  _openJournalModal(info) {
    document.querySelector('.od-journal-backdrop')?.remove();
    const back = document.createElement('div');
    back.className = 'od-journal-backdrop';
    const symShort = String(info.symbol || '').replace(/^[^:]+:/, '');
    const view = this.opts.getView();
    const pxTxt = Number.isFinite(info.entry) && view ? this.opts.formatPrice(view, info.entry) : (info.entry ?? '—');
    back.innerHTML = `
      <form class="od-journal-modal" novalidate>
        <div class="od-jm-head">
          <div>
            <b>${esc(t('trade.journal.title'))}</b>
            <small class="${info.side === 'buy' ? 'up' : 'down'}">${esc(info.side.toUpperCase())} ${esc(symShort)} @ ${esc(String(pxTxt))}</small>
          </div>
          <button type="button" class="od-jm-close" aria-label="${esc(t('common.close'))}">×</button>
        </div>
        ${info.tags.length ? `<div class="od-jm-tags">${info.tags.map((g) => `<span>${esc(g)}</span>`).join('')}</div>` : ''}
        <label class="od-jm-field">
          <span>${esc(t('trade.journal.noteLabel'))}</span>
          <textarea name="note" rows="4" placeholder="${esc(t('trade.journal.notePh'))}" autofocus></textarea>
        </label>
        <div class="od-jm-actions">
          <button type="button" class="od-jm-skip">${esc(t('common.close'))}</button>
          <button type="submit" class="od-jm-save">${esc(t('trade.journal.save'))}</button>
        </div>
      </form>`;
    const dismiss = () => back.remove();
    back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('.od-jm-close, .od-jm-skip')) dismiss(); });
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') dismiss(); e.stopPropagation(); });
    back.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const note = back.querySelector('textarea').value.trim();
      const list = store.get('journal', []);
      const prefix = `${info.side.toUpperCase()} ${symShort} @ ${pxTxt}${info.tags.length ? ` [${info.tags.join(', ')}]` : ''}`;
      const body = note ? `${prefix}\n${note}` : prefix;
      const items = Array.isArray(list) ? list : [];
      items.unshift({ id: `j-${Date.now()}`, pair: `${symShort} (${info.side.toUpperCase()})`, tags: info.tags, note: body, at: Date.now() });
      store.set('journal', items);
      this.opts.toast(t('trade.journal.saved'));
      dismiss();
    });
    document.body.append(back);
    back.querySelector('textarea')?.focus();
  }
}
