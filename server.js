'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = 19;
const PORT = Number(process.env.PORT) || 4173;
const HOST =
  process.env.SANTEC_BIND ||
  (process.env.SANTEC_LAN === '1' || process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const PUBLIC_ORIGIN = String(process.env.SANTEC_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const STORAGE_DIR = path.resolve(process.env.WORKDESK_STORAGE || path.join(__dirname, 'data'));
const DB_PATH = path.join(STORAGE_DIR, 'records.json');

fs.mkdirSync(STORAGE_DIR, { recursive: true });

const PERMS = ['ticket', 'status', 'upload', 'download', 'review', 'delete'];
const TICKET_STATUSES = [
  'Open',
  'Assigned',
  'In progress',
  'Waiting for response',
  'In review',
  'Correction required',
  'Closed',
];
const LEGACY_STATUSES = ['Resolved'];
const DOC_STATUSES = ['Approved', 'Correction required'];
const ALLOWED_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
};

const STATIC_ROUTES = {
  '/app.css': 'app.css',
  '/app.js': 'app.js',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/sw.js': 'sw.js',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
  '/favicon.ico': 'icon-192.png',
  '/.well-known/assetlinks.json': 'assetlinks.json',
};

function loadState() {
  const base = {
    users: [],
    companies: [],
    tickets: [],
    docs: [],
    audit: [],
    companyInfo: {},
    contacts: [],
    expiries: [],
    seen: {},
  };
  if (!fs.existsSync(DB_PATH)) return base;
  const parsed = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  const merged = { ...base, ...parsed };
  merged.companyInfo = merged.companyInfo || {};
  merged.seen = merged.seen && typeof merged.seen === 'object' ? merged.seen : {};
  merged.contacts = Array.isArray(merged.contacts) ? merged.contacts : [];
  merged.expiries = Array.isArray(merged.expiries) ? merged.expiries : [];
  merged.users = Array.isArray(merged.users) ? merged.users : [];
  merged.companies = Array.isArray(merged.companies) ? merged.companies : [];
  merged.tickets = Array.isArray(merged.tickets) ? merged.tickets : [];
  merged.docs = Array.isArray(merged.docs) ? merged.docs : [];
  merged.audit = Array.isArray(merged.audit) ? merged.audit : [];
  return merged;
}

const S = loadState();
const sessions = new Map(); // token -> { id, expires, createdAt }
const attempts = new Map(); // ip -> { n, until }
const sseClients = new Set(); // { res, userId }

function save() {
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(S, null, 2));
  fs.renameSync(tmp, DB_PATH);
}

const companyInfo = (c) => (Object.hasOwn(S.companyInfo, c) ? S.companyInfo[c] : {});
const companyEnabled = (c) => companyInfo(c).active !== false;
const isSuperAdmin = (u) => Boolean(u) && (u.role === 'Super Admin' || u.role === 'Administrator');
const isAdmin = (u) => Boolean(u) && (isSuperAdmin(u) || u.role === 'Admin');
const hasAccess = (u, c) => Boolean(u) && (isAdmin(u) || (companyEnabled(c) && u.companies.includes(c)));
const canViewTicket = (u, t) =>
  Boolean(u) && Boolean(t) && hasAccess(u, t.company) && (isAdmin(u) || t.assignee === u.user || t.owner === u.user);
const canViewDoc = (u, d) => {
  if (!u || !d || !hasAccess(u, d.company)) return false;
  if (isAdmin(u)) return true;
  if (d.ticketId) {
    const t = S.tickets.find((x) => Number(x.id) === Number(d.ticketId));
    if (t) return canViewTicket(u, t);
  }
  return can(u, 'review') || d.uploadedBy === u.user;
};
const ticketUsers = (t, extraUsers = []) =>
  new Set([t.owner, t.assignee, ...extraUsers].filter(Boolean));
const can = (u, p) => Boolean(u) && (isAdmin(u) || u.permissions.includes(p));
const safeUser = ({ hash, salt, ...u }) => u;

function sanitizeTicketForUser(u, t) {
  if (isAdmin(u)) return t;
  const isOwner = t.owner === u.user;
  const assignedAtMs = t.assignedAt ? Date.parse(t.assignedAt) : 0;
  const comments = Array.isArray(t.comments)
    ? t.comments
        .filter((c) => {
          if (c.user === u.user || isOwner) return true;
          if (!assignedAtMs) return true;
          const cMs = c.date ? Date.parse(c.date) : 0;
          return cMs >= assignedAtMs;
        })
        .map((c) => ({
          text: c.text,
          date: c.date,
          userName: c.user === u.user ? c.userName || c.user : (c.userName || 'Team'),
          mine: c.user === u.user,
        }))
    : [];
  const clean = {
    id: t.id,
    company: t.company,
    title: t.title,
    description: t.description || '',
    createdAt: t.createdAt,
    owner: isOwner ? t.owner : '',
    ownerName: t.ownerName || (isOwner ? u.name : 'Workspace'),
    assignee: t.assignee === u.user ? t.assignee : (t.assignee ? 'assigned' : ''),
    assigneeName: t.assigneeName || '',
    attachment: t.attachment || null,
    priority: t.priority,
    status: t.status,
    category: t.category || 'General',
    due: t.due || '',
    followup: t.followup || '',
    subtasks: Array.isArray(t.subtasks) ? t.subtasks : [],
    comments,
  };
    if (t.closedAt) clean.closedAt = t.closedAt;
    if (t.statusUpdatedAt) clean.statusUpdatedAt = t.statusUpdatedAt;
    if (t.reviewNote) clean.reviewNote = t.reviewNote;
    return clean;
}

function sanitizeDocForUser(u, d) {
  if (isAdmin(u)) return d;
  return {
    id: d.id,
    name: d.name,
    company: d.company,
    status: d.status,
    date: d.date,
    uploadedBy: d.uploadedBy === u.user ? d.uploadedBy : '',
    uploadedByName: d.uploadedBy === u.user ? d.uploadedByName || u.name : 'Team',
    ticketId: d.ticketId || null,
    folder: d.folder || '',
    category: d.category || '',
    expiry: d.expiry || '',
    notes: d.notes || '',
    reviewedByName: d.reviewedByName || '',
    reviewedAt: d.reviewedAt || '',
  };
}

function hashPassword(pwd, salt) {
  return crypto.scryptSync(pwd, salt, 64).toString('hex');
}

function verifyPassword(pwd, u) {
  if (typeof pwd !== 'string' || !u || !u.hash || !u.salt) return false;
  if (pwd.length > 128) return false;
  const actual = Buffer.from(hashPassword(pwd, u.salt), 'hex');
  const expected = Buffer.from(u.hash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function setPassword(u, pwd) {
  if (typeof pwd !== 'string' || pwd.length < 12 || pwd.length > 128) {
    fail('Password must be 12–128 characters');
  }
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = hashPassword(pwd, u.salt);
}

function fail(msg, status = 400) {
  throw Object.assign(new Error(msg), { status });
}

function setBaseHeaders(res) {
  res.setHeader('X-Santec-Version', String(VERSION));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function addAudit(user, action) {
  S.audit.unshift({
    date: new Date().toISOString(),
    user: user.user,
    userName: user.name || user.user,
    action: String(action).slice(0, 500),
  });
  if (S.audit.length > 2000) S.audit.length = 2000;
  save();
}

function addHistory(ticket, user, text) {
  if (!Array.isArray(ticket.history)) ticket.history = [];
  ticket.history.push({
    at: new Date().toISOString(),
    user: user.user,
    userName: user.name || user.user,
    text: String(text).slice(0, 400),
  });
}

function revokeUserSessions(userId) {
  for (const [token, sess] of sessions) {
    if (sess.id === userId) sessions.delete(token);
  }
  for (const client of sseClients) {
    if (client.userId === userId) {
      try {
        client.res.write(`event: logout\ndata: {}\n\n`);
        client.res.end();
      } catch {}
      sseClients.delete(client);
    }
  }
}

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [token, sess] of sessions) {
    if (sess.expires <= now) sessions.delete(token);
  }
}

setInterval(cleanupExpiredSessions, 15 * 60 * 1000).unref();

function broadcast(type, company, actorUser, summary, opts = {}) {
  const adminOnly = Boolean(opts.adminOnly);
  const onlyUsers = opts.users ? new Set(opts.users) : null;
  const payload = JSON.stringify({
    type,
    company: company || null,
    by: actorUser ? actorUser.name || actorUser.user : 'System',
    summary: summary || 'Workspace updated',
    at: new Date().toISOString(),
  });
  for (const client of sseClients) {
    const user = S.users.find((x) => x.id === client.userId && x.active);
    if (!user) {
      sseClients.delete(client);
      continue;
    }
    if (adminOnly && !isAdmin(user)) continue;
    if (company && !hasAccess(user, company)) continue;
    if (onlyUsers && !isAdmin(user) && !onlyUsers.has(user.user)) continue;
    try {
      client.res.write(`event: sync\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

// SSE keep-alive heartbeat so proxies and tunnels keep the stream open
setInterval(() => {
  for (const client of sseClients) {
    try {
      client.res.write(': ping\n\n');
    } catch {
      sseClients.delete(client);
    }
  }
}, 25000).unref();

function createUser(body, first = false) {
  const user = String(body.user || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(user)) {
    fail('Username must be 3–40 characters using only letters, numbers, dots, underscores, or hyphens (no email/@ or spaces).');
  }
  if (S.users.some((x) => x.user === user)) {
    fail('That username already exists. Choose a different username.');
  }
  const u = {
    id: crypto.randomUUID(),
    user,
    name: String(body.name || user).trim().slice(0, 100) || user,
    role: first ? 'Administrator' : 'Employee',
    active: true,
    companies: [],
    permissions: [],
    job: String(body.job || '').trim().slice(0, 200),
    email: String(body.email || '').trim().slice(0, 200),
    phone: String(body.phone || '').trim().slice(0, 200),
  };
  setPassword(u, body.password);
  S.users.push(u);
  return u;
}

function createBackup() {
  const root = path.resolve(process.env.SANTEC_BACKUP || STORAGE_DIR + '-backups');
  fs.mkdirSync(root, { recursive: true });
  const dest = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'records.json'), JSON.stringify(S, null, 2));
  for (const d of S.docs) {
    const src = path.join(STORAGE_DIR, d.id);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dest, d.id));
    }
  }
  return dest;
}

setInterval(() => {
  try {
    createBackup();
  } catch (err) {
    console.error('Scheduled backup failed:', err.message);
  }
}, 24 * 3600000).unref();

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (PUBLIC_ORIGIN.startsWith('https://') && req.headers.origin === PUBLIC_ORIGIN) return true;
  return false;
}

function allowedOrigins(req) {
  const list = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
  if (PUBLIC_ORIGIN) list.push(PUBLIC_ORIGIN);
  if (process.env.SANTEC_LAN === '1' && req.headers.host) {
    list.push(`http://${req.headers.host}`);
  }
  return list;
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = v;
  }
  return map;
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.session;
  if (!token || !/^[a-f0-9]+$/.test(token)) return { token: null, user: null };
  const sess = sessions.get(token);
  if (!sess || sess.expires <= Date.now()) {
    sessions.delete(token);
    return { token: null, user: null };
  }
  const user = S.users.find((x) => x.id === sess.id && x.active);
  if (!user) return { token: null, user: null };
  return { token, user };
}

async function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.startsWith('application/json')) fail('JSON content type required', 415);
  const origins = allowedOrigins(req);
  if (req.headers.origin && !origins.includes(req.headers.origin)) {
    fail('Invalid request origin', 403);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 15e6) fail('Request payload too large (max 10 MB file)', 413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    fail('Invalid JSON body', 400);
  }
}

function saveAttachmentFile(attachment, company, user, ticketId) {
  const data = Buffer.from(String(attachment.data || ''), 'base64');
  if (!data.length || data.length > 10e6) {
    fail('Attachment must be between 1 byte and 10 MB');
  }
  const docId = crypto.randomUUID();
  fs.writeFileSync(path.join(STORAGE_DIR, docId), data);
  const doc = {
    id: docId,
    name: String(attachment.name || 'Attachment').slice(0, 250),
    company,
    status: 'Pending review',
    date: new Date().toISOString(),
    uploadedBy: user.user,
    uploadedByName: user.name || user.user,
    ticketId: ticketId || null,
  };
  S.docs.push(doc);
  return doc;
}

function buildUserState(u, req) {
  const admin = isAdmin(u);
  const visibleCompanies = S.companies.filter((c) => hasAccess(u, c));
  const roleLabel = isSuperAdmin(u) ? 'Super Admin' : (u.role === 'Admin' ? 'Admin' : 'User');
  const stateObj = {
    version: VERSION,
    role: roleLabel,
    isSuperAdmin: isSuperAdmin(u),
    me: safeUser(u),
    seen: (S.seen && S.seen[u.id]) || {},
    companies: visibleCompanies,
    companyInfo: Object.fromEntries(
      visibleCompanies.map((c) => [c, admin ? companyInfo(c) : { active: companyEnabled(c) }])
    ),
    tickets: S.tickets.filter((t) => canViewTicket(u, t)).map((t) => sanitizeTicketForUser(u, t)),
    docs: S.docs.filter((d) => canViewDoc(u, d)).map((d) => sanitizeDocForUser(u, d)),
    directory:
      admin || can(u, 'ticket')
        ? S.users
            .filter((x) => x.active && (admin || S.companies.some((c) => hasAccess(u, c) && hasAccess(x, c))))
            .map((x) => ({
              user: x.user,
              name: x.name,
              job: x.job || '',
              ...(admin ? { role: x.role } : {}),
              companies: S.companies.filter((c) => hasAccess(u, c) && hasAccess(x, c)),
            }))
        : [],
  };

  if (admin) {
    const activeSessionUsers = new Set();
    const now = Date.now();
    for (const sess of sessions.values()) {
      if (sess.expires > now) activeSessionUsers.add(sess.id);
    }
    stateObj.mode = 'private';
    stateObj.port = PORT;
    stateObj.lanMode = process.env.SANTEC_LAN === '1';
    stateObj.publicOrigin = PUBLIC_ORIGIN || '';
    stateObj.isHttps = isSecureRequest(req);
    stateObj.contacts = S.contacts;
    stateObj.expiries = S.expiries;
    stateObj.users = S.users.map(safeUser);
    stateObj.audit = S.audit;
    if (isSuperAdmin(u)) {
      stateObj.storage = STORAGE_DIR;
      stateObj.liveClients = sseClients.size;
      stateObj.activeUsers = activeSessionUsers.size;
    }
  }

  return stateObj;
}

const server = http.createServer(async (req, res) => {
  try {
    setBaseHeaders(res);
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
    let route = parsedUrl.pathname;
    if (route.startsWith('/api/')) route = route.slice(4);

    if (route === '/healthz' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/robots.txt' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('User-agent: *\nDisallow: /\n');
    }

    if (route === '/Santec.apk' && req.method === 'GET') {
      const apkPath = path.join(__dirname, 'Santec.apk');
      if (!fs.existsSync(apkPath)) fail('APK package not found', 404);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="Santec.apk"',
        'Cache-Control': 'no-store',
      });
      return res.end(fs.readFileSync(apkPath));
    }

    if (req.method === 'GET' && Object.hasOwn(STATIC_ROUTES, route)) {
      const file = STATIC_ROUTES[route];
      const ext = path.extname(file);
      res.writeHead(200, {
        'Content-Type': ALLOWED_MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      });
      return res.end(fs.readFileSync(path.join(__dirname, file)));
    }

    if (route === '/' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'",
      });
      return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    }

    // Public API endpoints (setup status, initial local setup, login)
    if (route === '/setup-status' && req.method === 'GET') {
      return sendJson(res, 200, { needed: !S.users.length, version: VERSION });
    }

    if (route === '/setup' && req.method === 'POST') {
      if (S.users.length) fail('Workspace is already configured. Please sign in.', 403);
      const localHosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
      if (!localHosts.includes(req.headers.host) || req.headers['cf-ray'] || req.headers['x-forwarded-proto']) {
        fail('Initial administrator setup must be completed locally on the host machine.', 403);
      }
      const b = await readJsonBody(req);
      const u = createUser(b, true);
      addAudit(u, 'Created initial administrator account');
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || 'unknown';
      const now = Date.now();
      let rec = attempts.get(ip) || { n: 0, until: now + 60000 };
      if (rec.until < now) rec = { n: 0, until: now + 60000 };
      if (++rec.n > 10) fail('Too many sign-in attempts. Try again in one minute.', 429);
      attempts.set(ip, rec);

      const b = await readJsonBody(req);
      const username = String(b.user || '').trim().toLowerCase();
      const u = S.users.find((x) => x.user === username && x.active);
      if (!verifyPassword(b.password, u)) {
        fail('Invalid username or password.', 401);
      }
      attempts.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, { id: u.id, createdAt: now, expires: now + 8 * 3600000 });
      const secureFlag = isSecureRequest(req) ? '; Secure' : '';
      res.setHeader(
        'Set-Cookie',
        `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secureFlag}`
      );
      return sendJson(res, 200, { ok: true });
    }

    // Logout always succeeds and clears the session cookie, even if the session already expired.
    if (route === '/logout' && req.method === 'POST') {
      const { token: outToken } = getAuthenticatedUser(req);
      if (outToken) sessions.delete(outToken);
      const secureFlag = isSecureRequest(req) ? '; Secure' : '';
      res.setHeader(
        'Set-Cookie',
        `session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureFlag}`
      );
      return sendJson(res, 200, { ok: true });
    }

    // Everything below requires an authenticated active session
    const { token, user: u } = getAuthenticatedUser(req);
    if (!u) fail('Sign in required', 401);

    if (route === '/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const client = { res, userId: u.id };
      sseClients.add(client);
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: new Date().toISOString() })}\n\n`);
      req.on('close', () => sseClients.delete(client));
      return;
    }

    if (route === '/state' && req.method === 'GET') {
      return sendJson(res, 200, buildUserState(u, req));
    }

    if (route === '/download' && req.method === 'GET') {
      const docId = parsedUrl.searchParams.get('id');
      const d = S.docs.find((x) => x.id === docId);
      if (!d || !canViewDoc(u, d) || !can(u, 'download')) fail('Access denied', 403);
      const filePath = path.join(STORAGE_DIR, d.id);
      if (!fs.existsSync(filePath)) fail('File missing on storage disk', 404);
      const safeName = d.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Cache-Control': 'no-store',
      });
      return res.end(fs.readFileSync(filePath));
    }

    if (req.method !== 'POST') fail('Not found', 404);

    const b = await readJsonBody(req);

    if (route === '/backup') {
      if (!isSuperAdmin(u)) fail('Super Admin access required', 403);
      const location = createBackup();
      addAudit(u, 'Created manual backup');
      return sendJson(res, 200, { ok: true, location });
    }

    if (route === '/password') {
      if (!verifyPassword(String(b.old || ''), u)) fail('Current password is incorrect');
      setPassword(u, b.password);
      revokeUserSessions(u.id);
      res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      addAudit(u, 'Changed own password');
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/user-toggle') {
      if (!isAdmin(u)) fail('Administrator access required', 403);
      const x = S.users.find((m) => m.id === b.id);
      if (!x || isSuperAdmin(x)) fail('Super Admin account cannot be disabled', 403);
      if (x.role === 'Admin' && !isSuperAdmin(u)) fail('Only Super Admin can change Admin account status', 403);
      x.active = !x.active;
      revokeUserSessions(x.id);
      addAudit(u, (x.active ? 'Activated user ' : 'Deactivated user ') + x.user);
      broadcast('user', null, u, `${x.name} account ${x.active ? 'activated' : 'deactivated'}`, { adminOnly: true });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/user-create' || route === '/user-edit') {
      if (!isAdmin(u)) fail('Administrator access required', 403);
      const requestedAdmin = b.role === 'Admin' || b.job === 'Admin';
      if (requestedAdmin && !isSuperAdmin(u)) fail('Only Super Admin can assign the Admin role', 403);
      const existing = route === '/user-edit' ? S.users.find((m) => m.id === b.id) : null;
      if (route === '/user-edit') {
        if (!existing || isSuperAdmin(existing)) fail('Super Admin account cannot be edited here', 403);
        if (existing.role === 'Admin' && !isSuperAdmin(u)) fail('Only Super Admin can edit Admin accounts', 403);
      }
      const x = route === '/user-create' ? createUser(b, false) : existing;
      if (b.password && route === '/user-edit') setPassword(x, b.password);
      x.name = String(b.name || x.name).trim().slice(0, 100) || x.user;
      for (const k of ['email', 'phone']) x[k] = String(b[k] || '').trim().slice(0, 200);
      x.active = b.active !== false;
      if (requestedAdmin) {
        x.role = 'Admin';
        x.job = 'Admin';
        x.companies = [];
        x.permissions = [];
      } else {
        x.role = 'Employee';
        x.job = 'User';
        x.companies = S.companies.filter((c) => Array.isArray(b.companies) && b.companies.includes(c));
        x.permissions = PERMS.filter((p) => Array.isArray(b.permissions) && b.permissions.includes(p));
      }
      if (route === '/user-edit') revokeUserSessions(x.id);
      addAudit(u, `${route === '/user-create' ? 'Created' : 'Updated'} ${x.role === 'Admin' ? 'admin' : 'user'} ${x.user}`);
      broadcast('user', null, u, `${route === '/user-create' ? 'Added' : 'Updated'} ${x.role === 'Admin' ? 'Admin' : 'User'} ${x.name}`, { adminOnly: true });
      return sendJson(res, 200, { ok: true });
    }

    if (['/company', '/company-edit', '/company-toggle', '/company-remove'].includes(route)) {
      if (!isAdmin(u)) fail('Administrator access required', 403);
      const old = b.old;
      const name = String(b.name || '').trim().slice(0, 150);
      if (route !== '/company' && !S.companies.includes(old)) fail('Company not found');
      if (route === '/company-toggle') {
        S.companyInfo[old] = { ...companyInfo(old), active: !companyEnabled(old) };
        addAudit(u, `${companyEnabled(old) ? 'Enabled' : 'Disabled'} company · ${old}`);
      } else if (route === '/company-remove') {
        const linkedTickets = S.tickets.filter((d) => d.company === old);
        const linkedDocs = S.docs.filter((d) => d.company === old);
        const linkedContacts = S.contacts.filter((d) => d.company === old);
        const linkedExpiries = S.expiries.filter((d) => d.company === old);
        const hasLinked = linkedTickets.length + linkedDocs.length + linkedContacts.length + linkedExpiries.length > 0;
        if (hasLinked && !(b.force === true && isSuperAdmin(u))) {
          fail('Company has linked records. Disable it instead of deleting.');
        }
        if (hasLinked) {
          for (const d of linkedDocs) {
            const fp = path.join(STORAGE_DIR, d.id);
            if (fs.existsSync(fp)) fs.unlinkSync(fp);
          }
          const removedTicketIds = new Set(linkedTickets.map((t) => String(t.id)));
          S.tickets = S.tickets.filter((d) => d.company !== old);
          S.docs = S.docs.filter((d) => d.company !== old);
          S.contacts = S.contacts.filter((d) => d.company !== old);
          S.expiries = S.expiries.filter((d) => d.company !== old);
          if (S.seen && typeof S.seen === 'object') {
            for (const map of Object.values(S.seen)) {
              for (const tid of removedTicketIds) delete map[tid];
            }
          }
        }
        S.companies = S.companies.filter((c) => c !== old);
        S.users.forEach((x) => {
          x.companies = x.companies.filter((c) => c !== old);
        });
        delete S.companyInfo[old];
        addAudit(
          u,
          hasLinked
            ? `Permanently deleted company and ${linkedTickets.length} tickets, ${linkedDocs.length} docs · ${old}`
            : `Removed company · ${old}`
        );
      } else {
        if (!name || ['All companies', '__proto__', 'constructor', 'prototype'].includes(name) || (name !== old && S.companies.includes(name))) {
          fail('Invalid or duplicate company name');
        }
        const details = { active: route === '/company' || companyEnabled(old) };
        for (const k of ['address', 'email', 'phone', 'contact', 'tax', 'registration']) {
          details[k] = String(b[k] || '').trim().slice(0, 500);
        }
        if (route === '/company') {
          S.companies.push(name);
          addAudit(u, `Added company · ${name}`);
        } else {
          S.companies = S.companies.map((c) => (c === old ? name : c));
          S.users.forEach((x) => {
            x.companies = x.companies.map((c) => (c === old ? name : c));
          });
          [...S.docs, ...S.tickets, ...S.contacts, ...S.expiries].forEach((x) => {
            if (x.company === old) x.company = name;
          });
          delete S.companyInfo[old];
          addAudit(u, `Updated company · ${name}`);
        }
        S.companyInfo[name] = details;
      }
      broadcast('company', null, u, 'Company directory updated', { adminOnly: true });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/ticket') {
      if (!can(u, 'ticket') || !hasAccess(u, b.company) || !S.companies.includes(b.company) || !companyEnabled(b.company)) {
        fail('Access denied or company unavailable', 403);
      }
      if (b.attachment && !can(u, 'upload')) fail('Upload permission required for attachments', 403);
      const title = String(b.title || '').trim();
      if (!title) fail('Enter a ticket subject');
      let assignee = null;
      if (b.assignee) {
        assignee = S.users.find((x) => x.user === b.assignee && x.active && hasAccess(x, b.company));
        if (!assignee) fail('Selected assignee does not have access to this company');
      }
      const id = Math.max(Date.now(), ...S.tickets.map((t) => Number(t.id) || 0)) + 1;
      let attachmentId = null;
      if (b.attachment) {
        const doc = saveAttachmentFile(b.attachment, b.company, u, id);
        attachmentId = doc.id;
      }
      const initialStatus = assignee ? 'Assigned' : 'Open';
      const ticket = {
        id,
        company: b.company,
        title: title.slice(0, 500),
        description: String(b.description || '').trim().slice(0, 4000),
        createdAt: new Date().toISOString(),
        assignedAt: assignee ? new Date().toISOString() : '',
        owner: u.user,
        ownerName: u.name || u.user,
        assignee: assignee ? assignee.user : '',
        assigneeName: assignee ? assignee.name || assignee.user : '',
        attachment: attachmentId,
        priority: b.priority === 'High' ? 'High' : 'Normal',
        status: initialStatus,
        category: String(b.category || 'General').trim().slice(0, 100) || 'General',
        due: String(b.due || '').slice(0, 10),
        followup: String(b.followup || '').slice(0, 10),
        subtasks: [],
        comments: [],
        history: [
          {
            at: new Date().toISOString(),
            user: u.user,
            userName: u.name || u.user,
            text: assignee
              ? `Ticket raised and assigned to ${assignee.name || assignee.user}`
              : 'Ticket raised (Open)',
          },
        ],
      };
      S.tickets.push(ticket);
      addAudit(u, `Raised ticket TK-${id} · ${b.company} · ${ticket.title.slice(0, 80)}`);
      broadcast('ticket', b.company, u, `New ticket: ${ticket.title.slice(0, 60)}`, { users: ticketUsers(ticket) });
      return sendJson(res, 200, { ok: true, id });
    }

    if (route === '/status') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      if (!t || !canViewTicket(u, t)) fail('Access denied', 403);
      const isAssignee = t.assignee === u.user;
      if (!isAdmin(u) && !can(u, 'status') && !isAssignee) fail('Access denied', 403);
      if (![...TICKET_STATUSES, ...LEGACY_STATUSES].includes(b.status)) fail('Invalid ticket status');
      // Only administrators or users with review permission may close or return tickets.
      if (['Closed', 'Resolved', 'Correction required'].includes(b.status) && !isAdmin(u) && !can(u, 'review')) {
        fail('Submit the ticket to "In review". Only an administrator or reviewer can close or return it.', 403);
      }
      if (!isAdmin(u) && ['Open', 'Assigned'].includes(b.status)) {
        fail('Only an administrator can move a ticket back to Open or Assigned.', 403);
      }
      if (['Assigned', 'In progress', 'Waiting for response', 'In review'].includes(b.status) && !t.assignee) {
        fail(`Assign this ticket to an employee before moving it to ${b.status}.`, 400);
      }
      const prev = t.status;
      t.status = b.status;
      t.statusUpdatedAt = new Date().toISOString();
      if (b.status === 'Closed' || b.status === 'Resolved') t.closedAt = t.statusUpdatedAt;
      if (b.note !== undefined) t.reviewNote = String(b.note || '').trim().slice(0, 500);
      else if (b.status === 'In review' || b.status === 'Closed') t.reviewNote = '';
      addHistory(t, u, `Status changed: ${prev} → ${b.status}`);
      addAudit(u, `Status ${prev} → ${b.status} · TK-${t.id}`);
      broadcast('ticket', t.company, u, `TK-${t.id} moved to ${b.status}`, { users: ticketUsers(t) });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/ticket-details') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      if (!t || !isAdmin(u) || !companyEnabled(t.company)) fail('Administrator access required', 403);
      const prevAssignee = t.assignee;
      let detailsChanged = false;
      for (const k of ['category', 'due', 'followup', 'estimate', 'actual', 'recurrence']) {
        if (b[k] !== undefined) {
          const val = String(b[k] || '').trim().slice(0, 100);
          if (val !== String(t[k] || '')) detailsChanged = true;
          t[k] = val;
        }
      }
      if (b.priority === 'High' || b.priority === 'Normal') {
        if (b.priority !== t.priority) detailsChanged = true;
        t.priority = b.priority;
      }
      if (b.assignee !== undefined) {
        if (b.assignee === '') {
          if (t.assignee) {
            addHistory(t, u, 'Unassigned ticket');
            if (!['Closed', 'Resolved', 'Open'].includes(t.status)) {
              const prevStatus = t.status;
              t.status = 'Open';
              t.statusUpdatedAt = new Date().toISOString();
              addHistory(t, u, `Status changed: ${prevStatus} → Open (unassigned)`);
            }
          }
          t.assignee = '';
          t.assigneeName = '';
          t.assignedAt = '';
        } else {
          const a = S.users.find((x) => x.user === b.assignee && x.active && hasAccess(x, t.company));
          if (!a) fail('Selected assignee does not have access to this company');
          if (t.assignee !== a.user) {
            addHistory(t, u, `Assigned to ${a.name || a.user}`);
            t.assignedAt = new Date().toISOString();
            if (t.status === 'Open') {
              t.status = 'Assigned';
              t.statusUpdatedAt = t.assignedAt;
              addHistory(t, u, 'Status changed: Open → Assigned');
            }
          }
          t.assignee = a.user;
          t.assigneeName = a.name || a.user;
        }
      }
      if (detailsChanged) addHistory(t, u, 'Ticket details updated');
      addAudit(u, `Updated details · TK-${t.id}`);
      broadcast('ticket', t.company, u, `TK-${t.id} updated`, { users: ticketUsers(t, [prevAssignee]) });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/comment') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      const allowed = t && canViewTicket(u, t) && companyEnabled(t.company) && (isAdmin(u) || can(u, 'status') || t.assignee === u.user || t.owner === u.user);
      if (!allowed) fail('Access denied', 403);
      const text = String(b.text || '').trim().slice(0, 4000);
      if (!text) fail('Enter a comment');
      const nowIso = new Date().toISOString();
      (t.comments ||= []).push({
        text,
        user: u.user,
        userName: u.name || u.user,
        date: nowIso,
      });
      t.lastCommentAt = nowIso;
      t.lastCommentBy = u.user;
      (S.seen[u.id] ||= {})[t.id] = nowIso;
      addHistory(t, u, 'Posted a comment');
      addAudit(u, `Commented on TK-${t.id}`);
      broadcast('ticket', t.company, u, `New reply on TK-${t.id}`, { users: ticketUsers(t) });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/ticket-seen') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      if (!t || !canViewTicket(u, t)) fail('Access denied', 403);
      (S.seen[u.id] ||= {})[t.id] = new Date().toISOString();
      save();
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/subtask') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      if (!t || !canViewTicket(u, t) || !companyEnabled(t.company) || (!isAdmin(u) && !can(u, 'status') && t.assignee !== u.user)) fail('Access denied', 403);
      t.subtasks ||= [];
      if (b.remove && Number.isInteger(b.index) && t.subtasks[b.index]) {
        if (!isAdmin(u) && t.owner !== u.user) fail('Only administrator or ticket creator can remove subtasks', 403);
        const removed = t.subtasks.splice(b.index, 1)[0];
        addHistory(t, u, `Removed subtask: ${removed.text.slice(0, 80)}`);
      } else if (Number.isInteger(b.index) && t.subtasks[b.index]) {
        t.subtasks[b.index].done = !t.subtasks[b.index].done;
        addHistory(t, u, `${t.subtasks[b.index].done ? 'Completed' : 'Reopened'} subtask: ${t.subtasks[b.index].text.slice(0, 80)}`);
      } else if (String(b.text || '').trim()) {
        const text = String(b.text).trim().slice(0, 500);
        t.subtasks.push({ text, done: false });
        addHistory(t, u, `Added subtask: ${text.slice(0, 80)}`);
      }
      addAudit(u, `Updated subtasks · TK-${t.id}`);
      broadcast('ticket', t.company, u, `Updated checklist on TK-${t.id}`, { users: ticketUsers(t) });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/ticket-attach') {
      const t = S.tickets.find((x) => Number(x.id) === Number(b.id));
      if (!t || !canViewTicket(u, t) || !companyEnabled(t.company) || !can(u, 'upload')) fail('Access denied', 403);
      if (!b.attachment) fail('Choose a file to attach');
      const doc = saveAttachmentFile(b.attachment, t.company, u, t.id);
      t.attachment = doc.id;
      addHistory(t, u, `Uploaded attachment: ${doc.name}`);
      addAudit(u, `Attached ${doc.name} · TK-${t.id}`);
      broadcast('doc', t.company, u, `Attachment added to TK-${t.id}`, { users: ticketUsers(t) });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/upload') {
      if (!can(u, 'upload') || !hasAccess(u, b.company) || !S.companies.includes(b.company) || !companyEnabled(b.company)) {
        fail('Access denied', 403);
      }
      const doc = saveAttachmentFile({ name: b.name, data: b.data }, b.company, u, b.ticketId || null);
      addAudit(u, `Uploaded document · ${b.company} · ${doc.name}`);
      broadcast('doc', b.company, u, `Uploaded ${doc.name}`, { users: [u.user] });
      return sendJson(res, 200, { ok: true, id: doc.id });
    }

    if (route === '/doc-details') {
      const d = S.docs.find((x) => x.id === b.id);
      if (!d || !canViewDoc(u, d) || !can(u, 'upload')) fail('Access denied', 403);
      for (const k of ['category', 'folder', 'expiry', 'notes']) {
        d[k] = String(b[k] || '').trim().slice(0, 500);
      }
      addAudit(u, `Updated document metadata · ${d.name}`);
      broadcast('doc', d.company, u, `Updated ${d.name}`, { users: [d.uploadedBy] });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/review') {
      const d = S.docs.find((x) => x.id === b.id);
      if (!d || !canViewDoc(u, d) || !can(u, 'review')) fail('Access denied', 403);
      if (!DOC_STATUSES.includes(b.status)) fail('Invalid document status');
      d.status = b.status;
      d.reviewedBy = u.user;
      d.reviewedByName = u.name || u.user;
      d.reviewedAt = new Date().toISOString();
      addAudit(u, `Document ${b.status} · ${d.name}`);
      broadcast('doc', d.company, u, `${d.name} marked ${b.status}`, { users: [d.uploadedBy] });
      return sendJson(res, 200, { ok: true });
    }

    if (route === '/delete') {
      const d = S.docs.find((x) => x.id === b.id);
      if (!d || !canViewDoc(u, d) || !can(u, 'delete')) fail('Access denied', 403);
      S.docs = S.docs.filter((item) => item !== d);
      S.tickets.forEach((t) => {
        if (t.attachment === d.id) t.attachment = null;
      });
      const filePath = path.join(STORAGE_DIR, d.id);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      addAudit(u, `Deleted document · ${d.name}`);
      const linkedTicket = d.ticketId ? S.tickets.find((x) => Number(x.id) === Number(d.ticketId)) : null;
      broadcast('doc', d.company, u, `Deleted ${d.name}`, {
        users: linkedTicket ? ticketUsers(linkedTicket, [d.uploadedBy]) : [d.uploadedBy],
      });
      return sendJson(res, 200, { ok: true });
    }

    if (['/contact-add', '/contact-edit', '/expiry-add', '/expiry-edit', '/contact-remove', '/expiry-remove'].includes(route)) {
      if (!isAdmin(u)) fail('Administrator access required', 403);
      const isContact = route.startsWith('/contact');
      const list = isContact ? S.contacts : S.expiries;
      if (route.endsWith('remove')) {
        const idx = list.findIndex((x) => x.id === b.id);
        if (idx < 0) fail('Record not found', 404);
        const removed = list.splice(idx, 1)[0];
        addAudit(u, `Removed ${isContact ? 'contact' : 'expiry'} · ${removed.name}`);
        broadcast('extra', null, u, 'Directory updated', { adminOnly: true });
      } else if (route.endsWith('edit')) {
        const rec = list.find((x) => x.id === b.id);
        if (!rec) fail('Record not found', 404);
        if (!S.companies.includes(b.company) || !String(b.name || '').trim()) {
          fail('Company and name are required');
        }
        rec.company = b.company;
        for (const k of ['name', 'email', 'phone', 'type', 'date', 'notes']) {
          rec[k] = String(b[k] || '').trim().slice(0, 1000);
        }
        addAudit(u, `Updated ${isContact ? 'contact' : 'expiry'} · ${rec.name}`);
        broadcast('extra', null, u, `Updated ${rec.name}`, { adminOnly: true });
      } else {
        if (!S.companies.includes(b.company) || !companyEnabled(b.company) || !String(b.name || '').trim()) {
          fail('Company and name are required');
        }
        const rec = { id: crypto.randomUUID(), company: b.company };
        for (const k of ['name', 'email', 'phone', 'type', 'date', 'notes']) {
          rec[k] = String(b[k] || '').trim().slice(0, 1000);
        }
        list.push(rec);
        addAudit(u, `Added ${isContact ? 'contact' : 'expiry'} · ${rec.name}`);
        broadcast('extra', null, u, `Added ${rec.name}`, { adminOnly: true });
      }
      return sendJson(res, 200, { ok: true });
    }

    fail('Not found', 404);
  } catch (err) {
    const status = err.status || 400;
    if (!res.headersSent) {
      sendJson(res, status, { error: err.status ? err.message : 'Operation failed: ' + err.message });
    }
  }
});

function bootstrapAdminFromEnv() {
  if (S.users.length) return;
  const user = String(process.env.SANTEC_ADMIN_USER || '').trim().toLowerCase();
  const pwd = String(process.env.SANTEC_ADMIN_PASSWORD || '');
  const name = String(process.env.SANTEC_ADMIN_NAME || user).trim().slice(0, 100);
  if (!user || !pwd) return;
  const u = createUser({ user, name, password: pwd }, true);
  u.role = 'Super Admin';
  addAudit(u, 'Bootstrapped initial Super Admin from environment');
  console.log(`Bootstrapped Super Admin account: ${u.user}`);
}

bootstrapAdminFromEnv();

server.listen(PORT, HOST, () => {
  console.log(`Santec V${VERSION} ready: http://localhost:${PORT} (bind ${HOST}, private mode)`);
});
