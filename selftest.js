// Self-test harness: runs scenarios through the real agent loop (handleSend) with no window.
// Run: npm run selftest -- [--provider local] [--only "name1,name2"]
const fs = require('fs');
const path = require('path');

const DENIED_TEXT = 'Denied in selftest';

async function run(h) {
  const ts = Date.now();
  const root = path.join(h.DATA, 'selftest');
  fs.mkdirSync(root, { recursive: true });
  h.setPaths(path.join(root, 'convs-' + ts), path.join(root, 'memory-' + ts + '.md')); // never touch the real memory.md
  const provider = h.arg('--provider');
  if (provider) h.S.provider = provider;
  h.S.autoApprove = true; // in-memory only; saveSettings is never called here
  const only = (h.arg('--only') || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  let scenarios = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'selftest.json'), 'utf8'));
  if (only.length) scenarios = scenarios.filter((s) => only.includes(s.name.toLowerCase()));
  if (!scenarios.length) { console.error('selftest: no scenarios matched'); return 1; }

  if (h.S.provider === 'local') {
    h.S.localEnabled = true;
    h.startModel();
    const t0 = Date.now();
    while (h.model.state !== 'ready') {
      if (['error', 'no-model', 'no-binary', 'off'].includes(h.model.state)) {
        console.error('selftest: local model not available (state: ' + h.model.state + ')\n' + String(h.model.log.slice(-8).join('\n')));
        return 1;
      }
      if (Date.now() - t0 > 180000) { console.error('selftest: local model not ready after 3 min (state: ' + h.model.state + ')'); return 1; }
      await h.sleep(1000);
    }
  }

  // event collection: every emitted 'event' goes to the scenario that owns the conversation
  let cur = null;
  h.setSink((ch, d) => {
    if (ch !== 'event' || !cur) return;
    if (cur.convId === null) cur.convId = d.conversationId; // first event of a new conversation fires before handleSend returns
    if (d.conversationId === cur.convId) cur.events.push(d);
  });
  const waitEnd = async (sc, from, ms) => {
    const t0 = Date.now();
    for (;;) {
      if (sc.events.slice(from).some((e) => e.type === 'done' || e.type === 'error') && !h.running.has(sc.convId)) return true;
      if (Date.now() - t0 > ms) { const ac = h.running.get(sc.convId); if (ac) ac.abort(); return false; }
      await h.sleep(250);
    }
  };

  const results = [];
  for (let i = 0; i < scenarios.length; i++) {
    const sc = scenarios[i], ex = sc.expect || {};
    const work = path.join(root, 'work-' + ts + '-' + (i + 1));
    fs.mkdirSync(work, { recursive: true });
    cur = { convId: null, events: [] };
    const turns = sc.turns || [sc.prompt];
    const started = Date.now();
    let lastTurnStart = 0, timedOut = false;
    for (let t = 0; t < turns.length; t++) {
      lastTurnStart = cur.events.length;
      // ponytail: events can arrive before handleSend resolves with the id, so adopt the id from the first event
      const r = await h.handleSend({ conversationId: cur.convId, mode: sc.mode || 'chat', text: turns[t], workdir: work });
      cur.convId = r.conversationId;
      if (!(await waitEnd(cur, lastTurnStart, 600000))) { timedOut = true; break; }
      if (cur.events.slice(lastTurnStart).some((e) => e.type === 'error')) break;
    }
    const secs = Math.round((Date.now() - started) / 100) / 10;
    const ev = cur.events;
    const top = ev.filter((e) => !e.agent);
    const calls = ev.filter((e) => e.type === 'tool_call');
    const topCalls = calls.filter((e) => !e.agent);
    const lastCalls = top.slice(lastTurnStart).filter((e) => e.type === 'tool_call');
    const per = {}; for (const c of topCalls) per[c.name] = (per[c.name] || 0) + 1;
    const seen = {}, repeated = [];
    for (const c of calls) { const k = (c.agent || '') + '|' + c.name + '|' + JSON.stringify(c.args); if (seen[k]) repeated.push(c.name); seen[k] = 1; }
    const guard = ev.filter((e) => e.type === 'tool_result' && /Already tried this exact call/.test(e.result || '')).length;
    const denied = ev.filter((e) => e.type === 'tool_result' && e.result === DENIED_TEXT).length;
    const nudges = ev.filter((e) => e.type === 'nudge').length;
    const planEv = top.filter((e) => e.type === 'plan');
    const planSteps = planEv.length ? planEv[planEv.length - 1].steps : [];
    const errors = ev.filter((e) => e.type === 'error').map((e) => e.message);
    const finalText = top.slice(lastTurnStart).filter((e) => e.type === 'delta').map((e) => e.text).join('').trim();

    const why = [];
    if (timedOut) why.push('timed out (10 min)');
    if (errors.length && !ex.allowError) why.push('error: ' + errors[0].slice(0, 120));
    if (ex.maxTools != null && topCalls.length > ex.maxTools) why.push(`tools ${topCalls.length} > ${ex.maxTools}`);
    if (ex.lastTurnMaxTools != null && lastCalls.length > ex.lastTurnMaxTools) why.push(`last turn used ${lastCalls.length} tools`);
    if (ex.minTools != null && topCalls.length < ex.minTools) why.push(`tools ${topCalls.length} < ${ex.minTools}`);
    if (ex.lastToolNot && topCalls.length && topCalls[topCalls.length - 1].name === ex.lastToolNot) why.push('ended right after ' + ex.lastToolNot);
    for (const n of ex.mustUseTools || []) if (!per[n] && !(n === 'plan' && planSteps.length)) why.push('did not use ' + n);
    if (ex.mustUseAny && !ex.mustUseAny.some((n) => per[n])) why.push('used none of ' + ex.mustUseAny.join('/'));
    for (const n of ex.mustNotUseTools || []) if (per[n]) why.push('used forbidden ' + n);
    for (const [n, v] of Object.entries(ex.maxPerTool || {})) if ((per[n] || 0) > v) why.push(`${n} x${per[n]} > ${v}`);
    for (const [n, v] of Object.entries(ex.minPerTool || {})) if ((per[n] || 0) < v) why.push(`${n} x${per[n] || 0} < ${v}`);
    if (ex.mustMatch && !new RegExp(ex.mustMatch, 'i').test(finalText)) why.push('answer missing /' + ex.mustMatch.slice(0, 40) + '/');
    if (ex.mustNotMatch && new RegExp(ex.mustNotMatch, 'i').test(finalText)) why.push('answer matched forbidden /' + ex.mustNotMatch + '/');
    if (ex.maxSeconds != null && secs > ex.maxSeconds) why.push(`${secs}s > ${ex.maxSeconds}s`);
    if (ex.maxChars != null && finalText.length > ex.maxChars) why.push(`${finalText.length} chars > ${ex.maxChars}`);
    if (!finalText && !ex.allowEmpty) why.push('empty answer');
    if (guard) why.push('loop guard fired x' + guard);
    for (const [f, sub] of Object.entries(ex.files || {})) {
      let c = null; try { c = fs.readFileSync(path.join(work, f), 'utf8'); } catch {}
      if (c === null) why.push('file missing: ' + f); else if (sub && !c.toLowerCase().includes(String(sub).toLowerCase())) why.push(`file ${f} lacks "${sub}"`);
    }

    const r = {
      name: sc.name, pass: !why.length, reason: why.join('; '), seconds: secs, toolCount: topCalls.length, subAgentToolCount: calls.length - topCalls.length,
      tools: calls.map((c) => ({ name: c.name, args: c.args, agent: c.agent || undefined })), repeatedIdenticalCalls: repeated, loopGuardTriggers: guard, deniedCalls: denied,
      nudges, planSteps,
      compacted: ev.filter((e) => e.type === 'compacted').length, errors, finalText,
    };
    results.push(r);
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${sc.name}  (${r.toolCount} tools, ${secs}s)${planSteps.length ? '  plan ' + planSteps.filter((x) => x.status === 'done').length + '/' + planSteps.length : ''}${nudges ? '  nudges ' + nudges : ''}${r.reason ? '  ' + r.reason : ''}`);
  }
  h.setSink(null);

  const rep = path.join(root, 'report-' + ts + '.json');
  fs.writeFileSync(rep, JSON.stringify({ ts, provider: h.S.provider, model: h.model.model, results }, null, 2));
  const pad = (s, n) => String(s).padEnd(n).slice(0, n);
  const lines = ['name'.padEnd(22) + ' | result | tools | secs  | plan  | nudge | reason',
    ...results.map((r) => `${pad(r.name, 22)} | ${r.pass ? 'PASS  ' : 'FAIL  '} | ${pad(r.toolCount, 5)} | ${pad(r.seconds, 5)} | ${pad(r.planSteps.length ? r.planSteps.filter((x) => x.status === 'done').length + '/' + r.planSteps.length : '-', 5)} | ${pad(r.nudges, 5)} | ${r.reason}`)];
  const fails = results.filter((r) => !r.pass).length;
  lines.push('', `${results.length - fails}/${results.length} passed. Report: ${rep}`);
  console.log('\n' + lines.join('\n'));
  fs.writeFileSync(rep.replace(/\.json$/, '.txt'), lines.join('\n'));
  return fails ? 1 : 0;
}

module.exports = { run };
