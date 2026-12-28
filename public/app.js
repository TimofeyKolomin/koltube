
// KolTube Pro 2026 v5.0 limits & helpers
const KOLTUBE_V5_LIMITS = {
  maxBytes: 35 * 1024 * 1024 * 1024,
  maxShortSec: 60,
  maxLongSec: 12 * 3600
};
function formatKolTubeDuration(sec) {
  const s = Math.floor(Number(sec) || 0);
  if (s <= 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

const socket = io();

let state = {
  token: localStorage.getItem('koltube_token') || null,
  user: null,
  notifications: [],
  playlists: [],
  payouts: [],
  currentRoute: 'home',
  selectedCategory: 'Все',
  sortBy: 'mixed',
  searchQuery: '',
  selectedTag: '',
  shortsList: [],
  currentShortIndex: 0,
  autoplay: true,
  theaterMode: false,
  peerConnections: new Map(),
  localStream: null,
  activeStreamId: null
};

// Серая галочка везде (в ленте, на канале, в KolShorts, в комментариях, в уведомлениях и в чате эфира)
const VERIFIED_SVG = `<span class="verified-badge" onclick="event.stopPropagation(); openVerifiedModal()" title="Подтверждённый канал"><span style="width: 14px; height: 14px; display: inline-block; fill: currentcolor; vertical-align: middle;"><svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 0 24 24" width="24" focusable="false" aria-hidden="true" style="pointer-events: none; display: inherit; width: 100%; height: 100%;"><path d="M12 1C5.925 1 1 5.925 1 12s4.925 11 11 11 11-4.925 11-11S18.075 1 12 1Zm5.707 7.293a1 1 0 010 1.414L10 17.414l-3.707-3.707a1 1 0 111.414-1.414L10 14.586l6.293-6.293a1 1 0 011.414 0Z"></path></svg></span></span>`;

function toast(msg) {
  const wrap = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function renderAuthorName(user) {
  if (!user) return 'Неизвестный автор';
  return `${escapeHtml(user.channelName)}${user.verified ? VERIFIED_SVG : ''}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

async function api(url, options = {}) {
  const headers = options.headers || {};
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  if (!(options.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...options, headers });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Ошибка запроса');
  return data;
}

async function init() {
  const savedTheme = localStorage.getItem('koltube_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);

  document.getElementById('theme-toggle').onclick = () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('koltube_theme', next);
  };
  const menuBtn = document.getElementById('menu-toggle');
  if (menuBtn) menuBtn.onclick = () => document.getElementById('sidebar').classList.toggle('collapsed');

  try {
    const sys = await api('/api/system/status');
    document.getElementById('sys-stats').textContent = `Видео: ${sys.stats.videos} • Shorts: ${sys.stats.shorts} • Просмотров: ${sys.stats.totalViews}`;
    const bar = document.getElementById('announcement-bar');
    if (sys.settings?.announcement) {
      bar.textContent = sys.settings.announcement;
      bar.classList.remove('hidden');
      document.body.classList.add('has-announcement');
    }
  } catch {}

  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.notifications = me.notifications || [];
      state.playlists = me.playlists || [];
      state.payouts = me.payouts || [];
    } catch { logout(); }
  }

  updateHeaderUI();
  navigate('home');
}

// ==================== ПОИСК (ПК + НИЖНЯЯ ВКЛАДКА НА ТЕЛЕФОНЕ) ====================

function handleSearchSubmit(e) {
  e.preventDefault();
  const q = document.getElementById('search-input').value.trim();
  renderSearchPage(q);
}

function handlePageSearchSubmit(e) {
  e.preventDefault();
  const q = document.getElementById('page-search-input').value.trim();
  document.getElementById('search-input').value = q;
  renderSearchPage(q);
}

async function renderSearchPage(q = '') {
  state.currentRoute = 'search';
  state.searchQuery = q;
  updateActiveNav('search');
  const main = document.getElementById('main-content');

  main.innerHTML = `
    <div class="card-panel">
      <h3 style="margin-bottom:10px;">🔍 Поиск по KolTube</h3>
      <form onsubmit="handlePageSearchSubmit(event)" style="display:flex; gap:8px;">
        <input type="search" id="page-search-input" dir="ltr" autocomplete="off" value="${escapeHtml(q)}" placeholder="Введите название видео, KolShorts или канала..." style="margin-bottom:0; flex:1;" />
        <button type="submit" class="primary-btn">Найти</button>
      </form>
    </div>
    <div id="search-results-area"><p class="muted-text">Введите запрос выше, чтобы найти видео или каналы.</p></div>
  `;

  if (!q) {
    setTimeout(() => document.getElementById('page-search-input')?.focus(), 50);
    return;
  }

  const resultsArea = document.getElementById('search-results-area');
  resultsArea.innerHTML = '<p class="muted-text">Поиск...</p>';

  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
    const channelsHtml = data.channels.length ? `
      <h3 style="margin:14px 0 10px;">Каналы (${data.channels.length})</h3>
      <div style="display:flex; flex-direction:column; gap:10px;">
        ${data.channels.map(ch => {
          const isSub = state.user && state.user.subscriptions.includes(ch.id);
          return `
            <div class="channel-search-card">
              <div style="display:flex; align-items:center; gap:12px; cursor:pointer;" onclick="openChannel('${ch.id}')">
                <div class="avatar">${ch.avatar ? `<img src="${ch.avatar}">` : escapeHtml(ch.channelName[0])}</div>
                <div>
                  <div style="font-weight:700;">${renderAuthorName(ch)}</div>
                  <div class="muted-text">@${escapeHtml(ch.username)} • ${ch.totalSubscribers} подписчиков</div>
                </div>
              </div>
              ${state.user?.id !== ch.id ? `<button class="pill-btn ${isSub ? 'secondary-btn' : 'primary-btn'}" onclick="toggleSubscribeCard(this, '${ch.id}')">${isSub ? 'Вы подписаны' : 'Подписаться'}</button>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    const shortsHtml = data.shorts.length ? `
      <h3 style="margin:18px 0 10px;">⚡ KolShorts (${data.shorts.length})</h3>
      <div class="video-grid">${data.shorts.map(renderVideoCard).join('')}</div>
    ` : '';

    const videosHtml = data.videos.length ? `
      <h3 style="margin:18px 0 10px;">🎬 Видео (${data.videos.length})</h3>
      <div class="video-grid">${data.videos.map(renderVideoCard).join('')}</div>
    ` : '';

    const empty = !data.channels.length && !data.shorts.length && !data.videos.length;
    resultsArea.innerHTML = empty
      ? '<p class="muted-text">По вашему запросу ничего не найдено.</p>'
      : channelsHtml + shortsHtml + videosHtml;
  } catch (err) {
    toast(err.message);
  }
}

function clearFilters() {
  state.searchQuery = '';
  state.selectedTag = '';
  document.getElementById('search-input').value = '';
  navigate('home');
}

// Горячие клавиши
window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (e.key === '/') { e.preventDefault(); document.getElementById('search-input').focus(); }
  if (e.altKey && e.key.toLowerCase() === 'm') document.getElementById('sidebar').classList.toggle('collapsed');
  if (state.currentRoute === 'shorts') {
    if (e.key === 'ArrowDown') stepShort(1);
    if (e.key === 'ArrowUp') stepShort(-1);
  }
  if (state.currentRoute === 'watch') {
    const v = document.getElementById('main-video-player');
    if (!v) return;
    if (e.code === 'Space') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
    if (e.key.toLowerCase() === 'f') v.requestFullscreen?.();
    if (e.key.toLowerCase() === 't') toggleTheater();
  }
});

function updateHeaderUI() {
  const authControls = document.getElementById('auth-controls');
  const notifBtn = document.getElementById('notif-btn');
  const adminNav = document.getElementById('admin-nav-section');

  if (state.user) {
    notifBtn.classList.remove('hidden');
    const unread = state.notifications.filter(n => !n.read).length;
    const badge = document.getElementById('notif-badge');
    badge.textContent = unread;
    badge.classList.toggle('hidden', unread === 0);
    adminNav.classList.toggle('hidden', !state.user.isSuperAdmin);
    authControls.innerHTML = `
      <button class="pill-btn secondary-btn" onclick="openChannel('${state.user.id}')">${renderAuthorName(state.user)}</button>
      <button class="icon-btn" onclick="logout()" title="Выйти">🚪</button>
    `;
  } else {
    notifBtn.classList.add('hidden');
    adminNav.classList.add('hidden');
    authControls.innerHTML = `<button class="pill-btn primary-btn" onclick="openAuthModal()">Войти</button>`;
  }
}

function requireAuth() { if (!state.user) { openAuthModal(); return false; } return true; }
function openAuthModal() { document.getElementById('auth-modal').classList.remove('hidden'); }
function openVerifiedModal() { document.getElementById('verified-modal').classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }
function openUploadModal() { if (requireAuth()) document.getElementById('upload-modal').classList.remove('hidden'); }

function switchAuthTab(t) {
  document.getElementById('tab-login').classList.toggle('active', t === 'login');
  document.getElementById('tab-register').classList.toggle('active', t === 'register');
  document.getElementById('login-form').classList.toggle('hidden', t !== 'login');
  document.getElementById('register-form').classList.toggle('hidden', t !== 'register');
}
function switchUploadTab(t) {
  document.getElementById('tab-up-video').classList.toggle('active', t === 'video');
  document.getElementById('tab-up-stream').classList.toggle('active', t === 'stream');
  document.getElementById('upload-video-form').classList.toggle('hidden', t !== 'video');
  document.getElementById('start-stream-form').classList.toggle('hidden', t !== 'stream');
}

async function handleLogin(e) {
  e.preventDefault();
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: document.getElementById('login-username').value, password: document.getElementById('login-password').value })
    });
    state.token = data.token; localStorage.setItem('koltube_token', data.token);
    closeModal('auth-modal'); toast('Добро пожаловать в KolTube Pro 2026!'); init();
  } catch (err) { toast(err.message); }
}

async function handleRegister(e) {
  e.preventDefault();
  try {
    const data = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        channelName: document.getElementById('reg-channel').value,
        username: document.getElementById('reg-username').value,
        password: document.getElementById('reg-password').value
      })
    });
    state.token = data.token; localStorage.setItem('koltube_token', data.token);
    closeModal('auth-modal'); toast('Канал создан!'); init();
  } catch (err) { toast(err.message); }
}

function logout() {
  state.token = null; state.user = null; localStorage.removeItem('koltube_token');
  updateHeaderUI(); navigate('home');
}

function toggleNotifications() {
  const drop = document.getElementById('notif-dropdown');
  drop.classList.toggle('hidden');
  const list = document.getElementById('notif-list');
  list.innerHTML = state.notifications.length
    ? state.notifications.map(n => `
      <div class="notif-item ${n.read ? '' : 'unread'}">
        <strong>${escapeHtml(n.fromName)}${n.fromVerified ? VERIFIED_SVG : ''}</strong>
        <p style="margin-top:4px;">${escapeHtml(n.text)}</p>
      </div>
    `).join('')
    : '<div class="notif-item muted-text">Уведомлений нет</div>';
}
async function markNotificationsRead() { await api('/api/notifications/read', { method: 'POST' }); state.notifications.forEach(n => n.read = true); updateHeaderUI(); toggleNotifications(); }
async function clearNotifications() { await api('/api/notifications/clear', { method: 'POST' }); state.notifications = []; updateHeaderUI(); toggleNotifications(); }

function openReportModal(type, id, title) {
  if (!requireAuth()) return;
  document.getElementById('report-type').value = type;
  document.getElementById('report-id').value = id;
  document.getElementById('report-title').value = title;
  document.getElementById('report-target-label').textContent = `Объект: ${title}`;
  document.getElementById('report-modal').classList.remove('hidden');
}
async function submitReport(e) {
  e.preventDefault();
  await api('/api/reports', {
    method: 'POST',
    body: JSON.stringify({
      targetType: document.getElementById('report-type').value,
      targetId: document.getElementById('report-id').value,
      targetTitle: document.getElementById('report-title').value,
      reason: document.getElementById('report-reason').value
    })
  });
  closeModal('report-modal'); toast('Жалоба отправлена');
}

function updateActiveNav(route) {
  document.querySelectorAll('.nav-item, .bottom-nav-item').forEach(el => {
    el.classList.toggle('active', el.dataset.route === route);
  });
}

function navigate(route, param = null) {
  cleanupWebRTC();
  state.currentRoute = route;
  updateActiveNav(route);

  if (route === 'home') renderFeed('mixed');
  else if (route === 'trending') renderFeed('views');
  else if (route === 'shorts') renderShorts();
  else if (route === 'search') renderSearchPage(state.searchQuery);
  else if (route === 'live') renderLiveList();
  else if (route === 'watch' && param) renderWatchVideo(param);
  else if (route === 'watch-stream' && param) renderWatchStream(param);
  else if (route === 'channel' && param) renderChannel(param);
  else if (['subscriptions', 'history', 'watch-later', 'liked'].includes(route)) renderLibrary(route);
  else if (route === 'playlists') renderPlaylists();
  else if (route === 'studio') renderStudio();
  else if (route === 'admin') renderAdminPanel();
}
function openChannel(id) { navigate('channel', id); }

// ==================== ГЛАВНАЯ ЛЕНТА ====================

async function renderFeed(defaultSort = 'mixed') {
  state.sortBy = defaultSort;
  const main = document.getElementById('main-content');
  const cats = ['Все', 'Развлечения', 'Игры', 'Музыка', 'Технологии', 'Образование'];
  main.innerHTML = `
    <div class="toolbar-row">
      <div class="chips-bar">${cats.map(c => `<button class="chip ${state.selectedCategory === c ? 'active' : ''}" onclick="selectCategory('${c}')">${c}</button>`).join('')}</div>
      <select style="width:auto; margin:0;" onchange="changeSort(this.value)">
        <option value="mixed" ${state.sortBy === 'mixed' ? 'selected' : ''}>Рекомендации</option>
        <option value="views" ${state.sortBy === 'views' ? 'selected' : ''}>По просмотрам</option>
        <option value="likes" ${state.sortBy === 'likes' ? 'selected' : ''}>По лайкам</option>
        <option value="new" ${state.sortBy === 'new' ? 'selected' : ''}>Сначала новые</option>
      </select>
    </div>
    ${state.selectedTag ? `<p style="margin-bottom:12px;">Тег: <strong>#${escapeHtml(state.selectedTag)}</strong> <button class="text-btn" onclick="clearFilters()">Сбросить</button></p>` : ''}
    <div id="videos-grid" class="video-grid">Загрузка...</div>
  `;

  const q = new URLSearchParams({
    isShort: 'false',
    category: state.selectedCategory,
    tag: state.selectedTag,
    sort: state.sortBy
  });
  const { videos } = await api(`/api/videos?${q}`);
  const grid = document.getElementById('videos-grid');
  grid.innerHTML = videos.length ? videos.map(renderVideoCard).join('') : '<p class="muted-text">Видео пока не найдены.</p>';
}
function selectCategory(c) { state.selectedCategory = c; renderFeed(state.sortBy); }
function changeSort(s) { state.sortBy = s; renderFeed(s); }

function renderVideoCard(v) {
  const avatar = v.author?.avatar ? `<img src="${v.author.avatar}">` : escapeHtml((v.author?.channelName || 'K')[0].toUpperCase());
  const thumb = v.thumbnailUrl ? `<img src="${v.thumbnailUrl}">` : `<video src="${v.videoUrl}#t=1" preload="metadata" muted></video>`;
  const clickAction = v.isShort ? `navigate('shorts')` : `navigate('watch', '${v.id}')`;
  return `
    <div class="video-card" onclick="${clickAction}">
      <div class="thumb-wrap">${thumb}${v.isShort ? '<span class="live-badge" style="background:#7c3aed;">SHORTS</span>' : ''}</div>
      <div class="video-meta">
        <div class="avatar" onclick="event.stopPropagation(); openChannel('${v.author?.id}')">${avatar}</div>
        <div class="video-info">
          <h4>${escapeHtml(v.title)}</h4>
          <div class="muted-text" onclick="event.stopPropagation(); openChannel('${v.author?.id}')">${renderAuthorName(v.author)}</div>
          <div class="muted-text">${v.views} просмотров • ${escapeHtml(v.category)}</div>
        </div>
      </div>
    </div>
  `;
}

// ==================== ЗАГРУЗКА ВИДЕО (ИСПРАВЛЕНА) ====================

function handleVideoUpload(e) {
  e.preventDefault();
  const fileInput = document.getElementById('up-video-file');
  if (!fileInput.files || !fileInput.files[0]) {
    toast('Выберите видеофайл');
    return;
  }

  const fd = new FormData();
  fd.append('title', document.getElementById('up-title').value);
  fd.append('description', document.getElementById('up-desc').value);
  fd.append('tags', document.getElementById('up-tags').value);
  fd.append('category', document.getElementById('up-category').value);
  fd.append('visibility', document.getElementById('up-visibility').value);
  fd.append('isShort', document.getElementById('up-is-short').checked ? 'true' : 'false');
  fd.append('video', fileInput.files[0]);

  const thumb = document.getElementById('up-thumb-file').files[0];
  if (thumb) fd.append('thumbnail', thumb);

  const wrap = document.getElementById('upload-progress-wrap');
  const bar = document.getElementById('upload-progress-bar');
  const btn = document.getElementById('upload-submit-btn');
  wrap.classList.remove('hidden');
  btn.disabled = true;
  btn.textContent = 'Загрузка...';

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/videos/upload', true);
  xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable) {
      bar.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`;
    }
  };

  xhr.onload = () => {
    wrap.classList.add('hidden');
    bar.style.width = '0%';
    btn.disabled = false;
    btn.textContent = 'Опубликовать';

    let data = {};
    try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
    if (xhr.status >= 400) {
      return toast(data.error || 'Ошибка загрузки видео');
    }
    closeModal('upload-modal');
    e.target.reset();
    toast('Видео успешно опубликовано!');
    if (data.video?.isShort) navigate('shorts');
    else if (data.video?.id) navigate('watch', data.video.id);
    else navigate('home');
  };

  xhr.onerror = () => {
    wrap.classList.add('hidden');
    btn.disabled = false;
    btn.textContent = 'Опубликовать';
    toast('Сбой сети при загрузке видео');
  };

  xhr.send(fd);
}

// ==================== ПРОСМОТР ВИДЕО + КНОПКА НАКРУТКИ ДЛЯ KOLOMIN STUDIO ====================

async function renderWatchVideo(videoId) {
  const main = document.getElementById('main-content');
  const [{ video }, { videos: rec }] = await Promise.all([api(`/api/videos/${videoId}`), api('/api/videos?isShort=false')]);
  const nextVideos = rec.filter(v => v.id !== video.id);
  const isSub = state.user && state.user.subscriptions.includes(video.author.id);
  const isAdmin = state.user?.isSuperAdmin;

  main.innerHTML = `
    <div id="watch-wrapper" class="watch-layout ${state.theaterMode ? 'theater' : ''}">
      <div>
        <div class="player-container"><video id="main-video-player" src="${video.videoUrl}" controls autoplay playsinline></video></div>
        <h2 style="margin-top:14px;">${escapeHtml(video.title)}</h2>
        <div class="watch-actions">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <div class="avatar" onclick="openChannel('${video.author.id}')">${video.author.avatar ? `<img src="${video.author.avatar}">` : escapeHtml(video.author.channelName[0])}</div>
            <div>
              <div style="font-weight:700; cursor:pointer;" onclick="openChannel('${video.author.id}')">${renderAuthorName(video.author)}</div>
              <div class="muted-text" id="sub-count">${video.author.totalSubscribers} подписчиков</div>
            </div>
            ${state.user?.id !== video.author.id ? `<button id="sub-btn" class="pill-btn ${isSub ? 'secondary-btn' : 'primary-btn'}" onclick="toggleSubscribe('${video.author.id}')">${isSub ? 'Вы подписаны' : 'Подписаться'}</button>` : ''}
            ${state.user?.id !== video.author.id ? `<button class="pill-btn secondary-btn" onclick="openDonateModal('${video.author.id}', '${escapeHtml(video.author.channelName)}')">💎 Донат</button>` : ''}
          </div>
          <div class="action-pills">
            <button class="pill-btn secondary-btn" onclick="reactVideo('${video.id}', 'like')">👍 <span id="v-likes">${video.totalLikes}</span></button>
            <button class="pill-btn secondary-btn" onclick="reactVideo('${video.id}', 'dislike')">👎 <span id="v-dislikes">${video.dislikes.length}</span></button>
            <button class="pill-btn secondary-btn" onclick="toggleWatchLater('${video.id}')">⏱️ Позже</button>
            <button class="pill-btn secondary-btn" onclick="addToPlaylistPrompt('${video.id}')">📂 В плейлист</button>
            <button class="pill-btn secondary-btn" onclick="copyShareLink('${video.id}')">🔗 Поделиться</button>
            <button class="pill-btn secondary-btn" onclick="toggleTheater()">🖥️ Кинотеатр</button>
            ${isAdmin ? `<button class="pill-btn boost-btn" onclick="openBoostModal('${video.author.id}', '${escapeHtml(video.author.channelName)}', ${video.author.boostedSubscribers || 0}, '${video.id}', '${escapeHtml(video.title)}', ${video.boostedLikes || 0}, ${video.views})">🚀 Накрутка</button>` : ''}
            <button class="pill-btn secondary-btn" onclick="openReportModal('video', '${video.id}', '${escapeHtml(video.title)}')">🚩</button>
          </div>
        </div>
        <div class="desc-box">
          <strong>${video.views} просмотров • ${escapeHtml(video.category)}</strong>
          <p style="margin-top:8px;">${escapeHtml(video.description || 'Описание отсутствует.')}</p>
          <div>${(video.tags || []).map(t => `<span class="tag-pill" onclick="filterByTag('${escapeHtml(t)}')">#${escapeHtml(t)}</span>`).join('')}</div>
        </div>
        <div id="comments-section"></div>
      </div>
      <div>
        <h4 style="margin-bottom:12px;">Следующие видео</h4>
        <div style="display:flex; flex-direction:column; gap:14px;">${nextVideos.slice(0, 10).map(renderVideoCard).join('')}</div>
      </div>
    </div>
  `;

  document.getElementById('main-video-player').onended = () => {
    if (state.autoplay && nextVideos.length) navigate('watch', nextVideos[0].id);
  };
  loadComments(video.id, video.author.id);
}

// ==================== НАКРУТКА ДЛЯ KOLOMIN STUDIO ====================

function openBoostModal(channelId, channelName, currentBoostSubs, videoId = '', videoTitle = '', currentBoostLikes = 0, currentViews = 0) {
  if (!state.user?.isSuperAdmin) return;
  document.getElementById('boost-channel-id').value = channelId;
  document.getElementById('boost-video-id').value = videoId;
  document.getElementById('boost-subs-input').value = currentBoostSubs;

  const vidFields = document.getElementById('boost-video-fields');
  if (videoId) {
    vidFields.classList.remove('hidden');
    document.getElementById('boost-likes-input').value = currentBoostLikes;
    document.getElementById('boost-views-input').value = currentViews;
    document.getElementById('boost-target-info').textContent = `Канал: ${channelName} • Видео: ${videoTitle}`;
  } else {
    vidFields.classList.add('hidden');
    document.getElementById('boost-target-info').textContent = `Канал: ${channelName}`;
  }
  document.getElementById('boost-modal').classList.remove('hidden');
}

async function submitBoost(e) {
  e.preventDefault();
  const channelId = document.getElementById('boost-channel-id').value;
  const videoId = document.getElementById('boost-video-id').value;
  const subscribers = Number(document.getElementById('boost-subs-input').value);
  const likes = videoId ? Number(document.getElementById('boost-likes-input').value) : undefined;
  const views = videoId ? Number(document.getElementById('boost-views-input').value) : undefined;

  try {
    const res = await api('/api/admin/boost', {
      method: 'POST',
      body: JSON.stringify({ channelId, subscribers, videoId, likes, views })
    });
    closeModal('boost-modal');
    toast('Накрутка успешно применена!');
    if (res.channel && document.getElementById('sub-count')) {
      document.getElementById('sub-count').textContent = `${res.channel.totalSubscribers} подписчиков`;
    }
    if (res.video && document.getElementById('v-likes')) {
      document.getElementById('v-likes').textContent = res.video.totalLikes;
    }
    if (state.currentRoute === 'admin') renderAdminPanel();
  } catch (err) {
    toast(err.message);
  }
}

// ==================== ДОНАТЫ ПО СЕКРЕТНОМУ ПАРОЛЮ ====================

function openDonateModal(channelId, channelName) {
  if (!requireAuth()) return;
  document.getElementById('donate-channel-id').value = channelId;
  document.getElementById('donate-channel-label').textContent = `Получатель: ${channelName}`;
  document.getElementById('donate-amount').value = '100';
  document.getElementById('donate-comment').value = '';
  document.getElementById('donate-secret').value = '';
  document.getElementById('donate-modal').classList.remove('hidden');
}

async function submitChannelDonate(e) {
  e.preventDefault();
  const channelId = document.getElementById('donate-channel-id').value;
  const amount = Number(document.getElementById('donate-amount').value);
  const comment = document.getElementById('donate-comment').value;
  const secretPassword = document.getElementById('donate-secret').value;
  try {
    await api(`/api/channels/${channelId}/sponsor`, {
      method: 'POST',
      body: JSON.stringify({ amount, comment, secretPassword })
    });
    closeModal('donate-modal');
    toast(`Донат ${amount} ₽ успешно отправлен!`);
  } catch (err) {
    toast(err.message);
  }
}

function filterByTag(t) { state.selectedTag = t; navigate('home'); }
function copyShareLink(id) { navigator.clipboard?.writeText(`${location.origin}/?v=${id}`); toast('Ссылка скопирована'); }
function toggleTheater() { state.theaterMode = !state.theaterMode; document.getElementById('watch-wrapper')?.classList.toggle('theater', state.theaterMode); }

async function addToPlaylistPrompt(videoId) {
  if (!requireAuth()) return;
  if (!state.playlists.length) {
    const name = prompt('Название нового плейлиста:');
    if (!name) return;
    const { playlist } = await api('/api/playlists', { method: 'POST', body: JSON.stringify({ name }) });
    state.playlists.push(playlist);
  }
  const pl = state.playlists[0];
  const res = await api(`/api/playlists/${pl.id}/toggle-video`, { method: 'POST', body: JSON.stringify({ videoId }) });
  toast(res.added ? `Добавлено в «${pl.name}»` : `Удалено из «${pl.name}»`);
}

async function reactVideo(videoId, type) {
  if (!requireAuth()) return;
  const d = await api(`/api/videos/${videoId}/react`, { method: 'POST', body: JSON.stringify({ type }) });
  document.getElementById('v-likes').textContent = d.totalLikes;
  document.getElementById('v-dislikes').textContent = d.dislikes.length;
}
async function toggleWatchLater(videoId) {
  if (!requireAuth()) return;
  const d = await api(`/api/videos/${videoId}/watch-later`, { method: 'POST' });
  toast(d.added ? 'Добавлено в «Смотреть позже»' : 'Удалено');
}
async function toggleSubscribe(channelId) {
  if (!requireAuth()) return;
  const d = await api(`/api/channels/${channelId}/subscribe`, { method: 'POST' });
  if (d.subscribed) state.user.subscriptions.push(channelId);
  else state.user.subscriptions = state.user.subscriptions.filter(id => id !== channelId);
  const btn = document.getElementById('sub-btn');
  if (btn) { btn.textContent = d.subscribed ? 'Вы подписаны' : 'Подписаться'; btn.className = `pill-btn ${d.subscribed ? 'secondary-btn' : 'primary-btn'}`; }
  const c = document.getElementById('sub-count');
  if (c) c.textContent = `${d.subscribersCount} подписчиков`;
}
async function toggleSubscribeCard(btn, channelId) {
  if (!requireAuth()) return;
  const d = await api(`/api/channels/${channelId}/subscribe`, { method: 'POST' });
  if (d.subscribed) state.user.subscriptions.push(channelId);
  else state.user.subscriptions = state.user.subscriptions.filter(id => id !== channelId);
  btn.textContent = d.subscribed ? 'Вы подписаны' : 'Подписаться';
  btn.className = `pill-btn ${d.subscribed ? 'secondary-btn' : 'primary-btn'}`;
}

// ==================== КОММЕНТАРИИ ====================

async function loadComments(videoId, videoAuthorId, containerId = 'comments-section', sort = 'top') {
  const { comments } = await api(`/api/videos/${videoId}/comments?sort=${sort}`);
  const roots = comments.filter(c => !c.parentId);
  const replies = new Map();
  comments.filter(c => c.parentId).forEach(r => {
    if (!replies.has(r.parentId)) replies.set(r.parentId, []);
    replies.get(r.parentId).push(r);
  });
  const isAuthor = state.user && state.user.id === videoAuthorId;
  const el = document.getElementById(containerId);
  if (!el) return;

  el.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <h4>Комментарии (${comments.length})</h4>
      <select style="width:auto; margin:0;" onchange="loadComments('${videoId}','${videoAuthorId}','${containerId}',this.value)">
        <option value="top" ${sort === 'top' ? 'selected' : ''}>Популярные</option>
        <option value="new" ${sort === 'new' ? 'selected' : ''}>Новые</option>
      </select>
    </div>
    <form class="comment-form" onsubmit="postComment(event,'${videoId}',null,'${videoAuthorId}','${containerId}')">
      <input type="text" id="new-comment-${containerId}" dir="ltr" placeholder="Напишите комментарий..." required>
      <button type="submit" class="primary-btn">Отправить</button>
    </form>
    ${roots.map(c => renderComment(c, replies.get(c.id) || [], videoId, videoAuthorId, isAuthor, containerId)).join('') || '<p class="muted-text">Комментариев пока нет. Будьте первым!</p>'}
  `;
}

function renderComment(c, replies, videoId, videoAuthorId, isAuthor, containerId) {
  const canDel = state.user && (state.user.id === c.authorId || isAuthor || state.user.isSuperAdmin);
  const likedByMe = state.user && (c.likes || []).includes(state.user.id);
  return `
    <div class="comment-item">
      ${c.pinned ? `<div class="muted-text" style="margin-bottom:4px;">📌 Закреплено автором</div>` : ''}
      <div style="font-weight:700; font-size:13px; cursor:pointer;" onclick="openChannel('${c.authorId}')">${renderAuthorName(c.author)}</div>
      <p style="margin-top:4px; font-size:14px; line-height:1.45;">${escapeHtml(c.text)}</p>
      <div class="comment-controls">
        <button style="${likedByMe ? 'color:var(--blue); font-weight:700;' : ''}" onclick="commentAction('${c.id}','like','${videoId}','${videoAuthorId}','${containerId}')">👍 ${c.likes.length}</button>
        <button onclick="commentAction('${c.id}','dislike','${videoId}','${videoAuthorId}','${containerId}')">👎 ${c.dislikes.length}</button>
        ${c.heartedByAuthor ? `<span style="color:#ff1e42; font-weight:600;">❤️ От автора</span>` : ''}
        ${isAuthor ? `<button onclick="commentAction('${c.id}','heart','${videoId}','${videoAuthorId}','${containerId}')">🤍 Лайк автора</button>` : ''}
        ${isAuthor && !c.parentId ? `<button onclick="commentAction('${c.id}','pin','${videoId}','${videoAuthorId}','${containerId}')">📌 Закрепить</button>` : ''}
        <button onclick="replyBox('${c.id}','${videoId}','${videoAuthorId}','${containerId}')">💬 Ответить</button>
        ${canDel ? `<button onclick="commentAction('${c.id}','delete','${videoId}','${videoAuthorId}','${containerId}')">🗑️</button>` : ''}
      </div>
      <div id="reply-${c.id}"></div>
      ${replies.map(r => `<div class="comment-reply">${renderComment(r, [], videoId, videoAuthorId, isAuthor, containerId)}</div>`).join('')}
    </div>
  `;
}

function replyBox(pid, vid, aid, cid) {
  if (!requireAuth()) return;
  const box = document.getElementById(`reply-${pid}`);
  box.innerHTML = `
    <form class="comment-form" style="margin-top:8px;" onsubmit="postComment(event,'${vid}','${pid}','${aid}','${cid}')">
      <input id="ri-${pid}" dir="ltr" placeholder="Напишите ответ..." required>
      <button type="submit" class="primary-btn">Ответить</button>
    </form>
  `;
  document.getElementById(`ri-${pid}`).focus();
}

async function postComment(e, vid, pid, aid, cid) {
  e.preventDefault();
  if (!requireAuth()) return;
  const inp = pid ? document.getElementById(`ri-${pid}`) : document.getElementById(`new-comment-${cid}`);
  await api(`/api/videos/${vid}/comments`, {
    method: 'POST',
    body: JSON.stringify({ text: inp.value, parentId: pid })
  });
  loadComments(vid, aid, cid);
}

async function commentAction(id, action, vid, aid, cid) {
  if (!requireAuth()) return;
  await api(`/api/comments/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
  loadComments(vid, aid, cid);
}

// ==================== KOLSHORTS (ЛАЙК, КОММЕНТАРИИ, ПОДПИСАТЬСЯ, ГАЛОЧКА) ====================

async function renderShorts() {
  const { videos } = await api('/api/videos?isShort=true');
  state.shortsList = videos; state.currentShortIndex = 0;
  if (!videos.length) { document.getElementById('main-content').innerHTML = '<p class="muted-text">KolShorts пока нет.</p>'; return; }
  renderCurrentShort();
}

function renderCurrentShort() {
  const v = state.shortsList[state.currentShortIndex];
  api(`/api/videos/${v.id}`).catch(() => {});
  const isSub = state.user && state.user.subscriptions.includes(v.author.id);
  const isAdmin = state.user?.isSuperAdmin;

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div id="shorts-viewport" class="shorts-container">
      <div class="short-card">
        <video src="${v.videoUrl}" autoplay loop playsinline onclick="this.paused ? this.play() : this.pause()"></video>
        <div class="short-overlay-info">
          <div class="short-author-row">
            <span style="font-weight:700; cursor:pointer; font-size:15px;" onclick="openChannel('${v.author.id}')">${renderAuthorName(v.author)}</span>
            ${state.user?.id !== v.author.id ? `<button id="short-sub-btn" class="short-sub-btn ${isSub ? 'subscribed' : ''}" onclick="toggleShortSubscribe('${v.author.id}')">${isSub ? 'Вы подписаны' : 'Подписаться'}</button>` : ''}
          </div>
          <p style="font-size:14px;">${escapeHtml(v.title)}</p>
        </div>
        <div class="short-side-actions">
          <button class="short-action-btn" onclick="shortReact('${v.id}','like')">👍<span>${v.totalLikes}</span></button>
          <button class="short-action-btn" onclick="shortReact('${v.id}','dislike')">👎<span>${v.dislikes.length}</span></button>
          <button class="short-action-btn" onclick="toggleShortComments('${v.id}','${v.author.id}')">💬<span>Чат</span></button>
          ${isAdmin ? `<button class="short-action-btn" style="background:rgba(124,58,237,0.85);" onclick="openBoostModal('${v.author.id}', '${escapeHtml(v.author.channelName)}', ${v.author.boostedSubscribers || 0}, '${v.id}', '${escapeHtml(v.title)}', ${v.boostedLikes || 0}, ${v.views})">🚀<span>Буст</span></button>` : ''}
          <button class="short-action-btn" onclick="stepShort(-1)">⬆️</button>
          <button class="short-action-btn" onclick="stepShort(1)">⬇️</button>
        </div>
      </div>
      <div id="shorts-comments-drawer" class="shorts-comments-drawer hidden"></div>
    </div>
  `;
  const vp = document.getElementById('shorts-viewport');
  let lock = false;
  vp.onwheel = e => { if (lock) return; lock = true; setTimeout(() => lock = false, 350); stepShort(e.deltaY > 0 ? 1 : -1); };
  let sy = 0;
  vp.ontouchstart = e => sy = e.touches[0].clientY;
  vp.ontouchend = e => { const d = sy - e.changedTouches[0].clientY; if (Math.abs(d) > 50) stepShort(d > 0 ? 1 : -1); };
}

async function toggleShortSubscribe(channelId) {
  if (!requireAuth()) return;
  const d = await api(`/api/channels/${channelId}/subscribe`, { method: 'POST' });
  if (d.subscribed) state.user.subscriptions.push(channelId);
  else state.user.subscriptions = state.user.subscriptions.filter(id => id !== channelId);
  const btn = document.getElementById('short-sub-btn');
  if (btn) {
    btn.textContent = d.subscribed ? 'Вы подписаны' : 'Подписаться';
    btn.classList.toggle('subscribed', d.subscribed);
  }
}

function stepShort(dir) { state.currentShortIndex = (state.currentShortIndex + dir + state.shortsList.length) % state.shortsList.length; renderCurrentShort(); }
async function shortReact(id, type) {
  if (!requireAuth()) return;
  const d = await api(`/api/videos/${id}/react`, { method: 'POST', body: JSON.stringify({ type }) });
  state.shortsList[state.currentShortIndex].likes = d.likes;
  state.shortsList[state.currentShortIndex].totalLikes = d.totalLikes;
  state.shortsList[state.currentShortIndex].dislikes = d.dislikes;
  renderCurrentShort();
}
function toggleShortComments(vid, aid) {
  const dr = document.getElementById('shorts-comments-drawer'); dr.classList.toggle('hidden');
  if (!dr.classList.contains('hidden')) {
    dr.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;"><strong>Комментарии KolShorts</strong><button class="secondary-btn" onclick="document.getElementById('shorts-comments-drawer').classList.add('hidden')">✕</button></div><div id="scb"></div>`;
    loadComments(vid, aid, 'scb');
  }
}

// ==================== СТРИМЫ И ЧАТ С ДОНАТАМИ ПО СЕКРЕТНОМУ ПАРОЛЮ ====================

async function renderLiveList() {
  const { streams } = await api('/api/streams');
  document.getElementById('main-content').innerHTML = `
    <div class="toolbar-row"><h2>📡 Прямые эфиры</h2><button class="primary-btn danger-bg" onclick="openUploadModal(); switchUploadTab('stream')">🔴 Начать эфир</button></div>
    <div class="video-grid">${streams.map(s => `<div class="video-card" onclick="navigate('watch-stream','${s.id}')"><div class="thumb-wrap" style="display:flex;align-items:center;justify-content:center;background:#151924;"><span style="font-size:40px;">📡</span><span class="live-badge">LIVE • ${s.viewers}</span></div><div class="video-info"><h4>${escapeHtml(s.title)}</h4><div class="muted-text">${renderAuthorName(s.author)}</div></div></div>`).join('') || '<p class="muted-text">Нет активных эфиров.</p>'}</div>
  `;
}

async function handleStartStream(e) {
  e.preventDefault();
  const src = document.getElementById('stream-source').value;
  const media = src === 'screen' ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }) : await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  const { stream } = await api('/api/streams/start', { method: 'POST', body: JSON.stringify({ title: document.getElementById('stream-title').value }) });
  closeModal('upload-modal'); state.localStream = media; state.activeStreamId = stream.id;
  document.getElementById('main-content').innerHTML = `<div class="stream-layout"><div><div class="player-container"><video id="broadcaster-video" autoplay muted playsinline></video></div><div class="watch-actions"><h3>🔴 ${escapeHtml(stream.title)} (<span id="live-viewer-count">1</span>)</h3><button class="pill-btn danger-bg" onclick="stopBroadcast('${stream.id}')">Завершить</button></div></div>${chatHtml(stream.id)}</div>`;
  document.getElementById('broadcaster-video').srcObject = media;
  socket.emit('broadcaster-join', { streamId: stream.id }); setupChat(stream.id);
}

async function stopBroadcast(id) { await api(`/api/streams/${id}/stop`, { method: 'POST' }); cleanupWebRTC(); navigate('live'); }

async function renderWatchStream(id) {
  const { streams } = await api('/api/streams'); const s = streams.find(x => x.id === id);
  if (!s) return navigate('live');
  document.getElementById('main-content').innerHTML = `<div class="stream-layout"><div><div class="player-container"><video id="watcher-video" autoplay playsinline controls></video></div><div class="watch-actions"><div><h3>🔴 ${escapeHtml(s.title)} (<span id="live-viewer-count">1</span>)</h3><div class="muted-text" style="margin-top:4px;">Автор: ${renderAuthorName(s.author)}</div></div><button class="pill-btn secondary-btn" onclick="openReportModal('stream','${s.id}','${escapeHtml(s.title)}')">🚩</button></div></div>${chatHtml(s.id)}</div>`;
  socket.emit('watcher-join', { streamId: id }); setupChat(id);
}

function chatHtml(id) {
  return `
    <div class="chat-box">
      <div style="padding:12px;border-bottom:1px solid var(--border);font-weight:700;">💬 Чат прямого эфира</div>
      <div id="chat-messages" class="chat-messages"></div>
      <form class="chat-input-area" onsubmit="sendChat(event,'${id}')">
        <div class="chat-input-row">
          <input id="chat-text" dir="ltr" placeholder="Сообщение или комментарий к донату...">
          <button type="submit" class="primary-btn">➤</button>
        </div>
        <div class="chat-input-row">
          <input type="number" id="chat-donate" dir="ltr" placeholder="Сумма доната ₽" min="10">
          <input type="password" id="chat-donate-secret" dir="ltr" placeholder="Секретный пароль">
        </div>
      </form>
    </div>
  `;
}

function setupChat(id) {
  socket.off('stream-chat-message');
  socket.off('viewer-count');
  socket.off('stream-ended');
  socket.off('chat-error');

  socket.on('chat-error', ({ error }) => toast(error));

  socket.on('stream-chat-message', m => {
    const b = document.getElementById('chat-messages');
    if (!b) return;
    const d = document.createElement('div');
    d.className = `chat-msg ${m.donateAmount > 0 ? 'donate' : ''}`;
    const authorWithBadge = renderAuthorName(m.user);
    if (m.donateAmount > 0) {
      d.innerHTML = `💎 <strong>${authorWithBadge}</strong> отправил донат <strong>${m.donateAmount} ₽</strong>!${m.text ? `<br>${escapeHtml(m.text)}` : ''}`;
    } else {
      d.innerHTML = `<strong>${authorWithBadge}:</strong> ${escapeHtml(m.text)}`;
    }
    b.appendChild(d);
    b.scrollTop = b.scrollHeight;
  });

  socket.on('viewer-count', ({ count }) => { const el = document.getElementById('live-viewer-count'); if (el) el.textContent = count; });
  socket.on('stream-ended', () => { toast('Эфир завершён'); cleanupWebRTC(); navigate('live'); });
}

function sendChat(e, id) {
  e.preventDefault();
  if (!requireAuth()) return;
  const t = document.getElementById('chat-text');
  const dn = document.getElementById('chat-donate');
  const sec = document.getElementById('chat-donate-secret');
  const amount = Number(dn.value) || 0;
  if (amount === 0 && !t.value.trim()) {
    toast('Введите сообщение или сумму доната');
    return;
  }
  if (amount > 0 && !sec.value.trim()) {
    toast('Введите секретный пароль для отправки доната');
    sec.focus();
    return;
  }
  socket.emit('stream-chat-message', {
    streamId: id,
    token: state.token,
    text: t.value,
    donateAmount: amount,
    donateSecret: sec.value
  });
  t.value = '';
  dn.value = '';
  sec.value = '';
}

const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
socket.on('watcher-connected', async ({ watcherId }) => { if (!state.localStream) return; const pc = new RTCPeerConnection(rtcConfig); state.peerConnections.set(watcherId, pc); state.localStream.getTracks().forEach(t => pc.addTrack(t, state.localStream)); pc.onicecandidate = e => e.candidate && socket.emit('webrtc-ice', { targetId: watcherId, candidate: e.candidate }); const o = await pc.createOffer(); await pc.setLocalDescription(o); socket.emit('webrtc-offer', { targetId: watcherId, sdp: pc.localDescription }); });
socket.on('webrtc-offer', async ({ broadcasterId, sdp }) => { const pc = new RTCPeerConnection(rtcConfig); state.peerConnections.set(broadcasterId, pc); pc.ontrack = e => { const v = document.getElementById('watcher-video'); if (v && v.srcObject !== e.streams[0]) v.srcObject = e.streams[0]; }; pc.onicecandidate = e => e.candidate && socket.emit('webrtc-ice', { targetId: broadcasterId, candidate: e.candidate }); await pc.setRemoteDescription(new RTCSessionDescription(sdp)); const a = await pc.createAnswer(); await pc.setLocalDescription(a); socket.emit('webrtc-answer', { targetId: broadcasterId, sdp: pc.localDescription }); });
socket.on('webrtc-answer', async ({ watcherId, sdp }) => { const pc = state.peerConnections.get(watcherId); if (pc) await pc.setRemoteDescription(new RTCSessionDescription(sdp)); });
socket.on('webrtc-ice', async ({ senderId, candidate }) => { const pc = state.peerConnections.get(senderId); if (pc && candidate) await pc.addIceCandidate(new RTCIceCandidate(candidate)); });
socket.on('watcher-disconnected', ({ watcherId }) => { state.peerConnections.get(watcherId)?.close(); state.peerConnections.delete(watcherId); });
function cleanupWebRTC() { state.peerConnections.forEach(pc => pc.close()); state.peerConnections.clear(); state.localStream?.getTracks().forEach(t => t.stop()); state.localStream = null; }

// ==================== КАНАЛ, БИБЛИОТЕКА, ПЛЕЙЛИСТЫ ====================

async function renderChannel(id) {
  const { channel, videos, shorts, totalViews } = await api(`/api/channels/${id}`);
  const isSub = state.user && state.user.subscriptions.includes(channel.id);
  const isAdmin = state.user?.isSuperAdmin;
  document.getElementById('main-content').innerHTML = `
    ${channel.banner ? `<img src="${channel.banner}" class="channel-banner">` : '<div class="channel-banner"></div>'}
    <div class="toolbar-row">
      <div style="display:flex;gap:14px;align-items:center;">
        <div class="avatar" style="width:68px;height:68px;font-size:26px;">${channel.avatar ? `<img src="${channel.avatar}">` : escapeHtml(channel.channelName[0])}</div>
        <div>
          <h2>${renderAuthorName(channel)}</h2>
          <p class="muted-text">@${escapeHtml(channel.username)} • <span id="sub-count">${channel.totalSubscribers} подписчиков</span> • ${totalViews} просмотров</p>
          <p style="margin-top:4px;">${escapeHtml(channel.description || '')}</p>
        </div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        ${state.user?.id !== channel.id ? `<button id="sub-btn" class="pill-btn ${isSub ? 'secondary-btn' : 'primary-btn'}" onclick="toggleSubscribe('${channel.id}')">${isSub ? 'Вы подписаны' : 'Подписаться'}</button>` : ''}
        ${state.user?.id !== channel.id ? `<button class="pill-btn secondary-btn" onclick="openDonateModal('${channel.id}', '${escapeHtml(channel.channelName)}')">💎 Донат</button>` : ''}
        ${isAdmin ? `<button class="pill-btn boost-btn" onclick="openBoostModal('${channel.id}', '${escapeHtml(channel.channelName)}', ${channel.boostedSubscribers || 0})">🚀 Накрутка</button>` : ''}
      </div>
    </div>
    ${shorts.length ? `<h3 style="margin:14px 0 10px;">⚡ KolShorts канала</h3><div class="video-grid" style="margin-bottom:20px;">${shorts.map(v => renderVideoCard({ ...v, author: channel })).join('')}</div>` : ''}
    <h3 style="margin:14px 0 10px;">🎬 Видео канала</h3>
    <div class="video-grid">${videos.map(v => renderVideoCard({ ...v, author: channel })).join('') || '<p class="muted-text">Видео пока нет.</p>'}</div>
  `;
}

async function renderLibrary(route) {
  if (!requireAuth()) return;
  const d = await api('/api/library');
  const map = { subscriptions: d.subscriptionsVideos, history: d.history, 'watch-later': d.watchLater, liked: d.likedVideos };
  document.getElementById('main-content').innerHTML = `<h2 style="margin-bottom:14px;">Библиотека</h2><div class="video-grid">${(map[route] || []).map(renderVideoCard).join('') || '<p class="muted-text">Пусто</p>'}</div>`;
}

async function renderPlaylists() {
  if (!requireAuth()) return;
  const d = await api('/api/library');
  document.getElementById('main-content').innerHTML = `
    <div class="toolbar-row"><h2>📂 Плейлисты</h2><button class="primary-btn" onclick="createPlaylist()">+ Создать плейлист</button></div>
    ${d.playlists.map(p => `<div class="card-panel"><strong>${escapeHtml(p.name)}</strong> <span class="muted-text">(${p.videoIds.length} видео)</span></div>`).join('') || '<p class="muted-text">Плейлистов пока нет.</p>'}
  `;
}
async function createPlaylist() { const name = prompt('Название плейлиста:'); if (!name) return; await api('/api/playlists', { method: 'POST', body: JSON.stringify({ name }) }); renderPlaylists(); }

// ==================== СТУДИЯ И АДМИН-ПАНЕЛЬ KOLOMIN STUDIO ====================

async function renderStudio() {
  if (!requireAuth()) return;
  const me = await api('/api/auth/me'); state.user = me.user;
  const u = state.user;
  const lib = await api('/api/library');
  const totalViews = lib.myVideos.reduce((s, v) => s + v.views, 0);

  document.getElementById('main-content').innerHTML = `
    <h2 style="margin-bottom:14px;">🎬 Творческая студия • ${renderAuthorName(u)}</h2>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="muted-text">Баланс</div><div class="kpi-val">${u.balance.toFixed(2)} ₽</div></div>
      <div class="kpi-card"><div class="muted-text">Подписчики</div><div class="kpi-val">${u.totalSubscribers}</div></div>
      <div class="kpi-card"><div class="muted-text">Моих видео</div><div class="kpi-val">${lib.myVideos.length}</div></div>
      <div class="kpi-card"><div class="muted-text">Просмотры</div><div class="kpi-val">${totalViews}</div></div>
    </div>
    <div class="card-panel">
      <h3>💰 Монетизация и Выплаты</h3>
      <p style="margin:8px 0;">Статус: <strong>${u.monetized ? 'Подключена' : 'Отключена'}</strong></p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button class="primary-btn" onclick="toggleMonetization()">${u.monetized ? 'Отключить' : 'Подключить партнёрку'}</button>
        <button class="secondary-btn" onclick="requestPayout()">Запросить выплату</button>
      </div>
    </div>
    <div class="card-panel">
      <h3>✏️ Профиль канала</h3>
      <form onsubmit="updateProfile(event)">
        <input id="edit-channel-name" dir="ltr" value="${escapeHtml(u.channelName)}" required>
        <textarea id="edit-channel-desc" dir="ltr" rows="2">${escapeHtml(u.description)}</textarea>
        <label class="file-label">Аватарка: <input type="file" id="edit-avatar" accept="image/*"></label>
        <label class="file-label">Шапка: <input type="file" id="edit-banner" accept="image/*"></label>
        <button class="primary-btn">Сохранить</button>
      </form>
    </div>
    ${!u.verified ? `<div class="card-panel"><h3>✔️ Заявка на верификацию</h3><form onsubmit="applyVer(event)"><input id="vf" dir="ltr" placeholder="Имя / бренд" required><input id="vc" dir="ltr" placeholder="Контакт" required><textarea id="vl" dir="ltr" placeholder="Ссылки" required></textarea><button class="primary-btn">Отправить</button></form></div>` : ''}
  `;
}
async function toggleMonetization() { await api('/api/studio/monetization', { method: 'POST' }); toast('Статус монетизации обновлён'); renderStudio(); }
async function requestPayout() {
  const amount = prompt('Сумма вывода (₽):', '500');
  if (!amount) return;
  try { await api('/api/studio/payout', { method: 'POST', body: JSON.stringify({ amount: Number(amount) }) }); toast('Заявка на выплату создана'); renderStudio(); } catch (e) { toast(e.message); }
}
async function updateProfile(e) {
  e.preventDefault();
  const fd = new FormData();
  fd.append('channelName', document.getElementById('edit-channel-name').value);
  fd.append('description', document.getElementById('edit-channel-desc').value);
  if (document.getElementById('edit-avatar').files[0]) fd.append('avatar', document.getElementById('edit-avatar').files[0]);
  if (document.getElementById('edit-banner').files[0]) fd.append('banner', document.getElementById('edit-banner').files[0]);
  await api('/api/users/update', { method: 'POST', body: fd }); toast('Профиль обновлён'); init();
}
async function applyVer(e) { e.preventDefault(); await api('/api/verification/apply', { method: 'POST', body: JSON.stringify({ fullName: vf.value, contact: vc.value, links: vl.value }) }); toast('Заявка отправлена'); }

async function renderAdminPanel() {
  if (!state.user?.isSuperAdmin) return navigate('home');
  const d = await api('/api/admin/dashboard');
  const sup = d.supportUser;
  document.getElementById('main-content').innerHTML = `
    <h2 style="margin-bottom:14px;">🛡️ Админ-панель Kolomin Studio</h2>

    <div class="card-panel">
      <h3>🚀 Быстрая накрутка подписчиков и лайков</h3>
      <form onsubmit="adminQuickBoost(event)" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:10px; margin-top:10px;">
        <div>
          <label class="muted-text">Канал:</label>
          <select id="adm-boost-ch">${d.users.map(u => `<option value="${u.id}">${escapeHtml(u.channelName)} (@${escapeHtml(u.username)})</option>`).join('')}</select>
        </div>
        <div>
          <label class="muted-text">Накрутить подписчиков:</label>
          <input type="number" id="adm-boost-subs" dir="ltr" min="0" placeholder="Например: 10000">
        </div>
        <div>
          <label class="muted-text">Видео / KolShorts (необязательно):</label>
          <select id="adm-boost-vid"><option value="">— Не выбирать —</option>${d.videos.map(v => `<option value="${v.id}">${escapeHtml(v.title)} (${v.totalLikes} 👍)</option>`).join('')}</select>
        </div>
        <div>
          <label class="muted-text">Накрутить лайков видео:</label>
          <input type="number" id="adm-boost-likes" dir="ltr" min="0" placeholder="Например: 5000">
        </div>
        <div style="display:flex; align-items:flex-end;">
          <button type="submit" class="primary-btn boost-btn full-width">Применить накрутку</button>
        </div>
      </form>
    </div>

    <div class="card-panel">
      <h3>⚙️ Глобальные настройки</h3>
      <form onsubmit="saveAdminSettings(event)">
        <input id="adm-ann" dir="ltr" value="${escapeHtml(d.settings.announcement || '')}" placeholder="Объявление в шапке">
        <input type="number" step="0.01" id="adm-cpm" dir="ltr" value="${d.settings.cpmRate || 0.15}" placeholder="Ставка за просмотр ₽">
        <label class="checkbox-label"><input type="checkbox" id="adm-reg" ${d.settings.allowRegistration ? 'checked' : ''}> Разрешить регистрацию</label>
        <button class="primary-btn">Сохранить настройки</button>
      </form>
    </div>
    <div class="card-panel">
      <h3>🎧 Аккаунт Поддержка KolTube</h3>
      <form onsubmit="updateSupport(event)">
        <input id="sup-name" dir="ltr" value="${escapeHtml(sup?.channelName || '')}" required>
        <input id="sup-user" dir="ltr" value="${escapeHtml(sup?.username || '')}" required>
        <label class="file-label">Аватарка: <input type="file" id="sup-avatar" accept="image/*"></label>
        <button class="primary-btn">Обновить</button>
      </form>
    </div>
    <div class="card-panel">
      <h3>✔️ Верификация (${d.verifications.filter(v => v.status === 'pending').length})</h3>
      <table class="data-table"><tbody>${d.verifications.map(v => `<tr><td>${escapeHtml(v.channelName)}</td><td>${escapeHtml(v.fullName)}</td><td>${v.status === 'pending' ? `<button class="pill-btn primary-btn" onclick="verDec('${v.id}','approved')">Одобрить</button> <button class="pill-btn danger-bg" onclick="verDec('${v.id}','rejected')">Отклонить</button>` : v.status}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="card-panel">
      <h3>🚩 Жалобы (${d.reports.filter(r => r.status === 'open').length})</h3>
      <table class="data-table"><tbody>${d.reports.map(r => `<tr><td>${escapeHtml(r.targetTitle)}</td><td>${escapeHtml(r.reason)}</td><td>${r.status === 'open' ? `<button class="pill-btn danger-bg" onclick="repAct('${r.id}','deleteTarget')">Удалить</button> <button class="pill-btn secondary-btn" onclick="repAct('${r.id}','dismiss')">Отклонить</button>` : 'Закрыта'}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="card-panel">
      <h3>👥 Пользователи</h3>
      <table class="data-table"><tbody>${d.users.map(u => `<tr><td>${renderAuthorName(u)}</td><td>@${escapeHtml(u.username)}</td><td>${u.totalSubscribers} подп. • ${u.balance.toFixed(0)} ₽</td><td><button class="boost-btn pill-btn" onclick="openBoostModal('${u.id}','${escapeHtml(u.channelName)}',${u.boostedSubscribers || 0})">🚀</button> <button class="secondary-btn" onclick="usrAct('${u.id}','toggleVerify')">Галочка</button> <button class="secondary-btn" onclick="usrAct('${u.id}','addBalance')">+100₽</button> ${!u.isSuperAdmin ? `<button class="danger-bg pill-btn" onclick="usrAct('${u.id}','toggleBan')">${u.banned ? 'Разбан' : 'Бан'}</button>` : ''}</td></tr>`).join('')}</tbody></table>
    </div>
  `;
}
async function adminQuickBoost(e) {
  e.preventDefault();
  const channelId = document.getElementById('adm-boost-ch').value;
  const subsVal = document.getElementById('adm-boost-subs').value;
  const videoId = document.getElementById('adm-boost-vid').value;
  const likesVal = document.getElementById('adm-boost-likes').value;
  await api('/api/admin/boost', {
    method: 'POST',
    body: JSON.stringify({
      channelId,
      subscribers: subsVal !== '' ? Number(subsVal) : undefined,
      videoId: videoId || undefined,
      likes: likesVal !== '' ? Number(likesVal) : undefined
    })
  });
  toast('Накрутка применена!');
  renderAdminPanel();
}
async function saveAdminSettings(e) { e.preventDefault(); await api('/api/admin/settings', { method: 'POST', body: JSON.stringify({ announcement: document.getElementById('adm-ann').value, cpmRate: Number(document.getElementById('adm-cpm').value), allowRegistration: document.getElementById('adm-reg').checked }) }); toast('Настройки сохранены'); }
async function updateSupport(e) { e.preventDefault(); const fd = new FormData(); fd.append('channelName', document.getElementById('sup-name').value); fd.append('username', document.getElementById('sup-user').value); if (document.getElementById('sup-avatar').files[0]) fd.append('avatar', document.getElementById('sup-avatar').files[0]); await api('/api/admin/support-account', { method: 'POST', body: fd }); toast('Поддержка обновлена'); }
async function verDec(id, decision) { await api(`/api/admin/verifications/${id}`, { method: 'POST', body: JSON.stringify({ decision }) }); renderAdminPanel(); }
async function repAct(id, action) { await api(`/api/admin/reports/${id}`, { method: 'POST', body: JSON.stringify({ action }) }); renderAdminPanel(); }
async function usrAct(id, action) { await api(`/api/admin/users/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) }); renderAdminPanel(); }

init();
