const fs = require('fs');
const path = require('path');
const { Pool, Client } = require('pg');

const cfg = {
  host: process.env.PGHOST || 'localhost',
  port: +(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || '',
  database: process.env.PGDATABASE || 'pcb_mes',
};

const pool = new Pool(cfg);

async function init() {
  // create database if it does not exist
  const admin = new Client({ ...cfg, database: 'postgres' });
  await admin.connect();
  const r = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [cfg.database]);
  if (!r.rowCount) {
    await admin.query(`CREATE DATABASE "${cfg.database.replace(/"/g, '')}"`);
    console.log(`Created database ${cfg.database}`);
  }
  await admin.end();
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
}

/** Run fn(client) inside a transaction (rollback: true = dry run). */
async function tx(fn, { rollback = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query(rollback ? 'ROLLBACK' : 'COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { pool, init, tx, cfg };
