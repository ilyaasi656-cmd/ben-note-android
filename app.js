/* Ben Note — app.js */
(() => {
'use strict';

// ---------- DB (IndexedDB with localStorage fallback) ----------
const DB_NAME = 'paper-notes-db';
const DB_VERSION = 1;
let db = null;
let storageFallback = false;
const FB_KEY = 'paper-notes-fallback';
function fbLoad() { try { return JSON.parse(localStorage.getItem(FB_KEY)) || {}; } catch (e) { return {}; } }
function fbSave(d) { try { localStorage.setItem(FB_KEY, JSON.stringify(d)); } catch (e) {} }
function fbKey(store, obj) { return store === 'drawings' ? obj.pageId : (store === 'meta' ? obj.key : obj.id); }
function openDB() {
  return new Promise(res => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('notes')) d.createObjectStore('notes', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('connections')) d.createObjectStore('connections', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('drawings')) d.createObjectStore('drawings', { keyPath: 'pageId' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = e => { db = e.target.result; res(db); };
      req.onerror = () => { storageFallback = true; res(null); };
      req.onblocked = () => { storageFallback = true; res(null); };
      setTimeout(() => { if (!db) { storageFallback = true; res(null); } }, 1500);
    } catch (e) { storageFallback = true; res(null); }
  });
}
function tx(store, mode='readonly') { return db.transaction(store, mode).objectStore(store); }
function put(store, obj) {
  if (storageFallback || !db) { const d = fbLoad(); d[store] = d[store] || {}; d[store][fbKey(store, obj)] = obj; fbSave(d); return Promise.resolve(); }
  return new Promise((res,rej)=>{ const r=tx(store,'readwrite').put(obj); r.onsuccess=()=>res(); r.onerror=e=>rej(e.target.error); });
}
function del(store, key) {
  if (storageFallback || !db) { const d = fbLoad(); if (d[store]) delete d[store][key]; fbSave(d); return Promise.resolve(); }
  return new Promise((res,rej)=>{ const r=tx(store,'readwrite').delete(key); r.onsuccess=()=>res(); r.onerror=e=>rej(e.target.error); });
}
function getAll(store) {
  if (storageFallback || !db) { const d = fbLoad(); return Promise.resolve(Object.values(d[store] || {})); }
  return new Promise((res,rej)=>{ const r=tx(store).getAll(); r.onsuccess=()=>res(r.result||[]); r.onerror=e=>rej(e.target.error); });
}
function get(store, key) {
  if (storageFallback || !db) { const d = fbLoad(); return Promise.resolve((d[store]||{})[key]); }
  return new Promise((res,rej)=>{ const r=tx(store).get(key); r.onsuccess=()=>res(r.result); r.onerror=e=>rej(e.target.error); });
}

// ---------- State ----------
const state = {
  pages: [], currentPageId: null,
  notes: [], connections: [],
  drawings: {}, // pageId -> dataURL
  selectedNoteId: null, selectedConnId: null,
  tool: 'select',
  zoom: 1, panX: 0, panY: 0,
  history: [], historyIndex: -1,
  pendingConnect: null,
  theme: localStorage.getItem('theme') || 'light',
  searchQuery: '',
  drag: null,
  drawingMode: false,
  numbering: localStorage.getItem('numbering') === '1',
  eraser: false,
  brushColor: localStorage.getItem('brushColor') || (localStorage.getItem('theme') === 'dark' ? '#f1efe8' : '#2a241c'),
  brushSize: +(localStorage.getItem('brushSize') || 3),
  lineWidth: +(localStorage.getItem('lineWidth') || 2.5),
  lineDashed: localStorage.getItem('lineDashed') === '1',
  lineArrow: localStorage.getItem('lineArrow') === '1',
};

const COLORS_DEFAULT = '#fffdf7'; // auto: follows the theme
const COLORS_LIGHT = ['#fde9d9','#e8f0e6','#e6ecf5','#f5e6f0','#f0efe0','#fff3c4','#e3f2d9','#dcebfa','#fde0e8','#f3e4f7','#fdf0d5'];
const COLORS_DARK = ['#2b3a34','#2a3346','#3a2f47','#42302a','#4a2b33','#3d3a22','#243b3b','#2e2a44','#3b3324','#1f1f24','#2f3b2a'];
function themeColors() {
  return [COLORS_DEFAULT, ...(state.theme === 'dark' ? COLORS_DARK : COLORS_LIGHT)];
}
const FONTS = ['Tahoma','Noto Naskh Arabic','Segoe UI','Arial','Georgia','monospace'];

let uid = () => 'n_' + Math.random().toString(36).slice(2,10);

// ---------- DOM refs ----------
const $ = id => document.getElementById(id);
const canvas = $('canvas');
const stringsSvg = $('strings');
const stringsTop = $('stringsTop');
const notesLayer = $('notesLayer');
const canvasWrap = $('canvasWrap');
const propsBody = $('propsBody');
const trashBin = $('trashBin');
const ctxMenu = $('ctxMenu');
const emptyHint = $('emptyHint');

// ---------- Theme ----------
function applyTheme() {
  document.body.dataset.theme = state.theme;
  const icon = $('themeIcon');
  if (icon) { icon.querySelector('use').setAttribute('href', state.theme === 'dark' ? '#ic-sun' : '#ic-moon'); }
}
$('themeBtn').onclick = () => {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  localStorage.setItem('theme', state.theme);
  applyTheme();
  renderNotes(); updateProps();
};
$('undoBtn').onclick = () => undo();
$('redoBtn').onclick = () => redo();

// ---------- Toast ----------
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(()=>t.classList.remove('show'), 1800);
}

// ---------- History (undo/redo) ----------
function snapshot() {
  return JSON.stringify({ notes: state.notes, connections: state.connections, pages: state.pages, currentPageId: state.currentPageId, drawings: state.drawings });
}
function pushHistory() {
  const s = snapshot();
  if (state.history[state.historyIndex] === s) return;
  state.history = state.history.slice(0, state.historyIndex+1);
  state.history.push(s);
  if (state.history.length > 50) state.history.shift();
  state.historyIndex = state.history.length-1;
}
function undo() {
  if (state.historyIndex <= 0) return;
  state.historyIndex--;
  restore(state.history[state.historyIndex]);
}
function redo() {
  if (state.historyIndex >= state.history.length-1) return;
  state.historyIndex++;
  restore(state.history[state.historyIndex]);
}
function restore(s) {
  const o = JSON.parse(s);
  state.notes = o.notes; state.connections = o.connections; state.pages = o.pages;
  state.currentPageId = o.currentPageId; state.drawings = o.drawings;
  state.selectedNoteId = null; state.selectedConnId = null;
  renderAll();
  persistAll();
}

// ---------- Persistence ----------
async function persistAll() {
  for (const p of state.pages) await put('pages', p);
  for (const n of state.notes) await put('notes', n);
  for (const c of state.connections) await put('connections', c);
  for (const k in state.drawings) await put('drawings', { pageId: k, data: state.drawings[k] });
  // remove deleted
}
async function persistNote(n) { await put('notes', n); }
async function persistConn(c) { await put('connections', c); }
async function persistPage(p) { await put('pages', p); }

async function loadAll() {
  try {
    await openDB();
    const pages = await getAll('pages');
    const notes = await getAll('notes');
    const conns = await getAll('connections');
    const draws = await getAll('drawings');
    state.pages = pages.length ? pages : [{ id: 'p1', name: 'صفحة 1', order: 0 }];
    state.notes = notes;
    state.connections = conns;
    state.drawings = {};
    draws.forEach(d => state.drawings[d.pageId] = d.data);
  } catch (e) {
    storageFallback = true;
    state.pages = [{ id: 'p1', name: 'صفحة 1', order: 0 }];
    state.notes = []; state.connections = []; state.drawings = {};
  }
  if (!state.currentPageId || !state.pages.find(p=>p.id===state.currentPageId)) state.currentPageId = state.pages[0].id;
  renderAll();
  pushHistory();
}

// ---------- Pages ----------
function deletePage(p) {
  if (state.pages.length <= 1) { toast('لا يمكن حذف آخر صفحة'); return; }
  const noteIds = state.notes.filter(n => n.pageId === p.id).map(n=>n.id);
  const connIds = state.connections.filter(c => c.pageId === p.id).map(c=>c.id);
  state.notes = state.notes.filter(n => n.pageId !== p.id);
  state.connections = state.connections.filter(c => c.pageId !== p.id);
  delete state.drawings[p.id];
  state.pages = state.pages.filter(x => x.id !== p.id);
  if (state.currentPageId === p.id) state.currentPageId = state.pages[0].id;
  noteIds.forEach(id => del('notes', id));
  connIds.forEach(id => del('connections', id));
  del('pages', p.id); del('drawings', p.id);
  renderAll(); pushHistory(); toast('حُذفت الصفحة');
}
function renderPageTabs() {
  const wrap = $('pageTabs'); wrap.innerHTML = '';
  state.pages.forEach(p => {
    const t = document.createElement('div');
    t.className = 'page-tab' + (p.id === state.currentPageId ? ' active' : '');
    t.title = 'نقرة: فتح · نقرة مزدوجة: تسمية';
    const label = document.createElement('span');
    label.className = 'page-tab-name';
    label.textContent = p.name;
    t.appendChild(label);
    if (state.pages.length > 1) {
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'page-tab-del';
      x.title = 'حذف الصفحة';
      x.textContent = '×';
      x.onclick = ev => { ev.stopPropagation(); deletePage(p); };
      t.appendChild(x);
    }
    t.onclick = () => { if (state.currentPageId !== p.id) { state.currentPageId = p.id; renderAll(); } };
    label.ondblclick = ev => {
      ev.stopPropagation();
      label.contentEditable = 'true'; label.focus();
      const range = document.createRange(); range.selectNodeContents(label);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    };
    label.onblur = () => {
      if (label.contentEditable !== 'true') return;
      label.contentEditable = 'false';
      const newName = label.textContent.trim();
      if (newName) { p.name = newName; persistPage(p); }
      else { label.textContent = p.name; }
      renderPageTabs();
    };
    label.onkeydown = ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); label.blur(); }
      if (ev.key === 'Escape') { label.textContent = p.name; label.blur(); }
    };
    wrap.appendChild(t);
  });
}
$('addPageBtn').onclick = () => {
  const id = 'p_' + Math.random().toString(36).slice(2,8);
  const p = { id, name: 'صفحة ' + (state.pages.length+1), order: state.pages.length };
  state.pages.push(p); state.currentPageId = id; persistPage(p);
  renderAll(); pushHistory(); toast('صفحة جديدة');
};

// ---------- Notes helpers ----------
function notesOnPage() { return state.notes.filter(n => n.pageId === state.currentPageId); }
function connsOnPage() { return state.connections.filter(c => c.pageId === state.currentPageId); }

function createNote(type, x, y, extra={}) {
  const n = {
    id: uid(), pageId: state.currentPageId, type,
    x: x || 100, y: y || 100,
    w: extra.w || 220, h: extra.h || 140,
    color: extra.color || (type === 'draw' ? '#ffffff' : '#fffdf7'),
    title: extra.title || '',
    body: extra.body || '',
    font: extra.font || 'Tahoma',
    fontSize: extra.fontSize || 14,
    done: false,
    ...extra
  };
  if (type === 'image') { n.w = extra.w || 240; n.h = extra.h || 180; }
  if (type === 'voice') { n.w = extra.w || 260; n.h = extra.h || 110; }
  if (type === 'file') { n.w = extra.w || 220; n.h = extra.h || 90; }
  state.notes.push(n);
  persistNote(n);
  renderNotes();
  selectNote(n.id);
  pushHistory();
  return n;
}

function selectNote(id) {
  state.selectedNoteId = id; state.selectedConnId = null;
  notesLayer.querySelectorAll('.note').forEach(el => el.classList.toggle('selected', el.dataset.id === id));
  updateProps(); updateSizeSliders();
  document.body.classList.toggle('note-selected', !!(state.selectedNoteId || state.selectedConnId));
  if (state.selectedNoteId || state.selectedConnId) { document.body.classList.remove('props-collapsed'); document.body.classList.add('props-open'); }
}
function selectConn(id) {
  state.selectedConnId = id; state.selectedNoteId = null;
  notesLayer.querySelectorAll('.note.selected').forEach(el => el.classList.remove('selected'));
  renderConnections(); updateProps();
  document.body.classList.toggle('note-selected', !!(state.selectedNoteId || state.selectedConnId));
  if (state.selectedNoteId || state.selectedConnId) { document.body.classList.remove('props-collapsed'); document.body.classList.add('props-open'); }
}

function deleteNote(id) {
  // remove connections
  const toRemove = state.connections.filter(c => c.fromNoteId === id || c.toNoteId === id);
  toRemove.forEach(c => { state.connections = state.connections.filter(x=>x.id!==c.id); del('connections', c.id); });
  state.notes = state.notes.filter(n => n.id !== id);
  del('notes', id);
  if (state.selectedNoteId === id) state.selectedNoteId = null;
  renderAll(); pushHistory(); toast('حُذفت');
}
function deleteConn(id) {
  state.connections = state.connections.filter(c => c.id !== id);
  del('connections', id);
  if (state.selectedConnId === id) state.selectedConnId = null;
  renderConnections(); updateProps(); pushHistory();
}
function removeNoteConnections(id) {
  const list = state.connections.filter(c => c.fromNoteId === id || c.toNoteId === id);
  if (!list.length) { toast('لا توجد روابط'); return; }
  const ids = list.map(c => c.id);
  state.connections = state.connections.filter(c => !ids.includes(c.id));
  ids.forEach(cid => del('connections', cid));
  if (state.selectedConnId && ids.includes(state.selectedConnId)) state.selectedConnId = null;
  renderConnections(); updateProps(); pushHistory(); toast('أُزيلت الروابط');
}

// ---------- Render notes ----------
function renderNotes() {
  notesLayer.innerHTML = '';
  const q = state.searchQuery.trim().toLowerCase();
  notesOnPage().forEach((n, idx) => {
    if (q && !( (n.title||'') + ' ' + (n.body||'') ).toLowerCase().includes(q)) return;
    const el = document.createElement('div');
    el.className = 'note' + (n.id===state.selectedNoteId?' selected':'') + (n.done?' done':'') + (n.locked?' locked':'');
    el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    el.style.width = n.w + 'px'; el.style.height = n.h + 'px';
    if (n.color && n.color !== '#fffdf7' && n.color !== '#ffffff') {
      // color stripe
    }
    el.dataset.id = n.id;

    // header
    const header = document.createElement('div');
    header.className = 'note-header';
    const customNum = n.num != null && String(n.num).trim() !== '';
    if (state.numbering || customNum) {
      const num = document.createElement('span');
      num.className = 'note-num';
      num.textContent = customNum ? n.num : (idx + 1);
      header.appendChild(num);
    }
    const title = document.createElement('div');
    title.className = 'note-title';
    title.textContent = n.title || (n.type==='draw'?'رسم': n.type==='voice'?'صوت': n.type==='image'?'صورة': n.type==='file'?'ملف':'ملاحظة');
    header.appendChild(title);
    if (n.done) {
      const d = document.createElement('span'); d.textContent = '✓'; d.style.color = 'var(--accent-2)'; header.appendChild(d);
    }
    if (n.locked) {
      const lk = document.createElement('span'); lk.className = 'note-lock-ic'; lk.title = 'مقفلة';
      lk.innerHTML = '<svg class="ic"><use href="#ic-lock"/></svg>';
      header.appendChild(lk);
    }
    el.appendChild(header);

    // body
    const body = document.createElement('div');
    body.className = 'note-body';
    if (n.type === 'text' || n.type === 'note') {
      body.contentEditable = n.locked ? 'false' : 'true';
      body.dir = 'auto';
      body.textContent = n.body || '';
      body.onblur = () => { n.body = body.textContent; persistNote(n); pushHistory(); };
    } else if (n.type === 'image') {
      const img = document.createElement('img');
      img.className = 'note-image'; img.src = n.src || '';
      img.style.width = '100%'; img.style.height = '100%';
      body.appendChild(img);
      body.style.padding = '4px';
    } else if (n.type === 'voice') {
      const audio = document.createElement('audio');
      audio.controls = true; audio.src = n.src || '';
      body.appendChild(audio);
      const dur = document.createElement('div');
      dur.textContent = n.duration ? ('⏱ ' + n.duration + 's') : 'تسجيل صوتي';
      dur.style.fontSize = '11px'; dur.style.color = 'var(--muted)';
      body.appendChild(dur);
    } else if (n.type === 'file') {
      const chip = document.createElement('div');
      chip.className = 'file-chip';
      chip.innerHTML = '<svg class="ic"><use href="#ic-file"/></svg> ' + (n.fileName || 'ملف');
      if (n.fileUrl) chip.onclick = () => window.open(n.fileUrl, '_blank');
      body.appendChild(chip);
      if (n.folder) { const f = document.createElement('div'); f.className='file-chip'; f.innerHTML='<svg class="ic"><use href="#ic-folder"/></svg> مجلد'; body.appendChild(f); }
    } else if (n.type === 'draw') {
      const c = document.createElement('canvas');
      c.className = 'draw-canvas';
      body.appendChild(c);
      body.style.padding = '4px';
      enableDrawOnCanvas(c, n);
    }
    el.appendChild(body);
    applyNoteLook(n, el);

    // resize handle
    const rh = document.createElement('div');
    rh.className = 'resize-handle'; rh.textContent = '↘';
    el.appendChild(rh);

    // resize handles (top/right/bottom/left)
    const dirMap = { top: 'n', right: 'e', bottom: 's', left: 'w' };
    ['top','right','bottom','left'].forEach(pos => {
      const h = document.createElement('div');
      h.className = 'note-handle handle-' + pos;
      h.dataset.pos = pos;
      h.title = 'تغيير الحجم';
      h.addEventListener('mousedown', e => startResize(e, n.id, dirMap[pos]));
      el.appendChild(h);
    });

    // color stripe
    if (n.color && n.color !== '#fffdf7') {
      const stripe = document.createElement('div');
      stripe.className = 'color-stripe';
      stripe.style.background = n.color;
      el.insertBefore(stripe, el.firstChild);
    }

    // events
    el.addEventListener('mousedown', onNoteMouseDown);
    el.addEventListener('click', e => { if (e.detail === 1 && !e.defaultPrevented) { selectNote(n.id); } });
    let lpTimer = null, lpFired = false;
    el.addEventListener('mousedown', e => {
      if (e.button !== 2) return;
      lpFired = false;
      lpTimer = setTimeout(() => {
        lpFired = true;
        // enter connect mode
        state.pendingConnect = n.id;
        n._anchor = { rx: 0.5, ry: 0.5 };
        canvasWrap.style.cursor = 'crosshair';
        toast('انقر على الملاحظة الهدف للربط (إفلات)');
      }, 450);
    });
    el.addEventListener('mouseup', e => { if (e.button === 2) { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } } });
    el.addEventListener('mousemove', e => { if (lpTimer && (Math.abs(e.movementX)+Math.abs(e.movementY)) > 3) { clearTimeout(lpTimer); lpTimer = null; } });
    el.addEventListener('contextmenu', e => {
      if (lpFired) { e.preventDefault(); e.stopPropagation(); lpFired = false; return; }
      e.preventDefault(); e.stopPropagation(); openCtxMenu(e, 'note', n.id);
    });
    rh.addEventListener('mousedown', e => startResize(e, n.id, 'se'));

    notesLayer.appendChild(el);
  });
  // empty hint
  emptyHint.style.display = notesOnPage().length === 0 ? 'block' : 'none';
  renderConnections();
  updateCounts();
}

function onNoteMouseDown(e) {
  if (e.button !== 0) return;
  const el = e.currentTarget;
  const id = el.dataset.id;
  // Allow typing in contenteditable areas without starting drag (except draw mode)
  if (state.tool !== 'draw' && e.target.closest && e.target.closest('.note-body')) {
    selectNote(id);
    return;
  }
  const n = state.notes.find(x=>x.id===id);
  if (!n) return;
  // if pending connect
  if (state.pendingConnect && state.pendingConnect !== id) {
    // create connection
    const src = state.notes.find(x=>x.id===state.pendingConnect);
    if (src) {
      const srcEl = notesLayer.querySelector('[data-id="'+src.id+'"]');
      const srcRect = srcEl.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      // source anchor from where context opened? use center fallback
      const sa = src._anchor || { rx: 0.5, ry: 0.5 };
      const targetRect = el.getBoundingClientRect();
      const rx = (e.clientX - targetRect.left) / targetRect.width;
      const ry = (e.clientY - targetRect.top) / targetRect.height;
      const conn = { id: uid(), pageId: state.currentPageId, fromNoteId: src.id, toNoteId: id,
        fromAnchor: edgeAnchor(sa), toAnchor: edgeAnchor({ rx: clamp(rx, 0, 1), ry: clamp(ry, 0, 1) }),
        color: state.lineColor || '#2f6f5e', shape: state.lineShape || 'curve',
        width: state.lineWidth || 2.5, dashed: !!state.lineDashed, arrow: !!state.lineArrow };
      state.connections.push(conn);
      persistConn(conn);
      pushHistory();
      toast('تم الربط');
    }
    state.pendingConnect = null;
    canvasWrap.style.cursor = '';
    renderAll();
    e.preventDefault();
    return;
  }
  if (n.locked) { selectNote(id); return; }
  // draw tool: click to connect (no movement) OR drag to move from anywhere
  if (state.tool === 'draw') {
    if (state.pendingConnect && state.pendingConnect !== id) {
      // create connection now (handled by existing pendingConnect block below)
    } else if (!state.pendingConnect) {
      // start drag tracking; connect only if no movement
      state._drawDrag = { id, startX: e.clientX, startY: e.clientY, origX: n.x, origY: n.y, moved: false };
      e.preventDefault();
      return;
    }
  }
  // drag only from the header (title)
  if (!(e.target.closest && e.target.closest('.note-header'))) {
    selectNote(id);
    return;
  }
  // drag
  selectNote(id);
  const rect = el.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const startX = e.clientX, startY = e.clientY;
  const origX = n.x, origY = n.y;
  state.drag = { id, startX, startY, origX, origY, moved: false };
  document.body.classList.add('dragging');
  e.preventDefault();
}

function startResize(e, id, dir) {
  e.stopPropagation(); e.preventDefault();
  const n = state.notes.find(x=>x.id===id);
  if (!n) return;
  dir = dir || 'se';
  const startX = e.clientX, startY = e.clientY;
  const origX = n.x, origY = n.y, origW = n.w, origH = n.h;
  const MINW = 120, MINH = 70;
  function onMove(ev) {
    const dx = (ev.clientX - startX) / state.zoom;
    const dy = (ev.clientY - startY) / state.zoom;
    let x = origX, y = origY, w = origW, h = origH;
    if (dir.includes('e')) w = Math.max(MINW, origW + dx);
    if (dir.includes('s')) h = Math.max(MINH, origH + dy);
    if (dir.includes('w')) { w = Math.max(MINW, origW - dx); x = origX + (origW - w); }
    if (dir.includes('n')) { h = Math.max(MINH, origH - dy); y = origY + (origH - h); }
    n.x = x; n.y = y; n.w = w; n.h = h;
    const el = notesLayer.querySelector('[data-id="'+id+'"]');
    if (el) { el.style.left = x+'px'; el.style.top = y+'px'; el.style.width = w+'px'; el.style.height = h+'px'; }
    renderConnections();
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    persistNote(n); pushHistory(); renderNotes(); updateProps();
  }
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// trash hit test: mouse near the trash OR dragged note touches its frame
function overTrash(e, noteEl) {
  const tr = trashBin.getBoundingClientRect();
  const pad = 12;
  const mouseIn = e.clientX >= tr.left - pad && e.clientX <= tr.right + pad && e.clientY >= tr.top - pad && e.clientY <= tr.bottom + pad;
  let noteTouch = false;
  if (noteEl) {
    const r = noteEl.getBoundingClientRect();
    noteTouch = r.left <= tr.right + pad && r.right >= tr.left - pad && r.top <= tr.bottom + pad && r.bottom >= tr.top - pad;
  }
  return mouseIn || noteTouch;
}
// global mouse move/up for drag
document.addEventListener('mousemove', e => {
  if (!state.drag) return;
  const d = state.drag;
  const dx = (e.clientX - d.startX) / state.zoom;
  const dy = (e.clientY - d.startY) / state.zoom;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
  const n = state.notes.find(x=>x.id===d.id);
  if (!n) return;
  n.x = d.origX + dx; n.y = d.origY + dy;
  const el = notesLayer.querySelector('[data-id="'+d.id+'"]');
  if (el) { el.style.left = n.x+'px'; el.style.top = n.y+'px'; }
  renderConnections();
  // highlight the trash while the note or mouse touches it (delete on release)
  trashBin.classList.toggle('hover', overTrash(e, el));
});
document.addEventListener('mouseup', e => {
  if (!state.drag) return;
  const d = state.drag; state.drag = null;
  document.body.classList.remove('dragging');
  trashBin.classList.remove('hover');
  const n = state.notes.find(x=>x.id===d.id);
  if (!n) return;
  const el = notesLayer.querySelector('[data-id="'+d.id+'"]');
  if (d.moved && overTrash(e, el)) { deleteNote(n.id); return; }
  if (d.moved) { persistNote(n); pushHistory(); }
  renderConnections();
});
// draw-mode: drag to move, click (no movement) to connect
document.addEventListener('mousemove', e => {
  if (!state._drawDrag) return;
  const d = state._drawDrag;
  const dx = (e.clientX - d.startX) / state.zoom;
  const dy = (e.clientY - d.startY) / state.zoom;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true;
  if (!d.moved) return;
  const n = state.notes.find(x => x.id === d.id);
  if (!n) return;
  n.x = d.origX + dx; n.y = d.origY + dy;
  const el = notesLayer.querySelector('[data-id="'+d.id+'"]');
  if (el) { el.style.left = n.x+'px'; el.style.top = n.y+'px'; }
  renderConnections();
});
document.addEventListener('mouseup', e => {
  if (!state._drawDrag) return;
  const d = state._drawDrag; state._drawDrag = null;
  const n = state.notes.find(x => x.id === d.id);
  if (!n) return;
  if (d.moved) {
    const el = notesLayer.querySelector('[data-id="'+d.id+'"]');
    if (el && overTrash(e, el)) { deleteNote(n.id); state._drawDrag = null; return; }
    persistNote(n); pushHistory(); renderConnections();
  } else {
    // treat as click -> enter connect mode
    state.pendingConnect = d.id;
    n._anchor = { rx: 0.5, ry: 0.5 };
    canvasWrap.style.cursor = 'crosshair';
    toast('انقر على الملاحظة الهدف للربط');
  }
});

// ---------- Connections render ----------
// push a relative point to the nearest edge of the note, so the dot never sits inside
function edgeAnchor(a) {
  const rx = clamp(+(a && a.rx) || 0, 0, 1), ry = clamp(+(a && a.ry) || 0, 0, 1);
  const dl = rx, dr = 1 - rx, dt = ry, db = 1 - ry;
  const m = Math.min(dl, dr, dt, db);
  if (m === dl) return { rx: 0, ry };
  if (m === dr) return { rx: 1, ry };
  if (m === dt) return { rx, ry: 0 };
  return { rx, ry: 1 };
}
function floatingAnchor(note, other) {
  const ocx = other.x + other.w / 2, ocy = other.y + other.h / 2;
  const ncx = note.x + note.w / 2, ncy = note.y + note.h / 2;
  const dx = ocx - ncx, dy = ocy - ncy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) return { rx: 1, ry: 0.5 };
    return { rx: 0, ry: 0.5 };
  }
  if (dy >= 0) return { rx: 0.5, ry: 1 };
  return { rx: 0.5, ry: 0 };
}
function connGeometry(c) {
  const from = state.notes.find(n=>n.id===c.fromNoteId);
  const to = state.notes.find(n=>n.id===c.toNoteId);
  if (!from || !to) return null;
  const fa = floatingAnchor(from, to), ta = floatingAnchor(to, from);
  const fx = from.x + (fa.rx * from.w);
  const fy = from.y + (fa.ry * from.h);
  const tx = to.x + (ta.rx * to.w);
  const ty = to.y + (ta.ry * to.h);
  const mx = (fx + tx) / 2, my = (fy + ty) / 2;
  let pathD, ctrl = null;
  if (c.shape === 'straight') {
    pathD = `M ${fx} ${fy} L ${tx} ${ty}`;
  } else if (c.shape === 'stepped') {
    pathD = `M ${fx} ${fy} L ${mx} ${fy} L ${mx} ${ty} L ${tx} ${ty}`;
  } else {
    if (c.bend) { ctrl = { x: mx + c.bend.x, y: my + c.bend.y }; }
    else {
      const dist = Math.hypot(tx - fx, ty - fy) || 1;
      const nx = -(ty - fy) / dist, ny = (tx - fx) / dist;
      const bow = Math.min(90, dist * 0.22);
      ctrl = { x: mx + nx * bow, y: my + ny * bow };
    }
    pathD = `M ${fx} ${fy} Q ${ctrl.x} ${ctrl.y} ${tx} ${ty}`;
  }
  return { fx, fy, tx, ty, mx, my, ctrl, pathD };
}
function arrowPoints(x1, y1, x2, y2, size) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const a1 = ang + Math.PI - 0.45, a2 = ang + Math.PI + 0.45;
  return `${x2},${y2} ${x2 + Math.cos(a1) * size},${y2 + Math.sin(a1) * size} ${x2 + Math.cos(a2) * size},${y2 + Math.sin(a2) * size}`;
}
function renderConnections() {
  stringsSvg.innerHTML = '';
  if (stringsTop) stringsTop.innerHTML = '';
  connsOnPage().forEach(c => {
    const g = connGeometry(c);
    if (!g) return;
    const { fx, fy, tx, ty, mx, my, ctrl, pathD } = g;
    const txp = tx, typ = ty;
    const col = c.color || '#2f6f5e';
    const w = c.width || 2.5;
    const selected = c.id === state.selectedConnId;
        // arrowhead at target end
    if (c.arrow) {
      let ax, ay;
      if (c.shape === 'stepped') { ax = mx; ay = ty; }
      else if (c.shape === 'curve' && ctrl) { ax = ctrl.x; ay = ctrl.y; }
      else { ax = fx; ay = fy; }
      const poly = document.createElementNS('http://www.w3.org/2000/svg','polygon');
      poly.setAttribute('points', arrowPoints(ax, ay, txp, typ, 8 + w * 2));
      poly.setAttribute('fill', col);
      poly.style.pointerEvents = 'none';
      stringsSvg.appendChild(poly);
    }
    // invisible wide hit area so the string is easy to click
    const hit = document.createElementNS('http://www.w3.org/2000/svg','path');
    hit.setAttribute('d', pathD);
    hit.setAttribute('fill', 'none');
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', String(Math.max(16, w + 12)));
    hit.setAttribute('stroke-linecap', 'round');
    hit.style.pointerEvents = 'stroke';
    hit.style.cursor = 'pointer';
    hit.addEventListener('click', e => { e.stopPropagation(); selectConn(c.id); });
    hit.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); openCtxMenu(e, 'conn', c.id); });
    stringsSvg.appendChild(hit);
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d', pathD);
    path.setAttribute('class', 'string-line' + (selected?' selected':''));
    path.setAttribute('stroke', col);
    path.setAttribute('stroke-width', String(selected ? w + 1.5 : w));
    path.style.stroke = col;
    path.style.strokeWidth = String(selected ? w + 1.5 : w);
    if (c.dashed) path.setAttribute('stroke-dasharray', `${Math.max(4, w*2)} ${Math.max(4, w*2.5)}`);
    path.style.cursor = 'pointer';
    path.addEventListener('click', e => { e.stopPropagation(); selectConn(c.id); });
    path.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); openCtxMenu(e, 'conn', c.id); });
    stringsSvg.appendChild(path);
    // endpoint dots: draw above the notes layer so they are always visible
    const dotLayer = stringsSvg;
    [ [fx,fy], [txp,typ] ].forEach(([px,py]) => {
      const dot = document.createElementNS('http://www.w3.org/2000/svg','circle');
      dot.setAttribute('cx', px); dot.setAttribute('cy', py);
      dot.setAttribute('r', selected ? '6' : '5');
      dot.setAttribute('fill', col);
      dot.setAttribute('stroke', '#8f8f8f'); dot.setAttribute('stroke-width', '2');
      dot.setAttribute('class', 'string-dot');
      dot.style.pointerEvents = 'none';
      dotLayer.appendChild(dot);
    });
    // bend handle for the selected curved string
    if (selected && c.shape === 'curve' && ctrl) {
      const h = document.createElementNS('http://www.w3.org/2000/svg','circle');
      h.setAttribute('cx', ctrl.x); h.setAttribute('cy', ctrl.y); h.setAttribute('r', '8');
      h.setAttribute('class', 'string-handle');
      h.setAttribute('fill', col); h.setAttribute('stroke', '#8f8f8f'); h.setAttribute('stroke-width', '2');
      h.style.pointerEvents = 'all';
      h.style.cursor = 'grab';
      h.addEventListener('mousedown', e => startBendDrag(e, c));
      (stringsTop || stringsSvg).appendChild(h);
    }
  });
}
function startBendDrag(e, c) {
  e.stopPropagation(); e.preventDefault();
  function onMove(ev) {
    const cr = canvas.getBoundingClientRect();
    const px = (ev.clientX - cr.left) / state.zoom;
    const py = (ev.clientY - cr.top) / state.zoom;
    const from = state.notes.find(n=>n.id===c.fromNoteId);
    const to = state.notes.find(n=>n.id===c.toNoteId);
    if (!from || !to) return;
    const fa = edgeAnchor(c.fromAnchor), ta = edgeAnchor(c.toAnchor);
    const fx = from.x + fa.rx * from.w, fy = from.y + fa.ry * from.h;
    const tx = to.x + ta.rx * to.w, ty = to.y + ta.ry * to.h;
    c.bend = { x: px - (fx + tx) / 2, y: py - (fy + ty) / 2 };
    renderConnections();
  }
  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    persistConn(c); pushHistory();
  }
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// ---------- Right rail: drawing tools ----------
function renderRailDraw() {
  const wrap = $('railDraw');
  if (!wrap) return;
  const n = state.notes.find(x => x.id === state.selectedNoteId);
  if (!n || n.type !== 'draw') { wrap.hidden = true; wrap.innerHTML = ''; return; }
  wrap.hidden = false;
  wrap.innerHTML = '';
  const lbl = document.createElement('div'); lbl.className = 'rail-label'; lbl.textContent = 'أدوات الرسم';
  wrap.appendChild(lbl);
  const bRow = document.createElement('div'); bRow.className = 'color-row';
  brushColors().forEach(col => {
    const s = document.createElement('div');
    s.className = 'color-swatch' + ((state.brushColor||'')===col?' active':'');
    s.style.background = col;
    s.title = 'لون الفرشاة';
    s.onclick = () => {
      state.brushColor = col; localStorage.setItem('brushColor', col);
      state.eraser = false;
      notesLayer.querySelectorAll('canvas.draw-canvas').forEach(c => c.style.cursor = 'crosshair');
      updateProps();
    };
    bRow.appendChild(s);
  });
  wrap.appendChild(bRow);
  const bsLbl = document.createElement('div'); bsLbl.className = 'rail-label'; bsLbl.textContent = 'السماكة ' + (state.brushSize || 3);
  wrap.appendChild(bsLbl);
  const bsInput = document.createElement('input'); bsInput.type = 'range'; bsInput.min = 1; bsInput.max = 20; bsInput.step = 1; bsInput.value = state.brushSize || 3; bsInput.className = 'slider';
  bsInput.title = 'سماكة الفرشاة';
  bsInput.oninput = () => { state.brushSize = +bsInput.value; localStorage.setItem('brushSize', state.brushSize); bsLbl.textContent = 'السماكة ' + state.brushSize; };
  wrap.appendChild(bsInput);
  const erBtn = document.createElement('button'); erBtn.type = 'button'; erBtn.className = 'rail-btn' + (state.eraser ? ' active' : '');
  erBtn.title = 'ممحاة'; erBtn.innerHTML = '<svg class="ic"><use href="#ic-eraser"/></svg>';
  erBtn.onclick = () => {
    state.eraser = !state.eraser;
    notesLayer.querySelectorAll('canvas.draw-canvas').forEach(c => c.style.cursor = state.eraser ? 'cell' : 'crosshair');
    updateProps();
    toast(state.eraser ? 'الممحاة مفعّلة: اسحب على الرسم' : 'وضع الرسم');
  };
  wrap.appendChild(erBtn);
  const clrBtn = document.createElement('button'); clrBtn.type = 'button'; clrBtn.className = 'rail-btn danger'; clrBtn.title = 'مسح الرسم';
  clrBtn.innerHTML = '<svg class="ic"><use href="#ic-trash"/></svg>';
  clrBtn.onclick = () => {
    delete state.drawings[n.id]; del('drawings', n.id);
    n._du = []; n._dr = [];
    renderNotes(); updateProps(); pushHistory(); toast('مُسح الرسم');
  };
  wrap.appendChild(clrBtn);
}

function renderRailNote() {
  const wrap = $('railNote');
  if (!wrap) return;
  const n = state.notes.find(x => x.id === state.selectedNoteId);
  if (!n) { wrap.hidden = true; wrap.innerHTML = ''; return; }
  wrap.hidden = false;
  wrap.innerHTML = '';
  const lbl = document.createElement('div'); lbl.className = 'rail-label'; lbl.textContent = 'الملاحظة';
  wrap.appendChild(lbl);
  const lockBtn = document.createElement('button');
  lockBtn.type = 'button';
  lockBtn.className = 'rail-btn' + (n.locked ? ' active' : '');
  lockBtn.title = n.locked ? 'فتح القفل' : 'قفل الملاحظة';
  lockBtn.innerHTML = '<svg class="ic"><use href="#' + (n.locked ? 'ic-unlock' : 'ic-lock') + '"/></svg>';
  lockBtn.onclick = () => {
    n.locked = !n.locked; persistNote(n); renderNotes(); updateProps(); pushHistory();
    toast(n.locked ? 'الملاحظة مقفلة' : 'الملاحظة مفتوحة');
  };
  wrap.appendChild(lockBtn);
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'rail-btn' + (n.done ? ' active' : '');
  doneBtn.title = n.done ? 'إلغاء المنجز' : 'تحديد منجز';
  doneBtn.innerHTML = '<svg class="ic"><use href="#ic-done-circle"/></svg>';
  doneBtn.onclick = () => {
    n.done = !n.done; persistNote(n); renderNotes(); updateProps(); pushHistory();
    toast(n.done ? 'مُحددة كمنجزة' : 'أُلغي المنجز');
  };
  wrap.appendChild(doneBtn);
}

// ---------- Props panel ----------
function updateProps() {
  renderRailDraw();
  renderRailNote();
  if (state.selectedNoteId) {
    const n = state.notes.find(x=>x.id===state.selectedNoteId);
    if (!n) { propsBody.innerHTML = '<p class="muted">اختر ملاحظة.</p>'; return; }
    propsBody.innerHTML = '';
    // title
    const titleLabel = document.createElement('label'); titleLabel.textContent = 'العنوان'; propsBody.appendChild(titleLabel);
    const titleInput = document.createElement('input'); titleInput.type = 'text'; titleInput.value = n.title || '';
    titleInput.oninput = () => { n.title = titleInput.value; const t = notesLayer.querySelector('[data-id="'+n.id+'"] .note-title'); if (t) t.textContent = n.title || 'ملاحظة'; };
    titleInput.onchange = () => { persistNote(n); pushHistory(); };
    propsBody.appendChild(titleInput);
    // note number (custom or auto)
    const numLabel = document.createElement('label'); numLabel.textContent = 'رقم الملاحظة'; propsBody.appendChild(numLabel);
    const numRow = document.createElement('div'); numRow.className = 'props-row';
    const numInput = document.createElement('input'); numInput.type = 'text'; numInput.inputMode = 'numeric'; numInput.placeholder = 'تلقائي';
    numInput.value = n.num != null ? n.num : '';
    numInput.oninput = () => { n.num = numInput.value.trim() === '' ? null : numInput.value.trim(); updateNoteNumBadge(n); };
    numInput.onchange = () => { persistNote(n); pushHistory(); };
    numRow.appendChild(numInput);
    const numClr = document.createElement('button'); numClr.type = 'button'; numClr.className = 'btn'; numClr.textContent = 'إزالة'; numClr.title = 'إزالة الرقم';
    numClr.style.flex = '0 0 auto'; numClr.style.width = 'auto';
    numClr.onclick = () => { n.num = null; numInput.value = ''; persistNote(n); renderNotes(); pushHistory(); toast('أُزيل الرقم'); };
    numRow.appendChild(numClr);
    propsBody.appendChild(numRow);
    // width/height sliders
    const wLabel = document.createElement('label'); wLabel.textContent = 'العرض'; propsBody.appendChild(wLabel);
    const wSlider = document.createElement('input'); wSlider.type = 'range'; wSlider.min = 120; wSlider.max = 600; wSlider.value = n.w; wSlider.className = 'slider';
    wSlider.oninput = () => { n.w = +wSlider.value; const el = notesLayer.querySelector('[data-id="'+n.id+'"]'); if (el) el.style.width = n.w+'px'; renderConnections(); };
    wSlider.onchange = () => { persistNote(n); pushHistory(); };
    propsBody.appendChild(wSlider);
    const hLabel = document.createElement('label'); hLabel.textContent = 'الارتفاع'; propsBody.appendChild(hLabel);
    const hSlider = document.createElement('input'); hSlider.type = 'range'; hSlider.min = 70; hSlider.max = 500; hSlider.value = n.h; hSlider.className = 'slider';
    hSlider.oninput = () => { n.h = +hSlider.value; const el = notesLayer.querySelector('[data-id="'+n.id+'"]'); if (el) el.style.height = n.h+'px'; renderConnections(); };
    hSlider.onchange = () => { persistNote(n); pushHistory(); };
    propsBody.appendChild(hSlider);
    // color
    const colorLabel = document.createElement('label'); colorLabel.textContent = 'لون الملاحظة'; propsBody.appendChild(colorLabel);
    const colorRow = document.createElement('div'); colorRow.className = 'color-row';
    themeColors().forEach(col => {
      const s = document.createElement('div');
      s.className = 'color-swatch' + (n.color===col?' active':'');
      s.style.background = col;
      s.onclick = () => { n.color = col; persistNote(n); renderNotes(); updateProps(); pushHistory(); };
      colorRow.appendChild(s);
    });
    propsBody.appendChild(colorRow);
    // font family
    const fLabel = document.createElement('label'); fLabel.textContent = 'نوع الخط'; propsBody.appendChild(fLabel);
    const fSel = document.createElement('select');
    FONTS.forEach(f => { const o = document.createElement('option'); o.value = f; o.textContent = f; if (n.font===f) o.selected=true; fSel.appendChild(o); });
    fSel.onchange = () => { n.font = fSel.value; applyFont(n); persistNote(n); pushHistory(); };
    propsBody.appendChild(fSel);
    // font size
    const fsLabel = document.createElement('label'); fsLabel.textContent = 'حجم الخط'; propsBody.appendChild(fsLabel);
    const fsInput = document.createElement('input'); fsInput.type = 'range'; fsInput.min = 10; fsInput.max = 28; fsInput.value = n.fontSize || 14; fsInput.className = 'slider';
    fsInput.oninput = () => { n.fontSize = +fsInput.value; applyFont(n); };
    fsInput.onchange = () => { persistNote(n); pushHistory(); };
    propsBody.appendChild(fsInput);
    // duplicate
    const dupBtn = document.createElement('button'); dupBtn.className='btn'; dupBtn.style.width='100%'; dupBtn.style.background='var(--accent-2)';
    dupBtn.textContent = 'نسخ';
    dupBtn.onclick = () => duplicateNote(n);
    propsBody.appendChild(dupBtn);
    // remove links
    if (state.connections.some(c => c.fromNoteId === n.id || c.toNoteId === n.id)) {
      const rmBtn = document.createElement('button'); rmBtn.className='btn'; rmBtn.style.width='100%';
      rmBtn.textContent = 'إزالة الروابط';
      rmBtn.onclick = () => removeNoteConnections(n.id);
      propsBody.appendChild(rmBtn);
    }
    // delete
    const delBtn = document.createElement('button'); delBtn.className='btn'; delBtn.style.width='100%'; delBtn.style.background='var(--danger)';
    delBtn.textContent = 'حذف';
    delBtn.onclick = () => deleteNote(n.id);
    propsBody.appendChild(delBtn);
    applyFont(n);
  } else if (state.selectedConnId) {
    const c = state.connections.find(x=>x.id===state.selectedConnId);
    if (!c) { propsBody.innerHTML = '<p class="muted">اختر خيط.</p>'; return; }
    propsBody.innerHTML = '';
    const lLabel = document.createElement('label'); lLabel.textContent = 'لون الخيط'; propsBody.appendChild(lLabel);
    const colorRow = document.createElement('div'); colorRow.className = 'color-row';
    themeColors().forEach(col => {
      const s = document.createElement('div');
      s.className = 'color-swatch' + (c.color===col?' active':'');
      s.style.background = col;
      s.onclick = () => { c.color = col; persistConn(c); renderConnections(); updateProps(); pushHistory(); };
      colorRow.appendChild(s);
    });
    propsBody.appendChild(colorRow);
    const sLabel = document.createElement('label'); sLabel.textContent = 'شكل الخيط'; propsBody.appendChild(sLabel);
    const row = document.createElement('div'); row.className = 'line-style-row';
    ['curve','straight','stepped'].forEach(sh => {
      const b = document.createElement('button');
      b.className = 'line-style-btn' + (c.shape===sh?' active':'');
      b.textContent = sh==='curve'?'منحنى': sh==='straight'?'مستقيم':'متدرج';
      b.onclick = () => { c.shape = sh; persistConn(c); renderConnections(); updateProps(); pushHistory(); };
      row.appendChild(b);
    });
    propsBody.appendChild(row);
    const tLabel = document.createElement('label'); tLabel.textContent = 'سماكة الخيط'; propsBody.appendChild(tLabel);
    const tSlider = document.createElement('input'); tSlider.type = 'range'; tSlider.min = 1; tSlider.max = 10; tSlider.step = 0.5; tSlider.value = c.width || 2.5; tSlider.className = 'slider';
    tSlider.oninput = () => { c.width = +tSlider.value; renderConnections(); };
    tSlider.onchange = () => { persistConn(c); pushHistory(); };
    propsBody.appendChild(tSlider);
    const optRow = document.createElement('div'); optRow.className = 'line-style-row';
    const dashBtn = document.createElement('button'); dashBtn.type = 'button'; dashBtn.className = 'line-style-btn' + (c.dashed ? ' active' : ''); dashBtn.textContent = 'متقطع';
    dashBtn.onclick = () => { c.dashed = !c.dashed; persistConn(c); renderConnections(); updateProps(); pushHistory(); };
    optRow.appendChild(dashBtn);
    const arrBtn = document.createElement('button'); arrBtn.type = 'button'; arrBtn.className = 'line-style-btn' + (c.arrow ? ' active' : ''); arrBtn.textContent = 'سهم اتجاه';
    arrBtn.onclick = () => { c.arrow = !c.arrow; persistConn(c); renderConnections(); updateProps(); pushHistory(); };
    optRow.appendChild(arrBtn);
    propsBody.appendChild(optRow);
    if (c.shape === 'curve') {
      const hint = document.createElement('p'); hint.className = 'muted'; hint.style.fontSize = '11px';
      hint.textContent = 'اسحب النقطة الدائرية على الخيط لتغيير انحناءه.';
      propsBody.appendChild(hint);
    }
    const delBtn = document.createElement('button'); delBtn.className='btn'; delBtn.style.width='100%'; delBtn.style.background='var(--danger)';
    delBtn.textContent = 'إزالة الربط';
    delBtn.onclick = () => deleteConn(c.id);
    propsBody.appendChild(delBtn);
  } else {
    propsBody.innerHTML = '';
    const lLabel = document.createElement('label'); lLabel.textContent = 'لون الخيط الافتراضي'; propsBody.appendChild(lLabel);
    const colorRow = document.createElement('div'); colorRow.className = 'color-row';
    themeColors().forEach(col => {
      const s = document.createElement('div');
      s.className = 'color-swatch' + ((state.lineColor||'#2f6f5e')===col?' active':'');
      s.style.background = col;
      s.onclick = () => { state.lineColor = col; updateProps(); };
      colorRow.appendChild(s);
    });
    propsBody.appendChild(colorRow);
    const sLabel = document.createElement('label'); sLabel.textContent = 'شكل الخيط الافتراضي'; propsBody.appendChild(sLabel);
    const row = document.createElement('div'); row.className = 'line-style-row';
    ['curve','straight','stepped'].forEach(sh => {
      const b = document.createElement('button');
      b.className = 'line-style-btn' + ((state.lineShape||'curve')===sh?' active':'');
      b.textContent = sh==='curve'?'منحنى': sh==='straight'?'مستقيم':'متدرج';
      b.onclick = () => { state.lineShape = sh; updateProps(); };
      row.appendChild(b);
    });
    propsBody.appendChild(row);
    const dtLabel = document.createElement('label'); dtLabel.textContent = 'سماكة الخيط الافتراضية'; propsBody.appendChild(dtLabel);
    const dtSlider = document.createElement('input'); dtSlider.type = 'range'; dtSlider.min = 1; dtSlider.max = 10; dtSlider.step = 0.5; dtSlider.value = state.lineWidth || 2.5; dtSlider.className = 'slider';
    dtSlider.oninput = () => { state.lineWidth = +dtSlider.value; localStorage.setItem('lineWidth', state.lineWidth); };
    propsBody.appendChild(dtSlider);
    const dOptRow = document.createElement('div'); dOptRow.className = 'line-style-row';
    const dDash = document.createElement('button'); dDash.type = 'button'; dDash.className = 'line-style-btn' + (state.lineDashed ? ' active' : ''); dDash.textContent = 'متقطع';
    dDash.onclick = () => { state.lineDashed = !state.lineDashed; localStorage.setItem('lineDashed', state.lineDashed ? '1' : '0'); updateProps(); };
    dOptRow.appendChild(dDash);
    const dArr = document.createElement('button'); dArr.type = 'button'; dArr.className = 'line-style-btn' + (state.lineArrow ? ' active' : ''); dArr.textContent = 'سهم اتجاه';
    dArr.onclick = () => { state.lineArrow = !state.lineArrow; localStorage.setItem('lineArrow', state.lineArrow ? '1' : '0'); updateProps(); };
    dOptRow.appendChild(dArr);
    propsBody.appendChild(dOptRow);
  }
}

function isDarkColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const v = parseInt(m[1], 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 140;
}
function applyNoteLook(n, el) {
  if (!el) return;
  const isDefault = !n.color || n.color === '#fffdf7' || n.color === '#ffffff';
  const themeDark = state.theme === 'dark';
  const bg = isDefault ? (themeDark ? '#26262d' : '#fffdf7') : n.color;
  const dark = isDefault ? themeDark : isDarkColor(bg);
  const ink = dark ? '#f1efe8' : '#2a241c';
  el.style.background = bg;
  el.style.color = ink;
  el.style.borderColor = dark ? 'rgba(255,255,255,.16)' : 'rgba(0,0,0,.12)';
  const header = el.querySelector('.note-header');
  if (header) {
    header.style.background = dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.05)';
    header.style.borderBottomColor = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.10)';
  }
  const title = el.querySelector('.note-title');
  if (title) title.style.color = ink;
  const body = el.querySelector('.note-body');
  if (body) {
    body.style.fontFamily = n.font || 'Tahoma';
    body.style.fontSize = (n.fontSize || 14) + 'px';
    body.style.color = ink;
  }
}

function applyFont(n) {
  const el = notesLayer.querySelector('[data-id="'+n.id+'"]');
  if (!el) return;
  const body = el.querySelector('.note-body');
  if (body) { body.style.fontFamily = n.font; body.style.fontSize = (n.fontSize||14)+'px'; }
  const title = el.querySelector('.note-title');
  if (title) title.style.fontFamily = n.font;
}

function updateSizeSliders() { /* sliders now in props panel */ }
function updateNoteNumBadge(n) {
  const el = notesLayer.querySelector('[data-id="'+n.id+'"]');
  if (!el) return;
  const header = el.querySelector('.note-header');
  if (!header) return;
  let b = header.querySelector('.note-num');
  const has = n.num != null && String(n.num).trim() !== '';
  if (!has && !state.numbering) { if (b) b.remove(); return; }
  if (!b) {
    b = document.createElement('span'); b.className = 'note-num';
    const title = header.querySelector('.note-title');
    header.insertBefore(b, title || null);
  }
  if (has) { b.textContent = n.num; }
  else { const i = notesOnPage().findIndex(x => x.id === n.id); b.textContent = i + 1; }
}

function duplicateNote(n) {
  const copy = JSON.parse(JSON.stringify(n));
  copy.id = uid(); copy.x += 20; copy.y += 20; copy.title = (copy.title||'') + ' (نسخة)';
  state.notes.push(copy); persistNote(copy); renderNotes(); selectNote(copy.id); pushHistory(); toast('نُسخت');
}

// ---------- Drawing on canvas note ----------
const BRUSH_LIGHT = ['#2a241c','#8a3a2a','#a06a1a','#2f6f5e','#2f5f9e','#6a3f8a','#666666'];
const BRUSH_DARK = ['#f1efe8','#ff8a75','#ffd166','#6fe0b0','#7ab8ff','#c79bff','#bdbdbd'];
function brushColors() { return state.theme === 'dark' ? BRUSH_DARK : BRUSH_LIGHT; }
function brushStrokeColor() {
  const c = state.brushColor || (state.theme === 'dark' ? '#f1efe8' : '#2a241c');
  if (state.theme !== 'dark') return c;
  const m = /^#?([0-9a-f]{6})$/i.exec(c);
  if (!m) return '#000';
  const v = parseInt(m[1], 16);
  const comp = ch => Math.max(0, Math.min(255, Math.round((214.2 - ch) / 0.68)));
  return `rgb(${comp((v>>16)&255)},${comp((v>>8)&255)},${comp(v&255)})`;
}
function pushDrawHistory(n, canvasEl) {
  if (!n._du) n._du = [];
  n._du.push(canvasEl.toDataURL('image/png'));
  if (n._du.length > 30) n._du.shift();
  n._dr = [];
}
function applyDrawSnapshot(n, el, data) {
  const ctx = el.getContext('2d');
  const img = new Image();
  img.onload = () => {
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.drawImage(img, 0, 0, el.width, el.height);
    ctx.restore();
  };
  img.src = data;
  state.drawings[n.id] = data;
  put('drawings', { pageId: n.id, data });
}
function noteDrawCanvas(n) { return notesLayer.querySelector('[data-id="'+n.id+'"] canvas.draw-canvas'); }
function undoDraw(n) {
  const el = noteDrawCanvas(n);
  if (!el || !n._du || !n._du.length) { toast('لا يوجد ما يمكن التراجع عنه'); return; }
  if (!n._dr) n._dr = [];
  n._dr.push(el.toDataURL('image/png'));
  applyDrawSnapshot(n, el, n._du.pop());
}
function redoDraw(n) {
  const el = noteDrawCanvas(n);
  if (!el || !n._dr || !n._dr.length) { toast('لا يوجد ما يمكن إعادته'); return; }
  if (!n._du) n._du = [];
  n._du.push(el.toDataURL('image/png'));
  applyDrawSnapshot(n, el, n._dr.pop());
}
function enableDrawOnCanvas(canvasEl, note) {
  const ctx = canvasEl.getContext('2d');
  let drawing = false, last = null, erasing = false;
  canvasEl.style.cursor = state.eraser ? 'cell' : 'crosshair';
  function loadSaved() {
    if (!state.drawings[note.id]) return;
    const img = new Image();
    img.onload = () => { ctx.clearRect(0, 0, canvasEl.width, canvasEl.height); ctx.drawImage(img, 0, 0, canvasEl.width, canvasEl.height); };
    img.src = state.drawings[note.id];
  }
  function setup() {
    const r = canvasEl.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (canvasEl.width === w && canvasEl.height === h) return;
    canvasEl.width = w; canvasEl.height = h;
    loadSaved();
  }
  requestAnimationFrame(setup);
  // start drawing: map pointer to canvas pixels and match backing to display size
  const getPos = e => {
    const r = canvasEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, r };
  };
  const syncTransform = () => {
    const r = canvasEl.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (canvasEl.width !== w || canvasEl.height !== h) {
      canvasEl.width = w; canvasEl.height = h; loadSaved();
    }
    ctx.setTransform(canvasEl.width / r.width, 0, 0, canvasEl.height / r.height, 0, 0);
  };
  canvasEl.addEventListener('mousedown', e => {
    if (note.locked) return;
    e.preventDefault();
    syncTransform();
    pushDrawHistory(note, canvasEl);
    erasing = !!state.eraser;
    drawing = true; last = getPos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y);
  });
  canvasEl.addEventListener('mousemove', e => {
    if (!drawing) return;
    syncTransform();
    const p = getPos(e);
    ctx.globalCompositeOperation = erasing ? 'destination-out' : 'source-over';
    ctx.strokeStyle = erasing ? '#000' : brushStrokeColor();
    ctx.lineWidth = erasing ? 18 : (state.brushSize || 3); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p;
  });
  const stop = () => {
    if (!drawing) return; drawing = false;
    ctx.globalCompositeOperation = 'source-over';
    const data = canvasEl.toDataURL('image/png');
    state.drawings[note.id] = data;
    put('drawings', { pageId: note.id, data });
  };
  canvasEl.addEventListener('mouseup', stop);
  canvasEl.addEventListener('mouseleave', stop);
}

// ---------- Context menu ----------
function openCtxMenu(e, type, id) {
  ctxMenu.innerHTML = '';
  const items = [];
  if (type === 'canvas') {
    const cr = canvas.getBoundingClientRect();
    const cx = (e.clientX - cr.left) / state.zoom;
    const cy = (e.clientY - cr.top) / state.zoom;
    items.push({ label: 'ملاحظة نص', icon: 'ic-note', action: () => createNote('text', cx - 110, cy - 70) });
    items.push({ label: 'رسم', icon: 'ic-pen', action: () => createNote('draw', cx - 110, cy - 70) });
    items.push({ label: 'ملاحظة صوتية', icon: 'ic-mic', action: () => createVoiceNote(e) });
    items.push({ label: 'صورة', icon: 'ic-image', action: () => createImageNote(e) });
    items.push({ label: 'ملف', icon: 'ic-file', action: () => createFileNote(e, false) });
    items.push({ label: 'مجلد', icon: 'ic-folder', action: () => createFileNote(e, true) });
  } else if (type === 'note') {
    const n = state.notes.find(x=>x.id===id);
    items.push({ label: 'ربط بخيط', icon: 'ic-link', action: () => {
      state.pendingConnect = id;
      const el = notesLayer.querySelector('[data-id="'+id+'"]');
      const r = el.getBoundingClientRect();
      n._anchor = { rx: clamp((e.clientX - r.left)/r.width, .05, .95), ry: clamp((e.clientY - r.top)/r.height, .05, .95) };
      canvasWrap.style.cursor = 'crosshair';
      toast('انقر على الملاحظة الهدف للربط');
    }});
    items.push({ label: 'إزالة الروابط', icon: 'ic-link', action: () => removeNoteConnections(id) });
    items.push({ label: 'نسخ', icon: 'ic-dup', action: () => duplicateNote(n) });
    items.push({ label: 'إلى الأمام', icon: 'ic-front', action: () => bringToFront(id) });
    items.push({ label: 'تحديد منجز', icon: 'ic-done', action: () => { n.done = !n.done; persistNote(n); renderNotes(); pushHistory(); } });
    items.push({ label: 'حذف', icon: 'ic-trash', danger: true, action: () => deleteNote(id) });
  } else if (type === 'conn') {
    const c = state.connections.find(x=>x.id===id);
    items.push({ label: 'لون الخيط', icon: 'ic-note', action: () => { selectConn(id); toast('اختر اللون من اللوحة'); } });
    items.push({ label: 'إزالة الربط', icon: 'ic-trash', danger: true, action: () => deleteConn(id) });
  }
  items.forEach(it => {
    const el = document.createElement('div');
    el.className = 'ctx-item' + (it.danger?' danger':'');
    el.innerHTML = `<svg class="ic"><use href="#${it.icon}"/></svg> ${it.label}`;
    el.onclick = () => { hideCtxMenu(); it.action(); };
    ctxMenu.appendChild(el);
  });
  // position
  ctxMenu.hidden = false;
  const x = Math.min(e.clientX, window.innerWidth - 200);
  const y = Math.min(e.clientY, window.innerHeight - 260);
  ctxMenu.style.left = x + 'px';
  ctxMenu.style.top = y + 'px';
}
function hideCtxMenu() { ctxMenu.hidden = true; }
document.addEventListener('click', e => { if (window.__blockCtxHide) return; if (!ctxMenu.contains(e.target)) hideCtxMenu(); });
document.addEventListener('contextmenu', e => {
  // canvas background
  if (e.target === canvas || e.target === canvasWrap || e.target.classList.contains('notes-layer') || e.target === stringsSvg) {
    e.preventDefault();
    openCtxMenu(e, 'canvas', null);
  }
});

function snap(v) { return v; }
function clamp(v,a,b){ return Math.max(a, Math.min(b, v)); }

function bringToFront(id) {
  const n = state.notes.find(x=>x.id===id);
  if (!n) return;
  // move to end of array (render order) — notes-layer order
  state.notes = state.notes.filter(x=>x.id!==id).concat(n);
  renderNotes(); pushHistory();
}

// ---------- Create helpers for voice/image/file ----------
function createVoiceNote(e) {
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / state.zoom - 130;
  const y = (e.clientY - rect.top) / state.zoom - 55;
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('التسجيل غير مدعوم'); createNote('voice', x, y); return; }
  const n = createNote('voice', x, y);
  // start recording
  navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
    const rec = new MediaRecorder(stream);
    const chunks = [];
    let tick = null, limitTimer = null;
    rec.ondataavailable = ev => { if (ev.data.size > 0) chunks.push(ev.data); };
    rec.onstop = () => {
      clearInterval(tick); clearTimeout(limitTimer);
      const blob = new Blob(chunks, { type: 'audio/webm' });
      const url = URL.createObjectURL(blob);
      n.src = url; n.duration = Math.round((Date.now()-start)/1000);
      persistNote(n); renderNotes(); pushHistory(); toast('تم التسجيل');
      stream.getTracks().forEach(t=>t.stop());
    };
    const start = Date.now();
    rec.start();
    // show stop button + timer inside the note
    const el = notesLayer.querySelector('[data-id="'+n.id+'"]');
    const body = el && el.querySelector('.note-body');
    if (body) {
      body.innerHTML = '';
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn rec-stop'; btn.textContent = 'إيقاف التسجيل';
      btn.onclick = () => { if (rec.state === 'recording') rec.stop(); };
      body.appendChild(btn);
      const timer = document.createElement('div'); timer.className = 'rec-timer'; timer.textContent = '0:00';
      body.appendChild(timer);
      tick = setInterval(() => {
        const s = Math.floor((Date.now()-start)/1000);
        timer.textContent = Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
      }, 250);
    }
    toast('جارٍ التسجيل… اضغط لإيقاف التسجيل');
    limitTimer = setTimeout(() => {
      if (rec.state === 'recording') rec.stop();
    }, 600000);
  }).catch(() => { toast('تعذر الوصول للميكروفون'); });
}
function createImageNote(e) {
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / state.zoom - 120;
  const y = (e.clientY - rect.top) / state.zoom - 90;
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*';
  input.onchange = () => {
    const file = input.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 320; const scale = Math.min(1, maxW / img.width);
        const w = Math.round(img.width * scale); const h = Math.round(img.height * scale);
        createNote('image', x, y, { src: reader.result, w, h });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };
  input.click();
}
function createFileNote(e, isFolder) {
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) / state.zoom - 110;
  const y = (e.clientY - rect.top) / state.zoom - 45;
  const input = document.createElement('input');
  input.type = 'file';
  if (isFolder) input.setAttribute('webkitdirectory', '');
  input.onchange = () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const n = createNote('file', x, y, { fileName: files[0].name + (files.length>1 ? ' (+' + (files.length-1) + ')' : ''), folder: isFolder });
    // store object URLs? Use names only; for first file create URL
    if (files[0]) n.fileUrl = URL.createObjectURL(files[0]);
    persistNote(n); renderNotes();
  };
  input.click();
}

// ---------- Zoom / pan ----------
function applyTransform() {
  canvas.style.transform = `scale(${state.zoom}) translate(${state.panX}px, ${state.panY}px)`;
  $('statusZoom') && ($('statusZoom').textContent = 'تكبير: ' + Math.round(state.zoom*100) + '%');
}
$('zoomInBtn').onclick = () => { state.zoom = Math.min(2.5, state.zoom + 0.1); applyTransform(); };
$('zoomOutBtn').onclick = () => { state.zoom = Math.max(0.4, state.zoom - 0.1); applyTransform(); };
$('zoomResetBtn').onclick = () => { state.zoom = 1; state.panX = 0; state.panY = 0; applyTransform(); };
if ($('numBtn')) {
  $('numBtn').classList.toggle('active', state.numbering);
  $('numBtn').onclick = () => {
    state.numbering = !state.numbering;
    localStorage.setItem('numbering', state.numbering ? '1' : '0');
    $('numBtn').classList.toggle('active', state.numbering);
    renderNotes();
  };
}
// click on empty space: clear selection / drag to pan
let panning = null;
canvasWrap.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  if (e.target.closest && (e.target.closest('.note') || e.target.closest('.string-line') || e.target.closest('.trash-bin'))) return;
  panning = { startX: e.clientX, startY: e.clientY, origPanX: state.panX, origPanY: state.panY, moved: false };
  canvasWrap.style.cursor = 'grabbing';
});
document.addEventListener('mousemove', e => {
  if (!panning) return;
  const dx = (e.clientX - panning.startX) / state.zoom;
  const dy = (e.clientY - panning.startY) / state.zoom;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) panning.moved = true;
  state.panX = panning.origPanX + dx;
  state.panY = panning.origPanY + dy;
  applyTransform();
});
document.addEventListener('mouseup', e => {
  if (!panning) return;
  const wasMoved = panning.moved;
  panning = null;
  canvasWrap.style.cursor = '';
  if (!wasMoved) {
    if (state.selectedNoteId || state.selectedConnId) {
      state.selectedNoteId = null; state.selectedConnId = null;
      notesLayer.querySelectorAll('.note.selected').forEach(el => el.classList.remove('selected'));
      renderConnections(); updateProps();
      document.body.classList.toggle('note-selected', false);
      document.body.classList.remove('props-open');
    }
  }
});
canvasWrap.addEventListener('wheel', e => {
  if (e.target.closest && e.target.closest('.note-body[contenteditable="true"]') && !e.ctrlKey) return;
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  state.zoom = Math.min(2.5, Math.max(0.4, +(state.zoom * factor).toFixed(3)));
  applyTransform();
}, { passive: false });

// ---------- Counts ----------
function updateCounts() {
  const n = notesOnPage().length;
  const c = connsOnPage().length;
  $('statusCount').textContent = n + ' ملاحظة · ' + c + ' خيط';
}

// ---------- Render all ----------
function renderAll() {
  renderPageTabs();
  renderNotes();
  renderConnections();
  applyTransform();
  updateProps();
  updateSizeSliders();
  updateCounts();
  // drawing overlay restore not needed (per-note canvases)
}

// ---------- Search ----------
$('searchInput').addEventListener('input', e => { state.searchQuery = e.target.value; renderNotes(); });

// ---------- Keyboard shortcuts ----------
document.addEventListener('keydown', e => {
  const tag = e.target && e.target.tagName;
  if (e.target && e.target.isContentEditable) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  // typing in any field or the assistant chat: do not run shortcuts
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 'z') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.ctrlKey && k === 's') { e.preventDefault(); exportData(); return; }
  if (e.ctrlKey && k === 'n') { e.preventDefault(); $('addPageBtn').click(); return; }
  if (k === 'escape') { state.pendingConnect = null; canvasWrap.style.cursor = ''; hideCtxMenu(); return; }
  if (k === 'delete' || k === 'backspace') {
    if (state.selectedNoteId) deleteNote(state.selectedNoteId);
    else if (state.selectedConnId) deleteConn(state.selectedConnId);
    return;
  }
  if (k === ' ') { e.preventDefault();
    const n = state.notes.find(x=>x.id===state.selectedNoteId);
    if (n) { n.done = !n.done; persistNote(n); renderNotes(); updateProps(); pushHistory(); }
    return;
  }
  if (k === '+' || k === '=') { $('zoomInBtn').click(); return; }
  if (k === '-') { $('zoomOutBtn').click(); return; }
  if (k === '0') { $('zoomResetBtn').click(); return; }
  if (k === '?') { $('helpModal').hidden = false; return; }
  if (k === 'v') { state.tool = 'select'; }
  if (k === 'd') { state.tool = 'draw'; }
});

// ---------- Print / PDF ----------
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function buildPrintHTML() {
  const page = state.pages.find(p => p.id === state.currentPageId) || { name: 'صفحة' };
  const notes = notesOnPage();
  const conns = connsOnPage();
  const padding = 40;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (notes.length) {
    notes.forEach(n => {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w); maxY = Math.max(maxY, n.y + n.h);
    });
  } else { minX = 0; minY = 0; maxX = 800; maxY = 500; }
  minX -= padding; minY -= padding; maxX += padding; maxY += padding;
  const bw = maxX - minX, bh = maxY - minY;
  const scale = Math.min(1040 / bw, 700 / bh, 1.4);
  let notesHtml = '';
  notes.forEach(n => {
    const isDefault = !n.color || n.color === '#fffdf7' || n.color === '#ffffff';
    const bg = isDefault ? '#fffdf7' : n.color;
    const dark = isDarkColor(bg);
    const ink = dark ? '#f1efe8' : '#2a241c';
    const title = escapeHtml(n.title || (n.type==='draw'?'رسم': n.type==='voice'?'صوت': n.type==='image'?'صورة': n.type==='file'?'ملف':'ملاحظة'));
    let content = '';
    if (n.type === 'text' || n.type === 'note') content = '<div class="ntext">' + escapeHtml(n.body || '') + '</div>';
    else if (n.type === 'draw') content = state.drawings[n.id] ? `<img class="nimg" src="${state.drawings[n.id]}" alt="">` : '';
    else if (n.type === 'image') content = n.src ? `<img class="nimg" src="${n.src}" alt="">` : '';
    else if (n.type === 'voice') content = '<div class="ntext">' + (n.duration ? ('تسجيل صوتي (' + n.duration + ' ثانية)') : 'تسجيل صوتي') + '</div>';
    else if (n.type === 'file') content = '<div class="ntext">' + escapeHtml(n.fileName || 'ملف') + '</div>';
    notesHtml += `<div class="n" style="left:${n.x - minX}px;top:${n.y - minY}px;width:${n.w}px;height:${n.h}px;background:${bg};color:${ink};border-color:${dark?'rgba(255,255,255,.2)':'rgba(0,0,0,.15)'}">`
      + `<div class="nh" style="background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.05)'};color:${ink}">${title}</div>`
      + `<div class="nb">${content}</div></div>`;
  });
  let pathsHtml = '';
  conns.forEach(c => {
    const g = connGeometry(c);
    if (!g) return;
    const col = c.color || '#2f6f5e';
    const w = c.width || 2.5;
    const dash = c.dashed ? ` stroke-dasharray="${Math.max(4,w*2)} ${Math.max(4,w*2.5)}"` : '';
    if (c.arrow) {
      let ax, ay;
      if (c.shape === 'stepped') { ax = g.mx; ay = g.ty; }
      else if (c.shape === 'curve' && g.ctrl) { ax = g.ctrl.x; ay = g.ctrl.y; }
      else { ax = g.fx; ay = g.fy; }
      pathsHtml += `<polygon points="${arrowPoints(ax, ay, g.tx, g.ty, 8 + w*2)}" fill="${col}"/>`;
    }
    pathsHtml += `<path d="${g.pathD}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round"${dash}/>`;
  });
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(page.name)}</title>
<style>
  * { box-sizing: border-box; }
  @page { size: A4 landscape; margin: 8mm; }
  body { margin: 0; font-family: 'Noto Naskh Arabic', 'Tahoma', 'Segoe UI', Arial, sans-serif; background: #fff; color: #2a241c; }
  .sheet { position: relative; transform-origin: top right; transform: scale(${scale}); width: ${bw}px; height: ${bh}px; margin: 0 auto; }
  .n { position: absolute; border: 1px solid rgba(0,0,0,.15); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; page-break-inside: avoid; }
  .nh { padding: 6px 10px; font-size: 13px; font-weight: 700; border-bottom: 1px solid rgba(0,0,0,.1); }
  .nb { flex: 1; padding: 8px 10px; font-size: 14px; overflow: hidden; }
  .ntext { white-space: pre-wrap; word-break: break-word; line-height: 1.5; }
  .nimg { max-width: 100%; max-height: 100%; display: block; margin: 0 auto; }
  svg.conns { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
  .empty { text-align: center; padding: 40px; color: #888; font-size: 16px; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head><body>
  <div class="sheet">
    <svg class="conns" viewBox="0 0 ${bw} ${bh}" preserveAspectRatio="none"><g transform="translate(${-minX},${-minY})">${pathsHtml}</g></svg>
    ${notesHtml}
  </div>
  ${notes.length ? '' : '<div class="empty">لا توجد ملاحظات في هذه الصفحة.</div>'}
</body></html>`;
}
function printCurrentPage() {
  const html = buildPrintHTML();
  const w = window.open('', '_blank');
  if (!w) { toast('المتصفح منع فتح نافذة الطباعة'); return; }
  w.document.open(); w.document.write(html); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 400);
}

// ---------- Export / Import ----------
function exportData() {
  const data = { pages: state.pages, notes: state.notes, connections: state.connections, drawings: state.drawings, exportedAt: new Date().toISOString() };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'paper-notes-export.json'; a.click();
  URL.revokeObjectURL(url); toast('تم التصدير');
}
$('exportBtn').onclick = exportData;
if ($('printBtn')) $('printBtn').onclick = printCurrentPage;
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = e => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const o = JSON.parse(reader.result);
      if (o.pages) state.pages = o.pages;
      if (o.notes) state.notes = o.notes;
      if (o.connections) state.connections = o.connections;
      if (o.drawings) state.drawings = o.drawings;
      await persistAll();
      renderAll(); pushHistory(); toast('تم الاستيراد');
    } catch (err) { toast('ملف غير صالح'); }
  };
  reader.readAsText(file);
  e.target.value = '';
};

// ---------- Help modal ----------
$('helpBtn').onclick = () => { $('helpModal').hidden = false; };
$('closeHelpBtn').onclick = () => { $('helpModal').hidden = true; };

// ---------- Rail tool buttons ----------
document.querySelectorAll('.rail-btn[data-tool]').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('.rail-btn[data-tool]').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
    state.tool = b.dataset.tool;
    if (state.tool === 'draw') toast('وضع الرسم: انقر على الورق لإضافة لوحة، أو انقر على ملاحظتين لربطهما');
  };
});

// ---------- Assistant ----------
const ASST_STORE = 'assistantSettings';
const asstChat = []; // { role, content } for the API
function asstSettings() {
  try { return JSON.parse(localStorage.getItem(ASST_STORE)) || {}; } catch (e) { return {}; }
}
function asstDefaults() {
  return (typeof window !== 'undefined' && window.ASSISTANT_CONFIG) || {};
}
function asstAdd(role, text) {
  const box = $('assistantMsgs');
  const m = document.createElement('div');
  m.className = 'asst-msg ' + role;
  m.textContent = text;
  box.appendChild(m);
  box.scrollTop = box.scrollHeight;
  return m;
}
function asstContext() {
  const page = state.pages.find(p => p.id === state.currentPageId);
  const lines = [];
  lines.push('الصفحة الحالية: ' + (page ? page.name : '') + ' [id:' + (page ? page.id : '') + ']');
  lines.push('الصفحات: ' + state.pages.map(p => p.name + ' [id:' + p.id + ']' + (p.id === state.currentPageId ? ' (الحالية)' : '')).join(' | '));
  lines.push('الملاحظات في الصفحة الحالية (id | # | النوع | العنوان | النص):');
  notesOnPage().slice(0, 40).forEach((n, i) => {
    const num = n.num != null ? n.num : (i + 1);
    const body = (n.type === 'draw' ? '[لوحة رسم]' : (n.body || '')).trim().slice(0, 220);
    lines.push('[' + n.id + '] #' + num + ' | ' + n.type + ' | ' + (n.title || '') + (n.done ? ' | منجزة' : '') + (n.locked ? ' | مقفلة' : '') + (body ? ' | ' + body : ''));
  });
  const conns = connsOnPage();
  if (conns.length) {
    lines.push('الخيوط في الصفحة الحالية (id | من -> إلى):');
    conns.slice(0, 30).forEach(c => lines.push('[' + c.id + '] ' + c.fromNoteId + ' -> ' + c.toNoteId + (c.dashed ? ' | متقطع' : '') + (c.arrow ? ' | سهم' : '')));
  }
  const sel = state.notes.find(x => x.id === state.selectedNoteId);
  if (sel) lines.push('الملاحظة المحددة: [' + sel.id + '] ' + (sel.title || '') + (sel.body ? ' — ' + sel.body.slice(0, 600) : ''));
  lines.push('المظهر: ' + (state.theme === 'dark' ? 'أسود' : 'فاتح') + ' | التكبير: ' + state.zoom + ' | الترقيم: ' + (state.numbering ? 'مفعّل' : 'معطّل'));
  lines.push('التاريخ: ' + new Date().toLocaleDateString('ar'));
  return lines.join('\n');
}

// ---------- Assistant: app control actions ----------
function asstNoteRef(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const byId = state.notes.find(n => n.id === s);
  if (byId) return byId;
  const m = /^#?(\d+)$/.exec(s);
  if (m) {
    const list = notesOnPage();
    return list.find(n => n.num != null && String(n.num).trim() === m[1]) || list[+m[1] - 1] || null;
  }
  return notesOnPage().find(n => (n.title || '').trim() === s) || null;
}
function asstPageRef(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  return state.pages.find(p => p.id === s) || state.pages.find(p => (p.name || '').trim() === s) || null;
}
function asstRunAction(a) {
  const t = a && a.type;
  switch (t) {
    case 'create_note': {
      const ex = {};
      if (a.title != null) ex.title = String(a.title);
      if (a.body != null) ex.body = String(a.body);
      if (a.color) ex.color = String(a.color);
      if (+a.w) ex.w = +a.w;
      if (+a.h) ex.h = +a.h;
      if (+a.fontSize) ex.fontSize = +a.fontSize;
      const x = typeof a.x === 'number' ? a.x : 120 + Math.round(Math.random() * 180);
      const y = typeof a.y === 'number' ? a.y : 90 + Math.round(Math.random() * 160);
      const n = createNote('text', x, y, ex);
      return 'أُنشئت ملاحظة «' + (n.title || (n.body || '').slice(0, 24) || 'جديدة') + '» [' + n.id + ']';
    }
    case 'create_draw': {
      const ex = {};
      if (a.title != null) ex.title = String(a.title);
      if (+a.w) ex.w = +a.w;
      if (+a.h) ex.h = +a.h;
      const x = typeof a.x === 'number' ? a.x : 140 + Math.round(Math.random() * 160);
      const y = typeof a.y === 'number' ? a.y : 100 + Math.round(Math.random() * 140);
      const n = createNote('draw', x, y, ex);
      return 'أُنشئت لوحة رسم [' + n.id + ']';
    }
    case 'update_note': {
      const n = asstNoteRef(a.id != null ? a.id : a.note);
      if (!n) return 'لم أجد الملاحظة: ' + (a.id != null ? a.id : a.note);
      if (a.title != null) n.title = String(a.title);
      if (a.body != null) n.body = String(a.body);
      if ('num' in a) n.num = (a.num === null || String(a.num).trim() === '') ? null : String(a.num).trim();
      if (a.color != null) n.color = String(a.color);
      if (+a.w) n.w = +a.w;
      if (+a.h) n.h = +a.h;
      if (typeof a.x === 'number') n.x = a.x;
      if (typeof a.y === 'number') n.y = a.y;
      if (a.font != null) n.font = String(a.font);
      if (+a.fontSize) n.fontSize = +a.fontSize;
      if (typeof a.done === 'boolean') n.done = a.done;
      if (typeof a.locked === 'boolean') n.locked = a.locked;
      persistNote(n);
      return 'عُدّلت الملاحظة «' + (n.title || n.id) + '»';
    }
    case 'delete_note': {
      const n = asstNoteRef(a.id != null ? a.id : a.note);
      if (!n) return 'لم أجد الملاحظة: ' + (a.id != null ? a.id : a.note);
      const label = n.title || n.body || n.id;
      deleteNote(n.id);
      return 'حُذفت الملاحظة «' + label + '»';
    }
    case 'connect_notes': {
      const from = asstNoteRef(a.from != null ? a.from : a.fromId);
      const to = asstNoteRef(a.to != null ? a.to : a.toId);
      if (!from || !to) return 'لم أجد إحدى الملاحظتين للربط';
      if (from.id === to.id) return 'لا يمكن ربط ملاحظة بنفسها';
      const dx = to.x - from.x;
      const conn = { id: uid(), pageId: state.currentPageId, fromNoteId: from.id, toNoteId: to.id,
        fromAnchor: dx >= 0 ? { rx: 1, ry: .5 } : { rx: 0, ry: .5 },
        toAnchor: dx >= 0 ? { rx: 0, ry: .5 } : { rx: 1, ry: .5 },
        color: a.color || state.lineColor || '#2f6f5e', shape: (function(s){ s=String(s||'').toLowerCase(); if(s==='curved'||s==='curve')return'curve'; if(s==='straight'||s==='line')return'straight'; if(s==='stepped'||s==='step'||s==='stair')return'stepped'; return state.lineShape||'curve'; })(a.shape),
        width: +a.width || state.lineWidth || 2.5, dashed: !!a.dashed, arrow: !!a.arrow };
      state.connections.push(conn); persistConn(conn);
      return 'رُبطت «' + (from.title || from.id) + '» بـ «' + (to.title || to.id) + '» [' + conn.id + ']';
    }
    case 'update_connection': {
      const c = state.connections.find(x => x.id === String(a.id || ''));
      if (!c) return 'لم أجد الخيط: ' + a.id;
      if (a.color != null) c.color = String(a.color);
      if (a.shape) { const s=String(a.shape).toLowerCase(); const m=s==='curved'||s==='curve'?'curve':(s==='straight'||s==='line'?'straight':(s==='stepped'||s==='step'||s==='stair'?'stepped':null)); if(m) c.shape=m; }
      if (+a.width) c.width = Math.min(12, Math.max(1, +a.width));
      if (typeof a.dashed === 'boolean') c.dashed = a.dashed;
      if (typeof a.arrow === 'boolean') c.arrow = a.arrow;
      persistConn(c);
      return 'عُدّل الخيط';
    }
    case 'delete_connection': {
      const c = state.connections.find(x => x.id === String(a.id || ''));
      if (!c) return 'لم أجد الخيط: ' + a.id;
      deleteConn(c.id);
      return 'حُذف الخيط';
    }
    case 'clear_drawing': {
      const n = asstNoteRef(a.id != null ? a.id : a.note);
      if (!n) return 'لم أجد لوحة الرسم';
      delete state.drawings[n.id]; del('drawings', n.id); n._du = []; n._dr = [];
      return 'مُسح رسم «' + (n.title || n.id) + '»';
    }
    case 'add_page': {
      const id = 'p_' + Math.random().toString(36).slice(2, 8);
      const p = { id, name: (a.name && String(a.name).trim()) || ('صفحة ' + (state.pages.length + 1)), order: state.pages.length };
      state.pages.push(p); state.currentPageId = id; persistPage(p);
      return 'أُنشئت صفحة «' + p.name + '» [' + id + ']';
    }
    case 'switch_page': {
      const p = asstPageRef(a.page != null ? a.page : a.id);
      if (!p) return 'لم أجد الصفحة: ' + (a.page != null ? a.page : a.id);
      state.currentPageId = p.id; state.selectedNoteId = null; state.selectedConnId = null;
      return 'فُتحت صفحة «' + p.name + '»';
    }
    case 'rename_page': {
      const p = asstPageRef(a.page != null ? a.page : a.id);
      if (!p) return 'لم أجد الصفحة';
      const nm = String(a.name || '').trim();
      if (!nm) return 'الاسم فارغ';
      p.name = nm; persistPage(p);
      return 'سُمّيت الصفحة «' + nm + '»';
    }
    case 'delete_page': {
      const p = asstPageRef(a.page != null ? a.page : a.id);
      if (!p) return 'لم أجد الصفحة';
      if (state.pages.length <= 1) return 'لا يمكن حذف آخر صفحة';
      const nm = p.name; deletePage(p);
      return 'حُذفت صفحة «' + nm + '»';
    }
    case 'set_theme': {
      const th = a.theme === 'dark' ? 'dark' : 'light';
      if (state.theme !== th) { state.theme = th; localStorage.setItem('theme', th); applyTheme(); }
      return 'المظهر: ' + (th === 'dark' ? 'أسود' : 'فاتح');
    }
    case 'set_zoom': {
      state.zoom = Math.min(2.5, Math.max(0.4, +a.zoom || 1));
      return 'التكبير: ' + Math.round(state.zoom * 100) + '%';
    }
    case 'toggle_numbering': {
      state.numbering = typeof a.on === 'boolean' ? a.on : !state.numbering;
      localStorage.setItem('numbering', state.numbering ? '1' : '0');
      const b = $('numBtn'); if (b) b.classList.toggle('active', state.numbering);
      return 'الترقيم: ' + (state.numbering ? 'مفعّل' : 'معطّل');
    }
    case 'search': {
      state.searchQuery = a.query == null ? '' : String(a.query);
      const si = $('searchInput'); if (si) si.value = state.searchQuery;
      return state.searchQuery ? 'بحث عن «' + state.searchQuery + '»' : 'أُلغي البحث';
    }
    case 'select_note': {
      const n = asstNoteRef(a.id != null ? a.id : a.note);
      if (!n) return 'لم أجد الملاحظة';
      selectNote(n.id);
      return 'حُددت الملاحظة «' + (n.title || n.id) + '»';
    }
    case 'set_brush': {
      if (a.color) { state.brushColor = String(a.color); localStorage.setItem('brushColor', state.brushColor); }
      if (+a.size) { state.brushSize = Math.min(20, Math.max(1, +a.size)); localStorage.setItem('brushSize', state.brushSize); }
      if (typeof a.eraser === 'boolean') state.eraser = a.eraser;
      notesLayer.querySelectorAll('canvas.draw-canvas').forEach(c => c.style.cursor = state.eraser ? 'cell' : 'crosshair');
      return 'أدوات الرسم محدّثة';
    }
    case 'print': { printCurrentPage(); return 'فُتحت نافذة الطباعة'; }
    case 'export': { exportData(); return 'تم تصدير الملف';
    }
    default:
      return 'إجراء غير معروف: ' + t;
  }
}
function asstRunActions(list) {
  const out = [];
  list.forEach(a => {
    try { out.push(asstRunAction(a)); }
    catch (err) { out.push('فشل ' + (a && a.type) + ': ' + ((err && err.message) || err)); }
  });
  try { renderAll(); updateCounts(); pushHistory(); } catch (e) {}
  return out;
}
function asstExtractActions(text) {
  const res = { text: text, actions: [] };
  const toActions = o => {
    if (!o || typeof o !== 'object') return null;
    let a = null;
    if (Array.isArray(o)) a = o;
    else if (Array.isArray(o.actions)) a = o.actions;
    else if (Array.isArray(o.action)) a = o.action;
    else if (typeof o.action === 'object' && o.action) a = [o.action];
    else if (typeof o.type === 'string') a = [o];
    else {
      // support {action_name: {params}} single object
      const ks = Object.keys(o);
      const KNOWN2 = ['create_note','create_draw','update_note','delete_note','connect_notes','update_connection','delete_connection','clear_drawing','add_page','switch_page','rename_page','delete_page','set_theme','set_zoom','toggle_numbering','search','select_note','set_brush','print','export'];
      if (ks.length === 1 && KNOWN2.indexOf(ks[0]) >= 0 && o[ks[0]] && typeof o[ks[0]] === 'object') a = [Object.assign({ type: ks[0] }, o[ks[0]])];
    }
    if (!a) return null;
    const KNOWN = ['create_note','create_draw','update_note','delete_note','connect_notes','update_connection','delete_connection','clear_drawing','add_page','switch_page','rename_page','delete_page','set_theme','set_zoom','toggle_numbering','search','select_note','set_brush','print','export'];
    a = a.map(x => {
      if (!x || typeof x !== 'object') return null;
      if (typeof x.type === 'string') return x;
      // support {action_name: {params}} form
      for (const k of KNOWN) {
        if (x[k] && typeof x[k] === 'object') return Object.assign({ type: k }, x[k]);
      }
      // support {action: {type,...}}
      if (x.action && typeof x.action === 'object' && typeof x.action.type === 'string') return x.action;
      return null;
    }).filter(Boolean);
    return a.length ? a : null;
  };
  const tryParse = s => {
    s = String(s || '').trim();
    if (!s) return null;
    const variants = [s];
    const nl = s.indexOf('\n');
    if (nl > 0 && /^[a-zA-Z]{2,12}\s*$/.test(s.slice(0, nl))) variants.push(s.slice(nl + 1).trim());
    for (const v of variants) {
      try { const p = toActions(JSON.parse(v)); if (p) return p; } catch (e) {}
    }
    return null;
  };
  let found = null, cleaned = text;
  // 1) fenced code blocks with any tag (json, JSON, jsonc, none, spaces)
  const fence = /```[^\n`]*\n?([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(text))) {
    const p = tryParse(m[1]);
    if (p) { found = (found || []).concat(p); cleaned = cleaned.split(m[0]).join('').trim(); }
  }
  // 2) fallback: any brace-balanced JSON object in plain text
  if (!found) {
    let i = 0;
    while (i < text.length) {
      if (text[i] !== '{') { i++; continue; }
      let depth = 0, inStr = false, esc = false, end = -1;
      for (let j = i; j < text.length; j++) {
        const ch = text[j];
        if (inStr) {
          if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = j; break; } }
      }
      if (end < 0) { i++; continue; }
      const slice = text.slice(i, end + 1);
      const p = tryParse(slice);
      if (p) { found = (found || []).concat(p); cleaned = text.split(slice).join('').trim(); i = end + 1; }
      else i = i + 1;
    }
  }
  if (found) { res.actions = found; res.text = cleaned.replace(/```[a-zA-Z]*/g, '').replace(/```/g, '').trim(); }
  return res;
}
async function asstSend(text) {
  asstAdd('user', text);
  asstChat.push({ role: 'user', content: text });
  const s = Object.assign({}, asstDefaults(), asstSettings());
  const base = (s.base || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const key = s.key || '';
  const model = s.model || 'gpt-4o-mini';
  if (!key && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(base)) {
    asstAdd('err', 'أضف مفتاح API من زر الإعدادات (الترس) حتى يعمل المساعد. يمكنك استخدام أي خدمة متوافقة مع OpenAI.');
    return;
  }
  const thinking = asstAdd('bot', '…');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const ACTION_DOC = [
      'أنت «ورقة» مساعد Ben Note. أجب بالعربية بجملة-3 جمل. نفّذ طلب المستخدم فوراً.',
      'أخرج كتلة JSON واحدة في نهاية الرد بهذا الشكل (لا نص بعد JSON):',
      '```json',
      '{"actions":[{"type":"create_note","title":"عنوان","body":"نص"}]}',
      '```',
      'إن كان سؤالاً معرفياً (لخّص/اشرح) فأجب بالنص فقط بلا JSON.',
      '',
      'الإجراءات (استخدم id من السياق أو رقم #N أو عنواناً):',
      'create_note {title?,body?,x?,y?,w?,h?,color?,fontSize?}',
      'create_draw {title?,x?,y?,w?,h?}',
      'update_note {id,title?,body?,num?(نص|null),color?,w?,h?,x?,y?,fontSize?,font?,done?,locked?}',
      'delete_note {id}',
      'connect_notes {from,to,color?,shape?(curve|straight|stepped),width?,dashed?,arrow?}',
      'update_connection {id,color?,shape?,width?(1..12),dashed?,arrow?}',
      'delete_connection {id}',
      'clear_drawing {id}',
      'add_page {name?}',
      'switch_page/rename_page/delete_page {page,name?}',
      'set_theme {theme:light|dark}',
      'set_zoom {zoom:0.4..2.5}',
      'toggle_numbering {on?}',
      'search {query}',
      'select_note {id}',
      'set_brush {color?,size?(1..20),eraser?}',
      'print {}  export {}',
      '',
      'قواعد: استخدم ids من السياق حرفياً. ادمج عدة إجراءات في مصفوفة واحدة. لا تسأل تأكيد. لا ترفض أمراً مدعوماً.',
      'أمثلة: «اجعل #2 منجزة» → update_note {id,done:true}; «لون الخيط أخضر» → color:"#2f6f5e" (hex).',
      '',
      'سياق التطبيق:',
    ].join('\n');
    const sys = ACTION_DOC + '\n' + asstContext();
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { 'Authorization': 'Bearer ' + key } : {}),
      body: JSON.stringify({ model, temperature: 0.1, max_tokens: 4096, messages: [{ role: 'system', content: sys }].concat(asstChat.slice(-10)) })
    });
    const raw = await res.text();
    let data = null; try { data = JSON.parse(raw); } catch (e) {}
    if (!res.ok) {
      const msg = (data && data.error && (data.error.message || data.error)) || ('خطأ ' + res.status);
      throw new Error(String(msg).slice(0, 220));
    }
    const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!out) throw new Error('رد فارغ من الخدمة');
    thinking.remove();
    const rawText = String(out).trim();
    const parsed = asstExtractActions(rawText);
    if (parsed.actions.length) {
      const results = asstRunActions(parsed.actions);
      const head = parsed.text ? parsed.text + '\n\n' : '';
      const reply = head + '✅ ' + results.join('\n✅ ');
      asstAdd('bot', reply);
      asstChat.push({ role: 'assistant', content: reply });
    } else {
      asstAdd('bot', rawText);
      asstChat.push({ role: 'assistant', content: rawText });
    }
  } catch (err) {
    thinking.remove();
    asstChat.pop();
    const em = err.name === 'AbortError' ? 'انتهى وقت الانتظار. تحقق من الاتصال أو الرابط.' : ('تعذر الاتصال بالمساعد: ' + (err.message || 'خطأ'));
    asstAdd('err', em);
  } finally { clearTimeout(timer); }
}
(function initAssistant() {
  const panel = $('assistantPanel'), msgs = $('assistantMsgs'), input = $('assistantInput');
  if (!panel || !msgs) return;
  asstAdd('bot', 'مرحباً! أنا «ورقة»، مساعدك في Ben Note. أُدير التطبيق مباشرة: أُنشئ الملاحظات ولوحات الرسم وأعدّلها وأحذفها، أربط الخيوط، أضيف الصفحات وأبدّلها، أبدّل المظهر وأكبّر الصفحة، أبحث وأطبع وأصدّر. جرّب: «أضف ملاحظة عنوانها مهام اليوم» أو «اجعل المظهر أسود».');
  $('assistantBtn').onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) input.focus(); };
  $('assistantClose').onclick = () => { panel.hidden = true; };
  $('assistantGear').onclick = () => {
    const box = $('assistantSettings');
    box.hidden = !box.hidden;
    if (!box.hidden) { const s = Object.assign({}, asstDefaults(), asstSettings()); $('asstBase').value = s.base || ''; $('asstKey').value = s.key || ''; $('asstModel').value = s.model || ''; }
  };
  const ASST_PRESETS = {
    gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-3.5-flash-lite' },
    openrouter: { base: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
    ollama: { base: 'http://127.0.0.1:11434/v1', model: 'llama3.2', key: '' },
  };
  document.querySelectorAll('.asst-preset').forEach(b => {
    b.onclick = () => {
      const p = ASST_PRESETS[b.dataset.preset]; if (!p) return;
      $('asstBase').value = p.base; $('asstModel').value = p.model;
      if (p.key !== undefined) $('asstKey').value = p.key;
      if (b.dataset.preset === 'gemini') toast('أنشئ مفتاحاً مجانياً من aistudio.google.com/apikey');
      else if (b.dataset.preset === 'openrouter') toast('أنشئ مفتاحاً مجانياً من openrouter.ai/keys');
      else toast('Ollama يعمل محلياً بلا مفتاح');
    };
  });
  $('asstSave').onclick = () => {
    const s = { base: $('asstBase').value.trim(), key: $('asstKey').value.trim(), model: $('asstModel').value.trim() };
    localStorage.setItem(ASST_STORE, JSON.stringify(s));
    $('assistantSettings').hidden = true;
    toast('حُفظت إعدادات المساعد');
  };
  $('assistantForm').onsubmit = e => {
    e.preventDefault();
    const t = input.value.trim(); if (!t) return;
    input.value = '';
    asstSend(t);
  };
})();

// ---------- Touch support (mobile) ----------
(function setupTouch() {
  if (!('ontouchstart' in window) && !(navigator.maxTouchPoints > 0)) return;
  let touchStart = null, touchMoved = false;
  let pinchDist = null, pinchZoom = null;
  let twoFingerStart = null, twoFingerMoved = false;
  function synth(type, t, target) {
    try {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window,
        clientX: t.clientX, clientY: t.clientY, button: 0, buttons: type === 'mouseup' ? 0 : 1 });
      target.dispatchEvent(ev);
    } catch (e) {}
  }
  function cancelLP() { if (window.__lpTimer) { clearTimeout(window.__lpTimer); window.__lpTimer = null; } }
  canvasWrap.addEventListener('touchstart', e => {
    if (e.touches.length === 1) {
      const t = e.touches[0];
      touchStart = { x: t.clientX, y: t.clientY };
      touchMoved = false;
      cancelLP();
      window.__lpTimer = setTimeout(() => {
        window.__lpTimer = null;
        const noteEl = e.target && e.target.closest ? e.target.closest('.note') : null;
        const fake = { clientX: t.clientX, clientY: t.clientY };
        window.__blockCtxHide = true;
        setTimeout(() => { window.__blockCtxHide = false; }, 400);
        if (noteEl && noteEl.dataset && noteEl.dataset.id) openCtxMenu(fake, 'note', noteEl.dataset.id);
        else openCtxMenu(fake, 'canvas', null);
        panning = null; state.drag = null; state._drawDrag = null;
      }, 500);
      synth('mousedown', t, e.target);
      e.preventDefault();
    } else if (e.touches.length === 2) {
      cancelLP();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDist = Math.hypot(dx, dy);
      pinchZoom = state.zoom;
      twoFingerStart = { x: (e.touches[0].clientX + e.touches[1].clientX)/2, y: (e.touches[0].clientY + e.touches[1].clientY)/2, t: Date.now() };
      twoFingerMoved = false;
      e.preventDefault();
    }
  }, { passive: false });
  canvasWrap.addEventListener('touchmove', e => {
    if (e.touches.length === 1) {
      const t = e.touches[0];
      if (touchStart) {
        const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
        if (Math.hypot(dx, dy) > 8) { touchMoved = true; cancelLP(); }
      }
      synth('mousemove', t, document);
      e.preventDefault();
    } else if (e.touches.length === 2 && pinchDist) {
      cancelLP();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const scale = dist / pinchDist;
      if (twoFingerStart) {
        const mx = (e.touches[0].clientX + e.touches[1].clientX)/2;
        const my = (e.touches[0].clientY + e.touches[1].clientY)/2;
        if (Math.hypot(mx - twoFingerStart.x, my - twoFingerStart.y) > 8) twoFingerMoved = true;
        if (Math.abs(scale - 1) > 0.05) twoFingerMoved = true;
      }
      if (twoFingerMoved) {
        state.zoom = Math.min(2.5, Math.max(0.4, +(pinchZoom * scale).toFixed(3)));
        applyTransform();
      }
      e.preventDefault();
    }
  }, { passive: false });
  canvasWrap.addEventListener('touchend', e => {
    cancelLP();
    if (twoFingerStart && !twoFingerMoved && e.touches.length === 0 && (Date.now() - twoFingerStart.t) < 500) {
      const mx = twoFingerStart.x, my = twoFingerStart.y;
      const el = document.elementFromPoint(mx, my);
      const noteEl = el && el.closest ? el.closest('.note') : null;
      const fake = { clientX: mx, clientY: my };
      window.__blockCtxHide = true;
      setTimeout(() => { window.__blockCtxHide = false; }, 400);
      if (noteEl && noteEl.dataset && noteEl.dataset.id) openCtxMenu(fake, 'note', noteEl.dataset.id);
      else openCtxMenu(fake, 'canvas', null);
    }
    const t = (e.changedTouches && e.changedTouches[0]) || (touchStart && { clientX: touchStart.x, clientY: touchStart.y });
    if (t && e.touches.length === 0 && !twoFingerStart) synth('mouseup', t, document);
    touchStart = null; pinchDist = null; twoFingerStart = null; twoFingerMoved = false;
    e.preventDefault();
  }, { passive: false });
  // prevent context menu default on touch
  document.addEventListener('contextmenu', e => { if (e.pointerType === 'touch') e.preventDefault(); }, { passive: false });
})();

// ---------- Collapsible panels (mobile & desktop) ----------
(function setupPanels() {
  const propsToggle = $('propsToggle');
  const railToggle = $('railToggle');
  function setIcon(btn, collapsed) {
    if (!btn) return;
    btn.innerHTML = collapsed
      ? '<svg class="ic"><use href="#ic-plus"/></svg>'
      : '<svg class="ic"><use href="#ic-close"/></svg>';
  }
  function update() {
    setIcon(propsToggle, document.body.classList.contains('props-collapsed'));
    setIcon(railToggle, document.body.classList.contains('rail-collapsed'));
  }
  if (propsToggle) propsToggle.addEventListener('click', () => {
    const c = document.body.classList.toggle('props-collapsed');
    if (!c) document.body.classList.add('props-open'); else document.body.classList.remove('props-open');
    update();
  });
  if (railToggle) railToggle.addEventListener('click', () => {
    document.body.classList.toggle('rail-collapsed');
    update();
  });
  update();
})();

// ---------- Init ----------
(async () => {
  applyTheme();
  try {
    await loadAll();
    pushHistory();
    if (!state.pages.length) {
      const p = { id: 'p1', name: 'صفحة 1', order: 0 };
      state.pages.push(p); state.currentPageId = p.id; await persistPage(p);
    }
    if (!state.currentPageId) state.currentPageId = state.pages[0].id;
    renderAll();
    // optional note from the URL (?note=...) used by desktop launch flags
    try {
      const qs = new URLSearchParams(location.search);
      const surprise = (qs.get('note') || '').trim();
      if (surprise) {
        createNote('text', 140, 110, { body: surprise, w: 240, h: 120 });
        renderAll();
        try { history.replaceState(null, '', location.pathname); } catch (e) {}
      }
    } catch (e) {}
  } catch (err) {
    // never leave the UI dead
    state.pages = state.pages.length ? state.pages : [{ id: 'p1', name: 'صفحة 1', order: 0 }];
    state.currentPageId = state.currentPageId || state.pages[0].id;
    renderAll();
  }
})();
})();
