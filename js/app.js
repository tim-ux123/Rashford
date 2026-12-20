/**
 * Solara 主应用总装入口 (App Assembly & Lifecycle Orchestrator)
 */

import {
    API,
    DEFAULT_RADAR_GENRES,
    EXPLORE_RADAR_GENRES,
    RADAR_PLAYLISTS,
    LAST_SEARCH_STATE_STORAGE_KEY,
    STORAGE_KEYS_TO_SYNC,
    normalizeQuality,
    normalizeSource,
    isBlockedArtist
} from "./constants.js";
import { dom } from "./dom.js";
import { state, validateStateConsistency } from "./state.js";
import {
    safeSetLocalStorage,
    safeGetLocalStorage,
    parseJSON,
    persistentStorage,
    setRemoteSyncEnabled,
    isRemoteSyncEnabled,
    syncLocalDataToCloud,
    persistStorageItems,
    preferHttpsUrl
} from "./core/storage.js";
import {
    showAlbumCoverPlaceholder,
    setAlbumCoverImage,
    scheduleDeferredPaletteUpdate,
    applyDynamicGradient,
    cancelDeferredPaletteUpdate,
    attemptPaletteApplication,
    initTheme
} from "./visual/aurora.js";
import { initBeatBreathe, triggerSwitchRipple } from "./visual/beat-breathe.js?v=20261220c";
import { initCursorAurora } from "./visual/cursor-aurora.js?v=20261220e";
import {
    initSpotlightEffect,
    createDebugLogger,
    initDebugShortcut
} from "./visual/spotlight.js";
import {
    loadLyrics,
    prefetchLyrics,
    syncLyrics,
    clearLyricsIfLibraryEmpty,
    clearLyricsContent,
    scrollToCurrentLyric,
    initDesktopLyricsInteractions,
    crossSourceLookup
} from "./features/lyrics.js";
import {
    initSettings,
    showNotification,
    applySettingsToUI,
    openSettingsModal
} from "./features/settings.js";
import { initFullscreenLyrics } from "./features/lyrics-fullscreen.js";
import { initKeyboardShortcuts } from "./features/keyboard-shortcuts.js";
import { initPlaybackSpeed } from "./features/playback-speed.js";
import { initRadio } from "./features/radio.js";
import { openListenStats, openListenHistory, openSceneRadio, toggleSpectrum, openDailyRec, openBlindBox, openHeartRadio, toggleSleepTimer, reloadSyncedStats, initFunTools, SCENES, openGuessGame, openAchievements } from "./features/fun-tools.js";
import { openRadarExplorer } from "./features/radar.js?v=20261220e";
import { initPrefetch } from "./features/prefetch.js";
import { initHomeFeed, migrateJaySongsToQQ } from "./features/home-feed.js?v=20261221d";
import {
    updateQualityLabel,
    updateSourceLabel,
    buildQualityMenu,
    buildSourceMenu,
    openPlayerQualityMenu,
    closePlayerQualityMenu,
    togglePlayerQualityMenu,
    openSourceMenu,
    closeSourceMenu,
    toggleSourceMenu,
    handlePlayerQualitySelection,
    handleSourceSelection
} from "./core/quality.js";
import {
    getSongKey,
    renderPlaylist,
    appendPlaylistSong,
    updatePlaylistHighlight,
    updatePlaylistActionStates,
    switchLibraryTab,
    clearPlaylist,
    removeFromPlaylist,
    exportPlaylist,
    handleImportPlaylistChange,
    updateAllTabsIndicators,
    sortPlaylist,
    dedupePlaylist,
    pushUniqueSongs,
    dedupePlaylistSongs,
    initPlaylistDragSort
} from "./features/playlist.js";
import {
    ensureFavoriteSongsArray,
    renderFavorites,
    updateFavoriteIcons,
    updateFavoriteHighlight,
    updateFavoriteActionStates,
    toggleFavorite,
    removeFavoriteAtIndex,
    moveFavoriteToFolder,
    addAllFavoritesToPlaylist,
    bindFavoritesDragSelect,
    isFavDragJustEnded,
    togglePlaylistBatchFavorite,
    isPlaylistBatchActive,
    clearFavorites,
    exportFavorites,
    handleImportFavoritesChange,
    isFavoriteBatchMode,
    toggleFavoriteSelection,
    initFavoriteEnhancements
} from "./features/favorites.js?v=20261220g";

import {
    toggleSearchMode,
    showSearchResults,
    hideSearchResults,
    performSearch,
    loadMoreResults,
    openImportSelectedMenu,
    closeImportSelectedMenu,
    importSelectedSearchResults,
    updateImportSelectedButton,
    toggleSelectAllSearchResults,
    resetSelectedSearchResults,
    displaySearchResults,
    restoreLastSearchResults,
    clearSearchResults,
    getSearchHistory,
    clearSearchHistory,
    removeSearchHistory,
    addSearchHistory,
    syncSearchLanding,
    initSearchDragSelection
} from "./features/search.js";
import { openBatchDownloadDialog } from "./features/batch-download.js";
import {
    updatePlayModeUI,
    togglePlayMode,
    toggleShuffleMode,
    updatePlayPauseButton,
    updateProgressBarBackground,
    updateVolumeSliderBackground,
    updateVolumeIcon,
    setAudioCurrentTime,
    playSong,
    autoPlayNext,
    playNext,
    playPrevious,
    downloadSong,
    formatTime,
    resetPlayerToIdle,
    cancelPendingPlayback,
    initPlaybackRecovery
} from "./core/audio.js";
import { initMediaSession } from "./core/media-session.js";

const debugLog = createDebugLogger(state, dom);
initDebugShortcut(state, dom, debugLog);

const isMobileView = Boolean(window.__SOLARA_IS_MOBILE);

// 状态保存快捷方法
export function savePlayerState(options = {}) {
    const { skipRemote = false } = options;
    safeSetLocalStorage("playlistSongs", JSON.stringify(state.playlistSongs), { skipRemote });
    safeSetLocalStorage("currentTrackIndex", String(state.currentTrackIndex), { skipRemote });
    safeSetLocalStorage("playMode", state.playMode, { skipRemote });
    safeSetLocalStorage("playbackQuality", state.playbackQuality, { skipRemote });
    safeSetLocalStorage("playerVolume", String(state.volume), { skipRemote });
    safeSetLocalStorage("currentPlaylist", state.currentPlaylist, { skipRemote });
    safeSetLocalStorage("currentList", state.currentList, { skipRemote });
    if (state.currentSong) {
        safeSetLocalStorage("currentSong", JSON.stringify(state.currentSong), { skipRemote });
    } else {
        safeSetLocalStorage("currentSong", "", { skipRemote });
    }
    safeSetLocalStorage("currentPlaybackTime", String(state.currentPlaybackTime || 0), { skipRemote });
}

export function saveFavoriteState(options = {}) {
    const { skipRemote = false } = options;
    safeSetLocalStorage("favoriteSongs", JSON.stringify(state.favoriteSongs), { skipRemote });
    safeSetLocalStorage("favoriteFolders", JSON.stringify(state.favoriteFolders || ["默认"]), { skipRemote });
    safeSetLocalStorage("currentFavoriteIndex", String(state.currentFavoriteIndex), { skipRemote });
    safeSetLocalStorage("favoritePlayMode", state.favoritePlayMode, { skipRemote });
    safeSetLocalStorage("favoritePlaybackTime", String(state.favoritePlaybackTime || 0), { skipRemote });
}
window.__rashfordSaveFavorites = () => saveFavoriteState();

// 封面图片前端内存持久缓存
const coverPicMemoryCache = new Map();

// 网易云封面原图常为上千像素大图：统一下采样到 500px，降低图片解码与后端取色耗时
function optimizeCoverUrl(url) {
    const safe = preferHttpsUrl(url);
    if (!safe) return safe;
    try {
        if (/music\.126\.net/i.test(safe) && !/[?&]param=/.test(safe)) {
            return `${safe}${safe.includes("?") ? "&" : "?"}param=500y500`;
        }
    } catch (_) { /* ignore */ }
    return safe;
}

// 预取下一首封面直链：只填缓存不动 DOM，切歌时 setAlbumCoverImage 直接命中
export async function prefetchCover(song) {
    if (!song) return;
    const cacheKey = `${song.source || 'netease'}_${song.pic_id || song.id}`;
    if (coverPicMemoryCache.has(cacheKey)) return;
    const isDirect = (v) => typeof v === "string" && (v.startsWith("http://") || v.startsWith("https://") || v.startsWith("//"));
    const preload = (url) => {
        coverPicMemoryCache.set(cacheKey, url);
        const im = new Image();
        im.src = url; // 提前把图片字节拉进浏览器缓存，切歌时 onload 近乎即时触发淡入
    };
    try {
        if (isDirect(song.pic)) {
            preload(optimizeCoverUrl(song.pic));
        } else if (isDirect(song.pic_id)) {
            preload(optimizeCoverUrl(song.pic_id));
        } else if (song.pic_id) {
            const picData = await API.fetchJson(API.getPicUrl(song));
            if (picData && picData.url) {
                preload(optimizeCoverUrl(picData.url));
            }
        }
    } catch (e) {
        // 预热失败忽略
    }
}

/* 底部播放条歌名/歌手：超宽时单份文字自动平移一个来回就静止（先显开头→平移→显结尾→移回来），
   鼠标悬停时才继续来回滚；放得下完全不动；不复制文本所以不会叠字；title 提示兜底 */
function pnMarquee(el, text, depth) {
    if (!el) return;
    const src = String(text ?? el.dataset.text ?? "");
    el.dataset.text = src;
    el.classList.remove("mq-on");
    el.textContent = src;
    el.title = src;
    if (!src) return;
    // 布局未就绪（宽度 0）时下一帧重测，避免误判"放得下"
    if (!el.clientWidth && (depth || 0) < 3) {
        requestAnimationFrame(() => pnMarquee(el, src, (depth || 0) + 1));
        return;
    }
    const overflow = el.scrollWidth - el.clientWidth;
    if (overflow <= 2) return;
    const inner = document.createElement("span");
    inner.className = "mq-inner";
    inner.textContent = src;
    el.textContent = "";
    el.appendChild(inner);
    el.style.setProperty("--mq-shift", `${-(overflow + 10)}px`);
    // 单程时长：一个来回共 2×dur，按超出的宽度折算，保持"缓缓平移"的手感
    el.style.setProperty("--mq-dur", `${Math.min(9, Math.max(3.5, Math.round(overflow / 26)))}s`);
    el.classList.add("mq-on");
}

let pnMqResizeTimer = 0;
window.addEventListener("resize", () => {
    clearTimeout(pnMqResizeTimer);
    pnMqResizeTimer = setTimeout(() => {
        ["pnTitle", "pnArtist"].forEach((id) => {
            const el = document.getElementById(id);
            if (el && el.dataset.text) pnMarquee(el);
        });
    }, 220);
});

// 应用式外壳：顶部问候语 + 底部播放条当前歌曲 + 侧边栏歌单列表
function updateSidebarShell() {
    try {
        const greet = document.getElementById("topbarGreeting");
        if (greet) {
            const h = new Date().getHours();
            const hi = h < 5 ? "夜深了" : h < 11 ? "上午好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好";
            greet.textContent = `Hi，${hi}`;
        }
        const song = state.currentSong;
        const pn = document.getElementById("playerNow");
        if (pn) {
            if (!song) {
                pn.classList.remove("has-song");
            } else {
                pn.classList.add("has-song");
                const t = document.getElementById("pnTitle");
                const a = document.getElementById("pnArtist");
                const c = document.getElementById("pnCover");
                if (t) pnMarquee(t, song.name || "未知歌曲");
                if (a) pnMarquee(a, Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家"));
                if (c) {
                    const url = state.currentArtworkUrl || "";
                    const cur = c.querySelector("img");
                    if (url && /^(https?:|\/)/i.test(url)) {
                        if (cur) {
                            if (cur.getAttribute("src") !== url) cur.src = url;
                        } else {
                            const img = document.createElement("img");
                            img.alt = "";
                            img.src = url;
                            img.addEventListener("error", () => img.remove(), { once: true });
                            c.innerHTML = "";
                            c.appendChild(img);
                        }
                    } else if (!cur) {
                        c.innerHTML = '<i class="fas fa-music"></i>';
                    }
                }
            }
        }
        const pl = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
        const fav = Array.isArray(state.favoriteSongs) ? state.favoriteSongs : [];
        const stats = document.getElementById("sbStats");
        if (stats) stats.textContent = `播放列表 ${pl.length} 首 · 收藏 ${fav.length} 首`;
        // 侧边栏「收藏分组」快捷区：一行一个分组，点击直达该分组收藏
        const folderEl = document.getElementById("sbFolders");
        if (folderEl) {
            const escF = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
            const folders = (Array.isArray(state.favoriteFolders) ? state.favoriteFolders : []).filter((f) => f && f !== "默认");
            const countOf = (name) => name === "全部" ? fav.length : fav.filter((s) => Array.isArray(s.folders) && s.folders.includes(name)).length;
            const active = state.activeFavoriteFolder || "全部";
            folderEl.innerHTML = ["全部", ...folders].map((f) =>
                `<button type="button" class="sb-folder-chip${active === f ? " is-active" : ""}" data-sb-folder="${escF(f)}" title="查看「${escF(f)}」收藏"><i class="fas ${f === "全部" ? "fa-music" : "fa-folder"}"></i><span>${escF(f)}</span><span class="sb-folder-count">${countOf(f)}</span></button>`
            ).join("");
        }
        // 队列抽屉打开且处于队列视图时，切歌后刷新「正在播放 / 接下来播放」顺序
        const c = dom.container;
        if (c && c.classList.contains("playlist-drawer-open") && !c.classList.contains("playlist-drawer-fav") && Array.isArray(state.playlistSongs) && state.playlistSongs.length > 0) {
            if (!window.__rfQueueRendering) {
                window.__rfQueueRendering = true;
                try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                window.__rfQueueRendering = false;
            }
        }
    } catch (e) { /* 侧边栏同步失败不影响播放 */ }
}

// 独立搜索页底部迷你播放条：同步当前歌曲封面/歌名/播放状态/进度
function updateSearchMiniPlayer() {
    const bar = document.getElementById("searchMiniPlayer");
    if (!bar) return;
    const song = state.currentSong;
    if (!song) {
        bar.classList.remove("has-song", "is-playing");
        return;
    }
    bar.classList.add("has-song");
    const titleEl = document.getElementById("smpTitle");
    const artistEl = document.getElementById("smpArtist");
    const coverEl = document.getElementById("smpCover");
    if (titleEl) titleEl.textContent = song.name || "未知歌曲";
    if (artistEl) {
        artistEl.textContent = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家");
    }
    if (coverEl) {
        const coverUrl = state.currentArtworkUrl || "";
        const cur = coverEl.querySelector("img");
        if (coverUrl && /^(https?:|\/)/i.test(coverUrl)) {
            if (cur) {
                if (cur.getAttribute("src") !== coverUrl) cur.src = coverUrl;
            } else {
                const img = document.createElement("img");
                img.alt = "";
                img.src = coverUrl;
                img.addEventListener("error", () => img.remove(), { once: true });
                coverEl.innerHTML = "";
                coverEl.appendChild(img);
            }
        } else if (!cur) {
            coverEl.innerHTML = '<i class="fas fa-music"></i>';
        }
    }
    const audio = dom.audioPlayer;
    bar.classList.toggle("is-playing", Boolean(audio && !audio.paused));
    updateSidebarShell();
}

// 搜索页迷你播放器的进度条（与主页共用同一 audio，拖动可跳转）
let smpSeeking = false;
function updateSearchMiniProgress() {
    const slider = document.getElementById("smpProgressBar");
    if (!slider) return;
    const audio = dom.audioPlayer;
    if (!audio) return;
    const d = Number.isFinite(audio.duration) ? audio.duration : 0;
    slider.max = d || 0;
    if (smpSeeking) return;
    const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const pct = d > 0 ? Math.min(100, Math.max(0, (cur / d) * 100)) : 0;
    slider.value = cur;
    slider.style.setProperty("--progress", `${pct}%`);
    const curEl = document.getElementById("smpTimeCurrent");
    const totEl = document.getElementById("smpTimeTotal");
    if (curEl) curEl.textContent = formatTime(cur);
    if (totEl) totEl.textContent = formatTime(d);
}

// 歌曲信息更新
export async function updateCurrentSongInfo(song, options = {}) {
    const { loadArtwork = true } = options;
    if (!song) {
        dom.currentSongTitle.textContent = "选择一首歌曲开始播放";
        dom.currentSongArtist.textContent = "未知艺术家";
        showAlbumCoverPlaceholder(dom, state);
        updateFavoriteIcons(state, dom);
        updateSearchMiniPlayer();
        return;
    }

    dom.currentSongTitle.textContent = song.name || "未知歌曲";
    dom.currentSongArtist.textContent = Array.isArray(song.artist)
        ? song.artist.join(" / ")
        : (song.artist || "未知艺术家");
    triggerSwitchRipple();

    if (loadArtwork) {
        // 跨源封面兜底：非网易云源解析失败/无字段时，用网易云反查命中歌曲的封面
        const applyCrossCover = async (target, cKey) => {
            try {
                const hit = await crossSourceLookup(target);
                if (hit && hit.pic && state.currentSong === target) {
                    const finalPicUrl = optimizeCoverUrl(hit.pic);
                    coverPicMemoryCache.set(cKey, finalPicUrl);
                    setAlbumCoverImage(finalPicUrl, dom, state);
                    scheduleDeferredPaletteUpdate(finalPicUrl, state, dom, {}, debugLog);
                    return true;
                }
            } catch (_) { /* ignore */ }
            return false;
        };
        try {
            const cacheKey = `${song.source || 'netease'}_${song.pic_id || song.id}`;
            const isDirectUrl = (val) => typeof val === "string" && (val.startsWith("http://") || val.startsWith("https://") || val.startsWith("//"));

            // 1. 优先命中前端内存缓存（0 网络请求）
            if (coverPicMemoryCache.has(cacheKey)) {
                const finalPicUrl = coverPicMemoryCache.get(cacheKey);
                debugLog(`[封面缓存] 命中内存缓存，无需请求网络`);
                setAlbumCoverImage(finalPicUrl, dom, state);
                scheduleDeferredPaletteUpdate(finalPicUrl, state, dom, {}, debugLog);
            }
            // 2. 歌曲本身自带直接可用的图片 URL（如雷达抓取到的数据），直接使用并存入缓存
            else if (isDirectUrl(song.pic)) {
                const finalPicUrl = optimizeCoverUrl(song.pic);
                coverPicMemoryCache.set(cacheKey, finalPicUrl);
                setAlbumCoverImage(finalPicUrl, dom, state);
                scheduleDeferredPaletteUpdate(finalPicUrl, state, dom, {}, debugLog);
            }
            // 3. pic_id 本身就是图片 URL
            else if (isDirectUrl(song.pic_id)) {
                const finalPicUrl = optimizeCoverUrl(song.pic_id);
                coverPicMemoryCache.set(cacheKey, finalPicUrl);
                setAlbumCoverImage(finalPicUrl, dom, state);
                scheduleDeferredPaletteUpdate(finalPicUrl, state, dom, {}, debugLog);
            }
            // 4. 确实没有直链时，才向后端请求 types=pic 解析
            else if (song.pic_id) {
                const picUrl = API.getPicUrl(song);
                debugLog(`[封面请求] 解析接口: ${picUrl}`);
                const picData = await API.fetchJson(picUrl, debugLog);
                // 快速切歌时旧请求可能晚到：已不是当前歌曲则丢弃，避免旧封面盖掉新封面
                if (state.currentSong !== song) return;
                if (picData && picData.url) {
                    const finalPicUrl = optimizeCoverUrl(picData.url);
                    coverPicMemoryCache.set(cacheKey, finalPicUrl);
                    setAlbumCoverImage(finalPicUrl, dom, state);
                    scheduleDeferredPaletteUpdate(finalPicUrl, state, dom, {}, debugLog);
                } else if (!(await applyCrossCover(song, cacheKey))) {
                    showAlbumCoverPlaceholder(dom, state);
                }
            } else if (!(await applyCrossCover(song, cacheKey))) {
                showAlbumCoverPlaceholder(dom, state);
            }
        } catch (e) {
            console.warn("加载封面失败:", e);
            if (state.currentSong === song) {
                showAlbumCoverPlaceholder(dom, state);
            }
        }
    }

    // 实时同步主播放界面爱心状态与列表收藏标记
    updateFavoriteIcons(state, dom);
    updateSearchMiniPlayer();
}

let pendingArtworkTimer = null;
let deferredAssetsTimer = null;

// 将某一首歌曲设为就绪待播状态（纯本地UI更新，不发起任何音频/歌词网络请求，避免连删时 API 洪峰）
export function setSongAsPending(song, index, listType = "playlist") {
    cancelPendingPlayback();

    if (!song) return;

    if (dom.audioPlayer) {
        try {
            dom.audioPlayer.pause();
            dom.audioPlayer.removeAttribute("src");
            dom.audioPlayer.src = "";
            dom.audioPlayer.load();
        } catch (e) {
            console.warn("停止音频播放异常:", e);
        }
    }

    state.isPlaying = false;
    state.currentSong = song;
    state.currentAudioUrl = null;
    state.currentPlaybackTime = 0;
    state.lastSavedPlaybackTime = 0;
    state.currentList = listType;
    state.currentPlaylist = listType === "favorite" ? "favorites" : "playlist";

    if (listType === "favorite") {
        state.currentFavoriteIndex = index;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
        updateFavoriteHighlight(state, dom);
    } else {
        state.currentTrackIndex = index;
        updatePlaylistHighlight(state, dom);
    }

    // 重置进度条
    if (dom.progressBar) {
        dom.progressBar.value = 0;
        dom.progressBar.max = 0;
        updateProgressBarBackground(dom, 0, 1);
    }
    if (dom.currentTimeDisplay) dom.currentTimeDisplay.textContent = "00:00";
    if (dom.durationDisplay) dom.durationDisplay.textContent = "00:00";

    // 播放按钮重置为待播（播放图标）
    updatePlayPauseButton(dom);

    // 纯本地文字更新，0 次网络 API
    if (dom.currentSongTitle) dom.currentSongTitle.textContent = song.name || "未知歌曲";
    if (dom.currentSongArtist) {
        dom.currentSongArtist.textContent = Array.isArray(song.artist)
            ? song.artist.join(" / ")
            : (song.artist || "未知艺术家");
    }

    // 同步爱心图标
    updateFavoriteIcons(state, dom);

    // 清空歌词（待播期间不发歌词 API）
    clearLyricsContent(state, dom, isMobileView);

    // 封面防抖加载（400ms）：连删时多次触发会被自动清空，停手后才为最终曲目拉取 1 次
    if (pendingArtworkTimer) {
        clearTimeout(pendingArtworkTimer);
        pendingArtworkTimer = null;
    }
    pendingArtworkTimer = setTimeout(() => {
        if (state.currentSong && state.currentSong === song) {
            updateCurrentSongInfo(song, { loadArtwork: true });
        }
    }, 400);

    savePlayerState();
}

// 播放列表中单曲点击播放
export async function playPlaylistSong(index, options = {}) {
    if (index < 0 || index >= state.playlistSongs.length) return;

    const song = state.playlistSongs[index];
    state.currentTrackIndex = index;
    state.currentPlaylist = "playlist";
    state.currentList = "playlist";

    try {
        await playSong(song, options, state, dom, getAudioCallbacks(), debugLog);
        updatePlaylistHighlight(state, dom);
        updatePlayModeUI(state, dom);
    } catch (error) {
        console.error("播放失败:", error);
        showNotification("播放失败，请稍后重试", "error", dom);
    }
}

// 播放收藏列表中单曲
export async function playFavoriteSong(index, options = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (index < 0 || index >= favorites.length) {
        return;
    }

    const song = favorites[index];
    state.currentFavoriteIndex = index;
    state.currentList = "favorite";
    state.currentPlaylist = "favorites";

    try {
        await playSong(song, options, state, dom, getAudioCallbacks(), debugLog);
        updateFavoriteHighlight(state, dom);
        updatePlayModeUI(state, dom);
        saveFavoriteState();
    } catch (error) {
        console.error("播放收藏歌曲失败:", error);
        showNotification("播放收藏歌曲失败", "error", dom);
    }
}

// 播放搜索结果单曲
export async function playSearchResult(index) {
    if (index < 0 || index >= state.searchResults.length) return;
    const song = state.searchResults[index];
    if (!song) return;

    // 点了结果说明这个词就是用户想要的，记入搜索历史
    if (state.searchKeyword) addSearchHistory(state.searchKeyword);

    // 点歌后留在独立搜索页继续浏览找歌（底部迷你播放条控制播放；返回按钮回到播放器）

    // 检查歌曲是否已在播放列表中
    let existingIndex = state.playlistSongs.findIndex(s => getSongKey(s) === getSongKey(song));
    if (existingIndex !== -1) {
        state.currentTrackIndex = existingIndex;
    } else {
        state.playlistSongs.push(song);
        state.currentTrackIndex = state.playlistSongs.length - 1;
        appendPlaylistSong(state, dom, getPlaylistCallbacks(), song, state.currentTrackIndex);
        // 追加时列表高亮纠偏仍按"上一首正在播放的歌"回写索引，这里在真正切歌前重新锁定新歌下标
        state.currentTrackIndex = state.playlistSongs.length - 1;
    }

    state.currentPlaylist = "playlist";
    state.currentList = "playlist";
    savePlayerState();

    try {
        await playSong(song, {}, state, dom, getAudioCallbacks(), debugLog);
        updatePlaylistHighlight(state, dom);
        updatePlayModeUI(state, dom);
    } catch (error) {
        console.error("播放搜索结果失败:", error);
        showNotification("播放失败，请稍后重试", "error", dom);
    }
}

function getAudioCallbacks() {
    return {
        updateCurrentSongInfo,
        updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
        savePlayerState,
        saveFavoriteState,
        clearLyricsIfLibraryEmpty: () => clearLyricsIfLibraryEmpty(state, dom, isMobileView),
        playPlaylistSong,
        playFavoriteSong,
        playSearchResult,
        scheduleDeferredSongAssets: (song) => {
            // 120ms 防抖：快速连切只对最终曲目发一轮请求；预热缓存命中时几乎瞬时渲染
            if (deferredAssetsTimer) clearTimeout(deferredAssetsTimer);
            deferredAssetsTimer = setTimeout(() => {
                deferredAssetsTimer = null;
                if (state.currentSong !== song) return;
                updateCurrentSongInfo(song, { loadArtwork: true });
                loadLyrics(song, state, dom, debugLog);
                state.audioReadyForPalette = true;
                attemptPaletteApplication(state, dom);
            }, 120);
        }
    };
}

function getPlaylistCallbacks() {
    return {
        savePlayerState,
        cancelPendingPlayback: () => cancelPendingPlayback(),
        playPlaylistSong: (idx, opts) => playPlaylistSong(idx, opts),
        setSongAsPending: (song, idx, type) => setSongAsPending(song, idx, type),
        showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
        clearLyricsContent: () => clearLyricsContent(state, dom, isMobileView),
        resetPlayerToIdle: () => resetPlayerToIdle(state, dom, {
            showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
            clearLyricsContent: () => clearLyricsContent(state, dom, isMobileView),
            updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
            savePlayerState,
        }),
        updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
        updateMobileClearPlaylistVisibility: () => {
            if (dom.mobileClearPlaylistBtn) {
                const hasSongs = state.playlistSongs.length > 0;
                dom.mobileClearPlaylistBtn.disabled = !hasSongs;
                dom.mobileClearPlaylistBtn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
            }
        },
        clearLyricsIfLibraryEmpty: () => clearLyricsIfLibraryEmpty(state, dom, isMobileView)
    };
}

function showQualityMenu(event, index, type) {
    event.stopPropagation();

    // 移除已存在的动态质量菜单
    const existingMenu = document.querySelector(".dynamic-quality-menu");
    if (existingMenu) {
        existingMenu.remove();
    }

    let song = null;
    if (type === "search") {
        song = state.searchResults?.[index];
    } else if (type === "online") {
        song = state.onlineSongs?.[index];
    } else if (type === "playlist") {
        song = state.playlistSongs?.[index];
    } else if (type === "favorites") {
        song = state.favoriteSongs?.[index];
    }

    if (!song) return;

    // 创建精致的毛玻璃质量菜单
    const menu = document.createElement("div");
    menu.className = "dynamic-quality-menu";
    menu.innerHTML = `
        <div class="quality-option" data-quality="128">
            <span>标准音质</span><small>128 kbps</small>
        </div>
        <div class="quality-option" data-quality="192">
            <span>高音质</span><small>192 kbps</small>
        </div>
        <div class="quality-option" data-quality="320">
            <span>超高音质</span><small>320 kbps</small>
        </div>
        <div class="quality-option" data-quality="999">
            <span>无损音质</span><small>FLAC / Hi-Res</small>
        </div>
    `;

    menu.querySelectorAll(".quality-option").forEach((opt) => {
        opt.addEventListener("click", async (e) => {
            e.stopPropagation();
            const q = opt.dataset.quality || "320";
            menu.classList.remove("show");
            setTimeout(() => menu.remove(), 160);
            await downloadSong(song, q, dom);
        });
    });

    const button = event.target.closest("button") || event.target;
    const rect = button ? button.getBoundingClientRect() : { bottom: event.clientY, right: event.clientX, left: event.clientX, top: event.clientY };
    const menuWidth = 196;
    let left = rect.right - menuWidth;
    if (left < 12) left = 12;
    if (left + menuWidth > window.innerWidth - 12) left = window.innerWidth - menuWidth - 12;

    let top = rect.bottom + 6;
    if (top + 200 > window.innerHeight && rect.top > 210) {
        top = rect.top - 180;
        menu.classList.add("open-upwards");
    }

    menu.style.position = "fixed";
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    menu.style.zIndex = "100000";

    document.body.appendChild(menu);

    requestAnimationFrame(() => {
        menu.classList.add("show");
    });

    setTimeout(() => {
        const closeMenu = (e) => {
            if (!menu.contains(e.target)) {
                menu.classList.remove("show");
                setTimeout(() => menu.remove(), 160);
                document.removeEventListener("click", closeMenu);
            }
        };
        document.addEventListener("click", closeMenu);
    }, 10);
}

function getSearchCallbacks() {
    return {
        closeSourceMenu: () => closeSourceMenu(state, dom),
        updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
        toggleFavorite: (song) => toggleFavorite(song, state, dom, { saveFavoriteState }),
        playSearchResult,
        showQualityMenu: (e, idx) => showQualityMenu(e, idx, "search"),
        savePlayerState,
        saveFavoriteState,
        renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks()),
        renderFavorites: () => renderFavorites(state, dom)
    };
}

// ── 实时搜索（边输入边出结果）────────────────────────────────────────────────
// 350ms 防抖；中文输入法合成期间不触发；中文 1 字即可搜，纯英文/数字至少 2 个字符
let liveSearchTimer = null;
let isComposingSearchInput = false;
let lastLiveSearchedKeyword = "";

function cancelLiveSearchTimer() {
    if (liveSearchTimer) {
        clearTimeout(liveSearchTimer);
        liveSearchTimer = null;
    }
}

function shouldAutoLiveSearch(value) {
    if (!value) return false;
    const hasCJK = /[\u3400-\u9fff\uf900-\ufaff]/.test(value);
    return hasCJK ? value.length >= 1 : value.length >= 2;
}

function scheduleLiveSearch() {
    cancelLiveSearchTimer();
    if (!dom.searchInput) return;
    const value = dom.searchInput.value.trim();
    if (!value) {
        lastLiveSearchedKeyword = "";
        return;
    }
    if (isComposingSearchInput) return; // 拼音候选阶段不搜
    if (value === lastLiveSearchedKeyword) return; // 同词不重复请求
    if (!shouldAutoLiveSearch(value)) return;

    // 网易云快路径响应快（~0.5s）用 350ms 防抖；其他音源走慢中转，拉长到 800ms 减少无效请求
    const delay = (state.searchSource || "netease") === "netease" ? 350 : 800;
    liveSearchTimer = setTimeout(() => {
        liveSearchTimer = null;
        if (!dom.searchInput) return;
        const current = dom.searchInput.value.trim();
        if (!current || current !== value) return; // 期间输入又变了
        if (isComposingSearchInput) return;
        if (current === lastLiveSearchedKeyword) return;
        lastLiveSearchedKeyword = current;
        performSearch(true, state, dom, getSearchCallbacks(), debugLog);
    }, delay);
}

// 探索雷达：打开预览弹窗（扩池随机 + 多榜配额 + 推过轮换 + 口味推荐）
function getRadarCallbacks() {
    return {
        debugLog,
        playPlaylistSong: (index) => playPlaylistSong(index),
        renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks()),
        updatePlaylistHighlight: () => updatePlaylistHighlight(state, dom),
        savePlayerState,
    };
}

export async function exploreOnlineMusic() {
    try {
        await openRadarExplorer({ state, dom, callbacks: getRadarCallbacks() });
    } catch (error) {
        console.error("探索雷达错误:", error);
        showNotification("探索雷达获取失败，请稍后重试", "error", dom);
    }
}

// 收藏增强（搜索/排序、封面墙、批量、撤销、拖拽、收藏电台）回调集合
function getFavoriteCallbacks() {
    return {
        saveFavoriteState,
        savePlayerState,
        playFavoriteSong: (idx, opts) => playFavoriteSong(idx, opts),
        cancelPendingPlayback: () => cancelPendingPlayback(),
        setSongAsPending: (song, idx, type) => setSongAsPending(song, idx, type),
        updatePlayModeUI: () => updatePlayModeUI(state, dom),
        resetPlayerToIdle: () => resetPlayerToIdle(state, dom, {
            showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
            clearLyricsContent: () => clearLyricsContent(state, dom, isMobileView),
            updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
            savePlayerState,
        }),
        clearLyricsIfLibraryEmpty: () => clearLyricsIfLibraryEmpty(state, dom, isMobileView),
        renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks()),
    };
}

// 播放/暂停快捷切换
export async function togglePlayPause() {
    if (!state.currentSong) {
        if (state.playlistSongs.length > 0) {
            const targetIndex = state.currentTrackIndex >= 0 && state.currentTrackIndex < state.playlistSongs.length
                ? state.currentTrackIndex
                : 0;
            await playPlaylistSong(targetIndex);
        } else {
            showNotification("播放列表为空，请先添加歌曲", "error", dom);
        }
        return;
    }

    if (!dom.audioPlayer.src) {
        try {
            await playSong(state.currentSong, {
                autoplay: true,
                startTime: state.currentPlaybackTime,
                preserveProgress: true,
            }, state, dom, getAudioCallbacks(), debugLog);
        } catch (error) {
            console.error("恢复播放失败:", error);
            showNotification("播放失败，请稍后重试", "error", dom);
        }
        return;
    }

    if (dom.audioPlayer.paused) {
        debugLog(`[播放控制] 恢复播放: ${state.currentSong?.name || "当前歌曲"}`);
        const playPromise = dom.audioPlayer.play();
        if (playPromise !== undefined) {
            playPromise.catch(error => {
                console.error("播放失败:", error);
                debugLog(`[播放异常] 恢复播放被浏览器限制: ${error?.message || error}`);
                showNotification("播放失败，请检查网络连接", "error", dom);
            });
        }
    } else {
        debugLog(`[播放控制] 暂停播放: ${state.currentSong?.name || "当前歌曲"}`);
        dom.audioPlayer.pause();
    }
}

// 全局事件装配
function setupEventHandlers() {
    // 播放 / 暂停
    if (dom.playPauseBtn) {
        dom.playPauseBtn.addEventListener("click", togglePlayPause);
    }

    // 当前歌曲收藏 / 取消收藏切换（主播放台区心 + 底部播放条爱心）
    if (dom.currentFavoriteToggle) {
        dom.currentFavoriteToggle.addEventListener("click", () => {
            if (!state.currentSong) return;
            toggleFavorite(state.currentSong, state, dom, { saveFavoriteState });
        });
    }
    if (dom.pnFavBtn) {
        dom.pnFavBtn.addEventListener("click", () => {
            if (!state.currentSong) return;
            toggleFavorite(state.currentSong, state, dom, { saveFavoriteState });
        });
    }

    // 播放模式与随机
    if (dom.playModeBtn) {
        dom.playModeBtn.addEventListener("click", () => togglePlayMode(state, dom, { savePlayerState, saveFavoriteState }, isMobileView));
    }
    if (dom.shuffleToggleBtn) {
        dom.shuffleToggleBtn.addEventListener("click", () => toggleShuffleMode(state, dom, { savePlayerState, saveFavoriteState }));
    }

    // 音量与进度条
    const volumeContainer = dom.volumeContainer || (dom.volumeSlider ? dom.volumeSlider.closest(".volume-container") : null) || document.getElementById("volumeContainer");
    const volumeTip = dom.volumeTip || document.getElementById("volumeTip");
    const updateVolumeTip = () => {
        if (!volumeTip) return;
        const v = Number.isFinite(state.volume) ? state.volume : (dom.audioPlayer ? dom.audioPlayer.volume : 0);
        volumeTip.textContent = v <= 0 ? "已静音" : `${Math.round(v * 100)}%`;
    };
    const applyVolume = (target, options = {}) => {
        const raw = Number(target);
        const clamped = Math.min(Math.max(Number.isFinite(raw) ? raw : 0.8, 0), 1);
        if (dom.audioPlayer) dom.audioPlayer.volume = clamped;
        state.volume = clamped;
        if (clamped > 0) state.previousVolume = clamped;
        if (dom.volumeSlider) dom.volumeSlider.value = String(clamped);
        updateVolumeSliderBackground(dom, clamped);
        updateVolumeIcon(dom, clamped);
        updateVolumeTip();
        safeSetLocalStorage("playerVolume", String(clamped));
        if (clamped === 0 && options.notifyMuted) {
            showNotification("🔇 已静音", "info", dom);
        }
        return clamped;
    };
    const toggleMute = () => {
        const currentVolume = Number.isFinite(state.volume) ? state.volume : (dom.audioPlayer ? dom.audioPlayer.volume : 0.8);
        if (currentVolume > 0) {
            // 当前非静音 -> 静音并记住当前音量
            state.previousVolume = currentVolume;
            applyVolume(0, { notifyMuted: true });
        } else {
            // 当前静音 -> 恢复之前的音量
            const restoreVolume = (Number.isFinite(state.previousVolume) && state.previousVolume > 0) ? state.previousVolume : 0.8;
            applyVolume(restoreVolume);
        }
    };
    updateVolumeTip();

    const volumeToggleTarget = dom.volumeIconWrap || dom.volumeIcon;
    if (volumeToggleTarget) {
        let muteClickTimer = null;
        volumeToggleTarget.addEventListener("click", () => {
            // 稍作延迟以区分双击：单击切换静音，双击也只切换一次（不会连点两次抵消）
            if (muteClickTimer) return;
            muteClickTimer = setTimeout(() => { muteClickTimer = null; toggleMute(); }, 220);
        });
        volumeToggleTarget.addEventListener("dblclick", (e) => {
            e.preventDefault();
            if (muteClickTimer) { clearTimeout(muteClickTimer); muteClickTimer = null; }
            toggleMute();
        });
        volumeToggleTarget.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (muteClickTimer) { clearTimeout(muteClickTimer); muteClickTimer = null; }
                toggleMute();
            }
        });
    }

    if (volumeContainer) {
        // 滚轮调音量：向上 +5%，向下 -5%
        volumeContainer.addEventListener("wheel", (e) => {
            const delta = e.deltaY < 0 ? 0.05 : (e.deltaY > 0 ? -0.05 : 0);
            if (!delta) return;
            e.preventDefault();
            const current = Number.isFinite(state.volume) ? state.volume : (dom.audioPlayer ? dom.audioPlayer.volume : 0.8);
            const next = Math.round((current + delta) * 100) / 100;
            applyVolume(next);
        }, { passive: false });
    }

    if (dom.volumeSlider) {
        dom.volumeSlider.addEventListener("input", (e) => {
            const volume = Number.parseFloat(e.target.value);
            applyVolume(volume);
        });
        // 拖动滑条期间保持展开，松手后恢复“离开即收起”
        dom.volumeSlider.addEventListener("pointerdown", () => {
            if (volumeContainer) volumeContainer.classList.add("is-expanded");
        });
        window.addEventListener("pointerup", () => {
            if (volumeContainer) volumeContainer.classList.remove("is-expanded");
        });
        window.addEventListener("pointercancel", () => {
            if (volumeContainer) volumeContainer.classList.remove("is-expanded");
        });
    }

    if (dom.progressBar) {
        dom.progressBar.addEventListener("input", () => {
            state.isSeeking = true;
            const value = Number(dom.progressBar.value);
            dom.currentTimeDisplay.textContent = formatTime(value);
            updateProgressBarBackground(dom, value, Number(dom.progressBar.max));
        });

        dom.progressBar.addEventListener("change", () => {
            const value = Number(dom.progressBar.value);
            state.isSeeking = false;
            setAudioCurrentTime(value, state, dom);
        });

        // 进度条悬停预览：时间点气泡 + 当前封面缩略图
        const pbTip = document.createElement("div");
        pbTip.className = "pb-hover-tip";
        pbTip.hidden = true;
        pbTip.innerHTML = '<img alt="" style="display:none"><span>00:00</span>';
        dom.progressBar.parentElement.appendChild(pbTip);
        const pbTipMove = (e) => {
            const r = dom.progressBar.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
            const dur = Number.isFinite(dom.audioPlayer.duration) && dom.audioPlayer.duration > 0 ? dom.audioPlayer.duration : Number(dom.progressBar.max) || 0;
            const span = pbTip.querySelector("span");
            const img = pbTip.querySelector("img");
            span.textContent = formatTime(dur * ratio);
            const song = state.currentSong;
            const pic = song && typeof song.pic === "string" ? song.pic.trim() : "";
            if (pic && /^https?:/i.test(pic)) {
                img.src = pic.includes("?param=") ? pic : `${pic}?param=120y120`;
                img.style.display = "block";
            } else {
                img.style.display = "none";
            }
            pbTip.hidden = false;
            pbTip.style.left = `${Math.min(Math.max(r.width * ratio, 44), Math.max(44, r.width - 44))}px`;
        };
        dom.progressBar.addEventListener("mouseenter", pbTipMove);
        dom.progressBar.addEventListener("mousemove", pbTipMove);
        dom.progressBar.addEventListener("mouseleave", () => { pbTip.hidden = true; });
    }

    // Audio 原生事件
    dom.audioPlayer.addEventListener("play", () => { updatePlayPauseButton(dom); updateSearchMiniPlayer(); });
    dom.audioPlayer.addEventListener("pause", () => { updatePlayPauseButton(dom); updateSearchMiniPlayer(); });
    dom.audioPlayer.addEventListener("ended", () => autoPlayNext(state, dom, getAudioCallbacks()));
    dom.audioPlayer.addEventListener("timeupdate", () => {
        const currentTime = dom.audioPlayer.currentTime || 0;
        if (!state.isSeeking) {
            dom.progressBar.value = currentTime;
            dom.currentTimeDisplay.textContent = formatTime(currentTime);
            updateProgressBarBackground(dom, currentTime, Number(dom.progressBar.max));
        }
        syncLyrics(state, dom);
        updateSearchMiniProgress();
    });
    dom.audioPlayer.addEventListener("loadedmetadata", () => {
        const duration = dom.audioPlayer.duration || 0;
        dom.progressBar.max = duration;
        dom.durationDisplay.textContent = formatTime(duration);
        const storedTime = state.currentList === "favorite" ? state.favoritePlaybackTime : state.currentPlaybackTime;
        dom.progressBar.value = storedTime;
        dom.currentTimeDisplay.textContent = formatTime(storedTime);
        updateProgressBarBackground(dom, storedTime, duration);
        updateSearchMiniProgress();
    });

    // 搜索交互
    if (dom.searchBtn) {
        dom.searchBtn.addEventListener("click", (e) => {
            e.preventDefault();
            cancelLiveSearchTimer();
            lastLiveSearchedKeyword = dom.searchInput ? dom.searchInput.value.trim() : "";
            performSearch(false, state, dom, getSearchCallbacks(), debugLog);
        });
    }

    if (dom.searchInput) {
        const updateClearBtnVisibility = () => {
            const hasText = Boolean(dom.searchInput.value && dom.searchInput.value.trim().length > 0);
            if (dom.searchClearBtn) {
                dom.searchClearBtn.style.display = hasText ? "flex" : "none";
            }
            if (!hasText) {
                cancelLiveSearchTimer();
                lastLiveSearchedKeyword = "";
                clearSearchResults(state, dom);
            }
        };

        dom.searchInput.addEventListener("input", updateClearBtnVisibility);

        // 实时搜索：中文输入法合成前后保护（拼音候选期间不触发搜索）
        dom.searchInput.addEventListener("compositionstart", () => {
            isComposingSearchInput = true;
            cancelLiveSearchTimer();
        });
        dom.searchInput.addEventListener("compositionend", () => {
            isComposingSearchInput = false;
            scheduleLiveSearch();
        });
        dom.searchInput.addEventListener("input", (e) => {
            if (e && e.isComposing) return;
            if (isComposingSearchInput) return;
            scheduleLiveSearch();
        });

        // 核心：点击或聚焦输入框时，展开搜索面板并呈现最后一次的搜索结果
        const handleSearchInputActivate = () => {
            // 点击/聚焦输入框：展开搜索视图
            if (!state.isSearchMode) {
                showSearchResults(state, dom);
            } else if (dom.searchResults) {
                dom.searchResults.removeAttribute("hidden");
                dom.searchResults.setAttribute("aria-hidden", "false");
                dom.searchResults.classList.add("show");
            }
            updateSearchMiniPlayer();
            syncSearchLanding(state, dom);

            const currentVal = dom.searchInput.value ? dom.searchInput.value.trim() : "";
            const listContainer = dom.searchResultsList || dom.searchResults;

            if (!currentVal) {
                // 空输入：不再自动回填上次关键词（与"边输入边搜"冲突），保持空态并展示搜索历史
                if (listContainer) {
                    listContainer.classList.remove("is-searching");
                }
                if (dom.searchClearBtn) {
                    dom.searchClearBtn.style.display = "none";
                }
            } else {
                if (dom.searchClearBtn) {
                    dom.searchClearBtn.style.display = "flex";
                }
                // 有词但列表为空时，尝试恢复该关键词对应的本地缓存结果（页面刷新场景）
                const hasRenderedItems = listContainer && listContainer.querySelectorAll(".search-result-item").length > 0;
                const hasMemoryResults = Array.isArray(state.searchResults) && state.searchResults.length > 0;
                if (!hasRenderedItems && !hasMemoryResults) {
                    try {
                        const rawStored = safeGetLocalStorage(LAST_SEARCH_STATE_STORAGE_KEY);
                        const parsed = rawStored ? JSON.parse(rawStored) : null;
                        if (parsed && parsed.keyword === currentVal && Array.isArray(parsed.results) && parsed.results.length > 0) {
                            restoreLastSearchResults(state, dom, getSearchCallbacks(), { showView: true });
                        }
                    } catch (e) { /* 忽略缓存解析异常 */ }
                }
            }

            // 移动端联动
            if (isMobileView && window.SolaraMobileBridge?.handlers?.openSearch) {
                const isOpen = document.body?.classList.contains("mobile-search-open");
                if (!isOpen) {
                    window.SolaraMobileBridge.handlers.openSearch();
                }
            }
        };

        dom.searchInput.addEventListener("focus", handleSearchInputActivate);
        dom.searchInput.addEventListener("click", handleSearchInputActivate);

        const searchInputWrapper = dom.searchInput.closest(".search-input-wrapper");
        if (searchInputWrapper) {
            searchInputWrapper.addEventListener("click", (e) => {
                if (e.target.closest("#searchClearBtn")) return;
                if (document.activeElement !== dom.searchInput) {
                    dom.searchInput.focus();
                } else {
                    handleSearchInputActivate();
                }
            });
        }

        if (dom.searchClearBtn) {
            dom.searchClearBtn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (dom.searchInput) {
                    dom.searchInput.value = "";
                }
                clearSearchResults(state, dom);
                updateClearBtnVisibility();
                if (dom.searchInput) {
                    dom.searchInput.focus();
                }
            });
        }

        dom.searchInput.addEventListener("keypress", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                cancelLiveSearchTimer();
                lastLiveSearchedKeyword = dom.searchInput.value.trim();
                performSearch(false, state, dom, getSearchCallbacks(), debugLog);
            }
        });

        // 搜索历史下拉：聚焦/点击输入框且未输入时展示最近搜索
        if (searchInputWrapper) {
            // 输入过程中隐藏历史面板由下方 input 监听负责；聚焦/点击时渲染

            const historyPanel = document.createElement("div");
            historyPanel.className = "search-history-panel";
            historyPanel.id = "searchHistoryPanel";
            historyPanel.hidden = true;
            searchInputWrapper.appendChild(historyPanel);

            const hideHistoryPanel = () => { historyPanel.hidden = true; };

            const renderHistoryPanel = () => {
                // 独立搜索页已用落地页展示「最近搜索」，停用旧的输入框下拉面板
                historyPanel.hidden = true;
                return;
                // 有输入内容时不弹历史面板，避免打字/移动光标时被遮挡
                if (dom.searchInput.value && dom.searchInput.value.trim()) {
                    historyPanel.hidden = true;
                    return;
                }
                const items = getSearchHistory();
                if (!items.length) {
                    historyPanel.hidden = true;
                    historyPanel.innerHTML = "";
                    return;
                }
                historyPanel.innerHTML = "";

                const header = document.createElement("div");
                header.className = "search-history-header";
                const label = document.createElement("span");
                label.textContent = "最近搜索";
                const clearBtn = document.createElement("button");
                clearBtn.type = "button";
                clearBtn.className = "search-history-clear";
                clearBtn.textContent = "清空";
                clearBtn.addEventListener("click", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    clearSearchHistory();
                    historyPanel.hidden = true;
                    historyPanel.innerHTML = "";
                });
                header.appendChild(label);
                header.appendChild(clearBtn);
                historyPanel.appendChild(header);

                const list = document.createElement("div");
                list.className = "search-history-list";
                items.forEach((kw) => {
                    const chip = document.createElement("button");
                    chip.type = "button";
                    chip.className = "search-history-chip";
                    chip.textContent = kw;
                    chip.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelLiveSearchTimer();
                        dom.searchInput.value = kw;
                        lastLiveSearchedKeyword = kw;
                        if (dom.searchClearBtn) dom.searchClearBtn.style.display = "flex";
                        hideHistoryPanel();
                        performSearch(false, state, dom, getSearchCallbacks(), debugLog);
                    });
                    list.appendChild(chip);
                });
                historyPanel.appendChild(list);
                historyPanel.hidden = false;
            };

            // 阻止点击面板时输入框失焦，保证 click 事件正常触发
            historyPanel.addEventListener("mousedown", (e) => e.preventDefault());

            dom.searchInput.addEventListener("focus", renderHistoryPanel);
            dom.searchInput.addEventListener("click", renderHistoryPanel);
            dom.searchInput.addEventListener("input", () => {
                if (dom.searchInput.value.trim()) hideHistoryPanel();
                else renderHistoryPanel(); // 输入被清空时重新展示最近搜索
            });
            dom.searchInput.addEventListener("keydown", (e) => {
                if (e.key === "Escape" || e.key === "Enter") hideHistoryPanel();
            });
            document.addEventListener("click", (e) => {
                if (historyPanel.hidden) return;
                if (historyPanel.contains(e.target)) return;
                if (e.target === dom.searchInput) return;
                hideHistoryPanel();
            });
        }

        // 独立搜索页：返回按钮 + 落地页（最近搜索/推荐关键词）+ 底部迷你播放条
        const searchPageBackBtn = document.getElementById("searchPageBackBtn");
        if (searchPageBackBtn) {
            searchPageBackBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                handleCloseSearch();
            });
        }
        const searchLanding = document.getElementById("searchLanding");
        if (searchLanding) {
            searchLanding.addEventListener("click", (e) => {
                const removeBtn = e.target.closest("[data-remove-history]");
                if (removeBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    removeSearchHistory(removeBtn.getAttribute("data-remove-history"));
                    syncSearchLanding(state, dom);
                    return;
                }
                if (e.target.closest("#searchHistoryClearBtn")) {
                    e.preventDefault();
                    e.stopPropagation();
                    clearSearchHistory();
                    syncSearchLanding(state, dom);
                    return;
                }
                const chip = e.target.closest("[data-search-keyword]");
                if (!chip) return;
                e.preventDefault();
                e.stopPropagation();
                const kw = chip.getAttribute("data-search-keyword") || "";
                if (!kw) return;
                cancelLiveSearchTimer();
                dom.searchInput.value = kw;
                lastLiveSearchedKeyword = kw;
                if (dom.searchClearBtn) dom.searchClearBtn.style.display = "flex";
                performSearch(false, state, dom, getSearchCallbacks(), debugLog);
            });
        }
        const smpPrevBtn = document.getElementById("smpPrevBtn");
        if (smpPrevBtn) smpPrevBtn.addEventListener("click", (e) => { e.stopPropagation(); window.playPrevious(); });
        const smpNextBtn = document.getElementById("smpNextBtn");
        if (smpNextBtn) smpNextBtn.addEventListener("click", (e) => { e.stopPropagation(); window.playNext(); });
        const smpPlayPauseBtn = document.getElementById("smpPlayPauseBtn");
        if (smpPlayPauseBtn) smpPlayPauseBtn.addEventListener("click", (e) => { e.stopPropagation(); togglePlayPause(); });

        // 迷你进度条拖动跳转（复用主页同一套 setAudioCurrentTime）
        const smpProgressBar = document.getElementById("smpProgressBar");
        if (smpProgressBar) {
            smpProgressBar.addEventListener("input", () => {
                smpSeeking = true;
                const value = Number(smpProgressBar.value);
                const d = Number(smpProgressBar.max) || 0;
                const pct = d > 0 ? Math.min(100, Math.max(0, (value / d) * 100)) : 0;
                smpProgressBar.style.setProperty("--progress", `${pct}%`);
                const curEl = document.getElementById("smpTimeCurrent");
                if (curEl) curEl.textContent = formatTime(value);
            });
            smpProgressBar.addEventListener("change", () => {
                smpSeeking = false;
                const value = Number(smpProgressBar.value);
                setAudioCurrentTime(value, state, dom);
            });
        }

        // 拖选（鼠标按住上下刷选 / 手机长按拖选）与顶部悬浮批量操作条
        initSearchDragSelection(state, dom);
        const searchSelectionBar = document.getElementById("searchSelectionBar");
        if (searchSelectionBar) {
            searchSelectionBar.addEventListener("click", (e) => {
                e.stopPropagation();
                if (e.target.closest("#ssbImportPlaylist")) {
                    importSelectedSearchResults("playlist", state, dom, getSearchCallbacks());
                    return;
                }
                if (e.target.closest("#ssbImportFavorites")) {
                    importSelectedSearchResults("favorites", state, dom, getSearchCallbacks());
                    return;
                }
                const dlZipBtn = e.target.closest("#ssbDownloadZip");
                const dlEachBtn = e.target.closest("#ssbDownloadEach");
                if (dlZipBtn || dlEachBtn) {
                    const indices = Array.from(state.selectedSearchResults || [])
                        .filter((n) => Number.isInteger(n) && n >= 0)
                        .sort((a, b) => a - b);
                    const songs = indices.map((i) => (state.searchResults || [])[i]).filter(Boolean);
                    openBatchDownloadDialog(songs, dom, dlZipBtn ? "zip" : "each", state.playbackQuality || "320");
                    return;
                }
                if (e.target.closest("#ssbClear")) {
                    resetSelectedSearchResults(state, dom);
                }
            });
        }

        // ===== 应用式外壳：左侧导航栏 + 顶部问候 + 底部当前歌曲 =====
        updateSidebarShell();
        const sbQuickStats = document.getElementById("sbQuickStats");
        if (sbQuickStats) sbQuickStats.addEventListener("click", () => openListenStats({
            state,
            dom,
            onPlayFavorites: async () => {
                const favorites = Array.isArray(state.favoriteSongs) ? state.favoriteSongs : [];
                if (!favorites.length) {
                    showNotification("还没有收藏歌曲，先去搜几首喜欢的吧", "info", dom);
                    return;
                }
                await playFavoriteSong(0);
                showNotification("🎧 正在播放你的收藏，听歌统计会自动记录", "success", dom);
            },
        }));
        const sbQuickRadar = document.getElementById("sbQuickRadar");
        if (sbQuickRadar) sbQuickRadar.addEventListener("click", () => exploreOnlineMusic());
        const sbQuickScene = document.getElementById("sbQuickScene");
        if (sbQuickScene) sbQuickScene.addEventListener("click", () => openSceneRadio({
            state,
            dom,
            onSongs: async (scene, songs) => {
                try {
                    const valid = (songs || []).filter((s) => s && s.name);
                    if (!valid.length) { showNotification("没找到合适的歌曲，换个场景试试", "error", dom); return; }
                    const startIdx = Array.isArray(state.playlistSongs) ? state.playlistSongs.length : 0;
                    const added = pushUniqueSongs(state, valid);
                    try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                    try { updateSidebarShell(); } catch (_) { /* ignore */ }
                    const dupSkipped = valid.length - added;
                    const target = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(valid[0]));
                    await playPlaylistSong(target >= 0 ? target : startIdx);
                    showNotification(dupSkipped > 0 ? `已为「${scene.name}」追加 ${added} 首新歌，跳过 ${dupSkipped} 首已在队列` : `已为「${scene.name}」追加 ${added} 首歌并开始播放`, "success", dom);
                } catch (err) {
                    showNotification("场景电台播放失败：" + (err && err.message ? err.message : "未知错误"), "error", dom);
                }
            },
        }));
        // ===== 右侧滑出抽屉（网易云风）：播放列表 / 收藏列表 =====
        const setPlaylistDrawer = (open, tab) => {
            if (!dom.container) return;
            if (open) {
                const wantFav = tab === "favorites";
                if (wantFav) {
                    // 收藏列表：独立居中面板，不再放进播放列表抽屉
                    dom.container.classList.remove("playlist-drawer-open");
                    dom.container.classList.add("favorites-modal-open");
                    const t = document.getElementById("favoritesTab");
                    if (t && !t.classList.contains("active")) t.click();
                } else {
                    dom.container.classList.remove("favorites-modal-open");
                    dom.container.classList.add("playlist-drawer-open");
                    const t = document.getElementById("playlistTab");
                    if (t && !t.classList.contains("active")) t.click();
                    // 每次打开都刷新「正在播放 / 接下来播放」队列顺序
                    try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                }
            } else {
                dom.container.classList.remove("playlist-drawer-open", "favorites-modal-open");
            }
        };
        const isPlaylistDrawerOpen = () => Boolean(dom.container && (dom.container.classList.contains("playlist-drawer-open") || dom.container.classList.contains("favorites-modal-open")));
        let pdScrim = document.getElementById("playlistDrawerScrim");
        if (!pdScrim && dom.container) {
            pdScrim = document.createElement("div");
            pdScrim.className = "playlist-drawer-scrim";
            pdScrim.id = "playlistDrawerScrim";
            dom.container.appendChild(pdScrim);
            pdScrim.addEventListener("click", () => setPlaylistDrawer(false));
        }
        if (dom.playlist && !document.getElementById("pdCloseBtn")) {
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.id = "pdCloseBtn";
            closeBtn.className = "pd-close-btn";
            closeBtn.title = "收起播放列表";
            closeBtn.setAttribute("aria-label", "收起播放列表");
            closeBtn.innerHTML = '<i class="fas fa-chevron-right"></i>';
            closeBtn.addEventListener("click", () => setPlaylistDrawer(false));
            dom.playlist.appendChild(closeBtn);
        }
        document.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || state.isSearchMode) return;
            if (isPlaylistDrawerOpen()) {
                e.preventDefault();
                setPlaylistDrawer(false);
            }
        }, true);
        const pdToggleBtn = document.getElementById("pdToggleBtn");
        if (pdToggleBtn) pdToggleBtn.addEventListener("click", () => setPlaylistDrawer(!isPlaylistDrawerOpen(), "playlist"));
        const sbQuickFavorites = document.getElementById("sbQuickFavorites");
        if (sbQuickFavorites) {
            sbQuickFavorites.addEventListener("click", () => {
                // 「我的收藏」= 查看全部收藏（重置分组筛选）并打开右侧抽屉
                state.activeFavoriteFolder = "全部";
                try { renderFavorites(state, dom, getFavoriteCallbacks()); } catch (err) { console.warn("打开收藏失败:", err); }
                setPlaylistDrawer(true, "favorites");
                updateSidebarShell();
            });
        }
        const favCloseBtn = document.getElementById("favCloseBtn");
        if (favCloseBtn) favCloseBtn.addEventListener("click", () => {
            if (dom.container) dom.container.classList.remove("favorites-modal-open");
        });
        const sbFolders = document.getElementById("sbFolders");
        if (sbFolders) sbFolders.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-sb-folder]");
            if (!btn) return;
            state.activeFavoriteFolder = btn.getAttribute("data-sb-folder") || "全部";
            state.favoriteSearchKeyword = "";
            try { renderFavorites(state, dom, getFavoriteCallbacks()); } catch (err) { console.warn("分组打开失败:", err); }
            setPlaylistDrawer(true, "favorites");
            updateSidebarShell();
        });
        const sbQuickGuess = document.getElementById("sbQuickGuess");
        if (sbQuickGuess) sbQuickGuess.addEventListener("click", () => openGuessGame({ state, dom, notify: (msg, type) => showNotification(msg, type, dom) }));
        const sbQuickAch = document.getElementById("sbQuickAch");
        if (sbQuickAch) sbQuickAch.addEventListener("click", () => openAchievements({ state, dom, notify: (msg, type) => showNotification(msg, type, dom) }));
        // 左上角快捷入口：历史记录（原心动电台位置，数据来自听歌时长统计的最近播放）
        const sbQuickHistory = document.getElementById("sbQuickHistory");
        if (sbQuickHistory) sbQuickHistory.addEventListener("click", () => openListenHistory({
            state,
            dom,
            onPlay: async (song) => {
                try {
                    if (!song || !song.name || !song.id) { showNotification("这条记录缺少歌曲信息，无法播放", "error", dom); return; }
                    if (!Array.isArray(state.playlistSongs)) state.playlistSongs = [];
                    let idx = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(song));
                    if (idx === -1) {
                        state.playlistSongs.push(song);
                        idx = state.playlistSongs.length - 1;
                        try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                        try { updateSidebarShell(); } catch (_) { /* ignore */ }
                    }
                    await playPlaylistSong(idx);
                    showNotification(`▶️ 回听历史记录：${song.name}`, "success", dom);
                } catch (err) {
                    showNotification("播放历史记录失败：" + (err && err.message ? err.message : "未知错误"), "error", dom);
                }
            },
        }));
        // 侧边栏功能绑定：每日推荐（按钮现已位于左上角快捷区）/ 听歌盲盒 / 频谱可视化（左下角）
        const sbDailyBtn = document.getElementById("sbDailyBtn");
        if (sbDailyBtn) sbDailyBtn.addEventListener("click", () => openDailyRec({
            state,
            dom,
            onSongs: async (songs, startIdx) => {
                try {
                    const valid = (songs || []).filter((s) => s && s.name);
                    if (!valid.length) { showNotification("今日推荐没有可播放的歌曲", "error", dom); return; }
                    const base = Array.isArray(state.playlistSongs) ? state.playlistSongs.length : 0;
                    const offset = Math.max(0, Math.min(valid.length - 1, Number(startIdx) || 0));
                    const added = pushUniqueSongs(state, valid);
                    try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                    try { updateSidebarShell(); } catch (_) { /* ignore */ }
                    const target = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(valid[offset]));
                    await playPlaylistSong(target >= 0 ? target : base + offset);
                    showNotification(`🎵 今日推荐已加入播放列表（新增 ${added} 首${added < valid.length ? `，跳过 ${valid.length - added} 首重复` : ""}）`, "success", dom);
                } catch (err) {
                    showNotification("播放每日推荐失败：" + (err && err.message ? err.message : "未知错误"), "error", dom);
                }
            },
        }));
        const sbSpectrumBtn = document.getElementById("sbSpectrumBtn");
        if (sbSpectrumBtn) sbSpectrumBtn.addEventListener("click", () => toggleSpectrum({ dom, button: sbSpectrumBtn }));
        const sbBlindBoxBtn = document.getElementById("sbBlindBoxBtn");
        if (sbBlindBoxBtn) sbBlindBoxBtn.addEventListener("click", () => openBlindBox({
            state,
            dom,
            notify: showNotification,
            onPick: async (song, tag) => {
                try {
                    if (!song || !song.name) return;
                    if (!Array.isArray(state.playlistSongs)) state.playlistSongs = [];
                    let idx = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(song));
                    if (idx === -1) {
                        state.playlistSongs.push(song);
                        idx = state.playlistSongs.length - 1;
                        try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                        try { updateSidebarShell(); } catch (_) { /* ignore */ }
                    }
                    await playPlaylistSong(idx);
                    showNotification(`🎲 盲盒抽到：${song.name}（来自${tag}）`, "success", dom);
                } catch (err) {
                    showNotification("盲盒播放失败，请稍后再试", "error", dom);
                }
            },
        }));
        // 睡眠定时：侧边栏与控制条月亮按钮共用同一个弹窗
        const sbSleepBtn = document.getElementById("sbSleepBtn");
        if (sbSleepBtn) sbSleepBtn.addEventListener("click", () => toggleSleepTimer({ state, dom, showNotification: (msg, type) => showNotification(msg, type, dom), button: sbSleepBtn }));
        const transportSleepBtn = document.getElementById("sleepTimerBtn");
        if (transportSleepBtn) transportSleepBtn.addEventListener("click", () => toggleSleepTimer({ state, dom, showNotification: (msg, type) => showNotification(msg, type, dom), button: transportSleepBtn }));
        // 心动电台：以收藏（或播放列表）为种子，搜相似歌曲穿插追加并连播
        const sbHeartBtn = document.getElementById("sbHeartBtn");
        if (sbHeartBtn) sbHeartBtn.addEventListener("click", () => openHeartRadio({
            state,
            dom,
            notify: (msg, type) => showNotification(msg, type, dom),
            onSongs: async (songs) => {
                try {
                    const valid = (songs || []).filter((s) => s && s.name);
                    if (!valid.length) { showNotification("这次没找到合适的相似歌曲", "info", dom); return; }
                    const startIdx = Array.isArray(state.playlistSongs) ? state.playlistSongs.length : 0;
                    const added = pushUniqueSongs(state, valid);
                    try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                    try { updateSidebarShell(); } catch (_) { /* ignore */ }
                    const target = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(valid[0]));
                    await playPlaylistSong(target >= 0 ? target : startIdx);
                    showNotification(`💗 心动电台：已追加 ${added} 首相似好歌${added < valid.length ? `（跳过 ${valid.length - added} 首重复）` : ""}`, "success", dom);
                } catch (err) {
                    showNotification("心动电台播放失败，请稍后再试", "error", dom);
                }
            },
        }));
    }

    // 搜索结果列表内部事件委托（加载更多）
    const handleLoadMoreClick = (e) => {
        const loadMore = e.target.closest("#loadMoreBtn") || e.target.closest(".load-more-btn");
        if (loadMore) {
            e.preventDefault();
            e.stopPropagation();
            loadMoreResults(state, dom, getSearchCallbacks(), debugLog);
        }
    };

    if (dom.searchResults) {
        dom.searchResults.addEventListener("click", handleLoadMoreClick);
    }
    if (dom.searchResultsList) {
        dom.searchResultsList.addEventListener("click", handleLoadMoreClick);
    }

    // 探索雷达（底部栏右下角按钮已移除，仅保留侧边栏快捷入口与移动端工具栏入口）
    if (dom.mobileExploreButton) {
        dom.mobileExploreButton.addEventListener("click", exploreOnlineMusic);
    }

    // 播放列表与收藏夹项事件委托
    if (dom.playlistItems) {
        dom.playlistItems.addEventListener("click", (e) => {
            const item = e.target.closest(".playlist-item");
            if (!item) return;
            // 拖拽排序刚结束时忽略该行产生的 click，避免误触发播放
            if (Date.now() - (state.__plDragEndedAt || 0) < 300) return;

            const index = Number(item.dataset.index);
            const actionContainer = e.target.closest(".playlist-item-actions");
            const removeBtn = e.target.closest(".playlist-item-remove");
            const favBtn = e.target.closest(".playlist-item-favorite");
            const dlBtn = e.target.closest(".playlist-item-download");

            // 1. 若点击命中操作容器槽或具体某个按钮
            if (actionContainer || removeBtn || favBtn || dlBtn) {
                e.stopPropagation();

                if (removeBtn) {
                    removeFromPlaylist(index, state, dom, getPlaylistCallbacks());
                    return;
                }

                if (favBtn) {
                    const song = state.playlistSongs[index];
                    if (song) toggleFavorite(song, state, dom, { saveFavoriteState });
                    return;
                }

                if (dlBtn) {
                    showQualityMenu(e, index, "playlist");
                    return;
                }

                // 点在操作槽缝隙或边缘空白：直接返回，绝对禁止触发整曲播放！
                return;
            }

            // 2. 坐标级物理防御：卡片右侧 160px（操作区域全范围）哪怕未命中具体元素，也绝禁止触发播放
            const itemRect = item.getBoundingClientRect();
            if (e.clientX && e.clientX >= itemRect.right - 160) {
                e.stopPropagation();
                return;
            }

            // 3. 点击左侧歌曲名/歌手信息区域，触发播放
            e.stopPropagation(); // 阻止冒泡到全局 handleGlobalClickOutside，防止抽屉被误关
            playPlaylistSong(index);
        });
    }

    if (dom.favoriteItems) {
        dom.favoriteItems.addEventListener("click", (e) => {
            const item = e.target.closest(".playlist-item");
            if (!item) return;

            const index = Number(item.dataset.index);

            // 批量管理模式：点击整行 = 切换勾选（操作按钮仍可单独使用）
            if (isFavoriteBatchMode() && !e.target.closest(".playlist-item-actions")) {
                e.stopPropagation();
                if (isFavDragJustEnded()) return;   // 拖选结束跟随的 click 不重演切换
                toggleFavoriteSelection(index, state, dom);
                return;
            }

            const actionContainer = e.target.closest(".playlist-item-actions");
            const addBtn = e.target.closest(".favorite-item-action--add");
            const removeBtn = e.target.closest(".favorite-item-action--remove");
            const dlBtn = e.target.closest(".favorite-item-action--download");
            const folderBtn = e.target.closest(".favorite-item-action--folder");

            if (folderBtn) {
                e.stopPropagation();
                moveFavoriteToFolder(index, state, dom, { saveFavoriteState });
                return;
            }

            // 1. 若点击命中操作容器槽或具体某个按钮
            if (actionContainer || addBtn || removeBtn || dlBtn) {
                e.stopPropagation();

                if (addBtn) {
                    const song = state.favoriteSongs[index];
                    if (song) {
                        if (!Array.isArray(state.playlistSongs)) {
                            state.playlistSongs = [];
                        }
                        const key = getSongKey(song);
                        const exists = state.playlistSongs.some((item) => getSongKey(item) === key);
                        if (exists) {
                            if (typeof addBtn.animate === "function") {
                                addBtn.animate([
                                    { transform: "translateX(0)" },
                                    { transform: "translateX(-4px)" },
                                    { transform: "translateX(4px)" },
                                    { transform: "translateX(0)" }
                                ], { duration: 250, easing: "ease-in-out" });
                            }
                            showNotification("播放列表已包含该歌曲", "warning", dom);
                            return;
                        }
                        state.playlistSongs.push({ ...song });
                        savePlayerState();
                        renderPlaylist(state, dom, getPlaylistCallbacks());

                        // 即时视觉微反馈：加号变为绿色对号，并伴随弹性缩放动画
                        const originalHtml = addBtn.innerHTML;
                        addBtn.innerHTML = '<i class="fas fa-check" style="color: #34c759;"></i>';
                        if (typeof addBtn.animate === "function") {
                            addBtn.animate([
                                { transform: "scale(0.8)" },
                                { transform: "scale(1.2)" },
                                { transform: "scale(1)" }
                            ], { duration: 280, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
                        }
                        setTimeout(() => {
                            addBtn.innerHTML = originalHtml;
                        }, 1400);

                        showNotification("已添加到播放列表", "success", dom);
                    }
                    return;
                }

                if (removeBtn) {
                    removeFavoriteAtIndex(index, state, dom, {
                        saveFavoriteState,
                        cancelPendingPlayback: () => cancelPendingPlayback(),
                        playFavoriteSong: (idx, opts) => playFavoriteSong(idx, opts),
                        setSongAsPending: (song, idx, type) => setSongAsPending(song, idx, type),
                        updatePlayModeUI: () => updatePlayModeUI(state, dom),
                        resetPlayerToIdle: () => resetPlayerToIdle(state, dom, {
                            showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
                            clearLyricsContent: () => clearLyricsContent(state, dom, isMobileView),
                            updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
                            savePlayerState,
                        }),
                        clearLyricsIfLibraryEmpty: () => clearLyricsIfLibraryEmpty(state, dom, isMobileView)
                    }, { fromFolderView: true });
                    return;
                }

                if (dlBtn) {
                    showQualityMenu(e, index, "favorites");
                    return;
                }

                // 点在操作槽缝隙或边缘空白：直接返回，绝对禁止触发整曲播放！
                return;
            }

            // 2. 坐标级物理防御：卡片右侧 160px（操作区域全范围）哪怕未命中具体元素，也绝禁止触发播放
            const favItemRect = item.getBoundingClientRect();
            if (e.clientX && e.clientX >= favItemRect.right - 160) {
                e.stopPropagation();
                return;
            }

            // 3. 点击左侧歌曲名/歌手信息区域，触发播放
            e.stopPropagation(); // 阻止冒泡到全局 handleGlobalClickOutside，防止抽屉被误关
            playFavoriteSong(index);
        });
    }

    // 移动端抽屉顶栏操作组联动函数
    const updateMobileLibraryActionVisibility = (showFavorites) => {
        if (dom.mobilePlaylistActions) {
            dom.mobilePlaylistActions.hidden = showFavorites;
            dom.mobilePlaylistActions.setAttribute("aria-hidden", showFavorites ? "true" : "false");
        }
        if (dom.mobileFavoritesActions) {
            dom.mobileFavoritesActions.hidden = !showFavorites;
            dom.mobileFavoritesActions.setAttribute("aria-hidden", !showFavorites ? "true" : "false");
        }
        updatePlaylistActionStates(state, dom);
        updateFavoriteActionStates(state, dom);
    };

    // 标签页切换
    if (dom.libraryTabs) {
        dom.libraryTabs.forEach((tab) => {
            tab.addEventListener("click", () => {
                const target = tab.dataset.target === "favorites" ? "favorites" : "playlist";
                switchLibraryTab(target, dom, { updateMobileLibraryActionVisibility });
            });
        });
    }

    // 播放列表导入与导出
    if (dom.importPlaylistBtn && dom.importPlaylistInput) {
        dom.importPlaylistBtn.addEventListener("click", () => {
            dom.importPlaylistInput.value = "";
            dom.importPlaylistInput.click();
        });
    }
    if (dom.mobileImportPlaylistBtn && dom.importPlaylistInput) {
        dom.mobileImportPlaylistBtn.addEventListener("click", () => {
            dom.importPlaylistInput.value = "";
            dom.importPlaylistInput.click();
        });
    }
    if (dom.importPlaylistInput) {
        dom.importPlaylistInput.addEventListener("change", (e) => {
            handleImportPlaylistChange(e, state, dom, {
                savePlayerState,
                renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks())
            });
        });
    }
    if (dom.exportPlaylistBtn) {
        dom.exportPlaylistBtn.addEventListener("click", () => exportPlaylist(state, dom));
    }
    // 播放列表排序 / 去重
    const sortPlaylistBtn = document.getElementById("sortPlaylistBtn");
    const plSortMenu = document.getElementById("plSortMenu");
    if (sortPlaylistBtn && plSortMenu) {
        sortPlaylistBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            plSortMenu.hidden = !plSortMenu.hidden;
        });
        plSortMenu.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-sort]");
            if (!btn) return;
            plSortMenu.hidden = true;
            const mode = btn.getAttribute("data-sort");
            sortPlaylist(state, dom, getPlaylistCallbacks(), mode);
            showNotification(`↕️ ${btn.textContent.trim()}`, "success", dom);
            try { updateSidebarShell(); } catch (_) { /* ignore */ }
        });
        document.addEventListener("click", (e) => {
            if (!plSortMenu.hidden && !plSortMenu.contains(e.target) && !sortPlaylistBtn.contains(e.target)) plSortMenu.hidden = true;
        });
    }
    const dedupePlaylistBtn = document.getElementById("dedupePlaylistBtn");
    if (dedupePlaylistBtn) dedupePlaylistBtn.addEventListener("click", () => {
        const removed = dedupePlaylist(state, dom, getPlaylistCallbacks());
        showNotification(removed ? `✨ 已去除 ${removed} 首重复歌曲` : "没有发现重复歌曲", removed ? "success" : "info", dom);
        if (removed) { try { updateSidebarShell(); } catch (_) { /* ignore */ } }
    });
    const favAllPlaylistBtn = document.getElementById("favAllPlaylistBtn");
    if (favAllPlaylistBtn) favAllPlaylistBtn.addEventListener("click", () => {
        togglePlaylistBatchFavorite(state, dom, {
            saveFavoriteState,
            updateFavoriteIcons: () => updateFavoriteIcons(state, dom)
        });
        favAllPlaylistBtn.classList.toggle("is-active", isPlaylistBatchActive());
    });
    if (dom.mobileExportPlaylistBtn) {
        dom.mobileExportPlaylistBtn.addEventListener("click", () => exportPlaylist(state, dom));
    }
    if (dom.clearPlaylistBtn) {
        dom.clearPlaylistBtn.addEventListener("click", () => clearPlaylist(state, dom, getPlaylistCallbacks()));
    }
    if (dom.mobileClearPlaylistBtn) {
        dom.mobileClearPlaylistBtn.addEventListener("click", () => clearPlaylist(state, dom, getPlaylistCallbacks()));
    }

    // 收藏列表导入与导出
    if (dom.importFavoritesBtn && dom.importFavoritesInput) {
        dom.importFavoritesBtn.addEventListener("click", () => {
            dom.importFavoritesInput.value = "";
            dom.importFavoritesInput.click();
        });
    }
    if (dom.mobileImportFavoritesBtn && dom.importFavoritesInput) {
        dom.mobileImportFavoritesBtn.addEventListener("click", () => {
            dom.importFavoritesInput.value = "";
            dom.importFavoritesInput.click();
        });
    }
    if (dom.importFavoritesInput) {
        dom.importFavoritesInput.addEventListener("change", (e) => {
            handleImportFavoritesChange(e, state, dom, {
                saveFavoriteState,
                renderFavorites: () => renderFavorites(state, dom)
            });
        });
    }
    if (dom.exportFavoritesBtn) {
        dom.exportFavoritesBtn.addEventListener("click", () => exportFavorites(state, dom));
    }
    if (dom.mobileExportFavoritesBtn) {
        dom.mobileExportFavoritesBtn.addEventListener("click", () => exportFavorites(state, dom));
    }
    const handleClearFavorites = () => clearFavorites(state, dom, {
        saveFavoriteState,
        resetPlayerToIdle: () => resetPlayerToIdle(state, dom, {
            showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
            clearLyricsContent: () => clearLyricsContent(state, dom, isMobileView),
            updateFavoriteIcons: () => updateFavoriteIcons(state, dom),
            savePlayerState,
        }),
        clearLyricsIfLibraryEmpty: () => clearLyricsIfLibraryEmpty(state, dom, isMobileView)
    });
    if (dom.clearFavoritesBtn) {
        dom.clearFavoritesBtn.addEventListener("click", handleClearFavorites);
    }
    if (dom.mobileClearFavoritesBtn) {
        dom.mobileClearFavoritesBtn.addEventListener("click", handleClearFavorites);
    }

    // 全部添加到播放列表
    if (dom.addAllFavoritesBtn) {
        dom.addAllFavoritesBtn.addEventListener("click", () => addAllFavoritesToPlaylist(state, dom, { 
            renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks()),
            savePlayerState 
        }));
    }
    if (dom.mobileAddAllFavoritesBtn) {
        dom.mobileAddAllFavoritesBtn.addEventListener("click", () => addAllFavoritesToPlaylist(state, dom, { 
            renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks()),
            savePlayerState 
        }));
    }

    // 批量导入
    if (dom.selectAllResultsItem) {
        dom.selectAllResultsItem.addEventListener("click", () => {
            toggleSelectAllSearchResults(state, dom);
            closeImportSelectedMenu(dom);
        });
    }
    if (dom.importSelectedBtn) {
        dom.importSelectedBtn.addEventListener("click", () => openImportSelectedMenu(dom));
    }
    if (dom.importToPlaylist) {
        dom.importToPlaylist.addEventListener("click", () => importSelectedSearchResults("playlist", state, dom, {
            savePlayerState,
            renderPlaylist: () => renderPlaylist(state, dom, getPlaylistCallbacks())
        }));
    }
    if (dom.importToFavorites) {
        dom.importToFavorites.addEventListener("click", () => importSelectedSearchResults("favorites", state, dom, {
            saveFavoriteState,
            renderFavorites: () => renderFavorites(state, dom)
        }));
    }

    // 监听移动端抽屉 Tab 切换事件，确保顶栏按钮与列表状态即时刷新
    window.addEventListener("solara:mobile-tab-changed", (e) => {
        const isFav = e.detail?.tab === "favorites";
        updateMobileLibraryActionVisibility(isFav);
        if (isFav) {
            renderFavorites(state, dom);
        } else {
            renderPlaylist(state, dom, getPlaylistCallbacks());
        }
    });

    // 浮动菜单
    if (dom.sourceSelectButton) {
        dom.sourceSelectButton.addEventListener("click", (e) => toggleSourceMenu(e, state, dom, isMobileView));
    }
    if (dom.sourceMenu) {
        dom.sourceMenu.addEventListener("click", (e) => handleSourceSelection(e, state, dom, {
            showNotification,
            onSourceChange: (newSource) => {
                debugLog(`[音源配置] 已切换音源为: ${newSource} (不自动触发搜索)`);
            }
        }));
    }
    if (dom.qualityToggle) {
        dom.qualityToggle.addEventListener("click", (e) => togglePlayerQualityMenu(e, state, dom, isMobileView));
    }
    if (dom.mobileQualityToggle) {
        dom.mobileQualityToggle.addEventListener("click", (e) => togglePlayerQualityMenu(e, state, dom, isMobileView));
    }
    if (dom.playerQualityMenu) {
        dom.playerQualityMenu.addEventListener("click", (e) => handlePlayerQualitySelection(e, state, dom, {
            savePlayerState,
            showNotification,
            reloadCurrentSong: async () => {
                if (!state.currentSong) return true;
                const wasPlaying = !dom.audioPlayer.paused;
                const targetTime = dom.audioPlayer.currentTime || state.currentPlaybackTime || 0;
                try {
                    await playSong(state.currentSong, {
                        autoplay: wasPlaying,
                        startTime: targetTime,
                        preserveProgress: true,
                    }, state, dom, getAudioCallbacks(), debugLog);
                    if (!wasPlaying) {
                        dom.audioPlayer.pause();
                        updatePlayPauseButton(dom);
                    }
                    return true;
                } catch (err) {
                    console.error("切换音质失败:", err);
                    return false;
                }
            }
        }));
    }

    // 关闭搜索结果交互（收起面板，保留输入框关键词与搜索结果缓存）
    const handleCloseSearch = () => {
        hideSearchResults(state, dom);
        if (isMobileView && window.SolaraMobileBridge?.handlers?.closeSearch) {
            window.SolaraMobileBridge.handlers.closeSearch();
        }
    };

    if (dom.closeSearchBtn) {
        dom.closeSearchBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            handleCloseSearch();
        });
    }
    // mobileSearchClose 由 mobile.js 统一绑定 closeMobileSearch，此处不重复绑定
    // 避免双重绑定 + stopPropagation 导致移动端搜索面板关不掉

    // 点击空白处收起搜索结果（仅在桌面端生效；移动端搜索面板由右上角 X 按钮专门关闭）
    // 记录按下时是否在搜索页内：聚焦输入框会立刻切换为搜索页布局，click 目标可能漂移到搜索页外
    let pointerDownInsideSearchArea = false;
    document.addEventListener("pointerdown", (e) => {
        pointerDownInsideSearchArea = Boolean(e.target && e.target.closest && e.target.closest(".search-area"));
    }, true);
    document.addEventListener("click", (e) => {
        if (!state.isSearchMode) return;

        const isMobile = isMobileView || document.body?.classList.contains("mobile-view") || document.documentElement?.classList.contains("mobile-view");
        if (isMobile) {
            return;
        }

        const startedInside = pointerDownInsideSearchArea;
        pointerDownInsideSearchArea = false;
        // 独立搜索页：页面内部或侧边栏快捷入口的点击不收起，只有返回按钮 / Esc / 点击容器外部空白才离开
        if (startedInside || e.target.closest(".search-area") || e.target.closest(".app-sidebar")) {
            return;
        }

        // 若点击发生在搜索核心控件内部，不关闭
        if (e.target.closest(".search-controls-wrapper") ||
            e.target.closest(".source-menu") ||
            e.target.closest(".import-dropdown-menu") ||
            e.target.closest(".quality-menu")) {
            return;
        }

        // 若点击发生在具体的搜索结果条目自身，不关闭（交给条目点击事件处理）
        if (e.target.closest(".search-result-item") || e.target.closest(".load-more-btn")) {
            return;
        }

        // 点击搜索区域外部（如顶栏 Header、底栏 Controls、背景舞台）或搜索结果列表空白处，立即收起搜索
        debugLog("点击空白处，收起搜索结果");
        handleCloseSearch();
    });

    // 监听移动端抽屉 Tab 切换，联动刷新收藏列表
    window.addEventListener("solara:mobile-tab-changed", (e) => {
        if (e.detail && e.detail.tab === "favorites") {
            renderFavorites(state, dom);
        }
    });

    // 搜索模式快捷键：Ctrl+A / Cmd+A 全选或反选；Escape 优先关闭菜单与清空选择
    document.addEventListener("keydown", (e) => {
        const activeEl = document.activeElement;
        const isInputActive = activeEl && (
            activeEl.tagName === "INPUT" ||
            activeEl.tagName === "TEXTAREA" ||
            activeEl.isContentEditable
        );

        if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
            if (!isInputActive && state.isSearchMode && Array.isArray(state.searchResults) && state.searchResults.length > 0) {
                e.preventDefault();
                toggleSelectAllSearchResults(state, dom);
                return;
            }
        }

        if (e.key === "Escape" && state.isSearchMode) {
            if (dom.importSelectedMenu && !dom.importSelectedMenu.hasAttribute("hidden")) {
                e.preventDefault();
                closeImportSelectedMenu(dom);
                return;
            }
            if (state.selectedSearchResults && state.selectedSearchResults.size > 0) {
                e.preventDefault();
                resetSelectedSearchResults(state, dom);
                return;
            }
            handleCloseSearch();
        }
    });
}

// 暴露兼容性接口至 window
window.toggleSearchMode = (enable) => toggleSearchMode(enable, state, dom);
window.hideSearchResults = () => hideSearchResults(state, dom);
window.playNext = () => playNext(state, dom, getAudioCallbacks());
window.playPrevious = () => playPrevious(state, dom, getAudioCallbacks());
window.autoPlayNext = () => autoPlayNext(state, dom, getAudioCallbacks());
window.restoreLastSearchResults = (options = { showView: true }) => restoreLastSearchResults(state, dom, getSearchCallbacks(), options);

// 从云端 D1 数据库应用快照至本地应用状态与 UI
export async function applyPersistentSnapshotFromRemote(data) {
    if (!data || typeof data !== "object") {
        return false;
    }

    let playlistUpdated = false;
    let favoritesUpdated = false;

    if (typeof data.playlistSongs === "string") {
        const playlist = parseJSON(data.playlistSongs, null);
        if (Array.isArray(playlist)) {
            // 如果云端是空的，但本地已有歌曲，保留本地已有歌曲并向云端备份，防止误清空本地
            if (playlist.length === 0 && Array.isArray(state.playlistSongs) && state.playlistSongs.length > 0) {
                safeSetLocalStorage("playlistSongs", JSON.stringify(state.playlistSongs));
            } else {
                state.playlistSongs = playlist;
                dedupePlaylistSongs(state);
                safeSetLocalStorage("playlistSongs", JSON.stringify(state.playlistSongs), { skipRemote: true });
                playlistUpdated = true;
            }
        }
    }

    if (typeof data.favoriteSongs === "string") {
        const favorites = parseJSON(data.favoriteSongs, null);
        if (Array.isArray(favorites)) {
            // 如果云端是空的，但本地已有收藏，保留本地已有收藏并向云端备份
            if (favorites.length === 0 && Array.isArray(state.favoriteSongs) && state.favoriteSongs.length > 0) {
                safeSetLocalStorage("favoriteSongs", JSON.stringify(state.favoriteSongs));
            } else {
                state.favoriteSongs = favorites;
                safeSetLocalStorage("favoriteSongs", data.favoriteSongs, { skipRemote: true });
                favoritesUpdated = true;
            }
        }
    }

    if (typeof data.currentTrackIndex === "string") {
        const index = Number.parseInt(data.currentTrackIndex, 10);
        if (Number.isInteger(index)) {
            state.currentTrackIndex = index;
            safeSetLocalStorage("currentTrackIndex", data.currentTrackIndex, { skipRemote: true });
        }
    }

    if (typeof data.currentFavoriteIndex === "string") {
        const favoriteIndex = Number.parseInt(data.currentFavoriteIndex, 10);
        if (Number.isInteger(favoriteIndex)) {
            state.currentFavoriteIndex = favoriteIndex;
            safeSetLocalStorage("currentFavoriteIndex", data.currentFavoriteIndex, { skipRemote: true });
        }
    }

    if (typeof data.playMode === "string" && ["list", "single", "random"].includes(data.playMode)) {
        state.playMode = data.playMode;
        safeSetLocalStorage("playMode", state.playMode, { skipRemote: true });
    }

    if (typeof data.playbackQuality === "string") {
        state.playbackQuality = normalizeQuality(data.playbackQuality);
        safeSetLocalStorage("playbackQuality", state.playbackQuality, { skipRemote: true });
    }

    if (typeof data.playerVolume === "string") {
        const volume = Number.parseFloat(data.playerVolume);
        if (Number.isFinite(volume)) {
            const clamped = Math.min(Math.max(volume, 0), 1);
            state.volume = clamped;
            safeSetLocalStorage("playerVolume", String(clamped), { skipRemote: true });
            try {
                if (dom.audioPlayer) dom.audioPlayer.volume = clamped;
                if (dom.volumeSlider) dom.volumeSlider.value = String(clamped);
                updateVolumeSliderBackground(dom, clamped);
                updateVolumeIcon(dom, clamped);
            } catch (err) {
                console.warn("更新音量设置失败:", err);
            }
        }
    }

    if (typeof data.currentPlaylist === "string") {
        state.currentPlaylist = data.currentPlaylist;
        safeSetLocalStorage("currentPlaylist", data.currentPlaylist, { skipRemote: true });
    }

    if (typeof data.currentList === "string") {
        state.currentList = data.currentList === "favorite" ? "favorite" : "playlist";
        safeSetLocalStorage("currentList", state.currentList, { skipRemote: true });
    }

    if (typeof data.currentSong === "string" && data.currentSong) {
        const currentSong = parseJSON(data.currentSong, null);
        if (currentSong && typeof currentSong === "object") {
            state.currentSong = currentSong;
            safeSetLocalStorage("currentSong", data.currentSong, { skipRemote: true });
        }
    }

    if (typeof data.currentPlaybackTime === "string") {
        const playbackTime = Number.parseFloat(data.currentPlaybackTime);
        if (Number.isFinite(playbackTime) && playbackTime >= 0) {
            state.currentPlaybackTime = playbackTime;
            safeSetLocalStorage("currentPlaybackTime", data.currentPlaybackTime, { skipRemote: true });
        }
    }

    if (typeof data.favoritePlayMode === "string" && ["list", "single", "random"].includes(data.favoritePlayMode)) {
        state.favoritePlayMode = data.favoritePlayMode;
        safeSetLocalStorage("favoritePlayMode", state.favoritePlayMode, { skipRemote: true });
    }

    if (typeof data.favoritePlaybackTime === "string") {
        const favTime = Number.parseFloat(data.favoritePlaybackTime);
        if (Number.isFinite(favTime) && favTime >= 0) {
            state.favoritePlaybackTime = favTime;
            safeSetLocalStorage("favoritePlaybackTime", data.favoritePlaybackTime, { skipRemote: true });
        }
    }

    if (typeof data.searchSource === "string") {
        state.searchSource = normalizeSource(data.searchSource);
        safeSetLocalStorage("searchSource", state.searchSource, { skipRemote: true });
        updateSourceLabel(state, dom);
        buildSourceMenu(state, dom);
    }

    if (typeof data[LAST_SEARCH_STATE_STORAGE_KEY] === "string" && data[LAST_SEARCH_STATE_STORAGE_KEY]) {
        safeSetLocalStorage(LAST_SEARCH_STATE_STORAGE_KEY, data[LAST_SEARCH_STATE_STORAGE_KEY], { skipRemote: true });
    }

    if (typeof data.radarSettings === "string") {
        const radarSettings = parseJSON(data.radarSettings, null);
        if (radarSettings) {
            state.radarSettings = radarSettings;
            safeSetLocalStorage("radarSettings", data.radarSettings, { skipRemote: true });
            applySettingsToUI(dom, state);
        }
    }

    // 听歌统计漫游：取累计量更大的一份，防止较旧云端快照覆盖本地新进度
    if (typeof data["rashfordListenStats.v1"] === "string" && data["rashfordListenStats.v1"]) {
        try {
            const cloud = parseJSON(data["rashfordListenStats.v1"], null);
            const local = parseJSON(safeGetLocalStorage("rashfordListenStats.v1"), null);
            const score = (s) => (s && typeof s === "object") ? (Number(s.totalSec) || 0) + (Number(s.totalPlays) || 0) * 10 : -1;
            if (score(cloud) > score(local)) {
                safeSetLocalStorage("rashfordListenStats.v1", data["rashfordListenStats.v1"], { skipRemote: true });
            } else if (local) {
                persistStorageItems({ "rashfordListenStats.v1": JSON.stringify(local) });
            }
        } catch (_) { /* ignore */ }
    }
    // 歌手照片缓存是纯增量数据：云端与本地直接并集合并
    if (typeof data["rashfordArtistPics.v1"] === "string" && data["rashfordArtistPics.v1"]) {
        try {
            const cloudPics = parseJSON(data["rashfordArtistPics.v1"], null);
            const localPics = parseJSON(safeGetLocalStorage("rashfordArtistPics.v1"), null);
            const merged = Object.assign({}, cloudPics && typeof cloudPics === "object" ? cloudPics : {}, localPics && typeof localPics === "object" ? localPics : {});
            if (Object.keys(merged).length) {
                const json = JSON.stringify(merged);
                safeSetLocalStorage("rashfordArtistPics.v1", json, { skipRemote: true });
                persistStorageItems({ "rashfordArtistPics.v1": json });
            }
        } catch (_) { /* ignore */ }
    }
    try { reloadSyncedStats(); } catch (_) { /* ignore */ }

    // 重新校准状态自洽
    validateStateConsistency(dom, {
        debugLog,
        showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state),
        updatePlayPauseButton: () => updatePlayPauseButton(dom)
    });

    // 刷新 UI 渲染
    if (playlistUpdated) {
        renderPlaylist(state, dom, getPlaylistCallbacks());
    }
    if (favoritesUpdated) {
        renderFavorites(state, dom);
    }
    updateFavoriteIcons(state, dom);
    updatePlayModeUI(state, dom);
    updateQualityLabel(state, dom);
    updatePlayPauseButton(dom);

    // 恢复当前歌曲与封面
    if (state.currentSong) {
        const savedTime = state.currentList === "favorite"
            ? (state.favoritePlaybackTime || 0)
            : (state.currentPlaybackTime || 0);

        if (dom.progressBar) {
            dom.progressBar.value = savedTime;
        }
        if (dom.currentTimeDisplay) {
            dom.currentTimeDisplay.textContent = formatTime(savedTime);
        }
        updateProgressBarBackground(dom, savedTime, Number(dom.progressBar?.max || 1));

        try {
            await playSong(state.currentSong, {
                autoplay: false,
                startTime: savedTime,
                preserveProgress: true
            }, state, dom, getAudioCallbacks(), debugLog);
        } catch (err) {
            console.warn("云端同步后恢复歌曲待播失败，降级展示封面:", err);
            updateCurrentSongInfo(state.currentSong, { loadArtwork: true });
            loadLyrics(state.currentSong, state, dom, debugLog);
        }
    } else {
        showAlbumCoverPlaceholder(dom, state);
    }

    return true;
}

// 手动全量同步触发器
export async function handleManualCloudSync() {
    const remoteKeys = Array.from(STORAGE_KEYS_TO_SYNC);
    const snapshot = await persistentStorage.getItems(remoteKeys);
    if (!snapshot || !snapshot.d1Available) {
        throw new Error("云端 D1 数据库不可用");
    }
    setRemoteSyncEnabled(true);
    const cloudData = snapshot.data;
    const hasCloudData = cloudData && typeof cloudData === "object" && Boolean(
        cloudData.playlistSongs || cloudData.currentSong || cloudData.favoriteSongs
    );

    if (hasCloudData) {
        await applyPersistentSnapshotFromRemote(cloudData);
        debugLog("手动同步：成功从 D1 恢复云端漫游数据");
    } else {
        syncLocalDataToCloud();
        debugLog("手动同步：云端为空，已将本地数据同步推送至云端");
    }
}

window.syncFromCloud = handleManualCloudSync;

// 账号标识：显示当前用户 / 修改密码 / 切换账号 / 退出（桌面端 + 移动端共用一套弹层）
function initUserChip() {
    const btn = document.getElementById("userChipBtn");
    const nameEl = document.getElementById("userChipName");
    const mobileBtn = document.getElementById("mobileAccountBtn");
    if (!btn && !mobileBtn) return;

    let loggedIn = false;
    let isGuest = false;
    let currentUsername = "";

    const doLeaveAccount = async (switchAccount = false) => {
        try {
            await fetch("/api/logout", { method: "POST", credentials: "include" });
        } catch { /* ignore */ }
        try { localStorage.clear(); } catch { /* ignore */ }
        window.location.href = switchAccount ? "/login?switch=1" : "/login";
    };

    /* ── 账号菜单弹层（桌面端/移动端共用） ── */
    let accountPop = null;
    const closeAccountPop = () => { if (accountPop) accountPop.hidden = true; };
    const paintAccountPop = () => {
        if (!accountPop) return;
        const nameNode = accountPop.querySelector("#accountPopName");
        const subNode = accountPop.querySelector("#accountPopSub");
        const avatar = accountPop.querySelector("#accountPopAvatar");
        const logoutBtn = accountPop.querySelector("#accountPopLogoutBtn");
        const changePwdBtn = accountPop.querySelector("#accountPopChangePwdBtn");
        const switchBtn = accountPop.querySelector("#accountPopSwitchBtn");
        if (nameNode) nameNode.textContent = loggedIn ? (currentUsername || "已登录") : (isGuest ? "游客模式" : "未登录");
        if (subNode) subNode.textContent = loggedIn ? "当前登录账号" : (isGuest ? "登录后可保存歌单与收藏" : "未登录");
        if (avatar) avatar.textContent = loggedIn ? String(currentUsername || "U").trim().charAt(0).toUpperCase() : (isGuest ? "游" : "?");
        if (logoutBtn) logoutBtn.textContent = loggedIn ? "退出登录" : (isGuest ? "登录 / 注册" : "去登录");
        if (changePwdBtn) changePwdBtn.style.display = loggedIn ? "" : "none";
        if (switchBtn) switchBtn.style.display = loggedIn ? "" : "none";
    };
    const ensureAccountPop = () => {
        if (accountPop) return accountPop;
        accountPop = document.createElement("div");
        accountPop.className = "mobile-account-pop account-pop";
        accountPop.id = "accountPop";
        accountPop.hidden = true;
        accountPop.innerHTML = `
            <div class="mobile-account-pop-header">
                <div class="mobile-account-pop-avatar" id="accountPopAvatar">U</div>
                <div class="mobile-account-pop-meta">
                    <div class="mobile-account-pop-name" id="accountPopName">加载中…</div>
                    <div class="mobile-account-pop-sub" id="accountPopSub">当前登录账号</div>
                </div>
            </div>
            <div class="account-pop-actions">
                <button type="button" class="account-pop-item" id="accountPopChangePwdBtn"><i class="fas fa-key"></i><span>修改密码</span></button>
                <button type="button" class="account-pop-item" id="accountPopSwitchBtn"><i class="fas fa-right-left"></i><span>切换账号</span></button>
                <button type="button" class="mobile-account-pop-logout" id="accountPopLogoutBtn">退出登录</button>
            </div>
        `;
        accountPop.addEventListener("click", (e) => e.stopPropagation());
        accountPop.querySelector("#accountPopChangePwdBtn").addEventListener("click", () => {
            closeAccountPop();
            if (!loggedIn) { window.location.href = "/login"; return; }
            openChangePasswordDialog();
        });
        accountPop.querySelector("#accountPopSwitchBtn").addEventListener("click", () => {
            closeAccountPop();
            if (!loggedIn) { window.location.href = "/login"; return; }
            doLeaveAccount(true);
        });
        accountPop.querySelector("#accountPopLogoutBtn").addEventListener("click", () => {
            closeAccountPop();
            if (!loggedIn) { window.location.href = "/login"; return; }
            doLeaveAccount(false);
        });
        document.body.appendChild(accountPop);
        document.addEventListener("click", (e) => {
            if (!accountPop || accountPop.hidden) return;
            if (accountPop.contains(e.target)) return;
            if (btn && btn.contains(e.target)) return;
            if (mobileBtn && mobileBtn.contains(e.target)) return;
            closeAccountPop();
        });
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAccountPop(); });
        return accountPop;
    };
    const openAccountPop = (anchor, kind) => {
        ensureAccountPop();
        paintAccountPop();
        if (kind === "desktop" && anchor && anchor.getBoundingClientRect) {
            const rect = anchor.getBoundingClientRect();
            accountPop.style.top = `${Math.round(rect.bottom + 8)}px`;
            accountPop.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
        } else {
            accountPop.style.top = "";
            accountPop.style.right = "";
        }
        accountPop.hidden = false;
    };

    /* ── 修改密码弹窗 ── */
    let pwdModal = null;
    const ensurePwdModal = () => {
        if (pwdModal) return pwdModal;
        pwdModal = document.createElement("div");
        pwdModal.className = "modal-overlay account-pwd-overlay";
        pwdModal.id = "accountPwdModal";
        pwdModal.setAttribute("aria-hidden", "true");
        pwdModal.innerHTML = `
          <div class="modal-content account-pwd-content" role="dialog" aria-modal="true" aria-label="修改密码">
            <div class="account-pwd-title">修改密码</div>
            <div class="account-pwd-sub">当前账号：<span id="accountPwdUser"></span></div>
            <div class="account-pwd-form">
              <label class="account-pwd-field">当前密码
                <input type="password" id="accountPwdCurrent" placeholder="请输入当前密码" autocomplete="current-password">
              </label>
              <label class="account-pwd-field">新密码
                <input type="password" id="accountPwdNew" placeholder="6-64 位新密码" autocomplete="new-password">
              </label>
              <label class="account-pwd-field">确认新密码
                <input type="password" id="accountPwdConfirm" placeholder="再输入一次新密码" autocomplete="new-password">
              </label>
              <div class="account-pwd-error" id="accountPwdError" hidden></div>
            </div>
            <div class="account-pwd-actions">
              <button type="button" class="account-pwd-btn ghost" id="accountPwdCancel">取消</button>
              <button type="button" class="account-pwd-btn primary" id="accountPwdSubmit">确认修改</button>
            </div>
          </div>`;
        document.body.appendChild(pwdModal);
        const close = () => {
            pwdModal.classList.remove("show");
            pwdModal.setAttribute("aria-hidden", "true");
        };
        pwdModal._close = close;
        pwdModal.addEventListener("click", (e) => { if (e.target === pwdModal) close(); });
        pwdModal.querySelector("#accountPwdCancel").addEventListener("click", close);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && pwdModal.classList.contains("show")) close();
        });
        const submitBtn = pwdModal.querySelector("#accountPwdSubmit");
        const showErr = (msg) => {
            const el = pwdModal.querySelector("#accountPwdError");
            el.textContent = msg;
            el.hidden = !msg;
        };
        const submit = async () => {
            if (submitBtn.disabled) return;
            const cur = pwdModal.querySelector("#accountPwdCurrent").value;
            const nw = pwdModal.querySelector("#accountPwdNew").value;
            const cf = pwdModal.querySelector("#accountPwdConfirm").value;
            if (!cur) return showErr("请输入当前密码");
            if (!nw || nw.length < 6 || nw.length > 64) return showErr("新密码需为 6-64 位");
            if (nw === cur) return showErr("新密码不能与当前密码相同");
            if (nw !== cf) return showErr("两次输入的新密码不一致");
            showErr("");
            submitBtn.disabled = true;
            submitBtn.textContent = "提交中…";
            try {
                const r = await fetch("/api/change-password", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ currentPassword: cur, newPassword: nw }),
                });
                const data = await r.json().catch(() => ({}));
                if (!r.ok || !data.success) {
                    showErr(data.message || "修改失败，请稍后重试");
                    return;
                }
                close();
                showNotification("密码修改成功，下次登录请使用新密码", "success", dom);
            } catch (e) {
                showErr("网络异常，请稍后重试");
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = "确认修改";
            }
        };
        submitBtn.addEventListener("click", submit);
        pwdModal.querySelectorAll("input").forEach((el) => {
            el.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
        });
        return pwdModal;
    };
    const openChangePasswordDialog = () => {
        ensurePwdModal();
        pwdModal.querySelector("#accountPwdUser").textContent = currentUsername || "";
        ["#accountPwdCurrent", "#accountPwdNew", "#accountPwdConfirm"].forEach((sel) => {
            const el = pwdModal.querySelector(sel);
            if (el) el.value = "";
        });
        const err = pwdModal.querySelector("#accountPwdError");
        err.hidden = true;
        err.textContent = "";
        pwdModal.classList.add("show");
        pwdModal.setAttribute("aria-hidden", "false");
        setTimeout(() => {
            const el = pwdModal.querySelector("#accountPwdCurrent");
            if (el) el.focus();
        }, 120);
    };

    fetch("/api/me", { credentials: "include" })
        .then((r) => r.json())
        .then((info) => {
            if (info && info.logged) {
                loggedIn = true;
                currentUsername = info.username || "";
                if (nameEl) nameEl.textContent = currentUsername;
                if (btn) btn.title = `${currentUsername} · 点击打开账号菜单`;
            } else if (info && info.guest) {
                isGuest = true;
                if (nameEl) nameEl.textContent = "游客";
                if (btn) btn.title = "游客模式 · 登录后可保存歌单与收藏";
            } else {
                if (nameEl) nameEl.textContent = "登录";
                if (btn) btn.title = "登录 / 注册，拥有独立歌单与记录";
            }
            paintAccountPop();
        })
        .catch(() => {});

    if (btn) {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (accountPop && !accountPop.hidden) {
                closeAccountPop();
                return;
            }
            openAccountPop(btn, "desktop");
        });
    }
    if (mobileBtn) {
        mobileBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (accountPop && !accountPop.hidden) {
                closeAccountPop();
                return;
            }
            openAccountPop(mobileBtn, "mobile");
        });
    }
}

// 应用启动引导
export async function bootstrap() {    validateStateConsistency(dom, { debugLog, showAlbumCoverPlaceholder: () => showAlbumCoverPlaceholder(dom, state), updatePlayPauseButton: () => updatePlayPauseButton(dom) });

    // 载入自动清理：队列里重复的歌只保留第一次出现的那条
    dedupePlaylistSongs(state);
    // 播放队列拖拽排序（桌面按住拖动 / 触屏长按 0.3s 拖动）
    initPlaylistDragSort(state, dom, { ...getPlaylistCallbacks(), updateSidebarShell });
    // 收藏批量模式长按拖选
    bindFavoritesDragSelect(state, dom);

    setupEventHandlers();
    initTheme(dom, state);
    initBeatBreathe(dom);
    initCursorAurora(dom);
    initSettings(dom, state, { debugLog, manualSync: handleManualCloudSync });
    initFullscreenLyrics(state, dom);
    initKeyboardShortcuts(state, dom);
    initPlaybackSpeed(state, dom);
    initRadio(state, dom, () => renderPlaylist(state, dom, getPlaylistCallbacks()));
    initFunTools({ state, dom });
    initPlaybackRecovery(state, dom, getAudioCallbacks);
    initPrefetch({ state, dom, prefetchCover, prefetchLyrics });
    initUserChip();
    initSpotlightEffect();
    initMediaSession(state, dom, {
        playNext: () => playNext(state, dom, getAudioCallbacks()),
        playPrevious: () => playPrevious(state, dom, getAudioCallbacks()),
        autoPlayNext: () => autoPlayNext(state, dom, getAudioCallbacks()),
        updatePlayPauseButton: () => updatePlayPauseButton(dom)
    });

    // 黑名单歌手清理（用户规则）：把已混入播放列表/收藏的冒名账号歌曲移除
    try {
        const plBefore = state.playlistSongs.length;
        const favBefore = state.favoriteSongs.length;
        state.playlistSongs = (state.playlistSongs || []).filter((s) => !isBlockedArtist(s));
        state.favoriteSongs = (state.favoriteSongs || []).filter((s) => !isBlockedArtist(s));
        if (state.playlistSongs.length !== plBefore) safeSetLocalStorage("playlistSongs", JSON.stringify(state.playlistSongs));
        if (state.favoriteSongs.length !== favBefore) safeSetLocalStorage("favoriteSongs", JSON.stringify(state.favoriteSongs));
    } catch (_) { /* ignore */ }

    // 渲染初始界面
    renderPlaylist(state, dom, getPlaylistCallbacks());
    initFavoriteEnhancements(state, dom, getFavoriteCallbacks());
    renderFavorites(state, dom, getFavoriteCallbacks());

    // 一次性清理（用户规则）：队列/收藏里残留的周杰伦非正版条目（酷我/网易云旧源、片段切片）
    // 替换为 QQ 音乐正版；完成前不置标记，中断后下次进入会自动续跑
    try {
        if (localStorage.getItem("rfJayQqCleanup.v1") !== "done") {
            migrateJaySongsToQQ(state).then(({ replaced, removed }) => {
                if (!replaced && !removed) { localStorage.setItem("rfJayQqCleanup.v1", "done"); return; }
                dedupePlaylistSongs(state);
                savePlayerState();
                saveFavoriteState();
                renderPlaylist(state, dom, getPlaylistCallbacks());
                renderFavorites(state, dom, getFavoriteCallbacks());
                updateSidebarShell();
                localStorage.setItem("rfJayQqCleanup.v1", "done");
                console.info(`[Rashford] 周杰伦正版清理完成：替换 ${replaced} 首，剔除 ${removed} 首`);
            }).catch(() => { /* 网络失败下次再跑 */ });
        }
    } catch (_) { /* ignore */ }
    updateFavoriteIcons(state, dom);
    updatePlayModeUI(state, dom);
    updateQualityLabel(state, dom);
    updateSourceLabel(state, dom);
    buildSourceMenu(state, dom);
    buildQualityMenu(state, dom);
    applyDynamicGradient(state, dom, { immediate: true });
    initDesktopLyricsInteractions(state, dom);
    updateAllTabsIndicators();
    window.addEventListener("resize", () => updateAllTabsIndicators(), { passive: true });

    // 初始化音量条状态与填充进度，防止初次加载时滑轨高亮溢出
    try {
        if (dom.volumeSlider) {
            const vol = Number.isFinite(state.volume) ? state.volume : 0.8;
            dom.volumeSlider.value = String(vol);
            if (dom.audioPlayer) {
                dom.audioPlayer.volume = vol;
            }
            updateVolumeSliderBackground(dom, vol);
            updateVolumeIcon(dom, vol);
        }
    } catch (err) {
        console.warn("初始化音量条组件失败:", err);
    }

    if (state.currentSong) {
        const savedTime = state.currentList === "favorite"
            ? (state.favoritePlaybackTime || 0)
            : (state.currentPlaybackTime || 0);

        dom.progressBar.value = savedTime;
        dom.currentTimeDisplay.textContent = formatTime(savedTime);
        updateProgressBarBackground(dom, savedTime, Number(dom.progressBar.max || 1));

        // 纯本地待播就绪（0 网络请求）：仅恢复曲目展示与封面，不提前请求音频直链与歌词
        updateCurrentSongInfo(state.currentSong, { loadArtwork: true });
        updatePlayPauseButton(dom);
        if (state.currentList === "favorite") {
            updateFavoriteHighlight(state, dom);
        } else {
            updatePlaylistHighlight(state, dom);
        }
        debugLog(`[冷启动] 已恢复【${state.currentSong.name}】就绪待播（0 网络请求，点击播放才拉取）`);
    } else {
        showAlbumCoverPlaceholder(dom, state);
    }

    // 恢复上次搜索记录与关键词（静默恢复，不强制切到 search-mode 隐藏封面主舞台）
    try {
        restoreLastSearchResults(state, dom, getSearchCallbacks(), { showView: false });
    } catch (e) {
        console.warn("恢复上次搜索结果失败:", e);
    }

    // 核心：异步加载云端 D1 数据漫游快照（后台执行：内部 playSong 可能被自动播放策略挂住，绝不阻塞首页发现流）
    (async () => {
    try {
        const remoteKeys = Array.from(STORAGE_KEYS_TO_SYNC);
        const snapshot = await persistentStorage.getItems(remoteKeys);
        if (snapshot && snapshot.d1Available) {
            setRemoteSyncEnabled(true);
            const cloudData = snapshot.data;
            const hasCloudData = cloudData && typeof cloudData === "object" && Boolean(
                cloudData.playlistSongs || cloudData.currentSong || cloudData.favoriteSongs
            );

            if (hasCloudData) {
                debugLog("检测到 D1 云端数据库快照，正在漫游恢复播放状态与歌曲列表...");
                await applyPersistentSnapshotFromRemote(cloudData);
                debugLog("D1 云端数据漫游恢复完成");
            } else if (state.playlistSongs.length > 0 || state.currentSong || state.favoriteSongs.length > 0) {
                debugLog("D1 云端为空，正在将当前设备数据同步备份至云端...");
                syncLocalDataToCloud();
            }
        }
    } catch (e) {
        console.warn("远程数据漫游检测失败:", e);
    } finally {
        if (!isRemoteSyncEnabled()) {
            persistentStorage.checkAvailability().then((avail) => {
                if (avail) setRemoteSyncEnabled(true);
            });
        }
    }
    })();

    // 网易云式发现流首页（仅桌面端）：每日推荐 / 推荐歌单 / 榜单精选 / 最近常听
    if (document.documentElement.classList.contains("desktop-view") && dom.container) {
        try {
            dom.container.classList.add("home-mode");
            initHomeFeed({
                state,
                dom,
                callbacks: {
                    playFeedSongs: async (songs, startIdx, label) => {
                        const valid = (songs || []).filter((s) => s && s.name && (s.id || s.url_id));
                        if (!valid.length) { showNotification("暂无可播放的歌曲", "error", dom); return; }
                        const base = Array.isArray(state.playlistSongs) ? state.playlistSongs.length : 0;
                        const offset = Math.max(0, Math.min(valid.length - 1, Number(startIdx) || 0));
                        const added = pushUniqueSongs(state, valid);
                        try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                        try { updateSidebarShell(); } catch (_) { /* ignore */ }
                        const target = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(valid[offset]));
                        await playPlaylistSong(target >= 0 ? target : base + offset);
                        showNotification(`🎵 ${label}已加入播放列表（新增 ${added} 首${added < valid.length ? `，跳过 ${valid.length - added} 首重复` : ""}）`, "success", dom);
                    },
                    feedNotice: (msg, type) => showNotification(msg, type, dom),
                    playScene: async (sceneId) => {
                        const scene = (SCENES || []).find((s) => s.id === sceneId);
                        if (!scene) return;
                        try {
                            const songs = await API.search(scene.keyword, "netease", 10, 1);
                            const valid = (songs || []).filter((s) => s && s.name);
                            if (!valid.length) { showNotification("没找到合适的歌曲，换个场景试试", "error", dom); return; }
                            const startIdx = Array.isArray(state.playlistSongs) ? state.playlistSongs.length : 0;
                            const added = pushUniqueSongs(state, valid);
                            try { renderPlaylist(state, dom, getPlaylistCallbacks()); } catch (_) { /* ignore */ }
                            try { updateSidebarShell(); } catch (_) { /* ignore */ }
                            const target = state.playlistSongs.findIndex((s) => getSongKey(s) === getSongKey(valid[0]));
                            await playPlaylistSong(target >= 0 ? target : startIdx);
                            showNotification(`🎧 场景电台「${scene.name}」：已追加 ${added} 首并开始播放`, "success", dom);
                        } catch (err) {
                            showNotification("场景电台播放失败，请稍后再试", "error", dom);
                        }
                    },
                    openRadar: () => exploreOnlineMusic(),
                },
            });
        } catch (e) {
            console.warn("发现流初始化失败:", e);
        }
    }
}

// 当 DOM 就绪时启动应用
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
} else {
    bootstrap();
}
