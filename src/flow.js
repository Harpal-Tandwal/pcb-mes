// Core movement-control engine: identification, mapping, route enforcement, holds.
//
// Terminology
//   record  = a row in `boards`: one physical panel. Before mapping it may be known only by
//             a board id, only by a union barcode, or only by some PCB barcodes.
//   unit    = what progress is tracked on: each PCB of a record, or the record itself if it has no PCBs.
//   mapping = linking board id + union barcode + PCB barcodes into one record (done at the route's
//             mapping stage). Records created earlier under each identifier are merged into it.
//
// Before mapping a unit can only be checked against stages that use an identifier it has
// (see visible()). The others are checked when it is mapped: everything becomes required.
const { tx } = require('./db');

class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const REF_TYPES = ['BOARD_ID', 'UNION_BARCODE', 'BOTH', 'ALL', 'PCB_BARCODE'];
const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const cleanList = (a) => {
  if (a == null) return [];
  if (typeof a === 'string') a = a.split(/[\s,;]+/);
  if (!Array.isArray(a)) throw new AppError(400, 'barcode array must be an array');
  return [...new Set(a.map(clean).filter(Boolean))];
};
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0] || null;
const recLabel = (r) => r.board_id || r.union_barcode || `record #${r.id}`;
const sortNums = (a) => [...new Set(a)].sort((x, y) => x - y);

async function getRouteSteps(c, routeId) {
  if (!routeId) return [];
  const r = await c.query(
    `SELECT rs.seq, rs.step_name, rs.is_mapping, rs.machine_id, m.machine_code, m.name AS machine_name, m.line, m.ref_type
       FROM route_steps rs JOIN machines m ON m.id = rs.machine_id
      WHERE rs.route_id = $1 ORDER BY rs.seq`, [routeId]);
  return r.rows;
}

async function findModel(c, model) {
  if (model == null || model === '') return null;
  return /^\d+$/.test(String(model))
    ? one(c, 'SELECT * FROM models WHERE id=$1 OR name=$2 ORDER BY (id=$1) DESC LIMIT 1', [+model, String(model)])
    : one(c, 'SELECT * FROM models WHERE lower(name)=lower($1)', [String(model)]);
}

/** Locate a record by board id, union barcode or PCB barcode. */
async function findBoard(c, key, lock = false) {
  key = clean(key);
  if (!key) return null;
  const f = lock ? 'FOR UPDATE' : '';
  let b = await one(c, `SELECT * FROM boards WHERE board_id=$1 ${f}`, [key]);
  if (b) return { board: b, matchedBy: 'board_id' };
  b = await one(c, `SELECT * FROM boards WHERE union_barcode=$1 ${f}`, [key]);
  if (b) return { board: b, matchedBy: 'union_barcode' };
  const p = await one(c, 'SELECT board_pk, id FROM pcbs WHERE barcode=$1', [key]);
  if (p) return { board: await one(c, `SELECT * FROM boards WHERE id=$1 ${f}`, [p.board_pk]), matchedBy: 'pcb_barcode', pcbId: p.id };
  return null;
}

/* ---------------- route rules ---------------- */

/** Is `step` checkable for `unit` of record `rec` yet? */
function visible(step, rec, unit) {
  if (rec.mapped || step.is_mapping) return true;
  switch (step.ref_type) {
    case 'BOARD_ID': return !!rec.board_id;
    case 'UNION_BARCODE': return !!rec.union_barcode;
    case 'BOTH': return !!(rec.board_id || rec.union_barcode);
    case 'ALL': return !!(rec.board_id || rec.union_barcode) || unit.kind === 'pcb';
    case 'PCB_BARCODE': return unit.kind === 'pcb';
    default: return true;
  }
}
const requiredSteps = (unit, rec, steps) => steps.filter(s => visible(s, rec, unit));
const nextStep = (unit, rec, steps, passed = unit.passed_steps || []) => requiredSteps(unit, rec, steps).find(s => !passed.includes(s.seq));

function computeStatus(unit, rec, steps) {
  if (unit.status === 'BLOCKED') return 'BLOCKED';
  if (!steps.length) return 'NEW';
  if (!nextStep(unit, rec, steps)) return 'COMPLETED';
  return (unit.passed_steps || []).length ? 'IN_PROCESS' : 'NEW';
}

/**
 * Pure decision for one unit when machine `machineId` reports `result` (PASS/FAIL; null = check only).
 * Returns { code, accepted, action, step, message, state? } (state undefined = unchanged).
 */
function evaluate(unit, rec, steps, machineId, result) {
  const passed = unit.passed_steps || [];
  const keepHold = unit.status === 'BLOCKED';
  const cleared = { hold_type: null, hold_seq: null, hold_reason: null, hold_since: null };
  // an existing FAIL hold is kept; a not-tested / wrong-machine hold is re-pointed when the pending stage moved (e.g. after mapping)
  const block = (type, seq, reason) => {
    if (keepHold && (unit.hold_type === 'FAIL' || unit.hold_seq === seq)) return undefined;
    return { passed_steps: passed, status: 'BLOCKED', hold_type: keepHold ? unit.hold_type : type, hold_seq: seq, hold_reason: reason,
      hold_since: keepHold ? unit.hold_since : new Date() };
  };

  if (!steps.length) return { code: 'NO_ROUTE', accepted: false, action: 'REJECT', message: 'No route assigned to this model' };
  const expected = nextStep(unit, rec, steps);

  if (expected && expected.machine_id === machineId) {
    if (result == null) return { code: 'OK', accepted: true, step: expected, message: `Allowed at step ${expected.seq}` };
    if (result === 'PASS') {
      const np = sortNums([...passed, expected.seq]);
      const nx = nextStep(unit, rec, steps, np);
      const physicalNext = nx && steps.find(s => s.seq > expected.seq && !np.includes(s.seq));
      return {
        code: 'PASS', accepted: true, action: 'PASS', step: expected,
        message: nx ? `Passed step ${expected.seq}; next: ${(physicalNext || nx).machine_code}` : `Passed step ${expected.seq}; route completed`,
        state: { passed_steps: np, status: nx ? 'IN_PROCESS' : 'COMPLETED', ...cleared },
      };
    }
    const why = `Failed at step ${expected.seq} (${expected.machine_code})`;
    return { code: 'FAIL', accepted: true, action: 'FAIL', step: expected, message: why + ' - blocked',
      state: { passed_steps: passed, status: 'BLOCKED', hold_type: 'FAIL', hold_seq: expected.seq, hold_reason: why, hold_since: new Date() } };
  }

  const mine = steps.filter(s => s.machine_id === machineId);
  if (!mine.length && !expected) return { code: 'WRONG_MACHINE', accepted: false, action: 'REJECT', message: 'Machine is not in the route (route already completed)' };
  if (!mine.length) {
    const why = `Tested on a machine that is not in the route; expected step ${expected.seq} (${expected.machine_code})`;
    return { code: 'WRONG_MACHINE', accepted: false, action: 'REJECT', step: expected, message: why,
      state: result == null ? undefined : block('WRONG_MACHINE', expected.seq, why) };
  }
  const mc = mine[0].machine_code;
  const here = expected && mine.find(s => !passed.includes(s.seq) && s.seq > expected.seq);
  if (here) {
    // ESCAPE: the product reached this stage without passing every earlier stage
    const escaped = requiredSteps(unit, rec, steps).filter(s => s.seq < here.seq && !passed.includes(s.seq)).map(s => ({
      seq: s.seq, machine: s.machine_code, mapping: !!s.is_mapping,
      status: unit.status === 'BLOCKED' && unit.hold_type === 'FAIL' && unit.hold_seq === s.seq ? 'FAILED' : 'NOT_TESTED',
    }));
    const list = escaped.map(e => `${e.seq} ${e.machine}${e.mapping ? ' [mapping]' : ''} (${e.status === 'FAILED' ? 'failed' : 'not tested'})`).join(', ');
    const why = `Escape at ${mc} (step ${here.seq}): skipped ${list}`;
    const anyFail = escaped.some(e => e.status === 'FAILED');
    return { code: anyFail ? 'ESCAPE_FAILED' : 'ESCAPE_NOT_TESTED', accepted: false, action: 'REJECT', step: expected, escaped, message: why,
      state: result == null ? undefined : block('NOT_TESTED', expected.seq, why) };
  }
  // RETEST on a stage already passed: the newest result overrides the previous one
  const redo = mine.filter(s => passed.includes(s.seq)).pop();
  if (redo) {
    if (result == null) return { code: 'RETEST', accepted: true, step: redo, message: `Retest at step ${redo.seq}: the new result will override the previous one` };
    return override(unit, rec, steps, redo, result, 'Retest');
  }
  if (!expected) return { code: 'ALREADY_COMPLETED', accepted: false, action: 'REJECT', message: 'Route already completed' };
  return { code: 'ALREADY_PASSED', accepted: false, action: 'REJECT', step: expected,
    message: `Stage ${mc} not applicable; expected step ${expected.seq} (${expected.machine_code})` };
}

/**
 * Set the result of one stage, replacing whatever was recorded before (machine retest or admin change).
 * PASS: stage counts as passed; a hold on this stage is cleared (other holds stay).
 * FAIL: stage no longer counts as passed and the unit is blocked there (an earlier hold is kept).
 */
function override(unit, rec, steps, step, result, how) {
  const passed = unit.passed_steps || [];
  const blocked = unit.status === 'BLOCKED';
  const was = passed.includes(step.seq) ? 'PASS' : (blocked && unit.hold_type === 'FAIL' && unit.hold_seq === step.seq ? 'FAIL' : 'not passed');
  if (result === 'PASS') {
    const np = sortNums([...passed, step.seq]);
    const keep = blocked && unit.hold_seq !== step.seq;
    const nx = nextStep(unit, rec, steps, np);
    return {
      code: `${how.toUpperCase().replace(/ /g, '_')}_PASS`, accepted: true, action: 'PASS', step,
      message: `${how} PASS at step ${step.seq} (${step.machine_code}), overrides previous ${was}${keep ? `; still blocked: ${unit.hold_reason}` : ''}`,
      state: keep ? { ...pick(unit), passed_steps: np }
        : { passed_steps: np, status: nx ? (np.length ? 'IN_PROCESS' : 'NEW') : 'COMPLETED', hold_type: null, hold_seq: null, hold_reason: null, hold_since: null },
    };
  }
  const np = passed.filter(s => s !== step.seq);
  const why = `${how} FAIL at step ${step.seq} (${step.machine_code}), overrides previous ${was}`;
  const keep = blocked && unit.hold_seq != null && unit.hold_seq < step.seq;
  return {
    code: `${how.toUpperCase().replace(/ /g, '_')}_FAIL`, accepted: true, action: 'FAIL', step, message: why + ' - blocked',
    state: keep ? { ...pick(unit), passed_steps: np }
      : { passed_steps: np, status: 'BLOCKED', hold_type: 'FAIL', hold_seq: step.seq, hold_reason: why, hold_since: new Date() },
  };
}
const pick = (u) => ({ passed_steps: u.passed_steps, status: u.status, hold_type: u.hold_type, hold_seq: u.hold_seq, hold_reason: u.hold_reason, hold_since: u.hold_since });

/** Mark earlier results of the same stage for this unit as overridden. */
async function supersede(c, boardPk, unit, seq) {
  await c.query(
    `UPDATE unit_history SET superseded=TRUE WHERE board_pk=$1 AND step_seq=$2 AND pcb_id IS NOT DISTINCT FROM $3
        AND action IN ('PASS','FAIL','MANUAL_APPROVE','RESULT_MODIFIED') AND NOT superseded`,
    [boardPk, seq, unit.kind === 'pcb' ? unit.id : null]);
}

/* ---------------- persistence helpers ---------------- */

async function saveUnit(c, unit, s) {
  const table = unit.kind === 'pcb' ? 'pcbs' : 'boards';
  await c.query(
    `UPDATE ${table} SET passed_steps=$2, last_passed_seq=cardinality($2::int[]), status=$3, hold_type=$4, hold_seq=$5,
            hold_reason=$6, hold_since=$7, updated_at=now() WHERE id=$1`,
    [unit.id, s.passed_steps, s.status, s.hold_type, s.hold_seq, s.hold_reason, s.hold_since]);
}

async function getUnits(c, rec, pcbIds = null) {
  const r = await c.query('SELECT * FROM pcbs WHERE board_pk=$1 ORDER BY position, id FOR UPDATE', [rec.id]);
  if (!r.rowCount) return [{ ...rec, kind: 'board', label: recLabel(rec) }];
  const rows = pcbIds ? r.rows.filter(p => pcbIds.includes(p.id)) : r.rows;
  return rows.map(p => ({ ...p, kind: 'pcb', label: p.barcode }));
}

/** Re-derive unit statuses (visibility may have changed) and aggregate PCBs up to the record. */
async function refreshBoard(c, boardPk) {
  const rec = await one(c, 'SELECT * FROM boards WHERE id=$1', [boardPk]);
  if (!rec) return;
  const steps = await getRouteSteps(c, rec.route_id);
  const pcbs = (await c.query('SELECT * FROM pcbs WHERE board_pk=$1', [boardPk])).rows;
  if (!pcbs.length) {
    const st = computeStatus({ ...rec, kind: 'board' }, rec, steps);
    await c.query('UPDATE boards SET status=$2, last_passed_seq=cardinality(passed_steps), updated_at=now() WHERE id=$1', [boardPk, st]);
    return;
  }
  for (const p of pcbs) {
    const st = computeStatus({ ...p, kind: 'pcb' }, rec, steps);
    if (st !== p.status) { await c.query('UPDATE pcbs SET status=$2 WHERE id=$1', [p.id, st]); p.status = st; }
  }
  const blocked = pcbs.filter(x => x.status === 'BLOCKED');
  const common = pcbs.map(x => x.passed_steps).reduce((a, b) => a.filter(v => b.includes(v)));
  const status = blocked.length ? 'BLOCKED' : pcbs.every(x => x.status === 'COMPLETED') ? 'COMPLETED'
    : pcbs.some(x => x.passed_steps.length) ? 'IN_PROCESS' : 'NEW';
  const h = blocked[0] || {};
  await c.query(
    `UPDATE boards SET passed_steps=$2, last_passed_seq=cardinality($2::int[]), status=$3, hold_type=$4, hold_reason=$5, hold_seq=$6,
            hold_since=$7, updated_at=now() WHERE id=$1`,
    [boardPk, common, status, h.hold_type || null,
      blocked.length ? `${blocked.length} of ${pcbs.length} PCB(s) blocked: ${h.hold_reason}` : null, h.hold_seq || null, h.hold_since || null]);
}

async function createRecord(c, { board_id = null, union_barcode = null, model_id, user }) {
  const m = await one(c, 'SELECT * FROM models WHERE id=$1', [model_id]);
  if (!m) throw new AppError(400, 'Unknown model');
  if (!m.route_id) throw new AppError(400, `Model "${m.name}" has no route assigned`);
  const rec = await one(c, 'INSERT INTO boards (board_id, union_barcode, model_id, route_id) VALUES ($1,$2,$3,$4) RETURNING *',
    [board_id, union_barcode, m.id, m.route_id]);
  await c.query(`INSERT INTO unit_history (board_pk, action, message, user_name) VALUES ($1,'REGISTERED',$2,$3)`,
    [rec.id, `First seen as ${board_id ? 'board ID ' + board_id : ''}${board_id && union_barcode ? ' + ' : ''}${union_barcode ? 'union ' + union_barcode : ''}${!board_id && !union_barcode ? 'PCB barcode(s)' : ''} (model ${m.name})`, user || null]);
  return rec;
}

/** Add new PCB barcodes to a record; they inherit the progress the whole panel already has. */
async function addPcbs(c, rec, barcodes, user) {
  if (!barcodes.length) return;
  const existing = (await c.query('SELECT position, passed_steps FROM pcbs WHERE board_pk=$1', [rec.id])).rows;
  const model = await one(c, 'SELECT * FROM models WHERE id=$1', [rec.model_id]);
  if (model.pcbs_per_panel && existing.length + barcodes.length > model.pcbs_per_panel)
    throw new AppError(400, `Model ${model.name} allows ${model.pcbs_per_panel} PCBs per panel; ${recLabel(rec)} would have ${existing.length + barcodes.length}`);
  const inherit = existing.length
    ? { passed: existing.map(x => x.passed_steps).reduce((a, b) => a.filter(v => b.includes(v))), hold: {} }
    : { passed: rec.passed_steps, hold: rec.status === 'BLOCKED' ? rec : {} };
  let pos = existing.reduce((m, p) => Math.max(m, p.position || 0), 0);
  for (const bc of barcodes) {
    const p = await one(c,
      `INSERT INTO pcbs (board_pk, barcode, position, passed_steps, last_passed_seq, status, hold_type, hold_reason, hold_seq, hold_since)
       VALUES ($1,$2,$3,$4,cardinality($4::int[]),$5,$6,$7,$8,$9) RETURNING id`,
      [rec.id, bc, ++pos, inherit.passed, inherit.hold.status || 'NEW', inherit.hold.hold_type || null, inherit.hold.hold_reason || null,
        inherit.hold.hold_seq || null, inherit.hold.hold_since || null]);
    await c.query(`INSERT INTO unit_history (board_pk, pcb_id, action, message, user_name) VALUES ($1,$2,'MAPPED',$3,$4)`,
      [rec.id, p.id, `PCB added to ${recLabel(rec)}`, user || null]);
  }
}

/** Merge `others` into `target`: PCBs, history and progress move; board-level progress applies to every PCB. */
async function mergeInto(c, target, others, user) {
  if (!others.length) return;
  const recs = [target, ...others];
  const counts = {};
  for (const r of recs) counts[r.id] = (await one(c, 'SELECT count(*)::int n FROM pcbs WHERE board_pk=$1', [r.id])).n;
  const boardLevel = recs.filter(r => !counts[r.id]);
  const blPassed = sortNums(boardLevel.flatMap(r => r.passed_steps));
  const blHold = boardLevel.find(r => r.status === 'BLOCKED');
  for (const o of others) {
    await c.query('UPDATE pcbs SET board_pk=$1 WHERE board_pk=$2', [target.id, o.id]);
    await c.query('UPDATE unit_history SET board_pk=$1 WHERE board_pk=$2', [target.id, o.id]);
    await c.query('UPDATE machine_events SET board_pk=$1 WHERE board_pk=$2', [target.id, o.id]);
  }
  if (recs.some(r => counts[r.id])) {
    await c.query(`UPDATE pcbs SET passed_steps = ARRAY(SELECT DISTINCT unnest(passed_steps || $2::int[]) ORDER BY 1),
                          last_passed_seq = cardinality(ARRAY(SELECT DISTINCT unnest(passed_steps || $2::int[]))) WHERE board_pk=$1`,
      [target.id, blPassed]);
    if (blHold) await c.query(
      `UPDATE pcbs SET status='BLOCKED', hold_type=$2, hold_reason=$3, hold_seq=$4, hold_since=$5 WHERE board_pk=$1 AND status<>'BLOCKED'`,
      [target.id, blHold.hold_type, blHold.hold_reason, blHold.hold_seq, blHold.hold_since]);
  } else {
    const h = blHold || {};
    await c.query(`UPDATE boards SET passed_steps=$2, status=$3, hold_type=$4, hold_reason=$5, hold_seq=$6, hold_since=$7 WHERE id=$1`,
      [target.id, blPassed, blHold ? 'BLOCKED' : target.status, h.hold_type || null, h.hold_reason || null, h.hold_seq || null, h.hold_since || null]);
  }
  await c.query('DELETE FROM boards WHERE id = ANY($1)', [others.map(o => o.id)]);
  await c.query(`INSERT INTO unit_history (board_pk, action, message, user_name) VALUES ($1,'MERGED',$2,$3)`,
    [target.id, `Linked earlier records: ${others.map(o => recLabel(o) + (counts[o.id] ? ` (${counts[o.id]} PCB)` : '')).join(', ')}`, user || null]);
}

/**
 * Link identifiers into one record, merging any records already known under them.
 * mapping=true marks the record as mapped (full route becomes enforceable).
 * Returns the record.
 */
async function linkRecords(c, { board_id, union_barcode, pcb_barcodes, model_id, mapping, user, noNewPcbsIfMapped }) {
  board_id = clean(board_id);
  union_barcode = clean(union_barcode);
  const pcbsIn = cleanList(pcb_barcodes);
  if (mapping && !board_id) throw new AppError(400, 'board_id is required for mapping');
  if (union_barcode && pcbsIn.includes(union_barcode)) throw new AppError(400, 'Union barcode cannot also be a PCB barcode');
  if (union_barcode && await one(c, 'SELECT 1 FROM pcbs WHERE barcode=$1', [union_barcode]))
    throw new AppError(409, `${union_barcode} is already registered as a PCB barcode`);
  if (pcbsIn.length) {
    const u = await one(c, 'SELECT union_barcode FROM boards WHERE union_barcode = ANY($1) LIMIT 1', [pcbsIn]);
    if (u) throw new AppError(409, `${u.union_barcode} is already registered as a union barcode`);
  }

  const found = new Map();
  const put = (r, via) => { if (r && !found.has(r.id)) found.set(r.id, { r, via }); };
  put(board_id && await one(c, 'SELECT * FROM boards WHERE board_id=$1 FOR UPDATE', [board_id]), `board ID ${board_id}`);
  put(union_barcode && await one(c, 'SELECT * FROM boards WHERE union_barcode=$1 FOR UPDATE', [union_barcode]), `union barcode ${union_barcode}`);
  const known = pcbsIn.length ? (await c.query('SELECT barcode, board_pk FROM pcbs WHERE barcode = ANY($1)', [pcbsIn])).rows : [];
  for (const k of known) put(await one(c, 'SELECT * FROM boards WHERE id=$1 FOR UPDATE', [k.board_pk]), `PCB ${k.barcode}`);
  const all = [...found.values()];

  for (const { r, via } of all) {
    if (board_id && r.board_id && r.board_id !== board_id) throw new AppError(409, `${via} belongs to board ${r.board_id}, not ${board_id}`);
    if (union_barcode && r.union_barcode && r.union_barcode !== union_barcode)
      throw new AppError(409, `${via} belongs to union barcode ${r.union_barcode}, not ${union_barcode}`);
  }
  const unions = new Set(all.map(x => x.r.union_barcode).filter(Boolean));
  const boards = new Set(all.map(x => x.r.board_id).filter(Boolean));
  if (unions.size > 1 || boards.size > 1) throw new AppError(409, `These barcodes belong to different panels: ${all.map(x => recLabel(x.r)).join(', ')}`);
  const models = new Set(all.map(x => x.r.model_id));
  if (models.size > 1) throw new AppError(409, 'These barcodes were registered under different models');
  const modelId = all.length ? all[0].r.model_id : model_id;
  if (!modelId) throw new AppError(400, 'Model is unknown: send "model", or set the running model of the line');
  if (model_id && all.length && +model_id !== modelId) {
    const m = await one(c, 'SELECT name FROM models WHERE id=$1', [modelId]);
    throw new AppError(409, `Product is already registered as model ${m.name}`);
  }

  let target = (all.find(x => x.r.board_id === board_id && board_id) || all.find(x => x.r.mapped) || all.find(x => x.r.union_barcode) || all[0] || {}).r;
  if (!target) target = await createRecord(c, { model_id: modelId, user });
  const others = all.map(x => x.r).filter(r => r.id !== target.id);
  const ub = union_barcode || target.union_barcode || (others.find(o => o.union_barcode) || {}).union_barcode || null;
  const bid = board_id || target.board_id || (others.find(o => o.board_id) || {}).board_id || null;
  const wasMapped = target.mapped && !others.length && target.board_id === bid && target.union_barcode === ub;
  await mergeInto(c, target, others, user);
  target = await one(c, 'UPDATE boards SET board_id=$2, union_barcode=$3, mapped = mapped OR $4, updated_at=now() WHERE id=$1 RETURNING *',
    [target.id, bid, ub, !!mapping]);
  const have = new Set((await c.query('SELECT barcode FROM pcbs WHERE board_pk=$1', [target.id])).rows.map(x => x.barcode));
  const fresh = pcbsIn.filter(b => !have.has(b));
  if (noNewPcbsIfMapped && target.mapped && fresh.length)
    throw new AppError(409, `PCB barcode(s) ${fresh.join(', ')} are not in the mapping of board ${recLabel(target)}`);
  await addPcbs(c, target, fresh, user);
  if (mapping && (!wasMapped || fresh.length))
    await c.query(`INSERT INTO unit_history (board_pk, action, message, user_name) VALUES ($1,'MAPPED',$2,$3)`,
      [target.id, `Mapping: board ${bid}${ub ? ', union ' + ub : ''}${pcbsIn.length ? ', ' + pcbsIn.length + ' PCB(s)' : ''}`, user || null]);
  await refreshBoard(c, target.id);
  return one(c, 'SELECT * FROM boards WHERE id=$1', [target.id]);
}

/** Manual mapping (GUI / API without machine): link identifiers, no stage result. */
async function mapBoard(c, { board_id, union_barcode, pcb_barcodes, model, user }) {
  let model_id = null;
  if (model != null && model !== '') {
    const m = await findModel(c, model);
    if (!m) throw new AppError(400, `Unknown model "${model}"`);
    model_id = m.id;
  }
  const existed = board_id && await one(c, 'SELECT 1 FROM boards WHERE board_id=$1', [clean(board_id)]);
  const rec = await linkRecords(c, { board_id, union_barcode, pcb_barcodes, model_id, mapping: true, user });
  return { board_pk: rec.id, created: !existed };
}

/* ---------------- machine data ---------------- */

function normalizePayload(b) {
  const p = {
    machine_id: clean(b.machine_id ?? b.machineId ?? b.machine),
    line: clean(b.line),
    board_id: clean(b.board_id ?? b.boardId),
    barcode: clean(b.barcode),
    union_barcode: clean(b.union_barcode ?? b.unionBarcode),
    pcb_barcode: clean(b.pcb_barcode ?? b.pcbBarcode),
    barcodes: cleanList(b.barcode_array ?? b.barcodes ?? b.barcodeArray ?? b.pcb_barcodes),
    date_time: b.date_time ?? b.datetime ?? b.dateTime ?? null,
    result: b.result == null ? null : String(b.result).trim().toUpperCase(),
    model: clean(b.model_number ?? b.modelNumber ?? b.model_no ?? b.model),
  };
  if (p.date_time && isNaN(new Date(p.date_time))) throw new AppError(400, 'date_time is not a valid date');
  return p;
}

async function logEvent(c, p, raw, extra) {
  const r = await one(c,
    `INSERT INTO machine_events (event_time, machine_code, machine_id, line, board_id, barcode, barcodes, result, board_pk, accepted, message, payload, model)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [p.date_time ? new Date(p.date_time) : new Date(), p.machine_id, extra.machine_pk || null, p.line, p.board_id,
      p.union_barcode || p.barcode || p.pcb_barcode, JSON.stringify(p.barcodes), p.result, extra.board_pk || null,
      extra.accepted, extra.message, JSON.stringify(raw), p.model]);
  return r.id;
}

/**
 * Work out which records / units a payload addresses, creating or linking records as needed.
 * Returns [{ rec, pcbIds|null }]
 */
async function resolve(c, p, machine, { forceMapping }) {
  const user = `machine:${machine.machine_code}`;
  const union = p.union_barcode || (machine.ref_type !== 'PCB_BARCODE' ? p.barcode : null);
  const pcbList = cleanList([...p.barcodes, p.pcb_barcode, machine.ref_type === 'PCB_BARCODE' ? p.barcode : null]);

  // model: from any record already known under the ids, else payload, else the line's running model
  let sent = null;
  if (p.model) {
    sent = await findModel(c, p.model);
    if (!sent) throw new AppError(400, `Unknown model number "${p.model}"`);
  }
  let modelId = null;
  for (const k of [p.board_id, union, ...pcbList]) {
    const f = k && await findBoard(c, k);
    if (!f) continue;
    if (sent && f.board.model_id !== sent.id) {
      const reg = await one(c, 'SELECT name FROM models WHERE id=$1', [f.board.model_id]);
      throw new AppError(409, `Model mismatch: ${k} is registered as model ${reg.name}, machine sent model number ${sent.name}`);
    }
    modelId = modelId || f.board.model_id;
  }
  if (!modelId && sent) modelId = sent.id;
  if (!modelId && p.line) modelId = (await one(c, 'SELECT running_model_id FROM lines WHERE name=$1', [p.line]) || {}).running_model_id || null;
  const needModel = () => { if (!modelId) throw new AppError(422, `Product not known yet and model is unknown: set the running model for line ${p.line || '?'} or send "model_number"`); };

  // is this machine the mapping stage of the product's route?
  let isMapping = false;
  if (modelId) {
    const f = p.board_id && await findBoard(c, p.board_id);
    const routeId = f ? f.board.route_id : (await one(c, 'SELECT route_id FROM models WHERE id=$1', [modelId]) || {}).route_id;
    isMapping = (await getRouteSteps(c, routeId)).some(s => s.machine_id === machine.id && s.is_mapping);
  }
  if (forceMapping && !isMapping) throw new AppError(409, `Machine ${machine.machine_code} is not the mapping stage of this product's route`);

  if (isMapping) {
    // the mapping stage reads every identifier: board id, union barcode (barcode / union_barcode) and PCB barcodes
    if (!p.board_id) throw new AppError(400, 'board_id is required at the mapping stage');
    const rec = await linkRecords(c, { board_id: p.board_id, union_barcode: p.union_barcode || p.barcode,
      pcb_barcodes: [...p.barcodes, p.pcb_barcode].filter(Boolean), model_id: modelId, mapping: true, user });
    return [{ rec, pcbIds: null }];
  }

  switch (machine.ref_type) {
    case 'BOARD_ID': {
      if (!p.board_id) throw new AppError(400, `Machine ${machine.machine_code} identifies products by board ID: board_id is required`);
      let rec = await one(c, 'SELECT * FROM boards WHERE board_id=$1 FOR UPDATE', [p.board_id]);
      if (!rec) { needModel(); rec = await createRecord(c, { board_id: p.board_id, model_id: modelId, user }); }
      return [{ rec, pcbIds: null }];
    }
    case 'UNION_BARCODE': {
      if (!union) throw new AppError(400, `Machine ${machine.machine_code} identifies products by union barcode: barcode is required`);
      let rec = await one(c, 'SELECT * FROM boards WHERE union_barcode=$1 FOR UPDATE', [union]);
      if (!rec) {
        if (await one(c, 'SELECT 1 FROM pcbs WHERE barcode=$1', [union])) throw new AppError(409, `${union} is a PCB barcode, not a union barcode`);
        needModel(); rec = await createRecord(c, { union_barcode: union, model_id: modelId, user });
      }
      return [{ rec, pcbIds: null }];
    }
    case 'ALL': {
      if (!p.board_id || !union || !pcbList.length)
        throw new AppError(400, `Machine ${machine.machine_code} identifies products by board ID + union barcode + PCB barcodes: board_id, barcode and barcode_array are all required`);
      const rec = await linkRecords(c, { board_id: p.board_id, union_barcode: union, pcb_barcodes: pcbList, model_id: modelId, mapping: false, user, noNewPcbsIfMapped: true });
      const ids = (await c.query('SELECT id FROM pcbs WHERE board_pk=$1 AND barcode = ANY($2)', [rec.id, pcbList])).rows.map(x => x.id);
      return [{ rec, pcbIds: ids }];
    }
    case 'BOTH': {
      if (!p.board_id || !union) throw new AppError(400, `Machine ${machine.machine_code} identifies products by board ID + union barcode: both are required`);
      const rec = await linkRecords(c, { board_id: p.board_id, union_barcode: union, model_id: modelId, mapping: false, user });
      return [{ rec, pcbIds: null }];
    }
    case 'PCB_BARCODE': {
      if (!pcbList.length) throw new AppError(400, `Machine ${machine.machine_code} identifies products by PCB barcode: barcode or barcode_array is required`);
      const known = (await c.query('SELECT id, barcode, board_pk FROM pcbs WHERE barcode = ANY($1)', [pcbList])).rows;
      const unknown = pcbList.filter(b => !known.some(k => k.barcode === b));
      if (unknown.length) {
        const u = await one(c, 'SELECT union_barcode FROM boards WHERE union_barcode = ANY($1) OR board_id = ANY($1) LIMIT 1', [unknown]);
        if (u) throw new AppError(409, `${u.union_barcode || unknown[0]} is a board ID / union barcode, not a PCB barcode`);
        const boardsOf = [...new Set(known.map(k => k.board_pk))];
        let rec;
        if (boardsOf.length === 1) {
          rec = await one(c, 'SELECT * FROM boards WHERE id=$1 FOR UPDATE', [boardsOf[0]]);
          if (rec.mapped) throw new AppError(409, `PCB barcode(s) ${unknown.join(', ')} are not in the mapping of board ${recLabel(rec)}`);
        } else if (!boardsOf.length) {
          needModel(); rec = await createRecord(c, { model_id: modelId, user });
        } else throw new AppError(409, `PCB barcode(s) ${unknown.join(', ')} are not registered`);
        await addPcbs(c, rec, unknown, user);
        await refreshBoard(c, rec.id);
      }
      const rows = (await c.query('SELECT id, board_pk FROM pcbs WHERE barcode = ANY($1)', [pcbList])).rows;
      const groups = new Map();
      rows.forEach(r => groups.set(r.board_pk, [...(groups.get(r.board_pk) || []), r.id]));
      const out = [];
      for (const [pk, ids] of groups) out.push({ rec: await one(c, 'SELECT * FROM boards WHERE id=$1 FOR UPDATE', [pk]), pcbIds: ids });
      return out;
    }
    default: throw new AppError(500, `Machine ${machine.machine_code} has an invalid reference type`);
  }
}

/**
 * Main entry: a machine reports a test result.
 * opts.forceMapping: called from the mapping API (machine must be the mapping stage).
 * opts.dryRun: interlock check - everything is evaluated as a PASS and rolled back.
 */
async function processMachineData(raw, opts = {}) {
  const p = normalizePayload(raw || {});
  if (opts.forceMapping && !p.result) p.result = 'PASS';
  if (opts.dryRun) p.result = 'PASS';
  return tx(async (c) => {
    const fail = async (status, message, extra = {}) => {
      const event_id = await logEvent(c, p, raw, { ...extra, accepted: false, message });
      return { status, body: { accepted: false, allowed_next: false, event_id, message } };
    };
    if (!p.machine_id) return fail(400, 'machine_id is required');
    if (!['PASS', 'FAIL'].includes(p.result)) return fail(400, 'result must be PASS or FAIL');
    const machine = await one(c, 'SELECT * FROM machines WHERE machine_code=$1', [p.machine_id]);
    if (!machine) return fail(404, `Unknown machine ${p.machine_id}`);
    if (!machine.active) return fail(403, `Machine ${p.machine_id} is inactive`, { machine_pk: machine.id });
    if (!p.line) p.line = machine.line;

    let targets;
    await c.query('SAVEPOINT resolve');
    try { targets = await resolve(c, p, machine, opts); }
    catch (e) {
      if (!(e instanceof AppError)) throw e;
      await c.query('ROLLBACK TO SAVEPOINT resolve');
      return fail(e.status, e.message, { machine_pk: machine.id });
    }

    const all = [];
    for (const t of targets) {
      const rec = await one(c, 'SELECT * FROM boards WHERE id=$1', [t.rec.id]);
      const steps = await getRouteSteps(c, rec.route_id);
      for (const u of await getUnits(c, rec, t.pcbIds)) all.push({ rec, u, d: evaluate(u, rec, steps, machine.id, p.result) });
    }
    const accepted = all.every(r => r.d.accepted);
    const allowedNext = all.every(r => r.d.accepted && r.d.action === 'PASS' && (!r.d.state || r.d.state.status !== 'BLOCKED'));
    const message = summarize(all);
    const eventId = await logEvent(c, p, raw, { machine_pk: machine.id, board_pk: targets[0].rec.id, accepted, message });
    for (const { rec, u, d } of all) {
      if (d.state) await saveUnit(c, u, d.state);
      if (d.action !== 'REJECT') await supersede(c, rec.id, u, d.step.seq);
      await c.query(
        `INSERT INTO unit_history (event_id, board_pk, pcb_id, step_seq, machine_id, action, message, event_time)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [eventId, rec.id, u.kind === 'pcb' ? u.id : null, d.action === 'REJECT' ? null : d.step.seq, machine.id,
          d.action, d.message, p.date_time ? new Date(p.date_time) : new Date()]);
    }
    for (const t of targets) await refreshBoard(c, t.rec.id);
    const recs = await Promise.all(targets.map(t => one(c,
      'SELECT b.board_id, b.union_barcode, b.mapped, mo.name AS model FROM boards b JOIN models mo ON mo.id=b.model_id WHERE b.id=$1', [t.rec.id])));
    return {
      status: accepted ? 200 : 409,
      body: {
        accepted, allowed_next: allowedNext, event_id: eventId,
        board_id: recs[0].board_id, union_barcode: recs[0].union_barcode, mapped: recs[0].mapped, model: recs[0].model, message,
        escape: all.some(r => r.d.escaped),
        units: all.map(({ u, d }) => ({ unit: u.label, type: u.kind, code: d.code, message: d.message, ...(d.escaped ? { escaped_stages: d.escaped } : {}) })),
      },
    };
  }, { rollback: !!opts.dryRun });
}

function summarize(results) {
  const by = {};
  for (const { d } of results) (by[d.code] = by[d.code] || []).push(d.message);
  return Object.entries(by).map(([k, v]) => `${k} x${v.length}: ${v[0]}`).join(' | ');
}

/** Interlock pre-check: may this product be processed on this machine now? (nothing is saved) */
async function checkMachine(q) {
  const out = await processMachineData(q, { dryRun: true });
  const b = out.body;
  return {
    status: b.units || out.status < 400 ? 200 : out.status,
    body: { allowed: !!b.accepted, board_id: b.board_id, union_barcode: b.union_barcode, mapped: b.mapped,
      message: b.message, units: (b.units || []).map(u => ({ ...u, code: u.code === 'PASS' ? 'OK' : u.code })) },
  };
}

/**
 * Supervisor actions on held units.
 * APPROVE: mark the pending stage as passed manually and move on.  RELEASE: clear the hold only.
 */
async function supervisorAction({ action, units, user, remark }) {
  action = String(action || '').toUpperCase();
  if (!['APPROVE', 'RELEASE'].includes(action)) throw new AppError(400, 'action must be APPROVE or RELEASE');
  if (!user || !String(user).trim()) throw new AppError(400, 'user is required');
  if (!remark || !String(remark).trim()) throw new AppError(400, 'remark is required');
  if (!Array.isArray(units) || !units.length) throw new AppError(400, 'units is required');
  return tx(async (c) => {
    const done = [];
    const touched = new Set();
    for (const ref of units) {
      const kind = ref.type === 'board' ? 'board' : 'pcb';
      const u = await one(c, `SELECT * FROM ${kind === 'pcb' ? 'pcbs' : 'boards'} WHERE id=$1 FOR UPDATE`, [ref.id]);
      if (!u) throw new AppError(404, `Unit ${kind}#${ref.id} not found`);
      u.kind = kind;
      const boardPk = kind === 'pcb' ? u.board_pk : u.id;
      if (kind === 'board' && await one(c, 'SELECT 1 FROM pcbs WHERE board_pk=$1 LIMIT 1', [u.id]))
        throw new AppError(400, 'Board has PCBs; act on its PCBs instead');
      const rec = await one(c, 'SELECT * FROM boards WHERE id=$1', [boardPk]);
      const steps = await getRouteSteps(c, rec.route_id);
      const label = u.barcode || recLabel(u);
      if (u.status !== 'BLOCKED') throw new AppError(409, `${label} is not blocked`);
      const step = nextStep(u, rec, steps);
      let s, msg;
      const cleared = { hold_type: null, hold_seq: null, hold_reason: null, hold_since: null };
      if (action === 'APPROVE') {
        if (!step) throw new AppError(409, `${label}: no pending step to approve`);
        if (step.is_mapping && !rec.mapped) throw new AppError(409, `${label}: the pending stage is the mapping stage - map the product first`);
        const np = sortNums([...u.passed_steps, step.seq]);
        s = { passed_steps: np, status: nextStep(u, rec, steps, np) ? 'IN_PROCESS' : 'COMPLETED', ...cleared };
        msg = `Manually approved step ${step.seq} (${step.machine_code}) [was: ${u.hold_reason}] - ${remark}`;
      } else {
        s = { passed_steps: u.passed_steps, status: u.passed_steps.length ? 'IN_PROCESS' : 'NEW', ...cleared };
        msg = `Hold released [was: ${u.hold_reason}] - ${remark}`;
      }
      await saveUnit(c, u, s);
      if (action === 'APPROVE') await supersede(c, boardPk, u, step.seq);
      await c.query(
        `INSERT INTO unit_history (board_pk, pcb_id, step_seq, machine_id, action, message, user_name, event_time)
         VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
        [boardPk, kind === 'pcb' ? u.id : null, action === 'APPROVE' ? step.seq : null, step ? step.machine_id : null,
          action === 'APPROVE' ? 'MANUAL_APPROVE' : 'RELEASE', msg, String(user).trim()]);
      touched.add(boardPk);
      done.push({ unit: label, status: s.status });
    }
    for (const b of touched) await refreshBoard(c, b);
    return { ok: true, units: done };
  });
}

/**
 * Privileged change of a stage result. target: { units: [{type, id}] } or { board_pk } (all units of the panel).
 */
async function modifyResults({ units, board_pk, seq, result, remark }, user) {
  result = String(result || '').toUpperCase();
  if (!['PASS', 'FAIL'].includes(result)) throw new AppError(400, 'result must be PASS or FAIL');
  if (!remark || !String(remark).trim()) throw new AppError(400, 'remark is required');
  seq = +seq;
  return tx(async (c) => {
    let refs = Array.isArray(units) ? units : [];
    if (board_pk) {
      const p = (await c.query('SELECT id FROM pcbs WHERE board_pk=$1', [board_pk])).rows;
      refs = p.length ? p.map(x => ({ type: 'pcb', id: x.id })) : [{ type: 'board', id: +board_pk }];
    }
    if (!refs.length) throw new AppError(400, 'units or board_pk is required');
    const done = [];
    const touched = new Set();
    for (const ref of refs) {
      const kind = ref.type === 'board' ? 'board' : 'pcb';
      const u = await one(c, `SELECT * FROM ${kind === 'pcb' ? 'pcbs' : 'boards'} WHERE id=$1 FOR UPDATE`, [ref.id]);
      if (!u) throw new AppError(404, `Unit ${kind}#${ref.id} not found`);
      u.kind = kind;
      const boardPk = kind === 'pcb' ? u.board_pk : u.id;
      if (kind === 'board' && await one(c, 'SELECT 1 FROM pcbs WHERE board_pk=$1 LIMIT 1', [u.id]))
        throw new AppError(400, 'Board has PCBs; modify its PCBs instead');
      const rec = await one(c, 'SELECT * FROM boards WHERE id=$1', [boardPk]);
      const steps = await getRouteSteps(c, rec.route_id);
      const step = steps.find(s => s.seq === seq);
      if (!step) throw new AppError(400, `Step ${seq} is not in the route`);
      if (result === 'PASS' && step.is_mapping && !rec.mapped) throw new AppError(409, 'The product is not mapped yet: map it before passing the mapping stage');
      const d = override(u, rec, steps, step, result, 'Admin set');
      const msg = `${d.message} - by ${user.username}: ${String(remark).trim()}`;
      await saveUnit(c, u, d.state);
      await supersede(c, boardPk, u, seq);
      await c.query(
        `INSERT INTO unit_history (board_pk, pcb_id, step_seq, machine_id, action, result, message, user_name, event_time)
         VALUES ($1,$2,$3,$4,'RESULT_MODIFIED',$5,$6,$7,now())`,
        [boardPk, kind === 'pcb' ? u.id : null, seq, step.machine_id, result, msg, user.full_name || user.username]);
      touched.add(boardPk);
      done.push({ unit: u.barcode || recLabel(u), status: d.state.status });
    }
    for (const b of touched) await refreshBoard(c, b);
    return { ok: true, units: done };
  });
}

module.exports = {
  modifyResults,
  AppError, REF_TYPES, mapBoard, findBoard, getRouteSteps, evaluate, visible, nextStep, recLabel,
  processMachineData, checkMachine, supervisorAction, cleanList, clean,
};
