/**
 * 节拍呼吸与切歌涟漪
 * - 播放中读取低频（鼓点/贝斯）能量，驱动背景光晕实时脉动
 * - 切歌瞬间触发一圈向外扩散的光涟漪
 * WebAudio 不可用时静默降级：保留固定周期呼吸，无节拍脉动。
 */

import { ensureAnalyser } from "../core/audio-analyser.js";

let started = false;
let rafId = null;
let rippleTimer = null;
let lastLevel = 0;

function readBassEnergy(analyser, data) {
    // fftSize=256 → bin 宽度约 172~187Hz，bin 0~4 覆盖底鼓/贝斯主能量段
    analyser.getByteFrequencyData(data);
    let sum = 0;
    for (let i = 0; i <= 4; i++) {
        sum += data[i];
    }
    return (sum / 5) / 255;
}

export function initBeatBreathe(dom) {
    if (started) {
        return;
    }
    started = true;

    const audio = (dom && dom.audioPlayer) || document.getElementById("audioPlayer");
    const glowEl = document.getElementById("beatGlow");
    if (!audio || !glowEl) {
        return;
    }

    let pack = null;

    const stop = () => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        glowEl.style.opacity = "0";
        lastLevel = 0;
    };

    const loop = () => {
        if (!pack) {
            return;
        }
        rafId = requestAnimationFrame(loop);
        const target = readBassEnergy(pack.analyser, pack.data);
        // 快攻慢衰：鼓点瞬间推高，之后缓慢回落，形成"心跳"感
        lastLevel = target > lastLevel
            ? lastLevel + (target - lastLevel) * 0.5
            : lastLevel + (target - lastLevel) * 0.07;
        // 全屏薄染要克制：峰值透明度控制在 0.34，靠整体明暗起伏而非亮度堆砌
        const opacity = Math.min(0.34, 0.04 + Math.pow(lastLevel, 1.5) * 0.34);
        glowEl.style.opacity = audio.paused ? "0" : String(opacity);
    };

    audio.addEventListener("play", () => {
        pack = pack || ensureAnalyser(audio);
        if (!pack) {
            return;
        }
        pack.ctx.resume().catch(() => {});
        if (rafId === null) {
            loop();
        }
    });
    audio.addEventListener("pause", stop);
    audio.addEventListener("ended", stop);
}

export function triggerSwitchRipple() {
    if (!document.querySelector(".switch-ripple")) {
        return;
    }
    window.clearTimeout(rippleTimer);
    document.body.classList.remove("background-rippling");
    // 强制回流，保证连续切歌时动画能重新起播
    void document.body.offsetWidth;
    document.body.classList.add("background-rippling");
    rippleTimer = window.setTimeout(() => {
        document.body.classList.remove("background-rippling");
    }, 1250);
}
