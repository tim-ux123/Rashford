/**
 * Solara 核心音频引擎与播放管线 (HTML5 Audio, 播放模式, 进度/音量同步, 自动切歌)
 */

import { API } from "../constants.js";
import { safeSetLocalStorage, preferHttpsUrl, buildAudioProxyUrl } from "./storage.js";
import { showNotification } from "../features/settings.js";
import { getSongKey } from "../features/playlist.js";
import { ensureFavoriteSongsArray } from "../features/favorites.js";

export const playModeTexts = {
    "list": "列表循环",
    "single": "单曲循环",
    "random": "随机播放"
};

// 短期音频地址内存缓存（15分钟 TTL），避免用户在播放列表内切歌反复请求 types=url
const audioUrlMemoryCache = new Map();
const AUDIO_URL_CACHE_TTL = 15 * 60 * 1000;

/* 切歌淡入淡出：旧音频快速渐弱再换源，起播后渐强，消除硬切爆音感 */
function fadeVolume(audio, from, to, ms) {
    const start = performance.now();
    const step = () => {
        const k = Math.min(1, (performance.now() - start) / ms);
        audio.volume = Math.max(0, Math.min(1, from + (to - from) * k));
        if (k < 1) requestAnimationFrame(step);
    };
    step();
}

function applySwitchFade(audio, state) {
    // 音量基准必须用 state.volume（app 真实音量状态）：audio.volume 可能被上一次
    // 被拦截/失败的播放归零，直接拿它当目标会导致首次点歌静音、拨一下静音才恢复
    const base = Number.isFinite(state.volume) ? state.volume : audio.volume;
    const target = Math.max(0, Math.min(1, base));
    if (!audio.paused && audio.volume > 0.03) {
        fadeVolume(audio, audio.volume, 0, 170);
    } else {
        audio.volume = 0;
    }
    audio.addEventListener("playing", () => {
        fadeVolume(audio, 0, target, 380);
    }, { once: true });
    // 兜底：3 秒内没等到 playing（如自动播放被拦/起播失败）也把音量还原，
    // 不让 audio 元素残留 0 音量影响后续播放与其他读取方
    setTimeout(() => {
        if (audio.volume < 0.02 && target > 0.02) audio.volume = target;
    }, 3000);
}

// 跨源兜底：当前音源解析不出直链时（如网易云 VIP、bilibili 的 BV 号），按歌名+歌手在其他音源找同名可播歌曲
const FALLBACK_SOURCES = ["bilibili", "kuwo", "netease"];

async function findPlayableFallback(song, quality = "320") {
    const norm = (s) => String(s || "").toLowerCase().replace(/[\s()（）\[\]【】·、,，.。'"~\-—]/g, "");
    const artistText = Array.isArray(song.artist) ? song.artist.join(" ") : (song.artist || "");
    const target = norm(song.name);
    if (!target) return null;
    const BAD_RE = /伴奏|ktv|片段|铃声|翻唱|cover|原唱|改编|dj|remix|现场|live|演唱会|纯音乐|烟嗓|女声|男声/i;
    for (const source of FALLBACK_SOURCES) {
        if (source === song.source) continue;
        try {
            const results = await API.search(`${song.name || ""} ${artistText}`.trim(), source, 6, 1);
            if (!Array.isArray(results)) continue;
            const hits = results.filter((r) => {
                const rn = norm(r.name);
                if (!rn || !(rn.includes(target) || target.includes(rn))) return false;
                const artistJoined = Array.isArray(r.artist) ? r.artist.join(" ") : (r.artist || "");
                return !BAD_RE.test(r.name || "") && !BAD_RE.test(artistJoined);
            });
            // 逐个候选验证确实能拿到直链，避免换到一个同样播不了的版本
            for (const hit of hits.slice(0, 3)) {
                try {
                    const data = await API.fetchJson(API.getSongUrl(hit, quality));
                    if (data && data.url) return { song: hit, data };
                } catch { /* 该候选无直链，试下一首 */ }
            }
        } catch { /* 该源失败，继续下一个 */ }
    }
    return null;
}

/* 播放中失败恢复：音频元素运行时报错（断链 / 403 / 解码失败）时自动跨源换歌续播，全源失败则跳到下一首 */
const recoveryAttempts = new Map();
let recoveryInFlight = false;

export function initPlaybackRecovery(state, dom, getCallbacks) {
    const audio = dom.audioPlayer;
    if (!audio || audio.__rfRecoveryBound) return;
    audio.__rfRecoveryBound = true;
    audio.addEventListener("error", async () => {
        const song = state.currentSong;
        if (!song || !song.name || recoveryInFlight) return;
        if (!audio.getAttribute("src")) return;
        if (audio.error && audio.error.code === 1) return; // MEDIA_ERR_ABORTED：主动换 src 的正常中止
        const key = `${song.source || "netease"}_${song.id || song.name}`;
        const last = recoveryAttempts.get(key) || 0;
        if (Date.now() - last < 300000) return; // 同一首歌 5 分钟内只自救一次，防止死循环
        recoveryAttempts.set(key, Date.now());
        recoveryInFlight = true;
        try {
            showNotification(`⚠️ 《${song.name}》播放中断，正在自动换源…`, "info", dom);
            const fallback = await findPlayableFallback(song, state.playbackQuality || "320");
            const callbacks = typeof getCallbacks === "function" ? getCallbacks() : {};
            if (fallback) {
                const next = Object.assign({}, song, {
                    id: String(fallback.song.id),
                    url_id: fallback.song.url_id || fallback.song.id,
                    lyric_id: fallback.song.lyric_id || fallback.song.id,
                    pic_id: fallback.song.pic_id ?? "",
                    pic: fallback.song.pic ?? "",
                    source: fallback.song.source || "netease",
                });
                state.currentSong = next;
                await playSong(next, { autoplay: true }, state, dom, callbacks);
                showNotification(`💡 已换到 ${next.source} 源继续播放《${next.name}》`, "success", dom);
            } else if (typeof window.playNext === "function") {
                showNotification("这首歌所有音源都播放失败，已自动跳过", "error", dom);
                window.playNext();
            } else {
                showNotification("这首歌所有音源都播放失败", "error", dom);
            }
        } catch (_) { /* 自救失败不再重试，等用户操作 */ } finally {
            recoveryInFlight = false;
        }
    });
}

export const APPLE_SVG_ICONS = {
    play: `<svg class="apple-svg-icon icon-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5.5v13a1.5 1.5 0 0 0 2.3 1.28l10.5-6.5a1.5 1.5 0 0 0 0-2.56L9.3 4.22A1.5 1.5 0 0 0 7 5.5z"/></svg>`,
    pause: `<svg class="apple-svg-icon icon-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1zm11 0a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1z"/></svg>`,
    repeatList: `<svg class="apple-svg-icon icon-repeat-list" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
    repeatSingle: `<svg class="apple-svg-icon icon-repeat-single" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><text x="12" y="15.5" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Roboto, sans-serif" font-size="9.5" font-weight="900" text-anchor="middle" fill="currentColor" stroke="none">1</text></svg>`,
    shuffle: `<svg class="apple-svg-icon shuffle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.6-8.6c.8-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.4c1.3 0 2.5.6 3.3 1.7l1.8 2.3"/><path d="M14.9 14.7l1.8 2.3c.8 1.1 2 1.7 3.3 1.7H22"/><path d="m18 22 4-4-4-4"/></svg>`
};

export function getActivePlayMode(state) {
    return state.currentList === "favorite" ? state.favoritePlayMode : state.playMode;
}

export function getLastNonRandomMode(state) {
    if (state.currentList === "favorite") {
        return state.favoriteLastNonRandomMode || "list";
    }
    return state.playlistLastNonRandomMode || "list";
}

export function rememberLastNonRandomMode(state) {
    const currentMode = getActivePlayMode(state);
    if (currentMode === "random") {
        return;
    }
    const mode = currentMode || "list";
    if (state.currentList === "favorite") {
        state.favoriteLastNonRandomMode = mode;
    } else {
        state.playlistLastNonRandomMode = mode;
    }
}

export function updateShuffleButtonUI(state, dom) {
    const button = dom.shuffleToggleBtn;
    if (!button) {
        return;
    }
    const mode = getActivePlayMode(state);
    const isRandom = mode === "random";
    button.setAttribute("aria-pressed", isRandom ? "true" : "false");
    button.classList.toggle("active", isRandom);
    button.classList.toggle("is-random", isRandom);
    button.innerHTML = APPLE_SVG_ICONS.shuffle;
    const label = isRandom ? "随机播放：已开启 (点击关闭)" : "随机播放：已关闭 (点击开启)";
    button.title = label;
    button.setAttribute("aria-label", label);
}

export function updatePlayModeUI(state, dom) {
    const mode = getActivePlayMode(state);
    if (dom.playModeBtn) {
        const isSingle = mode === "single";
        const isRandom = mode === "random";
        if (isSingle) {
            dom.playModeBtn.innerHTML = APPLE_SVG_ICONS.repeatSingle;
        } else if (isRandom) {
            dom.playModeBtn.innerHTML = APPLE_SVG_ICONS.shuffle;
        } else {
            dom.playModeBtn.innerHTML = APPLE_SVG_ICONS.repeatList;
        }
        dom.playModeBtn.classList.toggle("is-single", isSingle);
        dom.playModeBtn.classList.toggle("is-random", isRandom);
        dom.playModeBtn.classList.toggle("active", isSingle || isRandom);
        dom.playModeBtn.setAttribute("aria-pressed", (isSingle || isRandom) ? "true" : "false");
        const label = isSingle ? "当前模式：单曲循环" : (isRandom ? "当前模式：随机播放" : "当前模式：列表循环");
        dom.playModeBtn.title = label;
        dom.playModeBtn.setAttribute("aria-label", label);
    }
    updateShuffleButtonUI(state, dom);
}

export function setPlayMode(mode, state, dom, callbacks = {}, { announce = true } = {}) {
    const validModes = ["list", "single", "random"];
    if (!validModes.includes(mode)) {
        return getActivePlayMode(state);
    }
    const isFavoriteList = state.currentList === "favorite";
    const key = isFavoriteList ? "favoritePlayMode" : "playMode";
    const previousMode = state[key];
    if (previousMode === mode) {
        updatePlayModeUI(state, dom);
        return mode;
    }

    state[key] = mode;
    if (mode !== "random") {
        if (isFavoriteList) {
            state.favoriteLastNonRandomMode = mode;
        } else {
            state.playlistLastNonRandomMode = mode;
        }
    }

    if (isFavoriteList) {
        if (typeof callbacks.saveFavoriteState === "function") callbacks.saveFavoriteState();
    } else {
        if (typeof callbacks.savePlayerState === "function") callbacks.savePlayerState();
    }

    updatePlayModeUI(state, dom);

    const modeText = playModeTexts[mode] || playModeTexts.list;
    window.__solaraDebugLog?.(`[模式切换] 播放模式已切换为: ${modeText}`);

    if (announce) {
        showNotification(`播放模式: ${modeText}`, "info", dom);
    }

    return mode;
}

export function togglePlayMode(state, dom, callbacks = {}, isMobileView = false) {
    const modes = ["list", "single", "random"];
    const currentMode = getActivePlayMode(state);
    let currentIndex = modes.indexOf(currentMode);
    if (currentIndex === -1) {
        currentIndex = 0;
    }
    const nextIndex = (currentIndex + 1) % modes.length;
    const nextMode = modes[nextIndex];
    if (nextMode === "random") {
        rememberLastNonRandomMode(state);
    }
    setPlayMode(nextMode, state, dom, callbacks);
}

export function toggleShuffleMode(state, dom, callbacks = {}) {
    const currentMode = getActivePlayMode(state);
    if (currentMode === "random") {
        const fallback = getLastNonRandomMode(state);
        setPlayMode(fallback, state, dom, callbacks);
        return;
    }
    rememberLastNonRandomMode(state);
    setPlayMode("random", state, dom, callbacks);
}

export function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return "00:00";
    }
    const totalSeconds = Math.floor(seconds);
    const minutes = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function updatePlayPauseButton(dom) {
    if (!dom.playPauseBtn || !dom.audioPlayer) return;
    const isPlaying = !dom.audioPlayer.paused && !dom.audioPlayer.ended;
    dom.playPauseBtn.innerHTML = isPlaying ? APPLE_SVG_ICONS.pause : APPLE_SVG_ICONS.play;
    dom.playPauseBtn.title = isPlaying ? "暂停" : "播放";
    if (typeof document !== "undefined" && document.body) {
        document.body.classList.toggle("is-playing", isPlaying);
    }
    const visualizer = typeof document !== "undefined" ? document.getElementById("audioVisualizer") : null;
    if (visualizer) {
        visualizer.classList.toggle("playing", isPlaying);
    }
}

export function updateProgressBarBackground(dom, value = Number(dom.progressBar?.value), max = Number(dom.progressBar?.max)) {
    if (!dom.progressBar) return;
    const duration = Number.isFinite(max) && max > 0 ? max : 0;
    const progressValue = Number.isFinite(value) ? Math.max(value, 0) : 0;
    const percent = duration > 0 ? Math.min(progressValue / duration, 1) * 100 : 0;
    dom.progressBar.style.setProperty("--progress", `${percent}%`);
}

export function updateVolumeSliderBackground(dom, volume = dom.audioPlayer?.volume) {
    if (!dom.volumeSlider) return;
    const clamped = Math.min(Math.max(Number.isFinite(volume) ? volume : 0, 0), 1);
    dom.volumeSlider.style.setProperty("--volume-progress", `${clamped * 100}%`);
}

export function updateVolumeIcon(dom, volume) {
    if (!dom.volumeIcon) return;
    const clamped = Math.min(Math.max(Number.isFinite(volume) ? volume : 0, 0), 1);
    const isMuted = clamped === 0;

    // 静音状态同步到图标按钮与滑条，方便样式联动
    const iconWrap = dom.volumeIconWrap || (dom.volumeIcon.closest ? dom.volumeIcon.closest(".volume-icon-wrap") : null);
    if (iconWrap) iconWrap.classList.toggle("is-muted", isMuted);
    const container = dom.volumeContainer || (dom.volumeSlider && dom.volumeSlider.closest ? dom.volumeSlider.closest(".volume-container") : null);
    if (container) container.classList.toggle("is-muted", isMuted);
    if (dom.volumeSlider) {
        dom.volumeSlider.classList.toggle("is-muted", isMuted);
        dom.volumeSlider.setAttribute("aria-valuetext", isMuted ? "静音" : `${Math.round(clamped * 100)}%`);
    }

    // 如果是 SVG 图标（Apple 矢量图标），动态更新内部矢量路径（四档：静音 / 低 / 中 / 高）
    if (dom.volumeIcon.tagName && dom.volumeIcon.tagName.toLowerCase() === "svg") {
        const SPEAKER = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/>';
        const WAVE_LOW = '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>';
        const WAVE_MID = '<path d="M17.3 6.7a7.5 7.5 0 0 1 0 10.6"/>';
        const WAVE_HIGH = '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
        if (isMuted) {
            // 静音状态 (扬声器 + 叉号)
            dom.volumeIcon.innerHTML = `${SPEAKER}<line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>`;
        } else if (clamped < 0.34) {
            // 低音量状态 (扬声器 + 单波纹)
            dom.volumeIcon.innerHTML = SPEAKER + WAVE_LOW;
        } else if (clamped < 0.67) {
            // 中音量状态 (扬声器 + 双波纹内圈)
            dom.volumeIcon.innerHTML = SPEAKER + WAVE_LOW + WAVE_MID;
        } else {
            // 高音量状态 (扬声器 + 双波纹)
            dom.volumeIcon.innerHTML = SPEAKER + WAVE_LOW + WAVE_HIGH;
        }
        return;
    }

    // 兼容普通 <i> 标签（FontAwesome）
    let icon = "fa-volume-high";
    if (clamped === 0) {
        icon = "fa-volume-xmark";
    } else if (clamped < 0.4) {
        icon = "fa-volume-low";
    }
    dom.volumeIcon.setAttribute("class", `fas ${icon}`);
}

export function setAudioCurrentTime(time, state, dom) {
    if (!Number.isFinite(time) || !dom.audioPlayer) return;
    const duration = dom.audioPlayer.duration || Number(dom.progressBar?.max) || 0;
    const clamped = duration > 0 ? Math.min(Math.max(time, 0), duration) : Math.max(time, 0);
    try {
        dom.audioPlayer.currentTime = clamped;
    } catch (error) {
        console.warn("设置播放进度失败", error);
    }
    if (dom.progressBar) dom.progressBar.value = clamped;
    if (dom.currentTimeDisplay) dom.currentTimeDisplay.textContent = formatTime(clamped);
    updateProgressBarBackground(dom, clamped, duration);
    if (state.currentList === "favorite") {
        state.favoritePlaybackTime = clamped;
    } else {
        state.currentPlaybackTime = clamped;
    }
}

export function waitForAudioReady(player) {
    if (!player) return Promise.resolve();
    if (player.readyState >= 1) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            player.removeEventListener('loadedmetadata', onLoaded);
            player.removeEventListener('error', onError);
        };
        const onLoaded = () => {
            cleanup();
            resolve();
        };
        const onError = () => {
            cleanup();
            reject(new Error('音频加载失败'));
        };
        player.addEventListener('loadedmetadata', onLoaded, { once: true });
        player.addEventListener('error', onError, { once: true });
    });
}

let currentPlaybackToken = 0;

export function cancelPendingPlayback() {
    currentPlaybackToken++;
}

export async function playSong(song, options = {}, state, dom, callbacks = {}, debugLogger = null) {
    const myToken = ++currentPlaybackToken;
    const { autoplay = true, startTime = 0, preserveProgress = false, isRetry = false } = options;

    state.audioReadyForPalette = false;

    const log = (msg) => {
        if (typeof debugLogger === "function") debugLogger(msg);
        else if (typeof window !== "undefined" && typeof window.__solaraDebugLog === "function") window.__solaraDebugLog(msg);
    };

    try {
        if (typeof callbacks.updateCurrentSongInfo === "function") {
            callbacks.updateCurrentSongInfo(song, { loadArtwork: false });
        }

        const quality = state.playbackQuality || '320';
        log(`[音频播放] 准备加载: ${song.name || "未知歌曲"} (音质: ${quality}k, 来源: ${song.source || 'netease'})`);

        // ── 切歌瞬间：立即切换状态、进度并调度封面/歌词（不等任何网络请求）──
        state.currentSong = song;
        state.currentAudioUrl = null;
        dom.audioPlayer.pause();

        if (typeof callbacks.scheduleDeferredSongAssets === "function") {
            callbacks.scheduleDeferredSongAssets(song, null);
        }

        if (state.currentList === "favorite") {
            if (!preserveProgress) {
                state.favoritePlaybackTime = 0;
                state.favoriteLastSavedPlaybackTime = 0;
                safeSetLocalStorage('favoritePlaybackTime', '0');
            } else if (startTime > 0) {
                state.favoritePlaybackTime = startTime;
                state.favoriteLastSavedPlaybackTime = startTime;
            }
        } else {
            if (!preserveProgress) {
                state.currentPlaybackTime = 0;
                state.lastSavedPlaybackTime = 0;
                safeSetLocalStorage('currentPlaybackTime', '0');
            } else if (startTime > 0) {
                state.currentPlaybackTime = startTime;
                state.lastSavedPlaybackTime = startTime;
            }
        }

        state.pendingSeekTime = startTime > 0 ? startTime : null;

        let selectedAudioUrl = null;
        let lastAudioError = null;

        // 音频中转流：走同源 /stream（Express 再转发本机 relay），隧道/局域网/本机统一可用
        const relayBaseUrl = window.SOLARA_RELAY_BASE || location.origin;
        const relayAudioUrl = `${relayBaseUrl}/stream?id=${encodeURIComponent(song.url_id || song.id)}&source=${encodeURIComponent(song.source || "netease")}&br=${encodeURIComponent(quality)}`;

        // 1. 首选直接走 /stream：relay 服务端解析直链 + 磁盘缓存，切歌无需前置任何 API 请求
        applySwitchFade(dom.audioPlayer, state);
        dom.audioPlayer.src = relayAudioUrl;
        dom.audioPlayer.load();
        if (autoplay && !(startTime > 0)) {
            // 立即起播：不等 loadedmetadata 再调 play()，浏览器一拿到足够缓冲就出声，切歌更跟手
            try { dom.audioPlayer.play().catch(() => {}); } catch (_) { /* ignore */ }
        }
        try {
            await waitForAudioReady(dom.audioPlayer);
            selectedAudioUrl = relayAudioUrl;
            log(`[音频流] /stream 就绪（relay 直出）`);
        } catch (error) {
            lastAudioError = error;
        }

        if (myToken !== currentPlaybackToken) {
            return;
        }

        // 2. /stream 不可用（relay 未响应或该源无直链）→ 解析直链走多候选兜底
        if (!selectedAudioUrl) {
            const cacheKey = `${song.source || 'netease'}_${song.id}_${quality}`;
            let originalAudioUrl = null;

            // 2.1 优先命中前端内存短期直链缓存（0 网络请求）
            if (!isRetry && audioUrlMemoryCache.has(cacheKey)) {
                const cachedItem = audioUrlMemoryCache.get(cacheKey);
                if (Date.now() - cachedItem.timestamp < AUDIO_URL_CACHE_TTL && cachedItem.url) {
                    originalAudioUrl = cachedItem.url;
                    log(`[音频缓存] 命中内存直链: ${song.name} (${quality}k)，省去 1 次网络请求`);
                } else {
                    audioUrlMemoryCache.delete(cacheKey);
                }
            }

            // 2.2 未命中或重试时，发起实际网络请求
            if (!originalAudioUrl) {
                let audioUrl = API.getSongUrl(song, quality);
                if (isRetry) {
                    audioUrl += '&nocache=true';
                    log(`[音频重试] 正在通过非缓存链路重试请求...`);
                }
                log(`[音频解析] 请求接口: ${audioUrl}`);

                let audioData = await API.fetchJson(audioUrl);
                if (myToken !== currentPlaybackToken) {
                    return;
                }

                if (!audioData || !audioData.url) {
                    log(`[音频兜底] ${song.source || "netease"} 源直链解析失败，尝试跨源匹配…`);
                    const fallback = await findPlayableFallback(song, quality);
                    if (fallback) {
                        audioData = fallback.data;
                        song = Object.assign({}, song, {
                            id: fallback.song.id,
                            url_id: fallback.song.url_id || fallback.song.id,
                            lyric_id: fallback.song.lyric_id || fallback.song.id,
                            pic_id: fallback.song.pic_id ?? "",
                            pic: fallback.song.pic ?? "",
                            source: fallback.song.source || "netease"
                        });
                        // 换源成功：同步当前歌曲状态并重新调度封面/歌词（新源的封面可能不同）
                        state.currentSong = song;
                        if (typeof callbacks.scheduleDeferredSongAssets === "function") {
                            callbacks.scheduleDeferredSongAssets(song, null);
                        }
                        log(`[音频兜底] 已换源命中: ${song.source} · ${fallback.song.name}`);
                    }
                    if (!audioData || !audioData.url) {
                        throw new Error('无法获取音频播放地址');
                    }
                }

                originalAudioUrl = audioData.url;
                // 存入短期缓存（15分钟有效）
                audioUrlMemoryCache.set(cacheKey, {
                    url: originalAudioUrl,
                    timestamp: Date.now()
                });
            }

            if (myToken !== currentPlaybackToken) {
                return;
            }

            log(`[音频地址] 解析就绪: ${originalAudioUrl.slice(0, 50)}...`);
            const candidateAudioUrls = Array.from(
                new Set([buildAudioProxyUrl(originalAudioUrl), preferHttpsUrl(originalAudioUrl), originalAudioUrl].filter(Boolean))
            );

            for (const candidateUrl of candidateAudioUrls) {
                dom.audioPlayer.src = candidateUrl;
                dom.audioPlayer.load();
                if (autoplay && !(startTime > 0)) {
                    try { dom.audioPlayer.play().catch(() => {}); } catch (_) { /* ignore */ }
                }

                try {
                    await waitForAudioReady(dom.audioPlayer);
                    selectedAudioUrl = candidateUrl;
                    break;
                } catch (error) {
                    lastAudioError = error;
                }
            }

            if (myToken !== currentPlaybackToken) {
                return;
            }
        }

        if (!selectedAudioUrl) {
            throw lastAudioError || new Error('音频加载失败');
        }

        state.currentAudioUrl = selectedAudioUrl;

        if (state.pendingSeekTime != null) {
            setAudioCurrentTime(state.pendingSeekTime, state, dom);
            state.pendingSeekTime = null;
        } else {
            setAudioCurrentTime(dom.audioPlayer.currentTime || 0, state, dom);
        }

        state.lastSavedPlaybackTime = state.currentPlaybackTime;

        let playPromise = null;
        log(`[音频解码] 缓冲就绪 (${autoplay ? '开始自动播放' : '静音待播'})`);

        if (autoplay) {
            playPromise = dom.audioPlayer.play();
            if (playPromise !== undefined) {
                playPromise.catch(async error => {
                    console.error('播放失败:', error);
                    log(`[音频异常] 播放失败: ${error?.message || error}`);
                    if (!isRetry) {
                        try {
                            await playSong(song, { ...options, isRetry: true }, state, dom, callbacks, debugLogger);
                        } catch (retryError) {
                            showNotification('播放失败，请检查网络连接', 'error', dom);
                        }
                    } else {
                        showNotification('播放失败，请检查网络连接', 'error', dom);
                    }
                });
            }
        } else {
            dom.audioPlayer.pause();
            updatePlayPauseButton(dom);
        }

        if (typeof window.__SOLARA_UPDATE_MEDIA_METADATA === 'function') {
            window.__SOLARA_UPDATE_MEDIA_METADATA();
        }
    } catch (error) {
        console.error('播放歌曲失败:', error);
        if (!isRetry) {
            return playSong(song, { ...options, isRetry: true }, state, dom, callbacks, debugLogger);
        }
        throw error;
    } finally {
        if (typeof callbacks.savePlayerState === "function") {
            callbacks.savePlayerState();
        }
    }
}

export async function autoPlayNext(state, dom, callbacks = {}) {
    if (dom.audioPlayer && dom.audioPlayer.__solaraMediaSessionHandledEnded === 'skip') {
        dom.audioPlayer.__solaraMediaSessionHandledEnded = false;
        return;
    }
    const mode = getActivePlayMode(state);
    if (mode === "single") {
        dom.audioPlayer.currentTime = 0;
        dom.audioPlayer.play();
        return;
    }

    // 电台模式：自动续播相似歌曲并直接播放新曲
    if (state.radioMode && typeof window.__rashfordRadioFeed === "function") {
        const newIndex = await window.__rashfordRadioFeed();
        if (newIndex >= 0 && typeof callbacks.playPlaylistSong === "function") {
            callbacks.playPlaylistSong(newIndex);
            updatePlayPauseButton(dom);
            return;
        }
    }

    playNext(state, dom, callbacks);
    updatePlayPauseButton(dom);
}

export function playNext(state, dom, callbacks = {}) {
    if (state.currentList === "favorite") {
        const favorites = ensureFavoriteSongsArray(state);
        if (favorites.length === 0) {
            if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
            return;
        }
        const mode = state.favoritePlayMode || "list";
        let nextIndex = state.currentFavoriteIndex;
        if (mode === "random") {
            nextIndex = Math.floor(Math.random() * favorites.length);
        } else if (mode === "list") {
            nextIndex = (state.currentFavoriteIndex + 1) % favorites.length;
        }
        if (mode !== "single") {
            state.currentFavoriteIndex = nextIndex;
        }
        if (typeof callbacks.playFavoriteSong === "function") {
            callbacks.playFavoriteSong(state.currentFavoriteIndex);
        }
        return;
    }

    let nextIndex = -1;
    let playlist = [];

    if (state.currentPlaylist === "playlist") {
        playlist = state.playlistSongs;
    } else if (state.currentPlaylist === "online") {
        playlist = state.onlineSongs;
    } else if (state.currentPlaylist === "search") {
        playlist = state.searchResults;
    }

    if (playlist.length === 0) {
        if (typeof callbacks.clearLyricsIfLibraryEmpty === "function") callbacks.clearLyricsIfLibraryEmpty();
        return;
    }

    const mode = state.playMode || "list";
    if (mode === "random") {
        nextIndex = Math.floor(Math.random() * playlist.length);
    } else if (mode === "list") {
        nextIndex = (state.currentTrackIndex + 1) % playlist.length;
    } else if (mode === "single") {
        nextIndex = state.currentTrackIndex >= 0 ? state.currentTrackIndex : 0;
    }

    if (mode !== "single") {
        state.currentTrackIndex = nextIndex;
    }

    const targetIndex = mode === "single" ? state.currentTrackIndex : nextIndex;

    if (state.currentPlaylist === "playlist" && typeof callbacks.playPlaylistSong === "function") {
        callbacks.playPlaylistSong(targetIndex);
    } else if (state.currentPlaylist === "online" && typeof callbacks.playOnlineSong === "function") {
        callbacks.playOnlineSong(targetIndex);
    } else if (state.currentPlaylist === "search" && typeof callbacks.playSearchResult === "function") {
        callbacks.playSearchResult(targetIndex);
    }
}

export function playPrevious(state, dom, callbacks = {}) {
    if (state.currentList === "favorite") {
        const favorites = ensureFavoriteSongsArray(state);
        if (favorites.length === 0) {
            return;
        }
        const mode = state.favoritePlayMode || "list";
        let prevIndex = state.currentFavoriteIndex;
        if (mode === "random") {
            prevIndex = Math.floor(Math.random() * favorites.length);
        } else if (mode === "list") {
            prevIndex = state.currentFavoriteIndex - 1;
            if (prevIndex < 0) {
                prevIndex = favorites.length - 1;
            }
        }
        if (mode !== "single") {
            state.currentFavoriteIndex = prevIndex;
        }
        if (typeof callbacks.playFavoriteSong === "function") {
            callbacks.playFavoriteSong(state.currentFavoriteIndex);
        }
        return;
    }

    let prevIndex = -1;
    let playlist = [];

    if (state.currentPlaylist === "playlist") {
        playlist = state.playlistSongs;
    } else if (state.currentPlaylist === "online") {
        playlist = state.onlineSongs;
    } else if (state.currentPlaylist === "search") {
        playlist = state.searchResults;
    }

    if (playlist.length === 0) return;

    const mode = state.playMode || "list";
    if (mode === "random") {
        prevIndex = Math.floor(Math.random() * playlist.length);
    } else if (mode === "list") {
        prevIndex = state.currentTrackIndex - 1;
        if (prevIndex < 0) prevIndex = playlist.length - 1;
    } else if (mode === "single") {
        prevIndex = state.currentTrackIndex >= 0 ? state.currentTrackIndex : 0;
    }

    if (mode !== "single") {
        state.currentTrackIndex = prevIndex;
    }

    const targetIndex = mode === "single" ? state.currentTrackIndex : prevIndex;

    if (state.currentPlaylist === "playlist" && typeof callbacks.playPlaylistSong === "function") {
        callbacks.playPlaylistSong(targetIndex);
    } else if (state.currentPlaylist === "online" && typeof callbacks.playOnlineSong === "function") {
        callbacks.playOnlineSong(targetIndex);
    } else if (state.currentPlaylist === "search" && typeof callbacks.playSearchResult === "function") {
        callbacks.playSearchResult(targetIndex);
    }
}

export async function downloadSong(song, quality = "320", dom = null) {
    try {
        if (!song) return;
        showNotification("正在下载，请稍候…", "info", dom);

        const qualityCode = quality || "320";
        const artistText = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家");

        // 1) 优先走同源 /stream（relay 解析 + 磁盘缓存），由浏览器 fetch 成 Blob
        const relayBaseUrl = window.SOLARA_RELAY_BASE || location.origin;
        const streamUrl = `${relayBaseUrl}/stream?id=${encodeURIComponent(song.url_id || song.id)}&source=${encodeURIComponent(song.source || "netease")}&br=${encodeURIComponent(qualityCode)}`;

        let response = null;
        let sourceHintUrl = "";
        try {
            response = await fetch(streamUrl);
        } catch (e) {
            response = null;
        }

        // 2) /stream 不可用 → 解析直链后 fetch 兜底
        if (!response || !response.ok) {
            const audioData = await API.fetchJson(API.getSongUrl(song, qualityCode));
            const directUrl = audioData && audioData.url;
            if (!directUrl) throw new Error("无法获取下载地址");
            sourceHintUrl = directUrl;
            response = await fetch(preferHttpsUrl(directUrl) || directUrl);
        }
        if (!response || !response.ok) {
            throw new Error("下载失败：HTTP " + (response ? response.status : "network"));
        }

        const blob = await response.blob();
        if (!blob || blob.size < 1024) throw new Error("下载内容为空");

        // 根据 content-type / 链接扩展名 / 音质推断文件后缀
        const contentType = String(response.headers.get("content-type") || blob.type || "").toLowerCase();
        let ext = "";
        const hint = sourceHintUrl || streamUrl;
        try {
            const m = new URL(hint, location.href).pathname.match(/\.([a-z0-9]+)$/i);
            if (m) ext = m[1].toLowerCase();
        } catch (e) { /* ignore */ }
        if (contentType.includes("flac")) ext = "flac";
        else if (contentType.includes("mpeg") || contentType.includes("mp3")) ext = "mp3";
        else if (contentType.includes("mp4") || contentType.includes("m4a")) ext = "m4a";
        if (!["mp3", "flac", "m4a", "ape", "wav"].includes(ext)) {
            ext = qualityCode === "999" ? "flac" : qualityCode === "740" ? "ape" : "mp3";
        }

        const safeName = `${song.name || "未知歌曲"} - ${artistText}`.replace(/[\\/:*?"<>|]/g, "_").trim();
        const filename = `${safeName}.${ext}`;

        // 同源 blob 下载：触发浏览器下载管理器直接保存文件，不再新开标签页在线播放
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = filename;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);

        showNotification(`已开始下载：${filename}`, "success", dom);
    } catch (error) {
        console.error("下载失败:", error);
        showNotification("下载失败，请稍后重试", "error", dom);
    }
}

/**
 * 取回歌曲音频 Blob（批量下载复用）：
 * 优先走同源 /stream（relay 换源兜底 + 缓存），失败回退直链解析；返回 { blob, ext, filename }
 */
export async function fetchSongBlobForDownload(song, quality = "320", signal = undefined) {
    const qualityCode = quality || "320";
    const artistText = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家");
    const relayBaseUrl = window.SOLARA_RELAY_BASE || location.origin;
    const streamUrl = `${relayBaseUrl}/stream?id=${encodeURIComponent(song.url_id || song.id)}&source=${encodeURIComponent(song.source || "netease")}&br=${encodeURIComponent(qualityCode)}`;

    let response = null;
    let sourceHintUrl = "";
    try {
        response = await fetch(streamUrl, signal ? { signal } : undefined);
    } catch (e) {
        if (e && e.name === "AbortError") throw e;
        response = null;
    }
    if (!response || !response.ok) {
        const audioData = await API.fetchJson(API.getSongUrl(song, qualityCode));
        const directUrl = audioData && audioData.url;
        if (!directUrl) throw new Error("无法获取下载地址");
        sourceHintUrl = directUrl;
        response = await fetch(preferHttpsUrl(directUrl) || directUrl, signal ? { signal } : undefined);
    }
    if (!response || !response.ok) {
        throw new Error("下载失败：HTTP " + (response ? response.status : "network"));
    }

    const blob = await response.blob();
    if (!blob || blob.size < 1024) throw new Error("下载内容为空");

    const contentType = String(response.headers.get("content-type") || blob.type || "").toLowerCase();
    let ext = "";
    const hint = sourceHintUrl || streamUrl;
    try {
        const m = new URL(hint, location.href).pathname.match(/\.([a-z0-9]+)$/i);
        if (m) ext = m[1].toLowerCase();
    } catch (e) { /* ignore */ }
    if (contentType.includes("flac")) ext = "flac";
    else if (contentType.includes("mpeg") || contentType.includes("mp3")) ext = "mp3";
    else if (contentType.includes("mp4") || contentType.includes("m4a")) ext = "m4a";
    if (!["mp3", "flac", "m4a", "ape", "wav"].includes(ext)) {
        ext = qualityCode === "999" ? "flac" : qualityCode === "740" ? "ape" : "mp3";
    }

    const safeName = `${song.name || "未知歌曲"} - ${artistText}`.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 120) || "未知歌曲";
    return { blob, ext, filename: `${safeName}.${ext}` };
}

/**
 * 彻底重置播放器为空闲/空态（停止播放、释放音频缓冲、重置界面与系统状态）
 */
export function resetPlayerToIdle(state, dom, callbacks = {}) {
    cancelPendingPlayback();

    if (dom.audioPlayer) {
        try {
            dom.audioPlayer.pause();
            dom.audioPlayer.removeAttribute("src");
            dom.audioPlayer.src = "";
            dom.audioPlayer.load();
        } catch (e) {
            console.warn("停止音频播放异常:", e);
        }
    }

    state.isPlaying = false;
    state.currentTrackIndex = -1;
    state.currentSong = null;
    state.currentAudioUrl = null;
    state.currentArtworkUrl = null;
    state.currentPlaybackTime = 0;
    state.lastSavedPlaybackTime = 0;
    if (state.currentList === "favorite") {
        state.currentFavoriteIndex = -1;
        state.favoritePlaybackTime = 0;
        state.favoriteLastSavedPlaybackTime = 0;
    }

    // 重置进度条
    if (dom.progressBar) {
        dom.progressBar.value = 0;
        dom.progressBar.max = 0;
        updateProgressBarBackground(dom, 0, 1);
    }
    if (dom.currentTimeDisplay) dom.currentTimeDisplay.textContent = "00:00";
    if (dom.durationDisplay) dom.durationDisplay.textContent = "00:00";

    // 重置播放/暂停按钮
    updatePlayPauseButton(dom);

    // 重置歌曲信息与封面
    if (dom.currentSongTitle) dom.currentSongTitle.textContent = "选择一首歌曲开始播放";
    if (dom.currentSongArtist) dom.currentSongArtist.textContent = "未知艺术家";
    if (typeof callbacks.showAlbumCoverPlaceholder === "function") {
        callbacks.showAlbumCoverPlaceholder();
    }
    if (typeof callbacks.clearLyricsContent === "function") {
        callbacks.clearLyricsContent();
    }

    // 重置系统媒体会话
    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        try {
            navigator.mediaSession.metadata = null;
            navigator.mediaSession.playbackState = "none";
        } catch (_) {}
    }

    // 更新收藏状态图标
    if (typeof callbacks.updateFavoriteIcons === "function") {
        callbacks.updateFavoriteIcons();
    }

    // 保存状态
    if (typeof callbacks.savePlayerState === "function") {
        callbacks.savePlayerState();
    }
}

