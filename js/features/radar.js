/**
 * Rashford 探索雷达 2.0
 * - 扩池随机：每个榜单取前 N 首，随机抽样而不是固定前 20
 * - 跨榜配额：勾选的多个榜单按配额混搭
 * - 推过轮换：本地记录最近推过的歌（200 首），避免重复
 * - 按口味推荐：从播放列表/收藏统计常听歌手，优先推荐其热门歌曲
 * - 预览弹窗：先看再导入/播放/换一批，每条带来源标签
 * - 自动续播：可勾选导入后自动开启电台模式
 */

import { API, RADAR_PLAYLISTS, DEFAULT_RADAR_GENRES } from "../constants.js";
import { getSongKey } from "./playlist.js";
import { showNotification } from "./settings.js";
import { setRadioEnabled } from "./radio.js";

const RADAR_HISTORY_KEY = "rashfordRadarHistory";
const RADAR_HISTORY_LIMIT = 200;
const RADAR_TARGET_COUNT = 20;
const CHART_POOL_SIZE = 60;     // 每榜候选池大小（前 60 首随机抽）
const TASTE_ARTIST_LIMIT = 3;   // 统计常听歌手取前 3 位展示
const TASTE_SEARCH_LIMIT = 2;   // 最多为前 2 位歌手拉取热门歌曲（控制上游请求）
const TASTE_QUOTA = 6;          // 口味推荐最多占几首

/* ── 本地推荐历史（避免重复推荐） ─────────────────────────────────────────── */

function readRadarHistory() {
    try {
        const arr = JSON.parse(localStorage.getItem(RADAR_HISTORY_KEY) || "[]");
        return Array.isArray(arr) ? arr.filter((k) => typeof k === "string" && k) : [];
    } catch (e) {
        return [];
    }
}

function writeRadarHistory(keys) {
    const valid = keys.filter((k) => typeof k === "string" && k);
    if (!valid.length) return;
    try {
        const merged = Array.from(new Set([...valid, ...readRadarHistory()])).slice(0, RADAR_HISTORY_LIMIT);
        localStorage.setItem(RADAR_HISTORY_KEY, JSON.stringify(merged));
    } catch (e) { /* ignore */ }
}

/* ── 工具函数 ─────────────────────────────────────────────────────────────── */

function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function formatRadarDuration(ms) {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (!sec) return "";
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
}

function splitArtistNames(song) {
    const val = song && (song.artist ?? song.artists) ? (song.artist ?? song.artists) : "";
    const list = Array.isArray(val)
        ? val.map((a) => (typeof a === "string" ? a : (a && a.name) || ""))
        : String(val || "").split(/\s*\/\s*|\s*,\s*|、|&|×|feat\.?\s*/i);
    return list
        .map((s) => String(s || "").trim())
        .filter((s) => s && s !== "未知艺术家" && !/本地/.test(s));
}

/** 从播放列表 + 收藏统计常听歌手 */
function collectTasteArtists(state) {
    const counts = new Map();
    const songs = [...(state.playlistSongs || []), ...(state.favoriteSongs || [])];
    songs.forEach((song) => {
        splitArtistNames(song).forEach((name) => {
            counts.set(name, (counts.get(name) || 0) + 1);
        });
    });
    return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, TASTE_ARTIST_LIMIT)
        .map(([name, count]) => ({ name, count }));
}

/** 统一成播放列表歌曲结构 */
function toRadarSong(song, label) {
    const artist = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家");
    return {
        id: String(song.id ?? ""),
        name: song.name || "未知歌曲",
        artist,
        album: song.album || "",
        source: song.source || "netease",
        lyric_id: song.lyric_id || song.id,
        pic: typeof song.pic === "string" ? song.pic : "",
        pic_id: song.pic_id || "",
        url_id: song.url_id || song.id,
        duration: Number(song.duration) || 0,
        radarSource: label,
    };
}

/* ── 推荐算法 ─────────────────────────────────────────────────────────────── */

export async function buildRadarRecommendations(state, options = {}) {
    const debugLog = typeof options.debugLog === "function" ? options.debugLog : () => {};
    const excludeExtra = options.excludeExtra instanceof Set ? options.excludeExtra : new Set();
    const target = RADAR_TARGET_COUNT;

    // 已拥有的歌（播放列表 + 收藏）不再推荐
    const ownedKeys = new Set();
    [...(state.playlistSongs || []), ...(state.favoriteSongs || [])].forEach((s) => {
        const k = getSongKey(s);
        if (k) ownedKeys.add(k);
    });
    const historyKeys = new Set(readRadarHistory());

    // 选中的榜单（options.genresOverride 可临时指定单个榜单，如侧边栏快捷入口）
    const selectedGenres = Array.isArray(options.genresOverride) && options.genresOverride.length > 0
        ? options.genresOverride
        : (Array.isArray(state?.radarSettings?.genres) && state.radarSettings.genres.length > 0
            ? state.radarSettings.genres
            : DEFAULT_RADAR_GENRES);
    let charts = RADAR_PLAYLISTS.filter((p) => selectedGenres.includes(p.name) || selectedGenres.includes(p.id));
    if (!charts.length) charts = RADAR_PLAYLISTS.slice(0, 3);

    // 口味歌手（用于拉取热门歌曲 + 榜单加权）
    const tasteArtists = collectTasteArtists(state);
    const tasteNames = new Set(tasteArtists.map((a) => a.name));

    // 并行：各榜前 N 首 + 口味歌手的热门歌曲
    const [chartResults, tasteResults] = await Promise.all([
        Promise.all(charts.map(async (chart) => {
            try {
                const res = await API.getRadarPlaylist(chart.id, { limit: CHART_POOL_SIZE });
                return { chart, songs: Array.isArray(res) ? res : [] };
            } catch (e) {
                debugLog(`[雷达] 榜单 ${chart.name} 拉取失败: ${e?.message || e}`);
                return { chart, songs: [] };
            }
        })),
        Promise.all(tasteArtists.slice(0, TASTE_SEARCH_LIMIT).map(async (artist) => {
            try {
                const res = await API.search(artist.name, "netease", 12, 1);
                return Array.isArray(res) ? res : [];
            } catch (e) {
                return [];
            }
        })),
    ]);

    const okCharts = chartResults.filter((r) => r.songs.length > 0);
    if (okCharts.length === 0) {
        return { songs: [], charts: [], tasteArtists: [], error: "charts_failed" };
    }

    // 口味池：来自常听歌手，排除已拥有/历史/本次已展示
    const tasteRaw = tasteResults.flat();
    const tastePool = shuffle(
        tasteRaw
            .filter((s) => s && s.id && splitArtistNames(s).some((n) => tasteNames.has(n)))
            .map((s) => toRadarSong(s, "猜你喜欢"))
            .filter((s) => {
                const k = getSongKey(s);
                return k && !ownedKeys.has(k) && !historyKeys.has(k) && !excludeExtra.has(k);
            })
    );

    // 各榜候选池：过滤已拥有/历史/本次已展示，口味歌手优先进入随机序列前半段
    const chartPools = okCharts.map(({ chart, songs }) => {
        const mapped = songs.map((s) => toRadarSong(s, chart.name));
        const seen = new Set();
        const filtered = [];
        for (const s of mapped) {
            const k = getSongKey(s);
            if (!k || seen.has(k)) continue;
            if (ownedKeys.has(k) || historyKeys.has(k) || excludeExtra.has(k)) continue;
            seen.add(k);
            filtered.push(s);
        }
        const isPreferred = (s) => splitArtistNames(s).some((n) => tasteNames.has(n));
        const preferred = shuffle(filtered.filter(isPreferred));
        const others = shuffle(filtered.filter((s) => !isPreferred(s)));
        return { label: chart.name, songs: [...preferred, ...others] };
    });

    // 选歌：口味推荐先取（上限 TASTE_QUOTA），其余按榜单轮转配额混搭凑满 20 首
    const picked = [];
    const pickedKeys = new Set();
    const tryPick = (song) => {
        const k = getSongKey(song);
        if (!k || pickedKeys.has(k)) return false;
        pickedKeys.add(k);
        picked.push(song);
        return true;
    };

    for (const s of tastePool) {
        if (picked.length >= TASTE_QUOTA) break;
        tryPick(s);
    }

    const cursors = chartPools.map(() => 0);
    let progressed = true;
    while (picked.length < target && progressed) {
        progressed = false;
        for (let i = 0; i < chartPools.length && picked.length < target; i++) {
            const pool = chartPools[i];
            while (cursors[i] < pool.songs.length) {
                const song = pool.songs[cursors[i]++];
                if (tryPick(song)) {
                    progressed = true;
                    break;
                }
            }
        }
    }

    // 仍不足（候选都被历史过滤掉）→ 放宽历史过滤，从各榜补充（仍排除已拥有与已选）
    if (picked.length < target) {
        const fallback = shuffle(
            chartResults.flatMap(({ chart, songs }) => songs.map((s) => toRadarSong(s, chart.name)))
        ).filter((s) => {
            const k = getSongKey(s);
            return k && !ownedKeys.has(k) && !pickedKeys.has(k);
        });
        for (const s of fallback) {
            if (picked.length >= target) break;
            tryPick(s);
        }
    }

    const finalSongs = shuffle(picked);
    const chartsUsed = okCharts.map((r) => r.chart.name);
    debugLog(`[雷达] 推荐生成 ${finalSongs.length} 首（榜单: ${chartsUsed.join("/")}；口味歌手: ${tasteArtists.map((a) => a.name).join("、") || "无"}）`);
    return {
        songs: finalSongs,
        charts: chartsUsed,
        tasteArtists: tasteArtists.map((a) => a.name),
    };
}

/* ── 预览弹窗 ─────────────────────────────────────────────────────────────── */

let modalRefs = null;

function ensureRadarModal() {
    if (modalRefs) return modalRefs;

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay radar-modal-overlay";
    overlay.id = "radarModal";
    overlay.setAttribute("aria-hidden", "true");
    overlay.innerHTML = `
      <div class="modal-content radar-modal-content" role="dialog" aria-modal="true" aria-label="探索雷达推荐">
        <div class="modal-header radar-modal-header">
          <div class="radar-modal-title-wrap">
            <h2>探索雷达</h2>
            <div class="radar-modal-subtitle" id="radarModalSubtitle">正在扫描榜单…</div>
          </div>
          <button class="close-modal-btn" id="radarModalCloseBtn" type="button" aria-label="关闭">
            <svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="radar-modal-toolbar">
          <label class="radar-select-all"><input type="checkbox" id="radarSelectAll"> <span>全选</span></label>
          <span class="radar-selected-count" id="radarSelectedCount">已选 0 首</span>
          <button class="radar-selectmode-btn" id="radarSelectModeBtn" type="button" title="多选：点行勾选，长按可拖选" aria-label="多选模式"><i class="fa-solid fa-list-check"></i></button>
          <button class="radar-refresh-btn" id="radarRefreshBtn" type="button">
            <svg class="apple-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
            <span>换一批</span>
          </button>
        </div>
        <div class="modal-body radar-modal-body" id="radarModalBody"></div>
        <div class="radar-modal-footer">
          <label class="radar-auto-radio"><input type="checkbox" id="radarAutoRadio" checked> <span>本批播完自动续播相似歌曲</span></label>
          <div class="radar-modal-actions">
            <button class="radar-modal-btn primary" id="radarImportBtn" type="button" disabled>加入播放列表</button>
            <button class="radar-modal-btn ghost" id="radarPlayBtn" type="button" disabled>播放选中</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const refs = {
        overlay,
        subtitle: overlay.querySelector("#radarModalSubtitle"),
        body: overlay.querySelector("#radarModalBody"),
        selectAll: overlay.querySelector("#radarSelectAll"),
        count: overlay.querySelector("#radarSelectedCount"),
        refreshBtn: overlay.querySelector("#radarRefreshBtn"),
        selectModeBtn: overlay.querySelector("#radarSelectModeBtn"),
        autoRadio: overlay.querySelector("#radarAutoRadio"),
        importBtn: overlay.querySelector("#radarImportBtn"),
        playBtn: overlay.querySelector("#radarPlayBtn"),
        closeBtn: overlay.querySelector("#radarModalCloseBtn"),
        items: [],
        selected: new Set(),
        sessionShownKeys: new Set(),
        loading: false,
        ctx: null,
    };

    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeRadarModal(refs);
    });
    refs.closeBtn.addEventListener("click", () => closeRadarModal(refs));
    refs.refreshBtn.addEventListener("click", () => refreshRadarList(refs));
    refs.importBtn.addEventListener("click", () => importRadarSelection(refs, { play: false }));
    refs.playBtn.addEventListener("click", () => importRadarSelection(refs, { play: true }));
    refs.selectAll.addEventListener("change", () => {
        if (refs.selectAll.checked) {
            refs.selected = new Set(refs.items.map((_, i) => i));
            enterRadarSelectMode(refs);
        } else {
            refs.selected.clear();
        }
        syncRadarSelection(refs);
    });
    refs.selectModeBtn.addEventListener("click", () => {
        if (refs.selectMode) {
            // 退出多选：清空勾选并隐藏圆圈
            refs.selected.clear();
            refs.selectMode = false;
            refs.body.classList.remove("radar-select-mode");
            syncRadarSelection(refs);
        } else {
            enterRadarSelectMode(refs);
            refs.count.textContent = `已选 0 / ${refs.items.length} 首`;
            refs.selectAll.checked = false;
            refs.selectAll.indeterminate = false;
            refs.importBtn.disabled = true;
            refs.playBtn.disabled = true;
        }
    });
    bindRadarDragSelect(refs);
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && refs.overlay.classList.contains("show")) {
            closeRadarModal(refs);
        }
    });

    modalRefs = refs;
    return refs;
}

function closeRadarModal(refs) {
    refs.overlay.classList.remove("show");
    refs.overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("radar-modal-open");
}

function syncRadarSelection(refs) {
    const rows = refs.body.querySelectorAll(".radar-item");
    rows.forEach((row) => {
        const idx = Number(row.dataset.index);
        const on = refs.selected.has(idx);
        row.classList.toggle("is-selected", on);
        const cb = row.querySelector(".radar-item-check");
        if (cb) cb.checked = on;
    });
    const total = refs.items.length;
    const sel = refs.selected.size;
    // 全部取消勾选后退出选择模式（圆圈隐藏，回到普通列表观感）
    if (sel === 0 && refs.selectMode) {
        refs.selectMode = false;
        refs.body.classList.remove("radar-select-mode");
        if (refs.selectModeBtn) refs.selectModeBtn.classList.remove("is-active");
    }
    refs.count.textContent = `已选 ${sel} / ${total} 首`;
    refs.selectAll.checked = total > 0 && sel === total;
    refs.selectAll.indeterminate = sel > 0 && sel < total;
    refs.importBtn.disabled = sel === 0;
    refs.playBtn.disabled = sel === 0;
}

function renderRadarList(refs) {
    refs.body.innerHTML = "";
    refs.items.forEach((song, idx) => {
        const row = document.createElement("div");
        row.className = "radar-item";
        row.dataset.index = String(idx);

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "radar-item-check";
        cb.checked = refs.selected.has(idx);
        cb.tabIndex = -1;

        const cover = document.createElement("div");
        cover.className = "radar-item-cover";
        const pic = typeof song.pic === "string" ? song.pic.trim() : "";
        if (/^https?:\/\//i.test(pic) || pic.startsWith("//")) {
            const img = document.createElement("img");
            img.alt = "";
            img.draggable = false;   // 禁止原生图片拖拽抢走长按拖选手势
            img.loading = "lazy";
            img.decoding = "async";
            img.referrerPolicy = "no-referrer";
            const url = pic.startsWith("//") ? `https:${pic}` : pic;
            img.src = url.includes("?param=") ? url : `${url}?param=100y100`;
            img.addEventListener("error", () => {
                img.remove();
                cover.innerHTML = '<i class="fas fa-music"></i>';
            }, { once: true });
            cover.appendChild(img);
        } else {
            cover.innerHTML = '<i class="fas fa-music"></i>';
        }

        const info = document.createElement("div");
        info.className = "radar-item-info";
        const title = document.createElement("div");
        title.className = "radar-item-title";
        const nameSpan = document.createElement("span");
        nameSpan.className = "radar-item-name";
        nameSpan.textContent = song.name || "未知歌曲";
        title.appendChild(nameSpan);
        if (song.radarSource) {
            const tag = document.createElement("span");
            tag.className = `radar-source-tag${song.radarSource === "猜你喜欢" ? " is-taste" : ""}`;
            tag.textContent = song.radarSource;
            title.appendChild(tag);
        }
        const sub = document.createElement("div");
        sub.className = "radar-item-artist";
        sub.textContent = `${song.artist || "未知艺术家"}${song.album ? ` - ${song.album}` : ""}`;
        info.appendChild(title);
        info.appendChild(sub);

        const dur = document.createElement("span");
        dur.className = "radar-item-duration";
        dur.textContent = formatRadarDuration(song.duration);

        row.appendChild(cb);      // 勾选圈放行首（最左侧），进入选择模式后显示
        row.appendChild(cover);
        row.appendChild(info);
        if (dur.textContent) row.appendChild(dur);

        row.addEventListener("click", () => {
            // 拖选刚结束跟随的 click 不重演切换
            if (Date.now() - radarDragEndedAt < 300) return;
            const i = Number(row.dataset.index);
            if (!refs.selectMode) {
                // 未进选择模式：单击 = 直接播放这首（长按才进入勾选）
                refs.selected = new Set([i]);
                importRadarSelection(refs, { play: true });
                return;
            }
            if (refs.selected.has(i)) refs.selected.delete(i);
            else refs.selected.add(i);
            syncRadarSelection(refs);
        });
        refs.body.appendChild(row);
    });
}

/* ── 拖选多选：与播放队列/收藏完全同款手势——鼠标按住移动 6px 即起连续勾选（无需长按）；触屏长按 260ms 后拖到哪选到哪 ──
   勾完点“加入播放列表” */
let radarDragSel = null;
let radarDragEndedAt = 0;

function enterRadarSelectMode(refs) {
    if (refs.selectMode) return;
    refs.selectMode = true;
    refs.body.classList.add("radar-select-mode");
    if (refs.selectModeBtn) refs.selectModeBtn.classList.add("is-active");
    if (navigator.vibrate) navigator.vibrate(12);
}

function bindRadarDragSelect(refs) {
    const body = refs.body;
    if (!body || body.dataset.dragSel === "1") return;
    body.dataset.dragSel = "1";

    const cleanupMove = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
    };
    const selectRow = (row) => {
        const i = Number(row.dataset.index);
        if (!Number.isInteger(i) || refs.selected.has(i)) return;
        refs.selected.add(i);
        syncRadarSelection(refs);
    };
    const activate = (row) => {
        radarDragSel.active = true;
        enterRadarSelectMode(refs);
        selectRow(row);
        radarDragSel.last = row;
    };
    const cancel = () => {
        if (radarDragSel && radarDragSel.timer) clearTimeout(radarDragSel.timer);
        radarDragSel = null;
        cleanupMove();
    };
    const onMove = (e) => {
        const d = radarDragSel;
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
        const row = el && el.closest ? el.closest(".radar-item") : null;
        if (row && row !== d.last && body.contains(row)) {
            d.last = row;
            selectRow(row);
            if (navigator.vibrate) navigator.vibrate(6);
        }
    };
    const onUp = () => {
        cleanupMove();
        if (radarDragSel) {
            if (radarDragSel.timer) clearTimeout(radarDragSel.timer);
            if (radarDragSel.active) radarDragEndedAt = Date.now();
        }
        radarDragSel = null;
    };
    // 拖选途中阻止弹窗列表滚动
    body.addEventListener("touchmove", (e) => { if (radarDragSel && radarDragSel.active) e.preventDefault(); }, { passive: false });
    body.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const row = e.target.closest(".radar-item");
        if (!row || e.target.tagName === "INPUT") return;
        const isMouse = (e.pointerType || "mouse") === "mouse";
        radarDragSel = { row, active: false, last: null, timer: 0, sx: e.clientX, sy: e.clientY, isMouse };
        if (!isMouse) {
            // 触屏：长按 260ms 进入选择模式并开始拖选
            radarDragSel.timer = setTimeout(() => {
                if (radarDragSel && !radarDragSel.active) activate(radarDragSel.row);
            }, 260);
        }
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });
}

async function refreshRadarList(refs) {
    if (!refs.ctx || refs.loading) return;
    const { state, callbacks } = refs.ctx;
    refs.loading = true;
    refs.refreshBtn.disabled = true;
    refs.selectAll.disabled = true;
    refs.selectAll.checked = false;
    refs.selectAll.indeterminate = false;
    refs.items = [];
    refs.selected = new Set();
    refs.selectMode = false;
    refs.body.classList.remove("radar-select-mode");
    if (refs.selectModeBtn) refs.selectModeBtn.classList.remove("is-active");
    refs.importBtn.disabled = true;
    refs.playBtn.disabled = true;
    refs.count.textContent = "已选 0 首";
    refs.subtitle.textContent = "正在扫描榜单…";
    refs.body.innerHTML = '<div class="radar-modal-state"><span class="radar-spinner"></span><span>雷达扫描中，正在从榜单和你的口味里挑选…</span></div>';

    try {
        const result = await buildRadarRecommendations(state, {
            debugLog: callbacks.debugLog,
            excludeExtra: refs.sessionShownKeys,
            genresOverride: refs.ctx && refs.ctx.genresOverride ? refs.ctx.genresOverride : null,
        });
        if (!result || !Array.isArray(result.songs) || result.songs.length === 0) {
            const failed = result && result.error === "charts_failed";
            refs.subtitle.textContent = failed ? "扫描失败" : "暂无新的推荐";
            refs.body.innerHTML = `<div class="radar-modal-state"><span>${failed ? "雷达扫描失败，请检查网络后重试" : "你已经拥有这些榜单的全部推荐歌曲，试试去搜索发现新歌吧"}</span>${failed ? '<button class="radar-modal-btn ghost" id="radarRetryBtn" type="button">重试</button>' : ""}</div>`;
            const retry = refs.body.querySelector("#radarRetryBtn");
            if (retry) retry.addEventListener("click", () => refreshRadarList(refs));
            return;
        }
        refs.items = result.songs;
        // 换一批后广播新批次：首页私人雷达卡的封面同步跟随第一首歌
        try { window.dispatchEvent(new CustomEvent("rf:radar-batch", { detail: { songs: refs.items } })); } catch (_) { /* ignore */ }
        // 记录本批到历史 + 本次会话已展示，供"换一批"和下次打开避开
        const keys = refs.items.map((s) => getSongKey(s)).filter(Boolean);
        keys.forEach((k) => refs.sessionShownKeys.add(k));
        writeRadarHistory(keys);
        // 默认不勾选：像播放队列批量模式一样，由用户自己点选/拖选后再加入
        refs.selected = new Set();

        const parts = [];
        if (result.charts && result.charts.length) parts.push(`榜单：${result.charts.join(" / ")}`);
        if (result.tasteArtists && result.tasteArtists.length) parts.push(`猜你喜欢：${result.tasteArtists.join("、")}`);
        refs.subtitle.textContent = (parts.join(" · ") || "为你精选 20 首") + " · 勾选或拖选后再加入";

        renderRadarList(refs);
        syncRadarSelection(refs);
        refs.selectAll.disabled = false;
    } catch (e) {
        refs.subtitle.textContent = "扫描出错";
        refs.body.innerHTML = '<div class="radar-modal-state"><span>雷达扫描出错，请稍后重试</span><button class="radar-modal-btn ghost" id="radarRetryBtn" type="button">重试</button></div>';
        const retry = refs.body.querySelector("#radarRetryBtn");
        if (retry) retry.addEventListener("click", () => refreshRadarList(refs));
    } finally {
        refs.loading = false;
        refs.refreshBtn.disabled = false;
        refs.selectAll.disabled = refs.items.length === 0;
    }
}

async function importRadarSelection(refs, { play }) {
    if (!refs.ctx) return;
    const { state, callbacks } = refs.ctx;
    const chosen = refs.items.filter((_, idx) => refs.selected.has(idx));
    if (!chosen.length) return;

    const playlist = Array.isArray(state.playlistSongs) ? state.playlistSongs.slice() : [];
    const existingKeys = new Set(playlist.map((s) => getSongKey(s)).filter(Boolean));
    const appended = [];
    let firstExistingIndex = -1;

    chosen.forEach((song) => {
        const key = getSongKey(song);
        if (key && existingKeys.has(key)) {
            if (firstExistingIndex < 0) {
                const idx = playlist.findIndex((p) => getSongKey(p) === key);
                if (idx >= 0) firstExistingIndex = idx;
            }
            return;
        }
        appended.push(song);
        if (key) existingKeys.add(key);
    });

    const appendedStart = playlist.length;
    if (appended.length > 0) {
        state.playlistSongs = playlist.concat(appended);
        state.currentPlaylist = "playlist";
        state.currentList = "playlist";
        writeRadarHistory(appended.map((s) => getSongKey(s)).filter(Boolean));
        if (typeof callbacks.renderPlaylist === "function") callbacks.renderPlaylist();
        if (typeof callbacks.updatePlaylistHighlight === "function") callbacks.updatePlaylistHighlight();
    }

    // 自动续播：勾选了就打开电台模式（播完这批自动续相似歌曲）
    let radioOn = false;
    if (refs.autoRadio && refs.autoRadio.checked) {
        if (!state.radioMode) setRadioEnabled(true, state, { silent: true });
        radioOn = Boolean(state.radioMode);
    }

    const startIndex = appended.length > 0 ? appendedStart : Math.max(0, firstExistingIndex);
    closeRadarModal(refs);

    if (play) {
        if (typeof callbacks.playPlaylistSong === "function" && state.playlistSongs.length > 0) {
            try {
                await callbacks.playPlaylistSong(startIndex);
            } catch (e) { /* 播放失败内部已提示 */ }
        }
    }

    if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();

    const parts = [];
    parts.push(appended.length > 0 ? `新增 ${appended.length} 首到播放列表` : "所选歌曲已全部在播放列表中");
    if (radioOn) parts.push("📻 已开启电台续播");
    showNotification(`探索雷达：${parts.join("，")}`, appended.length > 0 ? "success" : "info");
}

/**
 * 打开探索雷达预览弹窗（供 app.js 的 exploreOnlineMusic 调用）
 */
export async function openRadarExplorer({ state, dom, callbacks = {}, genresOverride = null }) {
    const refs = ensureRadarModal();
    refs.ctx = { state, dom, callbacks, genresOverride };
    refs.sessionShownKeys = new Set();
    refs.items = [];
    refs.selected = new Set();
    refs.selectMode = false;
    refs.body.classList.remove("radar-select-mode");
    refs.overlay.classList.add("show");
    refs.overlay.setAttribute("aria-hidden", "false");
    document.body.classList.add("radar-modal-open");
    await refreshRadarList(refs);
}
