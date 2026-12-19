/**
 * Rashford 切歌预热模块
 * 1) 播放中的歌一开播就预热"下一首"：歌词/封面填入前端内存缓存，音频经 relay /warm 整曲落盘。
 * 2) 鼠标悬停在某一行歌曲上（120ms 防抖）或手指按下时，提前预热该曲，点击后基本秒开。
 */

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
    let lastWarmKey = "";
    const warmedAt = new Map(); // key -> 最近一次预热时间，5 分钟内不重复请求

    const warmSong = (song, { force = false } = {}) => {
        if (!song) return;
        const key = songKey(song);
        if (!key) return;
        const now = Date.now();
        if (!force) {
            if (key === lastWarmKey) return;
            if (warmedAt.has(key) && now - warmedAt.get(key) < 5 * 60 * 1000) return;
        }
        lastWarmKey = key;
        warmedAt.set(key, now);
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

    // 悬停/按压预热：鼠标在歌曲行上停留 120ms 或手指刚按下时立刻开始解析并缓存
    const bindHoverWarm = (container, resolveSong) => {
        if (!container || typeof container.addEventListener !== "function") return;
        let hoverTimer = null;
        let hoverKey = "";
        const pickSong = (e) => {
            const target = e.target;
            if (!target || typeof target.closest !== "function") return null;
            const row = target.closest(".playlist-item, .search-result-item, .fav-wall-card");
            if (!row) return null;
            const idx = Number(row.getAttribute("data-index"));
            if (!Number.isFinite(idx) || idx < 0) return null;
            return resolveSong(idx);
        };
        container.addEventListener("pointerover", (e) => {
            if (e.pointerType === "touch") return;
            const song = pickSong(e);
            if (!song) return;
            const key = songKey(song);
            if (!key || key === hoverKey) return;
            hoverKey = key;
            if (hoverTimer) clearTimeout(hoverTimer);
            hoverTimer = setTimeout(() => {
                hoverTimer = null;
                warmSong(song);
            }, 120);
        });
        container.addEventListener("pointerdown", (e) => {
            const song = pickSong(e);
            if (song) warmSong(song, { force: true });
        });
    };
    bindHoverWarm(dom.playlistItems, (i) => (state.playlistSongs || [])[i]);
    bindHoverWarm(dom.favoriteItems, (i) => (state.favoriteSongs || [])[i]);
    bindHoverWarm(dom.searchResultsList || dom.searchResults, (i) => (state.searchResults || [])[i]);
}
