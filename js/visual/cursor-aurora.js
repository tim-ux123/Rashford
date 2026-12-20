/**
 * 鼠标氛围极光
 * - 大尺寸主题色光团以缓动跟随光标，身后挂三层递减缓动的回声光晕形成拖尾
 * - 移动越快越亮、停下缓落到微弱常驻；背景底层随光标轻微视差偏移
 * 移动端 / 系统减弱动态效果时自动跳过。
 */

const ECHO_EASING = [0.05, 0.035, 0.022];
const ECHO_ALPHA = [0.85, 0.6, 0.38];
const MAIN_EASING = 0.085;

export function initCursorAurora(dom) {
    if (window.__SOLARA_IS_MOBILE || document.documentElement.classList.contains("mobile-view")) {
        return;
    }
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return;
    }

    const glow = document.getElementById("cursorAurora");
    const baseLayer = (dom && dom.backgroundBaseLayer) || document.getElementById("backgroundBaseLayer");
    if (!glow) {
        return;
    }

    // 回声拖尾层：插在光团前面，主光团始终盖在最上层
    const echoes = ECHO_EASING.map(() => {
        const el = document.createElement("div");
        el.className = "cursor-aurora__echo";
        glow.parentNode.insertBefore(el, glow);
        return { el, x: window.innerWidth / 2, y: window.innerHeight / 2 };
    });

    let targetX = window.innerWidth / 2;
    let targetY = window.innerHeight / 2;
    let x = targetX;
    let y = targetY;
    let lastX = x;
    let lastY = y;
    let running = false;

    const setAll = (opacity) => {
        glow.style.opacity = String(opacity);
        echoes.forEach((e, i) => {
            e.el.style.opacity = String(opacity * ECHO_ALPHA[i]);
        });
    };

    const place = (el, px, py) => {
        el.style.transform = `translate3d(${px}px, ${py}px, 0)`;
    };

    const tick = () => {
        // 流体缓动：主光团慢速追随光标，回声再逐级滞后，甩动时拉出长拖尾
        x += (targetX - x) * MAIN_EASING;
        y += (targetY - y) * MAIN_EASING;
        const dist = Math.hypot(x - lastX, y - lastY);
        lastX = x;
        lastY = y;

        const speed = Math.min(1, dist / 12);
        const opacity = Math.min(1, 0.26 + speed * 0.9);
        place(glow, x, y);
        glow.style.opacity = String(opacity);

        let prevX = x;
        let prevY = y;
        let echoDrift = 0;
        echoes.forEach((e, i) => {
            e.x += (prevX - e.x) * ECHO_EASING[i];
            e.y += (prevY - e.y) * ECHO_EASING[i];
            echoDrift = Math.max(echoDrift, Math.hypot(prevX - e.x, prevY - e.y));
            place(e.el, e.x, e.y);
            e.el.style.opacity = String(opacity * ECHO_ALPHA[i]);
            prevX = e.x;
            prevY = e.y;
        });

        if (baseLayer) {
            const nx = x / window.innerWidth - 0.5;
            const ny = y / window.innerHeight - 0.5;
            baseLayer.style.transform = `translate3d(${(-nx * 22).toFixed(1)}px, ${(-ny * 16).toFixed(1)}px, 0) scale(1.03)`;
        }

        if (dist > 0.3 || echoDrift > 0.6) {
            requestAnimationFrame(tick);
        } else {
            running = false;
            setAll(0.26);
        }
    };

    const onMove = (e) => {
        targetX = e.clientX;
        targetY = e.clientY;
        if (!running) {
            running = true;
            lastX = x;
            lastY = y;
            requestAnimationFrame(tick);
        }
    };

    window.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mouseleave", () => setAll(0));
    document.addEventListener("mouseenter", () => setAll(0.26));
}
