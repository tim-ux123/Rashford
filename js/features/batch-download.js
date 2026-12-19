/**
 * Rashford 批量下载模块
 * - zip  模式：并发 2 取回所有歌曲 → 纯前端打包为「仅存储」ZIP（无需第三方库，支持 UTF-8 文件名）→ 一次浏览器下载
 * - each 模式：逐首顺序触发浏览器下载（间隔 550ms，避免被浏览器拦截）
 * 取流复用 core/audio.js 的 fetchSongBlobForDownload（同源 /stream 优先，换源/缓存均由 relay 处理）
 */

import { fetchSongBlobForDownload } from "../core/audio.js";
import { showNotification } from "./settings.js";

let activeBatch = null;

/* ---------- CRC32 与 ZIP（store 方式）打包 ---------- */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(d = new Date()) {
    const time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1F);
    const date = (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
    return { time, date };
}

function buildZipBlob(entries) {
    const enc = new TextEncoder();
    const { time, date } = dosDateTime();
    const parts = [];
    const central = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBytes = enc.encode(entry.name);
        const data = entry.data;
        const crc = crc32(data);
        const size = data.length;

        const local = new Uint8Array(30 + nameBytes.length);
        const ldv = new DataView(local.buffer);
        ldv.setUint32(0, 0x04034b50, true);
        ldv.setUint16(4, 20, true);          // version needed
        ldv.setUint16(6, 0x0800, true);      // UTF-8 文件名
        ldv.setUint16(8, 0, true);           // 存储（不压缩）
        ldv.setUint16(10, time, true);
        ldv.setUint16(12, date, true);
        ldv.setUint32(14, crc, true);
        ldv.setUint32(18, size, true);       // compressed size
        ldv.setUint32(22, size, true);       // uncompressed size
        ldv.setUint16(26, nameBytes.length, true);
        ldv.setUint16(28, 0, true);
        local.set(nameBytes, 30);
        parts.push(local, data);

        const cd = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cd.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);           // extra len
        cv.setUint16(32, 0, true);           // comment len
        cv.setUint16(34, 0, true);           // disk start
        cv.setUint16(36, 0, true);           // internal attr
        cv.setUint32(38, 0, true);           // external attr
        cv.setUint32(42, offset, true);      // local header offset
        cd.set(nameBytes, 46);
        central.push(cd);

        offset += local.length + size;
    }

    const cdSize = central.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return new Blob([...parts, ...central, eocd], { type: "application/zip" });
}

function uniqueFileName(used, name) {
    if (!used.has(name)) {
        used.add(name);
        return name;
    }
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let i = 2;
    let candidate = `${base} (${i})${ext}`;
    while (used.has(candidate)) {
        i++;
        candidate = `${base} (${i})${ext}`;
    }
    used.add(candidate);
    return candidate;
}

function formatStamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function cancelBatchDownload() {
    if (!activeBatch) return;
    activeBatch.cancelled = true;
    try { activeBatch.controller.abort(); } catch (_) { /* ignore */ }
}

/* ---------- 写入用户选择的文件夹/磁盘（File System Access API） ---------- */
async function writeBlobToDir(dirHandle, filename, blob) {
    const fh = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blob);
    await writable.close();
}

async function fileExistsInDir(dirHandle, filename) {
    try {
        await dirHandle.getFileHandle(filename);
        return true;
    } catch (e) {
        return false;
    }
}

async function uniqueNameInDir(dirHandle, name) {
    if (!(await fileExistsInDir(dirHandle, name))) return name;
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let i = 2;
    let candidate = `${base} (${i})${ext}`;
    while (await fileExistsInDir(dirHandle, candidate)) {
        i++;
        candidate = `${base} (${i})${ext}`;
    }
    return candidate;
}

/* ---------- 记忆选择的下载文件夹（IndexedDB 保存句柄） ---------- */
const HANDLE_DB = "rashford-fs";
const HANDLE_STORE = "handles";
const HANDLE_KEY = "downloadDir";
const QUALITY_KEY = "rashfordBatchDownloadQuality";
const DEST_KEY = "rashfordBatchDownloadDest";
let cachedDirHandle = null;

function openHandleDB() {
    return new Promise((resolve, reject) => {
        try {
            const req = indexedDB.open(HANDLE_DB, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        } catch (e) { reject(e); }
    });
}

async function saveDirHandleToDB(handle) {
    try {
        const db = await openHandleDB();
        await new Promise((res, rej) => {
            const tx = db.transaction(HANDLE_STORE, "readwrite");
            tx.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
        db.close();
    } catch (e) { /* 忽略持久化失败 */ }
}

async function loadDirHandleFromDB() {
    try {
        const db = await openHandleDB();
        const handle = await new Promise((res, rej) => {
            const tx = db.transaction(HANDLE_STORE, "readonly");
            const rq = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY);
            rq.onsuccess = () => res(rq.result || null);
            rq.onerror = () => rej(rq.error);
        });
        db.close();
        return handle || null;
    } catch (e) {
        return null;
    }
}

if (typeof indexedDB !== "undefined") {
    loadDirHandleFromDB().then((h) => { if (h && !cachedDirHandle) cachedDirHandle = h; }).catch(() => {});
}

function isFolderPickerSupported() {
    return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

function dirDisplayName(handle) {
    return handle && handle.name ? handle.name : "已选文件夹";
}

/* ---------- 批量下载设置弹窗（音质 + 保存位置） ---------- */
let dialogBound = false;
let dialogState = { songs: [], dom: null, mode: "zip", quality: "320", dest: "default" };

function updateDialogQualityUI() {
    const wrap = document.getElementById("bdmQuality");
    if (!wrap) return;
    wrap.querySelectorAll("[data-quality]").forEach((btn) => {
        btn.classList.toggle("is-active", btn.getAttribute("data-quality") === dialogState.quality);
    });
}

function updateDialogDestUI() {
    const defBtn = document.getElementById("bdmDestDefault");
    const folderBtn = document.getElementById("bdmDestFolder");
    const labelEl = document.getElementById("bdmFolderLabel");
    const hintEl = document.getElementById("bdmDirHint");
    const supported = isFolderPickerSupported();
    if (defBtn) defBtn.classList.toggle("is-active", dialogState.dest !== "folder");
    if (folderBtn) folderBtn.classList.toggle("is-active", dialogState.dest === "folder" && Boolean(cachedDirHandle));
    if (labelEl) {
        labelEl.textContent = cachedDirHandle
            ? `保存到文件夹「${dirDisplayName(cachedDirHandle)}」（点击可更换）`
            : "选择文件夹 / 磁盘（含 U 盘）…";
    }
    if (hintEl) {
        if (!supported) {
            hintEl.textContent = "当前浏览器不支持选择文件夹/磁盘，将保存到浏览器默认下载文件夹（桌面 Chrome / Edge 支持选择，含 U 盘目录）";
        } else if (cachedDirHandle && dialogState.dest === "folder") {
            hintEl.textContent = `已选择「${dirDisplayName(cachedDirHandle)}」：下载的文件（含 ZIP）会直接写入该文件夹，不再经过浏览器下载列表`;
        } else {
            hintEl.textContent = "可选择任意文件夹或 U 盘目录直接保存（在系统选择框中选中 U 盘里的文件夹即可；如无法选盘根目录请在 U 盘内新建或选择一个文件夹）";
        }
    }
}

function closeBatchDownloadDialog() {
    const modal = document.getElementById("batchDownloadModal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
}

async function pickDownloadFolder() {
    if (!isFolderPickerSupported()) {
        showNotification("当前浏览器不支持选择文件夹，请使用桌面 Chrome / Edge", "info", dialogState.dom);
        return;
    }
    try {
        const handle = await window.showDirectoryPicker({ id: "rashford-download", mode: "readwrite" });
        cachedDirHandle = handle;
        saveDirHandleToDB(handle);
        dialogState.dest = "folder";
        updateDialogDestUI();
    } catch (e) { /* 用户取消选择 */ }
}

async function startBatchDownloadFromDialog() {
    const st = dialogState;
    let dirHandle = null;
    if (st.dest === "folder" && cachedDirHandle) {
        try {
            const r = typeof cachedDirHandle.requestPermission === "function"
                ? await cachedDirHandle.requestPermission({ mode: "readwrite" })
                : "granted";
            if (r === "granted") dirHandle = cachedDirHandle;
            else showNotification("未获得文件夹读写权限，已改为保存到浏览器默认下载文件夹", "info", st.dom);
        } catch (e) {
            dirHandle = null;
        }
    }
    try {
        localStorage.setItem(QUALITY_KEY, st.quality);
        localStorage.setItem(DEST_KEY, dirHandle ? "folder" : "default");
    } catch (e) { /* ignore */ }
    closeBatchDownloadDialog();
    await downloadSongsBatch(st.songs, st.quality, st.dom, st.mode, { dirHandle });
}

function bindBatchDownloadDialogOnce() {
    if (dialogBound) return;
    dialogBound = true;
    const modal = document.getElementById("batchDownloadModal");
    if (!modal) return;
    modal.addEventListener("click", (e) => {
        if (e.target === modal) { closeBatchDownloadDialog(); return; }
        if (e.target.closest("#bdmCloseBtn") || e.target.closest("#bdmCancelBtn")) {
            closeBatchDownloadDialog();
            return;
        }
        const qBtn = e.target.closest("[data-quality]");
        if (qBtn) {
            dialogState.quality = qBtn.getAttribute("data-quality") || "320";
            updateDialogQualityUI();
            return;
        }
        if (e.target.closest("#bdmDestDefault")) {
            dialogState.dest = "default";
            updateDialogDestUI();
            return;
        }
        if (e.target.closest("#bdmDestFolder")) {
            if (cachedDirHandle) {
                dialogState.dest = "folder";
                updateDialogDestUI();
                // 再次点击已选文件夹按钮可重新选择
                if (e.detail >= 2) pickDownloadFolder();
            } else {
                pickDownloadFolder();
            }
            return;
        }
        if (e.target.closest("#bdmStartBtn")) {
            startBatchDownloadFromDialog();
        }
    });
    // 更换文件夹的小按钮：点击已选文件夹名称再次选择
    const folderBtn = document.getElementById("bdmDestFolder");
    if (folderBtn) {
        folderBtn.addEventListener("contextmenu", (e) => { e.preventDefault(); pickDownloadFolder(); });
    }
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            const m = document.getElementById("batchDownloadModal");
            if (m && m.classList.contains("open")) {
                e.stopPropagation();
                closeBatchDownloadDialog();
            }
        }
    }, true);
}

/**
 * 打开批量下载设置弹窗（选择音质与保存位置后再下载）
 */
export function openBatchDownloadDialog(songs, dom = null, mode = "zip", defaultQuality = "320") {
    const list = (Array.isArray(songs) ? songs : []).filter(Boolean);
    if (!list.length) {
        showNotification("请先选择要下载的歌曲", "info", dom);
        return;
    }
    if (activeBatch) {
        showNotification("已有下载任务进行中，请等待完成或先取消", "info", dom);
        return;
    }
    if (mode === "zip") {
        const isMobileView = Boolean(window.__SOLARA_IS_MOBILE || document.body?.classList.contains("mobile-view"));
        const maxZip = isMobileView ? 8 : 15;
        if (list.length > maxZip) {
            showNotification(`一次最多打包 ${maxZip} 首，请分批下载或改用「逐首下载」`, "info", dom);
            return;
        }
    }
    bindBatchDownloadDialogOnce();
    const modal = document.getElementById("batchDownloadModal");
    if (!modal) return;

    let quality = defaultQuality || "320";
    try {
        const savedQ = localStorage.getItem(QUALITY_KEY);
        if (["128", "192", "320", "999"].includes(savedQ)) quality = savedQ;
    } catch (e) { /* ignore */ }
    let dest = "default";
    try {
        if (localStorage.getItem(DEST_KEY) === "folder" && cachedDirHandle) dest = "folder";
    } catch (e) { /* ignore */ }

    dialogState = { songs: list, dom, mode, quality, dest };

    const titleEl = document.getElementById("bdmTitle");
    const countEl = document.getElementById("bdmCount");
    const startEl = document.getElementById("bdmStartBtn");
    if (titleEl) titleEl.textContent = mode === "zip" ? "打包下载（ZIP）" : "逐首下载";
    if (countEl) countEl.textContent = `已选 ${list.length} 首 · 可按需调整音质与保存位置`;
    if (startEl) startEl.textContent = mode === "zip" ? "开始打包下载" : "开始逐首下载";

    updateDialogQualityUI();
    updateDialogDestUI();
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
}

/**
 * 批量下载选中歌曲
 * @param {Array} songs 歌曲对象数组
 * @param {string} quality 音质代码（跟随当前播放音质）
 * @param {Object} dom DOM 引用
 * @param {"zip"|"each"} mode 下载方式
 */
export async function downloadSongsBatch(songs, quality = "320", dom = null, mode = "zip", options = {}) {
    const list = (Array.isArray(songs) ? songs : []).filter(Boolean);
    if (!list.length) {
        showNotification("请先选择要下载的歌曲", "info", dom);
        return;
    }
    if (activeBatch) {
        showNotification("已有下载任务进行中，请等待完成或先取消", "info", dom);
        return;
    }
    const dirHandle = options && options.dirHandle ? options.dirHandle : null;

    const isMobileView = Boolean(window.__SOLARA_IS_MOBILE || document.body?.classList.contains("mobile-view"));
    if (mode === "zip") {
        const maxZip = isMobileView ? 8 : 15;
        if (list.length > maxZip) {
            showNotification(`一次最多打包 ${maxZip} 首，请分批下载或改用「逐首下载」`, "info", dom);
            return;
        }
    }

    const statusEl = document.getElementById("searchDownloadStatus");
    const textEl = document.getElementById("sdlText");
    const fillEl = document.getElementById("sdlBarFill");
    const cancelBtn = document.getElementById("sdlCancelBtn");
    if (cancelBtn && !cancelBtn.__bound) {
        cancelBtn.__bound = true;
        cancelBtn.addEventListener("click", cancelBatchDownload);
    }
    const setStatus = (text, pct) => {
        if (statusEl) statusEl.hidden = false;
        if (textEl) textEl.textContent = text;
        if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    };
    const hideStatus = () => {
        if (statusEl) statusEl.hidden = true;
        if (fillEl) fillEl.style.width = "0%";
    };

    const batch = { cancelled: false, controller: new AbortController() };
    activeBatch = batch;
    const total = list.length;

    try {
        if (mode === "zip") {
            const results = new Array(total).fill(null);
            const failed = [];
            let next = 0;
            let processed = 0;
            setStatus(`开始下载（共 ${total} 首）…`, 0);

            const worker = async () => {
                while (!batch.cancelled) {
                    const i = next++;
                    if (i >= total) return;
                    const song = list[i];
                    setStatus(`正在下载 ${Math.min(processed + 1, total)}/${total} · ${song.name || "未知歌曲"}`, (processed / total) * 100);
                    try {
                        results[i] = await fetchSongBlobForDownload(song, quality, batch.controller.signal);
                    } catch (e) {
                        if (!(e && e.name === "AbortError") && !batch.cancelled) failed.push(song);
                    } finally {
                        processed++;
                        if (!batch.cancelled) setStatus(`正在下载 ${processed}/${total}…`, (processed / total) * 100);
                    }
                }
            };
            await Promise.all([worker(), worker()]);

            if (batch.cancelled) {
                hideStatus();
                showNotification("已取消批量下载", "info", dom);
                return;
            }
            const okItems = results.filter(Boolean);
            if (!okItems.length) {
                hideStatus();
                showNotification("下载失败，请稍后重试", "error", dom);
                return;
            }
            setStatus("正在打包 ZIP…", 100);
            const used = new Set();
            const entries = [];
            for (const it of okItems) {
                entries.push({ name: uniqueFileName(used, it.filename), data: new Uint8Array(await it.blob.arrayBuffer()) });
            }
            const zipBlob = buildZipBlob(entries);
            const zipName = `Rashford-批量下载-${formatStamp()}.zip`;
            if (dirHandle) {
                try {
                    const finalZipName = await uniqueNameInDir(dirHandle, zipName);
                    await writeBlobToDir(dirHandle, finalZipName, zipBlob);
                    hideStatus();
                    showNotification(`已保存 ${okItems.length} 首到「${dirDisplayName(dirHandle)}」：${finalZipName}${failed.length ? `（失败 ${failed.length} 首）` : ""}`, failed.length ? "info" : "success", dom);
                } catch (e) {
                    triggerBlobDownload(zipBlob, zipName);
                    hideStatus();
                    showNotification(`写入文件夹失败，已改为保存到浏览器默认下载文件夹`, "info", dom);
                }
            } else {
                triggerBlobDownload(zipBlob, zipName);
                hideStatus();
                showNotification(`已打包下载 ${okItems.length} 首${failed.length ? `，失败 ${failed.length} 首` : ""}`, failed.length ? "info" : "success", dom);
            }
            return;
        }

        // each 模式：逐首顺序下载
        let okCount = 0;
        let failCount = 0;
        for (let i = 0; i < total; i++) {
            if (batch.cancelled) break;
            const song = list[i];
            setStatus(`正在下载 ${i + 1}/${total} · ${song.name || "未知歌曲"}`, (i / total) * 100);
            try {
                const item = await fetchSongBlobForDownload(song, quality, batch.controller.signal);
                if (dirHandle) {
                    const fname = await uniqueNameInDir(dirHandle, item.filename);
                    await writeBlobToDir(dirHandle, fname, item.blob);
                } else {
                    triggerBlobDownload(item.blob, item.filename);
                }
                okCount++;
            } catch (e) {
                if (!(e && e.name === "AbortError")) failCount++;
            }
            if (batch.cancelled) break;
            setStatus(`正在下载 ${i + 1}/${total} · ${song.name || "未知歌曲"}`, ((i + 1) / total) * 100);
            // 走默认浏览器下载时间隔触发下一首，避免被拦截；写入文件夹模式无需等待
            await new Promise((r) => setTimeout(r, dirHandle ? 40 : 550));
        }
        hideStatus();
        if (batch.cancelled) {
            showNotification(`已取消逐首下载${okCount ? `（已完成 ${okCount} 首）` : ""}`, "info", dom);
        } else if (dirHandle) {
            showNotification(`已保存 ${okCount} 首到「${dirDisplayName(dirHandle)}」${failCount ? `，失败 ${failCount} 首` : ""}`, failCount ? "info" : "success", dom);
        } else {
            showNotification(`已开始逐首下载 ${okCount} 首${failCount ? `，失败 ${failCount} 首` : ""}`, failCount ? "info" : "success", dom);
        }
    } catch (e) {
        hideStatus();
        showNotification("批量下载失败，请稍后重试", "error", dom);
    } finally {
        if (activeBatch === batch) activeBatch = null;
    }
}
