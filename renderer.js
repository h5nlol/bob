'use strict';
// Bob renderer: plain JS, talks to the backend only through window.bob.
const $ = (id) => document.getElementById(id);

// ---------- storage (localStorage can throw) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('bob.' + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bob.' + k, v); } catch { /* ignore */ } },
};

// ---------- state ----------
const S = {
  mode: store.get('mode', 'chat'),
  workdir: store.get('workdir', ''),
  convId: null,
  pendingNew: false,          // sent a first message, conversationId not yet known
  running: new Set(),         // conversation ids with a loop in flight
  sending: false,
  stick: true,                // autoscroll while the user stays near the bottom
  ctx: null,                  // top-level stream context
  agents: new Map(),          // label -> {card, body, ctx}
  tools: new Map(),           // tool call id -> {el, res, extra, img}
  lastTool: null,
  lastSend: null,             // payload of the last user send (for Retry)
  images: [],                 // composer attachments (data URLs)
  settings: null,
  model: { state: 'off', log: '' },
  modalOpen: false,
};
if (!['chat', 'code'].includes(S.mode)) S.mode = 'chat';

// ---------- tiny helpers ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const isRunning = () => S.sending || (S.convId && S.running.has(S.convId));

// ---------- markdown (escape FIRST, then format) ----------
function inline(s, stash) {
  // inline code first so its content is not formatted
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { stash.push('<code>' + c + '</code>'); return '\u0000' + (stash.length - 1) + '\u0000'; });
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => {
    stash.push('<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + '</a>');
    return '\u0000' + (stash.length - 1) + '\u0000';
  });
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[+i]);
}

function md(src) {
  const stash = [];
  // the plan shows as the checklist card, so hide the model's [plan]...[/plan] text
  let s = esc(String(src).replace(/\u0000/g, '').replace(/\[plan\][\s\S]*?(\[\/plan\]|$)/gi, ''));
  // fenced code (an unterminated fence is fine while streaming)
  s = s.replace(/```([\w+#.-]*)[^\S\n]*\n?([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    stash.push('<div class="codeblock"><div class="codehead"><span>' + (lang || 'code') + '</span><button class="copy">Copy</button></div><pre><code>' + code.replace(/\n$/, '') + '</code></pre></div>');
    return '\n\u0001' + (stash.length - 1) + '\u0001\n';
  });
  const out = [];
  let para = [], list = null, quote = [];
  const flushP = () => { if (para.length) { out.push('<p>' + inline(para.join('<br>'), []) + '</p>'); para = []; } };
  const flushL = () => { if (list) { out.push('<' + list.t + '>' + list.items.map((i) => '<li>' + inline(i, []) + '</li>').join('') + '</' + list.t + '>'); list = null; } };
  const flushQ = () => { if (quote.length) { out.push('<blockquote>' + inline(quote.join('<br>'), []) + '</blockquote>'); quote = []; } };
  const flushAll = () => { flushP(); flushL(); flushQ(); };
  for (const line of s.split('\n')) {
    let m;
    if ((m = line.match(/^\u0001(\d+)\u0001$/))) { flushAll(); out.push(stash[+m[1]]); }
    else if (!line.trim()) flushAll();
    else if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flushAll(); out.push('<h' + m[1].length + '>' + inline(m[2], []) + '</h' + m[1].length + '>'); }
    else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) { flushP(); flushQ(); if (!list || list.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushP(); flushQ(); if (!list || list.t !== 'ol') { flushL(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); }
    else if ((m = line.match(/^&gt;\s?(.*)$/))) { flushP(); flushL(); quote.push(m[1]); }
    else if (/^(-{3,}|\*{3,})$/.test(line.trim())) { flushAll(); out.push('<hr>'); }
    else { flushL(); flushQ(); para.push(line); }
  }
  flushAll();
  return out.join('');
  // ponytail: no tables, nested lists or images; add if models start needing them.
}

// ---------- thread / scrolling ----------
const scroller = $('scroller');
const thread = $('thread');
const typing = el('div', 'typing');
typing.innerHTML = '<i></i><i></i><i></i>';

scroller.addEventListener('scroll', () => {
  S.stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
});
function scrollDown(force) {
  if (force) S.stick = true;
  if (S.stick) scroller.scrollTop = scroller.scrollHeight;
}
function setEmpty(empty) { $('chatView').classList.toggle('empty', empty); }
function addTop(node) {
  if (typing.parentNode === thread) thread.insertBefore(node, typing); else thread.appendChild(node);
  setEmpty(false);
  scrollDown();
}
function showTyping(on) {
  if (on) { thread.appendChild(typing); scrollDown(); } else typing.remove();
}
function resetThread() {
  thread.textContent = '';
  S.ctx = newCtx(thread, true);
  S.agents.clear();
  S.tools.clear();
  S.lastTool = null;
  S.stick = true;
}

// ---------- empty state ----------
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
const SUGGEST = {
  chat: ['Take a screenshot and describe my screen', 'Open Discord', 'Search the web for…', "What's using the most memory on my PC?"],
  code: ['Explain how this project is structured', 'Find and fix bugs in…', 'Write tests for…', 'Refactor … to be simpler'],
};
function renderHero() {
  $('heroTitle').textContent = greeting();
  const box = $('suggest');
  box.textContent = '';
  for (const t of SUGGEST[S.mode] || []) {
    const b = el('button', 'sugg', t);
    b.onclick = () => { input.value = t; autosize(); syncSend(); input.focus(); input.setSelectionRange(t.length, t.length); };
    box.append(b);
  }
}

// ---------- contexts (where streamed text goes) ----------
function newCtx(container, top) { return { container, top, textEl: null, buf: '', raf: 0, think: null }; }
function ctxAdd(ctx, node) { if (ctx.top) addTop(node); else { ctx.container.appendChild(node); scrollDown(); } }
function asstNode() {
  const d = el('div', 'msg asst');
  const a = el('div', 'actions');
  a.append(el('button', 'act act-copy', 'Copy'));
  d._p = el('div', 'prose'); d._raw = '';
  d.append(d._p, a);
  return d;
}
function setProse(d, text) { d._raw = text; d._p.innerHTML = md(text); }
function ctxDelta(ctx, text) {
  endThink(ctx);
  if (!ctx.textEl) {
    ctx.textEl = asstNode();
    ctx.textEl.classList.add('streaming');
    ctx.buf = '';
    ctxAdd(ctx, ctx.textEl);
  }
  ctx.buf += text;
  if (!ctx.raf) {
    ctx.raf = requestAnimationFrame(() => {
      ctx.raf = 0;
      if (ctx.textEl) { setProse(ctx.textEl, ctx.buf); scrollDown(); }
    });
  }
}
function ctxEnd(ctx) { // finish the current text/thinking block (e.g. before a tool card)
  endThink(ctx);
  if (ctx.raf) { cancelAnimationFrame(ctx.raf); ctx.raf = 0; if (ctx.textEl) setProse(ctx.textEl, ctx.buf); }
  if (ctx.textEl) ctx.textEl.classList.remove('streaming');
  ctx.textEl = null; ctx.buf = '';
}

// ---------- thinking ----------
function ctxThink(ctx, text) {
  if (ctx.textEl) ctxEnd(ctx);
  if (!ctx.think) {
    const d = el('div', 'think live open');
    const h = el('button', 'think-h');
    const l = el('span', 'think-l', 'Thinking…');
    h.append(l, el('span', 'chev', '▸'));
    h.onclick = () => d.classList.toggle('open');
    const b = el('div', 'think-b');
    d.append(h, b);
    ctx.think = { d, b, l, buf: '' };
    ctxAdd(ctx, d);
  }
  ctx.think.buf += text;
  ctx.think.b.textContent = ctx.think.buf;
  ctx.think.b.scrollTop = ctx.think.b.scrollHeight;
  scrollDown();
}
function endThink(ctx) {
  const t = ctx.think;
  if (!t) return;
  ctx.think = null;
  t.d.classList.remove('live', 'open');
  t.l.textContent = 'Thought';
}

// ---------- messages ----------
function thumb(src) {
  const i = el('img', 'thumb');
  i.src = src; i.alt = 'image'; i.tabIndex = 0;
  return i;
}
function userNode(text, images) {
  const w = el('div', 'msg user');
  if (images && images.length) {
    const g = el('div', 'imgs');
    for (const s of images) g.append(thumb(s));
    w.append(g);
  }
  if (text) w.append(el('div', 'bubble', text));
  const a = el('div', 'actions');
  a.append(el('button', 'act act-copy', 'Copy'), el('button', 'act act-edit', 'Edit'));
  w.append(a);
  w._raw = text || '';
  return w;
}
function addUser(text, images) {
  addTop(userNode(text, images));
  scrollDown(true);
}

// ---------- lightbox ----------
const lb = $('lightbox');
function closeLightbox() { lb.hidden = true; lb.firstElementChild.removeAttribute('src'); }
lb.onclick = closeLightbox;
document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('img.thumb');
  if (t) { lb.firstElementChild.src = t.src; lb.hidden = false; }
});

// ---------- tool cards ----------
function parseArgs(a) {
  if (a && typeof a === 'object') return a;
  try { const v = JSON.parse(a); return v && typeof v === 'object' ? v : { value: String(a) }; } catch { return a ? { value: String(a) } : {}; }
}
const VERBS = {
  run_command: 'Running command', read_file: 'Reading file', list_dir: 'Listing folder', write_file: 'Writing file',
  web_search: 'Searching web', fetch_url: 'Fetching page', spawn_agent: 'Running sub-agent', load_skill: 'Loading skill',
  antigravity_agent: 'Antigravity agent', open_app: 'Opening app', screenshot: 'Taking screenshot', take_screenshot: 'Taking screenshot',
  click: 'Clicking', double_click: 'Double-clicking', right_click: 'Right-clicking', mouse_click: 'Clicking', move_mouse: 'Moving mouse',
  type_text: 'Typing', type: 'Typing', press_key: 'Pressing keys', key: 'Pressing keys', hotkey: 'Pressing keys',
  scroll: 'Scrolling', wait: 'Waiting', plan: 'Planning', step: 'Updating plan', focus_window: 'Focusing window', list_windows: 'Listing windows',
};
function verbOf(name) { return VERBS[name] || String(name).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()); }
function argSummary(name, args) {
  if (args.x != null && args.y != null) return args.x + ', ' + args.y;
  const v = args.command ?? args.app ?? args.name ?? args.path ?? args.query ?? args.url ?? args.text ?? args.keys ?? args.key ?? args.task ?? Object.values(args)[0];
  return v == null ? '' : trunc(String(typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' '), 90);
}
const isErrText = (s) => /^\s*(error|failed|exception)\b/i.test(s) || /exit code:?\s*[1-9]/i.test(s) || /^User denied/i.test(s);

function toolCard(ctx, id, name, rawArgs) {
  ctxEnd(ctx);
  const args = parseArgs(rawArgs);
  const d = el('div', 'tool running' + (name === 'plan' || name === 'step' ? ' quiet' : '')); // plan/step show up as the checklist card instead
  const h = el('button', 'tool-h');
  h.append(el('span', 'sdot'), el('span', 'gear', '⚙'), el('span', 'verb', verbOf(name)));
  const sm = argSummary(name, args);
  if (sm) h.append(el('span', 'sep', '·'), el('span', 'arg', sm));
  h.append(el('span', 'chev', '▸'));
  h.onclick = () => d.classList.toggle('open');
  const extra = el('div', 'tool-extra');          // always visible: approval controls, screenshot
  const body = el('div', 'tool-body');            // collapsible: full args + result
  body.append(el('h5', null, 'Arguments'), el('pre', null, JSON.stringify(args, null, 2)));
  const res = el('div');
  body.append(res);
  d.append(h, extra, body);
  ctxAdd(ctx, d);
  const t = { el: d, res, extra, img: null };
  if (id != null) S.tools.set(id, t);
  S.lastTool = t;
  return d;
}
function setToolImage(t, src) {
  if (t.img || !src) return;
  t.img = thumb(src);
  t.extra.append(t.img);
}
function toolResult(id, result, image) {
  const t = S.tools.get(id);
  if (!t) return;
  t.el.classList.remove('running', 'wait');
  const txt = typeof result === 'string' ? result : result == null ? '' : JSON.stringify(result, null, 2);
  t.el.classList.add(isErrText(txt) ? 'err' : 'ok');
  t.res.textContent = '';
  if (txt) t.res.append(el('h5', null, 'Result'), el('pre', null, txt));
  if (image) setToolImage(t, image);
  scrollDown();
}
// Consecutive finished tool cards fold into "Used N tools".
function groupTools(container) {
  let run = [];
  const flush = () => {
    if (run.filter((n) => !n.classList.contains('quiet')).length > 1 && !run.some((n) => n.classList.contains('running') || n.classList.contains('wait'))) {
      const g = el('div', 'toolgroup');
      const h = el('button', 'group-h');
      h.append(el('span', 'gear', '⚙'), el('span', null, 'Used ' + run.filter((n) => !n.classList.contains('quiet')).length + ' tools'), el('span', 'chev', '▸'));
      h.onclick = () => g.classList.toggle('open');
      const b = el('div', 'group-body');
      run[0].before(g);
      g.append(h, b);
      for (const n of run) b.append(n);
      if (run.some((n) => n.classList.contains('err'))) g.classList.add('has-err');
    }
    run = [];
  };
  for (const n of [...container.children]) { if (n.classList && n.classList.contains('tool')) run.push(n); else flush(); }
  flush();
}

// ---------- plan checklist (one card per turn, updated in place) ----------
function planCard(ctx, steps) {
  let card = ctx.planEl;
  if (!card || !card.isConnected) {
    ctxEnd(ctx);
    card = el('div', 'plancard');
    ctx.planEl = card;
    ctxAdd(ctx, card);
  }
  card.textContent = '';
  card.append(el('div', 'plan-h', 'Plan'));
  for (const s of steps || []) {
    const row = el('div', 'plan-row ' + s.status);
    row.append(el('span', 'plan-i', s.status === 'done' ? '✓' : s.status === 'blocked' ? '⚠' : '○'), el('span', null, s.text));
    card.append(row);
  }
  scrollDown();
}

// ---------- sub-agent grouping ----------
function agentCtx(label) {
  let a = S.agents.get(label);
  if (!a) {
    const card = el('details', 'agent');
    card.open = true;
    const sum = el('summary');
    sum.append(el('span', null, '🤖'), el('span', null, 'Agent: '), el('b', null, label));
    const body = el('div', 'ab');
    card.append(sum, body);
    ctxAdd(S.ctx, card);
    a = { card, body, ctx: newCtx(body, false) };
    S.agents.set(label, a);
  }
  return a.ctx;
}

// ---------- approvals ----------
function approvalCard(ctx, ev) {
  const args = parseArgs(ev.args);
  const t = ev.toolCallId != null ? S.tools.get(ev.toolCallId) : null;
  const box = el('div', 'approval' + (t ? ' inline' : ''));
  box.append(el('div', 'ap-title', t ? 'Bob needs your permission' : 'Bob wants to run ' + ev.name));
  const preview = args.command ?? (args.path ? args.path + '\n\n' + (args.content ?? '') : JSON.stringify(args, null, 2));
  const pre = el('pre', null, trunc(String(preview), 4000));
  box.append(pre);
  const row = el('div', 'row gap');
  const mk = (label, cls, ok, scope) => {
    const b = el('button', 'btn sm ' + cls, label);
    b.onclick = () => {
      bob.approve(ev.approvalId, ok, scope);
      row.replaceWith(el('span', 'res', ok ? (scope === 'chat' ? '✓ Allowed for this chat' : '✓ Allowed') : '✕ Denied'));
      pre.remove();
      if (t) { t.el.classList.remove('wait'); t.el.classList.add('running'); }
    };
    return b;
  };
  row.append(mk('Allow', 'primary', true, 'once'), mk('Allow for this chat', '', true, 'chat'), mk('Deny', '', false, 'once'));
  box.append(row);
  if (t) { t.el.classList.remove('running'); t.el.classList.add('wait'); t.extra.append(box); scrollDown(); }
  else { ctxEnd(ctx); ctxAdd(ctx, box); }
}

// ---------- compaction divider ----------
function compactNode() {
  const n = el('div', 'muted small center', 'Earlier messages summarized');
  n.style.cssText = 'padding:6px 0;border-top:1px dashed var(--border-2);margin:8px 0';
  return n;
}

// ---------- errors ----------
function errNotice(message) {
  const n = el('div', 'notice');
  n.append(el('span', null, '⚠'), el('div', 'nt', message || 'Error'));
  if (S.lastSend) {
    const r = el('button', 'btn sm', 'Retry');
    r.onclick = () => { if (isRunning()) return; n.remove(); sendPayload(S.lastSend, false); };
    n.append(r);
  }
  return n;
}

function finishTurn() {
  ctxEnd(S.ctx);
  S.ctx.planEl = null;
  for (const a of S.agents.values()) { ctxEnd(a.ctx); groupTools(a.body); }
  for (const t of S.tools.values()) t.el.classList.remove('running', 'wait'); // unanswered call: don't spin forever
  groupTools(thread);
}

// ---------- events from main ----------
function onEvent(ev) {
  const id = ev.conversationId;
  if (S.convId == null && S.pendingNew && id) { S.convId = id; S.pendingNew = false; }
  if (ev.type === 'done' || ev.type === 'error') S.running.delete(id);
  else if (id) S.running.add(id);
  if (ev.type === 'title' || ev.type === 'done') refreshList();
  if (id !== S.convId) { updateComposer(); return; }

  const ctx = ev.agent ? agentCtx(ev.agent) : S.ctx;
  switch (ev.type) {
    case 'delta': ctxDelta(ctx, ev.text || ''); break;
    case 'thinking': ctxThink(ctx, ev.text || ''); break;
    case 'tool_call': toolCard(ctx, ev.id, ev.name, ev.args); break;
    case 'tool_result': toolResult(ev.id, ev.result, ev.image); break;
    case 'plan': planCard(ctx, ev.steps); break;
    case 'approval': approvalCard(ctx, ev); break;
    case 'compacted': ctxAdd(S.ctx, compactNode()); break;
    case 'error': finishTurn(); ctxAdd(S.ctx, errNotice(ev.message)); break;
    case 'done': finishTurn(); break;
    default: break;
  }
  updateComposer();
}

// ---------- loading a stored conversation ----------
function contentParts(c) {
  if (typeof c === 'string') return { text: c, images: [] };
  const text = [], images = [];
  if (Array.isArray(c)) {
    for (const p of c) {
      if (typeof p === 'string') { text.push(p); continue; }
      if (!p) continue;
      if (p.text) text.push(p.text);
      const u = p.image_url && (p.image_url.url || p.image_url);
      if (typeof u === 'string') images.push(u); else if (typeof p.image === 'string') images.push(p.image);
    }
  }
  return { text: text.join(''), images };
}
function renderMessages(msgs) {
  resetThread();
  let last = null; // most recent tool card, to receive "[screenshot]" images
  let afterSummary = false;
  for (const m of msgs) {
    if (afterSummary && m.role === 'assistant' && contentParts(m.content).text === 'OK.') { afterSummary = false; continue; }
    afterSummary = false;
    if (m.role === 'user') {
      const { text, images } = contentParts(m.content);
      if (text.startsWith('[Summary of earlier conversation]')) { addTop(compactNode()); afterSummary = true; continue; }
      if (text.trim() === '[screenshot]') { if (last && images[0]) setToolImage(last, images[0]); continue; }
      if (text || images.length) addTop(userNode(text, images));
    } else if (m.role === 'assistant') {
      const t = contentParts(m.content).text;
      if (t) { const d = asstNode(); setProse(d, t); addTop(d); }
      for (const tc of m.tool_calls || []) {
        const f = tc.function || {};
        toolCard(S.ctx, tc.id, f.name || 'tool', f.arguments);
        last = S.lastTool;
      }
    } else if (m.role === 'tool') {
      const p = contentParts(m.content);
      toolResult(m.tool_call_id, p.text, m.image || p.images[0]);
      last = S.tools.get(m.tool_call_id) || last;
    }
  }
  for (const t of S.tools.values()) t.el.classList.remove('running', 'wait');
  groupTools(thread);
  setEmpty(!thread.children.length);
  scrollDown(true);
}

async function openConversation(id) {
  const c = await bob.loadConversation(id);
  if (!c) return;
  S.convId = c.id; S.pendingNew = false; S.sending = false;
  if (c.workdir) setWorkdir(c.workdir);
  renderMessages(c.messages || []);
  if (S.running.has(c.id)) showTyping(true);
  highlightList();
  updateComposer();
}

function newChat() {
  S.convId = null; S.pendingNew = false; S.sending = false;
  resetThread();
  setEmpty(true);
  renderHero();
  highlightList();
  updateComposer();
  $('input').focus();
}

// ---------- sidebar list ----------
let convs = [];
const BUCKETS = ['Today', 'Yesterday', 'Previous 7 days', 'Older'];
function bucketOf(u) {
  const t = new Date(u).getTime();
  if (isNaN(t)) return 'Older';
  const n = new Date();
  const sod = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  return t >= sod ? 'Today' : t >= sod - 864e5 ? 'Yesterday' : t >= sod - 7 * 864e5 ? 'Previous 7 days' : 'Older';
}
async function refreshList() {
  try { convs = await bob.listConversations(S.mode); } catch { convs = []; }
  const box = $('convList');
  box.textContent = '';
  if (!convs.length) box.append(el('div', 'empty-list', 'No conversations yet'));
  const groups = new Map(BUCKETS.map((b) => [b, []]));
  for (const c of convs) groups.get(bucketOf(c.updated)).push(c);
  for (const [name, items] of groups) {
    if (!items.length) continue;
    box.append(el('div', 'grp', name));
    for (const c of items) {
      const row = el('div', 'conv' + (c.id === S.convId ? ' on' : ''));
      row.dataset.id = c.id;
      row.title = c.title || '';
      row.tabIndex = 0;
      row.append(el('span', null, c.title || 'Untitled'));
      const x = el('button', 'x', '✕');
      x.title = 'Delete'; x.setAttribute('aria-label', 'Delete conversation');
      x.onclick = async (e) => {
        e.stopPropagation();
        await bob.deleteConversation(c.id); // ponytail: no confirm dialog
        if (c.id === S.convId) newChat();
        refreshList();
      };
      row.append(x);
      row.onclick = () => openConversation(c.id);
      row.onkeydown = (e) => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openConversation(c.id); } };
      box.append(row);
    }
  }
}
function highlightList() {
  for (const r of $('convList').children) if (r.dataset.id) r.classList.toggle('on', r.dataset.id === S.convId);
}

// ---------- composer ----------
const input = $('input');
function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; }
function syncSend() {
  const b = $('sendBtn');
  b.disabled = !isRunning() && !input.value.trim() && !S.images.length;
}
input.addEventListener('input', () => { autosize(); syncSend(); });
// ---- slash-skill popup
const pop = $('slashPop');
let popItems = [], popSel = 0;
function popClose() { pop.hidden = true; popItems = []; }
function popRender() {
  pop.textContent = '';
  popItems.forEach((k, i) => {
    const r = el('div', 'it' + (i === popSel ? ' on' : ''));
    r.append(el('b', null, '/' + k.name), el('span', 'muted small', ' ' + (k.description || '')));
    r.onmousedown = (e) => { e.preventDefault(); popPick(i); };
    pop.append(r);
  });
  pop.hidden = !popItems.length;
}
function popPick(i) { input.value = '/' + popItems[i].name + ' '; popClose(); input.focus(); autosize(); syncSend(); }
async function popUpdate() {
  const m = input.value.match(/^\/([\w.-]*)$/);
  if (!m) return popClose();
  let all = []; try { all = await bob.listSkills(); } catch {}
  if (!input.value.match(/^\/([\w.-]*)$/)) return;
  popItems = all.filter((k) => k.name.toLowerCase().startsWith(m[1].toLowerCase())).slice(0, 8);
  popSel = 0; popRender();
}
input.addEventListener('input', popUpdate);
input.addEventListener('keydown', (e) => {
  if (pop.hidden || !popItems.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); popSel = (popSel + (e.key === 'ArrowDown' ? 1 : popItems.length - 1)) % popItems.length; popRender(); }
  else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); popPick(popSel); }
  else if (e.key === 'Escape') { popClose(); }
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!isRunning()) doSend(); }
});
$('sendBtn').onclick = () => (isRunning() ? doStop() : doSend());

// ---- image attachments (button, paste, drag-drop)
const strip = $('attachStrip');
function renderStrip() {
  strip.textContent = '';
  strip.hidden = !S.images.length;
  S.images.forEach((src, i) => {
    const w = el('div', 'att');
    const x = el('button', 'att-x', '✕');
    x.title = 'Remove'; x.setAttribute('aria-label', 'Remove image');
    x.onclick = () => { S.images.splice(i, 1); renderStrip(); };
    w.append(thumb(src), x);
    strip.append(w);
  });
  syncSend();
}
function addFiles(files) {
  for (const f of files) {
    if (!/^image\//.test(f.type) || S.images.length >= 6) continue; // ponytail: no downscaling; huge screenshots go as-is
    const r = new FileReader();
    r.onload = () => { S.images.push(r.result); renderStrip(); };
    r.readAsDataURL(f);
  }
}
$('attachBtn').onclick = () => $('fileIn').click();
$('fileIn').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
input.addEventListener('paste', (e) => {
  const fs = [...((e.clipboardData && e.clipboardData.files) || [])].filter((f) => f.type.startsWith('image/'));
  if (fs.length) { e.preventDefault(); addFiles(fs); }
});
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; $('composer').classList.add('drag'); } });
document.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('composer').classList.remove('drag'); } });
document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('composer').classList.remove('drag');
  addFiles(e.dataTransfer.files);
});

function updateComposer() {
  const run = isRunning();
  const b = $('sendBtn');
  b.classList.toggle('stop', run);
  b.textContent = run ? '■' : '↑';
  b.title = run ? 'Stop' : 'Send';
  syncSend();
  showTyping(run);
}
function setWorkdir(p) {
  S.workdir = p || '';
  store.set('workdir', S.workdir);
  const chip = $('folderChip');
  chip.textContent = '📁 ' + (S.workdir || 'Choose a working folder…');
  chip.classList.toggle('need', !S.workdir);
  chip.title = S.workdir || 'Pick the folder Bob will work in';
}
async function pickFolder() {
  const p = await bob.pickFolder();
  if (p) setWorkdir(p);
  return p;
}
$('folderChip').onclick = pickFolder;

async function doSend() {
  const text = input.value.trim();
  const images = S.images.slice();
  if ((!text && !images.length) || isRunning()) return;
  if (S.mode === 'code' && !S.workdir) { if (!(await pickFolder())) return; }
  input.value = ''; autosize();
  S.images = []; renderStrip();
  sendPayload({ text: text || 'Describe this image.', images, mode: S.mode, workdir: S.mode === 'code' ? S.workdir : '' }, true);
}
async function sendPayload(p, bubble) {
  S.lastSend = p;
  if (bubble) addUser(p.text, p.images);
  S.ctx.textEl = null;
  S.pendingNew = S.convId == null;
  S.sending = true;
  updateComposer();
  try {
    // ponytail: Retry re-sends the text, so a failed turn may appear twice in the saved history
    const r = await bob.send({ conversationId: S.convId, mode: p.mode, text: p.text, workdir: p.workdir, ...(p.images.length ? { images: p.images } : {}) });
    S.convId = r.conversationId; S.pendingNew = false;
    S.running.add(S.convId);
  } catch (e) {
    ctxAdd(S.ctx, errNotice(String((e && e.message) || e)));
  }
  S.sending = false;
  updateComposer();
  refreshList();
}
function doStop() {
  if (S.convId) bob.stop(S.convId);
  // ponytail: no optimistic state change; the main process emits done/error.
}

// ---------- mode switching ----------
function setMode(m) {
  S.mode = m; store.set('mode', m);
  for (const b of $('modeSeg').children) b.classList.toggle('on', b.dataset.mode === m);
  $('folderChip').hidden = m !== 'code';
  $('heroSub').textContent = m === 'code' ? 'What are we building today?' : 'How can I help you today?';
  input.placeholder = m === 'code' ? 'Describe a task for Bob…' : 'Message Bob…';
  newChat(); refreshList();
}
$('modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && b.dataset.mode !== S.mode) setMode(b.dataset.mode);
});
$('newChat').onclick = newChat;

// sidebar collapse
function setSide(open) {
  $('app').classList.toggle('collapsed', !open);
  $('openSide').hidden = open;
  store.set('side', open ? '1' : '0');
}
const toggleSide = () => setSide($('app').classList.contains('collapsed'));
$('sideToggle').onclick = toggleSide;
$('openSide').onclick = toggleSide;

// message actions + code copy (delegated)
function flash(b, txt) { const o = b.textContent; b.textContent = txt; setTimeout(() => { b.textContent = o; }, 1200); }
thread.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.classList.contains('copy')) {
    const code = b.closest('.codeblock').querySelector('code').textContent;
    navigator.clipboard.writeText(code).then(() => flash(b, 'Copied')).catch(() => {});
  } else if (b.classList.contains('act')) {
    const m = b.closest('.msg');
    if (!m) return;
    if (b.classList.contains('act-copy')) navigator.clipboard.writeText(m._raw || '').then(() => flash(b, 'Copied')).catch(() => {});
    else if (b.classList.contains('act-edit')) { input.value = m._raw || ''; autosize(); syncSend(); input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
});


// ---------- model status pill ----------
const STATE_DOT = { ready: 'ok', loading: 'busy', error: 'err', 'no-binary': 'warn', 'no-model': 'warn', off: '' };
function renderPill() {
  const s = S.settings;
  const dot = $('statusDot');
  const prov = s ? s.provider : 'local';
  let cls, text;
  if (prov === 'local') {
    const st = S.model.state;
    cls = STATE_DOT[st] ?? '';
    text = 'Local · ' + ((s && s.models && s.models.local) || S.model.model || st);
    if (st !== 'ready') text = 'Local · ' + st;
  } else {
    cls = 'ok';
    text = (prov === 'antigravity' ? 'Antigravity' : prov) + ' · ' + ((s && s.models && s.models[prov]) || '?');
  }
  const mname = prov === 'local' ? ((s && s.models && s.models.local) || S.model.model || 'Local') : ((s && s.models && s.models[prov]) || prov);
  $('modelChip').textContent = String(mname).split(/[\/]/).pop().replace(/.gguf$/i, '');
  dot.className = 'dot ' + cls;
  $('statusText').textContent = text;
  $('statusPill').title = text;
}


// ---------- modal ----------
const back = $('modalBack');
function closeModal() { back.hidden = true; S.modalOpen = false; S.modalRefresh = null; $('modal').textContent = ''; }
function openModal(title, build) {
  const m = $('modal');
  m.textContent = '';
  const h = el('h2', null, title);
  const x = el('button', 'icon-btn', '✕'); x.onclick = closeModal;
  h.append(x);
  m.append(h);
  build(m);
  back.hidden = false; S.modalOpen = true;
}
back.addEventListener('mousedown', (e) => { if (e.target === back) closeModal(); });

// ---------- settings ----------
const PROVIDERS = [['local', 'Local'], ['openrouter', 'OpenRouter'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['custom', 'Custom'], ['antigravity', 'Antigravity']];

function modelSizeGB(st) {
  // ponytail: modelStatus() size field isn't in the spec; probe a few likely names.
  if (!st) return null;
  if (typeof st.sizeMB === 'number') return st.sizeMB / 1024;
  const b = st.sizeBytes ?? st.size;
  return typeof b === 'number' && b > 0 ? b / 1073741824 : null;
}

async function openSettings() {
  const [s, st, sys, agy, skills] = await Promise.all([
    bob.getSettings(),
    bob.modelStatus().catch(() => S.model),
    bob.systemInfo().catch(() => ({})),
    bob.agyModels().catch(() => []),
    bob.listSkills().catch(() => []),
  ]);
  S.settings = s; S.model = st || S.model;
  const removeKeys = {};
  openModal('Settings', (m) => {
    const sec = (t) => m.append(el('h3', null, t));
    const html = (h) => { const d = document.createElement('div'); d.innerHTML = h; m.append(d); return d; };

    // Provider
    sec('Provider');
    const provBox = el('div'); m.append(provBox);
    for (const [p, label] of PROVIDERS) {
      const row = el('div', 'prov' + (s.provider === p ? ' on' : ''));
      const head = el('label', 'head');
      const r = el('input'); r.type = 'radio'; r.name = 'prov'; r.value = p; r.checked = s.provider === p;
      r.onchange = () => { for (const c of provBox.children) c.classList.toggle('on', c === row); };
      head.append(r, document.createTextNode(label));
      row.append(head);
      const f = el('div', 'fields');
      let mi;
      if (p === 'antigravity' && agy.length) {
        mi = el('select'); mi.dataset.model = p;
        const cur = (s.models && s.models[p]) || '';
        for (const o of agy.some((x) => x.id === cur) || !cur ? agy : [{ id: cur, name: cur }, ...agy]) {
          const op = el('option', null, o.id + (o.name && o.name !== o.id ? ' - ' + o.name : '')); op.value = o.id; mi.append(op);
        }
        mi.value = cur || agy[0].id;
      } else { // ponytail: no agy models cached -> plain text input fallback
      mi = el('input'); mi.type = 'text'; mi.dataset.model = p; mi.placeholder = p === 'local' ? 'model name (optional)' : 'model id'; mi.value = (s.models && s.models[p]) || '';
      }
      f.append(mi);
      if (p !== 'local' && p !== 'antigravity') {
        const ki = el('input'); ki.type = 'password'; ki.dataset.key = p; ki.autocomplete = 'off';
        const saved = !!(s.keys && s.keys[p]);
        ki.placeholder = saved ? '•••• saved' : 'API key';
        f.append(ki);
        if (saved) {
          const rm = el('button', 'btn sm danger', 'Remove');
          rm.onclick = () => { removeKeys[p] = true; ki.value = ''; ki.placeholder = 'will be removed on save'; rm.remove(); };
          f.append(rm);
        }
      }
      if (p === 'custom') {
        const bu = el('input'); bu.type = 'url'; bu.id = 'setBase'; bu.placeholder = 'Base URL, e.g. https://host/v1'; bu.value = s.customBaseUrl || '';
        bu.style.flexBasis = '100%';
        f.append(bu);
      }
      row.append(f);
      provBox.append(row);
    }

    // Skills
    sec('Skills');
    const skInfo = el('div', 'muted small');
    const coreBoxes = [];
    if (!skills.length) skInfo.textContent = 'No skills found. Put <name>/SKILL.md folders in bob/skills or ~/.claude/skills.';
    else {
      skInfo.append(el('div', null, 'Tick "Always on" to bake a skill into every chat (Bob knows it without loading it). Keep it to a few: they use context.'));
      for (const k of skills) {
        const lab = el('label', 'sw'); const cb = el('input'); cb.type = 'checkbox';
        cb.checked = !!k.always || (s.coreSkills || []).includes(k.name);
        cb.disabled = !!k.always; // "always: true" in the SKILL.md itself
        cb.dataset.name = k.name; if (!k.always) coreBoxes.push(cb);
        lab.append(cb, document.createTextNode(` Always on · ${k.name}${k.description ? ' - ' + k.description : ''}`));
        skInfo.append(lab);
      }
    }
    const skDirs = el('textarea'); skDirs.rows = 3; skDirs.placeholder = 'Extra skill folders, one path per line'; skDirs.value = (s.skillDirs || []).join('\n');
    skDirs.style.cssText = 'width:100%;margin-top:8px;font:inherit;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:6px 8px';
    m.append(skInfo, skDirs);

    // Local model
    sec('Local model');
    const sw = el('label', 'sw'); const lc = el('input'); lc.type = 'checkbox'; lc.id = 'setLocal'; lc.checked = !!s.localEnabled;
    sw.append(lc, document.createTextNode('Run local model when Bob opens'));
    m.append(sw);
    const info = el('div', 'muted small'); info.id = 'setInfo'; m.append(info);

    const gpuLbl = el('div', null); gpuLbl.style.marginTop = '10px'; m.append(gpuLbl);
    const gpu = el('input'); gpu.type = 'range'; gpu.min = 0; gpu.max = 100; gpu.step = 5; gpu.value = s.gpuPercent ?? 100; m.append(gpu);
    const ctxLbl = el('div', null); ctxLbl.style.marginTop = '10px'; m.append(ctxLbl);
    const ctxS = el('input'); ctxS.type = 'range'; ctxS.min = 2; ctxS.max = 128; ctxS.step = 2; ctxS.value = s.ctxK ?? 16; m.append(ctxS);
    const swT = el('label', 'sw'); const lt = el('input'); lt.type = 'checkbox'; lt.checked = !!s.localThinking;
    swT.append(lt, document.createTextNode('Let the local model think before answering (slower, sometimes smarter)'));
    swT.style.marginTop = '10px'; m.append(swT);
    const th = el('div', 'fld'); th.append(el('label', null, 'CPU threads'));
    const thI = el('input'); thI.type = 'number'; thI.min = 1; thI.max = 256; thI.value = s.threads ?? sys.cpus ?? 4; thI.style.width = '90px';
    th.append(thI); m.append(th);
    const sysLine = el('div', 'muted small');
    const vramGB = sys.vramMB ? sys.vramMB / 1024 : null;
    sysLine.textContent = 'System: ' + (sys.gpu ? sys.gpu + (vramGB ? ' (' + vramGB.toFixed(0) + ' GB VRAM)' : '') : 'no NVIDIA GPU detected') +
      ' · RAM ' + (sys.ramMB ? (sys.ramMB / 1024).toFixed(0) + ' GB' : '?') + ' · ' + (sys.cpus || '?') + ' CPUs';
    m.append(sysLine);

    let curSt = st;
    const updGpu = () => {
      const pct = +gpu.value, gb = modelSizeGB(curSt);
      let t = 'GPU offload: ' + pct + '% of layers';
      if (gb != null) t += ' ≈ ' + (gb * pct / 100).toFixed(1) + ' GB' + (vramGB ? ' of your ' + vramGB.toFixed(0) + ' GB VRAM' : '');
      else if (vramGB) t += ' (of your ' + vramGB.toFixed(0) + ' GB VRAM; model size unknown)';
      gpuLbl.textContent = t;
    };
    const updCtx = () => { ctxLbl.textContent = 'Context window: ' + ctxS.value + 'K tokens (' + (ctxS.value * 1024).toLocaleString() + ')'; };
    const updInfo = () => {
      const x = curSt || {};
      info.textContent = 'Model: ' + (x.model || 'none detected') + ' · state: ' + (x.state || '?') + (x.layers ? ' · ' + x.layers + ' layers' : '') + (x.ngl != null ? ' · -ngl ' + x.ngl : '');
      logPre.textContent = x.log || '(empty)';
      updGpu();
    };
    gpu.oninput = updGpu; ctxS.oninput = updCtx;

    const apply = el('button', 'btn', 'Apply & restart model');
    apply.style.marginTop = '8px';
    m.append(apply);
    const lg = el('details', 'log'); lg.style.marginTop = '8px';
    lg.append(el('summary', null, 'Log'));
    const logPre = el('pre'); lg.append(logPre); m.append(lg);
    S.modalRefresh = (status) => { curSt = status; updInfo(); };
    updInfo(); updCtx();

    // Memory
    sec('Memory');
    const memTa = el('textarea'); memTa.rows = 6; memTa.placeholder = 'Nothing remembered yet. Bob adds lines here when you tell him lasting things; you can edit them.';
    memTa.style.cssText = 'width:100%;font:inherit;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:6px 8px';
    bob.getMemory().then((t) => { memTa.value = t || ''; }).catch(() => {});
    const memRow = el('div'); memRow.style.cssText = 'display:flex;gap:8px;margin-top:6px';
    const memSave = el('button', 'btn sm', 'Save memory'); memSave.onclick = async () => { await bob.setMemory(memTa.value); memSave.textContent = 'Saved'; setTimeout(() => { memSave.textContent = 'Save memory'; }, 1200); };
    const memClear = el('button', 'btn sm danger', 'Clear'); memClear.onclick = async () => { if (!confirm('Erase everything Bob remembers about you?')) return; memTa.value = ''; await bob.setMemory(''); };
    memRow.append(memSave, memClear); m.append(memTa, memRow);

    // Safety
    sec('Safety');
    const sw2 = el('label', 'sw'); const aa = el('input'); aa.type = 'checkbox'; aa.checked = !!s.autoApprove;
    sw2.append(aa, document.createTextNode('Auto-approve commands and file writes'));
    m.append(sw2, el('div', 'warn-txt', 'Warning: Bob will run shell commands and overwrite files without asking.'));

    // footer
    const foot = el('div', 'foot');
    const cancel = el('button', 'btn', 'Cancel'); cancel.onclick = closeModal;
    const save = el('button', 'btn primary', 'Save');
    foot.append(cancel, save); m.append(foot);

    const collect = () => {
      const models = {}; const keys = {};
      m.querySelectorAll('[data-model]').forEach((i) => { models[i.dataset.model] = i.value.trim(); });
      m.querySelectorAll('[data-key]').forEach((i) => {
        const p = i.dataset.key;
        if (removeKeys[p]) keys[p] = null; else if (i.value.trim()) keys[p] = i.value.trim();
      });
      const sel = m.querySelector('input[name=prov]:checked');
      return {
        provider: sel ? sel.value : s.provider, models, keys,
        customBaseUrl: $('setBase').value.trim(),
        localEnabled: lc.checked, localThinking: lt.checked, gpuPercent: +gpu.value, ctxK: +ctxS.value,
        threads: Math.max(1, parseInt(thI.value, 10) || 1),
        skillDirs: skDirs.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
        coreSkills: coreBoxes.filter((c) => c.checked).map((c) => c.dataset.name),
        autoApprove: aa.checked,
      };
    };
    const persist = async () => { S.settings = await bob.saveSettings(collect()); renderPill(); };
    save.onclick = async () => { await persist(); closeModal(); };
    apply.onclick = async () => {
      apply.disabled = true; apply.textContent = 'Restarting…';
      try { await persist(); await bob.restartModel(); } finally { apply.disabled = false; apply.textContent = 'Apply & restart model'; }
    };
  });
}
$('settingsBtn').onclick = openSettings;
$('modelChip').onclick = openSettings;

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !lb.hidden) { e.preventDefault(); closeLightbox(); }
  else if (e.key === 'Escape' && S.modalOpen) { e.preventDefault(); closeModal(); }
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B')) { e.preventDefault(); toggleSide(); }
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) {
    e.preventDefault();
    newChat();
  }
});

// ---------- init ----------
async function init() {
  setWorkdir(S.workdir);
  setSide(store.get('side', '1') !== '0');
  bob.onEvent(onEvent);
  bob.onModelStatus((st) => { S.model = st; renderPill(); if (S.modalRefresh) S.modalRefresh(st); });
  try { S.settings = await bob.getSettings(); } catch { /* ignore */ }
  try { S.model = await bob.modelStatus(); } catch { /* ignore */ }
  if (!S.settings) S.settings = { provider: 'local', models: {} };
  renderPill();
  resetThread();
  setMode(S.mode);
}
init();
