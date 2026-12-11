// Creates the database and all tables from database/*.sql using the settings in .env.
//   npm run db:setup                      -> database + schema
//   npm run db:setup -- --with-master-data -> also load database/03_master_data.sql
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const cfg = {
  host: process.env.PGHOST || 'localhost',
  port: +(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || '',
};
const dbName = process.env.PGDATABASE || 'pcb_mes';
const dir = path.join(__dirname, '..', 'database');

(async () => {
  const admin = new Client({ ...cfg, database: 'postgres' });
  await admin.connect();
  const exists = (await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName])).rowCount;
  if (exists) console.log(`Database ${dbName} already exists`);
  else {
    await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}" WITH ENCODING 'UTF8' TEMPLATE template0`);
    console.log(`Created database ${dbName}`);
  }
  await admin.end();

  const db = new Client({ ...cfg, database: dbName });
  await db.connect();
  await db.query(fs.readFileSync(path.join(dir, '02_schema.sql'), 'utf8'));
  console.log('Schema applied (database/02_schema.sql)');
  if (process.argv.includes('--with-master-data')) {
    await db.query(fs.readFileSync(path.join(dir, '03_master_data.sql'), 'utf8'));
    console.log('Master data loaded (database/03_master_data.sql)');
  }
  await db.end();
  console.log('Done. Start the app with: npm start   (first login: admin / admin, or ADMIN_PASSWORD from .env)');
})().catch((e) => { console.error('Setup failed:', e.message); process.exit(1); });
