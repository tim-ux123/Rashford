/**
 * Solara 搜索模块 (多音源搜索、分页无限加载、批量操作多选框、批量导入歌单/收藏)
 */

import { API, normalizeSource, LAST_SEARCH_STATE_STORAGE_KEY, DOWNLOAD_ICON_SVG, SOURCE_OPTIONS } from "../constants.js";
import { updateSourceLabel } from "../core/quality.js";
import { safeSetLocalStorage, safeGetLocalStorage, cloneSearchResults, sanitizeStoredSearchState } from "../core/storage.js";
import { getSongKey, sanitizeImportedSong } from "./playlist.js";
import { ensureFavoriteSongsArray } from "./favorites.js";
import { hydrateSongCover } from "./song-cover.js";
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
    syncSearchLanding(state, dom);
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

    // 顶部悬浮批量操作条：有选中歌曲时展示
    const selBar = document.getElementById("searchSelectionBar");
    if (selBar) {
        selBar.hidden = !(count > 0 && total > 0);
        const countEl = document.getElementById("searchSelectionCount");
        if (countEl) countEl.textContent = `已选 ${count} 首`;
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
 * 搜索结果拖选（刷选）：
 * - 桌面端：在歌曲行上按住鼠标上下拖动，经过的行自动勾选（移动 <6px 仍按普通点击处理）
 * - 移动端：长按约 380ms 进入拖选，之后手指上下滑动连续勾选；拖动前移动视为滚动
 * - 拖到列表上下边缘自动滚动；松手后吞掉一次 click，避免误触播放
 */
export function initSearchDragSelection(state, dom) {
    const container = dom.searchResultsList || dom.searchResults;
    const scroller = dom.searchResults || container;
    if (!container || container.__dragSelectBound) return;
    container.__dragSelectBound = true;

    let pending = null;
    let suppressClick = false;

    const rowIndexAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        const row = el && el.closest ? el.closest(".search-result-item") : null;
        if (!row || !container.contains(row)) return null;
        const idx = Number(row.dataset.index);
        return Number.isInteger(idx) && idx >= 0 ? idx : null;
    };

    const applyRange = (anchor, current, baseline) => {
        const sel = ensureSelectedSearchResultsSet(state);
        const start = Math.min(anchor, current);
        const end = Math.max(anchor, current);
        sel.clear();
        baseline.forEach((v) => sel.add(v));
        for (let i = start; i <= end; i++) sel.add(i);
        container.querySelectorAll(".search-result-item").forEach((item) => {
            const idx = Number(item.dataset.index);
            const on = sel.has(idx);
            applySelectionStateToElement(item, on);
            item.classList.toggle("drag-range", on && idx >= start && idx <= end);
        });
        updateImportSelectedButton(state, dom);
    };

    const updateDragPoint = (p, x, y) => {
        const idx = rowIndexAt(x, y);
        if (idx !== null && idx !== p.lastIndex) {
            p.lastIndex = idx;
            applyRange(p.anchorIndex, idx, p.baseline);
        }
    };

    const autoScrollTick = () => {
        if (!pending || !pending.dragging) return;
        const rect = scroller.getBoundingClientRect();
        const edge = 46;
        let dy = 0;
        if (pending.lastY < rect.top + edge) {
            dy = -Math.max(6, Math.min(22, (rect.top + edge - pending.lastY) * 0.35));
        } else if (pending.lastY > rect.bottom - edge) {
            dy = Math.max(6, Math.min(22, (pending.lastY - (rect.bottom - edge)) * 0.35));
        }
        if (dy !== 0) {
            const before = scroller.scrollTop;
            scroller.scrollTop += dy;
            if (scroller.scrollTop !== before) {
                const idx = rowIndexAt(pending.lastX, pending.lastY);
                if (idx !== null && idx !== pending.lastIndex) {
                    pending.lastIndex = idx;
                    applyRange(pending.anchorIndex, idx, pending.baseline);
                }
            }
        }
        pending.raf = window.requestAnimationFrame(autoScrollTick);
    };

    const beginDrag = (p) => {
        if (!p || p.dragging) return;
        p.dragging = true;
        p.baseline = new Set(ensureSelectedSearchResultsSet(state));
        p.lastIndex = p.anchorIndex;
        suppressClick = true;
        container.classList.add("is-drag-selecting");
        document.body.classList.add("search-drag-selecting");
        try { window.getSelection && window.getSelection().removeAllRanges(); } catch (_) {}
        applyRange(p.anchorIndex, p.anchorIndex, p.baseline);
        p.raf = window.requestAnimationFrame(autoScrollTick);
    };

    const finish = (e) => {
        if (!pending) return;
        if (e && e.pointerId !== undefined && pending.pointerId !== undefined && e.pointerId !== pending.pointerId) return;
        const p = pending;
        pending = null;
        if (p.timer) clearTimeout(p.timer);
        if (p.raf) cancelAnimationFrame(p.raf);
        if (p.dragging) {
            container.classList.remove("is-drag-selecting");
            document.body.classList.remove("search-drag-selecting");
            container.querySelectorAll(".search-result-item.drag-range").forEach((el) => el.classList.remove("drag-range"));
            setTimeout(() => { suppressClick = false; }, 80);
        }
    };

    container.addEventListener("pointerdown", (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        const target = e.target;
        if (!target || !target.closest) return;
        if (target.closest(".search-result-actions, .search-result-select, button, .load-more-btn")) return;
        const row = target.closest(".search-result-item");
        if (!row) return;
        const idx = Number(row.dataset.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        suppressClick = false;
        const p = {
            pointerId: e.pointerId,
            pointerType: e.pointerType || "mouse",
            anchorIndex: idx,
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            lastIndex: idx,
            dragging: false,
            baseline: null,
            timer: null,
            raf: 0,
        };
        pending = p;
        if (p.pointerType === "touch") {
            // 手机：长按 380ms 进入选择模式（期间移动手指视为滚动，取消长按）
            p.timer = setTimeout(() => {
                if (pending === p && !p.dragging) {
                    try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
                    beginDrag(p);
                }
            }, 380);
        }
    });

    document.addEventListener("pointermove", (e) => {
        const p = pending;
        if (!p) return;
        if (e.pointerId !== undefined && p.pointerId !== undefined && e.pointerId !== p.pointerId) return;
        p.lastX = e.clientX;
        p.lastY = e.clientY;
        if (!p.dragging) {
            const dist = Math.hypot(e.clientX - p.startX, e.clientY - p.startY);
            if (p.pointerType === "touch") {
                if (dist > 10 && p.timer) {
                    clearTimeout(p.timer);
                    p.timer = null;
                    pending = null;
                }
                return;
            }
            if (dist < 6) return;
            beginDrag(p);
        }
        if (e.cancelable) e.preventDefault();
        updateDragPoint(p, e.clientX, e.clientY);
    }, { passive: false });
    document.addEventListener("pointerup", finish);
    // 触摸拖选期间浏览器会主动发出 pointercancel，此时不能结束拖选，交由 touchend 收尾
    document.addEventListener("pointercancel", (e) => {
        if (pending && pending.dragging && pending.pointerType === "touch") return;
        finish(e);
    });

    // 触摸拖选：阻止页面滚动，并直接按触摸点更新选区（触摸的 pointermove 可能被浏览器接管）
    container.addEventListener("touchmove", (e) => {
        if (!pending || !pending.dragging) return;
        if (e.cancelable) e.preventDefault();
        const t = e.touches && e.touches[0];
        if (!t) return;
        pending.lastX = t.clientX;
        pending.lastY = t.clientY;
        updateDragPoint(pending, t.clientX, t.clientY);
    }, { passive: false });
    document.addEventListener("touchend", finish);
    document.addEventListener("touchcancel", finish);

    // 拖选结束后吞掉紧接着的 click，防止误触播放
    container.addEventListener("click", (e) => {
        if (suppressClick) {
            suppressClick = false;
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);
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

export function removeSearchHistory(keyword) {
    const kw = String(keyword || "").trim();
    if (!kw) return;
    const list = getSearchHistory().filter((k) => k !== kw);
    try {
        localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(list));
    } catch (e) { /* 忽略 */ }
}

// 推荐搜索关键词（独立搜索页空态展示，点击即搜）
const RECOMMENDED_KEYWORDS = [
    "周杰伦", "林俊杰", "陈奕迅", "邓紫棋", "薛之谦", "晴天",
    "稻香", "海阔天空", "江南", "富士山下", "夜曲", "后来",
];

// 渲染搜索落地页：最近搜索（可单条删除/清空）+ 推荐关键词
export function renderSearchLanding(state, dom) {
    const landing = document.getElementById("searchLanding");
    if (!landing) return;
    const history = getSearchHistory();
    const historyHtml = history.length
        ? history.map((kw) => `<span class="search-landing-chip" data-search-keyword="${escapeHtmlText(kw)}" role="button" tabindex="0">${escapeHtmlText(kw)}<button type="button" class="search-landing-chip-remove" data-remove-history="${escapeHtmlText(kw)}" aria-label="删除这条搜索记录" title="删除">×</button></span>`).join("")
        : `<span class="search-landing-empty-tip">还没有搜索记录，试试下面的推荐吧</span>`;
    const recommendHtml = RECOMMENDED_KEYWORDS
        .map((kw) => `<button type="button" class="search-landing-chip" data-search-keyword="${escapeHtmlText(kw)}">${escapeHtmlText(kw)}</button>`)
        .join("");
    landing.innerHTML = `
        <section class="search-landing-section">
            <div class="search-landing-section-title"><span>最近搜索</span>${history.length ? '<button type="button" class="search-landing-clear" id="searchHistoryClearBtn">清空</button>' : ""}</div>
            <div class="search-landing-chips">${historyHtml}</div>
        </section>
        <section class="search-landing-section">
            <div class="search-landing-section-title"><span>推荐搜索</span></div>
            <div class="search-landing-chips">${recommendHtml}</div>
        </section>`;
}

// 同步落地页与结果列表显隐：没有结果且不在搜索中时展示落地页
export function syncSearchLanding(state, dom) {
    renderSearchLanding(state, dom);
    const results = dom.searchResults || document.getElementById("searchResults");
    const list = dom.searchResultsList || document.getElementById("searchResultsList");
    if (!results || !list) return;
    const searching = list.classList.contains("is-searching");
    const hasContent = list.children.length > 0;
    results.classList.toggle("show-landing", !searching && !hasContent);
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

    // 专辑封面缩略图（有直链用图片；无直链先显示音符占位，再异步跨源补图，如酷我/JOOX 结果经网易云反查封面）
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
            hydrateSongCover(cover, song);
        }, { once: true });
        cover.appendChild(img);
    } else {
        cover.innerHTML = '<i class="fas fa-music"></i>';
        hydrateSongCover(cover, song);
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
        syncSearchLanding(state, dom);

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
            syncSearchLanding(state, dom);
            log(`[搜索结果] 未匹配到相关歌曲`);
            return;
        }

        displaySearchResults(results, {
            reset: true,
            totalCount: results.length,
        }, state, dom, callbacks);
        persistLastSearchState(state);
        syncSearchLanding(state, dom);
        log(`[搜索完成] 当前已呈现 ${state.searchResults.length} 首歌曲结果`);

        if (state.searchResults.length === 0) {
            if (!isLiveSearch) showNotification("未找到相关歌曲", "error", dom);
            log(`[搜索结果] 未匹配到相关歌曲`);
        }
    } catch (error) {
        if (error && error.name === "AbortError") return; // 主动取消的请求静默退出
        if (seq !== searchRequestSeq) return;
        console.error("搜索失败:", error);

        // 音源不可用（典型：JOOX 需海外中转，中转宕机/被地域封锁）→ 自动回退到网易云直连快路径重搜一次
        if (source !== "netease") {
            const fromLabel = (SOURCE_OPTIONS.find((o) => o.value === source) || {}).label || source;
            try {
                const fb = await API.search(query, "netease", 20, 1, debugLogger, controller ? { signal: controller.signal } : {});
                if (seq !== searchRequestSeq) return;
                if (Array.isArray(fb) && fb.length) {
                    state.searchSource = "netease";
                    safeSetLocalStorage("searchSource", "netease");
                    state.searchResults = fb;
                    state.renderedSearchCount = 0;
                    state.hasMoreResults = fb.length === 20;
                    resetSelectedSearchResults(state, dom);
                    displaySearchResults(fb, { reset: true, totalCount: fb.length }, state, dom, callbacks);
                    persistLastSearchState(state);
                    syncSearchLanding(state, dom);
                    updateSourceLabel(state, dom);
                    showNotification(`${fromLabel} 音源暂不可用，已自动切换到网易云`, "warning", dom);
                    log(`[搜索回退] ${source} 失败，已用网易云返回 ${fb.length} 首`);
                    return;
                }
            } catch (fbErr) {
                if (seq !== searchRequestSeq) return;
                log(`[搜索回退失败] ${(fbErr && fbErr.message) || fbErr}`);
            }
        }

        // 回退不可用 / 仍失败：搜索页不因失败自动关闭，在结果区就地提示
        if (listContainer && state.searchResults.length === 0) {
            listContainer.innerHTML = '<div class="search-inline-empty">搜索失败，请检查网络后重试</div>';
        }
        if (!isLiveSearch) {
            showNotification("搜索失败，请稍后重试", "error", dom);
        }
        syncSearchLanding(state, dom);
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
    // 清空后展示搜索落地页（历史 + 推荐）
    syncSearchLanding(state, dom);
}

