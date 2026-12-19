/**
 * Solara LRC 歌词解析引擎、时间轴平滑对齐与双端同步高亮
 */

import { API } from "../constants.js";

export function parseLyrics(lyricText, state, transText) {
    const lineRe = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;
    const lines = lyricText.split('\n');
    const lyrics = [];

    lines.forEach(line => {
        const match = line.match(lineRe);
        if (match) {
            const minutes = parseInt(match[1]);
            const seconds = parseInt(match[2]);
            const milliseconds = parseInt(match[3].padEnd(3, '0'));
            const time = minutes * 60 + seconds + milliseconds / 1000;
            const text = match[4].trim();

            if (text) {
                lyrics.push({ time, text });
            }
        }
    });

    // 翻译双行：把 tlyric 按时间轴就近对齐到主歌词行（容差 0.6 秒）
    if (transText) {
        const trans = [];
        transText.split('\n').forEach(line => {
            const match = line.match(lineRe);
            if (!match) return;
            const text = match[4].trim();
            if (!text) return;
            const time = parseInt(match[1]) * 60 + parseInt(match[2]) + parseInt(match[3].padEnd(3, '0')) / 1000;
            trans.push({ time, text });
        });
        trans.sort((a, b) => a.time - b.time);
        lyrics.forEach(l => {
            let best = null;
            let bestDiff = 0.601;
            for (const t of trans) {
                const diff = Math.abs(t.time - l.time);
                if (diff < bestDiff) { bestDiff = diff; best = t; }
                if (t.time - l.time > 0.601) break;
            }
            if (best) l.trans = best.text;
        });
    }

    state.lyricsData = lyrics.sort((a, b) => a.time - b.time);
}

export function setLyricsContentHtml(html, dom) {
    if (dom.lyricsContent) {
        dom.lyricsContent.innerHTML = html;
    }
    if (dom.mobileInlineLyricsContent) {
        dom.mobileInlineLyricsContent.innerHTML = html;
    }
}

export function clearLyricsContent(state, dom, isMobileView = false, closeMobileInlineLyrics = null) {
    setLyricsContentHtml("", dom);
    state.lyricsData = [];
    state.currentLyricLine = -1;
    if (isMobileView && typeof closeMobileInlineLyrics === "function") {
        closeMobileInlineLyrics({ force: true });
    }
}

export function clearLyricsIfLibraryEmpty(state, dom, isMobileView = false, closeMobileInlineLyrics = null) {
    const playlistEmpty = !Array.isArray(state.playlistSongs) || state.playlistSongs.length === 0;
    const favoritesEmpty = !Array.isArray(state.favoriteSongs) || state.favoriteSongs.length === 0;
    if (!playlistEmpty || !favoritesEmpty) {
        return;
    }

    const player = dom.audioPlayer;
    const hasActiveAudio = Boolean(player && player.src && !player.ended && !player.paused);
    if (hasActiveAudio) {
        return;
    }

    clearLyricsContent(state, dom, isMobileView, closeMobileInlineLyrics);
    if (dom.lyrics) {
        dom.lyrics.classList.add("empty");
        dom.lyrics.dataset.placeholder = "default";
    }
}

export function scrollToCurrentLyric(element, containerOverride, dom, smooth = true) {
    const container = containerOverride || dom?.lyricsScroll || dom?.lyrics;
    if (!container || !element) {
        return;
    }
    const containerHeight = container.clientHeight;
    if (containerHeight <= 0) {
        return;
    }

    // 优先使用不受 CSS transform 影响的相对 offsetTop 计算
    let elementOffsetTop = 0;
    if (element.offsetParent && (container.contains(element.offsetParent) || container === element.offsetParent)) {
        let curr = element;
        let top = 0;
        while (curr && curr !== container) {
            top += curr.offsetTop;
            curr = curr.offsetParent;
        }
        elementOffsetTop = top;
    } else {
        const elementRect = element.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        elementOffsetTop = elementRect.top - containerRect.top + container.scrollTop;
    }

    const elementHeight = element.offsetHeight || element.getBoundingClientRect().height;
    const isMobile = container.id === "mobileInlineLyricsScroll" || container.classList?.contains("mobile-inline-lyrics__scroll");
    // 视觉焦点比例：移动端 0.48（正中心微上浮黄金点），桌面端 0.5（正中间）
    const focalRatio = isMobile ? 0.48 : 0.5;
    const targetScrollTop = elementOffsetTop - (containerHeight * focalRatio) + (elementHeight / 2);
    const maxScrollTop = Math.max(0, container.scrollHeight - containerHeight);
    const finalScrollTop = Math.max(0, Math.min(targetScrollTop, maxScrollTop));

    if (Math.abs(container.scrollTop - finalScrollTop) > 1) {
        if (typeof window !== "undefined") {
            window.__solaraIsProgrammaticScrolling = true;
            if (window.__solaraProgrammaticTimer) {
                clearTimeout(window.__solaraProgrammaticTimer);
            }
            window.__solaraProgrammaticTimer = setTimeout(() => {
                window.__solaraIsProgrammaticScrolling = false;
            }, 600);
        }

        if (smooth && typeof container.scrollTo === "function") {
            container.scrollTo({
                top: finalScrollTop,
                behavior: 'smooth'
            });
        } else {
            container.scrollTop = finalScrollTop;
        }
    }
}

export function displayLyrics(state, dom) {
    const lyricsHtml = state.lyricsData.map((lyric, index) =>
        `<div data-time="${lyric.time}" data-index="${index}">${lyric.text}${lyric.trans ? `<span class="lyric-trans">${lyric.trans}</span>` : ""}</div>`
    ).join("");
    setLyricsContentHtml(lyricsHtml, dom);
    // 换歌换词：滚动位置立即归零，避免沿用上一首的滚动位置产生回弹/平滑长滑动
    [dom.lyricsScroll, dom.lyricsContent, dom.mobileInlineLyricsScroll, dom.mobileInlineLyricsContent].forEach((c) => {
        if (c) c.scrollTop = 0;
    });
    state.userScrolledLyrics = false;
    if (dom.lyrics) {
        dom.lyrics.dataset.placeholder = "default";
    }
    // 渲染后立即定位当前行，避免切歌后歌词高亮要等下一次 timeupdate 才出现
    state.currentLyricLine = -1;
    syncLyrics(state, dom);
}

export function syncLyrics(state, dom) {
    if (!state.lyricsData || state.lyricsData.length === 0) return;

    const currentTime = dom.audioPlayer ? dom.audioPlayer.currentTime : 0;
    let currentIndex = -1;

    for (let i = 0; i < state.lyricsData.length; i++) {
        if (currentTime >= state.lyricsData[i].time) {
            currentIndex = i;
        } else {
            break;
        }
    }

    if (currentIndex !== state.currentLyricLine) {
        state.currentLyricLine = currentIndex;

        const lyricTargets = [];
        if (dom.lyricsContent) {
            lyricTargets.push({
                elements: dom.lyricsContent.querySelectorAll("div[data-index]"),
                container: dom.lyricsScroll || dom.lyrics,
            });
        }
        if (dom.mobileInlineLyricsContent) {
            lyricTargets.push({
                elements: dom.mobileInlineLyricsContent.querySelectorAll("div[data-index]"),
                container: dom.mobileInlineLyricsScroll || dom.mobileInlineLyrics,
                inline: true,
            });
        }

        lyricTargets.forEach(({ elements, container, inline }) => {
            elements.forEach((element, index) => {
                if (index === currentIndex) {
                    element.classList.add("current");
                    const shouldScroll = !state.userScrolledLyrics && (!inline || state.isMobileInlineLyricsOpen);
                    if (shouldScroll) {
                        scrollToCurrentLyric(element, container, dom);
                    }
                } else {
                    element.classList.remove("current");
                }
            });
        });
    }
}

const lyricsMemoryCache = new Map();

// 预取下一首歌词：只填内存缓存不动 DOM，切歌时 loadLyrics 直接命中实现秒出
export async function prefetchLyrics(song) {
    if (!song) return;
    const cacheKey = `${song.source || 'netease'}_${song.lyric_id || song.id}`;
    if (lyricsMemoryCache.has(cacheKey)) return;
    try {
        const lyricData = await API.fetchJson(API.getLyric(song));
        if (lyricData && lyricData.lyric) {
            lyricsMemoryCache.set(cacheKey, { lyric: lyricData.lyric, trans: lyricData.tlyric || "" });
        }
    } catch (e) {
        // 预热失败不影响播放，切歌时 loadLyrics 仍会正常请求
    }
}

export async function loadLyrics(song, state, dom, debugLogger = null, retried = false) {
    const log = (msg) => {
        if (typeof debugLogger === "function") debugLogger(msg);
        else if (typeof window !== "undefined" && typeof window.__solaraDebugLog === "function") window.__solaraDebugLog(msg);
    };

    if (!song) return;
    const cacheKey = `${song.source || 'netease'}_${song.lyric_id || song.id}`;

    // 1. 优先命中前端内存缓存（0 网络请求）
    if (lyricsMemoryCache.has(cacheKey)) {
        const cachedLyric = lyricsMemoryCache.get(cacheKey);
        log(`[歌词缓存] 命中内存缓存，无需请求网络`);
        parseLyrics(cachedLyric.lyric, state, cachedLyric.trans);
        if (dom.lyrics) {
            dom.lyrics.classList.remove("empty");
            dom.lyrics.dataset.placeholder = "default";
        }
        displayLyrics(state, dom);
        return;
    }

    try {
        const lyricUrl = API.getLyric(song);
        log(`[歌词请求] 解析接口: ${lyricUrl}`);

        const lyricData = await API.fetchJson(lyricUrl);

        // 快速切歌时旧请求的响应可能晚到：已不是当前歌曲则直接丢弃，避免歌词串台/闪烁
        if (state.currentSong !== song) return;

        if (lyricData && lyricData.lyric) {
            lyricsMemoryCache.set(cacheKey, { lyric: lyricData.lyric, trans: lyricData.tlyric || "" });
            parseLyrics(lyricData.lyric, state, lyricData.tlyric);
            if (dom.lyrics) {
                dom.lyrics.classList.remove("empty");
                dom.lyrics.dataset.placeholder = "default";
            }
            displayLyrics(state, dom);
            log(`[歌词解析] 加载成功，共 ${state.lyricsData.length} 行歌词`);
        } else {
            setLyricsContentHtml("<div>暂无歌词</div>", dom);
            if (dom.lyrics) {
                dom.lyrics.classList.add("empty");
                dom.lyrics.dataset.placeholder = "message";
            }
            state.lyricsData = [];
            state.currentLyricLine = -1;
            log("[歌词解析] 接口返回空，暂无歌词数据");
        }
    } catch (error) {
        // 中转/网络瞬断自动重试一次，避免间歇性 502 直接显示加载失败
        if (!retried) {
            log("[歌词重试] 首次加载失败，2.5 秒后自动重试…");
            setTimeout(() => {
                const cur = state.currentSong;
                if (cur && String(cur.id) === String(song.id)) {
                    loadLyrics(song, state, dom, debugLogger, true).catch(() => {});
                }
            }, 2500);
            return;
        }
        console.error("加载歌词失败:", error);
        if (state.currentSong !== song) return;
        setLyricsContentHtml("<div>歌词加载失败</div>", dom);
        if (dom.lyrics) {
            dom.lyrics.classList.add("empty");
            dom.lyrics.dataset.placeholder = "message";
        }
        state.lyricsData = [];
        state.currentLyricLine = -1;
        log(`[歌词异常] 解析出错: ${error?.message || error}`);
    }
}

/**
 * 初始化电脑端歌词舞台交互（点词即播 Click-to-Seek 与滚轮防打扰）
 */
export function initDesktopLyricsInteractions(state, dom) {
    if (!dom.lyricsContent) return;

    // 1. 点词即播 (Click to Seek)
    dom.lyricsContent.addEventListener("click", (e) => {
        const line = e.target.closest("div[data-time]");
        if (!line) return;

        const time = parseFloat(line.getAttribute("data-time"));
        if (Number.isFinite(time) && dom.audioPlayer) {
            state.userScrolledLyrics = false;
            dom.audioPlayer.currentTime = time;
            if (dom.audioPlayer.paused) {
                dom.audioPlayer.play().catch(() => {});
            }
            syncLyrics(state, dom);
        }
    });

    // 2. 滚轮防打扰机制（用户手动翻看歌词时暂停自动居中跟随 5 秒，超时后主动复位）
    const scrollContainer = dom.lyricsScroll || dom.lyrics;
    if (scrollContainer) {
        scrollContainer.addEventListener("wheel", () => {
            state.userScrolledLyrics = true;
            if (state.lyricsScrollTimeout) {
                clearTimeout(state.lyricsScrollTimeout);
            }
            state.lyricsScrollTimeout = setTimeout(() => {
                state.userScrolledLyrics = false;
                const currentLyric = dom.lyricsContent?.querySelector(".current");
                if (currentLyric && (!dom.audioPlayer || !dom.audioPlayer.paused)) {
                    scrollToCurrentLyric(currentLyric, scrollContainer, dom, true);
                }
            }, 5000);
        }, { passive: true });
    }
}
