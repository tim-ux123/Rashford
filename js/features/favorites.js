/**
 * Solara 收藏夹管理模块 (Favorites CRUD, 爱心状态高亮, 批量导入导出)
 */

import { FAVORITE_EXPORT_VERSION, API, DOWNLOAD_ICON_SVG } from "../constants.js";
import { getSongKey, sanitizeImportedSong } from "./playlist.js";
import { showNotification } from "./settings.js";
import { setRadioEnabled } from "./radio.js";
import { songCoverHtml, requestSongCovers } from "./song-cover.js";
import { openBatchDownloadDialog } from "./batch-download.js";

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

/* 一首歌可同时属于多个子分组（folders 数组）；旧数据的单一 folder 字段自动迁移 */
function songFolders(song) {
    if (!song) return [];
    if (Array.isArray(song.folders)) {
        return song.folders.filter((f) => typeof f === "string" && f.trim() && f !== DEFAULT_FOLDER);
    }
    if (typeof song.folder === "string" && song.folder.trim() && song.folder !== DEFAULT_FOLDER) {
        return [song.folder];
    }
    return [];
}

function addSongToFolder(song, folder) {
    const list = songFolders(song);
    if (list.includes(folder)) return false;
    list.push(folder);
    song.folders = list;
    delete song.folder;
    return true;
}

function removeSongFromFolder(song, folder) {
    const list = songFolders(song);
    if (!list.includes(folder)) return false;
    song.folders = list.filter((f) => f !== folder);
    delete song.folder;
    return true;
}

function clearSongFolders(song) {
    song.folders = [];
    delete song.folder;
}

function cloneFavoritesForUndo(favorites) {
    return favorites.map((s) => ({ ...s, folders: songFolders(s) }));
}

/* 当前是否正停留在某个自定义子分组里（「全部」是总收藏视图，不算子分组） */
function isCustomFolderView(state) {
    const active = state && state.activeFavoriteFolder;
    return Boolean(active && active !== "全部" && active !== DEFAULT_FOLDER);
}

/* 当前分组下可见的收藏（保留原始数组下标，播放/删除逻辑不受影响；支持搜索关键词与排序） */
export function getVisibleFavorites(state) {
    const favorites = ensureFavoriteSongsArray(state);
    const active = state.activeFavoriteFolder;
    const keyword = String(state.favoriteSearchKeyword || "").trim().toLowerCase();
    let list = favorites
        .map((song, index) => ({ song, index }))
        .filter(({ song }) => !active || active === "全部" || songFolders(song).includes(active));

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
    // 分组只是「全部收藏」下的子分组：创建后停留在当前视图，方便把歌曲拖进新分组（新收藏仍直接进全部）
    if (!state.activeFavoriteFolder) state.activeFavoriteFolder = "全部";
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已创建分组「${clean}」，可把歌曲拖到分组标签或点「移动到分组」移入`, "success", dom);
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
        const list = songFolders(s);
        if (list.includes(oldName)) {
            s.folders = list.map((f) => (f === oldName ? clean : f));
            delete s.folder;
        }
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
        .filter(({ song }) => songFolders(song).includes(name))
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
        removeSongFromFolder(s, name);
    });
    favSelected.clear();
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`分组「${name}」已删除，组内歌曲仍保留在全部收藏`, "success", dom);
}

export function moveFavoriteToFolder(index, state, dom, callbacks = {}) {
    const song = ensureFavoriteSongsArray(state)[index];
    if (!song) return;
    ensureFavoriteFolders(state);
    const input = prompt(
        `把《${song.name}》加入分组（可属于多个分组；输入名称，不存在会自动新建；输入「全部」= 移出所有分组，仍保留收藏）：\n现有：${state.favoriteFolders.filter((f) => f !== DEFAULT_FOLDER).join("、") || "（暂无自定义分组）"}`,
        ""
    );
    if (!input) return;
    const clean = input.trim().slice(0, 12);
    if (!clean) return;
    if (clean === "全部" || clean === DEFAULT_FOLDER) {
        clearSongFolders(song);
        persistFavorites(state, callbacks);
        renderFavorites(state, dom, callbacks);
        showNotification("已移出所有分组，歌曲仍保留在全部收藏", "success", dom);
        return;
    }
    if (!state.favoriteFolders.includes(clean)) state.favoriteFolders.push(clean);
    if (!addSongToFolder(song, clean)) {
        showNotification(`《${song.name}》已在分组「${clean}」中`, "info", dom);
        return;
    }
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已把《${song.name}》加入分组「${clean}」（不影响其他分组）`, "success", dom);
}

export function renderFavoriteFolderBar(state, dom, callbacks = {}) {
    const bar = document.getElementById("favoriteFolderBar");
    if (!bar) return;
    const folders = ensureFavoriteFolders(state);
    const favorites = ensureFavoriteSongsArray(state);
    const countOf = (name) =>
        name === "全部" ? favorites.length : favorites.filter((s) => songFolders(s).includes(name)).length;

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
        // 拖拽歌曲到分组 chip 上 → 加入该分组（可同属多个分组）；拖到「全部」chip → 移出所有分组（仍保留收藏）
        chip.addEventListener("dragover", (e) => {
            if (!favDragActive) return;
            const target = chip.dataset.folder;
            if (!target) return;
            e.preventDefault();
            try { e.dataTransfer.dropEffect = "move"; } catch (err) {}
            chip.classList.add("drag-over");
        });
        chip.addEventListener("dragleave", () => chip.classList.remove("drag-over"));
        chip.addEventListener("drop", (e) => {
            chip.classList.remove("drag-over");
            if (!favDragActive) return;
            const target = chip.dataset.folder;
            if (!target) return;
            e.preventDefault();
            const from = favDragIndex;
            favDragActive = false;
            favDragIndex = null;
            const song = ensureFavoriteSongsArray(state)[from];
            if (!song) return;
            ensureFavoriteFolders(state);
            if (target === "全部") {
                if (!songFolders(song).length) return;
                clearSongFolders(song);
                persistFavorites(state, callbacks);
                renderFavorites(state, dom, callbacks);
                showNotification("已移出所有分组，歌曲仍保留在全部收藏", "success", dom);
                return;
            }
            if (!state.favoriteFolders.includes(target)) return;
            if (!addSongToFolder(song, target)) return;
            persistFavorites(state, callbacks);
            renderFavorites(state, dom, callbacks);
            showNotification(`已加入分组「${target}」（不影响其他分组）`, "success", dom);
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

    // 主播放台区心 + 底部播放条爱心：同一套"当前歌收藏态"同步逻辑
    [dom.currentFavoriteToggle, dom.pnFavBtn].forEach((btn) => {
        if (!btn) return;
        const currentSong = state.currentSong;
        const key = currentSong ? getSongKey(currentSong) : null;
        const isActive = key && favoriteKeys.has(key);
        btn.disabled = !currentSong;
        btn.setAttribute('aria-disabled', currentSong ? 'false' : 'true');
        btn.classList.toggle('is-active', Boolean(isActive));
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        const label = isActive ? '取消收藏当前歌曲' : '收藏当前歌曲';
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
        const icon = btn.querySelector('i');
        if (icon) {
            icon.classList.toggle('fas', Boolean(isActive));
            icon.classList.toggle('far', !isActive);
            icon.classList.toggle('fa-solid', Boolean(isActive));
            icon.classList.toggle('fa-regular', !isActive);
        }
    });
}

/* 收藏弹窗顶部的「收藏歌单」横排（数据与主页收藏歌单区块共用 rfFavPlaylists） */
const FAV_PL_KEY = "rfFavPlaylists.v1";
let favPlsSelfBound = false;
let favPlsCtx = null;

function renderFavPlaylistStrip(state, dom) {
    const strip = document.getElementById("favPlsStrip");
    if (!strip) return;
    favPlsCtx = { state, dom };
    if (!favPlsSelfBound) {
        favPlsSelfBound = true;
        window.addEventListener("rf:favpls-changed", () => {
            if (favPlsCtx) renderFavPlaylistStrip(favPlsCtx.state, favPlsCtx.dom);
        });
    }
    // 收藏歌单只在「全部」视图展示；切到具体分组时只显示该分组的歌曲
    const active = (state && state.activeFavoriteFolder) || "全部";
    if (active !== "全部") {
        strip.hidden = true;
        strip.innerHTML = "";
        return;
    }
    let list = [];
    try {
        const raw = JSON.parse(localStorage.getItem(FAV_PL_KEY) || "[]");
        if (Array.isArray(raw)) list = raw.filter((p) => p && p.id && p.name);
    } catch (_) { list = []; }
    if (!list.length) {
        strip.hidden = true;
        strip.innerHTML = "";
        return;
    }
    strip.hidden = false;
    strip.innerHTML = `
        <div class="fav-pls-heading"><i class="fas fa-compact-disc"></i>收藏歌单</div>
        <div class="fav-pls-row">${list.map((p, i) => {
            let pic = String(p.cover || "").trim();
            if (pic.startsWith("//")) pic = "https:" + pic;
            const picUrl = /^https?:\/\//i.test(pic) ? (pic.includes("?param=") ? pic : `${pic}?param=200y200`) : "";
            return `<button type="button" class="fav-pls-chip" data-fav-pl="${i}" title="${escAttr(p.name)}">
                <span class="fav-pls-cover">${picUrl ? `<img src="${escAttr(picUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<i class="fas fa-headphones"></i>'}<span class="fav-pls-x" data-fav-pl-x="${i}" title="取消收藏"><i class="fas fa-xmark"></i></span></span>
                <span class="fav-pls-name">${escAttr(p.name)}</span>
            </button>`;
        }).join("")}</div>`;
    if (!strip.dataset.bound) {
        strip.dataset.bound = "1";
        strip.addEventListener("click", (e) => {
            const x = e.target.closest("[data-fav-pl-x]");
            if (x) {
                e.stopPropagation();
                let arr = [];
                try { arr = JSON.parse(localStorage.getItem(FAV_PL_KEY) || "[]"); } catch (_) { arr = []; }
                const removed = arr.splice(Number(x.dataset.favPlX), 1)[0];
                try { localStorage.setItem(FAV_PL_KEY, JSON.stringify(arr)); } catch (_) { /* 存满忽略 */ }
                if (favPlsCtx) renderFavPlaylistStrip(favPlsCtx.state, favPlsCtx.dom);
                showNotification(`已取消收藏《${(removed && removed.name) || ""}》`, "info", dom);
                return;
            }
            const chip = e.target.closest("[data-fav-pl]");
            if (!chip) return;
            let arr = [];
            try { arr = JSON.parse(localStorage.getItem(FAV_PL_KEY) || "[]"); } catch (_) { arr = []; }
            const pl = Array.isArray(arr) ? arr[Number(chip.dataset.favPl)] : null;
            if (!pl || !pl.id) return;
            window.dispatchEvent(new CustomEvent("rf:open-playlist", {
                detail: { id: String(pl.id), name: pl.name, cover: pl.cover || "", playCount: Number(pl.playCount) || 0, trackCount: Number(pl.trackCount) || 0 }
            }));
        });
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
    renderFavPlaylistStrip(state, dom);
    const songsHeading = document.getElementById("favSongsHeading");
    if (songsHeading) songsHeading.textContent = `收藏歌曲（${(state.favoriteSongs || []).length}）`;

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
    const folderView = isCustomFolderView(state);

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
                        : `<button class="fav-wall-remove" type="button" data-fav-wall-remove title="${folderView ? "移出该分组（仍保留在全部收藏）" : "取消收藏"}" aria-label="${folderView ? "移出该分组" : "取消收藏"}"><i class="fas ${folderView ? "fa-folder-minus" : "fa-xmark"}"></i></button>`}
                </div>
                <div class="fav-wall-title">${escAttr(song.name || "未知歌曲")}</div>
                <div class="fav-wall-artist">${escAttr(artistTextOf(song))}</div>
            </div>`;
        }).join("");
        dom.favoriteItems.innerHTML = `<div class="fav-wall">${cardsHtml}</div>`;
        resolveMissingFavoritePics(state, dom);
    } else {
        // 列表视图
        // 列表视图（行原生拖拽排序已停用：它会在 4px 位移时抢走长按拖选手势；排序走右上角排序菜单）
        const canDrag = false;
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
                    ${state.activeFavoriteFolder === "全部" && songFolders(song).length ? `<span class="playlist-item-folder"><i class="fas fa-folder"></i> ${escAttr(songFolders(song).join(" / "))}</span>` : ""}
                    ${favTime ? `<span class="playlist-item-favtime"><i class="far fa-clock"></i> ${favTime}</span>` : ""}
                </div>
                <div class="playlist-item-actions" role="toolbar" aria-label="歌曲操作">
                    <button class="favorite-item-action favorite-item-action--add" type="button" data-favorite-action="add" data-index="${index}" title="添加到播放列表" aria-label="添加到播放列表">
                        <i class="fas fa-plus"></i>
                    </button>
                    <button class="favorite-item-action favorite-item-action--folder" type="button" data-favorite-action="folder" data-index="${index}" title="加入分组（可同属多个分组）" aria-label="加入分组">
                        <i class="fas fa-folder-plus"></i>
                    </button>
                    <button class="favorite-item-action favorite-item-action--download" type="button" data-favorite-action="download" data-index="${index}" title="下载" aria-label="下载">
                        ${DOWNLOAD_ICON_SVG}
                    </button>
                    <button class="favorite-item-action favorite-item-action--remove" type="button" data-favorite-action="remove" data-index="${index}" title="${folderView ? "移出该分组（仍保留在全部收藏）" : "取消收藏"}" aria-label="${folderView ? "移出该分组" : "取消收藏"}">
                        <i class="fas ${folderView ? "fa-folder-minus" : "fa-trash"}"></i>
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

export function removeFavoriteAtIndex(index, state, dom, callbacks = {}, options = {}) {
    const favorites = ensureFavoriteSongsArray(state);
    if (index < 0 || index >= favorites.length) {
        return null;
    }

    // 在自定义子分组里点移除：只把这首歌移出该分组，其他分组与「全部收藏」都不受影响
    const activeFolder = state.activeFavoriteFolder;
    if (options.fromFolderView && isCustomFolderView(state) && songFolders(favorites[index]).includes(activeFolder)) {
        const target = favorites[index];
        const undoSnapshot = cloneFavoritesForUndo(favorites);
        const undoPrevIndex = state.currentFavoriteIndex;
        removeSongFromFolder(target, activeFolder);
        persistFavorites(state, callbacks);
        renderFavorites(state, dom, callbacks);
        showNotification(`已从分组「${activeFolder}」移出，仍保留在全部收藏${songFolders(target).length ? "和其他分组" : ""}`, "success", dom);
        showFavoriteUndo(state, dom, callbacks, undoSnapshot, undoPrevIndex, `已将《${target?.name || "歌曲"}》移出分组「${activeFolder}」`);
        return null;
    }

    const removingSong = favorites[index];
    // 撤销快照：记录删除前的完整收藏与当前下标
    const undoSnapshot = cloneFavoritesForUndo(favorites);
    const undoPrevIndex = state.currentFavoriteIndex;
    const isPlayingFavorites = state.currentList === "favorite";

    const [removed] = favorites.splice(index, 1);

    // 关键：删除收藏只影响收藏列表本身，绝不停掉正在播放的歌曲（音频元素与 currentSong 保持不动）
    if (isPlayingFavorites) {
        const curIdx = Number.isInteger(state.currentFavoriteIndex) ? state.currentFavoriteIndex : -1;
        if (favorites.length === 0) {
            state.currentFavoriteIndex = -1;
        } else if (curIdx === index) {
            // 正在播放的收藏被移除：下标指向“下一首”的前一位，播完当前歌后仍能自然接着播下一首
            state.currentFavoriteIndex = index >= favorites.length ? favorites.length - 1 : index - 1;
        } else if (curIdx > index) {
            state.currentFavoriteIndex = curIdx - 1;
        }
    } else if (state.currentFavoriteIndex > index) {
        state.currentFavoriteIndex--;
    }
    if (favorites.length === 0) {
        state.currentFavoriteIndex = -1;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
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

    // 新增收藏：直接收入「全部歌曲」；分组只是全部收藏下的子集，不影响归属
    ensureFavoriteFolders(state);
    normalizedSong.folders = normalizedSong.folders || [];
    delete normalizedSong.folder;
    normalizedSong.favoritedAt = Date.now(); // 记录收藏时间，供排序与展示
    favorites.push(normalizedSong);
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    renderFavorites(state, dom, callbacks);
    window.__solaraDebugLog?.(`[收藏更新] 新增收藏: ${normalizedSong.name} → 全部歌曲（默认分组）(共 ${favorites.length} 首)`);
    showNotification("已收藏到全部歌曲", "success", dom);
}

/* ---------- 播放队列批量收藏：点按钮进入勾选模式 → 勾歌 → 选分组 → 收藏 ---------- */
let plBatchActive = false;
const plBatchSelected = new Set();
let plBatchBar = null;
let plBatchObserver = null;
let plBatchDrag = null;
let plBatchDragEndedAt = 0;

export function isPlaylistBatchActive() {
    return plBatchActive;
}

function plBatchEnsureChecks(list) {
    list.querySelectorAll(".playlist-item").forEach((item) => {
        if (item.querySelector(".pl-fav-check")) return;
        item.insertAdjacentHTML("beforeend", '<span class="pl-fav-check" aria-hidden="true"><i class="fas fa-check"></i></span>');
        if (plBatchSelected.has(Number(item.dataset.index))) item.classList.add("pl-checked");
    });
}

function plBatchUpdateCount() {
    if (!plBatchBar) return;
    const count = plBatchBar.querySelector(".pl-fav-count");
    if (count) count.textContent = `已选 ${plBatchSelected.size} 首`;
    const confirm = plBatchBar.querySelector(".pl-fav-confirm");
    if (confirm) confirm.disabled = plBatchSelected.size === 0;
}

function plBatchClickCapture(e) {
    const item = e.target.closest(".playlist-item");
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - plBatchDragEndedAt < 300) return;   // 拖选结束跟随的 click 不重演切换
    const idx = Number(item.dataset.index);
    plBatchSetRow(item, !plBatchSelected.has(idx));
}

function plBatchSetRow(item, on) {
    const idx = Number(item.dataset.index);
    if (on) {
        plBatchSelected.add(idx);
        item.classList.add("pl-checked");
    } else {
        plBatchSelected.delete(idx);
        item.classList.remove("pl-checked");
    }
    plBatchUpdateCount();
}

/* 长按拖选：鼠标按住经过行即连续勾选；触屏长按 260ms 抬起后拖到哪选到哪 */
function plBatchDown(e) {
    if (e.button !== 0) return;
    const item = e.target.closest(".playlist-item");
    if (!item || e.target.closest("button")) return;
    const isMouse = (e.pointerType || "mouse") === "mouse";
    plBatchDrag = { item, active: false, last: null, timer: 0, sx: e.clientX, sy: e.clientY, isMouse };
    if (!isMouse) {
        plBatchDrag.timer = setTimeout(() => {
            if (plBatchDrag && !plBatchDrag.active) {
                plBatchDrag.active = true;
                plBatchSetRow(plBatchDrag.item, true);
                plBatchDrag.last = plBatchDrag.item;
                if (navigator.vibrate) navigator.vibrate(10);
            }
        }, 260);
    }
    window.addEventListener("pointermove", plBatchMove);
    window.addEventListener("pointerup", plBatchUp);
    window.addEventListener("pointercancel", plBatchUp);
}

function plBatchMove(e) {
    const d = plBatchDrag;
    if (!d) { cleanupPlBatchMove(); return; }
    if (!d.active) {
        const dx = e.clientX - d.sx;
        const dy = e.clientY - d.sy;
        if (d.isMouse) {
            if (Math.abs(dx) <= 6 && Math.abs(dy) <= 6) return;
            d.active = true;
            plBatchSetRow(d.item, true);
            d.last = d.item;
        } else {
            // 长按计时未完成前已明显移动 → 是滚动不是拖选
            if (Math.abs(dx) > 12 || Math.abs(dy) > 12) {
                if (d.timer) clearTimeout(d.timer);
                plBatchDrag = null;
                cleanupPlBatchMove();
            }
            return;
        }
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const row = el && el.closest ? el.closest(".playlist-item") : null;
    if (row && row !== d.last && ctxList && ctxList.contains(row)) {
        d.last = row;
        plBatchSetRow(row, true);
        if (navigator.vibrate) navigator.vibrate(6);
    }
}

function plBatchUp() {
    cleanupPlBatchMove();
    if (plBatchDrag) {
        if (plBatchDrag.timer) clearTimeout(plBatchDrag.timer);
        if (plBatchDrag.active) plBatchDragEndedAt = Date.now();
    }
    plBatchDrag = null;
}

function cleanupPlBatchMove() {
    window.removeEventListener("pointermove", plBatchMove);
    window.removeEventListener("pointerup", plBatchUp);
    window.removeEventListener("pointercancel", plBatchUp);
}

function plBatchTouchMove(e) {
    if (plBatchDrag && plBatchDrag.active) e.preventDefault();
}

let ctxList = null;

function plBatchDocClick(e) {
    if (!plBatchBar) return;
    if (!e.target.closest(".pl-fav-select")) {
        const opts = plBatchBar.querySelector(".pl-fav-options");
        if (opts) opts.hidden = true;
    }
}

export function togglePlaylistBatchFavorite(state, dom, callbacks = {}) {
    if (plBatchActive) {
        exitPlaylistBatchFavorite(dom);
        return;
    }
    const list = dom.playlistItems;
    if (!list || !Array.isArray(state.playlistSongs) || !state.playlistSongs.length) {
        showNotification("播放队列为空", "warning", dom);
        return;
    }
    plBatchActive = true;
    plBatchSelected.clear();
    plBatchDragEndedAt = 0;
    ctxList = list;
    list.classList.add("pl-fav-batch");
    plBatchEnsureChecks(list);
    if (typeof MutationObserver !== "undefined") {
        plBatchObserver = new MutationObserver(() => plBatchEnsureChecks(list));
        plBatchObserver.observe(list, { childList: true });
    }
    list.addEventListener("click", plBatchClickCapture, true);
    list.addEventListener("pointerdown", plBatchDown);
    list.addEventListener("touchmove", plBatchTouchMove, { passive: false });
    const panel = list.closest(".playlist");
    if (panel) {
        panel.classList.add("pl-fav-batch-panel");
        ensureFavoriteFolders(state);
        const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        const customFolders = (state.favoriteFolders || []).filter((f) => f && f !== DEFAULT_FOLDER);
        plBatchBar = document.createElement("div");
        plBatchBar.className = "pl-fav-bar";
        plBatchBar.innerHTML = `
            <span class="pl-fav-count">已选 0 首</span>
            <div class="pl-fav-select" role="button" tabindex="0" aria-label="选择收藏分组" data-value="">
                <span class="pl-fav-select-label">全部歌曲</span>
                <i class="fas fa-chevron-down" aria-hidden="true"></i>
                <div class="pl-fav-options" hidden>
                    <button type="button" data-value="" class="is-sel">全部歌曲</button>
                    ${customFolders.map((f) => `<button type="button" data-value="${esc(f)}">${esc(f)}</button>`).join("")}
                </div>
            </div>
            <button class="pl-fav-confirm" type="button" disabled>收藏</button>
            <button class="pl-fav-cancel" type="button">取消</button>`;
        panel.appendChild(plBatchBar);
        const sel = plBatchBar.querySelector(".pl-fav-select");
        const opts = plBatchBar.querySelector(".pl-fav-options");
        sel.addEventListener("click", (e) => {
            // 只认选项按钮：选择框自身也带 data-value 属性，必须限定 button，否则点标签会误命中导致弹层打不开
            const opt = e.target.closest("button[data-value]");
            if (opt) {
                sel.dataset.value = opt.dataset.value || "";
                sel.querySelector(".pl-fav-select-label").textContent = opt.textContent.trim();
                opts.querySelectorAll("button").forEach((b) => b.classList.toggle("is-sel", b === opt));
                opts.hidden = true;
                return;
            }
            opts.hidden = !opts.hidden;
        });
        document.addEventListener("click", plBatchDocClick, true);
        plBatchBar.querySelector(".pl-fav-confirm").addEventListener("click", () => confirmPlaylistBatchFavorite(state, dom, callbacks));
        plBatchBar.querySelector(".pl-fav-cancel").addEventListener("click", () => exitPlaylistBatchFavorite(dom));
    }
}

export function exitPlaylistBatchFavorite(dom) {
    plBatchActive = false;
    plBatchSelected.clear();
    if (plBatchDrag && plBatchDrag.timer) clearTimeout(plBatchDrag.timer);
    plBatchDrag = null;
    cleanupPlBatchMove();
    ctxList = null;
    const list = dom.playlistItems;
    if (list) {
        list.classList.remove("pl-fav-batch");
        list.removeEventListener("click", plBatchClickCapture, true);
        list.removeEventListener("pointerdown", plBatchDown);
        list.removeEventListener("touchmove", plBatchTouchMove);
        list.querySelectorAll(".pl-fav-check").forEach((el) => el.remove());
        list.querySelectorAll(".playlist-item.pl-checked").forEach((el) => el.classList.remove("pl-checked"));
        const panel = list.closest(".playlist");
        if (panel) {
            panel.classList.remove("pl-fav-batch-panel");
            panel.querySelectorAll(".pl-fav-bar").forEach((el) => el.remove());
        }
    }
    if (plBatchObserver) { plBatchObserver.disconnect(); plBatchObserver = null; }
    if (plBatchBar) {
        const opts = plBatchBar.querySelector(".pl-fav-options");
        if (opts) opts.hidden = true;
    }
    document.removeEventListener("click", plBatchDocClick, true);
    plBatchBar = null;
}

/* 播放队列长按进筛选：由拖拽排序手势让位调用——开启批量收藏模式、勾选该行并直接起拖选 */
export function enterPlaylistBatchFavoriteDrag(state, dom, callbacks, item) {
    if (!item) return false;
    if (!plBatchActive) togglePlaylistBatchFavorite(state, dom, callbacks);
    if (!plBatchActive) return false;
    plBatchDragEndedAt = 0;
    plBatchSetRow(item, true);
    plBatchDrag = { item, active: true, last: item, timer: 0, sx: 0, sy: 0, isMouse: true };
    window.addEventListener("pointermove", plBatchMove);
    window.addEventListener("pointerup", plBatchUp);
    window.addEventListener("pointercancel", plBatchUp);
    if (navigator.vibrate) navigator.vibrate(12);
    return true;
}

function confirmPlaylistBatchFavorite(state, dom, callbacks) {
    if (!plBatchSelected.size) return;
    const selEl = plBatchBar ? plBatchBar.querySelector(".pl-fav-select") : null;
    const folder = selEl ? (selEl.dataset.value || "") : "";
    const favorites = ensureFavoriteSongsArray(state);
    const byKey = new Map();
    favorites.forEach((f) => { const k = getSongKey(f); if (k && !byKey.has(k)) byKey.set(k, f); });
    let added = 0;
    let grouped = 0;
    (state.playlistSongs || []).forEach((song, i) => {
        if (!plBatchSelected.has(i)) return;
        const normalized = sanitizeImportedSong(song) || { ...song };
        const key = getSongKey(normalized);
        if (!key) return;
        const hit = byKey.get(key);
        if (hit) {
            if (folder && addSongToFolder(hit, folder)) grouped++;
            return;
        }
        normalized.folders = folder ? [folder] : [];
        delete normalized.folder;
        normalized.favoritedAt = Date.now();
        favorites.push(normalized);
        byKey.set(key, normalized);
        added++;
    });
    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    renderFavorites(state, dom, callbacks);
    if (typeof callbacks.updateFavoriteIcons === "function") callbacks.updateFavoriteIcons();
    exitPlaylistBatchFavorite(dom);
    const parts = [];
    if (added) parts.push(`新增收藏 ${added} 首`);
    if (grouped) parts.push(`${grouped} 首已在收藏中并入组`);
    if (!parts.length) parts.push("所选歌曲已全部在收藏里");
    showNotification(`❤️ ${folder ? `收藏到「${folder}」：` : ""}${parts.join("，")}`, (added || grouped) ? "success" : "info", dom);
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

    // 在自定义子分组里点「清空」：只把歌曲移出该分组（其他分组与全部收藏都不受影响）
    if (isCustomFolderView(state)) {
        const activeFolder = state.activeFavoriteFolder;
        const targets = favorites.filter((s) => songFolders(s).includes(activeFolder));
        if (!targets.length) return;
        const snapshot = cloneFavoritesForUndo(favorites);
        const prevIndex = state.currentFavoriteIndex;
        targets.forEach((s) => { removeSongFromFolder(s, activeFolder); });
        favSelected.clear();
        persistFavorites(state, callbacks);
        renderFavorites(state, dom, callbacks);
        showNotification(`已清空分组「${activeFolder}」，歌曲仍保留在全部收藏`, "success", dom);
        showFavoriteUndo(state, dom, callbacks, snapshot, prevIndex, `已清空分组「${activeFolder}」`);
        return;
    }

    // 清空全部收藏同样只清空收藏列表，正在播放的歌曲继续播放，不打断
    const snapshot = cloneFavoritesForUndo(favorites);
    const prevIndex = state.currentFavoriteIndex;
    state.favoriteSongs = [];
    state.currentFavoriteIndex = -1;
    state.favoritePlaybackTime = 0;
    state.favoriteLastSavedPlaybackTime = 0;
    favSelected.clear();

    if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    renderFavorites(state, dom, callbacks);
    if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
    showNotification("已清空收藏列表", "success", dom);
    showFavoriteUndo(state, dom, callbacks, snapshot, prevIndex, "已清空收藏列表");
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
    // 子分组视图下，批量删除/清空按钮语义变为「移出分组」（歌曲仍保留在全部收藏）
    const inFolderView = isCustomFolderView(state);
    const batchDeleteBtn = document.getElementById("favBatchDeleteBtn");
    if (batchDeleteBtn) {
        batchDeleteBtn.textContent = inFolderView ? "移出分组" : "删除";
        const tip = inFolderView ? "把所选歌曲移出当前分组，仍保留在全部收藏" : "取消收藏所选歌曲";
        batchDeleteBtn.title = tip;
        batchDeleteBtn.setAttribute("aria-label", tip);
    }
    const clearTip = inFolderView ? "清空当前分组（歌曲仍保留在全部收藏）" : "清空收藏列表";
    [dom.clearFavoritesBtn, dom.mobileClearFavoritesBtn].forEach((btn) => {
        if (!btn) return;
        btn.title = clearTip;
        btn.setAttribute("aria-label", clearTip);
    });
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

/* ─── 收藏拖选：与播放队列批量收藏完全同款手势——鼠标按住移动 6px 即起连续勾选（无需长按）；触屏长按 260ms 后拖到哪选到哪 ─── */
let favDragSel = null;
let favDragEndedAt = 0;

function favSetRowSelected(state, dom, item, on) {
    const idx = Number(item.dataset.index);
    if (!Number.isInteger(idx) || idx < 0) return;
    if (on === favSelected.has(idx)) return;
    toggleFavoriteSelection(idx, state, dom);
}

export function bindFavoritesDragSelect(state, dom) {
    const list = dom.favoriteItems;
    if (!list || list.dataset.dragSel === "1") return;
    list.dataset.dragSel = "1";

    const cleanupMove = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
    };
    const activate = (row) => {
        favDragSel.active = true;
        list.classList.add("fav-drag-on");
        if (!favBatchMode) {
            // 自动进入批量管理模式（会重渲染列表，需按 data-index 重新找行）
            const idx = Number(row.dataset.index);
            setFavoriteBatchMode(true, state, dom, favoriteCallbacks);
            const fresh = list.querySelector(`.playlist-item[data-index="${idx}"]`);
            if (fresh) favSetRowSelected(state, dom, fresh, true);
            favDragSel.last = fresh || null;
        } else {
            favSetRowSelected(state, dom, row, true);
            favDragSel.last = row;
        }
        if (navigator.vibrate) navigator.vibrate(10);
    };
    const cancel = () => {
        if (favDragSel && favDragSel.timer) clearTimeout(favDragSel.timer);
        favDragSel = null;
        cleanupMove();
    };
    const onMove = (e) => {
        const d = favDragSel;
        if (!d) { cleanupMove(); return; }
        if (!d.active) {
            const dx = e.clientX - d.sx;
            const dy = e.clientY - d.sy;
            if (d.isMouse) {
                // 鼠标：移动超 6px 直接起拖选（与播放队列一致，不需要长按）
                if (Math.abs(dx) <= 6 && Math.abs(dy) <= 6) return;
                activate(d.row);
            } else if (Math.abs(dx) > 12 || Math.abs(dy) > 12) {
                // 触屏长按计时未完成前已明显移动 → 是滚动不是拖选
                cancel();
            }
            return;
        }
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const row = el && el.closest ? el.closest(".playlist-item") : null;
        if (row && row !== d.last && list.contains(row)) {
            d.last = row;
            favSetRowSelected(state, dom, row, true);
            if (navigator.vibrate) navigator.vibrate(6);
        }
    };
    const onUp = () => {
        cleanupMove();
        list.classList.remove("fav-drag-on");
        if (favDragSel) {
            if (favDragSel.timer) clearTimeout(favDragSel.timer);
            if (favDragSel.active) favDragEndedAt = Date.now();
        }
        favDragSel = null;
    };
    list.addEventListener("touchmove", (e) => { if (favDragSel && favDragSel.active) e.preventDefault(); }, { passive: false });
    list.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const row = e.target.closest(".playlist-item");
        if (!row || e.target.closest("button")) return;
        const isMouse = (e.pointerType || "mouse") === "mouse";
        favDragSel = { row, active: false, last: null, timer: 0, sx: e.clientX, sy: e.clientY, isMouse };
        if (!isMouse) {
            favDragSel.timer = setTimeout(() => {
                if (favDragSel && !favDragSel.active) activate(favDragSel.row);
            }, 260);
        }
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });
}

export function isFavDragJustEnded() {
    return Date.now() - favDragEndedAt < 300;
}

export function toggleFavoriteSelection(index, state, dom, callbacks = {}) {    const i = Number(index);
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
    const input = prompt(`把 ${indices.length} 首加入分组（可同属多个分组；输入名称，不存在会自动新建；输入「全部」= 移出所有分组）：\n现有：${state.favoriteFolders.filter((f) => f !== DEFAULT_FOLDER).join("、") || "（暂无自定义分组）"}`, currentFolder);
    if (!input) return;
    const clean = input.trim().slice(0, 12);
    if (!clean) return;
    if (clean === "全部" || clean === DEFAULT_FOLDER) {
        indices.forEach((i) => { clearSongFolders(favorites[i]); });
        favSelected.clear();
        persistFavorites(state, callbacks);
        renderFavorites(state, dom, callbacks);
        showNotification(`已将 ${indices.length} 首移出所有分组，歌曲仍保留在全部收藏`, "success", dom);
        return;
    }
    if (!state.favoriteFolders.includes(clean)) state.favoriteFolders.push(clean);
    let added = 0;
    indices.forEach((i) => { if (addSongToFolder(favorites[i], clean)) added++; });
    favSelected.clear();
    persistFavorites(state, callbacks);
    renderFavorites(state, dom, callbacks);
    showNotification(`已将 ${added} 首加入分组「${clean}」（不影响其他分组）${added < indices.length ? `，${indices.length - added} 首已在该组` : ""}`, "success", dom);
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

    // 在自定义子分组里批量移除：只移出该分组，其他分组与「全部歌曲」都不受影响
    const activeFolder = state.activeFavoriteFolder;
    if (options.fromFolderView && isCustomFolderView(state)) {
        const targets = unique.map((i) => favorites[i]).filter((s) => s && songFolders(s).includes(activeFolder));
        if (targets.length) {
            const undoSnapshot = cloneFavoritesForUndo(favorites);
            const undoPrevIndex = state.currentFavoriteIndex;
            targets.forEach((s) => { removeSongFromFolder(s, activeFolder); });
            favSelected.clear();
            persistFavorites(state, callbacks);
            renderFavorites(state, dom, callbacks);
            if (typeof callbacks.updatePlayModeUI === "function") callbacks.updatePlayModeUI();
            showNotification(`已将 ${targets.length} 首歌曲移出分组「${activeFolder}」，仍保留在全部收藏`, "success", dom);
            showFavoriteUndo(state, dom, callbacks, undoSnapshot, undoPrevIndex, `已移出分组「${activeFolder}」的 ${targets.length} 首歌曲`);
            return 0;
        }
    }

    const snapshot = cloneFavoritesForUndo(favorites);
    const prevIndex = state.currentFavoriteIndex;
    const isPlayingFavorites = state.currentList === "favorite";
    const curIdx = Number.isInteger(state.currentFavoriteIndex) ? state.currentFavoriteIndex : -1;
    const removedBeforeCur = isPlayingFavorites && curIdx >= 0 ? unique.filter((i) => i < curIdx).length : 0;
    const curRemoved = isPlayingFavorites && unique.includes(curIdx);

    for (let k = unique.length - 1; k >= 0; k--) {
        favorites.splice(unique[k], 1);
    }

    // 删除/移除收藏只改收藏列表，绝不停掉正在播放的歌曲
    if (isPlayingFavorites) {
        if (favorites.length === 0) {
            state.currentFavoriteIndex = -1;
        } else if (curRemoved) {
            const nextPos = curIdx - removedBeforeCur;
            state.currentFavoriteIndex = nextPos < favorites.length ? nextPos - 1 : favorites.length - 1;
        } else if (curIdx >= 0) {
            state.currentFavoriteIndex = Math.min(favorites.length - 1, Math.max(0, curIdx - removedBeforeCur));
        }
    } else if (state.currentFavoriteIndex >= 0) {
        const removedBefore = unique.filter((i) => i < state.currentFavoriteIndex).length;
        state.currentFavoriteIndex = favorites.length
            ? Math.min(favorites.length - 1, Math.max(0, state.currentFavoriteIndex - removedBefore))
            : -1;
    }
    if (favorites.length === 0) {
        state.currentFavoriteIndex = -1;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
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
                  ? `<button type="button" class="fav-modal-btn ghost" data-choice="move">仅删除分组（歌曲保留在全部收藏）</button>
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

/* 向当前收藏分组添加歌曲：只能从「全部收藏」里已经点过爱心的歌曲中选择，不会把未收藏的歌塞进收藏 */
function openAddSongsToFolderModal(state, dom, callbacks = {}) {
    const folder = state.activeFavoriteFolder;
    if (!folder || folder === "全部") {
        showNotification("请先点选一个收藏分组，再添加歌曲", "info", dom);
        return;
    }
    ensureFavoriteFolders(state);
    if (!state.favoriteFolders.includes(folder)) state.favoriteFolders.push(folder);
    const favorites = ensureFavoriteSongsArray(state);
    const candidates = favorites.filter((s) => !songFolders(s).includes(folder));

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay fav-dialog-overlay";
    overlay.innerHTML = `
      <div class="modal-content fav-dialog-content fav-add-songs-modal" role="dialog" aria-modal="true" aria-label="添加歌曲到分组">
        <div class="fav-add-header">
          <div>
            <div class="fav-dialog-title">从全部收藏添加到「${escAttr(folder)}」</div>
            <div class="fav-dialog-desc">只能从已收藏（点过爱心）的歌曲里选；未点过爱心的歌不会出现在这里</div>
          </div>
          <button type="button" class="fav-add-close" data-add-close aria-label="关闭">
            <svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="fav-add-search">
          <input type="search" class="fav-add-search-input" placeholder="在已收藏的歌曲里搜索歌名 / 歌手" autocomplete="off">
        </div>
        <div class="fav-add-list"></div>
        <div class="fav-add-footer">
          <span class="fav-add-count">已选 0 首</span>
          <div class="fav-modal-actions-row">
            <button type="button" class="fav-modal-btn ghost" data-add-close>取消</button>
            <button type="button" class="fav-modal-btn primary" data-add-confirm disabled>加入分组</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const listEl = overlay.querySelector(".fav-add-list");
    const searchInput = overlay.querySelector(".fav-add-search-input");
    const countEl = overlay.querySelector(".fav-add-count");
    const confirmBtn = overlay.querySelector("[data-add-confirm]");
    const selected = new Map();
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

    const renderRows = () => {
        const kw = searchInput.value.trim().toLowerCase();
        const shown = candidates.filter((song) => {
            if (!kw) return true;
            const artist = Array.isArray(song.artist) ? song.artist.join(" ") : (song.artist || "");
            return `${song.name || ""} ${artist} ${song.album || ""}`.toLowerCase().includes(kw);
        });
        listEl.innerHTML = "";
        if (!candidates.length) {
            listEl.innerHTML = `<div class="fav-add-empty">全部收藏里没有其他歌曲可以加入了，先去点爱心收藏更多歌吧</div>`;
            syncCount();
            return;
        }
        if (!shown.length) {
            listEl.innerHTML = `<div class="fav-add-empty">没有找到匹配的已收藏歌曲</div>`;
            syncCount();
            return;
        }
        shown.forEach((song) => {
            const key = keyOf(song);
            const row = document.createElement("div");
            row.className = "fav-add-row" + (selected.has(key) ? " is-selected" : "");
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
            const cur = songFolders(song);
            sub.textContent = `${artist}${cur.length ? ` · 已在「${cur.join("、")}」` : " · 当前未分组"}`;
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
        requestSongCovers(shown);
        updateRowStates();
        syncCount();
    };

    searchInput.addEventListener("input", renderRows);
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
    });

    confirmBtn.addEventListener("click", () => {
        const all = ensureFavoriteSongsArray(state);
        let moved = 0;
        let skipped = 0;
        selected.forEach((song) => {
            const key = keyOf(song);
            const existing = all.find((f) => getSongKey(f) === key);
            if (!existing || !addSongToFolder(existing, folder)) { skipped++; return; }
            moved++;
        });
        if (moved > 0) {
            if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
            else if (typeof window.__rashfordSaveFavorites === "function") window.__rashfordSaveFavorites();
            renderFavorites(state, dom, callbacks);
            const skipHint = skipped > 0 ? `（${skipped} 首已在当前分组）` : "";
            showNotification(`已将 ${moved} 首已收藏歌曲加入分组「${folder}」${skipHint}`, "success", dom);
        } else {
            showNotification("所选歌曲已在当前分组中", "info", dom);
        }
        close();
    });

    document.addEventListener("keydown", onKey);
    renderRows();
    requestAnimationFrame(() => overlay.classList.add("show"));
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
    state.favoriteSongs = snapshot.map((s) => ({ ...s, folders: songFolders(s) }));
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
                fromFolderView: true,
                message: `已删除 ${favSelected.size} 首收藏`,
            });
        });
    }
    if (batchMoveBtn) batchMoveBtn.addEventListener("click", () => batchMoveSelected(state, dom, favoriteCallbacks));
    if (batchAddBtn) batchAddBtn.addEventListener("click", () => batchAddSelectedToPlaylist(state, dom, favoriteCallbacks));
    const batchDownloadBtn = document.getElementById("favBatchDownloadBtn");
    if (batchDownloadBtn) batchDownloadBtn.addEventListener("click", () => batchDownloadSelected(state, dom));
    if (batchExitBtn) batchExitBtn.addEventListener("click", () => setFavoriteBatchMode(false, state, dom, favoriteCallbacks));

    function batchDownloadSelected(st, dm) {
        if (!favSelected.size) {
            showNotification("请先勾选要下载的歌曲", "info", dm);
            return;
        }
        const songs = Array.from(favSelected)
            .sort((a, b) => a - b)
            .map((i) => (st.favoriteSongs || [])[i])
            .filter((s) => s && s.name);
        if (!songs.length) {
            showNotification("选中的歌曲无法下载", "warning", dm);
            return;
        }
        openBatchDownloadDialog(songs, dm, "each", st.playbackQuality || "320");
    }

    if (dom.favoriteItems) {
        // 封面墙卡片点击 / 取消收藏
        dom.favoriteItems.addEventListener("click", (e) => {
            const card = e.target.closest(".fav-wall-card");
            if (!card) return;
            const index = Number(card.dataset.index);
            e.stopPropagation();
            if (e.target.closest("[data-fav-wall-remove]")) {
                removeFavoriteAtIndex(index, state, dom, favoriteCallbacks, { fromFolderView: true });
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
