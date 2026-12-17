/**
 * Rashford 睡眠定时功能模块
 * 控制条月亮按钮 → 选择时长 → 倒计时角标 → 到时音量淡出 3 秒后暂停
 */

import { showNotification } from "./settings.js";

let timerId = null;      // 每秒倒计时
let deadline = 0;        // 结束时间戳
let fading = false;

function fmt(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function stopTimer(notify = true) {
    if (timerId) clearInterval(timerId);
    timerId = null;
    deadline = 0;
    fading = false;
    const badge = document.getElementById("sleepTimerBadge");
    const btn = document.getElementById("sleepTimerBtn");
    if (badge) badge.textContent = "";
    if (btn) btn.classList.remove("is-active");
    if (notify) showNotification("睡眠定时已关闭", "info");
}

function startTimer(minutes) {
    stopTimer(false);
    deadline = Date.now() + minutes * 60 * 1000;
    const btn = document.getElementById("sleepTimerBtn");
    const badge = document.getElementById("sleepTimerBadge");
    if (btn) btn.classList.add("is-active");
    timerId = setInterval(() => {
        const left = deadline - Date.now();
        if (badge) badge.textContent = left > 0 ? fmt(left) : "";
        if (left <= 0 && !fading) fadeOutAndPause();
    }, 1000);
    if (badge) badge.textContent = fmt(minutes * 60 * 1000);
    showNotification(`睡眠定时已开启：${minutes} 分钟后淡出暂停`, "success");
}

/* 3 秒淡出后暂停，并恢复音量设置 */
function fadeOutAndPause() {
    fading = true;
    const audio = document.getElementById("audioPlayer");
    if (!audio || audio.paused) {
        stopTimer(false);
        showNotification("睡眠定时结束（当前未在播放）", "info");
        return;
    }
    const original = audio.volume || 0.8;
    const steps = 15;
    let i = 0;
    const fade = setInterval(() => {
        i++;
        audio.volume = Math.max(0, original * (1 - i / steps));
        if (i >= steps) {
            clearInterval(fade);
            audio.pause();
            audio.volume = original; // 下次播放恢复音量
            stopTimer(false);
            showNotification("晚安 🌙 已为你暂停播放", "success");
        }
    }, 200);
}

export function initSleepTimer() {
    const btn = document.getElementById("sleepTimerBtn");
    const menu = document.getElementById("sleepTimerMenu");
    if (!btn || !menu) return;

    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        menu.classList.toggle("open");
    });
    document.addEventListener("click", (e) => {
        if (!menu.contains(e.target) && e.target !== btn) menu.classList.remove("open");
    });
    menu.querySelectorAll("button[data-min]").forEach((item) => {
        item.addEventListener("click", () => {
            let min = parseInt(item.dataset.min, 10);

            // 自定义时长：弹出输入框
            if (min === -1) {
                const input = prompt("睡眠定时：多少分钟后自动停止播放？\n（可填小数，如 45 或 1.5，范围 0.5 ~ 600 分钟）", "45");
                if (input === null) return; // 用户取消
                min = parseFloat(input.replace(/[^\d.]/g, ""));
                if (!Number.isFinite(min) || min <= 0) {
                    showNotification("请输入有效的分钟数（大于 0）", "error");
                    return;
                }
                if (min > 600) min = 600;
            }

            if (min > 0) startTimer(min);
            else stopTimer(false);
            menu.classList.remove("open");
            menu.querySelectorAll("button").forEach((b) => b.classList.remove("selected"));
            if (min > 0) item.classList.add("selected");
        });
    });
}
