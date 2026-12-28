const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10e6 });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'koltube_kolomin_studio_v5_2026_secret';
const DONATE_SECRET_KEY = 'donate2014'; // Секретный пароль для донатов
const DB_FILE = path.join(__dirname, 'db.json');
const DB_BACKUP_DIR = path.join(__dirname, 'backups');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

[UPLOADS_DIR, DB_BACKUP_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const rateMap = new Map();
function rateLimit(maxPerMin = 400) {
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
      return res.status(429).json({ error: 'Слишком много запросов. Подождите немного.' });
    }
    next();
  };
}

app.use(rateLimit(450));
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/uploads/:filename', (req, res, next) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(UPLOADS_DIR, safeName);
  if (!fs.existsSync(filePath)) return next();
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;
  const ext = path.extname(safeName).toLowerCase();
  if (range && ALLOWED_VIDEO.has(ext)) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 10 * 1024 * 1024, fileSize - 1);
    if (isNaN(start) || start >= fileSize) return res.status(416).end();
    const chunkSize = (end - start) + 1;
    const file = fs.createReadStream(filePath, { start, end });
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': ext === '.webm' ? 'video/webm' : 'video/mp4',
    });
    return file.pipe(res);
  }
  next();
});

app.use('/uploads', express.static(UPLOADS_DIR));


const MAX_UPLOAD_BYTES = 35 * 1024 * 1024 * 1024; // 35 ГБ
const MAX_SHORT_DURATION_SEC = 60;                // 1 минута для KolShorts
const MAX_LONG_DURATION_SEC = 12 * 60 * 60;       // 12 часов (43200 сек) для длинных видео

const ALLOWED_VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogg', '.avi', '.mkv', '.3gp']);
const ALLOWED_IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || (file.fieldname === 'video' ? '.mp4' : '.jpg');
    cb(null, `${uuidv4()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES }, // до 35 ГБ
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (file.fieldname === 'video') {
      if (mime.startsWith('video/') || ALLOWED_VIDEO.has(ext) || !ext) return cb(null, true);
      return cb(new Error('Недопустимый формат видео'));
    }
    if (['thumbnail', 'avatar', 'banner'].includes(file.fieldname)) {
      if (mime.startsWith('image/') || ALLOWED_IMAGE.has(ext) || !ext) return cb(null, true);
      return cb(new Error('Недопустимый формат изображения'));
    }
    cb(null, true);
  }
});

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
    while (files.length > 10) fs.unlinkSync(path.join(DB_BACKUP_DIR, files.shift()));
  }
}

function addAudit(db, actorId, action, details) {
  db.auditLogs.push({ id: uuidv4(), actorId, action, details, createdAt: new Date().toISOString() });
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
      description: 'Официальный канал компании Kolomin Studio — создателей KolTube Pro 2026.',
      verified: true,
      monetized: true,
      balance: 10000,
      isSuperAdmin: true,
      isSupport: false,
      banned: false,
      banReason: '',
      subscribers: [],
      boostedSubscribers: 0,
      subscriptions: [],
      watchLater: [],
      history: [],
      likedVideos: [],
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
      subscribers: [],
      boostedSubscribers: 0,
      subscriptions: [],
      watchLater: [],
      history: [],
      likedVideos: [],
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
  safe.boostedSubscribers = Number(u.boostedSubscribers || 0);
  safe.totalSubscribers = (u.subscribers?.length || 0) + safe.boostedSubscribers;
  return safe;
}

function enrichVideo(v, db) {
  const author = sanitizeUser(db.users.find(u => u.id === v.authorId));
  const boostedLikes = Number(v.boostedLikes || 0);
  return {
    ...v,
    boostedLikes,
    totalLikes: (v.likes?.length || 0) + boostedLikes,
    author
  };
}

function authMiddleware(req, res, next) {
  const h = req.headers.authorization;
  if (!h) return res.status(401).json({ error: 'Требуется авторизация' });
  try {
    const decoded = jwt.verify(h.split(' ')[1], JWT_SECRET);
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
    } catch { req.user = null; }
  }
  next();
}

function superAdminOnly(req, res, next) {
  if (!req.user?.isSuperAdmin) return res.status(403).json({ error: 'Только для Супер-Админа Kolomin Studio' });
  next();
}

// ==================== СИСТЕМА И ПОИСК ====================

app.get('/api/system/status', (req, res) => {
  const db = loadDB();
  const totalViews = db.videos.reduce((s, v) => s + (v.views || 0), 0);
  res.json({
    ok: true,
    version: '5.0.0',
    settings: db.settings,
    stats: {
      users: db.users.length,
      videos: db.videos.filter(v => !v.isShort).length,
      shorts: db.videos.filter(v => v.isShort).length,
      activeStreams: db.streams.filter(s => s.isLive).length,
      totalViews
    }
  });
});

// Глобальный поиск (видео + shorts + каналы)
app.get('/api/search', (req, res) => {
  const db = loadDB();
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json({ videos: [], shorts: [], channels: [] });

  const matchText = (str) => String(str || '').toLowerCase().includes(q);

  const channels = db.users
    .filter(u => !u.banned && (matchText(u.channelName) || matchText(u.username) || matchText(u.description)))
    .map(sanitizeUser);

  const allVideos = db.videos
    .map(v => enrichVideo(v, db))
    .filter(v => v.author && !v.author.banned && (v.visibility || 'public') === 'public')
    .filter(v =>
      matchText(v.title) ||
      matchText(v.description) ||
      matchText(v.category) ||
      matchText(v.author.channelName) ||
      matchText(v.author.username) ||
      (v.tags || []).some(t => matchText(t))
    );

  res.json({
    videos: allVideos.filter(v => !v.isShort),
    shorts: allVideos.filter(v => v.isShort),
    channels
  });
});

// ==================== АВТОРИЗАЦИЯ ====================

app.post('/api/auth/register', (req, res) => {
  const db = loadDB();
  if (!db.settings.allowRegistration) return res.status(403).json({ error: 'Регистрация временно приостановлена' });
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
    subscribers: [],
    boostedSubscribers: 0,
    subscriptions: [],
    watchLater: [],
    history: [],
    likedVideos: [],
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
  const clean = String(username || '').toLowerCase().replace(/^@/, '').trim();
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
  res.json({
    user: sanitizeUser(req.user),
    notifications: db.notifications.filter(n => n.userId === req.user.id).reverse().slice(0, 50),
    playlists: db.playlists.filter(p => p.ownerId === req.user.id),
    payouts: db.payouts.filter(p => p.userId === req.user.id).reverse()
  });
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
  if (req.files?.avatar?.[0]) user.avatar = `/uploads/${req.files.avatar[0].filename}`;
  if (req.files?.banner?.[0]) user.banner = `/uploads/${req.files.banner[0].filename}`;
  saveDB(db);
  res.json({ user: sanitizeUser(user) });
});

// ==================== ВИДЕО, ПЛЕЙЛИСТЫ И КОММЕНТАРИИ ====================

app.get('/api/videos', (req, res) => {
  const db = loadDB();
  const { isShort, category, search, sort = 'mixed', authorId, tag } = req.query;

  let list = db.videos
    .map(v => enrichVideo(v, db))
    .filter(v => v.author && !v.author.banned && (v.visibility || 'public') === 'public');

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
      v.author.channelName.toLowerCase().includes(q) ||
      v.author.username.toLowerCase().includes(q)
    );
  }

  if (sort === 'views') list.sort((a, b) => b.views - a.views);
  else if (sort === 'new') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  else if (sort === 'likes') list.sort((a, b) => b.totalLikes - a.totalLikes);
  else list.sort(() => Math.random() - 0.5);

  res.json({ videos: list });
});

// Исправленная загрузка видео с обработкой ошибок Multer
app.post('/api/videos/upload', authMiddleware, (req, res) => {
  const uploader = upload.fields([
    { name: 'video', maxCount: 1 },
    { name: 'thumbnail', maxCount: 1 }
  ]);

  uploader(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Ошибка при загрузке файла' });
    }
    if (!req.files || !req.files.video || !req.files.video[0]) {
      return res.status(400).json({ error: 'Выберите видеофайл для публикации' });
    }

    try {
      const db = loadDB();
      const tags = String(req.body.tags || '')
        .split(',')
        .map(t => t.trim().replace(/^#/, ''))
        .filter(Boolean)
        .slice(0, 10);

            const isShort = req.body.isShort === 'true' || req.body.isShort === true;
      const duration = Math.max(0, Number(req.body.duration) || 0);
      if (isShort && duration > MAX_SHORT_DURATION_SEC) {
        fs.unlink(req.files.video[0].path, () => {});
        return res.status(400).json({ error: 'Максимальная длина KolShorts — 1 минута (60 сек).' });
      }
      if (!isShort && duration > MAX_LONG_DURATION_SEC) {
        fs.unlink(req.files.video[0].path, () => {});
        return res.status(400).json({ error: 'Максимальная длина длинного видео — 12 часов (43200 сек).' });
      }

      const newVideo = {
        id: uuidv4(),
        authorId: req.user.id,
        title: String(req.body.title || 'Без названия').trim().slice(0, 120),
        description: String(req.body.description || '').trim().slice(0, 3000),
        category: req.body.category || 'Развлечения',
        tags,
        duration,
        fileSize: req.files.video[0].size,
        visibility: req.body.visibility === 'unlisted' ? 'unlisted' : 'public',
        isShort: req.body.isShort === 'true' || req.body.isShort === true,
        videoUrl: `/uploads/${req.files.video[0].filename}`,
        thumbnailUrl: req.files.thumbnail?.[0] ? `/uploads/${req.files.thumbnail[0].filename}` : '',
        views: 0,
        likes: [],
        boostedLikes: 0,
        dislikes: [],
        createdAt: new Date().toISOString()
      };

      db.videos.push(newVideo);
      const author = db.users.find(u => u.id === req.user.id);
      (author?.subscribers || []).forEach(subId => {
        db.notifications.push({
          id: uuidv4(),
          userId: subId,
          fromName: author.channelName,
          fromVerified: Boolean(author.verified),
          text: `Опубликовано новое видео: «${newVideo.title}»`,
          read: false,
          createdAt: new Date().toISOString()
        });
      });

      saveDB(db);
      return res.json({ video: enrichVideo(newVideo, db) });
    } catch (e) {
      return res.status(500).json({ error: 'Внутренняя ошибка при сохранении видео' });
    }
  });
});

app.get('/api/videos/:id', optionalAuth, (req, res) => {
  const db = loadDB();
  const video = db.videos.find(v => v.id === req.params.id);
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });

  video.views += 1;
  const author = db.users.find(u => u.id === video.authorId);
  if (author && author.monetized) {
    author.balance = Number((author.balance + (db.settings.cpmRate || 0.15)).toFixed(2));
  }
  if (req.user) {
    const u = db.users.find(x => x.id === req.user.id);
    if (u) u.history = [video.id, ...u.history.filter(id => id !== video.id)].slice(0, 100);
  }
  saveDB(db);
  res.json({ video: enrichVideo(video, db) });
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
    video.dislikes = video.dislikes.includes(uid) ? video.dislikes.filter(id => id !== uid) : [...video.dislikes, uid];
  }
  saveDB(db);
  const totalLikes = (video.likes?.length || 0) + Number(video.boostedLikes || 0);
  res.json({ likes: video.likes, dislikes: video.dislikes, totalLikes });
});

app.post('/api/videos/:id/watch-later', authMiddleware, (req, res) => {
  const db = loadDB();
  const u = db.users.find(x => x.id === req.user.id);
  const vid = req.params.id;
  let added = false;
  if (u.watchLater.includes(vid)) u.watchLater = u.watchLater.filter(id => id !== vid);
  else { u.watchLater.unshift(vid); added = true; }
  saveDB(db);
  res.json({ added });
});

app.post('/api/playlists', authMiddleware, (req, res) => {
  const db = loadDB();
  const pl = { id: uuidv4(), ownerId: req.user.id, name: String(req.body.name || 'Плейлист').trim().slice(0, 80), videoIds: [], createdAt: new Date().toISOString() };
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

// ==================== НАКРУТКА ДЛЯ KOLOMIN STUDIO ====================

app.post('/api/admin/boost', authMiddleware, superAdminOnly, (req, res) => {
  const { channelId, subscribers, videoId, likes, views } = req.body;
  const db = loadDB();

  let updatedChannel = null;
  let updatedVideo = null;

  if (channelId) {
    const ch = db.users.find(u => u.id === channelId);
    if (ch) {
      if (subscribers !== undefined && subscribers !== '') {
        ch.boostedSubscribers = Math.max(0, Number(subscribers) || 0);
      }
      updatedChannel = sanitizeUser(ch);
    }
  }

  if (videoId) {
    const vid = db.videos.find(v => v.id === videoId);
    if (vid) {
      if (likes !== undefined && likes !== '') {
        vid.boostedLikes = Math.max(0, Number(likes) || 0);
      }
      if (views !== undefined && views !== '') {
        vid.views = Math.max(0, Number(views) || 0);
      }
      updatedVideo = enrichVideo(vid, db);
    }
  }

  addAudit(db, req.user.id, 'boost_stats', JSON.stringify({ channelId, subscribers, videoId, likes, views }));
  saveDB(db);
  res.json({ ok: true, channel: updatedChannel, video: updatedVideo });
});

// ==================== КОММЕНТАРИИ ====================

app.get('/api/videos/:id/comments', (req, res) => {
  const db = loadDB();
  const sort = req.query.sort || 'top';
  const list = db.comments
    .filter(c => c.videoId === req.params.id)
    .map(c => ({
      ...c,
      likes: c.likes || [],
      dislikes: c.dislikes || [],
      author: sanitizeUser(db.users.find(u => u.id === c.authorId))
    }));

  if (sort === 'new') list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  else list.sort((a, b) => b.likes.length - a.likes.length);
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
      fromVerified: Boolean(req.user.verified),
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
  comment.likes = comment.likes || [];
  comment.dislikes = comment.dislikes || [];
  const video = db.videos.find(v => v.id === comment.videoId);
  const uid = req.user.id;
  const isAuthor = video && video.authorId === uid;

  if (action === 'like') {
    comment.dislikes = comment.dislikes.filter(id => id !== uid);
    comment.likes = comment.likes.includes(uid) ? comment.likes.filter(id => id !== uid) : [...comment.likes, uid];
  } else if (action === 'dislike') {
    comment.likes = comment.likes.filter(id => id !== uid);
    comment.dislikes = comment.dislikes.includes(uid) ? comment.dislikes.filter(id => id !== uid) : [...comment.dislikes, uid];
  } else if (action === 'heart' && isAuthor) {
    comment.heartedByAuthor = !comment.heartedByAuthor;
  } else if (action === 'pin' && isAuthor) {
    const next = !comment.pinned;
    db.comments.forEach(c => { if (c.videoId === comment.videoId) c.pinned = false; });
    comment.pinned = next;
  } else if (action === 'delete' && (comment.authorId === uid || isAuthor || req.user.isSuperAdmin)) {
    db.comments.splice(idx, 1);
  }
  saveDB(db);
  res.json({ ok: true });
});

// ==================== КАНАЛЫ, СТУДИЯ И ДОНАТЫ ПО СЕКРЕТНОМУ ПАРОЛЮ ====================

app.get('/api/channels/:idOrUsername', (req, res) => {
  const db = loadDB();
  const param = String(req.params.idOrUsername).replace(/^@/, '').toLowerCase();
  const channel = db.users.find(u => u.id === req.params.idOrUsername || u.username === param);
  if (!channel) return res.status(404).json({ error: 'Канал не найден' });
  const videos = db.videos
    .filter(v => v.authorId === channel.id && !v.isShort && (v.visibility || 'public') === 'public')
    .map(v => enrichVideo(v, db));
  const shorts = db.videos
    .filter(v => v.authorId === channel.id && v.isShort && (v.visibility || 'public') === 'public')
    .map(v => enrichVideo(v, db));
  const totalViews = [...videos, ...shorts].reduce((s, v) => s + v.views, 0);
  res.json({ channel: sanitizeUser(channel), videos, shorts, totalViews });
});

app.post('/api/channels/:id/subscribe', authMiddleware, (req, res) => {
  const db = loadDB();
  const target = db.users.find(u => u.id === req.params.id);
  const current = db.users.find(u => u.id === req.user.id);
  if (!target || target.id === current.id) return res.status(400).json({ error: 'Невозможно подписаться на свой канал' });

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
  const totalSubscribers = target.subscribers.length + Number(target.boostedSubscribers || 0);
  res.json({ subscribed, subscribersCount: totalSubscribers });
});

// Донат / Спонсорство канала только по секретному паролю
app.post('/api/channels/:id/sponsor', authMiddleware, (req, res) => {
  const { amount, comment, secretPassword } = req.body;
  if (String(secretPassword || '').trim() !== DONATE_SECRET_KEY) {
    return res.status(403).json({ error: 'Неверный секретный пароль для отправки доната' });
  }
  const sum = Math.max(10, Number(amount) || 100);
  const db = loadDB();
  const target = db.users.find(u => u.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'Канал не найден' });
  target.balance = Number((target.balance + sum).toFixed(2));
  const msg = String(comment || '').trim();
  db.notifications.push({
    id: uuidv4(),
    userId: target.id,
    fromName: req.user.channelName,
    fromVerified: Boolean(req.user.verified),
    text: `💎 Отправлен донат ${sum} ₽${msg ? `: «${msg.slice(0, 120)}»` : '!'}`,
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
  const payout = { id: uuidv4(), userId: u.id, amount, method: 'Карта / СБП', status: 'pending', createdAt: new Date().toISOString() };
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
    return enrichVideo(v, db);
  }).filter(Boolean);

  res.json({
    history: mapVideos(u.history),
    watchLater: mapVideos(u.watchLater),
    likedVideos: mapVideos(u.likedVideos || []),
    subscriptionsVideos: db.videos.filter(v => u.subscriptions.includes(v.authorId)).map(v => enrichVideo(v, db)),
    myVideos: db.videos.filter(v => v.authorId === u.id).map(v => enrichVideo(v, db)),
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

// ==================== СТРИМЫ И ЧАТ С ДОНАТАМИ ПО СЕКРЕТНОМУ ПАРОЛЮ ====================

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
    videos: db.videos.map(v => enrichVideo(v, db)),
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
      fromVerified: true,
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

// ==================== SOCKET.IO (ЧАТ С ГАЛОЧКАМИ И ДОНАТАМИ) ====================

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

  socket.on('stream-chat-message', ({ streamId, token, text, donateAmount, donateSecret }) => {
    if (!token) return;
    let sender = null;
    const db = loadDB();
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      sender = db.users.find(u => u.id === decoded.id);
    } catch { return; }
    if (!sender || sender.banned) return;

    let amount = Math.max(0, Number(donateAmount) || 0);
    const cleanText = String(text || '').trim().slice(0, 500);
    if (amount === 0 && !cleanText) return;

    if (amount > 0) {
      if (String(donateSecret || '').trim() !== DONATE_SECRET_KEY) {
        socket.emit('chat-error', { error: 'Неверный секретный пароль для отправки доната' });
        return;
      }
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
      user: sanitizeUser(sender),
      text: cleanText,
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

server.timeout = 0;
server.keepAliveTimeout = 0;
server.headersTimeout = 0;

server.listen(PORT, () => {
  console.log(`KolTube Pro 2026 v4.0 by Kolomin Studio запущен на http://localhost:${PORT}`);
});
