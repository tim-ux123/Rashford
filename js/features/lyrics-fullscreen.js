/**
 * Rashford 全屏歌词模式
 * 网易云式沉浸大歌词：封面虚化背景 + 当前行放大高亮 + 平滑滚动 + 点词跳转
 * 独立自管理（400ms 同步循环），不干扰侧栏歌词面板
 */

let open = false;
let syncTimer = null;
let lastIndex = -2;
let renderedKey = "";
let userScrolled = false;
let scrollResumeTimer = null;

function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function els() {
    return {
        overlay: document.getElementById("fullscreenLyrics"),
        bg: document.getElementById("fsLyricsBg"),
        name: document.getElementById("fsSongName"),
        artist: document.getElementById("fsSongArtist"),
        scroll: document.getElementById("fsLyricsScroll"),
        content: document.getElementById("fsLyricsContent"),
    };
}

function renderLines(state) {
    const { content } = els();
    if (!state.lyricsData || state.lyricsData.length === 0) {
        content.innerHTML = '<div class="fs-line fs-empty">暂无歌词</div>';
        return;
    }
    content.innerHTML = state.lyricsData
        .map((l, i) => `<div class="fs-line" data-index="${i}" data-time="${l.time}">${esc(l.text)}</div>`)
        .join("");
    lastIndex = -2;
}

function sync(state, dom) {
    const { content, scroll } = els();
    if (!open || !state.lyricsData || state.lyricsData.length === 0) return;

    // 全屏期间切歌/歌词迟到加载：行数或首行变化时自动重渲染
    const key = `${state.lyricsData.length}:${state.lyricsData[0].text}`;
    if (key !== renderedKey) {
        renderedKey = key;
        renderLines(state);
    }

    const t = dom.audioPlayer ? dom.audioPlayer.currentTime : 0;
    let idx = -1;
    for (let i = 0; i < state.lyricsData.length; i++) {
        if (state.lyricsData[i].time <= t) idx = i;
        else break;
    }
    if (idx === lastIndex) return;
    lastIndex = idx;

    content.querySelectorAll(".fs-line").forEach((el, i) => {
        el.classList.toggle("fs-current", i === idx);
        // 距离当前行的远近决定透明度，形成景深渐隐
        const dist = Math.abs(i - idx);
        el.style.opacity = dist === 0 ? "1" : dist <= 2 ? "0.55" : dist <= 4 ? "0.3" : "0.16";
    });

    if (userScrolled) return;
    const cur = content.children[idx];
    if (cur && cur.classList.contains("fs-line")) {
        const target = cur.offsetTop - scroll.clientHeight / 2 + cur.clientHeight / 2;
        scroll.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    }
}

function bindInteractions(state, dom) {
    const { content, scroll } = els();

    // 点词即播
    content.addEventListener("click", (e) => {
        const line = e.target.closest(".fs-line[data-time]");
        if (!line || !dom.audioPlayer) return;
        const time = parseFloat(line.getAttribute("data-time"));
        if (Number.isFinite(time)) {
            dom.audioPlayer.currentTime = time;
            if (dom.audioPlayer.paused) dom.audioPlayer.play().catch(() => {});
            userScrolled = false;
            lastIndex = -2;
            sync(state, dom);
        }
    });

    // 手动滚动 4 秒后自动恢复跟随
    scroll.addEventListener("wheel", () => {
        userScrolled = true;
        if (scrollResumeTimer) clearTimeout(scrollResumeTimer);
        scrollResumeTimer = setTimeout(() => {
            userScrolled = false;
            lastIndex = -2;
        }, 4000);
    }, { passive: true });
}

export function closeFullscreenLyrics() {
    if (!open) return;
    open = false;
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
    const { overlay } = els();
    overlay.classList.remove("open");
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("fs-lyrics-lock");
}

export function openFullscreenLyrics(state, dom) {
    const { overlay, bg, name, artist } = els();
    if (!overlay || open) return;

    // 背景 = 当前封面虚化
    const imgs = dom.albumCover ? Array.from(dom.albumCover.querySelectorAll("img")) : [];
    const img = imgs.find((i) => i.classList.contains("cover-shown") && !i.classList.contains("cover-leave"))
        || imgs[imgs.length - 1]
        || null;
    if (img && img.src) {
        bg.style.backgroundImage = `url("${img.src}")`;
    } else {
        bg.style.backgroundImage = "";
    }

    // 标题信息
    const song = state.currentSong || {};
    name.textContent = song.name || (dom.currentSongTitle ? dom.currentSongTitle.textContent : "");
    const ar = Array.isArray(song.artist) ? song.artist.join(" / ") : song.artist;
    artist.textContent = ar || (dom.currentSongArtist ? dom.currentSongArtist.textContent : "");

    renderLines(state);
    open = true;
    userScrolled = false;
    overlay.classList.add("open");
    overlay.setAttribute("aria-hidden", "false");
    document.body.classList.add("fs-lyrics-lock");
    lastIndex = -2;
    sync(state, dom);
    syncTimer = setInterval(() => sync(state, dom), 400);
}

export function initFullscreenLyrics(state, dom) {
    const { overlay } = els();
    if (!overlay) return;

    bindInteractions(state, dom);

    document.getElementById("fsLyricsExit").addEventListener("click", closeFullscreenLyrics);
    const btn = document.getElementById("fullscreenLyricsBtn");
    if (btn) btn.addEventListener("click", () => toggle(state, dom));

    document.addEventListener("keydown", (e) => {
        if (e.target.matches("input, textarea")) return;
        if (e.key === "Escape" && open) closeFullscreenLyrics();
        if ((e.key === "l" || e.key === "L") && !e.ctrlKey && !e.metaKey && !e.altKey) toggle(state, dom);
    });
}

function toggle(state, dom) {
    if (open) closeFullscreenLyrics();
    else openFullscreenLyrics(state, dom);
}
