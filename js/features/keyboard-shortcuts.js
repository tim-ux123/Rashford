/**
 * Rashford 全局快捷键
 * 空格 播放/暂停 · ←/→ 上一曲/下一曲 · ↑/↓ 音量 ±5% · F 页面全屏 · ? 快捷键帮助
 * （L 键全屏歌词在 lyrics-fullscreen.js 中）
 */

import { openShortcutsHelp } from "./fun-tools.js";

export function initKeyboardShortcuts(state, dom) {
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
                if (e.key === "ArrowLeft") window.playPrevious?.();
                else window.playNext?.();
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
