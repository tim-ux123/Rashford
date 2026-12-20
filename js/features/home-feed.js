/**
 * 网易云式首页发现流（桌面端）：每日推荐 / 推荐歌单 / 榜单精选 / 最近常听
 * 各区块独立加载、骨架屏先行、失败可重试；点击卡片入队播放
 */

import { API, RADAR_PLAYLISTS, normalizeArtistText } from "../constants.js";
import { buildDailyRecommendations, getRecentSongs, SCENES } from "./fun-tools.js";
import { buildRadarRecommendations } from "./radar.js?v=20261220e";
import { getHolidayInfo } from "./holidays.js";

// 官方公开歌单（id 已实测有效，含名称/封面/播放量）
const RECOMMENDED_PLAYLISTS = [
    { id: "2809513713", name: "欧美热歌" },
    { id: "180106", name: "UK 排行榜周榜" },
    { id: "3812895", name: "Beatport 电子舞曲" },
    { id: "71384707", name: "古典净化" },
];

let ctx = null; // { state, dom, callbacks }
const loaded = { combined: [], daily: [], recent: [], charts: [], playlists: [], favpls: [] };

function esc(v) {
    return String(v == null ? "" : v)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmtPlays(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, "")}亿`;
    if (n >= 10000) return `${Math.round(n / 10000)}万`;
    return String(n);
}

function picSrc(url, size) {
    const p = typeof url === "string" ? url.trim() : "";
    if (!p) return "";
    const abs = p.startsWith("//") ? "https:" + p : p;
    if (!/^https?:/i.test(abs)) return "";
    return abs.includes("?param=") || abs.includes("=avatar") ? abs : `${abs}?param=${size}y${size}`;
}

/* 文字占位封面识别：网易云默认灰块封面 id / JOOX 生成的首字色块，一律视为无封面 */
const TILE_PIC_RE = /109951163188086920|image\.joox\.com\/JOOXcover/i;
function realPicOf(song, size = 300) {
    const p = picSrc(song && song.pic, size);
    return p && !TILE_PIC_RE.test(p) ? p : "";
}

/* 无真封面的歌：按 歌名+歌手 在网易云反查真封面。
   并发限流 2 + 错峰间隔，避免一波请求触发网易云"操作频繁"限流；
   失败（限流/网络抖动）自动延迟重试，不再一次失败就永远留占位图标 */
const feedCoverCache = new Map();   // key -> url|""（""=确认无匹配，终态）
const feedCoverPending = new Map(); // key -> [el...] 在途请求的等待元素
const feedCoverQueue = [];
let feedCoverWorkers = 0;
const FEED_COVER_CONCURRENCY = 4;
const FEED_COVER_GAP = 120;

function normName(v) {
    return String(v || "").toLowerCase().replace(/[\s\p{P}·]/gu, "");
}

function applyCoverTo(el, url) {
    if (!url || !el || !el.isConnected) return;
    const host = el;
    const old = host.querySelector("img");
    if (old) old.remove();
    const icon = host.querySelector("i");
    if (icon) icon.remove();
    const im = document.createElement("img");
    im.alt = "";
    im.loading = "lazy";
    im.src = url;
    im.addEventListener("error", () => im.remove(), { once: true });
    host.appendChild(im);
}

function settleFeedCover(key, url) {
    feedCoverCache.set(key, url);
    const els = feedCoverPending.get(key) || [];
    feedCoverPending.delete(key);
    els.forEach((el) => applyCoverTo(el, url));
}

async function runFeedCover(job) {
    const { song, key } = job;
    try {
        // 快路径：有 pic_id 直接解析封面图（types=pic ~0.3s），比整曲搜索快一个数量级
        const picId = String(song.pic_id || "");
        if (picId && !/^(https?:)?\/\//.test(picId) && (song.source || "netease") === "netease") {
            try {
                const picData = await API.fetchJson(API.getPicUrl(song));
                if (picData && picData.url) { settleFeedCover(key, picSrc(picData.url, 300)); return; }
            } catch (_) { /* 降级走搜索兜底 */ }
        }
        const artist = Array.isArray(song.artist) ? song.artist.join(" ") : String(song.artist || "");
        const nameN = normName(song.name);
        const baseN = normName(baseName(song.name));
        const artistN = normName(artist);
        const list = await API.search(`${song.name} ${artist}`.trim(), "netease", 10, 1);
        const cands = (Array.isArray(list) ? list : []).filter((s) => s && s.pic && !TILE_PIC_RE.test(s.pic) && (
            normName(s.name) === nameN || (baseN && (normName(s.name) === baseN || normName(s.name).startsWith(baseN)))
        ));
        // 同名候选里必须歌手也对得上，避免配成其他歌手的翻唱封面
        const rArtist = (s) => normName(Array.isArray(s.artist) ? s.artist.join(" ") : String(s.artist || ""));
        const hit = (artistN && cands.find((s) => { const a = rArtist(s); return a && (a.includes(artistN) || artistN.includes(a)); })) || null;
        if (hit) { settleFeedCover(key, picSrc(hit.pic, 300)); return; }
        // 网易云无版权（如周杰伦）：回落 QQ 音乐官方曲库取封面
        try {
            const tx = await API.search(`${song.name} ${artist}`.trim(), "tencent", 8, 1);
            const tc = (Array.isArray(tx) ? tx : []).filter((s) => s && s.pic && !TILE_PIC_RE.test(s.pic) && (normName(s.name) === nameN || (baseN && normName(s.name) === baseN)));
            const tArtist = (s) => normName(Array.isArray(s.artist) ? s.artist.join(" ") : String(s.artist || ""));
            const tHit = (artistN && tc.find((s) => { const a = tArtist(s); return a && (a.includes(artistN) || artistN.includes(a)); })) || tc[0] || null;
            if (tHit) { settleFeedCover(key, picSrc(tHit.pic, 300)); return; }
        } catch (_) { /* 忽略 */ }
        settleFeedCover(key, "");
    } catch (e) {
        // 重试节奏 6s/12s/18s，跨过网易云限流 30s 冷却窗口
        if (job.attempt < 3) {
            job.attempt += 1;
            setTimeout(() => { feedCoverQueue.push(job); pumpFeedCovers(); }, 6000 * job.attempt);
        } else {
            settleFeedCover(key, "");
        }
    }
}

function pumpFeedCovers() {
    while (feedCoverWorkers < FEED_COVER_CONCURRENCY && feedCoverQueue.length) {
        const job = feedCoverQueue.shift();
        feedCoverWorkers++;
        runFeedCover(job).finally(() => {
            feedCoverWorkers--;
            setTimeout(pumpFeedCovers, FEED_COVER_GAP);
        });
    }
}

function resolveFeedCover(song, el) {
    if (!song || !song.name || !el) return;
    const key = `${song.source || "netease"}:${song.id || song.url_id || song.name}`;
    if (feedCoverCache.has(key)) return applyCoverTo(el, feedCoverCache.get(key));
    if (feedCoverPending.has(key)) { feedCoverPending.get(key).push(el); return; }
    feedCoverPending.set(key, [el]);
    feedCoverQueue.push({ song, key, attempt: 0 });
    pumpFeedCovers();
}

/* 渲染后就地补齐：所有仍是占位图的卡片异步反查真封面 */
function fillMissingCovers(scope, songs) {
    scope.querySelectorAll("[data-hf-nocov]").forEach((node) => {
        const s = songs[Number(node.getAttribute("data-hf-nocov"))];
        if (s) resolveFeedCover(s, node);
    });
}

const REFRESH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>';

function sectionShell(key, title, sub) {
    return `<section class="hf-section" data-hf-section="${key}">
        <div class="hf-head">
            <h3 class="hf-title">${esc(title)}</h3>
            ${sub ? `<span class="hf-sub">${esc(sub)}</span>` : ""}
            <button type="button" class="hf-refresh" data-hf-refresh="${key}" title="刷新">${REFRESH_SVG}</button>
        </div>
        <div class="hf-body" data-hf-body="${key}">${skeletonHtml(key)}</div>
    </section>`;
}

function skeletonHtml(key) {
    const cls = key === "charts" ? "hf-skeleton hf-skeleton--charts"
        : key === "daily" ? "hf-skeleton hf-skeleton--daily"
        : key === "combined" ? "hf-skeleton hf-skeleton--combined"
        : "hf-skeleton hf-skeleton--grid";
    const n = key === "charts" ? 3 : key === "playlists" ? 4 : key === "combined" ? 8 : 6;
    return `<div class="${cls}">${Array.from({ length: n }, () => "<i></i>").join("")}</div>`;
}

function errorHtml(key, msg) {
    return `<div class="hf-error"><span>${esc(msg || "加载失败，请稍后重试")}</span><button type="button" class="hf-retry" data-hf-refresh="${key}">重试</button></div>`;
}

function bodyOf(key) {
    return document.querySelector(`.hf-body[data-hf-body="${key}"]`);
}

/* 单源限时：任一数据源挂起/慢速时截断兜底，保证区块总能渲染而不是无限骨架 */
function withCap(promise, ms, fallback) {
    return Promise.race([
        Promise.resolve(promise).catch(() => fallback),
        new Promise((r) => setTimeout(() => r(fallback), ms)),
    ]);
}

/* 本地 feed 缓存（stale-while-revalidate）：首帧用缓存秒出内容，后台拉新数据静默替换 */
const FEED_CACHE_KEY = "rfFeedCache.v3";
function readFeedCache() {
    try { return JSON.parse(localStorage.getItem(FEED_CACHE_KEY) || "null") || {}; } catch (_) { return {}; }
}
function patchFeedCache(part) {
    try { localStorage.setItem(FEED_CACHE_KEY, JSON.stringify({ ...readFeedCache(), ...part })); } catch (_) { /* 存满忽略 */ }
}

/* ─── 周杰伦加权池：QQ音乐官方目录（酷我/JOOX 已按用户要求下架）──
   每天从曲池随机轮换选曲，封面缺失由 runFeedCover 反查兜底 */
const JAY_CACHE_KEY = "rfFeedJayBoost.v9";
const JAY_LAST_KEY = "rfFeedJayLastPicks";
const isJaySong = (s) => /周杰伦|周杰倫|jay\s*chou/i.test(String(Array.isArray(s && s.artist) ? s.artist.join(" ") : (s && (s.artist || s.artists)) || ""));
const baseName = (v) => String(v || "").replace(/[（(【\[|].*$/, "").trim();

/* 只要周杰伦原唱：版本号过滤（DJ/伴奏/纯音乐/Live/演唱会/翻唱/AI/搞笑/Demo/串烧/加速等）+ 主歌手必须是周杰伦 */
const JAY_VERSION_RE = /dj|remix|live|现场|演唱会|演唱會|音乐会|音樂會|伴奏|纯音乐|純音樂|钢琴|鋼琴|大提琴|小提琴|弦乐|弦樂|翻唱|cover|搞笑|恶搞|鬼畜|\bAI\b|ai版|片段|铃声|鈴聲|八音盒|加速|减速|ktv|demo|mp3|串烧|串燒|\+/i;
const isJayOriginal = (s) => {
    if (!s || !s.name || JAY_VERSION_RE.test(String(s.name))) return false;
    const list = Array.isArray(s.artist) ? s.artist : String(s.artist || s.artists || "").split(/[/&,、]/);
    const main = String(list[0] || "").trim();
    return /^周杰伦|jay\s*chou/i.test(main);
};
/* 周杰伦录音室专辑+知名单曲目录白名单：过滤酷我冒名上传（如标注"周杰伦"的《土耳其进行曲》） */
const JAY_SONGS = new Set(("可爱女人 完美主义 星晴 娘子 斗牛 黑色毛衣 和平 反方向的钟 爱在西元前 爸我回来了 简单爱 忍者 开不了口 威廉古堡 双截棍 安静 对不起 上海一九四三 蜗牛 半兽人 半岛铁盒 暗号 龙拳 火车叨位去 分裂 爷爷泡的茶 最后的战役 米兰的小铁匠 回到过去 以父之名 懦夫 晴天 三年二班 东风破 你听得到 同一种调调 她的睫毛 爱情悬崖 梯田 双刀 我的地盘 七里香 借口 外婆 将军 搁浅 乱舞春秋 困兽之斗 园游会 止战之殇 轨迹 断了的弦 夜曲 蓝色风暴 四面楚歌 枫 浪漫手机 逆鳞 麦芽糖 珊瑚海 飘移 一路向北 夜的第七章 听妈妈的话 千里之外 本草纲目 退后 红模仿 心雨 白色风车 迷迭香 菊花台 黄金甲 牛仔很忙 彩虹 青花瓷 阳光宅男 蒲公英的约定 无双 我不配 扯 甜甜的 最长的电影 龙战骑士 给我一首歌的时间 蛇舞 花海 魔术先生 说好的幸福呢 兰亭序 流浪诗人 时光机 乔克叔叔 稻香 说了再见 烟花易冷 免费教学录影带 好久不见 雨下一整晚 嘻哈空姐 我落泪情绪零碎 爱的飞行日记 自导自演 跨时代 超人不会飞 红尘客栈 梦想启动 大笨钟 哪里都是你 乌克丽丽 明明就 比较安静 手语 手写的从前 算什么男人 哎呦不错哦 鞋子特大号 听爸爸的话 美人鱼 听见下雨的声音 爱情废柴 床边故事 说走就走 一点点 前世情人 英雄 不该 土耳其冰淇淋 告白气球 等你下课 最伟大的作品 还在流浪 说好不哭 mojito 圣诞星 粉色海洋 红颜如霜 错过的烟火 我是如此相信 蓝色飞扬 不走寻常路 周大侠 琴伤 水手怕水 世界末日 皮影戏 公主病 疗伤烧肉粽 天涯过客 我要夏天 一口气全念着 我的空间").split(" "));
const isJayCatalog = (s) => JAY_SONGS.has(normName(baseName((s && s.name) || "")));

/* 卡片歌手显示：周杰伦原唱的 feat. 曲目（说好不哭/等你下课等）只署"周杰伦"；其余也统一归并繁体写法 */
const displayArtist = (s) => {
    const raw = Array.isArray(s && s.artist) ? s.artist.join(" / ") : String((s && (s.artist || s.artists)) || "");
    if (isJaySong(s) && isJayCatalog(s)) return "周杰伦";
    return normalizeArtistText(raw);
};

async function getJayChouBoost() {
    const today = new Date().toISOString().slice(0, 10);
    // 每天从当日曲池随机选曲：刷新一次就换（如《蒲公英的约定》→《晴天》），不再固定同一批
    const rot = (list, n) => {
        const out = [];
        const len = (list || []).length;
        if (!len) return out;
        const start = Math.floor(Math.random() * len);
        for (let i = 0; i < n; i++) out.push(list[(start + i) % len]);
        return out;
    };
    const pickKw = (list, n = 1) => {
        const covered = (list || []).filter((s) => realPicOf(s, 300));
        return rot(covered.length >= 2 ? covered : list, n);
    };
    const pickPair = (neList, kwList) => {
        let last = [];
        try { last = JSON.parse(localStorage.getItem(JAY_LAST_KEY) || "[]"); } catch (_) { /* 忽略 */ }
        let picks = [];
        for (let attempt = 0; attempt < 8; attempt++) {
            picks = [...rot(neList, 1), ...pickKw(kwList)];
            const fresh = picks.filter((s) => !last.includes(String(s.id || s.url_id || s.name)));
            if (fresh.length === picks.length) break;
        }
        try { localStorage.setItem(JAY_LAST_KEY, JSON.stringify(picks.map((s) => String(s.id || s.url_id || s.name)))); } catch (_) { /* 存满忽略 */ }
        return picks;
    };
    try {
        const raw = JSON.parse(localStorage.getItem(JAY_CACHE_KEY) || "null");
        if (raw && raw.day === today && Array.isArray(raw.netease) && Array.isArray(raw.tencent) && (raw.netease.length || raw.tencent.length)) {
            return pickPair(raw.netease, raw.tencent);
        }
    } catch (_) { /* 缓存损坏则重取 */ }
    // 用户规则：周杰伦只用 QQ 音乐正版曲库（网易云无版权，结果多为精选集/Live 等非正版版本），
    // 酷我/JOOX 已下架；QQ 多取页数以扩大官方目录白名单覆盖
    const tx = await Promise.all([1, 2, 3, 4, 5, 6].map((pg) => API.search("周杰伦", "tencent", 30, pg).catch(() => []))).then((a) => a.flat());
    // 时长过滤：正版录音室曲目均 >90s，剔除片段/彩铃类短音频（如 21 秒的《花海》切片）
    const valid = (list) => (Array.isArray(list) ? list : []).filter((s) => s && s.name && (s.id || s.url_id) && isJayOriginal(s)
        && !(Number(s.duration) > 0 && Number(s.duration) < 90000));
    const nePool = [];
    // QQ 目录歌名白名单过滤，剔除翻唱/AI 冒名条目
    const seenId = new Set();
    const txPool = valid(Array.isArray(tx) ? tx : []).filter((s) => {
        const id = String(s.id || s.url_id || "");
        if (!id || seenId.has(id)) return false;
        if (!isJayCatalog(s)) return false;
        seenId.add(id);
        return true;
    }).slice(0, 40);
    // 有封面的排前面：轮换优先选到"图全"的歌，减少占位图标出现
    txPool.sort((a, b) => (realPicOf(b, 300) ? 1 : 0) - (realPicOf(a, 300) ? 1 : 0));
    if (nePool.length || txPool.length) {
        try { localStorage.setItem(JAY_CACHE_KEY, JSON.stringify({ day: today, netease: nePool, tencent: txPool })); } catch (_) { /* 存满忽略 */ }
    }
    return pickPair(nePool, txPool);
}

/* ─── 周杰伦专属歌单卡：复用跨源曲池（QQ 官方目录白名单过滤），播放走跨源兜底链路 ─── */
async function buildJayChouPlaylist() {
    try {
        await getJayChouBoost().catch(() => []);   // 确保当日曲池缓存已建（与每日推荐共用，不重复打接口）
        const raw = JSON.parse(localStorage.getItem(JAY_CACHE_KEY) || "null");
        const kw = raw && Array.isArray(raw.tencent) ? raw.tencent : [];
        const ne = raw && Array.isArray(raw.netease) ? raw.netease : [];
        const seen = new Set();
        const tracks = [];
        for (const s of [...kw, ...ne]) {
            if (!s || !s.name || !isJayOriginal(s)) continue;
            const k = `${s.source || "netease"}:${s.id || s.url_id || s.name}`;
            if (seen.has(k)) continue;
            seen.add(k);
            tracks.push(s);
            if (tracks.length >= 40) break;
        }
        if (tracks.length < 10) return null;
        const coverSong = tracks.find((s) => realPicOf(s, 300));
        return {
            name: "周杰伦 · 经典歌单",
            badge: "🎧 周杰伦",
            cover: (coverSong && coverSong.pic) || "",
            tracks,
            playCount: 0,
            // 伪歌单专用 id：详情弹层按 __full 缓存直接秒开，且不参与收藏
            fallbackId: "__jay__",
            fallbackName: "周杰伦 · 经典歌单",
            __full: true,
        };
    } catch (_) {
        return null;
    }
}

/* ─── 一次性清理（用户规则）：播放列表/收藏里的周杰伦非正版条目 → QQ 音乐正版 ───
   非正版判定：source ≠ tencent（酷我/网易云残留），或未过原唱/官方目录白名单校验，
   或时长 <90s 的片段切片（如 5 秒《夜曲》、21 秒《花海》）。
   替换：按歌名搜 QQ 官方目录取正版、原位替换（保留收藏分组等自定义字段）；QQ 无正版则剔除。 */
const isJayOfficialQQ = (s) => Boolean(s) && s.source === "tencent" && isJayOriginal(s) && isJayCatalog(s)
    && !(Number(s.duration) > 0 && Number(s.duration) < 90000);

export async function migrateJaySongsToQQ(state) {
    let replaced = 0;
    let removed = 0;
    const hitCache = new Map();   // 同一歌名只查一次 QQ
    for (const list of [state.playlistSongs, state.favoriteSongs]) {
        if (!Array.isArray(list)) continue;
        for (let i = 0; i < list.length; i++) {
            const s = list[i];
            if (!s || !isJaySong(s) || isJayOfficialQQ(s)) continue;
            const name = baseName(s.name || "");
            const key = normName(name);
            if (!key) continue;
            if (!hitCache.has(key)) {
                const tx = await API.search(name, "tencent", 10, 1).catch(() => []);
                hitCache.set(key, (Array.isArray(tx) ? tx : []).find((t) => t && t.id
                    && isJayOriginal(t) && isJayCatalog(t)
                    && normName(baseName(t.name || "")) === key
                    && !(Number(t.duration) > 0 && Number(t.duration) < 90000)) || null);
            }
            const official = hitCache.get(key);
            if (official) {
                list[i] = { ...official, folders: Array.isArray(s.folders) ? s.folders : official.folders };
                replaced++;
            } else {
                list.splice(i, 1);
                i--;
                removed++;
            }
        }
    }
    return { replaced, removed };
}

/* ─── 每日推荐：纯按收藏/歌单/听歌习惯生成（用户规则：不再掺周杰伦加权）；缓存先行秒出 ─── */
function renderDaily(el, songs) {
    el.innerHTML = `<div class="hf-daily-row">${songs.map((s, i) => {
        const cover = realPicOf(s, 300);
        return `<button type="button" class="hf-daily-card" data-hf-play="daily" data-hf-idx="${i}" title="播放《${esc(s.name)}》">
            ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : `<span class="hf-daily-noimg" data-hf-nocov="${i}"><i class="fas fa-music"></i></span>`}
            <span class="hf-daily-shade"></span>
            <span class="hf-daily-meta">
                <span class="hf-daily-name">${esc(s.name)}</span>
                <span class="hf-daily-artist">${esc(displayArtist(s))}</span>
            </span>
            <span class="hf-daily-play">${PLAY_SVG}</span>
        </button>`;
    }).join("")}</div>`;
    bindImgs(el);
    fillMissingCovers(el, songs);
}

async function loadDaily(force) {
    const el = bodyOf("daily");
    if (!el) return;
    const memCache = loaded.daily && loaded.daily.length >= 6 ? loaded.daily : readFeedCache().daily;
    const hasShown = Array.isArray(memCache) && memCache.length >= 6;
    if (hasShown) renderDaily(el, memCache);   // 缓存秒出，后台换新
    else el.innerHTML = skeletonHtml("daily");
    try {
        const personal = await withCap(buildDailyRecommendations(ctx.state), 20000, []);
        const songs = (Array.isArray(personal) ? personal : []).filter((s) => s && s.name).slice(0, 10);
        if (songs.length >= 6) {
            loaded.daily = songs;
            patchFeedCache({ daily: songs });
            renderDaily(el, songs);
            return;
        }
        // 数量不足（上游限流只剩零星几首）：有缓存继续显示，无缓存 5 秒后重试一次
        if (hasShown) return;
        if (!force) { setTimeout(() => loadDaily(true), 5000); return; }
        throw new Error("暂无推荐");
    } catch (e) {
        if (!force && !hasShown) { setTimeout(() => loadDaily(true), 5000); return; }
        if (!hasShown) el.innerHTML = errorHtml("daily", "每日推荐生成失败");
    }
}

/* ─── 推荐歌单：官方榜单全量曲目 + 歌单广场多分类预览，每次刷新换一批 ─── */
// 网易云官方榜单（id 实测匿名可加载；热歌/新歌/飙升已并入跨平台热歌榜卡）
const OFFICIAL_BOARD_PLAYLISTS = [
    { id: "13372522766", name: "潮流风向榜" },
    { id: "2884035", name: "原创榜" },
    { id: "14028249541", name: "全球说唱榜" },
    { id: "60198", name: "美国Billboard榜" },
    { id: "71384707", name: "古典榜" },
    { id: "180106", name: "UK排行榜" },
    { id: "60131", name: "日本Oricon榜" },
    { id: "5059633707", name: "摇滚榜" },
];

function plGridHtml(metas) {
    return `<div class="hf-pl-grid">${metas.map((m, i) => {
        // 优先用歌单第一首歌的真实封面，其次才是歌单自身封面（过滤文字占位块）
        const cover = realPicOf((m.tracks && m.tracks[0]) || null, 300) || (TILE_PIC_RE.test(m.cover || "") ? "" : picSrc(m.cover, 300));
        const coverInner = cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<span class="hf-pl-noimg"><i class="fas fa-headphones"></i></span>';
        return `<button type="button" class="hf-pl-card" data-hf-play="playlist" data-hf-idx="${i}" title="查看歌单《${esc(m.name || m.fallbackName)}》">
            <span class="hf-pl-cover">
                ${coverInner}
                <span class="hf-pl-plays"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>${esc(m.badge || fmtPlays(m.playCount))}</span>
                <span class="hf-pl-fab">${PLAY_SVG}</span>
            </span>
            <span class="hf-pl-name">${esc(m.name || m.fallbackName)}</span>
        </button>`;
    }).join("")}</div>`;
}

async function loadPlaylists() {
    const el = bodyOf("playlists");
    if (!el) return;
    const cachedPls = readFeedCache().playlists;
    if (Array.isArray(cachedPls) && cachedPls.length >= 6) {
        // 缓存先行：上次看过的歌单立刻回显，新数据到了再整体替换
        loaded.playlists = cachedPls;
        el.innerHTML = plGridHtml(cachedPls);
        bindImgs(el);
    } else {
        el.innerHTML = skeletonHtml("playlists");
    }
    const [topPool, combined, jayPl, boardMetas] = await Promise.all([
        // 官方歌单池多分类并行：热门/流行/说唱/电子/民谣，合并去重后池子更大
        withCap(Promise.all(["热门", "流行", "说唱", "电子", "民谣"].map((cat) => API.getTopPlaylists(cat, 0).catch(() => [])))
            .then((lists) => {
                const seenCat = new Set();
                return lists.flat().filter((pl) => {
                    if (!pl || !pl.id || seenCat.has(pl.id)) return false;
                    seenCat.add(pl.id);
                    return true;
                });
            }), 9000, []),
        withCap(buildCombined(), 10000, null),
        withCap(buildJayChouPlaylist(), 10000, null),
        withCap(Promise.all(OFFICIAL_BOARD_PLAYLISTS.map((b) => API.getPlaylistFull(b.id, 200).catch(() => null)))
            .then((list) => list.map((full, i) => {
                if (!full || !Array.isArray(full.tracks) || full.tracks.length < 5) return null;
                return { ...full, name: full.name || OFFICIAL_BOARD_PLAYLISTS[i].name, badge: "📊 官方榜", fallbackId: OFFICIAL_BOARD_PLAYLISTS[i].id, fallbackName: OFFICIAL_BOARD_PLAYLISTS[i].name, __full: true };
            }).filter(Boolean)), 12000, []),
    ]);
    const metas = [];
    const renderPl = () => {
        loaded.playlists = metas;
        el.innerHTML = plGridHtml(metas);
        bindImgs(el);
        patchFeedCache({ playlists: metas.map((m) => ({ ...m, tracks: (m.tracks || []).slice(0, 120) })) });
    };
    if (combined) metas.push(combined);   // 跨平台热歌榜作为第一张歌单卡
    if (jayPl) metas.push(jayPl);         // 周杰伦专属歌单紧随其后
    metas.push(...boardMetas);            // 官方榜单：曲目全量、每天更新
    if (metas.length) renderPl();         // 第一批先渲染，歌单广场预览稍后追加
    // 门槛：真实封面 + 播放量 10 万以上；打乱后取候选
    const boardIds = new Set(OFFICIAL_BOARD_PLAYLISTS.map((b) => b.id));
    const pool = (Array.isArray(topPool) ? topPool : []).filter((pl) =>
        pl.trackCount >= 15 && pl.cover && !TILE_PIC_RE.test(pl.cover) && pl.playCount >= 100000 && !boardIds.has(pl.id));
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    // 错峰并发拉详情：网易云已把用户歌单匿名曲目锁到 10 首（官方榜单不受影响），
    // 因此广场卡按"10 首预览"收录——主题多样、可直接播放，点开见精选预览
    const candidates = pool.slice(0, 10);
    const detailedRaw = await withCap(Promise.allSettled(candidates.map(async (pl, i) => {
        await new Promise((r) => setTimeout(r, i * 120));
        // 按歌单官方真实曲目数全量拉取（上限 200 为接口天花板），不足标称数时 relay 会用 trackIds 自动补全
        const full = await API.getPlaylistFull(pl.id, Math.min(200, Math.max(30, Number(pl.trackCount) || 30)));
        const n = (full.tracks || []).length;
        if (!n || n < 8) return null;   // 零星几首的异常结果才剔除
        return { ...full, fallbackId: pl.id, fallbackName: pl.name, __full: true };
    })), 20000, []);
    const detailed = detailedRaw.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value).slice(0, 9);
    metas.push(...detailed);
    // 官方池拉取失败：回退到内置的 4 张备用精选
    if (!metas.length) {
        const results = await Promise.allSettled(RECOMMENDED_PLAYLISTS.map((p) => API.getPlaylistFull(p.id, 3)));
        results.forEach((r, i) => {
            if (r.status === "fulfilled" && r.value && Array.isArray(r.value.tracks) && r.value.tracks.length) {
                metas.push({ ...r.value, fallbackId: RECOMMENDED_PLAYLISTS[i].id, fallbackName: RECOMMENDED_PLAYLISTS[i].name });
            }
        });
    }
    if (!metas.length) { el.innerHTML = errorHtml("playlists"); return; }
    renderPl();
}

/* ─── 私人雷达：主页独立一行大卡，点击直接进探索雷达 ─── */
function loadRadar(force) {
    const el = bodyOf("radar");
    if (!el) return;
    el.innerHTML = `<button type="button" class="hf-radar-hero" data-hf-radar title="进入私人雷达">
        <span class="hf-radar-cover hf-radar-hero-cover">
            <span class="hf-radar-sweep"></span><span class="hf-radar-ring"></span><span class="hf-radar-ring hf-radar-ring2"></span>
            <i class="fas fa-satellite-dish"></i>
            <span class="hf-radar-sub">更新 20 首</span>
        </span>
        <span class="hf-radar-hero-text">
            <span class="hf-radar-hero-title">私人雷达</span>
            <span class="hf-radar-hero-sub">按你的口味混播 · 每天更新 20 首</span>
        </span>
        <span class="hf-radar-hero-play">${PLAY_SVG}</span>
    </button>`;
    hydrateRadarCard(Boolean(force));
}

/* ─── 私人雷达卡封面：永远取当前雷达批次的第一首歌，点刷新即换（网易云同款做法） ─── */
let radarBatch = null;
async function hydrateRadarCard(force) {
    const card = document.querySelector(".hf-radar-cover");
    if (!card) return;
    const applyCover = (song, count) => {
        const pic = realPicOf(song, 300);
        if (!pic) return;
        card.classList.add("hf-radar-photo");
        const old = card.querySelector("img");
        if (old) old.remove();
        card.insertAdjacentHTML("afterbegin", `<img src="${esc(pic)}" alt="" loading="lazy">`);
        const sub = card.querySelector(".hf-radar-sub");
        if (sub && count) sub.textContent = `更新 ${count} 首`;
    };
    try {
        if (force || !radarBatch) {
            radarBatch = await buildRadarRecommendations(ctx.state, {});
        }
        const songs = radarBatch && Array.isArray(radarBatch.songs) ? radarBatch.songs : [];
        if (songs[0]) applyCover(songs[0], songs.length);
    } catch (_) { /* 生成失败保留雷达动画封面 */ }
}

/* ─── 场景电台：六个氛围入口，点击直接匹配歌单连播 ─────────────── */
function loadScenes() {
    const el = bodyOf("scenes");
    if (!el) return;
    el.innerHTML = `<div class="hf-scene-row">${SCENES.map((s) => `
        <button type="button" class="hf-scene-card" data-hf-scene="${esc(s.id)}" title="播放「${esc(s.name)}」场景电台">
            <img src="${esc(s.img)}" alt="${esc(s.name)}" loading="lazy">
            <span class="hf-scene-shade"></span>
            <span class="hf-scene-text">
                <span class="hf-scene-name">${esc(s.name)}</span>
                <span class="hf-scene-desc">${esc(s.desc)}</span>
            </span>
            <span class="hf-scene-play">${PLAY_SVG}</span>
        </button>`).join("")}</div>`;
}

/* ─── 收藏歌单：把喜欢的歌单存下来，主页独立区块随时回看 ─────────── */
const FAV_PL_KEY = "rfFavPlaylists.v1";

function readFavPlaylists() {
    try {
        const raw = JSON.parse(localStorage.getItem(FAV_PL_KEY) || "[]");
        return Array.isArray(raw) ? raw.filter((p) => p && p.id && p.name) : [];
    } catch (_) { return []; }
}

function writeFavPlaylists(list) {
    try { localStorage.setItem(FAV_PL_KEY, JSON.stringify(list.slice(0, 60))); } catch (_) { /* 存满忽略 */ }
}

function isFavPlaylist(id) {
    return readFavPlaylists().some((p) => String(p.id) === String(id));
}

function updateFavPlaylistCover(id, cover) {
    const list = readFavPlaylists();
    const hit = list.find((p) => String(p.id) === String(id));
    if (hit && cover && hit.cover !== cover) {
        hit.cover = cover;
        writeFavPlaylists(list);
        if (typeof window !== "undefined") window.dispatchEvent(new Event("rf:favpls-changed"));
    }
}

function toggleFavPlaylist(pl) {
    const list = readFavPlaylists();
    const i = list.findIndex((p) => String(p.id) === String(pl.id));
    let added = false;
    if (i >= 0) list.splice(i, 1);
    else {
        list.unshift({
            id: String(pl.id),
            name: pl.name || "歌单",
            cover: pl.cover || "",
            playCount: Number(pl.playCount) || 0,
            trackCount: Number(pl.trackCount) || 0,
            addedAt: Date.now(),
        });
        added = true;
    }
    writeFavPlaylists(list);
    if (typeof window !== "undefined") window.dispatchEvent(new Event("rf:favpls-changed"));
    if (ctx && ctx.callbacks && typeof ctx.callbacks.feedNotice === "function") {
        ctx.callbacks.feedNotice(added ? `⭐ 已收藏歌单《${pl.name}》` : `已取消收藏《${pl.name}》`, added ? "success" : "info");
    }
    loadFavPlaylists();
    return added;
}

function loadFavPlaylists() {
    const el = bodyOf("favpls");
    if (!el) return;
    const list = readFavPlaylists();
    loaded.favpls = list.map((p) => ({
        fallbackId: p.id,
        fallbackName: p.name,
        name: p.name,
        cover: p.cover,
        playCount: p.playCount,
        trackCount: p.trackCount,
        tracks: [],
    }));
    if (!list.length) {
        el.innerHTML = `<div class="hf-favpl-empty"><i class="far fa-bookmark"></i>还没有收藏的歌单——点开任意歌单，在弹窗里点“收藏歌单”即可存到这里</div>`;
        return;
    }
    el.innerHTML = `<div class="hf-pl-grid">${loaded.favpls.map((m, i) => {
        const cover = TILE_PIC_RE.test(m.cover || "") ? "" : picSrc(m.cover, 300);
        return `<button type="button" class="hf-pl-card" data-hf-play="favpls" data-hf-idx="${i}" title="查看歌单《${esc(m.name)}》">
            <span class="hf-pl-cover">
                ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<span class="hf-pl-noimg"><i class="fas fa-headphones"></i></span>'}
                <span class="hf-pl-plays"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>${esc(fmtPlays(m.playCount))}</span>
                <span class="hf-pl-fab">${PLAY_SVG}</span>
                <span class="hf-pl-unfav" data-hf-unfav="${i}" title="取消收藏"><i class="fas fa-xmark"></i></span>
            </span>
            <span class="hf-pl-name">${esc(m.name)}</span>
        </button>`;
    }).join("")}</div>`;
    bindImgs(el);
}

/* ─── 榜单精选：榜单卡 + 前三名 ───────────────────────────────── */
/* 榜单精选：热歌/飙升/新歌三大榜 = 网易云对应榜 + QQ巅峰榜 合并排名，其余保留网易云榜 */
const MERGED_CHARTS = [
    { name: "综合热歌榜", neId: "3778678", qq: "26" },
    { name: "综合飙升榜", neId: "19723756", qq: "62" },
    { name: "综合新歌榜", neId: "3779629", qq: "27" },
];

async function loadCharts() {
    const el = bodyOf("charts");
    if (!el) return;
    el.innerHTML = skeletonHtml("charts");
    const keep = RADAR_PLAYLISTS.filter((p) => !MERGED_CHARTS.some((m) => m.neId === p.id)).slice(0, 3);
    const [mergedData, keepResults] = await Promise.all([
        Promise.allSettled(MERGED_CHARTS.map(async (m) => {
            const [pl, board] = await Promise.all([
                API.getPlaylistFull(m.neId, 30),
                API.getTencentBoard(m.qq).catch(() => null),
            ]);
            if (!pl || !Array.isArray(pl.tracks) || !pl.tracks.length) return null;
            const ranked = mergeChartEntries([pl.tracks], board ? [board] : []).slice(0, 50);
            const tracks = ranked.map((e) => e.song);
            return { id: "__merged__", name: m.name, cover: "", playCount: 0, badge: "双平台", trackCount: tracks.length, tracks: tracks.slice(0, 3), __tracks: tracks };
        })),
        Promise.allSettled(keep.map((p) => API.getPlaylistFull(p.id, 3))),
    ]);
    const charts = [];
    mergedData.forEach((r) => { if (r.status === "fulfilled" && r.value) charts.push(r.value); });
    keepResults.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value && r.value.tracks.length) {
            charts.push({ id: keep[i].id, ...r.value });
        }
    });
    if (!charts.length) { el.innerHTML = errorHtml("charts"); return; }
    loaded.charts = charts;
    el.innerHTML = `<div class="hf-chart-grid">${charts.map((c, i) => {
        const cover = realPicOf(c.tracks[0], 200) || (TILE_PIC_RE.test(c.cover || "") ? "" : picSrc(c.cover, 200));
        const rows = c.tracks.slice(0, 3).map((t, ti) => `<li><span class="hf-chart-no hf-chart-no--${ti + 1}">${ti + 1}</span><span class="hf-chart-song">${esc(t.name)}<em> - ${esc(Array.isArray(t.artist) ? t.artist.join("/") : (t.artist || ""))}</em></span></li>`).join("");
        const countText = c.playCount ? `${fmtPlays(c.playCount)}次播放` : esc(c.badge || "");
        return `<button type="button" class="hf-chart-card" data-hf-play="chart" data-hf-idx="${i}" title="查看《${esc(c.name)}》">
            <span class="hf-chart-head"><span class="hf-chart-name">${esc(c.name)}</span><span class="hf-chart-count">${countText}</span></span>
            <span class="hf-chart-main">
                <span class="hf-chart-cover">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ""}<span class="hf-chart-fab">${PLAY_SVG}</span></span>
                <ul class="hf-chart-list">${rows}</ul>
            </span>
        </button>`;
    }).join("")}</div>`;
    bindImgs(el);
}

/* ─── 最近常听：本地听歌统计 ──────────────────────────────────── */
function loadRecent() {
    const el = bodyOf("recent");
    if (!el) return;
    const songs = getRecentSongs(ctx.state, 10).filter((s) => s && s.name);
    loaded.recent = songs;
    if (!songs.length) {
        el.innerHTML = `<div class="hf-empty-inline">还没有播放记录，从上面的推荐开始听歌吧</div>`;
        return;
    }
    el.innerHTML = `<div class="hf-recent-row">${songs.map((s, i) => {
        const cover = realPicOf(s, 200);
        return `<button type="button" class="hf-recent-card" data-hf-play="recent" data-hf-idx="${i}" title="播放《${esc(s.name)}》">
            <span class="hf-recent-cover" ${cover ? "" : `data-hf-nocov="${i}"`}>${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<i class="fas fa-music"></i>'}</span>
            <span class="hf-recent-name">${esc(s.name)}</span>
            <span class="hf-recent-artist">${esc(Array.isArray(s.artist) ? s.artist.join(" / ") : (s.artist || ""))}</span>
        </button>`;
    }).join("")}</div>`;
    bindImgs(el);
    fillMissingCovers(el, songs);
}

function bindImgs(scope) {
    scope.querySelectorAll("img").forEach((img) => {
        img.addEventListener("error", () => img.remove(), { once: true });
    });
}

/* ─── 歌单详情弹层：点卡片先看到曲目列表，再点歌播放 ──────────── */
let detailMask = null;

function fmtDur(ms) {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (!sec) return "";
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function ensureDetailMask() {
    if (detailMask) return detailMask;
    detailMask = document.createElement("div");
    detailMask.className = "hf-mask";
    detailMask.hidden = true;
    detailMask.innerHTML = `<div class="hf-pld" role="dialog" aria-modal="true">
        <button type="button" class="hf-pld-close" title="关闭" aria-label="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        <div class="hf-pld-body" id="hfPldBody"></div>
    </div>`;
    document.body.appendChild(detailMask);
    detailMask.addEventListener("click", (e) => {
        if (e.target === detailMask || e.target.closest(".hf-pld-close")) closeDetail();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !detailMask.hidden) closeDetail();
    });
    // 曲目行点击一次性委托绑定（弹层复用，避免每次打开叠加监听）
    const pldBody = detailMask.querySelector("#hfPldBody");
    pldBody.addEventListener("click", (e) => {
        const row = e.target.closest("[data-pld-idx]");
        if (!row || !pldBody.__tracks || !pldBody.__tracks.length) return;
        ctx.callbacks.playFeedSongs(pldBody.__tracks, Number(row.getAttribute("data-pld-idx")) || 0, `歌单《${pldBody.__name || ""}》`);
        closeDetail();
    });
    return detailMask;
}

function closeDetail() {
    if (detailMask) detailMask.hidden = true;
}

function detailSkeletonHtml() {
    return `<div class="hf-pld-loading"><i class="fas fa-spinner"></i><span>正在加载歌单…</span></div>`;
}

async function openPlaylistDetail(kind, idx) {
    const mask = ensureDetailMask();
    const src = kind === "playlist" ? loaded.playlists[idx] : kind === "favpls" ? loaded.favpls[idx] : loaded.charts[idx];
    const meta = (kind === "playlist" || kind === "favpls")
        ? { id: src && src.fallbackId, name: src && (src.name || src.fallbackName) }
        : { id: src && src.id, name: src && src.name };
    if (!meta.id) return;
    mask.hidden = false;
    const body = mask.querySelector("#hfPldBody");
    body.innerHTML = detailSkeletonHtml();
    try {
        // 跨平台合并榜是本地算好的伪歌单：直接用缓存曲目，无需再拉取
        const full = meta.id === "__combined__"
            ? { name: meta.name, cover: src.cover || "", playCount: 0, trackCount: src.trackCount, tracks: src.tracks }
            : meta.id === "__merged__"
                ? { name: meta.name, cover: src.cover || "", playCount: 0, trackCount: src.trackCount, tracks: src.__tracks }
                : meta.id === "__jay__"
                    // 用户规则：周杰伦歌单一律按当日 QQ 正版曲池重建，收藏里残留的旧缓存（可能含非正版）不再直出
                    ? (await buildJayChouPlaylist().catch(() => null)
                        || (src && src.__full && Array.isArray(src.tracks) && src.tracks.length
                            ? { name: src.name || "周杰伦 · 经典歌单", cover: src.cover || "", playCount: 0, trackCount: src.tracks.length, tracks: src.tracks }
                            : { name: "周杰伦 · 经典歌单", cover: "", playCount: 0, trackCount: 0, tracks: [] }))
                    : src && src.__full && Array.isArray(src.tracks) && src.tracks.length
                    // 官方池歌单：卡片加载时已整单缓存（≤200 首），弹层直接秒开
                    ? { name: src.name, cover: src.cover || "", playCount: src.playCount, trackCount: src.trackCount, tracks: src.tracks }
                    // 详情按歌单真实曲目数整单加载（接口上限 200 首），不再只取 50
                    : await API.getPlaylistFull(meta.id, Math.min(200, Math.max(50, Number(src && src.trackCount) || 50)));
        const tracks = full.tracks || [];
        const cover = realPicOf(tracks[0], 400) || (TILE_PIC_RE.test(full.cover || "") ? "" : picSrc(full.cover, 400));
        const rows = tracks.map((t, i) => {
            const tc = picSrc(t.pic, 120);
            return `<button type="button" class="hf-pld-row" data-pld-idx="${i}">
                <span class="hf-pld-no">${i + 1}</span>
                <span class="hf-pld-cover">${tc ? `<img src="${esc(tc)}" alt="" loading="lazy">` : '<i class="fas fa-music"></i>'}</span>
                <span class="hf-pld-main">
                    <span class="hf-pld-name">${esc(t.name)}</span>
                    <span class="hf-pld-artist">${esc(Array.isArray(t.artist) ? t.artist.join(" / ") : (t.artist || ""))} - ${esc(t.album || "未知专辑")}</span>
                </span>
                <span class="hf-pld-dur">${fmtDur(t.duration)}</span>
            </button>`;
        }).join("");
        const canFav = Boolean(meta.id) && (!String(meta.id).startsWith("__") || meta.id === "__jay__");
        const faved = canFav && isFavPlaylist(meta.id);
        // 旧数据自愈：已收藏但存的是歌单官方封面时，静默纠正为第一首歌封面
        if (faved) updateFavPlaylistCover(meta.id, realPicOf((full.tracks || [])[0], 300) || "");
        body.innerHTML = `<div class="hf-pld-head">
            <span class="hf-pld-art">${cover ? `<img src="${esc(cover)}" alt="">` : '<i class="fas fa-headphones"></i>'}</span>
            <span class="hf-pld-info">
                <span class="hf-pld-title">${esc(full.name || meta.name)}</span>
                <span class="hf-pld-sub">${full.playCount ? fmtPlays(full.playCount) + "次播放 · " : ""}共 ${tracks.length || full.trackCount || 0} 首</span>
                <span class="hf-pld-actions">
                    <button type="button" class="hf-pld-playall" data-pld-idx="0">${PLAY_SVG}<span>播放全部</span></button>
                    ${canFav ? `<button type="button" class="hf-pld-fav${faved ? " is-on" : ""}" data-pld-fav><i class="fas fa-bookmark"></i><span>${faved ? "已收藏" : "收藏歌单"}</span></button>` : ""}
                </span>
            </span>
        </div>
        <div class="hf-pld-list">${rows || '<div class="hf-empty-inline">这个歌单暂时没有可播放的曲目</div>'}</div>`;
        bindImgs(body);
        body.__tracks = tracks;
        body.__name = full.name || meta.name;
        const favBtn = body.querySelector("[data-pld-fav]");
        if (favBtn) favBtn.addEventListener("click", () => {
            // 封面优先用第一首歌的真实专辑封面（网易云同款做法），歌单官方封面兜底
            const firstPic = realPicOf(tracks[0], 300) || "";
            const added = toggleFavPlaylist({
                id: meta.id,
                name: full.name || meta.name,
                cover: firstPic || full.cover || src.cover || "",
                playCount: full.playCount || src.playCount || 0,
                trackCount: full.trackCount || tracks.length,
            });
            favBtn.classList.toggle("is-on", added);
            const label = favBtn.querySelector("span");
            if (label) label.textContent = added ? "已收藏" : "收藏歌单";
        });
    } catch (_) {
        body.innerHTML = `<div class="hf-error"><span>歌单加载失败</span><button type="button" class="hf-retry" id="hfPldRetry">重试</button></div>`;
        const retry = body.querySelector("#hfPldRetry");
        if (retry) retry.addEventListener("click", () => openPlaylistDetail(kind, idx));
    }
}

/* ─── 点击行为 ────────────────────────────────────────────────── */
function handlePlay(kind, idx) {
    if (kind === "daily") return ctx.callbacks.playFeedSongs(loaded.daily, idx, "每日推荐");
    if (kind === "recent") return ctx.callbacks.playFeedSongs(loaded.recent, idx, "最近常听");
    return openPlaylistDetail(kind, idx);
}

/* ─── 跨平台合并算法：neGroups=网易云榜单曲目数组(按榜位序)，qqBoards=QQ榜list(带rank) ──
   计分：云榜 91-名次、QQ榜 61-名次、双平台同上榜 +25 */
function mergeChartEntries(neGroups, qqBoards) {
    const merged = new Map();
    const artistOverlap = (a, b) => {
        const na = normName(Array.isArray(a) ? a.join(" ") : String(a || ""));
        const nb = normName(Array.isArray(b) ? b.join(" ") : String(b || ""));
        return na && nb && (na.includes(nb) || nb.includes(na));
    };
    neGroups.forEach((tracks) => {
        (tracks || []).forEach((t, ti) => {
            if (!t || !t.name) return;
            const k = normName(baseName(t.name));
            const rank = ti + 1;
            const prev = merged.get(k);
            if (prev) { prev.neRank = prev.neRank ? Math.min(prev.neRank, rank) : rank; if (!prev.song.pic) prev.song = t; }
            else merged.set(k, { name: t.name, artist: t.artist, song: t, neRank: rank, qqRank: 0 });
        });
    });
    qqBoards.forEach((board) => {
        (board && Array.isArray(board.list) ? board.list : []).forEach((q) => {
            if (!q || !q.name) return;
            const k = normName(baseName(q.name));
            const prev = merged.get(k);
            if (prev && (!prev.artist || !q.artist || artistOverlap(prev.artist, q.artist))) {
                prev.qqRank = prev.qqRank ? Math.min(prev.qqRank, q.rank) : q.rank;
            } else if (!prev) {
                merged.set(k, {
                    name: q.name, artist: (q.artist || []).join(" / "),
                    song: { id: q.albumMid || q.songId, name: q.name, artist: q.artist || [], album: "", source: "tencent", pic: q.pic || "", url_id: q.albumMid || q.songId, lyric_id: q.albumMid || q.songId, duration: 0 },
                    neRank: 0, qqRank: q.rank,
                });
            }
        });
    });
    const score = (e) => (e.neRank > 0 ? Math.max(0, 91 - e.neRank) : 0)
        + (e.qqRank > 0 ? Math.max(0, 61 - e.qqRank) : 0)
        + (e.neRank > 0 && e.qqRank > 0 ? 25 : 0);
    return [...merged.values()].sort((a, b) => score(b) - score(a));
}

/* ─── 跨平台热歌榜：网易云+QQ榜合并计分，作为推荐歌单网格的第一张卡 ── */
const COMBINED_NE_CHARTS = [["3778678", "热歌榜"], ["19723756", "飙升榜"], ["3779629", "新歌榜"]];
const COMBINED_QQ_BOARDS = ["26", "62"];

async function buildCombined() {
    try {
        const [neLists, qqLists] = await Promise.all([
            Promise.all(COMBINED_NE_CHARTS.map(([id]) => API.getPlaylistFull(id, 30).catch(() => null))),
            Promise.all(COMBINED_QQ_BOARDS.map((id) => API.getTencentBoard(id).catch(() => null))),
        ]);
        const top = mergeChartEntries(neLists, qqLists).slice(0, 20);
        if (!top.length) return null;
        const tracks = top.map((e) => e.song);
        loaded.combined = tracks;
        // 伪装成一张歌单卡：封面=榜单第一首歌的封面，角标显示"综合榜"
        return {
            name: "跨平台热歌榜",
            cover: realPicOf(tracks[0], 300) || "",
            playCount: 0,
            badge: "综合榜",
            trackCount: tracks.length,
            tracks,
            fallbackId: "__combined__",
            fallbackName: "跨平台热歌榜",
        };
    } catch (e) {
        return null;
    }
}

/* ─── 初始化 ──────────────────────────────────────────────────── */
export function initHomeFeed(context) {
    const feed = document.getElementById("homeFeed");
    if (!feed || ctx) return;
    ctx = context;
    const todayHoliday = getHolidayInfo();
    feed.innerHTML =
        sectionShell("daily", todayHoliday ? `${todayHoliday.name}特别推荐` : "每日推荐", todayHoliday ? `${todayHoliday.emoji} 节日主题歌 · 搭配你的常听口味` : "按你的口味每天更新") +
        sectionShell("radar", "私人雷达", "") +
        sectionShell("playlists", "推荐歌单", "官方榜单 + 多分类歌单广场 · 每次刷新换一批") +
        sectionShell("scenes", "场景电台", "换个场景换种心情") +
        sectionShell("charts", "榜单精选", "") +
        sectionShell("recent", "最近常听", "");

    feed.addEventListener("click", (e) => {
        const refreshBtn = e.target.closest("[data-hf-refresh]");
        if (refreshBtn) {
            e.stopPropagation();
            const key = refreshBtn.getAttribute("data-hf-refresh");
            if (key === "daily") loadDaily(true);
            else if (key === "radar") loadRadar(true);
            else if (key === "playlists") loadPlaylists();
            else if (key === "favpls") loadFavPlaylists();
            else if (key === "scenes") loadScenes();
            else if (key === "charts") loadCharts();
            else if (key === "recent") loadRecent();
            return;
        }
        const unfav = e.target.closest("[data-hf-unfav]");
        if (unfav) {
            e.stopPropagation();
            const ui = Number(unfav.getAttribute("data-hf-unfav"));
            const list = readFavPlaylists();
            const removed = list.splice(ui, 1)[0];
            writeFavPlaylists(list);
            loadFavPlaylists();
            if (ctx.callbacks.feedNotice) ctx.callbacks.feedNotice(`已取消收藏《${(removed && removed.name) || ""}》`, "info");
            return;
        }
        const sceneBtn = e.target.closest("[data-hf-scene]");
        if (sceneBtn) {
            if (typeof ctx.callbacks.playScene === "function") ctx.callbacks.playScene(sceneBtn.getAttribute("data-hf-scene"));
            return;
        }
        const radarBtn = e.target.closest("[data-hf-radar]");
        if (radarBtn) {
            if (typeof ctx.callbacks.openRadar === "function") ctx.callbacks.openRadar();
            return;
        }
        const card = e.target.closest("[data-hf-play]");
        if (card) {
            handlePlay(card.getAttribute("data-hf-play"), Number(card.getAttribute("data-hf-idx")) || 0);
        }
    });

    // 收藏弹窗里的收藏歌单卡 → 打开同一个详情弹层
    window.addEventListener("rf:open-playlist", (e) => {
        const pl = e && e.detail;
        if (!pl || !pl.id) return;
        loaded.favpls = [{ fallbackId: pl.id, fallbackName: pl.name, name: pl.name, cover: pl.cover, playCount: pl.playCount, trackCount: pl.trackCount, tracks: [] }];
        openPlaylistDetail("favpls", 0);
    });

    // 雷达弹窗"换一批" → 首页私人雷达卡封面同步换成新批次第一首
    window.addEventListener("rf:radar-batch", (e) => {
        const songs = e && e.detail && Array.isArray(e.detail.songs) ? e.detail.songs : null;
        if (!songs || !songs.length) return;
        radarBatch = { songs };
        hydrateRadarCard(false);
    });

    loadDaily(false);
    loadRadar();
    // 错峰启动：推荐歌单区块一次要拉二十多个接口，和每日推荐同时开跑会在网易云并发限流下互相排队
    // （此前每日推荐被挤到超时只剩周杰伦池），重活延后错峰
    setTimeout(loadScenes, 400);
    setTimeout(loadPlaylists, 1200);
    setTimeout(loadCharts, 1800);
    setTimeout(loadRecent, 2200);
}
