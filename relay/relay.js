/*
 * Solara Relay v2 —— 本机无头 Chrome 中转服务
 *
 * 原理：GD音乐台 API 被 Cloudflare 按 TLS 指纹拦截非浏览器客户端。
 * 本服务用本机 Chrome（真实浏览器指纹 + 可执行 CF 的 JS 挑战）代发请求，
 * 对外只暴露 http://localhost:8788 明文接口，供网页版与 C 版播放器调用。
 *
 * 接口：
 *   GET /ping                    → 服务与 CF 通过状态
 *   GET /api?types=search&...    → 透传上游（多节点自动故障转移 + 5 分钟内存缓存）
 *   GET /stream?id=..&source=..  → 音频流：磁盘缓存 + Range 断点（支持网页端拖动进度条）
 *
 * 启动：node relay.js   （首次自动过盾，profile 持久化在 ./chrome-profile）
 */

'use strict';

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { Readable } = require('node:stream');
const puppeteer = require('puppeteer-core');

const PORT = parseInt(process.env.PORT || '8788', 10);
// 官方主节点 + 国内/香港备用节点，逗号分隔，可用 API_BASE_URL 覆盖
const API_BASES = (process.env.API_BASE_URL ||
  'https://music-api.gdstudio.xyz/api.php,https://music-api-cn.gdstudio.xyz/api.php,https://music-api-hk.gdstudio.xyz/api.php')
  .split(',').map((s) => s.trim()).filter(Boolean);
let activeBase = 0; // 当前可用节点下标，故障时自动后移

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const AUDIO_CACHE_DIR = path.join(__dirname, 'audio-cache');
fs.mkdirSync(AUDIO_CACHE_DIR, { recursive: true });
const CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 音频缓存上限 2GB，LRU 淘汰

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')
    : null,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

let browser = null;
let page = null;
let ready = false;
let warming = null;

const cache = new Map(); // key -> { time, status, body }
const TTL_API = 5 * 60 * 1000;
const TTL_URL = 10 * 60 * 1000;

function sig() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function isJsonText(t) {
  t = (t || '').trim();
  return t.startsWith('[') || t.startsWith('{');
}

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('未找到 Chrome/Edge，可设置环境变量 CHROME_PATH 指定路径');
}

async function ensureBrowser() {
  if (browser && page && !page.isClosed()) return page;
  const exe = findChrome();
  let userDataDir = path.join(__dirname, 'chrome-profile');
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      console.log(`[relay] 启动浏览器: ${exe} (profile=${path.basename(userDataDir)}, 第${attempt + 1}次)`);
      browser = await puppeteer.launch({
        executablePath: exe,
        headless: 'new',
        userDataDir,
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-gpu',
          '--window-size=900,600',
        ],
      });
      break;
    } catch (e) {
      lastErr = e;
      console.log(`[relay] 浏览器启动失败: ${e.message}，清理单例锁后重试`);
      for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
        try { fs.rmSync(path.join(userDataDir, lock), { force: true }); } catch { /* ignore */ }
      }
      userDataDir = path.join(__dirname, `chrome-profile-${Date.now()}`);
    }
  }
  if (!browser) throw new Error(`浏览器启动失败: ${lastErr && lastErr.message}`);
  browser.on('disconnected', () => {
    console.log('[relay] 浏览器断开，将在下次请求时重启');
    browser = null;
    page = null;
    ready = false;
  });
  page = await browser.newPage();
  await page.setUserAgent(UA);
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  return page;
}

/* 浏览器上下文 fetch，返回 {status, text}
   带双层超时：页内 AbortSignal 12s + 外层 15s，避免个别请求把整个 relay API 管线卡死 */
async function browserFetchText(p, url) {
  const timer = new Promise((resolve) => setTimeout(() => resolve({ status: 0, text: 'relay fetch timeout' }), 15000));
  const call = p.evaluate(async (u) => {
    try {
      const r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
      return { status: r.status, text: await r.text() };
    } catch (e) {
      return { status: 0, text: String(e) };
    }
  }, url).catch((e) => ({ status: 0, text: String(e) }));
  return Promise.race([call, timer]);
}

/* 过盾探测：从当前节点开始逐个试；成功后把页面导航到 API 源，
   让后续 fetch 变成同源请求（cf_clearance 等同站 Cookie 才会被携带，避免间歇 403） */
async function warmUp() {
  if (ready) return true;
  if (warming) return warming;
  warming = (async () => {
    const p = await ensureBrowser();
    for (let round = 0; round < 10; round++) {
      for (let i = 0; i < API_BASES.length; i++) {
        const idx = (activeBase + i) % API_BASES.length;
        const probe = `${API_BASES[idx]}?types=search&source=netease&name=${encodeURIComponent('测试')}&count=1&pages=1&s=${sig()}`;
        try {
          const res = await browserFetchText(p, probe);
          if (res.status === 200 && isJsonText(res.text)) {
            activeBase = idx;
            // 关键：把页面切到 API 同源，之后所有请求自动带 Cookie
            try {
              const origin = new URL(API_BASES[idx]).origin;
              await p.goto(origin + '/favicon.ico', { timeout: 15000 }).catch(() => p.goto(origin, { timeout: 15000 }));
              // 同源再验一次
              const recheck = await browserFetchText(p, probe);
              if (recheck.status !== 200 || !isJsonText(recheck.text)) {
                await p.goto(API_BASES[idx] + '?types=search&source=netease&name=' + encodeURIComponent('测试') + '&count=1&pages=1&s=' + sig(), { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
                await p.evaluate(() => document.body && document.body.innerText.slice(0, 20));
              }
            } catch (e) {
              console.log('[relay] 同源迁移异常(忽略):', e.message);
            }
            ready = true;
            console.log(`[relay] ✅ CF 挑战已通过，就绪节点: ${new URL(API_BASES[idx]).hostname}（页面已迁移至同源）`);
            return true;
          }
        } catch { /* try next */ }
      }
      console.log(`[relay] 等待过盾… (第${round + 1}轮)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  })().finally(() => { warming = null; });
  return warming;
}

/* 缓存键归一化：去掉随机防缓存参数 s 与 nocache，保证不同调用方（/api、/stream、/warm）命中同一缓存 */
function normalizeApiQuery(q) {
  try {
    const p = new URLSearchParams(q);
    p.delete('s');
    p.delete('nocache');
    return p.toString();
  } catch { return q; }
}

/* 搜索结果文本归一化：去空白/标点/大小写，用于去重与排序匹配 */
function normText(s) {
  return String(s || '').toLowerCase().replace(/[\s()（）\[\]【】·、,，.。'"~\-—!:：|/\\]/g, '');
}

/* 明显非原唱的翻唱/伴奏/纯音乐标记：默认降权并排到最后 */
const COVER_HINT_RE = /翻唱|伴奏|钢琴|纯音乐|轻音乐|吉他|翻自|karaoke|卡拉ok|cover|remix|dj版|dj\s|加速版|慢速版|片段|铃声|八音盒/i;
/* 轻微降权标记（Live/现场/DJ）：不删除，只排在原版之后 */
const MILD_HINT_RE = /live|现场|演唱会|dj/i;

/* 网易云匿名接口限流保护：命中"操作频繁"后 30 秒内快路径停用，回落 gdstudio 中转 */
let neteaseCooldownUntil = 0;
function isNeteaseBlocked(j) {
  return Boolean(j && (j.code === 405 || String(j.msg || '').includes('操作频繁')));
}
function markNeteaseBlocked() {
  neteaseCooldownUntil = Date.now() + 30000;
  console.log('[relay] 网易云接口限流(操作频繁)，快路径冷却 30s，期间回落 gdstudio 中转');
}

/* 缓存写入守卫：空搜索结果/异常文本不缓存，避免 5 分钟内反复"搜不出来"；搜索结果缓存 15 分钟减少上游压力 */
function setApiCache(normalized, text) {
  const isSearch = normalized.includes('types=search');
  if (isSearch && (String(text).trim() === '[]' || String(text).includes('操作频繁'))) return;
  cache.set(normalized, { time: Date.now(), body: text, ttl: isSearch ? 15 * 60 * 1000 : TTL_API });
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCharCode(Number(n)); } catch { return ''; } });
}

/* 酷我官方接口直连快路径（搜索 / 音频直链 / 歌词） */
async function kuwoFastFetch(types, p) {
  const headers = { 'User-Agent': UA };
  try {
    if (types === 'search') {
      const name = p.get('name') || '';
      if (!name) return null;
      const count = Math.min(Math.max(parseInt(p.get('count') || '20', 10) || 20, 1), 30);
      const pages = Math.max(parseInt(p.get('pages') || '1', 10) || 1, 1);
      const r = await fetch(`http://search.kuwo.cn/r.s?all=${encodeURIComponent(name)}&ft=music&itemset=web_2013&client=kt&pn=${pages - 1}&rn=${count}&rformat=json&encoding=utf8`, { headers, signal: AbortSignal.timeout(6000) });
      if (!r.ok) return null;
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch { try { j = JSON.parse(text.replace(/'/g, '"')); } catch { return null; } }
      const list = j && Array.isArray(j.abslist) ? j.abslist : [];
      const mapped = list.map((s) => {
        const rid = String(s.MUSICRID || '').replace(/^MUSIC_/i, '');
        const songName = decodeHtmlEntities(s.SONGNAME || s.NAME || '').trim();
        const artistRaw = decodeHtmlEntities(s.ARTIST || '').trim();
        const artists = artistRaw ? artistRaw.split(/\s*&\s*/).filter(Boolean) : [];
        return {
          id: rid,
          name: songName,
          artist: artists,
          album: decodeHtmlEntities(s.ALBUM || '').trim(),
          pic_id: '',
          url_id: rid,
          lyric_id: rid,
          source: 'kuwo',
          pic: '',
          duration: (Number(s.DURATION) || 0) * 1000,
          from: 'music.gdstudio.xyz',
        };
      }).filter((x) => x.id && x.name);
      return JSON.stringify(mapped);
    }
    const id = String(p.get('id') || '').replace(/^MUSIC_/i, '');
    if (!/^\d+$/.test(id)) return null;
    if (types === 'url') {
      const r = await fetch(`http://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${id}&format=mp3&response=url`, { headers, signal: AbortSignal.timeout(6000) });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (!j || !j.url) return null;
      return JSON.stringify({ url: j.url, br: 128000 });
    }
    if (types === 'lyric') {
      const r = await fetch(`http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${id}`, { headers: { ...headers, Referer: 'http://m.kuwo.cn/' }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      const list = j && j.data && Array.isArray(j.data.lrclist) ? j.data.lrclist : null;
      if (!list || !list.length) return null;
      // 酷我时间单位是秒（小数），转成前端可解析的 LRC 文本
      const lines = list.map((it) => {
        const t = Number(it.time) || 0;
        const m = Math.floor(t / 60);
        const sec = Math.max(0, t - m * 60);
        return `[${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}]${it.lineLyric || ''}`;
      }).join('\n');
      return JSON.stringify({ lyric: lines });
    }
  } catch { /* 失败回落慢速链路 */ }
  return null;
}

/* 哔哩哔哩官方搜索接口直连快路径（搜索结果自带封面；播放由前端跨源兜底匹配到可播源） */
async function bilibiliFastFetch(types, p) {
  try {
    if (types === 'search') {
      const name = p.get('name') || '';
      if (!name) return null;
      const count = Math.min(Math.max(parseInt(p.get('count') || '20', 10) || 20, 1), 50);
      const pages = Math.max(parseInt(p.get('pages') || '1', 10) || 1, 1);
      const r = await fetch(`https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(name)}&page=${pages}&page_size=${count}`, {
        headers: {
          'User-Agent': UA,
          Referer: 'https://search.bilibili.com/',
          Origin: 'https://search.bilibili.com',
          Accept: 'application/json',
          // B 站对无 cookie 的直连请求返回 412 风控，带上 buvid3 即可正常返回
          Cookie: 'buvid3=9F4A3B2C-1D2E-4F5A-8B6C-7D8E9F0A1B2Cinfoc',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (!j || j.code !== 0 || !j.data) return null;
      const list = Array.isArray(j.data.result) ? j.data.result : [];
      const parseDuration = (d) => {
        if (typeof d === 'number') return d * 1000;
        const parts = String(d || '').split(':').map(Number);
        if (!parts.length || parts.some((n) => !Number.isFinite(n))) return 0;
        return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
      };
      const stripTags = (s) => decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, '')).trim();
      const mapped = list
        .filter((v) => v && (v.type === 'video' || v.bvid))
        .map((v) => {
          let pic = String(v.pic || '');
          if (pic.startsWith('//')) pic = 'https:' + pic;
          return {
            id: v.bvid || String(v.aid || ''),
            name: stripTags(v.title),
            artist: v.author ? [stripTags(v.author)] : [],
            album: '',
            pic_id: '',
            url_id: v.bvid || String(v.aid || ''),
            lyric_id: v.bvid || String(v.aid || ''),
            source: 'bilibili',
            pic,
            duration: parseDuration(v.duration),
            from: 'music.gdstudio.xyz',
          };
        })
        .filter((x) => x.id && x.name);
      return JSON.stringify(mapped);
    }
    // bilibili 本身不提供直链/歌词：快速返回空，避免卡在慢中转，让前端立刻走跨源匹配播放
    if (types === 'url') return JSON.stringify({ url: '' });
    if (types === 'lyric') return JSON.stringify({ lyric: '' });
  } catch { /* 回落慢速链路 */ }
  return null;
}

/* 官方接口直连快路径（网易云 / 酷我 / 哔哩哔哩），绕过慢速 gdstudio 浏览器中转（实测 2~10s）
   失败返回 null 由原浏览器链路兜底 */
async function neteaseFastFetch(query) {
  const p = new URLSearchParams(query);
  const types = p.get('types');
  const source = p.get('source') || 'netease';
  if (source === 'kuwo') return await kuwoFastFetch(types, p);
  if (source === 'bilibili') return await bilibiliFastFetch(types, p);
  if (source !== 'netease') return null;
  if (!['lyric', 'url', 'pic', 'search', 'playlist'].includes(types)) return null;
  const headers = {
    'User-Agent': UA,
    'Referer': 'https://music.163.com/',
    'Accept': 'application/json',
  };
  try {
    if (types === 'search') {
      if (Date.now() < neteaseCooldownUntil) return null; // 限流冷却中 → 直接走慢速中转
      const name = p.get('name') || '';
      if (!name) return null;
      const count = Math.min(Math.max(parseInt(p.get('count') || '20', 10) || 20, 1), 50);
      const pages = Math.max(parseInt(p.get('pages') || '1', 10) || 1, 1);
      const kw = normText(name);
      const jsonOrNull = (r) => (r && r.ok ? r.json() : null);

      // 第 1 页多取 10 条作为排序/过滤缓冲；第 2 页起跳过缓冲避免跨页重复
      const upstreamOffset = pages === 1 ? 0 : (pages - 1) * count + 10;
      const upstreamLimit = Math.min(count + 10, 50);

      // 并行：歌曲搜索 + 歌手搜索（cloudsearch/pc 接口一次返回带封面直链/时长/热度，无需再补详情）
      const [songRes, artistRes] = await Promise.all([
        fetch(`https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(name)}&type=1&offset=${upstreamOffset}&limit=${upstreamLimit}&total=true`, { headers, signal: AbortSignal.timeout(6000) })
          .then(jsonOrNull).catch(() => null),
        fetch(`https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(name)}&type=100&offset=0&limit=3&total=true`, { headers, signal: AbortSignal.timeout(6000) })
          .then(jsonOrNull).catch(() => null),
      ]);

      // 被限流 → 冷却并回落慢速链路；请求失败/非 JSON → 同样回落，不返回假空结果
      if (isNeteaseBlocked(songRes)) { markNeteaseBlocked(); return null; }
      if (!songRes || !songRes.result) return null;
      if (isNeteaseBlocked(artistRes)) markNeteaseBlocked();

      // 兼容 cloudsearch 新格式（ar/al/dt/pop）与旧格式（artists/album/duration/popularity）
      const mapEntry = (s) => {
        const artists = Array.isArray(s.ar)
          ? s.ar.map((a) => (a && a.name) || '').filter(Boolean)
          : (Array.isArray(s.artists) ? s.artists.map((a) => (a && a.name) || '').filter(Boolean) : []);
        const albumObj = s.al || s.album || {};
        const pic = albumObj.picUrl ? String(albumObj.picUrl).replace(/^http:/, 'https:') : '';
        return {
          id: String(s.id),
          name: s.name || '',
          artist: artists,
          album: albumObj.name || '',
          pic_id: albumObj.picId || albumObj.pic ? String(albumObj.picId || albumObj.pic) : String(s.id),
          url_id: String(s.id),
          lyric_id: String(s.id),
          source: 'netease',
          pic,
          duration: Number(s.dt || s.duration) || 0,
          popularity: Number(s.pop || s.popularity) || 0,
          from: 'music.gdstudio.xyz',
        };
      };

      // 解析歌手搜索：区分"关键词就是歌手名"与"关联歌手提示"
      const artists = artistRes && artistRes.result && Array.isArray(artistRes.result.artists) ? artistRes.result.artists : [];
      // 真歌手门槛：专辑数/作品数太低的多半是用户自建的同名小号（如搜歌名误命中的同名歌手）
      const isRealArtist = (a) => a && a.name && (Number(a.musicSize) || 0) >= 15 && (Number(a.albumSize) || 0) >= 2;
      const matchedArtist = artists.find((a) => isRealArtist(a) && normText(a.name) === kw) || null;
      // 关联歌手提示（搜"少一点天分"→孙盛希、搜"晴天"→周杰伦）：给该歌手的歌加权
      const hintArtist = matchedArtist || artists.find((a) => isRealArtist(a)) || null;
      const hintArtistNorm = hintArtist ? normText(hintArtist.name) : '';
      let artistEntries = [];
      if (matchedArtist) {
        const ar = await fetch(`https://music.163.com/api/v1/artist/songs?id=${matchedArtist.id}&offset=${(pages - 1) * count}&limit=${Math.min(count, 50)}&order=hot`, { headers, signal: AbortSignal.timeout(6000) })
          .then(jsonOrNull).catch(() => null);
        if (ar && Array.isArray(ar.songs)) {
          artistEntries = ar.songs.map(mapEntry).map((e) => ({ ...e, byArtist: true }));
        }
      }

      const rawSongs = songRes && songRes.result && Array.isArray(songRes.result.songs) ? songRes.result.songs : [];
      let entries = rawSongs.map(mapEntry);

      // 歌曲结果排序：匹配度 + 热度加权，翻唱/伴奏/纯音乐排到最后
      const wantsCoverOrLive = COVER_HINT_RE.test(name) || MILD_HINT_RE.test(name);
      if (!artistEntries.length && !wantsCoverOrLive && entries.length) {
        const scored = entries.map((e, i) => {
          const nName = normText(e.name);
          const nArtist = normText(e.artist.join(' '));
          const nAlbum = normText(e.album);
          let score = 0;
          if (nName === kw) score += 100;
          else if (nName.startsWith(kw)) score += 35;
          else if (nName.includes(kw)) score += 20;
          if (nArtist === kw) score += 40;
          else if (nArtist.includes(kw)) score += 25;
          if (nAlbum.includes(kw)) score += 5;
          if (hintArtistNorm && nArtist.includes(hintArtistNorm)) score += 45;
          if (COVER_HINT_RE.test(e.name) || COVER_HINT_RE.test(e.album)) score -= 80;
          else if (MILD_HINT_RE.test(e.name)) score -= 18;
          if (/dj|remix|翻唱|cover/i.test(e.artist.join(' '))) score -= 50;
          // 片段/铃声（<60s）明显不是完整歌曲；正常时长（≥90s）略加权
          if (e.duration) {
            if (e.duration < 60 * 1000) score -= 50;
            else if (e.duration >= 90 * 1000) score += 10;
          }
          if (e.popularity) score += Math.min(20, e.popularity * 0.2);
          return { e, score, i };
        });
        scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
        // 严格过滤明显翻唱/伴奏/纯音乐/DJ 改版/短片段；若过滤后不足 5 条则把降权项垫底兜底
        const isCoverEntry = (e) => COVER_HINT_RE.test(e.name)
          || COVER_HINT_RE.test(e.album)
          || /dj|remix|翻唱|cover/i.test(e.artist.join(' '))
          || (e.duration > 0 && e.duration < 60 * 1000);
        const clean = scored.filter((x) => !isCoverEntry(x.e));
        const dirty = scored.filter((x) => isCoverEntry(x.e));
        const use = clean.length >= Math.min(count, 5) ? clean : [...clean, ...dirty];
        entries = use.map((x) => x.e);
      }

      // 合并：歌手热门在前，歌曲结果补足
      const merged = artistEntries.length ? [...artistEntries, ...entries] : entries;

      // 去重（同 id 或 同歌名+同歌手 只留第一条）
      const seenId = new Set();
      const seenKey = new Set();
      const deduped = [];
      for (const e of merged) {
        const k = `${normText(e.name)}|${normText(e.artist.join('/'))}`;
        if (seenId.has(e.id) || seenKey.has(k)) continue;
        seenId.add(e.id);
        seenKey.add(k);
        deduped.push(e);
      }
      return JSON.stringify(deduped.slice(0, count));
    }
    if (types === 'playlist') {
      const listId = p.get('id');
      if (!listId || !/^\d+$/.test(String(listId))) return null;
      const limit = Math.min(Math.max(parseInt(p.get('limit') || '20', 10) || 20, 1), 200);
      const offset = Math.max(parseInt(p.get('offset') || '0', 10) || 0, 0);
      const r = await fetch(`https://music.163.com/api/v6/playlist/detail?id=${listId}&n=${offset + limit}`, { headers, signal: AbortSignal.timeout(6000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      if (!j || !j.playlist) return null;
      const tracks = Array.isArray(j.playlist.tracks) ? j.playlist.tracks : [];
      return JSON.stringify({ playlist: { tracks: tracks.slice(offset, offset + limit) } });
    }
    const id = p.get('id');
    if (!id || !/^\d+$/.test(String(id))) return null; // 仅纯数字网易云 ID
    if (types === 'lyric') {
      const r = await fetch(`https://music.163.com/api/song/lyric?id=${id}&lv=1&kv=1&tv=-1`, { headers, signal: AbortSignal.timeout(5000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      if (!j || typeof j !== 'object') return null;
      const lyric = (j.lrc && j.lrc.lyric) || '';
      return JSON.stringify({ lyric });
    }
    if (types === 'url') {
      const kbps = parseInt(p.get('br') || '320', 10) || 320;
      const br = kbps >= 999 ? 999000 : kbps * 1000;
      const r = await fetch(`https://music.163.com/api/song/enhance/player/url?id=${id}&ids=%5B${id}%5D&br=${br}`, { headers, signal: AbortSignal.timeout(5000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      const item = j && Array.isArray(j.data) ? j.data[0] : null;
      if (!item || !item.url) return null; // VIP/灰歌无直链 → 回落慢速链路（可能换源兜底）
      return JSON.stringify({ url: item.url, br: item.br || br, size: item.size || 0 });
    }
    if (types === 'pic') {
      const sid = p.get('sid');
      if (!sid || !/^\d+$/.test(String(sid))) return null; // 需要歌曲 ID 才能查封面
      const r = await fetch(`https://music.163.com/api/song/detail/?ids=%5B${sid}%5D`, { headers, signal: AbortSignal.timeout(5000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      const song = j && Array.isArray(j.songs) ? j.songs[0] : null;
      const picUrl = song && song.album && song.album.picUrl;
      if (!picUrl) return null;
      const size = p.get('size') || '300';
      return JSON.stringify({ url: `${picUrl}?param=${size}y${size}` });
    }
  } catch { /* 快路径失败 → 回落慢速链路 */ }
  return null;
}

/* 统一 API 取数：内存缓存 → 并发合并 → 网易云快路径 → 当前节点 → 挑战过期重过盾 → 备用节点故障转移（两轮） */
const inflightApi = new Map();

async function apiFetch(query) {
  const normalized = normalizeApiQuery(query);
  const hit = cache.get(normalized);
  if (hit && Date.now() - hit.time < (hit.ttl || TTL_API)) return { from: 'HIT', text: hit.body };

  // 并发合并：同一查询已在途时复用同一个 Promise（实时搜索快速改词/多标签不重复打上游）
  if (inflightApi.has(normalized)) return inflightApi.get(normalized);
  const task = apiFetchUpstream(normalized).finally(() => inflightApi.delete(normalized));
  inflightApi.set(normalized, task);
  return task;
}

async function apiFetchUpstream(normalized) {
  // 网易云快路径：直连官方接口（~0.3s），失败再回落浏览器中转
  const fast = await neteaseFastFetch(normalized);
  if (fast) {
    setApiCache(normalized, fast);
    return { from: 'FAST', text: fast };
  }

  // 浏览器中转时去掉快路径专用参数 sid（gdstudio 不认识）
  let browserQuery = normalized;
  try {
    const bp = new URLSearchParams(normalized);
    if (bp.has('sid')) { bp.delete('sid'); browserQuery = bp.toString(); }
  } catch { /* ignore */ }

  const p = await ensureBrowser();
  if (!ready && !(await warmUp())) return null;

  // 慢速兜底总预算 20s：上游抖动时不把客户端挂死
  const budgetStart = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (Date.now() - budgetStart > 20000) break;
    for (let i = 0; i < API_BASES.length; i++) {
      if (Date.now() - budgetStart > 20000) break;
      const idx = (activeBase + i) % API_BASES.length;
      const url = `${API_BASES[idx]}?${browserQuery}`;
      const __t0 = Date.now();
      let out = await browserFetchText(p, url);
      console.log(`[relay] api ${out.status} ${Date.now() - __t0}ms ${browserQuery.slice(0, 80)}`);

      if (out.status === 403 || (out.text || '').includes('Just a moment')) {
        // 挑战失效：重过盾后立刻重试本节点一次
        ready = false;
        if (await warmUp()) {
          out = await browserFetchText(p, `${API_BASES[activeBase]}?${browserQuery}`);
          if (out.status === 200 && isJsonText(out.text)) {
            setApiCache(normalized, out.text);
            return { from: 'MISS', text: out.text };
          }
        }
        continue;
      }
      if (out.status === 200 && isJsonText(out.text)) {
        if (idx !== activeBase) {
          console.log(`[relay] 故障转移 → ${new URL(API_BASES[idx]).hostname}`);
          activeBase = idx;
        }
        setApiCache(normalized, out.text);
        return { from: 'MISS', text: out.text };
      }
    }
    if (attempt === 0 && Date.now() - budgetStart < 18000) await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function handleApi(req, res, query) {
  const out = await apiFetch(query);
  if (!out) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'all api nodes failed' }));
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'X-Cache': out.from });
  res.end(out.text);
}

/* ---------- 音频磁盘缓存 ---------- */

function cacheFileOf(key) {
  return path.join(AUDIO_CACHE_DIR, key.replace(/[^\w.-]/g, '_') + '.mp3');
}

/* 简易 LRU：超过上限按 mtime 淘汰最旧 */
function enforceCacheQuota() {
  try {
    const files = fs.readdirSync(AUDIO_CACHE_DIR)
      .filter((f) => f.endsWith('.mp3'))
      .map((f) => {
        const fp = path.join(AUDIO_CACHE_DIR, f);
        return { fp, mtime: fs.statSync(fp).mtimeMs, size: fs.statSync(fp).size };
      });
    let total = files.reduce((s, f) => s + f.size, 0);
    if (total <= CACHE_MAX_BYTES) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= CACHE_MAX_BYTES) break;
      fs.rmSync(f.fp, { force: true });
      total -= f.size;
      console.log(`[relay] LRU 淘汰缓存: ${path.basename(f.fp)}`);
    }
  } catch { /* ignore */ }
}

/* 带 Range 的静态文件服务（浏览器拖动进度条依赖 206） */
function serveCachedFile(req, res, file) {
  const size = fs.statSync(file).size;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Accept-Ranges', 'bytes');
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : size - 1;
    if (start >= size) start = 0;
    if (end >= size) end = size - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Content-Type': 'audio/mpeg',
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Length': String(size), 'Content-Type': 'audio/mpeg' });
  fs.createReadStream(file).pipe(res);
}

/* ---------- /stream ---------- */

async function handleStream(req, res, params) {
  const id = params.get('id');
  const source = params.get('source') || 'netease';
  const br = params.get('br') || '320';
  if (!id) {
    res.writeHead(400);
    return res.end('missing id');
  }
  const cachedFile = cacheFileOf(`${source}_${id}_${br}`);

  // 1. 命中磁盘缓存：直接带 Range 服务（秒开）
  if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 1024) {
    console.log(`[relay] stream cache HIT ${id}`);
    return serveCachedFile(req, res, cachedFile);
  }

  // 2. 解析直链（走 apiFetch，享受节点故障转移）
  const urlKey = `types=url&id=${id}&source=${source}&br=${br}&s=${sig()}`;
  const out = await apiFetch(urlKey);
  let audioUrl = null;
  if (out) {
    try {
      const j = JSON.parse(out.text);
      audioUrl = j.url || (j.data && j.data.url) || null;
    } catch { /* ignore */ }
  }
  if (!audioUrl) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'no audio url', id, source }));
  }

  // 3. Node 直连音频 CDN：边转发给客户端边写磁盘缓存（透传 Range）
  const tmp = cachedFile + '.tmp';
  try {
    const headers = { 'User-Agent': UA, Referer: 'https://music.163.com/' };
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await fetch(audioUrl, { headers });
    if (upstream.ok || upstream.status === 206) {
      const fullFetch = !req.headers.range || /^bytes=0-?\d*$/.test(req.headers.range) && !/bytes=\d+-\d+/.test(req.headers.range);
      console.log(`[relay] stream direct ${id} status=${upstream.status}`);
      res.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
        'Content-Length': upstream.headers.get('content-length') || '',
        'Content-Range': upstream.headers.get('content-range') || '',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
      });
      const ws = fullFetch ? fs.createWriteStream(tmp) : null;
      let wsClosed = false;
      if (ws) ws.on('error', () => { wsClosed = true; });
      const closeWs = () => {
        if (!ws || wsClosed) return;
        wsClosed = true;
        try { ws.end(); } catch { /* ignore */ }
      };
      const body = Readable.fromWeb(upstream.body);
      if (ws) body.on('data', (c) => { if (!wsClosed && !ws.destroyed) { try { ws.write(c); } catch { wsClosed = true; } } });
      body.on('error', () => { closeWs(); fs.rmSync(tmp, { force: true }); res.destroy(); });
      body.pipe(res);
      res.on('finish', () => {
        if (!ws) return;
        if (wsClosed) return;
        wsClosed = true;
        try {
          ws.end(() => {
            try {
              if (fs.statSync(tmp).size > 1024) {
                fs.renameSync(tmp, cachedFile);
                enforceCacheQuota();
              } else fs.rmSync(tmp, { force: true });
            } catch { /* ignore */ }
          });
        } catch { fs.rmSync(tmp, { force: true }); }
      });
      res.on('close', () => {
        if (!res.writableFinished) {
          closeWs();
          fs.rmSync(tmp, { force: true });
          body.destroy();
        }
      });
      return;
    }
  } catch (e) {
    console.log(`[relay] 直连音频失败(${e.message})，改用浏览器代取`);
  }

  // 4. 兜底：浏览器整段取回 → 写缓存 → 带 Range 服务
  const p = await ensureBrowser();
  const b64 = await p.evaluate(async (u) => {
    const r = await fetch(u);
    if (!r.ok) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }, audioUrl);
  if (!b64 || b64.length < 1500) {
    res.writeHead(502);
    return res.end('audio fetch failed');
  }
  fs.writeFileSync(cachedFile, Buffer.from(b64, 'base64'));
  enforceCacheQuota();
  console.log(`[relay] stream via browser ${id} cached`);
  serveCachedFile(req, res, cachedFile);
}

/* ---------- /warm ---------- */
/* 服务端整曲预热：提前把下一首的音频下载进磁盘缓存（不受客户端中断影响），
   同时顺带预热 types=url 的 API 缓存，使真正切歌时 /stream 秒命中 */

const warmInflight = new Set();

async function handleWarm(req, res, params) {
  const id = params.get('id');
  const source = params.get('source') || 'netease';
  const br = params.get('br') || '320';
  if (!id) {
    res.writeHead(400);
    return res.end('missing id');
  }
  const key = `${source}_${id}_${br}`;
  const cachedFile = cacheFileOf(key);
  const done = (obj) => {
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    }
  };
  if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 1024) {
    return done({ ok: true, cached: true });
  }
  if (warmInflight.has(key)) {
    return done({ ok: true, inflight: true });
  }
  warmInflight.add(key);
  const tmp = cachedFile + '.warm.tmp';
  try {
    const urlKey = `types=url&id=${id}&source=${source}&br=${br}`;
    const out = await apiFetch(urlKey);
    let audioUrl = null;
    if (out) {
      try {
        const j = JSON.parse(out.text);
        audioUrl = j.url || (j.data && j.data.url) || null;
      } catch { /* ignore */ }
    }
    if (!audioUrl) return done({ ok: false, error: 'no url' });
    const upstream = await fetch(audioUrl, { headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' } });
    if (!upstream.ok || !upstream.body) return done({ ok: false, error: `http ${upstream.status}` });
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      ws.on('error', reject);
      Readable.fromWeb(upstream.body).pipe(ws).on('finish', resolve).on('error', reject);
    });
    const size = fs.statSync(tmp).size;
    if (size > 1024) {
      fs.renameSync(tmp, cachedFile);
      enforceCacheQuota();
      console.log(`[relay] warm OK ${id} ${Math.round(size / 1024)}KB`);
      done({ ok: true, size });
    } else {
      fs.rmSync(tmp, { force: true });
      done({ ok: false, error: 'too small' });
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    done({ ok: false, error: e.message });
  } finally {
    warmInflight.delete(key);
  }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (u.pathname === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true, ready, browser: !!browser,
        node: new URL(API_BASES[activeBase]).hostname,
        audioCacheFiles: fs.readdirSync(AUDIO_CACHE_DIR).filter((f) => f.endsWith('.mp3')).length,
      }));
    }
    if (u.pathname === '/browse') {
      // 诊断用：真实导航到 URL 并返回页面纯文本（解决 fetch 跨域限制）
      const target = u.searchParams.get('url');
      if (!target) { res.writeHead(400); return res.end('missing url'); }
      const p = await ensureBrowser();
      const resp = await p.goto(target, { waitUntil: 'networkidle2', timeout: 45000 });
      const text = await p.evaluate(() => document.body ? document.body.innerText : '');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ status: resp ? resp.status() : 0, text: text.slice(0, 12000) }));
    }
    if (u.pathname === '/probe') {
      // 诊断用：在浏览器上下文请求任意完整 URL，返回原始状态与内容片段
      const target = u.searchParams.get('url');
      if (!target) { res.writeHead(400); return res.end('missing url'); }
      const p = await ensureBrowser();
      const out = await browserFetchText(p, target);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ status: out.status, head: (out.text || '').slice(0, 8000) }));
    }
    if (u.pathname === '/api') return await handleApi(req, res, u.search.slice(1));
    if (u.pathname === '/stream') return await handleStream(req, res, u.searchParams);
    if (u.pathname === '/warm') return await handleWarm(req, res, u.searchParams);
    res.writeHead(404);
    res.end('not found');
  } catch (e) {
    console.error('[relay] error:', e.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.listen(PORT, process.env.LISTEN_HOST || '0.0.0.0', async () => {
  console.log(`[relay] Solara Relay v2 已监听 http://localhost:${PORT}`);
  console.log(`[relay] 候选节点: ${API_BASES.map((b) => new URL(b).hostname).join(' | ')}`);
  console.log('[relay] 预热过盾中…');
  await warmUp().catch(() => {});
});

process.on('SIGINT', async () => {
  if (browser) await browser.close().catch(() => {});
  process.exit(0);
});

// 进程级兜底：单请求流错误绝不拖垮整个中转服务
process.on('uncaughtException', (e) => {
  console.error('[relay] uncaughtException(已兜底):', e.message);
});
process.on('unhandledRejection', (e) => {
  console.error('[relay] unhandledRejection(已兜底):', (e && e.message) || e);
});
