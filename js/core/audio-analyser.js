/**
 * WebAudio 分析器单例
 * 同一 audio 元素只能创建一次 createMediaElementSource，
 * 频谱可视化（fun-tools）与节拍呼吸（beat-breathe）必须共用本单例。
 */

let ctx = null;
let source = null;
let analyser = null;
let data = null;
let failed = false;

export function ensureAnalyser(audio) {
    if (failed || !audio) {
        return null;
    }
    if (analyser) {
        if (ctx.state === "suspended") {
            ctx.resume().catch(() => {});
        }
        return { ctx, analyser, data };
    }

    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
        failed = true;
        return null;
    }

    try {
        ctx = new AC();
        source = ctx.createMediaElementSource(audio);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.75;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        data = new Uint8Array(analyser.frequencyBinCount);
    } catch (err) {
        console.warn("音频分析器初始化失败:", err);
        ctx = null;
        source = null;
        analyser = null;
        data = null;
        failed = true;
        return null;
    }

    ctx.resume().catch(() => {});
    return { ctx, analyser, data };
}
