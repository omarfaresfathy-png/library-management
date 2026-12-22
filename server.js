/*
  Library Management Backend (corrected version)
  - Node.js + Express (ES Modules: put "type": "module" in package.json)
  - JWT Authentication
  - Persistent JSON storage (with write queue + atomic writes)

  Required env vars:
    JWT_SECRET      a long random string (server refuses to start without it)
  Optional env vars:
    ADMIN_EMAIL     default admin@example.com
    ADMIN_PASSWORD  if missing, a random one is generated and printed once
    PORT            default 4000
*/
import express from 'express';
import fs from 'fs-extra';
import path from 'path';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import morgan from 'morgan';

const app = express();
const PORT = process.env.PORT || 4000;
const DATA_FILE = path.resolve('./data.json');
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 16) {
  console.error('JWT_SECRET env var is required (at least 16 characters). Exiting.');
  process.exit(1);
}

app.use(express.json({ limit: '100kb' }));
app.use(morgan('dev'));

// ==================== Helpers ====================

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Wraps async handlers so thrown errors reach the error middleware
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const defaultData = () => ({
  users: [], // { id, name, email, passwordHash, role }
  books: [], // { id, title, author, isbn, copiesTotal, copiesAvailable, tags, createdAt }
  borrows: [], // { id, userId, bookId, borrowedAt, dueAt, returnedAt }
});

// ==================== Storage ====================

async function readData() {
  if (!(await fs.pathExists(DATA_FILE))) {
    await fs.writeJson(DATA_FILE, defaultData(), { spaces: 2 });
  }
  // If the file is corrupted this THROWS on purpose.
  // We never return empty data, otherwise the next write would wipe everything.
  const data = await fs.readJson(DATA_FILE);
  return { ...defaultData(), ...data };
}

// Atomic write: write to a temp file, then rename over the real one
async function writeData(data) {
  const tmp = `${DATA_FILE}.${process.pid}.tmp`;
  await fs.writeJson(tmp, data, { spaces: 2 });
  await fs.move(tmp, DATA_FILE, { overwrite: true });
}

// All read-modify-write operations go through this queue,
// so two requests can never overwrite each other's changes.
let queue = Promise.resolve();
function transaction(fn) {
  const run = queue.then(async () => {
    const data = await readData();
    const result = await fn(data);
    await writeData(data);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

// Read-only access (no need to write back)
function readOnly(fn) {
  const run = queue.then(async () => fn(await readData()));
  queue = run.catch(() => {});
  return run;
}

// ==================== Utilities ====================

function paginate(array, page = 1, limit = 10) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const start = (p - 1) * l;
  return {
    page: p,
    limit: l,
    total: array.length,
    pages: Math.ceil(array.length / l),
    data: array.slice(start, start + l),
  };
}

const nowISO = () => new Date().toISOString();

function validateEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function parseIntStrict(value, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return NaN;
  return n;
}

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });

const signToken = (user) =>
  jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '7d' });

// Simple in-memory login rate limiter (per IP)
const attempts = new Map();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

function loginLimiter(req, res, next) {
  const key = req.ip;
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now - entry.start > WINDOW_MS) {
    attempts.set(key, { start: now, count: 1 });
    return next();
  }
  entry.count += 1;
  if (entry.count > MAX_ATTEMPTS) {
    return res.status(429).json({ error: 'Too many attempts, try again later' });
  }
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (now - v.start > WINDOW_MS) attempts.delete(k);
}, WINDOW_MS).unref();

// ==================== Auth Middleware ====================

// Loads the user from the DB on every request, so role changes
// and deleted users take effect immediately (not after the token expires).
const authMiddleware = ah(async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new HttpError(401, 'Unauthorized');
  }
  let payload;
  try {
    payload = jwt.verify(header.slice(7), JWT_SECRET);
  } catch {
    throw new HttpError(401, 'Invalid token');
  }
  const user = await readOnly((data) => data.users.find((u) => u.id === payload.id));
  if (!user) throw new HttpError(401, 'User no longer exists');
  req.user = publicUser(user);
  next();
});

function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return next(new HttpError(403, 'Forbidden: admin only'));
  }
  next();
}

// ==================== Seed Admin ====================

async function ensureAdminExists() {
  await transaction(async (data) => {
    if (data.users.some((u) => u.role === 'admin')) return;
    const email = (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase();
    let password = process.env.ADMIN_PASSWORD;
    let generated = false;
    if (!password) {
      password = crypto.randomBytes(9).toString('base64url');
      generated = true;
    }
    data.users.push({
      id: uuidv4(),
      name: 'Admin',
      email,
      passwordHash: await bcrypt.hash(password, 10),
      role: 'admin',
    });
    console.log(`Admin user created: ${email}`);
    if (generated) {
      console.log(`Generated admin password (shown once, save it now): ${password}`);
    }
  });
}

// ==================== Routes ====================

// ---- Auth ----
app.post('/auth/register', ah(async (req, res) => {
  const { name, email, password } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' || typeof password !== 'string') {
    throw new HttpError(400, 'Name, email and password are required');
  }
  const cleanEmail = email.trim().toLowerCase();
  if (!validateEmail(cleanEmail)) throw new HttpError(400, 'Invalid email');
  if (password.length < 8 || password.length > 72) {
    throw new HttpError(400, 'Password must be between 8 and 72 characters');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await transaction(async (data) => {
    if (data.users.some((u) => u.email === cleanEmail)) {
      throw new HttpError(409, 'Email already registered');
    }
    const u = { id: uuidv4(), name: name.trim().slice(0, 100), email: cleanEmail, passwordHash, role: 'user' };
    data.users.push(u);
    return u;
  });

  res.status(201).json({ user: publicUser(user), token: signToken(user) });
}));

app.post('/auth/login', loginLimiter, ah(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new HttpError(400, 'Email and password required');
  }
  const cleanEmail = email.trim().toLowerCase();
  const user = await readOnly((data) => data.users.find((u) => u.email === cleanEmail));
  const ok = user && (await bcrypt.compare(password, user.passwordHash));
  if (!ok) throw new HttpError(401, 'Invalid credentials');
  res.json({ user: publicUser(user), token: signToken(user) });
}));

// ---- Books ----
app.post('/books', authMiddleware, adminOnly, ah(async (req, res) => {
  const { title, author, isbn, copiesTotal, tags } = req.body || {};
  if (typeof title !== 'string' || !title.trim() || typeof author !== 'string' || !author.trim()) {
    throw new HttpError(400, 'Title and author are required');
  }
  const copies = parseIntStrict(copiesTotal, { min: 1, max: 1000, fallback: 1 });
  if (Number.isNaN(copies)) throw new HttpError(400, 'copiesTotal must be an integer between 1 and 1000');

  const book = await transaction(async (data) => {
    const b = {
      id: uuidv4(),
      title: title.trim(),
      author: author.trim(),
      isbn: isbn ? String(isbn).trim() : null,
      copiesTotal: copies,
      copiesAvailable: copies,
      tags: Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : [],
      createdAt: nowISO(),
    };
    data.books.push(b);
    return b;
  });
  res.status(201).json({ book });
}));

app.get('/books', ah(async (req, res) => {
  const { q, page = 1, limit = 20, tag } = req.query;
  const list = await readOnly((data) => {
    let l = data.books.slice();
    if (q) {
      const qq = String(q).toLowerCase();
      l = l.filter((b) =>
        b.title?.toLowerCase().includes(qq) ||
        b.author?.toLowerCase().includes(qq) ||
        b.isbn?.toLowerCase().includes(qq)
      );
    }
    if (tag) {
      l = l.filter((b) => Array.isArray(b.tags) && b.tags.includes(String(tag)));
    }
    return l;
  });
  res.json(paginate(list, page, limit));
}));

app.get('/books/:id', ah(async (req, res) => {
  const book = await readOnly((data) => data.books.find((b) => b.id === req.params.id));
  if (!book) throw new HttpError(404, 'Book not found');
  res.json({ book });
}));

app.put('/books/:id', authMiddleware, adminOnly, ah(async (req, res) => {
  const { title, author, isbn, copiesTotal, tags } = req.body || {};
  const book = await transaction(async (data) => {
    const b = data.books.find((x) => x.id === req.params.id);
    if (!b) throw new HttpError(404, 'Book not found');

    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'Invalid title');
      b.title = title.trim();
    }
    if (author !== undefined) {
      if (typeof author !== 'string' || !author.trim()) throw new HttpError(400, 'Invalid author');
      b.author = author.trim();
    }
    if (isbn !== undefined) b.isbn = isbn ? String(isbn).trim() : null;
    if (tags !== undefined) {
      if (!Array.isArray(tags)) throw new HttpError(400, 'tags must be an array');
      b.tags = tags.map((t) => String(t).trim()).filter(Boolean);
    }
    if (copiesTotal !== undefined) {
      const n = parseIntStrict(copiesTotal, { min: 1, max: 1000, fallback: b.copiesTotal });
      if (Number.isNaN(n)) throw new HttpError(400, 'copiesTotal must be an integer between 1 and 1000');
      const borrowedNow = b.copiesTotal - b.copiesAvailable;
      if (n < borrowedNow) {
        throw new HttpError(400, `Cannot set copiesTotal below currently borrowed copies (${borrowedNow})`);
      }
      b.copiesTotal = n;
      b.copiesAvailable = n - borrowedNow;
    }
    return b;
  });
  res.json({ book });
}));

app.delete('/books/:id', authMiddleware, adminOnly, ah(async (req, res) => {
  await transaction(async (data) => {
    const idx = data.books.findIndex((x) => x.id === req.params.id);
    if (idx === -1) throw new HttpError(404, 'Book not found');
    if (data.borrows.some((b) => b.bookId === req.params.id && !b.returnedAt)) {
      throw new HttpError(409, 'Book has active borrows and cannot be deleted');
    }
    data.books.splice(idx, 1);
  });
  res.status(204).end();
}));

// ---- Borrowing ----
app.post('/borrow', authMiddleware, ah(async (req, res) => {
  const { bookId, days } = req.body || {};
  if (typeof bookId !== 'string' || !bookId) throw new HttpError(400, 'bookId is required');
  const d = parseIntStrict(days, { min: 1, max: 60, fallback: 14 });
  if (Number.isNaN(d)) throw new HttpError(400, 'days must be an integer between 1 and 60');

  const record = await transaction(async (data) => {
    const book = data.books.find((b) => b.id === bookId);
    if (!book) throw new HttpError(404, 'Book not found');
    if (book.copiesAvailable < 1) throw new HttpError(409, 'No copies available');

    const already = data.borrows.some((b) => b.userId === req.user.id && b.bookId === bookId && !b.returnedAt);
    if (already) throw new HttpError(409, 'You already borrowed this book');

    const borrowedAt = new Date();
    const dueAt = new Date(borrowedAt.getTime() + d * 86400000);
    const rec = {
      id: uuidv4(),
      userId: req.user.id,
      bookId,
      borrowedAt: borrowedAt.toISOString(),
      dueAt: dueAt.toISOString(),
      returnedAt: null,
    };
    data.borrows.push(rec);
    book.copiesAvailable -= 1;
    return rec;
  });
  res.status(201).json({ borrow: record });
}));

app.post('/return', authMiddleware, ah(async (req, res) => {
  const { borrowId } = req.body || {};
  if (typeof borrowId !== 'string' || !borrowId) throw new HttpError(400, 'borrowId required');

  const rec = await transaction(async (data) => {
    const r = data.borrows.find((b) => b.id === borrowId);
    if (!r) throw new HttpError(404, 'Borrow record not found');
    if (r.userId !== req.user.id && req.user.role !== 'admin') {
      throw new HttpError(403, 'Not allowed');
    }
    if (r.returnedAt) throw new HttpError(409, 'Already returned');

    r.returnedAt = nowISO();
    const book = data.books.find((b) => b.id === r.bookId);
    if (book) book.copiesAvailable = Math.min(book.copiesTotal, book.copiesAvailable + 1);
    return r;
  });
  res.json({ returned: rec });
}));

// My borrows (admin sees everyone's, can filter with ?userId=)
app.get('/borrows', authMiddleware, ah(async (req, res) => {
  const { page = 1, limit = 20, active, userId } = req.query;
  const list = await readOnly((data) => {
    let l = data.borrows.slice();
    if (req.user.role === 'admin') {
      if (userId) l = l.filter((b) => b.userId === String(userId));
    } else {
      l = l.filter((b) => b.userId === req.user.id);
    }
    if (active === 'true') l = l.filter((b) => !b.returnedAt);
    return l
      .map((b) => ({ ...b, bookTitle: data.books.find((x) => x.id === b.bookId)?.title ?? null }))
      .sort((a, b) => b.borrowedAt.localeCompare(a.borrowedAt));
  });
  res.json(paginate(list, page, limit));
}));

// ---- Health ----
app.get('/health', (req, res) => res.json({ status: 'ok', time: nowISO() }));

// ==================== Error Handling ====================

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error('Unexpected error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ==================== Start Server ====================

(async () => {
  try {
    await ensureAdminExists();
    app.listen(PORT, () => {
      console.log(`Library backend running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
})();
