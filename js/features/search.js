/**
 * Solara 搜索模块 (多音源搜索、分页无限加载、批量操作多选框、批量导入歌单/收藏)
 */

import { API, normalizeSource, LAST_SEARCH_STATE_STORAGE_KEY, DOWNLOAD_ICON_SVG } from "../constants.js";
import { safeSetLocalStorage, safeGetLocalStorage, cloneSearchResults, sanitizeStoredSearchState } from "../core/storage.js";
import { getSongKey, sanitizeImportedSong } from "./playlist.js";
import { ensureFavoriteSongsArray } from "./favorites.js";
import { showNotification } from "./settings.js";

const SEARCH_BUTTON_HTML = '<svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg><span>搜索</span>';

// 实时搜索（边输入边搜）控制：递增序号丢弃过期响应 + AbortController 取消在途请求
let searchRequestSeq = 0;
let searchAbortController = null;

export function cancelActiveSearch() {
    searchRequestSeq++;
    if (searchAbortController) {
        try { searchAbortController.abort(); } catch (e) { /* ignore */ }
        searchAbortController = null;
    }
}

let importSelectedMenuOutsideHandler = null;

export function ensureSelectedSearchResultsSet(state) {
    if (!(state.selectedSearchResults instanceof Set)) {
        state.selectedSearchResults = new Set();
    }
    return state.selectedSearchResults;
}

export function toggleSearchMode(enable, state, dom) {
    state.isSearchMode = enable;
    if (enable) {
        dom.container.classList.add("search-mode");
    } else {
        dom.container.classList.remove("search-mode");
    }
}

export function showSearchResults(state, dom) {
    toggleSearchMode(true, state, dom);
    dom.searchResults.classList.add("show");
    dom.searchResults.removeAttribute("hidden");
    dom.searchResults.setAttribute("aria-hidden", "false");
}

export function hideSearchResults(state, dom) {
    toggleSearchMode(false, state, dom);
    dom.searchResults.classList.remove("show");
    dom.searchResults.setAttribute("hidden", "");
    dom.searchResults.setAttribute("aria-hidden", "true");
}

export function restoreLastSearchResults(state, dom, callbacks = {}, options = {}) {
    const raw = safeGetLocalStorage(LAST_SEARCH_STATE_STORAGE_KEY);
    if (!raw) return false;
    try {
        const data = JSON.parse(raw);
        const restored = sanitizeStoredSearchState(data, state.searchSource);
        if (!restored || !Array.isArray(restored.results) || restored.results.length === 0) {
            return false;
        }

        state.searchKeyword = restored.keyword || "";
        state.searchSource = restored.source || state.searchSource;
        state.searchPage = restored.page || 1;
        state.hasMoreResults = Boolean(restored.hasMore);
        state.searchResults = restored.results;
        state.renderedSearchCount = 0;

        if (dom.searchInput && restored.keyword) {
            dom.searchInput.value = restored.keyword;
            if (dom.searchClearBtn) {
                dom.searchClearBtn.style.display = "flex";
            }
        }

        displaySearchResults(restored.results, {
            reset: true,
            totalCount: restored.results.length
        }, state, dom, callbacks);

        // 如果未指定展开视图（例如页面启动静默数据恢复），绝不切换到 search-mode 隐藏封面主舞台
        const shouldShowView = options.showView !== false;
        if (shouldShowView) {
            showSearchResults(state, dom);
        } else {
            hideSearchResults(state, dom);
        }
        return true;
    } catch (e) {
        console.warn("恢复上次搜索结果失败:", e);
        return false;
    }
}

export function applySelectionStateToElement(item, isSelected) {
    if (!item) {
        return;
    }
    item.classList.toggle("selected", Boolean(isSelected));
    const toggle = item.querySelector(".search-result-select");
    if (toggle) {
        toggle.setAttribute("aria-pressed", isSelected ? "true" : "false");
        toggle.setAttribute("aria-label", isSelected ? "取消选择" : "选择歌曲");
    }
}

export function updateSearchResultSelectionUI(index, state, dom) {
    const container = dom.searchResultsList || dom.searchResults;
    if (!container) {
        return;
    }
    const numericIndex = Number(index);
    const item = container.querySelector(`.search-result-item[data-index="${numericIndex}"]`);
    ensureSelectedSearchResultsSet(state);
    applySelectionStateToElement(item, state.selectedSearchResults.has(numericIndex));
}

export function closeImportSelectedMenu(dom) {
    if (!dom.importSelectedMenu || !dom.importSelectedBtn) {
        return;
    }
    if (!dom.importSelectedMenu.hasAttribute("hidden")) {
        dom.importSelectedMenu.setAttribute("hidden", "");
        dom.importSelectedBtn.setAttribute("aria-expanded", "false");
    }
    if (importSelectedMenuOutsideHandler) {
        document.removeEventListener("click", importSelectedMenuOutsideHandler);
        importSelectedMenuOutsideHandler = null;
    }
}

export function openImportSelectedMenu(dom) {
    if (!dom.importSelectedMenu || !dom.importSelectedBtn || dom.importSelectedBtn.disabled) {
        return;
    }
    dom.importSelectedMenu.removeAttribute("hidden");
    dom.importSelectedBtn.setAttribute("aria-expanded", "true");
    if (importSelectedMenuOutsideHandler) {
        document.removeEventListener("click", importSelectedMenuOutsideHandler);
    }
    importSelectedMenuOutsideHandler = (event) => {
        if (!dom.importSelectedMenu || !dom.importSelectedBtn) {
            return;
        }
        if (dom.importSelectedMenu.contains(event.target) || dom.importSelectedBtn.contains(event.target)) {
            return;
        }
        closeImportSelectedMenu(dom);
    };
    window.requestAnimationFrame(() => {
        document.addEventListener("click", importSelectedMenuOutsideHandler);
    });
}

export function updateSelectAllMenuItem(state, dom) {
    const item = dom.selectAllResultsItem;
    if (!item) {
        return;
    }
    const total = Array.isArray(state.searchResults) ? state.searchResults.length : 0;
    const allSelected = areAllSearchResultsSelected(state);

    item.disabled = total === 0;
    item.setAttribute("aria-disabled", total === 0 ? "true" : "false");
    item.classList.toggle("is-active", allSelected);

    const label = dom.selectAllResultsItemLabel;
    if (label) {
        label.textContent = allSelected ? "取消全选" : "全选当前结果";
    }

    const badge = dom.selectAllShortcutBadge;
    if (badge) {
        const isMac = typeof navigator !== "undefined" && /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform || navigator.userAgent);
        badge.textContent = isMac ? "⌘A" : "Ctrl+A";
    }
}

export function updateImportSelectedButton(state, dom) {
    ensureSelectedSearchResultsSet(state);
    const count = state.selectedSearchResults.size;
    const total = Array.isArray(state.searchResults) ? state.searchResults.length : 0;

    const toolbar = dom.importSelectedBtn ? dom.importSelectedBtn.closest(".search-results-toolbar") : null;
    if (toolbar) {
        toolbar.classList.toggle("has-selected", count > 0);
        toolbar.classList.toggle("has-results", total > 0);
    }

    updateSelectAllMenuItem(state, dom);

    const button = dom.importSelectedBtn;
    if (!button) {
        return;
    }

    // 只要当前存在搜索结果，就允许打开批量导入与全选操作菜单
    button.disabled = total === 0;
    button.setAttribute("aria-disabled", total === 0 ? "true" : "false");

    const countLabel = dom.importSelectedCount;
    if (countLabel) {
        countLabel.textContent = count > 0 ? `(${count})` : "";
    }
    const label = count > 0 ? `导入已选 (${count})` : "导入已选";
    button.title = label;
    button.setAttribute("aria-label", count > 0 ? `导入已选 ${count} 首歌曲` : "导入已选");
}

export function toggleSearchResultSelection(index, state, dom) {
    const numericIndex = Number(index);
    if (!Number.isInteger(numericIndex) || numericIndex < 0) {
        return;
    }
    ensureSelectedSearchResultsSet(state);
    if (state.selectedSearchResults.has(numericIndex)) {
        state.selectedSearchResults.delete(numericIndex);
    } else {
        state.selectedSearchResults.add(numericIndex);
    }
    updateSearchResultSelectionUI(numericIndex, state, dom);
    updateImportSelectedButton(state, dom);
}

export function resetSelectedSearchResults(state, dom) {
    ensureSelectedSearchResultsSet(state);
    if (state.selectedSearchResults.size === 0) {
        updateImportSelectedButton(state, dom);
        return;
    }
    const indices = Array.from(state.selectedSearchResults);
    state.selectedSearchResults.clear();
    indices.forEach(idx => updateSearchResultSelectionUI(idx, state, dom));
    updateImportSelectedButton(state, dom);
}

/**
 * 将当前已渲染搜索结果项的选中态与 selectedSearchResults 集合对齐
 */
export function syncRenderedSearchResultSelectionUI(state, dom) {
    const container = dom.searchResultsList || dom.searchResults;
    if (!container) {
        return;
    }
    ensureSelectedSearchResultsSet(state);
    container.querySelectorAll(".search-result-item").forEach((item) => {
        const index = Number(item.dataset.index);
        if (!Number.isInteger(index) || index < 0) {
            return;
        }
        applySelectionStateToElement(item, state.selectedSearchResults.has(index));
    });
}

export function areAllSearchResultsSelected(state) {
    const total = Array.isArray(state.searchResults) ? state.searchResults.length : 0;
    return total > 0 && ensureSelectedSearchResultsSet(state).size >= total;
}

export function selectAllSearchResults(state, dom) {
    if (!Array.isArray(state.searchResults) || state.searchResults.length === 0) {
        return;
    }
    const selected = ensureSelectedSearchResultsSet(state);
    selected.clear();
    for (let i = 0; i < state.searchResults.length; i++) {
        selected.add(i);
    }
    syncRenderedSearchResultSelectionUI(state, dom);
    updateImportSelectedButton(state, dom);
}

export function toggleSelectAllSearchResults(state, dom) {
    if (areAllSearchResultsSelected(state)) {
        resetSelectedSearchResults(state, dom);
    } else {
        selectAllSearchResults(state, dom);
    }
}

// ── 搜索历史（本地保存最近 10 条）─────────────────────────────────────────────
const SEARCH_HISTORY_STORAGE_KEY = "rashfordSearchHistory";

export function getSearchHistory() {
    try {
        const raw = localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY);
        const list = JSON.parse(raw || "[]");
        return Array.isArray(list) ? list.filter((k) => typeof k === "string" && k.trim()).slice(0, 10) : [];
    } catch (e) {
        return [];
    }
}

export function addSearchHistory(keyword) {
    const kw = String(keyword || "").trim();
    if (!kw) return;
    const list = getSearchHistory().filter((k) => k !== kw);
    list.unshift(kw);
    try {
        localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, 10)));
    } catch (e) { /* 忽略存储异常 */ }
}

export function clearSearchHistory() {
    try {
        localStorage.removeItem(SEARCH_HISTORY_STORAGE_KEY);
    } catch (e) { /* 忽略 */ }
}

function escapeHtmlText(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
}

// 关键词高亮：原文按关键词切分，逐段转义后用 <mark> 包裹匹配片段（防 XSS）
function highlightKeyword(text, keyword) {
    const src = String(text == null ? "" : text);
    const kw = String(keyword || "").trim();
    if (!kw) return escapeHtmlText(src);
    const words = kw.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!words.length) return escapeHtmlText(src);
    let re;
    try {
        re = new RegExp(`(${words.join("|")})`, "gi");
    } catch (e) {
        return escapeHtmlText(src);
    }
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        out += escapeHtmlText(src.slice(last, m.index));
        out += `<mark class="search-highlight">${escapeHtmlText(m[0])}</mark>`;
        last = m.index + m[0].length;
    }
    out += escapeHtmlText(src.slice(last));
    return out;
}

function formatDurationText(ms) {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (!sec) return "";
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
}

export function persistLastSearchState(state) {
    const payload = {
        keyword: state.searchKeyword,
        source: state.searchSource,
        page: state.searchPage,
        hasMore: state.hasMoreResults,
        results: cloneSearchResults(state.searchResults),
    };
    safeSetLocalStorage(LAST_SEARCH_STATE_STORAGE_KEY, JSON.stringify(payload));
}

export function createSearchResultItem(song, index, state, dom, callbacks = {}) {
    const item = document.createElement("div");
    item.className = "search-result-item";
    item.dataset.index = String(index);

    const selectionToggle = document.createElement("button");
    selectionToggle.className = "search-result-select";
    selectionToggle.type = "button";
    selectionToggle.title = "选择（用于导入）";
    selectionToggle.innerHTML = '<i class="fas fa-check"></i>';
    selectionToggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleSearchResultSelection(index, state, dom);
    });

    // 专辑封面缩略图（有直链用图片，无直链显示音符占位）
    const cover = document.createElement("div");
    cover.className = "search-result-cover";
    const rawPic = typeof song.pic === "string" ? song.pic.trim() : "";
    const coverUrl = rawPic
        ? (rawPic.startsWith("//") ? `https:${rawPic}` : rawPic)
        : "";
    if (/^https?:\/\//i.test(coverUrl)) {
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.src = coverUrl.includes("?param=") ? coverUrl : `${coverUrl}?param=120y120`;
        img.addEventListener("error", () => {
            img.remove();
            cover.innerHTML = '<i class="fas fa-music"></i>';
        }, { once: true });
        cover.appendChild(img);
    } else {
        cover.innerHTML = '<i class="fas fa-music"></i>';
    }

    const keyword = state.searchKeyword || "";
    const info = document.createElement("div");
    info.className = "search-result-info";

    const title = document.createElement("div");
    title.className = "search-result-title";
    const tagHtml = song.byArtist ? '<span class="search-result-tag">歌手热门</span>' : "";
    title.innerHTML = `${highlightKeyword(song.name || "未知歌曲", keyword)}${tagHtml}`;

    const artist = document.createElement("div");
    artist.className = "search-result-artist";
    const artistName = Array.isArray(song.artist)
        ? song.artist.join(', ')
        : (song.artist || "未知艺术家");
    const albumText = song.album ? ` - ${song.album}` : "";
    artist.innerHTML = highlightKeyword(`${artistName}${albumText}`, keyword);

    info.appendChild(title);
    info.appendChild(artist);

    // 歌曲时长
    const durationText = formatDurationText(song.duration);
    const durationEl = document.createElement("span");
    durationEl.className = "search-result-duration";
    durationEl.textContent = durationText;

    const actions = document.createElement("div");
    actions.className = "search-result-actions";

    const favoriteButton = document.createElement("button");
    favoriteButton.className = "action-btn favorite favorite-toggle";
    favoriteButton.type = "button";
    favoriteButton.title = "收藏";
    favoriteButton.dataset.favoriteKey = getSongKey(song) || `search-${index}`;
    favoriteButton.innerHTML = '<i class="far fa-heart"></i>';
    favoriteButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (typeof callbacks.toggleFavorite === "function") callbacks.toggleFavorite(song);
    });

    const playButton = document.createElement("button");
    playButton.className = "action-btn play";
    playButton.type = "button";
    playButton.title = "播放";
    playButton.innerHTML = '<i class="fas fa-play"></i>';
    playButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (typeof callbacks.playSearchResult === "function") callbacks.playSearchResult(index);
    });

    const downloadButton = document.createElement("button");
    downloadButton.className = "action-btn download";
    downloadButton.type = "button";
    downloadButton.title = "下载";
    downloadButton.innerHTML = DOWNLOAD_ICON_SVG;
    downloadButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (typeof callbacks.showQualityMenu === "function") callbacks.showQualityMenu(event, index, "search");
    });

    actions.appendChild(favoriteButton);
    actions.appendChild(playButton);
    actions.appendChild(downloadButton);

    item.appendChild(selectionToggle);
    item.appendChild(cover);
    item.appendChild(info);
    if (durationText) item.appendChild(durationEl);
    item.appendChild(actions);

    applySelectionStateToElement(item, state.selectedSearchResults.has(index));

    // 单击整行直接播放；勾选用于导入请点左侧圆圈
    item.addEventListener("click", (event) => {
        if (event.target.closest(".search-result-actions") || event.target.closest(".search-result-select")) {
            return;
        }
        if (typeof callbacks.playSearchResult === "function") {
            callbacks.playSearchResult(index);
        } else {
            toggleSearchResultSelection(index, state, dom);
        }
    });

    return item;
}

export function displaySearchResults(results, options = {}, state, dom, callbacks = {}) {
    const { reset = false, totalCount = results.length } = options;
    const listContainer = dom.searchResultsList || dom.searchResults;
    if (!listContainer) return;

    if (reset) {
        listContainer.innerHTML = "";
        state.renderedSearchCount = 0;
    }

    const startIndex = state.renderedSearchCount;
    results.forEach((song, idx) => {
        const item = createSearchResultItem(song, startIndex + idx, state, dom, callbacks);
        listContainer.appendChild(item);
    });

    state.renderedSearchCount += results.length;

    let loadMoreBtn = document.getElementById("loadMoreBtn");
    if (!loadMoreBtn && state.hasMoreResults) {
        loadMoreBtn = document.createElement("button");
        loadMoreBtn.id = "loadMoreBtn";
        loadMoreBtn.className = "load-more-btn";
        loadMoreBtn.type = "button";
        loadMoreBtn.innerHTML = '<svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>加载更多</span>';
        loadMoreBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            loadMoreResults(state, dom, callbacks, callbacks?.debugLog);
        });
        listContainer.appendChild(loadMoreBtn);
    } else if (loadMoreBtn && !state.hasMoreResults) {
        loadMoreBtn.remove();
    } else if (loadMoreBtn) {
        listContainer.appendChild(loadMoreBtn);
    }

    if (typeof callbacks.updateFavoriteIcons === "function") {
        callbacks.updateFavoriteIcons();
    }

    // 结果数量变化后刷新批量操作栏（全选按钮可用性 / 导入已选计数）
    updateImportSelectedButton(state, dom);
}

export async function performSearch(isLiveSearch = false, state, dom, callbacks = {}, debugLogger = null) {
    const query = dom.searchInput.value.trim();
    if (!query) {
        if (!isLiveSearch) showNotification("请输入搜索关键词", "error", dom);
        return;
    }

    if (state.sourceMenuOpen && typeof callbacks.closeSourceMenu === "function") {
        callbacks.closeSourceMenu();
    }

    const source = normalizeSource(state.searchSource);
    state.searchSource = source;
    safeSetLocalStorage("searchSource", source);

    const listContainer = dom.searchResultsList || dom.searchResults;
    const log = (msg) => {
        if (typeof debugLogger === "function") debugLogger(msg);
        else if (typeof window !== "undefined" && typeof window.__solaraDebugLog === "function") window.__solaraDebugLog(msg);
    };

    // 取消上一笔进行中的请求；本次搜索带递增序号，旧响应晚到直接丢弃
    if (searchAbortController) {
        try { searchAbortController.abort(); } catch (e) { /* ignore */ }
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    searchAbortController = controller;
    const seq = ++searchRequestSeq;

    // 历史只记显式搜索（回车/搜索按钮/点历史/点结果播放），实时输入不把半截词写进历史
    if (!isLiveSearch) {
        addSearchHistory(query);
    }

    state.searchPage = 1;
    state.searchKeyword = query;
    state.searchSource = source;
    state.hasMoreResults = true;

    // 显式搜索先清空旧结果；实时搜索保留旧列表直到新结果返回，避免闪烁
    if (!isLiveSearch) {
        state.searchResults = [];
        state.renderedSearchCount = 0;
        resetSelectedSearchResults(state, dom);
        if (listContainer) {
            listContainer.innerHTML = "";
        }
        log(`开始新搜索: ${query}, 来源: ${source}`);
    }

    try {
        if (!isLiveSearch) {
            dom.searchBtn.disabled = true;
            dom.searchBtn.innerHTML = '<span class="loader"></span><span>搜索中...</span>';
        }
        if (dom.searchArea) dom.searchArea.classList.add("is-live-searching");

        showSearchResults(state, dom);
        if (listContainer) {
            listContainer.classList.add("is-searching");
        }

        log(`[搜索发起] 关键词: "${query}", 音源: ${source}, 实时: ${isLiveSearch}`);

        const results = await API.search(query, source, 20, 1, debugLogger, controller ? { signal: controller.signal } : {});
        if (seq !== searchRequestSeq) return; // 过期响应丢弃（用户已改词/清空）
        log(`[搜索结果] API 返回 ${results.length} 首曲目`);

        // 新结果到达：整体替换旧列表
        state.searchResults = results;
        state.renderedSearchCount = 0;
        state.hasMoreResults = results.length === 20;
        resetSelectedSearchResults(state, dom);

        if (results.length === 0 && isLiveSearch) {
            if (listContainer) {
                listContainer.innerHTML = `<div class="search-inline-empty">未找到与「${escapeHtmlText(query)}」相关的歌曲</div>`;
            }
            updateImportSelectedButton(state, dom);
            log(`[搜索结果] 未匹配到相关歌曲`);
            return;
        }

        displaySearchResults(results, {
            reset: true,
            totalCount: results.length,
        }, state, dom, callbacks);
        persistLastSearchState(state);
        log(`[搜索完成] 当前已呈现 ${state.searchResults.length} 首歌曲结果`);

        if (state.searchResults.length === 0) {
            if (!isLiveSearch) showNotification("未找到相关歌曲", "error", dom);
            log(`[搜索结果] 未匹配到相关歌曲`);
        }
    } catch (error) {
        if (error && error.name === "AbortError") return; // 主动取消的请求静默退出
        if (seq !== searchRequestSeq) return;
        console.error("搜索失败:", error);
        if (!isLiveSearch) {
            showNotification("搜索失败，请稍后重试", "error", dom);
            hideSearchResults(state, dom);
        } else if (listContainer && state.searchResults.length === 0) {
            // 实时搜索失败且没有旧结果可保留 → 列表内提示，不弹 toast 打扰输入
            listContainer.innerHTML = '<div class="search-inline-empty">搜索失败，请检查网络后重试</div>';
        }
        log(`[搜索异常] 出错: ${error.message || error}`);
    } finally {
        if (seq === searchRequestSeq) {
            if (listContainer) {
                listContainer.classList.remove("is-searching");
            }
            if (dom.searchArea) dom.searchArea.classList.remove("is-live-searching");
            if (searchAbortController === controller) searchAbortController = null;
            dom.searchBtn.disabled = false;
            dom.searchBtn.innerHTML = SEARCH_BUTTON_HTML;
        }
    }
}

export async function loadMoreResults(state, dom, callbacks = {}, debugLogger = null) {
    if (!state.hasMoreResults || !state.searchKeyword) {
        return;
    }

    const loadMoreBtn = document.getElementById("loadMoreBtn");
    if (!loadMoreBtn) {
        return;
    }

    try {
        loadMoreBtn.disabled = true;
        loadMoreBtn.innerHTML = '<span class="loader"></span><span>加载中...</span>';

        state.searchPage++;
        const requestKeyword = state.searchKeyword;
        const requestPage = state.searchPage;
        const source = normalizeSource(state.searchSource);
        state.searchSource = source;
        safeSetLocalStorage("searchSource", source);
        const results = await API.search(requestKeyword, source, 20, requestPage, debugLogger);
        // 加载期间用户改了关键词/发起新搜索 → 丢弃本次翻页结果
        if (requestKeyword !== state.searchKeyword || requestPage !== state.searchPage) return;
        const existingKeys = new Set(state.searchResults.map((item) => getSongKey(item)));
        const fresh = results.filter((item) => !existingKeys.has(getSongKey(item)));

        if (fresh.length > 0) {
            state.searchResults = [...state.searchResults, ...fresh];
            state.hasMoreResults = results.length === 20;
            displaySearchResults(fresh, {
                totalCount: state.searchResults.length,
            }, state, dom, callbacks);
            persistLastSearchState(state);
        } else if (results.length === 20) {
            // 本页全是重复项（排序缓冲造成），保留加载更多按钮让用户继续翻页
            showNotification("本页结果已包含，再点一次加载更多", "info", dom);
        } else {
            state.hasMoreResults = false;
            showNotification("没有更多结果了", "info", dom);
        }
    } catch (error) {
        console.error("加载更多失败:", error);
        showNotification("加载失败，请稍后重试", "error", dom);
        state.searchPage--;
    } finally {
        if (loadMoreBtn) {
            loadMoreBtn.disabled = false;
            loadMoreBtn.innerHTML = '<svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>加载更多</span>';
        }
    }
}

export function importSelectedSearchResults(target = "playlist", state, dom, callbacks = {}) {
    ensureSelectedSearchResultsSet(state);
    let indices = Array.from(state.selectedSearchResults).filter((val) => Number.isInteger(val) && val >= 0);
    // 如果未手动勾选单曲，但存在搜索结果，自动视为全选并导入当前全部结果
    if (indices.length === 0 && Array.isArray(state.searchResults) && state.searchResults.length > 0) {
        indices = state.searchResults.map((_, i) => i);
    }
    if (indices.length === 0) {
        return;
    }

    const songsToAdd = indices
        .map((index) => state.searchResults[index])
        .filter((song) => song && typeof song === "object");

    if (songsToAdd.length === 0) {
        resetSelectedSearchResults(state, dom);
        showNotification("未找到可导入的歌曲", "warning", dom);
        return;
    }

    const processedIndices = [...indices];
    state.selectedSearchResults.clear();
    processedIndices.forEach(idx => updateSearchResultSelectionUI(idx, state, dom));
    updateImportSelectedButton(state, dom);

    if (target === "favorites") {
        const favorites = ensureFavoriteSongsArray(state);
        const existingKeys = new Set(
            favorites.map(getSongKey).filter((key) => typeof key === "string" && key !== "")
        );

        let added = 0;
        let duplicates = 0;

        songsToAdd.forEach((rawSong) => {
            const normalized = sanitizeImportedSong(rawSong);
            if (!normalized) return;
            const key = getSongKey(normalized);
            if (key && existingKeys.has(key)) {
                duplicates++;
                return;
            }
            favorites.push(normalized);
            if (key) existingKeys.add(key);
            added++;
        });

        if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
        if (typeof callbacks.renderFavorites === "function") callbacks.renderFavorites();

        if (added > 0) {
            const dupMsg = duplicates > 0 ? `，已跳过 ${duplicates} 首重复歌曲` : "";
            showNotification(`已添加 ${added} 首歌曲至收藏列表${dupMsg}`, "success", dom);
        } else {
            showNotification("所选歌曲已全部在收藏列表中", "info", dom);
        }
    } else {
        if (!Array.isArray(state.playlistSongs)) {
            state.playlistSongs = [];
        }
        const existingKeys = new Set(
            state.playlistSongs.map(getSongKey).filter((key) => typeof key === "string" && key !== "")
        );

        let added = 0;
        let duplicates = 0;

        songsToAdd.forEach((rawSong) => {
            const normalized = sanitizeImportedSong(rawSong);
            if (!normalized) return;
            const key = getSongKey(normalized);
            if (key && existingKeys.has(key)) {
                duplicates++;
                return;
            }
            state.playlistSongs.push(normalized);
            if (key) existingKeys.add(key);
            added++;
        });

        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
        if (typeof callbacks.renderPlaylist === "function") callbacks.renderPlaylist();

        if (added > 0) {
            const dupMsg = duplicates > 0 ? `，已跳过 ${duplicates} 首重复歌曲` : "";
            showNotification(`已添加 ${added} 首歌曲至播放列表${dupMsg}`, "success", dom);
        } else {
            showNotification("所选歌曲已全部在播放列表中", "info", dom);
        }
    }

    closeImportSelectedMenu(dom);
}

/**
 * 彻底清空搜索结果与历史缓存（用户清空搜索框时调用）
 */
export function clearSearchResults(state, dom) {
    // 取消在途的实时搜索，防止清空后旧响应又把结果填回来
    cancelActiveSearch();
    if (dom.searchInput) {
        dom.searchInput.value = "";
    }
    state.searchResults = [];
    state.searchKeyword = "";
    state.searchPage = 1;
    state.hasMoreResults = false;
    state.renderedSearchCount = 0;

    // 重置已勾选项
    resetSelectedSearchResults(state, dom);

    // 清空 DOM 搜索结果列表并清除搜索中状态
    const listContainer = dom.searchResultsList || dom.searchResults;
    if (listContainer) {
        listContainer.classList.remove("is-searching");
        listContainer.innerHTML = "";
    }
    if (dom.searchArea) {
        dom.searchArea.classList.remove("is-live-searching");
    }
    if (dom.searchBtn) {
        dom.searchBtn.disabled = false;
        dom.searchBtn.innerHTML = SEARCH_BUTTON_HTML;
    }

    // 清除本地存储的搜索历史快照
    safeSetLocalStorage(LAST_SEARCH_STATE_STORAGE_KEY, "");

    // 隐藏清空小叉号按钮
    if (dom.searchClearBtn) {
        dom.searchClearBtn.style.display = "none";
    }
}

