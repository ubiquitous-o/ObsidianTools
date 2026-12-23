/* TODO Board — Base 用の自作看板ビュー（ビルド不要の素の JavaScript）
 *
 * .base ファイルのビューに `type: todo-board` を指定すると使える。
 * フィルタ・並び順・グループ（列にするプロパティ）・表示プロパティは Obsidian の Base の機能をそのまま使う。
 */
'use strict';

const obsidian = require('obsidian');
const { Plugin, BasesView, Notice, Menu, setIcon, normalizePath } = obsidian;

const VIEW_TYPE = 'todo-board';
const NONE_KEY = '\u0000none';

const DEFAULTS = {
  columns: '未着手,待ち,進行中,完了', // Status で列分けしたときの初期の並び
  bottomColumns: 'ゴミ箱', // 初期状態で下に横長に置く列
  columnWidth: 280,
  titleLines: 2,
  fontSize: 13,
  density: 'normal',
  showLabels: false,
  showEmptyProps: false,
  orderMode: 'manual',
  openMode: 'peek',
  peekWidth: 560,
  maxCards: 60,
  archiveFolder: 'Folders/TODO/archive',
  archiveStatus: 'ゴミ箱',
  hideArchived: true,
};

const STATUS_COLORS = {
  '未着手': 'gray',
  '待ち': 'yellow',
  '進行中': 'blue',
  '完了': 'green',
  'ゴミ箱': 'faint',
  '最優先': 'red',
  '高': 'orange',
  '中': 'yellow',
  '低': 'gray',
};
const HASH_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];

function colorFor(text) {
  if (Object.prototype.hasOwnProperty.call(STATUS_COLORS, text)) return STATUS_COLORS[text];
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return HASH_COLORS[h % HASH_COLORS.length];
}

function isHtmlValue(v) {
  return !!(v && v.constructor && v.constructor.type === 'HTML');
}

/** Bases の Value を文字列の配列にする（空なら []） */
function valueToStrings(v) {
  if (v == null) return [];
  try {
    if (Array.isArray(v.data)) {
      const out = [];
      for (const x of v.data) out.push(...valueToStrings(x));
      return out;
    }
    let s = String(v.toString());
    if (typeof v.isTruthy === 'function' && !v.isTruthy()) {
      if (s === 'null' || s === 'false' || s === 'undefined') return [];
    }
    s = s.trim();
    return s ? [s] : [];
  } catch (e) {
    return [];
  }
}

/** いろいろな形の値から 'YYYY-MM-DD' を取り出す（取れなければ ''） */
function extractYmd(v) {
  if (v == null) return '';
  if (v instanceof Date && !isNaN(v)) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  const m = String(v).match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!m) return '';
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function looksLikeDate(s) {
  return /^\d{4}-\d{2}-\d{2}/.test(s);
}
function formatDate(s) {
  const d = s.slice(0, 10).replace(/-/g, '/');
  const t = s.slice(11, 16);
  return t && t !== '00:00' ? d + ' ' + t : d;
}

function parsePropId(id) {
  const i = id.indexOf('.');
  if (i === -1) return { type: 'note', name: id };
  const head = id.slice(0, i);
  if (head !== 'note' && head !== 'formula' && head !== 'file') return { type: 'note', name: id };
  return { type: head, name: id.slice(i + 1) };
}

/** Vault の中のフォルダとして安全なパスなら、正規化したパスを返す。だめなら '' を返す。
 *  必ず「正規化してから検査」する（検査した文字列と実際に使う文字列を同じにするため）。 */
function safeVaultFolder(p) {
  const raw = String(p == null ? '' : p);
  // 制御文字は通さない
  if (/[\u0000-\u001f\u007f]/.test(raw)) return '';
  const s = normalizePath(raw.trim());
  if (!s || s === '/') return '';
  // 絶対パス・ドライブ・UNC は通さない
  if (s.startsWith('/') || s.startsWith('\\') || /^[a-zA-Z]:/.test(s) || s.includes('\\')) return '';
  for (const seg of s.split('/')) {
    // 空、点と空白だけ（"..", ".", " .. ", "..." など）、前後に空白のある区切りは通さない
    if (!seg || seg !== seg.trim() || /^[.\s]+$/.test(seg)) return '';
    // ファイル名に使えない文字は通さない
    if (/[:*?"<>|]/.test(seg)) return '';
  }
  return s;
}

function splitList(s) {
  return String(s || '')
    .split(/[,、]/)
    .map((x) => x.trim())
    .filter((x) => x && x !== '-');
}

class TodoBoardView extends BasesView {
  constructor(controller, parentEl) {
    super(controller);
    this.type = VIEW_TYPE;
    this.selected = new Set(); // file paths
    this.cardEls = new Map(); // path -> element
    this.columns = new Map(); // key -> {key,label,entries}
    this.layout = null; // {prop, stacks:[[key]], dock:[key]}
    this.expanded = new Set();
    this.lastClicked = null;
    this.splitLeaf = null;
    this.peek = null; // 自作サイドピーク
    this.hoverPopover = null; // ページプレビュー（Cmd+ホバー）用
    this.dragging = false; // カードをドラッグ中
    this.colDrag = null; // 列をドラッグ中（その列のキー）
    this.cardOrder = null; // 手動の並び順（ファイルパスの配列）
    this.dropBefore = undefined; // カードの落とし先（このパスのカードの前。null は末尾）
    this.insertEl = null; // 落とし先を示す線
    this.rootEl = parentEl.createDiv({ cls: 'tdb-root', attr: { tabindex: '0' } });
    this.toolbarEl = this.rootEl.createDiv({ cls: 'tdb-toolbar' });
    this.boardEl = this.rootEl.createDiv({ cls: 'tdb-board' });
    this.dockEl = this.rootEl.createDiv({ cls: 'tdb-dock' });
    this.bindRootEvents();
  }

  // ------------------------------------------------------------ options
  opt(key) {
    let v;
    try {
      v = this.config.get(key);
    } catch (e) {
      v = undefined;
    }
    return v === undefined || v === null || v === '' ? DEFAULTS[key] : v;
  }

  setOpt(key, value) {
    try {
      this.config.set(key, value);
    } catch (e) {
      console.error('[todo-board] config.set failed', key, e);
    }
  }

  /** アーカイブ先フォルダ。設定値が Vault の外を指しうる形なら '' を返す */
  archiveFolder() {
    return safeVaultFolder(this.opt('archiveFolder'));
  }

  groupPropId() {
    const g = this.config && this.config.groupBy;
    return (g && g.property) || 'note.Status';
  }

  // ------------------------------------------------------------ layout
  loadLayout(prop, presentKeys) {
    let lay = null;
    try {
      const raw = this.config.get('layout');
      if (raw) lay = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      lay = null;
    }
    if (!lay || lay.prop !== prop || !Array.isArray(lay.stacks)) {
      const isStatus = parsePropId(prop).name === 'Status';
      lay = {
        prop,
        stacks: isStatus ? splitList(DEFAULTS.columns).map((k) => [k]) : [],
        dock: isStatus ? splitList(DEFAULTS.bottomColumns) : [],
        widths: {},
      };
    }
    lay.widths = lay.widths && typeof lay.widths === 'object' && !Array.isArray(lay.widths) ? lay.widths : {};
    lay.stacks = lay.stacks.map((s) => (Array.isArray(s) ? s.map(String) : [])).filter((s) => s.length);
    lay.dock = Array.isArray(lay.dock) ? lay.dock.map(String) : [];
    // 重複を消す
    const seen = new Set();
    lay.stacks = lay.stacks.map((s) => s.filter((k) => !seen.has(k) && seen.add(k))).filter((s) => s.length);
    lay.dock = lay.dock.filter((k) => !seen.has(k) && seen.add(k));
    // データにあるのにレイアウトにない値は、右端に新しい列として足す
    for (const k of presentKeys) {
      if (!seen.has(k)) {
        seen.add(k);
        if (k === NONE_KEY) lay.stacks.unshift([k]);
        else lay.stacks.push([k]);
      }
    }
    return lay;
  }

  saveLayout() {
    if (!this.layout) return;
    const clean = {
      prop: this.layout.prop,
      stacks: this.layout.stacks.map((s) => s.filter((k) => k !== NONE_KEY)).filter((s) => s.length),
      dock: this.layout.dock.filter((k) => k !== NONE_KEY),
      widths: {},
    };
    const keep = new Set([...clean.stacks.flat(), ...clean.dock]);
    for (const [k, w] of Object.entries(this.layout.widths || {})) {
      if (keep.has(k) && Number(w) > 0) clean.widths[k] = Math.round(Number(w));
    }
    this.setOpt('layout', JSON.stringify(clean));
  }

  removeFromLayout(key) {
    const lay = this.layout;
    lay.stacks = lay.stacks.map((s) => s.filter((k) => k !== key)).filter((s) => s.length);
    lay.dock = lay.dock.filter((k) => k !== key);
  }

  /** 列 key を place へ動かす。place = {kind:'stack', stackKey, pos:'before'|'after'}
   *  | {kind:'col', colKey, pos:'above'|'below'} | {kind:'dock', colKey?, pos:'above'|'below'} | {kind:'end'} */
  moveColumn(key, place) {
    const lay = this.layout;
    if (!lay) return;
    if ((place.kind === 'col' || place.kind === 'dock') && place.colKey === key) return;
    if (place.kind === 'stack' && place.stackKey === key) {
      const st = lay.stacks.find((s) => s.includes(key));
      if (st && st.length === 1) return; // 自分だけの列を自分の隣へ → 変化なし
    }
    // 落とし先の目印が自分自身のときは、同じ積みの隣の列を目印にする
    if (place.kind === 'stack' && place.stackKey === key) {
      const st = lay.stacks.find((s) => s.includes(key));
      place = { kind: 'stack', stackKey: st.find((k) => k !== key), pos: place.pos };
    }
    this.removeFromLayout(key);
    if (place.kind === 'dock') {
      const i = place.colKey ? lay.dock.indexOf(place.colKey) : -1;
      if (i === -1) lay.dock.push(key);
      else lay.dock.splice(place.pos === 'below' ? i + 1 : i, 0, key);
    } else if (place.kind === 'col') {
      const st = lay.stacks.find((s) => s.includes(place.colKey));
      if (!st) lay.stacks.push([key]);
      else {
        const i = st.indexOf(place.colKey);
        st.splice(place.pos === 'below' ? i + 1 : i, 0, key);
      }
    } else if (place.kind === 'stack') {
      const i = lay.stacks.findIndex((s) => s.includes(place.stackKey));
      if (i === -1) lay.stacks.push([key]);
      else lay.stacks.splice(place.pos === 'after' ? i + 1 : i, 0, [key]);
    } else {
      lay.stacks.push([key]);
    }
    this.saveLayout();
    this.render();
  }

  /** 積みの幅（px）。未設定なら 0 を返す（＝ビューの「列の幅」を使う） */
  stackWidth(stack) {
    const ws = (this.layout && this.layout.widths) || {};
    let w = 0;
    for (const k of stack) if (Number(ws[k]) > w) w = Number(ws[k]);
    return w;
  }

  addStackResizer(stackEl, stack) {
    const h = stackEl.createDiv({ cls: 'tdb-stack-resize', attr: { 'aria-label': 'ドラッグで幅を変える（ダブルクリックで元に戻す）' } });
    h.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const startX = ev.clientX;
      const startW = stackEl.getBoundingClientRect().width;
      let w = startW;
      let moved = false;
      stackEl.addClass('is-resizing');
      const onMove = (e) => {
        moved = true;
        w = Math.max(160, Math.min(900, startW + (e.clientX - startX)));
        stackEl.style.flexBasis = w + 'px';
        stackEl.style.width = w + 'px';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        stackEl.removeClass('is-resizing');
        if (!moved) return;
        for (const k of stack) this.layout.widths[k] = Math.round(w);
        this.saveLayout();
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });
    h.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      for (const k of stack) delete this.layout.widths[k];
      this.saveLayout();
      this.render();
    });
  }

  resetLayout() {
    this.setOpt('layout', '');
    this.layout = null;
    this.onDataUpdated();
  }

  // ------------------------------------------------------------ manual order
  isManual() {
    return String(this.opt('orderMode')) === 'manual';
  }

  loadOrder() {
    if (this.cardOrder) return this.cardOrder;
    let arr = [];
    try {
      const raw = this.config.get('cardOrder');
      if (raw) arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      arr = [];
    }
    const archDir = this.archiveFolder();
    const arch = archDir ? archDir + '/' : null;
    this.cardOrder = (Array.isArray(arr) ? arr.map(String) : []).filter((p) => !(arch && p.startsWith(arch)));
    return this.cardOrder;
  }

  saveOrder() {
    if (!this.cardOrder) return;
    this.setOpt('cardOrder', JSON.stringify(this.cardOrder));
  }

  /** 列の中のカードを、手動の並び順に並べ直す（順番を持たないカードは Base の並び順のまま後ろへ） */
  applyOrder() {
    if (!this.isManual()) return;
    const idx = new Map();
    this.loadOrder().forEach((p, i) => idx.set(p, i));
    for (const col of this.columns.values()) {
      col.entries = col.entries
        .map((e, i) => ({ e, i, k: idx.has(e.file.path) ? idx.get(e.file.path) : Infinity }))
        .sort((a, b) => a.k - b.k || a.i - b.i)
        .map((x) => x.e);
    }
  }

  /** paths を列 colKey の beforePath の前に置く（undefined = 先頭、null = 末尾） */
  placeInOrder(colKey, paths, beforePath) {
    const moved = new Set(paths);
    const seq = [];
    const known = new Set();
    for (const col of this.orderedColumns()) {
      const list = col.entries.map((e) => e.file.path).filter((p) => !moved.has(p));
      if (col.key === colKey) {
        let i = beforePath === undefined ? 0 : beforePath === null ? list.length : list.indexOf(beforePath);
        if (i < 0) i = list.length;
        list.splice(i, 0, ...paths);
      }
      for (const p of list) {
        seq.push(p);
        known.add(p);
      }
    }
    // いま見えていないカード（絞り込み中など）の順番は捨てずに後ろへ残す
    for (const p of this.loadOrder()) if (!known.has(p)) seq.push(p);
    this.cardOrder = seq;
    this.saveOrder();
  }

  onload() {
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (!this.cardOrder) return;
        const i = this.cardOrder.indexOf(oldPath);
        if (i !== -1) {
          this.cardOrder[i] = file.path;
          this.saveOrder();
        }
      })
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (!this.cardOrder) return;
        const i = this.cardOrder.indexOf(file.path);
        if (i !== -1) {
          this.cardOrder.splice(i, 1);
          this.saveOrder();
        }
      })
    );
  }

  // ---- カードの落とし先の線
  clearInsertHint() {
    if (this.insertEl) this.insertEl.remove();
    this.dropBefore = undefined;
  }

  showInsertHint(col, body, isDock, ev) {
    const cards = Array.from(body.children).filter(
      (c) => c.classList.contains('tdb-card') && !this.selected.has(c.dataset.path)
    );
    let before = null;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      const mid = isDock ? r.left + r.width / 2 : r.top + r.height / 2;
      if ((isDock ? ev.clientX : ev.clientY) < mid) {
        before = c;
        break;
      }
    }
    if (!this.insertEl) this.insertEl = createDiv({ cls: 'tdb-insert-line' });
    const anchor = before || body.querySelector('.tdb-more');
    if (this.insertEl.parentElement !== body || this.insertEl.nextElementSibling !== anchor) {
      body.insertBefore(this.insertEl, anchor);
    }
    if (before) {
      this.dropBefore = before.dataset.path;
    } else {
      // 見えているカードの末尾。隠れているカードがあれば、その手前
      const max = Number(this.opt('maxCards')) || 60;
      const hidden = this.expanded.has(col.key) ? [] : col.entries.slice(max);
      const firstHidden = hidden.find((e) => !this.selected.has(e.file.path));
      this.dropBefore = firstHidden ? firstHidden.file.path : null;
    }
  }

  // ------------------------------------------------------------ data
  onDataUpdated() {
    const data = this.data;
    const groupProp = this.groupPropId();
    let entries = (data && data.data) || [];
    // アーカイブ先フォルダにあるものは、フィルタがなくてもボードに出さない
    if (this.opt('hideArchived') !== false) {
      const arch = this.archiveFolder();
      if (arch) entries = entries.filter((e) => !(e.file.parent && e.file.parent.path === arch));
    }
    this.entries = entries;

    const cols = new Map();
    for (const entry of entries) {
      let keys = [];
      try {
        keys = valueToStrings(entry.getValue(groupProp));
      } catch (e) {
        keys = [];
      }
      const k = keys[0] || NONE_KEY;
      if (!cols.has(k)) cols.set(k, { key: k, label: k === NONE_KEY ? '（なし）' : k, entries: [] });
      cols.get(k).entries.push(entry);
    }
    this.layout = this.loadLayout(groupProp, Array.from(cols.keys()));
    for (const k of [...this.layout.stacks.flat(), ...this.layout.dock]) {
      if (!cols.has(k)) cols.set(k, { key: k, label: k, entries: [] });
    }
    this.columns = cols;
    this.dateKinds = null;
    this.applyOrder();

    const alive = new Set(entries.map((e) => e.file.path));
    for (const p of Array.from(this.selected)) if (!alive.has(p)) this.selected.delete(p);

    this.render();
  }

  orderedColumns() {
    if (!this.layout) return [];
    return [...this.layout.stacks.flat(), ...this.layout.dock].map((k) => this.columns.get(k)).filter(Boolean);
  }

  // ------------------------------------------------------------ render
  render() {
    const root = this.rootEl;
    root.style.setProperty('--tdb-col-width', Number(this.opt('columnWidth')) + 'px');
    root.style.setProperty('--tdb-title-lines', String(Number(this.opt('titleLines'))));
    root.style.setProperty('--tdb-font-size', Number(this.opt('fontSize')) + 'px');
    root.style.setProperty('--tdb-peek-width', Number(this.opt('peekWidth')) + 'px');
    root.dataset.density = String(this.opt('density'));

    const scrollX = this.boardEl.scrollLeft;
    const scrolls = new Map();
    root.querySelectorAll('.tdb-column').forEach((c) => {
      const body = c.querySelector('.tdb-column-body');
      if (body) scrolls.set(c.dataset.key, [body.scrollTop, body.scrollLeft]);
    });

    this.boardEl.empty();
    this.dockEl.empty();
    this.cardEls.clear();
    if (!this.layout) return;

    const gp = parsePropId(this.groupPropId());
    let order = [];
    try {
      order = this.config.getOrder() || [];
    } catch (e) {
      order = [];
    }
    const props = order.filter((p) => {
      if (p === 'file.name') return false;
      const q = parsePropId(p);
      return !(q.type === gp.type && q.name === gp.name);
    });

    for (const stack of this.layout.stacks) {
      const stackEl = this.boardEl.createDiv({ cls: 'tdb-stack' });
      const sw = this.stackWidth(stack);
      if (sw) {
        stackEl.style.flexBasis = sw + 'px';
        stackEl.style.width = sw + 'px';
      }
      for (const key of stack) {
        const col = this.columns.get(key);
        if (col) this.renderColumn(col, stackEl, false, props, scrolls);
      }
      this.addStackResizer(stackEl, stack);
    }
    // 右端の空き地（ここに列を落とすと新しい列になる）
    this.boardEl.createDiv({ cls: 'tdb-board-end' });

    for (const key of this.layout.dock) {
      const col = this.columns.get(key);
      if (col) this.renderColumn(col, this.dockEl, true, props, scrolls);
    }
    this.dockEl.createDiv({ cls: 'tdb-dock-hint', text: 'ここに列を落とすと、下に横長で置く' });
    this.dockEl.toggleClass('is-empty', this.layout.dock.length === 0);

    this.boardEl.scrollLeft = scrollX;
    if (this.revealPath && this.cardEls.has(this.revealPath)) {
      const el = this.cardEls.get(this.revealPath);
      this.revealPath = null;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    this.refreshSelection();
  }

  renderColumn(col, parentEl, isDock, props, scrolls) {
    const max = Number(this.opt('maxCards')) || 60;
    const colEl = parentEl.createDiv({ cls: isDock ? 'tdb-column tdb-dock-column' : 'tdb-column' });
    colEl.dataset.key = col.key;
    colEl.dataset.color = col.key === NONE_KEY ? 'gray' : colorFor(col.label);

    const head = colEl.createDiv({ cls: 'tdb-column-header', attr: { draggable: 'true' } });
    const grip = head.createSpan({ cls: 'tdb-column-grip' });
    setIcon(grip, 'lucide-grip-vertical');
    head.createSpan({ cls: 'tdb-column-title', text: col.label });
    head.createSpan({ cls: 'tdb-column-count', text: String(col.entries.length) });
    const actions = head.createDiv({ cls: 'tdb-column-actions' });
    const selBtn = actions.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': 'この列を全部選択' } });
    setIcon(selBtn, 'lucide-check-check');
    selBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const all = col.entries.length > 0 && col.entries.every((e) => this.selected.has(e.file.path));
      for (const e of col.entries) {
        if (all) this.selected.delete(e.file.path);
        else this.selected.add(e.file.path);
      }
      this.refreshSelection();
    });
    const addBtn = actions.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': '新規' } });
    setIcon(addBtn, 'lucide-plus');
    addBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.createInColumn(col);
    });

    // 列そのもののドラッグ
    head.addEventListener('dragstart', (ev) => {
      if (ev.target.closest && ev.target.closest('button')) {
        ev.preventDefault();
        return;
      }
      this.colDrag = col.key;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', col.label);
      ev.dataTransfer.setDragImage(head, 12, 12);
      window.setTimeout(() => {
        this.rootEl.addClass('is-col-dragging');
        colEl.addClass('is-col-source');
      }, 0);
    });
    head.addEventListener('dragend', () => this.endColDrag());
    head.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      const menu = new Menu();
      if (!col.entries.length && col.key !== NONE_KEY) {
        menu.addItem((i) =>
          i.setTitle('この空の列を取り除く').setIcon('lucide-x').onClick(() => {
            this.removeFromLayout(col.key);
            this.saveLayout();
            this.onDataUpdated();
          })
        );
      }
      menu.addItem((i) => i.setTitle('列の配置を初期状態に戻す').setIcon('lucide-rotate-ccw').onClick(() => this.resetLayout()));
      menu.showAtMouseEvent(ev);
    });

    const body = colEl.createDiv({ cls: 'tdb-column-body' });
    const showAll = this.expanded.has(col.key);
    const list = showAll ? col.entries : col.entries.slice(0, max);
    for (const entry of list) body.appendChild(this.renderCard(entry, props, col));
    if (!showAll && col.entries.length > max) {
      const more = body.createEl('button', { cls: 'tdb-more', text: `残り ${col.entries.length - max} 件を表示` });
      more.addEventListener('click', () => {
        this.expanded.add(col.key);
        this.render();
      });
    }

    if (!isDock) {
      const addRow = colEl.createEl('button', { cls: 'tdb-add-row' });
      const addIc = addRow.createSpan({ cls: 'tdb-btn-icon' });
      setIcon(addIc, 'lucide-plus');
      addRow.createSpan({ text: '新規' });
      addRow.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.createInColumn(col);
      });
    }

    // ドロップ先（カード／列）
    colEl.addEventListener('dragover', (ev) => {
      if (this.dragging) {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        colEl.addClass('is-drop-target');
        if (this.isManual()) this.showInsertHint(col, body, isDock, ev);
      } else if (this.colDrag) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.dataTransfer.dropEffect = 'move';
        this.showColDropHint(colEl, isDock, ev);
      }
    });
    colEl.addEventListener('dragleave', (ev) => {
      if (!colEl.contains(ev.relatedTarget)) {
        colEl.removeClass('is-drop-target');
        if (this.insertEl && this.insertEl.parentElement === body) this.clearInsertHint();
      }
    });
    colEl.addEventListener('drop', (ev) => {
      if (this.dragging) {
        ev.preventDefault();
        colEl.removeClass('is-drop-target');
        this.dragging = false;
        const before = this.isManual() ? this.dropBefore : undefined;
        const hadHint = this.isManual() && this.insertEl && this.insertEl.parentElement === body;
        this.clearInsertHint();
        this.moveSelectedTo(col, hadHint ? before : undefined);
      } else if (this.colDrag) {
        ev.preventDefault();
        ev.stopPropagation();
        const place = this.colPlaceFor(colEl, isDock, ev);
        const key = this.colDrag;
        this.endColDrag();
        this.moveColumn(key, place);
      }
    });

    if (scrolls.has(col.key)) {
      body.scrollTop = scrolls.get(col.key)[0];
      body.scrollLeft = scrolls.get(col.key)[1];
    }
    return colEl;
  }

  // ---- 列ドラッグの落とし先
  colPlaceFor(colEl, isDock, ev) {
    const r = colEl.getBoundingClientRect();
    const key = colEl.dataset.key;
    if (isDock) return { kind: 'dock', colKey: key, pos: ev.clientY < r.top + r.height / 2 ? 'above' : 'below' };
    const edge = Math.min(60, r.width * 0.25);
    if (ev.clientX < r.left + edge) return { kind: 'stack', stackKey: key, pos: 'before' };
    if (ev.clientX > r.right - edge) return { kind: 'stack', stackKey: key, pos: 'after' };
    return { kind: 'col', colKey: key, pos: ev.clientY < r.top + r.height / 2 ? 'above' : 'below' };
  }

  clearColDropHint() {
    this.rootEl.querySelectorAll('[data-drop]').forEach((e) => e.removeAttribute('data-drop'));
  }

  showColDropHint(colEl, isDock, ev) {
    const place = this.colPlaceFor(colEl, isDock, ev);
    this.clearColDropHint();
    if (place.kind === 'stack') {
      const stackEl = colEl.closest('.tdb-stack');
      if (stackEl) stackEl.setAttribute('data-drop', place.pos);
    } else {
      colEl.setAttribute('data-drop', place.pos);
    }
  }

  endColDrag() {
    this.colDrag = null;
    this.rootEl.removeClass('is-col-dragging');
    this.clearColDropHint();
    this.rootEl.querySelectorAll('.is-col-source').forEach((e) => e.removeClass('is-col-source'));
  }

  // ------------------------------------------------------------ cards
  renderCard(entry, props, col) {
    const path = entry.file.path;
    const card = createDiv({ cls: 'tdb-card', attr: { draggable: 'true' } });
    card.dataset.path = path;
    card.dataset.color = col.key === NONE_KEY ? 'gray' : colorFor(col.label);
    this.cardEls.set(path, card);
    if (this.peek && this.peek.file && this.peek.file.path === path) card.addClass('is-peeked');

    const check = card.createDiv({ cls: 'tdb-card-check', attr: { 'aria-label': '選択' } });
    setIcon(check, 'lucide-check');
    check.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggle(path);
      this.lastClicked = path;
    });

    card.createDiv({ cls: 'tdb-card-title', text: entry.file.basename });

    const showLabels = !!this.opt('showLabels');
    const showEmpty = !!this.opt('showEmptyProps');
    const propsEl = card.createDiv({ cls: 'tdb-card-props' });
    for (const pid of props) {
      let v = null;
      try {
        v = entry.getValue(pid);
      } catch (e) {
        v = null;
      }
      if (isHtmlValue(v)) continue; // 旧看板用の色付きラベル数式は使わない
      const strs = valueToStrings(v);
      if (!strs.length && this.dateKind(pid)) {
        // 日付が空のカード：カードに乗せたときだけ出る「期日を入れる」ボタン
        if (!card.querySelector('.tdb-date-add')) {
          const add = card.createDiv({ cls: 'tdb-date-add', attr: { 'aria-label': this.propLabel(pid) + ' を入れる' } });
          setIcon(add, 'lucide-calendar-plus');
          this.bindDateEdit(add, entry.file, pid, '');
        }
        if (!showEmpty) continue;
      }
      if (!strs.length && !showEmpty) continue;
      const row = propsEl.createDiv({ cls: 'tdb-card-prop' });
      if (showLabels) {
        let label = pid;
        try {
          label = this.config.getDisplayName(pid) || pid;
        } catch (e) {
          /* keep id */
        }
        row.createSpan({ cls: 'tdb-card-label', text: label });
      }
      if (!strs.length) {
        row.createSpan({ cls: 'tdb-card-empty', text: '—' });
        continue;
      }
      for (const s of strs) {
        if (looksLikeDate(s)) {
          const d = row.createSpan({ cls: 'tdb-date' });
          const ic = d.createSpan({ cls: 'tdb-date-icon' });
          setIcon(ic, 'lucide-calendar');
          d.createSpan({ text: formatDate(s) });
          const day = s.slice(0, 10);
          const today = window.moment ? window.moment().format('YYYY-MM-DD') : '';
          if (today && day < today) d.addClass('is-past');
          else if (today && day === today) d.addClass('is-today');
          this.bindDateEdit(d, entry.file, pid, s);
        } else if (/^https?:\/\//.test(s)) {
          const a = row.createEl('a', { cls: 'tdb-link', text: s.replace(/^https?:\/\//, ''), href: s });
          a.addEventListener('click', (ev) => ev.stopPropagation());
        } else if (s.length <= 24) {
          const pill = row.createSpan({ cls: 'tdb-pill', text: s });
          pill.dataset.color = colorFor(s);
        } else {
          row.createSpan({ cls: 'tdb-text', text: s });
        }
      }
    }
    if (!propsEl.childElementCount) propsEl.remove();

    // Cmd+ホバーでプレビュー（Hover Editor があれば編集できる浮き窓になる）
    card.addEventListener('mouseover', (ev) => {
      if (this.dragging || this.colDrag) return;
      this.app.workspace.trigger('hover-link', {
        event: ev,
        source: 'bases',
        hoverParent: this,
        targetEl: card,
        linktext: path,
        sourcePath: '',
      });
    });

    card.addEventListener('click', (ev) => {
      if (ev.defaultPrevented) return;
      if (ev.shiftKey) {
        this.selectRange(path);
      } else if (ev.metaKey || ev.ctrlKey) {
        this.toggle(path);
        this.lastClicked = path;
      } else if (this.selected.size > 0) {
        this.toggle(path); // 選択中はふつうのクリックも選択の切り替え
        this.lastClicked = path;
      } else {
        this.openFile(entry.file, ev);
      }
    });
    card.addEventListener('auxclick', (ev) => {
      if (ev.button === 1) this.openFile(entry.file, ev, 'tab');
    });
    card.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (!this.selected.has(path)) {
        this.selected.clear();
        this.selected.add(path);
        this.refreshSelection();
      }
      this.showMenu(ev, entry);
    });

    card.addEventListener('dragstart', (ev) => {
      ev.stopPropagation();
      if (!this.selected.has(path)) {
        this.selected.clear();
        this.selected.add(path);
        this.refreshSelection();
      }
      this.dragging = true;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', `${this.selected.size} 件`);
      window.setTimeout(() => {
        if (this.dragging) this.rootEl.addClass('is-dragging');
      }, 0);
      if (this.selected.size > 1) {
        const ghost = document.body.createDiv({ cls: 'tdb-drag-ghost', text: `${this.selected.size} 件を移動` });
        ev.dataTransfer.setDragImage(ghost, 10, 10);
        window.setTimeout(() => ghost.remove(), 0);
      }
    });
    card.addEventListener('dragend', () => {
      this.dragging = false;
      this.rootEl.removeClass('is-dragging');
      this.clearInsertHint();
      this.rootEl.querySelectorAll('.is-drop-target').forEach((e) => e.removeClass('is-drop-target'));
    });
    return card;
  }

  // ------------------------------------------------------------ date editing on cards
  propLabel(pid) {
    try {
      return this.config.getDisplayName(pid) || parsePropId(pid).name;
    } catch (e) {
      return parsePropId(pid).name;
    }
  }

  /** そのプロパティが日付なら 'date' か 'datetime'、違えば null */
  dateKind(pid) {
    const { type, name } = parsePropId(pid);
    if (type !== 'note') return null;
    if (!this.dateKinds) this.dateKinds = new Map();
    if (this.dateKinds.has(pid)) return this.dateKinds.get(pid);
    let kind = null;
    try {
      const w = this.app.metadataTypeManager.getAssignedWidget(name);
      if (w === 'date' || w === 'datetime') kind = w;
    } catch (e) {
      /* 種類を読めなくても、下の「値を見て判断」で拾う */
    }
    if (!kind) {
      // 種類が未登録でも、どれかのカードに日付の形の値が入っていれば日付とみなす
      for (const e of this.entries || []) {
        let strs = [];
        try {
          strs = valueToStrings(e.getValue(pid));
        } catch (err) {
          strs = [];
        }
        if (strs.length && looksLikeDate(strs[0])) {
          kind = strs[0].length > 10 && !/T00:00(:00)?$/.test(strs[0]) ? 'datetime' : 'date';
          break;
        }
      }
    }
    this.dateKinds.set(pid, kind);
    return kind;
  }

  /** el をクリックしたら小さいカレンダーを出して、選んだ日付をプロパティに書く */
  bindDateEdit(el, file, pid, current) {
    const { type, name } = parsePropId(pid);
    if (type !== 'note') return;
    el.addClass('is-editable');
    el.addEventListener('mousedown', (ev) => ev.stopPropagation());
    el.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (this.selected.size) return; // 選択中はカードの選択操作を優先
      this.openDatePicker(el, file, name, current);
    });
  }

  /** 自作の小さいカレンダーを anchor のそばに出して、選んだ日付をプロパティ name に書く */
  openDatePicker(anchor, file, name, current) {
    const curStr = current == null ? '' : String(current);
    const selected = extractYmd(current);
    // 時刻付きの値（2027-01-05T10:00:00）だったときは、時刻の部分を残す
    const timeMatch = curStr.match(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(?::\d{2})?)/);
    const timePart = timeMatch ? timeMatch[1] : '';
    this.openCalendar(anchor, selected, async (ymd) => {
      const value = ymd ? ymd + timePart : null;
      try {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          // 大文字小文字だけが違うキーが既にあれば、そのキーに書く（DeadLine と deadline を二重に作らない）
          const lower = name.toLowerCase();
          const existing = Object.keys(fm).find((k) => k.toLowerCase() === lower);
          fm[existing || name] = value;
        });
        // 種類が未登録のプロパティなら、日付として登録する（次からノート側でも日付として扱われる）
        try {
          const mtm = this.app.metadataTypeManager;
          if (value && mtm && !mtm.getAssignedWidget(name)) await mtm.setType(name, 'date');
        } catch (e) {
          /* 登録できなくても、値は書けている */
        }
      } catch (e) {
        console.error('[todo-board] date write failed', file.path, e);
        new Notice('日付を書き込めなかった。');
      }
    });
  }

  closeCalendar() {
    if (this.calClose) this.calClose();
  }

  /** selected: 'YYYY-MM-DD' か ''。onPick(ymd | null) を1回だけ呼ぶ */
  openCalendar(anchor, selected, onPick) {
    this.closeCalendar();
    const pad = (n) => String(n).padStart(2, '0');
    const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = ymdOf(new Date());
    const base = selected ? new Date(Number(selected.slice(0, 4)), Number(selected.slice(5, 7)) - 1, 1) : new Date();
    let year = base.getFullYear();
    let month = base.getMonth();

    const pop = document.body.createDiv({ cls: 'tdb-cal' });
    const close = () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      pop.remove();
      if (this.calClose === close) this.calClose = null;
    };
    const pick = (v) => {
      close();
      onPick(v);
    };
    const onDown = (ev) => {
      if (!pop.contains(ev.target)) close();
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    };
    this.calClose = close;

    const draw = () => {
      pop.empty();
      const head = pop.createDiv({ cls: 'tdb-cal-head' });
      const prev = head.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': '前の月' } });
      setIcon(prev, 'lucide-chevron-left');
      head.createDiv({ cls: 'tdb-cal-title', text: `${year}年${month + 1}月` });
      const next = head.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': '次の月' } });
      setIcon(next, 'lucide-chevron-right');
      prev.addEventListener('click', () => {
        month--;
        if (month < 0) {
          month = 11;
          year--;
        }
        draw();
      });
      next.addEventListener('click', () => {
        month++;
        if (month > 11) {
          month = 0;
          year++;
        }
        draw();
      });

      const grid = pop.createDiv({ cls: 'tdb-cal-grid' });
      ['日', '月', '火', '水', '木', '金', '土'].forEach((w, i) => {
        const el = grid.createDiv({ cls: 'tdb-cal-dow', text: w });
        if (i === 0) el.addClass('is-sun');
        if (i === 6) el.addClass('is-sat');
      });
      const first = new Date(year, month, 1);
      const start = new Date(year, month, 1 - first.getDay());
      for (let i = 0; i < 42; i++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        const v = ymdOf(d);
        const cell = grid.createEl('button', { cls: 'tdb-cal-day', text: String(d.getDate()) });
        if (d.getMonth() !== month) cell.addClass('is-other');
        if (d.getDay() === 0) cell.addClass('is-sun');
        if (d.getDay() === 6) cell.addClass('is-sat');
        if (v === today) cell.addClass('is-today');
        if (v === selected) cell.addClass('is-selected');
        cell.addEventListener('click', () => pick(v));
      }

      const foot = pop.createDiv({ cls: 'tdb-cal-foot' });
      const todayBtn = foot.createEl('button', { text: '今日' });
      todayBtn.addEventListener('click', () => pick(today));
      const clearBtn = foot.createEl('button', { text: '消す' });
      clearBtn.addEventListener('click', () => pick(null));
    };
    draw();

    // anchor のすぐ下（入らなければ上）に、画面からはみ出さないように置く
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.min(Math.max(8, r.left), vw - pw - 8);
    let top = r.bottom + 6;
    if (top + ph > vh - 8) top = r.top - ph - 6;
    if (top < 8) top = Math.max(8, vh - ph - 8);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';

    window.setTimeout(() => {
      if (this.calClose !== close) return;
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', close);
    }, 0);
  }

  // ------------------------------------------------------------ selection
  toggle(path) {
    if (this.selected.has(path)) this.selected.delete(path);
    else this.selected.add(path);
    this.refreshSelection();
  }

  selectRange(path) {
    const col = this.orderedColumns().find((c) => c.entries.some((e) => e.file.path === path));
    if (!col) return;
    const paths = col.entries.map((e) => e.file.path);
    const a = paths.indexOf(this.lastClicked);
    const b = paths.indexOf(path);
    if (a === -1) this.selected.add(path);
    else for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.selected.add(paths[i]);
    this.lastClicked = path;
    this.refreshSelection();
  }

  clearSelection() {
    this.selected.clear();
    this.refreshSelection();
  }

  refreshSelection() {
    for (const [path, el] of this.cardEls) el.toggleClass('is-selected', this.selected.has(path));
    this.rootEl.toggleClass('has-selection', this.selected.size > 0);
    this.renderToolbar();
  }

  renderToolbar() {
    // 選択中のバーは出さない（移動は全部ドラッグ、アーカイブは右クリックから）
    this.toolbarEl.empty();
    this.toolbarEl.addClass('is-empty');
  }

  // ------------------------------------------------------------ root events
  bindRootEvents() {
    this.rootEl.addEventListener('keydown', (ev) => {
      if (this.peek && this.peek.panel.contains(ev.target)) return; // エディタの中のキーは触らない
      if (ev.key === 'Escape') {
        if (this.selected.size) {
          ev.preventDefault();
          this.clearSelection();
        } else if (this.peek) {
          ev.preventDefault();
          this.closePeek();
        }
      } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'a') {
        ev.preventDefault();
        for (const p of this.cardEls.keys()) this.selected.add(p);
        this.refreshSelection();
      }
    });

    // 列ドラッグ：ボードの空き地（右端）と、下の帯
    this.boardEl.addEventListener('dragover', (ev) => {
      if (!this.colDrag) return;
      ev.preventDefault();
      this.clearColDropHint();
      const end = this.boardEl.querySelector('.tdb-board-end');
      if (end) end.setAttribute('data-drop', 'here');
    });
    this.boardEl.addEventListener('drop', (ev) => {
      if (!this.colDrag) return;
      ev.preventDefault();
      const key = this.colDrag;
      this.endColDrag();
      this.moveColumn(key, { kind: 'end' });
    });
    this.dockEl.addEventListener('dragover', (ev) => {
      if (!this.colDrag) return;
      ev.preventDefault();
      this.clearColDropHint();
      this.dockEl.setAttribute('data-drop', 'here');
    });
    this.dockEl.addEventListener('drop', (ev) => {
      if (!this.colDrag) return;
      ev.preventDefault();
      const key = this.colDrag;
      this.endColDrag();
      this.moveColumn(key, { kind: 'dock' });
    });

    // 範囲選択（ラッソ）
    this.rootEl.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      const t = ev.target;
      if (!t.closest) return;
      if (t.closest('.tdb-card, button, a, .tdb-column-header, .tdb-toolbar, .tdb-peek-panel, .tdb-stack-resize')) return; // ボタン（+ 新規 など）も除く
      const startX = ev.clientX;
      const startY = ev.clientY;
      const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
      const base = additive ? new Set(this.selected) : new Set();
      let lasso = null;
      let moved = false;

      const onMove = (e) => {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 6) return;
        moved = true;
        if (!lasso) {
          lasso = document.body.createDiv({ cls: 'tdb-lasso' });
          this.rootEl.addClass('is-lassoing');
        }
        const x1 = Math.min(startX, e.clientX);
        const y1 = Math.min(startY, e.clientY);
        const x2 = Math.max(startX, e.clientX);
        const y2 = Math.max(startY, e.clientY);
        lasso.style.left = x1 + 'px';
        lasso.style.top = y1 + 'px';
        lasso.style.width = x2 - x1 + 'px';
        lasso.style.height = y2 - y1 + 'px';
        const next = new Set(base);
        for (const [path, el] of this.cardEls) {
          const r = el.getBoundingClientRect();
          if (r.width === 0) continue;
          if (r.left < x2 && r.right > x1 && r.top < y2 && r.bottom > y1) next.add(path);
        }
        this.selected = next;
        for (const [path, el] of this.cardEls) el.toggleClass('is-selected', next.has(path));
        e.preventDefault();
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        if (lasso) lasso.remove();
        this.rootEl.removeClass('is-lassoing');
        if (!moved && !additive) this.selected.clear();
        this.refreshSelection();
        if (!this.peek) this.rootEl.focus({ preventScroll: true });
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });
  }

  // ------------------------------------------------------------ actions
  /** 選択中のファイルを、画面に並んでいる順で返す */
  selectedFiles() {
    const out = [];
    const seen = new Set();
    for (const col of this.orderedColumns()) {
      for (const e of col.entries) {
        if (this.selected.has(e.file.path) && !seen.has(e.file.path)) {
          seen.add(e.file.path);
          out.push(e.file);
        }
      }
    }
    return out;
  }

  /** 選択中のカードを列 col へ。beforePath: そのカードの前に入れる（undefined = 先頭、null = 末尾） */
  async moveSelectedTo(col, beforePath) {
    const { type, name } = parsePropId(this.groupPropId());
    const files = this.selectedFiles();
    if (!files.length) return;
    // いまどの列にいるか
    const current = new Map();
    for (const c of this.orderedColumns()) for (const e of c.entries) current.set(e.file.path, c.key);
    const changing = files.filter((f) => current.get(f.path) !== col.key);
    if (changing.length && type !== 'note') {
      new Notice('この列分けは数式かファイル情報なので、ドラッグでは変更できない。');
      return;
    }
    if (this.isManual()) {
      this.placeInOrder(col.key, files.map((f) => f.path), beforePath);
      this.applyOrder();
    }
    let ok = 0;
    for (const file of changing) {
      try {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          if (col.key === NONE_KEY) delete fm[name];
          else fm[name] = col.key;
        });
        ok++;
      } catch (e) {
        console.error('[todo-board] move failed', file.path, e);
      }
    }
    if (ok !== changing.length) new Notice(`${changing.length - ok} 件は書き換えに失敗した。`);
    else if (ok > 1) new Notice(`${ok} 件を「${col.label}」に移動`);
    this.selected.clear();
    this.render();
  }

  async archiveSelected() {
    const files = this.selectedFiles();
    if (!files.length) return;
    const folder = this.archiveFolder();
    if (!folder) {
      new Notice('アーカイブ先フォルダの指定が正しくない（Vault の中のフォルダを指定する）。');
      return;
    }
    const status = String(this.opt('archiveStatus') || '');
    const { type, name } = parsePropId(this.groupPropId());
    try {
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    } catch (e) {
      new Notice('アーカイブ先フォルダを作れなかった: ' + folder);
      return;
    }
    let ok = 0;
    let skipped = 0;
    for (const file of files) {
      try {
        if (file.parent && file.parent.path === folder) {
          skipped++;
          continue;
        }
        // アーカイブ先に同じ名前があるときは、番号を付けて入れる（例: 無題 2）
        let dest = folder + '/' + file.name;
        for (let i = 2; this.app.vault.getAbstractFileByPath(dest); i++) {
          dest = `${folder}/${file.basename} ${i}.${file.extension}`;
        }
        if (this.peek && this.peek.file === file) this.closePeek();
        if (status && status !== '-' && type === 'note') {
          await this.app.fileManager.processFrontMatter(file, (fm) => {
            fm[name] = status;
          });
        }
        await this.app.fileManager.renameFile(file, dest);
        // アーカイブしたものは、手動の並び順の記録から外す（Base のファイルを太らせない）
        if (this.cardOrder) {
          const before = this.cardOrder.length;
          this.cardOrder = this.cardOrder.filter((p) => p !== dest && p !== file.path);
          if (this.cardOrder.length !== before) this.saveOrder();
        }
        ok++;
      } catch (e) {
        console.error('[todo-board] archive failed', file.path, e);
        skipped++;
      }
    }
    new Notice(`${ok} 件をアーカイブ` + (skipped ? `（${skipped} 件はスキップ）` : ''));
    this.selected.clear();
    this.refreshSelection();
  }

  /** この Base の「新規作成先フォルダ」と「テンプレート」を読む（なければ空） */
  newItemSettings() {
    try {
      const qc = this.queryController;
      const q = (qc && (qc.query || (qc.newItemMenu && qc.newItemMenu.query))) || {};
      return { folder: q.newItemFolder || '', template: q.newItemTemplate || '' };
    } catch (e) {
      return { folder: '', template: '' };
    }
  }

  async createInColumn(col) {
    const { type, name } = parsePropId(this.groupPropId());
    try {
      const vault = this.app.vault;
      let { folder, template } = this.newItemSettings();
      let content = '';
      if (template) {
        const tpl = vault.getAbstractFileByPath(normalizePath(template));
        if (tpl && tpl.extension === 'md') {
          content = await vault.read(tpl);
          if (!folder && tpl.parent) folder = tpl.parent.path;
        }
      }
      if (!folder) {
        const any = col.entries[0] || (this.data && this.data.data && this.data.data[0]);
        if (any && any.file.parent) folder = any.file.parent.path;
      }
      if (!folder) folder = this.app.fileManager.getNewFileParent('').path;
      // Vault の一番上（'/' や ''）はそのまま。それ以外は正規化して検査した値だけを使う
      const rawFolder = String(folder == null ? '' : folder).trim();
      if (rawFolder === '' || rawFolder === '/') {
        folder = '/';
      } else {
        folder = safeVaultFolder(rawFolder);
        if (!folder) throw new Error('unsafe new item folder');
      }
      const prefix = folder !== '/' ? folder + '/' : '';
      if (prefix && !vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);

      let base = '無題';
      let path = prefix + base + '.md';
      for (let i = 1; vault.getAbstractFileByPath(path); i++) path = prefix + base + ' ' + i + '.md';

      const file = await vault.create(path, content);
      if (this.isManual()) {
        this.placeInOrder(col.key, [file.path], null); // 列の一番下
      }
      this.revealPath = file.path;
      if (type === 'note' && col.key !== NONE_KEY) {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          fm[name] = col.key;
        });
      }
      if (String(this.opt('openMode')) === 'peek') {
        try {
          await this.openPeek(file, { focusTitle: true });
          return;
        } catch (e) {
          console.error('[todo-board] peek failed for new note', e);
          if (this.peek) this.closePeek();
        }
      }
      await this.openFile(file, null, String(this.opt('openMode')) === 'peek' ? 'split' : undefined);
    } catch (e) {
      console.error('[todo-board] create failed, using the default dialog', e);
      try {
        await this.createFileForView('', (fm) => {
          if (type === 'note' && col.key !== NONE_KEY) fm[name] = col.key;
        });
      } catch (e2) {
        console.error('[todo-board] default create failed', e2);
        new Notice('新規作成に失敗した。');
      }
    }
  }

  // ------------------------------------------------------------ side peek（自作）
  hostLeaf() {
    let host = null;
    this.app.workspace.iterateAllLeaves((l) => {
      if (!host && l.containerEl && l.containerEl.contains(this.rootEl)) host = l;
    });
    return host;
  }

  createPeek() {
    const ws = this.app.workspace;
    const WorkspaceSplit = obsidian.WorkspaceSplit;
    if (!WorkspaceSplit || typeof ws.createLeafInParent !== 'function') throw new Error('no WorkspaceSplit');

    const panel = this.rootEl.createDiv({ cls: 'tdb-peek-panel' });
    const resize = panel.createDiv({ cls: 'tdb-peek-resize' });
    const header = panel.createDiv({ cls: 'tdb-peek-header' });
    const titleEl = header.createEl('input', {
      cls: 'tdb-peek-title',
      attr: { type: 'text', spellcheck: 'false', 'aria-label': 'ページ名（Enter で変更）' },
    });
    titleEl.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.isComposing) return;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        titleEl.blur();
        try {
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
        } catch (e) {
          /* ignore */
        }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        if (this.peek && this.peek.file) titleEl.value = this.peek.file.basename;
        titleEl.blur();
      }
    });
    titleEl.addEventListener('blur', () => this.renamePeekFile(titleEl.value));
    const tabBtn = header.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': 'タブで開く' } });
    setIcon(tabBtn, 'lucide-maximize-2');
    const closeBtn = header.createEl('button', { cls: 'tdb-icon-btn', attr: { 'aria-label': '閉じる' } });
    setIcon(closeBtn, 'lucide-x');
    const body = panel.createDiv({ cls: 'tdb-peek-body' });

    // 画面のレイアウトには入れない、パネル専用のエディタ枠を作る
    const split = new WorkspaceSplit(ws, 'vertical');
    split.getRoot = () => ws.rootSplit;
    split.getContainer = () => ws.rootSplit;
    body.appendChild(split.containerEl);
    const leaf = ws.createLeafInParent(split, 0);

    const peek = { panel, titleEl, body, split, leaf, file: null, onDocDown: null };

    closeBtn.addEventListener('click', () => this.closePeek());

    // パネル内のプロパティ欄：日付のプロパティをクリックしたら、同じ小さいカレンダーを出す
    panel.addEventListener(
      'mousedown',
      (ev) => {
        const t = ev.target;
        if (ev.button !== 0 || !t || !t.closest) return;
        const valueEl = t.closest('.metadata-property-value');
        const prop = valueEl && valueEl.closest('.metadata-property');
        if (!prop || !peek.file) return;
        const keyInput = prop.querySelector('.metadata-property-key-input');
        const cache = this.app.metadataCache.getFileCache(peek.file);
        const fm = (cache && cache.frontmatter) || {};
        const shown = (keyInput && keyInput.value) || prop.getAttribute('data-property-key') || '';
        if (!shown) return;
        // 画面の属性は小文字になっていることがある。ノートに実際にあるキーの綴りを使う
        const key = Object.keys(fm).find((k) => k.toLowerCase() === shown.toLowerCase()) || shown;
        const isDateInput = !!valueEl.querySelector('input[type="date"], input[type="datetime-local"]');
        if (!isDateInput && !this.dateKind('note.' + key)) return;
        if (t.closest('.metadata-property-key')) return;
        ev.preventDefault();
        ev.stopPropagation();
        const inputEl = valueEl.querySelector('input');
        let cur = fm[key] == null ? '' : fm[key];
        if (!extractYmd(cur) && inputEl && extractYmd(inputEl.value)) cur = inputEl.value;
        this.openDatePicker(valueEl, peek.file, key, cur);
      },
      true
    );
    tabBtn.addEventListener('click', async () => {
      const f = peek.file;
      this.closePeek();
      if (f) await ws.getLeaf('tab').openFile(f);
    });

    // 左端をつかんで幅を変える
    resize.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rootRect = this.rootEl.getBoundingClientRect();
      panel.addClass('is-resizing');
      let w = panel.getBoundingClientRect().width;
      const onMove = (e) => {
        w = Math.max(300, Math.min(rootRect.right - e.clientX, rootRect.width - 60));
        this.rootEl.style.setProperty('--tdb-peek-width', Math.round(w) + 'px');
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        panel.removeClass('is-resizing');
        this.setOpt('peekWidth', Math.round(w));
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });

    // パネルの外をクリックしたら閉じる（カードのクリックは中身の入れ替えなので除く）
    peek.onDocDown = (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      if (panel.contains(t)) return;
      if (t.closest('.tdb-card')) return;
      if (t.closest('.menu, .suggestion-container, .modal-container, .prompt, .popover, .tooltip, .notice-container, .tdb-cal')) return;
      this.closePeek();
    };
    document.addEventListener('mousedown', peek.onDocDown, true);

    window.requestAnimationFrame(() => panel.addClass('is-open'));
    return peek;
  }

  async renamePeekFile(raw) {
    const peek = this.peek;
    if (!peek || !peek.file) return;
    const file = peek.file;
    const name = String(raw || '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || name === file.basename) {
      peek.titleEl.value = file.basename;
      return;
    }
    const dir = file.parent && file.parent.path !== '/' ? file.parent.path + '/' : '';
    const dest = normalizePath(dir + name + '.' + file.extension);
    if (this.app.vault.getAbstractFileByPath(dest)) {
      new Notice('同じ名前のページがもうある。');
      peek.titleEl.value = file.basename;
      return;
    }
    try {
      await this.app.fileManager.renameFile(file, dest);
      peek.titleEl.value = file.basename;
    } catch (e) {
      console.error('[todo-board] rename failed', e);
      new Notice('名前を変えられなかった。');
      peek.titleEl.value = file.basename;
    }
  }

  /** パネル内のノートに表示されているインラインタイトル（なければ null） */
  peekInlineTitle(peek) {
    try {
      const root = peek.leaf.view && peek.leaf.view.containerEl;
      if (!root) return null;
      for (const el of root.querySelectorAll('.inline-title')) {
        if (el.offsetParent !== null) return el;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  async openPeek(file, opts) {
    if (!this.peek) this.peek = this.createPeek();
    const peek = this.peek;
    peek.file = file;
    peek.titleEl.value = file.basename;
    for (const [path, el] of this.cardEls) el.toggleClass('is-peeked', path === file.path);
    const wantTitle = !!(opts && opts.focusTitle);
    await peek.leaf.openFile(file, wantTitle ? { active: true, eState: { rename: 'all' } } : { active: true });
    try {
      this.app.workspace.setActiveLeaf(peek.leaf, { focus: !wantTitle });
    } catch (e) {
      /* フォーカスできなくても開けていればよい */
    }
    // ノート本体のタイトル（インラインタイトル）が出ているなら、パネル側のタイトル欄は出さない
    const inline = this.peekInlineTitle(peek);
    peek.titleEl.toggleClass('is-hidden', !!inline);
    if (wantTitle) this.focusPeekTitle(peek, 0);
  }

  /** タイトルにフォーカスして全選択する。エディタが後からフォーカスを取り返すことがあるので、少しの間くり返し確かめる */
  focusPeekTitle(peek, attempt) {
    if (this.peek !== peek || attempt > 8) return;
    const el = this.peekInlineTitle(peek);
    const target = el || peek.titleEl;
    if (document.activeElement !== target) {
      target.focus();
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        peek.titleEl.select();
      }
    }
    // タイトルを打ち始めたら、もう触らない
    if (attempt > 0 && target.dataset.tdbTouched === '1') return;
    if (attempt === 0) {
      delete target.dataset.tdbTouched;
      const touch = () => {
        target.dataset.tdbTouched = '1';
      };
      target.addEventListener('keydown', touch, { once: true });
      target.addEventListener('mousedown', touch, { once: true });
    }
    window.setTimeout(() => {
      if (target.dataset.tdbTouched === '1') return;
      this.focusPeekTitle(peek, attempt + 1);
    }, 90);
  }

  closePeek() {
    const peek = this.peek;
    if (!peek) return;
    this.closeCalendar();
    this.peek = null;
    document.removeEventListener('mousedown', peek.onDocDown, true);
    for (const el of this.cardEls.values()) el.removeClass('is-peeked');
    const ws = this.app.workspace;
    const wasActive = ws.activeLeaf === peek.leaf;
    peek.panel.removeClass('is-open');
    try {
      peek.leaf.detach();
    } catch (e) {
      console.error('[todo-board] peek detach failed', e);
    }
    if (wasActive) {
      const host = this.hostLeaf();
      try {
        if (host) ws.setActiveLeaf(host, { focus: true });
      } catch (e) {
        /* ignore */
      }
    }
    window.setTimeout(() => peek.panel.remove(), 200);
  }

  async openFile(file, ev, forced) {
    let mode = forced || String(this.opt('openMode'));
    if (!forced && ev && (ev.metaKey || ev.ctrlKey) && ev.altKey) mode = 'split';
    const ws = this.app.workspace;
    try {
      if (mode === 'peek') {
        try {
          await this.openPeek(file);
          return;
        } catch (e) {
          console.error('[todo-board] peek failed, falling back to split', e);
          if (this.peek) this.closePeek();
          new Notice('サイドピークを開けなかったので、右に分割して開く。');
          mode = 'split';
        }
      }
      if (mode === 'same') {
        await ws.getLeaf(false).openFile(file);
      } else if (mode === 'tab') {
        await ws.getLeaf('tab').openFile(file);
      } else {
        let leaf = this.splitLeaf;
        let attached = false;
        if (leaf) ws.iterateAllLeaves((l) => { if (l === leaf) attached = true; });
        if (!attached) {
          leaf = ws.getLeaf('split', 'vertical');
          this.splitLeaf = leaf;
        }
        await leaf.openFile(file, { active: true });
      }
    } catch (e) {
      console.error('[todo-board] open failed', e);
      await ws.openLinkText(file.path, '', false);
    }
  }

  showMenu(ev, entry) {
    const menu = new Menu();
    const n = this.selected.size;
    menu.addItem((i) => i.setTitle('サイドピークで開く').setIcon('lucide-panel-right-open').onClick(() => this.openFile(entry.file, null, 'peek')));
    menu.addItem((i) => i.setTitle('右に分割して開く').setIcon('lucide-panel-right').onClick(() => this.openFile(entry.file, null, 'split')));
    menu.addItem((i) => i.setTitle('新しいタブで開く').setIcon('lucide-file-plus').onClick(() => this.openFile(entry.file, null, 'tab')));
    menu.addSeparator();
    for (const col of this.orderedColumns()) {
      if (col.key === NONE_KEY) continue;
      menu.addItem((i) => i.setTitle(`${n > 1 ? n + ' 件を' : ''}「${col.label}」へ`).onClick(() => this.moveSelectedTo(col)));
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle(`${n > 1 ? n + ' 件を' : ''}アーカイブ`).setIcon('lucide-archive').onClick(() => this.archiveSelected()));
    menu.showAtMouseEvent(ev);
  }

  focus() {
    this.rootEl.focus({ preventScroll: true });
  }

  onunload() {
    this.closeCalendar();
    if (this.peek) this.closePeek();
    document.querySelectorAll('.tdb-lasso, .tdb-drag-ghost, .tdb-cal').forEach((e) => e.remove());
  }
}

function viewOptions() {
  return [
    { displayName: '列の幅', type: 'slider', key: 'columnWidth', min: 180, max: 520, step: 10, default: DEFAULTS.columnWidth },
    { displayName: 'タイトルの行数', type: 'slider', key: 'titleLines', min: 1, max: 8, step: 1, default: DEFAULTS.titleLines },
    { displayName: '文字の大きさ', type: 'slider', key: 'fontSize', min: 10, max: 18, step: 1, default: DEFAULTS.fontSize },
    {
      displayName: 'カードの余白',
      type: 'dropdown',
      key: 'density',
      options: { compact: 'せまい', normal: 'ふつう', roomy: 'ひろい' },
      default: DEFAULTS.density,
    },
    { displayName: 'プロパティ名を表示', type: 'toggle', key: 'showLabels', default: DEFAULTS.showLabels },
    { displayName: '空のプロパティも表示', type: 'toggle', key: 'showEmptyProps', default: DEFAULTS.showEmptyProps },
    {
      displayName: 'カードの並び順',
      type: 'dropdown',
      key: 'orderMode',
      options: { manual: 'ドラッグで並べ替える', sort: 'Base の並び替えに従う' },
      default: DEFAULTS.orderMode,
    },
    {
      displayName: 'クリックで開く場所',
      type: 'dropdown',
      key: 'openMode',
      options: { peek: 'サイドピーク（右から出る）', split: '右に分割', tab: '新しいタブ', same: '同じタブ' },
      default: DEFAULTS.openMode,
    },
    { displayName: 'サイドピークの幅', type: 'slider', key: 'peekWidth', min: 320, max: 1000, step: 20, default: DEFAULTS.peekWidth },
    { displayName: '1列に出す最大枚数', type: 'slider', key: 'maxCards', min: 10, max: 300, step: 10, default: DEFAULTS.maxCards },
    { displayName: 'アーカイブ先フォルダ', type: 'text', key: 'archiveFolder', default: DEFAULTS.archiveFolder },
    { displayName: 'アーカイブ済みをボードに出さない', type: 'toggle', key: 'hideArchived', default: DEFAULTS.hideArchived },
    { displayName: 'アーカイブ時の Status（- で変更しない）', type: 'text', key: 'archiveStatus', default: DEFAULTS.archiveStatus },
  ];
}

module.exports = class TodoBoardPlugin extends Plugin {
  async onload() {
    const ok = this.registerBasesView(VIEW_TYPE, {
      name: 'TODO ボード',
      icon: 'lucide-square-kanban',
      factory: (controller, containerEl) => new TodoBoardView(controller, containerEl),
      options: viewOptions,
    });
    if (!ok) console.warn('[todo-board] Bases が無効なのでビューを登録できなかった');
  }
};
