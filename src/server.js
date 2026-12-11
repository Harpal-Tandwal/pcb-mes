require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const express = require('express');
const { init } = require('./db');
const { AppError } = require('./flow');
const { AuthError, ensureAdmin } = require('./auth');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', require('./api'));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof AppError || err instanceof AuthError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  if (err.code === '23505') return res.status(409).json({ error: `Duplicate value: ${err.detail || err.message}` });
  if (err.code === '23503') return res.status(409).json({ error: `Referenced record problem: ${err.detail || err.message}` });
  if (err.code === '22P02') return res.status(400).json({ error: 'Invalid value: ' + err.message });
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal error' });
});

const port = +(process.env.PORT || 3000);
init()
  .then(ensureAdmin)
  .then(() => app.listen(port, () => console.log(`PCB MES running at http://localhost:${port}`)))
  .catch((e) => { console.error('Database init failed:', e.message); process.exit(1); });
