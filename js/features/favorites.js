/**
 * Solara 收藏夹管理模块 (Favorites CRUD, 爱心状态高亮, 批量导入导出)
 */

import { FAVORITE_EXPORT_VERSION, API, DOWNLOAD_ICON_SVG } from "../constants.js";
import { getSongKey, sanitizeImportedSong } from "./playlist.js";
import { resetPlayerToIdle } from "../core/audio.js";
import { showNotification } from "./settings.js";
import { setRadioEnabled } from "./radio.js";
import { songCoverHtml, requestSongCovers } from "./song-cover.js";

/* ---------- 收藏增强状态（搜索 / 排序 / 封面墙 / 批量 / 撤销 / 拖拽） ---------- */

const FAV_SORT_KEY = "rashfordFavSort";
const FAV_VIEW_KEY = "rashfordFavView";

let favSortMode = "default";   // default | newest | oldest | name | artist
let favViewMode = "list";      // list | wall
let favBatchMode = false;
const favSelected = new Set();
let favoriteCallbacks = {};
let favDragIndex = null;
let favDragActive = false;
const favPicCache = new Map();
let favPicResolving = false;
let favUndoTimer = null;
let favUndoState = null;

export function isFavoriteBatchMode() {
    return favBatchMode;
}

export function ensureFavoriteSongsArray(state) {
    if (!Array.isArray(state.favoriteSongs)) {
        state.favoriteSongs = [];
    }
    return state.favoriteSongs;
}

/* ---------- 收藏分组 ---------- */

const DEFAULT_FOLDER = "默认";

function escAttr(s) {
    return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export function ensureFavoriteFolders(state) {
    if (!Array.isArray(state.favoriteFolders) || state.favoriteFolders.length === 0) {
        state.favoriteFolders = [DEFAULT_FOLDER];
    }
    if (!state.favoriteFolders.includes(DEFAULT_FOLDER)) {
        state.favoriteFolders.unshift(DEFAULT_FOLDER);
    }
    if (!state.activeFavoriteFolder) state.activeFavoriteFolder = "全部";
    // 「默认」分组不再作为可见标签，激活态回退到「全部」
    if (state.activeFavoriteFolder === DEFAULT_FOLDER) state.activeFavoriteFolder = "全部";
    return state.favoriteFolders;
}

function songFolder(song) {
    return song && typeof song.folder === "string" && song.folder.trim() ? song.folder : DEFAULT_FOLDER;
}

/* 当前分组下可见的收藏（保留原始数组下标，播放/删除逻辑不受影响；支持搜索关键词与排序） */
export function getVisibleFavorites(state) {
    const favorites = ensureFavoriteSongsArray(state);
    const active = state.activeFavoriteFolder;
    const keyword = String(state.favoriteSearchKeyword || "").trim().toLowerCase();
    let list = favorites
        .map((song, index) => ({ song, index }))
        .filter(({ song }) => !active || active === "全部" || songFolder(song) === active);

    if (keyword) {
        const words = keyword.split(/\s+/).filter(Boolean);
        list = list.filter(({ song }) => {
            const artist = Array.isArray(song.artist) ? song.artist.join(" ") : (song.artist || "");
            const text = `${song.name || ""} ${artist} ${song.album || ""}`.toLowerCase();
            return words.every((w) => text.includes(w));
        });
    }

    if (favSortMode !== "default") {
        const artistOf = (song) => (Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || ""));
        const collator = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-Hans-CN");
        list = list.slice().sort((a, b) => {
            if (favSortMode === "newest") return (Number(b.song.favoritedAt) || 0) - (Number(a.song.favoritedAt) || 0) || a.index - b.index;
            if (favSortMode === "oldest") return (Number(a.song.favoritedAt) || 0) - (Number(b.song.favoritedAt) || 0) || a.index - b.index;
            if (favSortMode === "name") return collator(a.song.name, b.song.name) || (a.index - b.index);
            if (favSortMode === "artist") return collator(artistOf(a.song), artistOf(b.song)) || (a.index - b.index);
            return a.index - b.index;
        });
    }
    return list;
}

function persistFavorites(state, callbacks) {
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
}

export function addFavoriteFolder(state, dom, callbacks = {}) {
    const name = prompt("新分组名称（不超过 12 字）：");
    if (!name) return;
    const clean = name.trim().slice(0, 12);
    if (!clean || clean === "全部") return;
    ensureFavoriteFolders(state);
    if (state.favoriteFolders.includes(clean)) {
        showNotification(`分组 "${clean}" 已存在`, "warning", dom);
        return;
    }
    state.favoriteFolders.push(clean);
    state.activeFavoriteFolder = clean;
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已创建分组 "${clean}"，此后收藏默认归入该组`, "success", dom);
}

export function renameFavoriteFolder(oldName, state, dom, callbacks = {}) {
    if (oldName === DEFAULT_FOLDER) return;
    const name = prompt(`重命名分组 "${oldName}"：`, oldName);
    if (!name) return;
    const clean = name.trim().slice(0, 12);
    if (!clean || clean === "全部" || clean === oldName) return;
    if (state.favoriteFolders.includes(clean)) {
        showNotification(`分组 "${clean}" 已存在`, "warning", dom);
        return;
    }
    state.favoriteFolders = state.favoriteFolders.map((f) => (f === oldName ? clean : f));
    ensureFavoriteSongsArray(state).forEach((s) => {
        if (songFolder(s) === oldName) s.folder = clean;
    });
    if (state.activeFavoriteFolder === oldName) state.activeFavoriteFolder = clean;
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
}

export async function deleteFavoriteFolder(name, state, dom, callbacks = {}) {
    if (name === DEFAULT_FOLDER) return;
    ensureFavoriteFolders(state);
    const favorites = ensureFavoriteSongsArray(state);
    const indices = favorites
        .map((song, index) => ({ song, index }))
        .filter(({ song }) => songFolder(song) === name)
        .map(({ index }) => index);
    const choice = await askFolderDeleteChoice(name, indices.length);
    if (!choice || choice === "cancel") return;

    state.favoriteFolders = state.favoriteFolders.filter((f) => f !== name);
    if (state.activeFavoriteFolder === name) state.activeFavoriteFolder = "全部";

    if (choice === "remove" && indices.length > 0) {
        removeFavoriteIndices(indices, state, dom, callbacks, {
            message: `已删除分组「${name}」及组内 ${indices.length} 首收藏`,
        });
        return;
    }

    favorites.forEach((s) => {
        if (songFolder(s) === name) s.folder = DEFAULT_FOLDER;
    });
    favSelected.clear();
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`分组「${name}」已删除，组内歌曲已移回「默认」分组`, "success", dom);
}

export function moveFavoriteToFolder(index, state, dom, callbacks = {}) {
    const song = ensureFavoriteSongsArray(state)[index];
    if (!song) return;
    ensureFavoriteFolders(state);
    const input = prompt(
        `移动《${song.name}》到分组（输入名称，不存在会自动新建）：\n现有：${state.favoriteFolders.filter((f) => f !== DEFAULT_FOLDER).join("、") || "（暂无自定义分组）"}`,
        songFolder(song)
    );
    if (!input) return;
    const clean = input.trim().slice(0, 12);
    if (!clean || clean === "全部") return;
    if (!state.favoriteFolders.includes(clean)) state.favoriteFolders.push(clean);
    song.folder = clean;
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已移入分组 "${clean}"`, "success", dom);
}

export function renderFavoriteFolderBar(state, dom, callbacks = {}) {
    const bar = document.getElementById("favoriteFolderBar");
    if (!bar) return;
    const folders = ensureFavoriteFolders(state);
    const favorites = ensureFavoriteSongsArray(state);
    const countOf = (name) =>
        name === "全部" ? favorites.length : favorites.filter((s) => songFolder(s) === name).length;

    bar.innerHTML = ["全部", ...folders.filter((f) => f !== DEFAULT_FOLDER)]
        .map(
            (name) => `
        <button class="fav-folder-chip${state.activeFavoriteFolder === name ? " active" : ""}" data-folder="${escAttr(name)}" type="button">
            <span class="fav-folder-name">${escAttr(name)}</span>
            <span class="fav-folder-count">${countOf(name)}</span>
            ${name !== "全部" && name !== DEFAULT_FOLDER
                ? `<i class="fas fa-pen fav-folder-edit" data-folder-edit="${escAttr(name)}" title="重命名分组"></i><i class="fas fa-xmark fav-folder-del" data-folder-del="${escAttr(name)}" title="删除分组"></i>`
                : ""}
        </button>`
        )
        .join("") +
        `<button class="fav-folder-chip fav-folder-add" type="button" title="新建分组"><i class="fas fa-plus"></i></button>`;

    bar.querySelectorAll(".fav-folder-chip[data-folder]").forEach((chip) => {
        chip.addEventListener("click", (e) => {
            if (e.target.closest("[data-folder-edit]") || e.target.closest("[data-folder-del]")) return;
            favSelected.clear();
            state.activeFavoriteFolder = chip.dataset.folder;
            renderFavorites(state, dom, callbacks);
        });
        // 拖拽歌曲到分组 chip 上 → 移入该分组
        chip.addEventListener("dragover", (e) => {
            if (!favDragActive) return;
            const target = chip.dataset.folder;
            if (!target || target === "全部") return;
            e.preventDefault();
            try { e.dataTransfer.dropEffect = "move"; } catch (err) {}
            chip.classList.add("drag-over");
        });
        chip.addEventListener("dragleave", () => chip.classList.remove("drag-over"));
        chip.addEventListener("drop", (e) => {
            chip.classList.remove("drag-over");
            if (!favDragActive) return;
            const target = chip.dataset.folder;
            if (!target || target === "全部") return;
            e.preventDefault();
            const from = favDragIndex;
            favDragActive = false;
            favDragIndex = null;
            const song = ensureFavoriteSongsArray(state)[from];
            if (!song) return;
            ensureFavoriteFolders(state);
            if (!state.favoriteFolders.includes(target)) return;
            if (songFolder(song) === target) return;
            song.folder = target;
            persistFavorites(state, callbacks);
            renderFavorites(state, dom, callbacks);
            showNotification(`已移入分组「${target}」`, "success", dom);
        });
        const edit = chip.querySelector("[data-folder-edit]");
        if (edit) edit.addEventListener("click", (e) => {
            e.stopPropagation();
            renameFavoriteFolder(edit.dataset.folderEdit, state, dom, callbacks);
        });
        const del = chip.querySelector("[data-folder-del]");
        if (del) del.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteFavoriteFolder(del.dataset.folderDel, state, dom, callbacks);
        });
    });
    const addBtn = bar.querySelector(".fav-folder-add");
    if (addBtn) addBtn.addEventListener("click", () => addFavoriteFolder(state, dom, callbacks));
}

export function isSongFavorited(song, state) {
    const key = getSongKey(song);
    if (!key) {
        return false;
    }
    return ensureFavoriteSongsArray(state).some((item) => getSongKey(item) === key);
}

export function updateFavoriteActionStates(state, dom) {
    const favorites = ensureFavoriteSongsArray(state);
    const hasFavorites = favorites.length > 0;

    if (dom.addAllFavoritesBtn) {
        dom.addAllFavoritesBtn.disabled = !hasFavorites;
        dom.addAllFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
    if (dom.exportFavoritesBtn) {
        dom.exportFavoritesBtn.disabled = !hasFavorites;
        dom.exportFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
    if (dom.clearFavoritesBtn) {
        dom.clearFavoritesBtn.disabled = !hasFavorites;
        dom.clearFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
    if (dom.mobileClearFavoritesBtn) {
        dom.mobileClearFavoritesBtn.disabled = !hasFavorites;
        dom.mobileClearFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
    if (dom.mobileExportFavoritesBtn) {
        dom.mobileExportFavoritesBtn.disabled = !hasFavorites;
        dom.mobileExportFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
    if (dom.mobileAddAllFavoritesBtn) {
        dom.mobileAddAllFavoritesBtn.disabled = !hasFavorites;
        dom.mobileAddAllFavoritesBtn.setAttribute("aria-disabled", hasFavorites ? "false" : "true");
    }
}

export function updateFavoriteHighlight(state, dom) {
    if (!dom.favoriteItems) {
        return;
    }
    const items = dom.favoriteItems.querySelectorAll(".playlist-item");
    if (!items.length) return;

    let targetIndex = -1;
    const favorites = ensureFavoriteSongsArray(state);
    const isPlayingFavorites = state.currentList === "favorite" && state.currentSong != null;

    if (isPlayingFavorites && favorites.length > 0) {
        const currentKey = getSongKey(state.currentSong);
        const currentId = state.currentSong?.id ? String(state.currentSong.id) : null;
        const currentName = state.currentSong?.name || null;

        const matchedIndex = favorites.findIndex((song) => {
            const k = getSongKey(song);
            if (currentKey && k && k === currentKey) return true;
            if (currentId && song?.id && String(song.id) === currentId) return true;
            if (currentName && song?.name && song.name === currentName) return true;
            return false;
        });

        if (matchedIndex >= 0) {
            targetIndex = matchedIndex;
            state.currentFavoriteIndex = matchedIndex;
        } else if (state.currentFavoriteIndex >= 0 && state.currentFavoriteIndex < favorites.length) {
            targetIndex = state.currentFavoriteIndex;
        }
    }

    items.forEach((item) => {
        // 分组过滤后 DOM 位置与数组下标不一致，必须按 data-index 比对
        const isCurrent = (Number(item.dataset.index) === targetIndex);
        item.classList.toggle("current", isCurrent);
        item.setAttribute("aria-current", isCurrent ? "true" : "false");
        item.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    });
}

export function updateFavoriteIcons(state, dom) {
    const favorites = ensureFavoriteSongsArray(state);
    const favoriteKeys = new Set(
        favorites
            .map(getSongKey)
            .filter((key) => typeof key === "string" && key !== "")
    );

    const toggleButtons = document.querySelectorAll('.favorite-toggle[data-favorite-key]');
    toggleButtons.forEach((button) => {
        const key = button.dataset.favoriteKey;
        const isActive = key && favoriteKeys.has(key);
        button.classList.toggle('is-active', Boolean(isActive));
        button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        const icon = button.querySelector('i');
        if (icon) {
            icon.classList.toggle('fas', Boolean(isActive));
            icon.classList.toggle('far', !isActive);
            icon.classList.toggle('fa-solid', Boolean(isActive));
            icon.classList.toggle('fa-regular', !isActive);
        }
        if (isActive) {
            button.setAttribute('title', '取消收藏');
            button.setAttribute('aria-label', '取消收藏');
        } else {
            button.setAttribute('title', '收藏');
            button.setAttribute('aria-label', '收藏');
        }
    });

    if (dom.currentFavoriteToggle) {
        const currentSong = state.currentSong;
        const key = currentSong ? getSongKey(currentSong) : null;
        const isActive = key && favoriteKeys.has(key);
        dom.currentFavoriteToggle.disabled = !currentSong;
        dom.currentFavoriteToggle.setAttribute('aria-disabled', currentSong ? 'false' : 'true');
        dom.currentFavoriteToggle.classList.toggle('is-active', Boolean(isActive));
        dom.currentFavoriteToggle.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        const label = isActive ? '取消收藏当前歌曲' : '收藏当前歌曲';
        dom.currentFavoriteToggle.setAttribute('aria-label', label);
        dom.currentFavoriteToggle.setAttribute('title', label);
        const icon = dom.currentFavoriteToggle.querySelector('i');
        if (icon) {
            icon.classList.toggle('fas', Boolean(isActive));
            icon.classList.toggle('far', !isActive);
            icon.classList.toggle('fa-solid', Boolean(isActive));
            icon.classList.toggle('fa-regular', !isActive);
        }
    }
}

export function renderFavorites(state, dom, callbacks = {}) {
    if (!dom.favoriteItems || !dom.favorites) {
        return;
    }
    if (callbacks && Object.keys(callbacks).length > 0) {
        favoriteCallbacks = callbacks;
    }

    updateFavoriteToolbarUI(state, dom);
    renderFavoriteFolderBar(state, dom, callbacks);

    const favorites = ensureFavoriteSongsArray(state);
    const visible = getVisibleFavorites(state);

    if (favorites.length === 0) {
        dom.favorites.classList.add("empty");
        dom.favoriteItems.innerHTML = "";
        updateFavoriteIcons(state, dom);
        updateFavoriteActionStates(state, dom);
        return;
    }

    dom.favorites.classList.remove("empty");
    if (visible.length === 0) {
        const keyword = String(state.favoriteSearchKeyword || "").trim();
        dom.favoriteItems.innerHTML = keyword
            ? `<div class="fav-folder-empty"><i class="fas fa-search"></i> 没有找到与「${escAttr(keyword)}」匹配的收藏</div>`
            : `<div class="fav-folder-empty"><i class="fas fa-inbox"></i> 分组「${escAttr(state.activeFavoriteFolder)}」暂无歌曲</div>`;
        updateFavoriteHighlight(state, dom);
        updateFavoriteIcons(state, dom);
        updateFavoriteActionStates(state, dom);
        return;
    }

    const artistTextOf = (song) => (Array.isArray(song.artist) ? song.artist.join(", ") : (song.artist || "未知艺术家"));
    const isCurrentSong = (index) => state.currentList === "favorite" && index === state.currentFavoriteIndex;

    if (favViewMode === "wall") {
        // 封面墙视图：网格卡片
        const cardsHtml = visible.map(({ song, index }) => {
            const key = getSongKey(song) || `favorite-${index}`;
            const rawPic = favPicCache.get(key) || (typeof song.pic === "string" ? song.pic : "");
            const picUrl = rawPic ? (rawPic.includes("?param=") ? rawPic : `${rawPic}?param=200y200`) : "";
            const curClass = isCurrentSong(index) ? " current" : "";
            const selClass = favBatchMode && favSelected.has(index) ? " is-batch-selected" : "";
            return `
            <div class="fav-wall-card${curClass}${selClass}" data-index="${index}" role="button" tabindex="0" data-favorite-key="${key}" title="${escAttr(song.name || "未知歌曲")}">
                <div class="fav-wall-cover">
                    ${picUrl ? `<img src="${escAttr(picUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
                    <span class="fav-wall-fallback"><i class="fas fa-music"></i></span>
                    ${favBatchMode
                        ? `<span class="fav-batch-check"><i class="fas fa-check"></i></span>`
                        : `<button class="fav-wall-remove" type="button" data-fav-wall-remove title="取消收藏" aria-label="取消收藏"><i class="fas fa-xmark"></i></button>`}
                </div>
                <div class="fav-wall-title">${escAttr(song.name || "未知歌曲")}</div>
                <div class="fav-wall-artist">${escAttr(artistTextOf(song))}</div>
            </div>`;
        }).join("");
        dom.favoriteItems.innerHTML = `<div class="fav-wall">${cardsHtml}</div>`;
        resolveMissingFavoritePics(state, dom);
    } else {
        // 列表视图
        const canDrag = favSortMode === "default" && !String(state.favoriteSearchKeyword || "").trim();
        const favoritesHtml = visible.map(({ song, index }) => {
            const artistValue = artistTextOf(song);
            const isCurrent = isCurrentSong(index);
            const songKey = getSongKey(song) || `favorite-${index}`;
            const favTime = Number(song.favoritedAt) > 0 ? formatFavoriteTime(song.favoritedAt) : "";
            const selClass = favBatchMode && favSelected.has(index) ? " is-batch-selected" : "";
            return `
            <div class="playlist-item${isCurrent ? " current" : ""}${selClass}" data-index="${index}" role="button" tabindex="0" aria-label="播放 ${escAttr(song.name || "未知歌曲")}" data-favorite-key="${songKey}"${canDrag ? ` draggable="true"` : ""}>
                ${favBatchMode ? `<span class="fav-batch-check"><i class="fas fa-check"></i></span>` : ""}
                ${songCoverHtml(song)}
                <div class="playlist-item-info">
                    <span class="playlist-item-title">${escAttr(song.name || "未知歌曲")}</span>
                    <span class="playlist-item-artist"> - ${escAttr(artistValue)}</span>
                    ${state.activeFavoriteFolder === "全部" && songFolder(song) !== DEFAULT_FOLDER ? `<span class="playlist-item-folder"><i class="fas fa-folder"></i> ${escAttr(songFolder(song))}</span>` : ""}
                    ${favTime ? `<span class="playlist-item-favtime"><i class="far fa-clock"></i> ${favTime}</span>` : ""}
                </div>
                <div class="playlist-item-actions" role="toolbar" aria-label="歌曲操作">
                    <button class="favorite-item-action favorite-item-action--add" type="button" data-favorite-action="add" data-index="${index}" title="添加到播放列表" aria-label="添加到播放列表">
                        <i class="fas fa-plus"></i>
                    </button>
                    <button class="favorite-item-action favorite-item-action--folder" type="button" data-favorite-action="folder" data-index="${index}" title="移动到分组" aria-label="移动到分组">
                        <i class="fas fa-folder-open"></i>
                    </button>
                    <button class="favorite-item-action favorite-item-action--download" type="button" data-favorite-action="download" data-index="${index}" title="下载" aria-label="下载">
                        ${DOWNLOAD_ICON_SVG}
                    </button>
                    <button class="favorite-item-action favorite-item-action--remove" type="button" data-favorite-action="remove" data-index="${index}" title="从收藏列表移除" aria-label="从收藏列表移除">
                        <i class="fas fa-trash"></i>
                    </button>
                </div>
            </div>`;
        }).join("");

        dom.favoriteItems.innerHTML = favoritesHtml;
        requestSongCovers(visible.map(({ song }) => song));
    }

    updateFavoriteHighlight(state, dom);
    updateFavoriteIcons(state, dom);
    updateFavoriteActionStates(state, dom);
    syncFavoriteSelectionUI(dom, state);
}

export function removeFavoriteAtIndex(index, state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (index < 0 || index >= favorites.length) {
        return null;
    }

    if (typeof callbacks.cancelPendingPlayback === "function") {
        callbacks.cancelPendingPlayback();
    }

    const removingSong = favorites[index];
    // 撤销快照：记录删除前的完整收藏与当前下标
    const undoSnapshot = favorites.map((s) => ({ ...s }));
    const undoPrevIndex = state.currentFavoriteIndex;
    const removingKey = getSongKey(removingSong);
    const currentKey = state.currentSong ? getSongKey(state.currentSong) : null;
    const isPlayingFavorites = state.currentList === "favorite";

    const isSameSong = Boolean(
        (removingKey && currentKey && removingKey === currentKey) ||
        (removingSong?.id && state.currentSong?.id && String(removingSong.id) === String(state.currentSong.id)) ||
        (removingSong?.name && state.currentSong?.name && removingSong.name === state.currentSong.name)
    );
    const removingCurrent = (isPlayingFavorites && state.currentFavoriteIndex === index) || isSameSong;

    const [removed] = favorites.splice(index, 1);

    if (favorites.length === 0) {
        // 收藏夹删空了，彻底停播并重置为空态
        state.currentFavoriteIndex = -1;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
        if (removingCurrent || isPlayingFavorites) {
            if (typeof callbacks.resetPlayerToIdle === "function") {
                callbacks.resetPlayerToIdle();
            } else {
                resetPlayerToIdle(state, dom, callbacks);
            }
        }
    } else if (removingCurrent) {
        // 第一时间停止当前正在播放的声音，防止异步加载待播歌曲时旧歌仍出声
        if (dom && dom.audioPlayer) {
            try {
                dom.audioPlayer.pause();
                dom.audioPlayer.removeAttribute("src");
                dom.audioPlayer.src = "";
                dom.audioPlayer.load();
            } catch (e) {}
        }

        // 还有其他收藏歌曲，计算顶上来的下一首并纯本地就绪待播（不发 API）
        let targetIndex = index;
        if (index >= favorites.length) {
            targetIndex = favorites.length - 1;
        }
        state.currentFavoriteIndex = targetIndex;
        const nextSong = favorites[targetIndex];
        if (typeof callbacks.setSongAsPending === "function") {
            callbacks.setSongAsPending(nextSong, targetIndex, "favorite");
        }
    } else if (isPlayingFavorites && state.currentFavoriteIndex > index) {
        state.currentFavoriteIndex--;
    }

    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
    renderFavorites(state, dom, callbacks);
    if (typeof callbacks.updatePlayModeUI === "function") callbacks.updatePlayModeUI();
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
    showFavoriteUndo(state, dom, callbacks, undoSnapshot, undoPrevIndex, `已移除收藏《${removingSong?.name || "歌曲"}》`);
    return removed;
}

export async function toggleFavorite(song, state, dom, callbacks = {}) {
    if (!song || typeof song !== "object") {
        return;
    }

    const normalizedSong = sanitizeImportedSong(song) || { ...song };
    const key = getSongKey(normalizedSong);
    if (!key) {
        showNotification("无法收藏该歌曲", "error", dom);
        return;
    }

    const favorites = ensureFavoriteSongsArray(state);
    const existingIndex = favorites.findIndex((item) => getSongKey(item) === key);

    if (existingIndex >= 0) {
        removeFavoriteAtIndex(existingIndex, state, dom, callbacks);
        window.__solaraDebugLog?.(`[收藏更新] 移除收藏: ${normalizedSong.name}`);
        showNotification("已从收藏列表移除", "success", dom);
        return;
    }

    // 新增收藏：已建多个分组时先选目标分组；只有默认分组时直接收入
    ensureFavoriteFolders(state);
    let targetFolder = null;
    if (state.favoriteFolders.length > 1) {
        targetFolder = await askFavoriteFolderChoice(state, dom);
        if (!targetFolder) return; // 取消收藏
    }
    if (!targetFolder) {
        const active = state.activeFavoriteFolder;
        targetFolder = active && active !== "全部" ? active : DEFAULT_FOLDER;
    }
    if (!state.favoriteFolders.includes(targetFolder)) {
        state.favoriteFolders.push(targetFolder);
    }
    normalizedSong.folder = targetFolder;
    normalizedSong.favoritedAt = Date.now(); // 记录收藏时间，供排序与展示
    favorites.push(normalizedSong);
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    renderFavorites(state, dom, callbacks);
    window.__solaraDebugLog?.(`[收藏更新] 新增收藏: ${normalizedSong.name} → 分组「${targetFolder}」(共 ${favorites.length} 首)`);
    showNotification(`已收藏到分组「${targetFolder}」`, "success", dom);
}

export function addAllFavoritesToPlaylist(state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (favorites.length === 0) {
        showNotification("收藏列表为空", "warning", dom);
        return;
    }

    if (!Array.isArray(state.playlistSongs)) {
        state.playlistSongs = [];
    }

    // 若添加前播放列表为空且当前并未在播放播放列表中的歌曲，确保索引重置为 -1，防止新导入的歌曲被幽灵高亮
    if (state.playlistSongs.length === 0 && state.currentPlaylist !== "playlist") {
        state.currentTrackIndex = -1;
    }

    const existingKeys = new Set(
        state.playlistSongs
            .map(getSongKey)
            .filter((key) => typeof key === "string" && key !== "")
    );

    let addedCount = 0;
    favorites.forEach((fav) => {
        const key = getSongKey(fav);
        if (key && !existingKeys.has(key)) {
            state.playlistSongs.push({ ...fav });
            existingKeys.add(key);
            addedCount++;
        }
    });

    if (addedCount > 0) {
        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
        if (typeof callbacks.renderPlaylist === "function") callbacks.renderPlaylist();
        showNotification(`已将 ${addedCount} 首歌曲加入播放列表`, "success", dom);
    } else {
        showNotification("收藏中的歌曲均已在播放列表中", "info", dom);
    }
}

export function clearFavorites(state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (favorites.length === 0) {
        return;
    }

    const isPlayingFavorites = state.currentList === "favorite";
    state.favoriteSongs = [];
    state.currentFavoriteIndex = -1;
    state.favoritePlaybackTime = 0;
    state.favoriteLastSavedPlaybackTime = 0;

    if (isPlayingFavorites) {
        if (typeof callbacks.resetPlayerToIdle === "function") {
            callbacks.resetPlayerToIdle();
        } else {
            resetPlayerToIdle(state, dom, callbacks);
        }
    }

    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    renderFavorites(state, dom);
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
    showNotification("已清空收藏列表", "success", dom);
}

export function exportFavorites(state, dom) {
    const favorites = ensureFavoriteSongsArray(state);
    if (favorites.length === 0) {
        showNotification("收藏列表为空，无法导出", "warning", dom);
        return;
    }

    try {
        const payload = {
            version: FAVORITE_EXPORT_VERSION,
            type: "solara_favorites",
            timestamp: new Date().toISOString(),
            favorites,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `Solara_Favorites_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showNotification("收藏列表已成功导出", "success", dom);
    } catch (e) {
        console.error("导出收藏列表失败:", e);
        showNotification("导出失败，请稍后重试", "error", dom);
    }
}

export function handleImportFavoritesChange(event, state, dom, callbacks = {}) {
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

            const items = Array.isArray(payload.favorites)
                ? payload.favorites
                : (Array.isArray(payload.items) ? payload.items : (Array.isArray(payload.songs) ? payload.songs : []));

            if (!Array.isArray(items) || items.length === 0) {
                throw new Error("NO_SONGS");
            }

            const favorites = ensureFavoriteSongsArray(state);
            const existingKeys = new Set(
                favorites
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
                favorites.push(song);
                if (key) existingKeys.add(key);
                added++;
            });

            if (added > 0) {
                if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
                renderFavorites(state, dom);
                const duplicateHint = duplicates > 0 ? `（${duplicates} 首已存在跳过）` : "";
                showNotification(`成功导入 ${added} 首收藏歌曲${duplicateHint}`, "success", dom);
            } else {
                showNotification("文件中的歌曲已全部在收藏列表中", "warning", dom);
            }
        } catch (error) {
            console.error("导入收藏列表失败:", error);
            showNotification("导入失败，请检查文件格式是否有效", "error", dom);
        } finally {
            if (input) {
                input.value = "";
            }
        }
    };

    reader.onerror = () => {
        console.error("读取收藏列表文件失败:", reader.error);
        showNotification("无法读取所选文件", "error", dom);
        if (input) {
            input.value = "";
        }
    };

    reader.readAsText(file, "utf-8");
}

/* ══════════════════════════════════════════════════════════════════════════
   收藏增强：搜索/排序、封面墙、批量管理、撤销、拖拽、按收藏开电台
   ══════════════════════════════════════════════════════════════════════════ */

function formatFavoriteTime(ts) {
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() === now.getFullYear() ? `${mm}-${dd}` : `${d.getFullYear()}-${mm}-${dd}`;
}

function updateFavoriteToolbarUI(state, dom) {
    const sortSelect = document.getElementById("favSortSelect");
    if (sortSelect && sortSelect.value !== favSortMode) sortSelect.value = favSortMode;
    const batchToggle = document.getElementById("favBatchToggle");
    if (batchToggle) batchToggle.classList.toggle("is-active", favBatchMode);
    const batchBar = document.getElementById("favBatchBar");
    if (batchBar) batchBar.hidden = !favBatchMode;
    if (dom.favorites) dom.favorites.classList.toggle("fav-batch-on", favBatchMode);
    if (dom.favoriteItems) dom.favoriteItems.classList.toggle("fav-wall-view", favViewMode === "wall");
    // 选中具体分组时才显示「添加歌曲」按钮（"全部"不是实际分组）
    const addSongsBtn = document.getElementById("favAddSongsBtn");
    if (addSongsBtn) {
        const active = state && state.activeFavoriteFolder;
        const canAdd = Boolean(active && active !== "全部");
        addSongsBtn.hidden = !canAdd;
        if (canAdd) {
            addSongsBtn.title = `添加歌曲到「${active}」`;
            addSongsBtn.setAttribute("aria-label", `添加歌曲到「${active}」`);
        }
    }
}

function syncFavoriteSelectionUI(dom, state) {
    if (!dom || !dom.favoriteItems) return;
    dom.favoriteItems.querySelectorAll(".playlist-item[data-index], .fav-wall-card[data-index]").forEach((el) => {
        const idx = Number(el.dataset.index);
        el.classList.toggle("is-batch-selected", favBatchMode && favSelected.has(idx));
    });
    const countEl = document.getElementById("favBatchCount");
    if (countEl) countEl.textContent = `已选 ${favSelected.size} 首`;
    const selectAll = document.getElementById("favBatchSelectAll");
    if (selectAll && state) {
        const visibleIdx = getVisibleFavorites(state).map((v) => v.index);
        const selVisible = visibleIdx.filter((i) => favSelected.has(i)).length;
        selectAll.checked = visibleIdx.length > 0 && selVisible === visibleIdx.length;
        selectAll.indeterminate = selVisible > 0 && selVisible < visibleIdx.length;
    }
}

export function toggleFavoriteSelection(index, state, dom, callbacks = {}) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0) return;
    if (favSelected.has(i)) favSelected.delete(i);
    else favSelected.add(i);
    syncFavoriteSelectionUI(dom, state);
}

export function setFavoriteBatchMode(enabled, state, dom, callbacks = {}) {
    favBatchMode = Boolean(enabled);
    if (!favBatchMode) favSelected.clear();
    updateFavoriteToolbarUI(state, dom);
    renderFavorites(state, dom, callbacks && Object.keys(callbacks).length ? callbacks : favoriteCallbacks);
}

export function playVisibleFavorites(shuffle, state, dom, callbacks = {}) {
    const visible = getVisibleFavorites(state);
    if (!visible.length) {
        showNotification("当前分组没有可播放的收藏歌曲", "info", dom);
        return;
    }
    const pick = shuffle ? visible[Math.floor(Math.random() * visible.length)] : visible[0];
    state.currentList = "favorite";
    state.favoritePlayMode = shuffle ? "random" : "list";
    state.currentFavoriteIndex = pick.index;
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
    if (typeof callbacks.updatePlayModeUI === "function") callbacks.updatePlayModeUI();
    if (typeof callbacks.playFavoriteSong === "function") callbacks.playFavoriteSong(pick.index);
    showNotification(shuffle ? `随机播放本组（共 ${visible.length} 首）` : `播放本组（共 ${visible.length} 首）`, "info", dom);
}

function startFavoriteRadio(state, dom, callbacks = {}) {
    const visible = getVisibleFavorites(state);
    if (!visible.length) {
        showNotification("收藏列表为空，无法开启收藏电台", "info", dom);
        return;
    }
    setRadioEnabled(true, state, { silent: true });
    const pick = visible[Math.floor(Math.random() * visible.length)];
    state.currentList = "favorite";
    state.favoritePlayMode = "random";
    state.currentFavoriteIndex = pick.index;
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
    if (typeof callbacks.updatePlayModeUI === "function") callbacks.updatePlayModeUI();
    if (typeof callbacks.playFavoriteSong === "function") callbacks.playFavoriteSong(pick.index);
    showNotification("📻 已按你的收藏开启电台：播完自动续播相似歌曲", "success", dom);
}

function batchMoveSelected(state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    const indices = Array.from(favSelected).filter((i) => favorites[i]);
    if (!indices.length) {
        showNotification("请先勾选收藏歌曲", "info", dom);
        return;
    }
    ensureFavoriteFolders(state);
    const currentFolder = state.activeFavoriteFolder && state.activeFavoriteFolder !== "全部" ? state.activeFavoriteFolder : "";
    const input = prompt(`移动 ${indices.length} 首到分组（输入名称，不存在会自动新建）：\n现有：${state.favoriteFolders.filter((f) => f !== DEFAULT_FOLDER).join("、") || "（暂无自定义分组）"}`, currentFolder);
    if (!input) return;
    const clean = input.trim().slice(0, 12);
    if (!clean || clean === "全部") return;
    if (!state.favoriteFolders.includes(clean)) state.favoriteFolders.push(clean);
    indices.forEach((i) => { favorites[i].folder = clean; });
    favSelected.clear();
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已将 ${indices.length} 首移入分组「${clean}」`, "success", dom);
}

function batchAddSelectedToPlaylist(state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    const chosen = Array.from(favSelected).map((i) => favorites[i]).filter(Boolean);
    if (!chosen.length) {
        showNotification("请先勾选收藏歌曲", "info", dom);
        return;
    }
    if (!Array.isArray(state.playlistSongs)) state.playlistSongs = [];
    const existingKeys = new Set(state.playlistSongs.map(getSongKey).filter(Boolean));
    let added = 0;
    chosen.forEach((song) => {
        const key = getSongKey(song);
        if (key && existingKeys.has(key)) return;
        state.playlistSongs.push({ ...song });
        if (key) existingKeys.add(key);
        added++;
    });
    if (added > 0) {
        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
        if (typeof callbacks.renderPlaylist === "function") callbacks.renderPlaylist();
        showNotification(`已将 ${added} 首加入播放列表`, "success", dom);
    } else {
        showNotification("所选歌曲均已在播放列表中", "info", dom);
    }
}

/* 批量删除/按分组删除共用：处理当前播放态 + 撤销快照 */
function removeFavoriteIndices(indices, state, dom, callbacks = {}, options = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    const unique = Array.from(new Set(
        indices.filter((i) => Number.isInteger(i) && i >= 0 && i < favorites.length)
    )).sort((a, b) => a - b);
    if (!unique.length) return 0;

    const snapshot = favorites.map((s) => ({ ...s }));
    const prevIndex = state.currentFavoriteIndex;
    const removingSongs = unique.map((i) => favorites[i]);
    const removingKeys = new Set(removingSongs.map(getSongKey).filter(Boolean));
    const currentKey = state.currentSong ? getSongKey(state.currentSong) : null;
    const isPlayingFavorites = state.currentList === "favorite";
    const currentRemoved = isPlayingFavorites && (
        unique.includes(state.currentFavoriteIndex) ||
        (currentKey && removingKeys.has(currentKey))
    );

    for (let k = unique.length - 1; k >= 0; k--) {
        favorites.splice(unique[k], 1);
    }

    if (favorites.length === 0) {
        state.currentFavoriteIndex = -1;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
        if (isPlayingFavorites || currentRemoved) {
            if (typeof callbacks.cancelPendingPlayback === "function") callbacks.cancelPendingPlayback();
            if (typeof callbacks.resetPlayerToIdle === "function") callbacks.resetPlayerToIdle();
            else resetPlayerToIdle(state, dom, callbacks);
        }
    } else if (currentRemoved) {
        if (typeof callbacks.cancelPendingPlayback === "function") callbacks.cancelPendingPlayback();
        if (dom && dom.audioPlayer) {
            try {
                dom.audioPlayer.pause();
                dom.audioPlayer.removeAttribute("src");
                dom.audioPlayer.src = "";
                dom.audioPlayer.load();
            } catch (e) {}
        }
        let target = unique[0];
        if (target >= favorites.length) target = favorites.length - 1;
        state.currentFavoriteIndex = target;
        if (isPlayingFavorites && typeof callbacks.setSongAsPending === "function") {
            callbacks.setSongAsPending(favorites[target], target, "favorite");
        }
    } else if (isPlayingFavorites) {
        const removedBefore = unique.filter((i) => i < state.currentFavoriteIndex).length;
        state.currentFavoriteIndex = Math.max(0, state.currentFavoriteIndex - removedBefore);
    }

    favSelected.clear();
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
    renderFavorites(state, dom, callbacks);
    if (typeof callbacks.updatePlayModeUI === "function") callbacks.updatePlayModeUI();
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
    showFavoriteUndo(state, dom, callbacks, snapshot, prevIndex, options.message || `已删除 ${unique.length} 首收藏`);
    return unique.length;
}

/* 删除分组时的三选一弹窗（移回默认 / 连同歌曲取消收藏 / 取消） */
function askFolderDeleteChoice(name, count) {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "modal-overlay fav-dialog-overlay";
        overlay.innerHTML = `
          <div class="modal-content fav-dialog-content" role="dialog" aria-modal="true">
            <div class="fav-dialog-title">删除分组「${escAttr(name)}」</div>
            <div class="fav-dialog-desc">${count > 0 ? `该分组内有 ${count} 首歌曲，请选择处理方式：` : "该分组内没有歌曲，删除后分组名称将消失。"}</div>
            <div class="fav-dialog-actions">
              <button type="button" class="fav-modal-btn ghost" data-choice="cancel">取消</button>
              ${count > 0
                  ? `<button type="button" class="fav-modal-btn ghost" data-choice="move">移回「默认」分组</button>
                     <button type="button" class="fav-modal-btn danger" data-choice="remove">连同歌曲一并取消收藏</button>`
                  : `<button type="button" class="fav-modal-btn danger" data-choice="move">确认删除</button>`}
            </div>
          </div>`;
        const finish = (val) => {
            overlay.classList.remove("show");
            document.removeEventListener("keydown", onKey);
            setTimeout(() => overlay.remove(), 220);
            resolve(val);
        };
        const onKey = (e) => { if (e.key === "Escape") finish("cancel"); };
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) { finish("cancel"); return; }
            const btn = e.target.closest("[data-choice]");
            if (btn) finish(btn.dataset.choice);
        });
        document.addEventListener("keydown", onKey);
        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add("show"));
    });
}

/* 向当前收藏分组添加歌曲：可从播放列表 / 在线搜索 / 其他分组选择并勾选加入 */
function openAddSongsToFolderModal(state, dom, callbacks = {}) {
    const folder = state.activeFavoriteFolder;
    if (!folder || folder === "全部") {
        showNotification("请先点选一个收藏分组，再添加歌曲", "info", dom);
        return;
    }
    ensureFavoriteFolders(state);
    if (!state.favoriteFolders.includes(folder)) state.favoriteFolders.push(folder);
    const favorites = ensureFavoriteSongsArray(state);
    const existingSnapshot = favorites.slice(); // 渲染时用于标注"当前在 xx 分组"

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay fav-dialog-overlay";
    overlay.innerHTML = `
      <div class="modal-content fav-dialog-content fav-add-songs-modal" role="dialog" aria-modal="true" aria-label="添加歌曲到分组">
        <div class="fav-add-header">
          <div>
            <div class="fav-dialog-title">添加歌曲到「${escAttr(folder)}」</div>
            <div class="fav-dialog-desc">从下方选择歌曲并勾选，确认后自动收藏并归入该分组</div>
          </div>
          <button type="button" class="fav-add-close" data-add-close aria-label="关闭">
            <svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="fav-add-tabs">
          <button type="button" class="fav-add-tab active" data-add-tab="playlist">播放列表</button>
          <button type="button" class="fav-add-tab" data-add-tab="online">在线搜索</button>
          <button type="button" class="fav-add-tab" data-add-tab="other">其他分组</button>
        </div>
        <div class="fav-add-search" hidden>
          <input type="search" class="fav-add-search-input" placeholder="输入歌名或歌手，回车搜索在线歌曲" autocomplete="off">
          <button type="button" class="fav-add-search-btn">搜索</button>
        </div>
        <div class="fav-add-list"></div>
        <div class="fav-add-footer">
          <span class="fav-add-count">已选 0 首</span>
          <div class="fav-modal-actions-row">
            <button type="button" class="fav-modal-btn ghost" data-add-close>取消</button>
            <button type="button" class="fav-modal-btn primary" data-add-confirm disabled>添加到分组</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const listEl = overlay.querySelector(".fav-add-list");
    const searchWrap = overlay.querySelector(".fav-add-search");
    const searchInput = overlay.querySelector(".fav-add-search-input");
    const countEl = overlay.querySelector(".fav-add-count");
    const confirmBtn = overlay.querySelector("[data-add-confirm]");
    const selected = new Map(); // key -> song
    let currentTab = "playlist";
    let onlineResults = [];
    let onlineLoading = false;

    const keyOf = (song) => getSongKey(song) || `${song.source || "netease"}:${song.id || song.name}`;
    const syncCount = () => {
        countEl.textContent = `已选 ${selected.size} 首`;
        confirmBtn.disabled = selected.size === 0;
    };
    const updateRowStates = () => {
        listEl.querySelectorAll(".fav-add-row").forEach((row) => {
            const on = selected.has(row.dataset.key);
            row.classList.toggle("is-selected", on);
            const cb = row.querySelector("input[type='checkbox']");
            if (cb) cb.checked = on;
        });
    };

    const renderRows = (songs, emptyText) => {
        listEl.innerHTML = "";
        if (!songs.length) {
            listEl.innerHTML = `<div class="fav-add-empty">${emptyText}</div>`;
            return;
        }
        songs.forEach((song) => {
            if (!song || typeof song !== "object") return;
            const key = keyOf(song);
            if (selected.has(key)) selected.set(key, song);
            const row = document.createElement("div");
            row.className = "fav-add-row";
            row.dataset.key = key;

            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.tabIndex = -1;
            cb.className = "fav-add-check";
            cb.checked = selected.has(key);

            const info = document.createElement("div");
            info.className = "fav-add-info";
            const title = document.createElement("div");
            title.className = "fav-add-title";
            title.textContent = song.name || "未知歌曲";
            const sub = document.createElement("div");
            sub.className = "fav-add-sub";
            const artist = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家");
            const existing = existingSnapshot.find((f) => getSongKey(f) === key);
            const note = existing ? ` · 当前在「${songFolder(existing)}」` : "";
            sub.textContent = `${artist}${note}`;
            info.appendChild(title);
            info.appendChild(sub);

            const cover = document.createElement("span");
            cover.innerHTML = songCoverHtml(song, 80);
            row.appendChild(cb);
            if (cover.firstElementChild) row.appendChild(cover.firstElementChild);
            row.appendChild(info);
            row.addEventListener("click", () => {
                if (selected.has(key)) selected.delete(key);
                else selected.set(key, song);
                updateRowStates();
                syncCount();
            });
            listEl.appendChild(row);
        });
        requestSongCovers(songs);
        updateRowStates();
        syncCount();
    };

    const switchTab = (tab) => {
        currentTab = tab;
        overlay.querySelectorAll(".fav-add-tab").forEach((btn) => btn.classList.toggle("active", btn.dataset.addTab === tab));
        searchWrap.hidden = tab !== "online";
        if (tab === "playlist") {
            const songs = Array.isArray(state.playlistSongs) ? state.playlistSongs : [];
            renderRows(songs, "播放列表是空的，可以切到「在线搜索」直接搜歌添加");
        } else if (tab === "online") {
            if (onlineResults.length) renderRows(onlineResults, "没有找到相关歌曲");
            else listEl.innerHTML = '<div class="fav-add-empty">输入歌名或歌手后回车，搜索在线歌曲</div>';
        } else {
            const others = ensureFavoriteSongsArray(state).filter((s) => songFolder(s) !== folder);
            renderRows(others, "没有其他分组的收藏歌曲");
        }
    };

    const doOnlineSearch = async () => {
        const kw = searchInput.value.trim();
        if (!kw || onlineLoading) return;
        onlineLoading = true;
        listEl.innerHTML = '<div class="fav-add-empty">搜索中…</div>';
        try {
            const res = await API.search(kw, state.searchSource || "netease", 20, 1);
            onlineResults = Array.isArray(res) ? res : [];
            if (currentTab === "online") renderRows(onlineResults, "没有找到相关歌曲");
        } catch (e) {
            if (currentTab === "online") listEl.innerHTML = '<div class="fav-add-empty">搜索失败，请稍后重试</div>';
        } finally {
            onlineLoading = false;
        }
    };

    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        overlay.classList.remove("show");
        document.removeEventListener("keydown", onKey);
        setTimeout(() => overlay.remove(), 220);
    };
    const onKey = (e) => { if (e.key === "Escape") close(); };

    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) { close(); return; }
        if (e.target.closest("[data-add-close]")) { close(); return; }
        const tabBtn = e.target.closest("[data-add-tab]");
        if (tabBtn) { switchTab(tabBtn.dataset.addTab); return; }
    });
    overlay.querySelector(".fav-add-search-btn").addEventListener("click", doOnlineSearch);
    searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            doOnlineSearch();
        }
    });

    confirmBtn.addEventListener("click", () => {
        const all = ensureFavoriteSongsArray(state);
        ensureFavoriteFolders(state);
        if (!state.favoriteFolders.includes(folder)) state.favoriteFolders.push(folder);
        let added = 0;
        let moved = 0;
        let skipped = 0;
        selected.forEach((song) => {
            const key = keyOf(song);
            const existing = all.find((f) => getSongKey(f) === key);
            if (existing) {
                if (songFolder(existing) === folder) { skipped++; return; }
                existing.folder = folder;
                moved++;
            } else {
                const normalized = sanitizeImportedSong(song) || { ...song };
                normalized.folder = folder;
                normalized.favoritedAt = Date.now();
                all.push(normalized);
                added++;
            }
        });
        if (added + moved > 0) {
            if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
            else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
            renderFavorites(state, dom, callbacks);
            const parts = [];
            if (added) parts.push(`新增 ${added} 首`);
            if (moved) parts.push(`移入 ${moved} 首`);
            const skipHint = skipped > 0 ? `（${skipped} 首已在该分组）` : "";
            showNotification(`已向分组「${folder}」${parts.join("、")}${skipHint}`, "success", dom);
        } else {
            showNotification("所选歌曲已在该分组中", "info", dom);
        }
        close();
    });

    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => overlay.classList.add("show"));
    switchTab("playlist");
}

/* 收藏分组选择弹窗：点爱心收藏时让用户选择放入哪个已有分组（或新建） */
function askFavoriteFolderChoice(state, dom) {
    return new Promise((resolve) => {
        ensureFavoriteFolders(state);
        // 「默认」分组不对用户展示，收藏弹窗只列出自建分组
        const folders = state.favoriteFolders.filter((f) => f !== DEFAULT_FOLDER);
        const active = state.activeFavoriteFolder;
        const overlay = document.createElement("div");
        overlay.className = "modal-overlay fav-dialog-overlay";
        overlay.innerHTML = `
          <div class="modal-content fav-dialog-content fav-folder-pick" role="dialog" aria-modal="true" aria-label="选择收藏分组">
            <div class="fav-dialog-title">收藏到哪个分组？</div>
            <div class="fav-dialog-desc">选择后这首歌会直接收藏并归入该分组</div>
            <div class="fav-folder-pick-list">
              ${folders.map((f) => `
                <button type="button" class="fav-folder-pick-item${f === active ? " is-current" : ""}" data-folder="${escAttr(f)}">
                  <i class="fas fa-folder"></i><span>${escAttr(f)}</span>
                </button>`).join("")}
              <button type="button" class="fav-folder-pick-item fav-folder-pick-new" data-folder-new="1">
                <i class="fas fa-plus"></i><span>新建分组…</span>
              </button>
            </div>
            <div class="fav-dialog-actions">
              <button type="button" class="fav-modal-btn ghost" data-choice="cancel">取消</button>
            </div>
          </div>`;
        const finish = (val) => {
            overlay.classList.remove("show");
            document.removeEventListener("keydown", onKey);
            setTimeout(() => overlay.remove(), 220);
            resolve(val);
        };
        const onKey = (e) => { if (e.key === "Escape") finish(null); };
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) { finish(null); return; }
            const folderBtn = e.target.closest("[data-folder]");
            if (folderBtn) { finish(folderBtn.dataset.folder); return; }
            if (e.target.closest("[data-folder-new]")) {
                const input = prompt("新分组名称（不超过 12 字）：");
                if (!input) return;
                const clean = input.trim().slice(0, 12);
                if (!clean || clean === "全部") {
                    showNotification("分组名称无效", "warning", dom);
                    return;
                }
                finish(clean);
                return;
            }
            if (e.target.closest('[data-choice="cancel"]')) finish(null);
        });
        document.addEventListener("keydown", onKey);
        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add("show"));
    });
}

/* 撤销条 */
function ensureUndoBar() {
    let bar = document.getElementById("favUndoBar");
    if (!bar) {
        bar = document.createElement("div");
        bar.id = "favUndoBar";
        bar.className = "fav-undo-bar";
        bar.hidden = true;
        bar.innerHTML = `<span class="fav-undo-text"></span><button type="button" class="fav-undo-btn">撤销</button>`;
        document.body.appendChild(bar);
        const btn = bar.querySelector(".fav-undo-btn");
        btn.addEventListener("click", () => undoFavoriteChange());
    }
    return bar;
}

function hideFavoriteUndo() {
    if (favUndoTimer) {
        clearTimeout(favUndoTimer);
        favUndoTimer = null;
    }
    favUndoState = null;
    const bar = document.getElementById("favUndoBar");
    if (bar) {
        bar.classList.remove("show");
        bar.hidden = true;
    }
}

function showFavoriteUndo(state, dom, callbacks, snapshot, prevIndex, message) {
    const bar = ensureUndoBar();
    if (favUndoTimer) clearTimeout(favUndoTimer);
    favUndoState = { snapshot, prevIndex, state, dom, callbacks };
    bar.querySelector(".fav-undo-text").textContent = message;
    bar.hidden = false;
    requestAnimationFrame(() => bar.classList.add("show"));
    favUndoTimer = setTimeout(() => hideFavoriteUndo(), 6000);
}

function undoFavoriteChange() {
    if (!favUndoState) return;
    const { snapshot, prevIndex, state, dom, callbacks } = favUndoState;
    state.favoriteSongs = snapshot.map((s) => ({ ...s }));
    state.currentFavoriteIndex = prevIndex;
    if (typeof callbacks?.saveFavoriteState === "function") callbacks.saveFavoriteState();
    else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
    hideFavoriteUndo();
    renderFavorites(state, dom, callbacks || {});
    showNotification("已撤销上一步收藏操作", "success", dom);
}

/* 封面墙缺图懒加载（限制并发 4，结果缓存） */
async function resolveMissingFavoritePics(state, dom) {
    if (favPicResolving) return;
    const favorites = ensureFavoriteSongsArray(state);
    const queue = [];
    favorites.forEach((song, index) => {
        const key = getSongKey(song);
        if (!key || favPicCache.get(key) || song.pic) return;
        if (!song.pic_id || !song.id) return;
        queue.push({ song, index, key });
    });
    if (!queue.length) return;
    favPicResolving = true;
    const worker = async () => {
        while (queue.length) {
            const item = queue.shift();
            try {
                const data = await API.fetchJson(API.getPicUrl(item.song));
                if (data && data.url) {
                    favPicCache.set(item.key, data.url);
                    const cover = dom.favoriteItems.querySelector(`.fav-wall-card[data-index="${item.index}"] .fav-wall-cover`);
                    if (cover) {
                        let img = cover.querySelector("img");
                        if (!img) {
                            img = document.createElement("img");
                            img.alt = "";
                            img.loading = "lazy";
                            img.referrerPolicy = "no-referrer";
                            cover.insertBefore(img, cover.firstChild);
                        }
                        const url = String(data.url);
                        img.src = url.includes("?param=") ? url : `${url}?param=200y200`;
                    }
                }
            } catch (e) { /* 单首取图失败忽略 */ }
        }
    };
    try {
        await Promise.all([worker(), worker(), worker(), worker()]);
    } finally {
        favPicResolving = false;
    }
}

/* 拖拽排序（仅默认顺序 + 无搜索时启用） */
function reorderFavorite(fromIndex, toIndex, state, dom, callbacks = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (
        fromIndex < 0 || fromIndex >= favorites.length ||
        toIndex < 0 || toIndex >= favorites.length ||
        fromIndex === toIndex
    ) return;
    const currentSong = favorites[state.currentFavoriteIndex];
    const [moved] = favorites.splice(fromIndex, 1);
    const insertAt = Math.min(toIndex, favorites.length);
    favorites.splice(insertAt, 0, moved);
    if (currentSong) {
        const newIndex = favorites.indexOf(currentSong);
        if (newIndex >= 0) state.currentFavoriteIndex = newIndex;
    }
    favSelected.clear();
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
}

/* 初始化收藏增强 UI（在 app bootstrap 中调用一次） */
export function initFavoriteEnhancements(state, dom, callbacks = {}) {
    if (callbacks && Object.keys(callbacks).length > 0) favoriteCallbacks = callbacks;
    try {
        const savedSort = localStorage.getItem(FAV_SORT_KEY);
        if (["default", "newest", "oldest", "name", "artist"].includes(savedSort)) favSortMode = savedSort;
        // 封面墙按钮已移除，统一固定为列表视图
        localStorage.removeItem(FAV_VIEW_KEY);
    } catch (e) { /* ignore */ }
    favViewMode = "list";
    if (typeof state.favoriteSearchKeyword !== "string") state.favoriteSearchKeyword = "";

    ensureUndoBar();

    const searchInput = document.getElementById("favSearchInput");
    const sortSelect = document.getElementById("favSortSelect");
    const batchToggle = document.getElementById("favBatchToggle");

    if (searchInput) {
        let timer = null;
        const apply = () => {
            state.favoriteSearchKeyword = searchInput.value || "";
            renderFavorites(state, dom, favoriteCallbacks);
        };
        searchInput.addEventListener("input", () => {
            clearTimeout(timer);
            timer = setTimeout(apply, 150);
        });
        searchInput.addEventListener("search", apply);
        searchInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                clearTimeout(timer);
                apply();
            }
        });
    }
    if (sortSelect) {
        sortSelect.value = favSortMode;
        sortSelect.addEventListener("change", () => {
            favSortMode = sortSelect.value;
            try { localStorage.setItem(FAV_SORT_KEY, favSortMode); } catch (e) {}
            renderFavorites(state, dom, favoriteCallbacks);
        });
    }
    if (batchToggle) batchToggle.addEventListener("click", () => setFavoriteBatchMode(!favBatchMode, state, dom, favoriteCallbacks));
    const addSongsBtn = document.getElementById("favAddSongsBtn");
    if (addSongsBtn) addSongsBtn.addEventListener("click", () => openAddSongsToFolderModal(state, dom, favoriteCallbacks));

    const batchSelectAll = document.getElementById("favBatchSelectAll");
    const batchDeleteBtn = document.getElementById("favBatchDeleteBtn");
    const batchMoveBtn = document.getElementById("favBatchMoveBtn");
    const batchAddBtn = document.getElementById("favBatchAddBtn");
    const batchExitBtn = document.getElementById("favBatchExitBtn");
    if (batchSelectAll) {
        batchSelectAll.addEventListener("change", () => {
            const visible = getVisibleFavorites(state);
            if (batchSelectAll.checked) visible.forEach((v) => favSelected.add(v.index));
            else visible.forEach((v) => favSelected.delete(v.index));
            syncFavoriteSelectionUI(dom, state);
        });
    }
    if (batchDeleteBtn) {
        batchDeleteBtn.addEventListener("click", () => {
            if (!favSelected.size) {
                showNotification("请先勾选收藏歌曲", "info", dom);
                return;
            }
            removeFavoriteIndices(Array.from(favSelected), state, dom, favoriteCallbacks, {
                message: `已删除 ${favSelected.size} 首收藏`,
            });
        });
    }
    if (batchMoveBtn) batchMoveBtn.addEventListener("click", () => batchMoveSelected(state, dom, favoriteCallbacks));
    if (batchAddBtn) batchAddBtn.addEventListener("click", () => batchAddSelectedToPlaylist(state, dom, favoriteCallbacks));
    if (batchExitBtn) batchExitBtn.addEventListener("click", () => setFavoriteBatchMode(false, state, dom, favoriteCallbacks));

    if (dom.favoriteItems) {
        // 封面墙卡片点击 / 取消收藏
        dom.favoriteItems.addEventListener("click", (e) => {
            const card = e.target.closest(".fav-wall-card");
            if (!card) return;
            const index = Number(card.dataset.index);
            e.stopPropagation();
            if (e.target.closest("[data-fav-wall-remove]")) {
                removeFavoriteAtIndex(index, state, dom, favoriteCallbacks);
                return;
            }
            if (favBatchMode) {
                toggleFavoriteSelection(index, state, dom, favoriteCallbacks);
                return;
            }
            if (typeof favoriteCallbacks.playFavoriteSong === "function") {
                favoriteCallbacks.playFavoriteSong(index);
            }
        });

        // 拖拽排序
        dom.favoriteItems.addEventListener("dragstart", (e) => {
            const item = e.target.closest(".playlist-item");
            if (!item || !item.draggable) return;
            favDragIndex = Number(item.dataset.index);
            favDragActive = true;
            item.classList.add("is-dragging");
            try {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(favDragIndex));
            } catch (err) { /* ignore */ }
        });
        dom.favoriteItems.addEventListener("dragend", () => {
            favDragActive = false;
            favDragIndex = null;
            dom.favoriteItems.querySelectorAll(".is-dragging, .drag-over").forEach((n) => n.classList.remove("is-dragging", "drag-over"));
        });
        dom.favoriteItems.addEventListener("dragover", (e) => {
            const item = e.target.closest(".playlist-item");
            if (!item || !favDragActive) return;
            e.preventDefault();
            try { e.dataTransfer.dropEffect = "move"; } catch (err) { /* ignore */ }
            dom.favoriteItems.querySelectorAll(".drag-over").forEach((n) => { if (n !== item) n.classList.remove("drag-over"); });
            if (Number(item.dataset.index) !== favDragIndex) item.classList.add("drag-over");
        });
        dom.favoriteItems.addEventListener("dragleave", (e) => {
            const item = e.target.closest(".playlist-item");
            if (item) item.classList.remove("drag-over");
        });
        dom.favoriteItems.addEventListener("drop", (e) => {
            const item = e.target.closest(".playlist-item");
            if (!item || !favDragActive) return;
            e.preventDefault();
            const from = favDragIndex;
            const to = Number(item.dataset.index);
            favDragActive = false;
            favDragIndex = null;
            dom.favoriteItems.querySelectorAll(".is-dragging, .drag-over").forEach((n) => n.classList.remove("is-dragging", "drag-over"));
            if (Number.isInteger(from) && Number.isInteger(to) && from !== to) {
                reorderFavorite(from, to, state, dom, favoriteCallbacks);
            }
        });
    }

    updateFavoriteToolbarUI(state, dom);
}
