/**
 * 网易云式首页发现流（桌面端）：每日推荐 / 推荐歌单 / 榜单精选 / 最近常听
 * 各区块独立加载、骨架屏先行、失败可重试；点击卡片入队播放
 */

import { API, RADAR_PLAYLISTS } from "../constants.js";
import { buildDailyRecommendations, getRecentSongs, SCENES } from "./fun-tools.js";
import { buildRadarRecommendations } from "./radar.js?v=20261220d";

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
const FEED_COVER_CONCURRENCY = 2;
const FEED_COVER_GAP = 400;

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
        settleFeedCover(key, hit ? picSrc(hit.pic, 300) : "");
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

/* ─── 周杰伦加权 + 酷我混入：每天从两源各取一批，按日期轮换选曲 ──
   酷我歌封面优先从同批网易云周杰伦曲池按歌名配对（0 额外请求），配不上才走反查 */
const JAY_CACHE_KEY = "rfFeedJayBoost.v6";
const JAY_LAST_KEY = "rfFeedJayLastPicks";
const isJaySong = (s) => /周杰伦|jay\s*chou/i.test(String(Array.isArray(s && s.artist) ? s.artist.join(" ") : (s && (s.artist || s.artists)) || ""));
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
        if (raw && raw.day === today && Array.isArray(raw.netease) && Array.isArray(raw.kuwo) && (raw.netease.length || raw.kuwo.length)) {
            return pickPair(raw.netease, raw.kuwo);
        }
    } catch (_) { /* 缓存损坏则重取 */ }
    // 酷我翻 3 页扩量；QQ音乐官方目录（播放走跨源兜底）；JOOX 机会性抓取（中转恢复自动进池）
    const [ne, kwRaw, tx, jx] = await Promise.all([
        API.search("周杰伦", "netease", 50, 1).catch(() => []),
        Promise.all([1, 2, 3].map((pg) => API.search("周杰伦", "kuwo", 30, pg).catch(() => []))).then((a) => a.flat()),
        Promise.all([1, 2].map((pg) => API.search("周杰伦", "tencent", 30, pg).catch(() => []))).then((a) => a.flat()),
        API.search("周杰伦", "joox", 30, 1).catch(() => []),
    ]);
    const valid = (list) => (Array.isArray(list) ? list : []).filter((s) => s && s.name && (s.id || s.url_id) && isJayOriginal(s));
    const nePool = valid(ne).slice(0, 40);
    // 酷我/酷家乐深页混有冒名上传：要求酷我艺人ID=336（周杰伦官方条目）且歌名在录音室目录白名单内
    const seenId = new Set();
    const kwPool = valid([...(Array.isArray(kwRaw) ? kwRaw : []), ...(Array.isArray(tx) ? tx : []), ...(Array.isArray(jx) ? jx : [])]).filter((s) => {
        const id = String(s.id || s.url_id || "");
        if (!id || seenId.has(id)) return false;
        if (s.source === "kuwo" && s.artist_id && s.artist_id !== "336") return false;
        if (!isJayCatalog(s)) return false;
        seenId.add(id);
        return true;
    }).slice(0, 40);
    // 网易云曲池建"基础歌名→封面"索引，给酷我同名歌就地配封面（播放来源仍是酷我）
    const picByName = new Map();
    nePool.forEach((s) => {
        const p = realPicOf(s, 300);
        const k = normName(baseName(s.name));
        if (p && k && !picByName.has(k)) picByName.set(k, p);
    });
    kwPool.forEach((s) => {
        if (!realPicOf(s, 300)) {
            const p = picByName.get(normName(baseName(s.name)));
            if (p) s.pic = p;
        }
    });
    // 有封面的排前面：轮换优先选到"图全"的歌，减少占位图标出现
    kwPool.sort((a, b) => (realPicOf(b, 300) ? 1 : 0) - (realPicOf(a, 300) ? 1 : 0));
    if (nePool.length || kwPool.length) {
        try { localStorage.setItem(JAY_CACHE_KEY, JSON.stringify({ day: today, netease: nePool, kuwo: kwPool })); } catch (_) { /* 存满忽略 */ }
    }
    return pickPair(nePool, kwPool);
}

/* ─── 每日推荐：个性化大卡 ─────────────────────────────────────── */
async function loadDaily(force) {
    const el = bodyOf("daily");
    if (!el) return;
    el.innerHTML = skeletonHtml("daily");
    try {
        let songs = force ? null : loaded.daily;
        if (!songs || !songs.length) {
            const [personal, boost] = await Promise.all([
                buildDailyRecommendations(ctx.state).catch(() => []),
                getJayChouBoost().catch(() => []),
            ]);
            const seen = new Set();
            const keyOf = (s) => `${s.source || "netease"}:${s.id || s.url_id || s.name}`;
            const nameKey = (s) => normName(baseName(s.name));
            const boostUnique = boost.filter((s) => s && s.name && !seen.has(keyOf(s)) && (seen.add(keyOf(s)) || true));
            const boostNames = new Set(boostUnique.map(nameKey));
            // 个性化推荐补足 8 首：跳过与加权重复的；周杰伦整日总量封顶 3 首，避免扎堆
            const fill = [];
            let jayTotal = boostUnique.length;
            for (const s of (Array.isArray(personal) ? personal : [])) {
                if (fill.length >= 8) break;
                if (!s || !s.name) continue;
                const k = keyOf(s);
                if (seen.has(k) || boostNames.has(nameKey(s))) continue;
                seen.add(k);
                if (isJaySong(s)) { if (!isJayOriginal(s) || jayTotal >= 3) continue; jayTotal += 1; }
                fill.push(s);
            }
            // 加权周杰伦打散插到第 3、第 7 张，不堆在开头
            songs = fill;
            const slots = [2, 6];
            boostUnique.forEach((s, bi) => {
                const at = Math.min(songs.length, slots[bi] != null ? slots[bi] : songs.length);
                songs.splice(at, 0, s);
            });
        }
        songs = (Array.isArray(songs) ? songs : []).filter((s) => s && s.name).slice(0, 10);
        if (!songs.length) throw new Error("暂无推荐");
        loaded.daily = songs;
        el.innerHTML = `<div class="hf-daily-row">${songs.map((s, i) => {
            const cover = realPicOf(s, 300);
            return `<button type="button" class="hf-daily-card" data-hf-play="daily" data-hf-idx="${i}" title="播放《${esc(s.name)}》">
                ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : `<span class="hf-daily-noimg" data-hf-nocov="${i}"><i class="fas fa-music"></i></span>`}
                <span class="hf-daily-shade"></span>
                <span class="hf-daily-meta">
                    <span class="hf-daily-name">${esc(s.name)}</span>
                    <span class="hf-daily-artist">${esc(Array.isArray(s.artist) ? s.artist.join(" / ") : (s.artist || ""))}</span>
                </span>
                <span class="hf-daily-play">${PLAY_SVG}</span>
            </button>`;
        }).join("")}</div>`;
        bindImgs(el);
        fillMissingCovers(el, songs);
    } catch (e) {
        el.innerHTML = errorHtml("daily", "每日推荐生成失败");
    }
}

/* ─── 推荐歌单：网易云官方歌单池（热门榜）动态拉取，每次刷新换一批 ─── */
async function loadPlaylists() {
    const el = bodyOf("playlists");
    if (!el) return;
    el.innerHTML = skeletonHtml("playlists");
    const [topPool, combined] = await Promise.all([
        API.getTopPlaylists("热门", 0).catch(() => []),
        buildCombined(),
    ]);
    const metas = [];
    if (combined) metas.push(combined);   // 跨平台热歌榜作为第一张歌单卡
    // 门槛：真实封面 + 至少 15 首 + 播放量 10 万以上；打乱后取候选
    const pool = (Array.isArray(topPool) ? topPool : []).filter((pl) =>
        pl.trackCount >= 15 && pl.cover && !TILE_PIC_RE.test(pl.cover) && pl.playCount >= 100000);
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    // 错峰并发拉详情：一次取全曲目（≤200），既验证可匿名完整加载，又给详情弹层当缓存
    const candidates = pool.slice(0, 10);
    const detailed = (await Promise.allSettled(candidates.map(async (pl, i) => {
        await new Promise((r) => setTimeout(r, i * 150));
        const full = await API.getPlaylistFull(pl.id, Math.min(200, Math.max(30, pl.trackCount)));
        const n = (full.tracks || []).length;
        if (!n || n < Math.min(15, pl.trackCount)) return null;   // 匿名受限只回零星曲目：剔除
        return { ...full, fallbackId: pl.id, fallbackName: pl.name, __full: true };
    }))).filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value).slice(0, 7);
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
    loaded.playlists = metas;
    el.innerHTML = `<div class="hf-pl-grid">${metas.map((m, i) => {
        // 优先用歌单第一首歌的真实封面，其次才是歌单自身封面（过滤文字占位块）
        const cover = realPicOf(m.tracks[0], 300) || (TILE_PIC_RE.test(m.cover || "") ? "" : picSrc(m.cover, 300));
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
    bindImgs(el);
}

/* ─── 私人雷达：主页独立一行大卡，点击直接进探索雷达 ─── */
function loadRadar() {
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
    hydrateRadarCard();
}

/* ─── 私人雷达卡封面：用雷达第一首推荐歌的真实封面（网易云同款做法） ─── */
const RADAR_COVER_KEY = "rfFeedRadarCover.v1";
async function hydrateRadarCard() {
    const card = document.querySelector(".hf-radar-cover");
    if (!card) return;
    const applyCover = (song) => {
        const pic = realPicOf(song, 300);
        if (!pic) return;
        card.classList.add("hf-radar-photo");
        card.insertAdjacentHTML("afterbegin", `<img src="${esc(pic)}" alt="" loading="lazy">`);
    };
    const today = new Date().toISOString().slice(0, 10);
    try {
        const raw = JSON.parse(localStorage.getItem(RADAR_COVER_KEY) || "null");
        if (raw && raw.day === today && raw.song) { applyCover(raw.song); return; }
    } catch (_) { /* 缓存损坏则重取 */ }
    try {
        const res = await buildRadarRecommendations(ctx.state, {});
        const first = res && Array.isArray(res.songs) && res.songs[0];
        if (first) {
            try { localStorage.setItem(RADAR_COVER_KEY, JSON.stringify({ day: today, song: { name: first.name, pic: first.pic } })); } catch (_) { /* 存满忽略 */ }
            applyCover(first);
        }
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
        const canFav = Boolean(meta.id) && !String(meta.id).startsWith("__");
        const faved = canFav && isFavPlaylist(meta.id);
        // 旧数据自愈：已收藏但存的是歌单官方封面时，静默纠正为第一首歌封面
        if (faved) updateFavPlaylistCover(meta.id, realPicOf((full.tracks || [])[0], 300) || "");
        body.innerHTML = `<div class="hf-pld-head">
            <span class="hf-pld-art">${cover ? `<img src="${esc(cover)}" alt="">` : '<i class="fas fa-headphones"></i>'}</span>
            <span class="hf-pld-info">
                <span class="hf-pld-title">${esc(full.name || meta.name)}</span>
                <span class="hf-pld-sub">${full.playCount ? fmtPlays(full.playCount) + "次播放 · " : ""}共 ${full.trackCount || tracks.length} 首</span>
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
    feed.innerHTML =
        sectionShell("daily", "每日推荐", "按你的口味每天更新") +
        sectionShell("radar", "私人雷达", "") +
        sectionShell("playlists", "推荐歌单", "网易云官方热门歌单池 · 每次刷新换一批") +
        sectionShell("scenes", "场景电台", "换个场景换种心情") +
        sectionShell("charts", "榜单精选", "") +
        sectionShell("recent", "最近常听", "");

    feed.addEventListener("click", (e) => {
        const refreshBtn = e.target.closest("[data-hf-refresh]");
        if (refreshBtn) {
            e.stopPropagation();
            const key = refreshBtn.getAttribute("data-hf-refresh");
            if (key === "daily") loadDaily(true);
            else if (key === "radar") loadRadar();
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

    loadDaily(false);
    loadRadar();
    loadPlaylists();
    loadScenes();
    loadCharts();
    loadRecent();
}
