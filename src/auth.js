// Users, login sessions and privilege checks.
const crypto = require('crypto');
const { pool } = require('./db');

class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Create the first admin when there are no users yet. */
async function ensureAdmin() {
  const n = (await pool.query('SELECT count(*)::int n FROM users')).rows[0].n;
  if (n) return;
  const pw = process.env.ADMIN_PASSWORD || 'admin';
  await pool.query(
    `INSERT INTO users (username, full_name, password_hash, role, can_modify_results) VALUES ('admin', 'Administrator', $1, 'ADMIN', TRUE)`,
    [hashPassword(pw)]);
  console.log(`Created user "admin" with ${process.env.ADMIN_PASSWORD ? 'the password from ADMIN_PASSWORD' : 'password "admin" - change it after first login'}`);
}

const publicUser = (u) => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, can_modify_results: u.role === 'ADMIN' || u.can_modify_results, active: u.active });

async function login(username, password) {
  const u = (await pool.query('SELECT * FROM users WHERE lower(username)=lower($1)', [String(username || '')])).rows[0];
  if (!u || !u.active || !checkPassword(password || '', u.password_hash)) throw new AuthError(401, 'Wrong username or password');
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '12 hours')`, [token, u.id]);
  await pool.query('DELETE FROM sessions WHERE expires_at < now()');
  return { token, user: publicUser(u) };
}

/** Express middleware: attaches req.user when a valid Bearer token is sent. */
async function attachUser(req, res, next) {
  try {
    const m = /^Bearer\s+(\w+)$/i.exec(req.headers.authorization || '');
    if (m) {
      const u = (await pool.query(
        `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires_at > now() AND u.active`, [m[1]])).rows[0];
      if (u) { req.user = publicUser(u); req.token = m[1]; }
    }
    next();
  } catch (e) { next(e); }
}
const requireLogin = (req, res, next) => (req.user ? next() : next(new AuthError(401, 'Please log in')));
const requireAdmin = (req, res, next) => (!req.user ? next(new AuthError(401, 'Please log in'))
  : req.user.role === 'ADMIN' ? next() : next(new AuthError(403, 'Admin privilege required')));
const requireModify = (req, res, next) => (!req.user ? next(new AuthError(401, 'Please log in'))
  : req.user.can_modify_results ? next() : next(new AuthError(403, 'You do not have the privilege to modify results')));

module.exports = { AuthError, hashPassword, checkPassword, ensureAdmin, login, attachUser, requireLogin, requireAdmin, requireModify, publicUser };
