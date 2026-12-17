/**
 * Rashford 电台模式
 * 开启后每首歌播完自动续播"相似歌曲"：
 *   策略1：以当前歌曲的歌手为种子搜索同歌手作品，排除已播后随机取一首
 *   策略2：取不到时兜底网易云热歌榜随机（API 无相似推荐接口，用曲库启发式实现）
 * 续播歌曲追加进播放列表并自动播放，全程无需人工干预
 */

import { API } from "../constants.js";
import { showNotification } from "./settings.js";

const STORAGE_KEY = "rashfordRadioMode";
const playedKeys = new Set();

function keyOf(song) {
    return `${song.source || "netease"}_${song.id}`;
}

function artistText(song) {
    return Array.isArray(song?.artist) ? song.artist.join(" ") : (song?.artist || "");
}

/**
 * 生成并追加下一首电台歌曲
 * @returns {Promise<number>} 新歌曲在播放列表中的下标；-1 表示失败
 */
export async function feedRadioTrack(state, dom, render) {
    const list = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
    const cur = list[state.currentTrackIndex] || state.currentSong;
    if (cur && cur.id) playedKeys.add(keyOf(cur));

    let candidates = [];
    const artist = artistText(cur);

    // 策略1：同歌手作品（过滤本地导入等无效歌手名）
    if (artist && artist !== "未知艺术家" && !/本地/.test(artist)) {
        try {
            candidates = await API.search(artist, cur?.source || "netease", 20, 1);
        } catch { /* 换兜底 */ }
    }

    // 策略2：热歌榜兜底
    if (!Array.isArray(candidates) || candidates.length === 0) {
        try {
            candidates = await API.getRadarPlaylist("3778678", { limit: 30 });
        } catch { /* 放弃 */ }
    }
    if (!Array.isArray(candidates)) return -1;

    const fresh = candidates.filter((s) => s && s.id && !playedKeys.has(keyOf(s)));
    if (fresh.length === 0) return -1;

    // 在前 8 首未播过的候选里随机，兼顾相关性与多样性
    const pick = { ...fresh[Math.floor(Math.random() * Math.min(8, fresh.length))], radio: true };

    state.playlistSongs = [...list, pick];
    state.currentPlaylist = "playlist";
    if (playedKeys.size > 80) playedKeys.clear();

    if (typeof render === "function") render();
    showNotification(`📻 电台续播：${pick.name} - ${artistText(pick)}`, "info");
    return state.playlistSongs.length - 1;
}

// 统一设置电台开关（供电台按钮与探索雷达自动续播共用）
export function setRadioEnabled(enabled, state, options = {}) {
    const next = Boolean(enabled);
    const changed = Boolean(state && state.radioMode) !== next;
    if (state) state.radioMode = next;
    try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    } catch (e) { /* ignore */ }
    const btn = document.getElementById("radioModeBtn");
    if (btn) {
        btn.classList.toggle("is-on", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
    }
    if (changed && !options.silent) {
        showNotification(
            next ? "📻 电台模式已开启：播完自动续播相似歌曲" : "电台模式已关闭",
            next ? "success" : "info"
        );
    }
    return next;
}

export function initRadio(state, dom, render) {
    const btn = document.getElementById("radioModeBtn");
    if (!btn) return;

    setRadioEnabled(localStorage.getItem(STORAGE_KEY) === "1", state, { silent: true });

    btn.addEventListener("click", () => {
        setRadioEnabled(!state.radioMode, state);
    });

    // 供 audio.js 的 autoPlayNext 调用（避免模块循环依赖）
    window.__rashfordRadioFeed = async () => {
        try {
            return await feedRadioTrack(state, dom, render);
        } catch {
            return -1;
        }
    };
}
