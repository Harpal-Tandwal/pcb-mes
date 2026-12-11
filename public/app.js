/* PCB Movement Control - single page UI (vanilla JS) */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const main = $('#main');
const esc = (v) => (v == null ? '' : String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const fmt = (d) => (d ? new Date(d).toLocaleString() : '');
const pill = (v, t) => `<span class="pill ${esc(v)}">${esc(t ?? v)}</span>`;
const REF = { BOARD_ID: 'Board ID', UNION_BARCODE: 'Union barcode', BOTH: 'Board ID + union', ALL: 'Board ID + union + PCB barcodes', PCB_BARCODE: 'PCB barcode' };
const refPill = (r) => `<span class="pill ref">${esc(REF[r] || r)}</span>`;
const trackLink = (q, t) => `<a class="link mono" href="#track/${encodeURIComponent(q)}">${esc(t ?? q)}</a>`;

async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', headers: {} };
  if (localStorage.mesToken) o.headers.Authorization = 'Bearer ' + localStorage.mesToken;
  if (opts.body !== undefined) { o.body = JSON.stringify(opts.body); o.headers['Content-Type'] = 'application/json'; }
  const res = await fetch('/api' + path, o);
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !opts.raw) throw new Error(data.error || data.message || res.statusText);
  return opts.raw ? { status: res.status, data } : data;
}
function toast(msg, type = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + type; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), type === 'err' ? 6000 : 3500);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };

function modal(html, onMount) {
  $('#modalBox').innerHTML = html;
  $('#modal').classList.remove('hide');
  onMount && onMount($('#modalBox'));
}
const closeModal = () => $('#modal').classList.add('hide');
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

/* ---------------- Router ---------------- */
const views = {};
async function route() {
  const [view, ...rest] = (location.hash.slice(1) || 'holds').split('/');
  const arg = decodeURIComponent(rest.join('/'));
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.view === view));
  clearInterval(window._timer);
  try { await (views[view] || views.holds)(arg); } catch (e) { main.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  refreshBadge();
}
$$('#nav a').forEach(a => a.addEventListener('click', () => { location.hash = a.dataset.view; }));
window.addEventListener('hashchange', route);
async function refreshBadge() {
  try {
    const s = await api('/stats');
    const n = s.holds.fail + s.holds.not_tested + s.holds.wrong_machine;
    $('#holdBadge').textContent = n; $('#holdBadge').classList.toggle('hide', !n);
  } catch { /* ignore */ }
}

/* ---------------- Hold dashboard ---------------- */
views.holds = async () => {
  main.innerHTML = `
    <h1>Hold dashboard</h1>
    <p class="sub">Products that failed or were not tested at a stage. They cannot move until they are retested at the pending stage, or a supervisor approves the movement.</p>
    <div class="stats" id="stats"></div>
    <div class="card filters">
      <div class="row">
        <div class="field grow"><label>Product (board ID / union / PCB barcode)</label><input id="hq" placeholder="Scan or type…"></div>
        <div class="field"><label>Model</label><select id="hm"><option value="">All models</option></select></div>
        <div class="field"><label>Machine (held stage or reporting)</label><select id="hmc"><option value="">All machines</option></select></div>
        <div class="field"><label>Hold type</label><select id="ht"><option value="">All hold types</option><option value="FAIL">Failed</option><option value="NOT_TESTED">Not tested / escape</option><option value="WRONG_MACHINE">Wrong machine</option></select></div>
      </div>
      <div class="row" style="margin-top:10px">
        <div class="field"><label>Blocked from</label><input id="hf1" type="datetime-local" step="60"></div>
        <div class="field"><label>Blocked to</label><input id="hf2" type="datetime-local" step="60"></div>
        <div class="presets">
          <button class="sm" data-p="1">Last 1 h</button><button class="sm" data-p="8">Last 8 h</button><button class="sm" data-p="today">Today</button>
          <button class="sm" data-p="24">Last 24 h</button><button class="sm" data-p="168">Last 7 days</button>
        </div>
        <span class="grow"></span>
        <button id="hclr">Clear filters</button>
      </div>
    </div>
    <div class="card">
      <div class="toolbar">
        <span class="small" id="hcount"></span>
        <span class="grow"></span>
        <span class="muted small" id="hsel">0 selected</span>
        <button class="ok" id="happ" disabled>Approve movement to next stage</button>
        <button id="hrel" disabled title="Clear the hold without passing the stage (unit must still be tested there)">Release hold</button>
        <button id="hrf">Refresh</button>
      </div>
      <div class="scroll" id="htable"></div>
    </div>`;
  let rows = [];
  const sel = new Set();
  const key = (r) => `${r.type}:${r.id}`;
  const [mModels, mMachines] = await Promise.all([api('/models'), api('/machines')]);
  $('#hm').insertAdjacentHTML('beforeend', mModels.map(m => `<option>${esc(m.name)}</option>`).join(''));
  $('#hmc').insertAdjacentHTML('beforeend', mMachines.map(m => `<option value="${esc(m.machine_code)}">${esc(m.machine_code)} - ${esc(m.name)}</option>`).join(''));
  // keep filters while navigating
  const F_IDS = ['hq', 'hm', 'hmc', 'ht', 'hf1', 'hf2'];
  const saved = JSON.parse(sessionStorage.holdFilters || '{}');
  F_IDS.forEach(i => { if (saved[i] != null) $('#' + i).value = saved[i]; });
  const saveF = () => { sessionStorage.holdFilters = JSON.stringify(Object.fromEntries(F_IDS.map(i => [i, $('#' + i).value]))); };
  const pad = (n) => String(n).padStart(2, '0');
  const toLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const load = async () => {
    const [s, h] = await Promise.all([api('/stats'), api('/holds')]);
    rows = h;
    [...sel].forEach(k => { if (!rows.some(r => key(r) === k)) sel.delete(k); });
    $('#stats').innerHTML = [
      ['bad', s.holds.fail, 'Blocked - failed'], ['warn', s.holds.not_tested, 'Blocked - not tested'],
      ['bad', s.holds.wrong_machine, 'Blocked - wrong machine'], ['', s.boards.wip, 'Boards in process'],
      ['ok', s.boards.completed, 'Boards completed'], ['', `${s.events_today.total} / ${s.events_today.rejected}`, 'Events today / rejected'],
    ].map(([c, v, k]) => `<div class="stat ${c}"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('');
    draw();
  };
  const draw = () => {
    saveF();
    const q = $('#hq').value.trim().toLowerCase(), t = $('#ht').value, mo = $('#hm').value, mc = $('#hmc').value;
    const from = $('#hf1').value ? new Date($('#hf1').value) : null;
    const to = $('#hf2').value ? new Date($('#hf2').value + ':59.999') : null;
    const list = rows.filter(r => (!t || r.hold_type === t)
      && (!mo || r.model === mo)
      && (!mc || r.hold_machine === mc || r.reported_by === mc)
      && (!from || (r.hold_since && new Date(r.hold_since) >= from))
      && (!to || (r.hold_since && new Date(r.hold_since) <= to))
      && (!q || [r.unit, r.board_id, r.union_barcode].some(x => x && x.toLowerCase().includes(q))));
    const active = F_IDS.filter(i => $('#' + i).value).length;
    $('#hcount').innerHTML = `Showing <b>${list.length}</b> of ${rows.length} blocked unit(s)${active ? ` · ${active} filter(s) active` : ''}`;
    if (!list.length) { $('#htable').innerHTML = `<div class="empty">No blocked products ${rows.length ? 'match the filter' : '- everything is flowing'}.</div>`; updSel(); return; }
    const groups = {};
    list.forEach(r => (groups[r.board_label] = groups[r.board_label] || []).push(r));
    $('#htable').innerHTML = `<table><thead><tr><th style="width:28px"><input type="checkbox" id="hall"></th><th>Unit</th><th>Hold</th><th>Reason</th>
      <th>Pending stage</th><th>Reported by</th><th>Progress</th><th>Blocked since</th></tr></thead><tbody>${
      Object.entries(groups).map(([bid, rs]) => `
        <tr class="group-h"><td><input type="checkbox" data-board="${esc(bid)}"></td>
          <td colspan="7">${rs[0].board_id ? `Board ${trackLink(rs[0].board_id)}` : `<span class="muted">${rs[0].union_barcode ? 'Union' : ''}</span> ${rs[0].union_barcode ? trackLink(rs[0].union_barcode) : esc(bid)}`}
          ${rs[0].board_id && rs[0].union_barcode ? `<span class="muted">· union</span> <span class="mono">${esc(rs[0].union_barcode)}</span>` : ''} ${rs[0].mapped ? '' : '<span class="pill NOT_TESTED">not mapped</span>'}
          <span class="muted">· ${esc(rs[0].model)} · ${rs.length} blocked</span></td></tr>
        ${rs.map(r => `<tr><td><input type="checkbox" data-k="${key(r)}" ${sel.has(key(r)) ? 'checked' : ''}></td>
          <td>${trackLink(r.unit)}<div class="muted small">${r.type === 'pcb' ? `PCB #${r.position ?? ''}` : 'whole board'}</div></td>
          <td>${pill(r.hold_type)}</td><td>${esc(r.hold_reason)}</td><td>${esc(r.pending_step || '-')}</td><td class="mono">${esc(r.reported_by || '-')}</td>
          <td>${r.last_passed_seq} / ${r.total_steps}</td><td class="small">${fmt(r.hold_since)}</td></tr>`).join('')}`).join('')}
      </tbody></table>`;
    $$('#htable input[data-k]').forEach(c => c.onchange = () => { c.checked ? sel.add(c.dataset.k) : sel.delete(c.dataset.k); updSel(); });
    $$('#htable input[data-board]').forEach(c => c.onchange = () => {
      groups[c.dataset.board].forEach(r => c.checked ? sel.add(key(r)) : sel.delete(key(r))); draw();
    });
    $('#hall').onchange = (e) => { list.forEach(r => e.target.checked ? sel.add(key(r)) : sel.delete(key(r))); draw(); };
    updSel();
  };
  const updSel = () => {
    $('#hsel').textContent = `${sel.size} selected`;
    $('#happ').disabled = $('#hrel').disabled = !sel.size;
  };
  const act = (action) => {
    const units = [...sel].map(k => { const [type, id] = k.split(':'); return { type, id: +id }; });
    const verb = action === 'APPROVE' ? 'Approve movement' : 'Release hold';
    modal(`<h2>${verb} - ${units.length} unit(s)</h2>
      <p class="muted small">${action === 'APPROVE'
        ? 'The pending stage will be recorded as <b>manually approved</b> and the units move to the next stage of the route.'
        : 'The hold is cleared but the stage is <b>not</b> passed: the units must still be tested at the pending stage.'}</p>
      <div class="field"><label>Approved by (user)</label><input id="mu" value="${esc((ME && (ME.full_name || ME.username)) || localStorage.mesUser || '')}"></div>
      <div class="field"><label>Remark / justification</label><textarea id="mr" placeholder="e.g. Verified manually by QA, false call"></textarea></div>
      <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="mgo">${verb}</button></div>`,
    (m) => { $('#mu', m).focus(); $('#mgo', m).onclick = guard(async () => {
      localStorage.mesUser = $('#mu', m).value;
      const r = await api('/holds/action', { method: 'POST', body: { action, units, user: $('#mu', m).value, remark: $('#mr', m).value } });
      closeModal(); sel.clear(); toast(`${r.units.length} unit(s) updated`, 'ok'); await load(); refreshBadge();
    }); });
  };
  $('#hq').oninput = draw;
  ['#ht', '#hm', '#hmc', '#hf1', '#hf2'].forEach(s => { $(s).onchange = draw; });
  $$('[data-p]').forEach(b => b.onclick = () => {
    const now = new Date();
    let start;
    if (b.dataset.p === 'today') { start = new Date(now); start.setHours(0, 0, 0, 0); }
    else start = new Date(now.getTime() - (+b.dataset.p) * 3600e3);
    $('#hf1').value = toLocal(start); $('#hf2').value = '';
    draw();
  });
  $('#hclr').onclick = () => { F_IDS.forEach(i => { $('#' + i).value = ''; }); draw(); };
  $('#hrf').onclick = guard(load);
  $('#happ').onclick = () => act('APPROVE');
  $('#hrel').onclick = () => act('RELEASE');
  await load();
  window._timer = setInterval(() => { if ($('#modal').classList.contains('hide')) load().catch(() => {}); }, 15000);
};

/* ---------------- Tracking ---------------- */
views.track = async (q) => {
  main.innerHTML = `
    <h1>Tracking</h1>
    <p class="sub">Search by <b>board ID</b>, <b>union barcode</b> or <b>PCB barcode</b>.</p>
    <div class="card"><form class="search-big" id="tf">
      <input id="tq" placeholder="Scan or type board ID / union barcode / PCB barcode" value="${esc(q)}" autofocus>
      <button class="primary">Track</button></form></div>
    <div id="tres"></div>`;
  $('#tf').onsubmit = (e) => { e.preventDefault(); const v = $('#tq').value.trim(); if (v) location.hash = 'track/' + encodeURIComponent(v); };
  if (!q) { $('#tq').focus(); return; }
  let d;
  try { d = await api('/track?q=' + encodeURIComponent(q)); }
  catch (e) { $('#tres').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  const b = d.board, hl = d.units.find(u => u.type === 'pcb' && u.id === d.highlight_pcb_id);
  const matchTxt = { board_id: 'Board ID', union_barcode: 'Union barcode', pcb_barcode: 'PCB barcode' }[d.matched_by];
  let mode = hl ? 'pcb' : 'union';
  $('#tres').innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h2 style="margin:0">Matched ${matchTxt}: <span class="mono">${esc(d.query)}</span></h2>${pill(b.status)}</div>
      ${hl ? `<div class="card" style="background:#fffbea;border-color:#f2d675;margin-bottom:12px">
        PCB <b class="mono">${esc(hl.label)}</b> belongs to ${b.board_id ? `board <b class="mono">${esc(b.board_id)}</b>` : '<b>a panel that is not mapped yet</b>'}
        ${b.union_barcode ? `(union barcode <b class="mono">${esc(b.union_barcode)}</b>)` : ''} - position #${esc(hl.position)} -
        this PCB: ${pill(hl.status)} <b>${esc(hl.current)}</b>${hl.hold_reason ? ` - <span style="color:var(--bad)">${esc(hl.hold_reason)}</span>` : ''}</div>` : ''}
      <div class="kv">
        <div><b>Board ID</b><span class="mono">${b.board_id ? trackLink(b.board_id) : '-'}</span></div>
        <div><b>Mapping</b><span>${b.mapped ? pill('COMPLETED', 'Mapped') : pill('NOT_TESTED', 'Not mapped yet')}</span></div>
        <div><b>Union barcode</b><span class="mono">${b.union_barcode ? trackLink(b.union_barcode) : '-'}</span></div>
        <div><b>Model</b><span>${esc(b.model)}</span></div>
        <div><b>Route</b><span>${esc(b.route_name || '-')} (${d.steps.length} steps)</span></div>
        <div><b>PCBs</b><span>${d.units[0]?.type === 'pcb' ? d.units.length : 'not mapped'}</span></div>
        <div><b>Panel progress (all PCBs)</b><span>${b.passed_count} / ${d.steps.length} stages passed</span></div>
        <div><b>Registered</b><span>${fmt(b.created_at)}</span></div>
        <div><b>Last update</b><span>${fmt(b.updated_at)}</span></div>
      </div>
      ${b.hold_reason ? `<p style="color:var(--bad);margin:12px 0 0"><b>Hold:</b> ${esc(b.hold_reason)} - <a class="link" href="#holds">open hold dashboard</a></p>` : ''}
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h2 style="margin:0">Stage progress ${ME && ME.can_modify_results ? `<a class="link small" style="font-weight:400;margin-left:8px" href="#modify/${encodeURIComponent(d.query)}">Modify results…</a>` : ''}</h2>
        <div class="seg"><button data-m="union">Union (panel) view</button><button data-m="pcb">Individual PCB view</button></div>
      </div>
      <div id="tview"></div>
      <div class="legend" style="margin-top:12px">
        <span><i style="background:var(--ok)"></i>Passed</span><span><i style="background:var(--approved)"></i>Manually approved</span>
        <span><i style="background:#dbeafe;border:1px dashed #1f6feb"></i>Result modified by admin</span><span><i style="background:var(--bad)"></i>Failed / blocked</span><span><i style="background:var(--brand)"></i>Next stage</span>
        <span><i style="background:#d6dbe3"></i>Pending</span><span><i style="background:repeating-linear-gradient(45deg,#e8ebf0 0 3px,#fff 3px 6px);border:1px solid #d6dbe3"></i>Checked at mapping (other reference)</span></div>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="margin:0">Movement history</h2>
        <label class="small" style="margin:0 0 0 auto;padding-right:10px"><input type="checkbox" id="hsup" style="width:auto"> show overridden results</label>
        <select id="hf" style="width:auto"><option value="">All units</option>${d.units.filter(u => u.type === 'pcb').map(u =>
          `<option ${hl && hl.id === u.id ? 'selected' : ''} value="${esc(u.label)}">${esc(u.label)}</option>`).join('')}</select></div>
      <div id="thist"></div>
    </div>`;

  const drawView = () => {
    $$('.seg button').forEach(x => x.classList.toggle('on', x.dataset.m === mode));
    if (!d.steps.length) { $('#tview').innerHTML = '<div class="empty">No route assigned.</div>'; return; }
    if (mode === 'union') {
      $('#tview').innerHTML = `<div class="stepper">${d.steps.map((s, i) => {
        const u = d.union[i];
        const st = u.failed || u.blocked ? 'FAILED' : u.passed === u.total ? (u.approved ? 'APPROVED' : 'PASSED') : u.passed ? 'PARTIAL' : u.next ? 'NEXT' : u.deferred === u.total ? 'DEFERRED' : 'PENDING';
        const p = Math.round(100 * u.passed / u.total);
        return `<div class="step s-${st}" style="--p:${p}%">
          <div class="dot">${st === 'PARTIAL' ? p + '%' : s.seq}</div>
          <div class="nm">${esc(s.step_name || s.machine_name)}${s.is_mapping ? ' <span class="pill map">MAP</span>' : ''}</div><div class="ms mono">${esc(s.machine_code)}${s.line ? ' · ' + esc(s.line) : ''}</div><div class="ms">${esc(REF[s.ref_type] || '')}</div>
          <div class="ct">${u.passed}/${u.total} passed${u.approved ? ` <span style="color:var(--approved)">(${u.approved} appr.)</span>` : ''}
            ${u.failed ? `<br><b style="color:var(--bad)">${u.failed} failed</b>` : ''}${u.blocked ? `<br><b style="color:var(--bad)">${u.blocked} not tested</b>` : ''}
            ${u.next ? `<br><span style="color:var(--info)">${u.next} waiting</span>` : ''}${u.deferred ? `<br><span class="muted">${u.deferred} checked at mapping</span>` : ''}</div>
          <div class="bar"><i style="width:${100 * (u.passed - u.approved) / u.total}%;background:var(--ok)"></i><i style="width:${100 * u.approved / u.total}%;background:var(--approved)"></i>
            <i style="width:${100 * (u.failed + u.blocked) / u.total}%;background:var(--bad)"></i><i style="width:${100 * u.next / u.total}%;background:var(--brand)"></i></div>
        </div>`;
      }).join('')}</div>`;
    } else {
      $('#tview').innerHTML = `<div class="scroll"><table class="matrix"><thead><tr><th>#</th><th>PCB barcode</th><th>Status</th><th>Current</th>
        ${d.steps.map(s => `<th style="text-align:center">${s.seq}. ${esc(s.machine_code)}${s.is_mapping ? ' <span class="pill map">MAP</span>' : ''}<div class="small" style="font-weight:400">${esc(s.step_name || s.machine_name)}<br>${esc(REF[s.ref_type] || '')}</div></th>`).join('')}</tr></thead>
        <tbody>${d.units.map(u => `<tr class="${hl && hl.id === u.id ? 'hl' : ''}"><td>${esc(u.position ?? '')}</td>
          <td class="mono">${u.type === 'pcb' ? trackLink(u.label) : esc(u.label) + ' <span class="muted small">(board)</span>'}</td>
          <td>${pill(u.status)}</td><td class="small">${esc(u.current)}${u.hold_reason ? `<div style="color:var(--bad)">${esc(u.hold_reason)}</div>` : ''}</td>
          ${u.cells.map(c => `<td class="cell ${c.state}" title="${esc(c.at ? fmt(c.at) : '')}${c.by ? ' by ' + esc(c.by) : ''}${c.fails ? ` - ${c.fails} fail(s)` : ''}">
            ${{ PASSED: '✔ Pass', APPROVED: '✔ Approved', FAILED: '✖ Fail', BLOCKED: '⛔ Not tested', NEXT: '▶ Next', PENDING: '·', DEFERRED: 'at mapping', MODIFIED: '✔ Pass (mod.)' }[c.state]}
            ${c.fails && c.state !== 'FAILED' ? `<div class="small" style="font-weight:400">${c.fails}× fail before</div>` : ''}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>`;
    }
  };
  const drawHist = () => {
    const f = $('#hf').value;
    const sup = $('#hsup').checked;
    const list = d.history.filter(h => (!f || h.unit === f || h.unit === 'Whole panel') && (sup || !h.superseded)).reverse();
    $('#thist').innerHTML = list.length ? `<div class="scroll" style="max-height:420px"><table><thead><tr><th>Time</th><th>Action</th><th>Stage</th><th>Machine</th><th>Unit</th><th>Details</th><th>User</th></tr></thead><tbody>
      ${list.map(h => `<tr class="${h.superseded ? 'superseded' : ''}"><td class="small">${fmt(h.at)}${h.superseded ? '<div class="small">overridden</div>' : ''}</td><td>${pill(h.action, h.action === 'RESULT_MODIFIED' ? 'MODIFIED → ' + h.result : h.action)}</td><td>${h.step_seq ?? '-'}</td>
        <td class="mono">${esc(h.machine || '')}${h.line ? `<div class="muted small">${esc(h.line)}</div>` : ''}</td>
        <td class="mono small">${esc(h.unit)}</td><td class="small">${esc(h.message)}</td><td class="small">${esc(h.user || '')}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No history</div>';
  };
  $$('.seg button').forEach(x => x.onclick = () => { mode = x.dataset.m; drawView(); });
  $('#hf').onchange = drawHist;
  $('#hsup').onchange = drawHist;
  drawView(); drawHist();
};

/* ---------------- Boards / WIP ---------------- */
views.wip = async () => {
  const models = await api('/models');
  main.innerHTML = `<h1>Boards / WIP</h1><p class="sub">All mapped panels and their progress.</p>
    <div class="card"><div class="toolbar">
      <input id="wq" placeholder="Board ID / union barcode">
      <select id="ws"><option value="">All statuses</option><option>NEW</option><option>IN_PROCESS</option><option>BLOCKED</option><option>COMPLETED</option></select>
      <select id="wmp"><option value="">Mapped + unmapped</option><option value="true">Mapped</option><option value="false">Not mapped yet</option></select>
      <select id="wm"><option value="">All models</option>${models.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
      <button id="wgo" class="primary">Search</button></div><div id="wt" class="scroll"></div></div>`;
  const load = guard(async () => {
    const p = new URLSearchParams({ q: $('#wq').value, status: $('#ws').value, model: $('#wm').value, mapped: $('#wmp').value });
    [...p.keys()].forEach(k => !p.get(k) && p.delete(k));
    const rows = await api('/boards?' + p);
    $('#wt').innerHTML = rows.length ? `<table><thead><tr><th>Board ID</th><th>Union barcode</th><th>Mapped</th><th>Model</th><th>PCBs</th><th>Progress</th><th>Status</th><th>Updated</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${r.board_id ? trackLink(r.board_id) : '-'}</td><td class="mono">${r.union_barcode ? trackLink(r.union_barcode) : '-'}</td>
        <td>${r.mapped ? 'Yes' : `<span class="pill NOT_TESTED">No</span>${!r.board_id && !r.union_barcode && r.first_pcb ? ` ${trackLink(r.first_pcb)}` : ''}`}</td><td>${esc(r.model)}</td><td>${r.pcbs}</td>
        <td>${r.last_passed_seq} / ${r.total_steps}<div class="bar" style="width:120px"><i style="width:${r.total_steps ? 100 * r.last_passed_seq / r.total_steps : 0}%;background:var(--ok)"></i></div></td>
        <td>${pill(r.status)}</td><td class="small">${fmt(r.updated_at)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No boards</div>';
  });
  $('#wgo').onclick = load; $('#wq').onkeydown = e => e.key === 'Enter' && load();
  $('#ws').onchange = load; $('#wm').onchange = load; $('#wmp').onchange = load;
  load();
};

/* ---------------- Events ---------------- */
views.events = async () => {
  main.innerHTML = `<h1>Machine events</h1><p class="sub">Raw data received from machines, with the movement-control decision.</p>
    <div class="card"><div class="toolbar"><input id="eq" placeholder="Board / barcode"><input id="em" placeholder="Machine ID">
      <select id="ea"><option value="">All</option><option value="true">Accepted</option><option value="false">Rejected</option></select>
      <button class="primary" id="ego">Search</button></div><div id="et" class="scroll"></div></div>`;
  const load = guard(async () => {
    const p = new URLSearchParams({ q: $('#eq').value, machine: $('#em').value, accepted: $('#ea').value });
    [...p.keys()].forEach(k => !p.get(k) && p.delete(k));
    const rows = await api('/events?' + p);
    $('#et').innerHTML = rows.length ? `<table><thead><tr><th>#</th><th>Time</th><th>Machine</th><th>Line</th><th>Model</th><th>Board / barcode</th><th>Result</th><th>Accepted</th><th>Message</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${r.id}</td><td class="small">${fmt(r.event_time)}</td><td class="mono">${esc(r.machine_code)}</td><td>${esc(r.line || '')}</td><td class="mono">${esc(r.model || '')}</td>
        <td class="small mono">${r.board_id ? trackLink(r.board_id) : ''} ${r.barcode ? trackLink(r.barcode) : ''}
          ${(r.barcodes || []).length ? `<div class="muted">[${(r.barcodes).map(x => esc(x)).join(', ')}]</div>` : ''}</td>
        <td>${pill(r.result || '-')}</td><td>${pill(String(r.accepted), r.accepted ? 'Yes' : 'No')}</td><td class="small">${esc(r.message)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No events</div>';
  });
  $('#ego').onclick = load; ['#eq', '#em'].forEach(s => $(s).onkeydown = e => e.key === 'Enter' && load());
  $('#ea').onchange = load;
  load();
};

/* ---------------- Mapping ---------------- */
views.mapping = async () => {
  const models = await api('/models');
  main.innerHTML = `<h1>Barcode mapping</h1><p class="sub">Normally mapping is sent by the machine at the route's <b>mapping stage</b> (see <a class="link" href="#sim">API</a>). Use this form for manual mapping: it links a board ID to one union barcode and its PCB barcodes, and merges any history recorded under those IDs. It does <b>not</b> pass the mapping stage.</p>
    <div class="card"><div class="row">
      <div class="field"><label>Board ID *</label><input id="mb"></div>
      <div class="field"><label>Union barcode</label><input id="mu"></div>
      <div class="field"><label>Model (if not known yet)</label><select id="mm"><option value="">-</option>${models.map(m =>
        `<option value="${m.id}">${esc(m.name)}${m.pcbs_per_panel ? ` (${m.pcbs_per_panel}/panel)` : ''}${m.route_name ? '' : ' - NO ROUTE'}</option>`).join('')}</select></div>
    </div>
    <div style="margin-top:10px"><label>PCB barcodes (one per line, or comma separated)</label><textarea id="mp" rows="6"></textarea></div>
    <div class="row" style="margin-top:10px"><button class="primary" id="msave">Save mapping</button><span class="muted small" id="mcount"></span></div></div>
    <div class="card"><h2>Look up mapping</h2><div class="toolbar"><input id="lk" placeholder="Board ID / union / PCB barcode" style="min-width:300px"><button id="lgo">Look up</button></div><div id="lres"></div></div>`;
  const list = () => $('#mp').value.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  $('#mp').oninput = () => { $('#mcount').textContent = `${list().length} PCB barcode(s)`; };
  const show = (r) => `<div class="kv"><div><b>Board ID</b>${trackLink(r.board_id)}</div><div><b>Union barcode</b><span class="mono">${esc(r.union_barcode || '-')}</span></div>
      <div><b>Model</b><span>${esc(r.model)}</span></div><div><b>Mapped</b><span>${r.mapped ? 'Yes' : 'No'}</span></div><div><b>Status</b>${pill(r.status)}</div></div>
      <p class="small" style="margin-top:10px"><b>${r.pcb_barcodes.length} PCB barcode(s):</b> ${r.pcb_barcodes.map(x => `<span class="pill mono">${esc(x)}</span>`).join(' ') || '-'}</p>`;
  $('#msave').onclick = guard(async () => {
    const r = await api('/mapping', { method: 'POST', body: { board_id: $('#mb').value, union_barcode: $('#mu').value, model: $('#mm').value || undefined, pcb_barcodes: list() } });
    toast(`Mapping saved for ${r.board_id}`, 'ok'); $('#lres').innerHTML = show(r); $('#mp').value = ''; $('#mcount').textContent = '';
  });
  const look = guard(async () => { const r = await api('/mapping/' + encodeURIComponent($('#lk').value.trim())); $('#lres').innerHTML = `<p class="muted small">Matched by ${esc(r.matched_by)}</p>` + show(r); });
  $('#lgo').onclick = look; $('#lk').onkeydown = e => e.key === 'Enter' && look();
};

/* ---------------- Machines ---------------- */
views.machines = async () => {
  const rows = await api('/machines');
  main.innerHTML = `<h1>Machines</h1><p class="sub">The <b>Machine ID</b> is the identifier each machine sends with its data. <b>Identifies product by</b> sets which reference the machine reads: board ID, union barcode, both, or individual PCB barcodes.</p>
    <div class="card"><div class="toolbar"><button class="primary" id="madd">+ Add machine</button></div>
    ${rows.length ? `<table><thead><tr><th>Machine ID</th><th>Name</th><th>Line</th><th>Type</th><th>Identifies product by</th><th>Active</th><th>Used in routes</th><th></th></tr></thead><tbody>
    ${rows.map(m => `<tr><td class="mono"><b>${esc(m.machine_code)}</b></td><td>${esc(m.name)}</td><td>${esc(m.line || '')}</td><td>${esc(m.machine_type || '')}</td><td>${refPill(m.ref_type)}</td>
      <td>${pill(String(m.active), m.active ? 'Active' : 'Inactive')}</td><td>${m.used_in_steps} step(s)</td>
      <td style="text-align:right"><button class="sm" data-e="${m.id}">Edit</button> <button class="sm danger" data-d="${m.id}">Delete</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="empty">No machines yet</div>'}</div>`;
  const form = (m = {}) => modal(`<h2>${m.id ? 'Edit' : 'Add'} machine</h2>
    <div class="field"><label>Machine ID *</label><input id="f1" value="${esc(m.machine_code)}" placeholder="e.g. SPI-01"></div>
    <div class="field"><label>Name *</label><input id="f2" value="${esc(m.name)}" placeholder="e.g. Solder paste inspection"></div>
    <div class="field"><label>Line</label><input id="f3" value="${esc(m.line)}" placeholder="e.g. SMT-L1"></div>
    <div class="field"><label>Type</label><input id="f4" value="${esc(m.machine_type)}" placeholder="e.g. AOI, ICT, FCT"></div>
    <div class="field"><label>Identifies product by (reference)</label><select id="f6">${Object.entries(REF).map(([k, v]) =>
      `<option value="${k}" ${(m.ref_type || 'BOARD_ID') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <div class="muted small" style="margin-top:4px">Which ID this machine sends. A machine at a route's mapping stage always sends board ID + union barcode + PCB barcodes.</div></div>
    <div class="field"><label><input type="checkbox" id="f5" style="width:auto" ${m.active !== false ? 'checked' : ''}> Active</label></div>
    <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="fs">Save</button></div>`,
  (b) => { $('#f1', b).focus(); $('#fs', b).onclick = guard(async () => {
    const body = { machine_code: $('#f1', b).value, name: $('#f2', b).value, line: $('#f3', b).value, machine_type: $('#f4', b).value, active: $('#f5', b).checked, ref_type: $('#f6', b).value };
    await api(m.id ? `/machines/${m.id}` : '/machines', { method: m.id ? 'PUT' : 'POST', body });
    closeModal(); toast('Machine saved', 'ok'); views.machines();
  }); });
  $('#madd').onclick = () => form();
  $$('[data-e]').forEach(x => x.onclick = () => form(rows.find(m => m.id === +x.dataset.e)));
  $$('[data-d]').forEach(x => x.onclick = guard(async () => {
    if (!confirm('Delete this machine?')) return;
    await api('/machines/' + x.dataset.d, { method: 'DELETE' }); toast('Deleted', 'ok'); views.machines();
  }));
};

/* ---------------- Routes ---------------- */
const chain = (steps) => `<div class="chain">${steps.map((s, i) => `${i ? '<span class="arr">→</span>' : ''}<span class="m ${s.is_mapping ? 'mapm' : ''}" title="${esc(s.machine_name)} - ${esc(REF[s.ref_type] || '')}${s.is_mapping ? ' - MAPPING STAGE' : ''}">${s.seq}. ${esc(s.machine_code)}${s.is_mapping ? ' ⛓' : ''}</span>`).join('')}</div>`;
views.routes = async () => {
  const [rows, machines] = await Promise.all([api('/routes'), api('/machines')]);
  main.innerHTML = `<h1>Routes</h1><p class="sub">A route is the ordered sequence of machines a product must pass. Mark one step as the <b>mapping stage</b> (⛓): there the board ID, union barcode and PCB barcodes are linked. A route used by boards is locked (clone it to change the sequence).</p>
    <div class="card"><div class="toolbar"><button class="primary" id="radd">+ New route</button></div>
    ${rows.length ? `<table><thead><tr><th>Name</th><th>Sequence</th><th>Models</th><th>Boards</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="muted small">${esc(r.description || '')}</div></td><td>${chain(r.steps)}</td>
      <td>${esc(r.models || '-')}</td><td>${r.boards_count}${r.locked ? ' 🔒' : ''}</td>
      <td style="text-align:right;white-space:nowrap"><button class="sm" data-e="${r.id}">Edit</button> <button class="sm" data-c="${r.id}">Clone</button> <button class="sm danger" data-d="${r.id}">Delete</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="empty">No routes yet</div>'}</div>`;
  const form = (r = { steps: [] }) => {
    let steps = r.steps.map(s => ({ machine_id: s.machine_id, step_name: s.step_name || '', is_mapping: !!s.is_mapping }));
    modal(`<h2>${r.id ? 'Edit' : 'New'} route</h2>
      ${r.locked ? '<p class="small" style="color:var(--warn)">🔒 This route is used by boards: the machine sequence cannot change (step names can).</p>' : ''}
      <div class="field"><label>Name *</label><input id="rn" value="${esc(r.name)}"></div>
      <div class="field"><label>Description</label><input id="rd" value="${esc(r.description)}"></div>
      <label>Sequence</label><ul class="seq-list" id="rl"></ul>
      <div class="row" ${r.locked ? 'style="display:none"' : ''}><div class="grow"><select id="rm">${machines.filter(m => m.active).map(m =>
        `<option value="${m.id}">${esc(m.machine_code)} - ${esc(m.name)}${m.line ? ' (' + esc(m.line) + ')' : ''}</option>`).join('')}</select></div>
        <button id="ra">Add step</button></div>
      <div class="row ${r.locked ? 'hide' : ''}" style="margin-top:8px"><button class="sm" id="rnomap">No mapping stage</button></div>
      <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="rs">Save</button></div>`, (b) => {
      const draw = () => {
        $('#rl', b).innerHTML = steps.map((s, i) => {
          const m = machines.find(x => x.id === +s.machine_id) || {};
          return `<li class="${s.is_mapping ? 'mapli' : ''}"><span class="n">${i + 1}</span><span class="grow"><b class="mono">${esc(m.machine_code)}</b> <span class="muted small">${esc(m.name)}</span><br>${s.is_mapping ? '<span class="pill map">MAPPING STAGE</span>' : refPill(m.ref_type)}</span>
            <label class="small" style="margin:0;white-space:nowrap" title="Board ID, union and PCB barcodes are linked at this step"><input type="radio" name="mapst" data-mp="${i}" style="width:auto" ${s.is_mapping ? 'checked' : ''} ${r.locked ? 'disabled' : ''}> mapping</label>
            <input placeholder="step name (optional)" data-n="${i}" value="${esc(s.step_name)}">
            ${r.locked ? '' : `<button class="sm" data-u="${i}" ${i ? '' : 'disabled'}>▲</button><button class="sm" data-dn="${i}" ${i < steps.length - 1 ? '' : 'disabled'}>▼</button><button class="sm danger" data-x="${i}">✕</button>`}</li>`;
        }).join('') || '<li class="muted">No steps - add machines below in process order</li>';
        if (steps.length && !steps.some(s => s.is_mapping)) $('#rl', b).insertAdjacentHTML('beforeend', '<li class="muted small">No mapping stage selected: board ID / union / PCB barcodes are linked only by manual mapping (Barcode mapping screen or API).</li>');
        $$('[data-n]', b).forEach(x => x.oninput = () => { steps[+x.dataset.n].step_name = x.value; });
        $$('[data-mp]', b).forEach(x => x.onchange = () => { steps.forEach((s, k) => { s.is_mapping = k === +x.dataset.mp; }); draw(); });
        $$('[data-u]', b).forEach(x => x.onclick = () => { const i = +x.dataset.u; [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; draw(); });
        $$('[data-dn]', b).forEach(x => x.onclick = () => { const i = +x.dataset.dn; [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]]; draw(); });
        $$('[data-x]', b).forEach(x => x.onclick = () => { steps.splice(+x.dataset.x, 1); draw(); });
      };
      $('#rnomap', b).onclick = () => { steps.forEach(s => { s.is_mapping = false; }); draw(); };
      $('#ra', b).onclick = () => { if ($('#rm', b).value) { steps.push({ machine_id: +$('#rm', b).value, step_name: '' }); draw(); } };
      $('#rs', b).onclick = guard(async () => {
        await api(r.id ? `/routes/${r.id}` : '/routes', { method: r.id ? 'PUT' : 'POST', body: { name: $('#rn', b).value, description: $('#rd', b).value, steps } });
        closeModal(); toast('Route saved', 'ok'); views.routes();
      });
      draw();
    });
  };
  $('#radd').onclick = () => form();
  $$('[data-e]').forEach(x => x.onclick = () => form(rows.find(r => r.id === +x.dataset.e)));
  $$('[data-c]').forEach(x => x.onclick = guard(async () => { const r = await api(`/routes/${x.dataset.c}/clone`, { method: 'POST', body: {} }); toast(`Created ${r.name}`, 'ok'); views.routes(); }));
  $$('[data-d]').forEach(x => x.onclick = guard(async () => {
    if (!confirm('Delete this route?')) return;
    await api('/routes/' + x.dataset.d, { method: 'DELETE' }); toast('Deleted', 'ok'); views.routes();
  }));
};

/* ---------------- Models ---------------- */
views.models = async () => {
  const [rows, routes] = await Promise.all([api('/models'), api('/routes')]);
  main.innerHTML = `<h1>Models</h1><p class="sub">PCB panel models and the route their products must follow. Changing a model's route applies to boards mapped afterwards.</p>
    <div class="card"><div class="toolbar"><button class="primary" id="oadd">+ Add model</button></div>
    ${rows.length ? `<table><thead><tr><th>Model</th><th>PCBs / panel</th><th>Route</th><th>Boards</th><th></th></tr></thead><tbody>
    ${rows.map(m => {
      const r = routes.find(x => x.id === m.route_id);
      return `<tr><td><b>${esc(m.name)}</b><div class="muted small">${esc(m.description || '')}</div></td><td>${m.pcbs_per_panel ?? '-'}</td>
      <td>${r ? `<b>${esc(r.name)}</b>${chain(r.steps)}` : '<span style="color:var(--bad)">No route assigned</span>'}</td><td>${m.boards_count}</td>
      <td style="text-align:right;white-space:nowrap"><button class="sm" data-e="${m.id}">Edit</button> <button class="sm danger" data-d="${m.id}">Delete</button></td></tr>`;
    }).join('')}</tbody></table>` : '<div class="empty">No models yet</div>'}</div>`;
  const form = (m = {}) => modal(`<h2>${m.id ? 'Edit' : 'Add'} model</h2>
    <div class="field"><label>Model name *</label><input id="o1" value="${esc(m.name)}"></div>
    <div class="field"><label>Description</label><input id="o2" value="${esc(m.description)}"></div>
    <div class="field"><label>PCBs per panel</label><input id="o3" type="number" min="1" value="${esc(m.pcbs_per_panel)}"></div>
    <div class="field"><label>Route</label><select id="o4"><option value="">- none -</option>${routes.map(r =>
      `<option value="${r.id}" ${r.id === m.route_id ? 'selected' : ''}>${esc(r.name)} (${r.steps.map(s => s.machine_code).join(' → ')})</option>`).join('')}</select></div>
    <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="os">Save</button></div>`,
  (b) => { $('#o1', b).focus(); $('#os', b).onclick = guard(async () => {
    const body = { name: $('#o1', b).value, description: $('#o2', b).value, pcbs_per_panel: $('#o3', b).value, route_id: $('#o4', b).value };
    await api(m.id ? `/models/${m.id}` : '/models', { method: m.id ? 'PUT' : 'POST', body });
    closeModal(); toast('Model saved', 'ok'); views.models();
  }); });
  $('#oadd').onclick = () => form();
  $$('[data-e]').forEach(x => x.onclick = () => form(rows.find(m => m.id === +x.dataset.e)));
  $$('[data-d]').forEach(x => x.onclick = guard(async () => {
    if (!confirm('Delete this model?')) return;
    await api('/models/' + x.dataset.d, { method: 'DELETE' }); toast('Deleted', 'ok'); views.models();
  }));
};

/* ---------------- Lines ---------------- */
views.lines = async () => {
  const [rows, models] = await Promise.all([api('/lines'), api('/models')]);
  main.innerHTML = `<h1>Lines</h1><p class="sub">Set the model currently running on each line. A product that is <b>not mapped yet</b> has no model of its own, so the line's running model decides
    which route it follows. A machine can also send <code>model</code> in its data, which takes priority.</p>
    <div class="card">${rows.length ? `<table><thead><tr><th>Line</th><th>Machines</th><th>Running model</th><th>Changed</th></tr></thead><tbody>
    ${rows.map(l => `<tr><td><b>${esc(l.name)}</b></td><td>${l.machines}</td>
      <td><select data-line="${esc(l.name)}" style="max-width:320px"><option value="">- not set -</option>${models.map(m =>
        `<option value="${m.id}" ${m.id === l.running_model_id ? 'selected' : ''}>${esc(m.name)}${m.route_name ? '' : ' (no route)'}</option>`).join('')}</select></td>
      <td class="small">${fmt(l.updated_at)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No lines yet - set a line on your machines first.</div>'}</div>`;
  $$('[data-line]').forEach(x => x.onchange = guard(async () => {
    await api('/lines/' + encodeURIComponent(x.dataset.line), { method: 'PUT', body: { running_model_id: x.value || null } });
    toast(`Line ${x.dataset.line}: running model updated`, 'ok'); views.lines();
  }));
};

/* ---------------- Simulator & API ---------------- */
views.sim = async () => {
  const [machines, models] = await Promise.all([api('/machines'), api('/models')]);
  const now = () => new Date().toISOString().slice(0, 19);
  main.innerHTML = `<h1>Machine simulator &amp; API</h1><p class="sub">Send data exactly as a machine would, send a mapping, or check the interlock before processing.</p>
    <div class="card"><div class="row">
      <div class="field"><label>Machine ID</label><select id="s1">${machines.map(m => `<option value="${esc(m.machine_code)}" data-line="${esc(m.line || '')}" data-ref="${m.ref_type}">${esc(m.machine_code)} - ${esc(m.name)}</option>`).join('')}</select>
        <div class="small muted" id="sref" style="margin-top:4px"></div></div>
      <div class="field"><label>Line</label><input id="s2"></div>
      <div class="field"><label>Model number</label><select id="s7"><option value="">- not sent -</option>${models.map(m => `<option>${esc(m.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Board ID</label><input id="s3"></div>
      <div class="field"><label>Barcode (union, or PCB for PCB machines)</label><input id="s4"></div>
      <div class="field"><label>Date / time</label><input id="s6" type="datetime-local" step="1" value="${now()}"></div>
    </div>
    <div style="margin-top:10px"><label>Barcode array - PCB barcodes (one per line / comma separated)</label><textarea id="s5" rows="3"></textarea></div>
    <div class="row" style="margin-top:12px">
      <button class="ok" data-r="PASS">Send PASS</button><button class="danger" data-r="FAIL">Send FAIL</button>
      <button id="smap">Send mapping (POST /api/mapping)</button>
      <button id="schk">Interlock check (nothing saved)</button><span class="grow"></span>
      <label style="margin:0"><input type="checkbox" id="snow" style="width:auto" checked> use current time</label></div></div>
    <div class="card"><h2>Request / response</h2><pre class="out" id="sout">-</pre></div>

    <div class="card small"><h2>1. Machine data API (all machines)</h2>
      <p><code>POST /api/machine-data</code> - every machine reports each test result here.</p>
      <pre class="out">{ "machine_id": "AOI-01", "line": "SMT-L1", "model_number": "CTRL-4UP-B", "board_id": "BRD0001", "barcode": "UNI0001",
  "barcode_array": ["PCB0001-1", "PCB0001-2"], "date_time": "2026-12-11T10:15:00", "result": "PASS" }</pre>
      <p><code>model_number</code> (recommended): the model the machine is running. The product's registered model must match it (otherwise <code>409</code> model mismatch),
      and its route is verified. If the product reached this stage without passing earlier stages, the response has <code>"escape": true</code> and each unit lists
      <code>escaped_stages</code>, e.g. <code>[{"seq": 2, "machine": "SPI-01", "status": "NOT_TESTED"}, {"seq": 4, "machine": "ICT-01", "status": "FAILED"}]</code>
      (unit code <code>ESCAPE_NOT_TESTED</code> or <code>ESCAPE_FAILED</code>); the product is held on the hold dashboard.</p>
      <p>The machine sends the identifier its <b>reference type</b> (Machines screen) says; other identifiers are ignored:</p>
      <table><thead><tr><th>Reference type</th><th>Required fields</th><th>Applies to</th></tr></thead><tbody>
        <tr><td>Board ID</td><td><code>board_id</code></td><td>all PCBs of the panel</td></tr>
        <tr><td>Union barcode</td><td><code>barcode</code> (or <code>union_barcode</code>)</td><td>all PCBs of the panel</td></tr>
        <tr><td>Board ID + union</td><td><code>board_id</code> + <code>barcode</code></td><td>all PCBs of the panel (also links the two IDs)</td></tr>
        <tr><td>Board ID + union + PCB barcodes</td><td><code>board_id</code> + <code>barcode</code> + <code>barcode_array</code></td><td>only the PCBs sent (also links all IDs; after mapping the PCBs must belong to the board)</td></tr>
        <tr><td>PCB barcode</td><td><code>barcode</code> (one PCB) and/or <code>barcode_array</code></td><td>only those PCBs</td></tr>
        <tr><td><b>Mapping stage</b> of the route</td><td><code>board_id</code> + <code>barcode</code> (union) + <code>barcode_array</code> (PCBs)</td><td>links everything, then records the result for all PCBs</td></tr>
      </tbody></table>
      <p>Products seen before mapping are registered under <code>model_number</code>, or else the line's <a class="link" href="#lines">running model</a>.
      Response <code>200</code> = accepted (<code>allowed_next</code> true only on PASS), <code>409</code> = blocked / rejected by the route,
      <code>404</code> unknown machine, <code>422</code> model unknown, <code>400</code> missing field.</p>
    </div>
    <div class="card small"><h2>2. Mapping API (machine at the mapping stage)</h2>
      <p><code>POST /api/mapping</code></p>
      <pre class="out">{ "machine_id": "AOI-01", "line": "SMT-L1", "model_number": "CTRL-4UP-B", "board_id": "BRD0001", "union_barcode": "UNI0001",
  "pcb_barcodes": ["PCB0001-1", "PCB0001-2", "PCB0001-3", "PCB0001-4"],
  "date_time": "2026-12-11T10:15:00", "result": "PASS" }</pre>
      <p>Links board ID ↔ union barcode ↔ PCB barcodes, merges the history recorded earlier under each ID, checks that every stage before mapping
      was passed (missing ones block the product as <i>not tested</i>), and records the mapping stage result (<code>result</code> defaults to PASS).
      The machine must be the mapping stage of the product's route. Response = same as machine data plus <code>mapping</code>.
      Sending the mapping stage's data to <code>/api/machine-data</code> does the same.</p>
      <p>Manual mapping (no stage result): same call <b>without</b> <code>machine_id</code>, with optional <code>model</code> and <code>user</code>.
      Look up: <code>GET /api/mapping/{board id | union | PCB barcode}</code>.</p>
    </div>
    <div class="card small"><h2>3. Other</h2>
      <p><code>GET /api/machine-check?machine_id=AOI-01&amp;board_id=BRD0001</code> (same fields as machine data) - interlock: <code>{ "allowed": true|false, ... }</code>, nothing is saved.</p>
      <p><code>GET /api/track?q=</code> · <code>GET /api/holds</code> · <code>POST /api/holds/action</code> <code>{ "action": "APPROVE|RELEASE", "units": [{"type":"pcb","id":1}], "user", "remark" }</code></p></div>`;
  const setM = () => {
    const o = $('#s1').selectedOptions[0];
    $('#s2').value = o?.dataset.line || '';
    $('#sref').innerHTML = o ? `Reference: <b>${esc(REF[o.dataset.ref] || o.dataset.ref)}</b>` : '';
  };
  $('#s1').onchange = setM; setM();
  const body = (result, mapping) => {
    const b = { machine_id: $('#s1').value, line: $('#s2').value || undefined, model_number: $('#s7').value || undefined, board_id: $('#s3').value || undefined };
    const arr = $('#s5').value.split(/[\s,;]+/).filter(Boolean);
    if (mapping) { if ($('#s4').value) b.union_barcode = $('#s4').value; if (arr.length) b.pcb_barcodes = arr; }
    else { if ($('#s4').value) b.barcode = $('#s4').value; if (arr.length) b.barcode_array = arr; }
    b.date_time = $('#snow').checked ? new Date().toISOString() : new Date($('#s6').value).toISOString();
    if (result) b.result = result;
    return b;
  };
  const show = (url, req, res) => { $('#sout').textContent = `POST ${url}\n${JSON.stringify(req, null, 2)}\n\nRESPONSE (${res.status})\n${JSON.stringify(res.data, null, 2)}`; };
  $$('[data-r]').forEach(x => x.onclick = guard(async () => { const b = body(x.dataset.r); show('/api/machine-data', b, await api('/machine-data', { method: 'POST', body: b, raw: true })); refreshBadge(); }));
  $('#smap').onclick = guard(async () => { const b = body('PASS', true); show('/api/mapping', b, await api('/mapping', { method: 'POST', body: b, raw: true })); refreshBadge(); });
  $('#schk').onclick = guard(async () => { const b = body(); delete b.date_time; show('/api/machine-check', b, await api('/machine-check', { method: 'POST', body: b, raw: true })); });
};

/* ---------------- Login / session ---------------- */
let ME = null;
const token = () => localStorage.mesToken || '';
async function loadMe() {
  ME = null;
  if (token()) { try { ME = await api('/auth/me'); } catch { localStorage.removeItem('mesToken'); } }
  drawUserBox();
}
function drawUserBox() {
  const box = $('#userBox');
  $$('.admin-only').forEach(x => x.classList.toggle('hide', !(ME && ME.role === 'ADMIN')));
  $$('.modify-only').forEach(x => x.classList.toggle('hide', !(ME && ME.can_modify_results)));
  box.innerHTML = ME
    ? `<div class="who">${esc(ME.full_name || ME.username)}<span>${esc(ME.username)} · ${ME.role === 'ADMIN' ? 'Admin' : 'User'}${ME.can_modify_results ? ' · can modify results' : ''}</span></div>
       <a id="ubPw">Change password</a> · <a id="ubOut">Log out</a>`
    : '<a id="ubIn">Log in</a>';
  if (ME) {
    $('#ubOut').onclick = guard(async () => { await api('/auth/logout', { method: 'POST', body: {} }); localStorage.removeItem('mesToken'); await loadMe(); route(); });
    $('#ubPw').onclick = () => modal(`<h2>Change password</h2>
      <div class="field"><label>Current password</label><input id="p1" type="password"></div>
      <div class="field"><label>New password (min. 6 characters)</label><input id="p2" type="password"></div>
      <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="pgo">Change</button></div>`, (m) => {
      $('#pgo', m).onclick = guard(async () => {
        await api('/auth/password', { method: 'POST', body: { old_password: $('#p1', m).value, new_password: $('#p2', m).value } });
        closeModal(); toast('Password changed', 'ok');
      });
    });
  } else $('#ubIn').onclick = () => showLogin();
}
function showLogin(after) {
  modal(`<h2>Log in</h2>
    <form id="lf"><div class="field"><label>Username</label><input id="l1" autocomplete="username"></div>
    <div class="field"><label>Password</label><input id="l2" type="password" autocomplete="current-password"></div>
    <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Log in</button></div></form>`, (m) => {
    $('#l1', m).focus();
    $('#lf', m).onsubmit = guard(async (e) => {
      e.preventDefault();
      const r = await api('/auth/login', { method: 'POST', body: { username: $('#l1', m).value, password: $('#l2', m).value } });
      localStorage.mesToken = r.token; closeModal(); await loadMe(); toast(`Welcome ${r.user.full_name || r.user.username}`, 'ok');
      after ? after() : route();
    });
  });
}
const needLogin = (what) => {
  main.innerHTML = `<div class="card empty">${what}<br><br><button class="primary" id="nlg">Log in</button></div>`;
  $('#nlg').onclick = () => showLogin();
};

/* ---------------- Admin: users ---------------- */
views.users = async () => {
  if (!ME) return needLogin('Log in as an administrator to manage users.');
  if (ME.role !== 'ADMIN') return needLogin('Only administrators can manage users.');
  const rows = await api('/admin/users');
  main.innerHTML = `<h1>Users &amp; privileges</h1><p class="sub">Who can log in, who is admin, and who may modify PASS / FAIL results.</p>
    <div class="card"><div class="toolbar"><button class="primary" id="uadd">+ Add user</button></div>
    <table><thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Can modify results</th><th>Active</th><th></th></tr></thead><tbody>
    ${rows.map(u => `<tr><td class="mono"><b>${esc(u.username)}</b></td><td>${esc(u.full_name || '')}</td><td>${u.role === 'ADMIN' ? pill('MANUAL_APPROVE', 'Admin') : 'User'}</td>
      <td>${u.role === 'ADMIN' ? 'Yes (admin)' : u.can_modify_results ? pill('true', 'Yes') : 'No'}</td>
      <td>${pill(String(u.active), u.active ? 'Active' : 'Disabled')}</td>
      <td style="text-align:right"><button class="sm" data-e="${u.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
  const form = (u = {}) => modal(`<h2>${u.id ? 'Edit user ' + esc(u.username) : 'Add user'}</h2>
    ${u.id ? '' : '<div class="field"><label>Username *</label><input id="u1"></div>'}
    <div class="field"><label>Full name</label><input id="u2" value="${esc(u.full_name)}"></div>
    <div class="field"><label>Role</label><select id="u3"><option value="USER">User</option><option value="ADMIN" ${u.role === 'ADMIN' ? 'selected' : ''}>Admin (all privileges)</option></select></div>
    <div class="field"><label><input type="checkbox" id="u4" style="width:auto" ${u.can_modify_results ? 'checked' : ''}> Privilege: modify PASS / FAIL results</label></div>
    <div class="field"><label><input type="checkbox" id="u5" style="width:auto" ${u.active !== false ? 'checked' : ''}> Active (can log in)</label></div>
    <div class="field"><label>${u.id ? 'New password (leave empty to keep)' : 'Password * (min. 6 characters)'}</label><input id="u6" type="password" autocomplete="new-password"></div>
    <div class="actions"><button onclick="closeModal()">Cancel</button><button class="primary" id="ugo">Save</button></div>`, (m) => {
    $('#ugo', m).onclick = guard(async () => {
      const body = { full_name: $('#u2', m).value, role: $('#u3', m).value, can_modify_results: $('#u4', m).checked, active: $('#u5', m).checked, password: $('#u6', m).value || undefined };
      if (!u.id) body.username = $('#u1', m).value;
      await api(u.id ? `/admin/users/${u.id}` : '/admin/users', { method: u.id ? 'PUT' : 'POST', body });
      closeModal(); toast('User saved', 'ok'); if (u.id === ME.id) await loadMe(); views.users();
    });
  });
  $('#uadd').onclick = () => form();
  $$('[data-e]').forEach(x => x.onclick = () => form(rows.find(u => u.id === +x.dataset.e)));
};

/* ---------------- Admin: modify results ---------------- */
views.modify = async (q) => {
  if (!ME) return needLogin('Log in to modify PASS / FAIL results.');
  if (!ME.can_modify_results) return needLogin('Your user does not have the privilege to modify results. Ask an administrator.');
  main.innerHTML = `<h1>Modify PASS / FAIL results</h1>
    <p class="sub">Change the result of any stage for one or more PCBs. The new result replaces the previous one (kept in history as overridden) and the route rules are re-applied:
      PASS clears a hold at that stage, FAIL blocks the product at that stage.</p>
    <div class="card"><form class="search-big" id="mf"><input id="mq" placeholder="Board ID / union barcode / PCB barcode" value="${esc(q)}"><button class="primary">Load</button></form></div>
    <div id="mres"></div>
    <div class="card"><h2>Recent modifications</h2><div id="mlog" class="scroll" style="max-height:340px"></div></div>`;
  $('#mf').onsubmit = (e) => { e.preventDefault(); const v = $('#mq').value.trim(); if (v) location.hash = 'modify/' + encodeURIComponent(v); };
  const loadLog = async () => {
    const rows = await api('/admin/results/log');
    $('#mlog').innerHTML = rows.length ? `<table><thead><tr><th>Time</th><th>Product</th><th>Stage</th><th>Set to</th><th>By</th><th>Details</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td class="small">${fmt(r.created_at)}</td><td class="mono small">${trackLink(r.pcb_barcode || r.board)}</td>
        <td>${r.step_seq}. ${esc(r.machine_code || '')}</td><td>${pill(r.result)}</td><td>${esc(r.user_name)}</td><td class="small">${esc(r.message)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No modifications yet</div>';
  };
  loadLog();
  if (!q) { $('#mq').focus(); return; }
  let d;
  try { d = await api('/track?q=' + encodeURIComponent(q)); } catch (e) { $('#mres').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  const sel = new Set(d.highlight_pcb_id ? [d.highlight_pcb_id] : d.units.map(u => u.id));
  const label = { PASSED: '✔ Pass', APPROVED: '✔ Approved', MODIFIED: '✔ Pass (mod.)', FAILED: '✖ Fail', BLOCKED: '⛔ Not tested', NEXT: '▶ Next', PENDING: '·', DEFERRED: 'at mapping' };
  const draw = () => {
    $('#mres').innerHTML = `<div class="card">
      <h2>${esc(d.board.board_id || d.board.union_barcode || 'Unmapped panel')} <span class="muted small">· ${esc(d.board.model)} · ${pill(d.board.status)}</span></h2>
      <div class="scroll"><table class="matrix"><thead><tr><th><input type="checkbox" id="mall"></th><th>Unit</th><th>Status</th>
        ${d.steps.map(s => `<th style="text-align:center">${s.seq}. ${esc(s.machine_code)}${s.is_mapping ? ' <span class="pill map">MAP</span>' : ''}</th>`).join('')}</tr></thead><tbody>
        ${d.units.map(u => `<tr><td><input type="checkbox" data-u="${u.id}" ${sel.has(u.id) ? 'checked' : ''}></td><td class="mono">${esc(u.label)}</td><td>${pill(u.status)}</td>
          ${u.cells.map(c => `<td class="cell ${c.state}">${label[c.state]}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="row" style="margin-top:14px">
        <div class="field"><label>Stage</label><select id="ms">${d.steps.map(s => `<option value="${s.seq}">${s.seq}. ${esc(s.machine_code)} - ${esc(s.step_name || s.machine_name)}</option>`).join('')}</select></div>
        <div class="field"><label>New result</label><select id="mr"><option>PASS</option><option>FAIL</option></select></div>
        <div class="field grow"><label>Remark / reason *</label><input id="mk" placeholder="e.g. Retest done offline, false fail confirmed by QA"></div>
        <button class="primary" id="mgo">Apply to <span id="mn"></span> unit(s)</button>
      </div></div>`;
    $('#mn').textContent = sel.size;
    $$('[data-u]').forEach(x => x.onchange = () => { x.checked ? sel.add(+x.dataset.u) : sel.delete(+x.dataset.u); $('#mn').textContent = sel.size; });
    $('#mall').checked = sel.size === d.units.length;
    $('#mall').onchange = (e) => { d.units.forEach(u => e.target.checked ? sel.add(u.id) : sel.delete(u.id)); draw(); };
    $('#mgo').onclick = guard(async () => {
      if (!sel.size) throw new Error('Select at least one unit');
      const units = d.units.filter(u => sel.has(u.id)).map(u => ({ type: u.type, id: u.id }));
      const r = await api('/admin/results', { method: 'POST', body: { units, seq: +$('#ms').value, result: $('#mr').value, remark: $('#mk').value } });
      toast(`${r.units.length} unit(s) updated`, 'ok');
      d = await api('/track?q=' + encodeURIComponent(q)); draw(); loadLog(); refreshBadge();
    });
  };
  draw();
};

loadMe().then(route);
