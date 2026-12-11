// Seeds demo master data through the running API: node scripts/seed.js [baseUrl]
const BASE = (process.argv[2] || 'http://localhost:3000') + '/api';

async function call(method, path, body, okStatuses = []) {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok && !okStatuses.includes(res.status)) throw new Error(`${method} ${path}: ${data.error || data.message}`);
  return data;
}

(async () => {
  // machine id, name, line, type, reference the machine reads
  const machines = [
    ['LM-01', 'Laser marking', 'SMT-L1', 'LASER', 'BOARD_ID'],
    ['SPI-01', 'Solder paste inspection', 'SMT-L1', 'SPI', 'UNION_BARCODE'],
    ['AOI-01', 'AOI post reflow (mapping)', 'SMT-L1', 'AOI', 'BOTH'],
    ['ICT-01', 'In-circuit test', 'TEST-L1', 'ICT', 'PCB_BARCODE'],
    ['FCT-01', 'Functional test', 'TEST-L1', 'FCT', 'PCB_BARCODE'],
    ['FQC-01', 'Final quality check', 'TEST-L1', 'QC', 'BOTH'],
  ];
  const existing = await call('GET', '/machines');
  for (const [machine_code, name, line, machine_type, ref_type] of machines) {
    const m = existing.find(x => x.machine_code === machine_code);
    const body = { machine_code, name, line, machine_type, ref_type, active: true };
    await call(m ? 'PUT' : 'POST', m ? `/machines/${m.id}` : '/machines', body);
  }
  const all = await call('GET', '/machines');
  const id = (code) => all.find(m => m.machine_code === code).id;

  const ROUTE = 'SMT + Test (mapping at AOI)';
  let routes = await call('GET', '/routes');
  if (!routes.some(r => r.name === ROUTE)) {
    await call('POST', '/routes', {
      name: ROUTE, description: 'Board ID at laser, union at SPI, mapping at AOI, PCB-level tests',
      steps: ['LM-01', 'SPI-01', 'AOI-01', 'ICT-01', 'FCT-01', 'FQC-01'].map(c => ({ machine_id: id(c), is_mapping: c === 'AOI-01' })),
    });
  }
  routes = await call('GET', '/routes');
  const route = routes.find(r => r.name === ROUTE);
  const models = await call('GET', '/models');
  let model = models.find(m => m.name === 'CTRL-4UP-B');
  if (!model) model = await call('POST', '/models', { name: 'CTRL-4UP-B', description: 'Controller board, 4 up panel, mapping at AOI', pcbs_per_panel: 4, route_id: route.id });
  for (const line of ['SMT-L1', 'TEST-L1']) await call('PUT', `/lines/${line}`, { running_model_id: model.id });
  console.log(`Seed done: route "${ROUTE}" (mapping at step 3 AOI-01), model CTRL-4UP-B running on SMT-L1 and TEST-L1`);
})().catch(e => { console.error(e.message); process.exit(1); });
