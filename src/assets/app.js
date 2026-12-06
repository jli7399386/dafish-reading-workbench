/* ============================================================
   大肥鱼看书图文工作台 · 应用逻辑
   ------------------------------------------------------------
   纯本地：书籍解析、翻页排版、编辑保存，全部在设备上完成。
   打包成 APK 后，AndroidBridge 负责读写真实文件、转换编码。
   ============================================================ */
'use strict';
window.onerror = function (msg, src, line) {
  try {
    R.flipping = false;
    Drag.on = false; Drag.pending = false; Drag.moved = false; Drag.L = null;
    $$('.curl-wrap').forEach(function (w) { w.remove(); });
    toast('出错了：' + msg + ' @' + line, 6000);
  } catch (e) {}
};

const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const hasBridge = typeof AndroidBridge !== 'undefined';
const APP_VERSION = '10.15';

/* ---------------- 小工具 ---------------- */
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms || 2000);
}

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const pad2 = n => String(n).padStart(2, '0');
function fmtDate(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate());
}
function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

/* ---------------- 存储（浏览器 IndexedDB / APK 内文件） ---------------- */
const Store = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => {
      const r = indexedDB.open('shufang', 1);
      r.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
      };
      r.onsuccess = e => res(e.target.result);
      r.onerror = () => rej(r.error);
    });
    return this.db;
  },
  async put(book) {
    if (hasBridge) { AndroidBridge.saveBook(JSON.stringify(book)); return; }
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('books', 'readwrite');
      t.objectStore('books').put(book);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  },
  async get(id) {
    if (hasBridge) { try { const j = AndroidBridge.loadBook(id); return j ? JSON.parse(j) : null; } catch (e) { return null; } }
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('books', 'readonly');
      const rq = t.objectStore('books').get(id);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => rej(rq.error);
    });
  },
  async all() {
    if (hasBridge) { try { return JSON.parse(AndroidBridge.listBooks() || '[]'); } catch (e) { return []; } }
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('books', 'readonly');
      const rq = t.objectStore('books').getAll();
      rq.onsuccess = () => res(rq.result || []);
      rq.onerror = () => rej(rq.error);
    });
  },
  async del(id) {
    if (hasBridge) { AndroidBridge.deleteBook(id); return; }
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('books', 'readwrite');
      t.objectStore('books').delete(id);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  }
};

/* ---------------- 设置 ---------------- */
const DEFAULT_SETTINGS = {
  theme: 'parchment', fs: 20, lh: 1.9, padX: 26, padY: 46, mode: 'page', edFs: 16, flip: 'book', coverFs: 21, tocFs: 15
};
let settings = Object.assign({}, DEFAULT_SETTINGS);
try { Object.assign(settings, JSON.parse(localStorage.getItem('shufang.settings') || '{}')); } catch (e) {}

function saveSettings() {
  try { localStorage.setItem('shufang.settings', JSON.stringify(settings)); } catch (e) {}
}

function applySettings() {
  const b = document.body;
  b.dataset.theme = settings.theme;
  b.dataset.mode = settings.mode;
  const r = document.documentElement.style;
  r.setProperty('--fs', settings.fs + 'px');
  r.setProperty('--lh', settings.lh);
  r.setProperty('--pad-x', settings.padX + 'px');
  r.setProperty('--pad-y', settings.padY + 'px');
  r.setProperty('--ed-fs', settings.edFs + 'px');
  r.setProperty('--cover-fs', (settings.coverFs || 21) + 'px');
  r.setProperty('--toc-fs', (settings.tocFs || 15) + 'px');
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.setAttribute('content', getComputedStyle(b).getPropertyValue('--bg-1').trim() || '#cdb28a');
}

/* ---------------- 屏幕切换 / 返回键 ---------------- */
function setScreen(name) { if (hasBridge) { try { AndroidBridge.setScreen(name); } catch (e) {} } }

function showShelf() {
  $$('.view').forEach(function (v) { v.classList.remove('active'); });
  $('#shelf').classList.add('active');
  setScreen('shelf');
  loadShelf();
}

window.dshBack = function () {
  if (typeof phClosePreview === 'function' && phClosePreview()) return true;
  if ($('#sheet').classList.contains('show') || $('#toc').classList.contains('show')) { closePanels(); return true; }
  const sep = $('#searchPanel');
  if (sep && sep.classList.contains('show')) { closeSearch(); return true; }
  if ($('#pdf').classList.contains('active')) { closePdf(); return true; }
  if ($('#reader').classList.contains('active')) { closeReader(); return true; }
  if (selBar) { hideSelBar(); try { window.getSelection().removeAllRanges(); } catch (e) {} return true; }
  if ($('#editor').classList.contains('active')) { $('#edBack').click(); return true; }
  if ($('#photo').classList.contains('active')) { gotoModule('home'); return true; }
  if ($('#draw').classList.contains('active')) { gotoModule('home'); return true; }
  if ($('#files').classList.contains('active')) { showShelf(); return true; }
  return false;
};

/* 系统文件选择器回调 */
/* 从别的应用「打开方式」传进来的文件 */
/* 真正的处理逻辑（等启动完成后再调用） */
function handleExternalFile(json) {
  let r = {};
  try { r = JSON.parse(json || '{}'); } catch (e) {}
  if (r.error) { toast('打开失败：' + r.error, 4000); return; }   // 原生侧读取失败时明确告知
  if (!r.name) return;
  if (r.kind === 'epub') {
    const b64 = AndroidBridge.readBase64(r.path);
    if (!b64) { toast('这个 EPUB 读不出来'); return; }
    importEpubBase64(r.name, b64, r.path).then(function (b) { if (b) openBook(b.id); });
    return;
  }
  if (r.kind === 'pdf') {
    importPdf(r.name, r.path).then(function (b) { if (b) openBook(b.id); });
    return;
  }
  // 文本：和「打开方式」的预期一致 —— **导入书架并直接打开阅读**
  // （以前是塞进编辑器、不进书架，用户会以为文件没打开成功）
  importTextAsBook(r.name, r.text || '', r.path || '').then(function (b) {
    if (b) openBook(b.id);
  });
}

/* 启动没走完就收到外部文件的话先屯着，等启动占位画面铺好再处理，
   否则会被启动段那句 gotoModule('home') 顶回主页。 */
let __booted = false, __extQueue = null;
window.onExternalFile = function (json) {
  if (!__booted) { __extQueue = json; return; }
  handleExternalFile(json);
};

window.onPickedFile = function (json) {
  let r = {};
  try { r = JSON.parse(json || '{}'); } catch (e) {}
  const name = r.name || '导入的文件';
  if (r.pdf && r.savedPath) { importPdf(name, r.savedPath); return; }
  if (r.binary) {
    if (/\.epub$/i.test(name) && r.tmpPath) {
      const b64 = AndroidBridge.readBase64(r.tmpPath);
      if (!b64) { toast('读不出来（文件太大）'); return; }
      importEpubBase64(name, b64, r.tmpPath);
      return;
    }
    toast('这个格式还不支持（目前只支持 EPUB 压缩包）', 3000);
    return;
  }
  if (!r.text) { toast('这个文件读不出来（可能是二进制或太大）'); return; }
  // 从写作页点「📂 打开」选的，直接进编辑器；其余照旧当书导入
  if (window.__pickFor === 'editor') {
    window.__pickFor = 'book';
    openEditor(name, r.text, r.enc || 'utf-8', r.path || '');
    kidToast('已打开 ' + name, 2400);
    return;
  }
  importTextAsBook(name, r.text);
};

async function importTextAsBook(name, text, srcPath) {
  try {
    const parsed = parseBook(name, text);
    const book = {
      id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: parsed.title,
      fmt: (name.split('.').pop() || 'txt').toUpperCase(),
      size: text.length,
      srcPath: srcPath || '',
      chapters: parsed.chapters,
      chaptersCount: parsed.chapters.length,
      createdAt: Date.now(),
      last: null
    };
    // 同一本书再打开一次不该产生第二本（importPdf 早就有这个判断，文本这条以前漏了）
    const dup = findSameBook(book.title, book.chaptersCount);
    if (dup) { toast('书架里已经有这本了', 2400); return dup; }
    await Store.put(book);
    await loadShelf();
    toast('已加入书架：' + book.title + '（' + book.chaptersCount + ' 章）');
    return book;                       // 调用方要拿 id 直接打开阅读
  } catch (e) { toast('导入失败：' + (e.message || e)); return null; }
}

/* ---------------- 文件浏览（仅 APK 内可用） ---------------- */
const F = { path: '' };

function openFiles(path) {
  if (!hasBridge) { toast('网页预览没有文件浏览，打包成 APK 才能用'); return; }
  if (!AndroidBridge.hasAllFiles()) {
    AndroidBridge.requestAllFiles();
    toast('请先允许「所有文件访问」，回到软件后再点一次', 3500);
    return;
  }
  F.path = path || AndroidBridge.extDir();
  renderFiles();
  $$('.view').forEach(function (v) { v.classList.remove('active'); });
  $('#files').classList.add('active');
  setScreen('files');
}

function renderFiles() {
  $('#flPath').textContent = F.path;
  const list = $('#flList');
  list.innerHTML = '';
  let arr = [];
  try { arr = JSON.parse(AndroidBridge.listDir(F.path) || '[]'); } catch (e) {}
  if (!arr.length) {
    list.innerHTML = '<div style="padding:60px 20px;text-align:center;color:var(--dim)">这个文件夹是空的，或者没有读取权限</div>';
    return;
  }
  arr.forEach(function (it) {
    const row = document.createElement('div');
    row.className = 'fl-row';
    row.innerHTML = '<div class="fl-ico">' + (it.dir ? '📁' : '📖') + '</div>' +
      '<div class="fl-meta"><b>' + esc(it.name) + '</b><span>' + (it.dir ? '文件夹' : fmtSize(it.size)) + '</span></div>';
    row.addEventListener('click', function () {
      const p = F.path.replace(/\/+$/, '') + '/' + it.name;
      if (it.dir) { F.path = p; renderFiles(); }
      else openFileAction(p, it.name);
    });
    list.appendChild(row);
  });
}

function openFileAction(path, name) {
  $('#sheetTitle').textContent = name;
  $('#sheetHint').textContent = '选一个方式打开它';
  $('#sheetBody').innerHTML =
    '<div class="seg" style="flex-direction:column">' +
      '<button data-act="read">加入书架 · 当书读</button>' +
      '<button data-act="edit">用编辑器打开</button>' +
    '</div>';
  $$('#sheetBody [data-act]').forEach(function (b) {
    b.addEventListener('click', function () {
      closePanels();
      if (b.dataset.act === 'read') importFromPath(path, name);
      else editFromPath(path, name);
    });
  });
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

async function importFromPath(path, name) {
  try {
    if (/\.pdf$/i.test(name)) { await importPdf(name, path); return; }
    if (/\.epub$/i.test(name)) {
      const b64 = AndroidBridge.readBase64(path);
      if (!b64) { toast('读不出来（文件太大或没有权限）'); return; }
      await importEpubBase64(name, b64, path);
      return;
    }
    const r = JSON.parse(AndroidBridge.readText(path) || '{}');
    if (!r.text) { toast('读不出来（空文件或没有权限）'); return; }
    await importTextAsBook(name, r.text, path);
  } catch (e) { toast('导入失败：' + (e.message || e)); }
}

function editFromPath(path, name) {
  if (/\.epub$/i.test(name)) { toast('EPUB 是打包格式，不能直接编辑（可以当书读）'); return; }
  if (/\.pdf$/i.test(name)) { toast('PDF 是固定版式，不能像文本那样编辑（可以当书读）'); return; }
  try {
    const r = JSON.parse(AndroidBridge.readText(path) || '{}');
    openEditor(name, r.text || '', r.enc || 'utf-8', path);
    setScreen('editor');
  } catch (e) { toast('打不开：' + (e.message || e)); }
}

/* ---------------- 文本解析 ---------------- */
function decodeBytes(buf, forced) {
  let enc = forced;
  let offset = 0;
  if (!enc) {
    const u8 = new Uint8Array(buf);
    if (u8.length > 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) { enc = 'utf-8'; offset = 3; }
    else if (u8.length > 2 && u8[0] === 0xFF && u8[1] === 0xFE) { enc = 'utf-16le'; offset = 2; }
    else if (u8.length > 2 && u8[0] === 0xFE && u8[1] === 0xFF) { enc = 'utf-16be'; offset = 2; }
    else {
      // 先按 UTF-8 严格解，失败再退回 GB18030
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buf);
        enc = 'utf-8';
      } catch (e) {
        enc = 'gb18030';
      }
    }
  }
  let text;
  try { text = new TextDecoder(enc).decode(offset ? buf.slice(offset) : buf); }
  catch (e) { text = new TextDecoder('utf-8').decode(buf); enc = 'utf-8'; }
  return { text: text.replace(/^\uFEFF/, ''), enc };
}

/* --- Markdown --- */
function mdInline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<a href="$2">$1</a>');
}

function mdToHtml(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0, inCode = false, codeBuf = [], list = null, para = [];

  const flushPara = () => {
    if (para.length) { out.push('<p>' + mdInline(para.join(' ')) + '</p>'); para = []; }
  };
  const closeList = () => {
    if (list) { out.push('</' + list + '>'); list = null; }
  };

  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      if (!inCode) { flushPara(); closeList(); inCode = true; codeBuf = []; }
      else { out.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>'); inCode = false; }
      i++; continue;
    }
    if (inCode) { codeBuf.push(line); i++; continue; }

    let m;
    if (!line.trim()) { flushPara(); closeList(); i++; continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flushPara(); closeList();
      const lv = Math.min(m[1].length, 3);
      out.push('<h' + lv + '>' + mdInline(m[2].trim()) + '</h' + lv + '>');
      i++; continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flushPara(); closeList(); out.push('<hr>'); i++; continue; }
    if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara(); closeList();
      const buf = [m[1]];
      i++;
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
      out.push('<blockquote>' + mdInline(buf.join(' ')) + '</blockquote>');
      continue;
    }
    if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      flushPara();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push('<li>' + mdInline(m[1]) + '</li>');
      i++; continue;
    }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push('<li>' + mdInline(m[1]) + '</li>');
      i++; continue;
    }
    // 表格
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
      flushPara(); closeList();
      const head = line.trim().replace(/^\||\|$/g, '').split('|').map(s => mdInline(s.trim()));
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map(s => mdInline(s.trim())));
        i++;
      }
      out.push('<table><thead><tr>' + head.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flushPara(); closeList();
  if (inCode && codeBuf.length) out.push('<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>');
  return out.join('\n');
}

/* --- 章节切分 --- */
const CHAPTER_RE = /^\s*(?:第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章回节卷篇幕话]|(?:序章|楔子|引子|尾声|后记|番外)[^\n]{0,20}|Chapter\s+\d+|\d{1,4}[.、]\s*\S)/;

function splitPlainText(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const marks = [];
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i].trim();
    if (L && L.length <= 42 && CHAPTER_RE.test(L)) marks.push(i);
  }
  if (marks.length < 2) {
    return [{ title: '全文', html: textToHtml(text) }];
  }
  if (marks[0] > 0) marks.unshift(0);
  const chs = [];
  for (let k = 0; k < marks.length; k++) {
    const from = marks[k];
    const to = (k + 1 < marks.length) ? marks[k + 1] : lines.length;
    const block = lines.slice(from + 1, to).join('\n');
    const title = lines[from].trim() || ('第 ' + (k + 1) + ' 节');
    chs.push({ title, html: textToHtml(block) });
  }
  return chs;
}

function textToHtml(text) {
  const parts = String(text).replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  return parts.map(p => {
    const t = p.trim();
    if (!t) return '';
    return '<p>' + esc(t).replace(/\n/g, '<br>') + '</p>';
  }).join('\n');
}

function splitMarkdown(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const idx = [];
  lines.forEach((line, i) => { if (/^#{1,2}\s+\S/.test(line)) idx.push(i); });
  if (!idx.length) {
    return [{ title: '全文', html: mdToHtml(text) }];
  }
  if (idx[0] > 0) idx.unshift(0);
  const chs = [];
  for (let k = 0; k < idx.length; k++) {
    const from = idx[k];
    const to = (k + 1 < idx.length) ? idx[k + 1] : lines.length;
    const body = lines.slice(from, to).join('\n');
    const first = lines[from].trim();
    const title = /^#{1,2}\s+/.test(first) ? first.replace(/^#{1,2}\s+/, '') : '正文';
    chs.push({ title, html: mdToHtml(body) });
  }
  // 开头的「书名」如果单独成了一章（只有标题），并进下一章
  if (chs.length > 1) {
    const plain = chs[0].html.replace(/<[^>]+>/g, '').trim();
    if (plain.length < 40) chs.shift();
  }
  return chs;
}

function sanitizeHtml(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  d.querySelectorAll('script,style,iframe,object,embed,link,meta,noscript').forEach(n => n.remove());
  d.querySelectorAll('*').forEach(n => {
    Array.from(n.attributes).forEach(a => {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) n.removeAttribute(a.name);
      else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name);
      else if (name === 'src' && /^https?:/i.test(a.value)) n.removeAttribute(a.name);
    });
  });
  return d.innerHTML;
}

function splitHtml(text) {
  const box = document.createElement('div');
  box.innerHTML = sanitizeHtml(text);
  const heads = Array.from(box.querySelectorAll('h1,h2'));
  if (heads.length < 2) {
    return [{ title: '全文', html: sanitizeHtml(text) }];
  }
  const chs = [];
  heads.forEach((h, k) => {
    let node = h, buf = '';
    const next = heads[k + 1];
    // 收集 h 之后到下一个标题前的兄弟节点
    let cur = h.nextSibling;
    while (cur && cur !== next) { buf += cur.nodeType === 1 ? cur.outerHTML : esc(cur.textContent); cur = cur.nextSibling; }
    chs.push({ title: h.textContent.trim() || ('第 ' + (k + 1) + ' 节'), html: buf || '<p></p>' });
  });
  return chs;
}

function parseBook(name, text) {
  const lower = name.toLowerCase();
  const clean = name.replace(/\.[^.]+$/, '');
  let chapters;
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) chapters = splitMarkdown(text);
  else if (lower.endsWith('.html') || lower.endsWith('.htm')) chapters = splitHtml(text);
  else chapters = splitPlainText(text);
  // 去掉空章节
  chapters = chapters.filter(c => (c.html || '').trim());
  if (!chapters.length) chapters = [{ title: '全文', html: '<p>' + esc(text.slice(0, 200000)) + '</p>' }];
  return { title: clean, chapters };
}

/* ---------------- 应用内确认框 ---------------- */
function uiConfirm(opts) {
  return new Promise(function (resolve) {
    const mask = document.createElement('div');
    mask.className = 'dialog-mask';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML =
      '<h4>' + esc(opts.title || '确认') + '</h4>' +
      (opts.text ? '<p>' + esc(opts.text) + '</p>' : '') +
      '<div class="dialog-acts">' +
        '<button data-d="0">取消</button>' +
        '<button data-d="1" class="danger">' + esc(opts.okText || '确定') + '</button>' +
      '</div>';
    mask.appendChild(box);
    document.body.appendChild(mask);
    mask.addEventListener('click', function (ev) {
      const btn = ev.target.closest('[data-d]');
      if (!btn) return;
      const ok = btn.dataset.d === '1';
      mask.remove();
      resolve(ok);
    });
  });
}

/* 删除类操作统一走二次确认 */
async function confirmTwice(first, second) {
  if (!(await uiConfirm({ title: first, okText: '删除' }))) return false;
  if (!(await uiConfirm({ title: '再确认一次，删除后不可恢复', text: second, okText: '确认删除' }))) return false;
  return true;
}

/* ---------------- 书架 ---------------- */
let books = [];
let shelfQuery = '';

async function loadShelf() {
  try { books = await Store.all(); } catch (e) { books = []; }
  books.sort((a, b) => (b.lastOpen || b.createdAt || 0) - (a.lastOpen || a.createdAt || 0));
  renderShelf();
}

function renderShelf() {
  const grid = $('#grid'), empty = $('#empty');
  const q = (shelfQuery || '').trim().toLowerCase();
  const list = q ? books.filter(function (b) {
    return (b.title || '').toLowerCase().indexOf(q) >= 0 ||
           (b.author || '').toLowerCase().indexOf(q) >= 0;
  }) : books;

  grid.innerHTML = '';
  empty.style.display = (q || list.length) ? 'none' : 'block';   // 搜索时不要弹“书架还空着”
  const note = $('#shelfNote');
  if (note) {
    if (q) {
      note.innerHTML = '搜索「<b>' + esc(shelfQuery) + '</b>」：找到 <b>' + list.length + '</b> 本';
    } else {
      note.innerHTML = books.length
        ? '共 <b>' + books.length + '</b> 本在架上，读到哪里都会给你记着。'
        : '把书放进来，慢慢读。';
    }
  }

  list.forEach(b => {
    const hue = hash32(b.title) % 360;
    const pct = b.last ? Math.round(b.last.ratio * 100) : 0;
    const card = document.createElement('div');
    card.className = 'book';
    card.innerHTML =
      '<button class="del" data-del="' + b.id + '">×</button>' +
      '<div class="cover" style="background:linear-gradient(155deg,hsl(' + hue + ' 34% 46%),hsl(' + ((hue + 32) % 360) + ' 40% 30%))">' +
        '<span class="fmt">' + esc(b.fmt) + '</span>' +
        '<div class="ctitle">' + esc(b.title) + '</div>' +
        '<div class="csub">' + (b.chaptersCount || 0) + ' 章 · ' + fmtDate(b.createdAt) + '</div>' +
      '</div>' +
      '<div class="book-meta"><b>' + esc(b.title) + '</b>' +
        '<span>' + (b.last ? '读到 ' + pct + '%' : '还没开始读') + '</span>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      '</div>';
    card.addEventListener('click', ev => {
      if (ev.target.closest('[data-del]')) return;
      openBook(b.id);
    });
    const del = card.querySelector('[data-del]');
    del.addEventListener('click', ev => { ev.stopPropagation(); removeBook(b); });
    card.addEventListener('contextmenu', ev => { ev.preventDefault(); askRemove(b); });
    grid.appendChild(card);
  });
}

/* ---------------- 书架删除 ---------------- */
function askRemove(book) {
  $('#sheetTitle').textContent = book.title;
  $('#sheetHint').textContent = '要把它从书架移除吗？原文件不会被删除。';
  $('#sheetBody').innerHTML =
    '<div class="seg" style="flex-direction:column">' +
      '<button data-act="remove" style="color:#c0392b">删除这本书</button>' +
    '</div>';
  const btn = $('#sheetBody [data-act="remove"]');
  if (btn) btn.addEventListener('click', () => { closePanels(); removeBook(book); });
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

async function removeBook(book) {
  if (!(await confirmTwice('把《' + book.title + '》从书架删除？',
      '《' + book.title + '》\n' + (book.chaptersCount || 0) + ' 章 · 阅读进度和书签会一起删掉'))) return;
  try {
    await Store.del(book.id);
    await loadShelf();
    toast('已删除');
  } catch (e) { toast('删除失败：' + (e.message || e)); }
}

/* ---------------- 导入 ---------------- */
async function importFiles(files) {
  let ok = 0;
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer();
      if (/\.epub$/i.test(f.name)) {
        const parsed = await parseEpubBytes(new Uint8Array(buf));
        const eb = {
          id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          title: parsed.title, author: parsed.author, fmt: 'EPUB',
          size: buf.byteLength, chapters: parsed.chapters,
          chaptersCount: parsed.chapters.length, createdAt: Date.now(), last: null
        };
        await Store.put(eb);
        ok++;
        continue;
      }
      const { text } = decodeBytes(buf);
      const parsed = parseBook(f.name, text);
      const book = {
        id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        title: parsed.title || f.name.replace(/\.[^.]+$/, ''),
        fmt: (f.name.split('.').pop() || 'txt').toUpperCase(),
        size: f.size,
        chapters: parsed.chapters,
        chaptersCount: parsed.chapters.length,
        createdAt: Date.now(),
        last: null
      };
      await Store.put(book);
      ok++;
    } catch (e) {
      console.error(e);
      toast('《' + f.name + '》读不了：' + (e.message || '格式不支持'));
    }
  }
  if (ok) { await loadShelf(); toast('已加入书架：' + ok + ' 本'); }
}

/* ---------------- 示例书 ---------------- */
const DEMO_MD = [
"# 夜航",
"",
"## 一 · 灯塔",
"",
"雨落在灯塔的石阶上。林舟护着受伤的左臂，停在门口。",
"",
"> 有些路，只能一个人走完。",
"",
"他把铜钥匙藏进外套，敲了三下。",
"",
"- 第一下，是给守塔人听的",
"- 第二下，是给海听的",
"- 第三下，留给自己",
"",
"**夜还很长。** 他们决定等潮水退去。",
"",
"## 二 · 信",
"",
"叶岚在窗边拆开一封迟到了三年的信。",
"",
"信纸已经泛黄，折痕处留下细小的裂口。他读到一半，忽然想起：这封信，本该在去年冬天寄出。",
"",
"*那天的风很大，字迹被吹得有些歪。*",
"",
"## 三 · 潮水",
"",
"天亮之前，海面安静得像一张摊开的纸。",
"",
"林舟把钥匙放回桌上，忽然明白——灯塔从来不是给船看的，是给离家的人看的。",
"",
"远处的雾散了，露出一线淡金色的边。"
].join("\n");

async function loadDemo() {
  const parsed = parseBook("夜航（示例）.md", DEMO_MD);
  const book = {
    id: "demo" + Date.now().toString(36),
    title: parsed.title,
    fmt: "MD",
    size: DEMO_MD.length,
    chapters: parsed.chapters,
    chaptersCount: parsed.chapters.length,
    createdAt: Date.now(),
    last: null
  };
  await Store.put(book);
  await loadShelf();
  toast("示例已放上书架，点开看看");
}

/* ---------------- 阅读器 ---------------- */
const R = {
  book: null, ci: 0, pi: 0, pages: [''], mode: 'page', barsHidden: false, timer: null, swiped: false, flipping: false
};

async function openBook(id) {
  let b = books.find(x => x.id === id);
  if (!b) return;
  if (!b.chapters && hasBridge) {
    // 书架索引里的「读到哪」是最新的，加载正文时不要被旧快照覆盖
    const keepLast = b.last;
    try {
      const full = await Store.get(id);
      if (full) Object.assign(b, full);
    } catch (e) {}
    b.last = keepLast || b.last || null;
  }
  if (b.fmt === 'PDF' || b.pdfPath) { openPdf(b); return; }
  if (!b.chapters) { toast('这本书的内容读不出来了'); return; }
  R.book = b;
  R.ci = b.last ? b.last.ci : 0;
  R.pi = b.last ? b.last.pi : 0;
  if (R.ci >= b.chapters.length) R.ci = 0;
  b.lastOpen = Date.now();

  $$('.view').forEach(v => v.classList.remove('active'));
  $('#reader').classList.add('active');
  setScreen('reader');
  // 不再屏蔽系统选字菜单（分页重构后系统那条稳定可用）
  const tocTitle = $('#tocTitle');
  if (tocTitle) tocTitle.textContent = b.title;
  showBars(true);
  layoutChapter(R.ci, R.pi, 0);
  updateProgressUI();
}

function closeReader() {
  try { if (T.on) stopReading(); } catch (e) {}
  try { if (hasBridge && AndroidBridge.setReaderSelectMode) AndroidBridge.setReaderSelectMode(false); } catch (e) {}
  hideSelBar();
  try { window.getSelection().removeAllRanges(); } catch (e) {}
  saveProgress();
  R.book = null;
  showShelf();
}

function saveProgress() {
  if (!R.book) return;
  const total = R.book.chapters.length;
  let ratio;
  if (R.mode === 'page') {
    ratio = (R.ci + (R.pages ? (R.pi + 1) / R.pages : 0)) / total;
  } else {
    const st = $('#stage');
    const max = st.scrollHeight - st.clientHeight;
    ratio = (R.ci + (max > 0 ? st.scrollTop / max : 0)) / total;
  }
  R.book.last = { ci: R.ci, pi: R.pi, ratio: Math.max(0, Math.min(1, ratio)) };
  if (hasBridge) {
    try { AndroidBridge.saveMeta(R.book.id, JSON.stringify(R.book.last), Date.now()); } catch (e) {}
  } else {
    Store.put(R.book).catch(() => {});
  }
}

function clearCurlLeftovers() {
  try {
    $$('.curl-wrap').forEach(function (w) { w.remove(); });
    const stage = $('#stage');
    if (!stage) return;
    const pages = stage.querySelectorAll('.page-in:not(.measure)');
    for (let i = 0; i < pages.length - 1; i++) pages[i].remove();
  } catch (e) {}
}

/* ================= 分页引擎：多栏排版，按行填满整页 ================= */
function measurePad() {
  const cs = getComputedStyle(document.documentElement);
  return {
    x: parseFloat(cs.getPropertyValue('--pad-x')) || 26,
    y: parseFloat(cs.getPropertyValue('--pad-y')) || 46
  };
}

function makeFlow(chapterHtml, pw, ph) {
  const wrap = document.createElement('div');
  wrap.className = 'flowwrap';

  // 内边距里再套一层：只在正文区域内裁切，避免下一栏从边距里透出来
  const clip = document.createElement('div');
  clip.className = 'flowclip';
  clip.style.width = pw + 'px';
  clip.style.height = ph + 'px';

  const flow = document.createElement('div');
  flow.className = 'flow';
  flow.style.width = pw + 'px';
  // 尾部垫一整页：否则最后一页内容不足一页时，scrollTop 会被夹在
  // scrollHeight - 页高 处，导致最后页顶部那行被切掉一半。
  flow.style.paddingBottom = Math.round(ph) + 'px';
  // ⚠️ 2026-11-27 重构：这里原来是 height + columnWidth（整章摊成一条超宽的多列带子，
  // 靠 left 位移显示当前页）。那套结构下 Chromium 对「可视区首行」的选区判定会错位：
  // 首行往右拖，锚点被重置到栏首。现在改成**普通纵向文本流**，按页高裁切 + scrollTop
  // 定位 —— 和「上下滚动」模式走同一条渲染/命中路径，选区就正常了。
  flow.innerHTML = chapterHtml;

  clip.dataset.clip = '1';
  clip.appendChild(flow);
  wrap.appendChild(clip);
  return { wrap: wrap, flow: flow, clip: clip };
}

function layoutChapter(ci, targetPi, dir) {
  if (T.on && !T.paused && !T.internal) onUserPageChange();
  hideSelBar();
  const b = R.book;
  if (!b) return;
  R.flipping = false;
  R.ci = Math.max(0, Math.min(b.chapters.length - 1, ci));
  const ch = b.chapters[R.ci];
  $('#rChap').textContent = ch.title || ('第 ' + (R.ci + 1) + ' 章');
  const stage = $('#stage');

  if (settings.mode === 'scroll') {
    R.mode = 'scroll';
    stage.innerHTML = '<div class="scroll-page">' + ch.html + '</div><div class="page-foot"></div>';
    R.flow = null;
    stage.scrollTop = 0;
    updateFoot(); updateProgressUI();
    return;
  }

  R.mode = 'page';
  const pad = measurePad();
  const rect = stage.getBoundingClientRect();
  const pw = Math.max(160, rect.width - pad.x * 2);
  const ph = Math.max(200, rect.height - pad.y * 2);
  R.pageW = pw; R.pageH = ph;

  const made = makeFlow(ch.html, pw, ph);
  stage.innerHTML = '';
  stage.appendChild(made.wrap);
  R.flow = made.flow;
  made.clip.scrollTop = 0;
  applyHighlights(R.flow);
  R.pageTops = computePageTops(made.flow, ph);
  R.pages = (R.pageTops && R.pageTops.length)
    ? R.pageTops.length
    : Math.max(1, Math.ceil((made.flow.offsetHeight - 1) / ph));
  R.pi = Math.max(0, Math.min(R.pages - 1, targetPi || 0));
  applyPage(false);
  updateFoot(); updateProgressUI(); updateMarkBtn();
}

/* ============================================================
   分页：按「实际文字行盒」分组
   ------------------------------------------------------------
   不能用「内容高度 ÷ 页高」硬切，那样页边界会把一行字拦腰截断。
   这里用 Range.getClientRects() 拿到每一行文字的真实位置，再把行按高度
   装进一页，页边界永远落在行与行之间。
   ============================================================ */
function computePageTops(flow, ph) {
  const tops = [];
  try {
    const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT, null);
    const range = document.createRange();
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        if (rects[i].height > 1) tops.push(Math.round(rects[i].top));
      }
    }
  } catch (e) {}
  if (!tops.length) return null;
  tops.sort(function (a, b) { return a - b; });
  const uniq = [];
  for (let i = 0; i < tops.length; i++) {
    if (!uniq.length || tops[i] - uniq[uniq.length - 1] > 2) uniq.push(tops[i]);
  }
  const flowTop = flow.getBoundingClientRect().top;
  const starts = [];
  let i = 0;
  while (i < uniq.length) {
    const base = uniq[i];
    starts.push(base - flowTop);
    let j = i;
    while (j + 1 < uniq.length && (uniq[j + 1] - base) < ph - 2) j++;
    i = j + 1;
  }
  return starts;
}

/* 内容坐标 → 页码 */
function pageOfOffset(y) {
  if (!R.pageTops || !R.pageTops.length) {
    return Math.max(0, Math.min(Math.max(0, R.pages - 1), Math.floor(y / R.pageH)));
  }
  // 容差 2px：页顶位置是取整记录的，而运行时算出来的字符位置是小数，
  // 不加容差时「本页第一个字」可能比页顶早零点几像素，被判到上一页、
  // 于是朗读就从页面的第二个字开始（用户看到的就是「跳过第一个字」）。
  const EPS = 2;
  let lo = 0, hi = R.pageTops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (R.pageTops[mid] <= y + EPS) lo = mid; else hi = mid - 1;
  }
  return Math.max(0, Math.min(R.pages - 1, lo));
}

/* 当前页定位：优先用剪裁容器的 scrollLeft。
   原因：以前靠 transform / left 把整章「搬」到可见区，当前这一栏在**布局坐标**里
   仍在 x ≈ -N×页宽 处。Chromium 有一部分选区判定走的是布局坐标，于是把「可见区
   最左边」当成内容开头 —— 表现就是首行往右拖，选区从栏首一路拉过来。
   改用真正的滚动偏移后，当前栏在布局上就位于可见位置，选区判定不再错位。
   滚不动（浏览器不支持 / 宽度没铺开）就退回 left，保证不会白屏。 */
function pageClip() {
  return (R.flow && R.flow.parentNode && R.flow.parentNode.dataset &&
          R.flow.parentNode.dataset.clip === '1') ? R.flow.parentNode : null;
}

function offsetFlow(flow, clip, animate) {
  if (!flow || !clip) return;
  const target = (R.pageTops && R.pageTops.length)
    ? R.pageTops[Math.max(0, Math.min(R.pageTops.length - 1, R.pi))]
    : R.pi * R.pageH;
  if (animate) {
    try { clip.scrollTo({ top: target, behavior: 'smooth' }); }
    catch (e) { clip.scrollTop = target; }
  } else {
    clip.scrollTop = target;
  }
}

function applyPage(animate) {
  if (!R.flow) return;
  offsetFlow(R.flow, pageClip(), animate);
}

/* 立体翻页：旧页绕书脊转走（或新页转进来），底下那页提前铺好 */
function animateBookFlip(dir) {
  const stage = $('#stage');
  const oldWrap = stage.querySelector('.flowwrap');
  if (!oldWrap || !R.flow) return;
  if (R.flipping) { applyPage(false); return; }   // 上一次还没收尾，直接跳，别叠加

  // ── 做第二层 ───────────────────────────────────────────────
  // 旧实现每次翻页都用 makeFlow() 把整章 HTML 重新解析一遍；其实只需要复制当前
  // 正文节点、改一下滚动位置就够了。cloneNode 更快，而且已有的高亮标记会一起带过来。
  const wrap = document.createElement('div');
  wrap.className = 'flowwrap';
  const clip = document.createElement('div');
  clip.className = 'flowclip';
  clip.dataset.clip = '1';
  clip.style.width = R.pageW + 'px';
  clip.style.height = R.pageH + 'px';
  const flow = R.flow.cloneNode(true);
  flow.style.width = R.pageW + 'px';
  clip.appendChild(flow);
  wrap.appendChild(clip);

  R.flipping = true;
  stage.classList.add('flipping');   // 透视只在这 0.5 秒开着（平时关掉，选字才正常）

  const target = (R.pageTops && R.pageTops.length)
    ? R.pageTops[Math.max(0, Math.min(R.pageTops.length - 1, R.pi))]
    : R.pi * R.pageH;

  const finish = function (self, other) {
    other.remove();
    self.classList.remove('flip-page', 'flip-in', 'flip-under');
    R.flow = flow;
    R.flipping = false;
    stage.classList.remove('flipping');
  };

  if (dir > 0) {
    // 往后翻：新页先铺在底下，当前页像真纸一样绕书脊转走
    stage.insertBefore(wrap, oldWrap);
    clip.scrollTop = target;
    wrap.classList.add('flip-under');            // 承受下方投影
    oldWrap.classList.add('flip-page', 'flip-out');
    setTimeout(function () { finish(wrap, oldWrap); }, 560);
  } else {
    // 往前翻：当前页留在底下，上一页从右侧转回来
    stage.appendChild(wrap);
    clip.scrollTop = target;
    wrap.classList.add('flip-page', 'flip-in');
    oldWrap.classList.add('flip-under');
    setTimeout(function () { finish(wrap, oldWrap); }, 560);
  }
}

function turn(dir) {
  hideSelBar();
  if (T.on && !T.paused && !T.internal) onUserPageChange();
  if (!R.book || R.flipping) return;
  if (R.mode === 'scroll') {
    const st = $('#stage');
    st.scrollBy({ top: dir > 0 ? st.clientHeight * 0.9 : -st.clientHeight * 0.9, behavior: 'smooth' });
    return;
  }
  const next = R.pi + dir;
  if (next >= 0 && next < R.pages) {
    R.pi = next;
    if (settings.flip === 'book') animateBookFlip(dir);
    else applyPage(true);
    updateFoot(); updateProgressUI(); updateMarkBtn(); saveProgress();
    return;
  }
  if (dir > 0 && R.ci < R.book.chapters.length - 1) {
    layoutChapter(R.ci + 1, 0, 1);
    saveProgress();
    return;
  }
  if (dir < 0 && R.ci > 0) {
    layoutChapter(R.ci - 1, 9999, -1);
    saveProgress();
    return;
  }
  toast(dir > 0 ? '已经是最后一页了' : '已经是第一页了');
}

function updateFoot() {
  const stage = $('#stage');
  if (!R.book) return;
  let foot = stage.querySelector('.page-foot');
  if (!foot) {
    foot = document.createElement('div');
    foot.className = 'page-foot';
    stage.appendChild(foot);
  }
  const ch = R.book.chapters[R.ci] || {};
  foot.innerHTML = '<span>' + esc(ch.title || '') + '</span>' +
    (R.mode === 'page' ? '<span>' + (R.pi + 1) + ' / ' + R.pages + '</span>' : '');
}

function updateProgressUI() {
  if (!R.book) return;
  const total = R.book.chapters.length;
  let ratio;
  if (R.mode === 'page') {
    ratio = (R.ci + (R.pages ? (R.pi + 1) / R.pages : 0)) / total;
    $('#pPageLabel').textContent = (R.pi + 1) + ' / ' + R.pages;
  } else {
    const st = $('#stage');
    const max = st.scrollHeight - st.clientHeight;
    ratio = (R.ci + (max > 0 ? st.scrollTop / max : 0)) / total;
    $('#pPageLabel').textContent = '滚动';
  }
  ratio = Math.max(0, Math.min(1, ratio));
  $('#prog').value = Math.round(ratio * 1000);
  $('#pPercent').textContent = Math.round(ratio * 100) + '%';
}

function gotoRatio(ratio) {
  if (!R.book) return;
  const total = R.book.chapters.length;
  const pos = ratio * total;
  const ci = Math.min(total - 1, Math.floor(pos));
  const frac = pos - ci;
  layoutChapter(ci, 0, 0);
  if (R.mode === 'page') {
    R.pi = Math.max(0, Math.min(R.pages - 1, Math.floor(frac * R.pages)));
    applyPage(false);
    updateFoot();
  } else {
    const st = $('#stage');
    requestAnimationFrame(function () {
      st.scrollTop = (st.scrollHeight - st.clientHeight) * frac;
      updateProgressUI();
    });
  }
  updateProgressUI();
}

/* ---------------- 划线批注 ---------------- */
const BLOCK_SEL = 'p,h1,h2,h3,blockquote,li,pre';
let selBar = null, selState = null, selTimer = null;
let lastGoodSel = null;    // 上一次「在可见页内」的正常选区（用于回滚）
let selGuardSkipAt = 0;    // 点「全选」后短暂放行，避免被回滚误伤

function saveNotesLocal() {
  if (!R.book) return;
  if (hasBridge) {
    try { AndroidBridge.saveNotes(R.book.id, JSON.stringify(R.book.notes || [])); } catch (e) {}
  } else {
    Store.put(R.book).catch(function () {});
  }
}

function blockOf(node) {
  let el = (node.nodeType === 1) ? node : node.parentElement;
  return (el && el.closest) ? el.closest(BLOCK_SEL) : null;
}

/* 在元素内按文本偏移包一层 mark（保留 <br> 等结构） */
function wrapNote(el, off, len, color, id) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let total = 0;
  while (walker.nextNode()) {
    nodes.push({ n: walker.currentNode, s: total });
    total += walker.currentNode.length;
  }
  let start = null, end = null;
  for (let i = 0; i < nodes.length; i++) {
    const it = nodes[i], l = it.n.length;
    if (!start && off >= it.s && off < it.s + l) start = { node: it.n, i: off - it.s };
    if (!end && off + len > it.s && off + len <= it.s + l) end = { node: it.n, i: off + len - it.s };
  }
  if (!start || !end) return;
  const range = document.createRange();
  range.setStart(start.node, start.i);
  range.setEnd(end.node, end.i);
  const mark = document.createElement('mark');
  mark.className = 'hl';
  mark.dataset.nid = id;
  mark.style.background = color;
  try { range.surroundContents(mark); } catch (e) { /* 跨了换行等结构，跳过 */ }
}

function applyHighlights(flow) {
  return;  // 划线批注暂停使用（系统选字菜单已提供复制/翻译）
  if (!R.book || !R.book.notes || !flow) return;
  const notes = R.book.notes.filter(function (n) { return n.ci === R.ci; });
  if (!notes.length) return;
  const blocks = Array.from(flow.querySelectorAll(BLOCK_SEL));
  notes.forEach(function (n) {
    const el = blocks[n.bi];
    if (el) wrapNote(el, n.off, n.len, n.color || '#ffe58a', n.id);
  });
}

function hideSelBar() {
  if (selBar) { selBar.remove(); selBar = null; }
  selState = null;
}

function checkSelection() {
  // 2026-11-27 分页重构后，系统选字条已经稳定（不再出现「拖完把手就消失」），
  // 自绘那条反而会挡住手指划过、导致页面错乱，所以彻底停用。
  hideSelBar();
  return;
  if (!R.book || !R.flow) { hideSelBar(); return; }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hideSelBar(); return; }
  const range = sel.getRangeAt(0);
  if (!R.flow.contains(range.startContainer) || !R.flow.contains(range.endContainer)) { hideSelBar(); return; }
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (!text) { hideSelBar(); return; }

  lastGoodSel = { text: text, range: range.cloneRange() };

  selState = { text: text, range: range.cloneRange() };
  const rect = range.getBoundingClientRect();
  if (selBar && document.body.contains(selBar)) placeSelBar(rect);
  else showSelBar(rect);
}

/* ---------- 触摸期间把选字条让开 ----------
   条子压在文字上方，拖抓手的路径经过它时，触摸会被这个 DOM 元素吃掉，
   原生选字层收不到移动信号 —— 表现就是「抓手卡一下」。所以只要手指落在
   条子以外的地方，就把条子藏起来（并让 pointer-events 失效）；松手再显示。 */
document.addEventListener('pointerdown', function (ev) {
  if (!selBar) return;
  if (ev.target && ev.target.closest && ev.target.closest('.sel-bar')) return;  // 点条子本身不算
  selBar.style.opacity = '0';
  selBar.style.pointerEvents = 'none';
}, true);

document.addEventListener('pointerup', function () {
  if (!selBar) return;
  selBar.style.opacity = '';
  selBar.style.pointerEvents = '';
}, true);

document.addEventListener('pointercancel', function () {
  if (!selBar) return;
  selBar.style.opacity = '';
  selBar.style.pointerEvents = '';
}, true);

/* 把条子放到选区下方；太靠底就翻到上方 */
function placeSelBar(rect) {
  if (!selBar) return;
  const w = selBar.offsetWidth, h = selBar.offsetHeight;
  let left = rect.left + rect.width / 2 - w / 2;
  left = Math.max(10, Math.min(window.innerWidth - w - 10, left));
  let top = rect.bottom + 30;      // 离选区远一点，别压住原生抓手
  if (top + h > window.innerHeight - 110) top = Math.max(8, rect.top - h - 30);
  selBar.style.left = left + 'px';
  selBar.style.top = top + 'px';
}

function showSelBar(rect) {
  if (selBar) selBar.remove();
  const bar = document.createElement('div');
  bar.className = 'sel-bar';
  bar.innerHTML =
    '<button data-act="copy">复制</button>' +
    '<button data-act="all">全选</button>' +
    '<button data-act="close">✕</button>';
  document.body.appendChild(bar);
  selBar = bar;
  placeSelBar(rect);

  bar.addEventListener('click', async function (ev) {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.color) { await applyNote(b.dataset.color, ''); return; }
    if (b.dataset.act === 'copy') {
      const txt = (selState && selState.text) || '';
      if (!txt) { toast('没有选中内容'); return; }
      let ok = false, detail = '';
      // 首选原生剪贴板（页面是 file:// 源，navigator.clipboard 会被拒）
      if (hasBridge && AndroidBridge.copyText) {
        try {
          const r = String(AndroidBridge.copyText(txt));
          if (r === 'ok') {                       // 老版本桥：没有回读，但确实写了
            ok = true; detail = String(txt.length);
          } else if (r.indexOf('ok:') === 0) {
            ok = true;
            detail = r.split(':')[1] || '';
            if (r.indexOf('unverified') > 0) detail += '（未能回读确认）';
          } else {
            detail = r.replace(/^ERR:/, '');
          }
        } catch (e) { detail = String(e.message || e); }
      }
      if (!ok) {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(txt); ok = true;
          } else {
            const ta = document.createElement('textarea');
            ta.value = txt;
            ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
            document.body.appendChild(ta);
            ta.select();
            ok = document.execCommand('copy');
            ta.remove();
          }
        } catch (e) { ok = false; }
      }
      toast(ok ? ('已复制 ' + detail + ' 字') : ('复制失败：' + (detail || '未知原因')), ok ? 2000 : 4000);
      if (ok) {
        try { window.getSelection().removeAllRanges(); } catch (e) {}
        hideSelBar();
      }
    } else if (b.dataset.act === 'prev' || b.dataset.act === 'next') {
      // 用 Selection.modify 逐个字符伸缩选区。
      // 原生抓手在这套「整章多列 + 大位移平移」的布局里不可靠（往右拖会失效、
      // 甚至跳回章节开头），这条路完全不碰抓手，任何机型都能用。
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          sel.modify('extend', b.dataset.act === 'next' ? 'forward' : 'backward', 'character');
        }
      } catch (e) {}
      setTimeout(checkSelection, 0);
    } else if (b.dataset.act === 'all') {
      selGuardSkipAt = Date.now();   // 全选会让起点跑到屏幕外，这是合法的，别被回滚
      lastGoodSel = null;
      try {
        const r = document.createRange();
        r.selectNodeContents(R.flow);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      } catch (e) {}
    } else if (b.dataset.act === 'close') {
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      hideSelBar();
    }
  });
}

async function applyNote(color, noteText) {
  if (!R.book || !selState) return;
  const range = selState.range, text = selState.text;
  const block = blockOf(range.startContainer);
  if (!block) { hideSelBar(); return; }
  const blocks = Array.from(R.flow.querySelectorAll(BLOCK_SEL));
  const bi = blocks.indexOf(block);
  if (bi < 0) { hideSelBar(); toast('这段没法批注'); return; }
  const pre = document.createRange();
  pre.selectNodeContents(block);
  try { pre.setEnd(range.startContainer, range.startOffset); } catch (e) {}
  const off = pre.toString().length;
  const note = {
    id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    ci: R.ci, bi: bi, off: off, len: text.length,
    quote: text.slice(0, 60), color: color, note: noteText || '',
    pi: R.pi, at: Date.now()
  };
  R.book.notes = R.book.notes || [];
  R.book.notes.push(note);
  saveNotesLocal();
  try { window.getSelection().removeAllRanges(); } catch (e) {}
  hideSelBar();
  const pi = R.pi;
  layoutChapter(R.ci, pi, 0);
  toast(noteText ? '已加想法' : '已高亮');
}

function showNoteDialog(n) {
  const mask = document.createElement('div');
  mask.className = 'dialog-mask';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML =
    '<h4>' + esc(n.quote) + '</h4>' +
    (n.note ? '<p>' + esc(n.note) + '</p>' : '<p>（只有高亮，没有文字）</p>') +
    '<div class="dialog-acts">' +
      '<button data-a="del" class="danger">删除</button>' +
      '<button data-a="close">关闭</button>' +
    '</div>';
  mask.appendChild(box);
  document.body.appendChild(mask);
  mask.addEventListener('click', function (ev) {
    const b = ev.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'close') { mask.remove(); return; }
    mask.remove();
    removeNote(n);
  });
}

async function removeNote(n) {
  if (!(await confirmTwice('删除这条批注？', n.quote))) return;
  R.book.notes = (R.book.notes || []).filter(function (x) { return x.id !== n.id; });
  saveNotesLocal();
  const pi = R.pi;
  layoutChapter(R.ci, pi, 0);
  renderNotes();
  toast('批注已删除');
}

/* 输入框（WebView 里 prompt 也不可靠） */
function uiPrompt(opts) {
  return new Promise(function (resolve) {
    const mask = document.createElement('div');
    mask.className = 'dialog-mask';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML =
      '<h4>' + esc(opts.title || '输入') + '</h4>' +
      '<textarea class="dlg-input" rows="3" placeholder="' + esc(opts.placeholder || '') + '"></textarea>' +
      '<div class="dialog-acts">' +
        '<button data-d="0">取消</button>' +
        '<button data-d="1" class="danger">保存</button>' +
      '</div>';
    mask.appendChild(box);
    document.body.appendChild(mask);
    const ta = box.querySelector('.dlg-input');
    if (opts.value) ta.value = opts.value;
    setTimeout(function () { try { ta.focus(); } catch (e) {} }, 80);
    mask.addEventListener('click', function (ev) {
      const b = ev.target.closest('[data-d]');
      if (!b) return;
      const ok = b.dataset.d === '1';
      const val = ok ? ta.value.trim() : null;
      mask.remove();
      resolve(val);
    });
  });
}

/* ---------------- PDF 阅读 ---------------- */
const P = { book: null, path: '', pages: 0, index: 0, zoom: 1, pending: -1, rendering: false, want: undefined, timer: 0 };

function openPdf(book) {
  const path = book.pdfPath || '';
  if (!path) { toast('这个 PDF 没有可读路径'); return; }
  let pages = 0;
  try { pages = AndroidBridge.pdfPages(path); } catch (e) { pages = 0; }
  if (!pages) { toast('PDF 打不开（可能加密、损坏或文件被移走了）', 3000); return; }
  P.book = book; P.path = path; P.pages = pages; P.zoom = 1; P.pending = -1;
  P.index = Math.max(0, Math.min(pages - 1, (book.last && book.last.pi) || 0));
  $('#pdfTitle').textContent = book.title || 'PDF';
  $$('.view').forEach(function (v) { v.classList.remove('active'); });
  $('#pdf').classList.add('active');
  setScreen('reader');
  renderPdfPage();
  updatePdfUI();
}

function pdfRenderWidth() {
  const st = $('#pdfStage');
  const w = (st && st.clientWidth) || window.innerWidth;
  return Math.min(2000, Math.max(600, Math.round(w * 2.2)));
}

function renderPdfPage() {
  if (!P.book) return;
  if (P.rendering) { P.want = P.index; return; }   // 上一张还在渲染，记下来稍后补
  P.rendering = true;
  P.pending = P.index;
  P.want = undefined;
  const img = $('#pdfImg');
  img.style.opacity = '.35';
  clearTimeout(P.timer);
  P.timer = setTimeout(function () {
    if (P.rendering) { P.rendering = false; toast('这一页渲染超时，再点一次试试'); }
  }, 9000);
  try { AndroidBridge.pdfRender(P.path, P.index, pdfRenderWidth()); }
  catch (e) { P.rendering = false; toast('渲染失败：' + (e.message || e)); }
}

window.onPdfPage = function (index, b64) {
  clearTimeout(P.timer);
  P.rendering = false;
  if (!P.book) return;
  if (index === P.pending && b64) {
    const img = $('#pdfImg');
    img.src = 'data:image/jpeg;base64,' + b64;
    img.style.opacity = '1';
    applyPdfZoom();
  } else if (!b64) {
    const img = $('#pdfImg');
    img.style.opacity = '1';
    toast('这一页渲染不出来（文件可能加密或已损坏）', 2600);
  }
  if (P.want !== undefined && P.want !== P.pending) {
    P.index = P.want;
    P.want = undefined;
    renderPdfPage();
  }
};

function pdfTurn(dir) {
  if (!P.book) return;
  const next = P.index + dir;
  if (next < 0 || next >= P.pages) { toast(dir > 0 ? '已经是最后一页' : '已经是第一页'); return; }
  P.index = next;
  renderPdfPage();
  updatePdfUI();
  savePdfProgress();
}

function applyPdfZoom() {
  const img = $('#pdfImg');
  if (!img) return;
  img.style.width = (100 * P.zoom) + '%';
}

function updatePdfUI() {
  const ratio = P.pages ? (P.index + 1) / P.pages : 0;
  $('#pdfProg').value = Math.round(ratio * 1000);
  $('#pdfPageLabel').textContent = (P.index + 1) + ' / ' + P.pages;
  $('#pdfPercent').textContent = Math.round(ratio * 100) + '%';
  $('#pdfZoom').textContent = P.zoom + '×';
  applyPdfZoom();
}

function savePdfProgress() {
  if (!P.book) return;
  const ratio = P.pages ? (P.index + 1) / P.pages : 0;
  P.book.last = { ci: 0, pi: P.index, ratio: ratio };
  if (hasBridge) {
    try { AndroidBridge.saveMeta(P.book.id, JSON.stringify(P.book.last), Date.now()); } catch (e) {}
  } else {
    Store.put(P.book).catch(function () {});
  }
}

function closePdf() {
  savePdfProgress();
  P.book = null;
  showShelf();
}

async function importPdf(name, path) {
  try {
    const pages = AndroidBridge.pdfPages(path);
    if (!pages) { toast('PDF 打不开（可能加密或损坏）', 3000); return; }
    const book = {
      id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: (name || '未命名.pdf').replace(/\.pdf$/i, ''),
      fmt: 'PDF',
      pdfPath: path,
      pages: pages,
      chaptersCount: pages,
      size: 0,
      createdAt: Date.now(),
      last: null
    };
    const dup = findSameBook(book.title, pages);
    if (dup) { toast('书架里已经有这本了'); return dup; }
    await Store.put(book);
    await loadShelf();
    toast('已加入书架：' + book.title + '（' + pages + ' 页）', 2600);
    return book;
  } catch (e) { toast('导入失败：' + (e.message || e)); return null; }
}

/* 判断书架里是否已有同名同篇幅的书（外部「打开方式」重复导入时用） */
function findSameBook(title, count) {
  const t = (title || '').trim();
  if (!t) return null;
  return books.find(function (b) {
    return (b.title || '').trim() === t && (b.chaptersCount || 0) === (count || 0);
  }) || null;
}

/* ---------------- EPUB（纯前端解压，不联网） ---------------- */
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToDataUrl(bytes, mime) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return 'data:' + (mime || 'image/jpeg') + ';base64,' + btoa(bin);
}

function zipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 EPUB / ZIP');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const map = {};
  const dec = new TextDecoder('utf-8');
  for (let i = 0; i < count; i++) {
    if (off + 46 > bytes.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    const name = dec.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    map[name] = { method: method, csize: csize, lho: lho };
    off += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

async function zipRead(bytes, ent) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lnameLen = dv.getUint16(ent.lho + 26, true);
  const lextraLen = dv.getUint16(ent.lho + 28, true);
  const start = ent.lho + 30 + lnameLen + lextraLen;
  const data = bytes.subarray(start, start + ent.csize);
  if (ent.method === 0) return data;
  if (ent.method !== 8) throw new Error('压缩方式不支持');
  if (typeof DecompressionStream === 'undefined') throw new Error('系统 WebView 太旧，不支持解压');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function zipText(bytes, ent) {
  return zipRead(bytes, ent).then(function (u8) { return new TextDecoder('utf-8').decode(u8); });
}

function resolvePath(baseDir, href) {
  let p = decodeURIComponent((href || '').split('#')[0]);
  const parts = (baseDir + p).split('/');
  const out = [];
  parts.forEach(function (s) {
    if (!s || s === '.') return;
    if (s === '..') out.pop();
    else out.push(s);
  });
  return out.join('/');
}

async function parseEpubBytes(bytes) {
  const files = zipEntries(bytes);
  if (!files['META-INF/container.xml']) throw new Error('缺少 container.xml');
  const parser = new DOMParser();
  const cdoc = parser.parseFromString(await zipText(bytes, files['META-INF/container.xml']), 'application/xml');
  const rootfile = cdoc.getElementsByTagName('rootfile')[0];
  if (!rootfile) throw new Error('找不到 OPF');
  const opfPath = rootfile.getAttribute('full-path');
  const opfDir = opfPath.indexOf('/') >= 0 ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = parser.parseFromString(await zipText(bytes, files[opfPath]), 'application/xml');

  const titleEl = opf.getElementsByTagName('dc:title')[0] || opf.getElementsByTagName('title')[0];
  const authorEl = opf.getElementsByTagName('dc:creator')[0];
  const title = (titleEl && titleEl.textContent || '').trim();

  const items = {};
  const itemNodes = opf.getElementsByTagName('item');
  for (let i = 0; i < itemNodes.length; i++) {
    const it = itemNodes[i];
    items[it.getAttribute('id')] = {
      href: it.getAttribute('href'),
      type: it.getAttribute('media-type') || ''
    };
  }
  const spineNodes = opf.getElementsByTagName('itemref');
  const chapters = [];
  const mimeOf = function (p) {
    if (/\.png$/i.test(p)) return 'image/png';
    if (/\.gif$/i.test(p)) return 'image/gif';
    if (/\.webp$/i.test(p)) return 'image/webp';
    if (/\.svg$/i.test(p)) return 'image/svg+xml';
    return 'image/jpeg';
  };

  for (let s = 0; s < spineNodes.length; s++) {
    const idref = spineNodes[s].getAttribute('idref');
    const item = items[idref];
    if (!item) continue;
    const full = resolvePath(opfDir, item.href);
    const ent = files[full] || files[decodeURIComponent(full)];
    if (!ent) continue;
    let html = '';
    try { html = await zipText(bytes, ent); } catch (e) { continue; }
    const doc = parser.parseFromString(html, 'text/html');
    const body = doc.body;
    if (!body) continue;

    // 标题
    let chTitle = '';
    const h = body.querySelector('h1,h2,h3');
    if (h && h.textContent.trim()) chTitle = h.textContent.replace(/\s+/g, ' ').trim();
    if (!chTitle && doc.title) chTitle = doc.title.trim();

    // 图片转 data URL（存进书里，重开也不丢）
    const imgs = body.querySelectorAll('img');
    for (let k = 0; k < imgs.length; k++) {
      const src = imgs[k].getAttribute('src') || '';
      if (!src || /^data:/i.test(src)) continue;
      const p = resolvePath(full.indexOf('/') >= 0 ? full.slice(0, full.lastIndexOf('/') + 1) : '', src);
      const ie = files[p] || files[decodeURIComponent(p)];
      if (ie) {
        try { imgs[k].setAttribute('src', bytesToDataUrl(await zipRead(bytes, ie), mimeOf(p))); }
        catch (e) { imgs[k].remove(); }
      } else {
        imgs[k].remove();
      }
    }
    // 去掉脚本/样式
    Array.prototype.forEach.call(body.querySelectorAll('script,style,iframe,object,embed,link'), function (n) { n.remove(); });

    let content = body.innerHTML.trim();
    if (!content) continue;
    chapters.push({ title: chTitle || ('第 ' + (chapters.length + 1) + ' 章'), html: sanitizeHtml(content) });
  }
  if (!chapters.length) throw new Error('这本书里没解析出章节');
  return { title: title || '未命名 EPUB', author: (authorEl && authorEl.textContent || '').trim(), chapters: chapters };
}

async function importEpubBase64(name, b64, srcPath) {
  try {
    toast('正在解析 EPUB…');
    const bytes = b64ToBytes(b64);
    const parsed = await parseEpubBytes(bytes);
    const book = {
      id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: parsed.title,
      author: parsed.author,
      fmt: 'EPUB',
      size: bytes.length,
      srcPath: srcPath || '',
      chapters: parsed.chapters,
      chaptersCount: parsed.chapters.length,
      createdAt: Date.now(),
      last: null
    };
    const dup = findSameBook(book.title, book.chaptersCount);
    if (dup) { toast('书架里已经有这本了，直接打开'); return dup; }
    await Store.put(book);
    await loadShelf();
    toast('已加入书架：' + book.title + '（' + book.chaptersCount + ' 章）');
    return book;
  } catch (e) {
    console.error(e);
    toast('EPUB 解析失败：' + (e.message || e), 3500);
    return null;
  }
}

/* ---------------- 朗读（系统语音，第一版） ---------------- */
const T = { on: false, ci: 0, si: 0, list: [], rate: 1.0, id: 0, curId: '', paused: false, reanchor: false, internal: false, engine: 'sys', cache: {}, watch: 0, awaiting: false };
const TTS_RATES = [0.7, 1.0, 1.3, 1.6, 2.0];

window.onTtsReady = function (ok) {
  if (!ok && T.on) { toast('系统语音不可用，已停止'); stopReading(); }
};

window.onTts = function (ev, id) {
  if (!T.on) return;
  if (ev === 'start') { setTtsPlaying(true); return; }
  if (ev === 'done') {
    if (id !== T.curId || T.paused) return;
    T.si++;
    setTimeout(function () { ttsSpeakCurrent(); }, 40);
    return;
  }
  if (ev === 'error') {
    if (T.paused || id !== T.curId) return;
    toast('系统语音出错了，已停止');
    stopReading();
  }
};

/* 把一章切成句子（带段落位置，用来定位到页） */
function ttsSplitSentences(ci) {
  const ch = R.book && R.book.chapters && R.book.chapters[ci];
  if (!ch) return [];
  const div = document.createElement('div');
  div.innerHTML = ch.html || '';
  const blocks = Array.from(div.querySelectorAll('p,h1,h2,h3,blockquote,li,pre'));
  const out = [];
  blocks.forEach(function (el, bi) {
    const t = el.textContent || '';
    if (!t.trim()) return;
    const cuts = [];
    for (let i = 0; i < t.length; i++) {
      if ('。！？!?；;…，,、：:'.indexOf(t[i]) >= 0) cuts.push(i + 1);
    }
    cuts.push(t.length);
    let start = 0;
    cuts.forEach(function (end) {
      if (end <= start) return;
      let seg = t.slice(start, end);
      while (seg.length > 90) {
        let cut = seg.lastIndexOf('，', 90);
        if (cut < 30) cut = seg.lastIndexOf(',', 90);
        if (cut < 30) cut = 90;
        out.push({ ci: ci, bi: bi, off: start, len: cut, text: seg.slice(0, cut) });
        start += cut;
        seg = seg.slice(cut);
      }
      if (seg.trim()) {
        const lead = seg.length - seg.replace(/^\s+/, '').length;
        out.push({ ci: ci, bi: bi, off: start + lead, len: seg.trim().length, text: seg.trim() });
      }
      start = end;
    });
  });
  return out;
}

/* 把句子合并成约 60 字的片段（微软对长文本敏感，插件也是小段合成）：一句一请求太频繁，句间会停顿 */
/* 去掉全角括号里的拼音注音，例如（tuó）（shàn）；英文括号不动 */
function stripPinyin(t) {
  // 注意：拼音三声的 ǎǐǒǔǖǘǚǜ 在「拉丁扩展 B」(U+0180–U+024F)，
  // 原来的范围只到 U+017E，所以（pǐ）（ǎ）（nǚ）这类全都没被清掉、照样被念出来。
  // 现在覆盖 Latin-1 字母 + 扩展 A + 扩展 B + 扩展附加，全角括号内的纯拉丁内容一律去掉。
  return String(t || '').replace(/（[A-Za-z\u00C0-\u024F\u1E00-\u1EFF\s]{1,12}）/g, '');
}

/* 按引擎决定合成粒度：
   有精确时间戳/需要连贯的（Edge）→ 合并长大后端到端播；
   没有时间戳的（第三方）→ 一句一合成，播放与高亮天然对齐。 */
function ttsBuildList(ci) {
  return ttsMergeChunks(ttsSplitSentences(ci));   // 统一按段合成（第三方逐句会卡顿，已回退）
}

function ttsMergeChunks(list) {
  const out = [];
  let cur = null;
  list.forEach(function (s) {
    if (!cur || cur.bi !== s.bi || (cur.text.length + s.text.length) > 120) {
      cur = { ci: s.ci, bi: s.bi, off: s.off, len: s.len, end: s.off + s.len, text: s.text, sents: [{ off: s.off, len: s.len, text: s.text }] };
      out.push(cur);
    } else {
      cur.text += s.text;
      cur.len += s.len;
      // end 单独记「最后一句的真实结尾偏移」：len 是各句去掉空白后的长度和，
      // 用它算结尾会比真实位置偏前，导致这段被判成在上一页结束。
      cur.end = s.off + s.len;
      cur.sents.push({ off: s.off, len: s.len, text: s.text });
    }
  });
  return out;
}

function ttsBlocks() {
  // 只取「当前这一份」正文：翻页动画期间 stage 里会同时存在新旧两个 wrap，
  // 直接查 stage 会拿到双份块，索引错位、页码测量也会串到旧的那份上。
  let root = R.flow;
  if (!root) root = $('#stage').querySelector('.scroll-page') || $('#stage');
  return Array.from(root.querySelectorAll('p,h1,h2,h3,blockquote,li,pre'));
}

/* 块内偏移 → 文字节点内的位置 */
function textPosAt(el, off) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let acc = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (acc + n.length > off) return { node: n, i: Math.max(0, Math.min(n.length, off - acc)) };
    acc += n.length;
  }
  return null;
}

/* 某个字「自己」的矩形顶部。
   ⚠️ 以前这里用折叠光标（collapse 的 Range）去量，遇到**段内软换行**的行首时，
   Chromium 会把光标位置报在上一行末尾（换行点本身是二义的）——于是本页第一个字
   被判到上一页：既漏读，又变成上一页多读出来的那一个。
   段首（硬换行）没有二义，所以「第一行是段落开头时一切正常」。
   现在改成量这个字本身的框：字块不可能跨行，没有二义。 */
function charTopAt(el, off) {
  const p = textPosAt(el, off);
  if (!p) return null;
  let a = p.i, b = p.i + 1;
  if (b > p.node.length) { a = Math.max(0, p.i - 1); b = p.i; }
  if (b <= a) return null;
  const r = document.createRange();
  r.setStart(p.node, a);
  r.setEnd(p.node, b);
  const rects = r.getClientRects();
  if (!rects.length) return null;
  return rects[0].top;
}

/* 某个块内偏移落在第几页 */
function pageAtOffset(el, off) {
  const top = charTopAt(el, off);
  if (top === null) return 0;
  const base = R.flow ? R.flow.getBoundingClientRect() : $('#stage').getBoundingClientRect();
  return pageOfOffset(top - base.top);
}

function ttsPageOf(s) {
  if (settings.mode !== 'page') return R.pi;
  const blocks = ttsBlocks();
  const el = blocks[s.bi];
  if (!el) return 0;
  return pageAtOffset(el, s.off);
}

/* 把「起点在更前面的页、尾巴伸进本页」的片段，裁到本页第一个字 */
function ttsTrimToPage(s, pi) {
  const blocks = ttsBlocks();
  const el = blocks[s.bi];
  if (!el || !s.len) return null;
  if (pageAtOffset(el, s.off) >= pi) return null;      // 本来就从本页起，不用裁
  let lo = s.off, hi = s.off + s.len - 1, cut = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pageAtOffset(el, mid) < pi) lo = mid + 1;
    else { cut = mid; hi = mid - 1; }
  }
  if (cut <= s.off) return null;
  const endOff = s.end || (s.off + s.len);
  if (cut >= endOff) return null;
  // 必须从「源码文本」里切：s.text 是各句去掉空白后的拼接串，和源码偏移对不上，
  // 用偏移差直接切 s.text 会多跳几个字（表现为「从本页第二个字开始念」）。
  const src = el.textContent || '';
  const newText = src.slice(cut, endOff);
  if (!newText.trim()) return null;
  const skip = cut - s.off;
  const out = Object.assign({}, s, {
    off: cut,
    len: endOff - cut,
    end: endOff,
    text: newText
  });
  if (s.sents && s.sents.length) {
    out.sents = [];
    let acc = 0;
    s.sents.forEach(function (sn) {
      const a = acc, b = acc + sn.text.length;
      acc = b;
      if (b <= skip) return;
      if (a >= skip) { out.sents.push(sn); return; }
      const k = skip - a;
      out.sents.push({ off: sn.off + k, len: Math.max(1, sn.len - k), text: sn.text.slice(k) });
    });
  }
  return out;
}

/* 缓存键：用「块序号_起始偏移_长度」标识一个片段。
   ⚠️ 以前缓存是按 T.list 的下标做键的。整章一个列表时没问题，
   但翻页模式现在**每页重建列表**，下标 0 在每页都指不同内容，
   于是会播出别的页缓存下来的音频。改成按内容做键就彻底不会串。 */
function chunkKey(c) {
  return c ? (c.bi + '_' + c.off + '_' + c.len) : '';
}

/* ============================================================
   翻页模式的朗读：直接按「本页的文字范围」切块
   ------------------------------------------------------------
   以前是「整章切段 → 事后把段对齐到页码」，精度全靠推断，
   于是出现「从上一页末尾开始」「差一个字」这些不稳定现象。
   现在改成：先算出本页覆盖的字符区间，再在区间内切块 —— 天然精确。
   ============================================================ */
function pageTextParts(pi) {
  const blocks = ttsBlocks();
  const out = [];
  const n = blocks.length;
  if (!n) return out;
  // 块是按文档顺序的，页码单调不减 → 先二分找到第一个「结尾到达本页」的块
  let lo = 0, hi = n - 1, first = n;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    const el = blocks[m];
    const total = (el.textContent || '').length;
    if (!total) { lo = m + 1; continue; }
    if (pageAtOffset(el, total - 1) < pi) lo = m + 1;
    else { first = m; hi = m - 1; }
  }
  for (let bi = first; bi < n; bi++) {
    const el = blocks[bi];
    const src = el.textContent || '';
    const total = src.length;
    if (!total) continue;
    if (pageAtOffset(el, 0) > pi) break;          // 这一整块都在后面的页
    // 块内二分：第一个落在本页（或更后）的字符
    let a = total;
    { let l = 0, r = total - 1, c = -1;
      while (l <= r) { const m = (l + r) >> 1;
        if (pageAtOffset(el, m) < pi) l = m + 1; else { c = m; r = m - 1; } }
      if (c >= 0) a = c; }
    if (a >= total) continue;
    // 第一个落在本页之后的字符 = 本块在本页的结束位置
    let b = total;
    { let l = 0, r = total - 1, c = -1;
      while (l <= r) { const m = (l + r) >> 1;
        if (pageAtOffset(el, m) > pi) { c = m; r = m - 1; } else l = m + 1; }
      if (c >= 0) b = c; }
    if (b <= a) continue;
    out.push({ bi: bi, off: a, text: src.slice(a, b) });
  }
  return out;
}

function ttsBuildPageList(pi) {
  const out = [];
  pageTextParts(pi).forEach(function (p) {
    let rest = p.text, used = 0;
    while (rest.length) {
      let cut = Math.min(120, rest.length);
      if (cut < rest.length) {
        const seg = rest.slice(0, cut);
        const at = Math.max(seg.lastIndexOf('。'), seg.lastIndexOf('！'), seg.lastIndexOf('？'),
                            seg.lastIndexOf('；'), seg.lastIndexOf('，'));
        if (at >= 30) cut = at + 1;
      }
      const piece = rest.slice(0, cut);
      const lead = piece.length - piece.replace(/^\s+/, '').length;
      const trimmed = piece.trim();
      if (trimmed) {
        const off = p.off + used + lead;
        out.push({
          ci: R.ci, bi: p.bi, off: off, len: trimmed.length,
          end: p.off + used + piece.length, text: trimmed,
          sents: [{ off: off, len: trimmed.length, text: trimmed }]
        });
      }
      used += cut;
      rest = rest.slice(cut);
    }
  });
  return out;
}

/* 给定页码，找出应从第几段开始念（并把跨页的那段裁到页首） */
function ttsIndexForPage(pi) {
  if (settings.mode !== 'page') return 0;   // 上下滚动：从章首开始
  const L = T.list;
  if (!L || !L.length) return 0;
  let lo = 0, hi = L.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ttsPageOfEnd(L[mid]) < pi) lo = mid + 1;
    else { ans = mid; hi = mid - 1; }
  }
  if (ans < 0) return 0;
  const trimmed = ttsTrimToPage(L[ans], pi);
  if (trimmed) L[ans] = trimmed;
  return ans;
}

function ttsPageOfEnd(s) {
  if (settings.mode !== 'page') return R.pi;
  const blocks = ttsBlocks();
  const el = blocks[s.bi];
  if (!el) return 0;
  const endOff = Math.max(0, ((s.end || ((s.off || 0) + (s.len || 0))) - 1));
  return pageAtOffset(el, endOff);
}

/* 播放进度 → 当前句（高亮只标这一句） */
let WORD_TIMING = [];
let WORD_TEXT = "";

/* Edge 的 word boundary：把「第几毫秒念到哪个词」映射成文本位置 */
function takeWordMeta(metaJson) {
  WORD_TIMING = [];
  try {
    const o = JSON.parse(metaJson || "{}");
    const list = o.Metadata || [];
    list.forEach(function (m) {
      if (!m || m.Type !== "WordBoundary") return;
      const d = m.Data || {};
      const w = (d.text && d.text.Text) || "";
      if (!w) return;
      WORD_TIMING.push({ ms: Number(d.Offset || 0) / 10000, text: w });
    });
  } catch (e) { WORD_TIMING = []; }
  const src = WORD_TEXT || "";
  let pos = 0;
  WORD_TIMING.forEach(function (w) {
    const i = src.indexOf(w.text, pos);
    w.at = i >= 0 ? i : pos;
    pos = w.at + w.text.length;
    w.len = w.text.length;
  });
}

const HL_PUNC = '，。！？；：、,.!?;:…—“”‘’"\'（）()《》〈〉「」『』【】〔〕· ';

/* 首尾都去掉标点（引号、逗号、句号…），至少保留 1 个字 */
function trimBoth(text, len) {
  const t = text || '';
  let a = 0, b = Math.min(len || 0, t.length);
  while (b - a > 1 && HL_PUNC.indexOf(t[a]) >= 0) a++;
  let changed = true;
  while (changed && b - a > 1) {
    changed = false;
    if (HL_PUNC.indexOf(t[b - 1]) >= 0) { b--; changed = true; }
  }
  if (b <= a) return { a: 0, len: Math.min(1, t.length) };
  return { a: a, len: b - a };
}

function trimPunc(text, len) {
  const t = text || '';
  let n = Math.min(len || 0, t.length);
  let changed = true;
  while (changed && n > 2) {
    changed = false;
    if (HL_PUNC.indexOf(t[n - 1]) >= 0) { n--; changed = true; }
  }
  return Math.max(2, n);
}

function ttsFollowSentence(chunk) {
  clearTimeout(T.follow);
  T.follow = setTimeout(function tick() {
    if (!T.on || T.paused || !chunk || !chunk.sents || !chunk.sents.length) return;
    let pos = 0, dur = 0;
    try {
      const r = String(AndroidBridge.mediaPos() || "0,0").split(',');
      pos = parseInt(r[0], 10) || 0;
      dur = parseInt(r[1], 10) || 0;
    } catch (e) {}
    if (dur <= 0) { T.retryDur = (T.retryDur || 0) + 1; } else { T.retryDur = 0; }
    if (WORD_TIMING.length && dur > 0 && chunk.text === WORD_TEXT) {
      let cw = WORD_TIMING[0];
      for (let i = 0; i < WORD_TIMING.length; i++) {
        if (WORD_TIMING[i].ms <= pos) cw = WORD_TIMING[i]; else break;
      }
      const key = cw.at || 0;
      if (!T.curSent || T.curSent.off !== (chunk.off + key)) {
        const tr = trimBoth(cw.text || '', cw.len || 1);
        T.curSent = { bi: chunk.bi, off: chunk.off + key + tr.a, len: tr.len };
        ttsMark(T.curSent);
        // 翻页模式下这里不再按「当前句」校正页码：每页的朗读列表本来就只含本页文字，
        // 它不可能跳到别的页；再校正只会跟翻页动画抢滚动位置，造成「读的对、显示不对」。
        // 翻页统一由 ttsNextPage → alignPageToReading 负责。
      }
      T.follow = setTimeout(tick, 250);
      return;
    }
    if (dur > 0) {
      const total = chunk.text.length;
      const done = Math.max(0, Math.min(1, pos / dur));
      const at = done * total;
      // 找到累计字数覆盖 at 的那一句
      let acc = 0, cur = chunk.sents[0];
      for (let i = 0; i < chunk.sents.length; i++) {
        const sd = chunk.sents[i];
        if (at <= acc + (sd.len || 0) || i === chunk.sents.length - 1) { cur = sd; break; }
        acc += sd.len || 0;
      }
      if (!T.curSent || T.curSent.off !== cur.off || T.curSent.bi !== chunk.bi) {
        const tr2 = trimBoth(cur.text || '', cur.len || 1);
        T.curSent = { bi: chunk.bi, off: cur.off + tr2.a, len: tr2.len };
        ttsMark(T.curSent);
        // 同上：翻页交给 ttsNextPage，这里不抢滚动位置。
      }
    }
    T.follow = setTimeout(tick, 400);
  }, 400);
}

function ttsClearMark() {
  const m = document.querySelector('mark.speech');
  if (!m) return;
  const p = m.parentNode;
  while (m.firstChild) p.insertBefore(m.firstChild, m);
  p.removeChild(m);
  try { p.normalize(); } catch (e) {}
}

function ttsMark(s) {
  ttsClearMark();
  const blocks = ttsBlocks();
  const el = blocks[s.bi];
  if (!el) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let total = 0;
  while (walker.nextNode()) { nodes.push({ n: walker.currentNode, s: total }); total += walker.currentNode.length; }
  let st = null, en = null;
  for (let i = 0; i < nodes.length; i++) {
    const it = nodes[i], l = it.n.length;
    if (!st && s.off >= it.s && s.off < it.s + l) st = { node: it.n, i: s.off - it.s };
    if (!en && s.off + s.len > it.s && s.off + s.len <= it.s + l) en = { node: it.n, i: s.off + s.len - it.s };
  }
  if (!st || !en) return;
  const r = document.createRange();
  r.setStart(st.node, st.i);
  r.setEnd(en.node, en.i);
  const mk = document.createElement('mark');
  mk.className = 'speech';
  try { r.surroundContents(mk); } catch (e) {}
}

function setTtsPlaying(v) {
  const b = $('#ttsPlay');
  if (b) b.textContent = v ? '⏸' : '▶';
}

function ttsUpdateBar() {
  const info = $('#ttsInfo');
  if (!info) return;
  const eng = T.engine === 'edge' ? 'Edge' : (T.engine === 'third' ? '第三方' : '系统');
  info.textContent = (T.si + 1) + '/' + T.list.length + ' 段 · ' + eng;
  $('#ttsRate').textContent = T.rate.toFixed(1) + '×';
}

function ttsSpeakCurrent() {
  if (T.cache) {
    const ck = Object.keys(T.cache);
    if (ck.length > 14) {
      // 键不再是下标，按插入顺序丢掉最旧的（正在合成的不丢）
      ck.slice(0, ck.length - 14).forEach(function (k) {
        if (T.cache[k] && !T.cache[k].pending) delete T.cache[k];
      });
    }
  }
  if (!T.on) return;
  let s = T.list[T.si];
  if (!s) {
    if (settings.mode === 'page' && R.pi < R.pages - 1) { ttsNextPage(); return; }
    ttsNextChapter();
    return;
  }
  if (settings.mode === 'page') {
    const pg = ttsPageOf(s);
    if (pg !== R.pi) {
      const step = pg - R.pi;
      R.pi = pg;
      // 和手动翻页保持一致：单页步进用立体翻页，跨多页才用直接跳。
      // （以前一律 applyPage(true)，表现是「向上滚动一页」，观感和手动翻页不一致）
      if (settings.flip === 'book' && Math.abs(step) === 1) animateBookFlip(step > 0 ? 1 : -1);
      else applyPage(true);
      updateFoot(); updateProgressUI(); updateMarkBtn();
    }
  } else {
    // 滚动模式：滚到「这一句」的位置，而不是整段。
    // 用 scrollIntoView 是对整个 <p> 居中——TXT 小说整章常是一大段，
    // 那一段的中心就是章节正中间，于是每次都跳到章节中部。
    try {
      const blocks = ttsBlocks();
      const el = blocks[s.bi];
      const stage = $('#stage');
      if (el && stage) {
        const r = rangeAtOffset(el, s.off);
        const box = (r && r.getBoundingClientRect) ? r.getBoundingClientRect() : null;
        const stRect = stage.getBoundingClientRect();
        if (box && box.top >= stRect.top - 4 && box.top <= stRect.bottom - 80) {
          // 已经在可视区内，不打扰
        } else if (box) {
          const target = stage.scrollTop + (box.top - stRect.top) - stage.clientHeight * 0.3;
          stage.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
        }
      }
    } catch (e) {}
  }
  s = Object.assign({}, s, { text: stripPinyin(s.text) });
  WORD_TEXT = s.text; WORD_TIMING = [];
  // 加高亮要拆旧标、套新标，都是在当前位置上方改 DOM；即便关了滚动锚定，
  // 某些内核仍会顺手挪一下 scrollTop。这里量一次、被挪了就摆回去。
  const _clip = (settings.mode === 'page') ? pageClip() : null;
  const _keepTop = _clip ? _clip.scrollTop : null;
  ttsMark(s);
  if (_clip && _keepTop !== null && Math.abs(_clip.scrollTop - _keepTop) > 1) {
    _clip.scrollTop = _keepTop;
  }
  T.paused = false;
  setTtsPlaying(true);
  ttsUpdateBar();

  const cfg = ttsLive(ttsCfg());
  appLog('SPEAK si=' + T.si + ' edgeOn=' + cfg.edgeOn + ' hasEdge=' + (typeof AndroidBridge !== 'undefined' && !!AndroidBridge.edgeSpeak));
  if (cfg.edgeOn && typeof AndroidBridge !== 'undefined' && AndroidBridge.edgeSpeak) {
    T.engine = 'edge';
    ttsPill('合成中…', 0);
    ttsWatchdog();
    const ck = chunkKey(s);
    const hit = T.cache[ck];
    if (hit && hit.path) {
      WORD_TEXT = s.text; WORD_TIMING = [];
      if (hit.meta) takeWordMeta(hit.meta);
      delete T.cache[ck];
      clearTimeout(T.watch);
      ttsPill('播放中', 1500);
      try { AndroidBridge.playFile(hit.path, 1); } catch (e) { ttsFallback(s, ''); }
      T.curSent = null;
      ttsFollowSentence(s);
      ttsPrefetch();
      return;
    }
    appLog('READ dispatch len=' + s.text.length + ' rate=' + T.rate + ' voice=' + cfg.edgeVoice);
    setTimeout(ttsPrefetch, 300);   // 当前段在合成时，提前备下一段
    edgeSynth(s.text, cfg.edgeVoice, T.rate, 'read@' + ck).catch(function (e) {
      appLog('READ dispatch FAIL ' + (e.message || e));
      ttsFallback(s, 'Edge 令牌失败：' + (e.message || e));
    });
    return;
  }
  ttsFallback(s, '');
}

function ttsFallback(s, why) {
  if (!s) return;
  const cfg = ttsLive(ttsCfg());
  if (cfg.thirdOn && cfg.thirdUrl && cfg.thirdKey && typeof AndroidBridge !== 'undefined') {
    T.engine = 'third';
    if (why) appendStatus(why, 'bad');
    const rk = 'read@' + chunkKey(s);   // 和 Edge 共用同一个回调分支（按内容核对）
    if (cfg.provider === 'minimax') {
      try { AndroidBridge.httpPostMiniMax(cfg.thirdUrl, cfg.groupId, cfg.thirdKey, cfg.thirdModel, cfg.thirdVoice, s.text, T.rate, rk); } catch (e) { ttsSystemSpeak(s); }
    } else {
      try {
        const headers = { 'Authorization': 'Bearer ' + cfg.thirdKey };
        const body = JSON.stringify({ model: cfg.thirdModel || 'tts-1', input: s.text, voice: cfg.thirdVoice || 'alloy' });
        AndroidBridge.httpPostAudio(ttsSpeechUrl(cfg.thirdUrl), JSON.stringify(headers), body, rk);
      } catch (e) { ttsSystemSpeak(s); }
    }
    return;
  }
  ttsSystemSpeak(s);
}

function ttsSystemSpeak(s) {
  if (!s || !T.on) return;
  const cfg = ttsLive(ttsCfg());
  if (cfg.sysOn === false) {
    ttsPill('三套语音都不可用', 4000);
    ttsFailDialog(window.__lastErr || 'Edge 和第三方都没成功，系统语音已关闭');
    stopReading();
    return;
  }
  T.engine = 'sys';
  T.curId = 'u' + (++T.id);
  ttsUpdateBar();
  try { AndroidBridge.ttsSpeak(s.text, T.curId, T.rate); }
  catch (e) { toast('朗读失败：' + (e.message || e)); stopReading(); }
}

/* 把「本页第一个字」精确对齐到剪裁区顶部。
   ------------------------------------------------------------------
   朗读的定位（按页切块）和页面的显示（scrollTop = pageTops[pi]）本来是两套
   独立计算：pageTops 只在章节排版时算一次，之后只要排版有极微小的变化就过期，
   加上 ttsFollowSentence 的轮询还会按「当前句」再调一次位置——两边一旦有偏差，
   就会出现「读的内容对、显示不对」，手动回翻一页再翻回来才重新对齐。
   这里改成：翻页后直接用**驱动朗读的同一份数据**去对齐显示，
   两边同源，物理上不可能再分叉。 */
function alignPageToReading() {
  if (settings.mode !== 'page' || !T.list || !T.list.length) return;
  const clip = pageClip();
  if (!clip || !R.flow) return;
  const f = T.list[0];
  const blocks = ttsBlocks();
  const el = blocks[f.bi];
  if (!el) return;
  const top = charTopAt(el, f.off);
  if (top === null) return;
  const clipTop = clip.getBoundingClientRect().top;
  const dx = top - clipTop;          // 正数=这个字现在压在顶部下方，需要往下滚
  if (Math.abs(dx) > 1) clip.scrollTop = Math.max(0, clip.scrollTop + dx);
}

/* 念完本页 → 翻到下一页并重建本页列表 */
function ttsNextPage() {
  if (!T.on || !R.book) { stopReading(); return; }
  if (R.pi >= R.pages - 1) { ttsNextChapter(); return; }
  R.pi += 1;
  const useFlip = (settings.flip === 'book');
  if (useFlip) animateBookFlip(1); else applyPage(true);
  updateFoot(); updateProgressUI(); updateMarkBtn();
  saveProgress();
  // 立体翻页要等 520ms 收尾、R.flow 才指向新页，必须等它完成再按新页切块
  const wait = useFlip ? 560 : 160;
  setTimeout(function () {
    if (!T.on) return;
    T.list = ttsBuildPageList(R.pi);
    T.si = 0;
    if (!T.list.length) { ttsNextPage(); return; }   // 空页直接跳过
    alignPageToReading();                            // 显示对齐到朗读起点
    ttsSpeakCurrent();
  }, wait);
}

function ttsNextChapter() {
  if (!R.book) { stopReading(); return; }
  if (R.ci + 1 >= R.book.chapters.length) { toast('全书读完了'); stopReading(); return; }
  R.ci += 1;
  T.internal = true;
  layoutChapter(R.ci, 0, 0);
  T.internal = false;
  saveProgress();
  T.ci = R.ci;
  T.si = 0;
  T.list = (settings.mode === 'page') ? ttsBuildPageList(R.pi) : ttsBuildList(R.ci);
  ttsSpeakCurrent();
}

/* 用户手动翻页/跳章：控制权交还用户 → 暂停语音 */
function onUserPageChange() {
  if (!T.on || T.paused) return;
  T.paused = true;
  T.reanchor = true;
  try { AndroidBridge.ttsStop(); } catch (e) {}
  setTtsPlaying(false);
  toast('已暂停朗读，点播放从本页继续');
}

/* 从当前页第一句重新锚定 */
function ttsResumeFromPage() {
  T.ci = R.ci;
  T.list = (settings.mode === 'page') ? ttsBuildPageList(R.pi) : ttsBuildList(R.ci);
  if (!T.list.length) { stopReading(); return; }
  T.si = ttsIndexForPage(R.pi);
  T.paused = false;
  T.reanchor = false;
  ttsSpeakCurrent();
}

function startReading() {
  appLog('START READING book=' + (R.book ? R.book.title : '') + ' ci=' + R.ci);
  const c0 = ttsLive(ttsCfg());
  appLog('CFG edgeOn=' + c0.edgeOn + ' thirdOn=' + c0.thirdOn + ' sysOn=' + c0.sysOn + ' bridge=' + (typeof AndroidBridge) + ' edgeSpeak=' + (typeof AndroidBridge !== 'undefined' && !!AndroidBridge.edgeSpeak));
  if (!R.book) return;
  if (typeof AndroidBridge === 'undefined') { toast('网页预览里没有系统语音'); return; }
  let st = -1;
  try { st = AndroidBridge.ttsState(); } catch (e) { st = -1; }
  if (st < 1) { toast('这台设备的系统语音不可用（可在系统设置里装语音引擎）', 3000); return; }
  T.on = true; T.paused = false;
  const cfg = ttsCfg();
  T.rate = cfg.rate || 1.0;
  try { if (cfg.sysVoice) AndroidBridge.ttsSetVoice(cfg.sysVoice); } catch (e) {}
  T.ci = R.ci;
  T.list = (settings.mode === 'page') ? ttsBuildPageList(R.pi) : ttsBuildList(R.ci);
  if (!T.list.length) { toast('这一章没有可读的文字'); stopReading(); return; }
  // 从当前页的第一句开始
  T.si = ttsIndexForPage(R.pi);
  $('#reader').classList.add('tts-on');
  try { if (ttsCfg().bgPlay) AndroidBridge.startBg(R.book ? R.book.title : ''); } catch (e) {}
  ttsUpdateBar();
  ttsSpeakCurrent();
  toast('开始朗读');
}

function stopReading() {
  try { AndroidBridge.stopBg(); } catch (e) {}
  clearTimeout(T.watch);
  clearTimeout(T.follow);
  ttsPill('');
  T.on = false;
  T.paused = false;
  try { AndroidBridge.ttsStop(); } catch (e) {}
  try { AndroidBridge.stopPlay(); } catch (e) {}
  ttsClearMark();
  const rd = $('#reader');
  if (rd) rd.classList.remove('tts-on');
  setTtsPlaying(false);
}

function ttsTogglePlay() {
  if (!T.on) { startReading(); return; }
  if (T.paused) {
    if (T.reanchor) { ttsResumeFromPage(); return; }
    T.paused = false;
    ttsSpeakCurrent();
    return;
  }
  T.paused = true;
  try { AndroidBridge.ttsStop(); } catch (e) {}
  setTtsPlaying(false);
}

function ttsStep(d) {
  if (!T.on) return;
  T.si = Math.max(0, Math.min(T.list.length - 1, T.si + d));
  ttsSpeakCurrent();
}

function ttsCycleRate() {
  const i = TTS_RATES.indexOf(T.rate);
  T.rate = TTS_RATES[(i + 1) % TTS_RATES.length];
  ttsUpdateBar();
  if (T.on) ttsSpeakCurrent();
}

function toggleTts() {
  if (T.on) stopReading(); else startReading();
}

/* ---------------- 语音设置页 ---------------- */
const EDGE_VOICES = [
  ['zh-CN-XiaoxiaoNeural', '晓晓 · 女声（温柔）'],
  ['zh-CN-XiaoyiNeural', '晓伊 · 女声（活泼）'],
  ['zh-CN-YunxiNeural', '云希 · 男声'],
  ['zh-CN-YunjianNeural', '云健 · 男声（浑厚）'],
  ['zh-TW-HsiaoChenNeural', '曉臻 · 女声（台湾）']
];

function ttsCfg() {
  if (!settings.tts) {
    settings.tts = {
      edgeOn: true, edgeVoice: 'zh-CN-XiaoxiaoNeural', sysOn: true, bgPlay: false,
      thirdOn: false, provider: 'compat', groupId: '', thirdUrl: '', thirdKey: '', thirdModel: 'tts-1', thirdVoice: 'alloy',
      sysVoice: '', rate: 1.0
    };
  }
  return settings.tts;
}

const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer', 'ash', 'ballad', 'coral', 'sage'];

function voiceOptions(t) {
  const list = (t.provider === 'minimax') ? MM_VOICES.slice() : OPENAI_VOICES.slice();
  if (t.thirdVoice && list.indexOf(t.thirdVoice) < 0) list.unshift(t.thirdVoice);
  const cur = t.thirdVoice || list[0];
  if (list.indexOf(cur) < 0) list.unshift(cur);
  return list.map(function (id) {
    return '<option value="' + id + '"' + (cur === id ? ' selected' : '') + '>' + id + '</option>';
  }).join('');
}

const MM_MODELS = ['speech-01-turbo', 'speech-01', 'speech-02-turbo', 'speech-02-hd'];
const MM_VOICES = ['female-shaonv', 'female-tianmei', 'female-yujie', 'male-qingnian', 'male-houzhong'];

function modelOptions(t) {
  const list = (t.provider === 'minimax')
    ? MM_MODELS.slice()
    : ((t.thirdModels && t.thirdModels.length) ? t.thirdModels : ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts']);
  const cur = t.thirdModel || list[0];
  if (list.indexOf(cur) < 0) list.unshift(cur);
  return list.map(function (id) {
    return '<option value="' + esc(id) + '"' + (cur === id ? ' selected' : '') + '>' + esc(id) + '</option>';
  }).join('');
}

function ttsModelsUrl(u) {
  u = (u || '').trim();
  if (!u) return '';
  if (/\/audio\/speech\/?$/.test(u)) return u.replace(/\/audio\/speech\/?$/, '/models');
  if (/\/v1\/?$/.test(u)) return u.replace(/\/$/, '') + '/models';
  return u.replace(/\/$/, '') + '/models';
}

function appendStatus(msg, kind) {
  const el = $('#ttsTestStatus');
  if (!el) return;
  const prev = (el.textContent || '').trim();
  el.textContent = prev ? (prev + ' → ' + msg) : msg;
  el.className = 'set-status' + (kind ? ' ' + kind : '');
}

function setStatus(id, msg, kind) {
  const el = $('#' + id);
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'set-status' + (kind ? ' ' + kind : '');
}

function ttsSpeechUrl(u) {
  u = (u || '').trim().replace(/\/$/, '');
  if (!u) return '';
  if (/\/audio\/speech$/.test(u)) return u;
  if (/\/v1$/.test(u)) return u + '/audio/speech';
  return u + '/audio/speech';
}

const TEST_TEXT = '这是大肥鱼看书图文工作台的朗读试听，你好呀。';

/* 优先读界面上的实时值，避免“刚填完还没失焦”读不到 */
function ttsLive(t) {
  const get = function (id, fallback) {
    const el = $('#' + id);
    return el && el.value !== undefined && el.value !== '' ? el.value.trim() : (fallback || '');
  };
  const chk = function (id, fallback) {
    const el = $('#' + id);
    return el ? !!el.checked : fallback;
  };
  return {
    edgeOn: chk('ttsEdgeOn', t.edgeOn),
    sysOn: chk('ttsSysOn', t.sysOn !== false),
    thirdOn: chk('ttsThirdOn', t.thirdOn),
    provider: t.provider || 'compat',
    groupId: get('ttsGroupId', t.groupId || ''),
    thirdUrl: get('ttsUrl', t.thirdUrl),
    thirdKey: get('ttsKey', t.thirdKey),
    thirdModel: get('ttsModelCustom', t.thirdModelCustom) || get('ttsModel', t.thirdModel),
    thirdVoice: get('ttsVoiceCustom', t.thirdVoiceCustom) || get('ttsVoice', t.thirdVoice),
    rate: t.rate,
    edgeVoice: t.edgeVoice,
    sysVoice: t.sysVoice
  };
}

/* 计算 Edge 的 Sec-MS-GEC v2 令牌（用打包进来的参考实现） */
async function edgeToken() {
  const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const sec = Math.floor(Date.now() / 1000) + 11644473600;
  const rounded = sec - (sec % 300);
  const input = String(rounded * 10000000) + TOKEN;
  if (typeof window.hashSecMsGecV2 !== 'function') throw new Error('令牌模块没加载');
  return await window.hashSecMsGecV2(input);
}

/* 统一入口：算令牌 → 交给原生去连 WebSocket */
async function edgeSynth(text, voice, rate, cbId) {
  const token = await edgeToken();
  window.__lastToken = token;
  AndroidBridge.edgeSpeak(text, voice || 'zh-CN-XiaoxiaoNeural', rate, token, cbId);
}

function testTtsChain() {
  const t = ttsLive(ttsCfg());
  if (typeof AndroidBridge === 'undefined') { setStatus('ttsTestStatus', '网页预览里不能试听', 'bad'); return; }

  setStatus('ttsTestStatus', '开关：① ' + (t.edgeOn ? '开' : '关') + ' · ② ' + (t.thirdOn ? '开' : '关') + ' · ③ ' + (t.sysOn ? '开' : '关'));
  // ① Edge
  if (t.edgeOn) {
    appendStatus('① 正在请求 Edge 语音…');
    window.__testLayer = '①';
    edgeSynth(TEST_TEXT, t.edgeVoice || 'zh-CN-XiaoxiaoNeural', t.rate, 'test').catch(function (e) {
      appendStatus('① 令牌计算失败：' + (e.message || e), 'bad');
    });
    return;
  } else {
    appendStatus('① Edge 已关闭');
  }

  // ② 第三方
  if (!t.thirdOn) {
    setStatus('ttsTestStatus', '② 未开启，直接试 ③ 系统语音');
  } else if (!t.thirdUrl || !t.thirdKey) {
    setStatus('ttsTestStatus', '② 缺少接口地址或密钥，直接试 ③ 系统语音');
  }
  if (t.thirdOn && t.thirdUrl && t.thirdKey) {
    const t2 = t;
    window.__testLayer = '②';
    if (t2.provider === 'minimax') {
      appendStatus('② 正在请求 MiniMax 语音…');
      try {
        AndroidBridge.httpPostMiniMax(t2.thirdUrl, t2.groupId, t2.thirdKey, t2.thirdModel, t2.thirdVoice, TEST_TEXT, t2.rate, 'test');
      } catch (e) { setStatus('ttsTestStatus', '② 请求失败：' + (e.message || e), 'bad'); }
      return;
    }
    const url = ttsSpeechUrl(t2.thirdUrl);
    setStatus('ttsTestStatus', '② 正在请求第三方语音…');
    const headers = { 'Authorization': 'Bearer ' + t2.thirdKey };
    const body = JSON.stringify({
      model: t2.thirdModel || 'tts-1',
      input: TEST_TEXT,
      voice: t2.thirdVoice || 'alloy'
    });
    try { AndroidBridge.httpPostAudio(url, JSON.stringify(headers), body, 'test'); }
    catch (e) { setStatus('ttsTestStatus', '② 请求失败：' + (e.message || e), 'bad'); }
    return;
  }

  // ③ 系统
  useSystemTest(t);
}

function useSystemTest(t) {
  if (t.sysOn === false) { appendStatus('③ 系统语音已关闭（没得可用）', 'bad'); return; }
  const st = (typeof AndroidBridge !== 'undefined') ? AndroidBridge.ttsState() : -1;
  if (st < 1) { appendStatus('③ 系统语音不可用', 'bad'); return; }
  try {
    AndroidBridge.ttsSetVoice(t.sysVoice || '');
    AndroidBridge.ttsSpeak(TEST_TEXT, 'test' + Date.now(), t.rate);
    appendStatus('③ 用系统语音试听中', 'ok');
  } catch (e) { appendStatus('③ 失败：' + (e.message || e), 'bad'); }
}

/* 念第 N 段时，后台把第 N+1 段也合成好 */
function appLog(msg) {
  try { if (typeof AndroidBridge !== 'undefined' && AndroidBridge.appendLog) AndroidBridge.appendLog(msg); } catch (e) {}
}

let pillTimer = 0;
function ttsPill(msg, ms) {
  const el = $('#ttsPill');
  if (!el) return;
  if (!msg) { el.classList.remove('show'); return; }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(pillTimer);
  if (ms !== 0) pillTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2500);
}

/* 合成超时兜底：12 秒还没音频就认定这一层失败 */
function ttsWatchdog() {
  clearTimeout(T.watch);
  T.watch = setTimeout(function () {
    if (!T.on) return;
    appLog('WATCHDOG timeout, 换下一层');
    ttsPill('合成超时，换下一层…', 3000);
    ttsAdvanceOrFallback(T.list[T.si]);
  }, 45000);
}

function ttsPrefetch() {
  if (!T.on || T.engine !== 'edge') return;
  const cfg = ttsLive(ttsCfg());
  if (!cfg.edgeOn) return;
  // 翻页模式：一页约 300~400 字 ≈ 3~4 段，预取 2 段只够半页，翻页会断音。
  // 扩到 8 段（约 2 页），保证下一页已经合成好；滚动模式顺序播、不需要那么多。
  const ahead = (settings.mode === 'page') ? 8 : 2;
  for (let d = 1; d <= ahead; d++) {
    const nc = T.list[T.si + d];
    if (!nc) continue;
    const ck = chunkKey(nc);
    if (T.cache[ck]) continue;
    T.cache[ck] = { pending: true };
    // ⚠️ 这里必须和播放路径一样先 stripPinyin，否则缓存的音频里带着（pǐ）这种注音，
    // 轮到这段时直接从缓存播放，拼音就被念出来了。
    edgeSynth(stripPinyin(nc.text), cfg.edgeVoice, T.rate, 'pf@' + ck).catch(function () { delete T.cache[ck]; });
  }
}

/* 失败弹窗：不自动消失，方便截图/复制 */
function ttsFailDialog(reason) {
  try {
    const mask = document.createElement('div');
    mask.className = 'dialog-mask';
    const box = document.createElement('div');
    box.className = 'dialog';
    const tok = (window.__lastToken || '').slice(0, 13);
    box.innerHTML = '<h4>朗读失败</h4>' +
      '<p>' + esc(String(reason || '未知原因')) + (tok ? ('\n令牌：' + esc(tok) + '…') : '') + '</p>' +
      '<div class="dialog-acts"><button data-d="1" class="danger">知道了</button></div>';
    mask.appendChild(box);
    document.body.appendChild(mask);
    mask.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-d]')) mask.remove();
    });
  } catch (e) { toast(String(reason || '朗读失败'), 5000); }
}

function ttsAdvanceOrFallback(s) {
  if (!T.on) return;
  if (T.engine === 'edge') { ttsFallback(s, 'Edge 合成失败'); return; }
  if (T.engine === 'third') { ttsSystemSpeak(s); return; }
  ttsFailDialog(window.__lastErr || '这一句读不出来');
  stopReading();
}

window.onAppBackground = function () {
  try {
    if (!ttsCfg().bgPlay && T.on) {
      stopReading();
      toast('已停止朗读（后台播放未开启）');
    }
  } catch (e) {}
};

window.onBgAction = function (what) {
  if (what === 'toggle') { ttsTogglePlay(); return; }
  if (what === 'stop') { stopReading(); return; }
};

window.onMediaDone = function () {
  clearTimeout(T.follow);
  if (!T.on || T.paused) return;
  clearTimeout(T.watch);
  T.si++;
  setTimeout(function () { ttsSpeakCurrent(); }, 40);
};

window.onAudio = function (cbId, path, status, meta) {
  if (typeof cbId === 'string' && cbId.indexOf('pf@') === 0) {
    const key = cbId.slice(3);
    if (path) T.cache[key] = { path: path, meta: meta || "" }; else delete T.cache[key];
    return;
  }
  if (typeof cbId === 'string' && cbId.indexOf('read@') === 0) {
    if (!T.on) return;
    const key = cbId.slice(5);
    const cur = T.list[T.si];
    // 用内容键核对：如果期间已经翻页/换段，这次结果就作废，
    // 否则会拿上一段的音频去播当前段（表现为「念的是前面页的内容」）。
    if (!cur || key !== chunkKey(cur)) return;
    appLog('READ callback key=' + key + ' path=' + (path ? path.slice(-24) : '') + ' status=' + status);
    if (path) {
      clearTimeout(T.watch);
      T.cache[key] = { path: path };
      ttsPill('播放中', 1500);
      try { AndroidBridge.playFile(path, 1); } catch (e) { ttsAdvanceOrFallback(cur); }
      T.curSent = null;
      ttsFollowSentence(cur);
      setTimeout(ttsPrefetch, 800);
    } else {
      delete T.cache[key];
      window.__lastErr = 'Edge：' + String(status || '无返回');
      ttsPill(window.__lastErr, 15000);
      ttsAdvanceOrFallback(cur);
    }
    return;
  }
  if (cbId !== 'test') return;
  const t = ttsCfg();
  const layer = window.__testLayer || '②';
  if (!path) {
    appendStatus(layer + ' 失败（' + status + '），改用下一层', 'bad');
    if (layer === '①' && t.thirdOn && t.thirdUrl && t.thirdKey) {
      // ① 失败时继续试 ②
      const t2 = ttsLive(t);
      if (t2.provider === 'minimax') {
        window.__testLayer = '②';
        appendStatus('② 正在请求 MiniMax 语音…');
        try { AndroidBridge.httpPostMiniMax(t2.thirdUrl, t2.groupId, t2.thirdKey, t2.thirdModel, t2.thirdVoice, TEST_TEXT, t2.rate, 'test'); } catch (e) {}
        return;
      }
      window.__testLayer = '②';
      appendStatus('② 正在请求第三方语音…');
      try {
        const url = ttsSpeechUrl(t2.thirdUrl);
        const headers = { 'Authorization': 'Bearer ' + t2.thirdKey };
        const body = JSON.stringify({ model: t2.thirdModel || 'tts-1', input: TEST_TEXT, voice: t2.thirdVoice || 'alloy' });
        AndroidBridge.httpPostAudio(url, JSON.stringify(headers), body, 'test');
      } catch (e) {}
      return;
    }
    useSystemTest(t);
    return;
  }
  appendStatus(layer + ' 成功，正在播放', 'ok');
  try { AndroidBridge.playFile(path, t.rate); } catch (e) { setStatus('ttsTestStatus', '② 播放失败：' + (e.message || e), 'bad'); }
};

window.onMediaError = function (msg) { setStatus('ttsTestStatus', '播放失败：' + msg, 'bad'); };

function fetchTtsModels(cfg, btn) {
  if (typeof AndroidBridge === 'undefined' || !AndroidBridge.httpGetAsync) { toast('网页预览里连不了网'); return; }
  const t = ttsLive(cfg);
  const url = ttsModelsUrl(t.thirdUrl);
  if (!url) { toast('先填接口地址'); return; }
  btn.textContent = '连接中…';
  setStatus('modelStatus', '连接中…');
  window.__ttsFetchBtn = btn;
  const headers = { 'Accept': 'application/json' };
  if (t.thirdKey) headers['Authorization'] = 'Bearer ' + t.thirdKey;
  try { AndroidBridge.httpGetAsync(url, JSON.stringify(headers), 'models'); }
  catch (e) { btn.textContent = '连接并获取模型'; toast('请求失败：' + (e.message || e)); }
}

window.onHttp = function (cbId, json) {
  if (cbId !== 'models') return;
  const btn = window.__ttsFetchBtn;
  if (btn) btn.textContent = '连接并获取模型';
  let r = {};
  try { r = JSON.parse(json || '{}'); } catch (e) {}
  const t = ttsCfg();
  if (!r.ok) {
    setStatus('modelStatus', '失败（' + (r.status || '网络') + '）：' + String(r.body || '').slice(0, 80), 'bad');
    return;
  }
  let list = [];
  try {
    const d = JSON.parse(r.body || '{}');
    if (Array.isArray(d.data)) list = d.data.map(function (x) { return x.id || x.name || ''; }).filter(Boolean);
    else if (Array.isArray(d.models)) list = d.models.map(function (x) { return typeof x === 'string' ? x : (x.id || x.name || ''); }).filter(Boolean);
  } catch (e) {}
  if (!list.length) { setStatus('modelStatus', '连上了，但没读到模型列表', 'bad'); return; }
  const TTS_RE = /(tts|speech|audio|voice|sound|read|talk|say)/i;
  const voiceOnly = list.filter(function (id) { return TTS_RE.test(id); });
  const isVoiceList = voiceOnly.length > 0;
  if (isVoiceList) list = voiceOnly;
  t.thirdModels = list;
  if (list.indexOf(t.thirdModel) < 0) t.thirdModel = list[0];
  saveSettings();
  const dl = $('#ttsModelList');
  if (dl) dl.innerHTML = modelOptions(t);
  const mi = $('#ttsModel');
  if (mi) mi.value = t.thirdModel;
  setStatus('modelStatus',
    isVoiceList ? ('成功，获取到 ' + list.length + ' 个语音模型')
                : ('获取到 ' + list.length + ' 个模型，但没发现语音类（这个接口可能不支持 /audio/speech）'),
    isVoiceList ? 'ok' : 'bad');
};

function openTtsSettings() {
  const t = ttsCfg();
  let sys = [];
  try {
    if (typeof AndroidBridge !== 'undefined' && AndroidBridge.ttsVoices) {
      sys = JSON.parse(AndroidBridge.ttsVoices() || '[]');
    }
  } catch (e) { sys = []; }

  const body = $('#ttsSetBody');
  body.innerHTML =
    '<div class="set-h">朗读引擎（按顺序尝试）</div>' +
    '<div class="set-row"><span class="lbl">① Edge 免费语音<span class="sub">微软晓晓等神经音色，无需密钥，需联网 · 待接入</span></span>' +
      '<input type="checkbox" class="sw" id="ttsEdgeOn"' + (t.edgeOn ? ' checked' : '') + '></div>' +
    '<div class="set-row"><span class="lbl">② 第三方付费语音<span class="sub">没填地址或密钥就自动跳过</span></span>' +
      '<input type="checkbox" class="sw" id="ttsThirdOn"' + (t.thirdOn ? ' checked' : '') + '></div>' +
    '<div class="set-row"><span class="lbl">后台播放<span class="sub">息屏/切出去继续朗读，通知栏可暂停</span></span>' +
      '<input type="checkbox" class="sw" id="ttsBgOn"' + (t.bgPlay ? ' checked' : '') + '></div>' +
    '<div class="set-row"><span class="lbl">③ 系统自带语音<span class="sub">无需联网，永远可用（最终兜底）</span></span>' +
      '<input type="checkbox" class="sw" id="ttsSysOn"' + (t.sysOn !== false ? ' checked' : '') + '></div>' +

    '<div class="set-h">音色</div>' +
    '<div class="set-row"><span class="lbl">Edge 音色</span><select id="ttsEdgeVoice">' +
      EDGE_VOICES.map(function (v) {
        return '<option value="' + v[0] + '"' + (t.edgeVoice === v[0] ? ' selected' : '') + '>' + v[1] + '</option>';
      }).join('') + '</select></div>' +
    '<div class="set-row"><span class="lbl">系统音色</span><select id="ttsSysVoice"><option value="">' +
      (sys.length ? '系统默认' : '系统默认（没检测到其它中文音色）') + '</option>' +
      sys.map(function (v) {
        return '<option value="' + esc(v.name) + '"' + (t.sysVoice === v.name ? ' selected' : '') + '>' + esc(v.label) + '</option>';
      }).join('') + '</select></div>' +
    '<div class="set-row"><span class="lbl">语速</span>' +
      '<input type="range" id="ttsRateRange" min="0.7" max="2" step="0.1" value="' + t.rate + '">' +
      '<span class="val" id="ttsRateVal">' + t.rate.toFixed(1) + '×</span></div>' +

    '<div class="set-h">第三方接口</div>' +
    '<div class="set-row"><span class="lbl">服务商</span><select id="ttsProvider">' +
      '<option value="compat"' + (t.provider !== 'minimax' ? ' selected' : '') + '>OpenAI 兼容（/audio/speech）</option>' +
      '<option value="minimax"' + (t.provider === 'minimax' ? ' selected' : '') + '>MiniMax 原生（/t2a_v2）</option>' +
    '</select></div>' +
    '<div class="set-row"><span class="lbl">接口地址</span><input type="text" id="ttsUrl" placeholder="' +
      (t.provider === 'minimax' ? 'https://api.minimaxi.com/v1' : 'https://api.openai.com/v1') + '" value="' + esc(t.thirdUrl) + '"></div>' +
    (t.provider === 'minimax'
      ? '<div class="set-row"><span class="lbl">GroupId<span class="sub">新接口（api.minimaxi.com）不需要，留空即可；填错会报 1004</span></span><input type="text" id="ttsGroupId" value="' + esc(t.groupId || '') + '"></div>'
      : '') +
    '<div class="set-row"><span class="lbl">密钥</span><input type="password" id="ttsKey" placeholder="sk-…" value="' + esc(t.thirdKey) + '"></div>' +
    '<div class="set-col"><span class="lbl">模型</span>' +
      '<select id="ttsModel">' + modelOptions(t) + '</select>' +
      '<input type="text" id="ttsModelCustom" class="custom-in" placeholder="手填模型（可选，填了就优先）" value="' + esc(t.thirdModelCustom || '') + '">' +
      (t.provider === 'minimax'
        ? '<div class="set-note">MiniMax 用 speech-01-turbo / speech-01 这类语音模型（/v1/models 只列文本模型，所以不提供拉取）</div>'
        : '<div class="set-inline"><button class="btn-sm" id="ttsFetchModels">连接并获取模型</button>' +
          '<span class="set-status" id="modelStatus"></span></div>') +
    '</div>' +
    '<div class="set-col"><span class="lbl">音色</span>' +
      '<select id="ttsVoice">' + voiceOptions(t) + '</select>' +
      '<input type="text" id="ttsVoiceCustom" class="custom-in" placeholder="手填音色（可选，填了就优先）" value="' + esc(t.thirdVoiceCustom || '') + '"></div>' +

    '<div class="set-col"><div class="set-inline"><button class="btn-sm" id="ttsTest">试念一句</button>' +
      '<span class="set-status" id="ttsTestStatus"></span></div>' +
      '<div class="set-note">按上面的开关顺序试：① Edge → ② 第三方 → ③ 系统，哪层响就是哪层在工作</div></div>' +
    '<div class="set-hint">朗读时的优先级固定为 ① → ② → ③：Edge 连续失败会暂停直连一小段时间，之后自动再试。</div>';

  const save = function () { saveSettings(); };

  const eo = $('#ttsEdgeOn');
  if (eo) eo.addEventListener('change', function () { t.edgeOn = eo.checked; save(); });
  const bg = $('#ttsBgOn');
  if (bg) bg.addEventListener('change', function () { t.bgPlay = bg.checked; save(); });
  const so = $('#ttsSysOn');
  if (so) so.addEventListener('change', function () { t.sysOn = so.checked; save(); });
  const third = $('#ttsThirdOn');
  if (third) third.addEventListener('change', function () { t.thirdOn = third.checked; save(); });
  const ev = $('#ttsEdgeVoice');
  if (ev) ev.addEventListener('change', function () { t.edgeVoice = ev.value; save(); });
  const sv = $('#ttsSysVoice');
  if (sv) sv.addEventListener('change', function () {
    t.sysVoice = sv.value;
    save();
    try { AndroidBridge.ttsSetVoice(sv.value); } catch (e) {}
  });
  const rr = $('#ttsRateRange');
  if (rr) rr.addEventListener('input', function () {
    t.rate = parseFloat(rr.value);
    $('#ttsRateVal').textContent = t.rate.toFixed(1) + '×';
    save();
  });
  [['#ttsUrl', 'thirdUrl'], ['#ttsKey', 'thirdKey'], ['#ttsModel', 'thirdModel'], ['#ttsVoice', 'thirdVoice']].forEach(function (p) {
    const el = $(p[0]);
    if (el) {
      el.addEventListener('input', function () { t[p[1]] = el.value.trim(); save(); });
      el.addEventListener('change', function () { t[p[1]] = el.value.trim(); save(); });
    }
  });
  const vv = $('#ttsVoice');
  if (vv) vv.addEventListener('change', function () { t.thirdVoice = vv.value; save(); });
  const vc = $('#ttsVoiceCustom');
  if (vc) vc.addEventListener('input', function () { t.thirdVoiceCustom = vc.value.trim(); save(); });
  const md = $('#ttsModel');
  if (md) md.addEventListener('change', function () { t.thirdModel = md.value; save(); });
  const mc = $('#ttsModelCustom');
  if (mc) mc.addEventListener('input', function () { t.thirdModelCustom = mc.value.trim(); save(); });
  const pv = $('#ttsProvider');
  if (pv) pv.addEventListener('change', function () {
    t.provider = pv.value;
    if (t.provider === 'minimax') {
      t.thirdUrl = 'https://api.minimaxi.com/v1';
      t.thirdModel = 'speech-01-turbo';
      t.thirdVoice = 'female-shaonv';
    } else {
      t.thirdUrl = 'https://api.openai.com/v1';
      t.thirdModel = 'tts-1';
      t.thirdVoice = 'alloy';
    }
    save();
    closePanels();
    openTtsSettings();
  });
  const gid = $('#ttsGroupId');
  if (gid) gid.addEventListener('input', function () { t.groupId = gid.value.trim(); save(); });
  const fm = $('#ttsFetchModels');
  if (fm) fm.addEventListener('click', function () { fetchTtsModels(t, fm); });
  const test = $('#ttsTest');
  if (test) test.addEventListener('click', function () { testTtsChain(); });

  $('#ttsSet').classList.add('show');
  $('#mask').classList.add('show');
}

/* ---------------- 全文搜索 ---------------- */
let searchToken = 0;

function openSearch() {
  hideSelBar();
  $('#searchPanel').classList.add('show');
  $('#mask').classList.add('show');
  setTimeout(function () { try { $('#searchInput').focus(); } catch (e) {} }, 120);
}

function closeSearch() {
  $('#searchPanel').classList.remove('show');
  $('#mask').classList.remove('show');
}

function rangeAtOffset(el, off) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let acc = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (acc + n.length >= off) {
      const r = document.createRange();
      r.setStart(n, Math.max(0, Math.min(n.length, off - acc)));
      r.collapse(true);
      return r;
    }
    acc += n.length;
  }
  return null;
}

async function runSearch() {
  if (!R.book) return;
  const q = ($('#searchInput').value || '').trim();
  const list = $('#searchList');
  if (!q) { list.innerHTML = '<div class="mark-empty">输入关键词再搜</div>'; return; }
  const token = ++searchToken;
  list.innerHTML = '<div class="mark-empty">搜索中…</div>';
  const ql = q.toLowerCase();
  const results = [];
  const chapters = R.book.chapters;
  const MAX = 200;

  for (let ci = 0; ci < chapters.length; ci++) {
    if (token !== searchToken) return;
    const div = document.createElement('div');
    div.innerHTML = chapters[ci].html || '';
    const blocks = Array.from(div.querySelectorAll(BLOCK_SEL));
    for (let bi = 0; bi < blocks.length; bi++) {
      const t = blocks[bi].textContent || '';
      const tl = t.toLowerCase();
      let from = 0, n = 0, idx;
      while (n < 3 && (idx = tl.indexOf(ql, from)) >= 0) {
        results.push({
          ci: ci, bi: bi, off: idx, len: q.length,
          snippet: t.slice(Math.max(0, idx - 16), idx + q.length + 22),
          title: chapters[ci].title || ('第 ' + (ci + 1) + ' 章')
        });
        from = idx + q.length;
        n++;
        if (results.length >= MAX) break;
      }
      if (results.length >= MAX) break;
    }
    if (results.length >= MAX) break;
    if (ci % 8 === 7) await new Promise(function (r) { setTimeout(r, 0); });
  }
  if (token !== searchToken) return;
  renderHits(results, q);
}

function renderHits(results, q) {
  const list = $('#searchList');
  if (!results.length) {
    list.innerHTML = '<div class="mark-empty">没找到「' + esc(q) + '」</div>';
    return;
  }
  list.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'mark-empty';
  head.style.padding = '12px 18px';
  head.textContent = '共 ' + results.length + ' 处' + (results.length >= 200 ? '（只显示前 200 处）' : '');
  list.appendChild(head);

  results.forEach(function (r) {
    const btn = document.createElement('button');
    btn.className = 'hit';
    const sn = r.snippet || '';
    const i = sn.toLowerCase().indexOf(q.toLowerCase());
    const snHtml = (i >= 0)
      ? esc(sn.slice(0, i)) + '<em>' + esc(sn.slice(i, i + q.length)) + '</em>' + esc(sn.slice(i + q.length))
      : esc(sn);
    btn.innerHTML = '<b>' + esc(r.title) + '</b><span>' + snHtml + '</span>';
    btn.addEventListener('click', function () { jumpToHit(r); });
    list.appendChild(btn);
  });
}

function jumpToHit(hit) {
  closeSearch();
  hideSelBar();
  layoutChapter(hit.ci, 0, 0);
  const st = $('#stage');
  const blocks = Array.from(st.querySelectorAll(BLOCK_SEL));
  const el = blocks[hit.bi];
  if (!el) return;

  if (R.mode === 'scroll') {
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    return;
  }
  const r = rangeAtOffset(el, hit.off);
  if (!r) return;
  const rect = r.getBoundingClientRect();
  const base = R.flow.getBoundingClientRect();
  const page = pageOfOffset(rect.top - base.top);
  R.pi = page;
  applyPage(false);
  updateFoot(); updateProgressUI(); updateMarkBtn();
  saveProgress();
  toast('第 ' + (page + 1) + ' 页');
}

/* 目录 / 书签 */
function openToc(tab) {
  renderTocList();
  renderMarks();
  renderNotes();
  setTocTab(tab || 'toc');
  $('#toc').classList.add('show');
  $('#mask').classList.add('show');
}

function setTocTab(tab) {
  $$('#toc .toc-tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.ttab === tab); });
  $('#tocList').style.display = (tab === 'toc') ? '' : 'none';
  $('#markList').style.display = (tab === 'marks') ? '' : 'none';
  const nl = $('#noteList');
  if (nl) nl.style.display = (tab === 'notes') ? '' : 'none';
}

function renderTocList() {
  const list = $('#tocList');
  list.innerHTML = '';
  R.book.chapters.forEach(function (c, i) {
    const btn = document.createElement('button');
    if (i === R.ci) btn.className = 'on';
    btn.innerHTML = esc(c.title || ('第 ' + (i + 1) + ' 章'));
    btn.addEventListener('click', function () {
      closePanels();
      layoutChapter(i, 0, 0);
      saveProgress();
    });
    list.appendChild(btn);
    if (i === R.ci) setTimeout(function () { try { btn.scrollIntoView({ block: 'center' }); } catch (e) {} }, 60);
  });
}

function renderMarks() {
  const box = $('#markList');
  box.innerHTML = '';
  const marks = (R.book.marks || []).slice().sort(function (a, b) { return (a.ci - b.ci) || (a.pi - b.pi); });
  if (!marks.length) {
    box.innerHTML = '<div class="mark-empty">还没有书签<br><span style="font-size:12px;opacity:.7">阅读时点右上角 ☆ 就能加</span></div>';
    return;
  }
  marks.forEach(function (m) {
    const row = document.createElement('div');
    row.className = 'mark-row';
    row.innerHTML = '<div class="mk-main"><b>' + esc(m.title || ('第 ' + (m.ci + 1) + ' 章')) + '</b>' +
      '<small>第 ' + (m.page || (m.pi + 1)) + ' 页' + (m.text ? ' · ' + esc(m.text) : '') + '</small></div>' +
      '<button class="mk-del">×</button>';
    row.querySelector('.mk-main').addEventListener('click', function () {
      closePanels();
      layoutChapter(m.ci, m.pi, 0);
      saveProgress();
    });
    row.querySelector('.mk-del').addEventListener('click', async function (ev) {
      ev.stopPropagation();
      if (!(await confirmTwice('删除这个书签？', (m.title || '') + ' 第 ' + (m.page || (m.pi + 1)) + ' 页'))) return;
      R.book.marks = (R.book.marks || []).filter(function (x) { return !(x.ci === m.ci && x.pi === m.pi); });
      persistMarks(); renderMarks(); updateMarkBtn();
      toast('书签已删除');
    });
    box.appendChild(row);
  });
}

/* 想法列表 */
function renderNotes() {
  const box = $('#noteList');
  if (!box || !R.book) return;
  box.innerHTML = '';
  const notes = (R.book.notes || []).slice().sort(function (a, b) {
    return (a.ci - b.ci) || (a.off - b.off);
  });
  if (!notes.length) {
    box.innerHTML = '<div class="mark-empty">还没有想法<br><span style="font-size:12px;opacity:.7">长按正文选字 → 高亮 / 写想法</span></div>';
    return;
  }
  notes.forEach(function (n) {
    const row = document.createElement('div');
    row.className = 'mark-row';
    row.innerHTML = '<div class="mk-main"><b>' + esc(n.quote || '（一段高亮）') + '</b>' +
      (n.note ? '<small>' + esc(n.note) + '</small>' : '') +
      '<small>第 ' + ((n.pi || 0) + 1) + ' 页</small></div>' +
      '<button class="mk-del">×</button>';
    row.querySelector('.mk-main').addEventListener('click', function () {
      closePanels();
      layoutChapter(n.ci, 0, 0);
      R.pi = Math.max(0, Math.min(R.pages - 1, n.pi || 0));
      applyPage(false);
      updateFoot(); updateProgressUI(); updateMarkBtn();
    });
    row.querySelector('.mk-del').addEventListener('click', function (ev) {
      ev.stopPropagation();
      removeNote(n);
    });
    box.appendChild(row);
  });
}

/* 书签 */
function persistMarks() {
  if (!R.book) return;
  if (hasBridge) {
    try { AndroidBridge.saveMarks(R.book.id, JSON.stringify(R.book.marks || [])); } catch (e) {}
  } else {
    Store.put(R.book).catch(function () {});
  }
}

function isMarked(ci, pi) {
  return (R.book.marks || []).some(function (m) { return m.ci === ci && m.pi === pi; });
}

function updateMarkBtn() {
  const b = $('#btnMark');
  if (!b || !R.book) return;
  b.textContent = isMarked(R.ci, R.pi) ? '★' : '☆';
}

function pageSnippet() {
  try {
    const ch = R.book.chapters[R.ci];
    const d = document.createElement('div');
    d.innerHTML = ch.html;
    const text = (d.textContent || '').replace(/\s+/g, ' ').trim();
    const per = Math.max(1, Math.ceil(text.length / Math.max(1, R.pages)));
    return text.slice(R.pi * per, R.pi * per + 30);
  } catch (e) { return ''; }
}

async function toggleMark() {
  if (!R.book) return;
  const marks = R.book.marks = R.book.marks || [];
  const idx = marks.findIndex(function (m) { return m.ci === R.ci && m.pi === R.pi; });
  const ch = R.book.chapters[R.ci] || {};
  if (idx >= 0) {
    if (!(await confirmTwice('删除这个书签？', (ch.title || '') + ' 第 ' + (R.pi + 1) + ' 页'))) return;
    marks.splice(idx, 1);
    toast('书签已删除');
  } else {
    marks.push({
      ci: R.ci, pi: R.pi, page: R.pi + 1,
      title: ch.title || ('第 ' + (R.ci + 1) + ' 章'),
      text: pageSnippet(), at: Date.now()
    });
    toast('已加书签');
  }
  persistMarks();
  updateMarkBtn();
}

/* 工具条 */
function showBars(v) {
  R.barsHidden = !v;
  $('#reader').classList.toggle('bars-hidden', !v);
  clearTimeout(R.timer);
  if (v) R.timer = setTimeout(() => showBars(false), 4200);
}

function closePanels() {
  const sp = $('#searchPanel'); if (sp) sp.classList.remove('show');
  const ts = $('#ttsSet'); if (ts) ts.classList.remove('show');
  $('#toc').classList.remove('show');
  $('#sheet').classList.remove('show');
  $('#mask').classList.remove('show');
}

/* ---------------- 设置面板 ---------------- */
function openSheet(kind) {
  const body = $('#sheetBody');
  const title = $('#sheetTitle');
  const hint = $('#sheetHint');
  if (kind === 'theme') {
    title.textContent = '主题';
    hint.textContent = '默认是带颗粒感的皮纸，后面还会加实景图主题';
    body.innerHTML =
      '<div class="themes">' +
      themeBtn('parchment', 'url(images/paper-kraft.jpg)', '皮纸') +
      themeBtn('white', '#fbf8f1', '素白') +
      themeBtn('green', 'url(images/theme-bamboo.jpg)', '青竹') +
      themeBtn('sea', 'url(images/theme-sea.jpg)', '海蓝') +
      themeBtn('night', 'url(images/theme-night.jpg)', '夜读') +
      '</div>' +
      '<p class="hint" style="margin-top:14px">浅色主题都会带一点纸纹，不刺眼。</p>';
    $$('#sheetBody .themes button').forEach(b => b.addEventListener('click', () => {
      settings.theme = b.dataset.t;
      saveSettings(); applySettings();
      $$('#sheetBody .themes button').forEach(x => x.classList.toggle('on', x === b));
      relayoutNow();
    }));
  } else if (kind === 'type') {
    title.textContent = '版式';
    hint.textContent = '字大一点、行松一点，眼睛不累';
    body.innerHTML =
      row('字号', stepper('fs', settings.fs, 2, 14, 40, 'px')) +
      row('行距', stepper('lh', settings.lh, 0.1, 1.4, 2.8, '')) +
      row('左右边距', stepper('padX', settings.padX, 4, 12, 70, 'px')) +
      row('上下边距', stepper('padY', settings.padY, 6, 16, 90, 'px')) +
      '<button class="ghost" id="btnPreset" style="width:100%;margin-top:18px">套用番茄阅读的排版（大字号·紧边距）</button>';
    bindSteppers();
    const bp = $('#btnPreset');
    if (bp) bp.addEventListener('click', () => {
      settings.fs = 26; settings.lh = 1.9; settings.padX = 24; settings.padY = 44;
      saveSettings(); applySettings();
      openSheet('type');
      relayoutNow();
      toast('已套用：字号 26 · 行距 1.9 · 边距 24/44');
    });
  } else if (kind === 'cover') {
    title.textContent = '封面字号';
    hint.textContent = '书架上每本书封面的书名大小，改完立刻生效';
    body.innerHTML = row('书名大小', stepper('coverFs', settings.coverFs, 2, 14, 44, 'px'));
    bindSteppers();
  } else if (kind === 'tocfs') {
    title.textContent = '目录字号';
    hint.textContent = '书里「目录 / 书签」列表的文字大小';
    body.innerHTML = row('目录文字', stepper('tocFs', settings.tocFs, 1, 12, 26, 'px'));
    bindSteppers();
  } else if (kind === 'mode') {
    title.textContent = '翻页方式';
    hint.textContent = '默认左右翻书；换成滚动更像刷手机';
    body.innerHTML =
      '<div class="seg">' +
      '<button data-m="page" class="' + (settings.mode === 'page' ? 'on' : '') + '">左右翻页</button>' +
      '<button data-m="scroll" class="' + (settings.mode === 'scroll' ? 'on' : '') + '">上下滚动</button>' +
      '</div>' +
      '<div class="lbl-sm">翻页动画</div>' +
      '<div class="seg">' +
      '<button data-f="book" class="' + (settings.flip === 'book' ? 'on' : '') + '">立体翻页</button>' +
      '<button data-f="slide" class="' + (settings.flip === 'slide' ? 'on' : '') + '">滑动</button>' +
      '</div>' +
      '<p class="hint" style="margin-top:16px">点左右两边或左右滑动都能翻页，点中间调出工具条。</p>';
    $$('#sheetBody [data-m]').forEach(b => b.addEventListener('click', () => {
      settings.mode = b.dataset.m;
      saveSettings(); applySettings();
      $$('#sheetBody [data-m]').forEach(x => x.classList.toggle('on', x === b));
      closePanels();
      layoutChapter(R.ci, R.pi, 0);
      toast('已切换为' + (settings.mode === 'page' ? '左右翻页' : '上下滚动'));
    }));
  }
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

function themeBtn(id, bg, label) {
  const isImg = /^url\(/.test(bg);
  const style = isImg
    ? 'background-image:linear-gradient(rgba(255,255,255,.42),rgba(255,255,255,.42)),' + bg + ';background-size:cover;background-position:center'
    : 'background:' + bg;
  return '<button data-t="' + id + '" class="' + (settings.theme === id ? 'on' : '') +
    '" style="' + style + '"><span>' + label + '</span></button>';
}
function row(label, control) {
  return '<div class="row"><span>' + label + '</span>' + control + '</div>';
}
function stepper(key, value, step, min, max, unit) {
  return '<div class="stepper" data-key="' + key + '" data-step="' + step + '" data-min="' + min +
    '" data-max="' + max + '" data-unit="' + unit + '">' +
    '<button data-d="-1">−</button><b>' + value + unit + '</b><button data-d="1">+</button></div>';
}
function bindSteppers() {
  $$('#sheetBody .stepper').forEach(box => {
    const key = box.dataset.key, step = +box.dataset.step, min = +box.dataset.min, max = +box.dataset.max, unit = box.dataset.unit;
    box.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
      let v = settings[key] + step * (+btn.dataset.d);
      v = Math.max(min, Math.min(max, Math.round(v * 10) / 10));
      settings[key] = v;
      saveSettings(); applySettings();
      box.querySelector('b').textContent = v + unit;
      relayoutNow();
    }));
  });
}
function relayoutNow() {
  if ($('#reader').classList.contains('active') && R.book) layoutChapter(R.ci, R.pi, 0);
}

/* ---------------- 书架设置 ---------------- */
function openShelfSettings() {
  $('#sheetTitle').textContent = '设置';
  $('#sheetHint').textContent = '这里改的是书架本身；书里的排版请在阅读页调（版本 v' + APP_VERSION + '）';
  $('#sheetBody').innerHTML =
    '<div class="seg" style="flex-direction:column">' +
      '<button data-sheet="theme">主题（皮纸 / 素白 / 青竹 / 海蓝 / 夜读）</button>' +
      '<button data-sheet="cover">封面字号大小</button>' +
      '<button data-sheet="tocfs">目录字号大小</button>' +
      '<button data-sheet="voice">语音朗读（引擎 / 音色 / 语速）</button>' +
    '</div>';
  $$('#sheetBody [data-sheet]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (b.dataset.sheet === 'voice') { closePanels(); openTtsSettings(); return; }
      openSheet(b.dataset.sheet);
    });
  });
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

/* ---------------- 编辑器补充 ---------------- */
/* 写作保存目录：默认还是「大肥鱼书房」，可在编辑器顶部改 */
function writeDir() {
  let d = '';
  try { d = localStorage.getItem('writeDir') || ''; } catch (e) {}
  if (!d) d = (hasBridge ? AndroidBridge.extDir() : '/storage/emulated/0') + '/大肥鱼书房';
  return d.replace(/\/+$/, '');
}

function updateEdPath() {
  const el = $('#edPath');
  if (!el) return;
  const tag = E.draft ? '草稿 · ' : '';
  el.textContent = E.path
    ? (tag + E.path)
    : (tag + '还没保存 · 会存到 ' + writeDir() + '/' + E.name);
}

/* 顶部的「未命名」点一下就能改名（已存过盘的文件会一起改名） */
async function renameDoc() {
  const oldName = E.name;
  const val = await uiPrompt({ title: '文件名（改完点保存即可用这个名字存）', value: oldName });
  if (val === null) return;
  let name = String(val).trim().replace(/[\/\\:*?"<>|]/g, '_');
  if (!name) return;
  // 没写后缀就沿用原来的后缀
  if (name.indexOf('.') < 0 && oldName.indexOf('.') >= 0) {
    name += oldName.slice(oldName.lastIndexOf('.'));
  }
  if (name === oldName) return;
  if (E.path && hasBridge && AndroidBridge.renameFile) {
    const i = E.path.lastIndexOf('/');
    const np = (i > 0 ? E.path.slice(0, i) : writeDir()) + '/' + name;
    let r = '';
    try { r = String(AndroidBridge.renameFile(E.path, np)); } catch (e) { r = String(e.message || e); }
    if (r === 'ok') E.path = np;
    else if (r === '目标已存在') { kidToast('已经有同名文件了，换一个'); return; }
    else { kidToast('改名失败：' + r); return; }
  }
  E.name = name;
  $('#edName').textContent = name;
  updateEdPath();
  kidToast('文件名已改为 ' + name);
}

async function pickWriteDir() {
  const cur = writeDir();
  const v = await uiPrompt({
    title: '写作保存目录（留空 = 恢复默认「内部存储/大肥鱼书房」）',
    value: cur
  });
  if (v === null) return;
  let p = String(v).trim();
  if (!p) {
    try { localStorage.removeItem('writeDir'); } catch (e) {}
    kidToast('已恢复默认目录');
  } else {
    if (p.charAt(0) !== '/') p = (hasBridge ? AndroidBridge.extDir() : '/storage/emulated/0') + '/' + p;
    try { localStorage.setItem('writeDir', p.replace(/\/+$/, '')); } catch (e) {}
    kidToast('保存目录已更新');
  }
  updateEdPath();
}

async function saveAs() {
  if (!hasBridge) { toast('网页预览请用浏览器下载'); return; }
  const dir = writeDir() + '/';
  const cur = E.path || (dir + E.name);
  const val = await uiPrompt({ title: '另存为（可写完整路径，也可只写文件名）', placeholder: cur, value: cur });
  if (val === null) return;
  let p = String(val).trim();
  if (!p) return;
  if (p.indexOf('/') < 0) p = dir + p;
  const err = AndroidBridge.writeText(p, $('#edArea').value, $('#edEnc').value);
  if (err) { toast('保存失败：' + err); return; }
  E.path = p;
  E.name = p.split('/').pop();
  $('#edName').textContent = E.name;
  E.dirty = false;
  E.draft = false;
  clearWriteDraft();
  updateEdPath();
  toast('已保存到：' + p, 3500);
}

function replaceOne() {
  const q = $('#edFindInput').value;
  const r = $('#edReplaceInput').value;
  if (!q) { toast('先在上面输入要查找的内容'); return; }
  const ta = $('#edArea');
  const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  if (sel === q) {
    ta.setRangeText(r, ta.selectionStart, ta.selectionEnd, 'end');
    E.dirty = true; updateEdStat();
  }
  findInEditor(1);
}

function replaceAllText() {
  const q = $('#edFindInput').value;
  const r = $('#edReplaceInput').value;
  if (!q) { toast('先输入要查找的内容'); return; }
  const ta = $('#edArea');
  const n = ta.value.split(q).length - 1;
  if (!n) { toast('没找到「' + q + '」'); return; }
  ta.value = ta.value.split(q).join(r);
  E.dirty = true; updateEdStat();
  toast('已替换 ' + n + ' 处');
}

async function reloadWithEncoding(enc) {
  if (!E.path || !hasBridge) { E.enc = enc; return; }
  const b64 = AndroidBridge.readBase64(E.path);
  if (!b64) { toast('读不出来（文件太大或没有权限）'); return; }
  try {
    const bytes = b64ToBytes(b64);
    const label = (enc === 'utf-8-bom') ? 'utf-8' : enc;
    let text = new TextDecoder(label).decode(bytes);
    text = text.replace(/^\uFEFF/, '');
    $('#edArea').value = text;
    E.enc = enc;
    E.dirty = false;
    updateEdStat();
    toast('已按 ' + enc + ' 重新读取', 2600);
  } catch (e) {
    toast('这个编码解不出来：' + (e.message || e));
  }
}

/* ---------------- 新建文稿 ---------------- */
function openNewDocSheet() {
  const body = $('#sheetBody');
  $('#sheetTitle').textContent = '新建文稿';
  $('#sheetHint').textContent = '先选格式（默认纯文本 TXT）';
  const fmts = [
    { ext: 'txt', name: 'TXT 纯文本' },
    { ext: 'md', name: 'Markdown' },
    { ext: 'html', name: 'HTML' },
    { ext: 'json', name: 'JSON' },
    { ext: 'csv', name: 'CSV' }
  ];
  body.innerHTML = '<div class="seg">' + fmts.map(f =>
    '<button data-ext="' + f.ext + '">' + f.name + '</button>').join('') + '</div>' +
    '<p class="hint" style="margin-top:16px">保存时按这个后缀存；编码在底部选，默认 UTF-8。</p>' +
    '<div id="recDocWrap"></div>';
  $$('#sheetBody [data-ext]').forEach(b => b.addEventListener('click', () => {
    closePanels();
    openEditor('未命名.' + b.dataset.ext, '', 'utf-8');
  }));
  renderRecentDocs();
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

/* 「打开」面板：先列出保存目录里的文稿（点一下就续写），再给一条「从手机里选」 */
function openDocSheet() {
  const body = $('#sheetBody');
  if (!body) return;
  $('#sheetTitle').textContent = '打开文稿';
  $('#sheetHint').textContent = '点下面任意一篇接着写；也可以从手机里选别的文件';
  body.innerHTML = '<div id="recDocWrap"></div>' +
    '<button class="ghost" id="docPickOther" style="width:100%;margin-top:18px">📂 从手机里选文件…</button>';
  renderRecentDocs();
  const ob = document.getElementById('docPickOther');
  if (ob) ob.addEventListener('click', function () {
    closePanels();
    window.__pickFor = 'editor';
    if (hasBridge) { AndroidBridge.pickFile(); return; }
    editorOpenFile();
  });
  $('#mask').classList.add('show');
  $('#sheet').classList.add('show');
}

/* 保存目录里已有的文稿，直接点开继续写 —— 不然「第二天想接着写昨天那篇」
   只能去系统文件选择器里一个个目录翻。 */
function renderRecentDocs() {
  const wrap = document.getElementById('recDocWrap');
  if (!wrap) return;
  if (!hasBridge || !AndroidBridge.listDir) { wrap.innerHTML = ''; return; }
  let arr = [];
  try { arr = JSON.parse(AndroidBridge.listDir(writeDir()) || '[]') || []; } catch (e) { arr = []; }
  const docs = arr.filter(function (f) {
    return !f.dir && /\.(txt|md|markdown|html|htm|json|csv|log)$/i.test(f.name || '');
  }).sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); }).slice(0, 8);

  if (!docs.length) {
    wrap.innerHTML = '<p class="hint" style="margin-top:18px">保存目录里还没有文稿：' +
      esc(writeDir()) + '</p>';
    return;
  }
  wrap.innerHTML = '<p class="hint" style="margin-top:20px">接着写（最近 8 篇 · ' +
    esc(writeDir()) + '）</p>' +
    '<div class="seg rec-docs">' +
    docs.map(function (f, i) {
      const d = f.mtime ? new Date(f.mtime) : null;
      const when = d ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
        ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) : '';
      return '<button data-doc="' + i + '">' + esc(f.name) +
        (when ? '　<small>' + when + '</small>' : '') + '</button>';
    }).join('') + '</div>';

  $$('#recDocWrap [data-doc]').forEach(function (b) {
    b.addEventListener('click', async function () {
      const f = docs[parseInt(b.dataset.doc, 10)];
      if (!f) return;
      const path = writeDir() + '/' + f.name;
      let text = '';
      text = bridgeText(path);
      if (!text) { kidToast('这个文件读不出来'); return; }
      closePanels();
      window.__edFrom = 'home';
      openEditor(f.name, text, 'utf-8', path);
    });
  });
}

/* ---------------- 编辑器 ---------------- */
/* ============================================================
   写作草稿：写不完退出也能续上
   ------------------------------------------------------------
   以前进入写作永远是空白新建，上次没写完的一关就没了。
   现在：编辑器里有没保存的内容（dirty）就自动存草稿，下次进写作自动接上。
   · 存到应用私有 files/drafts/write.txt + write.meta.json
     （localStorage 在 file:// 源上不可靠，不能用它存正文）
   · 保存成功 / 点「＋新建」 → 草稿作废
   ============================================================ */
const ED_DRAFT = { txt: '', meta: '', ready: false };
let edDraftTimer = 0;

/* readText() 返回的是 {"enc":..,"text":..} JSON，不是正文。
   统一走这里，别再去记哪个方法返回什么。 */
function bridgeText(path) {
  if (hasBridge && AndroidBridge.readTextPlain) {
    try { return AndroidBridge.readTextPlain(path) || ''; } catch (e) { return ''; }
  }
  // 兜底：老版本只有 readText()，它返回的是 JSON
  let o = null;
  try { o = JSON.parse(AndroidBridge.readText(path) || '{}'); } catch (e) { return ''; }
  return (o && typeof o.text === 'string') ? o.text : '';
}

function edDraftPaths() {
  if (!ED_DRAFT.ready) {
    ED_DRAFT.ready = true;
    try {
      if (hasBridge && AndroidBridge.draftPath) {
        ED_DRAFT.txt = String(AndroidBridge.draftPath('write.txt') || '');
        ED_DRAFT.meta = String(AndroidBridge.draftPath('write.meta.json') || '');
      }
    } catch (e) {}
  }
  return ED_DRAFT;
}

function saveWriteDraft() {
  clearTimeout(edDraftTimer);
  edDraftTimer = 0;
  const ta = $('#edArea');
  if (!ta) return false;
  const text = ta.value;
  if (!text.trim()) { clearWriteDraft(); return false; }
  const meta = { name: E.name, enc: E.enc, path: E.path, ts: Date.now() };
  const p = edDraftPaths();
  if (p.txt && hasBridge) {
    try {
      AndroidBridge.writeText(p.txt, text, 'utf-8');
      AndroidBridge.writeText(p.meta, JSON.stringify(meta), 'utf-8');
      return true;
    } catch (e) {}
  }
  try {
    localStorage.setItem('edDraft', JSON.stringify({ text: text, meta: meta }));
    return true;
  } catch (e) {}
  return false;
}

function scheduleWriteDraft() {
  if (edDraftTimer) clearTimeout(edDraftTimer);
  edDraftTimer = setTimeout(function () { edDraftTimer = 0; if (E.dirty) saveWriteDraft(); }, 2500);
}

function readWriteDraft() {
  const p = edDraftPaths();
  if (p.txt && hasBridge) {
    try {
      if (AndroidBridge.fileExists && AndroidBridge.fileExists(p.txt)) {
        const text = bridgeText(p.txt);
        let meta = {};
        try { meta = JSON.parse(bridgeText(p.meta) || '{}') || {}; } catch (e) {}
        // 自我修复：被旧版本写坏的草稿（整段就是个 {"enc":...} JSON）直接丢掉
        if (/^\s*\{\s*"enc"\s*:/.test(text)) {
          clearWriteDraft();
          return null;
        }
        if (text.trim()) return { text: text, meta: meta };
      }
    } catch (e) {}
  }
  try {
    const raw = localStorage.getItem('edDraft');
    if (raw) {
      const d = JSON.parse(raw);
      if (d && d.text && d.text.trim()) return d;
    }
  } catch (e) {}
  return null;
}

function clearWriteDraft() {
  const p = edDraftPaths();
  if (p.txt && hasBridge) {
    try {
      AndroidBridge.writeText(p.txt, '', 'utf-8');
      AndroidBridge.writeText(p.meta, '{}', 'utf-8');
    } catch (e) {}
  }
  try { localStorage.removeItem('edDraft'); } catch (e) {}
}

/* 按需求落草稿：有未保存改动才留，全都存过了就清掉 */
function settleWriteDraft() {
  if (E.dirty) saveWriteDraft();
  else clearWriteDraft();
}

document.addEventListener('visibilitychange', function () {
  if (document.hidden) {
    const ed = $('#editor');
    if (ed && ed.classList.contains('active')) settleWriteDraft();
  }
});
window.addEventListener('pagehide', function () {
  const ed = $('#editor');
  if (ed && ed.classList.contains('active')) settleWriteDraft();
});

/* 从主页「写文」进来：有草稿就接上，没有才问格式 */
function enterWrite() {
  const d = readWriteDraft();
  if (d && d.text) {
    window.__edFrom = 'home';
    openEditor((d.meta && d.meta.name) || '未命名.txt', d.text,
               (d.meta && d.meta.enc) || 'utf-8', (d.meta && d.meta.path) || '');
    E.dirty = true;
    E.draft = true;
    updateEdPath();
    kidToast('已接上上次没写完的草稿', 2800);
    return;
  }
  openNewDocSheet();
}

const E = { name: '未命名.txt', text: '', enc: 'utf-8', dirty: false, path: '', draft: false };

function openEditor(name, text, enc, path) {
  E.name = name || '未命名.txt';
  E.path = path || '';
  E.text = text || '';
  E.enc = enc || 'utf-8';
  E.dirty = false;
  E.draft = false;
  $('#edName').textContent = E.name;
  $('#edArea').value = E.text;
  $('#edEnc').value = E.enc;
  updateEdStat();
  $$('.view').forEach(v => v.classList.remove('active'));
  $('#editor').classList.add('active');
  setScreen('editor');
  updateEdPath();
  setTimeout(() => $('#edArea').focus(), 60);
}

function updateEdStat() {
  const t = $('#edArea').value;
  const chars = t.replace(/\s/g, '').length;
  const lines = t.split('\n').length;
  $('#edStat').textContent = chars.toLocaleString() + ' 字 · ' + lines + ' 行';
}

async function saveEditor() {
  const text = $('#edArea').value;
  const enc = $('#edEnc').value;
  if (hasBridge) {
    try {
      let path = E.path;
      if (!path) path = writeDir() + '/' + E.name;
      const err = AndroidBridge.writeText(path, text, enc);
      if (err) { toast('保存失败：' + err); return; }
      E.path = path;
      E.dirty = false;
      E.draft = false;
      clearWriteDraft();          // 已经落到真实文件了，草稿没用了
      updateEdPath();
      toast('已保存：' + path);
    } catch (e) { toast('保存失败：' + (e.message || e)); }
    return;
  }
  // 浏览器预览：下载文件
  try {
    let blob;
    if (enc === 'utf-8-bom') {
      blob = new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' });
    } else {
      if (enc !== 'utf-8') toast('浏览器预览只能存 UTF-8，APK 里可以存 ' + enc);
      blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = E.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('已导出：' + E.name);
  } catch (e) { toast('导出失败：' + e.message); }
}

/* 仅浏览器预览用；APK 里必须走 AndroidBridge.pickFile()
   （WebView 的 <input type=file> 在本应用是哑的，没实现 onShowFileChooser） */
function editorOpenFile() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.txt,.md,.markdown,.html,.htm,.json,.css,.js,.log';
  inp.onchange = async () => {
    const f = inp.files[0];
    if (!f) return;
    const buf = await f.arrayBuffer();
    const d = decodeBytes(buf);
    openEditor(f.name, d.text, d.enc);
  };
  inp.click();
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  // 书架
  const importTap = () => { if (hasBridge) AndroidBridge.pickFile(); else $('#filePick').click(); };
  $('#btnImport2').addEventListener('click', importTap);
  $('#filePick').addEventListener('change', ev => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (files.length) importFiles(files);
  });
  const shBackBtn = document.getElementById('shBack');
  if (shBackBtn) shBackBtn.addEventListener('click', function () { gotoModule('home'); });
  $('#btnFiles').addEventListener('click', () => openFiles());
  const shIn = $('#shelfSearch');
  if (shIn) shIn.addEventListener('input', function () { shelfQuery = shIn.value; renderShelf(); });
  $('#flBack').addEventListener('click', showShelf);
  $('#flUp').addEventListener('click', () => {
    const p = F.path.replace(/\/+$/, '');
    if (!p || p === '/') return;
    F.path = p.split('/').slice(0, -1).join('/') || '/';
    renderFiles();
  });
  $('#btnImport').addEventListener('click', importTap);
  const demoBtn = $('#btnDemo');
  if (demoBtn) demoBtn.addEventListener('click', ev => { ev.preventDefault(); loadDemo(); });

  // 阅读器
  $('#btnBack').addEventListener('click', closeReader);
  $('#ttsPrev').addEventListener('click', function () { ttsStep(-1); });
  $('#ttsNext').addEventListener('click', function () { ttsStep(1); });
  $('#ttsPlay').addEventListener('click', ttsTogglePlay);
  $('#ttsRate').addEventListener('click', ttsCycleRate);
  $('#ttsClose').addEventListener('click', stopReading);
  $('#ttsSetBtn').addEventListener('click', openTtsSettings);
  $('#ttsSetClose').addEventListener('click', closePanels);
  $('#pdfBack').addEventListener('click', closePdf);
  $('#pdfZoom').addEventListener('click', function () {
    P.zoom = P.zoom >= 2.4 ? 1 : (P.zoom >= 1.6 ? 2.4 : 1.6);
    applyPdfZoom();
    updatePdfUI();
  });
  $('#pdfProg').addEventListener('input', function (ev) {
    if (!P.book) return;
    const idx = Math.round(ev.target.value / 1000 * P.pages) - 1;
    P.index = Math.max(0, Math.min(P.pages - 1, idx));
    renderPdfPage(); updatePdfUI();
  });
  let pxs = 0, pys = 0, pxt = 0;
  $('#pdfStage').addEventListener('pointerdown', function (ev) {
    pxs = ev.clientX; pys = ev.clientY; pxt = Date.now();
  }, true);
  $('#pdfStage').addEventListener('pointerup', function (ev) {
    if (!P.book) return;
    const dx = ev.clientX - pxs, dy = ev.clientY - pys, dt = Date.now() - pxt;
    // 放大状态下不识别滑动，避免拖动看局部时误翻页
    if (P.zoom <= 1 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) {
      pdfTurn(dx < 0 ? 1 : -1);
      return;
    }
    if (dt < 350 && Math.abs(dx) < 14 && Math.abs(dy) < 14) {
      const w = window.innerWidth;
      if (ev.clientX < w * 0.3) pdfTurn(-1);
      else if (ev.clientX > w * 0.7) pdfTurn(1);
    }
  }, true);
  $('#tocClose').addEventListener('click', closePanels);
  $('#searchClose').addEventListener('click', closeSearch);
  $('#searchGo').addEventListener('click', runSearch);
  $('#searchInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') runSearch(); });
  $('#btnMark').addEventListener('click', toggleMark);
  $$('#toc .toc-tabs button').forEach(function (b) {
    b.addEventListener('click', function () { setTocTab(b.dataset.ttab); });
  });
  $('#prog').addEventListener('input', ev => {
    gotoRatio(ev.target.value / 1000);
  });
  $$('#rBot .tools button').forEach(b => b.addEventListener('click', () => {
    const t = b.dataset.tool;
    if (t === 'toc') openToc();
    else if (t === 'search') openSearch();
    else if (t === 'tts') toggleTts();
    else openSheet(t);
  }));
  $('#stage').addEventListener('scroll', () => { if (R.mode === 'scroll') updateProgressUI(); }, { passive: true });

  // 遮罩
  document.addEventListener('click', ev => {
    const f = ev.target.closest('[data-f]');
    if (!f) return;
    settings.flip = f.dataset.f;
    saveSettings();
    $$('[data-f]').forEach(x => x.classList.toggle('on', x === f));
    toast('翻页动画：' + ({curl:'卷曲', book:'立体翻页', slide:'滑动'}[settings.flip] || settings.flip));
  });

  document.addEventListener('selectionchange', function () {
    if (!$('#reader').classList.contains('active')) return;
    // 同步记一笔：这次手势期间选区是否真的有内容。
    // 不能等到 touchend 再问 getSelection() —— 拖动把手时选区会短暂塌缩，
    // 恰好在那时松手就会被当成翻页滑动，把框选打断（表现为「快速操作时选区反了」
    // 或者整页往回翻、复制到章节开头的一大段）。
    try {
      const sq = window.getSelection();
      if (sq && sq.rangeCount > 0 && !sq.isCollapsed && String(sq)) selActiveAt = Date.now();
    } catch (e) {}
    clearTimeout(selTimer);
    selTimer = setTimeout(checkSelection, 140);
  });
  $('#stage').addEventListener('click', function (ev) {
    const m = ev.target.closest && ev.target.closest('mark.hl');
    if (!m) return;
    const n = (R.book && R.book.notes || []).find(function (x) { return x.id === m.dataset.nid; });
    if (n) showNoteDialog(n);
  });

  $('#mask').addEventListener('click', closePanels);

  // 编辑器
  $('#edBack').addEventListener('click', async () => {
    if (E.dirty && !(await uiConfirm({
      title: '还没保存。离开后内容会留在草稿里，下次进「写文」自动接上。',
      okText: '离开'
    }))) return;
    settleWriteDraft();
    if (window.__edFrom === 'home') { window.__edFrom = ''; gotoModule('home'); }
    else showShelf();
  });
  $('#edSave').addEventListener('click', saveEditor);
  $('#edName').addEventListener('click', renameDoc);
  $('#edDirPick').addEventListener('click', pickWriteDir);
  $('#edArea').addEventListener('input', () => {
    E.dirty = true;
    updateEdStat();
    scheduleWriteDraft();
  });
  $('#edEnc').addEventListener('change', async ev => {
    const enc = ev.target.value;
    if (!E.path || !hasBridge) { E.enc = enc; return; }
    if (E.dirty && !(await uiConfirm({ title: '还没保存，按新编码重读会丢掉改动，继续？', okText: '继续' }))) {
      ev.target.value = E.enc;
      return;
    }
    await reloadWithEncoding(enc);
  });
  $('#edSaveAs').addEventListener('click', saveAs);

  // 打开一个已有文稿继续写（这里以前根本没有入口，保存过的文本只能从书架找回来）
  $('#edOpen').addEventListener('click', async () => {
    if (E.dirty && !(await uiConfirm({
      title: '当前内容还没保存，打开别的文件会丢掉它。继续？', okText: '打开'
    }))) return;
    openDocSheet();
  });

  // 清空：连草稿一起清，不用再手动去删草稿文件
  $('#edClear').addEventListener('click', async () => {
    if (!(await uiConfirm({
      title: '清空编辑器和草稿？已经保存到文件里的内容不受影响。', okText: '清空'
    }))) return;
    clearWriteDraft();
    $('#edArea').value = '';
    E.path = ''; E.name = '未命名.txt'; E.dirty = false; E.draft = false;
    $('#edName').textContent = E.name;
    updateEdStat();
    updateEdPath();
    kidToast('已清空，草稿也删掉了');
  });

  $('#edNew').addEventListener('click', async () => {
    if (E.dirty && !(await uiConfirm({
      title: '当前内容还没保存，新建会丢掉它。继续？', okText: '新建'
    }))) return;
    clearWriteDraft();
    E.dirty = false; E.draft = false; E.path = '';
    window.__edFrom = 'home';
    gotoModule('home');
    setTimeout(openNewDocSheet, 80);
  });
  $('#edReplace').addEventListener('click', replaceOne);
  $('#edReplaceAll').addEventListener('click', replaceAllText);
  $('#edFind').addEventListener('click', () => {
    $('#edFindBar').classList.toggle('show');
  });
  $('#edFindNext').addEventListener('click', () => findInEditor(1));
  $('#edFindPrev').addEventListener('click', () => findInEditor(-1));

  // 手势：翻页模式下左右滑
  let sx = 0, sy = 0, tStart = 0, inBar = false, lastLongPress = 0, lastSwipe = 0;
  let selActiveAt = 0;   // 选区最后一次「有内容」的时刻
  $('#reader').addEventListener('touchstart', function (ev) {
    const t = ev.touches[0];
    sx = t.clientX; sy = t.clientY; tStart = Date.now();
    inBar = !!(ev.target && ev.target.closest && ev.target.closest('.reader-top,.reader-bottom'));
  }, { passive: true });

  // 滑动翻页 + 记录长按（长按交给系统选字）
  /* 是否正处于「选字」状态：长按选字后手指不抬起直接拖，会走到 touchend，
     以前会被当成翻页滑动，把正在进行的框选打断（表现：斜着拖框选不到，
     竖直拖却没事，因为竖直方向 dy 占优不触发翻页）。 */
  const hasTextSelectionNow = function () {
    try {
      const sel = window.getSelection();
      return !!(sel && sel.rangeCount > 0 && !sel.isCollapsed && String(sel));
    } catch (e) { return false; }
  };

  $('#reader').addEventListener('touchend', function (ev) {
    const t = ev.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    const dt = Date.now() - tStart;
    if (dt > 340) lastLongPress = Date.now();
    if (inBar || settings.mode !== 'page') return;
    // 本次手势期间只要出现过非空选区，就当选字处理，绝不翻页
    if (selActiveAt >= tStart || hasTextSelectionNow()) { lastSwipe = Date.now(); return; }
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) {
      lastSwipe = Date.now();
      turn(dx < 0 ? 1 : -1);
    }
  }, { passive: true });

  // 轻点：用 Pointer 事件判定（不受 WebView 选字吞 click 的影响）
  let pStart = null;
  document.addEventListener('pointerdown', function (ev) {
    if (!$('#reader').classList.contains('active')) { pStart = null; return; }
    // 这里以前有 `if (settings.mode !== 'page') return;`，
    // 结果滚动模式下永远不记录按下点，pointerup 第一句就 return，
    // 轻点唤出工具条的逻辑从来没执行过。模式判断放到 pointerup 里做。
    pStart = { x: ev.clientX, y: ev.clientY, t: Date.now(), target: ev.target };
  }, true);

  document.addEventListener('pointerup', function (ev) {
    if (!pStart) return;
    const st = pStart;
    pStart = null;
    if (!$('#reader').classList.contains('active')) return;
    const dt = Date.now() - st.t;
    const dx = ev.clientX - st.x, dy = ev.clientY - st.y;
    if (dt > 350 || Math.abs(dx) > 14 || Math.abs(dy) > 14) return;   // 长按 / 滑动
    // ⚠️ 顺序很重要：必须先排除「点在 UI 上」，再判断选区。
    // 之前把选区判断放在前面，点「复制 / 全选 / ✕」时会先清掉选区并把条子删掉，
    // 按钮的 click 根本来不及触发 —— 表现为点了复制没反应、也没有任何提示。
    if (st.target && st.target.closest && st.target.closest(
      '.reader-top,.reader-bottom,.dialog-mask,#dialog,#searchPanel,#toc,#ttsSet,#sheet,.mask,.sel-bar,.toc')) return;
    const readerEl = $('#reader');
    const hiddenNow = readerEl.classList.contains('bars-hidden');   // 按实际状态取反
    if (settings.mode !== 'page') {
      // 滚动模式没有翻页，轻点永远=切换工具条（否则选区一残留就再也点不出菜单）
      if (hasTextSelectionNow()) {
        try { window.getSelection().removeAllRanges(); } catch (e) {}
        hideSelBar();
      }
      showBars(hiddenNow);
      return;
    }
    if (selActiveAt >= st.t || hasTextSelectionNow()) {
      // 左右翻页模式下，有选区时轻点在正文上 = 取消选区（别把它当成翻页）
      try { window.getSelection().removeAllRanges(); } catch (e) {}
      hideSelBar();
      return;
    }
    if (Date.now() - lastSwipe < 400) return;
    const w = window.innerWidth;
    if (ev.clientX < w * 0.3) turn(-1);
    else if (ev.clientX > w * 0.7) turn(1);
    else showBars(hiddenNow);
  }, true);

  // 键盘（调试/桌面方便）
  document.addEventListener('keydown', ev => {
    if (!$('#reader').classList.contains('active')) return;
    if (ev.key === 'ArrowRight' || ev.key === 'PageDown') turn(1);
    if (ev.key === 'ArrowLeft' || ev.key === 'PageUp') turn(-1);
    if (ev.key === 'Escape') closeReader();
  });

  window.addEventListener('resize', () => { if (R.book && R.mode !== 'scroll') layoutChapter(R.ci, R.pi, 0); });
}

function findInEditor(dir) {
  const q = $('#edFindInput').value;
  const info = $('#edFindInfo');
  if (!q) { if (info) info.textContent = ''; return; }
  const ta = $('#edArea');
  const text = ta.value;

  // 统计总共有多少处
  let total = 0, at = 0;
  while ((at = text.indexOf(q, at)) >= 0) { total++; at += q.length; }
  if (!total) { toast('没找到「' + q + '」'); if (info) info.textContent = '0 处'; return; }

  let idx;
  if (dir > 0) {
    idx = text.indexOf(q, ta.selectionEnd);
    if (idx < 0) idx = text.indexOf(q);
  } else {
    idx = text.lastIndexOf(q, Math.max(0, ta.selectionStart - 1));
    if (idx < 0) idx = text.lastIndexOf(q);
  }
  if (idx < 0) return;

  ta.focus();
  ta.setSelectionRange(idx, idx + q.length);

  // 第几处
  let order = 0, p = 0;
  while ((p = text.indexOf(q, p)) >= 0 && p <= idx) { order++; p += q.length; }
  if (info) info.textContent = order + ' / ' + total;

  // 滚到屏幕中间
  const before = text.slice(0, idx);
  const lineNo = before.split('\n').length;
  const totalLines = text.split('\n').length;
  const ratio = totalLines > 1 ? (lineNo - 1) / totalLines : 0;
  ta.scrollTop = Math.max(0, ratio * ta.scrollHeight - ta.clientHeight / 2 + 30);
}

/* ---------------- 启动 ---------------- */
applySettings();
bindEvents();
loadShelf().then(() => {
  // 首次进来放一段欢迎文字，避免空落落
  if (!books.length) {
    // 什么都没有时给个提示
  }
});

/* ============================================================
   图文工作台：主页导航 + 修图 + 画图
   ============================================================ */
const KID_OUT_DEFAULT = '/storage/emulated/0/0大肥鱼临时文件夹0';
let KID_OUT = KID_OUT_DEFAULT;
try { const v = localStorage.getItem('kidOutDir'); if (v) KID_OUT = v; } catch (e) {}

function kidToast(msg) { try { toast(msg); } catch (e) {} }

/* ---------- 导航 ---------- */
function gotoModule(name) {
  // 离开画图页前先把草稿落盘（画不完也不能丢）
  try {
    const dcur = document.getElementById('draw');
    if (dcur && dcur.classList.contains('active') && name !== 'draw' &&
        typeof DR !== 'undefined' && DR.inited && DR.canvas) drSaveDraft();
  } catch (e) {}
  const views = ['home', 'shelf', 'reader', 'editor', 'photo', 'draw'];
  views.forEach(function (id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('active', id === name);
  });
  document.body.setAttribute('data-screen', name);
  if (name === 'photo') initPhoto();
  if (name === 'draw') initDraw();
  if (name === 'shelf') { try { renderShelf(); } catch (e) {} }
}

document.addEventListener('click', function (ev) {
  const card = ev.target.closest ? ev.target.closest('[data-go]') : null;
  if (card) {
    const go = card.dataset.go;
    if (go === 'write') { window.__edFrom = 'home'; enterWrite(); return; }
    gotoModule(go);
    return;
  }
  const id = ev.target && ev.target.id;
  if (id === 'btnHomeSet') { try { openShelfSettings(); } catch (e) {} return; }
  if (id === 'phBack' || id === 'drBack') { gotoModule('home'); return; }
});

/* ============================================================
   修图
   ============================================================ */
const PH = { img: null, canvas: null, ctx: null, hist: [], srcName: '' };
/* 调整会话：base 是「相对原图」的基准，任何别的操作都会把它作废 */
const PH_ADJ = { base: null, out: null, raf: 0 };

function initPhoto() {
  PH.canvas = document.getElementById('phCanvas');
  PH.ctx = PH.canvas.getContext('2d', { willReadFrequently: true });
  const p = document.getElementById('phOut');
  if (p) p.textContent = KID_OUT + '/';
  pvBindGestures();
  refreshStitchInfo();
}

function phState(msg) {
  const s = document.getElementById('phState');
  if (s) s.textContent = msg || '';
}

function phPushHist() {
  try {
    if (!PH.canvas.width) return;
    PH.hist.push(PH.canvas.toDataURL('image/png'));
    if (PH.hist.length > 8) PH.hist.shift();
    // 有了新的历史点说明画面被别的操作改过了，旧的调整基准作废
    PH_ADJ.base = null; PH_ADJ.out = null;
    const ub = document.getElementById('phUndo');
    if (ub) ub.disabled = false;
  } catch (e) {}
}

function phLoadImage(dataUrl, name) {
  const img = new Image();
  img.onload = function () {
    PH.img = img;
    PH.srcName = name || 'image';
    PH.canvas.width = img.naturalWidth;
    PH.canvas.height = img.naturalHeight;
    PH.ctx.clearRect(0, 0, PH.canvas.width, PH.canvas.height);
    PH.ctx.drawImage(img, 0, 0);
    PH.hist = [];
    phPushHist();
    const e = document.getElementById('phEmpty');
    if (e) e.classList.add('hide');
    const i = document.getElementById('phInfo');
    if (i) i.textContent = name + ' · ' + img.naturalWidth + '×' + img.naturalHeight;
    document.getElementById('phSave').disabled = false;
    const pv = document.getElementById('phView');
    if (pv) pv.disabled = false;
    document.getElementById('phW').value = img.naturalWidth;
    document.getElementById('phH').value = img.naturalHeight;
    phState('已载入');
  };
  img.onerror = function () { kidToast('图片读不出来'); };
  img.src = dataUrl;
}

/* ---------- 选图片 ----------
   重要：WebView 里的 <input type="file"> 在本应用是哑的（MainActivity 只写了
   裸的 new WebChromeClient()，没实现 onShowFileChooser），所以真机上必须走
   AndroidBridge.pickImages()。浏览器预览时才退回到 <input multiple>。 */
let PH_PICK_MODE = 'one';     // one = 单张修图，multi = 多张拼接
let PH_STITCH = [];           // [{path,name}]

window.onPickedImages = function (json) {
  let arr = [];
  try { arr = JSON.parse(json || '[]') || []; } catch (e) {}
  if (!arr.length) { kidToast('没有选到图片'); return; }
  if (PH_PICK_MODE === 'one') { loadPhotoFromPath(arr[0]); return; }
  if (PH_PICK_MODE === 'drbg') { loadDrawBackground(arr[0]); return; }
  PH_STITCH = arr;
  refreshStitchInfo();
  kidToast(arr.length < 2 ? '拼接至少要 2 张' : ('已选 ' + arr.length + ' 张'));
};

function refreshStitchInfo() {
  const info = document.getElementById('phStitchInfo');
  const run = document.getElementById('phStitchRun');
  const n = PH_STITCH.length;
  if (info) info.textContent = n ? ('已选 ' + n + ' 张' + (n < 2 ? '（至少 2 张才能拼）' : '，点「纵向拼接」')) : '还没选图片（选 2 张以上）';
  if (run) run.disabled = n < 2;
}

function loadPhotoFromPath(item) {
  if (!item || !item.path) { kidToast('图片路径为空'); return; }
  let b64 = '';
  try { b64 = AndroidBridge.readBase64(item.path); } catch (e) {}
  if (!b64) { kidToast('图片读不出来（太大或没有权限）'); return; }
  // Chromium 会自己嗅探真实格式，MIME 写 png 也能解 jpg/webp
  phLoadImage('data:image/png;base64,' + b64, item.name || '图片');
}

function pickPhotoFiles(ev) {
  const id = ev.target && ev.target.id;
  if (id === 'phPick') PH_PICK_MODE = 'one';
  else if (id === 'phStitchPick') PH_PICK_MODE = 'multi';
  else return false;
  if (hasBridge && AndroidBridge.pickImages) {
    AndroidBridge.pickImages(PH_PICK_MODE === 'multi');
    return true;
  }
  // 浏览器预览兜底
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  if (PH_PICK_MODE === 'multi') inp.multiple = true;
  inp.onchange = function () {
    const fs = Array.prototype.slice.call(inp.files || []);
    if (!fs.length) return;
    if (PH_PICK_MODE === 'one') {
      const r = new FileReader();
      r.onload = function () { phLoadImage(r.result, fs[0].name); };
      r.readAsDataURL(fs[0]);
      return;
    }
    let left = fs.length;
    const out = new Array(fs.length);
    fs.forEach(function (f, i) {
      const r = new FileReader();
      r.onload = function () {
        out[i] = { path: '', name: f.name, dataUrl: r.result };
        if (--left === 0) {
          PH_STITCH = out;
          refreshStitchInfo();
        }
      };
      r.readAsDataURL(f);
    });
  };
  inp.click();
  return true;
}

/* ============================================================
   画图：导入底图
   ------------------------------------------------------------
   以前画图只能从白纸开始，想在一张照片上标注、或者拿参考图描边都没办法。
   现在选一张图 → 等比铺满画布（白底居中留边）→ 直接在上面画。
   导入前会先记一笔撤销点，导错了能撤回去。
   ============================================================ */
function drawBackgroundImage(im) {
  drPushHist();
  const W = DR.canvas.width, H = DR.canvas.height;
  DR.ctx.globalCompositeOperation = 'source-over';
  DR.ctx.fillStyle = '#ffffff';
  DR.ctx.fillRect(0, 0, W, H);
  const nw = im.naturalWidth || im.width, nh = im.naturalHeight || im.height;
  if (nw && nh) {
    const sc = Math.min(W / nw, H / nh);
    const w = Math.round(nw * sc), h = Math.round(nh * sc);
    DR.ctx.drawImage(im, Math.round((W - w) / 2), Math.round((H - h) / 2), w, h);
  }
  DR.ctx.lineCap = 'round';
  DR.ctx.lineJoin = 'round';
  drSyncTextCanvas();
  drRenderTexts();
  drScheduleDraft();
  drDraftState('已导入底图 ' + nw + '×' + nh);
  kidToast('底图已铺好，可以开始画了');
}

function loadDrawBackground(item) {
  if (!item || !item.path) { kidToast('图片路径为空'); return; }
  let b64 = '';
  try { b64 = AndroidBridge.readBase64(item.path); } catch (e) {}
  if (!b64) { kidToast('图片读不出来（太大或没有权限）'); return; }
  const im = new Image();
  im.onload = function () { drawBackgroundImage(im); };
  im.onerror = function () { kidToast('这张图解不开'); };
  im.src = 'data:image/png;base64,' + b64;
}

async function drImportBg() {
  if (!drIsBlank()) {
    const ok = await uiConfirm({
      title: '导入底图会替换画布上现在的内容，继续？', okText: '导入'
    });
    if (!ok) return;
  }
  PH_PICK_MODE = 'drbg';
  if (hasBridge && AndroidBridge.pickImages) { AndroidBridge.pickImages(false); return; }
  // 浏览器预览兜底
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.onchange = function () {
    const f = inp.files && inp.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = function () {
      const im = new Image();
      im.onload = function () { drawBackgroundImage(im); };
      im.onerror = function () { kidToast('这张图解不开'); };
      im.src = r.result;
    };
    r.readAsDataURL(f);
  };
  inp.click();
}

/* ---------- 拼接长图 ---------- */
function loadImgAsync(src) {
  return new Promise(function (res, rej) {
    const im = new Image();
    im.onload = function () { res(im); };
    im.onerror = function () { rej(new Error('decode')); };
    im.src = src;
  });
}

function phAdoptCanvas(src, label) {
  // 关键顺序：改 canvas.width/height 会把画布清空，所以快照必须在改之前拍，
  // 而且不能清掉 PH.hist —— 否则拼接完就退不回拼接前那张图了。
  phPushHist();
  PH.canvas.width = src.width;
  PH.canvas.height = src.height;
  PH.ctx.clearRect(0, 0, src.width, src.height);
  PH.ctx.drawImage(src, 0, 0);
  const e = document.getElementById('phEmpty');
  if (e) e.classList.add('hide');
  const i = document.getElementById('phInfo');
  if (i) i.textContent = (label || '拼接长图') + ' · ' + src.width + '×' + src.height;
  const sv = document.getElementById('phSave');
  if (sv) sv.disabled = false;
  const pv = document.getElementById('phView');
  if (pv) pv.disabled = false;
  const w = document.getElementById('phW'), h = document.getElementById('phH');
  if (w) w.value = src.width;
  if (h) h.value = src.height;
}

async function phStitchNow() {
  if (PH_STITCH.length < 2) { kidToast('至少选 2 张图片'); return; }
  const info = document.getElementById('phStitchInfo');
  const setInfo = function (t) { if (info) info.textContent = t; };

  const orderBox = document.getElementById('phStitchOrder');
  const list = PH_STITCH.slice();
  if (!orderBox || !orderBox.checked) {
    list.sort(function (a, b) {
      try { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN', { numeric: true }); }
      catch (e) { return String(a.name || '') < String(b.name || '') ? -1 : 1; }
    });
  }

  setInfo('正在读取 1/' + list.length + '…');
  const imgs = [];
  for (let i = 0; i < list.length; i++) {
    setInfo('正在读取 ' + (i + 1) + '/' + list.length + '…');
    let src = list[i].dataUrl || '';
    if (!src && list[i].path) {
      let b64 = '';
      try { b64 = AndroidBridge.readBase64(list[i].path); } catch (e) {}
      if (b64) src = 'data:image/png;base64,' + b64;
    }
    if (!src) { kidToast('第 ' + (i + 1) + ' 张读不出来'); setInfo('第 ' + (i + 1) + ' 张读不出来'); return; }
    try { imgs.push(await loadImgAsync(src)); }
    catch (e) { kidToast('第 ' + (i + 1) + ' 张解不开'); setInfo('第 ' + (i + 1) + ' 张解不开'); return; }
  }

  const sameW = document.getElementById('phStitchSameW');
  const unify = !sameW || sameW.checked;
  const maxNatW = imgs.reduce(function (m, im) { return Math.max(m, im.naturalWidth || 1); }, 1);
  const MAXW = 1440, MAXH = 12000, MAXPX = 20000000;

  const layout = function (s) {
    const W = Math.max(1, Math.round(maxNatW * s));
    let total = 0;
    const hs = imgs.map(function (im) {
      const dw = unify ? W : Math.max(1, Math.round(im.naturalWidth * s));
      const dh = unify
        ? Math.max(1, Math.round(im.naturalHeight * (W / im.naturalWidth)))
        : Math.max(1, Math.round(im.naturalHeight * s));
      total += dh;
      return { dw: dw, dh: dh };
    });
    return { W: W, total: total, hs: hs };
  };

  let s = Math.min(1, MAXW / maxNatW);
  let lay = layout(s);
  if (lay.total > MAXH) { s = s * (MAXH / lay.total); lay = layout(s); }
  if (lay.W * lay.total > MAXPX) {
    s = s * Math.sqrt(MAXPX / (lay.W * lay.total));
    lay = layout(s);
  }
  if (!lay.W || !lay.total) { kidToast('算不出拼接尺寸'); setInfo('拼接失败'); return; }

  setInfo('正在拼接…');
  const c = document.createElement('canvas');
  c.width = lay.W;
  c.height = lay.total;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  let y = 0;
  lay.hs.forEach(function (d, i) {
    x.drawImage(imgs[i], Math.round((lay.W - d.dw) / 2), y, d.dw, d.dh);
    y += d.dh;
  });

  phAdoptCanvas(c, '拼接长图 ' + imgs.length + ' 张');
  const shrunk = lay.W < Math.round(maxNatW * Math.min(1, MAXW / maxNatW)) - 1;
  phState('已拼成 ' + lay.W + '×' + lay.total +
    (shrunk ? '（太长，已等比缩小到上限内）' : '') + '，可以再裁剪/换格式后保存');
  setInfo('拼成 ' + lay.W + '×' + lay.total);
  kidToast('拼接完成');
}

/* 默认文件名：修图_20261125_161045.png —— 可读、可排序，比裸时间戳强 */
function stampName(prefix, ext) {
  const d = new Date();
  const p = function (n) { return ('0' + n).slice(-2); };
  return prefix + '_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.' + ext;
}

/* 保存前问一下名字，默认填好，直接确认就等于原来的行为 */
async function askFileName(prefix, ext) {
  const def = stampName(prefix, ext);
  if (typeof uiPrompt !== 'function') return def;
  const v = await uiPrompt({ title: '保存文件名（可以直接用默认的）', value: def });
  if (v === null) return null;
  let n = String(v).trim().replace(/[\/\\:*?"<>|]/g, '_');
  if (!n) return null;
  if (!/\.[A-Za-z0-9]{2,5}$/.test(n)) n += '.' + ext;
  return n;
}

/* ---------- 修图：亮度 / 对比度 / 饱和度 ----------
   三个滑块都是「相对原图」的绝对值（100 = 不变），不是累加，
   所以来回拖不会越拖越糊。
   PH_ADJ.base 在第一次拖动时拍下来并顺手记一个撤销点，
   之后任何别的操作（裁剪/旋转/撤销…）都会调 phPushHist() 把它作废。 */
function phAdjVal(id) {
  const el = document.getElementById(id);
  const v = el ? parseInt(el.value, 10) : 100;
  return isNaN(v) ? 100 : v;
}

function phAdjDo() {
  if (!PH.canvas || !PH.canvas.width) return;
  const W = PH.canvas.width, H = PH.canvas.height;
  const bv = phAdjVal('phBright'), cv = phAdjVal('phContrast'), sv = phAdjVal('phSat');

  // 三个都回中性：直接把原图放回去
  if (bv === 100 && cv === 100 && sv === 100) {
    if (PH_ADJ.base) PH.ctx.putImageData(PH_ADJ.base, 0, 0);
    phState('调整已还原');
    return;
  }

  if (!PH_ADJ.base) {
    phPushHist();                                   // 一整段调整只记一个撤销点
    PH_ADJ.base = PH.ctx.getImageData(0, 0, W, H);
    const ub = document.getElementById('phUndo');
    if (ub) ub.disabled = false;
  }
  if (!PH_ADJ.out || PH_ADJ.out.width !== W || PH_ADJ.out.height !== H) {
    PH_ADJ.out = PH.ctx.createImageData(W, H);
  }
  const src = PH_ADJ.base.data, dst = PH_ADJ.out.data;
  const add = (bv - 100) * 1.2;
  const cf = cv / 100, sf = sv / 100;
  for (let i = 0; i < src.length; i += 4) {
    let r = src[i], g = src[i + 1], b = src[i + 2];
    if (add) { r += add; g += add; b += add; }
    if (cf !== 1) { r = (r - 128) * cf + 128; g = (g - 128) * cf + 128; b = (b - 128) * cf + 128; }
    if (sf !== 1) {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * sf;
      g = gray + (g - gray) * sf;
      b = gray + (b - gray) * sf;
    }
    dst[i] = r < 0 ? 0 : (r > 255 ? 255 : r);
    dst[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
    dst[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
    dst[i + 3] = src[i + 3];
  }
  PH.ctx.putImageData(PH_ADJ.out, 0, 0);
  phState('亮度 ' + bv + ' · 对比度 ' + cv + ' · 饱和度 ' + sv);
}

/* 每帧最多算一次，滑块连拖也不会排长队 */
function phAdjSchedule() {
  if (PH_ADJ.raf) return;
  PH_ADJ.raf = requestAnimationFrame(function () { PH_ADJ.raf = 0; phAdjDo(); });
}

function phAdjReset() {
  ['phBright', 'phContrast', 'phSat'].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) el.value = 100;
    const lab = document.getElementById(id + 'Val');
    if (lab) lab.textContent = '100';
  });
  if (PH_ADJ.base) { PH.ctx.putImageData(PH_ADJ.base, 0, 0); PH_ADJ.base = null; }
  PH_ADJ.out = null;
  phState('已还原');
}

/* ---------- 修图：旋转/翻转/缩放/裁剪/格式/抠图 ---------- */
function phRotate(dir) {
  if (!PH.canvas.width) return;
  phPushHist();
  const c = document.createElement('canvas');
  c.width = PH.canvas.height; c.height = PH.canvas.width;
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2);
  x.rotate(dir * Math.PI / 2);
  x.drawImage(PH.canvas, -PH.canvas.width / 2, -PH.canvas.height / 2);
  PH.canvas.width = c.width; PH.canvas.height = c.height;
  PH.ctx.drawImage(c, 0, 0);
  phInfoUpdate();
}

function phFlip(hv) {
  if (!PH.canvas.width) return;
  phPushHist();
  const c = document.createElement('canvas');
  c.width = PH.canvas.width; c.height = PH.canvas.height;
  const x = c.getContext('2d');
  x.translate(hv ? c.width : 0, hv ? 0 : c.height);
  if (hv) x.scale(-1, 1); else x.scale(1, -1);
  x.drawImage(PH.canvas, 0, 0);
  PH.ctx.clearRect(0, 0, PH.canvas.width, PH.canvas.height);
  PH.ctx.drawImage(c, 0, 0);
}

function phResize() {
  if (!PH.canvas.width) return;
  const w = parseInt(document.getElementById('phW').value, 10);
  const h = parseInt(document.getElementById('phH').value, 10);
  if (!w || !h || w < 1 || h < 1) { kidToast('宽高要填正数'); return; }
  if (w > 4000 || h > 4000) { kidToast('最大 4000 像素，再大会卡'); return; }
  phPushHist();
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(PH.canvas, 0, 0, w, h);
  PH.canvas.width = w; PH.canvas.height = h;
  PH.ctx.drawImage(c, 0, 0);
  phInfoUpdate();
}

function phCrop() {
  if (!PH.canvas.width) return;
  const gl = function (id) { return parseInt(document.getElementById(id).value, 10); };
  const L = gl('phCropL'), T = gl('phCropT'), R = gl('phCropR'), B = gl('phCropB');
  const W = PH.canvas.width, H = PH.canvas.height;
  const x0 = Math.round(W * L / 100), y0 = Math.round(H * T / 100);
  const x1 = Math.round(W * R / 100), y1 = Math.round(H * B / 100);
  const w = x1 - x0, h = y1 - y0;
  if (w < 4 || h < 4) { kidToast('选区太小了'); return; }
  phPushHist();
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(PH.canvas, x0, y0, w, h, 0, 0, w, h);
  PH.canvas.width = w; PH.canvas.height = h;
  PH.ctx.drawImage(c, 0, 0);
  ['phCropL', 'phCropT'].forEach(function (id) { document.getElementById(id).value = 0; });
  ['phCropR', 'phCropB'].forEach(function (id) { document.getElementById(id).value = 100; });
  phInfoUpdate();
}

function phInfoUpdate() {
  const i = document.getElementById('phInfo');
  if (i) i.textContent = (PH.srcName || '图片') + ' · ' + PH.canvas.width + '×' + PH.canvas.height;
  const w = document.getElementById('phW'), h = document.getElementById('phH');
  if (w) w.value = PH.canvas.width;
  if (h) h.value = PH.canvas.height;
  const ci = document.getElementById('phCropInfo');
  if (ci) ci.textContent = '当前 ' + PH.canvas.width + '×' + PH.canvas.height;
}

/* 简单抠图：颜色接近背景的变透明 */
function phColorKey() {
  if (!PH.canvas.width) { kidToast('先选一张图'); return; }
  const hex = document.getElementById('phKeyColor').value;
  const tol = parseInt(document.getElementById('phTol').value, 10);
  const r0 = parseInt(hex.slice(1, 3), 16);
  const g0 = parseInt(hex.slice(3, 5), 16);
  const b0 = parseInt(hex.slice(5, 7), 16);
  phPushHist();
  const W = PH.canvas.width, H = PH.canvas.height;
  const data = PH.ctx.getImageData(0, 0, W, H);
  const d = data.data;
  const t2 = tol * tol * 3;
  for (let i = 0; i < d.length; i += 4) {
    const dr = d[i] - r0, dg = d[i + 1] - g0, db = d[i + 2] - b0;
    if (dr * dr + dg * dg + db * db <= t2) d[i + 3] = 0;
  }
  PH.ctx.putImageData(data, 0, 0);
  phState('抠图完成（记得存 PNG）');
}

function phUndo() {
  if (!PH.hist.length) { kidToast('没有可撤销的'); return; }
  PH_ADJ.base = null; PH_ADJ.out = null;
  const prev = PH.hist.pop();
  const img = new Image();
  img.onload = function () {
    PH.canvas.width = img.naturalWidth;
    PH.canvas.height = img.naturalHeight;
    PH.ctx.clearRect(0, 0, PH.canvas.width, PH.canvas.height);
    PH.ctx.drawImage(img, 0, 0);
    phInfoUpdate();
  };
  img.src = prev;
}

/* ---------- 修图：全屏预览 ---------- */
const PV = { scale: 1, tx: 0, ty: 0 };

function pvApply() {
  const im = document.getElementById('phViewImg');
  if (!im) return;
  if (!isFinite(PV.scale) || PV.scale <= 0) PV.scale = 1;
  if (!isFinite(PV.tx)) PV.tx = 0;
  if (!isFinite(PV.ty)) PV.ty = 0;
  im.style.transform = 'translate(' + PV.tx + 'px,' + PV.ty + 'px) scale(' + PV.scale + ')';
}

function pvReset() {
  PV.scale = 1; PV.tx = 0; PV.ty = 0;
  pvApply();
}

function phOpenPreview() {
  if (!PH.canvas || !PH.canvas.width) { kidToast('先选一张图片'); return; }
  const mask = document.getElementById('phViewMask');
  const im = document.getElementById('phViewImg');
  if (!mask || !im) return;
  let url = '';
  try { url = PH.canvas.toDataURL('image/png'); }
  catch (e) { try { url = PH.canvas.toDataURL('image/jpeg', 0.92); } catch (e2) { kidToast('这张图太大，预览不了'); return; } }
  im.style.transition = 'none';
  im.src = url;
  pvReset();
  mask.classList.add('show');
}

function phClosePreview() {
  const mask = document.getElementById('phViewMask');
  if (!mask || !mask.classList.contains('show')) return false;
  mask.classList.remove('show');
  pvReset();
  const im = document.getElementById('phViewImg');
  if (im) setTimeout(function () { try { im.removeAttribute('src'); } catch (e) {} }, 150);
  return true;
}

/* 预览上的手势：双指缩放+拖动、单指拖动、双击复位、轻点退出。
   注意「轻点退出」和「拖动」要分得开，用位移阈值判定，否则一拖就退出了。 */
let PVG = null;

function pvBindGestures() {
  const mask = document.getElementById('phViewMask');
  const im = document.getElementById('phViewImg');
  if (!mask || !im || mask.dataset.gbound) return;
  mask.dataset.gbound = '1';

  const mid = function (ts) {
    const r = mask.getBoundingClientRect();
    return {
      x: (ts[0].clientX + ts[1].clientX) / 2 - r.left - r.width / 2,
      y: (ts[0].clientY + ts[1].clientY) / 2 - r.top - r.height / 2,
      d: Math.max(1, Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY)),
      cx: r.width / 2, cy: r.height / 2, w: r.width, h: r.height
    };
  };

  mask.addEventListener('touchstart', function (ev) {
    if (!mask.classList.contains('show')) return;
    ev.preventDefault();
    if (ev.touches.length >= 2) {
      const m = mid(ev.touches);
      PVG = { mode: 'pinch', d0: m.d, mx0: m.x, my0: m.y,
              k0: PV.scale, tx0: PV.tx, ty0: PV.ty, moved: 999 };
      return;
    }
    const t = ev.touches[0];
    PVG = { mode: 'one', x0: t.clientX, y0: t.clientY, tx0: PV.tx, ty0: PV.ty,
            moved: 0, t0: Date.now() };
  }, { passive: false });

  mask.addEventListener('touchmove', function (ev) {
    if (!PVG) return;
    ev.preventDefault();
    if (ev.touches.length >= 2) {
      if (PVG.mode !== 'pinch') {
        const m0 = mid(ev.touches);
        PVG = { mode: 'pinch', d0: m0.d, mx0: m0.x, my0: m0.y,
                k0: PV.scale, tx0: PV.tx, ty0: PV.ty, moved: 999 };
      }
      const m = mid(ev.touches);
      const k = Math.max(1, Math.min(8, PVG.k0 * (m.d / PVG.d0)));
      const ratio = k / PVG.k0;
      PV.scale = k;
      // 以双指中点为锚点缩放，同时跟随中点平移
      PV.tx = PVG.mx0 - ratio * (PVG.mx0 - PVG.tx0) + (m.x - PVG.mx0);
      PV.ty = PVG.my0 - ratio * (PVG.my0 - PVG.ty0) + (m.y - PVG.my0);
      pvApply();
      return;
    }
    if (PVG.mode !== 'one') return;
    const t = ev.touches[0];
    const dx = t.clientX - PVG.x0, dy = t.clientY - PVG.y0;
    PVG.moved = Math.max(PVG.moved, Math.hypot(dx, dy));
    if (PVG.moved > 8 && PV.scale > 1) {
      PV.tx = PVG.tx0 + dx;
      PV.ty = PVG.ty0 + dy;
      pvApply();
    }
  }, { passive: false });

  mask.addEventListener('touchend', function (ev) {
    if (!PVG) return;
    if (PVG.mode === 'pinch') {
      if (!ev.touches || ev.touches.length < 2) { PVG = null; }
      return;
    }
    const g = PVG;
    PVG = null;
    // 没怎么移动 = 轻点 → 退出（缩放后再捏回去会自动回到 1×，所以不需要双击复位）
    if (g.moved <= 8) phClosePreview();
  });

  // 桌面预览兜底
  mask.addEventListener('mousedown', function (ev) {
    if (!mask.classList.contains('show')) return;
    PVG = { mode: 'one', x0: ev.clientX, y0: ev.clientY, tx0: PV.tx, ty0: PV.ty, moved: 0, t0: Date.now() };
  });
  mask.addEventListener('mousemove', function (ev) {
    if (!PVG || PVG.mode !== 'one') return;
    const dx = ev.clientX - PVG.x0, dy = ev.clientY - PVG.y0;
    PVG.moved = Math.max(PVG.moved, Math.hypot(dx, dy));
    if (PVG.moved > 8 && PV.scale > 1) { PV.tx = PVG.tx0 + dx; PV.ty = PVG.ty0 + dy; pvApply(); }
  });
  mask.addEventListener('mouseup', function () {
    if (!PVG) return;
    const g = PVG; PVG = null;
    if (g.moved <= 8) phClosePreview();
  });
  mask.addEventListener('wheel', function (ev) {
    if (!mask.classList.contains('show')) return;
    ev.preventDefault();
    const k = Math.max(1, Math.min(8, PV.scale * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
    PV.scale = k;
    pvApply();
  }, { passive: false });
}

async function phSave() {
  if (!PH.canvas.width) { kidToast('先选一张图'); return; }
  const fmt = document.getElementById('phFmt').value;
  const q = Math.max(10, Math.min(100, parseInt(document.getElementById('phQ').value, 10) || 92)) / 100;
  const ext = fmt === 'image/png' ? 'png' : (fmt === 'image/webp' ? 'webp' : 'jpg');
  const name = await askFileName('修图', ext);
  if (!name) return;
  const url = PH.canvas.toDataURL(fmt, q);
  try {
    const r = AndroidBridge.saveDataUrl(KID_OUT + '/' + name, url);
    if (r === 'ok') { phState('已保存：' + name); kidToast('已保存到输出目录'); }
    else { phState('保存失败：' + r); kidToast('保存失败：' + r); }
  } catch (e) {
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    phState('已导出：' + name);
  }
}

/* 滑块实时提示 */
document.addEventListener('input', function (ev) {
  const id = ev.target && ev.target.id;
  if (id === 'phTol') {
    const v = document.getElementById('phTolVal');
    if (v) v.textContent = ev.target.value;
  }
  if (id === 'phW' && document.getElementById('phKeepRatio').checked && PH.canvas.width) {
    const ratio = PH.canvas.height / PH.canvas.width;
    const w = parseInt(ev.target.value, 10);
    if (w > 0) document.getElementById('phH').value = Math.round(w * ratio);
  }
  if (id === 'phH' && document.getElementById('phKeepRatio').checked && PH.canvas.height) {
    const ratio = PH.canvas.width / PH.canvas.height;
    const h = parseInt(ev.target.value, 10);
    if (h > 0) document.getElementById('phW').value = Math.round(h * ratio);
  }
  if (id === 'phBright' || id === 'phContrast' || id === 'phSat') {
    const lab = document.getElementById(id + 'Val');
    if (lab) lab.textContent = ev.target.value;
    phAdjSchedule();
  }
  if (id === 'drSize') {
    const v = document.getElementById('drSizeVal');
    if (v) v.textContent = ev.target.value;
    DR.size = parseInt(ev.target.value, 10) || 8;
  }
});

document.addEventListener('click', function (ev) {
  const id = ev.target && ev.target.id;
  if (pickPhotoFiles(ev)) return;
  switch (id) {
    case 'phStitchRun': phStitchNow(); break;
    case 'phRotL': phRotate(-1); break;
    case 'phRotR': phRotate(1); break;
    case 'phFlipH': phFlip(true); break;
    case 'phFlipV': phFlip(false); break;
    case 'phResize': phResize(); break;
    case 'phCrop': phCrop(); break;
    case 'phKey': phColorKey(); break;
    case 'phUndo': phUndo(); break;
    case 'phAdjReset': phAdjReset(); break;
    case 'phView': phOpenPreview(); break;
    case 'phSave': phSave(); break;
    case 'phOutPick': pickKidOutDir(); break;
  }
});

/* ---------- 输出目录 ---------- */
function refreshKidOut() {
  const p = document.getElementById('phOut');
  if (p) p.textContent = KID_OUT + '/';
  const d = document.getElementById('drState');
  if (d && !d.textContent) d.textContent = '输出到 ' + KID_OUT;
}

function pickKidOutDir() {
  const v = prompt('输入输出目录路径（留空恢复默认）', KID_OUT);
  if (v === null) return;
  const p = (v || '').trim() || KID_OUT_DEFAULT;
  KID_OUT = p.replace(/\/+$/, '');
  try { localStorage.setItem('kidOutDir', KID_OUT); } catch (e) {}
  refreshKidOut();
  kidToast('输出目录已更改');
}

/* ============================================================
   画图
   ============================================================ */
const DR = {
  canvas: null, ctx: null, drawing: false,
  tool: 'hand',        // 默认空手：进画图页先能看画布、缩放、平移
  lastDraw: 'pen',     // 上次用的画笔工具，点「拿起笔」回到它
  color: '#e74c3c',
  size: 4,             // 默认笔刷 4（和排第一的快捷按钮一致）
  lastX: 0, lastY: 0, hist: [], inited: false,
  texts: [],            // 文字层（对象数组，可拖动、可再次编辑）
  tcanvas: null, tctx: null, dragText: null, dragOff: null, dragMoved: false
};
const DR_COLORS = ['#e74c3c','#e67e22','#f1c40f','#2ecc71','#1abc9c','#3498db',
                   '#9b59b6','#e84393','#795548','#34495e','#000000','#ffffff'];

function initDraw() {
  if (DR.inited) return;
  DR.inited = true;
  DR.canvas = document.getElementById('drCanvas');
  DR.ctx = DR.canvas.getContext('2d', { willReadFrequently: true });
  DR.ctx.fillStyle = '#ffffff';
  DR.ctx.fillRect(0, 0, DR.canvas.width, DR.canvas.height);
  DR.ctx.lineCap = 'round';
  DR.ctx.lineJoin = 'round';

  // 画布选项（吸附 / 网格 / 坐标）
  const readToggles = function () {
    const a = document.getElementById('drSnap');
    const b = document.getElementById('drGridOn');
    const c = document.getElementById('drCoordOn');
    DR.snap = a ? a.checked : true;
    DR.gridOn = b ? b.checked : true;
    DR.coordOn = c ? c.checked : true;
  };
  readToggles();
  ['drSnap', 'drGridOn', 'drCoordOn'].forEach(function (idv) {
    const el = document.getElementById(idv);
    if (!el) return;
    el.addEventListener('change', function () {
      readToggles();
      drDrawGrid();
      if (!DR.coordOn) { const cc = document.getElementById('drCoord'); if (cc) cc.textContent = ''; }
    });
  });

  drSyncMode();
  const szV = document.getElementById('drSizeVal');
  if (szV) szV.textContent = String(DR.size);

  // 画布尺寸
  const sizeSel = document.getElementById('drSizeSel');
  if (sizeSel) {
    sizeSel.addEventListener('change', function () {
      const v = String(sizeSel.value || '').split('x');
      const w = parseInt(v[0], 10), h = parseInt(v[1], 10);
      if (w > 0 && h > 0) drResizeCanvas(w, h);
    });
  }

  // 调色板
  const pal = document.getElementById('drPalette');
  if (pal) {
    pal.innerHTML = '';
    DR_COLORS.forEach(function (c, i) {
      const b = document.createElement('button');
      b.style.background = c;
      if (i === 0) b.classList.add('on');
      b.addEventListener('click', function () {
        DR.color = c;
        pal.querySelectorAll('button').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        setDrTool('pen');
      });
      pal.appendChild(b);
    });
  }

  // 笔刷大小快捷
  const sizes = document.getElementById('drSizes');
  if (sizes) {
    [4, 10, 20, 36].forEach(function (s, i) {
      const b = document.createElement('button');
      b.innerHTML = '<i style="width:' + Math.max(5, s / 2) + 'px;height:' + Math.max(5, s / 2) + 'px"></i>';
      if (i === 0) b.classList.add('on');
      b.addEventListener('click', function () {
        DR.size = s;
        document.getElementById('drSize').value = s;
        document.getElementById('drSizeVal').textContent = s;
        sizes.querySelectorAll('button').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
      });
      sizes.appendChild(b);
    });
  }

  // ---------- 画布视图：缩放 / 平移 ----------
  // 画布本身分辨率不变，缩放只改 drStage 的 CSS transform。
  // pos() 用 getBoundingClientRect 换算，天然把 scale/translate 算进去了。
  drApplyView();
  drDrawGrid();
  window.addEventListener('resize', function () { drApplyView(); drDrawGrid(); });
  window.addEventListener('orientationchange', function () {
    setTimeout(function () { drApplyView(); drDrawGrid(); }, 260);
  });

  // ---------- 绘制事件 ----------
  // 取点：touchstart/move 看 touches，touchend 只有 changedTouches，鼠标没有 touches
  const pos = function (ev) {
    const r = DR.canvas.getBoundingClientRect();
    let p = ev;
    if (ev.changedTouches && ev.changedTouches.length) p = ev.changedTouches[0];
    else if (ev.touches && ev.touches.length) p = ev.touches[0];
    return {
      x: (p.clientX - r.left) * (DR.canvas.width / r.width),
      y: (p.clientY - r.top) * (DR.canvas.height / r.height)
    };
  };

  /* ---------- 手势：单指画 / 双指缩放平移 / 手形工具单指平移 ---------- */
  let pinch = null;

  const wrapRect = function () { return drWrapEl().getBoundingClientRect(); };
  const mids = function (ts) {
    const r = wrapRect();
    return {
      x: (ts[0].clientX + ts[1].clientX) / 2 - r.left,
      y: (ts[0].clientY + ts[1].clientY) / 2 - r.top,
      d: Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY),
      w: r.width, h: r.height
    };
  };
  const beginPinch = function (ts) {
    if (DR.drawing) drAbortStroke();
    const m = mids(ts);
    if (!isFinite(DRV.scale) || DRV.scale <= 0) DRV.scale = 1;
    if (!isFinite(DRV.tx)) DRV.tx = 0;
    if (!isFinite(DRV.ty)) DRV.ty = 0;
    pinch = {
      d0: Math.max(1, m.d), mx0: m.x, my0: m.y,
      k0: DRV.scale, tx0: DRV.tx, ty0: DRV.ty,
      x: m.x, y: m.y, d: Math.max(1, m.d)
    };
  };

  /* TouchEvent 上没有 clientX/clientY，只有 touches[0]；
     之前直接读 ev.clientX 拿到 undefined，平移量就成了 NaN，所以单指移动没反应。 */
  const pt = function (ev) {
    const t = (ev.touches && ev.touches.length) ? ev.touches[0] : ev;
    return { x: (t.clientX || 0), y: (t.clientY || 0) };
  };

  const start = function (ev) {
    if (ev.touches && ev.touches.length >= 2) {
      ev.preventDefault();
      beginPinch(ev.touches);
      return;
    }
    if (pinch) return;
    ev.preventDefault();
    const p = pos(ev);

    if (DR.tool === 'hand') {
      const t = pt(ev);
      DRHAND.down = true;
      DRHAND.px = t.x; DRHAND.py = t.y;
      DRHAND.tx0 = DRV.tx; DRHAND.ty0 = DRV.ty;
      return;
    }
    if (DR.tool === 'fill') { drFillAt(Math.round(p.x), Math.round(p.y)); return; }
    if (DR.tool === 'text') {
      const hit = drHitText(p.x, p.y);
      if (hit) {
        // 点在已有文字上 → 准备拖动；松手前没移动就当成"点我编辑"
        DR.dragText = hit; DR.dragMoved = false;
        DR.dragOff = { dx: p.x - hit.x, dy: p.y - hit.y };
        DR.selText = hit; drRenderTexts();
      } else {
        drAddTextAt(Math.round(p.x), Math.round(p.y));
      }
      return;
    }
    if (drIsShape()) { drShapeStart(p.x, p.y); drShowCoord(DR_PT0, DR_PT0); return; }
    drPushHist();
    DR.drawing = true;
    DR.lastX = p.x; DR.lastY = p.y;
    drDot(p.x, p.y);
    if (DR.coordOn) drShowCoord(p, null);
  };

  const move = function (ev) {
    if (ev.touches && ev.touches.length >= 2) {
      ev.preventDefault();
      if (!pinch) beginPinch(ev.touches);
      const m = mids(ev.touches);
      pinch.x = m.x; pinch.y = m.y; pinch.d = m.d;
      drPinchTo(pinch);
      return;
    }
    if (pinch) return;

    if (DR.tool === 'hand' && DRHAND.down) {
      ev.preventDefault();
      const t = pt(ev);
      DRV.tx = DRHAND.tx0 + (t.x - DRHAND.px);
      DRV.ty = DRHAND.ty0 + (t.y - DRHAND.py);
      DRV.fitted = false;
      drApplyView();
      return;
    }

    const p = pos(ev);
    if (DR.dragText) {
      ev.preventDefault();
      const nx = p.x - DR.dragOff.dx, ny = p.y - DR.dragOff.dy;
      if (!DR.dragMoved && (Math.abs(nx - DR.dragText.x) > 2 || Math.abs(ny - DR.dragText.y) > 2)) {
        DR.dragMoved = true;
        drPushHist();          // 记录拖动前的位置，可撤销
      }
      DR.dragText.x = nx; DR.dragText.y = ny;
      drRenderTexts();
      return;
    }
    if (!DR.drawing) {
      if (DR.coordOn) drShowCoord(p, null);
      return;
    }
    ev.preventDefault();
    if (drIsShape()) {
      const q = drSnapPoint(p);
      drShapeMove(q.x, q.y);
      drShowCoord(DR_PT0, q);
      return;
    }
    drLine(DR.lastX, DR.lastY, p.x, p.y);
    DR.lastX = p.x; DR.lastY = p.y;
    if (DR.coordOn) drShowCoord(p, null);
  };

  const end = function (ev) {
    if (pinch) {
      if (!ev.touches || ev.touches.length < 2) pinch = null;
      return;
    }
    if (DRHAND.down) { DRHAND.down = false; return; }
    if (DR.dragText) {
      const obj = DR.dragText, moved = DR.dragMoved;
      DR.dragText = null; DR.dragMoved = false;
      if (moved) { drSaveDraft(); }
      else { drTextSheet(obj, false); }
      return;
    }
    if (DR.drawing && drIsShape()) {
      let x = NaN, y = NaN;
      try { const q = drSnapPoint(pos(ev)); x = q.x; y = q.y; } catch (e) {}
      drShapeEnd(x, y);
      drClearGuide();
      return;
    }
    DR.drawing = false;
    drClearGuide();
    drScheduleDraft();
  };

  DR.canvas.addEventListener('touchstart', start, { passive: false });
  DR.canvas.addEventListener('touchmove', move, { passive: false });
  DR.canvas.addEventListener('touchend', end);
  DR.canvas.addEventListener('touchcancel', end);

  /* 鼠标（电脑预览用） */
  let mDown = false;
  DR.canvas.addEventListener('mousedown', function (ev) {
    mDown = true;
    if (DR.tool === 'hand') {
      DRHAND.down = true;
      DRHAND.px = ev.clientX; DRHAND.py = ev.clientY;
      DRHAND.tx0 = DRV.tx; DRHAND.ty0 = DRV.ty;
      ev.preventDefault();
      return;
    }
    start(ev);
  });
  DR.canvas.addEventListener('mousemove', function (ev) {
    if (!mDown) { if (DR.coordOn && DR.canvas) { try { drShowCoord(pos(ev), null); } catch (e) {} } return; }
    move(ev);
  });
  DR.canvas.addEventListener('mouseup', function () { mDown = false; end({}); });
  DR.canvas.addEventListener('mouseleave', function () { mDown = false; end({}); });

  // 切后台 / 关页面 / 锁屏：立刻把草稿存下来，别等 4 秒延时
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && DR.inited && DR.canvas) drSaveDraft();
  });
  window.addEventListener('pagehide', function () {
    if (DR.inited && DR.canvas) drSaveDraft();
  });
  window.addEventListener('blur', function () {
    if (DR.inited && DR.canvas) drSaveDraft();
  });

  // 进来先看有没有上次没画完的
  drRestoreDraft();
}

/* ============================================================
   画图画布：视图（缩放/平移）+ 网格 + 坐标
   ============================================================ */
const DRV = { scale: 1, tx: 0, ty: 0, base: 1, fitted: true };

function drStage() { return document.getElementById('drStage'); }
function drWrapEl() { return document.getElementById('drWrap'); }
function drAnchorX() { const w = drWrapEl(); return w ? w.clientWidth / 2 : 0; }
function drAnchorY() { const w = drWrapEl(); return w ? w.clientHeight / 2 : 0; }

/* 算出「适应窗口」时 1 个画布像素对应多少 CSS 像素，并套用变换 */
function drApplyView() {
  const wrap = drWrapEl(), st = drStage();
  if (!wrap || !st) return;
  // 数值兜底：任何一步算出 NaN 都别把它带进 transform，否则百分比会显示 NaN、画布直接消失
  if (!isFinite(DRV.scale) || DRV.scale <= 0) DRV.scale = 1;
  if (!isFinite(DRV.tx)) DRV.tx = 0;
  if (!isFinite(DRV.ty)) DRV.ty = 0;
  const aw = Math.max(40, wrap.clientWidth - 8);
  const ah = Math.max(40, wrap.clientHeight - 8);
  DRV.base = Math.min(aw / DR.canvas.width, ah / DR.canvas.height);
  st.style.width = Math.round(DR.canvas.width * DRV.base) + 'px';
  st.style.height = Math.round(DR.canvas.height * DRV.base) + 'px';
  // 平移夹取：至少留 60px 画布在窗口里，免得划走再也找不回来
  const halfW = (DR.canvas.width * DRV.base * DRV.scale) / 2;
  const halfH = (DR.canvas.height * DRV.base * DRV.scale) / 2;
  const mx = Math.max(0, halfW + wrap.clientWidth / 2 - 60);
  const my = Math.max(0, halfH + wrap.clientHeight / 2 - 60);
  DRV.tx = Math.max(-mx, Math.min(mx, DRV.tx));
  DRV.ty = Math.max(-my, Math.min(my, DRV.ty));

  st.style.transform = 'translate(' + DRV.tx + 'px,' + DRV.ty + 'px) scale(' + DRV.scale + ')';
  const v = document.getElementById('drZoomVal');
  if (v) v.textContent = Math.round(DRV.scale * 100) + '%';
}

/* 以锚点为中心缩放：让锚点下面的那块画面在缩放前后停在原地 */
function drZoomAt(kNew, ax, ay) {
  const wrap = drWrapEl();
  if (!wrap) return;
  kNew = Math.max(0.5, Math.min(6, kNew));
  const r = wrap.getBoundingClientRect();
  const cx = r.width / 2, cy = r.height / 2;           // 变换原点在 stage 中心
  const k0 = DRV.scale, r2 = kNew / k0;
  DRV.tx = (ax - cx) - r2 * (ax - cx - DRV.tx);
  DRV.ty = (ay - cy) - r2 * (ay - cy - DRV.ty);
  DRV.scale = kNew;
  DRV.fitted = false;
  drApplyView();
  drDrawGrid();
}

/* 双指：k0/tx0/ty0 是起手时的状态，mx0/my0 是起手时的中点。
   目标 —— 起手时中点下的那块画面，现在仍然停在当前中点下；
   同时中点的位移量当作平移。 */
function drPinchTo(m) {
  const wrap = drWrapEl();
  if (!wrap) return;
  const r = wrap.getBoundingClientRect();
  const cx = r.width / 2, cy = r.height / 2;      // 变换原点在 stage 中心
  const kNew = Math.max(0.5, Math.min(6, m.k0 * (m.d / Math.max(1, m.d0))));
  const ratio = kNew / m.k0;
  DRV.scale = kNew;
  DRV.tx = (m.mx0 - cx) - ratio * (m.mx0 - cx - m.tx0) + (m.x - m.mx0);
  DRV.ty = (m.my0 - cy) - ratio * (m.my0 - cy - m.ty0) + (m.y - m.my0);
  DRV.fitted = false;
  drApplyView();
}

function drZoomFit() {
  DRV.scale = 1; DRV.tx = 0; DRV.ty = 0; DRV.fitted = true;
  drApplyView();
  drDrawGrid();
}

/* 网格（画在最底层，跟着画布一起缩放，所以直接按画布分辨率画） */
function drDrawGrid() {
  const g = document.getElementById('drGrid');
  if (!g || !DR.canvas) return;
  g.width = DR.canvas.width;
  g.height = DR.canvas.height;
  const x = g.getContext('2d');
  x.clearRect(0, 0, g.width, g.height);
  if (!DR.gridOn) return;
  const W = g.width, H = g.height;
  x.lineWidth = 1;
  // 小格 50，大格 200
  x.strokeStyle = 'rgba(120,150,190,.16)';
  x.beginPath();
  for (let i = 50; i < W; i += 50) { x.moveTo(i, 0); x.lineTo(i, H); }
  for (let j = 50; j < H; j += 50) { x.moveTo(0, j); x.lineTo(W, j); }
  x.stroke();
  x.strokeStyle = 'rgba(90,125,175,.30)';
  x.beginPath();
  for (let i = 200; i < W; i += 200) { x.moveTo(i, 0); x.lineTo(i, H); }
  for (let j = 200; j < H; j += 200) { x.moveTo(0, j); x.lineTo(W, j); }
  x.stroke();
  // 中线
  x.strokeStyle = 'rgba(47,111,224,.35)';
  x.setLineDash([12, 10]);
  x.beginPath();
  x.moveTo(W / 2, 0); x.lineTo(W / 2, H);
  x.moveTo(0, H / 2); x.lineTo(W, H / 2);
  x.stroke();
  x.setLineDash([]);
  // 刻度数字（大格）
  x.fillStyle = 'rgba(90,125,175,.55)';
  x.font = '18px sans-serif';
  for (let i = 200; i < W; i += 200) x.fillText(String(i), i + 4, 20);
  for (let j = 200; j < H; j += 200) x.fillText(String(j), 4, j - 6);
}

/* 参考线（画在 drGuide 上：起笔点、当前点、水平/垂直辅助线） */
function drDrawGuide(a, b) {
  const g = document.getElementById('drGuide');
  if (!g) return;
  if (g.width !== DR.canvas.width || g.height !== DR.canvas.height) {
    g.width = DR.canvas.width;
    g.height = DR.canvas.height;
  }
  const x = g.getContext('2d');
  x.clearRect(0, 0, g.width, g.height);
  if (!a) return;
  x.save();
  x.lineWidth = 2;
  // 起笔点十字
  x.strokeStyle = 'rgba(232,67,147,.85)';
  x.beginPath();
  x.moveTo(a.x - 18, a.y); x.lineTo(a.x + 18, a.y);
  x.moveTo(a.x, a.y - 18); x.lineTo(a.x, a.y + 18);
  x.stroke();
  x.beginPath(); x.arc(a.x, a.y, 9, 0, Math.PI * 2); x.stroke();
  if (b) {
    // 水平 / 垂直参考虚线
    x.setLineDash([10, 8]);
    x.strokeStyle = 'rgba(47,111,224,.55)';
    x.lineWidth = 1.5;
    x.beginPath();
    x.moveTo(a.x, a.y); x.lineTo(b.x, a.y);
    x.moveTo(a.x, a.y); x.lineTo(a.x, b.y);
    x.stroke();
    x.setLineDash([]);
    // 落笔点十字
    x.strokeStyle = 'rgba(46,204,113,.95)';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(b.x - 14, b.y); x.lineTo(b.x + 14, b.y);
    x.moveTo(b.x, b.y - 14); x.lineTo(b.x, b.y + 14);
    x.stroke();
  }
  x.restore();
}

function drClearGuide() {
  const g = document.getElementById('drGuide');
  if (!g) return;
  g.getContext('2d').clearRect(0, 0, g.width, g.height);
}

/* 坐标读数 + 起止点/宽高/角度 */
function drShowCoord(a, b) {
  const el = document.getElementById('drCoord');
  if (!el) return;
  if (!DR.coordOn) { el.textContent = ''; return; }
  const f = function (v) { return Math.round(v); };
  if (!a) { el.textContent = ''; return; }
  if (!b) { el.textContent = 'x ' + f(a.x) + '  y ' + f(a.y); drDrawGuide(a, null); return; }
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
    el.textContent = '起笔 (' + f(a.x) + ',' + f(a.y) + ')';
    drDrawGuide(a, null);
    return;
  }
  let ang = Math.atan2(dy, dx) * 180 / Math.PI;
  const tag = (Math.abs(dy) <= 0.5) ? '水平' : (Math.abs(dx) <= 0.5) ? '垂直'
    : (Math.abs(Math.abs(dy) - Math.abs(dx)) <= Math.max(2, Math.abs(dx) * 0.02) ? '45°' : (ang < 0 ? ang + 180 : ang).toFixed(0) + '°');
  el.textContent = '(' + f(a.x) + ',' + f(a.y) + ') → (' + f(b.x) + ',' + f(b.y) + ')  宽 ' +
    f(Math.abs(dx)) + ' 高 ' + f(Math.abs(dy)) + '  ' + tag;
  drDrawGuide(a, b);
}

/* 横平竖直吸附：差值小于约 7° 就掰直 */
function drSnapPoint(p) {
  if (!DR.snap || !drIsShape()) return { x: p.x, y: p.y };
  if (!DR_PT0) return p;
  const dx = p.x - DR_PT0.x, dy = p.y - DR_PT0.y;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ay <= 1 && ax <= 1) return { x: p.x, y: p.y };
  // tan(7°) ≈ 0.123
  if (ay < ax * 0.123) return { x: p.x, y: DR_PT0.y };
  if (ax < ay * 0.123) return { x: DR_PT0.x, y: p.y };
  return { x: p.x, y: p.y };
}

function drAbortStroke() {
  if (DR_BASE) { DR_BASE = null; DR_PT = null; }
  DR.drawing = false;
  if (DR.hist.length) drUndo();
  drClearGuide();
}

/* ============================================================
   画布草稿：画不完退出也能接着画
   ------------------------------------------------------------
   之前画图只存在 canvas 里，退出应用就没了。现在：
   · 每次落笔后延时 4 秒存一次；切走模块、切后台、按返回时立刻存
   · 进画图页时如果画布还是空白，就自动恢复上次的草稿
   · 存的是 PNG（线条图压缩率高），超限就退到 JPEG
   · 「清空」会一起把草稿删掉，不然下次进来又冒出来
   ============================================================ */
const DR_DRAFT_KEY = 'drDraftV1';      // 浏览器预览时的整包兜底（含图）
const DR_DRAFT_META = 'drDraftMeta';   // APK 里只存小元数据，图走应用私有文件
let drDraftTimer = 0;
let drDraftSavedAt = 0;

function drDraftFile() {
  try {
    if (typeof AndroidBridge !== 'undefined' && AndroidBridge.draftPath) {
      return String(AndroidBridge.draftPath('draw.png') || '');
    }
  } catch (e) {}
  return '';
}

function drIsBlank() {
  try {
    const w = DR.canvas.width, h = DR.canvas.height;
    // 抽稀采样判断是不是全白
    const d = DR.ctx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y += 7) {
      for (let x = 0; x < w; x += 7) {
        const i = (y * w + x) * 4;
        if (d[i] < 248 || d[i + 1] < 248 || d[i + 2] < 248) return false;
      }
    }
    return true;
  } catch (e) { return false; }
}

function drDraftState(msg) {
  const el = document.getElementById('drState');
  if (el) el.textContent = msg;
}

function drClearDraftStorage() {
  try { localStorage.removeItem(DR_DRAFT_KEY); } catch (e) {}
  try { localStorage.removeItem(DR_DRAFT_META); } catch (e) {}
  const p = drDraftFile();
  if (p) { try { AndroidBridge.saveDataUrl(p, 'data:image/png;base64,'); } catch (e) {} }
}

function drSaveDraft() {
  if (!DR.canvas || !DR.canvas.width) return;
  clearTimeout(drDraftTimer);
  drDraftTimer = 0;
  try {
    if (drIsBlank()) {
      drClearDraftStorage();
      drDraftState('草稿：空白，已清掉');
      return;
    }
    const meta = {
      w: DR.canvas.width,
      h: DR.canvas.height,
      color: DR.color,
      size: DR.size,
      tool: DR.tool === 'hand' ? (DR.lastDraw || 'pen') : DR.tool,
      texts: (DR.texts || []).map(function (x) { return Object.assign({}, x); }),
      ts: Date.now()
    };
    let url = '';
    try { url = DR.canvas.toDataURL('image/png'); }
    catch (e) { url = DR.canvas.toDataURL('image/jpeg', 0.9); }

    let ok = false;
    // 首选：写到应用私有目录（localStorage 在 file:// 源上既不可靠、容量也小）
    const path = drDraftFile();
    if (path) {
      try {
        if (String(AndroidBridge.saveDataUrl(path, url)) === 'ok') {
          ok = true;
          try { localStorage.setItem(DR_DRAFT_META, JSON.stringify(meta)); } catch (e) {}
        }
      } catch (e) {}
    }
    if (!ok) {
      // 兜底：浏览器预览 / 桥不可用
      try {
        localStorage.setItem(DR_DRAFT_KEY, JSON.stringify(Object.assign({ img: url }, meta)));
        ok = true;
      } catch (e) {
        try {
          localStorage.setItem(DR_DRAFT_KEY, JSON.stringify(Object.assign({
            img: DR.canvas.toDataURL('image/jpeg', 0.7)
          }, meta)));
          ok = true;
        } catch (e2) {}
      }
    }
    if (!ok) { drDraftState('草稿存不下（空间不足）'); return; }

    drDraftSavedAt = Date.now();
    const d = new Date();
    drDraftState('草稿已自动保存 ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2));
    if (!window.__drDraftTold) {          // 整个会话只提醒一次，别每 4 秒弹一个
      window.__drDraftTold = true;
      kidToast('草稿已自动保存，退出也不会丢');
    }
  } catch (e) { /* 存不上就算了，别影响画图 */ }
}

function drScheduleDraft() {
  if (drDraftTimer) clearTimeout(drDraftTimer);
  drDraftTimer = setTimeout(function () { drDraftTimer = 0; drSaveDraft(); }, 4000);
}

function drDiscardDraft() {
  drClearDraftStorage();
  drDraftState('草稿已丢弃');
}

/* 取草稿：先看私有文件，再看 localStorage 兜底。返回 {src, meta} 或 null */
function drReadDraft() {
  const path = drDraftFile();
  if (path) {
    try {
      if (AndroidBridge.fileExists && AndroidBridge.fileExists(path)) {
        const b64 = AndroidBridge.readBase64(path);
        if (b64 && b64.length > 100) {
          let meta = {};
          try { meta = JSON.parse(localStorage.getItem(DR_DRAFT_META) || '{}') || {}; } catch (e) {}
          return { src: 'data:image/png;base64,' + b64, meta: meta };
        }
      }
    } catch (e) {}
  }
  let raw = '';
  try { raw = localStorage.getItem(DR_DRAFT_KEY) || ''; } catch (e) { return null; }
  if (!raw) return null;
  let d = null;
  try { d = JSON.parse(raw); } catch (e) { return null; }
  if (!d || !d.img) return null;
  return { src: d.img, meta: d };
}

/* 进画图页时调用：画布是空的才恢复，别覆盖用户正在画的 */
function drRestoreDraft() {
  if (DR.hist.length || !drIsBlank()) return;
  const got = drReadDraft();
  if (!got || !got.src) return;
  const d = got.meta || {};

  const img = new Image();
  img.onload = function () {
    const w = d.w || img.naturalWidth;
    const h = d.h || img.naturalHeight;
    DR.canvas.width = w;
    DR.canvas.height = h;
    DR.ctx = DR.canvas.getContext('2d', { willReadFrequently: true });
    DR.ctx.fillStyle = '#ffffff';
    DR.ctx.fillRect(0, 0, w, h);
    DR.ctx.drawImage(img, 0, 0);
    DR.ctx.lineCap = 'round';
    DR.ctx.lineJoin = 'round';
    DR.texts = (d.texts || []).map(function (x) { return Object.assign({}, x); });
    DR.selText = null;
    drSyncTextCanvas();
    drRenderTexts();
    DR.hist = [];
    drPushHist();
    if (d.color) DR.color = d.color;
    if (d.size) {
      DR.size = d.size;
      const sl = document.getElementById('drSize');
      if (sl) sl.value = d.size;
      const sv = document.getElementById('drSizeVal');
      if (sv) sv.textContent = d.size;
    }
    const gg = document.getElementById('drGuide');
    if (gg) { gg.width = w; gg.height = h; }
    drZoomFit();
    drDrawGrid();
    const sel = document.getElementById('drSizeSel');
    if (sel) sel.value = w + 'x' + h;
    const t = d.ts ? new Date(d.ts) : null;
    drDraftState('已恢复' + (t ? (' ' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2)) : '') + ' 的草稿');
    kidToast('已恢复上次没画完的草稿');
  };
  img.onerror = function () { drClearDraftStorage(); };
  img.src = got.src;
}

/* 切换画布尺寸（会清空内容，先问一声） */
async function drResizeCanvas(w, h) {
  if (DR.canvas.width === w && DR.canvas.height === h) return;
  const ok = await uiConfirm({
    title: '画布会改成 ' + w + ' × ' + h + '，当前内容会被清空，继续？',
    okText: '改'
  });
  if (!ok) {
    const sel = document.getElementById('drSizeSel');
    if (sel) sel.value = DR.canvas.width + 'x' + DR.canvas.height;
    return;
  }
  DR.canvas.width = w; DR.canvas.height = h;
  DR.ctx = DR.canvas.getContext('2d', { willReadFrequently: true });
  DR.ctx.fillStyle = '#ffffff';
  DR.ctx.fillRect(0, 0, w, h);
  DR.texts = []; DR.selText = null;
  drSyncTextCanvas(); drRenderTexts();
  DR.ctx.lineCap = 'round';
  DR.ctx.lineJoin = 'round';
  DR.hist = [];
  drZoomFit();
  drDrawGrid();
  const g = document.getElementById('drGuide');
  if (g) { g.width = w; g.height = h; }
  drDiscardDraft();
  const st = document.getElementById('drState');
  if (st) st.textContent = '画布已改为 ' + w + ' × ' + h;
}

function drPushHist() {
  try {
    if (!DR.canvas) return;
    DR.hist.push({
      img: DR.canvas.toDataURL('image/png'),
      texts: (DR.texts || []).map(function (x) { return Object.assign({}, x); })
    });
    if (DR.hist.length > 12) DR.hist.shift();
  } catch (e) {}
}

/* =========================================================================
   文字标注层
   -------------------------------------------------------------------------
   文字不烘进位图，而是作为独立对象存在 drText 这层画布上：
     · 点空白处 → 新建文字
     · 点已有的文字 → 可再编辑（内容 / 字号 / 颜色 / 删除）
     · 按住已有的文字拖动 → 改位置
   导出和草稿会把两层合成，撤销则两支一起回退。
   ========================================================================= */
const DR_FONT = '"HarmonyOS Sans SC","Noto Sans CJK SC","Source Han Sans SC",sans-serif';

function drLum(hex) {
  try {
    const c = String(hex).toLowerCase();
    const r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  } catch (e) { return 0.5; }
}
function drSyncTextCanvas() {
  // 注意：画布 id 是 drTextLayer，工具按钮 id 是 drText，别撞车
  const c = document.getElementById('drTextLayer');
  if (!c || !DR.canvas) return;
  if (c.width !== DR.canvas.width || c.height !== DR.canvas.height) {
    c.width = DR.canvas.width;
    c.height = DR.canvas.height;
  }
  DR.tcanvas = c;
  DR.tctx = c.getContext('2d');
}
function drTextLines(t) { return String((t && t.text) || '').split('\n'); }
function drTextSize(t) { return Math.max(12, Math.round((t && t.size) || 24)); }
function drTextBox(t) {
  const size = drTextSize(t);
  const lh = Math.round(size * 1.32);
  const ctx = DR.tctx || DR.ctx;
  let w = size * 1.2;
  if (ctx) {
    ctx.save();
    ctx.font = '700 ' + size + 'px ' + DR_FONT;
    drTextLines(t).forEach(function (ln) { w = Math.max(w, ctx.measureText(ln).width); });
    ctx.restore();
  }
  return { x: t.x, y: t.y, w: w, h: lh * drTextLines(t).length };
}
function drDrawTextObj(ctx, t) {
  const size = drTextSize(t);
  const lh = Math.round(size * 1.32);
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.font = '700 ' + size + 'px ' + DR_FONT;
  // 描边取反差色：浅色字配深边、深色字配白边，压在任何底图上都看得清
  ctx.strokeStyle = (drLum(t.color) > 0.6) ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.95)';
  ctx.lineWidth = Math.max(3, Math.round(size / 7));
  ctx.fillStyle = t.color;
  drTextLines(t).forEach(function (ln, i) {
    const yy = t.y + i * lh;
    ctx.strokeText(ln, t.x, yy);
    ctx.fillText(ln, t.x, yy);
  });
  ctx.restore();
}
function drRenderTexts() {
  if (!DR.tctx) drSyncTextCanvas();
  const ctx = DR.tctx;
  if (!ctx) return;
  ctx.clearRect(0, 0, DR.tcanvas.width, DR.tcanvas.height);
  (DR.texts || []).forEach(function (t) { drDrawTextObj(ctx, t); });
  // 选中态：虚线框，提示"可以拖"
  if (DR.selText) {
    const b = drTextBox(DR.selText);
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = '#2b7de9';
    ctx.lineWidth = 2;
    ctx.strokeRect(b.x - 8, b.y - 8, b.w + 16, b.h + 16);
    ctx.restore();
  }
}
function drHitText(x, y) {
  const arr = DR.texts || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const b = drTextBox(arr[i]);
    if (x >= b.x - 10 && x <= b.x + b.w + 10 && y >= b.y - 10 && y <= b.y + b.h + 10) return arr[i];
  }
  return null;
}
function drTextId() { return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

/* 新建文字：点画布空白处 */
function drAddTextAt(x, y) {
  uiPrompt({ title: '添加文字', placeholder: '输入要标注的文字（可换行）' }).then(function (txt) {
    const str = String(txt || '').trim();
    if (!str) return;
    drPushHist();
    const obj = { id: drTextId(), x: x, y: y, text: str, size: Math.max(18, DR.size * 6), color: DR.color };
    DR.texts.push(obj);
    DR.selText = obj;
    drRenderTexts();
    drSaveDraft();
    drTextSheet(obj, true);
  });
}

/* 编辑已有文字：内容 / 字号 / 颜色 / 删除 */
function drTextSheet(obj, isNew) {
  const mask = document.createElement('div');
  mask.className = 'dialog-mask';
  const box = document.createElement('div');
  box.className = 'dialog';
  const colors = DR_COLORS.slice(0, 8).map(function (c) {
    return '<button class="txc" data-c="' + c + '" style="background:' + c + ';' +
           (c === obj.color ? 'outline:2.5px solid #2b7de9;outline-offset:2px' : '') + '"></button>';
  }).join('');
  box.innerHTML =
    '<h4>文字标注</h4>' +
    '<textarea class="dlg-input" rows="3" placeholder="输入文字（可换行）"></textarea>' +
    '<div class="tx-row"><span class="tx-lbl">字号</span>' +
      '<button id="txMinus" class="tx-btn">A−</button>' +
      '<b id="txSize" class="tx-num">' + drTextSize(obj) + '</b>' +
      '<button id="txPlus" class="tx-btn">A＋</button></div>' +
    '<div class="tx-row tx-colors">' + colors + '</div>' +
    '<div class="dialog-acts">' +
      '<button id="txDel" class="danger">删除</button>' +
      '<button id="txOk">完成</button>' +
    '</div>';
  mask.appendChild(box);
  document.body.appendChild(mask);
  const ta = box.querySelector('.dlg-input');
  const numEl = box.querySelector('#txSize');
  ta.value = obj.text;
  setTimeout(function () { try { ta.focus(); } catch (e) {} }, 80);

  const refresh = function () {
    numEl.textContent = drTextSize(obj);
    obj.text = ta.value.replace(/\s+$/, '') || obj.text;
    drRenderTexts();
  };
  box.querySelector('#txMinus').onclick = function () { obj.size = Math.max(12, drTextSize(obj) - 4); refresh(); };
  box.querySelector('#txPlus').onclick = function () { obj.size = Math.min(160, drTextSize(obj) + 4); refresh(); };
  box.querySelectorAll('.txc').forEach(function (b) {
    b.onclick = function () {
      obj.color = b.dataset.c;
      box.querySelectorAll('.txc').forEach(function (x) {
        x.style.outline = (x.dataset.c === obj.color) ? '2.5px solid #2b7de9' : 'none';
        x.style.outlineOffset = '2px';
      });
      drRenderTexts();
    };
  });
  box.querySelector('#txDel').onclick = function () {
    drPushHist();
    DR.texts = DR.texts.filter(function (x) { return x !== obj; });
    DR.selText = null;
    drRenderTexts();
    drSaveDraft();
    mask.remove();
  };
  box.querySelector('#txOk').onclick = function () {
    obj.text = ta.value.replace(/\s+$/, '');
    if (!obj.text.trim()) {
      DR.texts = DR.texts.filter(function (x) { return x !== obj; });
    }
    DR.selText = null;
    ta.dispatchEvent(new Event('change'));
    drRenderTexts();
    drSaveDraft();
    mask.remove();
  };
  ta.addEventListener('input', function () { obj.text = ta.value; drRenderTexts(); });
  void isNew;
}

function drDot(x, y) {
  const ctx = DR.ctx;
  ctx.save();
  ctx.globalCompositeOperation = (DR.tool === 'eraser') ? 'destination-out' : 'source-over';
  ctx.fillStyle = DR.color;
  ctx.beginPath();
  ctx.arc(x, y, DR.size / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drLine(x1, y1, x2, y2) {
  const ctx = DR.ctx;
  ctx.save();
  ctx.globalCompositeOperation = (DR.tool === 'eraser') ? 'destination-out' : 'source-over';
  ctx.strokeStyle = DR.color;
  ctx.lineWidth = DR.size;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function setDrTool(t) {
  DR.tool = t;
  if (t !== 'hand') DR.lastDraw = t;
  const map = { pen: 'drPen', eraser: 'drEraser', fill: 'drFill', line: 'drLine',
                rect: 'drRect', circle: 'drCircle', text: 'drText' };
  Object.keys(map).forEach(function (k) {
    const b = document.getElementById(map[k]);
    if (b) b.classList.toggle('on', k === t);
  });
  const c = document.getElementById('drCanvas');
  if (c) c.style.cursor = (t === 'fill') ? 'copy' : (t === 'hand' ? 'grab' : 'crosshair');
  drSyncMode();
}

/* 顶部那颗「空手 / 拿起笔」按钮：始终显示「点一下会变成什么」 */
function drSyncMode() {
  const b = document.getElementById('drModeToggle');
  if (!b) return;
  const hand = (DR.tool === 'hand');
  b.textContent = hand ? '✏️ 拿起笔' : '🖐 空手';
  b.classList.toggle('on', hand);
}

/* ---------- 形状工具：直线 / 矩形 / 圆 ----------
   拖动时把「起始快照 + 当前形状」实时重画到主画布上，
   抬手时把形状永久落笔。用 ImageData 做快照，避免每次 move
   都异步加载 Image（老实现会闪、会卡、还会跟手不跟点）。 */
let DR_BASE = null;     // 拖动起点时的画布快照
let DR_PT = null;       // 当前指针位置（松手时兜底用）
let DR_PT0 = null;      // 本次起笔点（吸附 / 参考线 / 坐标读数）
const DRHAND = { down: false, px: 0, py: 0, tx0: 0, ty0: 0 };   // 手形工具单指平移

function drIsShape() {
  return DR.tool === 'line' || DR.tool === 'rect' || DR.tool === 'circle';
}

function drShapeStart(x, y) {
  DR_BASE = DR.ctx.getImageData(0, 0, DR.canvas.width, DR.canvas.height);
  DR.lastX = x; DR.lastY = y;
  DR_PT = { x: x, y: y };
  DR_PT0 = { x: x, y: y };     // 起笔点，供吸附/参考线/坐标读数用
  DR.drawing = true;
  drPushHist();
}

function drPaintShape(x1, y1, x, y) {
  const ctx = DR.ctx;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = DR.color;
  ctx.lineWidth = DR.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (DR.tool === 'line') {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x, y);
  } else if (DR.tool === 'rect') {
    const w = x - x1, h = y - y1;
    ctx.rect(Math.min(x1, x), Math.min(y1, y), Math.abs(w), Math.abs(h));
  } else {
    const w = Math.abs(x - x1), h = Math.abs(y - y1);
    const cx = Math.min(x1, x) + w / 2, cy = Math.min(y1, y) + h / 2;
    if (h < 0.5) {
      // 只横向拖：画正圆，半径取横向一半
      ctx.arc(cx, cy, Math.max(w / 2, 0.5), 0, Math.PI * 2);
    } else if (w < 0.5) {
      ctx.arc(cx, cy, Math.max(h / 2, 0.5), 0, Math.PI * 2);
    } else {
      ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drShapeMove(x, y) {
  if (!DR_BASE) return;
  DR_PT = { x: x, y: y };
  DR.ctx.putImageData(DR_BASE, 0, 0);
  drPaintShape(DR.lastX, DR.lastY, x, y);
}

function drShapeEnd(x, y) {
  if (!DR_BASE) return;
  // touchend 拿不到坐标时用最后一次 move 的位置
  const px = (typeof x === 'number' && !isNaN(x)) ? x : (DR_PT ? DR_PT.x : DR.lastX);
  const py = (typeof y === 'number' && !isNaN(y)) ? y : (DR_PT ? DR_PT.y : DR.lastY);
  DR.ctx.putImageData(DR_BASE, 0, 0);
  const moved = Math.abs(px - DR.lastX) > 1 || Math.abs(py - DR.lastY) > 1;
  if (moved) {
    drPaintShape(DR.lastX, DR.lastY, px, py);
  } else {
    // 只是点了一下、没拖动：把 pushHist 记下的那条撤销点收回去，不留空历史
    DR.hist.pop();
  }
  DR_BASE = null;
  DR_PT = null;
  DR_PT0 = null;
  DR.drawing = false;
}

/* 洪水填充 */
function drFillAt(sx, sy) {
  const W = DR.canvas.width, H = DR.canvas.height;
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
  drPushHist();
  const img = DR.ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const idx0 = (sy * W + sx) * 4;
  const r0 = d[idx0], g0 = d[idx0 + 1], b0 = d[idx0 + 2], a0 = d[idx0 + 3];
  const hex = DR.color.replace('#', '');
  const nr = parseInt(hex.slice(0, 2), 16), ng = parseInt(hex.slice(2, 4), 16), nb = parseInt(hex.slice(4, 6), 16);
  if (r0 === nr && g0 === ng && b0 === nb) return;
  const stack = [[sx, sy]];
  const seen = new Uint8Array(W * H);
  let guard = 0;
  while (stack.length && guard++ < 400000) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const k = y * W + x;
    if (seen[k]) continue;
    seen[k] = 1;
    const i = k * 4;
    if (Math.abs(d[i] - r0) > 28 || Math.abs(d[i + 1] - g0) > 28 ||
        Math.abs(d[i + 2] - b0) > 28 || Math.abs(d[i + 3] - a0) > 28) continue;
    d[i] = nr; d[i + 1] = ng; d[i + 2] = nb; d[i + 3] = 255;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  DR.ctx.putImageData(img, 0, 0);
}

function drUndo() {
  if (!DR.hist.length) { kidToast('没有可撤销的'); return; }
  const prev = DR.hist.pop();
  const src = (typeof prev === 'string') ? prev : prev.img;
  const texts = (typeof prev === 'string') ? null : prev.texts;
  const img = new Image();
  img.onload = function () {
    DR.ctx.clearRect(0, 0, DR.canvas.width, DR.canvas.height);
    DR.ctx.drawImage(img, 0, 0);
    if (texts) {
      DR.texts = texts.map(function (x) { return Object.assign({}, x); });
      DR.selText = null;
      drRenderTexts();
    }
  };
  img.src = src;
}

function drClear() {
  drPushHist();
  DR.ctx.globalCompositeOperation = 'source-over';
  DR.ctx.fillStyle = '#ffffff';
  DR.ctx.fillRect(0, 0, DR.canvas.width, DR.canvas.height);
  DR.texts = []; DR.selText = null;
  drRenderTexts();
  drDiscardDraft();          // 不然下次进来又把清掉的东西恢复回来
}

/* 把笔画层和文字层合成成一张图 */
function drCompose() {
  const out = document.createElement('canvas');
  out.width = DR.canvas.width;
  out.height = DR.canvas.height;
  const c = out.getContext('2d');
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, out.width, out.height);
  c.drawImage(DR.canvas, 0, 0);
  if (DR.tcanvas) c.drawImage(DR.tcanvas, 0, 0);
  return out;
}

async function drSave() {
  const name = await askFileName('画图', 'png');
  if (!name) return;
  const url = drCompose().toDataURL('image/png');
  try {
    drSaveDraft();
    const r = AndroidBridge.saveDataUrl(KID_OUT + '/' + name, url);
    const s = document.getElementById('drState');
    if (s) s.textContent = (r === 'ok') ? ('已保存：' + name) : ('保存失败：' + r);
    kidToast(r === 'ok' ? '已保存到输出目录' : ('保存失败：' + r));
  } catch (e) {
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
  }
}

document.addEventListener('click', function (ev) {
  const id = ev.target && ev.target.id;
  switch (id) {
    case 'drPen': setDrTool('pen'); break;
    case 'drEraser': setDrTool('eraser'); break;
    case 'drFill': setDrTool('fill'); break;
    case 'drLine': setDrTool('line'); break;
    case 'drRect': setDrTool('rect'); break;
    case 'drCircle': setDrTool('circle'); break;
    case 'drText': setDrTool('text'); break;
    case 'drModeToggle':
      setDrTool(DR.tool === 'hand' ? (DR.lastDraw || 'pen') : 'hand');
      break;
    case 'drImportBg': drImportBg(); break;
    case 'drClearTool': setDrTool('pen'); break;
    case 'drZoomIn': drZoomAt(DRV.scale * 1.35, drAnchorX(), drAnchorY()); break;
    case 'drZoomOut': drZoomAt(DRV.scale / 1.35, drAnchorX(), drAnchorY()); break;
    case 'drZoomFit': drZoomFit(); break;
    case 'drUndo': drUndo(); break;
    case 'drClear': drClear(); break;
    case 'drSave': drSave(); break;
  }
});

/* 启动：进入主页 */
(function () {
  const hv = document.getElementById('hmVer');
  if (hv) hv.textContent = 'v' + APP_VERSION;
  refreshKidOut();
  const iv = setInterval(function () {
    const h = document.getElementById('home');
    if (!h) return;
    clearInterval(iv);
    __booted = true;                       // 启动占位完成，外部文件可以处理了
    if (__extQueue) {
      const q = __extQueue;
      __extQueue = null;
      setTimeout(function () { handleExternalFile(q); }, 0);   // 别去主页，直接打开
      return;
    }
    gotoModule('home');
  }, 100);
})();
