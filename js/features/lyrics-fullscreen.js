/**
 * Rashford 全屏歌词模式
 * 网易云式双栏舞台：左侧旋转黑胶唱片（封面）+ 右侧放大同步歌词
 * 当前行高亮 + 远近景深渐隐 + 点词跳转 + 播放暂停联动唱片转动
 * 独立自管理（400ms 同步循环），不干扰侧栏歌词面板
 */

let open = false;
let syncTimer = null;
let lastIndex = -2;
let renderedKey = "";
let lastSongKey = "";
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
        disc: document.getElementById("fsDisc"),
        discCover: document.getElementById("fsDiscCover"),
        tonearm: document.getElementById("fsTonearm"),
        playBtn: document.getElementById("fsPlayBtn"),
        prevBtn: document.getElementById("fsPrevBtn"),
        nextBtn: document.getElementById("fsNextBtn"),
        progress: document.getElementById("fsProgress"),
        progressFill: document.getElementById("fsProgressFill"),
        timeCur: document.getElementById("fsTimeCur"),
        timeTotal: document.getElementById("fsTimeTotal"),
        scroll: document.getElementById("fsLyricsScroll"),
        content: document.getElementById("fsLyricsContent"),
    };
}

let bgCanvas = null;

/* 背景 = 封面降采样到 40px 的 dataURL：模糊半径只需 24px，GPU 开销大幅下降 */
function setBlurredBg(src) {
    const { bg } = els();
    if (!bg) return;
    if (!src) {
        bg.style.backgroundImage = "";
        return;
    }
    try {
        const im = new Image();
        im.crossOrigin = "anonymous";
        im.onload = () => {
            if (!bgCanvas) bgCanvas = document.createElement("canvas");
            bgCanvas.width = 40;
            bgCanvas.height = 40;
            const ctx = bgCanvas.getContext("2d");
            ctx.drawImage(im, 0, 0, 40, 40);
            bg.style.backgroundImage = `url("${bgCanvas.toDataURL("image/jpeg", 0.7)}")`;
        };
        im.onerror = () => {
            bg.style.backgroundImage = `url("${src}")`;
        };
        im.src = src;
    } catch (e) {
        bg.style.backgroundImage = `url("${src}")`;
    }
}

function fmtFsTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function updateFsProgress(dom) {
    const { progressFill, timeCur, timeTotal } = els();
    const a = dom.audioPlayer;
    if (!a) return;
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
    if (progressFill) progressFill.style.width = dur ? `${Math.min(100, (a.currentTime / dur) * 100)}%` : "0%";
    if (timeCur) timeCur.textContent = fmtFsTime(a.currentTime);
    if (timeTotal) timeTotal.textContent = fmtFsTime(dur);
}

function currentCoverSrc(dom) {
    const imgs = dom.albumCover ? Array.from(dom.albumCover.querySelectorAll("img")) : [];
    const img = imgs.find((i) => i.classList.contains("cover-shown") && !i.classList.contains("cover-leave"))
        || imgs[imgs.length - 1]
        || null;
    return img && img.src ? img.src : "";
}

function setDiscCover(src) {
    const { discCover } = els();
    if (!discCover) return;
    if (src) {
        discCover.innerHTML = `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer">`;
    } else {
        discCover.innerHTML = '<i class="fas fa-music"></i>';
    }
}

function songKeyOf(state) {
    const s = state.currentSong || {};
    return `${s.source || ""}_${s.id || ""}_${s.name || ""}`;
}

function renderLines(state) {
    const { content } = els();
    if (!state.lyricsData || state.lyricsData.length === 0) {
        content.innerHTML = '<div class="fs-line fs-empty">暂无歌词</div>';
        return;
    }
    content.innerHTML = state.lyricsData
        .map((l, i) => `<div class="fs-line" data-index="${i}" data-time="${l.time}">${esc(l.text)}${l.trans ? `<span class="fs-line-trans">${esc(l.trans)}</span>` : ""}</div>`)
        .join("");
    lastIndex = -2;
}

function sync(state, dom) {
    const { content, scroll } = els();
    if (!open) return;

    // 全屏期间切歌：刷新背景/标题/唱片封面，歌词迟到时由 renderedKey 变化自动重渲染
    const songKey = songKeyOf(state);
    if (songKey !== lastSongKey) {
        lastSongKey = songKey;
        refreshSongMeta(state, dom);
    }

    if (!state.lyricsData || state.lyricsData.length === 0) {
        updateFsProgress(dom);
        return;
    }

    // 全屏期间切歌/歌词迟到加载：行数或首行变化时自动重渲染
    const key = `${state.lyricsData.length}:${state.lyricsData[0].text}`;
    if (key !== renderedKey) {
        renderedKey = key;
        renderLines(state);
    }

    const t = dom.audioPlayer ? dom.audioPlayer.currentTime : 0;
    updateFsProgress(dom);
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

function refreshSongMeta(state, dom) {
    const { name, artist } = els();
    const cover = currentCoverSrc(dom);
    setBlurredBg(cover);
    const song = state.currentSong || {};
    name.textContent = song.name || (dom.currentSongTitle ? dom.currentSongTitle.textContent : "");
    const ar = Array.isArray(song.artist) ? song.artist.join(" / ") : song.artist;
    artist.textContent = ar || (dom.currentSongArtist ? dom.currentSongArtist.textContent : "");
    setDiscCover(cover);
    renderedKey = "";
    lastIndex = -2;
    userScrolled = false;
    if (typeof scrollResumeTimer === "number") { clearTimeout(scrollResumeTimer); scrollResumeTimer = null; }
    const { scroll } = els();
    if (scroll) scroll.scrollTop = 0;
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
    const { overlay, disc } = els();
    if (!overlay || open) return;

    refreshSongMeta(state, dom);
    renderLines(state);
    open = true;
    overlay.classList.add("open");
    overlay.setAttribute("aria-hidden", "false");
    document.body.classList.add("fs-lyrics-lock");
    if (disc && dom.audioPlayer && !dom.audioPlayer.paused) disc.classList.add("spinning");
    updateFsProgress(dom);
    sync(state, dom);
    syncTimer = setInterval(() => sync(state, dom), 400);
}

function bindFsControls(state, dom) {
    const { playBtn, prevBtn, nextBtn, progress } = els();
    const audio = dom.audioPlayer;
    if (!audio) return;

    const syncPlayUi = () => {
        const playing = !audio.paused && !audio.ended;
        if (playBtn) playBtn.innerHTML = playing ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play"></i>';
        const { disc, tonearm } = els();
        if (disc) disc.classList.toggle("spinning", playing);
        if (tonearm) tonearm.classList.toggle("on", playing);
    };
    if (!audio.__fsCtlBound) {
        audio.__fsCtlBound = true;
        audio.addEventListener("play", syncPlayUi);
        audio.addEventListener("pause", syncPlayUi);
        audio.addEventListener("ended", syncPlayUi);
        audio.addEventListener("timeupdate", () => { if (open) updateFsProgress(dom); });
    }
    syncPlayUi();

    if (playBtn) playBtn.addEventListener("click", () => {
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
    });
    if (prevBtn) prevBtn.addEventListener("click", () => window.playPrevious?.());
    if (nextBtn) nextBtn.addEventListener("click", () => window.playNext?.());
    if (progress) progress.addEventListener("click", (e) => {
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        if (!dur) return;
        const r = progress.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        audio.currentTime = dur * ratio;
        updateFsProgress(dom);
    });
}

export function initFullscreenLyrics(state, dom) {
    const { overlay, disc } = els();
    if (!overlay) return;

    bindInteractions(state, dom);
    bindFsControls(state, dom);

    // 唱片随播放/暂停转动
    if (disc && dom.audioPlayer && !dom.audioPlayer.__fsDiscBound) {
        dom.audioPlayer.__fsDiscBound = true;
        dom.audioPlayer.addEventListener("play", () => disc.classList.add("spinning"));
        dom.audioPlayer.addEventListener("pause", () => disc.classList.remove("spinning"));
        dom.audioPlayer.addEventListener("ended", () => disc.classList.remove("spinning"));
    }

    document.getElementById("fsLyricsExit").addEventListener("click", closeFullscreenLyrics);

    // 网易云式交互：点击左下角小封面展开全屏歌词舞台（无在播歌曲时不响应）
    const miniCover = document.getElementById("pnCover");
    if (miniCover) {
        miniCover.title = "展开播放页";
        miniCover.addEventListener("click", () => {
            const audio = dom.audioPlayer;
            const hasSong = Boolean(state.currentSong) || Boolean(audio && audio.getAttribute("src"));
            if (!hasSong) return;
            toggle(state, dom);
        });
    }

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
