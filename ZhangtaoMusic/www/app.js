(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const audio = new Audio();
  audio.preload = 'auto';

  const PLATFORMS = [
    { id: 'kuwo', label: '酷我音乐', short: '酷我', color: '#ffb648' },
    { id: 'kugou', label: '酷狗音乐', short: '酷狗', color: '#50b9ff' },
    { id: 'fanqie', label: '番茄音乐', short: '番茄', color: '#ff7a59' },
    { id: 'qishui', label: '汽水音乐', short: '汽水', color: '#3fe0ad' }
  ];
  const PLATFORM_MAP = {};
  PLATFORMS.forEach((p) => { PLATFORM_MAP[p.id] = p; });

  const CAT_KEYS = ['douyin', 'jingdian', 'shanggan', 'dj', 'chezaidj', 'yueyu', 'minnan', 'yingwen', 'chunyin', 'gufeng', 'qingge', 'rock', 'folk', 'rap', 'erge'];
  const CATEGORY_TERMS = [
    { key: 'chezaidj', words: ['车载dj', '车载', '开车听', '车程'] },
    { key: 'dj', words: ['dj', '舞曲', '嗨曲', '蹦迪'] },
    { key: 'douyin', words: ['抖音热歌', '抖音', '热门'] },
    { key: 'jingdian', words: ['经典老歌', '老歌', '经典', '怀旧'] },
    { key: 'shanggan', words: ['伤感', '伤心', '失恋'] },
    { key: 'yueyu', words: ['粤语', '港乐'] },
    { key: 'minnan', words: ['闽南语', '闽南', '台语'] },
    { key: 'yingwen', words: ['英文', '英语', '欧美'] },
    { key: 'chunyin', words: ['纯音乐', '轻音乐', '纯音'] },
    { key: 'gufeng', words: ['古风', '国风'] },
    { key: 'qingge', words: ['情歌', '对唱'] },
    { key: 'rock', words: ['摇滚', '乐队'] },
    { key: 'folk', words: ['民谣', '吉他'] },
    { key: 'rap', words: ['说唱', 'rap', '嘻哈'] },
    { key: 'erge', words: ['儿歌', '儿童', '童谣'] }
  ];

  const state = {
    platform: 'kuwo',
    view: 'start',
    plugins: {},
    cards: {},
    cardPromises: {},
    cardTokens: {},
    usingNativeHttp: false,
    detail: null,
    detailSeq: 0,
    search: null,
    searchSeq: 0,
    queue: [],
    queuePos: -1,
    queueContext: null,
    currentSongId: null,
    playerLoading: false,
    playToken: 0,
    errorSkippedFor: null,
    seeking: false,
    resumeAfterInterruption: false,
    favs: [],
    favUpdated: 0,
    acctMode: 'login',
    syncing: false,
    lastSync: 0,
    voicePending: null,
    suggestSongs: [],
    suggestSeq: 0,
    suggestTimer: null,
    updateBusy: false,
    lyric: { key: '', song: null, lines: [], active: -1, loading: false, error: null, token: 0 },
    lyricCache: {},
    recGroups: null,
    recPromise: null,
    recSource: { lists: [] },
  recCats: null,
  recCatsPromise: null,
  recOpen: '',
  recTagSel: {},
  recSheets: {},
  recTagLoading: {},
    radioSource: { lists: [] }
  };

  const ACCT_KEY = 'zt_acct_v1';
  const FAVS_KEY = 'zt_favs_v1';
  const FAV_TIME_KEY = 'zt_fav_updated_v1';
  const LAST_PLAY_KEY = 'zt_last_play_v1';
  const CLOUD_UPDATE_TOPIC = 'ztmusic_updates_v1';
  let lastPlaySaveAt = 0;

  /* ---------- iOS background audio / lock-screen controls ---------- */
  let lastNowPlayingSync = 0;
  function currentBackgroundSong() {
    const cur = state.queue[state.queuePos];
    if (cur) return cur;
    const id = state.currentSongId;
    return state.queue.find((s) => String(s.id) === String(id)) || null;
  }
  function keepAudioAlive() {
    try {
      if (window.Android && typeof window.Android.keepAudioAlive === 'function') window.Android.keepAudioAlive();
    } catch (e) {}
  }
  function syncNowPlaying(force) {
    const now = Date.now();
    if (!force && now - lastNowPlayingSync < 1200) return;
    lastNowPlayingSync = now;
    try {
      if (!window.Android || typeof window.Android.updateNowPlaying !== 'function') return;
      const song = currentBackgroundSong() || {};
      let dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : Number(song.duration || 0);
      if (dur > 10000) dur = dur / 1000;
      window.Android.updateNowPlaying(JSON.stringify({
        title: String(song.title || ''),
        artist: String(song.artist || ''),
        artwork: String(song.artwork || ''),
        duration: dur > 0 ? dur : 0,
        elapsed: Number(audio.currentTime) || 0,
        playing: !audio.paused && !audio.ended
      }));
    } catch (e) {}
  }
  window.__ztRemoteCommand = function (cmd, arg) {
    try {
      if (cmd === 'play') {
        if (!state.queue.length) return;
        if (audio.src && audio.paused) {
          audio.play().then(() => { updatePlayIcon('playing'); keepAudioAlive(); syncNowPlaying(true); }).catch(() => {});
        } else if (!audio.src) {
          playIndex(state.queuePos < 0 ? 0 : state.queuePos);
        }
      } else if (cmd === 'pause') {
        if (!audio.paused) audio.pause();
        syncNowPlaying(true);
      } else if (cmd === 'toggle') {
        togglePlay();
        setTimeout(() => syncNowPlaying(true), 150);
      } else if (cmd === 'next') {
        nextSong(false);
      } else if (cmd === 'prev') {
        prevSong();
      } else if (cmd === 'seek') {
        const t = Number(arg);
        if (isFinite(t) && t >= 0) {
          try {
            const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : 0;
            audio.currentTime = dur > 0 ? Math.min(t, Math.max(0, dur - 0.5)) : t;
            syncNowPlaying(true);
          } catch (e) {}
        }
      }
    } catch (e) {}
  };
  window.__ztInterruption = function (began, shouldResume) {
    if (began) {
      state.resumeAfterInterruption = !audio.paused;
    } else {
      const wants = !!shouldResume && !!state.resumeAfterInterruption;
      state.resumeAfterInterruption = false;
      if (wants && audio.src) {
        audio.play().then(() => { updatePlayIcon('playing'); keepAudioAlive(); syncNowPlaying(true); }).catch(() => {});
      }
    }
  };

  /* ---------- utilities ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function safeArt(url) {
    if (!url) return '';
    const u = String(url).trim();
    if (/^data:image\//i.test(u) || /^https?:\/\//i.test(u)) return u;
    return '';
  }
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function errMsg(e) {
    const m = (e && e.message) ? e.message : String(e || '');
    if (/Network Error|timeout|ECONN|ENOTFOUND|Failed to fetch|NetworkError/i.test(m)) return '网络异常，请稍后重试';
    return m.split('\n')[0].slice(0, 120) || '未知错误';
  }
  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }
  function songId(song) {
    return String(song && song.id != null ? song.id : '');
  }
  function normalizeSongs(list, platform) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach((s) => {
      if (!s || !s.title) return;
      const id = s.id != null ? String(s.id) : (s.songmid || s.rid || s.hash || (s.title + '|' + (s.artist || '')));
      out.push(Object.assign({}, s, {
        id: s.id != null ? s.id : id,
        title: String(s.title || '未知歌曲'),
        artist: String(s.artist || s.artists || s.singer || '未知歌手'),
        album: String(s.album || ''),
        artwork: s.artwork || s.cover || s.pic || '',
        duration: Number(s.duration || 0),
        platform: s.platform || platform
      }));
    });
    return out;
  }
  function mergeSongs(target, list) {
    const seen = new Set(target.map((s) => s.id));
    let added = 0;
    list.forEach((s) => {
      if (!seen.has(s.id)) { seen.add(s.id); target.push(s); added++; }
    });
    return added;
  }

  /* ---------- crypto / cloud helpers (账号云同步 + 在线更新) ---------- */
  function sha256Hex(str) {
    const bytes = new TextEncoder().encode(String(str));
    const K = [];
    for (let n = 2; K.length < 64; n++) {
      let prime = true;
      for (let d = 2; d * d <= n; d++) { if (n % d === 0) { prime = false; break; } }
      if (prime) K.push((Math.pow(n, 1 / 3) * 4294967296) | 0);
    }
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const l = bytes.length;
    const total = Math.ceil((l + 9) / 64) * 64;
    const buf = new Uint8Array(total);
    buf.set(bytes);
    buf[l] = 0x80;
    const bits = l * 8;
    const hi = Math.floor(bits / 4294967296);
    const lo = bits >>> 0;
    buf[total - 8] = (hi >>> 24) & 255; buf[total - 7] = (hi >>> 16) & 255; buf[total - 6] = (hi >>> 8) & 255; buf[total - 5] = hi & 255;
    buf[total - 4] = (lo >>> 24) & 255; buf[total - 3] = (lo >>> 16) & 255; buf[total - 2] = (lo >>> 8) & 255; buf[total - 1] = lo & 255;
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) {
        const p = off + i * 4;
        w[i] = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((x) => ('00000000' + (x >>> 0).toString(16)).slice(-8)).join('');
  }
  function bytesToB64(u8) {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    return btoa(s);
  }
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  async function gzipEncode(text) {
    if (typeof CompressionStream !== 'undefined') {
      try {
        const cs = new CompressionStream('gzip');
        const w = cs.writable.getWriter();
        w.write(new TextEncoder().encode(text)); w.close();
        const ab = await new Response(cs.readable).arrayBuffer();
        return 'g:' + bytesToB64(new Uint8Array(ab));
      } catch (e) {}
    }
    return 'p:' + bytesToB64(new TextEncoder().encode(text));
  }
  async function gzipDecode(s) {
    s = String(s || '');
    if (s.indexOf('g:') === 0) {
      if (typeof DecompressionStream === 'undefined') throw new Error('当前系统版本不支持解压账号数据');
      const u8 = b64ToBytes(s.slice(2));
      const ds = new DecompressionStream('gzip');
      const w = ds.writable.getWriter();
      w.write(u8); w.close();
      return await new Response(ds.readable).text();
    }
    if (s.indexOf('p:') === 0) return new TextDecoder().decode(b64ToBytes(s.slice(2)));
    return s;
  }
  async function cloudRequest(method, url, data, headers) {
    headers = Object.assign({}, headers || {});
    if (state.usingNativeHttp && window.axios) {
      const r = await window.axios.request({
        method: method, url: url, data: data == null ? '' : String(data), headers: headers,
        timeout: 20000, responseType: 'text',
        transformResponse: [function (d) { return d; }],
        validateStatus: function (s) { return s >= 200 && s < 400; }
      });
      return String(r.data == null ? '' : r.data);
    }
    const r = await fetch(url, {
      method: method, headers: headers,
      body: (method === 'GET' || method === 'HEAD') ? undefined : data
    });
    if (!r.ok) throw new Error('网络请求失败（HTTP ' + r.status + '）');
    return await r.text();
  }
  async function ntfyPublish(topic, obj) {
    return await cloudRequest('PUT', 'https://ntfy.sh/' + encodeURIComponent(topic), JSON.stringify(obj), {
      'Content-Type': 'application/json', 'Cache': 'yes', 'Firebase': 'no'
    });
  }
  async function ntfyPoll(topic) {
    const text = await cloudRequest('GET', 'https://ntfy.sh/' + encodeURIComponent(topic) + '/json?poll=1&since=all', { 'Cache-Control': 'no-cache' });
    const out = [];
    String(text || '').split(/\r?\n/).forEach((line) => {
      if (!line.trim()) return;
      try {
        const ev = JSON.parse(line);
        if (ev && ev.event === 'message' && ev.message) {
          try {
            const msg = JSON.parse(ev.message);
            msg._time = Number(ev.time || 0) * 1000;
            out.push(msg);
          } catch (e) {}
        }
      } catch (e) {}
    });
    return out;
  }
  function acctTopic(u) {
    return 'ztmusic_acc_v1_' + sha256Hex('ztmusic|' + String(u || '').trim().toLowerCase()).slice(0, 24);
  }
  function getAcct() {
    try { return JSON.parse(localStorage.getItem(ACCT_KEY) || 'null'); } catch (e) { return null; }
  }
  function setAcct(a) {
    if (a) localStorage.setItem(ACCT_KEY, JSON.stringify(a));
    else localStorage.removeItem(ACCT_KEY);
  }
  function getFavs() {
    try {
      const a = JSON.parse(localStorage.getItem(FAVS_KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function compactSong(s) {
    const out = {
      platform: String(s && s.platform || ''),
      id: String(s && s.id != null ? s.id : ''),
      title: String(s && s.title || ''),
      artist: String(s && s.artist || ''),
      album: String(s && s.album || ''),
      artwork: String(s && (s.artwork || s.cover || s.pic) || ''),
      duration: Number(s && s.duration || 0)
    };
    // 保存歌曲时必须保留插件取链所需的源信息（重启续播、收藏重播都依赖它）
    if (s && s._src != null) out._src = s._src;
    if (s && s._srcOrder != null) out._srcOrder = s._srcOrder;
    ['songmid', 'rid', 'hash', 'fee', 'mvSongId'].forEach((k) => {
      if (s && s[k] != null) out[k] = s[k];
    });
    return out;
  }
  function hydrateSongSource(song, plugin) {
    if (!song || song._src || !plugin || typeof plugin.search !== 'function') return Promise.resolve(song);
    const q = [song.title, (song.artist && song.artist !== '未知歌手') ? song.artist : ''].filter(Boolean).join(' ').trim();
    if (!q) return Promise.resolve(song);
    return Promise.resolve().then(() => plugin.search(q, 1, 'music')).then((r) => {
      const raw = (r && (r.musicList || r.data)) || [];
      const list = normalizeSongs(raw, song.platform);
      if (!list.length) return song;
      const pick = list.find((x) => String(x.id) === String(song.id)) ||
        list.find((x) => x.title === song.title && (!song.artist || x.artist === song.artist)) ||
        list.find((x) => x.title === song.title) || list[0];
      if (pick) {
        if (pick._src != null) song._src = pick._src;
        if (pick._srcOrder != null) song._srcOrder = pick._srcOrder;
        ['songmid', 'rid', 'hash', 'fee', 'mvSongId'].forEach((k) => {
          if (song[k] == null && pick[k] != null) song[k] = pick[k];
        });
        console.log('[ZT] 已补全歌曲源信息', song.platform, song.id, '->', pick.id);
      }
      return song;
    }).catch((e) => {
      console.warn('[ZT] 补全歌曲源信息失败', e);
      return song;
    });
  }
  function favKey(s) { return String(s && s.platform || '') + '::' + String(s && s.id != null ? s.id : ''); }
  function saveLastPlay(force) {
    const now = Date.now();
    if (!force && now - lastPlaySaveAt < 2000) return;
    try {
      const cur = state.queue[state.queuePos];
      if (!cur || !cur.title) return;
      const q = (state.queue.length > 400 ? state.queue.slice(0, 400) : state.queue).map((s) => {
        const c = compactSong(s);
        if (c.artwork && c.artwork.length > 2048) c.artwork = '';
        return c;
      });
      const pos = Math.max(0, Math.min(q.length - 1, state.queuePos));
      const t = isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0;
      localStorage.setItem(LAST_PLAY_KEY, JSON.stringify({ v: 1, queue: q, pos: pos, time: t, updatedAt: now }));
      lastPlaySaveAt = now;
    } catch (e) {}
  }
  function loadLastPlay() {
    try {
      const d = JSON.parse(localStorage.getItem(LAST_PLAY_KEY) || 'null');
      if (!d || !Array.isArray(d.queue) || !d.queue.length) return null;
      const queue = d.queue.filter((s) => s && s.title && s.platform && s.id != null && s.id !== '').map(compactSong);
      if (!queue.length) return null;
      const pos = Math.max(0, Math.min(queue.length - 1, Number(d.pos) || 0));
      return { queue: queue, pos: pos, time: Math.max(0, Number(d.time) || 0) };
    } catch (e) { return null; }
  }
  function resumeLastPlay() {
    const d = loadLastPlay();
    if (!d) return false;
    state.queue = d.queue;
    state.queuePos = d.pos;
    state.currentSongId = d.queue[d.pos].id;
    renderQueueCount();
    updateNowPlaying(d.queue[d.pos]);
    markPlaying();
    updatePlayIcon('loading');
    playIndex(d.pos, d.time);
    return true;
  }
  function favSig(list) { return (list || []).map(favKey).sort().join('|'); }
  function saveFavs(list, touch) {
    const clean = [];
    const seen = new Set();
    (list || []).forEach((s) => {
      if (!s || !s.title) return;
      const c = compactSong(s);
      if (seen.has(favKey(c))) return;
      seen.add(favKey(c)); clean.push(c);
    });
    state.favs = clean;
    localStorage.setItem(FAVS_KEY, JSON.stringify(clean));
    if (touch) {
      state.favUpdated = Date.now();
      localStorage.setItem(FAV_TIME_KEY, String(state.favUpdated));
    }
  }
  function isFav(song) {
    const k = favKey(song);
    return state.favs.some((x) => favKey(x) === k);
  }
  function toggleFav(song) {
    if (!song) return;
    const k = favKey(song);
    const idx = state.favs.findIndex((x) => favKey(x) === k);
    const next = state.favs.slice();
    if (idx >= 0) next.splice(idx, 1); else next.push(compactSong(song));
    saveFavs(next, true);
    updateFavButtons();
    if (state.view === 'favs') renderFavs();
    const acct = getAcct();
    toast((idx >= 0 ? '已取消收藏' : '已加入我的收藏') + (acct ? '，正在同步账号…' : ''));
    if (acct) setTimeout(() => { syncAccount(false).catch(() => {}); }, 600);
  }
  async function publishAccountState(acct) {
    const now = Date.now();
    const payload = {
      type: 'ztmusic_account', v: 1, u: acct.u, h: acct.h,
      favUpdated: Number(acct.favUpdated || now), updatedAt: now,
      favs: (acct.favs || []).map(compactSong)
    };
    const encoded = await gzipEncode(JSON.stringify(payload));
    const topic = acctTopic(acct.u);
    let msg;
    if (encoded.length <= 3600) {
      msg = { type: 'ztmusic_acc', v: 1, u: acct.u, h: acct.h, data: encoded, time: now };
    } else {
      const url = (await cloudRequest('POST', 'https://paste.rs', encoded, { 'Content-Type': 'text/plain' })).trim();
      if (!/^https?:\/\//.test(url)) throw new Error('云端收藏保存失败');
      msg = { type: 'ztmusic_acc', v: 1, u: acct.u, h: acct.h, url: url, time: now };
    }
    await ntfyPublish(topic, msg);
    return payload;
  }
  async function fetchAccountState(username) {
    const topic = acctTopic(username);
    const msgs = await ntfyPoll(topic);
    const list = msgs.filter((m) => m && m.type === 'ztmusic_acc' && m.u && String(m.u).toLowerCase() === String(username).toLowerCase());
    if (!list.length) return null;
    list.sort((a, b) => Number(a.time || a._time || 0) - Number(b.time || b._time || 0));
    const latest = list[list.length - 1];
    let payload = null;
    if (latest.data) payload = JSON.parse(await gzipDecode(latest.data));
    else if (latest.url) {
      const text = (await cloudRequest('GET', latest.url)).trim();
      payload = JSON.parse(await gzipDecode(text));
    }
    if (!payload) return null;
    payload.h = payload.h || latest.h || '';
    return payload;
  }
  function mergeFavLists(a, b) {
    const out = [];
    const seen = new Set();
    (a || []).concat(b || []).forEach((s) => {
      if (!s || !s.title) return;
      const c = compactSong(s);
      if (seen.has(favKey(c))) return;
      seen.add(favKey(c)); out.push(c);
    });
    return out;
  }
  function renderAccount() {
    const acct = getAcct();
    const badge = $('accountBadge');
    if (badge) {
      badge.textContent = acct ? acct.u : '登录';
      badge.classList.toggle('online', !!acct);
    }
    const loginBtn = $('loginMenuBtn');
    if (loginBtn) loginBtn.textContent = acct ? ('👤 ' + (acct.u.length > 6 ? acct.u.slice(0, 6) + '…' : acct.u) + ' ▾') : '👤 登录 ▾';
    const menuHead = $('loginMenuHead');
    if (menuHead) menuHead.textContent = acct ? ('已登录：' + acct.u + ' · 收藏云同步已开启') : '未登录 · 登录后可同步收藏';
    const logoutItem = document.querySelector('#loginMenu [data-login-act="logout"]');
    if (logoutItem) logoutItem.style.opacity = acct ? '1' : '.45';
    const form = $('acctForm'), info = $('acctInfo');
    if (!form || !info) return;
    if (!acct) { form.classList.remove('hidden'); info.classList.add('hidden'); return; }
    form.classList.add('hidden'); info.classList.remove('hidden');
    $('acctName').textContent = '已登录：' + acct.u;
    $('acctSync').textContent = '收藏 ' + state.favs.length + ' 首 · ' +
      (state.syncing ? '正在同步…' : (state.lastSync ? ('上次同步 ' + new Date(state.lastSync).toLocaleTimeString()) : '云同步已开启，可点“立即同步收藏”'));
    const up = $('updateInfo');
    if (up && !state.updateBusy && !up.querySelector('.update-card')) {
      up.textContent = '软件联网后可在后台检查更新，无需重新下载安装包。';
    }
  }
  async function syncAccount(manual) {
    const acct = getAcct();
    if (!acct) {
      if (manual) toast('请先点左上角欣瑶图标登录账号');
      return { ok: false };
    }
    if (state.syncing) return { ok: false, busy: true };
    state.syncing = true; renderAccount();
    try {
      const remote = await fetchAccountState(acct.u);
      const localFavs = getFavs();
      const localSig = favSig(localFavs);
      if (!remote) {
        // 云端消息过期或首次上传：用本机数据恢复账号云端记录
        const now = Date.now();
        const favUpdated = state.favUpdated || now;
        await publishAccountState({ u: acct.u, h: acct.h, favs: localFavs, favUpdated });
        acct.lastRemote = favUpdated; setAcct(acct);
      } else {
        if (remote.h && acct.h && remote.h !== acct.h) throw new Error('密码校验失败，请退出后重新登录');
        const remoteFavs = (remote.favs || []).map(compactSong);
        const remoteSig = favSig(remoteFavs);
        const localDirty = state.favUpdated > Number(acct.lastRemote || 0) && localSig !== remoteSig;
        if (localDirty) {
          await publishAccountState({ u: acct.u, h: acct.h, favs: localFavs, favUpdated: state.favUpdated });
          acct.lastRemote = state.favUpdated; setAcct(acct);
        } else if (Number(remote.favUpdated || 0) > Number(acct.lastRemote || 0) && remoteSig !== localSig) {
          saveFavs(remoteFavs, false);
          state.favUpdated = Number(remote.favUpdated || Date.now());
          localStorage.setItem(FAV_TIME_KEY, String(state.favUpdated));
          acct.lastRemote = state.favUpdated; setAcct(acct);
          updateFavButtons();
          if (state.view === 'favs') renderFavs();
        } else if (!acct.lastRemote) {
          acct.lastRemote = Number(remote.favUpdated || 0); setAcct(acct);
        }
      }
      state.lastSync = Date.now();
      if (manual) toast('账号收藏已同步');
      return { ok: true };
    } catch (e) {
      if (manual) toast('同步失败：' + errMsg(e));
      throw e;
    } finally {
      state.syncing = false;
      renderAccount();
    }
  }
  function renderFavs() {
    const acct = getAcct();
    $('favDesc').textContent = (acct ? '账号 ' + acct.u + ' · 云同步已开启' : '未登录（点左上角欣瑶图标登录，可与电脑版同步）') +
      ' · 共 ' + state.favs.length + ' 首 · 点歌曲或 ▶ 播放';
    $('favPlayAllBtn').disabled = !state.favs.length;
    $('favList').innerHTML = songListHtml(state.favs);
    $('favMore').innerHTML = state.favs.length ? '收藏会跟随账号自动同步；点 ♥ 可取消收藏' : '还没有收藏歌曲。在分类、搜索或播放栏点 ♥ 就能收藏。';
  }
  function updateFavButtons() {
    document.querySelectorAll('.fav-toggle').forEach((el) => {
      const on = isFav({ platform: el.getAttribute('data-platform'), id: el.getAttribute('data-sid') });
      el.classList.toggle('active', on);
      el.textContent = on ? '♥' : '♡';
    });
    const cur = state.queue[state.queuePos];
    const b = $('npFavBtn');
    if (b) {
      const on = cur ? isFav(cur) : false;
      b.classList.toggle('active', on);
      b.textContent = on ? '♥' : '♡';
    }
  }

  /* ---------- native HTTP bridge (Android WebView) ---------- */
  let nativeSeq = 0;
  const nativePending = new Map();
  window.__nativeHttpDone = function (id, status, headersJson, body, err, isBase64) {
    const key = Number(id);
    const p = nativePending.get(key);
    if (!p) return;
    nativePending.delete(key);
    clearTimeout(p.timer);
    if (err) { p.reject(new Error(String(err))); return; }
    let headers = {};
    try {
      const h = JSON.parse(headersJson || '{}');
      Object.keys(h).forEach((k) => { headers[k.toLowerCase()] = h[k]; });
    } catch (e) {}
    let data = body;
    if (isBase64 === '1' || isBase64 === 1 || isBase64 === true) {
      try {
        const bin = atob(body || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        data = p.config.responseType === 'blob' ? new Blob([bytes.buffer]) : bytes.buffer;
      } catch (e) { data = null; }
    }
    const response = { data: data, status: Number(status), statusText: '', headers: headers, config: p.config, request: {} };
    const validate = typeof p.config.validateStatus === 'function' ? p.config.validateStatus : function (s) { return s >= 200 && s < 300; };
    if (validate(response.status)) {
      p.resolve(response);
    } else {
      const e = new Error('Request failed with status code ' + response.status);
      e.response = response; e.config = p.config; e.isAxiosError = true;
      p.reject(e);
    }
  };
  function buildUrlWithParams(config) {
    let url = config.url || '';
    if (config.baseURL && !/^([a-z][a-z0-9+.-]*:)?\/\//i.test(url)) {
      url = String(config.baseURL).replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '');
    }
    const parts = [];
    const append = function (key, val) {
      if (val === null || val === undefined) return;
      if (Array.isArray(val)) { val.forEach(function (v) { append(key, v); }); return; }
      if (typeof val === 'object') { parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(JSON.stringify(val))); return; }
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(val)));
    };
    if (config.params) {
      if (typeof URLSearchParams !== 'undefined' && config.params instanceof URLSearchParams) {
        config.params.forEach(function (v, k) { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); });
      } else if (typeof config.params === 'object') {
        Object.keys(config.params).forEach(function (k) { append(k, config.params[k]); });
      }
    }
    if (parts.length) url += (url.indexOf('?') >= 0 ? '&' : '?') + parts.join('&');
    return url;
  }
  function nativeAdapter(config) {
    return new Promise(function (resolve, reject) {
      const id = ++nativeSeq;
      const timeoutMs = Number(config.timeout) > 0 ? Number(config.timeout) : 30000;
      const timer = setTimeout(function () {
        if (nativePending.has(id)) {
          nativePending.delete(id);
          reject(new Error('timeout of ' + timeoutMs + 'ms exceeded'));
        }
      }, timeoutMs + 1500);
      nativePending.set(id, { resolve: resolve, reject: reject, config: config, timer: timer });
      const method = String(config.method || 'get').toUpperCase();
      const headers = {};
      try {
        const h = config.headers;
        if (h && typeof h.toJSON === 'function') {
          const j = h.toJSON();
          Object.keys(j).forEach(function (k) { if (j[k] != null) headers[k] = String(j[k]); });
        } else if (h) {
          Object.keys(h).forEach(function (k) { if (h[k] != null) headers[k] = String(h[k]); });
        }
      } catch (e) {}
      Object.keys(headers).forEach(function (k) {
        const lk = k.toLowerCase();
        if (lk === 'content-length' || lk === 'host' || lk === 'connection' || lk === 'accept-encoding' || lk === 'transfer-encoding') delete headers[k];
      });
      let data = config.data;
      if (data !== undefined && data !== null && typeof data !== 'string') {
        if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) {
          data = data.toString();
        } else {
          try { data = JSON.stringify(data); } catch (e) { data = String(data); }
        }
      }
      const wantBase64 = (config.responseType === 'arraybuffer' || config.responseType === 'blob') ? '1' : '0';
      try {
        window.Android.httpRequestAsync(String(id), method, buildUrlWithParams(config), JSON.stringify(headers), data == null ? '' : String(data), timeoutMs, wantBase64);
      } catch (e) {
        clearTimeout(timer);
        nativePending.delete(id);
        reject(e);
      }
    });
  }
  function installNativeAdapter() {
    if (window.Android && typeof window.Android.httpRequestAsync === 'function' && window.axios) {
      window.axios.defaults.adapter = nativeAdapter;
      state.usingNativeHttp = true;
    }
  }

  /* ---------- encrypted audio (fanqie cenc-aes-ctr) ---------- */
  let cencSeq = 0;
  const cencPending = new Map();
  window.__cencReady = function (id, proxyUrl, err) {
    const key = String(id);
    const p = cencPending.get(key);
    if (!p) return;
    cencPending.delete(key);
    clearTimeout(p.timer);
    if (err || !proxyUrl) p.reject(new Error(err || '音频解密失败'));
    else p.resolve(proxyUrl);
  };
  function prepareCencProxy(src, song) {
    return new Promise(function (resolve, reject) {
      if (!window.Android || typeof window.Android.registerEncryptedProxy !== 'function') {
        reject(new Error('当前环境不支持加密音频解密'));
        return;
      }
      const id = 'c' + (++cencSeq);
      const timer = setTimeout(function () {
        if (cencPending.has(id)) {
          cencPending.delete(id);
          reject(new Error('音频解密超时，请重试'));
        }
      }, 120000);
      cencPending.set(id, { resolve: resolve, reject: reject, timer: timer });
      const cek = String(src.cek || src.key_hex || (src.encrypt_info && src.encrypt_info.cek) || '');
      const kid = String(src.kid || (src.encrypt_info && src.encrypt_info.kid) || '');
      try {
        window.Android.registerEncryptedProxy(id, String(src.url), JSON.stringify(src.headers || {}), cek, kid, String(song && song.id || ''));
      } catch (e) {
        clearTimeout(timer);
        cencPending.delete(id);
        reject(e);
      }
    });
  }

  /* ---------- plugin loader ---------- */
  function loadPlugin(name) {
    const b64 = window.__MF_SOURCES && window.__MF_SOURCES[name];
    if (!b64) throw new Error('缺少插件：' + name);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const source = new TextDecoder('utf-8').decode(bytes);
    const module = { exports: {} };
    const req = function (n) {
      if (n === 'axios') return window.axios;
      if (n === 'crypto') return window.crypto;
      throw new Error('模块不可用：' + n);
    };
    const fn = new Function('module', 'exports', 'require', 'global', source + '\n//# sourceURL=' + name + '-source.js');
    fn(module, module.exports, req, window);
    return module.exports;
  }
  function initPlugins() {
    PLATFORMS.forEach((p) => {
      try {
        state.plugins[p.id] = loadPlugin(p.id);
      } catch (e) {
        console.error('插件加载失败', p.id, e);
      }
    });
  }

  /* ---------- views ---------- */
  function setView(view) {
    state.view = view;
    ['start', 'rec', 'radio', 'toplist', 'hotlist', 'home', 'detail', 'search', 'favs'].forEach((v) => {
      const el = $(v + 'View');
      if (el) el.classList.toggle('active', v === view);
    });
    const navKey = view;
    document.querySelectorAll('#topNav button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-nav') === navKey);
    });
    $('platformRow').style.display = 'none';
    const startBtn = $('startNavBtn');
    if (startBtn) startBtn.classList.toggle('active', view === 'start');
    $('main').scrollTop = 0;
  }
  function goStart() {
    setView('start');
    renderStartPlatforms();
  }
  function goHome() {
    setView('home');
    renderPlatforms();
    renderCategories();
  }
  /* ---------- 推荐页 / 电台页（酷我） ---------- */
  function goRec(force) {
    setView('rec');
    renderRecommend(force);
  }
  function goRadio(force) {
    setView('radio');
    renderRadio(force);
  }

  function cardTileHtml(card, gi, ci) {
    const art = safeArt(card.artwork || card.coverImg);
    return '<button type="button" class="cat-card" data-rg="' + gi + '" data-rc="' + ci + '">' +
      (art ? '<img loading="lazy" src="' + esc(art) + '" alt="">' : '<div class="song-cover" style="width:100%;height:112px;border-radius:0;font-size:26px">♪</div>') +
      '<div class="cat-play">▶</div>' +
      '<div class="cat-body">' +
        '<div class="cat-title">' + esc(card.title || '') + '</div>' +
        '<div class="cat-sub">' + esc(card.description || '点击查看歌曲') + '</div>' +
      '</div>' +
    '</button>';
  }

  async function ensureRecGroups(force) {
    const plugin = state.plugins.kuwo;
    if (!plugin) throw new Error('酷我音乐插件还没有准备好，请稍后重试');
    if (!force && state.recGroups) return state.recGroups;
    if (!force && state.recPromise) return state.recPromise;
    const p = Promise.resolve()
      .then(() => plugin.getTopLists())
      .then((groups) => {
        const arr = (Array.isArray(groups) ? groups : []).filter((g) => g && Array.isArray(g.data) && g.data.length);
        state.recGroups = arr;
        state.recPromise = null;
        return arr;
      })
      .catch((e) => { state.recPromise = null; throw e; });
    state.recPromise = p;
    return p;
  }

  function buildRecLists(groups, mode) {
    const lists = [];
    (groups || []).forEach((g) => {
      const title = String((g && g.title) || '');
      const data = (g && Array.isArray(g.data)) ? g.data : [];
      if (!data.length) return;
      if (mode === 'radio') {
        if (title.indexOf('电台') >= 0) lists.push({ title: title, cards: data });
        return;
      }
      if (title.indexOf('推荐') >= 0 || title.indexOf('热门歌单') >= 0) {
        lists.push({ title: (title === '推荐' ? '推荐歌单 · 酷我精选' : '推荐歌单 · ' + title), cards: data });
      }
    });
    if (mode === 'rec') {
      let topCount = 0;
      (groups || []).forEach((g) => {
        const title = String((g && g.title) || '');
        const data = (g && Array.isArray(g.data)) ? g.data : [];
        if (!data.length) return;
        if (title.indexOf('榜') < 0) return;
        if (title.indexOf('推荐') >= 0 || title.indexOf('热门歌单') >= 0 || title.indexOf('电台') >= 0) return;
        if (topCount >= 2) return;
        topCount += 1;
        lists.push({ title: '排行榜 · ' + title, cards: data.slice(0, 8) });
      });
    }
    return lists;
  }

  function renderRecSections(box, lists, source, emptyMsg) {
    if (!lists.length) {
      box.innerHTML = '<div class="empty-box">' + emptyMsg + '</div>';
      return;
    }
    source.lists = lists;
    box.innerHTML = lists.map((l, gi) =>
      '<div class="rec-group">' +
        '<h3 class="rec-group-title">' + esc(l.title) + '</h3>' +
        '<div class="category-grid">' + l.cards.map((c, ci) => cardTileHtml(c, gi, ci)).join('') + '</div>' +
      '</div>'
    ).join('');
  }

  /* ---------- 推荐页：按酷我官方排版做成折叠分类 ---------- */
  function recCardFromSheet(sh, tagTitle, idx) {
    if (!sh) return null;
    let lid = (sh._ssrc && sh._ssrc.kuwo && sh._ssrc.kuwo.listId) || '';
    if (!lid) lid = String(sh.id || '').replace('kuwo~pl~', '');
    if (!lid) return null;
    const art = sh.artwork || sh.coverImg || '';
    return {
      id: 'kwpl::' + lid,
      platform: 'kuwo',
      title: sh.title || ('酷我推荐歌单 · ' + tagTitle),
      artist: sh.artist || '',
      artwork: art,
      coverImg: art,
      description: '推荐歌单 · ' + tagTitle + (sh.artist ? ' · ' + sh.artist : '') + ' · 点击查看歌曲'
    };
  }

  function recCardHtml(card, key, ci) {
    const art = safeArt(card.artwork || card.coverImg);
    return '<button type="button" class="cat-card" data-tagid="' + esc(key) + '" data-ci="' + ci + '">' +
      (art ? '<img loading="lazy" src="' + esc(art) + '" alt="">' : '<div class="song-cover" style="width:100%;height:112px;border-radius:0;font-size:26px">♪</div>') +
      '<div class="cat-play">▶</div>' +
      '<div class="cat-body">' +
        '<div class="cat-title">' + esc(card.title || '') + '</div>' +
        '<div class="cat-sub">' + esc(card.description || '点击查看歌曲') + '</div>' +
      '</div>' +
    '</button>';
  }

  function recCatKeyOf(cat) {
    if (cat && cat.fixedKey) return cat.fixedKey;
    const tags = (cat && cat.tags) || [];
    const sel = state.recTagSel[cat.title] || (tags[0] && tags[0].id) || '';
    return sel;
  }

  function recAccItemHtml(cat) {
    const tags = (cat.tags || []).filter(function (t) { return t && t.title; });
    const open = cat.title === state.recOpen;
    const selId = state.recTagSel[cat.title] || (tags[0] && tags[0].id) || '';
    const key = cat.fixedKey || selId;
    const cards = key ? state.recSheets[key] : null;
    const countTxt = cat.fixedKey ? ((cat.cards || []).length + ' 张歌单') : (tags.length + ' 个分类');
    let body = '';
    if (open) {
      const chips = tags.length
        ? '<div class="rec-tag-row">' + tags.slice(0, 24).map(function (t) {
            return '<button type="button" class="rec-tag' + (t.id === selId ? ' active' : '') + '" data-cat="' + esc(cat.title) + '" data-tag="' + esc(t.id) + '">' + esc(t.title) + '</button>';
          }).join('') + '</div>'
        : '';
      let grid;
      if (cards === null || cards === undefined) {
        const curTag = tags.filter(function (t) { return t.id === selId; })[0];
        grid = '<div class="rec-loading"><span class="spinner"></span>正在加载“' + esc((curTag && curTag.title) || cat.title) + '”歌单…</div>';
      } else if (!cards.length) {
        grid = '<div class="rec-loading">这个分类暂时没有取到歌单，换个标签试试</div>';
      } else {
        grid = '<div class="category-grid rec-sheet-grid">' + cards.map(function (c, ci) { return recCardHtml(c, key, ci); }).join('') + '</div>';
      }
      body = '<div class="rec-acc-body">' + chips + grid + '</div>';
    }
    return '<div class="rec-acc-item' + (open ? ' open' : '') + '" data-cat="' + esc(cat.title) + '">' +
      '<button type="button" class="rec-acc-head" data-cat="' + esc(cat.title) + '">' +
        '<span class="rec-acc-caret">' + (open ? '▾' : '▸') + '</span>' +
        '<span class="rec-acc-title">' + esc(cat.title) + '</span>' +
        '<span class="rec-acc-count">' + esc(countTxt) + '</span>' +
      '</button>' + body + '</div>';
  }

  function renderRecAcc(box) {
    const cats = state.recCats || [];
    if (!box) return;
    if (!cats.length) {
      box.innerHTML = '<div class="empty-box">暂时没有取到推荐分类，请点右上角“换一批”重试</div>';
      return;
    }
    box.innerHTML = '<div class="rec-acc">' +
      cats.map(recAccItemHtml).join('') + '</div>';
  }

  function recFocusSelector(sel) {
    if (!sel) return;
    if (!window.__ZT_TV_MODE__) return;
    try {
      if (typeof window.__ztTvFocusSelector === 'function') window.__ztTvFocusSelector(sel);
    } catch (e) {}
  }
  function focusRecHead(catTitle) {
    recFocusSelector('.rec-acc-head[data-cat="' + String(catTitle || '').replace(/["\\]/g, '\\$&') + '"]');
  }
  function focusRecTag(catTitle, tagId) {
    recFocusSelector('.rec-tag[data-cat="' + String(catTitle || '').replace(/["\\]/g, '\\$&') + '"][data-tag="' + String(tagId || '').replace(/["\\]/g, '\\$&') + '"]');
  }

  async function legacyRecCats(plugin) {
    const groups = await plugin.getTopLists();
    const out = [];
    (Array.isArray(groups) ? groups : []).forEach(function (g) {
      const title = String((g && g.title) || '');
      const data = (g && Array.isArray(g.data)) ? g.data : [];
      if (!data.length) return;
      if (title.indexOf('音乐分类') >= 0) return;
      const key = 'L:' + title;
      state.recSheets[key] = data;
      out.push({ title: title || '推荐', tags: [], cards: data, fixedKey: key });
    });
    return out;
  }

  async function ensureRecCats(force) {
    const plugin = state.plugins.kuwo;
    if (!plugin) throw new Error('酷我音乐插件还没有准备好，请稍后重试');
    if (!force && state.recCats && state.recCats.length) return state.recCats;
    if (!force && state.recCatsPromise) return state.recCatsPromise;
    const p = Promise.resolve()
      .then(async function () {
        let cats = [];
        let pinned = [];
        if (typeof plugin.getRecommendSheetTags === 'function') {
          const r = await plugin.getRecommendSheetTags();
          const groups = (r && Array.isArray(r.data)) ? r.data : [];
          pinned = ((r && Array.isArray(r.pinned)) ? r.pinned : []).filter(function (t) { return t && t.title; })
            .map(function (t) { return { id: String(t.id), title: String(t.title), digest: String(t.digest || "") }; });
          groups.forEach(function (g) {
            if (!g || !Array.isArray(g.data) || !g.data.length) return;
            cats.push({
              title: String(g.title || '分类'),
              tags: g.data.filter(function (t) { return t && t.title; }).map(function (t) { return { id: String(t.id), title: String(t.title), digest: String(t.digest || "") }; })
            });
          });
        }
        if (pinned.length) cats = [{ title: '热门标签', tags: pinned }].concat(cats);
        if (!cats.length) cats = await legacyRecCats(plugin);
        state.recCats = cats;
        state.recCatsPromise = null;
        return cats;
      })
      .catch(function (e) { state.recCatsPromise = null; throw e; });
    state.recCatsPromise = p;
    return p;
  }

  async function loadRecTag(tag) {
    const plugin = state.plugins.kuwo;
    if (!plugin || !tag || !tag.id) return [];
    if (state.recSheets[tag.id]) return state.recSheets[tag.id];
    if (state.recTagLoading[tag.id]) return state.recTagLoading[tag.id];
    if (typeof plugin.getRecommendSheetsByTag !== 'function') { state.recSheets[tag.id] = []; return []; }
    const p = Promise.resolve()
      .then(function () { return plugin.getRecommendSheetsByTag({ id: tag.id, title: tag.title, digest: tag.digest }, 1); })
      .then(function (r) {
        const arr = (r && Array.isArray(r.data)) ? r.data : [];
        const cards = arr.map(function (sh, i) { return recCardFromSheet(sh, tag.title || '', i); })
          .filter(Boolean).slice(0, 12);
        state.recSheets[tag.id] = cards;
        delete state.recTagLoading[tag.id];
        return cards;
      })
      .catch(function (e) {
        delete state.recTagLoading[tag.id];
        state.recSheets[tag.id] = [];
        throw e;
      });
    state.recTagLoading[tag.id] = p;
    return p;
  }

  async function toggleRecCat(catTitle) {
    if (!catTitle) return;
    state.recOpen = (state.recOpen === catTitle) ? '' : catTitle;
    renderRecAcc($('recBody'));
    focusRecHead(catTitle);
    if (!state.recOpen) return;
    const cat = (state.recCats || []).filter(function (c) { return c.title === catTitle; })[0];
    if (!cat || cat.fixedKey) return;
    const tags = cat.tags || [];
    if (!tags.length) return;
    const selId = state.recTagSel[catTitle] || tags[0].id;
    state.recTagSel[catTitle] = selId;
    if (state.recSheets[selId]) return;
    const tag = tags.filter(function (t) { return t.id === selId; })[0] || tags[0];
    try { await loadRecTag(tag); } catch (e) {}
    if (state.view !== 'rec' || state.recOpen !== catTitle) return;
    renderRecAcc($('recBody'));
    focusRecHead(catTitle);
  }

  async function selectRecTag(catTitle, tagId) {
    if (!catTitle || !tagId) return;
    state.recTagSel[catTitle] = tagId;
    state.recOpen = catTitle;
    renderRecAcc($('recBody'));
    if (!state.recSheets[tagId]) {
      const cat = (state.recCats || []).filter(function (c) { return c.title === catTitle; })[0];
      const tag = ((cat && cat.tags) || []).filter(function (t) { return t.id === tagId; })[0] || { id: tagId, title: '' };
      try { await loadRecTag(tag); } catch (e) {}
      if (state.view !== 'rec' || state.recOpen !== catTitle || state.recTagSel[catTitle] !== tagId) return;
      renderRecAcc($('recBody'));
    }
    focusRecTag(catTitle, tagId);
  }

  async function renderRecommend(force) {
    const box = $('recBody');
    if (!box) return;
    if (force) {
      state.recCats = null;
      state.recCatsPromise = null;
      state.recSheets = {};
      state.recTagLoading = {};
      state.recOpen = '';
      state.recTagSel = {};
      state.recGroups = null;
    }
    if (!state.recCats || !state.recCats.length) {
      box.innerHTML = '<div class="empty-box"><span class="spinner"></span>正在加载酷我推荐分类…</div>';
    } else {
      renderRecAcc(box);
    }
    try {
      await ensureRecCats(force);
    } catch (e) {
      if (state.view === 'rec') {
        box.innerHTML = '<div class="empty-box">推荐内容加载失败：' + esc(errMsg(e)) +
          '<br><br><button type="button" class="ghost-btn" id="recRetryBtn">点此重试</button></div>';
      }
      return;
    }
    if (state.view !== 'rec') return;
    renderRecAcc(box);
  }

    /* ---------- 电台页：按酷我官方 17 组分类折叠（2026-12-24） ---------- */
  var RADIO_CAT_DEF = [
    { title: '推荐', fixed: 'rec' },
    { title: '时段', tags: [['353', '清晨'], ['386', '工作'], ['354', '睡眠'], ['2202', '通勤']] },
    { title: '心情', tags: [['146', '伤感'], ['62', '解压'], ['58', '励志'], ['143', '开心'], ['137', '甜蜜'], ['160', '思念']] },
    { title: '经典', tags: [['1265', '经典'], ['155', '怀旧']] },
    { title: 'DJ', tags: [['1', 'DJ专区', '43'], ['168', 'DJ']] },
    { title: '电台', fixed: 'fm' },
    { title: '国风', tags: [['12', '国风专区', '43'], ['127', '古风']] },
    { title: '轻音', tags: [['173', '轻音乐'], ['241', '轻音助眠', '43'], ['577', '纯音乐']] },
    { title: '儿童', tags: [['3', '儿童专区', '43'], ['171', '儿童']] },
    { title: '店铺', tags: [['263', '店铺专用']] },
    { title: '场景', tags: [['376', '开车'], ['366', '运动'], ['361', 'KTV'], ['382', '校园'], ['375', '旅行'], ['334', '广场舞'], ['1876', '学习']] },
    { title: '人群', tags: [['637', '70后'], ['638', '80后'], ['639', '90后'], ['640', '00后'], ['382', '校园'], ['386', '工作']] },
    { title: '主题', tags: [['2189', '短视频'], ['2200', '情歌'], ['2199', 'BGM'], ['2212', '演唱会'], ['1877', '游戏'], ['180', '影视'], ['1848', '翻唱']] },
    { title: '曲风', tags: [['393', '流行'], ['391', '电子'], ['389', '摇滚'], ['392', '民谣'], ['387', '嘻哈'], ['397', '爵士'], ['390', '古典']] },
    { title: '车载', tags: [['376', '开车'], ['2202', '通勤'], ['2214', 'Citywalk']] },
    { title: '语种', tags: [['37', '华语'], ['35', '欧美'], ['1093', '韩语'], ['13', '粤语'], ['1091', '日语']] },
    { title: '乐器', tags: [['578', '器乐'], ['577', '纯音乐'], ['390', '古典'], ['220', '佛乐']] }
  ];

  function radioCatList() {
    if (!state.radioCatList) {
      state.radioCatList = RADIO_CAT_DEF.map(function (c) {
        return {
          title: c.title,
          fixed: c.fixed || '',
          tags: (c.tags || []).map(function (t) {
            return { id: String(t[0]), title: String(t[1]), digest: String(t[2] || '10000') };
          })
        };
      });
    }
    return state.radioCatList;
  }

  function radioCatByTitle(title) {
    var arr = radioCatList();
    for (var i = 0; i < arr.length; i++) { if (arr[i].title === title) return arr[i]; }
    return null;
  }

  function radioSelTag(cat) {
    var tags = (cat && cat.tags) || [];
    if (!tags.length) return null;
    var sel = (state.radioTagSel || {})[cat.title];
    for (var i = 0; i < tags.length; i++) { if (tags[i].id === sel) return tags[i]; }
    return tags[0];
  }

  function radioKeyOf(cat, tag) {
    if (cat && cat.fixed) return 'F:' + cat.fixed;
    return 'T:' + (tag ? tag.id : '');
  }

  function radioAccItemHtml(cat) {
    var open = state.radioOpen === cat.title;
    var tags = cat.tags || [];
    var sel = radioSelTag(cat);
    var key = radioKeyOf(cat, sel);
    var cards = state.radioSheets ? state.radioSheets[key] : null;
    var countTxt;
    if (cat.fixed) {
      countTxt = (cards && cards.length) ? (cards.length + ' 个频道') : '官方频道';
    } else {
      countTxt = tags.length + ' 个分类';
    }
    var body = '';
    if (open) {
      var chips = tags.length
        ? '<div class="rec-tag-row">' + tags.map(function (t) {
            return '<button type="button" class="rec-tag' + (sel && t.id === sel.id ? ' active' : '') + '" data-cat="' + esc(cat.title) + '" data-tag="' + esc(t.id) + '">' + esc(t.title) + '</button>';
          }).join('') + '</div>'
        : '';
      var grid;
      if (cards === null || cards === undefined) {
        grid = '<div class="rec-loading"><span class="spinner"></span>正在加载“' + esc(cat.title) + '”频道…</div>';
      } else if (!cards.length) {
        grid = '<div class="rec-loading">这个分类暂时没有取到频道，换个标签试试</div>';
      } else {
        grid = '<div class="category-grid rec-sheet-grid">' + cards.map(function (c, ci) { return recCardHtml(c, key, ci); }).join('') + '</div>';
      }
      body = '<div class="rec-acc-body">' + chips + grid + '</div>';
    }
    return '<div class="rec-acc-item' + (open ? ' open' : '') + '" data-cat="' + esc(cat.title) + '">' +
      '<button type="button" class="rec-acc-head" data-cat="' + esc(cat.title) + '">' +
        '<span class="rec-acc-caret">' + (open ? '▾' : '▸') + '</span>' +
        '<span class="rec-acc-title">' + esc(cat.title) + '</span>' +
        '<span class="rec-acc-count">' + esc(countTxt) + '</span>' +
      '</button>' + body + '</div>';
  }

  function renderRadioAcc() {
    var box = $('radioBody');
    if (!box) return;
    box.innerHTML = '<div class="rec-acc">' + radioCatList().map(radioAccItemHtml).join('') + '</div>';
  }

  function focusRadioHead(catTitle) {
    if (!window.__ZT_TV_MODE__) return;
    try {
      if (typeof window.__ztTvFocusSelector === 'function') {
        window.__ztTvFocusSelector('#radioBody .rec-acc-head[data-cat="' + String(catTitle || '').replace(/["\\]/g, '\\$&') + '"]');
      }
    } catch (e) {}
  }

  async function ensureRadioFixed(force) {
    if (!state.radioSheets) state.radioSheets = {};
    if (!force && state.radioSheets['F:rec'] && state.radioSheets['F:fm']) return;
    var plugin = state.plugins.kuwo;
    if (!plugin) return;
    var groups = await plugin.getTopLists();
    var rec = [];
    var fm = [];
    (Array.isArray(groups) ? groups : []).forEach(function (g) {
      var t = String((g && g.title) || '');
      var d = (g && Array.isArray(g.data)) ? g.data : [];
      if (!d.length) return;
      if (t.indexOf('推荐') >= 0) rec = d.slice(0, 18);
      else if (t.indexOf('电台') >= 0) fm = d.slice(0, 18);
    });
    state.radioSheets['F:rec'] = rec;
    state.radioSheets['F:fm'] = fm;
  }

  async function loadRadioTag(cat, tag) {
    var plugin = state.plugins.kuwo;
    if (!plugin || !tag || !tag.id) return [];
    var key = radioKeyOf(cat, tag);
    if (state.radioSheets[key]) return state.radioSheets[key];
    if (state.radioLoading[key]) return state.radioLoading[key];
    var p = Promise.resolve()
      .then(function () { return plugin.getRecommendSheetsByTag({ id: tag.id, title: tag.title, digest: tag.digest }, 1); })
      .then(function (r) {
        var arr = (r && Array.isArray(r.data)) ? r.data : [];
        var cards = arr.map(function (sh, i) { return recCardFromSheet(sh, tag.title || '', i); })
          .filter(Boolean).slice(0, 18);
        state.radioSheets[key] = cards;
        delete state.radioLoading[key];
        return cards;
      })
      .catch(function (e) {
        delete state.radioLoading[key];
        state.radioSheets[key] = [];
        throw e;
      });
    state.radioLoading[key] = p;
    return p;
  }

  async function renderRadio(force) {
    var box = $('radioBody');
    if (!box) return;
    if (force || !state.radioSheets) {
      state.radioSheets = {};
      state.radioLoading = {};
      state.radioTagSel = {};
      state.radioOpen = '';
    }
    renderRadioAcc();
    try {
      await ensureRadioFixed(force);
    } catch (e) {}
    if (state.view !== 'radio') return;
    renderRadioAcc();
  }

  async function toggleRadioCat(catTitle) {
    if (!catTitle) return;
    state.radioOpen = (state.radioOpen === catTitle) ? '' : catTitle;
    renderRadioAcc();
    focusRadioHead(catTitle);
    if (!state.radioOpen) return;
    var cat = radioCatByTitle(catTitle);
    if (!cat || cat.fixed) return;
    var tag = radioSelTag(cat);
    if (!tag) return;
    if (!state.radioTagSel) state.radioTagSel = {};
    state.radioTagSel[catTitle] = tag.id;
    if (state.radioSheets[radioKeyOf(cat, tag)]) return;
    try { await loadRadioTag(cat, tag); } catch (e) {}
    if (state.view !== 'radio' || state.radioOpen !== catTitle) return;
    renderRadioAcc();
    focusRadioHead(catTitle);
  }

  async function selectRadioTag(catTitle, tagId) {
    var cat = radioCatByTitle(catTitle);
    if (!cat || !tagId) return;
    var tag = null;
    (cat.tags || []).forEach(function (t) { if (t.id === String(tagId)) tag = t; });
    if (!tag) return;
    if (!state.radioTagSel) state.radioTagSel = {};
    state.radioTagSel[catTitle] = tag.id;
    state.radioOpen = catTitle;
    renderRadioAcc();
    if (!state.radioSheets[radioKeyOf(cat, tag)]) {
      try { await loadRadioTag(cat, tag); } catch (e) {}
      if (state.view !== 'radio' || state.radioOpen !== catTitle) return;
      renderRadioAcc();
    }
    focusRadioHead(catTitle);
  }

function openRecCard(list, card, from) {
    if (!card) return;
    openDetail('kuwo', card, { from: from });
  }
  function renderStartPlatforms() {
    const box = $('startPlatforms');
    if (!box) return;
    box.innerHTML = PLATFORMS.map((p) =>
      '<button type="button" data-start-platform="' + p.id + '"><span style="color:' + p.color + '">●</span> ' + esc(p.short) + '</button>'
    ).join('');
  }

  function renderPlatforms() {
    $('platformRow').innerHTML = PLATFORMS.map((p) =>
      '<button type="button" class="plat-chip ' + p.id + (p.id === state.platform ? ' active' : '') + '" data-platform="' + p.id + '">' +
      '<span class="dot"></span>' + esc(p.label) + '</button>'
    ).join('');
  }
  function switchPlatform(id, silent) {
    if (!PLATFORM_MAP[id]) return;
    state.platform = id;
    renderPlatforms();
    if (!silent && state.view === 'search' && state.search && state.search.keyword) {
      runSearch(state.search.keyword, false);
      return;
    }
    if (!silent && state.view !== 'home') setView('home');
    ensureCards(id).catch(() => {});
    if (state.view === 'home') renderCategories();
  }

  /* ---------- categories ---------- */
  function extractCatKey(id) {
    const parts = String(id || '').split('::');
    return parts.length >= 3 ? parts[parts.length - 1] : '';
  }
  async function ensureCards(platform, force) {
    if (!force && state.cards[platform]) {
      if (platform === state.platform && state.view === 'home') renderCategories();
      return state.cards[platform];
    }
    if (!force && state.cardPromises[platform]) return state.cardPromises[platform];
    const plugin = state.plugins[platform];
    const label = (PLATFORM_MAP[platform] || {}).label || platform;
    if (!plugin) {
      if (platform === state.platform && state.view === 'home') {
        $('categoryGrid').innerHTML = '<div class="empty-box">' + esc(label) + '插件还没有准备好，请点右上角更新重试</div>';
      }
      return null;
    }
    const token = (state.cardTokens[platform] || 0) + 1;
    state.cardTokens[platform] = token;
    if (platform === state.platform && state.view === 'home') {
      $('categoryGrid').innerHTML = '<div class="empty-box"><span class="spinner"></span>正在加载' + esc(label) + '分类…</div>';
    }
    const promise = (async () => {
      const tl = await plugin.getTopLists();
      let groups = Array.isArray(tl) ? tl : (tl && Array.isArray(tl.data) ? tl.data : []);
      let group = groups.find((g) => g && /音乐分类/.test(g.title || '')) ||
        groups.find((g) => g && Array.isArray(g.data) && g.data.some((c) => String(c && c.id || '').indexOf('zkcat::') === 0));
      const src = (group && Array.isArray(group.data)) ? group.data : [];
      const arr = [];
      CAT_KEYS.forEach((key) => {
        const c = src.find((x) => x && String(x.id || '').endsWith('::' + key));
        if (c) arr.push(Object.assign({}, c, { catKey: key }));
      });
      if (!arr.length) {
        src.forEach((c) => { if (c) arr.push(Object.assign({}, c, { catKey: extractCatKey(c.id) })); });
      }
      if (state.cardTokens[platform] !== token) return null;
      state.cards[platform] = arr;
      if (platform === state.platform && state.view === 'home') renderCategories();
      return arr;
    })().catch((e) => {
      if (state.cardTokens[platform] === token && platform === state.platform && state.view === 'home') {
        $('categoryGrid').innerHTML = '<div class="empty-box">' + esc(label) + '分类加载失败：' + esc(errMsg(e)) +
          '<br><br><button type="button" class="ghost-btn" id="inlineRetryBtn">点击重试</button></div>';
      }
      throw e;
    }).finally(() => {
      if (state.cardPromises[platform] === promise) state.cardPromises[platform] = null;
    });
    state.cardPromises[platform] = promise;
    return promise;
  }
  function renderCategories() {
    const grid = $('categoryGrid');
    const platform = state.platform;
    const cards = state.cards[platform];
    const label = (PLATFORM_MAP[platform] || {}).label || platform;
    if (!cards) {
      if (!state.cardPromises[platform]) {
        grid.innerHTML = '<div class="empty-box">' + esc(label) + '分类还没有加载<br><br><button type="button" class="ghost-btn" id="inlineRetryBtn">点击加载</button></div>';
      }
      return;
    }
    if (!cards.length) {
      grid.innerHTML = '<div class="empty-box">' + esc(label) + '暂时没有可用分类，请点“更新”重试</div>';
      return;
    }
    grid.innerHTML = cards.map((c) => {
      const art = safeArt(c.artwork);
      return '<button type="button" class="cat-card" data-key="' + esc(c.catKey || extractCatKey(c.id)) + '">' +
        (art ? '<img loading="lazy" src="' + esc(art) + '" alt="">' : '<div class="song-cover" style="width:100%;height:112px;border-radius:0;font-size:26px">♪</div>') +
        '<div class="cat-play">▶</div>' +
        '<div class="cat-body">' +
          '<div class="cat-title">' + esc(c.title || '音乐分类') + '</div>' +
          '<div class="cat-sub">' + esc(c.description || '每页 100 首 · 点击查看') + '</div>' +
        '</div>' +
      '</button>';
    }).join('');
  }

  /* ---------- detail ---------- */
  async function openDetail(platform, card, opts) {
    opts = opts || {};
    const plugin = state.plugins[platform];
    if (!plugin) { toast('该平台插件尚未准备好'); return; }
    const reqId = ++state.detailSeq;
    state.detail = {
      platform: platform,
      card: card,
      page: 0,
      songs: [],
      isEnd: false,
      loading: false,
      error: null,
      reqId: reqId,
      autoPlay: !!opts.autoPlay,
      autoPlayed: false,
      from: opts.from || 'home',
      desc: card.description || ''
    };
    try { window.__ztHomeScroll = (document.getElementById('main') || {}).scrollTop || 0; } catch (e) {}
    setView('detail');
    const backBtn = $('detailBackBtn');
    if (backBtn) backBtn.textContent = (opts.from === 'rec') ? '‹ 返回推荐'
      : (opts.from === 'radio' ? '‹ 返回电台'
      : (opts.from === 'toplist' ? '‹ 返回排行榜'
      : (opts.from === 'hotlist' ? '‹ 返回热门歌单' : '‹ 返回分类')));
    renderDetail();
    await loadDetailPage(true);
  }
  async function loadDetailPage(reset) {
    const d = state.detail;
    if (!d || d.loading) return;
    if (!reset && d.isEnd) return;
    if (reset) { d.page = 0; d.songs = []; d.isEnd = false; d.error = null; d.autoPlayed = false; }
    d.loading = true;
    renderDetail();
    const targetPage = d.page + 1;
    try {
      const _srcPlugin = state.plugins[d.platform];
      const r = await ((d.card && d.card._sheet && typeof _srcPlugin.getMusicSheetInfo === 'function')
        ? _srcPlugin.getMusicSheetInfo(d.card._sheet, targetPage)
        : _srcPlugin.getTopListDetail(d.card, targetPage));
      if (state.detail !== d) return;
      const rawList = (r && (r.musicList || r.data)) || [];
      const list = normalizeSongs(rawList, d.platform);
      const before = d.songs.length;
      if (targetPage === 1) d.songs = [];
      mergeSongs(d.songs, list);
      d.page = targetPage;
      d.isEnd = !!(r && r.isEnd) || list.length === 0;
      if (r && r.topListItem && r.topListItem.description) d.desc = r.topListItem.description;
      // keep queue in sync when more pages load for the same list
      const key = d.platform + '::' + d.card.id;
      if (!reset && state.queueContext && state.queueContext.type === 'detail' && state.queueContext.key === key) {
        const existing = new Set(state.queue.map((s) => s.id));
        const added = d.songs.filter((s) => !existing.has(s.id));
        if (added.length) {
          state.queue = state.queue.concat(added);
          renderQueueCount();
        }
      }
      if (d.autoPlay && !d.autoPlayed && d.songs.length) {
        d.autoPlayed = true;
        playQueueFromList(d.songs, 0, 'detail', key, d.card.title || '分类歌曲');
      }
    } catch (e) {
      if (state.detail === d) {
        d.error = errMsg(e);
        if (targetPage === 1) d.isEnd = false;
      }
    }
    if (state.detail === d) {
      d.loading = false;
      renderDetail();
    }
  }
  function songListHtml(songs) {
    if (!songs.length) return '';
    const cur = state.currentSongId;
    return songs.map((s, i) => {
      const art = safeArt(s.artwork);
      const pm = PLATFORM_MAP[s.platform] || { short: s.platform, id: s.platform };
      const sub = (s.artist || '未知歌手') + (s.album && s.album !== s.title ? ' · ' + s.album : '');
      const fav = isFav(s);
      return '<div class="song-item' + (cur === s.id ? ' playing' : '') + '" data-idx="' + i + '" data-sid="' + esc(s.id) + '">' +
        '<div class="song-index">' + (i + 1) + '</div>' +
        (art ? '<img class="song-cover" loading="lazy" src="' + esc(art) + '" alt="">' : '<div class="song-cover">♪</div>') +
        '<div class="song-main">' +
          '<div class="song-title">' + esc(s.title) + '</div>' +
          '<div class="song-sub">' + esc(sub) + '</div>' +
        '</div>' +
        '<button type="button" class="fav-toggle' + (fav ? ' active' : '') + '" data-platform="' + esc(s.platform) + '" data-sid="' + esc(s.id) + '" title="收藏/取消收藏" aria-label="收藏">' + (fav ? '♥' : '♡') + '</button>' +
        '<button type="button" class="play-dot' + ((cur === s.id && audio.src && !audio.paused) ? ' is-playing-bars' : '') + '" data-icstate="' + ((cur === s.id && audio.src && !audio.paused) ? '1' : '0') + '" title="播放这首歌" aria-label="播放">' + ((cur === s.id && audio.src && !audio.paused) ? zkBarsHtml() : '▶') + '</button>' +
        '<span class="source-badge ' + esc(pm.id || s.platform) + '">' + esc(pm.short || '音乐') + '</span>' +
      '</div>';
    }).join('');
  }
  function renderDetail() {
    const d = state.detail;
    if (!d) return;
    const pm = PLATFORM_MAP[d.platform] || { label: d.platform };
    $('detailTitle').textContent = d.card.title || (pm.label + '分类歌曲');
    const countText = d.songs.length ? ('已加载 ' + d.songs.length + ' 首' + (d.page ? ' · 第 ' + d.page + ' 页' : '')) : '每页 100 首，向下滚动自动加载下一页';
    $('detailDesc').textContent = (d.desc ? d.desc + '　' : '') + countText;
    $('playAllBtn').disabled = !d.songs.length;
    $('detailRefreshBtn').disabled = d.loading;
    const listEl = $('detailList');
    listEl.innerHTML = songListHtml(d.songs);
    const more = $('detailMore');
    if (d.loading) {
      more.innerHTML = '<span class="spinner"></span>正在加载第 ' + (d.page + 1) + ' 页…';
    } else if (d.error) {
      more.innerHTML = '加载失败：' + esc(d.error) + '<br><br><button type="button" class="ghost-btn" id="detailRetryBtn">点击重试</button>';
    } else if (d.songs.length && d.isEnd) {
      more.innerHTML = '已全部加载完 · 共 ' + d.songs.length + ' 首';
    } else if (!d.songs.length) {
      more.innerHTML = '这个分类暂时没有歌曲，点“更新歌曲”再试试';
    } else {
      more.innerHTML = '<button type="button" id="detailMoreBtn">加载下一页（第 ' + (d.page + 1) + ' 页）</button>';
    }
  }

  /* ---------- search ---------- */
  async function runSearch(keyword, autoPlay) {
    keyword = String(keyword || '').trim();
    if (!keyword) { toast('请先输入歌曲名或歌手'); return; }
    const platform = state.platform;
    const plugin = state.plugins[platform];
    if (!plugin) { toast('该平台插件尚未准备好'); return; }
    const token = ++state.searchSeq;
    const s = { platform: platform, keyword: keyword, songs: [], loading: true, error: null, token: token };
    state.search = s;
    setView('search');
    renderSearch();
    try {
      const first = await plugin.search(keyword, 1, 'music');
      if (state.search !== s) return;
      const results = [first];
      const tasks = [];
      for (let p = 2; p <= 6; p++) {
        tasks.push(Promise.resolve().then(() => plugin.search(keyword, p, 'music')).catch(() => null));
      }
      const rest = await Promise.all(tasks);
      if (state.search !== s) return;
      rest.forEach((r) => { if (r) results.push(r); });
      const merged = [];
      results.forEach((r) => {
        const arr = (r && (r.musicList || r.data)) || [];
        mergeSongs(merged, normalizeSongs(arr, platform));
      });
      s.songs = merged;
      s.loading = false;
      renderSearch();
      // 搜索类结果只展示，不自动播放；必须由用户点击播放按钮 / “播放全部”
    } catch (e) {
      if (state.search !== s) return;
      s.loading = false;
      s.error = errMsg(e);
      renderSearch();
    }
  }
  function renderSearch() {
    const s = state.search;
    if (!s) return;
    const pm = PLATFORM_MAP[s.platform] || { label: s.platform };
    $('searchTitle').textContent = '搜索：' + s.keyword;
    $('searchDesc').textContent = pm.label + (s.loading ? ' · 正在搜索…' : (s.error ? ' · 加载失败' : ' · 共找到 ' + s.songs.length + ' 首'));
    $('searchPlayAllBtn').disabled = !s.songs.length;
    $('searchList').innerHTML = songListHtml(s.songs);
    const more = $('searchMore');
    if (s.loading) more.innerHTML = '<span class="spinner"></span>正在从' + esc(pm.label) + '搜索 5 页歌曲…';
    else if (s.error) more.innerHTML = '搜索失败：' + esc(s.error);
    else if (!s.songs.length) more.innerHTML = '没有找到相关歌曲，换个关键词试试';
    else more.innerHTML = '已显示 ' + s.songs.length + ' 首搜索结果 · 点击 ▶ 或“播放全部”才会播放';
  }

  /* ---------- queue & playback ---------- */
  function renderQueueCount() {
    $('queueCount').textContent = state.queue.length;
    const sheet = $('queueSheet');
    if (sheet && !sheet.classList.contains('hidden')) renderQueueSheet();
  }
  function playQueueFromList(list, idx, type, key, label) {
    if (!list || !list.length) return;
    state.queue = list.slice();
    state.queueContext = { type: type, key: key, label: label || '' };
    state.queuePos = idx;
    renderQueueCount();
    playIndex(idx);
  }

  /* ---------- 正在播放的歌曲列表 ---------- */
  function renderQueueSheet() {
    const list = state.queue || [];
    const desc = $('queueSheetDesc');
    if (desc) {
      desc.textContent = list.length
        ? ('共 ' + list.length + ' 首 · 当前播放第 ' + (state.queuePos + 1) + ' 首 · 点歌曲即可切换')
        : '还没有正在播放的歌曲';
    }
    const box = $('queueList');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="queue-empty">还没有正在播放的歌曲<br>先去分类里点一首歌，或点“播放全部”吧</div>';
      return;
    }
    box.innerHTML = list.map(function (s, i) {
      const art = safeArt(s.artwork);
      const pm = PLATFORM_MAP[s.platform] || { short: s.platform || '音乐' };
      const cur = i === state.queuePos;
      const durSec = Number(s.duration || 0) > 10000 ? Number(s.duration || 0) / 1000 : Number(s.duration || 0);
      const dur = durSec > 0 ? fmt(durSec) : '';
      return '<button type="button" class="queue-item' + (cur ? ' playing' : '') + '" data-qidx="' + i + '">' +
        '<span class="queue-num">' + (cur ? '▶' : (i + 1)) + '</span>' +
        (art ? '<img class="queue-cover" loading="lazy" src="' + esc(art) + '" alt="">' : '<span class="queue-cover">♫</span>') +
        '<span class="queue-main">' +
          '<span class="queue-title">' + esc(s.title || '未知歌曲') + '</span>' +
          '<span class="queue-sub">' + esc((s.artist || '未知歌手') + ' · ' + (pm.short || s.platform || '音乐')) + '</span>' +
        '</span>' +
        '<span class="queue-state">' + (cur ? '正在播放' : esc(dur || ('第 ' + (i + 1) + ' 首'))) + '</span>' +
      '</button>';
    }).join('');
    if (state.queuePos >= 0) {
      setTimeout(function () {
        try {
          const el = box.querySelector('.queue-item.playing');
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
        } catch (e) {}
      }, 60);
    }
  }
  function openQueueSheet() {
    renderQueueSheet();
    const sheet = $('queueSheet');
    if (sheet) sheet.classList.remove('hidden');
  }
  function closeQueueSheet() {
    const sheet = $('queueSheet');
    if (sheet) sheet.classList.add('hidden');
  }

  /* ---------- 歌词页 ---------- */
  function lyricKey(song) {
    return String(song && song.platform || '') + '|' + String(song && song.id != null ? song.id : '') + '|' + String(song && song.title || '');
  }
  function decodeLrcEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&apos;|&#39;/g, "'").replace(/&quot;|&#34;/g, '"')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  function normMatchText(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, ' ')
      .replace(/[\s\-_·.,，。!！?？'"“”‘’、:：;；&]/g, '');
  }
  function splitArtists(s) {
    return String(s || '').toLowerCase()
      .split(/[\/,，、&]|\bfeat\.?|\bft\.?|\bx\b/).map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  }
  function scoreLyricCandidate(song, cand) {
    const st = normMatchText(song && song.title), ct = normMatchText(cand && cand.title);
    if (!st || !ct) return -1e9;
    let score = 0;
    if (st === ct) score += 120;
    else if (ct.indexOf(st) >= 0 || st.indexOf(ct) >= 0) score += 55;
    else {
      const set = {};
      for (let i = 0; i < ct.length; i++) set[ct[i]] = 1;
      let hit = 0;
      for (let i = 0; i < st.length; i++) if (set[st[i]]) hit++;
      const ratio = hit / Math.max(1, st.length);
      if (ratio >= 0.6) score += Math.round(ratio * 40); else return -1e9;
    }
    const sa = splitArtists(song && song.artist), ca = splitArtists(cand && cand.artist);
    let artistHit = false;
    for (let i = 0; i < sa.length && !artistHit; i++) {
      for (let j = 0; j < ca.length; j++) {
        const a = sa[i], b = ca[j];
        if (a && b && (a === b || a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) { artistHit = true; break; }
      }
    }
    if (artistHit) score += 65;
    const sdRaw = Number(song && song.duration || 0), cdRaw = Number(cand && cand.duration || 0);
    const sd = sdRaw > 10000 ? sdRaw / 1000 : sdRaw;
    const cd = cdRaw > 10000 ? cdRaw / 1000 : cdRaw;
    if (sd > 0 && cd > 0) {
      const diff = Math.abs(sd - cd);
      if (diff <= 5) score += 30;
      else if (diff <= 12) score += 10;
      else if (diff > 60) score -= 25;
    }
    if (/伴奏|纯音乐|instrumental|karaoke|消音|铃声|dj版|remix|翻唱|cover/i.test(String(cand && cand.title || ''))) score -= 45;
    return score;
  }
  function getKuwoRid(song) {
    if (!song) return '';
    const src = song._src && song._src.kuwo && song._src.kuwo.rid;
    if (src) return String(src).replace(/^MUSIC_/i, '');
    const id = String(song.id != null ? song.id : '');
    if (song.platform === 'kuwo' || /^kuwo[_:]/i.test(id)) return id.replace(/^kuwo[_:]/i, '').replace(/^MUSIC_/i, '');
    return '';
  }
  function isCreditLyricLine(text, songTitle) {
    const t = String(text || '').trim();
    if (!t) return true;
    const title = String(songTitle || '').trim();
    const stripBracket = function (s) { return String(s || '').replace(/[（(【\[].*?[)）】\]]/g, ' ').replace(/\s+/g, ' ').trim(); };
    const tPlain = stripBracket(t);
    if (title) {
      const titles = [title, stripBracket(title)].filter(Boolean);
      for (let i = 0; i < titles.length; i++) {
        const safe = titles[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        try {
          const re = new RegExp('^' + safe + '\\s*[-–—]\\s*');
          if (re.test(t) || re.test(tPlain)) return true;
        } catch (e) {}
      }
    }
    return /^(作词|填词|词|作曲|曲|编曲|制作人|音乐制作人|监制|制作|出品|发行|OP|SP|吉他|贝斯|鼓手|鼓|键盘|弦乐|和声|合声|合声编写|和声编写|录音工程师|录音工程|录音助理|录音|混音工程|混音|母带工程|母带|人声编辑|配唱|原唱|演唱)\s*[:：]/i.test(t);
  }
  async function lyricHttpGet(url) {
    if (state.usingNativeHttp) return await cloudRequest('GET', url);
    const r = await fetch(url, { method: 'GET' });
    if (!r.ok) throw new Error('歌词接口 HTTP ' + r.status);
    return await r.text();
  }
  async function fetchKuwoLyricsByRid(rid, songTitle) {
    if (!rid) return [];
    let netErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const url = 'https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=' + encodeURIComponent(rid) +
        '&httpsStatus=1&_=' + Date.now() + '_' + attempt;
      try {
        const text = await lyricHttpGet(url);
        let data = null;
        try { data = JSON.parse(text); } catch (e) { throw new Error('歌词数据格式异常'); }
        const list = data && data.data && data.data.lrclist;
        if (Array.isArray(list) && list.length) {
          const out = [];
          list.forEach(function (x) {
            const t = parseFloat(x && x.time);
            const textLine = decodeLrcEntities(String(x && x.lineLyric || '').trim());
            if (isFinite(t) && t >= 0 && textLine && !isCreditLyricLine(textLine, songTitle)) out.push({ time: t, text: textLine });
          });
          out.sort(function (a, b) { return a.time - b.time; });
          if (out.length) return out;
        }
        // 酷我接口偶发返回 301 / 空数据，稍等后重试
        await new Promise(function (resolve) { setTimeout(resolve, 150); });
      } catch (e) {
        netErr = e;
        if (attempt >= 1) throw e;
        await new Promise(function (resolve) { setTimeout(resolve, 180); });
      }
    }
    if (netErr) throw netErr;
    return [];
  }
  async function findKuwoLyrics(song) {
    const title = String(song && song.title || '');
    const tried = {};
    let lastErr = null;
    let rid = getKuwoRid(song);
    if (rid) {
      tried[rid] = 1;
      try {
        const direct = await fetchKuwoLyricsByRid(rid, title);
        if (direct.length) return direct;
      } catch (e) { lastErr = e; }
    }
    const plugin = state.plugins.kuwo;
    if (!plugin || typeof plugin.search !== 'function') {
      if (lastErr) throw lastErr;
      return [];
    }
    const kw = (String(song && song.title || '') + ' ' + String(song && song.artist || '')).trim();
    if (!kw) return [];
    const r = await plugin.search(kw, 1, 'music');
    const raw = (r && (r.musicList || r.data)) || [];
    const cands = normalizeSongs(raw, 'kuwo').slice(0, 30);
    const scored = cands.map(function (c) {
      return { cand: c, score: scoreLyricCandidate(song, c) };
    }).filter(function (x) { return x.score >= 80; }).sort(function (a, b) { return b.score - a.score; });
    let attempts = 0;
    for (let i = 0; i < scored.length && attempts < 4; i++) {
      const candRid = getKuwoRid(scored[i].cand);
      if (!candRid || tried[candRid]) continue;
      tried[candRid] = 1;
      attempts++;
      try {
        const lines = await fetchKuwoLyricsByRid(candRid, title);
        if (lines.length) return lines;
      } catch (e) { lastErr = e; }
    }
    if (lastErr) throw lastErr;
    return [];
  }
  function parseLrcText(text, songTitle) {
    const out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      const tags = line.match(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g);
      if (!tags) return;
      const content = decodeLrcEntities(line.replace(/\[[^\]]*\]/g, '').trim());
      if (!content || isCreditLyricLine(content, songTitle)) return;
      tags.forEach(function (tag) {
        const m = tag.match(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/);
        if (!m) return;
        const sec = parseInt(m[1], 10) * 60 + parseFloat(String(m[2]).replace(':', '.'));
        if (isFinite(sec) && sec >= 0) out.push({ time: sec, text: content });
      });
    });
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }
  async function fetchNeteaseLyrics(song) {
    const kw = (String(song && song.title || '') + ' ' + String(song && song.artist || '')).trim();
    if (!kw) return [];
    const su = 'https://music.163.com/api/search/get/web?s=' + encodeURIComponent(kw) + '&type=1&limit=20&offset=0&total=true';
    const stext = await lyricHttpGet(su);
    let sj = null;
    try { sj = JSON.parse(stext); } catch (e) { throw new Error('歌词搜索数据格式异常'); }
    const arr = (sj && sj.result && sj.result.songs) || [];
    const cands = arr.map(function (x) {
      return {
        id: String(x.id),
        title: String(x.name || ''),
        artist: (x.artists || []).map(function (a) { return a.name; }).join('/'),
        duration: Number(x.duration || 0)
      };
    });
    let best = null, bestScore = -1e9;
    cands.forEach(function (c) {
      const sc = scoreLyricCandidate(song, c);
      if (sc > bestScore) { bestScore = sc; best = c; }
    });
    if (!best || bestScore < 100) return [];
    const lu = 'https://music.163.com/api/song/lyric?id=' + encodeURIComponent(best.id) + '&lv=1&kv=1&tv=-1';
    const ltext = await lyricHttpGet(lu);
    let lj = null;
    try { lj = JSON.parse(ltext); } catch (e) { throw new Error('歌词数据格式异常'); }
    const lrc = lj && lj.lrc && lj.lrc.lyric;
    if (!lrc) return [];
    return parseLrcText(lrc, String(song && song.title || ''));
  }
  async function getLyricsForSong(song) {
    const key = lyricKey(song);
    if (state.lyricCache[key]) return state.lyricCache[key];
    let lines = [], hadOk = false, lastErr = null;
    try {
      lines = await findKuwoLyrics(song);
      hadOk = true;
    } catch (e) {
      lastErr = e;
      console.warn('酷我歌词获取失败', e && e.message || e);
    }
    if (!lines.length) {
      try {
        const l2 = await fetchNeteaseLyrics(song);
        hadOk = true;
        if (l2.length) lines = l2;
      } catch (e) {
        lastErr = e;
        console.warn('网易歌词获取失败', e && e.message || e);
      }
    }
    if (!lines.length && !hadOk && lastErr) throw lastErr;
    if (lines.length) {
      if (Object.keys(state.lyricCache).length > 80) state.lyricCache = {};
      state.lyricCache[key] = lines;
    }
    return lines;
  }
  function renderLyrics() {
    const L = state.lyric, song = L.song;
    const titleEl = $('lyricsTitle'), artistEl = $('lyricsArtist');
    if (titleEl) titleEl.textContent = song ? (song.title || '—') : '—';
    if (artistEl) {
      artistEl.textContent = song
        ? ((song.artist || '未知歌手') + (song.album && song.album !== song.title ? ' · ' + song.album : ''))
        : '';
    }
    const body = $('lyricsBody');
    if (!body) return;
    if (L.loading) {
      body.innerHTML = '<div class="lyrics-msg"><span class="spinner"></span>正在加载歌词…</div>';
      return;
    }
    if (L.error) {
      body.innerHTML = '<div class="lyrics-msg">歌词加载失败：' + esc(L.error) +
        '<div class="lyrics-msg-sub">请检查网络后重试</div>' +
        '<br><button type="button" class="lyrics-retry" id="lyricsRetryBtn">重新加载歌词</button></div>';
      return;
    }
    if (!L.lines.length) {
      body.innerHTML = '<div class="lyrics-msg">暂无歌词<div class="lyrics-msg-sub">《' + esc(song ? song.title : '') + '》暂时没有可显示的歌词</div></div>';
      return;
    }
    body.innerHTML = L.lines.map(function (x, i) {
      return '<div class="lyrics-line" data-li="' + i + '">' + esc(x.text) + '</div>';
    }).join('');
    if (L.active >= 0) {
      const nodes = body.querySelectorAll('.lyrics-line');
      nodes.forEach(function (el, i) {
        el.classList.toggle('active', i === L.active);
        el.classList.toggle('past', L.active >= 0 && i < L.active);
      });
    }
  }
  function syncLyricTime(t, force) {
    const L = state.lyric;
    if (!L.lines || !L.lines.length) return;
    t = Number(t) || 0;
    let lo = 0, hi = L.lines.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (L.lines[mid].time <= t + 0.12) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0) idx = 0;
    if (idx === L.active && !force) return;
    L.active = idx;
    const body = $('lyricsBody');
    if (!body) return;
    const nodes = body.querySelectorAll('.lyrics-line');
    nodes.forEach(function (el, i) {
      el.classList.toggle('active', i === idx);
      el.classList.toggle('past', idx >= 0 && i < idx);
    });
    const target = nodes[idx];
    const box = $('lyricsScroll');
    const view = $('lyricsView');
    if (target && box && view && !view.classList.contains('hidden')) {
      const top = target.offsetTop - box.clientHeight / 2 + target.offsetHeight / 2;
      try { box.scrollTo({ top: Math.max(0, top), behavior: force ? 'auto' : 'smooth' }); }
      catch (e) { box.scrollTop = Math.max(0, top); }
    }
  }
  function loadLyrics(song) {
    if (!song) return;
    const L = state.lyric;
    const key = lyricKey(song);
    const token = ++L.token;
    L.key = key; L.song = song; L.active = -1; L.error = null; L.lines = [];
    const cached = state.lyricCache[key];
    if (cached) {
      L.lines = cached; L.loading = false;
      renderLyrics();
      syncLyricTime(audio.currentTime || 0, true);
      return;
    }
    L.loading = true;
    renderLyrics();
    const sc = $('lyricsScroll');
    if (sc) sc.scrollTop = 0;
    getLyricsForSong(song).then(function (lines) {
      if (token !== L.token) return;
      L.lines = lines || []; L.loading = false; L.error = null;
      renderLyrics();
      syncLyricTime(audio.currentTime || 0, true);
    }).catch(function (e) {
      if (token !== L.token) return;
      L.loading = false; L.lines = []; L.error = errMsg(e);
      renderLyrics();
    });
  }
  function openLyrics() {
    const song = state.queue[state.queuePos];
    if (!song || !song.title) { toast('请先播放一首歌，再点击歌曲名称或「词」按钮查看歌词'); return; }
    closeQueueSheet();
    const view = $('lyricsView');
    if (!view) return;
    view.classList.remove('hidden');
    view.setAttribute('aria-hidden', 'false');
    const L = state.lyric;
    if (L.key === lyricKey(song) && (L.loading || L.lines.length || L.error)) {
      renderLyrics();
      syncLyricTime(audio.currentTime || 0, true);
    } else {
      loadLyrics(song);
    }
  }
  function closeLyrics() {
    const view = $('lyricsView');
    if (!view) return;
    view.classList.add('hidden');
    view.setAttribute('aria-hidden', 'true');
  }
  function updateNowPlaying(song) {
    if (!song) {
      $('npTitle').textContent = '还没有播放歌曲';
      $('npArtist').textContent = '点开分类，点一首歌开始听';
      $('npPlatform').textContent = '—';
      $('npPlatform').className = 'source-badge';
      $('npCover').innerHTML = '♫';
      return;
    }
    $('npTitle').textContent = song.title;
    $('npArtist').textContent = (song.artist || '未知歌手') + (song.album && song.album !== song.title ? ' · ' + song.album : '');
    const pm = PLATFORM_MAP[song.platform];
    $('npPlatform').textContent = pm ? pm.short : song.platform;
    $('npPlatform').className = 'source-badge ' + song.platform;
    const art = safeArt(song.artwork);
    $('npCover').innerHTML = art ? '<img src="' + esc(art) + '" alt="">' : '♫';
  }
  function updatePlayIcon(mode) {
    const btn = $('playBtn');
    btn.classList.toggle('loading', mode === 'loading');
    btn.textContent = mode === 'playing' ? '⏸' : (mode === 'loading' ? '…' : '▶');
  }
  function markPlaying() {
    const cur = state.currentSongId;
    const isAct = !!(audio.src && !audio.paused);
    document.querySelectorAll('.song-item').forEach((el) => {
      const hit = (cur != null && String(el.getAttribute('data-sid')) === String(cur));
      el.classList.toggle('playing', hit);
      const dot = el.querySelector('.play-dot');
      if (dot) {
        const bars = isAct && hit;
        if (dot.getAttribute('data-icstate') !== (bars ? '1' : '0')) {
          dot.setAttribute('data-icstate', bars ? '1' : '0');
          dot.innerHTML = bars ? zkBarsHtml() : '▶';
        }
        dot.classList.toggle('is-playing-bars', bars);
      }
    });
  }
  async function zkSafeAudioPlay(seq) {
    try {
      await audio.play();
      return true;
    } catch (e) {
      if (seq !== state.playToken) return false;
      if (e && (e.name === 'AbortError' || e.code === 20)) {
        return new Promise(function (resolve) {
          let done = false;
          const finish = function (tryPlay) {
            if (done) return;
            done = true;
            clearTimeout(tm);
            try { audio.removeEventListener('canplay', onCan); } catch (e1) {}
            try { audio.removeEventListener('loadeddata', onCan); } catch (e1) {}
            if (tryPlay && seq === state.playToken) {
              audio.play().then(function () { resolve(true); }).catch(function () { resolve(false); });
            } else resolve(false);
          };
          const onCan = function () { finish(true); };
          const tm = setTimeout(function () { finish(true); }, 3500);
          try { audio.addEventListener('canplay', onCan); audio.addEventListener('loadeddata', onCan); } catch (e2) {}
        });
      }
      return false;
    }
  }
  async function playIndex(idx, startAtSec) {
    if (idx < 0 || idx >= state.queue.length) return;
    const seq = ++state.playToken;
    state.queuePos = idx;
    const song = state.queue[idx];
    const seekTo = Math.max(0, Number(startAtSec) || 0);
    state.currentSongId = song.id;
    state.playerLoading = true;
    state.errorSkippedFor = null;
    updateNowPlaying(song);
    markPlaying();
    updatePlayIcon('loading');
    renderQueueCount();
    const lvNow = $('lyricsView');
    if (lvNow && !lvNow.classList.contains('hidden') && state.lyric.key !== lyricKey(song)) loadLyrics(song);
    $('npArtist').textContent = '正在获取播放地址…';
    try {
      const plugin = state.plugins[song.platform];
      if (!plugin) throw new Error('平台插件未就绪');
      let src;
      let gotAlt = false;
      if (song.platform === 'fanqie' || song.platform === 'qishui') {
        try {
          $('npArtist').textContent = '正在匹配可播音源…';
          const altSrc = await zkResolveAltMedia(song);
          if (seq !== state.playToken) return;
          if (altSrc && altSrc.url) { src = altSrc; gotAlt = true; }
        } catch (altErr) {}
      }
      try {
        if (!gotAlt) src = await plugin.getMediaSource(song, 'standard', 'music');
      } catch (firstErr) {
        if (seq !== state.playToken) return;
        // 旧版本保存的续播/收藏歌曲缺少 _src，先联网补全源信息再重试一次
        if (song._src) throw firstErr;
        await hydrateSongSource(song, plugin);
        if (seq !== state.playToken) return;
        if (!song._src) throw firstErr;
        src = await plugin.getMediaSource(song, 'standard', 'music');
      }
      if (seq !== state.playToken) return;
      const url = typeof src === 'string' ? src : (src && src.url);
      if (!url) throw new Error('没有可用的播放地址');
      let playUrl = url;
      const encMethod = src && (src.encryption_method || (src.encrypt_info && src.encrypt_info.encryption_method));
      if (encMethod && /cenc/i.test(String(encMethod)) && window.Android && typeof window.Android.registerEncryptedProxy === 'function') {
        $('npArtist').textContent = '正在准备音频（首次播放需解密）…';
        playUrl = await prepareCencProxy(src, song);
        if (seq !== state.playToken) return;
      } else {
        try {
          if (window.Android && typeof window.Android.registerProxy === 'function') {
            const proxied = window.Android.registerProxy(url, JSON.stringify((src && src.headers) || {}));
            if (proxied) playUrl = proxied;
          }
        } catch (e) {}
      }
      if (seekTo > 0) {
        await new Promise((resolve) => {
          let done = false;
          let tm = 0;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(tm);
            try { audio.removeEventListener('loadedmetadata', onReady); } catch (e) {}
            try { audio.removeEventListener('loadeddata', onReady); } catch (e) {}
            try { audio.removeEventListener('canplay', onReady); } catch (e) {}
            try {
              const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
              const target = dur > 1 ? Math.min(seekTo, dur - 1) : seekTo;
              audio.currentTime = target;
            } catch (e) {}
            resolve();
          };
          const onReady = () => finish();
          tm = setTimeout(finish, 5000);
          audio.addEventListener('loadedmetadata', onReady);
          audio.addEventListener('loadeddata', onReady);
          audio.addEventListener('canplay', onReady);
          audio.src = playUrl;
          try { audio.load(); } catch (e) {}
        });
        if (seq !== state.playToken) return;
        if (!(await zkSafeAudioPlay(seq))) throw new Error('play interrupted retry timeout');
      } else {
        audio.src = playUrl;
        try { audio.load(); } catch (e) {}
        if (!(await zkSafeAudioPlay(seq))) throw new Error('play retry timeout');
      }
      if (seq !== state.playToken) return;
      state.playerLoading = false;
      updatePlayIcon('playing');
      $('npArtist').textContent = (song.artist || '未知歌手') + (song.album && song.album !== song.title ? ' · ' + song.album : '');
      $('durTime').textContent = fmt(song.duration ? zkDurSec(song.duration) : audio.duration);
      $('curTime').textContent = fmt(audio.currentTime || 0);
      $('progress').value = 0;
      saveLastPlay(true);
    } catch (e) {
      if (seq !== state.playToken) return;
      state.playerLoading = false;
      console.warn('播放失败', song.title, e);
      updatePlayIcon('paused');
      const msg = errMsg(e);
      toast('《' + song.title + '》播放失败（' + msg + '），自动下一首');
      if (state.queue.length > 1) {
        setTimeout(() => { if (seq === state.playToken) nextSong(true); }, 600);
      }
    }
  }
  function nextSong(auto) {
    if (!state.queue.length) { if (!auto) toast('还没有播放队列，先点开分类播放吧'); return; }
    let next = state.queuePos + 1;
    if (next >= state.queue.length) {
      if (auto) { state.playerLoading = false; updatePlayIcon('paused'); return; }
      next = 0;
    }
    playIndex(next);
  }
  function prevSong() {
    if (!state.queue.length) { toast('还没有播放队列'); return; }
    if (audio.currentTime > 3 && audio.src) { audio.currentTime = 0; return; }
    let p = state.queuePos - 1;
    if (p < 0) p = state.queue.length - 1;
    playIndex(p);
  }
  function togglePlay() {
    if (!state.queue.length) { toast('请先点开一个分类，点一首歌或“播放全部”'); return; }
    if (!audio.src) { playIndex(state.queuePos < 0 ? 0 : state.queuePos); return; }
    if (audio.paused) {
      audio.play().then(() => { updatePlayIcon('playing'); saveLastPlay(true); }).catch((e) => { toast('播放失败：' + errMsg(e)); });
    } else {
      audio.pause();
      saveLastPlay(true);
    }
  }
  function pickRandomSong() {
    if (state.queue.length > 1) {
      let idx = state.queuePos;
      for (let i = 0; i < 6 && idx === state.queuePos; i++) idx = Math.floor(Math.random() * state.queue.length);
      playIndex(idx);
      return true;
    }
    const d = state.detail;
    if (d && d.songs && d.songs.length > 0) {
      const idx = Math.floor(Math.random() * d.songs.length);
      playQueueFromList(d.songs, idx, 'detail', d.platform + '::' + d.card.id, d.card.title);
      return true;
    }
    const s = state.search;
    if (s && s.songs && s.songs.length > 0) {
      const idx = Math.floor(Math.random() * s.songs.length);
      playQueueFromList(s.songs, idx, 'search', s.platform + '::' + s.keyword, s.keyword);
      return true;
    }
    const cards = state.cards[state.platform];
    if (cards && cards.length) {
      const card = cards[Math.floor(Math.random() * cards.length)];
      openDetail(state.platform, card, { autoPlay: true });
      return true;
    }
    return false;
  }
  function bindAudio() {
    audio.addEventListener('play', () => { setTimeout(markPlaying, 0); });
    audio.addEventListener('pause', () => { setTimeout(markPlaying, 0); });
    audio.addEventListener('playing', () => { setTimeout(markPlaying, 0); });
    setInterval(() => { try { markPlaying(); } catch (e) {} }, 500);
    audio.addEventListener('play', () => { keepAudioAlive(); syncNowPlaying(true); });
    audio.addEventListener('playing', () => {
      state.playerLoading = false;
      updatePlayIcon('playing');
      keepAudioAlive();
      syncNowPlaying(true);
    });
    audio.addEventListener('pause', () => {
      syncNowPlaying(true);
      if (state.playerLoading) return;
      updatePlayIcon('paused');
      saveLastPlay(true);
    });
    audio.addEventListener('ended', () => { syncNowPlaying(true); nextSong(true); });
    audio.addEventListener('error', () => {
      if (!audio.src || audio.src === 'about:blank') return;
      const sid = state.currentSongId;
      if (!sid || state.errorSkippedFor === sid) return;
      state.errorSkippedFor = sid;
      toast('音频无法播放，自动切到下一首');
      setTimeout(() => nextSong(true), 400);
    });
    audio.addEventListener('timeupdate', () => {
      if (state.seeking) return;
      const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      if (dur) {
        $('progress').value = Math.round(audio.currentTime / dur * 1000);
        $('curTime').textContent = fmt(audio.currentTime);
        $('durTime').textContent = fmt(dur);
      }
      if (!audio.paused) saveLastPlay(false);
      syncNowPlaying(false);
      const lv = $('lyricsView');
      if (lv && !lv.classList.contains('hidden')) syncLyricTime(audio.currentTime || 0);
    });
    audio.addEventListener('seeked', () => {
      syncNowPlaying(true);
      const lv = $('lyricsView');
      if (lv && !lv.classList.contains('hidden')) syncLyricTime(audio.currentTime || 0, true);
    });
    audio.addEventListener('loadedmetadata', () => {
      if (isFinite(audio.duration) && audio.duration > 0) $('durTime').textContent = fmt(audio.duration);
      syncNowPlaying(true);
    });
  }

  /* ---------- AI assistant ---------- */
  function openAi() { $('aiSheet').classList.remove('hidden'); setTimeout(() => { try { $('aiInput').focus(); } catch (e) {} }, 80); }
  function closeAi() { $('aiSheet').classList.add('hidden'); }
  function aiReply(msg) { $('aiReply').textContent = msg; }
  function findCategoryCard(cards, key) {
    return (cards || []).find((c) => c.catKey === key || String(c.id || '').endsWith('::' + key));
  }
  async function aiCategory(platform, key, label) {
    state.platform = platform;
    renderPlatforms();
    let cards = state.cards[platform];
    if (!cards) {
      try { cards = await ensureCards(platform); } catch (e) { cards = null; }
    }
    const card = findCategoryCard(cards, key);
    if (!card) { aiReply('没有找到「' + label + '」分类，请换一个试试'); return; }
    const pm = PLATFORM_MAP[platform];
    closeAi();
    aiReply('收到，正在打开 ' + pm.label + '「' + (card.title || label) + '」并自动播放');
    toast('AI：播放 ' + (card.title || label));
    await openDetail(platform, card, { autoPlay: true });
  }
  async function runAI(raw) {
    const text = String(raw || '').trim();
    if (!text) return;
    aiReply('正在理解你的指令…');
    // platform
    let platform = state.platform;
    if (/酷我/.test(text)) platform = 'kuwo';
    else if (/酷狗/.test(text)) platform = 'kugou';
    else if (/番茄/.test(text)) platform = 'fanqie';
    else if (/汽水/.test(text)) platform = 'qishui';
    const t = text.replace(/[，。！？,.!?]/g, ' ').trim();
    const tl = t.toLowerCase();

    // playback controls
    if (/(下一首|下一曲|下一首歌|下首|切歌|换一首|换一首歌|换歌)/.test(t) && !/播放(?!下一首)/.test(t)) {
      closeAi(); nextSong(false); aiReply('好的，已切到下一首'); return;
    }
    if (/(上一首|上一曲|上一首歌|上首|回上一首)/.test(t)) {
      closeAi(); prevSong(); aiReply('好的，已返回上一首'); return;
    }
    if (/(暂停|停一下|停止播放|别放了|关闭音乐)/.test(t)) {
      if (!audio.paused) audio.pause();
      closeAi(); aiReply('已暂停播放，想继续时说“继续播放”'); return;
    }
    if (/^(继续|继续播放|继续放|恢复|恢复播放|播放|播放音乐|开始播放|放歌|开播)$/.test(t) || /(继续播放|恢复播放)/.test(t)) {
      closeAi();
      if (!state.queue.length) { toast('还没有播放队列，先告诉我想听什么'); aiReply('还没有歌曲，告诉我想听什么，例如“播放闽南语DJ”'); return; }
      if (audio.paused) audio.play().then(() => updatePlayIcon('playing')).catch((e) => toast('播放失败：' + errMsg(e)));
      aiReply('继续播放'); return;
    }
    if (/(随机|随便|惊喜|来一首歌)/.test(t) && !CATEGORY_TERMS.some((c) => c.words.some((w) => tl.indexOf(w) >= 0))) {
      closeAi();
      if (pickRandomSong()) aiReply('随机为你点了一首歌'); else aiReply('还没有可随机的歌曲，先点开一个分类吧');
      return;
    }

    // category intent
    let matchedCat = null;
    for (const cat of CATEGORY_TERMS) {
      if (cat.words.some((w) => tl.indexOf(w) >= 0)) { matchedCat = cat; break; }
    }
    if (matchedCat) {
      await aiCategory(platform, matchedCat.key, matchedCat.words[0]);
      return;
    }

    // search intent
    let kw = t;
    kw = kw.replace(/^(请|麻烦|帮我|我想听|想听|我要听|我要|来点|来一首|来首|放一首|放点|播放|放一首歌|放|搜索|搜一下|搜|查找|听一下|听)/g, '');
    kw = kw.replace(/(酷我音乐|酷我|酷狗音乐|酷狗|番茄音乐|番茄|汽水音乐|汽水)/g, '');
    kw = kw.replace(/(这首歌|歌曲|的歌|的音乐|音乐|吧|呗|一下|好吗|谢谢)/g, '').trim();
    if (!kw) kw = t;
    state.platform = platform;
    renderPlatforms();
    ensureCards(platform).catch(() => {});
    closeAi();
    aiReply('收到，正在' + (PLATFORM_MAP[platform] || {}).label + '搜索「' + kw + '」，搜索完只展示歌曲，不会自动播放，请点播放按钮或“播放全部”。');
    toast('AI：搜索「' + kw + '」');
    await runSearch(kw, false);
  }

  /* ---------- AI 语音输入 ---------- */
  function setVoiceButtonState(listening, label) {
    const btn = $('aiVoiceBtn');
    if (!btn) return;
    btn.classList.toggle('listening', !!listening);
    btn.textContent = label || (listening ? '🎙 松开识别' : '🎤 按住说话');
  }
  function startVoiceInput(onText) {
    if (state.voicePending) return;
    if (window.Android && typeof window.Android.startVoiceInput === 'function') {
      state.voicePending = onText || function () {};
      setVoiceButtonState(true, '🎙 正在听…');
      aiReply('正在听你说话，请说出歌名或歌手，说完会自动识别…');
      try {
        window.Android.startVoiceInput();
      } catch (e) {
        state.voicePending = null;
        setVoiceButtonState(false);
        aiReply('语音输入启动失败：' + errMsg(e));
      }
    } else {
      toast('语音输入需要在手机版「欣瑶音乐」中使用');
      aiReply('当前环境不支持语音输入，请直接用键盘输入歌名。');
    }
  }
  window.__ztVoiceResult = function (text, err) {
    const cb = state.voicePending;
    state.voicePending = null;
    setVoiceButtonState(false);
    if (err) {
      toast('语音识别：' + String(err));
      aiReply('语音输入：' + String(err));
      return;
    }
    text = String(text || '').trim();
    if (!text) {
      toast('没有听清，请靠近麦克风再说一遍');
      aiReply('没有听清，请再按住说话试一次。');
      return;
    }
    if (cb) {
      try { cb(text); } catch (e) {}
    } else {
      $('aiInput').value = text;
      aiReply('已识别：「' + text + '」，点“执行”继续（搜索类不会自动播放）。');
    }
  };

  /* ---------- 在线更新（安卓后台下载安装） ---------- */
  window.__ztUpdateStatus = function (status, msg, progress) {
    const box = $('updateInfo');
    const txt = String(msg || '');
    if (status === 'downloading') {
      if (box && !box.querySelector('.update-card')) box.textContent = txt || '正在后台下载更新…';
      else if (box) {
        const tip = box.querySelector('.zt-up-tip');
        if (tip) tip.textContent = txt || '正在后台下载更新…' + (progress ? ' ' + progress + '%' : '');
      }
      if (txt) toast(txt);
    } else if (status === 'downloaded') {
      if (box) box.innerHTML = '<div class="update-card">' + esc(txt || '更新包已下载完成，正在打开安装界面…') + '</div>';
      toast(txt || '更新包已下载完成');
    } else if (status === 'error') {
      if (box) box.innerHTML = '<div class="update-card">更新失败：' + esc(txt || '未知错误') + '<br><span class="zt-up-tip">可稍后重试，或联系电脑端重新发布更新。</span></div>';
      toast('更新失败：' + (txt || '未知错误'));
      state.updateBusy = false;
    }
  };
  async function checkAppUpdate() {
    const box = $('updateInfo');
    if (!box) return;
    let cur = { versionName: '1.3.9', versionCode: 13 };
    try {
      if (window.Android && typeof window.Android.getAppVersion === 'function') {
        const v = window.Android.getAppVersion();
        if (v) cur = JSON.parse(String(v));
      }
    } catch (e) {}
    box.innerHTML = '<span class="spinner"></span>正在联网检查更新…';
    try {
      const msgs = await ntfyPoll(CLOUD_UPDATE_TOPIC);
      const ups = msgs.filter((m) => m && m.type === 'ztmusic_update' && m.android && m.android.versionCode);
      if (!ups.length) {
        box.innerHTML = '当前版本 v' + esc(cur.versionName || '1.3.3') + '。云端暂未发布更新包（电脑端欣瑶音乐启动后会自动发布更新信息）。';
        return;
      }
      ups.sort((a, b) => Number(a._time || a.publishedAt || 0) - Number(b._time || b.publishedAt || 0));
      const a = ups[ups.length - 1].android;
      if (Number(a.versionCode) <= Number(cur.versionCode || 0)) {
        box.innerHTML = '当前已是最新版本 v' + esc(cur.versionName || '1.3.3') + '。';
        toast('当前已是最新版本');
        return;
      }
      if (window.__ZT_IOS__) {
        box.innerHTML = '<div class="update-card">发现新版本 <b>v' + esc(a.versionName || '') + '</b>（当前 v' + esc(cur.versionName || '1.3.3') + '）<br>' +
          'iPhone 版受苹果系统限制，不能像安卓一样在软件内下载安装；请通过爱思助手重新签名安装新版（保留登录、收藏和续播记录）。</div>';
        return;
      }
      const mb = a.size ? (Math.round(Number(a.size) / 1024 / 1024 * 10) / 10) + ' MB' : '未知大小';
      box.innerHTML = '<div class="update-card">发现新版本 <b>v' + esc(a.versionName || '') + '</b>（当前 v' + esc(cur.versionName || '1.3.3') + '）<br>' +
        '更新包大小：' + esc(mb) + ' · 后台下载安装，无需重新找安装包<br>' +
        '<button type="button" class="primary-btn" id="doUpdateBtn">⬆ 立即后台更新</button>' +
        '<div class="zt-up-tip" style="margin-top:6px;font-size:11px;color:#9fb5ab"></div></div>';
      const btn = $('doUpdateBtn');
      btn.onclick = function () {
        if (state.updateBusy) return;
        if (!a.url) { toast('更新包地址为空'); return; }
        if (!window.Android || typeof window.Android.downloadAndInstallUpdate !== 'function') {
          toast('当前环境不支持自动安装更新，请在手机上使用');
          return;
        }
        state.updateBusy = true;
        btn.disabled = true; btn.textContent = '正在连接更新包…';
        const tip = box.querySelector('.zt-up-tip'); if (tip) tip.textContent = '正在连接更新包…';
        try {
          window.Android.downloadAndInstallUpdate(String(a.url), String(a.sha256 || ''), String(a.versionName || ''));
        } catch (e) {
          state.updateBusy = false; btn.disabled = false; btn.textContent = '⬆ 立即后台更新';
          toast('启动更新失败：' + errMsg(e));
        }
      };
    } catch (e) {
      box.innerHTML = '检查更新失败：' + esc(errMsg(e)) + '（请确认手机已联网）';
    }
  }

  /* ---------- 搜索联想（每打一个字就联想） ---------- */
  function hideSuggest() {
    clearTimeout(state.suggestTimer);
    state.suggestSeq++;
    const box = $('searchSuggest');
    if (box) box.classList.add('hidden');
  }
  function cancelSearchTyping() {
    hideSuggest();
    const input = $('searchInput');
    if (input) { try { input.blur(); } catch (e) {} }
  }
  function renderSuggest(kw, list, platform) {
    const box = $('searchSuggest');
    state.suggestSongs = list;
    box.classList.remove('hidden');
    if (!list.length) {
      box.innerHTML = '<div class="suggest-more">没有找到「' + esc(kw) + '」的联想歌曲，按“搜索”重试</div>';
      return;
    }
    const pm = PLATFORM_MAP[platform] || { short: platform };
    box.innerHTML = '<div class="suggest-head"><span>联想歌曲 · ' + esc(pm.short || platform) + '</span><span>点 ▶ 直接播放</span></div>' +
      list.map((s, i) => {
        const art = safeArt(s.artwork);
        return '<div class="suggest-item" data-idx="' + i + '">' +
          (art ? '<img class="suggest-cover" src="' + esc(art) + '" alt="">' : '<div class="suggest-cover">♪</div>') +
          '<div class="suggest-main"><div class="suggest-title">' + esc(s.title) + '</div><div class="suggest-sub">' + esc((s.artist || '未知歌手') + (s.album ? ' · ' + s.album : '')) + '</div></div>' +
          '<button type="button" class="suggest-play" data-play="1" title="播放这首歌" aria-label="播放">▶</button>' +
        '</div>';
      }).join('') +
      '<div class="suggest-more" data-action="search">查看「' + esc(kw) + '」全部搜索结果 ›</div>';
  }
  async function fetchSuggest(kw) {
    kw = String(kw || '').trim();
    if (!kw) { hideSuggest(); return; }
    const platform = state.platform;
    const plugin = state.plugins[platform];
    if (!plugin) return;
    const seq = ++state.suggestSeq;
    const box = $('searchSuggest');
    box.classList.remove('hidden');
    box.innerHTML = '<div class="suggest-more"><span class="spinner"></span>正在联想「' + esc(kw) + '」…</div>';
    try {
      const r = await plugin.search(kw, 1, 'music');
      if (seq !== state.suggestSeq) return;
      const list = normalizeSongs((r && (r.musicList || r.data)) || [], platform).slice(0, 8);
      renderSuggest(kw, list, platform);
    } catch (e) {
      if (seq !== state.suggestSeq) return;
      box.innerHTML = '<div class="suggest-more">联想失败，按“搜索”再试试</div>';
    }
  }
  function onSearchInputChanged() {
    const input = $('searchInput');
    const kw = String(input.value || '').trim();
    $('searchClearBtn').classList.toggle('hidden', !kw);
    clearTimeout(state.suggestTimer);
    state.suggestSeq++;
    if (!kw) { hideSuggest(); return; }
    state.suggestTimer = setTimeout(() => { fetchSuggest(kw).catch(() => {}); }, 180);
  }

  /* ---------- bind UI ---------- */
  function handleSongListClick(e, songs, context, label, playAll) {
    const item = e.target.closest('.song-item');
    if (!item) return;
    const idx = Number(item.getAttribute('data-idx'));
    if (!(idx >= 0 && idx < songs.length)) return;
    const favBtn = e.target.closest('.fav-toggle');
    if (favBtn) { e.preventDefault(); toggleFav(songs[idx]); return; }
    if (state.queuePos >= 0 && state.currentSongId != null && String(songs[idx].id) === String(state.currentSongId) && audio.src) {
      zkToggleCurAudio();
      return;
    }
    playQueueFromList(songs, idx, context.type, context.key, label);
  }

  function bindUI() {
    function closeLoginMenu() {
      const m = $('loginMenu');
      if (m) m.classList.add('hidden');
      const b = $('loginMenuBtn');
      if (b) b.setAttribute('aria-expanded', 'false');
    }
    function toggleLoginMenu() {
      const m = $('loginMenu');
      if (!m) return;
      const show = m.classList.contains('hidden');
      if (show) renderAccount();
      m.classList.toggle('hidden', !show);
      const b = $('loginMenuBtn');
      if (b) b.setAttribute('aria-expanded', show ? 'true' : 'false');
    }
    function openAccountSheet() {
      closeLoginMenu();
      renderAccount();
      $('accountSheet').classList.remove('hidden');
    }
    function closeAccountSheet() { $('accountSheet').classList.add('hidden'); }
    function setAcctMode(mode) {
      state.acctMode = mode === 'register' ? 'register' : 'login';
      document.querySelectorAll('#acctTabs button').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-mode') === state.acctMode);
      });
      $('acctSubmitBtn').textContent = state.acctMode === 'register' ? '注册并开启云同步' : '登录并同步收藏';
      $('acctMsg').textContent = '';
      $('acctMsg').className = 'acct-msg';
    }
    async function submitAccount() {
      if (state.accountBusy) return;
      const u = $('acctUser').value.trim();
      const p = $('acctPass').value;
      const msg = $('acctMsg');
      msg.className = 'acct-msg';
      if (u.length < 2) { msg.textContent = '账号至少 2 个字符（可用手机号或用户名）'; return; }
      if (p.length < 4) { msg.textContent = '密码至少 4 位'; return; }
      state.accountBusy = true;
      $('acctSubmitBtn').disabled = true;
      msg.textContent = state.acctMode === 'login' ? '正在登录并同步云端收藏…' : '正在注册新账号…';
      try {
        const h = sha256Hex('ztmusic|v1|' + u.toLowerCase() + '|' + p);
        let remote = null;
        try { remote = await fetchAccountState(u); }
        catch (e) { throw new Error('网络连接失败，请检查手机是否联网后重试'); }
        const now = Date.now();
        if (state.acctMode === 'register') {
          if (remote) throw new Error('这个账号已经注册过，请切换到“登录”');
          const favs = mergeFavLists(getFavs(), []);
          await publishAccountState({ u: u, h: h, favs: favs, favUpdated: now });
          setAcct({ u: u, h: h, favUpdated: now, lastRemote: now });
          saveFavs(favs, false);
          state.favUpdated = now; localStorage.setItem(FAV_TIME_KEY, String(now)); state.lastSync = now;
          msg.className = 'acct-msg ok'; msg.textContent = '注册成功，已登录：' + u;
          toast('注册成功，已开启收藏云同步');
        } else {
          if (!remote) throw new Error('账号不存在，请先切换到“注册新账号”');
          if (remote.h && remote.h !== h) throw new Error('密码不正确，请重新输入');
          const merged = mergeFavLists(getFavs(), remote.favs || []);
          await publishAccountState({ u: u, h: h, favs: merged, favUpdated: now });
          setAcct({ u: u, h: h, favUpdated: now, lastRemote: now });
          saveFavs(merged, false);
          state.favUpdated = now; localStorage.setItem(FAV_TIME_KEY, String(now)); state.lastSync = now;
          msg.className = 'acct-msg ok'; msg.textContent = '登录成功，收藏已同步（共 ' + merged.length + ' 首）';
          toast('登录成功，收藏已同步');
        }
        $('acctPass').value = '';
        renderAccount(); updateFavButtons();
        if (state.view === 'favs') renderFavs();
      } catch (e) {
        msg.textContent = errMsg(e);
      } finally {
        state.accountBusy = false;
        $('acctSubmitBtn').disabled = false;
      }
    }

    $('brandBtn').addEventListener('click', openAccountSheet);
    $('brandBtn').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAccountSheet(); } });

    $('startNavBtn').addEventListener('click', () => { closeLoginMenu(); goStart(); });
    $('loginMenuBtn').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggleLoginMenu(); });
    $('loginMenu').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-login-act]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      const act = b.getAttribute('data-login-act');
      closeLoginMenu();
      if (act === 'account') {
        openAccountSheet();
      } else if (act === 'sync') {
        if (!getAcct()) { toast('请先登录账号后再同步收藏'); openAccountSheet(); return; }
        toast('正在同步账号收藏…');
        syncAccount(false).then(() => { renderAccount(); toast('账号收藏已同步'); }).catch(() => {});
      } else if (act === 'update') {
        openAccountSheet();
        setTimeout(() => {
          const el = $('updateInfo');
          if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (err) {} }
        }, 80);
      } else if (act === 'logout') {
        if (!getAcct()) { toast('当前未登录账号'); return; }
        setAcct(null);
        renderAccount();
        toast('已退出登录，本机收藏仍保留');
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest || !e.target.closest('.login-menu-wrap')) closeLoginMenu();
    });

    $('topNav').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-nav]');
      if (!b) return;
      const nav = b.getAttribute('data-nav');
      if (nav === 'start') goStart();
      else if (nav === 'favs') goFavs();
      else if (nav === 'rec') goRec();
      else if (nav === 'radio') goRadio();
      else if (nav === 'toplist') goToplist(false);
      else if (nav === 'hotlist') goHotlist(false);
      else goHome();
    });

    $('platformRow').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-platform]');
      if (btn) switchPlatform(btn.getAttribute('data-platform'));
    });
    $('categoryGrid').addEventListener('click', (e) => {
      if (e.target.closest('#inlineRetryBtn')) { ensureCards(state.platform, true).catch(() => {}); return; }
      const cardBtn = e.target.closest('.cat-card');
      if (!cardBtn) return;
      const cards = state.cards[state.platform] || [];
      const key = cardBtn.getAttribute('data-key');
      const card = cards.find((c) => (c.catKey || extractCatKey(c.id)) === key);
      if (card) openDetail(state.platform, card);
    });

    $('searchInput').addEventListener('input', onSearchInputChanged);
    $('searchInput').addEventListener('focus', () => {
      if (String($('searchInput').value || '').trim()) onSearchInputChanged();
    });
    $('searchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault(); hideSuggest(); $('searchInput').blur();
        runSearch($('searchInput').value, false);
      }
    });
    $('searchClearBtn').addEventListener('click', () => {
      $('searchInput').value = '';
      onSearchInputChanged();
      $('searchInput').focus();
    });
    $('searchBtn').addEventListener('click', () => { hideSuggest(); runSearch($('searchInput').value, false); });
    $('searchSuggest').addEventListener('click', (e) => {
      const head = e.target.closest('[data-action="search"]');
      if (head) { const kw = $('searchInput').value.trim(); hideSuggest(); runSearch(kw, false); return; }
      const itemEl = e.target.closest('.suggest-item');
      if (!itemEl) return;
      const idx = Number(itemEl.getAttribute('data-idx'));
      const song = state.suggestSongs[idx];
      if (!song) return;
      if (e.target.closest('[data-play]')) {
        hideSuggest();
        playQueueFromList([song], 0, 'search', song.platform + '::' + song.title, song.title);
        toast('开始播放：' + song.title);
        return;
      }
      hideSuggest();
      $('searchInput').value = song.title + ' ' + (song.artist || '');
      $('searchClearBtn').classList.remove('hidden');
      clearTimeout(state.suggestTimer); state.suggestSeq++;
      runSearch($('searchInput').value, false);
    });
    const onOutsideSearch = (e) => {
      if (!e.target || !e.target.closest || e.target.closest('.search-wrap')) return;
      cancelSearchTyping();
    };
    document.addEventListener('pointerdown', onOutsideSearch, true);
    document.addEventListener('touchstart', onOutsideSearch, { capture: true, passive: true });
    document.addEventListener('mousedown', onOutsideSearch, true);
    document.addEventListener('click', (e) => {
      if (!e.target.closest || !e.target.closest('.search-wrap')) cancelSearchTyping();
    });

    $('homeRefreshBtn').addEventListener('click', () => {
      zkReloadHomeTree();
    });
    $('detailBackBtn').addEventListener('click', () => {
      const d = state.detail;
      if (d && d.from === 'rec') { goRec(); return; }
      if (d && d.from === 'radio') { goRadio(); return; }
      if (d && d.from === 'toplist') { goToplist(false); return; }
      if (d && d.from === 'hotlist') { goHotlist(false); return; }
      const back = window.__ztHomeScroll;
      goHome();
      mgRestoreScroll(back);
    });
    $('recRefreshBtn').addEventListener('click', () => { toast('正在换一批推荐…'); renderRecommend(true); });
    $('radioRefreshBtn').addEventListener('click', () => { toast('正在更新电台频道…'); renderRadio(true); });
    const recViewBox = $('recBody');
    if (recViewBox) {
      recViewBox.addEventListener('click', (e) => {
        if (e.target.closest('#recRetryBtn')) { renderRecommend(true); return; }
        const head = e.target.closest('.rec-acc-head');
        if (head) { toggleRecCat(head.getAttribute('data-cat')); return; }
        const chip = e.target.closest('.rec-tag');
        if (chip) { selectRecTag(chip.getAttribute('data-cat'), chip.getAttribute('data-tag')); return; }
        const cardEl = e.target.closest('.cat-card');
        if (!cardEl) return;
        const key = cardEl.getAttribute('data-tagid');
        const ci = Number(cardEl.getAttribute('data-ci'));
        const cards = state.recSheets[key] || [];
        const card = cards[ci];
        if (card) openDetail('kuwo', card, { from: 'rec' });
      });
    }
    const radioViewBox = $('radioBody');
    if (radioViewBox) {
      radioViewBox.addEventListener('click', (e) => {
        if (e.target.closest('#radioRetryBtn')) { renderRadio(true); return; }
        const head = e.target.closest('.rec-acc-head');
        if (head) { toggleRadioCat(head.getAttribute('data-cat')); return; }
        const chip = e.target.closest('.rec-tag');
        if (chip) { selectRadioTag(chip.getAttribute('data-cat'), chip.getAttribute('data-tag')); return; }
        const cardEl = e.target.closest('.cat-card');
        if (!cardEl) return;
        const key = cardEl.getAttribute('data-tagid');
        const ci = Number(cardEl.getAttribute('data-ci'));
        const cards = state.radioSheets[key] || [];
        const card = cards[ci];
        if (card) openDetail('kuwo', card, { from: 'radio' });
      });
    }
    $('searchBackBtn').addEventListener('click', goHome);
    $('detailRefreshBtn').addEventListener('click', () => { if (state.detail && !state.detail.loading) loadDetailPage(true); });
    $('playAllBtn').addEventListener('click', () => {
      const d = state.detail;
      if (!d || !d.songs.length) return;
      playQueueFromList(d.songs, 0, 'detail', d.platform + '::' + d.card.id, d.card.title);
      toast('开始播放全部 ' + d.songs.length + ' 首');
    });
    $('searchPlayAllBtn').addEventListener('click', () => {
      const s = state.search;
      if (!s || !s.songs.length) return;
      playQueueFromList(s.songs, 0, 'search', s.platform + '::' + s.keyword, s.keyword);
      toast('开始播放全部 ' + s.songs.length + ' 首');
    });
    $('detailList').addEventListener('click', (e) => {
      const d = state.detail;
      if (!d) return;
      handleSongListClick(e, d.songs, { type: 'detail', key: d.platform + '::' + d.card.id }, d.card.title);
    });
    $('searchList').addEventListener('click', (e) => {
      const s = state.search;
      if (!s) return;
      handleSongListClick(e, s.songs, { type: 'search', key: s.platform + '::' + s.keyword }, s.keyword);
    });
    $('favList').addEventListener('click', (e) => {
      handleSongListClick(e, state.favs, { type: 'favs', key: 'favorites' }, '我的收藏');
    });
    $('favBackBtn').addEventListener('click', goStart);
    $('favPlayAllBtn').addEventListener('click', () => {
      if (!state.favs.length) return;
      playQueueFromList(state.favs, 0, 'favs', 'favorites', '我的收藏');
      toast('开始播放收藏的全部 ' + state.favs.length + ' 首');
    });
    $('favSyncBtn').addEventListener('click', () => { syncAccount(true).catch(() => {}); });

    $('detailMore').addEventListener('click', (e) => {
      if (e.target.closest('#detailMoreBtn') || e.target.closest('#detailRetryBtn')) loadDetailPage(false);
    });
    $('main').addEventListener('scroll', () => {
      if (state.view !== 'detail') return;
      const d = state.detail;
      if (!d || d.loading || d.isEnd || d.error) return;
      const el = $('main');
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 320) loadDetailPage(false);
    });

    // player controls
    $('playBtn').addEventListener('click', togglePlay);
    $('prevBtn').addEventListener('click', prevSong);
    $('nextBtn').addEventListener('click', () => nextSong(false));
    $('npFavBtn').addEventListener('click', () => {
      const cur = state.queue[state.queuePos];
      if (!cur) { toast('还没有播放歌曲'); return; }
      toggleFav(cur);
    });
    $('progress').addEventListener('input', () => {
      state.seeking = true;
      const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const val = Number($('progress').value) / 1000;
      $('curTime').textContent = fmt(val * dur);
    });
    $('progress').addEventListener('change', () => {
      const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const val = Number($('progress').value) / 1000;
      if (dur) { try { audio.currentTime = val * dur; } catch (e) {} }
      state.seeking = false;
    });
    $('progress').addEventListener('touchend', () => { state.seeking = false; });

    // 正在播放的歌曲列表 + 歌词页
    $('queueBtn').addEventListener('click', openQueueSheet);
    $('queueCloseBtn').addEventListener('click', closeQueueSheet);
    $('queueSheet').addEventListener('click', (e) => { if (e.target === $('queueSheet')) closeQueueSheet(); });
    $('queueList').addEventListener('click', (e) => {
      const item = e.target.closest('.queue-item');
      if (!item) return;
      const idx = Number(item.getAttribute('data-qidx'));
      if (!(idx >= 0 && idx < state.queue.length)) return;
      closeQueueSheet();
      if (idx === state.queuePos && audio.src) {
        if (audio.paused) togglePlay();
        return;
      }
      playIndex(idx);
    });
    $('npLyricBtn').addEventListener('click', openLyrics);
    $('npOpenLyrics').addEventListener('click', openLyrics);
    $('npOpenLyrics').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLyrics(); }
    });
    $('lyricsBackBtn').addEventListener('click', closeLyrics);
    $('lyricsBody').addEventListener('click', (e) => {
      if (!e.target.closest('#lyricsRetryBtn')) return;
      const song = state.queue[state.queuePos];
      if (!song) return;
      delete state.lyricCache[lyricKey(song)];
      loadLyrics(song);
    });

    // AI sheet + voice
    $('aiBtn').addEventListener('click', openAi);
    $('aiCloseBtn').addEventListener('click', closeAi);
    $('aiSheet').addEventListener('click', (e) => { if (e.target === $('aiSheet')) closeAi(); });
    $('aiQuick').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) runAI(b.textContent);
    });
    $('aiSendBtn').addEventListener('click', () => {
      const v = $('aiInput').value.trim();
      if (!v) { $('aiInput').focus(); return; }
      $('aiInput').value = '';
      runAI(v);
    });
    $('aiInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('aiSendBtn').click(); }
    });
    const voiceBtn = $('aiVoiceBtn');
    voiceBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      startVoiceInput((text) => {
        $('aiInput').value = text;
        aiReply('已识别：「' + text + '」，点“执行”搜索（搜索类不会自动播放，需要点播放按钮）。');
        setTimeout(() => { try { $('aiInput').focus(); } catch (err) {} }, 120);
      });
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      voiceBtn.addEventListener(ev, () => {
        if (state.voicePending) setVoiceButtonState(true, '🎙 正在识别…');
      });
    });
    $('openDoubaoBtn').addEventListener('click', () => {
      try {
        if (window.Android && typeof window.Android.openDoubao === 'function') { window.Android.openDoubao(); return; }
      } catch (e) {}
      window.open('https://www.doubao.com/chat/', '_blank');
    });

    // account sheet
    $('acctCloseBtn').addEventListener('click', closeAccountSheet);
    $('accountSheet').addEventListener('click', (e) => { if (e.target === $('accountSheet')) closeAccountSheet(); });
    $('acctTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (b) setAcctMode(b.getAttribute('data-mode'));
    });
    $('acctSubmitBtn').addEventListener('click', submitAccount);
    $('acctPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitAccount(); } });
    $('acctUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('acctPass').focus(); } });
    $('acctSyncBtn').addEventListener('click', () => { syncAccount(true).catch(() => {}); });
    $('acctLogoutBtn').addEventListener('click', () => {
      if (typeof window.confirm === 'function' && !window.confirm('确定退出当前账号吗？本机收藏歌曲会保留。')) return;
      setAcct(null);
      renderAccount();
      toast('已退出登录，本机收藏仍保留');
    });
    $('checkUpdateBtn').addEventListener('click', () => { checkAppUpdate(); });

    window.onAndroidBack = function () {
      const lv = $('lyricsView');
      if (lv && !lv.classList.contains('hidden')) { closeLyrics(); return true; }
      const qs = $('queueSheet');
      if (qs && !qs.classList.contains('hidden')) { closeQueueSheet(); return true; }
      if (!$('loginMenu').classList.contains('hidden')) { closeLoginMenu(); return true; }
      if (!$('accountSheet').classList.contains('hidden')) { closeAccountSheet(); return true; }
      if (!$('aiSheet').classList.contains('hidden')) { closeAi(); return true; }
      if (state.view !== 'start') {
        if (state.view === 'detail') {
          const f = (state.detail && state.detail.from) || '';
          if (f === 'toplist') { goToplist(false); return true; }
          if (f === 'hotlist') { goHotlist(false); return true; }
          goHome(); return true;
        }
        if (state.view === 'search') { goHome(); return true; }
        if (state.view === 'home') { if (zkHomeTreeBack()) return true; goStart(); return true; }
        if (state.view === 'favs') { goStart(); return true; }
      }
      return false;
    };
  }

  /* ================= 四平台合并界面（排行榜 / 热门歌单 / 平台音乐分类） ================= */
  function mgState() {
    if (!state.mg) {
      state.mg = {
        data: {}, loading: {}, openT: '', openH: '',
        chipSel: {}, sheets: {}, sheetLoading: {}, cards: {}, platOpen: ''
      };
    }
    if (!state.mg.cards) state.mg.cards = {};
    return state.mg;
  }

  var MG_TYPE_RULES = [
    ['热歌', ['热歌', '热播', '最热', '热门']],
    ['新歌', ['新歌', '最新']],
    ['飙升', ['飙升', '上升']],
    ['经典', ['经典', '怀旧', '老歌']],
    ['原创', ['原创']],
    ['说唱', ['说唱', 'rap', '嘻哈']],
    ['电音', ['电音', 'dj', '舞曲']],
    ['国风', ['国风', '古风']],
    ['民谣', ['民谣']],
    ['摇滚', ['摇滚']],
    ['粤语', ['粤语', '港乐']],
    ['闽南', ['闽南', '台语']],
    ['英文', ['英文', '欧美']],
    ['儿歌', ['儿歌', '儿童']]
  ];

  function mgTypeOf(title) {
    var t = String(title || '').toLowerCase();
    for (var i = 0; i < MG_TYPE_RULES.length; i++) {
      var ws = MG_TYPE_RULES[i][1];
      for (var j = 0; j < ws.length; j++) {
        if (t.indexOf(ws[j]) >= 0) return MG_TYPE_RULES[i][0] + '榜';
      }
    }
    return '其他榜单';
  }

  function mgTypeOrder(t) {
    for (var i = 0; i < MG_TYPE_RULES.length; i++) {
      if (t === MG_TYPE_RULES[i][0] + '榜') return i;
    }
    return 90;
  }

  /* ---------- 四平台合并：平台常显 + 小分类折叠成卡片 ---------- */
  var MG_TOP_SKIP = function (t) {
    return /音乐分类/.test(t) || /电台/.test(t) || t === '推荐' || t === '热门歌单' || t === '番茄每日推荐';
  };

  function mgPlatMeta(id) {
    var m = null;
    PLATFORMS.forEach(function (p) { if (p.id === id) m = p; });
    return m || { id: id, label: id, short: id, color: '#5a5a5a' };
  }

  async function mgLoadToplist(force) {
    var mg = mgState();
    if (!force && mg.data.toplist) return mg.data.toplist;
    if (mg.loading.toplist) return mg.loading.toplist;
    var p = (async function () {
      var res = await Promise.all(PLATFORMS.map(function (pl) {
        var plugin = state.plugins[pl.id];
        if (!plugin || typeof plugin.getTopLists !== 'function') return Promise.resolve(null);
        return Promise.resolve()
          .then(function () { return plugin.getTopLists(); })
          .then(function (tl) {
            var arr = Array.isArray(tl) ? tl : ((tl && Array.isArray(tl.data)) ? tl.data : []);
            var groups = [];
            arr.forEach(function (g) {
              var t = String((g && g.title) || '榜单');
              var data = (g && Array.isArray(g.data)) ? g.data.filter(Boolean) : [];
              if (!data.length || MG_TOP_SKIP(t)) return;
              groups.push({ title: t, cards: data });
            });
            if (!groups.length) return null;
            return { id: pl.id, label: pl.label, short: pl.short, color: pl.color, groups: groups };
          })
          .catch(function () { return null; });
      }));
      var out = res.filter(Boolean);
      mg.data.toplist = out;
      mg.loading.toplist = null;
      return out;
    })().catch(function (e) { mg.loading.toplist = null; throw e; });
    mg.loading.toplist = p;
    return p;
  }

  async function mgLoadHotlist(force) {
    var mg = mgState();
    if (!force && mg.data.hotlist) return mg.data.hotlist;
    if (mg.loading.hotlist) return mg.loading.hotlist;
    var p = (async function () {
      var res = await Promise.all(PLATFORMS.map(function (pl) {
        var plugin = state.plugins[pl.id];
        if (!plugin || typeof plugin.getRecommendSheetTags !== 'function') return Promise.resolve(null);
        return Promise.resolve()
          .then(function () { return plugin.getRecommendSheetTags(); })
          .then(function (r) {
            var gs = (r && Array.isArray(r.data)) ? r.data : [];
            var groups = [];
            gs.forEach(function (g) {
              var data = (g && Array.isArray(g.data)) ? g.data : [];
              if (!data.length) return;
              groups.push({
                title: String((g && g.title) || '歌单分类'),
                items: data.filter(function (t) { return t && t.title; }).map(function (t) {
                  return { platform: pl.id, tag: { id: String(t.id), title: String(t.title), digest: String(t.digest || '') } };
                })
              });
            });
            if (!groups.length) return { id: pl.id, label: pl.label, short: pl.short, color: pl.color, groups: [] };
            return { id: pl.id, label: pl.label, short: pl.short, color: pl.color, groups: groups };
          })
          .catch(function () { return null; });
      }));
      var out = res.filter(Boolean);
      mg.data.hotlist = out;
      mg.loading.hotlist = null;
      return out;
    })().catch(function (e) { mg.loading.hotlist = null; throw e; });
    mg.loading.hotlist = p;
    return p;
  }

  function mgSheetCard(platform, sheet, tagTitle) {
    if (!sheet) return null;
    var art = sheet.artwork || sheet.coverImg || '';
    var sid = (sheet.id != null && sheet.id !== '') ? String(sheet.id) : String(sheet.title || '');
    return {
      id: platform + '~pl~' + sid,
      platform: platform,
      title: sheet.title || ('歌单 · ' + tagTitle),
      artist: sheet.artist || '',
      artwork: art,
      coverImg: art,
      _sheet: sheet,
      description: '歌单 · ' + tagTitle
    };
  }

  function mgHotGroup(pid, gi) {
    var list = mgState().data.hotlist || [];
    var hit = null;
    list.forEach(function (b) { if (b.id === pid) hit = b; });
    if (!hit) return null;
    return hit.groups[Number(gi)] || null;
  }

  function mgLoadSheets(pid, gi, idx) {
    var mg = mgState();
    var group = mgHotGroup(pid, gi);
    if (!group) return Promise.resolve([]);
    var item = group.items[Number(idx)];
    if (!item) return Promise.resolve([]);
    var key = pid + '|' + group.title + '|' + item.tag.id;
    if (mg.sheets[key]) return Promise.resolve(mg.sheets[key]);
    if (mg.sheetLoading[key]) return mg.sheetLoading[key];
    var plugin = state.plugins[pid];
    if (!plugin || typeof plugin.getRecommendSheetsByTag !== 'function') {
      mg.sheets[key] = [];
      return Promise.resolve([]);
    }
    var p = Promise.resolve()
      .then(function () { return plugin.getRecommendSheetsByTag(item.tag, 1); })
      .then(function (r) {
        var arr = (r && Array.isArray(r.data)) ? r.data : [];
        var cards = arr.map(function (sh) { return mgSheetCard(pid, sh, item.tag.title); })
          .filter(Boolean).slice(0, 24);
        mg.sheets[key] = cards;
        mg.sheetLoading[key] = null;
        return cards;
      })
      .catch(function () {
        mg.sheets[key] = [];
        mg.sheetLoading[key] = null;
        return [];
      });
    mg.sheetLoading[key] = p;
    return p;
  }

  function mgCardHtml(kind, platId, gi, idx, platform, card, from) {
    var mg = mgState();
    var key = kind + '|' + platId + '|' + gi + '|' + idx;
    mg.cards[key] = { platform: platform, card: card, from: from || (kind === 'hotlist' ? 'hotlist' : 'toplist') };
    var art = safeArt(card.artwork || card.coverImg || '');
    var pm = PLATFORM_MAP[platform] || {};
    return '<button type="button" class="mg-card cat-card" data-mgkey="' + esc(key) + '" data-plat="' + esc(platform) + '">' +
      (art
        ? '<img loading="lazy" src="' + esc(art) + '" alt="">'
        : '<div class="song-cover" style="width:100%;height:112px;border-radius:0;font-size:26px">♪</div>') +
      '<span class="mg-badge" style="background:' + esc(pm.color || '#5a5a5a') + '">' + esc(pm.short || platform) + '</span>' +
      '<div class="cat-play">▶</div>' +
      '<div class="cat-body">' +
        '<div class="cat-title">' + esc(card.title || '') + '</div>' +
        '<div class="cat-sub">' + esc(card.description || '点击查看歌曲') + '</div>' +
      '</div>' +
    '</button>';
  }

  function mgCatCardHtml(kind, pid, gi, title, count, unit, isOpen) {
    return '<button type="button" class="mg-cat-card' + (isOpen ? ' open' : '') + '"' +
      ' data-mgcat="' + esc(kind) + '" data-plat="' + esc(pid) + '" data-gi="' + gi + '">' +
      '<span class="mg-cat-name">' + esc(title) + '</span>' +
      '<span class="mg-cat-num">' + count + ' ' + esc(unit) + '</span>' +
      '<span class="mg-cat-caret">' + (isOpen ? '▾' : '▸') + '</span>' +
    '</button>';
  }

  function mgBlockHtml(pid, title, countText, catHtml, bodyHtml) {
    var meta = mgPlatMeta(pid);
    return '<section class="mg-block" data-block="' + esc(pid) + '">' +
      '<div class="mg-block-head">' +
        '<span class="mg-dot" style="background:' + esc(meta.color) + '"></span>' +
        '<span class="mg-block-title" style="color:' + esc(meta.color) + '">' + esc(title) + '</span>' +
        '<span class="mg-block-count">' + esc(countText) + '</span>' +
      '</div>' +
      (catHtml ? '<div class="mg-cat-grid">' + catHtml + '</div>' : '') +
      (bodyHtml || '') +
    '</section>';
  }

  function mgFocusCat(boxId, pid, gi) {
    if (!window.__ZT_TV_MODE__) return;
    try {
      if (typeof window.__ztTvFocusSelector === 'function') {
        window.__ztTvFocusSelector('#' + boxId + ' .mg-cat-card[data-plat="' + pid + '"][data-gi="' + gi + '"]');
      }
    } catch (e) {}
  }

  function mgRenderToplist() {
    var box = $('toplistBody');
    if (!box) return;
    var mg = mgState();
    var data = mg.data.toplist;
    if (!data) {
      box.innerHTML = '<div class="empty-box"><span class="spinner"></span>正在汇集四个平台的榜单…</div>';
      return;
    }
    if (!data.length) {
      box.innerHTML = '<div class="empty-box">四个平台暂时都没有取到榜单，点右上角“更新”重试</div>';
      return;
    }
    box.innerHTML = data.map(function (blk) {
      var openGi = -1;
      blk.groups.forEach(function (g, gi) { if (mg.openT === blk.id + '|' + gi) openGi = gi; });
      var cats = blk.groups.map(function (g, gi) {
        return mgCatCardHtml('toplist', blk.id, gi, g.title, g.cards.length, '个榜单', openGi === gi);
      }).join('');
      var body = '';
      if (openGi >= 0) {
        var cards = blk.groups[openGi].cards.map(function (c, ci) {
          return mgCardHtml('toplist', blk.id, openGi, ci, blk.id, c);
        }).join('');
        body = '<div class="mg-cat-body"><div class="category-grid rec-sheet-grid">' + cards + '</div></div>';
      }
      return mgBlockHtml(blk.id, blk.label, blk.groups.length + ' 类榜单', cats, body);
    }).join('');
  }

  function mgRenderHotlist() {
    var box = $('hotlistBody');
    if (!box) return;
    var mg = mgState();
    var data = mg.data.hotlist;
    if (!data) {
      box.innerHTML = '<div class="empty-box"><span class="spinner"></span>正在汇集四个平台的歌单分类…</div>';
      return;
    }
    if (!data.length) {
      box.innerHTML = '<div class="empty-box">四个平台暂时都没有取到歌单分类，点右上角“更新”重试</div>';
      return;
    }
    box.innerHTML = data.map(function (blk) {
      var openGi = -1;
      blk.groups.forEach(function (g, gi) { if (mg.openH === blk.id + '|' + gi) openGi = gi; });
      if (!blk.groups.length) {
        return mgBlockHtml(blk.id, blk.label, '暂无歌单分类',
          '', '<div class="rec-loading" style="padding:6px 2px 12px">' + esc(blk.label) + '暂时没有歌单分类，先到排行榜里看它的榜单</div>');
      }
      var cats = blk.groups.map(function (g, gi) {
        return mgCatCardHtml('hotlist', blk.id, gi, g.title, g.items.length, '个分类', openGi === gi);
      }).join('');
      var body = '';
      if (openGi >= 0) {
        var group = blk.groups[openGi];
        var selIdx = mg.chipSel[blk.id + '|' + openGi];
        if (selIdx === undefined || selIdx === null) selIdx = 0;
        var item = group.items[selIdx];
        var key = item ? (blk.id + '|' + group.title + '|' + item.tag.id) : '';
        var sheets = key ? mg.sheets[key] : undefined;
        var chips = '<div class="rec-tag-row">' + group.items.map(function (it, idx) {
          return '<button type="button" class="rec-tag mg-chip' + (idx === selIdx ? ' active' : '') + '"' +
            ' data-plat="' + esc(blk.id) + '" data-gi="' + openGi + '" data-idx="' + idx + '">' +
            esc(it.tag.title) + '</button>';
        }).join('') + '</div>';
        var grid;
        if (!item) grid = '<div class="rec-loading">这个分类暂时没有标签</div>';
        else if (sheets === undefined) grid = '<div class="rec-loading"><span class="spinner"></span>正在加载“' + esc(item.tag.title) + '”歌单…</div>';
        else if (!sheets.length) grid = '<div class="rec-loading">这个标签暂时没有取到歌单，换个标签试试</div>';
        else grid = '<div class="category-grid rec-sheet-grid">' + sheets.map(function (c, i) {
          return mgCardHtml('hotlist', blk.id, openGi, i, c.platform || blk.id, c);
        }).join('') + '</div>';
        body = '<div class="mg-cat-body">' + chips + grid + '</div>';
      }
      return mgBlockHtml(blk.id, blk.label, blk.groups.length + ' 类歌单', cats, body);
    }).join('');
  }

  function goToplist(force) {
    setView('toplist');
    mgRenderToplist();
    return mgLoadToplist(!!force).then(function () {
      if (state.view === 'toplist') mgRenderToplist();
    }).catch(function (e) {
      if (state.view === 'toplist') {
        $('toplistBody').innerHTML = '<div class="empty-box">榜单加载失败：' + esc(errMsg(e)) +
          '<br><br><button type="button" class="ghost-btn" id="mgTopRetry">点击重试</button></div>';
      }
    });
  }

  function goHotlist(force) {
    setView('hotlist');
    mgRenderHotlist();
    return mgLoadHotlist(!!force).then(function () {
      if (state.view === 'hotlist') mgRenderHotlist();
    }).catch(function (e) {
      if (state.view === 'hotlist') {
        $('hotlistBody').innerHTML = '<div class="empty-box">歌单加载失败：' + esc(errMsg(e)) +
          '<br><br><button type="button" class="ghost-btn" id="mgHotRetry">点击重试</button></div>';
      }
    });
  }

  function mgToggle(kind, key) {
    var mg = mgState();
    if (!key) return;
    if (kind === 'toplist') {
      mg.openT = (mg.openT === key) ? '' : key;
      mgRenderToplist();
      var t = key.split('|');
      mgFocusCat('toplistBody', t[0], t[1]);
      return;
    }
    mg.openH = (mg.openH === key) ? '' : key;
    if (mg.openH && mg.chipSel[key] == null) mg.chipSel[key] = 0;
    mgRenderHotlist();
    var h = key.split('|');
    mgFocusCat('hotlistBody', h[0], h[1]);
    if (!mg.openH) return;
    var gi = Number(h[1]);
    mgLoadSheets(h[0], gi, mg.chipSel[key] || 0).then(function () {
      if (state.view === 'hotlist' && mg.openH === key) mgRenderHotlist();
    });
  }

  function mgPickChip(pid, gi, idx) {
    var mg = mgState();
    var key = pid + '|' + gi;
    mg.chipSel[key] = Number(idx);
    mg.openH = key;
    mgRenderHotlist();
    mgLoadSheets(pid, gi, Number(idx)).then(function () {
      if (state.view === 'hotlist' && mg.openH === key) mgRenderHotlist();
    });
  }

  /* ---------- 平台音乐分类：四个平台常显，分类全部是卡片 ---------- */
  function platCardHtml(platform, card) {
    var art = safeArt(card.artwork || '');
    var pm = PLATFORM_MAP[platform] || {};
    return '<button type="button" class="mg-card plat-card cat-card" data-plat="' + esc(platform) + '" data-key="' + esc(card.catKey || extractCatKey(card.id)) + '">' +
      (art
        ? '<img loading="lazy" src="' + esc(art) + '" alt="">'
        : '<div class="song-cover" style="width:100%;height:112px;border-radius:0;font-size:26px">♪</div>') +
      '<span class="mg-badge" style="background:' + esc(pm.color || '#5a5a5a') + '">' + esc(pm.short || platform) + '</span>' +
      '<div class="cat-play">▶</div>' +
      '<div class="cat-body">' +
        '<div class="cat-title">' + esc(card.title || '音乐分类') + '</div>' +
        '<div class="cat-sub">' + esc(card.description || '每页 100 首 · 点击查看') + '</div>' +
      '</div>' +
    '</button>';
  }

  function mgScrollBox() { return document.getElementById('main') || document.scrollingElement; }
  function mgSnapScroll() { try { window.__ztZoneScroll = mgScrollBox().scrollTop; } catch (e) {} }
  function mgRestoreScroll(v) {
    var target = (v == null ? 0 : v);
    var apply = function () { try { mgScrollBox().scrollTop = target; } catch (e) {} };
    requestAnimationFrame(apply);
    setTimeout(apply, 60);
    setTimeout(apply, 220);
  }
  function mgZoneTitleOf(key) {
    var mg = mgState();
    var seg = String(key || '').split('|');
    var list = mg.data.hotlist || [];
    var blk = null;
    list.forEach(function (b) { if (b.id === seg[0]) blk = b; });
    var g = blk && blk.groups ? blk.groups[Number(seg[1])] : null;
    var pm = mgPlatMeta(seg[0]);
    return { zone: (g && g.title) || '分区', plat: pm.label || seg[0] };
  }

  function mgTagTitleOf(key, idx) {
    var mg = mgState();
    var seg = String(key || '').split('|');
    var list = mg.data.hotlist || [];
    var blk = null;
    list.forEach(function (b) { if (b.id === seg[0]) blk = b; });
    var g = blk && blk.groups ? blk.groups[Number(seg[1])] : null;
    var it = g && g.items ? g.items[Number(idx)] : null;
    return (it && it.tag && it.tag.title) || '';
  }

  function mgZoneHtml(pid, gi, group, open) {
    var mg = mgState();
    if (!mg.chipSelC) mg.chipSelC = {};
    var key = pid + '|' + gi;
    var sel = mg.chipSelC[key];
    if (sel === undefined) sel = null;
    var ico = String(group.title || '分').replace(/专区|分类/g, '').slice(0, 1) || '分';
    var lastOn = mg.lastSelC;
    var chips = group.items.map(function (it, idx) {
      var on = (open && sel === idx) || (!open && lastOn && lastOn.key === key && lastOn.idx === idx);
      return '<button type="button" class="mg-cchip' + (on ? ' active' : '') + '"' +
        ' data-plat="' + esc(pid) + '" data-gi="' + gi + '" data-idx="' + idx + '">' +
        esc(it.tag.title) + '</button>';
    }).join('');
    var body = '';
    if (open && sel != null) {
      var item = group.items[sel];
      var skey = item ? (pid + '|' + group.title + '|' + item.tag.id) : '';
      var sheets = skey ? mg.sheets[skey] : undefined;
      if (!item) body = '';
      else if (sheets === undefined) body = '<div class="rec-loading"><span class="spinner"></span>正在加载“' + esc(item.tag.title) + '”歌单…</div>';
      else if (!sheets.length) body = '<div class="rec-loading">这个标签暂时没有取到歌单，换个标签试试</div>';
      else body = '<div class="category-grid rec-sheet-grid">' + sheets.map(function (c, i) {
        return mgCardHtml('hotlist', pid, gi, i, c.platform || pid, c, 'home');
      }).join('') + '</div>';
    }
    return '<section class="mg-zone' + (open ? ' open' : '') + '" data-zone="' + esc(key) + '">' +
      '<div class="mg-zone-head"><span class="mg-zone-ico">' + esc(ico) + '</span>' +
        '<span class="mg-zone-name">' + esc(group.title) + '</span>' +
        '<span class="mg-zone-num">' + group.items.length + ' 个标签</span>' +
        '<span class="mg-zone-caret">' + (open ? '▾' : '▸') + '</span></div>' +
      '<div class="mg-zone-chips">' + chips + '</div>' + body + '</section>';
  }

  function renderPlatformAcc() {
    var box = $('categoryGrid');
    if (!box) return;
    box.className = 'rec-body plat-box';
    var mg = mgState();
    if (!mg.openC) mg.openC = '';
    var data = mg.data.hotlist;
    if (!data) {
      box.innerHTML = '<div class="rec-loading"><span class="spinner"></span>正在加载四个平台的音乐分类…</div>';
      mgLoadHotlist().then(function () { renderPlatformAcc(); }).catch(function () { renderPlatformAcc(); });
      return;
    }
    var zkBar = '';
    var mgSelKey = mg.openC || (mg.lastSelC ? mg.lastSelC.key : '');
    if (mgSelKey) {
      var zkInfo = mgZoneTitleOf(mgSelKey);
      var zkIdx = mg.openC ? mg.chipSelC[mgSelKey] : (mg.lastSelC ? mg.lastSelC.idx : null);
      var zkTag = (zkIdx == null ? '' : mgTagTitleOf(mgSelKey, zkIdx));
      var zkHere = esc(zkInfo.plat + '分类 › ' + zkInfo.zone + (zkTag ? ' › ' + zkTag : ''));
      var zkBackTxt = mg.openC ? ('‹ 返回 ' + zkInfo.zone) : ('‹ 返回 ' + zkInfo.plat + '分类');
      zkBar = '<div class="mg-zonebar"><button type="button" class="mg-zoneback" data-zback="1">' +
        esc(zkBackTxt) + '</button><span class="mg-zonewhere">' + zkHere + '</span></div>';
    }
    box.innerHTML = zkBar + data.map(function (blk) {
      if (!blk.groups || !blk.groups.length) {
        var cards = state.cards[blk.id];
        var inner;
        if (!cards) {
          inner = '<div class="rec-loading"><span class="spinner"></span>正在加载' + esc(blk.label) + '分类…</div>';
          if (!state.cardPromises[blk.id]) {
            ensureCards(blk.id).then(function () { renderPlatformAcc(); }).catch(function () { renderPlatformAcc(); });
          }
        } else if (!cards.length) {
          inner = '<div class="rec-loading">' + esc(blk.label) + '暂时没有分类，点右上角“更新”重试</div>';
        } else {
          inner = '<div class="mg-zone-list"><section class="mg-zone"><div class="mg-zone-head">' +
            '<span class="mg-zone-ico">类</span><span class="mg-zone-name">音乐分类</span>' +
            '<span class="mg-zone-num">' + cards.length + ' 个分类</span></div>' +
            '<div class="mg-zone-chips">' + cards.map(function (c) { return platChipHtml(blk.id, c); }).join('') +
            '</div></section></div>';
        }
        return mgBlockHtml(blk.id, blk.label, '平台分类', '', inner);
      }
      var total = 0;
      blk.groups.forEach(function (g) { total += g.items.length; });
      var zones = blk.groups.map(function (g, gi) {
        var key = blk.id + '|' + gi;
        return mgZoneHtml(blk.id, gi, g, mg.openC === key);
      }).join('');
      return mgBlockHtml(blk.id, blk.label, blk.groups.length + ' 个分区 · ' + total + ' 个标签', '',
        '<div class="mg-zone-list">' + zones + '</div>');
    }).join('');
    if (state.view === 'home' && window.__ZT_TV_MODE__ && typeof window.__ztTvFocusSelector === 'function') {
      try {
        var ae = document.activeElement;
        if (!ae || ae === document.body || ae.id === 'homeRefreshBtn') {
          if (box.querySelector('.mg-cchip')) window.__ztTvFocusSelector('#categoryGrid .mg-cchip');
        }
      } catch (e) {}
    }
  }

  function platChipHtml(platform, card) {
    var key = card.catKey || extractCatKey(card.id);
    return '<button type="button" class="mg-cchip mg-platchip" data-plat="' + esc(platform) + '" data-key="' +
      esc(key) + '">' + esc(card.title || '') + '</button>';
  }

  function mgPickZoneChip(pid, gi, idx) {
    var mg = mgState();
    if (!mg.chipSelC) mg.chipSelC = {};
    var key = pid + '|' + Number(gi);
    var same = (mg.openC === key && mg.chipSelC[key] === Number(idx));
    if (!same && mg.openC !== key) mgSnapScroll();
    mg.chipSelC[key] = Number(idx);
    mg.lastSelC = { key: key, idx: Number(idx) };
    mg.openC = same ? '' : key;
    renderPlatformAcc();
    zkFocusZoneChip(pid, gi, idx);
    if (same) { mgRestoreScroll(window.__ztZoneScroll); return; }
    var keep = window.__ztZoneScroll;
    mgLoadSheets(pid, Number(gi), Number(idx)).then(function () {
      if (mg.openC === key) { renderPlatformAcc(); mgRestoreScroll(keep); }
    });
  }

  function mgZoneBack() {
    var mg = mgState();
    if (mg.openC) {
      mg.openC = '';
      renderPlatformAcc();
      mgRestoreScroll(window.__ztZoneScroll);
      return;
    }
    if (mg.lastSelC) {
      mg.lastSelC = null;
      renderPlatformAcc();
      mgRestoreScroll(window.__ztZoneScroll);
    }
  }

  function zkFocusZoneChip(pid, gi, idx) {
    if (!window.__ztTvFocusSelector) return;
    try {
      window.__ztTvFocusSelector('#categoryGrid .mg-cchip[data-plat="' + pid + '"][data-gi="' + gi + '"][data-idx="' + idx + '"]');
    } catch (e) {}
  }

  function mgOpenPlatChip(el) {
    var plat = el.getAttribute('data-plat');
    var key = el.getAttribute('data-key');
    var cards = state.cards[plat] || [];
    var card = cards.filter(function (c) { return (c.catKey || extractCatKey(c.id)) === key; })[0];
    if (card) openDetail(plat, card, { from: 'platform' });
  }

  function mgTogglePlat(pid) {
    if (pid) state.platform = pid;
    renderPlatformAcc();
  }

  function mgOpenPlatCard(el) {
    var plat = el.getAttribute('data-plat');
    var key = el.getAttribute('data-key');
    var cards = state.cards[plat] || [];
    var card = cards.filter(function (c) { return (c.catKey || extractCatKey(c.id)) === key; })[0];
    if (card) openDetail(plat, card, { from: 'platform' });
  }

  function mgOpenCard(el) {
    var key = el.getAttribute('data-mgkey');
    var mg = mgState();
    var hit = mg.cards[key];
    if (!hit) return;
    openDetail(hit.platform, hit.card, { from: hit.from || (key.indexOf('hotlist') === 0 ? 'hotlist' : 'toplist') });
  }

  function mgBindUI() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('[data-zkp],[data-zkc],[data-zkt],[data-zkback],[data-zkplayall],[data-zkbbplat],[data-zkmore],[data-zkrow],[data-zkretry]')) {
        e.preventDefault(); e.stopPropagation();
        zkHomeTreeClick(t);
        return;
      }
      if (t.closest('[data-zback]')) {
        e.preventDefault(); e.stopPropagation();
        mgZoneBack();
        return;
      }
      var zchip = t.closest('.mg-cchip');
      if (zchip) {
        e.preventDefault(); e.stopPropagation();
        if (zchip.classList.contains('mg-platchip')) { mgOpenPlatChip(zchip); return; }
        mgPickZoneChip(zchip.getAttribute('data-plat'), zchip.getAttribute('data-gi'), zchip.getAttribute('data-idx'));
        return;
      }
      var head = t.closest('.mg-cat-card');
      if (head) {
        e.preventDefault(); e.stopPropagation();
        mgToggle(head.getAttribute('data-mgcat'), head.getAttribute('data-plat') + '|' + head.getAttribute('data-gi'));
        return;
      }
      var chip = t.closest('.mg-chip');
      if (chip) {
        e.preventDefault(); e.stopPropagation();
        mgPickChip(chip.getAttribute('data-plat'), chip.getAttribute('data-gi'), chip.getAttribute('data-idx'));
        return;
      }
      var card = t.closest('.mg-card');
      if (card) {
        e.preventDefault(); e.stopPropagation();
        if (card.classList.contains('plat-card')) mgOpenPlatCard(card);
        else mgOpenCard(card);
        return;
      }
      var phead = t.closest('.plat-head');
      if (phead) {
        e.preventDefault(); e.stopPropagation();
        mgTogglePlat(phead.getAttribute('data-plat'));
        return;
      }
      if (t.closest('#mgTopRetry')) { e.preventDefault(); e.stopPropagation(); goToplist(true); return; }
      if (t.closest('#mgHotRetry')) { e.preventDefault(); e.stopPropagation(); goHotlist(true); return; }
      if (t.closest('#toplistRefreshBtn')) { e.preventDefault(); e.stopPropagation(); goToplist(true); return; }
      if (t.closest('#hotlistRefreshBtn')) { e.preventDefault(); e.stopPropagation(); goHotlist(true); return; }
    }, true);
  }

  /* ================= 张涛音乐 · 三端同步电脑版父子折叠分类树 & 跨平台可播音源（2026-12-28） ================= */
  var ZK_M_PLATS = [
    { id: 'kugou', label: '酷狗音乐分类', short: '酷狗', color: '#50b9ff' },
    { id: 'kuwo', label: '酷我音乐分类', short: '酷我', color: '#ffb648' },
    { id: 'fanqie', label: '番茄音乐分类', short: '番茄', color: '#ff7a59' },
    { id: 'qishui', label: '汽水音乐分类', short: '汽水', color: '#3fe0ad' },
    { id: 'babybus', label: '宝宝巴士', short: '宝宝巴士', color: '#ff9f43' }
  ];
  var ZK_M_PILL_COLORS = ['#4ade80', '#38bdf8', '#f472b6', '#fbbf24', '#a78bfa', '#2dd4bf', '#fb923c', '#f87171', '#60a5fa', '#c084fc', '#34d399', '#e879f9'];
  var ZK_M_CAT_LABELS = {
    douyin: '抖音热歌', jingdian: '经典老歌', shanggan: '伤感', dj: 'DJ', chezaidj: '车载DJ',
    yueyu: '粤语', minnan: '闽南语', yingwen: '英文', chunyin: '纯音乐', gufeng: '古风',
    qingge: '情歌', rock: '摇滚', folk: '民谣', rap: '说唱', erge: '儿歌',
    wangluo: '网络热歌', liuxing: '流行金曲', kuaishou: '快手热歌', xinshang: '新歌速递',
    huaijiu: '怀旧金曲', riwen: '日语', hanyu: '韩语', oumei: '欧美流行', taiyu: '泰语',
    guofeng: '国风戏腔', qingyin: '轻音乐', gangqin: '钢琴曲', dianyin: '电音', gudian: '古典音乐', jueshi: '爵士',
    zhiyu: '治愈', tianmi: '甜蜜情歌', lizhi: '励志', anjing: '安静舒缓', wenrou: '温柔女声', yansang: '烟嗓沙哑',
    manyao: '慢摇', bengdi: '蹦迪', wudiqu: '舞曲', laogedj: '老歌DJ',
    '80hou': '80后经典', '90hou': '90后回忆', '00hou': '00后热门', qingchen: '清晨醒脑', yewan: '深夜必听',
    zhumian: '助眠音乐', yundong: '运动健身', xuexi: '学习专注', lvxing: '旅行公路',
    hongge: '经典红歌', minge: '民族民歌', tongyao: '儿童童谣', xiqu: '戏曲精选'
  };
  var ZK_M_FQ_QS = [
    { title: '热门榜单', fq: ['sp:fq-top-1', 'douyin', 'wangluo', 'liuxing', 'xinshang', 'kuaishou'],
      qs: ['agg:agg-hot', 'agg:agg-new', 'agg:agg-dyhot', 'agg:agg-west', 'agg:agg-musician', 'douyin', 'wangluo', 'liuxing'] },
    { title: '语种', fq: ['yueyu', 'minnan', 'yingwen', 'riwen', 'hanyu', 'oumei', 'taiyu'],
      qs: ['yueyu', 'minnan', 'yingwen', 'riwen', 'hanyu', 'oumei', 'taiyu'] },
    { title: '风格流派', fq: ['gufeng', 'guofeng', 'rock', 'folk', 'rap', 'dianyin', 'qingyin', 'chunyin', 'gangqin', 'gudian', 'jueshi'],
      qs: ['gufeng', 'guofeng', 'rock', 'folk', 'rap', 'dianyin', 'qingyin', 'chunyin', 'gangqin', 'gudian', 'jueshi'] },
    { title: '心情情感', fq: ['shanggan', 'qingge', 'zhiyu', 'tianmi', 'lizhi', 'anjing', 'wenrou', 'huaijiu', 'yansang'],
      qs: ['shanggan', 'qingge', 'zhiyu', 'tianmi', 'lizhi', 'anjing', 'wenrou', 'huaijiu', 'yansang'] },
    { title: 'DJ车载', fq: ['dj', 'chezaidj', 'laogedj', 'manyao', 'bengdi', 'wudiqu'],
      qs: ['dj', 'chezaidj', 'laogedj', 'manyao', 'bengdi', 'wudiqu'] },
    { title: '场景年代', fq: ['jingdian', '80hou', '90hou', '00hou', 'qingchen', 'yewan', 'zhumian', 'yundong', 'xuexi', 'lvxing'],
      qs: ['jingdian', '80hou', '90hou', '00hou', 'qingchen', 'yewan', 'zhumian', 'yundong', 'xuexi', 'lvxing'] },
    { title: '儿童长辈', fq: ['erge', 'tongyao', 'hongge', 'minge', 'xiqu'],
      qs: ['erge', 'tongyao', 'hongge', 'minge', 'xiqu'] }
  ];
  var ZK_M_SP_TITLES = { 'fq-top-1': '番茄热歌榜', 'agg-hot': '热歌榜', 'agg-new': '新歌榜', 'agg-dyhot': '抖音热歌榜', 'agg-west': '欧美榜', 'agg-musician': '音乐人歌曲榜' };
  var ZK_M_BB_GROUPS = [
    { title: '经典儿歌', items: [
      ['热门儿歌', '宝宝巴士'], ['三字儿歌', '宝宝巴士 三字儿歌'], ['动物儿歌', '宝宝巴士 动物儿歌'],
      ['经典童谣', '宝宝巴士 童谣'], ['手指谣', '宝宝巴士 手指谣'], ['亲子互动', '宝宝巴士 亲子'],
      ['四季儿歌', '宝宝巴士 四季'], ['快乐律动', '宝宝巴士 律动'], ['节日儿歌', '宝宝巴士 节日'], ['晚安儿歌', '宝宝巴士 晚安儿歌']
    ] },
    { title: '好习惯养成', items: [
      ['好习惯精选', '宝宝巴士 好习惯'], ['刷牙洗漱', '宝宝巴士 刷牙'], ['上厕所', '宝宝巴士 上厕所'],
      ['自己吃饭', '宝宝巴士 吃饭'], ['早睡早起', '宝宝巴士 睡觉'], ['整理玩具', '宝宝巴士 整理'],
      ['礼貌用语', '宝宝巴士 礼貌'], ['讲卫生', '宝宝巴士 卫生'], ['健康身体', '宝宝巴士 健康']
    ] },
    { title: '安全常识', items: [
      ['交通安全', '宝宝巴士 交通安全'], ['消防安全', '宝宝巴士 消防'], ['防拐防骗', '宝宝巴士 防拐'],
      ['居家安全', '宝宝巴士 居家安全'], ['防溺水', '宝宝巴士 防溺水'], ['饮食安全', '宝宝巴士 食品安全'],
      ['户外安全', '宝宝巴士 户外安全'], ['地震逃生', '宝宝巴士 地震'], ['自我保护', '宝宝巴士 自我保护']
    ] },
    { title: '启蒙认知', items: [
      ['数字启蒙', '宝宝巴士 数字'], ['颜色认知', '宝宝巴士 颜色'], ['形状认知', '宝宝巴士 形状'],
      ['拼音学习', '宝宝巴士 拼音'], ['识字汉字', '宝宝巴士 汉字'], ['字母ABC', '宝宝巴士 字母'],
      ['职业认知', '宝宝巴士 职业'], ['交通工具', '宝宝巴士 交通工具'], ['数学启蒙', '宝宝巴士 数学']
    ] },
    { title: '国学古诗', items: [
      ['三字经', '宝宝巴士 三字经'], ['弟子规', '宝宝巴士 弟子规'], ['唐诗三百', '宝宝巴士 唐诗'],
      ['古诗词', '宝宝巴士 古诗词'], ['千字文', '宝宝巴士 千字文'], ['成语故事', '宝宝巴士 成语故事'],
      ['声律启蒙', '宝宝巴士 声律启蒙'], ['笠翁对韵', '宝宝巴士 笠翁对韵']
    ] },
    { title: '英文儿歌', items: [
      ['英文精选', '宝宝巴士 英文儿歌'], ['字母歌ABC', '宝宝巴士 字母歌'], ['英语启蒙', '宝宝巴士 英语启蒙'],
      ['磨耳朵', '宝宝巴士 磨耳朵'], ['Baby Shark', '宝宝巴士 Baby Shark'], ['英文童谣', '宝宝巴士 英文童谣'],
      ['超级宝贝JoJo', '超级宝贝JoJo'], ['双语认知', '宝宝巴士 双语儿歌']
    ] },
    { title: '故事与恐龙', items: [
      ['睡前故事', '宝宝巴士 睡前故事'], ['恐龙世界', '宝宝巴士 恐龙'], ['童话故事', '宝宝巴士 童话故事'],
      ['寓言故事', '宝宝巴士 寓言故事'], ['啦咘啦哆警长', '安全警长啦咘啦哆'], ['猴子警长', '宝宝巴士 猴子警长'],
      ['西游记', '宝宝巴士 西游记'], ['神话传说', '宝宝巴士 神话故事'], ['侦探推理', '宝宝巴士 推理']
    ] }
  ];
  var ZK_M_BB_SRCS = [['kuwo', '酷我'], ['qishui', '汽水'], ['kugou', '酷狗'], ['fanqie', '番茄']];

  function zkHTState() {
    var mg = mgState();
    if (!mg.homeTree) {
      mg.homeTree = { openP: '', lastP: 'kuwo', openC: null, lastC: null, openTag: null, lastTag: null, bbSrc: 'kuwo', songs: {}, inflight: {} };
    }
    return mg.homeTree;
  }
  function zkPlatDef(pid) {
    for (var i = 0; i < ZK_M_PLATS.length; i++) if (ZK_M_PLATS[i].id === pid) return ZK_M_PLATS[i];
    return { id: pid, label: pid + '分类', short: pid, color: '#5a5a5a' };
  }
  function zkMakeFqQsGroups(pid) {
    var kind = pid === 'fanqie' ? 'fq' : 'qs';
    return ZK_M_FQ_QS.map(function (gd) {
      return {
        title: gd.title,
        tags: (gd[kind] || []).map(function (k) {
          if (k.indexOf('sp:') === 0 || k.indexOf('agg:') === 0) {
            var sid = k.slice(k.indexOf(':') + 1);
            return { id: sid, songId: sid, title: ZK_M_SP_TITLES[sid] || sid, isList: 1 };
          }
          var cid = 'zkcat::' + pid + '::' + k;
          return { id: cid, songId: cid, title: ZK_M_CAT_LABELS[k] || k, isList: 1 };
        })
      };
    });
  }
  function zkBabyGroups() {
    return ZK_M_BB_GROUPS.map(function (g, gi) {
      return {
        title: g.title,
        tags: g.items.map(function (it, ti) { return { id: 'bb::' + gi + '_' + ti, title: it[0], kw: it[1] }; })
      };
    });
  }
  function zkGetGroups(pid) {
    var mg = mgState();
    if (pid === 'babybus') return zkBabyGroups();
    if (pid === 'fanqie' || pid === 'qishui') return zkMakeFqQsGroups(pid);
    if (mg.kwKgCats && mg.kwKgCats[pid] && mg.kwKgCats[pid].length) return mg.kwKgCats[pid];
    var wn = pid === 'kuwo' ? 4 : 3;
    var out = [];
    for (var i = 0; i < wn; i++) {
      out.push({ title: i === 0 ? '热门分类' : '分类加载中 ' + i, warm: 1, tags: [] });
    }
    return out;
  }
  function zkLoadKwKg(force) {
    var mg = mgState();
    if (!mg.kwKgCats) mg.kwKgCats = {};
    ['kuwo', 'kugou'].forEach(function (pid) {
      var plugin = state.plugins[pid];
      if (!plugin || typeof plugin.getRecommendSheetTags !== 'function') return;
      if (!force && mg.kwKgCats[pid] && mg.kwKgCats[pid].length) return;
      Promise.resolve().then(function () { return plugin.getRecommendSheetTags(); }).then(function (r) {
        var gs = (r && Array.isArray(r.data)) ? r.data : [];
        var groups = [];
        gs.forEach(function (g) {
          var items = (g && Array.isArray(g.data)) ? g.data.filter(function (t) { return t && t.title; }).map(function (t) {
            return { id: String(t.id != null ? t.id : t.title), title: String(t.title), digest: String(t.digest || '') };
          }) : [];
          if (items.length) groups.push({ title: String(g.title || '分类'), tags: items });
        });
        if (groups.length) {
          mg.kwKgCats[pid] = groups;
          if (state.view === 'home') zkRenderHomeTree(true);
        }
      }).catch(function () {});
    });
  }
  function zkCssTint(hex, a) {
    var h = String(hex || '#4ade80').replace('#', '');
    var r = parseInt(h.slice(0, 2), 16) || 74, g = parseInt(h.slice(2, 4), 16) || 222, b = parseInt(h.slice(4, 6), 16) || 128;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }
  function zkBtnStyle(color, on) {
    if (on) return 'border-color:' + color + ';background:' + color + ';color:#10181d;';
    return 'border-color:' + color + ';color:' + color + ';background:' + zkCssTint(color, 0.10) + ';';
  }

  /* ---------- 跨平台可播音源匹配（番茄/汽水自动用酷我/酷我可播 MP3） ---------- */
  var ZK_ALT_LS_KEY = 'ztAltTrackMapV2';
  var zkAltMem = null, zkAltSaveTm = null;
  function zkAltStore() {
    if (zkAltMem) return zkAltMem;
    try { zkAltMem = JSON.parse(localStorage.getItem(ZK_ALT_LS_KEY) || '{}') || {}; } catch (e) { zkAltMem = {}; }
    return zkAltMem;
  }
  function zkAltPut(key, track) {
    var st = zkAltStore();
    try {
      st[key] = JSON.parse(JSON.stringify(track));
    } catch (e) { return; }
    var keys = Object.keys(st);
    if (keys.length > 450) { for (var i = 0; i < keys.length - 350; i++) delete st[keys[i]]; }
    if (zkAltSaveTm) clearTimeout(zkAltSaveTm);
    zkAltSaveTm = setTimeout(function () {
      try { localStorage.setItem(ZK_ALT_LS_KEY, JSON.stringify(zkAltStore())); }
      catch (e) { try { localStorage.removeItem(ZK_ALT_LS_KEY); } catch (e2) {} }
    }, 900);
  }
  function zkAltDel(key) {
    var st = zkAltStore();
    delete st[key];
    try { localStorage.setItem(ZK_ALT_LS_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function zkTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, ms); })]);
  }
  function zkCleanT(t) {
    var s = String(t || '').replace(/[（(][^)）]*[)）]/g, '').replace(/[【\[][^】\]]*[】\]]/g, '').replace(/\s+/g, ' ').trim();
    return s || String(t || '').trim();
  }
  function zkAToks(a) { return String(a || '').split(/[\/、,，&\s]+/).filter(Boolean); }
  function zkDurSec(d) {
    d = Number(d || 0);
    if (!d) return 0;
    return d > 5000 ? d / 1000 : d;
  }
  function zkScoreAlt(m, c) {
    if (!c || c.id == null || !c.title) return -100;
    var t0 = zkCleanT(m.title), t1 = zkCleanT(c.title);
    var origT = String(m.title || '').trim(), candT = String(c.title || '').trim();
    var s = 0;
    var aT = zkAToks(m.artist), cT = zkAToks(c.artist);
    if (aT.length) {
      var hit = false;
      for (var i = 0; i < aT.length && !hit; i++) {
        for (var j = 0; j < cT.length; j++) {
          if (cT[j].indexOf(aT[i]) >= 0 || aT[i].indexOf(cT[j]) >= 0) { hit = true; break; }
        }
      }
      if (hit) s += 50;
    } else s += 20;
    if (candT === origT) s += 30;
    else if (t1 && t0 && (t1 === t0 || t1.indexOf(t0) >= 0 || t0.indexOf(t1) >= 0)) s += 20;
    var dm = zkDurSec(m.duration), dc = zkDurSec(c.duration);
    if (dm && dc) {
      var diff = Math.abs(dm - dc);
      if (diff <= 5) s += 40;
      else if (diff <= 15) s += 15;
      else if (diff > 30) s -= 30;
    }
    return s;
  }
  function zkSearchAltOn(plat, m) {
    var pl = state.plugins[plat];
    if (!pl || typeof pl.search !== 'function') return Promise.resolve([]);
    var a0 = zkAToks(m.artist)[0] || '';
    var kw = (zkCleanT(m.title) + ' ' + a0).trim();
    return zkTimeout(Promise.resolve().then(function () { return pl.search(kw, 1, 'music'); }), 7000).then(function (r) {
      var arr = (r && (r.musicList || r.data)) || [];
      return arr.map(function (c) { return { c: c, s: zkScoreAlt(m, c) }; })
        .filter(function (x) { return x.s >= 45; }).sort(function (a, b) { return b.s - a.s; })
        .map(function (x) { x.c.platform = plat; return x.c; });
    }).catch(function () { return []; });
  }
  function zkMediaUrlOf(plat, track) {
    var pl = state.plugins[plat];
    if (!pl || typeof pl.getMediaSource !== 'function') return Promise.resolve(null);
    return zkTimeout(Promise.resolve().then(function () { return pl.getMediaSource(track, 'standard', 'music'); }), 4500).then(function (ms) {
      var u = typeof ms === 'string' ? ms : (ms && ms.url);
      if (!u) return null;
      return { url: u, quality: 'standard', size: (ms && ms.size) || 0, headers: (ms && ms.headers) || null };
    }).catch(function () { return null; });
  }
  function zkFindAltTrack(m) {
    var pick = function (list, plat) {
      var top = list.slice(0, 4);
      if (!top.length) return Promise.resolve(null);
      return Promise.any(top.map(function (alt) {
        return zkMediaUrlOf(plat, alt).then(function (u) { if (u && u.url) return alt; throw new Error('no'); });
      })).then(function (alt) { return alt; }).catch(function () { return null; });
    };
    return Promise.all([zkSearchAltOn('kuwo', m), zkSearchAltOn('kugou', m)]).then(function (both) {
      return pick(both[0], 'kuwo').then(function (a1) {
        if (a1) return a1;
        return pick(both[1], 'kugou');
      });
    });
  }
  var zkAltTrackInflight = {};
  function zkEnsureAltTrack(m) {
    var key = m.platform + '|' + m.id;
    var st = zkAltStore();
    if (st[key]) return Promise.resolve(st[key]);
    if (zkAltTrackInflight[key]) return zkAltTrackInflight[key];
    var p = zkFindAltTrack(m).then(function (alt) {
      delete zkAltTrackInflight[key];
      if (alt) zkAltPut(key, alt);
      return alt;
    }, function () { delete zkAltTrackInflight[key]; return null; });
    zkAltTrackInflight[key] = p;
    return p;
  }
  var zkAltMediaInflight = {};
  function zkResolveAltMedia(m) {
    var key = m.platform + '|' + m.id;
    if (zkAltMediaInflight[key]) return zkAltMediaInflight[key];
    function fetchUrl(alt) { return zkMediaUrlOf(alt.platform || 'kuwo', alt); }
    var p = zkEnsureAltTrack(m).then(function (alt) {
      if (!alt) return null;
      return fetchUrl(alt).then(function (r) {
        if (r && r.url) return r;
        zkAltDel(key);
        delete zkAltStore()[key];
        return zkFindAltTrack(m).then(function (fresh) { return fresh ? fetchUrl(fresh) : null; }).then(function (r2) {
          if (r2 && r2.url) zkAltPut(key, fresh);
          return r2;
        });
      });
    });
    zkAltMediaInflight[key] = p;
    p.then(function () { setTimeout(function () { delete zkAltMediaInflight[key]; }, 120000); }, function () { delete zkAltMediaInflight[key]; });
    return p;
  }
  var zkWarmQ = [], zkWarmSet = {}, zkWarmBusy = false;
  function zkPreWarmAlt(list) {
    try {
      var st = zkAltStore();
      (list || []).forEach(function (m) {
        if (!m || m.id == null || (m.platform !== 'fanqie' && m.platform !== 'qishui')) return;
        var k = m.platform + '|' + m.id;
        if (st[k] || zkWarmSet[k]) return;
        zkWarmSet[k] = 1;
        zkWarmQ.push(m);
      });
      if (zkWarmQ.length > 80) zkWarmQ = zkWarmQ.slice(0, 80);
      if (!zkWarmBusy) zkWarmNext();
    } catch (e) {}
  }
  function zkWarmNext() {
    zkWarmBusy = true;
    var m = zkWarmQ.shift();
    if (!m) { zkWarmBusy = false; return; }
    var k = m.platform + '|' + m.id;
    zkEnsureAltTrack(m).then(function () { delete zkWarmSet[k]; setTimeout(zkWarmNext, 200); }, function () { delete zkWarmSet[k]; setTimeout(zkWarmNext, 500); });
  }

  /* ---------- 分类小类直接拉歌曲列表 ---------- */
  function zkCsKey(pid, gi, ti, tag, srcPlat) {
    return pid + '|' + gi + '|' + ti + '|' + (srcPlat || '') + '|' + (tag.songId || tag.kw || tag.id);
  }
  function zkIsBbArtist(a) {
    a = String(a || '');
    return a.indexOf('宝宝巴士') >= 0 || a.indexOf('JoJo') >= 0 || a.indexOf('啦咘啦哆') >= 0 || a.indexOf('奇奇妙妙') >= 0;
  }
  function zkNeedTagSongs(pid, gi, ti, page, append, srcOverride) {
    var ht = zkHTState();
    var groups = zkGetGroups(pid);
    var g = groups[Number(gi)];
    var tag = g && g.tags ? g.tags[Number(ti)] : null;
    if (!tag) return Promise.resolve();
    var srcPlat = pid === 'babybus' ? (srcOverride || ht.bbSrc || 'kuwo') : pid;
    var skey = zkCsKey(pid, gi, ti, tag, srcPlat);
    var prev = ht.songs[skey];
    if (prev && prev.loading) return Promise.resolve();
    if (!append) { ht.songs[skey] = { loading: true, items: [], page: 0, isEnd: false }; }
    else { prev.loading = true; ht.songs[skey] = prev; }
    if (state.view === 'home') zkRenderHomeTree(true);
    var job;
    if (pid === 'babybus') {
      var basePg = page * 3 - 2;
      job = Promise.all([0, 1, 2].map(function (off) {
        return zkTimeout(Promise.resolve().then(function () { return state.plugins[srcPlat].search(tag.kw, basePg + off, 'music'); }), 9000).catch(function () { return null; });
      })).then(function (rs) {
        var raw = [], seen = {};
        rs.forEach(function (r) {
          var arr = normalizeSongs((r && (r.data || r.musicList)) || [], srcPlat);
          arr.forEach(function (m) {
            m.platform = srcPlat;
            var id = String(m.id);
            if (seen[id] || m.version === 'MV视频') return;
            seen[id] = 1;
            raw.push(m);
          });
        });
        var bbOnly = raw.filter(function (m) { return zkIsBbArtist(m.artist); });
        var list = bbOnly.length >= 10 ? bbOnly : raw.slice(0, 30);
        var isEnd = rs.every(function (r) { var a = (r && (r.data || r.musicList)) || []; return a.length < 20; });
        return { list: list, isEnd: isEnd };
      });
    } else if (pid === 'kuwo' || pid === 'kugou') {
      var kw = String(tag.title || tag.digest || '').replace(/专区$/, '').trim();
      job = Promise.resolve().then(function () { return state.plugins[pid].search(kw, page, 'music'); }).then(function (r) {
        var arr = (r && (r.data || r.musicList)) || [];
        var list = normalizeSongs(arr, pid).filter(function (m) { m.platform = pid; return m.version !== 'MV视频'; });
        var isEnd = (r && typeof r.isEnd === 'boolean') ? r.isEnd : (arr.length < 15);
        return { list: list, isEnd: isEnd };
      });
    } else {
      var known15 = { douyin: 1, jingdian: 1, shanggan: 1, dj: 1, chezaidj: 1, yueyu: 1, minnan: 1, yingwen: 1, chunyin: 1, gufeng: 1, qingge: 1, rock: 1, folk: 1, rap: 1, erge: 1 };
      var sid0 = String(tag.songId || tag.id || '');
      var useSheet = sid0.indexOf('zkcat::') !== 0 || !!known15[sid0.split('::')[2]];
      var doSearch = function () {
        return zkTimeout(Promise.resolve().then(function () { return state.plugins[pid].search(tag.title, page, 'music'); }), 10000).then(function (r) {
          var arr = (r && (r.musicList || r.data)) || [];
          var list = normalizeSongs(arr, pid).filter(function (m) { m.platform = pid; return m.version !== 'MV视频' && (m.title || m.artist); });
          return { list: list, isEnd: arr.length < 10 };
        });
      };
      var doSheet = function () {
        return zkTimeout(Promise.resolve().then(function () {
          return state.plugins[pid].getTopListDetail({ id: tag.songId || tag.id, platform: pid, title: tag.title, artwork: '' }, page);
        }), 12000).then(function (r) {
          var arr = (r && (r.musicList || r.data)) || [];
          var list = normalizeSongs(arr, pid).filter(function (m) { m.platform = pid; return m.version !== 'MV视频' && (m.title || m.artist); });
          return { list: list, isEnd: (r && typeof r.isEnd === 'boolean') ? r.isEnd : true };
        });
      };
      job = useSheet ? doSheet().then(function (res) { return (res.list && res.list.length >= 3) ? res : doSearch(); }, doSearch) : doSearch();
    }
    return job.then(function (res) {
      var old = ht.songs[skey] || { items: [], page: 0 };
      var base = (append && old.items) ? old.items.slice() : [];
      var seen2 = {};
      base.forEach(function (it) { seen2[String(it.platform) + '|' + String(it.id)] = 1; });
      var added = 0;
      res.list.forEach(function (it) {
        var k = String(it.platform) + '|' + String(it.id);
        if (seen2[k]) return;
        seen2[k] = 1; added++; base.push(it);
      });
      ht.songs[skey] = { loading: false, items: base, page: page, isEnd: !!(res.isEnd || (append && added === 0)), err: base.length === 0 };
      if (state.view === 'home') zkRenderHomeTree(true);
      if (srcPlat === 'fanqie' || srcPlat === 'qishui') zkPreWarmAlt(base.slice(0, 40));
    }).catch(function () {
      var old2 = ht.songs[skey] || { items: [] };
      ht.songs[skey] = { loading: false, items: old2.items || [], page: old2.page || 0, isEnd: false, err: !(old2.items && old2.items.length) };
      if (state.view === 'home') zkRenderHomeTree(true);
    });
  }

  /* ---------- 渲染 ---------- */
  function zkCurPlayingState(s) {
    var curS = state.queue[state.queuePos];
    var isCur = !!(curS && s && curS.id === s.id && curS.platform === s.platform && audio.src);
    if (!isCur) isCur = !!(s && state.currentSongId != null && String(s.id) === String(state.currentSongId) && curS && curS.platform === s.platform);
    return { cur: isCur, playing: isCur && !audio.paused };
  }
  function zkBarsHtml() { return '<span class="zt-bars"><i></i><i></i></span>'; }
  function zkRowsHtml(items) {
    return items.map(function (s, i) {
      var st = zkCurPlayingState(s);
      var art = safeArt(s.artwork);
      var pm = PLATFORM_MAP[s.platform] || { short: s.platform, id: s.platform };
      var sub = (s.artist || '未知歌手');
      var dur = zkDurSec(s.duration);
      if (dur > 0) sub += ' · ' + fmt(dur);
      return '<div class="song-item zk-srow' + (st.cur ? ' playing' : '') + '" data-zkrow="' + i + '" data-zkf="row' + i + '" data-sid="' + esc(s.id) + '">' +
        '<div class="song-index">' + (i + 1) + '</div>' +
        (art ? '<img class="song-cover" loading="lazy" src="' + esc(art) + '" alt="">' : '<div class="song-cover">♪</div>') +
        '<div class="song-main"><div class="song-title">' + esc(s.title) + '</div><div class="song-sub">' + esc(sub) + '</div></div>' +
        '<button type="button" class="play-dot' + (st.playing ? ' is-playing-bars' : '') + '" title="播放/暂停">' + (st.playing ? zkBarsHtml() : '▶') + '</button>' +
        '<span class="source-badge ' + esc(pm.id || s.platform) + '">' + esc(pm.short || s.platform) + '</span>' +
      '</div>';
    }).join('');
  }
  function zkSongsPanelHtml(pid, gi, ti, tag) {
    var ht = zkHTState();
    var srcPlat = pid === 'babybus' ? (ht.bbSrc || 'kuwo') : pid;
    var skey = zkCsKey(pid, gi, ti, tag, srcPlat);
    var st = ht.songs[skey];
    var html = '<div class="zk-song-panel" id="zkMobileSongPanel">';
    if (pid === 'babybus') {
      var srcBtns = ZK_M_BB_SRCS.map(function (pr) {
        var on = srcPlat === pr[0];
        return '<button type="button" class="zk-bbsrc-btn' + (on ? ' on' : '') + '" data-zkbbplat="' + pr[0] + '" data-zkf="bbsrc' + pr[0] + '">' + pr[1] + '</button>';
      }).join('');
      html += '<div class="zk-bbsrc-bar"><span class="zk-bbsrc-lbl">音源切换</span>' + srcBtns + '<span class="zk-bbsrc-tip">已优先筛选宝宝巴士官方作品</span></div>';
    }
    if (!st || (st.loading && !st.items.length)) {
      html += '<div class="rec-loading"><span class="spinner"></span>正在加载「' + esc(tag.title) + '」歌曲…</div></div>';
      return html;
    }
    if (!st.items.length) {
      html += '<div class="rec-loading">这个分类暂时没有取到歌曲，点下面按钮重试</div><div class="zk-more-row"><button type="button" class="zk-more-btn" data-zkretry="1" data-zkf="retry">重新加载</button></div></div>';
      return html;
    }
    var curInfo = state.queueContext && state.queueContext.key === ('hometree:' + skey);
    html += '<div class="zk-sp-head"><span class="zk-sp-dot"></span><span class="zk-sp-title">「' + esc(tag.title) + '」' + (pid === 'babybus' ? '内容' : '歌曲') + ' ' + st.items.length + ' 首</span>' +
      '<button type="button" class="zk-playall-btn" data-zkplayall="1" data-zkf="playall">' + (curInfo && !audio.paused ? '❚❚ 正在播放' : '▶ 播放全部') + '</button></div>';
    html += '<div class="song-list zk-song-list">' + zkRowsHtml(st.items) + '</div>';
    if (st.loading) html += '<div class="zk-more-row">正在加载下一批…</div>';
    else if (!st.isEnd) html += '<div class="zk-more-row"><button type="button" class="zk-more-btn" data-zkmore="1" data-zkf="more">加载更多（下一批）</button></div>';
    html += '</div>';
    return html;
  }
  function zkRenderHomeTree(keepState) {
    var box = $('categoryGrid');
    if (!box) return;
    var mainEl = $('main');
    var prevScroll = mainEl ? mainEl.scrollTop : 0;
    var focusKey = null;
    try { if (document.activeElement && box.contains(document.activeElement)) focusKey = document.activeElement.getAttribute('data-zkf'); } catch (e) {}

    box.className = 'rec-body zk-ht-box';
    var ht = zkHTState();
    if (!ht.inited) { ht.inited = true; zkLoadKwKg(false); }

    var groupsP = ht.openP ? zkGetGroups(ht.openP) : [];
    var openGroup = (ht.openP && ht.openC != null) ? groupsP[Number(ht.openC)] : null;
    var selTag = (openGroup && ht.openTag != null) ? (openGroup.tags[Number(ht.openTag)] || null) : null;

    // 顶部位置提示 + 逐级返回条（点哪里提示哪里，无固定“排行榜”前缀）
    var barHtml = '';
    if (ht.openP) {
      var pd = zkPlatDef(ht.openP);
      var whereTxt = pd.label;
      var backTxt = '‹ 返回 平台分类';
      if (openGroup) {
        whereTxt = pd.label + ' › ' + openGroup.title;
        backTxt = '‹ 返回 ' + pd.label;
      }
      if (selTag) {
        whereTxt = whereTxt + ' › ' + selTag.title;
        backTxt = '‹ 返回 ' + openGroup.title;
      }
      barHtml = '<div class="mg-zonebar zk-posbar"><button type="button" class="mg-zoneback" data-zkback="1" data-zkf="backbtn">' + esc(backTxt) + '</button>' +
        '<span class="mg-zonewhere">' + esc(whereTxt) + '</span></div>';
    }

    var html = barHtml;
    ZK_M_PLATS.forEach(function (pd) {
      var pid = pd.id;
      var pOpen = ht.openP === pid;
      var pHi = pOpen || (!ht.openP && ht.lastP === pid);
      var gs = pOpen ? groupsP : [];
      var countTxt = '';
      if (pOpen) countTxt = gs.length + ' 个子类';
      else {
        if (pid === 'fanqie' || pid === 'qishui') countTxt = ZK_M_FQ_QS.length + ' 个子类';
        else if (pid === 'babybus') countTxt = '7 个子类';
        else countTxt = '6~7 个子类';
      }
      html += '<section class="zk-pwrap' + (pOpen ? ' open' : '') + '" data-pid="' + pid + '">';
      html += '<button type="button" class="zk-phead' + (pHi ? ' hi' : '') + '" data-zkp="' + pid + '" data-zkf="p_' + pid + '" style="--pc:' + pd.color + '">' +
        '<span class="zk-pdot" style="background:' + pd.color + '"></span>' +
        '<span class="zk-pname">' + esc(pd.label) + '</span>' +
        '<span class="zk-pcnt">' + esc(countTxt) + '</span>' +
        '<span class="zk-pcaret">' + (pOpen ? '▾' : '▸') + '</span></button>';
      if (pOpen) {
        var childBtns = gs.map(function (g, gi) {
          var on = (ht.openC === gi) || (ht.openC == null && ht.lastC === gi && ht.lastP === pid);
          var c = ZK_M_PILL_COLORS[gi % ZK_M_PILL_COLORS.length];
          return '<button type="button" class="zk-cbtn' + (on ? ' on' : '') + '" style="' + zkBtnStyle(c, on) + '" data-zkc="' + gi + '" data-zkf="c_' + pid + '_' + gi + '">' + esc(g.title) + '</button>';
        }).join('');
        html += '<div class="zk-cbody"><div class="zk-crow">' + (childBtns || '<span class="zk-muted">子类加载中…</span>') + '</div>';
        if (openGroup && ht.openC != null) {
          var tBtns = openGroup.tags.map(function (t, ti) {
            var on = (ht.openTag === ti) || (ht.openTag == null && ht.lastTag === ti);
            var c = ZK_M_PILL_COLORS[(ti + 3) % ZK_M_PILL_COLORS.length];
            return '<button type="button" class="zk-tbtn' + (on ? ' on' : '') + '" style="' + zkBtnStyle(c, on) + '" data-zkt="' + ti + '" data-zkf="t_' + pid + '_' + ht.openC + '_' + ti + '">' + esc(t.title) + '</button>';
          }).join('');
          html += '<div class="zk-twrap"><div class="zk-trow">' + tBtns + '</div>';
          if (selTag) html += zkSongsPanelHtml(pid, Number(ht.openC), Number(ht.openTag), selTag);
          html += '</div>';
        }
        html += '</div>';
      }
      html += '</section>';
    });
    box.innerHTML = html;
    if (mainEl) mainEl.scrollTop = prevScroll;

    // 电视端保持焦点不丢
    if (window.__ZT_TV_MODE__ && focusKey) {
      try {
        var nextEl = box.querySelector('[data-zkf="' + focusKey + '"]');
        if (nextEl && typeof window.__ztTvFocusSelector === 'function') {
          var zkf = nextEl.getAttribute('data-zkf');
          window.__ztTvFocusSelector('#categoryGrid [data-zkf="' + zkf + '"]');
        } else if (nextEl) nextEl.focus();
      } catch (e) {}
    }
  }

  function zkSnapScrollNow() {
    try { window.__ztHomeTreeScroll = $('main').scrollTop; } catch (e) {}
  }
  function zkRestoreHomeScroll() {
    try { mgRestoreScroll(window.__ztHomeTreeScroll); } catch (e) { try { $('main').scrollTop = window.__ztHomeTreeScroll || 0; } catch (e2) {} }
  }

  function zkHomeTreeBack() {
    var ht = zkHTState();
    if (ht.openTag != null) {
      zkSnapScrollNow();
      ht.openTag = null;
      zkRenderHomeTree(true);
      zkRestoreHomeScroll();
      return true;
    }
    if (ht.openC != null) {
      zkSnapScrollNow();
      ht.openC = null;
      zkRenderHomeTree(true);
      zkRestoreHomeScroll();
      return true;
    }
    if (ht.openP) {
      zkSnapScrollNow();
      ht.openP = '';
      zkRenderHomeTree(true);
      zkRestoreHomeScroll();
      return true;
    }
    return false;
  }

  function zkOpenHomeTag(pid, gi, ti) {
    var ht = zkHTState();
    ht.lastTag = ti;
    if (ht.openTag === ti) {
      // 已选中的小类再点不收起塌掉，缺歌时补拉
      var tag0 = zkGetGroups(pid)[gi] && zkGetGroups(pid)[gi].tags[ti];
      var skey0 = tag0 ? zkCsKey(pid, gi, ti, tag0, pid === 'babybus' ? ht.bbSrc : pid) : '';
      if (skey0 && !ht.songs[skey0]) zkNeedTagSongs(pid, gi, ti, 1, false);
      return;
    }
    zkSnapScrollNow();
    ht.openTag = ti;
    zkRenderHomeTree(true);
    zkRestoreHomeScroll();
    zkNeedTagSongs(pid, gi, ti, 1, false);
  }

  function zkToggleCurAudio() {
    if (audio.paused) {
      audio.play().then(function () { updatePlayIcon('playing'); markPlaying(); saveLastPlay(true); }).catch(function () {});
    } else {
      audio.pause();
      markPlaying();
      saveLastPlay(true);
    }
  }

  function zkHomeTreeClick(t) {
    var ht = zkHTState();
    var zk;
    if (t.closest('[data-zkback]')) {
      zkHomeTreeBack();
      return;
    }
    zk = t.closest('[data-zkp]');
    if (zk) {
      var pid = zk.getAttribute('data-zkp');
      zkSnapScrollNow();
      if (ht.openP === pid) {
        // 收起当前父类的子类，保留路径内选中高亮
        ht.openP = '';
      } else {
        ht.openP = pid;
        ht.lastP = pid;
        ht.openC = null;
        ht.openTag = null;
        ht.lastC = null;
        ht.lastTag = null;
      }
      zkRenderHomeTree(true);
      zkRestoreHomeScroll();
      return;
    }
    zk = t.closest('[data-zkc]');
    if (zk) {
      var gi = Number(zk.getAttribute('data-zkc'));
      if (!ht.openP) return;
      zkSnapScrollNow();
      ht.lastC = gi; ht.lastP = ht.openP; ht.lastTag = null;
      ht.openC = gi;
      ht.openTag = null;
      zkRenderHomeTree(true);
      zkRestoreHomeScroll();
      return;
    }
    zk = t.closest('[data-zkt]');
    if (zk) {
      var ti = Number(zk.getAttribute('data-zkt'));
      if (!ht.openP || ht.openC == null) return;
      zkOpenHomeTag(ht.openP, Number(ht.openC), ti);
      return;
    }
    zk = t.closest('[data-zkbbplat]');
    if (zk) {
      var bp = zk.getAttribute('data-zkbbplat');
      if (ht.bbSrc !== bp) {
        ht.bbSrc = bp;
        if (ht.openP === 'babybus' && ht.openC != null && ht.openTag != null) zkNeedTagSongs('babybus', Number(ht.openC), Number(ht.openTag), 1, false, bp);
      }
      return;
    }
    if (t.closest('[data-zkplayall]')) {
      if (!ht.openP || ht.openC == null || ht.openTag == null) return;
      var g1 = zkGetGroups(ht.openP)[Number(ht.openC)];
      var tag1 = g1 && g1.tags[Number(ht.openTag)];
      if (!tag1) return;
      var skey1 = zkCsKey(ht.openP, Number(ht.openC), Number(ht.openTag), tag1, ht.openP === 'babybus' ? ht.bbSrc : ht.openP);
      var st1 = ht.songs[skey1];
      if (st1 && st1.items && st1.items.length) {
        if (state.queueContext && state.queueContext.key === 'hometree:' + skey1 && audio.src) { zkToggleCurAudio(); return; }
        playQueueFromList(st1.items, 0, 'detail', 'hometree:' + skey1, tag1.title);
      }
      return;
    }
    if (t.closest('[data-zkmore]')) {
      if (!ht.openP || ht.openC == null || ht.openTag == null) return;
      var g2 = zkGetGroups(ht.openP)[Number(ht.openC)];
      var tag2 = g2 && g2.tags[Number(ht.openTag)];
      if (!tag2) return;
      var skey2 = zkCsKey(ht.openP, Number(ht.openC), Number(ht.openTag), tag2, ht.openP === 'babybus' ? ht.bbSrc : ht.openP);
      var st2 = ht.songs[skey2];
      var nextPg = ((st2 && st2.page) || 1) + 1;
      zkNeedTagSongs(ht.openP, Number(ht.openC), Number(ht.openTag), nextPg, true);
      return;
    }
    if (t.closest('[data-zkretry]')) {
      if (!ht.openP || ht.openC == null || ht.openTag == null) return;
      zkNeedTagSongs(ht.openP, Number(ht.openC), Number(ht.openTag), 1, false);
      return;
    }
    zk = t.closest('[data-zkrow]');
    if (zk) {
      if (!ht.openP || ht.openC == null || ht.openTag == null) return;
      var g3 = zkGetGroups(ht.openP)[Number(ht.openC)];
      var tag3 = g3 && g3.tags[Number(ht.openTag)];
      if (!tag3) return;
      var skey3 = zkCsKey(ht.openP, Number(ht.openC), Number(ht.openTag), tag3, ht.openP === 'babybus' ? ht.bbSrc : ht.openP);
      var st3 = ht.songs[skey3];
      var rIdx = Number(zk.getAttribute('data-zkrow'));
      if (!st3 || !st3.items || !st3.items[rIdx]) return;
      var song = st3.items[rIdx];
      if (zkCurPlayingState(song).cur) { zkToggleCurAudio(); return; }
      playQueueFromList(st3.items, rIdx, 'detail', 'hometree:' + skey3, tag3.title);
    }
  }

  function zkReloadHomeTree() {
    var ht = zkHTState();
    zkLoadKwKg(true);
    ht.songs = {};
    if (ht.openP && ht.openC != null && ht.openTag != null) zkNeedTagSongs(ht.openP, Number(ht.openC), Number(ht.openTag), 1, false);
    else zkRenderHomeTree(true);
    toast('正在更新平台分类…');
  }

  renderPlatformAcc = zkRenderHomeTree;
  renderCategories = zkRenderHomeTree;

  function boot() {
    installNativeAdapter();
    initPlugins();
    state.favs = getFavs();
    state.favUpdated = Number(localStorage.getItem(FAV_TIME_KEY) || 0);
    bindAudio();
    bindUI();
    mgBindUI();
    renderPlatforms();
    renderStartPlatforms();
    renderQueueCount();
    renderAccount();
    setView('start');
    window.__ztDebug = {
      state: state, runAI: runAI, runSearch: runSearch, openDetail: openDetail,
      syncAccount: syncAccount, fetchAccountState: fetchAccountState, publishAccountState: publishAccountState,
      sha256Hex: sha256Hex, gzipEncode: gzipEncode, gzipDecode: gzipDecode, checkAppUpdate: checkAppUpdate,
      startVoiceInput: startVoiceInput, toggleFav: toggleFav, playIndex: playIndex,
      saveLastPlay: saveLastPlay, resumeLastPlay: resumeLastPlay,
      openQueueSheet: openQueueSheet, closeQueueSheet: closeQueueSheet, renderQueueSheet: renderQueueSheet,
      openLyrics: openLyrics, closeLyrics: closeLyrics, loadLyrics: loadLyrics, syncLyricTime: syncLyricTime
    };
    ensureCards(state.platform).catch(() => {});
    setTimeout(() => {
      ['kugou', 'fanqie', 'qishui'].forEach((p) => { ensureCards(p).catch(() => {}); });
    }, 900);
    // 进入软件直接显示主界面，并自动续播关闭前正在播放的歌曲和进度
    setTimeout(() => { try { setView('start'); resumeLastPlay(); } catch (e) {} }, 320);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { saveLastPlay(true); syncNowPlaying(true); }
    });
    window.addEventListener('pagehide', () => { saveLastPlay(true); });
    window.addEventListener('beforeunload', () => { saveLastPlay(true); });

    // 账号收藏定时同步 + 心跳刷新云端账号指针（ntfy 消息默认保留 12 小时）
    let beat = 0;
    setInterval(() => {
      beat++;
      if (document.visibilityState === 'hidden') return;
      const acct = getAcct();
      if (!acct) return;
      syncAccount(false).catch(() => {});
      if (beat % 12 === 0) {
        publishAccountState({ u: acct.u, h: acct.h, favs: getFavs(), favUpdated: state.favUpdated || Date.now() }).catch(() => {});
      }
    }, 25000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && getAcct()) syncAccount(false).catch(() => {});
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
