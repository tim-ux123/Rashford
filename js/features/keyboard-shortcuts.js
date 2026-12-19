/**
 * Rashford 全局快捷键
 * 空格 播放/暂停 · ←/→ 轻按上一曲/下一曲、长按快退/快进进度 · ↑/↓ 音量 ±5% · F 页面全屏 · ? 快捷键帮助
 * （L 键全屏歌词在 lyrics-fullscreen.js 中）
 */

import { openShortcutsHelp } from "./fun-tools.js";

/* ←/→ 轻按与长按判定：按下 420ms 内抬起=切歌；按住不放=每 150ms 步进 1s 调进度 */
let arrowHold = null;

function stopArrowHold() {
    if (!arrowHold) return;
    if (arrowHold.tapTimer) clearTimeout(arrowHold.tapTimer);
    if (arrowHold.seekTimer) clearInterval(arrowHold.seekTimer);
    arrowHold = null;
}

function fmtShort(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function startArrowSeek(audio, dir) {
    const step = () => {
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        const cur = Number(audio.currentTime) || 0;
        const next = Math.max(0, Math.min(dur ? dur - 0.3 : cur + dir, cur + dir));
        if (next === cur) return;
        audio.currentTime = next;
        showSeekToast(audio, dir);
    };
    step();
    arrowHold.seekTimer = setInterval(step, 150);
}

export function initKeyboardShortcuts(state, dom) {
    document.addEventListener("keyup", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        if (!arrowHold) return;
        const wasSeeking = Boolean(arrowHold.seekTimer);
        const dir = arrowHold.dir;
        stopArrowHold();
        // 没进入长按拖进度 → 轻按语义：上/下一曲
        if (!wasSeeking) {
            if (dir < 0) window.playPrevious?.();
            else window.playNext?.();
        }
    });
    document.addEventListener("keydown", (e) => {
        // 输入框、文本域、富文本、滑块聚焦时不劫持按键
        const el = document.activeElement;
        const isTyping = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
        if (isTyping) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        const audio = dom.audioPlayer;

        switch (e.key) {
            case " ":
                if (el && el.tagName === "BUTTON") return; // 让按钮保持回车/空格激活
                e.preventDefault();
                if (!audio) return;
                if (audio.paused) audio.play().catch(() => {});
                else audio.pause();
                break;

            case "ArrowLeft":
            case "ArrowRight": {
                if (el && el.type === "range") return; // 滑块聚焦时保留原生调节
                e.preventDefault();
                if (e.repeat) return;                  // 系统自动重复由步进定时器接管
                stopArrowHold();
                const dir = e.key === "ArrowLeft" ? -1 : 1;
                arrowHold = { dir, tapTimer: 0, seekTimer: 0 };
                arrowHold.tapTimer = setTimeout(() => {
                    arrowHold.tapTimer = 0;
                    const a = dom.audioPlayer;
                    const seekable = a && Number.isFinite(a.duration) && a.duration > 0;
                    if (seekable) startArrowSeek(a, dir);
                }, 420);
                break;
            }

            case "ArrowUp":
            case "ArrowDown": {
                if (el && el.type === "range") return;
                e.preventDefault();
                const slider = dom.volumeSlider;
                if (!slider) return;
                const delta = e.key === "ArrowUp" ? 0.05 : -0.05;
                const next = Math.min(1, Math.max(0, parseFloat(slider.value) + delta));
                slider.value = next;
                // 触发 input 事件，复用应用原有的音量同步/持久化逻辑
                slider.dispatchEvent(new Event("input", { bubbles: true }));
                showVolumeToast(next);
                break;
            }

            case "f":
            case "F":
                e.preventDefault();
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                else document.documentElement.requestFullscreen().catch(() => {});
                break;

            case "?":
                e.preventDefault();
                openShortcutsHelp();
                break;

            default:
                return;
        }
    });
}

/* 长按调进度悬浮提示 */
let seekToastTimer = null;
function showSeekToast(audio, dir) {
    let tip = document.getElementById("seekShortcutTip");
    if (!tip) {
        tip = document.createElement("div");
        tip.id = "seekShortcutTip";
        tip.style.cssText = "position:fixed;top:24px;left:50%;transform:translateX(-50%);padding:10px 22px;border-radius:999px;background:var(--component-bg,rgba(30,30,36,.85));backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border:1px solid var(--apple-glass-border,rgba(255,255,255,.14));color:var(--text-color,#fff);font-size:.95rem;font-weight:700;z-index:3000;pointer-events:none;opacity:0;transition:opacity .25s ease;";
        document.body.appendChild(tip);
    }
    tip.textContent = `${dir < 0 ? "⏪" : "⏩"} ${fmtShort(audio.currentTime)} / ${fmtShort(audio.duration)}`;
    tip.style.opacity = "1";
    if (seekToastTimer) clearTimeout(seekToastTimer);
    seekToastTimer = setTimeout(() => { tip.style.opacity = "0"; }, 900);
}

/* 音量悬浮提示 */
let toastTimer = null;
function showVolumeToast(v) {
    let tip = document.getElementById("volumeShortcutTip");
    if (!tip) {
        tip = document.createElement("div");
        tip.id = "volumeShortcutTip";
        tip.style.cssText = "position:fixed;top:24px;left:50%;transform:translateX(-50%);padding:10px 22px;border-radius:999px;background:var(--component-bg,rgba(30,30,36,.85));backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border:1px solid var(--apple-glass-border,rgba(255,255,255,.14));color:var(--text-color,#fff);font-size:.95rem;font-weight:700;z-index:3000;pointer-events:none;opacity:0;transition:opacity .25s ease;";
        document.body.appendChild(tip);
    }
    tip.textContent = `🔊 音量 ${Math.round(v * 100)}%`;
    tip.style.opacity = "1";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { tip.style.opacity = "0"; }, 1200);
}
