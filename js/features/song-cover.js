/**
 * 歌曲封面图标公共模块
 * 所有歌曲列表统一带封面缩略图（无图时显示音符图标）；
 * 旧数据缺少封面的按需经网易云快路径补齐（并发 4、结果缓存），并同步更新页面上同 key 的所有图标。
 */

import { API } from "../constants.js";

const coverCache = new Map(); // key -> url；"" 表示已尝试但无图，"__pending__" 表示解析中
const coverQueue = [];
let workersRunning = false;

export function songCoverKey(song) {
    if (!song || typeof song !== "object") return "";
    const source = typeof song.source === "string" && song.source.trim() ? song.source.trim().toLowerCase() : "netease";
    const id = song.id ?? song.url_id ?? song.mid;
    if (id == null || String(id).trim() === "") return "";
    return `${source}:${String(id).trim()}`;
}

export function getSongCoverUrl(song) {
    if (!song) return "";
    const key = songCoverKey(song);
    if (key && coverCache.has(key)) {
        const cached = coverCache.get(key);
        return cached && cached !== "__pending__" ? cached : "";
    }
    const pic = typeof song.pic === "string" ? song.pic.trim() : "";
    if (/^https?:\/\//i.test(pic)) return pic;
    if (pic.startsWith("//")) return `https:${pic}`;
    return "";
}

function escCoverAttr(v) {
    return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** 生成歌曲封面图标 HTML（用于 innerHTML 列表模板） */
export function songCoverHtml(song, size = 100, extraClass = "") {
    const key = songCoverKey(song);
    const url = getSongCoverUrl(song);
    const src = url ? (url.includes("?param=") ? url : `${url}?param=${size}y${size}`) : "";
    return `<span class="song-cover${extraClass ? " " + extraClass : ""}" data-cover-key="${escCoverAttr(key)}" aria-hidden="true">`
        + `<span class="song-cover-fallback"><i class="fas fa-music"></i></span>`
        + (src ? `<img src="${escCoverAttr(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : "")
        + `</span>`;
}

function applyCoverToEl(el, url) {
    if (!el || !url || typeof document === "undefined") return;
    const src = url.includes("?param=") ? url : `${url}?param=100y100`;
    let img = el.querySelector("img");
    if (!img) {
        img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.addEventListener("error", () => img.remove(), { once: true });
        el.appendChild(img);
    }
    if (img.getAttribute("src") !== src) img.src = src;
}

function applyCoverToDom(key, url) {
    if (!key || !url || typeof document === "undefined") return;
    document.querySelectorAll(".song-cover[data-cover-key], .search-result-cover[data-cover-key]").forEach((el) => {
        if (el.dataset.coverKey !== key) return;
        applyCoverToEl(el, url);
    });
}

/* 非网易云源（酷我/JOOX 等）搜索结果常缺封面：按歌名+歌手在网易云反查同曲封面 */
function normCoverText(v) {
    return String(v || "").toLowerCase().replace(/[\s\p{P}·]/gu, "");
}

/* 去掉 (DJ版)【live】等版本后缀后的基础歌名，用于放宽匹配与反查关键词 */
function baseCoverName(name) {
    return normCoverText(String(name || "").replace(/[（(【\[|].*$/, ""));
}

/* 反查用关键词：用去掉版本后缀的原始歌名，网易云搜索命中率更高 */
function cleanCoverSearchName(name) {
    return String(name || "").replace(/[（(【\[|].*$/, "").trim();
}

function artistTextOfSong(song) {
    return Array.isArray(song.artist) ? song.artist.join(" ") : String(song.artist || song.artists || "");
}

function enqueueCover(song) {
    if (!song || typeof song !== "object") return;
    const key = songCoverKey(song);
    if (!key) return;
    if (coverCache.has(key)) return;
    const direct = getSongCoverUrl(song);
    if (direct) {
        coverCache.set(key, direct);
        return;
    }
    const source = typeof song.source === "string" && song.source.trim() ? song.source.trim().toLowerCase() : "netease";
    if (source !== "netease") {
        // JOOX 封面有固定直链规律，可直接拼 URL，绕开上游 pic 接口偶发全节点失败
        if (source === "joox") {
            const picId = String(song.pic_id ?? "").trim();
            const urlId = String(song.url_id ?? song.id ?? "").trim();
            const raw = /^[0-9a-f]{16}$/i.test(picId) ? picId : (picId || urlId);
            if (raw) {
                const direct = `https://image.joox.com/JOOXcover/0/${encodeURIComponent(raw)}/300`;
                coverCache.set(key, direct);
                applyCoverToDom(key, direct);
                return;
            }
        }
        // 酷我：无可用封面直链，且中转 types=pic 长期 12s 超时/502（实测），直接跨源反查网易云快路径
        if (source === "kuwo") {
            const name = String(song.name || "").trim();
            if (!name) return;
            coverCache.set(key, "__pending__");
            coverQueue.push({ key, cross: true, song: { ...song } });
            drainCoverQueue();
            return;
        }
        // 其他源返回 pic_id：走 types=pic 取图
        const picId = String(song.pic_id ?? "").trim();
        const urlId = String(song.url_id ?? song.id ?? "").trim();
        if (picId || urlId) {
            coverCache.set(key, "__pending__");
            coverQueue.push({ key, song: { ...song, pic_id: picId || urlId, id: urlId || picId } });
            drainCoverQueue();
            return;
        }
        // 无任何封面字段：跨源反查（歌名一致，忽略标点/空格与 (DJ版) 类后缀差异）才采用
        const name = String(song.name || "").trim();
        if (!name) return;
        coverCache.set(key, "__pending__");
        coverQueue.push({ key, cross: true, song: { ...song } });
        drainCoverQueue();
        return;
    }
    // 网易云纯数字 ID 走快路径取图（需 sid=歌曲ID 与 id=封面ID）
    const sid = song.id ?? song.url_id;
    const picId = song.pic_id ?? song.id;
    if (!sid || !/^\d+$/.test(String(sid))) return;
    if (!picId || !/^\d+$/.test(String(picId))) return;
    coverCache.set(key, "__pending__");
    coverQueue.push({ key, song: { ...song, pic_id: String(picId), id: String(sid), source: "netease" } });
    drainCoverQueue();
}

function drainCoverQueue() {
    if (workersRunning) return;
    workersRunning = true;
    const requeue = (item, delay) => {
        setTimeout(() => {
            coverQueue.push(item);
            drainCoverQueue();
        }, delay);
    };
    const settle = (item, url) => {
        if (url) {
            coverCache.set(item.key, url);
            applyCoverToDom(item.key, url);
        } else {
            coverCache.set(item.key, "");
        }
    };
    const crossResolve = async (item) => {
        const keyword = `${cleanCoverSearchName(item.song.name)} ${artistTextOfSong(item.song)}`.trim();
        const res = await API.search(keyword, "netease", 5, 1);
        const list = Array.isArray(res) ? res : [];
        const target = normCoverText(item.song.name);
        const targetBase = baseCoverName(item.song.name);
        const withPic = list.filter((s) => s && s.pic);
        const hit = withPic.find((s) => normCoverText(s.name) === target)
            || (targetBase ? withPic.find((s) => baseCoverName(s.name) === targetBase) : null);
        return hit ? String(hit.pic) : "";
    };
    const worker = async () => {
        while (coverQueue.length) {
            const item = coverQueue.shift();
            try {
                if (item.cross) {
                    const url = await crossResolve(item);
                    if (!url && (item.attempt || 0) < 1) {
                        item.attempt = (item.attempt || 0) + 1;
                        requeue(item, 2000);
                        continue;
                    }
                    settle(item, url);
                    continue;
                }
                // 8s 客户端超时：上游偶发挂 12~20s，不能让 4 个 worker 全被拖死
                const picOpts = typeof AbortSignal !== "undefined" && AbortSignal.timeout
                    ? { signal: AbortSignal.timeout(8000) } : {};
                const data = await API.fetchJson(API.getPicUrl(item.song), null, picOpts);
                const url = data && typeof data.url === "string" ? data.url : "";
                if (url) {
                    settle(item, url);
                } else if ((item.attempt || 0) < 1) {
                    // 上游节点偶发全挂（all api nodes failed）：快速重试一次，仍失败转跨源反查
                    item.attempt = (item.attempt || 0) + 1;
                    requeue(item, 1200);
                } else if (item.song.name) {
                    // 重试仍失败 → 跨源反查兜底
                    coverQueue.push({ key: item.key, cross: true, song: item.song });
                } else {
                    settle(item, "");
                }
            } catch (e) {
                if ((item.attempt || 0) < 1) {
                    item.attempt = (item.attempt || 0) + 1;
                    requeue(item, 1200);
                } else if (!item.cross && item.song.name) {
                    coverQueue.push({ key: item.key, cross: true, song: item.song });
                } else {
                    settle(item, "");
                }
            }
        }
    };
    Promise.all([worker(), worker(), worker(), worker()]).finally(() => {
        workersRunning = false;
        if (coverQueue.length) drainCoverQueue();
    });
}

/** 为一批歌曲补齐封面（列表渲染后调用：命中直链/缓存立即生效，缺失的异步补图并更新 DOM） */
export function requestSongCovers(songs) {
    if (!Array.isArray(songs)) return;
    songs.forEach((song) => enqueueCover(song));
}

/** 给一个封面容器挂上异步补图（搜索结果等非 songCoverHtml 结构使用） */
export function hydrateSongCover(el, song) {
    if (!el || !song) return;
    const key = songCoverKey(song);
    if (!key) return;
    el.dataset.coverKey = key;
    enqueueCover(song);
    // 元素此时可能还没插入文档，同步命中缓存时直接补到本元素
    const cached = coverCache.get(key);
    if (cached && cached !== "__pending__") applyCoverToEl(el, cached);
}
