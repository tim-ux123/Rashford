/**
 * Rashford 切歌预热模块
 * 一首歌开始播放后立刻预热"下一首"：歌词/封面填入前端内存缓存，音频经 relay /warm 整曲落盘。
 * 这样切歌时封面淡入、歌词秒出、音频秒开，几乎零等待。
 */

let lastWarmKey = "";

function songKey(song) {
    return `${song.source || "netease"}_${song.url_id || song.id}`;
}

function getNextSong(state) {
    // 电台模式下一首由服务端推荐，无法预测；随机/单曲模式同理跳过
    if (state.radioMode) return null;
    if (state.currentList === "favorite") {
        const list = state.favoriteSongs || [];
        if (list.length < 2 || (state.favoritePlayMode || "list") !== "list") return null;
        return list[(state.currentFavoriteIndex + 1) % list.length] || null;
    }
    let list = [];
    if (state.currentPlaylist === "playlist") list = state.playlistSongs || [];
    else if (state.currentPlaylist === "online") list = state.onlineSongs || [];
    else if (state.currentPlaylist === "search") list = state.searchResults || [];
    if (list.length < 2 || (state.playMode || "list") !== "list") return null;
    return list[(state.currentTrackIndex + 1) % list.length] || null;
}

export function initPrefetch({ state, dom, prefetchCover, prefetchLyrics }) {
    const audio = dom.audioPlayer;
    if (!audio) return;

    let lastPlayingKey = "";

    const warmSong = (song) => {
        if (!song) return;
        const key = songKey(song);
        if (key === lastWarmKey) return;
        lastWarmKey = key;
        try {
            if (typeof prefetchLyrics === "function") prefetchLyrics(song);
            if (typeof prefetchCover === "function") prefetchCover(song);
            const quality = state.playbackQuality || "320";
            const base = window.SOLARA_RELAY_BASE || location.origin;
            const url = `${base}/warm?id=${encodeURIComponent(song.url_id || song.id)}&source=${encodeURIComponent(song.source || "netease")}&br=${encodeURIComponent(quality)}`;
            fetch(url).catch(() => {});
        } catch (e) {
            // 预热任何失败都不影响当前播放
        }
    };

    const warmNext = () => {
        const next = getNextSong(state);
        if (next) warmSong(next);
    };

    // 一开播就预热下一首（歌词/封面/整曲），给足提前量
    audio.addEventListener("playing", () => {
        const cur = state.currentSong;
        const curKey = cur ? songKey(cur) : "";
        if (!curKey || curKey === lastPlayingKey) return; // 暂停后继续播放，不重复预热
        lastPlayingKey = curKey;
        lastWarmKey = "";
        warmNext();
    });

    // 兜底：临近结尾时再检查一次（歌单中途变动等情况也能补上）
    audio.addEventListener("timeupdate", () => {
        const d = audio.duration;
        if (!d || !isFinite(d) || audio.paused) return;
        if (d - audio.currentTime <= 45) {
            warmNext();
        }
    });
}
