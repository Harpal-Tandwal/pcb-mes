const express = require('express');
const { pool, tx } = require('./db');
const F = require('./flow');
const A = require('./auth');
const { AppError, clean } = F;

const r = express.Router();
r.use((req, res, next) => A.attachUser(req, res, next));
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const need = (v, name) => { if (v === undefined || v === null || String(v).trim() === '') throw new AppError(400, `${name} is required`); return String(v).trim(); };

/* ---------------- Machines ---------------- */
const refType = (v) => {
  v = String(v || 'BOARD_ID').toUpperCase();
  if (!F.REF_TYPES.includes(v)) throw new AppError(400, `ref_type must be one of ${F.REF_TYPES.join(', ')}`);
  return v;
};
r.get('/machines', h(async (req, res) => {
  res.json((await pool.query(`SELECT m.*, (SELECT count(*) FROM route_steps s WHERE s.machine_id=m.id)::int AS used_in_steps
                                FROM machines m ORDER BY m.line NULLS LAST, m.machine_code`)).rows);
}));
r.post('/machines', h(async (req, res) => {
  const b = req.body;
  const row = (await pool.query(
    `INSERT INTO machines (machine_code, name, line, machine_type, active, ref_type) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [need(b.machine_code, 'machine_code'), need(b.name, 'name'), clean(b.line), clean(b.machine_type), b.active !== false, refType(b.ref_type)])).rows[0];
  res.status(201).json(row);
}));
r.put('/machines/:id', h(async (req, res) => {
  const b = req.body;
  const row = (await pool.query(
    `UPDATE machines SET machine_code=$2, name=$3, line=$4, machine_type=$5, active=$6, ref_type=$7 WHERE id=$1 RETURNING *`,
    [req.params.id, need(b.machine_code, 'machine_code'), need(b.name, 'name'), clean(b.line), clean(b.machine_type), b.active !== false, refType(b.ref_type)])).rows[0];
  if (!row) throw new AppError(404, 'Machine not found');
  res.json(row);
}));
r.delete('/machines/:id', h(async (req, res) => {
  const used = await pool.query('SELECT 1 FROM route_steps WHERE machine_id=$1 LIMIT 1', [req.params.id]);
  if (used.rowCount) throw new AppError(409, 'Machine is used in a route; remove it from routes or deactivate it instead');
  const hist = await pool.query('SELECT 1 FROM machine_events WHERE machine_id=$1 UNION ALL SELECT 1 FROM unit_history WHERE machine_id=$1 LIMIT 1', [req.params.id]);
  if (hist.rowCount) throw new AppError(409, 'Machine has production history; deactivate it instead');
  await pool.query('DELETE FROM machines WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

/* ---------------- Routes ---------------- */
async function routesWithSteps(where = '', args = []) {
  const routes = (await pool.query(
    `SELECT r.*, (SELECT count(*) FROM boards b WHERE b.route_id=r.id)::int AS boards_count,
            (SELECT string_agg(name, ', ') FROM models mo WHERE mo.route_id=r.id) AS models
       FROM routes r ${where} ORDER BY r.name`, args)).rows;
  const steps = (await pool.query(
    `SELECT rs.route_id, rs.seq, rs.step_name, rs.is_mapping, rs.machine_id, m.machine_code, m.name AS machine_name, m.line, m.ref_type
       FROM route_steps rs JOIN machines m ON m.id=rs.machine_id ORDER BY rs.route_id, rs.seq`)).rows;
  routes.forEach(rt => { rt.steps = steps.filter(s => s.route_id === rt.id); rt.locked = rt.boards_count > 0; });
  return routes;
}
async function writeSteps(c, routeId, steps) {
  if (!Array.isArray(steps) || !steps.length) throw new AppError(400, 'A route needs at least one step');
  if (steps.filter(s => s.is_mapping).length > 1) throw new AppError(400, 'Only one step can be the mapping stage');
  await c.query('DELETE FROM route_steps WHERE route_id=$1', [routeId]);
  let seq = 0;
  for (const s of steps) {
    const m = (await c.query('SELECT id FROM machines WHERE id=$1', [s.machine_id])).rows[0];
    if (!m) throw new AppError(400, `Unknown machine id ${s.machine_id}`);
    await c.query('INSERT INTO route_steps (route_id, seq, machine_id, step_name, is_mapping) VALUES ($1,$2,$3,$4,$5)', [routeId, ++seq, m.id, clean(s.step_name), !!s.is_mapping]);
  }
}
r.get('/routes', h(async (req, res) => res.json(await routesWithSteps())));
r.post('/routes', h(async (req, res) => {
  const b = req.body;
  const id = await tx(async (c) => {
    const rt = (await c.query('INSERT INTO routes (name, description) VALUES ($1,$2) RETURNING id', [need(b.name, 'name'), clean(b.description)])).rows[0];
    await writeSteps(c, rt.id, b.steps);
    return rt.id;
  });
  res.status(201).json((await routesWithSteps('WHERE r.id=$1', [id]))[0]);
}));
r.put('/routes/:id', h(async (req, res) => {
  const b = req.body;
  await tx(async (c) => {
    const rt = (await c.query('UPDATE routes SET name=$2, description=$3 WHERE id=$1 RETURNING id', [req.params.id, need(b.name, 'name'), clean(b.description)])).rows[0];
    if (!rt) throw new AppError(404, 'Route not found');
    if (b.steps) {
      const used = (await c.query('SELECT count(*)::int n FROM boards WHERE route_id=$1', [rt.id])).rows[0].n;
      const cur = (await c.query('SELECT machine_id, step_name, is_mapping FROM route_steps WHERE route_id=$1 ORDER BY seq', [rt.id])).rows;
      const same = cur.length === b.steps.length && cur.every((s, i) => +s.machine_id === +b.steps[i].machine_id && s.is_mapping === !!b.steps[i].is_mapping);
      if (used && !same) throw new AppError(409, `Route is in use by ${used} board(s); its sequence and mapping stage are locked. Clone it to make a new version.`);
      await writeSteps(c, rt.id, b.steps);
    }
  });
  res.json((await routesWithSteps('WHERE r.id=$1', [req.params.id]))[0]);
}));
r.post('/routes/:id/clone', h(async (req, res) => {
  const id = await tx(async (c) => {
    const src = (await c.query('SELECT * FROM routes WHERE id=$1', [req.params.id])).rows[0];
    if (!src) throw new AppError(404, 'Route not found');
    let name = clean(req.body.name) || `${src.name} (copy)`;
    for (let i = 2; (await c.query('SELECT 1 FROM routes WHERE name=$1', [name])).rowCount; i++) name = `${src.name} (copy ${i})`;
    const rt = (await c.query('INSERT INTO routes (name, description) VALUES ($1,$2) RETURNING id', [name, src.description])).rows[0];
    await c.query('INSERT INTO route_steps (route_id, seq, machine_id, step_name, is_mapping) SELECT $2, seq, machine_id, step_name, is_mapping FROM route_steps WHERE route_id=$1', [src.id, rt.id]);
    return rt.id;
  });
  res.status(201).json((await routesWithSteps('WHERE r.id=$1', [id]))[0]);
}));
r.delete('/routes/:id', h(async (req, res) => {
  const used = await pool.query('SELECT 1 FROM boards WHERE route_id=$1 UNION ALL SELECT 1 FROM models WHERE route_id=$1 LIMIT 1', [req.params.id]);
  if (used.rowCount) throw new AppError(409, 'Route is assigned to a model or used by boards');
  await pool.query('DELETE FROM routes WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

/* ---------------- Models ---------------- */
r.get('/models', h(async (req, res) => {
  res.json((await pool.query(
    `SELECT mo.*, r.name AS route_name,
            (SELECT count(*) FROM boards b WHERE b.model_id=mo.id)::int AS boards_count,
            (SELECT count(*) FROM route_steps s WHERE s.route_id=mo.route_id)::int AS steps_count
       FROM models mo LEFT JOIN routes r ON r.id=mo.route_id ORDER BY mo.name`)).rows);
}));
const modelArgs = (b) => [need(b.name, 'name'), clean(b.description), b.pcbs_per_panel ? +b.pcbs_per_panel : null, b.route_id ? +b.route_id : null];
r.post('/models', h(async (req, res) => {
  res.status(201).json((await pool.query(
    'INSERT INTO models (name, description, pcbs_per_panel, route_id) VALUES ($1,$2,$3,$4) RETURNING *', modelArgs(req.body))).rows[0]);
}));
r.put('/models/:id', h(async (req, res) => {
  const row = (await pool.query(
    'UPDATE models SET name=$2, description=$3, pcbs_per_panel=$4, route_id=$5 WHERE id=$1 RETURNING *', [req.params.id, ...modelArgs(req.body)])).rows[0];
  if (!row) throw new AppError(404, 'Model not found');
  res.json(row);
}));
r.delete('/models/:id', h(async (req, res) => {
  if ((await pool.query('SELECT 1 FROM boards WHERE model_id=$1 LIMIT 1', [req.params.id])).rowCount)
    throw new AppError(409, 'Model has boards; it cannot be deleted');
  await pool.query('DELETE FROM models WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

/* ---------------- Lines (running model, used for products seen before mapping) ---------------- */
r.get('/lines', h(async (req, res) => {
  res.json((await pool.query(
    `SELECT n.name, l.running_model_id, mo.name AS running_model, l.updated_at,
            (SELECT count(*) FROM machines m WHERE m.line=n.name)::int AS machines
       FROM (SELECT DISTINCT line AS name FROM machines WHERE line IS NOT NULL UNION SELECT name FROM lines) n
       LEFT JOIN lines l ON l.name=n.name LEFT JOIN models mo ON mo.id=l.running_model_id ORDER BY n.name`)).rows);
}));
r.put('/lines/:name', h(async (req, res) => {
  const name = need(req.params.name, 'line');
  const model = req.body.running_model_id ? +req.body.running_model_id : null;
  await pool.query(
    `INSERT INTO lines (name, running_model_id, updated_at) VALUES ($1,$2,now())
     ON CONFLICT (name) DO UPDATE SET running_model_id=EXCLUDED.running_model_id, updated_at=now()`, [name, model]);
  res.json({ ok: true });
}));

/* ---------------- Mapping (board id <-> union barcode <-> PCB barcodes) ---------------- */
// With machine_id: the mapping-stage machine reports mapping + its stage result (default PASS).
// Without machine_id: manual mapping (identity link only, no stage result).
r.post('/mapping', h(async (req, res) => {
  const b = req.body || {};
  if (b.machine_id) {
    const out = await F.processMachineData({ ...b, barcode_array: b.pcb_barcodes ?? b.barcode_array ?? b.barcodes }, { forceMapping: true });
    if (out.body.accepted || out.body.units) {
      const f = out.body.board_id && await F.findBoard(pool, out.body.board_id);
      if (f) out.body.mapping = await mappingOf(f.board.id);
    }
    return res.status(out.status).json(out.body);
  }
  const out = await tx(c => F.mapBoard(c, {
    board_id: b.board_id, union_barcode: b.union_barcode, pcb_barcodes: b.pcb_barcodes ?? b.barcode_array ?? b.barcodes, model: b.model ?? b.model_id, user: b.user,
  }));
  res.status(out.created ? 201 : 200).json(await mappingOf(out.board_pk));
}));
async function mappingOf(boardPk) {
  const b = (await pool.query(
    `SELECT b.id, b.board_id, b.union_barcode, b.mapped, b.status, mo.name AS model, b.created_at FROM boards b JOIN models mo ON mo.id=b.model_id WHERE b.id=$1`, [boardPk])).rows[0];
  b.pcb_barcodes = (await pool.query('SELECT barcode FROM pcbs WHERE board_pk=$1 ORDER BY position, id', [boardPk])).rows.map(x => x.barcode);
  return b;
}
r.get('/mapping/:key', h(async (req, res) => {
  const f = await F.findBoard(pool, req.params.key);
  if (!f) throw new AppError(404, 'Not found');
  res.json({ matched_by: f.matchedBy, ...(await mappingOf(f.board.id)) });
}));

/* ---------------- Machine interface ---------------- */
r.post('/machine-data', h(async (req, res) => {
  const out = await F.processMachineData(req.body);
  res.status(out.status).json(out.body);
}));
const check = h(async (req, res) => { const out = await F.checkMachine({ ...req.query, ...(req.body || {}) }); res.status(out.status).json(out.body); });
r.get('/machine-check', check);
r.post('/machine-check', check);

/* ---------------- Holds dashboard ---------------- */
r.get('/holds', h(async (req, res) => {
  const rows = (await pool.query(
    `SELECT 'pcb' AS type, p.id, p.barcode AS unit, p.position, b.id AS board_pk, b.board_id, b.union_barcode, b.mapped, mo.name AS model,
            p.last_passed_seq, p.hold_type, p.hold_reason, p.hold_seq, p.hold_since, b.route_id
       FROM pcbs p JOIN boards b ON b.id=p.board_pk JOIN models mo ON mo.id=b.model_id WHERE p.status='BLOCKED'
     UNION ALL
     SELECT 'board', b.id, COALESCE(b.board_id, b.union_barcode), NULL, b.id, b.board_id, b.union_barcode, b.mapped, mo.name,
            b.last_passed_seq, b.hold_type, b.hold_reason, b.hold_seq, b.hold_since, b.route_id
       FROM boards b JOIN models mo ON mo.id=b.model_id
      WHERE b.status='BLOCKED' AND NOT EXISTS (SELECT 1 FROM pcbs p WHERE p.board_pk=b.id)
     ORDER BY hold_since DESC NULLS LAST, board_pk, position`)).rows;
  const steps = (await pool.query(
    `SELECT rs.route_id, rs.seq, rs.is_mapping, m.machine_code, m.name FROM route_steps rs JOIN machines m ON m.id=rs.machine_id`)).rows;
  // machine whose data caused / last touched the hold (latest machine result per unit)
  const last = (await pool.query(
    `SELECT DISTINCT ON (hh.board_pk, hh.pcb_id) hh.id, hh.board_pk, hh.pcb_id, m.machine_code
       FROM unit_history hh JOIN machines m ON m.id=hh.machine_id
      WHERE hh.event_id IS NOT NULL AND hh.board_pk = ANY($1)
      ORDER BY hh.board_pk, hh.pcb_id, hh.id DESC`, [[...new Set(rows.map(x => x.board_pk))]])).rows;
  rows.forEach(x => {
    const own = last.find(l => l.board_pk === x.board_pk && l.pcb_id === (x.type === 'pcb' ? x.id : null));
    const panel = last.find(l => l.board_pk === x.board_pk && l.pcb_id === null);
    const newest = [own, panel].filter(Boolean).sort((a, b) => Number(b.id) - Number(a.id))[0];
    x.reported_by = newest ? newest.machine_code : null;
    const s = steps.find(s => s.route_id === x.route_id && s.seq === x.hold_seq);
    x.hold_machine = s ? s.machine_code : null;
    x.pending_step = s ? `${s.seq}. ${s.machine_code} (${s.name})${s.is_mapping ? ' - mapping' : ''}` : null;
    x.total_steps = steps.filter(s => s.route_id === x.route_id).length;
    x.board_label = x.board_id || x.union_barcode || `unmapped PCBs #${x.board_pk}`;
  });
  res.json(rows);
}));
r.post('/holds/action', h(async (req, res) => res.json(await F.supervisorAction(req.body))));

/* ---------------- Boards / WIP ---------------- */
r.get('/boards', h(async (req, res) => {
  const args = [], where = [];
  if (req.query.status) { args.push(req.query.status); where.push(`b.status=$${args.length}`); }
  if (req.query.model) { args.push(req.query.model); where.push(`b.model_id=$${args.length}`); }
  if (req.query.mapped === 'true' || req.query.mapped === 'false') { args.push(req.query.mapped === 'true'); where.push(`b.mapped=$${args.length}`); }
  if (req.query.q) {
    args.push(`%${req.query.q}%`);
    where.push(`(b.board_id ILIKE $${args.length} OR b.union_barcode ILIKE $${args.length} OR EXISTS (SELECT 1 FROM pcbs p WHERE p.board_pk=b.id AND p.barcode ILIKE $${args.length}))`);
  }
  res.json((await pool.query(
    `SELECT b.id, b.board_id, b.union_barcode, b.mapped, b.status, b.last_passed_seq, b.updated_at, mo.name AS model,
            (SELECT min(barcode) FROM pcbs p WHERE p.board_pk=b.id) AS first_pcb,
            (SELECT count(*) FROM pcbs p WHERE p.board_pk=b.id)::int AS pcbs,
            (SELECT count(*) FROM route_steps s WHERE s.route_id=b.route_id)::int AS total_steps
       FROM boards b JOIN models mo ON mo.id=b.model_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY b.updated_at DESC LIMIT 500`, args)).rows);
}));

/* ---------------- Tracking ---------------- */
r.get('/track', h(async (req, res) => {
  const q = need(req.query.q, 'q');
  const f = await F.findBoard(pool, q);
  if (!f) throw new AppError(404, `No board, union barcode or PCB barcode "${q}" found`);
  const board = (await pool.query(
    `SELECT b.*, mo.name AS model, mo.pcbs_per_panel, r.name AS route_name FROM boards b
       JOIN models mo ON mo.id=b.model_id LEFT JOIN routes r ON r.id=b.route_id WHERE b.id=$1`, [f.board.id])).rows[0];
  const steps = await F.getRouteSteps(pool, board.route_id);
  const pcbs = (await pool.query('SELECT * FROM pcbs WHERE board_pk=$1 ORDER BY position, id', [board.id])).rows;
  const history = (await pool.query(
    `SELECT hh.*, m.machine_code, m.name AS machine_name, p.barcode AS pcb_barcode, e.line
       FROM unit_history hh LEFT JOIN machines m ON m.id=hh.machine_id LEFT JOIN pcbs p ON p.id=hh.pcb_id
       LEFT JOIN machine_events e ON e.id=hh.event_id
      WHERE hh.board_pk=$1 ORDER BY COALESCE(hh.event_time, hh.created_at), hh.id`, [board.id])).rows;

  const units = pcbs.length ? pcbs.map(p => ({ ...p, kind: 'pcb', label: p.barcode }))
    : [{ ...board, kind: 'board', label: F.recLabel(board) }];
  for (const u of units) {
    const mine = history.filter(x => x.pcb_id == null || (u.kind === 'pcb' && x.pcb_id === u.id));
    const next = F.nextStep(u, board, steps);
    u.cells = steps.map(s => {
      const at = mine.filter(x => x.step_seq === s.seq && ['PASS', 'FAIL', 'MANUAL_APPROVE', 'RESULT_MODIFIED'].includes(x.action));
      const last = at[at.length - 1];
      const resOf = (x) => (x.action === 'RESULT_MODIFIED' ? x.result : x.action === 'FAIL' ? 'FAIL' : 'PASS');
      const fails = at.filter(x => resOf(x) === 'FAIL').length;
      let state;
      if (u.passed_steps.includes(s.seq)) state = last && last.action === 'MANUAL_APPROVE' ? 'APPROVED' : last && last.action === 'RESULT_MODIFIED' ? 'MODIFIED' : 'PASSED';
      else if (next && s.seq === next.seq) state = u.status === 'BLOCKED' ? (u.hold_type === 'FAIL' ? 'FAILED' : 'BLOCKED') : 'NEXT';
      else if (last && resOf(last) === 'FAIL') state = 'FAILED';
      else if (!F.visible(s, board, u)) state = 'DEFERRED';
      else state = 'PENDING';
      return { seq: s.seq, state, fails, attempts: at.length, modified: last && last.action === 'RESULT_MODIFIED',
        at: last ? (last.event_time || last.created_at) : null, by: last ? last.user_name : null };
    });
    u.current = !steps.length ? '-' : next ? `Step ${next.seq}: ${next.machine_code}${next.is_mapping ? ' (mapping)' : ''}` : 'Completed';
  }
  const union = steps.map((s, i) => {
    const cells = units.map(u => u.cells[i].state);
    const cnt = (k) => cells.filter(x => k.includes(x)).length;
    return { seq: s.seq, total: units.length, passed: cnt(['PASSED', 'APPROVED', 'MODIFIED']), approved: cnt(['APPROVED']), failed: cnt(['FAILED']),
      blocked: cnt(['BLOCKED']), next: cnt(['NEXT']), pending: cnt(['PENDING']), deferred: cnt(['DEFERRED']) };
  });
  res.json({
    query: q, matched_by: f.matchedBy, highlight_pcb_id: f.pcbId || null,
    board: { id: board.id, board_id: board.board_id, union_barcode: board.union_barcode, mapped: board.mapped, model: board.model, route_name: board.route_name,
      status: board.status, passed_count: board.passed_steps.length, hold_reason: board.hold_reason, created_at: board.created_at, updated_at: board.updated_at },
    steps,
    units: units.map(u => ({ id: u.id, type: u.kind, label: u.label, position: u.position, status: u.status, passed_count: u.passed_steps.length,
      hold_type: u.hold_type, hold_reason: u.hold_reason, current: u.current, cells: u.cells })),
    union,
    history: history.map(x => ({ at: x.event_time || x.created_at, action: x.action, step_seq: x.step_seq, machine: x.machine_code, machine_name: x.machine_name,
      line: x.line, unit: x.pcb_barcode || (x.pcb_id ? '?' : 'Whole panel'), message: x.message, user: x.user_name, event_id: x.event_id,
      superseded: x.superseded, result: x.result })),
  });
}));

/* ---------------- Login ---------------- */
r.post('/auth/login', h(async (req, res) => res.json(await A.login(req.body.username, req.body.password))));
r.post('/auth/logout', h(async (req, res) => {
  if (req.token) await pool.query('DELETE FROM sessions WHERE token=$1', [req.token]);
  res.json({ ok: true });
}));
r.get('/auth/me', A.requireLogin, (req, res) => res.json(req.user));
r.post('/auth/password', A.requireLogin, h(async (req, res) => {
  const u = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id])).rows[0];
  if (!A.checkPassword(req.body.old_password || '', u.password_hash)) throw new AppError(400, 'Current password is wrong');
  if (String(req.body.new_password || '').length < 6) throw new AppError(400, 'New password must have at least 6 characters');
  await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.user.id, A.hashPassword(req.body.new_password)]);
  res.json({ ok: true });
}));

/* ---------------- Admin: users & privileges ---------------- */
r.get('/admin/users', A.requireAdmin, h(async (req, res) => {
  res.json((await pool.query('SELECT * FROM users ORDER BY username')).rows.map(u => ({ ...A.publicUser(u), can_modify_results: u.can_modify_results, created_at: u.created_at })));
}));
r.post('/admin/users', A.requireAdmin, h(async (req, res) => {
  const b = req.body;
  if (String(b.password || '').length < 6) throw new AppError(400, 'Password must have at least 6 characters');
  const role = b.role === 'ADMIN' ? 'ADMIN' : 'USER';
  const u = (await pool.query(
    'INSERT INTO users (username, full_name, password_hash, role, can_modify_results, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [need(b.username, 'username'), clean(b.full_name), A.hashPassword(b.password), role, !!b.can_modify_results, b.active !== false])).rows[0];
  res.status(201).json(A.publicUser(u));
}));
r.put('/admin/users/:id', A.requireAdmin, h(async (req, res) => {
  const b = req.body;
  const id = +req.params.id;
  const role = b.role === 'ADMIN' ? 'ADMIN' : 'USER';
  if (id === req.user.id && (role !== 'ADMIN' || b.active === false)) throw new AppError(400, 'You cannot remove your own admin role or deactivate yourself');
  const u = (await pool.query(
    'UPDATE users SET full_name=$2, role=$3, can_modify_results=$4, active=$5 WHERE id=$1 RETURNING *',
    [id, clean(b.full_name), role, !!b.can_modify_results, b.active !== false])).rows[0];
  if (!u) throw new AppError(404, 'User not found');
  if (b.password) {
    if (String(b.password).length < 6) throw new AppError(400, 'Password must have at least 6 characters');
    await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [id, A.hashPassword(b.password)]);
  }
  if (b.active === false) await pool.query('DELETE FROM sessions WHERE user_id=$1', [id]);
  res.json(A.publicUser(u));
}));

/* ---------------- Admin: modify PASS / FAIL results ---------------- */
r.post('/admin/results', A.requireModify, h(async (req, res) => res.json(await F.modifyResults(req.body, req.user))));
r.get('/admin/results/log', A.requireModify, h(async (req, res) => {
  res.json((await pool.query(
    `SELECT hh.created_at, hh.step_seq, hh.result, hh.message, hh.user_name, m.machine_code, p.barcode AS pcb_barcode,
            COALESCE(b.board_id, b.union_barcode) AS board
       FROM unit_history hh JOIN boards b ON b.id=hh.board_pk LEFT JOIN pcbs p ON p.id=hh.pcb_id LEFT JOIN machines m ON m.id=hh.machine_id
      WHERE hh.action='RESULT_MODIFIED' ORDER BY hh.id DESC LIMIT 300`)).rows);
}));

/* ---------------- Events & stats ---------------- */
r.get('/events', h(async (req, res) => {
  const args = [], where = [];
  if (req.query.machine) { args.push(req.query.machine); where.push(`machine_code=$${args.length}`); }
  if (req.query.accepted === 'true' || req.query.accepted === 'false') { args.push(req.query.accepted === 'true'); where.push(`accepted=$${args.length}`); }
  if (req.query.q) { args.push(`%${req.query.q}%`); where.push(`(board_id ILIKE $${args.length} OR barcode ILIKE $${args.length} OR barcodes::text ILIKE $${args.length})`); }
  args.push(Math.min(+req.query.limit || 200, 1000));
  res.json((await pool.query(
    `SELECT id, received_at, event_time, machine_code, line, model, board_id, barcode, barcodes, result, accepted, message
       FROM machine_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT $${args.length}`, args)).rows);
}));
r.get('/stats', h(async (req, res) => {
  const q = async (s) => (await pool.query(s)).rows[0];
  res.json({
    boards: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status='COMPLETED')::int completed,
                            count(*) FILTER (WHERE status='BLOCKED')::int blocked, count(*) FILTER (WHERE status IN ('NEW','IN_PROCESS'))::int wip FROM boards`),
    pcbs: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status='BLOCKED')::int blocked, count(*) FILTER (WHERE status='COMPLETED')::int completed FROM pcbs`),
    holds: await q(`SELECT count(*) FILTER (WHERE hold_type='FAIL')::int fail, count(*) FILTER (WHERE hold_type='NOT_TESTED')::int not_tested,
                           count(*) FILTER (WHERE hold_type='WRONG_MACHINE')::int wrong_machine
                      FROM (SELECT hold_type FROM pcbs WHERE status='BLOCKED'
                            UNION ALL SELECT hold_type FROM boards b WHERE status='BLOCKED' AND NOT EXISTS (SELECT 1 FROM pcbs p WHERE p.board_pk=b.id)) x`),
    events_today: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE NOT accepted)::int rejected,
                                  count(*) FILTER (WHERE result='FAIL')::int failed FROM machine_events WHERE received_at >= date_trunc('day', now())`),
    masters: await q(`SELECT (SELECT count(*) FROM machines)::int machines, (SELECT count(*) FROM routes)::int routes, (SELECT count(*) FROM models)::int models`),
  });
}));

module.exports = r;
