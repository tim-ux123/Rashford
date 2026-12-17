/**
 * Rashford 倍速播放
 * 控制条"倍速"按钮 → 菜单（0.8x 睡前慢速 / 1.0x 标准 / 1.25x / 1.5x / 2.0x 通勤加速）
 * playbackRate 原生保音高（Chrome preservesPitch 默认开启），设置持久化到 localStorage
 * 菜单样式与交互完全对齐现有音质菜单（.player-quality-option / .show / .active）
 */

const STORAGE_KEY = "rashfordPlaybackRate";
const SPEED_OPTIONS = [
    { value: 0.8, label: "0.8x", desc: "睡前慢速" },
    { value: 1.0, label: "1.0x", desc: "标准速度" },
    { value: 1.25, label: "1.25x", desc: "轻快加速" },
    { value: 1.5, label: "1.5x", desc: "通勤加速" },
    { value: 2.0, label: "2.0x", desc: "极速" },
];

let current = 1.0;

function load() {
    const saved = parseFloat(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= 0.5 && saved <= 3) current = saved;
}

function apply(audio) {
    if (!audio) return;
    audio.playbackRate = current;
    if (typeof audio.preservesPitch === "boolean") audio.preservesPitch = true;
    else if (typeof audio.webkitPreservesPitch === "boolean") audio.webkitPreservesPitch = true;

    const label = document.getElementById("speedLabel");
    if (label) label.textContent = current === 1.0 ? "倍速" : `${current}x`;
    const btn = document.getElementById("speedToggle");
    if (btn) btn.classList.toggle("active", current !== 1.0);
    document.querySelectorAll("#playerSpeedMenu .player-quality-option").forEach((el) => {
        el.classList.toggle("active", parseFloat(el.dataset.rate) === current);
    });
}

function buildMenu() {
    const menu = document.getElementById("playerSpeedMenu");
    if (!menu) return;
    menu.innerHTML = SPEED_OPTIONS.map((o) => `
        <div class="player-quality-option" data-rate="${o.value}">
            <span>${o.label}</span>
            <small>${o.desc}</small>
        </div>
    `).join("");
}

export function initPlaybackSpeed(state, dom) {
    const btn = document.getElementById("speedToggle");
    const menu = document.getElementById("playerSpeedMenu");
    const audio = dom.audioPlayer;
    if (!btn || !menu || !audio) return;

    load();
    buildMenu();

    // 切歌后浏览器可能重置倍速，元数据加载时重新施加
    audio.addEventListener("loadedmetadata", () => apply(audio));

    const closeMenu = () => menu.classList.remove("show", "open-upwards");

    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (menu.classList.contains("show")) closeMenu();
        else {
            menu.classList.add("show", "open-upwards");
            apply(audio);
        }
    });
    document.addEventListener("click", (e) => {
        if (!menu.contains(e.target) && e.target !== btn) closeMenu();
    });

    menu.addEventListener("click", (e) => {
        const item = e.target.closest(".player-quality-option[data-rate]");
        if (!item) return;
        current = parseFloat(item.dataset.rate);
        localStorage.setItem(STORAGE_KEY, String(current));
        apply(audio);
        closeMenu();
    });

    apply(audio);
}
