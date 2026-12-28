const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'koltube_kolomin_studio_v2_secret_2026';
const DB_FILE = path.join(__dirname, 'db.json');
const DB_BACKUP_DIR = path.join(__dirname, 'backups');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

[UPLOADS_DIR, DB_BACKUP_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Безопасность заголовков (улучшение #1)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Простой rate-limiter в памяти (улучшение #2)
const rateMap = new Map();
function rateLimit(maxPerMin = 180) {
  return (req, res, next) => {
    const ip = req.ip || 'local';
    const now = Date.now();
    const entry = rateMap.get(ip) || { count: 0, reset: now + 60000 };
    if (now > entry.reset) {
      entry.count = 0;
      entry.reset = now + 60000;
    }
    entry.count += 1;
    rateMap.set(ip, entry);
    if (entry.count > maxPerMin) {
      return res.status(429).json({ error: 'Слишком много запросов. Повторите через минуту.' });
    }
    next();
  };
}

app.use(rateLimit(240));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

// Валидация расширений загружаемых файлов (улучшение #3)
const ALLOWED_VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogg']);
const ALLOWED_IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${uuidv4()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'video' && !ALLOWED_VIDEO.has(ext)) {
      return cb(new Error('Недопустимый формат видео'));
    }
    if ((file.fieldname === 'thumbnail' || file.fieldname === 'avatar' || file.fieldname === 'banner') && !ALLOWED_IMAGE.has(ext)) {
      return cb(new Error('Недопустимый формат изображения'));
    }
    cb(null, true);
  }
});

// Атомарная работа с БД + автобэкап (улучшения #4, #5)
function createDefaultDB() {
  return {
    users: [],
    videos: [],
    comments: [],
    streams: [],
    playlists: [],
    verifications: [],
    reports: [],
    notifications: [],
    auditLogs: [],
    payouts: [],
    settings: {
      maintenanceMode: false,
      announcement: '',
      cpmRate: 0.15,
      minPayout: 500,
      allowRegistration: true
    }
  };
}

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = createDefaultDB();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const def = createDefaultDB();
  return { ...def, ...raw, settings: { ...def.settings, ...(raw.settings || {}) } };
}

let saveCounter = 0;
function saveDB(db) {
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2));
  fs.renameSync(tmpFile, DB_FILE);
  saveCounter += 1;
  if (saveCounter % 15 === 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(DB_FILE, path.join(DB_BACKUP_DIR, `db-${stamp}.json`));
    const files = fs.readdirSync(DB_BACKUP_DIR).sort();
    while (files.length > 10) {
      fs.unlinkSync(path.join(DB_BACKUP_DIR, files.shift()));
    }
  }
}

function addAudit(db, actorId, action, details) {
  db.auditLogs.push({
    id: uuidv4(),
    actorId,
    action,
    details,
    createdAt: new Date().toISOString()
  });
  if (db.auditLogs.length > 500) db.auditLogs = db.auditLogs.slice(-500);
}

function initSystemAccounts() {
  const db = loadDB();
  let changed = false;

  if (!db.users.find(u => u.username === 'kolominstudio')) {
    db.users.push({
      id: uuidv4(),
      channelName: 'Kolomin Studio',
      username: 'kolominstudio',
      passwordHash: bcrypt.hashSync('Kilka1234', 10),
      avatar: '',
      banner: '',
      description: 'Официальный канал компании Kolomin Studio — создателей KolTube Pro.',
      verified: true,
      monetized: true,
      balance: 10000,
      isSuperAdmin: true,
      isSupport: false,
      banned: false,
      banReason: '',
      themePref: 'dark',
      subscribers: [],
      subscriptions: [],
      watchLater: [],
      history: [],
      likedVideos: [],
      bookmarks: [],
      createdAt: new Date().toISOString()
    });
    changed = true;
  }

  if (!db.users.find(u => u.isSupport)) {
    db.users.push({
      id: uuidv4(),
      channelName: 'Поддержка KolTube',
      username: 'support',
      passwordHash: bcrypt.hashSync(uuidv4(), 10),
      avatar: '',
      banner: '',
      description: 'Официальная служба поддержки и верификации KolTube от Kolomin Studio.',
      verified: true,
      monetized: false,
      balance: 0,
      isSuperAdmin: false,
      isSupport: true,
      banned: false,
      banReason: '',
      themePref: 'dark',
      subscribers: [],
      subscriptions: [],
      watchLater: [],
      history: [],
      likedVideos: [],
      bookmarks: [],
      createdAt: new Date().toISOString()
    });
    changed = true;
  }

  if (changed) saveDB(db);
}
initSystemAccounts();

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, ...safe } = u;
  return safe;
}

function authMiddleware(req, res, next) {
  const h = req.headers.authorization;
  if (!h) return res.status(401).json({ error: 'Требуется авторизация' });
  const token = h.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const db = loadDB();
    const user = db.users.find(u => u.id === decoded.id);
    if (!user) return res.status(401).json({ error: 'Пользователь не найден' });
    if (user.banned) return res.status(403).json({ error: `Аккаунт заблокирован: ${user.banReason || 'нарушение правил'}` });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Недействительный токен' });
  }
}

function optionalAuth(req, res, next) {
  const h = req.headers.authorization;
  if (h) {
    try {
      const decoded = jwt.verify(h.split(' ')[1], JWT_SECRET);
      const db = loadDB();
      req.user = db.users.find(u => u.id === decoded.id) || null;
    } catch {
      req.user = null;
    }
  }
  next();
}

function superAdminOnly(req, res, next) {
  if (!req.user?.isSuperAdmin) return res.status(403).json({ error: 'Только для Супер-Админа Kolomin Studio' });
  next();
}

// ==================== СИСТЕМНЫЕ И АНАЛИТИЧЕСКИЕ МАРШРУТЫ ====================

app.get('/api/system/status', (req, res) => {
  const db = loadDB();
  const totalViews = db.videos.reduce((s, v) => s + (v.views || 0), 0);
  res.json({
    ok: true,
    version: '2.0.0',
    uptimeSec: Math.floor(process.uptime()),
    settings: db.settings,
    stats: {
      users: db.users.length,
      videos: db.videos.filter(v => !v.isShort).length,
      shorts: db.videos.filter(v => v.isShort).length,
      activeStreams: db.streams.filter(s => s.isLive).length,
      comments: db.comments.length,
      totalViews
    }
  });
});

// ==================== АВТОРИЗАЦИЯ ====================

app.post('/api/auth/register', (req, res) => {
  const db = loadDB();
  if (!db.settings.allowRegistration) {
    return res.status(403).json({ error: 'Регистрация временно приостановлена' });
  }
  const { channelName, username, password } = req.body;
  if (!channelName || !username || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Заполните все поля (пароль от 6 символов)' });
  }
  const cleanUser = String(username).toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (cleanUser.length < 3) return res.status(400).json({ error: 'Логин минимум 3 символа (a-z, 0-9, _)' });
  if (db.users.find(u => u.username === cleanUser)) return res.status(400).json({ error: 'Логин занят' });

  const newUser = {
    id: uuidv4(),
    channelName: String(channelName).trim().slice(0, 60),
    username: cleanUser,
    passwordHash: bcrypt.hashSync(password, 10),
    avatar: '',
    banner: '',
    description: '',
    verified: false,
    monetized: false,
    balance: 0,
    isSuperAdmin: false,
    isSupport: false,
    banned: false,
    banReason: '',
    themePref: 'dark',
    subscribers: [],
    subscriptions: [],
    watchLater: [],
    history: [],
    likedVideos: [],
    bookmarks: [],
    createdAt: new Date().toISOString()
  };
  db.users.push(newUser);
  saveDB(db);
  const token = jwt.sign({ id: newUser.id }, JWT_SECRET, { expiresIn: '14d' });
  res.json({ token, user: sanitizeUser(newUser) });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  const db = loadDB();
  const clean = String(username || '').toLowerCase().replace(/^@/, '');
  const user = db.users.find(u => u.username === clean);
  if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }
  if (user.banned) return res.status(403).json({ error: 'Аккаунт заблокирован' });
  const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '14d' });
  res.json({ token, user: sanitizeUser(user) });
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
  const db = loadDB();
  const notifications = db.notifications.filter(n => n.userId === req.user.id).reverse().slice(0, 50);
  const playlists = db.playlists.filter(p => p.ownerId === req.user.id);
  const payouts = db.payouts.filter(p => p.userId === req.user.id).reverse();
  res.json({ user: sanitizeUser(req.user), notifications, playlists, payouts });
});

app.post('/api/notifications/read', authMiddleware, (req, res) => {
  const db = loadDB();
  db.notifications.forEach(n => { if (n.userId === req.user.id) n.read = true; });
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/notifications/clear', authMiddleware, (req, res) => {
  const db = loadDB();
  db.notifications = db.notifications.filter(n => n.userId !== req.user.id);
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/users/update', authMiddleware, upload.fields([
  { name: 'avatar', maxCount: 1 },
  { name: 'banner', maxCount: 1 }
]), (req, res) => {
  const db = loadDB();
  const user = db.users.find(u => u.id === req.user.id);
  if (req.body.channelName) user.channelName = String(req.body.channelName).trim().slice(0, 60);
  if (req.body.description !== undefined) user.description = String(req.body.description).trim().slice(0, 1000);
  if (req.body.themePref) user.themePref = req.body.themePref === 'light' ? 'light' : 'dark';
  if (req.files?.avatar?.[0]) user.avatar = `/uploads/${req.files.avatar[0].filename}`;
  if (req.files?.banner?.[0]) user.banner = `/uploads/${req.files.banner[0].filename}`;
  saveDB(db);
  res.json({ user: sanitizeUser(user) });
});

// ==================== ВИДЕО, ПОИСК, СОРТИРОВКА И ПЛЕЙЛИСТЫ ====================

app.get('/api/videos', (req, res) => {
  const db = loadDB();
  const { isShort, category, search, sort = 'mixed', authorId, tag } = req.query;

  let list = db.videos.map(v => {
    const author = db.users.find(u => u.id === v.authorId);
    return { ...v, author: sanitizeUser(author) };
  }).filter(v => v.author && !v.author.banned && (v.visibility || 'public') === 'public');

  if (isShort === 'true') list = list.filter(v => v.isShort);
  else if (isShort === 'false') list = list.filter(v => !v.isShort);
  if (authorId) list = list.filter(v => v.authorId === authorId);
  if (category && category !== 'Все') list = list.filter(v => v.category === category);
  if (tag) {
    const t = String(tag).toLowerCase();
    list = list.filter(v => (v.tags || []).some(x => x.toLowerCase() === t));
  }
  if (search) {
    const q = String(search).toLowerCase();
    list = list.filter(v =>
      v.title.toLowerCase().includes(q) ||
      (v.description || '').toLowerCase().includes(q) ||
      (v.tags || []).some(t => t.toLowerCase().includes(q)) ||
      v.author.channelName.toLowerCase().includes(q)
    );
  }

  if (sort === 'views') list.sort((a, b) => b.views - a.views);
  else if (sort === 'new') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  else if (sort === 'likes') list.sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0));
  else list.sort(() => Math.random() - 0.5);

  res.json({ videos: list });
});

app.post('/api/videos/upload', authMiddleware, upload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 }
]), (req, res) => {
  if (!req.files?.video?.[0]) return res.status(400).json({ error: 'Выберите видеофайл' });
  const db = loadDB();
  const tags = String(req.body.tags || '')
    .split(',')
    .map(t => t.trim().replace(/^#/, ''))
    .filter(Boolean)
    .slice(0, 10);

  const newVideo = {
    id: uuidv4(),
    authorId: req.user.id,
    title: String(req.body.title || 'Без названия').trim().slice(0, 120),
    description: String(req.body.description || '').trim().slice(0, 3000),
    category: req.body.category || 'Развлечения',
    tags,
    visibility: req.body.visibility === 'unlisted' ? 'unlisted' : 'public',
    isShort: req.body.isShort === 'true',
    videoUrl: `/uploads/${req.files.video[0].filename}`,
    thumbnailUrl: req.files?.thumbnail?.[0] ? `/uploads/${req.files.thumbnail[0].filename}` : '',
    fileSize: req.files.video[0].size,
    views: 0,
    likes: [],
    dislikes: [],
    createdAt: new Date().toISOString()
  };

  db.videos.push(newVideo);
  // Уведомления подписчикам
  const author = db.users.find(u => u.id === req.user.id);
  (author?.subscribers || []).forEach(subId => {
    db.notifications.push({
      id: uuidv4(),
      userId: subId,
      fromName: author.channelName,
      text: `Опубликовано новое видео: «${newVideo.title}»`,
      read: false,
      createdAt: new Date().toISOString()
    });
  });

  saveDB(db);
  res.json({ video: newVideo });
});

app.get('/api/videos/:id', optionalAuth, (req, res) => {
  const db = loadDB();
  const video = db.videos.find(v => v.id === req.params.id);
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });

  video.views += 1;
  const author = db.users.find(u => u.id === video.authorId);
  if (author && author.monetized) {
    const cpm = db.settings.cpmRate || 0.15;
    author.balance = Number((author.balance + cpm).toFixed(2));
  }

  if (req.user) {
    const u = db.users.find(x => x.id === req.user.id);
    if (u) u.history = [video.id, ...u.history.filter(id => id !== video.id)].slice(0, 100);
  }

  saveDB(db);
  res.json({ video: { ...video, author: sanitizeUser(author) } });
});

app.patch('/api/videos/:id', authMiddleware, (req, res) => {
  const db = loadDB();
  const video = db.videos.find(v => v.id === req.params.id);
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });
  if (video.authorId !== req.user.id && !req.user.isSuperAdmin) return res.status(403).json({ error: 'Нет прав' });

  if (req.body.title) video.title = String(req.body.title).trim().slice(0, 120);
  if (req.body.description !== undefined) video.description = String(req.body.description).trim().slice(0, 3000);
  if (req.body.category) video.category = req.body.category;
  if (req.body.visibility) video.visibility = req.body.visibility;
  saveDB(db);
  res.json({ video });
});

app.post('/api/videos/:id/react', authMiddleware, (req, res) => {
  const { type } = req.body;
  const db = loadDB();
  const video = db.videos.find(v => v.id === req.params.id);
  const user = db.users.find(u => u.id === req.user.id);
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });

  const uid = req.user.id;
  if (type === 'like') {
    video.dislikes = video.dislikes.filter(id => id !== uid);
    if (video.likes.includes(uid)) {
      video.likes = video.likes.filter(id => id !== uid);
      user.likedVideos = (user.likedVideos || []).filter(id => id !== video.id);
    } else {
      video.likes.push(uid);
      user.likedVideos = [video.id, ...(user.likedVideos || []).filter(id => id !== video.id)];
    }
  } else if (type === 'dislike') {
    video.likes = video.likes.filter(id => id !== uid);
    user.likedVideos = (user.likedVideos || []).filter(id => id !== video.id);
    if (video.dislikes.includes(uid)) video.dislikes = video.dislikes.filter(id => id !== uid);
    else video.dislikes.push(uid);
  }
  saveDB(db);
  res.json({ likes: video.likes, dislikes: video.dislikes });
});

app.post('/api/videos/:id/watch-later', authMiddleware, (req, res) => {
  const db = loadDB();
  const u = db.users.find(x => x.id === req.user.id);
  const vid = req.params.id;
  let added = false;
  if (u.watchLater.includes(vid)) u.watchLater = u.watchLater.filter(id => id !== vid);
  else { u.watchLater.unshift(vid); added = true; }
  saveDB(db);
  res.json({ added, watchLater: u.watchLater });
});

// Плейлисты пользователя
app.post('/api/playlists', authMiddleware, (req, res) => {
  const db = loadDB();
  const pl = {
    id: uuidv4(),
    ownerId: req.user.id,
    name: String(req.body.name || 'Новый плейлист').trim().slice(0, 80),
    videoIds: [],
    createdAt: new Date().toISOString()
  };
  db.playlists.push(pl);
  saveDB(db);
  res.json({ playlist: pl });
});

app.post('/api/playlists/:id/toggle-video', authMiddleware, (req, res) => {
  const db = loadDB();
  const pl = db.playlists.find(p => p.id === req.params.id && p.ownerId === req.user.id);
  if (!pl) return res.status(404).json({ error: 'Плейлист не найден' });
  const { videoId } = req.body;
  let added = false;
  if (pl.videoIds.includes(videoId)) pl.videoIds = pl.videoIds.filter(id => id !== videoId);
  else { pl.videoIds.push(videoId); added = true; }
  saveDB(db);
  res.json({ added, playlist: pl });
});

// ==================== КОММЕНТАРИИ ====================

app.get('/api/videos/:id/comments', (req, res) => {
  const db = loadDB();
  const sort = req.query.sort || 'top';
  const list = db.comments
    .filter(c => c.videoId === req.params.id)
    .map(c => ({ ...c, author: sanitizeUser(db.users.find(u => u.id === c.authorId)) }));

  if (sort === 'new') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  else list.sort((a, b) => (b.likes?.length || 0) - (a.likes?.length || 0));
  list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  res.json({ comments: list });
});

app.post('/api/videos/:id/comments', authMiddleware, (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Введите текст комментария' });
  const db = loadDB();
  const video = db.videos.find(v => v.id === req.params.id);
  const comment = {
    id: uuidv4(),
    videoId: req.params.id,
    authorId: req.user.id,
    parentId: req.body.parentId || null,
    text: text.slice(0, 1500),
    likes: [],
    dislikes: [],
    heartedByAuthor: false,
    pinned: false,
    createdAt: new Date().toISOString()
  };
  db.comments.push(comment);
  if (video && video.authorId !== req.user.id) {
    db.notifications.push({
      id: uuidv4(),
      userId: video.authorId,
      fromName: req.user.channelName,
      text: `Новый комментарий к «${video.title}»: ${comment.text.slice(0, 80)}`,
      read: false,
      createdAt: new Date().toISOString()
    });
  }
  saveDB(db);
  res.json({ comment: { ...comment, author: sanitizeUser(req.user) } });
});

app.post('/api/comments/:id/action', authMiddleware, (req, res) => {
  const { action } = req.body;
  const db = loadDB();
  const idx = db.comments.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Комментарий не найден' });
  const comment = db.comments[idx];
  const video = db.videos.find(v => v.id === comment.videoId);
  const uid = req.user.id;
  const isAuthor = video && video.authorId === uid;

  if (action === 'like') {
    comment.dislikes = comment.dislikes.filter(id => id !== uid);
    comment.likes = comment.likes.includes(uid) ? comment.likes.filter(id => id !== uid) : [...comment.likes, uid];
  } else if (action === 'dislike') {
    comment.likes = comment.likes.filter(id => id !== uid);
    comment.dislikes = comment.dislikes.includes(uid) ? comment.dislikes.filter(id => id !== uid) : [...comment.dislikes, uid];
  } else if (action === 'heart' && isAuthor) comment.heartedByAuthor = !comment.heartedByAuthor;
  else if (action === 'pin' && isAuthor) {
    const next = !comment.pinned;
    db.comments.forEach(c => { if (c.videoId === comment.videoId) c.pinned = false; });
    comment.pinned = next;
  } else if (action === 'delete' && (comment.authorId === uid || isAuthor || req.user.isSuperAdmin)) {
    db.comments.splice(idx, 1);
  }
  saveDB(db);
  res.json({ ok: true });
});

// ==================== КАНАЛЫ, СТУДИЯ, ВЫПЛАТЫ И БИБЛИОТЕКА ====================

app.get('/api/channels/:idOrUsername', (req, res) => {
  const db = loadDB();
  const param = String(req.params.idOrUsername).replace(/^@/, '').toLowerCase();
  const channel = db.users.find(u => u.id === req.params.idOrUsername || u.username === param);
  if (!channel) return res.status(404).json({ error: 'Канал не найден' });
  const videos = db.videos.filter(v => v.authorId === channel.id && !v.isShort && (v.visibility || 'public') === 'public');
  const shorts = db.videos.filter(v => v.authorId === channel.id && v.isShort && (v.visibility || 'public') === 'public');
  const totalViews = [...videos, ...shorts].reduce((s, v) => s + v.views, 0);
  res.json({ channel: sanitizeUser(channel), videos, shorts, totalViews });
});

app.post('/api/channels/:id/subscribe', authMiddleware, (req, res) => {
  const db = loadDB();
  const target = db.users.find(u => u.id === req.params.id);
  const current = db.users.find(u => u.id === req.user.id);
  if (!target || target.id === current.id) return res.status(400).json({ error: 'Невозможно подписаться' });

  let subscribed = false;
  if (current.subscriptions.includes(target.id)) {
    current.subscriptions = current.subscriptions.filter(id => id !== target.id);
    target.subscribers = target.subscribers.filter(id => id !== current.id);
  } else {
    current.subscriptions.push(target.id);
    target.subscribers.push(current.id);
    subscribed = true;
  }
  saveDB(db);
  res.json({ subscribed, subscribersCount: target.subscribers.length });
});

app.post('/api/channels/:id/sponsor', authMiddleware, (req, res) => {
  const sum = Math.max(10, Number(req.body.amount) || 299);
  const db = loadDB();
  const target = db.users.find(u => u.id === req.params.id);
  if (!target || !target.monetized) return res.status(400).json({ error: 'Монетизация канала выключена' });
  target.balance = Number((target.balance + sum).toFixed(2));
  db.notifications.push({
    id: uuidv4(),
    userId: target.id,
    fromName: 'Монетизация KolTube',
    text: `${req.user.channelName} оформил спонсорство на ${sum} ₽!`,
    read: false,
    createdAt: new Date().toISOString()
  });
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/studio/payout', authMiddleware, (req, res) => {
  const db = loadDB();
  const u = db.users.find(x => x.id === req.user.id);
  const minPay = db.settings.minPayout || 500;
  const amount = Number(req.body.amount) || u.balance;
  if (amount < minPay || amount > u.balance) {
    return res.status(400).json({ error: `Сумма вывода должна быть от ${minPay} ₽ и не превышать баланс` });
  }
  u.balance = Number((u.balance - amount).toFixed(2));
  const payout = {
    id: uuidv4(),
    userId: u.id,
    amount,
    method: req.body.method || 'Карта / СБП',
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  db.payouts.push(payout);
  saveDB(db);
  res.json({ payout, balance: u.balance });
});

app.get('/api/library', authMiddleware, (req, res) => {
  const db = loadDB();
  const u = db.users.find(x => x.id === req.user.id);
  const mapVideos = ids => ids.map(id => {
    const v = db.videos.find(x => x.id === id);
    if (!v) return null;
    return { ...v, author: sanitizeUser(db.users.find(a => a.id === v.authorId)) };
  }).filter(Boolean);

  const subVideos = db.videos
    .filter(v => u.subscriptions.includes(v.authorId))
    .map(v => ({ ...v, author: sanitizeUser(db.users.find(a => a.id === v.authorId)) }));

  const myVideos = db.videos
    .filter(v => v.authorId === u.id)
    .map(v => ({ ...v, author: sanitizeUser(u) }));

  res.json({
    history: mapVideos(u.history),
    watchLater: mapVideos(u.watchLater),
    likedVideos: mapVideos(u.likedVideos || []),
    subscriptionsVideos: subVideos,
    myVideos,
    playlists: db.playlists.filter(p => p.ownerId === u.id)
  });
});

app.post('/api/studio/monetization', authMiddleware, (req, res) => {
  const db = loadDB();
  const u = db.users.find(x => x.id === req.user.id);
  u.monetized = !u.monetized;
  saveDB(db);
  res.json({ monetized: u.monetized });
});

app.post('/api/verification/apply', authMiddleware, (req, res) => {
  const { fullName, contact, links } = req.body;
  const db = loadDB();
  if (db.verifications.find(v => v.userId === req.user.id && v.status === 'pending')) {
    return res.status(400).json({ error: 'Заявка уже на рассмотрении' });
  }
  db.verifications.push({
    id: uuidv4(),
    userId: req.user.id,
    channelName: req.user.channelName,
    username: req.user.username,
    fullName,
    contact,
    links,
    status: 'pending',
    createdAt: new Date().toISOString()
  });
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/reports', authMiddleware, (req, res) => {
  const db = loadDB();
  db.reports.push({
    id: uuidv4(),
    reporterId: req.user.id,
    reporterName: req.user.channelName,
    targetType: req.body.targetType,
    targetId: req.body.targetId,
    targetTitle: req.body.targetTitle || req.body.targetId,
    reason: String(req.body.reason || '').slice(0, 1000),
    status: 'open',
    createdAt: new Date().toISOString()
  });
  saveDB(db);
  res.json({ ok: true });
});

// ==================== СТРИМЫ ====================

const activeStreams = new Map();

app.get('/api/streams', (req, res) => {
  const db = loadDB();
  const list = db.streams.filter(s => s.isLive).map(s => {
    const room = activeStreams.get(s.id);
    return {
      ...s,
      author: sanitizeUser(db.users.find(u => u.id === s.authorId)),
      viewers: room ? room.watchers.size + 1 : 1
    };
  });
  res.json({ streams: list });
});

app.post('/api/streams/start', authMiddleware, (req, res) => {
  const db = loadDB();
  db.streams.forEach(s => { if (s.authorId === req.user.id) s.isLive = false; });
  const stream = {
    id: uuidv4(),
    authorId: req.user.id,
    title: String(req.body.title || `Эфир ${req.user.channelName}`).slice(0, 120),
    isLive: true,
    createdAt: new Date().toISOString()
  };
  db.streams.push(stream);
  saveDB(db);
  res.json({ stream: { ...stream, author: sanitizeUser(req.user) } });
});

app.post('/api/streams/:id/stop', authMiddleware, (req, res) => {
  const db = loadDB();
  const stream = db.streams.find(s => s.id === req.params.id);
  if (stream && (stream.authorId === req.user.id || req.user.isSuperAdmin)) {
    stream.isLive = false;
    saveDB(db);
    io.to(`stream_${stream.id}`).emit('stream-ended');
    activeStreams.delete(stream.id);
  }
  res.json({ ok: true });
});

// ==================== СУПЕР-АДМИН ====================

app.get('/api/admin/dashboard', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  res.json({
    users: db.users.map(sanitizeUser),
    videos: db.videos,
    comments: db.comments,
    verifications: db.verifications,
    reports: db.reports,
    payouts: db.payouts,
    auditLogs: db.auditLogs.slice(-100).reverse(),
    settings: db.settings,
    supportUser: sanitizeUser(db.users.find(u => u.isSupport))
  });
});

app.post('/api/admin/settings', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  db.settings = {
    ...db.settings,
    maintenanceMode: Boolean(req.body.maintenanceMode),
    announcement: String(req.body.announcement || '').slice(0, 300),
    cpmRate: Math.max(0.01, Number(req.body.cpmRate) || 0.15),
    minPayout: Math.max(50, Number(req.body.minPayout) || 500),
    allowRegistration: Boolean(req.body.allowRegistration)
  };
  addAudit(db, req.user.id, 'update_settings', JSON.stringify(db.settings));
  saveDB(db);
  res.json({ settings: db.settings });
});

app.post('/api/admin/users/:id/action', authMiddleware, superAdminOnly, (req, res) => {
  const { action, reason, bonus } = req.body;
  const db = loadDB();
  const idx = db.users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Пользователь не найден' });
  const target = db.users[idx];

  if (action === 'toggleVerify') target.verified = !target.verified;
  else if (action === 'toggleMonetization') target.monetized = !target.monetized;
  else if (action === 'toggleBan' && !target.isSuperAdmin) {
    target.banned = !target.banned;
    target.banReason = target.banned ? (reason || 'Нарушение правил KolTube') : '';
  } else if (action === 'addBalance') {
    target.balance = Number((target.balance + (Number(bonus) || 100)).toFixed(2));
  } else if (action === 'delete' && !target.isSuperAdmin && !target.isSupport) {
    db.users.splice(idx, 1);
    db.videos = db.videos.filter(v => v.authorId !== target.id);
    db.comments = db.comments.filter(c => c.authorId !== target.id);
  }
  addAudit(db, req.user.id, `user_${action}`, target.username);
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/admin/support-account', authMiddleware, superAdminOnly, upload.single('avatar'), (req, res) => {
  const db = loadDB();
  const support = db.users.find(u => u.isSupport);
  if (!support) return res.status(404).json({ error: 'Аккаунт поддержки не найден' });
  if (req.body.channelName) support.channelName = String(req.body.channelName).trim().slice(0, 60);
  if (req.body.username) support.username = String(req.body.username).toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (req.file) support.avatar = `/uploads/${req.file.filename}`;
  addAudit(db, req.user.id, 'update_support', support.username);
  saveDB(db);
  res.json({ support: sanitizeUser(support) });
});

app.post('/api/admin/verifications/:id', authMiddleware, superAdminOnly, (req, res) => {
  const { decision } = req.body;
  const db = loadDB();
  const ver = db.verifications.find(v => v.id === req.params.id);
  if (!ver) return res.status(404).json({ error: 'Заявка не найдена' });
  ver.status = decision;
  const user = db.users.find(u => u.id === ver.userId);
  const support = db.users.find(u => u.isSupport);
  if (user) {
    if (decision === 'approved') user.verified = true;
    db.notifications.push({
      id: uuidv4(),
      userId: user.id,
      fromName: support ? support.channelName : 'Поддержка KolTube',
      text: decision === 'approved'
        ? 'Заявка на верификацию одобрена! Вашему каналу выдана серая галочка KolTube.'
        : 'Заявка на верификацию отклонена.',
      read: false,
      createdAt: new Date().toISOString()
    });
  }
  addAudit(db, req.user.id, `verification_${decision}`, ver.username);
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/admin/payouts/:id', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  const p = db.payouts.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Выплата не найдена' });
  p.status = req.body.status === 'paid' ? 'paid' : 'rejected';
  if (p.status === 'rejected') {
    const u = db.users.find(x => x.id === p.userId);
    if (u) u.balance = Number((u.balance + p.amount).toFixed(2));
  }
  addAudit(db, req.user.id, `payout_${p.status}`, p.id);
  saveDB(db);
  res.json({ ok: true });
});

app.post('/api/admin/reports/:id', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  const report = db.reports.find(r => r.id === req.params.id);
  if (!report) return res.status(404).json({ error: 'Жалоба не найдена' });
  if (req.body.action === 'deleteTarget') {
    if (report.targetType === 'video') db.videos = db.videos.filter(v => v.id !== report.targetId);
    else if (report.targetType === 'stream') {
      const s = db.streams.find(x => x.id === report.targetId);
      if (s) s.isLive = false;
      io.to(`stream_${report.targetId}`).emit('stream-ended');
    } else if (report.targetType === 'channel') {
      const u = db.users.find(x => x.id === report.targetId);
      if (u && !u.isSuperAdmin) u.banned = true;
    }
  }
  report.status = 'resolved';
  addAudit(db, req.user.id, `report_${req.body.action}`, report.targetTitle);
  saveDB(db);
  res.json({ ok: true });
});

app.delete('/api/admin/videos/:id', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  db.videos = db.videos.filter(v => v.id !== req.params.id);
  db.comments = db.comments.filter(c => c.videoId !== req.params.id);
  addAudit(db, req.user.id, 'delete_video', req.params.id);
  saveDB(db);
  res.json({ ok: true });
});

app.delete('/api/admin/comments/:id', authMiddleware, superAdminOnly, (req, res) => {
  const db = loadDB();
  db.comments = db.comments.filter(c => c.id !== req.params.id);
  saveDB(db);
  res.json({ ok: true });
});

// ==================== SOCKET.IO ====================

io.on('connection', (socket) => {
  socket.on('broadcaster-join', ({ streamId }) => {
    socket.join(`stream_${streamId}`);
    socket.streamId = streamId;
    socket.isBroadcaster = true;
    activeStreams.set(streamId, { broadcasterSocketId: socket.id, watchers: new Set() });
  });

  socket.on('watcher-join', ({ streamId }) => {
    socket.join(`stream_${streamId}`);
    socket.streamId = streamId;
    const room = activeStreams.get(streamId);
    if (room) {
      room.watchers.add(socket.id);
      io.to(room.broadcasterSocketId).emit('watcher-connected', { watcherId: socket.id });
      io.to(`stream_${streamId}`).emit('viewer-count', { count: room.watchers.size + 1 });
    }
  });

  socket.on('webrtc-offer', ({ targetId, sdp }) => io.to(targetId).emit('webrtc-offer', { broadcasterId: socket.id, sdp }));
  socket.on('webrtc-answer', ({ targetId, sdp }) => io.to(targetId).emit('webrtc-answer', { watcherId: socket.id, sdp }));
  socket.on('webrtc-ice', ({ targetId, candidate }) => io.to(targetId).emit('webrtc-ice', { senderId: socket.id, candidate }));

  socket.on('stream-chat-message', ({ streamId, user, text, donateAmount }) => {
    if (!text || !user) return;
    const amount = Math.max(0, Number(donateAmount) || 0);
    if (amount > 0) {
      const db = loadDB();
      const stream = db.streams.find(s => s.id === streamId);
      if (stream) {
        const author = db.users.find(u => u.id === stream.authorId);
        if (author) {
          author.balance = Number((author.balance + amount).toFixed(2));
          saveDB(db);
        }
      }
    }
    io.to(`stream_${streamId}`).emit('stream-chat-message', {
      id: uuidv4(),
      user,
      text: String(text).trim().slice(0, 500),
      donateAmount: amount,
      createdAt: new Date().toISOString()
    });
  });

  socket.on('disconnect', () => {
    const streamId = socket.streamId;
    if (!streamId) return;
    const room = activeStreams.get(streamId);
    if (!room) return;
    if (socket.isBroadcaster) {
      const db = loadDB();
      const s = db.streams.find(x => x.id === streamId);
      if (s) { s.isLive = false; saveDB(db); }
      io.to(`stream_${streamId}`).emit('stream-ended');
      activeStreams.delete(streamId);
    } else {
      room.watchers.delete(socket.id);
      io.to(room.broadcasterSocketId).emit('watcher-disconnected', { watcherId: socket.id });
      io.to(`stream_${streamId}`).emit('viewer-count', { count: room.watchers.size + 1 });
    }
  });
});

server.listen(PORT, () => {
  console.log(`KolTube Pro v2.0 by Kolomin Studio запущен на http://localhost:${PORT}`);
});
