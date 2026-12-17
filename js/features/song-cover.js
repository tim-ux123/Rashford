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

function applyCoverToDom(key, url) {
    if (!key || !url || typeof document === "undefined") return;
    const src = url.includes("?param=") ? url : `${url}?param=100y100`;
    document.querySelectorAll(".song-cover[data-cover-key]").forEach((el) => {
        if (el.dataset.coverKey !== key) return;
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
    });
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
    // 仅网易云纯数字 ID 走快路径取图（需 sid=歌曲ID 与 id=封面ID）
    const source = typeof song.source === "string" && song.source.trim() ? song.source.trim().toLowerCase() : "netease";
    if (source !== "netease") return;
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
    const worker = async () => {
        while (coverQueue.length) {
            const item = coverQueue.shift();
            try {
                const data = await API.fetchJson(API.getPicUrl(item.song));
                const url = data && typeof data.url === "string" ? data.url : "";
                if (url) {
                    coverCache.set(item.key, url);
                    applyCoverToDom(item.key, url);
                } else {
                    coverCache.set(item.key, "");
                }
            } catch (e) {
                coverCache.set(item.key, "");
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
