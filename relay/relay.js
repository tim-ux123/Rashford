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
const dns = require('node:dns');
const { Readable } = require('node:stream');
const puppeteer = require('puppeteer-core');

/* ---------- DNS 缓存：系统 DNS 慢时（实测 1s+/次）避免每次新建连接都重新解析 ---------- */
(function patchDnsCache() {
  const origLookup = dns.lookup;
  const cache = new Map(); // hostname|family -> { addrs, expire }
  const TTL_MS = 5 * 60 * 1000;
  dns.lookup = function patchedLookup(hostname, options, callback) {
    let opts = options;
    let cb = callback;
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    if (typeof cb !== 'function') return origLookup.call(dns, hostname, opts, cb);
    const o = typeof opts === 'number' ? { family: opts } : (opts || {});
    const family = o.family || 0;
    const key = `${hostname}|${family}`;
    const hit = cache.get(key);
    if (hit && hit.expire > Date.now()) {
      if (o.all) process.nextTick(cb, null, hit.addrs);
      else process.nextTick(cb, null, hit.addrs[0].address, hit.addrs[0].family);
      return;
    }
    if (o.hints) return origLookup.call(dns, hostname, opts, cb);
    const queryOpts = { ...(typeof opts === 'object' ? opts : {}), all: true };
    if (opts && typeof opts === 'number') queryOpts.family = opts;
    return origLookup.call(dns, hostname, queryOpts, (err, addrs) => {
      if (err) return cb(err);
      const list = addrs || [];
      if (!list.length) return cb(new Error('DNS returned no address'));
      cache.set(key, { addrs: list, expire: Date.now() + TTL_MS });
      if (o.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  };
})();

/* 跨源兜底映射持久化：记住 歌源:id → 已命中的 B 站视频(cid)/酷我 rid，下次解析免搜索 */
const FALLBACK_MAP_FILE = path.join(__dirname, 'fallback-map.json');
let fallbackMap = {};
try {
  fallbackMap = JSON.parse(fs.readFileSync(FALLBACK_MAP_FILE, 'utf8')) || {};
} catch { fallbackMap = {}; }
let fallbackMapSaveTimer = null;
function saveFallbackMapSoon() {
  if (fallbackMapSaveTimer) return;
  fallbackMapSaveTimer = setTimeout(() => {
    fallbackMapSaveTimer = null;
    try { fs.writeFileSync(FALLBACK_MAP_FILE, JSON.stringify(fallbackMap)); } catch { /* ignore */ }
  }, 1500);
}
function rememberFallback(mapKey, value) {
  fallbackMap[mapKey] = { ...value, ts: Date.now() };
  saveFallbackMapSoon();
}
const biliCidCache = new Map(); // bvid -> cid（cid 对同一视频永久有效）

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
let gdstudioDownUntil = 0; // gdstudio 全部节点不可用时的熔断截止时间戳，期间请求快速失败不再挂起
let gdstudioFailStreak = 0; // 连续整轮浏览器中转失败计数：达到 2 次熔断 5 分钟，避免每个请求空等 20s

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

/* gdstudio 节点健康快检：任一节点给出 HTTP 响应（含 CF 挑战 403）即视为可达；
   若全部 52x / DNS 失败（源站宕机），说明浏览器中转已不可用，熔断后不再空等 */
async function gdstudioReachable() {
  const checks = await Promise.all(API_BASES.map(async (base) => {
    try {
      const r = await fetch(`${base}?types=search&source=netease&name=test&count=1&pages=1`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(4000),
      });
      return ![521, 522, 523, 530].includes(r.status);
    } catch { return false; }
  }));
  return checks.some(Boolean);
}

/* 过盾探测：从当前节点开始逐个试；成功后把页面导航到 API 源，
   让后续 fetch 变成同源请求（cf_clearance 等同站 Cookie 才会被携带，避免间歇 403） */
async function warmUp() {
  if (ready) return true;
  if (warming) return warming;
  warming = (async () => {
    if (!(await gdstudioReachable())) {
      gdstudioDownUntil = Date.now() + 60 * 1000;
      console.log('[relay] gdstudio 节点全部不可用（源站宕机），暂停浏览器中转 60s');
      return false;
    }
    const p = await ensureBrowser();
    for (let round = 0; round < 4; round++) {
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
            gdstudioFailStreak = 0;
            console.log(`[relay] ✅ CF 挑战已通过，就绪节点: ${new URL(API_BASES[idx]).hostname}（页面已迁移至同源）`);
            return true;
          }
        } catch { /* try next */ }
      }
      console.log(`[relay] 等待过盾… (第${round + 1}轮)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
    gdstudioDownUntil = Date.now() + 5 * 60 * 1000;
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
  if (normalized.includes('types=url')) {
    // 空直链不缓存，避免上游恢复后仍长时间返回空地址
    try {
      const j = JSON.parse(text);
      if (!j || !(j.url || (j.data && j.data.url))) return;
    } catch { return; }
  }
  const ttl = isSearch ? 15 * 60 * 1000 : (normalized.includes('types=url') ? TTL_URL : TTL_API);
  cache.set(normalized, { time: Date.now(), body: text, ttl });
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
      const r = await fetch(`http://search.kuwo.cn/r.s?all=${encodeURIComponent(name)}&ft=music&itemset=web_2013&client=kt&pn=${pages - 1}&rn=${count}&rformat=json&encoding=utf8`, { headers, signal: AbortSignal.timeout(8000) });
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
          artist_id: String(s.ARTISTID || ''),
          duration: (Number(s.DURATION) || 0) * 1000,
          from: 'music.gdstudio.xyz',
        };
      }).filter((x) => x.id && x.name);
      return JSON.stringify(mapped);
    }
    const id = String(p.get('id') || '').replace(/^MUSIC_/i, '');
    if (!/^\d+$/.test(id)) return null;
    if (types === 'url') {
      const r = await fetch(`http://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${id}&format=mp3&response=url`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (!j || !j.url) {
        // 该曲无直链 → 用歌名+歌手在酷我换一个可播版本
        const fb = await fallbackAudioUrl('kuwo', id);
        return fb ? JSON.stringify(fb) : null;
      }
      return JSON.stringify({ url: j.url, br: 128000 });
    }
    if (types === 'lyric') {
      const r = await fetch(`http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${id}`, { headers: { ...headers, Referer: 'http://m.kuwo.cn/' }, signal: AbortSignal.timeout(8000) });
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

/* QQ音乐官方接口直连快路径（搜索/歌词/封面匿名可用；音频 vkey 已收紧需登录，
   url 返回 null 交给前端跨源兜底换源播放） */
const QQ_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://y.qq.com/',
  Origin: 'https://y.qq.com',
};
function qqClean(s) { return decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, '')).trim(); }
function qqPic(albummid) { return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg`; }

/* QQ 匿名直链（musicu.fcg GetVkey）：免费曲可拿到完整 mp3；
   VIP 曲（如周杰伦）purl 为空或只有 30s 试听（T001 前缀），此时交给跨源兜底 */
/* 用户配置：QQ 音乐 Cookie（环境变量 QQ_MUSIC_COOKIE 或 relay 目录下 qq-cookie.txt）。
   有 VIP 账号时填入即可拿周杰伦等独占曲的官方原版直链（320k/FLAC），不再走跨源兜底 */
const QQ_COOKIE = (() => {
  try {
    const f = path.join(__dirname, 'qq-cookie.txt');
    const v = (process.env.QQ_MUSIC_COOKIE || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')).trim();
    return v || '';
  } catch { return ''; }
})();

async function tencentVkeyUrl(mid, kbps) {
  try {
    const uin = (QQ_COOKIE.match(/uin=(\d+)/) || [])[1] || '0';
    const wantLossless = kbps >= 999;
    const data = {
      loginUin: uin,
      comm: { ct: 24, cv: 0 },
      req_0: {
        module: 'music.vkey.GetVkey',
        method: 'UrlGetVkey',
        param: {
          guid: '3330050852',
          fmt: wantLossless ? 'flac' : 'mp3',
          uin,
          tipoff: 0,
          needCover: 1,
          midlist: [{ fileMedium: kbps >= 320 ? 'M800' : 'M500', fileLarge: wantLossless ? 'F000' : (kbps >= 320 ? 'M800' : ''), fileSize: '', fileTryout: '', mid, note: 0, player: 0 }],
        },
      },
    };
    const headers = QQ_COOKIE ? { ...QQ_HEADERS, Cookie: QQ_COOKIE } : QQ_HEADERS;
    const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(data))}`, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    const d = j && j.req_0 && j.req_0.data;
    const info = d && Array.isArray(d.midurlinfo) ? d.midurlinfo[0] : null;
    const purl = info && String(info.purl || '');
    if (!purl || !/^(M500|M800|F000)/.test(purl)) return null;
    const sip = (Array.isArray(d.sip) && d.sip[0]) || 'https://dl.stream.qqmusic.qq.com/';
    const br = purl.startsWith('F000') ? 999000 : purl.startsWith('M800') ? 320000 : 128000;
    return { url: sip + purl, br, size: Number(info.fileSize) || 0 };
  } catch { return null; }
}

async function tencentSongMeta(mid) {
  try {
    const r = await fetch(`https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${mid}&format=json&g_tk=5381`, { headers: QQ_HEADERS, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    const song = j && Array.isArray(j.data) ? j.data[0] : null;
    if (!song || !song.title) return null;
    const artist = Array.isArray(song.singer) ? song.singer.map((x) => qqClean(x && x.name)).filter(Boolean).join(' ') : '';
    return { name: qqClean(song.title), artist, durationMs: (Number(song.interval) || 0) * 1000 };
  } catch { return null; }
}

async function tencentFastFetch(types, p) {
  try {
    if (types === 'search') {
      const name = p.get('name') || '';
      if (!name) return null;
      const count = Math.min(Math.max(parseInt(p.get('count') || '20', 10) || 20, 1), 30);
      const pages = Math.max(parseInt(p.get('pages') || '1', 10) || 1, 1);
      const r = await fetch(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&p=${pages}&n=${count}&w=${encodeURIComponent(name)}&g_tk=5381`, { headers: QQ_HEADERS, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      const list = j && j.code === 0 && j.data && j.data.song && Array.isArray(j.data.song.list) ? j.data.song.list : null;
      if (!list) return null;
      const mapped = list.map((s) => ({
        id: s.songmid,
        name: qqClean(s.songname),
        artist: Array.isArray(s.singer) ? s.singer.map((x) => qqClean(x && x.name)).filter(Boolean) : [],
        album: qqClean(s.albumname),
        pic_id: s.albummid || '',
        url_id: s.songmid,
        lyric_id: s.songmid,
        source: 'tencent',
        pic: s.albummid ? qqPic(s.albummid) : '',
        duration: (Number(s.interval) || 0) * 1000,
        from: 'y.qq.com',
      })).filter((x) => x.id && x.name);
      return JSON.stringify(mapped);
    }
    if (types === 'lyric') {
      const mid = String(p.get('id') || '');
      if (!/^[0-9A-Za-z]{10,20}$/.test(mid)) return null;
      const r = await fetch(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${mid}&g_tk=5381&format=json&nobase64=1`, { headers: QQ_HEADERS, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      let text = (await r.text()).trim();
      const jm = /^tryContent\((\{[\s\S]*\})\)\s*$/.exec(text);
      if (jm) text = jm[1];
      const j = JSON.parse(text);
      const lyric = (j && j.lyric) || '';
      return lyric ? JSON.stringify({ lyric }) : null;
    }
    if (types === 'pic') {
      const albummid = String(p.get('id') || '');
      if (!/^[0-9A-Za-z]{10,20}$/.test(albummid)) return null;
      return JSON.stringify({ url: qqPic(albummid) });
    }
    // QQ 巅峰榜（26=热歌榜/62=飙升榜/27=新歌榜）：解析榜单页 SSR 数据，匿名可用
    if (types === 'board') {
      const boardId = String(p.get('id') || '26').replace(/[^0-9]/g, '') || '26';
      const r = await fetch(`https://y.qq.com/n/ryqq/toplist/${boardId}`, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) return null;
      const html = await r.text();
      const m = /window\.__INITIAL_DATA__\s*=\s*(\{[\s\S]*?\});window\.__CRITICAL_DATA__/.exec(html)
        || /window\.__INITIAL_DATA__\s*=\s*(\{[\s\S]*\})\s*</.exec(html);
      if (!m) return null;
      let j = null;
      // SSR 数据含裸 undefined 字面量（如 *_hilight:undefined），非合法 JSON，先替换再解析
      try { j = JSON.parse(m[1].replace(/\bundefined\b/g, "null")); } catch { return null; }
      // 页面数据结构可能随版本调整：在 JSON 树中收集所有"带 rank+title 的歌曲数组"，取最大的（真榜 100 首，推荐位仅 20 首）
      let best = [];
      const findSongArr = (obj, depth) => {
        if (!obj || typeof obj !== 'object' || depth > 6) return;
        for (const v of Object.values(obj)) {
          if (Array.isArray(v) && v.length > best.length && v[0] && typeof v[0] === 'object' && 'rank' in v[0] && ('title' in v[0] || 'songname' in v[0])) best = v;
        }
        for (const v of Object.values(obj)) findSongArr(v, depth + 1);
      };
      findSongArr(j, 0);
      const songs = best;
      if (!songs.length) return null;
      const boardTitle = boardId === '62' ? 'QQ音乐飙升榜' : boardId === '27' ? 'QQ音乐新歌榜' : 'QQ音乐热歌榜';
      return JSON.stringify({
        name: boardTitle,
        period: '',
        list: songs.slice(0, 60).map((s) => {
          const albumMid = s.albumMid || s.albummid || s.album_mid || '';
          const artistRaw = s.singerName || (Array.isArray(s.singer) ? s.singer.map((x) => x && x.name).join("/") : (s.singer || ""));
          return {
            rank: Number(s.rank) || 0,
            songId: s.songId || s.id || 0,
            albumMid,
            name: qqClean(s.title || s.songname || s.songname_display || ""),
            artist: qqClean(artistRaw).split(/[/\\]/).map((x) => x.trim()).filter(Boolean),
            pic: albumMid ? qqPic(albumMid) : (s.cover || ""),
          };
        }).filter((x) => x.name),
      });
    }
    // QQ 播放链接：匿名直链优先，VIP/无直链走跨源（B 站原曲音轨 → 酷我），
    // 彻底摆脱对 gdstudio 浏览器中转的依赖（gdstudio 被 Cloudflare 挑战挡住时整条链全挂）
    if (types === 'url') {
      const mid = String(p.get('id') || '');
      if (!/^[0-9A-Za-z]{10,20}$/.test(mid)) return null;
      const kbps = parseInt(p.get('br') || '320', 10) || 320;
      const direct = await tencentVkeyUrl(mid, kbps);
      if (direct) return JSON.stringify(direct);
      const meta = await tencentSongMeta(mid);
      const fb = await fallbackAudioFromMeta('tencent', mid, meta, true);
      return fb ? JSON.stringify(fb) : null;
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
        signal: AbortSignal.timeout(8000),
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
    // bilibili：直接解析该视频的 DASH 音频流；解析不到再跨源匹配酷我
    if (types === 'url') {
      const id = String(p.get('id') || '');
      if (!id) return JSON.stringify({ url: '' });
      const direct = await bilibiliDirectAudioUrl(id);
      if (direct) return JSON.stringify({ url: direct.url, alt: direct.alt, br: 128000 });
      const fb = await fallbackAudioUrl('bilibili', id);
      return JSON.stringify(fb || { url: '' });
    }
    if (types === 'lyric') return JSON.stringify({ lyric: '' });
  } catch { /* 回落慢速链路 */ }
  return null;
}

/* ---------- 跨源兜底：原音源无直链（网易云 VIP/版权受限、B 站视频等）时，
   用歌名 + 歌手在酷我直连快路径匹配可播放音频，彻底摆脱对 gdstudio 中转的依赖 ---------- */

function stripTagsLoose(s) {
  return decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, '')).trim();
}

/* 按音频源域名附带正确的 Referer，避免 CDN 因来源校验返回 403 */
function audioRequestHeaders(audioUrl, range) {
  const headers = { 'User-Agent': UA };
  try {
    const host = new URL(audioUrl).hostname;
    if (/(^|\.)kuwo\.cn$/i.test(host)) headers.Referer = 'https://www.kuwo.cn/';
    else if (/(^|\.)(163|126)\.com$/i.test(host) || /126\.net$/i.test(host)) headers.Referer = 'https://music.163.com/';
    else if (/bilibili\.com$/i.test(host) || /bilivideo\.(com|cn)$/i.test(host)) headers.Referer = 'https://www.bilibili.com/';
  } catch { /* ignore */ }
  if (range) headers.Range = range;
  return headers;
}

async function neteaseSongMeta(id) {
  try {
    const r = await fetch(`https://music.163.com/api/song/detail/?ids=%5B${id}%5D`, {
      headers: { 'User-Agent': UA, 'Referer': 'https://music.163.com/', 'Accept': 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const song = j && Array.isArray(j.songs) ? j.songs[0] : null;
    if (!song || !song.name) return null;
    const artist = Array.isArray(song.artists) ? song.artists.map((a) => a && a.name).filter(Boolean).join(' ') : '';
    return { name: song.name, artist, durationMs: Number(song.duration) || 0 };
  } catch { return null; }
}

async function kuwoSongMeta(id) {
  try {
    const r = await fetch(`http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${id}`, {
      headers: { 'User-Agent': UA, 'Referer': 'http://m.kuwo.cn/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const info = j && j.data && j.data.songinfo;
    if (!info || !info.name) return null;
    return { name: info.name, artist: info.artist || '', durationMs: (Number(info.duration) || 0) * 1000 };
  } catch { return null; }
}

/* B 站视频标题常带【4K修复】【官方MV】等修饰，清洗后再拿去搜歌名 */
function cleanBiliTitle(title) {
  let t = stripTagsLoose(title);
  t = t.replace(/[【\[（(][^】\]）)]{0,24}[】\]）)]/g, ' ');
  t = t.replace(/\b(官方|高清|超清|完整版|动态歌词|歌词版|MV|Music Video|4K|1080P|720P|Live|现场版?)\b/gi, ' ');
  t = t.replace(/[《》"“”]/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

async function bilibiliMeta(id) {
  try {
    const api = /^BV/i.test(id)
      ? `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(id)}`
      : `https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(id)}`;
    const r = await fetch(api, {
      headers: {
        'User-Agent': UA,
        'Referer': 'https://www.bilibili.com/',
        Cookie: 'buvid3=9F4A3B2C-1D2E-4F5A-8B6C-7D8E9F0A1B2Cinfoc',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const d = j && j.code === 0 ? j.data : null;
    if (!d || !d.title) return null;
    return { name: cleanBiliTitle(d.title), artist: (d.owner && d.owner.name) || '' };
  } catch { return null; }
}

function parseBiliDurationSec(d) {
  if (typeof d === 'number') return d;
  const parts = String(d || '').split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/* 直接解析 B 站视频的 DASH 音频流（原曲音源，无需登录）
   不再额外探测：直接返回码率最高的主线路 + 备用线路，由取流环节验证并在失败时自动切换 */
async function bilibiliDirectAudioUrl(videoId, hintCid) {
  const isBv = /^BV/i.test(videoId);
  const idParam = isBv ? `bvid=${encodeURIComponent(videoId)}` : `aid=${encodeURIComponent(videoId)}`;
  const headers = {
    'User-Agent': UA,
    'Referer': 'https://www.bilibili.com/',
    Cookie: 'buvid3=9F4A3B2C-1D2E-4F5A-8B6C-7D8E9F0A1B2Cinfoc',
  };
  const __t = Date.now();
  try {
    let cid = hintCid || biliCidCache.get(videoId) || 0;
    if (!cid) {
      const r = await fetch(`https://api.bilibili.com/x/web-interface/view?${idParam}`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const vj = await r.json().catch(() => null);
      cid = vj && vj.code === 0 && vj.data && vj.data.cid;
      if (!cid) return null;
      biliCidCache.set(videoId, cid);
      console.log(`[relay] bili view ${Date.now() - __t}ms`);
    }
    const r2 = await fetch(`https://api.bilibili.com/x/player/playurl?${idParam}&cid=${cid}&fnval=16&fourk=1`, {
      headers: { ...headers, Referer: `https://www.bilibili.com/video/${videoId}/` },
      signal: AbortSignal.timeout(8000),
    });
    if (!r2.ok) { console.log(`[relay] bili playurl http ${r2.status}`); return null; }
    const pj = await r2.json().catch(() => null);
    const audios = pj && pj.code === 0 && pj.data && pj.data.dash && Array.isArray(pj.data.dash.audio) ? pj.data.dash.audio : [];
    if (!audios.length) { console.log(`[relay] bili playurl 无音轨 code=${pj && pj.code} msg=${pj && pj.message}`); return null; }
    const best = audios.slice().sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0];
    const urls = [best.baseUrl, best.base_url, ...(Array.isArray(best.backupUrl) ? best.backupUrl : [])].filter(Boolean);
    if (!urls.length) return null;
    console.log(`[relay] bili playurl ${Date.now() - __t}ms`);
    // bandwidth 即该音轨真实码率（bps）：30280≈192k AAC，随结果上报供前端显示真实音质
    return { url: urls[0], alt: urls.slice(1, 3), cid, bw: Number(best.bandwidth) || 128000 };
  } catch { /* ignore */ }
  return null;
}

/* 在 B 站按歌名+歌手找最匹配的原曲视频，并解析出可直接播放的音频流 */
async function bilibiliAudioResolve(name, artist, durationMs) {
  try {
    const __tS = Date.now();
    const keyword = `${name} ${artist || ''}`.trim();
    const r = await fetch(`https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&page=1&page_size=12`, {
      headers: {
        'User-Agent': UA,
        'Referer': 'https://search.bilibili.com/',
        'Origin': 'https://search.bilibili.com',
        'Accept': 'application/json',
        Cookie: 'buvid3=9F4A3B2C-1D2E-4F5A-8B6C-7D8E9F0A1B2Cinfoc',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const list = j && j.code === 0 && j.data && Array.isArray(j.data.result) ? j.data.result : [];
    const nName = normText(name);
    const nArtist = normText(artist);
    if (!nName) return null;
    // 无人声版本（伴奏/纯音乐等）直接淘汰——它们时长完全吻合，仅靠扣分挡不住
    // 用户规则：翻唱/再演绎渠道一律排除——"试听/录音棚"多为他人翻唱，"AI母带/修复版"非原版录音
    const HARD_BAD_RE = /伴奏|ktv|铃声|纯音乐|无人声|instrumental|钢琴|吉他|八音盒|教程|教学|指法|曲谱|试听|录音棚|錄音棚|翻唱|cover|AI母带|ai母带|0\.9x|加速|慢速|升调|降调/i;
    const BAD_RE = /片段|翻唱|cover|dj|remix|现场|live|演唱会|鬼畜|混剪|串烧|合集|盘点|reaction/i;
    const scored = list
      .filter((v) => v && v.bvid)
      .map((v, i) => {
        const rawTitle = stripTagsLoose(v.title);
        const tn = normText(cleanBiliTitle(v.title));
        const durSec = parseBiliDurationSec(v.duration);
        let score = 0;
        if (tn.includes(nName)) score += 60;
        else if (nName.includes(tn) && tn) score += 20;
        else score -= 100; // 标题不含歌名直接淘汰
        if (nArtist && tn.includes(nArtist)) score += 60;
        else if (nArtist) score -= 45;
        if (HARD_BAD_RE.test(rawTitle)) score -= 100000;
        else if (BAD_RE.test(rawTitle)) score -= 120;
        if (durationMs && durSec) {
          const diff = Math.abs(durSec - durationMs / 1000);
          if (diff <= 10) score += 80;
          else if (diff <= 30) score += 45;
          else if (diff <= 90) score += 10;
          else if (diff > 150) score -= 50;
        }
        if (durSec && durSec < 45) score -= 60;
        return { v, score, i };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => (b.score - a.score) || (a.i - b.i));
    console.log(`[relay] bili search ${Date.now() - __tS}ms 候选=${scored.length}`);
    for (const { v } of scored.slice(0, 3)) {
      const __tC = Date.now();
      const direct = await bilibiliDirectAudioUrl(v.bvid);
      console.log(`[relay] bili ${v.bvid} 解析=${Date.now() - __tC}ms ok=${!!direct}`);
      if (direct) {
        return { bvid: v.bvid, cid: direct.cid, name: stripTagsLoose(v.title), author: v.author || '', url: direct.url, alt: direct.alt, bw: direct.bw };
      }
    }
  } catch { /* ignore */ }
  return null;
}

async function kuwoUrlByRid(rid) {
  try {
    const r = await fetch(`http://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${rid}&format=mp3&response=url`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return j && j.url ? j.url : null;
  } catch { return null; }
}

/* 在酷我按歌名(+歌手)挑选最匹配且确实可播的音频直链（过滤伴奏/KTV/片段等） */
async function kuwoResolvePlayable(name, artist, excludeRid = '') {
  try {
    // 歌名常带 (旧版)/（Live）等括注，搜索与匹配都按去括注主名来，否则酷我搜不到原唱
    const baseName = String(name).replace(/[（(【\[][^）)】\]]{0,16}[）)】\]]/g, ' ').replace(/\s+/g, ' ').trim() || name;
    const keyword = `${baseName} ${artist || ''}`.trim();
    const r = await fetch(`http://search.kuwo.cn/r.s?all=${encodeURIComponent(keyword)}&ft=music&itemset=web_2013&client=kt&pn=0&rn=10&rformat=json&encoding=utf8`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch { try { j = JSON.parse(text.replace(/'/g, '"')); } catch { return null; } }
    const list = j && Array.isArray(j.abslist) ? j.abslist : [];
    const nName = normText(baseName);
    const nNameFull = normText(name);
    const nArtist = normText(artist);
    if (!nName) return null;
    const BAD_RE = /伴奏|ktv|片段|铃声|纯音乐|翻唱|cover|原唱|改编|dj|remix|现场|live|演唱会|钢琴|吉他|八音盒|烟嗓|女声|男声|0\.9x|加速|慢速|升调|降调|mp3\.\d/i;
    const candidates = list.map((s, i) => {
      const rid = String(s.MUSICRID || '').replace(/^MUSIC_/i, '');
      const songName = decodeHtmlEntities(s.SONGNAME || s.NAME || '').trim();
      const artistRaw = decodeHtmlEntities(s.ARTIST || '').trim();
      return {
        rid,
        name: songName,
        artist: artistRaw,
        nn: normText(songName),
        na: normText(artistRaw),
        dur: (Number(s.DURATION) || 0) * 1000,
        i,
      };
    })
      // 明显是翻唱/伴奏/改版的直接剔除；歌名必须能对上
      .filter((c) => /^\d+$/.test(c.rid) && c.rid !== String(excludeRid) && c.nn
        && !BAD_RE.test(c.name) && !BAD_RE.test(c.artist)
        && (c.nn === nName || c.nn.includes(nName) || nName.includes(c.nn)
          || c.nn === nNameFull || c.nn.includes(nNameFull) || nNameFull.includes(c.nn)))
      .map((c) => {
        let score = 0;
        if (c.nn === nName || c.nn === nNameFull) score += 100;
        else if (c.nn.includes(nName) || c.nn.includes(nNameFull)) score += 50;
        else score += 20;
        // 有目标歌手时必须对上原唱，宁缺毋滥（避免播成别人的同名翻唱）
        if (nArtist) {
          if (c.na.includes(nArtist)) score += 70;
          else if (c.na && nArtist.includes(c.na)) score += 30;
          else score -= 120;
        }
        if (c.dur && c.dur < 60 * 1000) score -= 40;
        else if (c.dur >= 90 * 1000) score += 10;
        return { ...c, score };
      })
      .filter((c) => c.score > 0)
      .sort((a, b) => (b.score - a.score) || (a.i - b.i));
    for (const c of candidates.slice(0, 4)) {
      const url = await kuwoUrlByRid(c.rid);
      if (!url) continue;
      // 快速校验直链确实可播（只取前 1KB 探测）
      try {
        const probe = await fetch(url, { headers: audioRequestHeaders(url, 'bytes=0-1023'), signal: AbortSignal.timeout(8000) });
        const ok = probe.ok || probe.status === 206;
        if (probe.body) probe.body.cancel().catch(() => {});
        if (ok) return { rid: c.rid, name: c.name, artist: c.artist, url };
      } catch { /* 试下一候选 */ }
    }
  } catch { /* ignore */ }
  return null;
}

async function fallbackAudioFromMeta(source, id, meta, preferKuwo = false) {
  if (!meta || !meta.name) return null;
  const mapKey = `${source}:${id}`;
  // 0) 之前命中过：优先复用上次的换源结果（免搜索/免匹配，直接 playurl 或取酷我直链）
  const remembered = fallbackMap[mapKey];
  if (remembered && Date.now() - (remembered.ts || 0) < 7 * 24 * 3600 * 1000) {
    if (remembered.kind === 'bilibili' && remembered.bvid) {
      const direct = await bilibiliDirectAudioUrl(remembered.bvid, remembered.cid);
      if (direct) {
        console.log(`[relay] 跨源兜底(记忆) ${source}:${id} → bilibili:${remembered.bvid}`);
        return {
          url: direct.url,
          alt: direct.alt,
          br: direct.bw || 128000,
          fallback: { source: 'bilibili', id: remembered.bvid, name: remembered.name || meta.name, artist: remembered.author || meta.artist },
        };
      }
      console.log(`[relay] 记忆换源失效，重新匹配 ${source}:${id}（bvid=${remembered.bvid} cid=${remembered.cid}）`);
      delete fallbackMap[mapKey];
      saveFallbackMapSoon();
    } else if (remembered.kind === 'kuwo' && remembered.rid) {
      // 用户规则：酷我已下架（匿名仅 128k 且有"周杰伦_"类冒名账号），旧记忆不再直连复用，
      // 清除后走下方正常匹配（B 站高码率优先），酷我仅作 B 站失败时的最后保底
      delete fallbackMap[mapKey];
      saveFallbackMapSoon();
    }
  }
  // 1) B 站：大量原曲音源可直接取 DASH 音轨，不受网易云 VIP/版权下架影响
  const biliTry = async () => {
    if (source === 'bilibili') return null;
    const bili = await bilibiliAudioResolve(meta.name, meta.artist, meta.durationMs || 0);
    if (!bili) return null;
    console.log(`[relay] 跨源兜底 ${source}:${id} → bilibili:${bili.bvid} ${bili.name}`);
    rememberFallback(mapKey, { kind: 'bilibili', bvid: bili.bvid, cid: bili.cid, name: bili.name, author: bili.author });
    return {
      url: bili.url,
      alt: bili.alt,
      br: bili.bw || 128000,
      fallback: { source: 'bilibili', id: bili.bvid, name: bili.name, artist: bili.author },
    };
  };
  // 2) 酷我：仅接受原唱对得上的版本，避免播成翻唱/伴奏
  const kuwoTry = async () => {
    const hit = await kuwoResolvePlayable(meta.name, meta.artist, source === 'kuwo' ? String(id) : '');
    if (!hit) return null;
    console.log(`[relay] 跨源兜底 ${source}:${id} → kuwo:${hit.rid} ${hit.name} - ${hit.artist}`);
    rememberFallback(mapKey, { kind: 'kuwo', rid: hit.rid, name: hit.name, artist: hit.artist });
    return {
      url: hit.url,
      br: 128000,
      fallback: { source: 'kuwo', id: hit.rid, name: hit.name, artist: hit.artist },
    };
  };
  // 用户规则（音质优先）：一律 B 站官方音轨优先（30280 ≈ 192k AAC，高于酷我匿名 128k mp3），
  // 酷我仅在 B 站全部候选失败时作最后保底，避免整曲播不出来
  void preferKuwo;
  return (await biliTry()) || (await kuwoTry());
}

async function fallbackAudioUrl(source, id) {
  let meta = null;
  if (source === 'netease') meta = await neteaseSongMeta(id);
  else if (source === 'bilibili') meta = await bilibiliMeta(id);
  else if (source === 'kuwo') meta = await kuwoSongMeta(id);
  return fallbackAudioFromMeta(source, id, meta);
}

/* 官方接口直连快路径（网易云 / 酷我 / 哔哩哔哩），绕过慢速 gdstudio 浏览器中转（实测 2~10s）
   失败返回 null 由原浏览器链路兜底 */
async function neteaseFastFetch(query) {
  const p = new URLSearchParams(query);
  const types = p.get('types');
  const source = p.get('source') || 'netease';
  if (source === 'kuwo') return await kuwoFastFetch(types, p);
  if (source === 'tencent') return await tencentFastFetch(types, p);
  if (source === 'bilibili') return await bilibiliFastFetch(types, p);
  if (source !== 'netease') return null;
  if (!['lyric', 'url', 'pic', 'search', 'playlist', 'playlist_top', 'artist'].includes(types)) return null;
  const headers = {
    'User-Agent': UA,
    'Referer': 'https://music.163.com/',
    'Accept': 'application/json',
  };
  try {
    if (types === 'artist') {
      // 歌手搜索（type=100）：返回歌手名 + 歌手照片直链，供听歌统计头像使用
      const name = p.get('name') || '';
      if (!name) return null;
      const r = await fetch(`https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(name)}&type=100&offset=0&limit=5&total=true`, { headers, signal: AbortSignal.timeout(8000) })
        .then((x) => (x && x.ok ? x.json() : null)).catch(() => null);
      if (isNeteaseBlocked(r)) { markNeteaseBlocked(); return null; }
      const artists = r && r.result && Array.isArray(r.result.artists) ? r.result.artists : [];
      return JSON.stringify(artists
        .map((a) => ({
          id: String(a.id || ''),
          name: a.name || '',
          pic: a.picUrl ? String(a.picUrl).replace(/^http:/, 'https:') : (a.img1v1Url ? String(a.img1v1Url).replace(/^http:/, 'https:') : ''),
        }))
        .filter((a) => a.name));
    }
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
        fetch(`https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(name)}&type=1&offset=${upstreamOffset}&limit=${upstreamLimit}&total=true`, { headers, signal: AbortSignal.timeout(8000) })
          .then(jsonOrNull).catch(() => null),
        fetch(`https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(name)}&type=100&offset=0&limit=3&total=true`, { headers, signal: AbortSignal.timeout(8000) })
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
        const ar = await fetch(`https://music.163.com/api/v1/artist/songs?id=${matchedArtist.id}&offset=${(pages - 1) * count}&limit=${Math.min(count, 50)}&order=hot`, { headers, signal: AbortSignal.timeout(8000) })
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
      const r = await fetch(`https://music.163.com/api/v6/playlist/detail?id=${listId}&n=${offset + limit}`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      if (!j || !j.playlist) return null;
      let tracks = Array.isArray(j.playlist.tracks) ? j.playlist.tracks : [];
      const trackCount = Number(j.playlist.trackCount) || tracks.length;
      const need = offset + limit;
      // 部分榜单/歌单（如潮流风向榜）把 tracks 截断到 10 首：用完整的 trackIds + song/detail 批量补全
      if (tracks.length < need && trackCount > tracks.length && Array.isArray(j.playlist.trackIds) && j.playlist.trackIds.length > tracks.length) {
        const have = new Set(tracks.map((t) => Number(t.id)));
        const want = j.playlist.trackIds.map((x) => Number(x && x.id)).filter((id) => id && !have.has(id)).slice(0, need - tracks.length);
        for (let i = 0; i < want.length; i += 50) {
          const chunk = want.slice(i, i + 50);
          try {
            const rr = await fetch(`https://music.163.com/api/song/detail/?ids=${encodeURIComponent(`[${chunk.join(',')}]`)}`, { headers, signal: AbortSignal.timeout(8000) });
            if (!rr.ok) continue;
            const jj = await rr.json();
            if (isNeteaseBlocked(jj)) { markNeteaseBlocked(); break; }
            (jj && Array.isArray(jj.songs) ? jj.songs : []).forEach((s) => {
              if (!s || !s.id) return;
              // song/detail 旧格式转成歌单接口的 al/ar 统一结构，前端直接消费
              tracks.push(s.al ? s : { ...s, al: { id: s.album && s.album.id, name: (s.album && s.album.name) || '', picUrl: (s.album && s.album.picUrl) || '', pic: (s.album && (s.album.picIdStr || s.album.picStr)) || '' }, ar: s.artists, dt: s.duration });
            });
          } catch { /* 本批跳过 */ }
        }
      }
      // 透传歌单元信息（名称/封面/播放量），供发现页歌单卡片使用
      return JSON.stringify({ playlist: {
        name: j.playlist.name || '',
        coverImgUrl: j.playlist.coverImgUrl || '',
        playCount: Number(j.playlist.playCount) || 0,
        trackCount,
        tracks: tracks.slice(offset, offset + limit)
      } });
    }
    if (types === 'playlist_top') {
      const cat = String(p.get('cat') || '热门').slice(0, 12);
      const order = ['hot', 'new'].includes(p.get('order')) ? p.get('order') : 'hot';
      const page = Math.max(0, Math.min(9, parseInt(p.get('page') || '0', 10) || 0));
      const url = `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(cat)}&order=${order}&page=${page}&pagesize=50`;
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      const list = Array.isArray(j.featuredPlaylists) ? j.featuredPlaylists : (Array.isArray(j.playlists) ? j.playlists : []);
      return JSON.stringify({ playlists: list.map((pl) => ({
        id: pl.id,
        name: pl.name || '',
        coverImgUrl: pl.coverImgUrl || '',
        playCount: Number(pl.playCount) || 0,
        trackCount: Number(pl.trackCount) || 0,
        tags: Array.isArray(pl.tags) ? pl.tags : [],
        description: pl.description || ''
      })) });
    }
    const id = p.get('id');
    if (!id || !/^\d+$/.test(String(id))) return null; // 仅纯数字网易云 ID
    if (types === 'lyric') {
      const r = await fetch(`https://music.163.com/api/song/lyric?id=${id}&lv=1&kv=1&tv=-1`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      if (!j || typeof j !== 'object') return null;
      const lyric = (j.lrc && j.lrc.lyric) || '';
      const tlyric = (j.tlyric && j.tlyric.lyric) || '';
      return JSON.stringify({ lyric, tlyric });
    }
    if (types === 'url') {
      const __t0 = Date.now();
      const kbps = parseInt(p.get('br') || '320', 10) || 320;
      const br = kbps >= 999 ? 999000 : kbps * 1000;
      // 与直链查询并行取歌曲元信息：VIP/无直链/接口限流时都能立刻开始跨源匹配
      const metaP = neteaseSongMeta(id);
      // 已记住换源结果的歌：与网易云直链查询并行取 B 站音轨，VIP 歌省掉一次串行等待
      const remembered = fallbackMap[`netease:${id}`];
      const rememberedValid = remembered && Date.now() - (remembered.ts || 0) < 7 * 24 * 3600 * 1000 && remembered.kind === 'bilibili' && remembered.bvid;
      const rememberedP = rememberedValid ? bilibiliDirectAudioUrl(remembered.bvid, remembered.cid) : null;
      let item = null;
      try {
        const r = await fetch(`https://music.163.com/api/song/enhance/player/url?id=${id}&ids=%5B${id}%5D&br=${br}`, { headers, signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const j = await r.json();
          if (isNeteaseBlocked(j)) markNeteaseBlocked();
          else if (j && Array.isArray(j.data)) item = j.data[0] || null;
        }
      } catch { /* 直链接口超时/异常：继续走跨源兜底 */ }
      if (!item || !item.url) {
        // 优先使用并行取回的“记忆换源”结果
        if (rememberedP) {
          const direct = await rememberedP.catch(() => null);
          if (direct) {
            console.log(`[relay] 跨源兜底(记忆并行) netease:${id} → bilibili:${remembered.bvid}`);
            return JSON.stringify({
              url: direct.url,
              alt: direct.alt,
              br: 128000,
              fallback: { source: 'bilibili', id: remembered.bvid, name: remembered.name || '', artist: remembered.author || '' },
            });
          }
          delete fallbackMap[`netease:${id}`];
          saveFallbackMapSoon();
          console.log(`[relay] 记忆换源失效，重新匹配 netease:${id}`);
        }
        // VIP/版权受限/限流无直链 → 服务端自动跨源匹配可播音频（优先 B 站原曲音轨，酷我兜底），不再依赖 gdstudio
        const __t1 = Date.now();
        const meta = await metaP;
        console.log(`[relay] url ${id} 无直链 enhance=${__t1 - __t0}ms meta=${meta ? 'ok' : 'null'}@${Date.now() - __t0}ms`);
        const fb = await fallbackAudioFromMeta('netease', id, meta);
        console.log(`[relay] url ${id} 跨源=${fb ? 'ok' : 'fail'} 总耗时=${Date.now() - __t0}ms`);
        return fb ? JSON.stringify(fb) : null;
      }
      return JSON.stringify({ url: item.url, br: item.br || br, size: item.size || 0 });
    }
    if (types === 'pic') {
      const sid = p.get('sid');
      if (!sid || !/^\d+$/.test(String(sid))) return null; // 需要歌曲 ID 才能查封面
      const r = await fetch(`https://music.163.com/api/song/detail/?ids=%5B${sid}%5D`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json();
      if (isNeteaseBlocked(j)) { markNeteaseBlocked(); return null; }
      const song = j && Array.isArray(j.songs) ? j.songs[0] : null;
      const picUrl = song && song.album && song.album.picUrl;
      if (!picUrl) return null;
      const size = p.get('size') || '300';
      return JSON.stringify({ url: `${picUrl}?param=${size}y${size}` });
    }
  } catch (e) {
    console.log('[relay] 快路径异常:', (e && e.message) || e);
  }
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

  // 酷我封面死路由：gdstudio 的 kuwo pic 中转实测长期 12s+ 超时/502，
  // 直接快速失败（封面由前端跨源反查网易云补齐），不再挂浏览器中转 20s
  try {
    const dp = new URLSearchParams(normalized);
    if (dp.get('types') === 'pic' && dp.get('source') === 'kuwo') return null;
  } catch { /* ignore */ }

  // gdstudio 已知不可用（熔断中）：直接快速失败，别让客户端干等
  if (Date.now() < gdstudioDownUntil) return null;

  // 浏览器中转时去掉快路径专用参数 sid（gdstudio 不认识）
  let browserQuery = normalized;
  try {
    const bp = new URLSearchParams(normalized);
    if (bp.has('sid')) { bp.delete('sid'); browserQuery = bp.toString(); }
  } catch { /* ignore */ }

  if (!ready && !(await warmUp())) return null;
  const p = await ensureBrowser();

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
        gdstudioFailStreak = 0;
        setApiCache(normalized, out.text);
        return { from: 'MISS', text: out.text };
      }
    }
    if (attempt === 0 && Date.now() - budgetStart < 18000) await new Promise((r) => setTimeout(r, 1500));
  }
  // 浏览器中转整轮失败：连续 2 轮即熔断 5 分钟，期间 gdstudio 依赖请求快速失败（站点卡顿主因）
  gdstudioFailStreak++;
  if (gdstudioFailStreak >= 2) {
    gdstudioDownUntil = Date.now() + 5 * 60 * 1000;
    console.log('[relay] gdstudio 连续整轮失败，熔断浏览器中转 5 分钟');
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

/* 统一音频 MIME：B 站 DASH 音轨是 mp4a（mp4 容器）且 CDN 返回 application/octet-stream，
   必须按 audio/mp4 提供，否则浏览器无法解码 */
function normalizeAudioType(ct, url) {
  const u = String(url || '').toLowerCase();
  if (/bilivideo|\.m4s(\?|$)/.test(u)) return 'audio/mp4';
  const s = String(ct || '').toLowerCase();
  if (/mp4|m4a|aac/.test(s)) return 'audio/mp4';
  return 'audio/mpeg';
}

/* 并行抢占式取流：同时向主/备用线路发起请求，谁先给出可用的 200/206 响应就用谁，
   其余请求立即取消。解决单个 CDN 节点抽风/变慢导致切歌卡十几秒的问题 */
async function fetchAudioFirst(urls, range) {
  const list = [...new Set((urls || []).filter(Boolean))];
  if (!list.length) return null;
  const controllers = list.map(() => new AbortController());
  const timers = [];
  const attempts = list.map((u, i) => {
    const ctl = controllers[i];
    timers.push(setTimeout(() => { try { ctl.abort(); } catch (_) {} }, 8000));
    return fetch(u, { headers: audioRequestHeaders(u, range), signal: ctl.signal })
      .then((r) => ({ r, u, i }))
      .catch(() => null);
  });
  const wrapped = attempts.map((p) => p.then((res) => new Promise((resolve, reject) => {
    if (!res) return reject(new Error('request failed'));
    if (res.r.ok || res.r.status === 206) return resolve(res);
    if (res.r.body) res.r.body.cancel().catch(() => {});
    reject(new Error(`status ${res.r.status}`));
  })));
  const cleanup = (winnerIdx) => {
    timers.forEach((t) => clearTimeout(t));
    controllers.forEach((ctl, i) => { if (i !== winnerIdx) { try { ctl.abort(); } catch (_) {} } });
  };
  try {
    const winner = await Promise.any(wrapped);
    cleanup(winner.i);
    if (winner.i !== 0) console.log(`[relay] 取流采用备用线路 #${winner.i}`);
    return { upstream: winner.r, url: winner.u };
  } catch {
    cleanup(-1);
    return null;
  }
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
  let type = 'audio/mpeg';
  try {
    const metaFile = file + '.type';
    if (fs.existsSync(metaFile)) {
      const saved = fs.readFileSync(metaFile, 'utf8').trim();
      if (saved) type = saved;
    }
  } catch { /* ignore */ }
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
      'Content-Type': type,
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Length': String(size), 'Content-Type': type });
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
  let altUrls = [];
  if (out) {
    try {
      const j = JSON.parse(out.text);
      audioUrl = j.url || (j.data && j.data.url) || null;
      if (Array.isArray(j.alt)) altUrls = j.alt.filter((u) => typeof u === 'string' && u).slice(0, 2);
    } catch { /* ignore */ }
  }
  if (!audioUrl) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'no audio url', id, source }));
  }

  // 3. Node 直连音频 CDN：主/备用线路并行抢占取流；边转发给客户端边写磁盘缓存（透传 Range）
  const tmp = cachedFile + '.tmp';
  const candidateUrls = [audioUrl, ...altUrls].filter(Boolean);
  try {
    const picked = await fetchAudioFirst(candidateUrls, req.headers.range);
    if (picked) {
      const upstream = picked.upstream;
      const tryUrl = picked.url;
      const fullFetch = !req.headers.range || /^bytes=0-?\d*$/.test(req.headers.range) && !/bytes=\d+-\d+/.test(req.headers.range);
      const audioType = normalizeAudioType(upstream.headers.get('content-type'), tryUrl);
      console.log(`[relay] stream direct ${id} status=${upstream.status}`);
      res.writeHead(upstream.status, {
        'Content-Type': audioType,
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
                try { fs.writeFileSync(cachedFile + '.type', audioType); } catch { /* ignore */ }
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
    console.log(`[relay] 直连线路均不可用，改用浏览器代取 ${id}`);
  } catch (e) {
    console.log(`[relay] 取流异常(${e.message})，改用浏览器代取 ${id}`);
  }

  // 4. 兜底：仅当 relay 的 Chrome 已在运行时才用浏览器整段取回（限时 5s）；
  //    不再为一次取流临时启动 9 个 Chrome 进程（拖慢切歌且白占内存）
  if (!browser || !page || page.isClosed()) {
    res.writeHead(502);
    return res.end('audio fetch failed');
  }
  try {
    const p = page;
    const evalPromise = p.evaluate(async (u) => {
      const r = await fetch(u);
      if (!r.ok) return null;
      const bytes = new Uint8Array(await r.arrayBuffer());
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return btoa(bin);
    }, audioUrl).catch(() => null);
    const timer = new Promise((resolve) => setTimeout(() => resolve(null), 5000));
    const b64 = await Promise.race([evalPromise, timer]);
    if (!b64 || b64.length < 1500) {
      res.writeHead(502);
      return res.end('audio fetch failed');
    }
    fs.writeFileSync(cachedFile, Buffer.from(b64, 'base64'));
    try { fs.writeFileSync(cachedFile + '.type', normalizeAudioType('', audioUrl)); } catch { /* ignore */ }
    enforceCacheQuota();
    console.log(`[relay] stream via browser ${id} cached`);
    serveCachedFile(req, res, cachedFile);
  } catch (e) {
    if (!res.headersSent) res.writeHead(502);
    res.end('audio fetch failed');
  }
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
    let altUrls = [];
    if (out) {
      try {
        const j = JSON.parse(out.text);
        audioUrl = j.url || (j.data && j.data.url) || null;
        if (Array.isArray(j.alt)) altUrls = j.alt.filter((u) => typeof u === 'string' && u).slice(0, 2);
      } catch { /* ignore */ }
    }
    if (!audioUrl) return done({ ok: false, error: 'no url' });
    const picked = await fetchAudioFirst([audioUrl, ...altUrls], null);
    if (!picked || !picked.upstream.body) return done({ ok: false, error: 'audio fetch failed' });
    const upstream = picked.upstream;
    const audioType = normalizeAudioType(upstream.headers.get('content-type'), picked.url);
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      ws.on('error', reject);
      Readable.fromWeb(upstream.body).pipe(ws).on('finish', resolve).on('error', reject);
    });
    const size = fs.statSync(tmp).size;
    if (size > 1024) {
      fs.renameSync(tmp, cachedFile);
      try { fs.writeFileSync(cachedFile + '.type', audioType); } catch { /* ignore */ }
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
  // 后台预解析常用上游域名，配合 DNS 缓存消除首次连接时的解析等待
  ['music.163.com', 'api.bilibili.com', 'search.kuwo.cn', 'antiserver.kuwo.cn', 'm.kuwo.cn'].forEach((h) => {
    try { dns.lookup(h, () => {}); } catch { /* ignore */ }
  });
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
