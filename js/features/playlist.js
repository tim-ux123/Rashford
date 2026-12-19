/**
 * Solara 播放列表核心数据与交互逻辑 (Playlist CRUD, JSON 导入导出, 标签切换)
 */

import { PLAYLIST_EXPORT_VERSION, DOWNLOAD_ICON_SVG } from "../constants.js";
import { safeSetLocalStorage, preferHttpsUrl } from "../core/storage.js";
import { resetPlayerToIdle } from "../core/audio.js";
import { showNotification } from "./settings.js";
import { songCoverHtml, requestSongCovers } from "./song-cover.js";
import { enterPlaylistBatchFavoriteDrag } from "./favorites.js?v=20261220g";

export function resolveSongId(rawSong) {
    if (!rawSong || typeof rawSong !== "object") {
        return undefined;
    }
    const candidateKeys = [
        "id",
        "songId",
        "song_id",
        "url_id",
        "mid",
        "musicId",
        "music_id",
        "trackId",
        "track_id",
        "copyrightId",
        "copyright_id",
        "rid",
        "bvid"
    ];
    for (const key of candidateKeys) {
        const val = rawSong[key];
        if (typeof val === "string" && val.trim() !== "") {
            return val.trim();
        }
        if (typeof val === "number" && Number.isFinite(val)) {
            return String(val);
        }
    }
    return undefined;
}

export function normalizeArtistValue(value) {
    if (Array.isArray(value)) {
        const names = value.map((item) => {
            if (typeof item === "string") {
                return item.trim();
            }
            if (item && typeof item === "object" && typeof item.name === "string") {
                return item.name.trim();
            }
            return "";
        }).filter(Boolean);
        return names.length > 0 ? names.join(", ") : undefined;
    }
    if (value && typeof value === "object" && typeof value.name === "string") {
        const name = value.name.trim();
        return name || undefined;
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed || undefined;
    }
    return undefined;
}

export function getSongKey(song) {
    if (!song || typeof song !== "object") {
        return null;
    }
    const source = typeof song.source === "string" && song.source.trim() !== ""
        ? song.source.trim().toLowerCase()
        : (typeof song.platform === "string" && song.platform.trim() !== ""
            ? song.platform.trim().toLowerCase()
            : "netease");
    const id = resolveSongId(song);
    if (id) {
        return `${source}:${id}`;
    }
    const name = typeof song.name === "string" ? song.name.trim().toLowerCase() : "";
    if (!name) {
        return null;
    }
    const artistValue = song.artist ?? song.artists ?? song.singers ?? song.singer;
    let artistText = "";
    if (Array.isArray(artistValue)) {
        artistText = artistValue.map((item) => {
            if (typeof item === "string") {
                return item.trim().toLowerCase();
            }
            if (item && typeof item === "object" && typeof item.name === "string") {
                return item.name.trim().toLowerCase();
            }
            return "";
        }).filter(Boolean).join(",");
    } else if (artistValue && typeof artistValue === "object" && typeof artistValue.name === "string") {
        artistText = artistValue.name.trim().toLowerCase();
    } else if (typeof artistValue === "string") {
        artistText = artistValue.trim().toLowerCase();
    }
    return `${source}:${name}::${artistText}`;
}

export function sanitizeImportedSong(rawSong) {
    if (!rawSong || typeof rawSong !== "object") {
        return null;
    }
    const name = typeof rawSong.name === "string" ? rawSong.name.trim() : "";
    if (!name) {
        return null;
    }

    const normalized = { ...rawSong, name };
    const sourceCandidate = rawSong.source || rawSong.platform || rawSong.provider || rawSong.vendor;
    normalized.source = typeof sourceCandidate === "string" && sourceCandidate.trim() !== ""
        ? sourceCandidate.trim()
        : "netease";

    const resolvedId = resolveSongId(rawSong);
    if (resolvedId) {
        normalized.id = resolvedId;
    }

    const artistValue = rawSong.artist ?? rawSong.artists ?? rawSong.singers ?? rawSong.singer;
    const normalizedArtist = normalizeArtistValue(artistValue);
    if (normalizedArtist !== undefined) {
        normalized.artist = normalizedArtist;
    }

    if (normalized.album && typeof normalized.album === "object" && typeof normalized.album.name === "string") {
        normalized.album = normalized.album.name.trim();
    }

    return normalized;
}

export function extractPlaylistItems(payload) {
    if (Array.isArray(payload)) {
        return payload;
    }
    if (payload && typeof payload === "object") {
        const possibleKeys = ["items", "songs", "playlist", "tracks", "data"];
        for (const key of possibleKeys) {
            if (Array.isArray(payload[key])) {
                return payload[key];
            }
        }
    }
    return [];
}

export function updatePlaylistActionStates(state, dom) {
    const hasSongs = Array.isArray(state.playlistSongs) && state.playlistSongs.length > 0;
    if (dom.exportPlaylistBtn) {
        dom.exportPlaylistBtn.disabled = !hasSongs;
        dom.exportPlaylistBtn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
    }
    if (dom.mobileExportPlaylistBtn) {
        dom.mobileExportPlaylistBtn.disabled = !hasSongs;
        dom.mobileExportPlaylistBtn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
    }
    if (dom.clearPlaylistBtn) {
        dom.clearPlaylistBtn.disabled = !hasSongs;
        dom.clearPlaylistBtn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
    }
    if (dom.mobileClearPlaylistBtn) {
        dom.mobileClearPlaylistBtn.disabled = !hasSongs;
        dom.mobileClearPlaylistBtn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
    }
    ["sortPlaylistBtn", "dedupePlaylistBtn"].forEach((id) => {
        const btn = document.getElementById(id);
        if (btn) {
            btn.disabled = !hasSongs;
            btn.setAttribute("aria-disabled", hasSongs ? "false" : "true");
        }
    });
}

export function updatePlaylistHighlight(state, dom) {
    if (!dom.playlistItems) return;
    const items = dom.playlistItems.querySelectorAll(".playlist-item");
    if (!items.length) return;

    let targetIndex = -1;
    const isPlayingPlaylist = state.currentPlaylist === "playlist" && state.currentSong != null;

    if (isPlayingPlaylist && Array.isArray(state.playlistSongs) && state.playlistSongs.length > 0) {
        const currentKey = getSongKey(state.currentSong);
        const currentId = state.currentSong?.id ? String(state.currentSong.id) : null;
        const currentName = state.currentSong?.name || null;

        // 第一优先级：Key / ID 精确匹配（同名不同版本的歌不会互相串位）
        let matchedIndex = -1;
        if (currentKey) {
            matchedIndex = state.playlistSongs.findIndex((song) => getSongKey(song) === currentKey);
        }
        if (matchedIndex < 0 && currentId) {
            matchedIndex = state.playlistSongs.findIndex((song) => song?.id && String(song.id) === currentId);
        }
        // 兜底：仅当列表里只有唯一一首同名歌曲时才按歌名匹配
        if (matchedIndex < 0 && currentName) {
            const nameHits = [];
            state.playlistSongs.forEach((song, i) => {
                if (song?.name === currentName) nameHits.push(i);
            });
            if (nameHits.length === 1) matchedIndex = nameHits[0];
        }

        if (matchedIndex >= 0) {
            targetIndex = matchedIndex;
            // 自动纠偏当前索引，确保状态与视图完全一致
            state.currentTrackIndex = matchedIndex;
        } else if (state.currentTrackIndex >= 0 && state.currentTrackIndex < state.playlistSongs.length) {
            targetIndex = state.currentTrackIndex;
        }
    }

    items.forEach((item) => {
        // 队列视图会重排 DOM，必须按 data-index 匹配而不是 DOM 顺序
        const itemIndex = Number(item.dataset.index);
        const isCurrent = (itemIndex === targetIndex);
        item.classList.toggle("current", isCurrent);
        item.setAttribute("aria-current", isCurrent ? "true" : "false");
        item.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    });
}

function playlistItemHtml(song, index, pos) {
    const artistValue = Array.isArray(song.artist)
        ? song.artist.join(", ")
        : (song.artist || "未知艺术家");
    const slot = Number.isInteger(pos) ? pos : index;
    const songKey = getSongKey(song) || `playlist-${index}`;
    let durationText = "";
    const rawDur = Number(song.duration);
    if (Number.isFinite(rawDur) && rawDur > 0) {
        const sec = rawDur > 10000 ? Math.round(rawDur / 1000) : Math.round(rawDur);
        durationText = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
    }
    return `
        <div class="playlist-item${slot % 2 === 1 ? " pl-alt" : ""}" data-index="${index}" role="button" tabindex="0" aria-label="播放 ${song.name}" data-favorite-key="${songKey}">
            <span class="pl-cover-wrap" aria-hidden="true">
                ${songCoverHtml(song)}
                <span class="pl-play-overlay"><i class="fas fa-play"></i></span>
            </span>
            <div class="playlist-item-info">
                <span class="playlist-item-title">${song.name}</span>
                <span class="playlist-item-artist">${artistValue}</span>
                ${song.radio ? '<span class="playlist-item-radio" title="电台推荐">📻</span>' : ""}
            </div>
            ${durationText ? `<span class="playlist-item-duration">${durationText}</span>` : ""}
            <div class="playlist-item-actions" role="toolbar" aria-label="歌曲操作">
                <button class="playlist-item-favorite favorite-toggle" type="button" data-playlist-action="favorite" data-index="${index}" data-favorite-key="${songKey}" title="收藏" aria-label="收藏">
                    <i class="fa-regular fa-heart"></i>
                </button>
                <button class="playlist-item-download" type="button" data-playlist-action="download" data-index="${index}" title="下载" aria-label="下载">
                    ${DOWNLOAD_ICON_SVG}
                </button>
                <button class="playlist-item-remove" type="button" data-playlist-action="remove" data-index="${index}" title="从播放列表移除" aria-label="从播放列表移除">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        </div>`;
}

export function renderPlaylist(state, dom, callbacks = {}) {
    if (!dom.playlistItems) return;

    if (!Array.isArray(state.playlistSongs) || state.playlistSongs.length === 0) {
        if (dom.playlist) { dom.playlist.classList.add("empty"); dom.playlist.setAttribute("data-count", "0"); }
        dom.playlistItems.innerHTML = "";
        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
        if (typeof callbacks.updateFavoriteIcons === "function") callbacks.updateFavoriteIcons();
        updatePlaylistHighlight(state, dom);
        if (typeof callbacks.updateMobileClearPlaylistVisibility === "function") callbacks.updateMobileClearPlaylistVisibility();
        updatePlaylistActionStates(state, dom);
        return;
    }

    if (dom.playlist) dom.playlist.classList.remove("empty");
    const total = state.playlistSongs.length;
    if (dom.playlist) dom.playlist.setAttribute("data-count", String(total));
    const mode = state.playMode || "list";
    // 按当前正在播放的歌曲在播放列表中的真实位置识别（不依赖 currentList 字段）
    let cur = -1;
    if (total > 0 && state.currentSong) {
        const curKey = getSongKey(state.currentSong);
        if (curKey) cur = state.playlistSongs.findIndex((s) => getSongKey(s) === curKey);
        if (cur < 0 && state.currentSong.id != null) cur = state.playlistSongs.findIndex((s) => String(s.id) === String(state.currentSong.id));
        if (cur < 0 && state.currentSong.name) cur = state.playlistSongs.findIndex((s) => s.name === state.currentSong.name);
    }
    if (cur < 0 && Number.isInteger(state.currentTrackIndex) && state.currentTrackIndex >= 0 && state.currentTrackIndex < total) cur = state.currentTrackIndex;
    const hasCurrent = cur >= 0;
    let playlistHtml = "";
    if (hasCurrent) {
        // 播放队列视图：正在播放置顶，下面按当前播放模式的真实顺序排列接下来要听的歌
        const rest = [];
        for (let k = 1; k < total; k++) rest.push((cur + k) % total);
        let order = [cur, ...rest];
        if (mode === "random" && rest.length > 1) {
            if (!Array.isArray(state.queueShuffleOrder) || state.queueShuffleOrder.length !== total || state.queueShuffleOrder[0] !== cur) {
                const shuffled = rest.slice();
                for (let i = shuffled.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                }
                state.queueShuffleOrder = [cur, ...shuffled];
            }
            order = state.queueShuffleOrder.slice();
        } else {
            state.queueShuffleOrder = null;
        }
        const modeLabel = mode === "random" ? "接下来播放 · 随机顺序" : (mode === "single" ? "单曲循环：接下来将重复当前歌曲" : "接下来播放");
        order.forEach((idx, pos) => {
            if (pos === 0) playlistHtml += `<div class="queue-divider queue-divider--now"><i class="fas fa-volume-up"></i> 正在播放</div>`;
            else if (pos === 1) playlistHtml += `<div class="queue-divider">${modeLabel}</div>`;
            playlistHtml += playlistItemHtml(state.playlistSongs[idx], idx, pos);
        });
    } else {
        playlistHtml = state.playlistSongs.map((song, index) => playlistItemHtml(song, index, index)).join("");
    }

    dom.playlistItems.innerHTML = playlistHtml;
    requestSongCovers(state.playlistSongs);
    if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
    if (typeof callbacks.updateFavoriteIcons === "function") callbacks.updateFavoriteIcons();
    updatePlaylistHighlight(state, dom);
    if (typeof callbacks.updateMobileClearPlaylistVisibility === "function") callbacks.updateMobileClearPlaylistVisibility();
    updatePlaylistActionStates(state, dom);
}

/** 增量追加一首歌到播放列表末尾：避免整表 innerHTML 重建导致的列表闪烁与图片重载卡顿 */
export function appendPlaylistSong(state, dom, callbacks, song, index) {
    if (!dom.playlistItems) return;
    const list = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
    const expectedPrevCount = list.length - 1;
    // 只有当前 DOM 正好等于"追加前列表"时才走增量，否则退回完整渲染保证一致
    if (index !== expectedPrevCount || dom.playlistItems.children.length !== expectedPrevCount) {
        renderPlaylist(state, dom, callbacks);
        return;
    }
    if (dom.playlist) dom.playlist.classList.remove("empty");
    dom.playlistItems.insertAdjacentHTML("beforeend", playlistItemHtml(song, index, index));
    requestSongCovers([song]);
    if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
    if (typeof callbacks.updateFavoriteIcons === "function") callbacks.updateFavoriteIcons();
    updatePlaylistHighlight(state, dom);
    if (typeof callbacks.updateMobileClearPlaylistVisibility === "function") callbacks.updateMobileClearPlaylistVisibility();
    updatePlaylistActionStates(state, dom);
}

/** 批量追加到播放队列：自动跳过列表中已有的重复歌曲，返回实际新增数量 */
export function pushUniqueSongs(state, songs) {
    if (!Array.isArray(state.playlistSongs)) state.playlistSongs = [];
    const existing = new Set(state.playlistSongs.map(getSongKey).filter(Boolean));
    let added = 0;
    (songs || []).forEach((song) => {
        const key = getSongKey(song);
        if (key && existing.has(key)) return;
        state.playlistSongs.push(song);
        if (key) existing.add(key);
        added++;
    });
    return added;
}

/** 整表去重（同一首歌保留第一次出现），用于载入/云端快照时的自动清理，返回移除数量 */
export function dedupePlaylistSongs(state) {
    if (!Array.isArray(state.playlistSongs) || state.playlistSongs.length < 2) return 0;
    const seen = new Set();
    const kept = [];
    state.playlistSongs.forEach((song) => {
        const key = getSongKey(song);
        if (key && seen.has(key)) return;
        if (key) seen.add(key);
        kept.push(song);
    });
    const removed = state.playlistSongs.length - kept.length;
    if (removed > 0) {
        state.playlistSongs = kept;
        state.queueShuffleOrder = null;
    }
    return removed;
}

/** 播放队列拖拽排序：桌面按住上下拖动；触屏长按 0.3s 抬起行后跟手排序 */
export function initPlaylistDragSort(state, dom, callbacks = {}) {
    const list = dom.playlistItems;
    if (!list || list.dataset.dragSortBound === "1") return;
    list.dataset.dragSortBound = "1";

    let candidate = null;   // pointerdown 命中但尚未起拖的行
    let dragged = null;     // 正在拖动的行
    let started = false;
    let longPressTimer = 0;
    let pointerType = "mouse";
    let startY = 0;
    let startX = 0;

    const cleanupMove = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
    };
    const reset = () => {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
        candidate = null;
        dragged = null;
        started = false;
    };
    const beginDrag = (item) => {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
        started = true;
        dragged = item;
        item.classList.add("pl-dragging");
        list.classList.add("pl-dragging-on");
    };
    const commitOrder = () => {
        const order = Array.from(list.querySelectorAll(".playlist-item")).map((el) => Number(el.dataset.index));
        const old = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
        if (order.length !== old.length) return;
        const reordered = order.map((i) => old[i]);
        if (reordered.some((s) => !s)) return;
        const oldCur = Number(state.currentTrackIndex);
        state.playlistSongs = reordered;
        if (oldCur >= 0 && oldCur < old.length) {
            const ni = order.indexOf(oldCur);
            if (ni >= 0) state.currentTrackIndex = ni;
        }
        state.queueShuffleOrder = null;
        state.__plDragEndedAt = Date.now();
        renderPlaylist(state, dom, callbacks);
        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
        if (typeof callbacks.updateSidebarShell === "function") callbacks.updateSidebarShell();
    };
    const onMove = (e) => {
        if (!candidate && !dragged) return cleanupMove();
        const dy = e.clientY - startY;
        if (!started) {
            if (pointerType === "mouse") {
                if (Math.abs(dy) <= 5) return;
                beginDrag(candidate);
            } else {
                // 触屏：长按计时未完成前手指已大幅移动 → 视为滚动，取消拖拽
                if (Math.abs(dy) > 12 || Math.abs(e.clientX - startX) > 12) { reset(); cleanupMove(); }
                return;
            }
        }
        const el = dragged;
        el.style.visibility = "hidden";
        const under = document.elementFromPoint(e.clientX, e.clientY);
        el.style.visibility = "";
        const target = under && under.closest ? under.closest(".playlist-item") : null;
        if (target && target !== el && list.contains(target)) {
            const rect = target.getBoundingClientRect();
            list.insertBefore(el, e.clientY < rect.top + rect.height / 2 ? target : target.nextSibling);
        }
    };
    const onUp = () => {
        cleanupMove();
        if (started) commitOrder();
        reset();
    };

    // 触屏起拖后阻止列表滚动（必须是非 passive 监听）
    list.addEventListener("touchmove", (e) => { if (started) e.preventDefault(); }, { passive: false });
    list.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        if (list.classList.contains("pl-fav-batch")) return; // 批量收藏模式中禁用拖拽
        const item = e.target.closest(".playlist-item");
        if (!item || e.target.closest("button")) return;
        pointerType = e.pointerType || "mouse";
        candidate = item;
        started = false;
        startY = e.clientY;
        startX = e.clientX;
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
        // 长按 300ms 不动 → 进入筛选多选（绿圈+拖选，同收藏/雷达）；先拖动 → 鼠标仍是拖拽排序、触屏视为滚动
        longPressTimer = setTimeout(() => {
            longPressTimer = 0;
            if (candidate === item && !started) {
                cleanupMove();
                reset();
                enterPlaylistBatchFavoriteDrag(state, dom, callbacks, item);
            }
        }, 300);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });
}

let tabsResizeObserver = null;

export function observeTabsResize() {
    if (typeof ResizeObserver === "undefined" || typeof document === "undefined") return;
    if (!tabsResizeObserver) {
        tabsResizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const target = entry.target;
                const tabsContainer = target.classList?.contains("playlist-tabs")
                    ? target
                    : target.closest?.(".playlist-tabs");
                if (tabsContainer) {
                    updateTabsIndicator(tabsContainer);
                }
            }
        });
    }
    document.querySelectorAll(".playlist-tabs").forEach(tabs => {
        tabsResizeObserver.observe(tabs);
        tabs.querySelectorAll(".playlist-tab").forEach(tab => {
            tabsResizeObserver.observe(tab);
        });
    });
}

export function updateTabsIndicator(tabsContainer) {
    if (!tabsContainer || !(tabsContainer instanceof HTMLElement)) return;
    let indicator = tabsContainer.querySelector(".playlist-tabs-indicator");
    if (!indicator) {
        indicator = document.createElement("div");
        indicator.className = "playlist-tabs-indicator";
        indicator.setAttribute("aria-hidden", "true");
        tabsContainer.prepend(indicator);
    }
    const activeTab = tabsContainer.querySelector(".playlist-tab.active");
    if (activeTab && activeTab.offsetWidth > 0) {
        const left = activeTab.offsetLeft;
        const width = activeTab.offsetWidth;
        indicator.style.transform = `translateX(${left}px)`;
        indicator.style.width = `${width}px`;
        indicator.style.opacity = "1";
    } else if (!activeTab) {
        indicator.style.opacity = "0";
    }
}

export function updateAllTabsIndicators() {
    requestAnimationFrame(() => {
        document.querySelectorAll(".playlist-tabs").forEach(tabs => {
            updateTabsIndicator(tabs);
        });
    });
    observeTabsResize();
}

export function switchLibraryTab(target, dom, callbacks = {}) {
    const showFavorites = target === "favorites";

    if (Array.isArray(dom.libraryTabs) && dom.libraryTabs.length > 0) {
        dom.libraryTabs.forEach((tab) => {
            if (!(tab instanceof HTMLElement)) {
                return;
            }
            const tabTarget = tab.dataset.target === "favorites" ? "favorites" : "playlist";
            const isActive = showFavorites ? tabTarget === "favorites" : tabTarget === "playlist";
            tab.classList.toggle("active", isActive);
            tab.setAttribute("aria-selected", isActive ? "true" : "false");
        });
    }

    // 物理平滑滑动指示器
    updateAllTabsIndicators();

    if (dom.playlist) {
        if (showFavorites) {
            dom.playlist.classList.remove("active");
            dom.playlist.setAttribute("hidden", "");
        } else {
            dom.playlist.classList.add("active");
            dom.playlist.removeAttribute("hidden");
        }
    }

    if (dom.favorites) {
        if (showFavorites) {
            dom.favorites.classList.add("active");
            dom.favorites.removeAttribute("hidden");
        } else {
            dom.favorites.classList.remove("active");
            dom.favorites.setAttribute("hidden", "");
        }
    }

    // 切换后再次在微帧内矫正指示器位置（防止容器动画引起的轻微位移差）
    updateAllTabsIndicators();

    if (typeof callbacks.updateMobileLibraryActionVisibility === "function") {
        callbacks.updateMobileLibraryActionVisibility(showFavorites);
    }
    if (typeof callbacks.updateMobileClearPlaylistVisibility === "function") {
        callbacks.updateMobileClearPlaylistVisibility();
    }
    if (typeof callbacks.closeImportSelectedMenu === "function") {
        callbacks.closeImportSelectedMenu();
    }
}

export function removeFromPlaylist(index, state, dom, callbacks = {}) {
    if (!Array.isArray(state.playlistSongs) || index < 0 || index >= state.playlistSongs.length) {
        return;
    }

    // 1. 立即中断并作废所有在途排队的异步播放网络请求
    if (typeof callbacks.cancelPendingPlayback === "function") {
        callbacks.cancelPendingPlayback();
    }

    const removingSong = state.playlistSongs[index];
    const removingKey = getSongKey(removingSong);
    const currentKey = state.currentSong ? getSongKey(state.currentSong) : null;

    // 判断是否删除了当前正在播放/停留的歌曲（支持 key 比对、id 比对、名称+歌手比对以及索引匹配）
    const isSameSong = Boolean(
        (removingKey && currentKey && removingKey === currentKey) ||
        (removingSong?.id && state.currentSong?.id && String(removingSong.id) === String(state.currentSong.id)) ||
        (removingSong?.name && state.currentSong?.name && removingSong.name === state.currentSong.name)
    );
    const removingCurrent = (state.currentPlaylist === "playlist" && state.currentTrackIndex === index) || isSameSong;

    // 2. 从本地数组中安全移除
    state.playlistSongs.splice(index, 1);
    window.__solaraDebugLog?.(`[播放列表] 移除曲目: ${removingSong.name || "未知歌曲"} (剩余: ${state.playlistSongs.length} 首)`);

    // 3. 场景 A：列表已经被彻底删空了
    if (state.playlistSongs.length === 0) {
        state.currentTrackIndex = -1;
        window.__solaraDebugLog?.(`[播放列表] 列表已被清空，自动重置为空闲待机态`);
        // 只要列表删空，或删掉的是当前播放的歌，播放器必须彻底停止发声并回到空闲态
        if (removingCurrent || state.currentPlaylist === "playlist" || isSameSong) {
            if (typeof callbacks.resetPlayerToIdle === "function") {
                callbacks.resetPlayerToIdle();
            } else {
                resetPlayerToIdle(state, dom, callbacks);
            }
        }
        renderPlaylist(state, dom, callbacks);
        if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") {
            callbacks.clearLyricsIfLibraryEmpty();
        }
        showNotification("已从播放列表移除", "success", dom);
        return;
    }

    // 4. 场景 B：列表还有歌，且删除了当前正在播放的歌曲
    if (removingCurrent) {
        // 第一时间停止当前声音，释放旧音频
        if (dom && dom.audioPlayer) {
            try {
                dom.audioPlayer.pause();
                dom.audioPlayer.removeAttribute("src");
                dom.audioPlayer.src = "";
                dom.audioPlayer.load();
            } catch (e) {}
        }

        // 计算顶上来的新索引
        let targetIndex = index;
        if (targetIndex >= state.playlistSongs.length) {
            targetIndex = state.playlistSongs.length - 1;
        }
        state.currentTrackIndex = targetIndex;
        renderPlaylist(state, dom, callbacks);

        // 顶上来的曲目纯本地就绪待播（不发音频/歌词网络请求，零 API 开销）
        const nextSong = state.playlistSongs[targetIndex];
        window.__solaraDebugLog?.(`[播放列表] 顶上来待播曲目: ${nextSong.name} (索引: ${targetIndex})`);
        if (typeof callbacks.setSongAsPending === "function") {
            callbacks.setSongAsPending(nextSong, targetIndex, "playlist");
        }
        showNotification("已从播放列表移除", "success", dom);
        return;
    }

    // 5. 场景 C：删除的是非当前播放歌曲
    if (state.currentPlaylist === "playlist" && state.currentTrackIndex > index) {
        state.currentTrackIndex--;
    }

    renderPlaylist(state, dom, callbacks);
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") {
        callbacks.clearLyricsIfLibraryEmpty();
    }
    showNotification("已从播放列表移除", "success", dom);
}

export function clearPlaylist(state, dom, callbacks = {}) {
    if (!Array.isArray(state.playlistSongs) || state.playlistSongs.length === 0) {
        return;
    }

    if (typeof callbacks.cancelPendingPlayback === "function") {
        callbacks.cancelPendingPlayback();
    }

    // 检查当前是否正在播放属于播放列表的歌曲
    const currentKey = state.currentSong ? getSongKey(state.currentSong) : null;
    const isPlayingFromPlaylist = state.currentPlaylist === "playlist" ||
        (currentKey && state.playlistSongs.some((song) => getSongKey(song) === currentKey)) ||
        (state.currentSong?.id && state.playlistSongs.some((song) => String(song.id) === String(state.currentSong.id))) ||
        (state.currentSong?.name && state.playlistSongs.some((song) => song.name === state.currentSong.name));

    const oldCount = state.playlistSongs.length;
    state.playlistSongs = [];
    state.currentTrackIndex = -1;
    window.__solaraDebugLog?.(`[播放列表] 全部清空: 移除了 ${oldCount} 首歌曲`);

    if (isPlayingFromPlaylist) {
        if (typeof callbacks.resetPlayerToIdle === "function") {
            callbacks.resetPlayerToIdle();
        } else {
            resetPlayerToIdle(state, dom, callbacks);
        }
    }

    renderPlaylist(state, dom, callbacks);
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") {
        callbacks.clearLyricsIfLibraryEmpty();
    }
    showNotification("已清空播放列表", "success", dom);
}

export function exportPlaylist(state, dom) {
    if (!Array.isArray(state.playlistSongs) || state.playlistSongs.length === 0) {
        showNotification("播放列表为空，无法导出", "warning", dom);
        return;
    }

    try {
        const payload = {
            version: PLAYLIST_EXPORT_VERSION,
            type: "solara_playlist",
            timestamp: new Date().toISOString(),
            songs: state.playlistSongs,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `Solara_Playlist_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showNotification("播放列表已成功导出", "success", dom);
    } catch (e) {
        console.error("导出播放列表失败:", e);
        showNotification("导出失败，请稍后重试", "error", dom);
    }
}

export function handleImportPlaylistChange(event, state, dom, callbacks = {}) {
    const input = event?.target;
    const file = input?.files?.[0];
    if (!file) {
        return;
    }

    const reader = new FileReader();
    reader.onload = () => {
        try {
            const text = typeof reader.result === "string" ? reader.result : "";
            if (!text) {
                throw new Error("EMPTY_FILE");
            }

            const payload = JSON.parse(text);
            if (!payload) {
                throw new Error("INVALID_JSON");
            }

            const items = extractPlaylistItems(payload);
            if (!Array.isArray(items) || items.length === 0) {
                throw new Error("NO_SONGS");
            }

            if (!Array.isArray(state.playlistSongs)) {
                state.playlistSongs = [];
            }

            const existingKeys = new Set(
                state.playlistSongs
                    .map(getSongKey)
                    .filter((key) => typeof key === "string" && key !== "")
            );

            let added = 0;
            let duplicates = 0;

            items.forEach((raw) => {
                const song = sanitizeImportedSong(raw);
                if (!song) return;
                const key = getSongKey(song);
                if (key && existingKeys.has(key)) {
                    duplicates++;
                    return;
                }
                state.playlistSongs.push(song);
                if (key) existingKeys.add(key);
                added++;
            });

            if (added > 0) {
                if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
                if (typeof callbacks.renderPlaylist === "function") callbacks.renderPlaylist();
                const duplicateHint = duplicates > 0 ? `（${duplicates} 首已存在跳过）` : "";
                showNotification(`成功导入 ${added} 首歌曲${duplicateHint}`, "success", dom);
            } else {
                showNotification("文件中的歌曲已全部存在于播放列表", "warning", dom);
            }
        } catch (error) {
            console.error("导入播放列表失败:", error);
            showNotification("导入失败，请检查文件格式是否有效", "error", dom);
        } finally {
            if (input) {
                input.value = "";
            }
        }
    };

    reader.onerror = () => {
        console.error("读取播放列表文件失败:", reader.error);
        showNotification("无法读取所选文件", "error", dom);
        if (input) {
            input.value = "";
        }
    };

    reader.readAsText(file, "utf-8");
}

/* 播放列表排序：by = "added"(默认/撤销) | "name" | "artist" | "duration" */
export function sortPlaylist(state, dom, callbacks = {}, by = "name") {
    const list = Array.isArray(state.playlistSongs) ? state.playlistSongs.slice() : [];
    if (list.length < 2) return;
    const artistOf = (s) => {
        const a = s.artist ?? s.artists;
        return (Array.isArray(a) ? a.join(" ") : String(a || "")).toLowerCase();
    };
    const nameOf = (s) => String(s.name || "").toLowerCase();
    if (!state.__playlistOriginalOrder) state.__playlistOriginalOrder = state.playlistSongs.slice();
    let sorted;
    if (by === "added") {
        sorted = state.__playlistOriginalOrder.slice();
    } else {
        sorted = list.sort((x, y) => {
            if (by === "name") return nameOf(x).localeCompare(nameOf(y), "zh");
            if (by === "artist") return artistOf(x).localeCompare(artistOf(y), "zh") || nameOf(x).localeCompare(nameOf(y), "zh");
            if (by === "duration") return (Number(y.duration) || 0) - (Number(x.duration) || 0);
            return 0;
        });
    }
    // 重映射当前播放索引
    const curKey = state.currentSong ? getSongKey(state.currentSong) : null;
    state.playlistSongs = sorted;
    if (curKey) {
        const ni = sorted.findIndex((s) => getSongKey(s) === curKey);
        if (ni >= 0) state.currentTrackIndex = ni;
    }
    renderPlaylist(state, dom, callbacks);
    if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
}

/* 播放列表去重：按 songKey 保留首次出现，移除后续重复项 */
export function dedupePlaylist(state, dom, callbacks = {}) {
    const list = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
    if (list.length < 2) return 0;
    const seen = new Set();
    const kept = [];
    list.forEach((s) => {
        const k = getSongKey(s);
        if (!k) { kept.push(s); return; }
        if (seen.has(k)) return;
        seen.add(k);
        kept.push(s);
    });
    const removed = list.length - kept.length;
    if (removed <= 0) return 0;
    const curKey = state.currentSong ? getSongKey(state.currentSong) : null;
    state.playlistSongs = kept;
    if (curKey) {
        const ni = kept.findIndex((s) => getSongKey(s) === curKey);
        if (ni >= 0) state.currentTrackIndex = ni;
    }
    if (state.__playlistOriginalOrder) {
        const oSeen = new Set();
        state.__playlistOriginalOrder = state.__playlistOriginalOrder.filter((s) => {
            const k = getSongKey(s);
            if (!k) return true;
            if (oSeen.has(k)) return false;
            oSeen.add(k);
            return true;
        });
    }
    renderPlaylist(state, dom, callbacks);
    if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
    return removed;
}
