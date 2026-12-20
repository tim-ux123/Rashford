/**
 * 侧边栏功能模块：
 *   左上角：听歌统计（openListenStats）、历史记录（openListenHistory）
 *   左下角：睡眠定时（toggleSleepTimer）、听歌盲盒（openBlindBox）、频谱可视化（toggleSpectrum）
 *   其他：快捷键面板（openShortcutsHelp）、场景电台、每日推荐、心动电台（openHeartRadio）
 */
import { API, normalizeArtistText, isBlockedArtist, isBlockedArtistName, toSimplified } from "../constants.js";
import { isRemoteSyncEnabled, persistStorageItems, safeSetLocalStorage } from "../core/storage.js";
import { ensureAnalyser } from "../core/audio-analyser.js";
import { getHolidayInfo, buildHolidaySongs } from "./holidays.js";

let styleInjected = false;
function ensureStyle() {
    if (styleInjected) return;
    styleInjected = true;
    const style = document.createElement("style");
    style.id = "ftToolsStyle";
    style.textContent = `
        .ft-mask { position: fixed; inset: 0; z-index: 2200; background: rgba(0,0,0,.42); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); display: flex; align-items: center; justify-content: center; padding: 20px; animation: ftFadeIn .18s ease; }
        @keyframes ftFadeIn { from { opacity: 0; } to { opacity: 1; } }
        .ft-modal { width: min(420px, 94vw); max-height: 88vh; overflow: auto; border-radius: 22px; background: var(--container-bg, rgba(30,30,38,.92)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.14)); box-shadow: var(--container-shadow, 0 24px 60px rgba(0,0,0,.35)); padding: 16px 16px 18px; color: var(--text-color, #fff); }
        .ft-modal--wide { width: min(540px, 94vw); }
        .ft-modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; padding: 0 2px; }
        .ft-modal-title { font-size: 1rem; font-weight: 700; letter-spacing: .01em; }
        .ft-close { width: 30px; height: 30px; border-radius: 50%; border: 1px solid var(--apple-glass-border, rgba(255,255,255,.16)); background: transparent; color: var(--text-secondary-color, #aaa); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
        .ft-close:hover { color: var(--text-color, #fff); background: var(--item-hover-bg, rgba(128,128,128,.18)); }
        .ft-actions { display: flex; gap: 10px; margin-top: 14px; }
        .ft-btn { flex: 1; height: 40px; border-radius: 12px; border: 1px solid var(--apple-glass-border, rgba(255,255,255,.16)); background: var(--component-bg, rgba(128,128,128,.14)); color: var(--text-color, #fff); font-family: inherit; font-size: .84rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: transform .15s ease, background .18s ease, border-color .18s ease; }
        .ft-btn:hover { border-color: var(--primary-color); color: var(--primary-color); }
        .ft-btn:active { transform: scale(.97); }
        .ft-btn:disabled { opacity: .5; cursor: not-allowed; }
        .ft-btn--primary { background: var(--primary-color); border-color: var(--primary-color); color: #fff; }
        .ft-btn--primary:hover { color: #fff; opacity: .92; }
        .ft-status { margin-top: 12px; min-height: 18px; font-size: .78rem; color: var(--text-secondary-color, #999); text-align: center; }

        /* 场景电台 */
        .ft-scene-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
        .ft-scene-card { position: relative; overflow: hidden; height: 96px; padding: 0; border-radius: 14px; border: 1px solid var(--apple-glass-border, rgba(128,128,128,.2)); background: rgba(128,128,128,.14); color: #fff; cursor: pointer; font-family: inherit; text-align: left; transition: transform .16s ease, border-color .18s ease, box-shadow .18s ease; }
        .ft-scene-card img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .35s ease; }
        .ft-scene-card::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0) 30%, rgba(0,0,0,.64) 100%); pointer-events: none; }
        .ft-scene-card:hover { border-color: var(--primary-color); box-shadow: 0 8px 22px rgba(0,0,0,.18); }
        .ft-scene-card:hover img { transform: scale(1.05); }
        .ft-scene-card:active { transform: scale(.98); }
        .ft-scene-card:disabled { opacity: .55; cursor: wait; }
        .ft-scene-card:disabled img { transform: none; }
        .ft-scene-text { position: absolute; left: 12px; right: 10px; bottom: 10px; z-index: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .ft-scene-name { font-size: .9rem; font-weight: 700; line-height: 1.2; color: #fff; text-shadow: 0 1px 6px rgba(0,0,0,.35); }
        .ft-scene-desc { font-size: .68rem; line-height: 1.3; color: rgba(255,255,255,.8); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

        /* 听歌统计 */
        .ft-stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
        .ft-stat-card { border-radius: 14px; padding: 12px 8px; background: var(--component-bg, rgba(128,128,128,.12)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.12)); text-align: center; min-width: 0; }
        .ft-stat-value { font-size: 1rem; font-weight: 700; line-height: 1.3; word-break: break-all; }
        .ft-stat-label { font-size: .68rem; color: var(--text-secondary-color, #999); margin-top: 4px; }
        .ft-stat-section { margin-top: 16px; }
        .ft-stat-heading { font-size: .76rem; font-weight: 700; color: var(--text-secondary-color, #999); margin-bottom: 8px; letter-spacing: .04em; display: flex; align-items: center; gap: 6px; }
        .ft-stat-heading i { color: var(--primary-color); }
        .ft-week { display: flex; gap: 6px; padding: 12px 12px 8px; border-radius: 14px; background: var(--component-bg, rgba(128,128,128,.1)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.1)); }
        .ft-week-col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 4px; min-width: 0; }
        .ft-week-val { height: 13px; font-size: .6rem; color: var(--text-secondary-color, #999); white-space: nowrap; }
        .ft-week-bar { width: min(26px, 100%); border-radius: 6px 6px 3px 3px; background: var(--primary-color, #8b6bff); opacity: .45; transition: height .3s ease; }
        .ft-week-col.is-today .ft-week-bar { opacity: 1; }
        .ft-week-label { font-size: .68rem; color: var(--text-secondary-color, #999); white-space: nowrap; }
        .ft-week-col.is-today .ft-week-label { color: var(--primary-color); font-weight: 700; }
        .ft-rank-list { display: flex; flex-direction: column; gap: 6px; }
        .ft-rank-row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-radius: 10px; background: var(--row-pill-bg, rgba(128,128,128,.08)); font-size: .82rem; }
        .ft-rank-row.is-clickable { cursor: pointer; border: 1px solid transparent; transition: background .16s ease, border-color .16s ease; }
        .ft-rank-row.is-clickable:hover { background: var(--item-hover-bg, rgba(128,128,128,.16)); border-color: var(--primary-color); }
        .ft-rank-no { width: 18px; height: 18px; border-radius: 6px; font-size: .66rem; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; background: var(--component-bg, rgba(128,128,128,.18)); color: var(--text-secondary-color, #999); flex-shrink: 0; }
        .ft-rank-row:nth-child(1) .ft-rank-no { background: linear-gradient(135deg,#ffd76e,#f5b301); color:#5a3d00; box-shadow:0 2px 8px rgba(245,179,1,.35); }
        .ft-rank-row:nth-child(2) .ft-rank-no { background: linear-gradient(135deg,#eef1f6,#c3c9d4); color:#3f4654; box-shadow:0 2px 8px rgba(160,170,190,.3); }
        .ft-rank-row:nth-child(3) .ft-rank-no { background: linear-gradient(135deg,#f0b98a,#cd7f32); color:#4a2708; box-shadow:0 2px 8px rgba(205,127,50,.32); }
        .ft-rank-main { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ft-rank-name { font-weight: 600; }
        .ft-rank-sub { color: var(--row-sub-text, #999); font-size: .72rem; margin-left: 6px; }

        /* 猜歌挑战 */
        .ft-guess-top { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
        .tg-chip { display: inline-flex; align-items: center; gap: 6px; border-radius: 999px; padding: 4px 12px; font-size: .74rem; font-weight: 700; background: var(--row-pill-bg, rgba(128,128,128,.1)); border: 1px solid var(--apple-glass-border, rgba(128,128,128,.14)); }
        .tg-chip i { font-size: .68rem; }
        .tg-chip--score { color: var(--primary-color); }
        .tg-chip--streak { color: #e8a33d; }
        .tg-chip--streak i { color: #e8a33d; }
        .tg-chip--mult { color: #fff; background: linear-gradient(135deg, #e8a33d, #d9603b); border-color: transparent; display: none; }
        .tg-chip--mult.show { display: inline-flex; }
        .tg-chip--best { margin-left: auto; color: var(--text-secondary-color, #999); font-weight: 600; }
        .tg-dots { display: flex; gap: 5px; justify-content: center; margin-bottom: 12px; }
        .tg-dot { width: 7px; height: 7px; border-radius: 50%; background: rgba(128,128,128,.28); transition: background .2s, box-shadow .2s; }
        .tg-dot.is-ok { background: #31c27c; }
        .tg-dot.is-bad { background: #dc5050; }
        .tg-dot.is-cur { background: var(--primary-color); box-shadow: 0 0 0 3px rgba(128,128,128,.18); }
        .ft-guess-stage { min-height: 56px; display: flex; align-items: center; justify-content: center; text-align: center; font-size: .86rem; color: var(--text-color); background: var(--row-pill-bg, rgba(128,128,128,.08)); border-radius: 14px; padding: 10px 14px; margin-bottom: 12px; line-height: 1.5; }
        .tg-ring-wrap { position: relative; width: 38px; height: 38px; margin-right: 12px; flex-shrink: 0; }
        .tg-ring { position: absolute; inset: 0; width: 38px; height: 38px; transform: rotate(-90deg); }
        .tg-ring circle { fill: none; stroke-width: 4; }
        .tg-ring-bg { stroke: rgba(128,128,128,.25); }
        .tg-ring-fg { stroke: var(--primary-color); stroke-linecap: round; transition: stroke-dashoffset .1s linear, stroke .3s; }
        .tg-ring-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: .78rem; font-weight: 800; color: var(--primary-color); }
        .tg-warn .tg-ring-fg { stroke: #e0564f; }
        .tg-warn .tg-ring-num { color: #e0564f; }
        .tg-warn { animation: tgPulse .8s ease infinite; }
        @keyframes tgPulse { 50% { background: rgba(224,86,79,.14); } }
        .ft-guess-options { display: flex; flex-direction: column; gap: 9px; margin-bottom: 12px; }
        .ft-guess-opt { display: flex; align-items: center; border: 1px solid var(--apple-glass-border, rgba(128,128,128,.2)); border-radius: 12px; padding: 11px 14px; background: var(--row-pill-bg, rgba(128,128,128,.08)); color: var(--text-color, #fff); font-family: inherit; font-size: .84rem; font-weight: 600; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: background .14s ease, border-color .14s ease, transform .12s ease; animation: tgOptIn .26s ease backwards; }
        @keyframes tgOptIn { from { opacity: 0; transform: translateY(8px); } }
        .tg-opt-letter { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 7px; margin-right: 10px; flex-shrink: 0; font-size: .68rem; font-weight: 800; color: var(--primary-color); background: rgba(128,128,128,.14); }
        .ft-guess-opt:hover:not(:disabled) { border-color: var(--primary-color); transform: translateX(3px); }
        .ft-guess-opt.is-right { background: rgba(49,194,124,.18); border-color: #31c27c; color: #31c27c; }
        .ft-guess-opt.is-right .tg-opt-letter { color: #31c27c; background: rgba(49,194,124,.2); }
        .ft-guess-opt.is-bad { background: rgba(220,80,80,.15); border-color: #dc5050; color: #dc5050; }
        .ft-guess-opt:disabled { cursor: default; opacity: .92; }
        .ft-guess-actions { display: flex; justify-content: center; gap: 10px; }
        .ft-guess-intro { font-size: .8rem; color: var(--text-secondary-color, #999); text-align: center; margin-bottom: 12px; }
        .ft-guess-tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
        .ft-guess-tier { display: flex; flex-direction: column; gap: 6px; padding: 14px 12px; border-radius: 14px; border: 1px solid var(--apple-glass-border, rgba(128,128,128,.2)); background: var(--row-pill-bg, rgba(128,128,128,.08)); color: var(--text-color, #fff); font-family: inherit; cursor: pointer; transition: transform .14s ease, border-color .16s ease, box-shadow .16s ease; border-top: 3px solid var(--tc, var(--primary-color)); }
        .ft-guess-tier[data-tier="easy"] { --tc: #31c27c; }
        .ft-guess-tier[data-tier="mid"] { --tc: #e8a33d; }
        .ft-guess-tier[data-tier="hard"] { --tc: #e0564f; }
        .ft-guess-tier:hover { border-color: var(--tc); transform: translateY(-3px); box-shadow: 0 10px 24px rgba(0,0,0,.22); }
        .ft-guess-tier-name { font-size: .92rem; font-weight: 800; color: var(--tc); }
        .ft-guess-tier-desc { font-size: .66rem; color: var(--text-secondary-color, #999); line-height: 1.45; }
        .ft-guess-tier-best { font-size: .66rem; color: var(--text-secondary-color, #999); font-weight: 700; }
        .ft-guess-board-h { font-size: .74rem; font-weight: 700; color: var(--text-secondary-color, #999); margin: 12px 0 6px; }
        .ft-guess-board { display: flex; flex-direction: column; gap: 4px; }
        .ft-guess-board-item { font-size: .74rem; color: var(--text-secondary-color, #aaa); }
        .ft-guess-board-item b { color: var(--primary-color); }
        .ft-guess-final { text-align: center; padding: 16px 0 8px; }
        .ft-guess-final-score { font-size: 3rem; font-weight: 900; background: linear-gradient(135deg, var(--primary-color), #e8a33d); -webkit-background-clip: text; background-clip: text; color: transparent; line-height: 1.1; }
        .ft-guess-final-sub { font-size: .8rem; color: var(--text-secondary-color, #999); margin-top: 6px; }
        .ft-guess-newbest { display: inline-block; margin-top: 10px; font-size: .74rem; font-weight: 700; color: #e8a33d; border: 1px solid rgba(232,163,61,.4); border-radius: 999px; padding: 4px 14px; animation: tgPulse 1.2s ease infinite; }

        /* 听歌成就 */
        .ft-ach-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 10px; margin-top: 10px; }
        .ft-ach-card { display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 14px 10px 12px; border-radius: 14px; background: var(--row-pill-bg, rgba(128,128,128,.08)); border: 1px solid transparent; text-align: center; }
        .ft-ach-card.is-done { border-color: rgba(49,194,124,.4); background: rgba(49,194,124,.08); }
        .ft-ach-icon { font-size: 1.5rem; filter: grayscale(0); }
        .ft-ach-card:not(.is-done) .ft-ach-icon { filter: grayscale(.9); opacity: .7; }
        .ft-ach-name { font-size: .8rem; font-weight: 800; color: var(--text-color, #fff); }
        .ft-ach-desc { font-size: .66rem; color: var(--text-secondary-color, #999); line-height: 1.4; }
        .ft-ach-bar { width: 100%; height: 4px; border-radius: 999px; background: rgba(128,128,128,.18); overflow: hidden; margin-top: 3px; }
        .ft-ach-bar i { display: block; height: 100%; border-radius: 999px; background: var(--primary-color, #10a37f); transition: width .3s ease; }
        .ft-ach-prog { font-size: .62rem; color: var(--text-tertiary-color, #888); font-variant-numeric: tabular-nums; }
        .ft-rank-cover, .ft-rank-avatar { position: relative; width: 34px; height: 34px; border-radius: 9px; overflow: hidden; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; background: rgba(128,128,128,.16); color: var(--text-secondary-color, #999); font-size: .78rem; }
        .ft-rank-avatar { width: 30px; height: 30px; border-radius: 50%; font-size: .78rem; font-weight: 700; background: var(--component-bg, rgba(128,128,128,.18)); color: var(--primary-color); }
        .ft-rank-cover img, .ft-rank-avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
        .ft-rank-cover img.is-broken, .ft-rank-avatar img.is-broken { display: none; }
        .ft-rank-count { flex-shrink: 0; font-size: .74rem; color: var(--primary-color); font-weight: 600; white-space: nowrap; }
        .ft-rank-time { flex-shrink: 0; font-size: .7rem; color: var(--text-secondary-color, #999); white-space: nowrap; }
        .ft-empty { text-align: center; padding: 22px 10px 8px; color: var(--text-secondary-color, #999); font-size: .84rem; line-height: 1.8; }
        .ft-empty > i { font-size: 1.8rem; display: block; margin-bottom: 8px; opacity: .55; color: var(--primary-color); }
        .ft-empty-sub { font-size: .74rem; opacity: .9; line-height: 1.6; margin-bottom: 12px; }
        .ft-empty-btn { flex: none; padding: 0 18px; margin: 0 auto; }
        .ft-stat-placeholder { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; font-size: .76rem; color: var(--text-secondary-color, #999); }
        .ft-stat-placeholder span { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; border: 1px dashed var(--apple-glass-border, rgba(128,128,128,.3)); }
        .ft-stat-placeholder i { color: var(--primary-color); width: 14px; text-align: center; }
        @media (max-width: 460px) { .ft-stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }

        /* 每日推荐 */
        .ft-daily-hero { display: flex; align-items: center; gap: 14px; padding: 4px 2px 12px; }
        .ft-daily-date { width: 60px; height: 60px; border-radius: 16px; background: var(--primary-color); color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; flex-shrink: 0; }
        .ft-daily-day { font-size: 1.5rem; font-weight: 800; line-height: 1; }
        .ft-daily-month { font-size: .6rem; opacity: .92; margin-top: 3px; white-space: nowrap; }
        .ft-daily-info { min-width: 0; }
        .ft-daily-title { font-size: .96rem; font-weight: 700; }
        .ft-daily-sub { font-size: .72rem; color: var(--text-secondary-color, #999); margin-top: 4px; line-height: 1.5; }
        .ft-daily-list { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
        .ft-daily-row { display: flex; align-items: center; gap: 10px; padding: 7px 9px; border-radius: 12px; background: var(--row-pill-bg, rgba(128,128,128,.1)); border: 1px solid transparent; cursor: pointer; text-align: left; font-family: inherit; color: var(--text-color, #fff); transition: background .16s ease, border-color .16s ease; }
        .ft-daily-row:hover { border-color: var(--primary-color); background: var(--item-hover-bg, rgba(128,128,128,.18)); }
        .ft-daily-no { width: 18px; text-align: center; font-size: .72rem; color: var(--text-secondary-color, #999); flex-shrink: 0; font-variant-numeric: tabular-nums; }
        .ft-daily-cover { position: relative; width: 38px; height: 38px; border-radius: 9px; overflow: hidden; flex-shrink: 0; background: linear-gradient(135deg, rgba(139,107,255,.35), rgba(76,201,240,.25)); display: flex; align-items: center; justify-content: center; color: #fff; font-size: .8rem; }
        .ft-daily-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
        .ft-daily-cover img.is-broken { display: none; }
        .ft-daily-meta { flex: 1; min-width: 0; overflow: hidden; }
        .ft-daily-name { display: block; font-size: .84rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .ft-daily-artist { display: block; font-size: .7rem; color: var(--row-sub-text, #999); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
        .ft-daily-dur { flex-shrink: 0; font-size: .7rem; color: var(--row-sub-text, #999); font-variant-numeric: tabular-nums; }
        .ft-daily-loading { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 34px 10px; color: var(--text-secondary-color, #999); font-size: .82rem; text-align: center; }
        .ft-daily-loading i { font-size: 1.5rem; color: var(--primary-color); animation: ftSpin 1.1s linear infinite; }
        @keyframes ftSpin { to { transform: rotate(360deg); } }

        /* 听歌盲盒 */
        .ft-blind-stage { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 14px 8px 8px; text-align: center; }
        .ft-blind-icon { width: 72px; height: 72px; border-radius: 22px; display: flex; align-items: center; justify-content: center; font-size: 1.9rem; color: #fff; background: linear-gradient(135deg, #8b6bff, #4cc9f0); box-shadow: 0 10px 28px rgba(76,201,240,.28); }
        .ft-blind-title { font-size: 1.02rem; font-weight: 700; min-height: 24px; max-width: 100%; overflow-wrap: anywhere; line-height: 1.35; transition: color .15s ease; }
        .ft-blind-title.is-rolling { color: var(--primary-color); opacity: .85; }
        .ft-blind-sub { font-size: .76rem; color: var(--text-secondary-color, #999); min-height: 18px; max-width: 100%; overflow-wrap: anywhere; }

        /* 频谱可视化 */
        .ft-spectrum-canvas { position: fixed; left: 0; right: 0; bottom: 104px; width: 100%; height: 110px; z-index: 1100; pointer-events: none; opacity: .68; }
    `;
    document.head.appendChild(style);
}

function esc(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function toCoverUrl(pic) {
    const p = typeof pic === "string" ? pic : "";
    if (!p) return "";
    return p.startsWith("//") ? "https:" + p : p;
}

function closeAnyModal() {
    document.querySelectorAll(".ft-mask").forEach((m) => {
        if (typeof m.__ftClose === "function") m.__ftClose();
        else m.remove();
    });
}

function createModal(id, title, bodyHtml, onClose, modalClass = "") {
    ensureStyle();
    closeAnyModal();
    const mask = document.createElement("div");
    mask.className = "ft-mask";
    mask.id = id;
    mask.innerHTML = `
        <div class="ft-modal ${modalClass}" role="dialog" aria-label="${title}">
            <div class="ft-modal-head">
                <span class="ft-modal-title">${title}</span>
                <button type="button" class="ft-close" aria-label="关闭"><i class="fas fa-times"></i></button>
            </div>
            <div class="ft-modal-body">${bodyHtml}</div>
        </div>`;
    document.body.appendChild(mask);
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const close = () => {
        document.removeEventListener("keydown", onKey, true);
        mask.remove();
        if (typeof onClose === "function") onClose();
    };
    mask.__ftClose = close;
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector(".ft-close").addEventListener("click", close);
    document.addEventListener("keydown", onKey, true);
    return { mask, close };
}

/* ─────────────────────────── 通用歌曲工具 ─────────────────────────── */

function trackKeyOf(song) {
    if (!song) return "";
    return `${song.source || "netease"}_${song.id || song.name || ""}`;
}

function splitSongArtists(song) {
    const raw = song && (song.artist ?? song.artists);
    const arr = Array.isArray(raw) ? raw : String(raw || "").split(/\s*\/\s*|\s*,\s*|、|&|×|feat\.?\s*/i);
    const names = arr
        .map((a) => (typeof a === "string" ? a : (a && a.name) || ""))
        .map((s) => normalizeArtistText(s).trim())
        .filter((s) => s && s !== "未知艺术家" && !/本地|未知/.test(s));
    return Array.from(new Set(names)).slice(0, 3);
}

function shuffleList(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
}

/* ─────────────────────────── 听歌统计 ─────────────────────────── */

const STATS_STORAGE_KEY = "rashfordListenStats.v1";
const STATS_MAX_DAYS = 60;
const STATS_MAX_RECENT = 600;
const STATS_MAX_SONGS = 150;

function dateKeyOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function emptyStats() {
    return { totalSec: 0, totalPlays: 0, days: {}, songs: {}, artists: {}, recent: [] };
}

let statsCache = null;
function getStats() {
    if (statsCache) return statsCache;
    const base = emptyStats();
    let raw = null;
    try {
        raw = JSON.parse(localStorage.getItem(STATS_STORAGE_KEY) || "null");
        if (raw && typeof raw === "object") {
            base.totalSec = Math.max(0, Number(raw.totalSec) || 0);
            base.totalPlays = Math.max(0, Number(raw.totalPlays) || 0);
            if (raw.days && typeof raw.days === "object") {
                Object.keys(raw.days).forEach((k) => {
                    const v = Math.max(0, Number(raw.days[k]) || 0);
                    if (v > 0) base.days[k] = v;
                });
            }
            if (raw.songs && typeof raw.songs === "object") {
                Object.keys(raw.songs).forEach((k) => {
                    const it = raw.songs[k];
                    // 黑名单歌手：历史歌曲记录一并清除
                    if (it && it.name && !isBlockedArtistName(String(it.artist || ""))) {
                        base.songs[k] = {
                            name: toSimplified(String(it.name)),
                            artist: normalizeArtistText(String(it.artist || "")),
                            pic: String(it.pic || ""),
                            count: Math.max(1, Number(it.count) || 1),
                            last: Number(it.last) || 0,
                        };
                    }
                });
            }
            if (raw.artists && typeof raw.artists === "object") {
                Object.keys(raw.artists).forEach((k) => {
                    if (isBlockedArtistName(k)) return;   // 黑名单歌手不进入统计
                    const it = raw.artists[k];
                    const kk = normalizeArtistText(k);     // 繁体键归并：周杰倫 与 周杰伦 合并计数
                    const isObj = it && typeof it === "object";
                    const count = isObj ? Math.max(0, Number(it.count) || 0) : Math.max(0, Number(it) || 0);
                    if (count <= 0) return;
                    const pic = isObj && typeof it.pic === "string" ? it.pic : "";
                    const prev = base.artists[kk];
                    base.artists[kk] = { count: (prev ? prev.count : 0) + count, pic: (prev && prev.pic) || pic };
                });
            }
            if (Array.isArray(raw.recent)) {
                base.recent = raw.recent
                    .filter((r) => r && r.name && !isBlockedArtistName(String(r.artist || "")))
                    .slice(0, STATS_MAX_RECENT)
                    .map((r) => ({ key: String(r.key || ""), name: toSimplified(String(r.name)), artist: normalizeArtistText(String(r.artist || "")), pic: typeof r.pic === "string" ? r.pic : "", time: Number(r.time) || 0 }));
            }
        }
    } catch (_) { /* ignore */ }
    // 物理清除：原始数据里存在黑名单条目时，立即把清洗后的统计写回本地并推云端（一次性的彻底删除）
    try {
        if (raw) {
            const rawCount = Object.keys(raw.songs || {}).length + Object.keys(raw.artists || {}).length + (Array.isArray(raw.recent) ? raw.recent.length : 0);
            const cleanCount = Object.keys(base.songs).length + Object.keys(base.artists).length + base.recent.length;
            if (rawCount > cleanCount) {
                safeSetLocalStorage(STATS_STORAGE_KEY, JSON.stringify(base), { skipRemote: true });
                if (isRemoteSyncEnabled()) persistStorageItems({ [STATS_STORAGE_KEY]: JSON.stringify(base) });
            }
        }
    } catch (_) { /* ignore */ }
    statsCache = base;
    return statsCache;
}

function pruneStats(stats) {
    const dayKeys = Object.keys(stats.days).sort();
    while (dayKeys.length > STATS_MAX_DAYS) delete stats.days[dayKeys.shift()];
    const songKeys = Object.keys(stats.songs);
    if (songKeys.length > STATS_MAX_SONGS) {
        songKeys.sort((a, b) => (stats.songs[b].last || 0) - (stats.songs[a].last || 0));
        songKeys.slice(100).forEach((k) => delete stats.songs[k]);
    }
}

function saveStats() {
    if (!statsCache) return;
    pruneStats(statsCache);
    // 本地即时落盘；云端最多 5 分钟推一次，避免高频播放计时打爆接口
    try { safeSetLocalStorage(STATS_STORAGE_KEY, JSON.stringify(statsCache), { skipRemote: true }); } catch (_) { /* ignore */ }
    const now = Date.now();
    if (now - lastStatsCloudPush > 300000 && isRemoteSyncEnabled()) {
        lastStatsCloudPush = now;
        persistStorageItems({ [STATS_STORAGE_KEY]: JSON.stringify(statsCache) });
    }
}
let lastStatsCloudPush = 0;

/* 云端漫游回填后重载缓存（app.js applyPersistentSnapshotFromRemote 调用） */
export function reloadSyncedStats() {
    statsCache = null;
    artistPicCache = null;
}

let statsTracker = null;

function recordListenStart(stats, song) {
    const key = trackKeyOf(song);
    if (!key) return;
    const artistText = Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知歌手");
    if (isBlockedArtistName(artistText)) return;   // 黑名单歌手：不再计数、不进最近听过
    const pic = typeof song.pic === "string" ? song.pic : "";
    const now = Date.now();
    stats.totalPlays += 1;
    const prev = stats.songs[key];
    stats.songs[key] = {
        name: String(song.name || "未知歌曲"),
        artist: artistText,
        pic,
        count: (prev && prev.count ? prev.count : 0) + 1,
        last: now,
    };
    splitSongArtists(song).forEach((name) => {
        const prevArtist = stats.artists[name];
        const isObj = prevArtist && typeof prevArtist === "object";
        const prevCount = isObj ? (Number(prevArtist.count) || 0) : (Number(prevArtist) || 0);
        stats.artists[name] = { count: prevCount + 1 };
    });
    stats.recent = [{ key, name: stats.songs[key].name, artist: artistText, pic, time: now }, ...stats.recent.filter((r) => r.key !== key)].slice(0, STATS_MAX_RECENT);
}

function listenStatsTick() {
    if (!statsTracker) return;
    const { state, dom } = statsTracker;
    const audio = dom.audioPlayer || document.getElementById("audioPlayer");
    if (!audio || audio.paused || audio.ended || audio.readyState < 2) return;
    const song = state && state.currentSong;
    if (!song || !song.name) return;
    const stats = getStats();
    const key = trackKeyOf(song);
    if (statsTracker.activeKey !== key) {
        statsTracker.activeKey = key;
        recordListenStart(stats, song);
    }
    stats.totalSec += 1;
    const dk = dateKeyOf(new Date());
    stats.days[dk] = (stats.days[dk] || 0) + 1;
    statsTracker.dirty += 1;
    if (statsTracker.dirty >= 5) {
        statsTracker.dirty = 0;
        saveStats();
    }
}

function flushStats() {
    if (statsTracker && statsTracker.dirty > 0) {
        statsTracker.dirty = 0;
        saveStats();
    }
    // 页面隐藏/关闭前把最新统计推上云（其余场景 60 秒内不重复推）
    if (statsCache && isRemoteSyncEnabled() && (document.hidden || Date.now() - lastStatsCloudPush > 60000)) {
        lastStatsCloudPush = Date.now();
        persistStorageItems({ [STATS_STORAGE_KEY]: JSON.stringify(statsCache) });
    }
}

function formatListenDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s >= 3600) return `${Math.floor(s / 3600)}小时${Math.floor((s % 3600) / 60)}分`;
    if (s >= 60) return `${Math.floor(s / 60)}分钟`;
    if (s > 0) return `${s}秒`;
    return "0分钟";
}

function formatRecentTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()}`;
}

/* 歌手照片缓存：经 relay types=artist（网易云歌手搜索）获取，localStorage 持久化 */
const ARTIST_PIC_KEY = "rashfordArtistPics.v1";
let artistPicCache = null;
function getArtistPicCache() {
    if (!artistPicCache) {
        try {
            const raw = JSON.parse(localStorage.getItem(ARTIST_PIC_KEY) || "{}");
            artistPicCache = raw && typeof raw === "object" ? raw : {};
        } catch (_) { artistPicCache = {}; }
    }
    return artistPicCache;
}

async function resolveArtistPic(name) {
    const cache = getArtistPicCache();
    if (cache[name]) return cache[name];
    try {
        const sig = Math.random().toString(36).slice(2);
        const res = await API.fetchJson(`/proxy?types=artist&source=netease&name=${encodeURIComponent(name)}&s=${sig}`);
        const norm = (v) => String(v || "").toLowerCase().replace(/[\s\p{P}·]/gu, "");
        const list = Array.isArray(res) ? res : [];
        const hit = list.find((a) => a && a.pic && norm(a.name) === norm(name)) || list.find((a) => a && a.pic);
        const url = hit && hit.pic ? String(hit.pic) : "";
        if (url) {
            cache[name] = url;
            try { safeSetLocalStorage(ARTIST_PIC_KEY, JSON.stringify(cache), { skipRemote: true }); } catch (_) { /* ignore */ }
            persistStorageItems({ [ARTIST_PIC_KEY]: JSON.stringify(cache) });
        }
        return url;
    } catch (_) {
        return "";
    }
}

export function openListenStats({ state, dom, onPlayFavorites }) {
    ensureStyle();
    flushStats();
    const stats = getStats();
    const now = new Date();
    const todaySec = stats.days[dateKeyOf(now)] || 0;
    const favCount = Array.isArray(state && state.favoriteSongs) ? state.favoriteSongs.length : 0;

    const cards = [
        { label: "累计听歌", value: formatListenDuration(stats.totalSec) },
        { label: "今日听歌", value: formatListenDuration(todaySec) },
        { label: "播放次数", value: `${stats.totalPlays}次` },
        { label: "收藏歌曲", value: `${favCount}首` },
    ];
    const cardsHtml = `<div class="ft-stat-grid">${cards.map((c) => `
        <div class="ft-stat-card">
            <div class="ft-stat-value">${esc(c.value)}</div>
            <div class="ft-stat-label">${c.label}</div>
        </div>`).join("")}</div>`;

    // 近 7 天趋势
    const weekLabels = ["日", "一", "二", "三", "四", "五", "六"];
    const week = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const sec = stats.days[dateKeyOf(d)] || 0;
        week.push({ label: i === 0 ? "今天" : "周" + weekLabels[d.getDay()], sec, isToday: i === 0 });
    }
    const maxWeekSec = Math.max(1, ...week.map((w) => w.sec));
    const weekHtml = `<div class="ft-stat-section">
        <div class="ft-stat-heading"><i class="fas fa-chart-column"></i>近 7 天聆听时长</div>
        <div class="ft-week">${week.map((w) => {
            const barH = w.sec > 0 ? Math.max(8, Math.round((w.sec / maxWeekSec) * 58)) : 3;
            const valText = w.sec >= 60 ? `${Math.round(w.sec / 60)}分` : (w.sec > 0 ? `${w.sec}秒` : "");
            return `<div class="ft-week-col${w.isToday ? " is-today" : ""}" title="${w.sec > 0 ? formatListenDuration(w.sec) : "暂无记录"}">
                <span class="ft-week-val">${valText}</span>
                <span class="ft-week-bar" style="height:${barH}px"></span>
                <span class="ft-week-label">${w.label}</span>
            </div>`;
        }).join("")}</div>
    </div>`;

    const artistPics = getArtistPicCache();
    const topArtists = Object.entries(stats.artists)
        .map(([name, info]) => {
            const isObj = info && typeof info === "object";
            const count = isObj ? (Number(info.count) || 0) : (Number(info) || 0);
            return { name, count, pic: artistPics[name] || "" };
        })
        .filter((it) => it.count > 0 && !isBlockedArtistName(String(it.name || "")))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);
    const topSongs = Object.values(stats.songs)
        .filter((it) => !isBlockedArtistName(String((it && it.artist) || "")))
        .sort((a, b) => (b.count - a.count) || ((b.last || 0) - (a.last || 0)))
        .slice(0, 5);
    const recent = (stats.recent || []).filter((r) => r && !isBlockedArtistName(String(r.artist || ""))).slice(0, 5);
    const hasData = stats.totalPlays > 0 || topSongs.length > 0;

    const artistsHtml = topArtists.length ? `<div class="ft-stat-section">
        <div class="ft-stat-heading"><i class="fas fa-microphone-lines"></i>最常听歌手</div>
        <div class="ft-rank-list">${topArtists.map((it, i) => {
            const avatar = toCoverUrl(it.pic);
            const initial = Array.from(String(it.name || "").trim())[0] || "♪";
            return `
            <div class="ft-rank-row">
                <span class="ft-rank-no">${i + 1}</span>
                <span class="ft-rank-avatar" data-artist="${esc(it.name)}"><span>${esc(initial)}</span>${avatar ? `<img src="${esc(avatar)}" alt="" loading="lazy">` : ""}</span>
                <span class="ft-rank-main"><span class="ft-rank-name">${esc(it.name)}</span></span>
                <span class="ft-rank-count">${it.count} 次</span>
            </div>`;
        }).join("")}</div>
    </div>` : "";

    const songsHtml = topSongs.length ? `<div class="ft-stat-section">
        <div class="ft-stat-heading"><i class="fas fa-music"></i>最常听歌曲</div>
        <div class="ft-rank-list">${topSongs.map((it, i) => {
            const cover = toCoverUrl(it.pic);
            return `
            <div class="ft-rank-row">
                <span class="ft-rank-no">${i + 1}</span>
                <span class="ft-rank-cover" data-stc="${i}"><i class="fas fa-music"></i>${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ""}</span>
                <span class="ft-rank-main"><span class="ft-rank-name">${esc(it.name)}</span><span class="ft-rank-sub">${esc(it.artist || "未知歌手")}</span></span>
                <span class="ft-rank-count">${it.count} 次</span>
            </div>`;
        }).join("")}</div>
    </div>` : "";

    const recentHtml = recent.length ? `<div class="ft-stat-section">
        <div class="ft-stat-heading"><i class="fas fa-clock-rotate-left"></i>最近播放</div>
        <div class="ft-rank-list">${recent.map((it, ri) => {
            const cover = toCoverUrl(it.pic || (stats.songs[it.key] && stats.songs[it.key].pic) || "");
            return `
            <div class="ft-rank-row">
                <span class="ft-rank-cover" data-rstc="${ri}"><i class="fas fa-music"></i>${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ""}</span>
                <span class="ft-rank-main"><span class="ft-rank-name">${esc(it.name)}</span><span class="ft-rank-sub">${esc(it.artist || "未知歌手")}</span></span>
                <span class="ft-rank-time">${esc(formatRecentTime(it.time))}</span>
            </div>`;
        }).join("")}</div>
    </div>` : "";

    const playFavBtn = favCount > 0 && typeof onPlayFavorites === "function"
        ? `<button type="button" class="ft-btn ft-btn--primary ft-empty-btn" id="ftStatsPlayFav"><i class="fas fa-play"></i> 播放我的收藏</button>`
        : "";
    const emptyHtml = `<div class="ft-empty">
            <i class="fas fa-headphones-simple"></i>
            <div>还没有听歌记录</div>
            <div class="ft-empty-sub">播放歌曲后会自动记录：哪位歌手、哪首歌各听了多少次<br>以及最近 7 天和最近播放</div>
            ${playFavBtn}
            <div class="ft-stat-placeholder">
                <span><i class="fas fa-microphone-lines"></i>最常听歌手：暂无记录</span>
                <span><i class="fas fa-music"></i>最常听歌曲：暂无记录</span>
            </div>
        </div>`;

    const posterBtn = hasData ? `<div class="ft-actions"><button type="button" class="ft-btn" id="ftStatsPoster"><i class="fas fa-image-portrait"></i> 生成听歌报告海报</button></div>` : "";
    const body = `${cardsHtml}${hasData ? weekHtml + artistsHtml + songsHtml + recentHtml + posterBtn : emptyHtml}`;
    const { mask, close } = createModal("ftStatsModal", "📊 听歌统计", body, null, "ft-modal--wide");
    // 图片加载失败时露出底层占位（歌曲用音符图标、歌手用首字）
    mask.querySelectorAll(".ft-rank-cover img, .ft-rank-avatar img").forEach((img) => {
        img.addEventListener("error", () => img.classList.add("is-broken"));
    });
    // 歌手照片异步补齐：缓存没有的经网易云歌手搜索（types=artist）回填
    topArtists.forEach((it) => {
        if (it.pic) return;
        resolveArtistPic(it.name).then((url) => {
            if (!url || !mask.isConnected) return;
            const sel = typeof CSS !== "undefined" && CSS.escape ? `.ft-rank-avatar[data-artist="${CSS.escape(it.name)}"]` : null;
            const els = sel ? mask.querySelectorAll(sel) : Array.from(mask.querySelectorAll(".ft-rank-avatar")).filter((el) => el.getAttribute("data-artist") === it.name);
            els.forEach((el) => {
                if (el.querySelector("img")) return;
                const img = document.createElement("img");
                img.alt = "";
                img.loading = "lazy";
                img.addEventListener("error", () => img.classList.add("is-broken"), { once: true });
                const base = toCoverUrl(url);
                img.src = base.includes("?param=") ? base : `${base}?param=120y120`;
                el.appendChild(img);
            });
        });
    });
    const playFavBtnEl = mask.querySelector("#ftStatsPlayFav");
    // 统计列表封面补齐：无图条目按歌名+歌手搜网易云，取首个带封面结果回填
    const fillStatCover = (el, song) => {
        if (!el || el.querySelector("img")) return;
        API.search(`${song.name} ${song.artist || ""}`.trim(), "netease", 5, 1).then((list) => {
            const hit = (Array.isArray(list) ? list : []).find((s) => s && s.pic && !/109951163188086920/.test(String(s.pic)));
            if (!hit || !mask.isConnected || el.querySelector("img")) return;
            const img = document.createElement("img");
            img.alt = "";
            img.loading = "lazy";
            img.addEventListener("error", () => img.classList.add("is-broken"), { once: true });
            img.src = toCoverUrl(hit.pic);
            el.appendChild(img);
        }).catch(() => {});
    };
    topSongs.forEach((it, i) => {
        if (it.pic) return;
        fillStatCover(mask.querySelector(`.ft-rank-cover[data-stc="${i}"]`), it);
    });
    recent.forEach((it, ri) => {
        if (it.pic || (stats.songs[it.key] && stats.songs[it.key].pic)) return;
        fillStatCover(mask.querySelector(`.ft-rank-cover[data-rstc="${ri}"]`), it);
    });
    if (playFavBtnEl) {
        playFavBtnEl.addEventListener("click", async () => {
            close();
            try { await onPlayFavorites(); } catch (_) { /* 外层负责提示 */ }
        });
    }
    const posterBtnEl = mask.querySelector("#ftStatsPoster");
    if (posterBtnEl) posterBtnEl.addEventListener("click", () => openWeeklyPoster({ stats, topArtists, topSongs, week }));
}

/* ─────────────────────────── 历史记录 ─────────────────────────── */

function historyDayLabel(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return "今天";
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "昨天";
    return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function historyClock(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* 历史条目还原成可播放歌曲对象：优先取播放列表/收藏里的完整信息 */
function historySongOf(state, item) {
    const pools = [state.playlistSongs, state.favoriteSongs];
    for (const list of pools) {
        const hit = (Array.isArray(list) ? list : []).find((s) => s && trackKeyOf(s) === item.key);
        if (hit) return hit;
    }
    const m = /^(netease|kuwo|joox|bilibili)_(.+)$/.exec(String(item.key || ""));
    const song = { name: item.name, artist: item.artist || "未知歌手", pic: item.pic || "" };
    if (m) {
        song.source = m[1];
        song.id = m[2];
        song.url_id = m[2];
        song.lyric_id = m[2];
    }
    return song;
}

/** 供发现页「最近常听」使用：返回最近播放的可播放歌曲对象（含封面） */
export function getRecentSongs(state, limit = 12) {
    try {
        flushStats();
        const stats = getStats();
        return (stats.recent || [])
            .filter((r) => r && r.name)
            .slice(0, Math.max(1, limit))
            .map((r) => historySongOf(state, r))
            .filter(Boolean);
    } catch (_) {
        return [];
    }
}

export function openListenHistory({ state, dom, onPlay }) {
    ensureStyle();
    flushStats();
    const stats = getStats();
    const recent = (stats.recent || []).filter((r) => r && r.name);

    const groups = [];
    const groupIndex = new Map();
    recent.forEach((item) => {
        const label = historyDayLabel(item.time);
        if (!groupIndex.has(label)) {
            groupIndex.set(label, groups.length);
            groups.push({ label, items: [] });
        }
        groups[groupIndex.get(label)].items.push(item);
    });

    const listHtml = groups.map((g) => `
        <div class="ft-stat-section">
            <div class="ft-stat-heading"><i class="fas fa-clock-rotate-left"></i>${esc(g.label)}</div>
            <div class="ft-rank-list">${g.items.map((item, i) => {
                const cover = toCoverUrl(item.pic);
                return `
                <div class="ft-rank-row is-clickable" data-hk="${esc(item.key)}" data-gi="${groups.indexOf(g)}" data-ii="${i}" title="播放《${esc(item.name)}》">
                    <span class="ft-rank-cover"><i class="fas fa-music"></i>${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ""}</span>
                    <span class="ft-rank-main"><span class="ft-rank-name">${esc(item.name)}</span><span class="ft-rank-sub">${esc(item.artist || "未知歌手")}</span></span>
                    <span class="ft-rank-time">${historyClock(item.time)}</span>
                </div>`;
            }).join("")}</div>
        </div>`).join("");

    const emptyHtml = `<div class="ft-empty"><i class="fas fa-clock-rotate-left"></i>还没有听歌记录<br>播放歌曲后会自动按时间记录在这里，点击即可回听</div>`;

    const body = recent.length
        ? `<div class="ft-status" style="margin:0 0 2px">共 ${recent.length} 条最近播放记录</div>${listHtml}
           <div class="ft-actions"><button type="button" class="ft-btn" id="ftHistoryClear"><i class="fas fa-broom"></i> 清空历史</button></div>`
        : emptyHtml;

    const { mask, close } = createModal("ftHistoryModal", "🕘 历史记录", body, null, "ft-modal--wide");
    mask.querySelectorAll(".ft-rank-cover img").forEach((img) => {
        img.addEventListener("error", () => img.classList.add("is-broken"));
    });
    mask.querySelectorAll(".ft-rank-row.is-clickable").forEach((row) => {
        row.addEventListener("click", () => {
            const gi = Number(row.dataset.gi);
            const ii = Number(row.dataset.ii);
            const item = groups[gi] && groups[gi].items[ii];
            if (!item) return;
            close();
            if (typeof onPlay === "function") {
                try { onPlay(historySongOf(state, item), item); } catch (_) { /* 外层负责提示 */ }
            }
        });
    });
    const clearBtn = mask.querySelector("#ftHistoryClear");
    if (clearBtn) {
        clearBtn.addEventListener("click", () => {
            stats.recent = [];
            saveStats();
            close();
            if (typeof dom !== "undefined" && dom) {
                const st = window.SolaraState || state;
                openListenHistory({ state: st, dom, onPlay });
            }
        });
    }
}

/* ─────────────────────────── 场景电台 ─────────────────────────── */

export const SCENES = [
    { id: "night", img: "assets/scenes/night.jpg", name: "深夜", desc: "治愈 · 晚安", keyword: "治愈 晚安" },
    { id: "commute", img: "assets/scenes/commute.jpg", name: "通勤", desc: "轻快 · 流行", keyword: "轻快 流行" },
    { id: "focus", img: "assets/scenes/focus.jpg", name: "专注", desc: "纯音乐 · 钢琴", keyword: "纯音乐 钢琴" },
    { id: "rain", img: "assets/scenes/rain.jpg", name: "雨天", desc: "情歌 · 窗边", keyword: "雨天 情歌" },
    { id: "sport", img: "assets/scenes/sport.jpg", name: "运动", desc: "节拍 · 鼓点", keyword: "运动 节奏" },
    { id: "retro", img: "assets/scenes/retro.jpg", name: "怀旧", desc: "经典老歌", keyword: "经典老歌" },
];

export function openSceneRadio({ state, dom, onSongs }) {
    ensureStyle();
    const cards = SCENES.map((s) => `
        <button type="button" class="ft-scene-card" data-scene="${s.id}">
            <img src="${s.img}" alt="${s.name}" loading="lazy">
            <span class="ft-scene-text">
                <span class="ft-scene-name">${s.name}</span>
                <span class="ft-scene-desc">${s.desc}</span>
            </span>
        </button>`).join("");
    const { mask, close } = createModal("ftSceneModal", "场景电台", `
        <div class="ft-scene-grid">${cards}</div>
        <div class="ft-status" id="ftSceneStatus">选择一个场景，自动匹配歌单</div>
    `);
    const statusEl = mask.querySelector("#ftSceneStatus");
    mask.querySelectorAll(".ft-scene-card").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const scene = SCENES.find((s) => s.id === btn.getAttribute("data-scene"));
            if (!scene) return;
            mask.querySelectorAll(".ft-scene-card").forEach((b) => (b.disabled = true));
            statusEl.textContent = `正在匹配「${scene.name}」歌单…`;
            try {
                const songs = await API.search(scene.keyword, "netease", 10, 1);
                const valid = (songs || []).filter((s) => s && s.name);
                if (!valid.length) throw new Error("没有搜到合适的歌曲");
                close();
                bumpAch("scene");
                if (typeof onSongs === "function") await onSongs(scene, valid);
            } catch (err) {
                statusEl.textContent = "生成失败：" + (err && err.message ? err.message : "请稍后再试");
                mask.querySelectorAll(".ft-scene-card").forEach((b) => (b.disabled = false));
            }
        });
    });
}

/* ─────────────────────────── 每日推荐 ─────────────────────────── */

const DAILY_REC_KEY = "rashfordDailyRec.v5";
const DAILY_TARGET = 12;
// 每日推荐兜底榜单；其中 Billboard/UK 为外语榜，合计最多进 3 首，防止中文榜限流时整行变英文
const DAILY_BOARD_IDS = ["3778678", "3779629", "19723756", "2884035", "13372522766", "14028249541", "60198", "180106"];
const DAILY_FOREIGN_IDS = new Set(["60198", "180106"]);

function todayKeyOf() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function normalizeRecSong(song) {
    if (!song || !song.name) return null;
    return {
        id: String(song.id ?? ""),
        name: song.name,
        artist: normalizeArtistText(Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知艺术家")),
        album: song.album || "",
        source: song.source || "netease",
        lyric_id: song.lyric_id || song.id,
        pic: typeof song.pic === "string" ? song.pic : "",
        pic_id: song.pic_id || "",
        url_id: song.url_id || song.id,
        duration: Number(song.duration) || 0,
    };
}

function readDailyCache() {
    try {
        const raw = JSON.parse(localStorage.getItem(DAILY_REC_KEY) || "null");
        if (raw && raw.date === todayKeyOf() && Array.isArray(raw.songs) && raw.songs.length) return raw.songs;
    } catch (_) { /* ignore */ }
    return null;
}

function writeDailyCache(songs) {
    try { localStorage.setItem(DAILY_REC_KEY, JSON.stringify({ date: todayKeyOf(), songs })); } catch (_) { /* ignore */ }
}

export async function buildDailyRecommendations(state) {
    const owned = new Set();
    [...(state.playlistSongs || []), ...(state.favoriteSongs || [])].forEach((s) => {
        const k = trackKeyOf(s);
        if (k) owned.add(k);
    });
    // 根据播放列表 + 收藏统计常听歌手（用户规则：每日推荐不再掺周杰伦，口味歌手直接排除）
    const counts = new Map();
    [...(state.playlistSongs || []), ...(state.favoriteSongs || [])].forEach((s) => {
        splitSongArtists(s).forEach((n) => counts.set(n, (counts.get(n) || 0) + 1));
    });
    const tasteArtists = Array.from(counts.entries()).filter(([name]) => !/周杰倫|周杰伦|jay\s*chou/i.test(name)).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
    const tasteSet = new Set(tasteArtists);

    // 节日（元旦/春节/情人节/圣诞/国庆…）：只掺少量节日主题歌点缀，主体仍按口味推荐
    const holiday = getHolidayInfo();
    const holidayP = holiday ? buildHolidaySongs(holiday, 4) : Promise.resolve([]);

    const [tasteResults, radarLists, festRaw] = await Promise.all([
        Promise.all(tasteArtists.slice(0, 2).map(async (name) => {
            try { const r = await API.search(name, "netease", 12, 1); return Array.isArray(r) ? r : []; } catch (_) { return []; }
        })),
        // 八张官方榜单并行兜量：单榜失败/限流时仍有足够候选（此前榜单太少，断两个就整行空掉）
        Promise.all(DAILY_BOARD_IDS.map((id) =>
            API.getRadarPlaylist(id, { limit: 30 }).catch(() => []))),
        holidayP.catch(() => []),
    ]);

    const seen = new Set(owned);
    const holidayPicked = (Array.isArray(festRaw) ? festRaw : []).map(normalizeRecSong).filter((s) => {
        if (!s) return false;
        const k = trackKeyOf(s);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
    const pickUnique = (list, limit, requireArt = false) => {
        const out = [];
        for (const raw of shuffleList(list || [])) {
            const s = normalizeRecSong(raw);
            if (!s) continue;
            if (isBlockedArtist(s)) continue;   // 冒名蹭榜账号直接剔除
            // 口味池/榜单池优先收"有封面来源"的歌，避免首页卡片长时间转圈
            if (requireArt && !s.pic && !s.pic_id) continue;
            const k = trackKeyOf(s);
            if (!k || seen.has(k)) continue;
            seen.add(k);
            out.push(s);
            if (out.length >= limit) break;
        }
        return out;
    };

    // 口味池剔除周杰伦（网易云上的"周杰倫"条目多为翻唱/AI/异体字冒牌上传；用户已要求每日推荐不推周杰伦）
    const JAY_RE = /周杰倫|周杰伦|jay\s*chou/i;
    const artistTextOf = (s) => Array.isArray(s && s.artist) ? s.artist.join(" ") : String((s && (s.artist || s.artists)) || "");
    const tastePool = tasteResults.flat().filter((s) => s && s.name && !JAY_RE.test(artistTextOf(s)) && splitSongArtists(s).some((n) => tasteSet.has(n)));
    const personalTarget = Math.max(4, DAILY_TARGET - holidayPicked.length);
    const picked = pickUnique(tastePool, Math.min(6, Math.max(2, personalTarget - 2)), true);

    // 榜单纯轮转混排；外语榜（Billboard/UK）限量 3 首
    const boards = (Array.isArray(radarLists) ? radarLists : [])
        .map((list, bi) => ({ list, foreign: DAILY_FOREIGN_IDS.has(DAILY_BOARD_IDS[bi]) }))
        .filter((b) => Array.isArray(b.list) && b.list.length);
    const mixed = [];
    let foreignUsed = 0;
    for (let i = 0; i < 30; i++) {
        for (const b of boards) {
            if (!b.list[i]) continue;
            if (b.foreign) {
                if (foreignUsed >= 3) continue;
                foreignUsed += 1;
            }
            mixed.push(b.list[i]);
        }
    }
    if (picked.length < personalTarget) picked.push(...pickUnique(mixed, personalTarget - picked.length, true));
    if (picked.length < personalTarget) picked.push(...pickUnique(mixed, personalTarget - picked.length));
    // 终极兜底：榜单接口偶发失败时，用网易云关键词池补齐华语歌
    if (picked.length < personalTarget) {
        const rescueLists = await Promise.all(["华语流行", "热门歌曲", "网络热歌"].map((kw) =>
            API.search(kw, "netease", 20, 1).catch(() => [])));
        const rescue = rescueLists.flat().filter((s) => s && s.name && !JAY_RE.test(artistTextOf(s)));
        picked.push(...pickUnique(rescue, personalTarget - picked.length));
    }
    return shuffleList([...holidayPicked, ...picked]).slice(0, DAILY_TARGET);
}

export function openDailyRec({ state, dom, onSongs }) {
    ensureStyle();
    const now = new Date();
    const holiday = getHolidayInfo(now);
    const weekLabels = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    let songs = readDailyCache();
    let loading = !songs;
    let errorMsg = "";

    const { mask, close } = createModal("ftDailyModal", holiday ? `${holiday.emoji} ${holiday.name} · 每日推荐` : "🎵 每日推荐", `<div id="ftDailyRoot"></div>`, null, "ft-modal--wide");
    const root = mask.querySelector("#ftDailyRoot");

    const formatDur = (ms) => {
        const sec = Math.round((Number(ms) || 0) / 1000);
        if (!sec) return "";
        return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    };
    const coverUrlOf = (song) => {
        const p = typeof song.pic === "string" ? song.pic : "";
        if (!p) return "";
        return p.startsWith("//") ? "https:" + p : p;
    };

    const render = () => {
        const hero = `
            <div class="ft-daily-hero">
                <div class="ft-daily-date"><span class="ft-daily-day">${now.getDate()}</span><span class="ft-daily-month">${now.getMonth() + 1}月 · ${weekLabels[now.getDay()]}</span></div>
                <div class="ft-daily-info">
                    <div class="ft-daily-title">${loading ? "正在为你准备今日推荐…" : (errorMsg ? "今日推荐暂时走丢了" : (holiday ? `${holiday.name}特别推荐 · ${songs.length} 首` : `今日推荐 · ${songs.length} 首`))}</div>
                    <div class="ft-daily-sub">${loading ? "正在根据你的收藏和常听歌手挑选歌曲" : (holiday ? `今天是${holiday.emoji}${holiday.name}，节日主题歌搭配你的常听口味` : "根据你的收藏与常听歌手生成，每天更新一次，点击任意歌曲即可播放")}</div>
                </div>
            </div>`;
        if (loading) {
            root.innerHTML = hero + `<div class="ft-daily-loading"><i class="fas fa-spinner"></i><span>正在挑选今天的好歌…</span></div>`;
            return;
        }
        if (errorMsg || !songs || !songs.length) {
            root.innerHTML = hero + `<div class="ft-empty"><i class="fas fa-cloud-rain"></i>${esc(errorMsg || "暂时没有找到合适的推荐")}<div class="ft-actions"><button type="button" class="ft-btn ft-btn--primary" id="ftDailyRetry"><i class="fas fa-rotate"></i> 重试</button></div></div>`;
            return;
        }
        const rows = songs.map((s, i) => {
            const cover = coverUrlOf(s);
            return `
            <button type="button" class="ft-daily-row" data-idx="${i}">
                <span class="ft-daily-no">${i + 1}</span>
                <span class="ft-daily-cover"><i class="fas fa-music"></i>${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ""}</span>
                <span class="ft-daily-meta">
                    <span class="ft-daily-name">${esc(s.name)}</span>
                    <span class="ft-daily-artist">${esc(s.artist || "未知歌手")}</span>
                </span>
                <span class="ft-daily-dur">${formatDur(s.duration)}</span>
            </button>`;
        }).join("");
        root.innerHTML = hero + `<div class="ft-daily-list">${rows}</div>
            <div class="ft-actions">
                <button type="button" class="ft-btn ft-btn--primary" id="ftDailyPlayAll"><i class="fas fa-play"></i> 播放全部</button>
            </div>`;
        root.querySelectorAll(".ft-daily-cover img").forEach((img) => {
            img.addEventListener("error", () => img.classList.add("is-broken"));
        });
    };

    const load = async () => {
        loading = true;
        errorMsg = "";
        render();
        try {
            const built = await buildDailyRecommendations(state);
            if (!built.length) throw new Error("没有找到合适的歌曲");
            songs = built;
            writeDailyCache(songs);
            loading = false;
            render();
        } catch (err) {
            loading = false;
            errorMsg = (err && err.message) ? err.message : "请稍后再试";
            render();
        }
    };

    const playFrom = async (startIdx) => {
        if (!songs || !songs.length) return;
        const list = songs.slice();
        const from = Math.max(0, Math.min(list.length - 1, Number(startIdx) || 0));
        close();
        bumpAch("daily");
        if (typeof onSongs === "function") {
            try { await onSongs(list, from); } catch (_) { /* 外层负责提示 */ }
        }
    };

    root.addEventListener("click", (e) => {
        const row = e.target.closest(".ft-daily-row");
        if (row) { playFrom(Number(row.getAttribute("data-idx")) || 0); return; }
        if (e.target.closest("#ftDailyPlayAll")) { playFrom(0); return; }
        if (e.target.closest("#ftDailyRetry")) { load(); }
    });

    render();
    if (loading) load();
}

/* ─────────────────────────── 频谱可视化 ─────────────────────────── */

const spectrum = {
    on: false,
    ctx: null,
    source: null,
    analyser: null,
    canvas: null,
    raf: null,
    data: null,
};

function stopSpectrum(button) {
    spectrum.on = false;
    if (spectrum.raf) { cancelAnimationFrame(spectrum.raf); spectrum.raf = null; }
    if (spectrum.canvas) { spectrum.canvas.remove(); spectrum.canvas = null; }
    if (button) button.classList.remove("active");
}

export function toggleSpectrum({ dom, button }) {
    ensureStyle();
    if (spectrum.on) { stopSpectrum(button); return; }
    const audio = dom && (dom.audioPlayer || document.getElementById("audioPlayer"));
    if (!audio) return;
    bumpAch("spectrum");
    // 与节拍呼吸共用分析器单例（同一 audio 元素只能绑定一次 MediaElementSource）
    const pack = ensureAnalyser(audio);
    if (!pack) return;
    spectrum.ctx = pack.ctx;
    spectrum.analyser = pack.analyser;
    spectrum.data = pack.data;
    const canvas = document.createElement("canvas");
    canvas.id = "rfSpectrumCanvas";
    canvas.className = "ft-spectrum-canvas";
    document.body.appendChild(canvas);
    spectrum.canvas = canvas;
    spectrum.data = new Uint8Array(spectrum.analyser.frequencyBinCount);
    spectrum.on = true;
    if (button) button.classList.add("active");

    const resize = () => {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(window.innerWidth * dpr);
        canvas.height = Math.floor(110 * dpr);
    };
    resize();

    const draw = () => {
        if (!spectrum.on || !spectrum.canvas) return;
        spectrum.raf = requestAnimationFrame(draw);
        if (spectrum.canvas.width !== Math.floor(window.innerWidth * Math.min(2, window.devicePixelRatio || 1))) resize();
        const c2d = spectrum.canvas.getContext("2d");
        const W = spectrum.canvas.width, H = spectrum.canvas.height;
        c2d.clearRect(0, 0, W, H);
        spectrum.analyser.getByteFrequencyData(spectrum.data);
        const accent = (getComputedStyle(document.body).getPropertyValue("--primary-color") || "#8b6bff").trim() || "#8b6bff";
        const bars = 56;
        const half = Math.floor(bars / 2);
        const gap = W / bars * 0.28;
        const bw = (W / bars) - gap;
        for (let i = 0; i < bars; i++) {
            const mirror = i < half ? i : (bars - 1 - i);
            const bin = Math.min(spectrum.data.length - 1, Math.floor(mirror * (spectrum.data.length / half) * 0.85));
            const val = Math.pow(spectrum.data[bin] / 255, 1.25);
            const bh = Math.max(H * 0.02, val * H * 0.92);
            const x = i * (W / bars) + gap / 2;
            const grad = c2d.createLinearGradient(0, H - bh, 0, H);
            grad.addColorStop(0, accent);
            grad.addColorStop(1, "rgba(139,107,255,0.05)");
            c2d.fillStyle = grad;
            c2d.globalAlpha = 0.85;
            roundRectPath(c2d, x, H - bh, bw, bh, Math.min(bw / 2, 6));
            c2d.fill();
        }
        c2d.globalAlpha = 1;
    };
    draw();
}

/* ─────────────────────────── 听歌盲盒 ─────────────────────────── */

export function openBlindBox({ state, dom, onPick, notify }) {
    ensureStyle();
    const pool = [];
    const seen = new Set();
    const addPool = (list, tag) => {
        (Array.isArray(list) ? list : []).forEach((s) => {
            if (!s || !s.name) return;
            const k = trackKeyOf(s);
            if (!k || seen.has(k)) return;
            seen.add(k);
            pool.push({ song: s, tag });
        });
    };
    addPool(state.favoriteSongs, "收藏");
    addPool(state.playlistSongs, "播放列表");
    if (!pool.length) {
        if (typeof notify === "function") notify("播放列表和收藏都是空的，先搜几首歌吧", "info", dom);
        return;
    }

    let rollTimer = null;
    const { mask } = createModal("ftBlindModal", "🎲 听歌盲盒", `
        <div class="ft-blind-stage">
            <div class="ft-blind-icon"><i class="fas fa-dice"></i></div>
            <div class="ft-blind-title" id="ftBlindTitle">点一下，随机遇见一首歌</div>
            <div class="ft-blind-sub" id="ftBlindSub">从 ${pool.length} 首歌里抽一首</div>
        </div>
        <div class="ft-actions">
            <button type="button" class="ft-btn ft-btn--primary" id="ftBlindRoll"><i class="fas fa-dice"></i> 摇一首</button>
        </div>
    `, () => {
        if (rollTimer) { clearInterval(rollTimer); rollTimer = null; }
    });
    const titleEl = mask.querySelector("#ftBlindTitle");
    const subEl = mask.querySelector("#ftBlindSub");
    const rollBtn = mask.querySelector("#ftBlindRoll");
    let rolling = false;

    const pickRandom = () => {
        let candidates = pool;
        if (pool.length > 1) {
            const curKey = trackKeyOf(state.currentSong);
            const filtered = pool.filter((p) => trackKeyOf(p.song) !== curKey);
            if (filtered.length) candidates = filtered;
        }
        return candidates[Math.floor(Math.random() * candidates.length)];
    };
    const artistOf = (song) => (Array.isArray(song.artist) ? song.artist.join(" / ") : (song.artist || "未知歌手"));

    rollBtn.addEventListener("click", async () => {
        if (rolling) return;
        rolling = true;
        rollBtn.disabled = true;
        titleEl.classList.add("is-rolling");
        const finalPick = pickRandom();
        rollTimer = setInterval(() => {
            const p = pool[Math.floor(Math.random() * pool.length)];
            titleEl.textContent = p.song.name || "？";
            subEl.textContent = `${artistOf(p.song)} · 来自${p.tag}`;
        }, 70);
        await new Promise((r) => setTimeout(r, 900));
        if (rollTimer) { clearInterval(rollTimer); rollTimer = null; }
        titleEl.classList.remove("is-rolling");
        titleEl.textContent = finalPick.song.name;
        subEl.textContent = `${artistOf(finalPick.song)} · 来自${finalPick.tag}`;
        rolling = false;
        rollBtn.disabled = false;
        rollBtn.innerHTML = '<i class="fas fa-dice"></i> 再摇一首';
        bumpAch("blind");
        if (typeof onPick === "function") {
            try { await onPick(finalPick.song, finalPick.tag); } catch (_) { /* 播放失败由外层提示 */ }
        }
    });
}

/* ─────────────────────────── 初始化 ─────────────────────────── */

/* ─────────────────────────── 猜歌挑战 ─────────────────────────── */
const GUESS_BEST_KEY = "rashfordGuess.v2.best";
const GUESS_BOARD_KEY = "rashfordGuess.v2.board";
const GUESS_ROUNDS = 10;
const GUESS_TIERS = {
    easy: { name: "入门", gain: 10, clip: 12, desc: "副歌片段 12 秒 · 可加时" },
    mid: { name: "进阶", gain: 20, clip: 8, desc: "前奏 8 秒 · 可加时" },
    hard: { name: "地狱", gain: 40, clip: 5, desc: "尾奏 5 秒 · 不可加时" }
};
let guessAudio = null;

function guessStopAudio() {
    if (guessAudio) {
        try { guessAudio.pause(); guessAudio.src = ""; } catch (_) { /* 忽略 */ }
        guessAudio = null;
    }
}

// 300ms 淡出代替硬切
function guessFadeStop() {
    const a = guessAudio;
    if (!a) return;
    guessAudio = null;
    let v = a.volume;
    const iv = setInterval(() => {
        v -= 0.09;
        if (v <= 0) { clearInterval(iv); try { a.pause(); a.src = ""; } catch (_) { /* 忽略 */ } }
        else a.volume = Math.max(0, v);
    }, 30);
}

function guessBestLoad() { try { return JSON.parse(localStorage.getItem(GUESS_BEST_KEY) || "{}") || {}; } catch (_) { return {}; } }
function guessBoardLoad() { try { return JSON.parse(localStorage.getItem(GUESS_BOARD_KEY) || "[]") || []; } catch (_) { return []; } }
function guessBoardPush(rec) {
    const board = guessBoardLoad();
    board.push(rec);
    board.sort((a, b) => b.score - a.score);
    safeSetLocalStorage(GUESS_BOARD_KEY, JSON.stringify(board.slice(0, 5)));
}

function guessPool(state) {
    const seen = new Set();
    const pool = [];
    [...(state.favoriteSongs || []), ...(state.playlistSongs || [])].forEach((s) => {
        if (!s || !s.name || !(s.id || s.url_id)) return;
        const k = String(s.id || s.url_id);
        if (seen.has(k)) return;
        seen.add(k);
        pool.push(s);
    });
    return pool;
}

const guessArtist = (s) => (Array.isArray(s.artist) ? s.artist.join(" / ") : (s.artist || ""));

export function openGuessGame({ state, dom, notify }) {
    ensureStyle();
    const pool = guessPool(state);
    if (pool.length < 8) {
        if (notify) notify("歌太少啦——先收藏或攒够 8 首歌再来玩", "warning");
        return;
    }
    // 开局暂停主播放器，退出恢复，避免与猜歌片段叠音
    const mainAudio = dom.audioPlayer || document.getElementById("audioPlayer");
    const resumeMain = Boolean(mainAudio && !mainAudio.paused);
    if (resumeMain && mainAudio) mainAudio.pause();

    guessStopAudio();
    const bests = guessBestLoad();
    let closed = false, tickTimer = 0, nextTimer = 0, fallbackTimer = 0;

    const boardHtml = () => {
        const board = guessBoardLoad();
        if (!board.length) return "";
        return `<div class="ft-guess-board-h">🏆 本地战绩 Top5</div><div class="ft-guess-board">` +
            board.map((r, i) => `<span class="ft-guess-board-item"><b>${i + 1}.</b> ${r.score} 分 · ${(GUESS_TIERS[r.tier] || {}).name || r.tier} · ${r.date}</span>`).join("") + `</div>`;
    };

    const { mask } = createModal("ftGuessModal", "🎯 猜歌挑战", `
        <div id="tgBody"></div>`, () => {
            closed = true;
            clearInterval(tickTimer); clearTimeout(nextTimer); clearTimeout(fallbackTimer);
            guessStopAudio();
            if (resumeMain && mainAudio) mainAudio.play().catch(() => {});
        }, "ft-modal--wide");

    const body = mask.querySelector("#tgBody");

    function showIntro() {
        body.innerHTML = `
            <div class="ft-guess-intro">共 ${GUESS_ROUNDS} 题 · 连对 3 题 ×1.5、5 题 ×2 加分</div>
            <div class="ft-guess-tiers">
                ${Object.entries(GUESS_TIERS).map(([k, t]) => `
                    <button type="button" class="ft-guess-tier" data-tier="${k}">
                        <span class="ft-guess-tier-name">${t.name}</span>
                        <span class="ft-guess-tier-desc">${t.desc}</span>
                        <span class="ft-guess-tier-best">最高 ${bests[k] || 0} 分</span>
                    </button>`).join("")}
            </div>
            ${boardHtml()}`;
        body.querySelectorAll(".ft-guess-tier").forEach((btn) => btn.addEventListener("click", () => startGame(btn.dataset.tier)));
    }

    function startGame(tierKey) {
        const tier = GUESS_TIERS[tierKey];
        let score = 0, round = 0, streak = 0, maxStreak = 0, correct = 0;
        let answered = true, current = null, extraUsed = false, failStreak = 0, gen = 0;
        const used = new Set();

        body.innerHTML = `
            <div class="ft-guess-top">
                <span class="tg-chip tg-chip--score" id="tgScore"><i class="fas fa-star"></i> 0 分</span>
                <span class="tg-chip tg-chip--streak" id="tgStreak"><i class="fas fa-fire"></i> 连对 0</span>
                <span class="tg-chip tg-chip--mult" id="tgMult"></span>
                <span class="tg-chip tg-chip--best">${tier.name} · 最高 ${bests[tierKey] || 0}</span>
            </div>
            <div class="tg-dots" id="tgDots"></div>
            <div class="ft-guess-stage" id="tgStage">
                <span class="tg-ring-wrap">
                    <svg class="tg-ring" viewBox="0 0 44 44"><circle class="tg-ring-bg" cx="22" cy="22" r="19"/><circle class="tg-ring-fg" id="tgRing" cx="22" cy="22" r="19"/></svg>
                    <b class="tg-ring-num" id="tgRingNum"></b>
                </span>
                <span id="tgStageText">准备中…</span>
            </div>
            <div class="ft-guess-options" id="tgOptions"></div>
            <div class="ft-guess-actions">
                <button type="button" class="ft-btn" id="tgMore" ${tierKey === "hard" ? "disabled" : ""}><i class="fas fa-forward"></i> 再听 5 秒</button>
                <button type="button" class="ft-btn" id="tgNext"><i class="fas fa-rotate"></i> 跳过这题</button>
            </div>`;

        const stage = mask.querySelector("#tgStage");
        const stageText = mask.querySelector("#tgStageText");
        const ring = mask.querySelector("#tgRing");
        const optionsEl = mask.querySelector("#tgOptions");
        const scoreEl = mask.querySelector("#tgScore");
        const streakEl = mask.querySelector("#tgStreak");
        const multEl = mask.querySelector("#tgMult");
        const moreBtn = mask.querySelector("#tgMore");
        const dotsEl = mask.querySelector("#tgDots");
        const ringNum = mask.querySelector("#tgRingNum");
        const RING_C = 2 * Math.PI * 19;
        ring.style.strokeDasharray = String(RING_C);
        const results = [];
        const renderDots = () => {
            dotsEl.innerHTML = Array.from({ length: GUESS_ROUNDS }, (_, i) => {
                const r = results[i];
                const cls = r === true ? " is-ok" : r === false ? " is-bad" : (i === round - 1 ? " is-cur" : "");
                return `<i class="tg-dot${cls}"></i>`;
            }).join("");
        };

        const multOf = () => (streak >= 5 ? 2 : streak >= 3 ? 1.5 : 1);
        let prePromise = null, preSong = null;
        const songKey = (s) => String(s.id || s.url_id);

        function pickStartAt(dur) {
            if (tierKey === "easy") return dur > 40 ? 15 + Math.random() * Math.max(5, Math.min(dur - 55, 90)) : 2;
            if (tierKey === "hard") return dur > 20 ? Math.max(dur - tier.clip - 4, dur * 0.65) : 2;
            return 2;
        }

        // 预热带宽：答当前题时就把下一首取链+缓冲好，切题零等待
        function startPreload() {
            let candidates = pool.filter((s) => !used.has(songKey(s)) && s !== preSong);
            if (!candidates.length) candidates = pool.filter((s) => s !== preSong);
            const song = candidates[Math.floor(Math.random() * candidates.length)];
            if (!song) return;
            preSong = song;
            prePromise = (async () => {
                const data = await Promise.race([
                    API.fetchJson(API.getSongUrl(song, "128")),
                    new Promise((_, rej) => setTimeout(() => rej(new Error("fetch timeout")), 8000))
                ]);
                if (!data || !data.url) return null;
                const a = new Audio();
                a.preload = "auto";
                a.volume = 0.85;
                a.src = data.url;
                const startAt = pickStartAt(Number(song.duration) || 0);
                a.addEventListener("loadedmetadata", () => {
                    try { a.currentTime = Math.min(startAt, Math.max(0, (a.duration || startAt + tier.clip + 2) - tier.clip - 1)); } catch (_) {}
                });
                return { song, audio: a };
            })().catch(() => null);
        }

        function startCountdown(ms) {
            clearInterval(tickTimer);
            const deadline = Date.now() + ms;
            let warned = false;
            ring.style.strokeDashoffset = "0";
            ringNum.textContent = String(Math.ceil(ms / 1000));
            stage.classList.remove("tg-warn");
            tickTimer = setInterval(() => {
                if (closed || answered) { clearInterval(tickTimer); return; }
                const remain = deadline - Date.now();
                ring.style.strokeDashoffset = String(RING_C * (1 - Math.max(0, remain / ms)));
                ringNum.textContent = String(Math.max(0, Math.ceil(remain / 1000)));
                if (remain <= 3000 && !warned) { warned = true; stage.classList.add("tg-warn"); }
                if (remain <= 0) { clearInterval(tickTimer); finishRound(false, true); }
            }, 100);
        }

        function finishRound(ok, timeout) {
            answered = true;
            clearInterval(tickTimer); clearTimeout(fallbackTimer);
            stage.classList.remove("tg-warn");
            ringNum.textContent = "";
            guessFadeStop();
            optionsEl.querySelectorAll(".ft-guess-opt").forEach((b) => {
                b.disabled = true;
                if (b.dataset.name === current.name) b.classList.add("is-right");
                else if (!ok && b.classList.contains("is-picked")) b.classList.add("is-bad");
            });
            if (ok) {
                const mult = multOf();
                const gain = Math.round(tier.gain * mult * (extraUsed ? 0.5 : 1));
                score += gain; streak += 1; maxStreak = Math.max(maxStreak, streak); correct += 1;
                multEl.textContent = mult > 1 ? `连击 ×${mult}` : "";
                multEl.classList.toggle("show", mult > 1);
                stageText.innerHTML = `✅ 答对 +${gain}${extraUsed ? "（加时减半）" : ""}！<b>${esc(current.name)}</b> — ${esc(guessArtist(current))}`;
            } else {
                streak = 0;
                multEl.textContent = "";
                multEl.classList.remove("show");
                stageText.innerHTML = `${timeout ? "⏰ 时间到" : "⏭ 跳过"}，答案是 <b>${esc(current.name)}</b> — ${esc(guessArtist(current))}`;
            }
            results.push(ok);
            renderDots();
            scoreEl.innerHTML = `<i class="fas fa-star"></i> ${score} 分`;
            streakEl.innerHTML = `<i class="fas fa-fire"></i> 连对 ${streak}`;
            extraUsed = false;
            nextTimer = setTimeout(() => {
                if (closed) return;
                if (round >= GUESS_ROUNDS) endGame(); else nextRound();
            }, 1200);
        }

        async function nextRound() {
            round += 1;
            answered = false;
            const myGen = ++gen;   // 轮次代号：旧请求回来后一律作废
            moreBtn.disabled = tierKey === "hard";
            moreBtn.innerHTML = '<i class="fas fa-forward"></i> 再听 5 秒';
            optionsEl.innerHTML = "";
            stageText.textContent = `第 ${round}/${GUESS_ROUNDS} 题 · 准备中…`;
            renderDots();

            // 优先消费预热结果；未就绪则同步取歌兜底
            let item = null;
            if (prePromise) {
                item = await prePromise;
                prePromise = null;
                if (item && item.song !== preSong) item = null;
                preSong = null;
            }
            if (item) {
                failStreak = 0;
                current = item.song;
                used.add(songKey(current));
                guessStopAudio();
                guessAudio = item.audio;
            } else {
                let candidates = pool.filter((s) => !used.has(songKey(s)));
                if (!candidates.length) { used.clear(); candidates = pool; }
                current = candidates[Math.floor(Math.random() * candidates.length)];
                used.add(songKey(current));
                let data = null;
                try {
                    data = await Promise.race([
                        API.fetchJson(API.getSongUrl(current, "128")),
                        new Promise((_, rej) => setTimeout(() => rej(new Error("fetch timeout")), 8000))
                    ]);
                } catch (_) {}
                if (!data || !data.url) {
                    failStreak += 1;
                    if (failStreak >= 3) {
                        stageText.innerHTML = "⚠️ 连续 3 首取歌失败（音源波动），先结算本局成绩";
                        nextTimer = setTimeout(() => { if (!closed) endGame(); }, 1400);
                        return;
                    }
                    stageText.textContent = `取歌失败，换一首重试…(${failStreak}/3)`;
                    round -= 1;
                    nextTimer = setTimeout(() => { if (!closed) nextRound(); }, 400);
                    return;
                }
                failStreak = 0;
                guessStopAudio();
                guessAudio = new Audio(data.url);
                guessAudio.preload = "auto";
                guessAudio.volume = 0.85;
                const startAt = pickStartAt(Number(current.duration) || 0);
                guessAudio.addEventListener("loadedmetadata", () => {
                    try { guessAudio.currentTime = Math.min(startAt, Math.max(0, (guessAudio.duration || startAt + tier.clip + 2) - tier.clip - 1)); } catch (_) {}
                });
            }
            if (answered || closed || myGen !== gen) return;   // 取歌期间被跳过/关闭/已被新轮取代

            const a = guessAudio;
            const clipSec = tier.clip;
            let timed = false;
            const beginTimer = () => { if (timed || answered || closed) return; timed = true; startCountdown(clipSec * 1000); };
            const playNow = () => { a.play().then(beginTimer).catch(beginTimer); };
            a.addEventListener("error", () => { if (!answered && !closed && myGen === gen && a === guessAudio) { round -= 1; nextRound(); } });
            if (a.readyState >= 3) playNow();
            else a.addEventListener("canplay", playNow, { once: true });

            const decoys = pool.filter((s) => s.name !== current.name)
                .sort(() => Math.random() - 0.5).slice(0, 3).map((s) => s.name);
            const opts = [...decoys, current.name].sort(() => Math.random() - 0.5);
            const LETTERS = ["A", "B", "C", "D"];
            optionsEl.innerHTML = opts.map((o, i) => `<button type="button" class="ft-guess-opt" data-name="${esc(o)}" style="animation-delay:${i * 60}ms"><span class="tg-opt-letter">${LETTERS[i]}</span>${esc(o)}</button>`).join("");
            optionsEl.querySelectorAll(".ft-guess-opt").forEach((btn) => {
                btn.addEventListener("click", () => {
                    if (answered) return;
                    btn.classList.add("is-picked");
                    finishRound(btn.dataset.name === current.name, false);
                });
            });
            stageText.textContent = `第 ${round}/${GUESS_ROUNDS} 题 · ${tier.name} · 听 ${clipSec} 秒猜歌名！`;
            fallbackTimer = setTimeout(() => { if (myGen === gen) beginTimer(); }, 6000);
            startPreload();   // 立刻预热下一首
        }

        moreBtn.addEventListener("click", () => {
            if (answered || moreBtn.disabled) return;
            extraUsed = true;
            moreBtn.disabled = true;
            moreBtn.innerHTML = '<i class="fas fa-forward"></i> 已加时（得分减半）';
            startCountdown(5000);
        });
        mask.querySelector("#tgNext").addEventListener("click", () => {
            if (answered) return;
            // 取歌在途/片段还没出来：静默换题，不剧透没播过的歌名
            if (!optionsEl.children.length) {
                answered = true;
                clearTimeout(fallbackTimer);
                round -= 1;
                nextRound();
                return;
            }
            finishRound(false, false);
        });
        startPreload();
        nextRound();

        function endGame() {
            clearInterval(tickTimer); clearTimeout(nextTimer); clearTimeout(fallbackTimer);
            guessFadeStop();
            const isBest = score > (bests[tierKey] || 0);
            if (isBest) {
                bests[tierKey] = score;
                safeSetLocalStorage(GUESS_BEST_KEY, JSON.stringify(bests));
            }
            if (score > 0) guessBoardPush({ score, tier: tierKey, streak: maxStreak, date: dateKeyOf(new Date()).slice(5) });
            body.innerHTML = `
                <div class="ft-guess-final">
                    <div class="ft-guess-final-score">${score}</div>
                    <div class="ft-guess-final-sub">${tier.name} · 答对 ${correct}/${GUESS_ROUNDS} · 最大连对 ${maxStreak}</div>
                    ${isBest && score > 0 ? '<div class="ft-guess-newbest">🎉 该难度新纪录！</div>' : ""}
                </div>
                ${boardHtml()}
                <div class="ft-actions">
                    <button type="button" class="ft-btn" id="tgAgain"><i class="fas fa-rotate"></i> 再来一局</button>
                    <button type="button" class="ft-btn" id="tgMode"><i class="fas fa-shuffle"></i> 换难度</button>
                    <button type="button" class="ft-btn ft-btn--primary" id="tgPoster"><i class="fas fa-image-portrait"></i> 海报</button>
                </div>`;
            body.querySelector("#tgAgain").addEventListener("click", () => startGame(tierKey));
            body.querySelector("#tgMode").addEventListener("click", showIntro);
            body.querySelector("#tgPoster").addEventListener("click", () => openGuessPoster({ tier, score, correct, maxStreak, isBest }));
        }
    }

    showIntro();
}

function openGuessPoster({ tier, score, correct, maxStreak, isBest }) {
    ensureStyle();
    ensureStyle2();
    const { mask } = createModal("ftGuessPosterModal", "🖼 猜歌战绩海报", `
        <div class="ft-poster-wrap">
            <canvas id="tgPosterCanvas" width="800" height="1200"></canvas>
            <div class="ft-actions"><button type="button" class="ft-btn ft-btn--primary" id="tgPosterSave" disabled><i class="fas fa-download"></i> 保存海报</button></div>
        </div>`);
    const canvas = mask.querySelector("#tgPosterCanvas");
    const saveBtn = mask.querySelector("#tgPosterSave");
    drawGuessPoster(canvas, { tier, score, correct, maxStreak, isBest }).then(() => { saveBtn.disabled = false; });
    saveBtn.addEventListener("click", () => {
        try {
            const a = document.createElement("a");
            a.download = `Rashford猜歌_${score}分_${dateKeyOf(new Date())}.png`;
            a.href = canvas.toDataURL("image/png");
            a.click();
        } catch (_) { /* 忽略 */ }
    });
}

async function drawGuessPoster(canvas, { tier, score, correct, maxStreak, isBest }) {
    const ctx = canvas.getContext("2d");
    const W = 400, H = 600;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const accent = accentColor();
    const FONT = '"PingFang SC","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif';
    const tierColor = tier === GUESS_TIERS.easy ? "#31c27c" : tier === GUESS_TIERS.mid ? "#e8a33d" : "#e0564f";

    // 背景：深空渐变 + 双色氛围光
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#161d31");
    bg.addColorStop(.55, "#0d1220");
    bg.addColorStop(1, "#090c15");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const glowA = ctx.createRadialGradient(W - 50, 40, 10, W - 50, 40, 280);
    glowA.addColorStop(0, hexA(accent, .4));
    glowA.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glowA;
    ctx.fillRect(0, 0, W, H);
    const glowB = ctx.createRadialGradient(30, H - 40, 10, 30, H - 40, 240);
    glowB.addColorStop(0, hexA(tierColor, .22));
    glowB.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glowB;
    ctx.fillRect(0, 0, W, H);

    // 头部：品牌 + 日期胶囊
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.font = `600 11px ${FONT}`;
    ctx.fillText("R A S H F O R D", 32, 46);
    const dateStr = dateKeyOf(new Date());
    ctx.font = `500 10px ${FONT}`;
    const dw = ctx.measureText(dateStr).width + 22;
    ctx.fillStyle = "rgba(255,255,255,.08)";
    roundRectPath(ctx, W - 32 - dw, 30, dw, 22, 11);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.fillText(dateStr, W - 32 - dw + 11, 45);

    // 标题 + 难度徽章
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 24px ${FONT}`;
    ctx.fillText("🎯 猜歌挑战", 32, 96);
    ctx.font = `700 11px ${FONT}`;
    const tierTxt = `${tier.name}难度`;
    const tw = ctx.measureText(tierTxt).width + 20;
    ctx.strokeStyle = hexA(tierColor, .8);
    ctx.lineWidth = 1.5;
    roundRectPath(ctx, 32, 110, tw, 24, 12);
    ctx.stroke();
    ctx.fillStyle = tierColor;
    ctx.fillText(tierTxt, 42, 126);

    // 大分数（渐变字）
    const sg = ctx.createLinearGradient(32, 0, 260, 0);
    sg.addColorStop(0, accent);
    sg.addColorStop(1, "#ffd76a");
    ctx.fillStyle = sg;
    ctx.font = `900 78px ${FONT}`;
    ctx.fillText(String(score), 32, 218);
    ctx.font = `700 22px ${FONT}`;
    ctx.fillText("分", 46 + String(score).length * 44, 218);

    // 正确率圆环
    const cx = W - 84, cy = 196, r = 38;
    ctx.lineCap = "round";
    ctx.lineWidth = 9;
    ctx.strokeStyle = "rgba(255,255,255,.09)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    const pct = GUESS_ROUNDS ? correct / GUESS_ROUNDS : 0;
    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 17px ${FONT}`;
    const pctTxt = Math.round(pct * 100) + "%";
    ctx.fillText(pctTxt, cx - ctx.measureText(pctTxt).width / 2, cy + 2);
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.font = `400 10px ${FONT}`;
    ctx.fillText("正确率", cx - 15, cy + 22);

    // 新纪录缎带
    if (isBest && score > 0) {
        ctx.font = `700 12px ${FONT}`;
        const rb = "🎉 该难度新纪录";
        const rw = ctx.measureText(rb).width + 26;
        const rg = ctx.createLinearGradient(32, 0, 32 + rw, 0);
        rg.addColorStop(0, "rgba(232,163,61,.92)");
        rg.addColorStop(1, "rgba(217,96,59,.92)");
        ctx.fillStyle = rg;
        roundRectPath(ctx, 32, 240, rw, 28, 14);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(rb, 45, 259);
    }

    // 三张数据卡
    const cells = [["⭐", "得分", `${score} 分`], ["🔥", "最大连对", `${maxStreak} 连`], ["🎯", "答对", `${correct}/${GUESS_ROUNDS}`]];
    cells.forEach(([icon, label, val], i) => {
        const x = 32 + i * 118;
        ctx.fillStyle = "rgba(255,255,255,.06)";
        roundRectPath(ctx, x, 300, 106, 92, 16);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,.07)";
        ctx.lineWidth = 1;
        roundRectPath(ctx, x, 300, 106, 92, 16);
        ctx.stroke();
        ctx.font = `400 18px ${FONT}`;
        ctx.fillText(icon, x + 14, 332);
        ctx.fillStyle = "#ffffff";
        ctx.font = `800 19px ${FONT}`;
        ctx.fillText(val, x + 14, 364);
        ctx.fillStyle = "rgba(255,255,255,.5)";
        ctx.font = `400 11px ${FONT}`;
        ctx.fillText(label, x + 14, 384);
    });

    // 均衡器装饰（柱形由分数派生，同分同图）
    const bars = 32, bw = (W - 64) / bars;
    for (let i = 0; i < bars; i++) {
        const seed = Math.abs(Math.sin(i * 12.9898 + score * 0.7 + correct)) * 43758.5453;
        const h = 10 + (seed - Math.floor(seed)) * 66;
        const g = ctx.createLinearGradient(0, 480 - h, 0, 480);
        g.addColorStop(0, hexA(accent, .85));
        g.addColorStop(1, hexA(accent, .05));
        ctx.fillStyle = g;
        roundRectPath(ctx, 32 + i * bw + 1.5, 480 - h, bw - 3, h, 2.5);
        ctx.fill();
    }

    // 页脚
    ctx.strokeStyle = "rgba(255,255,255,.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(32, 520);
    ctx.lineTo(W - 32, 520);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.45)";
    ctx.font = `500 11px ${FONT}`;
    ctx.fillText("Rashford · 个人音乐空间", 32, 548);
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.font = `400 10px ${FONT}`;
    ctx.fillText("仅供学习交流 · 请支持正版音乐", 32, 568);
    ctx.fillStyle = hexA(accent, .8);
    ctx.font = `500 22px ${FONT}`;
    ctx.fillText("♪", W - 52, 556);
}

/* ─────────────────────────── 听歌成就中心 ─────────────────────────── */
const ACH_KEY = "rashfordAchievements.v1";          // 沿用旧版解锁记录，历史数据不丢
const ACH_COUNTER_KEY = "rashfordAchCounters.v1";   // 玩法行为计数（盲盒 / 电台 / 频谱等）

const ACH_RARITY = {
    common:    { name: "普通", color: "#9aa4b2", xp: 10 },
    rare:      { name: "稀有", color: "#3da9fc", xp: 25 },
    epic:      { name: "史诗", color: "#a06bff", xp: 60 },
    legendary: { name: "传说", color: "#ffb020", xp: 120 },
};

const ACH_CATS = [
    { id: "all", name: "全部", icon: "✨" },
    { id: "plays", name: "播放足迹", icon: "🎧" },
    { id: "time", name: "光阴故事", icon: "⏳" },
    { id: "library", name: "曲库藏书", icon: "📚" },
    { id: "habit", name: "听觉习惯", icon: "🌗" },
    { id: "fun", name: "玩法彩蛋", icon: "🎁" },
];

const ACH_LEVELS = [
    { xp: 0, title: "听觉新兵" }, { xp: 40, title: "单曲学徒" }, { xp: 100, title: "旋律旅人" },
    { xp: 180, title: "歌单游民" }, { xp: 280, title: "耳朵藏家" }, { xp: 400, title: "白金听众" },
    { xp: 540, title: "黑胶大师" }, { xp: 700, title: "声浪指挥家" }, { xp: 840, title: "传说之耳" },
    { xp: 900, title: "首席聆听官" },
];

function achCounters() {
    let c = {};
    try { c = JSON.parse(localStorage.getItem(ACH_COUNTER_KEY) || "{}") || {}; } catch (_) { c = {}; }
    return {
        blind: Math.max(0, Number(c.blind) || 0),
        daily: Math.max(0, Number(c.daily) || 0),
        scene: Math.max(0, Number(c.scene) || 0),
        heart: Math.max(0, Number(c.heart) || 0),
        spectrum: Math.max(0, Number(c.spectrum) || 0),
    };
}

function bumpAch(kind) {
    let c = {};
    try { c = JSON.parse(localStorage.getItem(ACH_COUNTER_KEY) || "{}") || {}; } catch (_) { c = {}; }
    c[kind] = Math.max(0, Number(c[kind]) || 0) + 1;
    try { localStorage.setItem(ACH_COUNTER_KEY, JSON.stringify(c)); } catch (_) { /* 忽略 */ }
}

function achLevel(xp) {
    let idx = 0;
    for (let i = 0; i < ACH_LEVELS.length; i++) if (xp >= ACH_LEVELS[i].xp) idx = i;
    const cur = ACH_LEVELS[idx];
    const next = ACH_LEVELS[idx + 1] || null;
    const pct = next ? Math.max(0, Math.min(1, (xp - cur.xp) / (next.xp - cur.xp))) : 1;
    return { lv: idx + 1, title: cur.title, next, needXp: next ? next.xp - xp : 0, pct, max: ACH_LEVELS.length };
}

function achDataOf(state) {
    const stats = getStats();
    const days = Object.keys(stats.days || {}).sort();
    let streakDays = 0;
    if (days.length) {
        const today = new Date();
        const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const set = new Set(days);
        let cursor = new Date(today);
        if (!set.has(key(cursor))) cursor = new Date(today.getTime() - 86400000);
        while (set.has(key(cursor))) { streakDays += 1; cursor = new Date(cursor.getTime() - 86400000); }
    }
    let maxSong = 0, maxArtist = 0, night = false, early = false, owl = false, maxDaySec = 0;
    Object.values(stats.songs || {}).forEach((s) => { maxSong = Math.max(maxSong, Number(s.count) || 0); });
    Object.values(stats.artists || {}).forEach((a) => { maxArtist = Math.max(maxArtist, Number((a && a.count) || a) || 0); });
    Object.values(stats.days || {}).forEach((v) => { maxDaySec = Math.max(maxDaySec, Number(v) || 0); });
    (stats.recent || []).forEach((r) => {
        const h = new Date(Number(r.time) || 0).getHours();
        if (h >= 0 && h < 5) night = true;
        if (h >= 3 && h < 5) owl = true;
        if (h >= 5 && h < 7) early = true;
    });
    const bests = guessBestLoad();
    let guessBestMax = 0;
    Object.values(bests).forEach((v) => { guessBestMax = Math.max(guessBestMax, Number(v) || 0); });
    return {
        totalPlays: Number(stats.totalPlays) || 0,
        hours: (Number(stats.totalSec) || 0) / 3600,
        daysCount: days.length,
        streakDays,
        favCount: (state.favoriteSongs || []).length,
        plCount: (state.playlistSongs || []).length,
        maxSong, maxArtist, night, early, owl,
        artists: Object.keys(stats.artists || {}).length,
        maxDayHours: maxDaySec / 3600,
        guessBestMax,
        cnt: achCounters(),
    };
}

const ACHIEVEMENTS = [
    /* 播放足迹 */
    { id: "first", cat: "plays", rar: "common", icon: "🎵", name: "初来乍到", desc: "完成第一次播放", need: 1, val: (d) => d.totalPlays },
    { id: "p100", cat: "plays", rar: "common", icon: "🎧", name: "小有所闻", desc: "累计播放 100 次", need: 100, val: (d) => d.totalPlays },
    { id: "p500", cat: "plays", rar: "rare", icon: "💿", name: "百炼听家", desc: "累计播放 500 次", need: 500, val: (d) => d.totalPlays },
    { id: "p2000", cat: "plays", rar: "epic", icon: "🚀", name: "万里挑一", desc: "累计播放 2000 次", need: 2000, val: (d) => d.totalPlays },
    { id: "one20", cat: "plays", rar: "rare", icon: "🔁", name: "单曲循环狂", desc: "同一首歌听满 20 次", need: 20, val: (d) => d.maxSong },
    /* 光阴故事 */
    { id: "h10", cat: "time", rar: "common", icon: "⏱", name: "耳朵富翁", desc: "累计收听 10 小时", need: 10, val: (d) => Math.floor(d.hours) },
    { id: "h50", cat: "time", rar: "rare", icon: "🕰", name: "时间收藏家", desc: "累计收听 50 小时", need: 50, val: (d) => Math.floor(d.hours) },
    { id: "h200", cat: "time", rar: "epic", icon: "⌛", name: "光阴掮客", desc: "累计收听 200 小时", need: 200, val: (d) => Math.floor(d.hours) },
    { id: "d7", cat: "time", rar: "rare", icon: "🔥", name: "七日之约", desc: "连续 7 天有收听", need: 7, val: (d) => d.streakDays },
    { id: "d30", cat: "time", rar: "epic", icon: "📅", name: "月度陪伴", desc: "连续 30 天有收听", need: 30, val: (d) => d.streakDays },
    { id: "d100", cat: "time", rar: "legendary", icon: "💯", name: "百日听缘", desc: "连续 100 天有收听", need: 100, val: (d) => d.streakDays },
    { id: "day2h", cat: "time", rar: "rare", icon: "🏃", name: "马拉松夜听人", desc: "单日收听满 2 小时", need: 2, val: (d) => Math.floor(d.maxDayHours) },
    /* 曲库藏书 */
    { id: "fav50", cat: "library", rar: "common", icon: "❤️", name: "收藏达人", desc: "收藏 50 首歌", need: 50, val: (d) => d.favCount },
    { id: "fav150", cat: "library", rar: "rare", icon: "💚", name: "曲库囤货王", desc: "收藏 150 首歌", need: 150, val: (d) => d.favCount },
    { id: "fav400", cat: "library", rar: "epic", icon: "🏛️", name: "私人电台台长", desc: "收藏 400 首歌", need: 400, val: (d) => d.favCount },
    { id: "pl100", cat: "library", rar: "rare", icon: "🧱", name: "歌单建筑师", desc: "播放列表存满 100 首", need: 100, val: (d) => d.plCount },
    { id: "artist30", cat: "library", rar: "rare", icon: "🌐", name: "百家争鸣", desc: "听过 30 位不同歌手", need: 30, val: (d) => d.artists },
    { id: "fan30", cat: "library", rar: "epic", icon: "🌟", name: "歌手铁粉", desc: "同一歌手累计听 30 次", need: 30, val: (d) => d.maxArtist },
    /* 听觉习惯 */
    { id: "night", cat: "habit", rar: "common", icon: "🌌", name: "深夜陪伴", desc: "凌晨 0-5 点听过歌", need: 1, val: (d) => (d.night ? 1 : 0) },
    { id: "early", cat: "habit", rar: "common", icon: "🌤", name: "早起鸟", desc: "清晨 5-7 点听过歌", need: 1, val: (d) => (d.early ? 1 : 0) },
    { id: "owl", cat: "habit", rar: "epic", icon: "🦉", name: "凌晨三点的灵魂", desc: "在凌晨 3-5 点也听过歌", need: 1, val: (d) => (d.owl ? 1 : 0), hidden: true, tip: "夜越深，歌越真" },
    /* 玩法彩蛋（解锁前以 ??? 呈现） */
    { id: "guess1", cat: "fun", rar: "common", icon: "🎯", name: "听觉测试员", desc: "猜歌挑战拿到过分数", need: 1, val: (d) => (d.guessBestMax > 0 ? 1 : 0), hidden: true, tip: "去猜歌挑战拿一次分" },
    { id: "guess80", cat: "fun", rar: "epic", icon: "🥇", name: "黄金耳", desc: "猜歌挑战单场 ≥ 80 分", need: 80, val: (d) => d.guessBestMax, hidden: true, tip: "猜歌单场拿到 80 分" },
    { id: "blind5", cat: "fun", rar: "rare", icon: "🎁", name: "盲盒常客", desc: "摇动听歌盲盒 5 次", need: 5, val: (d) => d.cnt.blind, hidden: true, tip: "多摇几次听歌盲盒" },
    { id: "scene3", cat: "fun", rar: "rare", icon: "🧭", name: "场景旅人", desc: "启动场景电台 3 次", need: 3, val: (d) => d.cnt.scene, hidden: true, tip: "场景电台累计启动 3 次" },
    { id: "spectrum1", cat: "fun", rar: "common", icon: "🌈", name: "看见声音", desc: "开启一次频谱可视化", need: 1, val: (d) => d.cnt.spectrum, hidden: true, tip: "播放器角落藏着频谱开关" },
    { id: "heart1", cat: "fun", rar: "rare", icon: "💓", name: "心动信号", desc: "生成一次心动电台", need: 1, val: (d) => d.cnt.heart, hidden: true, tip: "试试心动电台" },
    { id: "daily7", cat: "fun", rar: "rare", icon: "☀️", name: "每日之约", desc: "播放每日推荐 7 次", need: 7, val: (d) => d.cnt.daily, hidden: true, tip: "常听每日推荐就会遇见" },
];

let achStyleInjected = false;
function ensureAchStyle() {
    if (achStyleInjected) return;
    achStyleInjected = true;
    const style = document.createElement("style");
    style.id = "achxStyle";
    style.textContent = `
        .achx-mask { position: fixed; inset: 0; z-index: 2300; display: flex; align-items: center; justify-content: center; padding: 18px; opacity: 0; transition: opacity .22s ease; background: radial-gradient(90% 70% at 50% -10%, rgba(139,107,255,.18), rgba(0,0,0,0) 60%), rgba(5,7,14,.74); backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); }
        .achx-mask.is-in { opacity: 1; }
        .achx-page { width: min(1060px, 96vw); height: min(880px, 94vh); display: flex; flex-direction: column; overflow: hidden; border-radius: 26px; background: linear-gradient(168deg, rgba(30,32,48,.94), rgba(13,15,25,.97)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.14)); box-shadow: 0 30px 90px rgba(0,0,0,.5); color: var(--text-color, #fff); transform: scale(.96) translateY(14px); transition: transform .26s cubic-bezier(.22,.9,.36,1); }
        .achx-mask.is-in .achx-page { transform: none; }
        .achx-top { display: flex; align-items: center; gap: 12px; padding: 14px 18px; border-bottom: 1px solid rgba(255,255,255,.07); flex-shrink: 0; }
        .achx-brand { font-size: 1rem; font-weight: 900; letter-spacing: .02em; }
        .achx-btn { display: inline-flex; align-items: center; gap: 7px; border-radius: 999px; padding: 8px 16px; font-size: .8rem; font-weight: 700; font-family: inherit; color: var(--text-color, #fff); background: rgba(128,128,128,.14); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.14)); cursor: pointer; transition: border-color .16s ease, color .16s ease, transform .14s ease; }
        .achx-btn:hover { border-color: var(--ax, #8b6bff); color: var(--ax, #8b6bff); }
        .achx-btn:active { transform: scale(.96); }
        .achx-btn--go { background: linear-gradient(135deg, var(--ax, #8b6bff), #e8a33d); border-color: transparent; color: #fff; }
        .achx-btn--go:hover { color: #fff; opacity: .92; }
        .achx-body { flex: 1; overflow: auto; padding: 18px 22px 28px; scrollbar-width: thin; }
        .achx-hero { position: relative; overflow: hidden; display: flex; align-items: center; gap: 24px; padding: 20px 24px; border-radius: 22px; background: linear-gradient(115deg, rgba(139,107,255,.16), rgba(255,176,32,.07) 60%, rgba(61,169,252,.1)); border: 1px solid rgba(255,255,255,.09); }
        .achx-hero::before { content: "🏆"; position: absolute; right: -8px; bottom: -34px; font-size: 120px; opacity: .07; transform: rotate(-12deg); pointer-events: none; }
        .achx-lv { position: relative; width: 124px; height: 124px; flex-shrink: 0; }
        .achx-lv svg { position: absolute; inset: 0; width: 100%; height: 100%; }
        .achx-lv circle { fill: none; }
        .achx-lv .rb { stroke: rgba(255,255,255,.1); }
        .achx-lv .rf { stroke: var(--ax, #8b6bff); stroke-linecap: round; transition: stroke-dashoffset .8s cubic-bezier(.22,.9,.36,1); filter: drop-shadow(0 0 6px var(--ax, rgba(139,107,255,.6))); }
        .achx-lv-in { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; }
        .achx-lv-no { font-size: 2.2rem; font-weight: 900; line-height: 1; background: linear-gradient(135deg, #fff, var(--ax, #b9a4ff)); -webkit-background-clip: text; background-clip: text; color: transparent; }
        .achx-lv-tx { font-size: .56rem; font-weight: 700; letter-spacing: .28em; color: var(--text-secondary-color, #999); }
        .achx-hinfo { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
        .achx-htitle { font-size: 1.35rem; font-weight: 900; display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
        .achx-hlv { font-size: .72rem; font-weight: 700; color: var(--text-secondary-color, #999); }
        .achx-xpbar { height: 10px; border-radius: 999px; background: rgba(255,255,255,.08); overflow: hidden; }
        .achx-xpbar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--ax, #8b6bff), #e8a33d); transition: width .9s cubic-bezier(.22,.9,.36,1); position: relative; }
        .achx-xpbar i::after { content: ""; position: absolute; inset: 0; background: linear-gradient(110deg, transparent 30%, rgba(255,255,255,.35) 50%, transparent 70%); animation: achxFlow 2.2s linear infinite; }
        @keyframes achxFlow { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
        .achx-xptx { font-size: .74rem; color: var(--text-secondary-color, #aaa); }
        .achx-chips { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 2px; }
        .achx-chip { font-size: .7rem; font-weight: 700; padding: 4px 12px; border-radius: 999px; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.09); color: var(--text-secondary-color, #bbb); }
        .achx-chip--epic { color: #c9a6ff; border-color: rgba(160,107,255,.4); }
        .achx-chip--leg { color: #ffd76a; border-color: rgba(255,176,32,.45); }
        .achx-fresh { display: flex; flex-direction: column; gap: 4px; align-items: flex-end; flex-shrink: 0; max-width: 240px; text-align: right; animation: achxPop .5s cubic-bezier(.34,1.56,.64,1); }
        .achx-fresh b { font-size: .8rem; color: #ffd76a; }
        .achx-fresh span { font-size: .72rem; color: var(--text-secondary-color, #aaa); line-height: 1.6; }
        .achx-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin: 18px 0 14px; }
        .achx-tab { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 999px; font-size: .78rem; font-weight: 700; font-family: inherit; color: var(--text-secondary-color, #aaa); background: rgba(128,128,128,.1); border: 1px solid rgba(255,255,255,.08); cursor: pointer; transition: all .16s ease; }
        .achx-tab em { font-style: normal; font-size: .64rem; opacity: .75; font-variant-numeric: tabular-nums; }
        .achx-tab:hover { color: var(--text-color, #fff); border-color: rgba(255,255,255,.2); }
        .achx-tab.is-on { color: #fff; background: var(--ax, #8b6bff); border-color: transparent; box-shadow: 0 4px 16px rgba(139,107,255,.35); }
        .achx-wall { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 13px; }
        .achx-card { position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 20px 12px 14px; border-radius: 18px; text-align: center; background: rgba(128,128,128,.07); border: 1px solid rgba(255,255,255,.07); animation: achxCardIn .38s ease backwards; transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease; }
        @keyframes achxCardIn { from { opacity: 0; transform: translateY(16px) scale(.95); } }
        .achx-card:hover { transform: translateY(-4px); box-shadow: 0 12px 28px rgba(0,0,0,.3); }
        .achx-r-common { --rc: #9aa4b2; }
        .achx-r-rare { --rc: #3da9fc; }
        .achx-r-epic { --rc: #a06bff; }
        .achx-r-legendary { --rc: #ffb020; }
        .achx-card.is-done { background: linear-gradient(180deg, rgba(255,255,255,.08), rgba(255,255,255,.02)); border-color: var(--rc); }
        .achx-card.is-lock { opacity: .8; }
        .achx-rr { position: absolute; top: 8px; right: 9px; font-size: .56rem; font-weight: 800; letter-spacing: .06em; color: var(--rc); opacity: .9; }
        .achx-ring { position: relative; width: 66px; height: 66px; }
        .achx-ring svg { position: absolute; inset: 0; width: 100%; height: 100%; }
        .achx-ring circle { fill: none; }
        .achx-ring .rb { stroke: rgba(255,255,255,.1); }
        .achx-ring .rf { stroke: var(--rc, var(--ax)); stroke-linecap: round; transition: stroke-dashoffset .6s ease; }
        .achx-card.is-lock .rf { stroke: rgba(255,255,255,.18); }
        .achx-ic { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 1.7rem; }
        .achx-card.is-lock .achx-ic { filter: grayscale(.92); opacity: .55; }
        .achx-nm { font-size: .86rem; font-weight: 800; }
        .achx-ds { font-size: .66rem; line-height: 1.45; color: var(--text-secondary-color, #999); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .achx-ft { font-size: .62rem; color: var(--rc); font-weight: 700; font-variant-numeric: tabular-nums; }
        .achx-card.is-lock .achx-ft { color: var(--text-tertiary-color, #777); font-weight: 500; }
        .achx-card.is-fresh { animation: achxPop .55s cubic-bezier(.34,1.56,.64,1) backwards; }
        .achx-card.is-fresh::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; background: linear-gradient(115deg, transparent 32%, rgba(255,255,255,.3) 50%, transparent 68%); animation: achxShine 1.5s ease .5s 2; }
        @keyframes achxPop { from { transform: scale(.7); opacity: 0; } }
        @keyframes achxShine { from { transform: translateX(-70%); opacity: 0; } 30% { opacity: 1; } to { transform: translateX(70%); opacity: 0; } }
        .achx-r-legendary.is-done { animation: achxCardIn .38s ease backwards, achxLegGlow 2.8s ease-in-out 1s infinite; }
        @keyframes achxLegGlow { 50% { box-shadow: 0 0 24px rgba(255,176,32,.35); border-color: #ffd76a; } }
        .achx-pmask { position: fixed; inset: 0; z-index: 2400; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0,0,0,.55); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); animation: ftFadeIn .18s ease; }
        .achx-pcard { width: min(440px, 94vw); max-height: 92vh; overflow: auto; border-radius: 22px; background: var(--container-bg, rgba(24,26,38,.96)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.14)); padding: 16px; color: var(--text-color, #fff); }
        .achx-phead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; font-weight: 800; }
        .achx-pcard canvas { width: 100%; height: auto; border-radius: 14px; display: block; }
        .achx-pfoot { display: flex; justify-content: center; margin-top: 12px; }
        @media (max-width: 760px) {
            .achx-hero { flex-direction: column; align-items: flex-start; gap: 14px; }
            .achx-fresh { align-items: flex-start; text-align: left; max-width: none; }
            .achx-wall { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
            .achx-body { padding: 14px 14px 22px; }
        }
    `;
    document.head.appendChild(style);
}

function achRingSvg(pct, r, sw) {
    const size = (r + sw) * 2;
    const c = 2 * Math.PI * r;
    const off = c * (1 - Math.max(0, Math.min(1, pct)));
    return `<svg viewBox="0 0 ${size} ${size}"><circle class="rb" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${sw}"/><circle class="rf" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${sw}" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}

export function openAchievements({ state, dom, notify }) {
    ensureAchStyle();
    const d = achDataOf(state);
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(ACH_KEY) || "{}") || {}; } catch (_) { saved = {}; }
    const fresh = [];
    ACHIEVEMENTS.forEach((a) => {
        if (!saved[a.id] && a.val(d) >= a.need) {
            saved[a.id] = Date.now();
            fresh.push(a);
        }
    });
    try { localStorage.setItem(ACH_KEY, JSON.stringify(saved)); } catch (_) {}
    if (fresh.length && notify) notify(`🏆 解锁成就：${fresh.map((a) => a.name).join("、")}`, "success");

    const doneList = ACHIEVEMENTS.filter((a) => saved[a.id]);
    const xp = doneList.reduce((s, a) => s + ACH_RARITY[a.rar].xp, 0);
    const lv = achLevel(xp);
    const freshIds = new Set(fresh.map((a) => a.id));
    const accent = accentColor();
    const legCount = doneList.filter((a) => a.rar === "legendary").length;
    const epicCount = doneList.filter((a) => a.rar === "epic").length;

    const cards = ACHIEVEMENTS.map((a, i) => {
        const done = Boolean(saved[a.id]);
        const v = Math.min(a.val(d), a.need);
        const pct = done ? 1 : v / a.need;
        const mystery = a.hidden && !done;
        return `<div class="achx-card achx-r-${a.rar}${done ? " is-done" : " is-lock"}${freshIds.has(a.id) ? " is-fresh" : ""}" data-cat="${a.cat}" style="animation-delay:${Math.min(i, 24) * 30}ms">
            <span class="achx-rr">${ACH_RARITY[a.rar].name}</span>
            <div class="achx-ring">${achRingSvg(pct, 28, 4)}<span class="achx-ic">${mystery ? "❓" : (done ? a.icon : "🔒")}</span></div>
            <div class="achx-nm">${mystery ? "？？？" : esc(a.name)}</div>
            <div class="achx-ds">${mystery ? esc(a.tip || "解锁后揭晓") : esc(a.desc)}</div>
            <div class="achx-ft">${done ? new Date(saved[a.id]).toLocaleDateString("zh-CN") + " 解锁" : (mystery ? "隐藏成就" : `${v} / ${a.need}`)}</div>
        </div>`;
    }).join("");

    const tabs = ACH_CATS.map((c, i) => {
        const list = c.id === "all" ? ACHIEVEMENTS : ACHIEVEMENTS.filter((a) => a.cat === c.id);
        const dn = list.filter((a) => saved[a.id]).length;
        return `<button type="button" class="achx-tab${i === 0 ? " is-on" : ""}" data-cat="${c.id}">${c.icon} ${c.name}<em>${dn}/${list.length}</em></button>`;
    }).join("");

    const el = document.createElement("div");
    el.className = "achx-mask";
    el.style.setProperty("--ax", accent);
    el.innerHTML = `
        <div class="achx-page" role="dialog" aria-label="成就中心">
            <div class="achx-top">
                <button type="button" class="achx-btn" id="achxBack"><i class="fas fa-arrow-left"></i> 返回</button>
                <span class="achx-brand">🏆 成就中心</span>
                <button type="button" class="achx-btn achx-btn--go" id="achxPoster" style="margin-left:auto"><i class="fas fa-image"></i> 生成海报</button>
            </div>
            <div class="achx-body">
                <div class="achx-hero">
                    <div class="achx-lv">${achRingSvg(lv.pct, 54, 7)}
                        <div class="achx-lv-in"><span class="achx-lv-no">${lv.lv}</span><span class="achx-lv-tx">LEVEL</span></div>
                    </div>
                    <div class="achx-hinfo">
                        <div class="achx-htitle">${esc(lv.title)}<span class="achx-hlv">等级 ${lv.lv} / ${lv.max}</span></div>
                        <div class="achx-xpbar"><i style="width:${Math.round(lv.pct * 100)}%"></i></div>
                        <div class="achx-xptx">${lv.next ? `当前 ${xp} 经验 · 距「${esc(lv.next.title)}」还需 ${lv.needXp} 经验` : `已登顶全部等级 · 共收集 ${xp} 经验`}</div>
                        <div class="achx-chips">
                            <span class="achx-chip">🏅 已解锁 ${doneList.length} / ${ACHIEVEMENTS.length}</span>
                            <span class="achx-chip">⚡ ${xp} 经验</span>
                            <span class="achx-chip achx-chip--epic">💜 史诗 ${epicCount}</span>
                            <span class="achx-chip achx-chip--leg">🌟 传说 ${legCount}</span>
                        </div>
                    </div>
                    ${fresh.length ? `<div class="achx-fresh"><b>🎉 刚刚解锁</b><span>${fresh.map((a) => `${a.icon} ${esc(a.name)}`).join("<br>")}</span></div>` : ""}
                </div>
                <div class="achx-tabs">${tabs}</div>
                <div class="achx-wall">${cards}</div>
            </div>
        </div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add("is-in"));

    const posterData = { d, saved, doneList, xp, lv, accent };
    const close = () => {
        document.removeEventListener("keydown", onKey, true);
        el.classList.remove("is-in");
        setTimeout(() => el.remove(), 220);
    };
    const onKey = (e) => {
        if (e.key !== "Escape") return;
        if (document.querySelector(".achx-pmask")) return; // 海报层自己处理
        close();
    };
    document.addEventListener("keydown", onKey, true);
    el.addEventListener("click", (e) => { if (e.target === el) close(); });
    el.querySelector("#achxBack").addEventListener("click", close);
    el.querySelector("#achxPoster").addEventListener("click", () => showAchPoster(posterData));
    el.querySelector(".achx-tabs").addEventListener("click", (e) => {
        const tab = e.target.closest(".achx-tab");
        if (!tab) return;
        el.querySelectorAll(".achx-tab").forEach((t) => t.classList.toggle("is-on", t === tab));
        const cat = tab.getAttribute("data-cat");
        el.querySelectorAll(".achx-card").forEach((card) => {
            card.style.display = cat === "all" || card.getAttribute("data-cat") === cat ? "" : "none";
        });
    });
}

function showAchPoster({ d, saved, doneList, xp, lv, accent }) {
    ensureStyle();
    const wrap = document.createElement("div");
    wrap.className = "achx-pmask";
    wrap.innerHTML = `
        <div class="achx-pcard">
            <div class="achx-phead"><span>🖼 成就海报</span><button type="button" class="achx-btn" id="achxPClose"><i class="fas fa-times"></i></button></div>
            <canvas id="achxPosterCanvas" width="800" height="1200"></canvas>
            <div class="achx-pfoot"><button type="button" class="achx-btn achx-btn--go" id="achxPosterSave" disabled><i class="fas fa-download"></i> 保存海报</button></div>
        </div>`;
    document.body.appendChild(wrap);
    const canvas = wrap.querySelector("#achxPosterCanvas");
    const saveBtn = wrap.querySelector("#achxPosterSave");
    const close = () => { document.removeEventListener("keydown", onKey, true); wrap.remove(); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey, true);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    wrap.querySelector("#achxPClose").addEventListener("click", close);
    drawAchPoster(canvas, { d, saved, doneList, xp, lv, accent }).then(() => { saveBtn.disabled = false; });
    saveBtn.addEventListener("click", () => {
        try {
            const a = document.createElement("a");
            a.download = `Rashford成就_LV${lv.lv}_${dateKeyOf(new Date())}.png`;
            a.href = canvas.toDataURL("image/png");
            a.click();
        } catch (_) { /* 忽略 */ }
    });
}

async function drawAchPoster(canvas, { d, saved, doneList, xp, lv, accent }) {
    const ctx = canvas.getContext("2d");
    const W = 400, H = 600;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const FONT = '"PingFang SC","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif';

    // 背景：深空渐变 + 双色氛围光
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#171f36");
    bg.addColorStop(.55, "#0e1322");
    bg.addColorStop(1, "#090c15");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const glowA = ctx.createRadialGradient(W - 40, 30, 10, W - 40, 30, 300);
    glowA.addColorStop(0, hexA(accent, .38));
    glowA.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glowA;
    ctx.fillRect(0, 0, W, H);
    const glowB = ctx.createRadialGradient(20, H - 30, 10, 20, H - 30, 260);
    glowB.addColorStop(0, "rgba(255,176,32,.16)");
    glowB.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glowB;
    ctx.fillRect(0, 0, W, H);

    // 头部：品牌 + 日期
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.font = `600 11px ${FONT}`;
    ctx.fillText("R A S H F O R D", 32, 46);
    const dateStr = dateKeyOf(new Date());
    ctx.font = `500 10px ${FONT}`;
    const dw = ctx.measureText(dateStr).width + 22;
    ctx.fillStyle = "rgba(255,255,255,.08)";
    roundRectPath(ctx, W - 32 - dw, 30, dw, 22, 11);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.fillText(dateStr, W - 32 - dw + 11, 45);

    ctx.fillStyle = "#ffffff";
    ctx.font = `800 24px ${FONT}`;
    ctx.fillText("🏆 听歌成就", 32, 96);

    // 等级环
    const cx = 82, cy = 178, r = 42;
    ctx.lineCap = "round";
    ctx.lineWidth = 9;
    ctx.strokeStyle = "rgba(255,255,255,.09)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * lv.pct);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 34px ${FONT}`;
    const lvTxt = String(lv.lv);
    ctx.fillText(lvTxt, cx - ctx.measureText(lvTxt).width / 2, cy + 6);
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.font = `700 8px ${FONT}`;
    ctx.fillText("L E V E L", cx - 17, cy + 24);

    // 称号 + 汇总
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 22px ${FONT}`;
    ctx.fillText(lv.title, 150, 162);
    ctx.fillStyle = "rgba(255,255,255,.65)";
    ctx.font = `600 12px ${FONT}`;
    ctx.fillText(`已解锁 ${doneList.length} / ${ACHIEVEMENTS.length} 项成就 · 累计 ${xp} 经验`, 150, 188);
    const rarOrder = ["legendary", "epic", "rare", "common"];
    let rx = 150;
    rarOrder.forEach((k) => {
        const n = doneList.filter((a) => a.rar === k).length;
        const rr = ACH_RARITY[k];
        ctx.fillStyle = hexA(rr.color, .16);
        roundRectPath(ctx, rx, 202, 58, 22, 11);
        ctx.fill();
        ctx.fillStyle = rr.color;
        ctx.font = `700 10px ${FONT}`;
        const t = `${rr.name} ${n}`;
        ctx.fillText(t, rx + 10, 217);
        rx += 64;
    });

    // 分类进度条
    const cats = ACH_CATS.filter((c) => c.id !== "all");
    cats.forEach((c, i) => {
        const list = ACHIEVEMENTS.filter((a) => a.cat === c.id);
        const dn = list.filter((a) => saved[a.id]).length;
        const y = 256 + i * 26;
        ctx.fillStyle = "rgba(255,255,255,.72)";
        ctx.font = `600 11px ${FONT}`;
        ctx.fillText(`${c.icon} ${c.name}`, 32, y + 9);
        ctx.fillStyle = "rgba(255,255,255,.08)";
        roundRectPath(ctx, 130, y, 200, 10, 5);
        ctx.fill();
        const w = Math.max(dn ? 10 : 0, Math.round((dn / list.length) * 200));
        const g = ctx.createLinearGradient(130, 0, 330, 0);
        g.addColorStop(0, accent);
        g.addColorStop(1, "#e8a33d");
        ctx.fillStyle = g;
        roundRectPath(ctx, 130, y, w, 10, 5);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,.55)";
        ctx.font = `700 10px ${FONT}`;
        ctx.fillText(`${dn}/${list.length}`, 342, y + 9);
    });

    // 已解锁图标陈列（最多两行 10 个，按稀有度取前 10）
    const rarRank = { legendary: 0, epic: 1, rare: 2, common: 3 };
    const showcase = doneList.slice().sort((a, b) => rarRank[a.rar] - rarRank[b.rar]).slice(0, 10);
    ctx.fillStyle = "rgba(255,255,255,.45)";
    ctx.font = `700 10px ${FONT}`;
    ctx.fillText(showcase.length ? "— 荣誉陈列 —" : "— 荣誉虚位以待，先去听歌吧 —", 32, 402);
    showcase.forEach((a, i) => {
        const x = 32 + (i % 5) * 68;
        const y = 412 + Math.floor(i / 5) * 52;
        ctx.fillStyle = hexA(ACH_RARITY[a.rar].color, .18);
        roundRectPath(ctx, x, y, 44, 44, 12);
        ctx.fill();
        ctx.strokeStyle = hexA(ACH_RARITY[a.rar].color, .55);
        ctx.lineWidth = 1;
        roundRectPath(ctx, x, y, 44, 44, 12);
        ctx.stroke();
        ctx.font = `400 20px ${FONT}`;
        ctx.fillText(a.icon, x + 12, y + 30);
    });

    // 均衡器装饰（柱形由经验值派生，同分同图）
    const bars = 32, bw = (W - 64) / bars;
    for (let i = 0; i < bars; i++) {
        const seed = Math.abs(Math.sin(i * 12.9898 + xp * 0.7 + doneList.length)) * 43758.5453;
        const h = 8 + (seed - Math.floor(seed)) * 42;
        const g = ctx.createLinearGradient(0, 530 - h, 0, 530);
        g.addColorStop(0, hexA(accent, .85));
        g.addColorStop(1, hexA(accent, .05));
        ctx.fillStyle = g;
        roundRectPath(ctx, 32 + i * bw + 1.5, 530 - h, bw - 3, h, 2.5);
        ctx.fill();
    }

    // 页脚
    ctx.strokeStyle = "rgba(255,255,255,.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(32, 545);
    ctx.lineTo(W - 32, 545);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.45)";
    ctx.font = `500 11px ${FONT}`;
    ctx.fillText("Rashford · 个人音乐空间", 32, 572);
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.font = `400 10px ${FONT}`;
    ctx.fillText("仅供学习交流 · 请支持正版音乐", 32, 590);
    ctx.fillStyle = hexA(accent, .8);
    ctx.font = `500 22px ${FONT}`;
    ctx.fillText("♪", W - 52, 580);
}

export function initFunTools({ state, dom }) {
    // 听歌统计：每秒累计一次播放时长，识别切歌即记一次播放
    if (!statsTracker) {
        statsTracker = { state, dom, activeKey: null, dirty: 0 };
        setInterval(listenStatsTick, 1000);
        const audio = dom.audioPlayer || document.getElementById("audioPlayer");
        if (audio) {
            audio.addEventListener("ended", () => {
                if (statsTracker) statsTracker.activeKey = null;
            });
            audio.addEventListener("loadstart", () => {
                if (statsTracker) statsTracker.activeKey = null;
            });
        }
        window.addEventListener("pagehide", flushStats);
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) flushStats();
        });
    }
}

/* ─────────────────────────── 快捷键面板 ─────────────────────────── */

const SHORTCUT_ROWS = [
    ["空格", "播放 / 暂停"],
    ["← / →", "轻按上一首/下一首 · 长按快退/快进"],
    ["↑ / ↓", "音量 ±5%"],
    ["L", "全屏歌词（再按或 Esc 退出）"],
    ["F", "浏览器页面全屏"],
    ["?", "打开本帮助"],
    ["Esc", "关闭弹窗 / 抽屉 / 搜索页"],
    ["Ctrl + ,", "打开设置"],
    ["双击 Logo", "打开设置"],
    ["长按 + 拖动", "搜索结果的歌曲批量拖选"],
];

export function openShortcutsHelp() {
    ensureStyle();
    ensureStyle2();
    const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const rows = SHORTCUT_ROWS.map(([k, v]) => `<div class="ft-kbd-row"><kbd>${esc(k)}</kbd><span>${esc(v)}</span></div>`).join("");
    createModal("ftShortcutsModal", "⌨️ 快捷键", `<div class="ft-kbd-grid">${rows}</div>`);
}

/* ─────────────────────────── 睡眠定时 ─────────────────────────── */

const sleepState = { endAt: 0, timerId: null, afterSong: false, audio: null, button: null, notify: null };

function sleepRemainText() {
    if (!sleepState.endAt) return "";
    const sec = Math.max(0, Math.round((sleepState.endAt - Date.now()) / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return (h ? `${h}:` : "") + String(m).padStart(h ? 2 : 1, "0") + ":" + String(s).padStart(2, "0");
}

function sleepActiveButtons() {
    const set = new Set();
    if (sleepState.button) set.add(sleepState.button);
    ["sbSleepBtn", "sleepTimerBtn"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) set.add(el);
    });
    return [...set];
}

function updateSleepButton() {
    const active = !!sleepState.endAt || sleepState.afterSong;
    const parts = [];
    if (sleepState.endAt) parts.push(sleepRemainText());
    if (sleepState.afterSong) parts.push("播完当前");
    const tip = active ? `睡眠定时（${parts.join(" · ")}），点击修改` : "睡眠定时";
    sleepActiveButtons().forEach((btn) => {
        btn.classList.toggle("active", active);
        btn.classList.toggle("is-active", active);
        btn.title = tip;
    });
    const badge = document.getElementById("sleepTimerBadge");
    if (badge) badge.textContent = sleepState.endAt ? sleepRemainText() : "";
}

function stopSleep() {
    if (sleepState.timerId) clearInterval(sleepState.timerId);
    sleepState.timerId = null;
    if (sleepState.afterSong && sleepState.audio) {
        sleepState.audio.removeEventListener("timeupdate", sleepAfterSongTick);
    }
    sleepState.afterSong = false;
    sleepState.endAt = 0;
    updateSleepButton();
}

function sleepAfterSongTick() {
    const a = sleepState.audio;
    if (!a) return;
    if (Number.isFinite(a.duration) && a.duration > 0 && a.duration - a.currentTime <= 0.35) {
        a.pause();
        a.currentTime = 0;
        if (sleepState.notify) sleepState.notify("⏰ 已按约定播完当前歌曲并暂停", "success");
        sleepState.afterSong = false;
        a.removeEventListener("timeupdate", sleepAfterSongTick);
        updateSleepButton();
    }
}

/* 到时先淡出 2.5 秒再暂停，避免突然静音 */
function fadeOutPause(a, done) {
    if (a.paused) { done(); return; }
    const original = a.volume || 0.8;
    const steps = 10;
    let i = 0;
    const t = setInterval(() => {
        i++;
        a.volume = Math.max(0, original * (1 - i / steps));
        if (i >= steps) {
            clearInterval(t);
            a.pause();
            a.volume = original;
            done();
        }
    }, 250);
}

function startSleep(minutes) {
    const a = sleepState.audio;
    if (!a) return;
    if (sleepState.timerId) clearInterval(sleepState.timerId);
    sleepState.endAt = Date.now() + Math.max(1, Math.round(minutes)) * 60000;
    sleepState.timerId = setInterval(() => {
        if (Date.now() >= sleepState.endAt) {
            clearInterval(sleepState.timerId);
            sleepState.timerId = null;
            fadeOutPause(a, () => {
                if (sleepState.notify) sleepState.notify("⏰ 睡眠定时时间到，已暂停播放", "success");
                stopSleep();
            });
            return;
        }
        updateSleepButton();
        const st = document.getElementById("ftSleepStatus");
        if (st) st.textContent = sleepStatusText();
    }, 1000);
    updateSleepButton();
}

function sleepStatusText() {
    const parts = [];
    if (sleepState.endAt) parts.push(`⏳ 将在 ${sleepRemainText()} 后暂停`);
    if (sleepState.afterSong) parts.push("🎵 播完当前歌曲后暂停");
    return parts.length ? parts.join("　") : "未开启定时";
}

export function toggleSleepTimer({ state, dom, showNotification, button }) {
    ensureStyle();
    ensureStyle2();
    const audio = dom.audioPlayer;
    if (!audio) return;
    sleepState.audio = audio;
    sleepState.button = button || sleepState.button;
    sleepState.notify = showNotification;

    // 面板已开则聚焦即可
    if (document.getElementById("ftSleepModal")) return;

    const presets = [15, 30, 45, 60, 90].map((m) => `<button type="button" class="ft-btn ft-sleep-preset" data-min="${m}">${m} 分钟</button>`).join("");
    const body = `
        <div class="ft-sleep-presets">${presets}</div>
        <div class="ft-sleep-custom">
            自定义 <input type="number" id="ftSleepCustom" min="1" max="600" step="1" placeholder="60"> 分钟后暂停
            <button type="button" class="ft-btn ft-btn--primary" id="ftSleepGo">开始</button>
        </div>
        <label class="ft-sleep-song"><input type="checkbox" id="ftSleepAfterSong" ${sleepState.afterSong ? "checked" : ""}> 播完当前歌曲后暂停</label>
        <div class="ft-sleep-status" id="ftSleepStatus">${sleepStatusText()}</div>
        <div class="ft-actions"><button type="button" class="ft-btn" id="ftSleepStop"><i class="fas fa-circle-stop"></i> 停止定时</button></div>`;

    const { mask, close } = createModal("ftSleepModal", "⏰ 睡眠定时", body, null);
    void close;
    bindSleepModal();
    anchorSleepPopover(mask, button || sleepState.button);
    function bindSleepModal() {
        const mask = document.getElementById("ftSleepModal");
        if (!mask) return;
        mask.querySelectorAll(".ft-sleep-preset").forEach((b) => {
            b.addEventListener("click", () => {
                startSleep(Number(b.dataset.min));
                const st = mask.querySelector("#ftSleepStatus");
                if (st) st.textContent = sleepStatusText();
            });
        });
        mask.querySelector("#ftSleepGo")?.addEventListener("click", () => {
            const v = Number(mask.querySelector("#ftSleepCustom").value);
            if (!Number.isFinite(v) || v <= 0) return;
            startSleep(v);
            const st = mask.querySelector("#ftSleepStatus");
            if (st) st.textContent = sleepStatusText();
        });
        mask.querySelector("#ftSleepAfterSong")?.addEventListener("change", (e) => {
            if (e.target.checked) {
                sleepState.afterSong = true;
                audio.addEventListener("timeupdate", sleepAfterSongTick);
            } else {
                sleepState.afterSong = false;
                audio.removeEventListener("timeupdate", sleepAfterSongTick);
            }
            updateSleepButton();
            const st = mask.querySelector("#ftSleepStatus");
            if (st) st.textContent = sleepStatusText();
        });
        mask.querySelector("#ftSleepStop")?.addEventListener("click", () => {
            stopSleep();
            const st = mask.querySelector("#ftSleepStatus");
            if (st) st.textContent = sleepStatusText();
        });
    }
}

/* 睡眠定时面板：不再居中弹窗，改为在触发按钮右侧弹出气泡面板（放不下自动翻到左侧） */
function anchorSleepPopover(mask, button) {
    if (!mask || !button || typeof button.getBoundingClientRect !== "function") return;
    const rect = button.getBoundingClientRect();
    if (!rect.width) return;
    const modal = mask.querySelector(".ft-modal");
    if (!modal) return;
    mask.classList.add("ft-mask--popover");
    requestAnimationFrame(() => {
        const pw = modal.offsetWidth;
        const ph = modal.offsetHeight;
        let left = rect.right + 12;
        if (left + pw > window.innerWidth - 10) left = Math.max(10, rect.left - pw - 12);
        let top = rect.bottom - ph - 6;
        if (top < 10) top = Math.min(window.innerHeight - ph - 10, rect.bottom + 12);
        modal.style.position = "fixed";
        modal.style.left = `${left}px`;
        modal.style.top = `${Math.max(10, top)}px`;
        modal.style.margin = "0";
    });
}

/* 追加样式（快捷键面板 + 睡眠定时） */
let style2Injected = false;
function ensureStyle2() {
    if (style2Injected) return;
    style2Injected = true;
    const style = document.createElement("style");
    style.id = "ftToolsStyle2";
    style.textContent = `
        .ft-kbd-grid { display: flex; flex-direction: column; gap: 9px; min-width: 300px; }
        .ft-kbd-row { display: flex; align-items: center; gap: 14px; font-size: .84rem; }
        .ft-kbd-row kbd { flex: 0 0 108px; text-align: center; padding: 5px 8px; border-radius: 7px; font-family: inherit; font-size: .78rem; font-weight: 700; color: var(--text-color, #eee); background: var(--component-bg, rgba(128,128,128,.16)); border: 1px solid var(--apple-glass-border, rgba(255,255,255,.14)); box-shadow: 0 2px 0 rgba(0,0,0,.25); }
        .ft-kbd-row span { color: var(--text-secondary-color, #aaa); }
        .ft-sleep-presets { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-bottom: 14px; }
        .ft-sleep-custom { display: flex; align-items: center; justify-content: center; gap: 8px; font-size: .84rem; color: var(--text-secondary-color, #aaa); margin-bottom: 12px; }
        .ft-sleep-custom input { width: 74px; padding: 7px 9px; border-radius: 9px; border: 1px solid var(--apple-glass-border, rgba(255,255,255,.16)); background: var(--component-bg, rgba(128,128,128,.12)); color: var(--text-color, #fff); font-size: .85rem; }
        .ft-sleep-song { display: flex; align-items: center; justify-content: center; gap: 8px; font-size: .84rem; color: var(--text-secondary-color, #aaa); margin-bottom: 12px; cursor: pointer; }
        .ft-sleep-status { text-align: center; font-size: .84rem; font-weight: 700; color: var(--primary-color); min-height: 20px; }
        /* 气泡弹层：底色直接由主题变量合成（跟随气泡/色板变色），仅比页面背景更实一点点 */
        .ft-mask--popover { background: rgba(0,0,0,.18); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
        .ft-mask--popover .ft-modal {
            width: min(352px, 84vw);
            background-color: color-mix(in srgb, var(--palette-accent, #1abc9c) 8%, rgba(246, 248, 252, 0.93));
            background-image: radial-gradient(130% 90% at 16% -10%, rgba(255,255,255,.55), rgba(255,255,255,.16) 42%, transparent 62%);
            backdrop-filter: blur(14px) saturate(1.25);
            -webkit-backdrop-filter: blur(14px) saturate(1.25);
            border: 1px solid color-mix(in srgb, var(--palette-accent, #1abc9c) 22%, rgba(255,255,255,.6));
            box-shadow: 0 22px 56px color-mix(in srgb, var(--palette-accent, #1abc9c) 18%, rgba(20,26,40,.20)), inset 0 1px 0 rgba(255,255,255,.7);
            animation: ftPopUp .2s cubic-bezier(.16,1,.3,1);
        }
        body.dark-mode .ft-mask--popover .ft-modal {
            background-color: color-mix(in srgb, var(--palette-accent, #34d1b6) 10%, rgba(22, 26, 34, 0.92));
            background-image: radial-gradient(130% 90% at 16% -10%, rgba(255,255,255,.12), rgba(255,255,255,.04) 45%, transparent 65%);
            border-color: color-mix(in srgb, var(--palette-accent, #34d1b6) 30%, rgba(255,255,255,.16));
            box-shadow: 0 22px 56px color-mix(in srgb, var(--palette-accent, #34d1b6) 14%, rgba(0,0,0,.5)), inset 0 1px 0 rgba(255,255,255,.14);
        }
        @keyframes ftPopUp { from { opacity: 0; transform: translateY(8px) scale(.97); } to { opacity: 1; transform: none; } }

        /* 心动电台 */
        .ft-heart-seeds { display: flex; flex-direction: column; gap: 9px; margin-bottom: 12px; }
        .ft-heart-seed { display: flex; align-items: center; gap: 11px; font-size: .84rem; font-weight: 600; min-width: 0; }
        .ft-heart-seed img, .ft-heart-seed > i { width: 36px; height: 36px; border-radius: 10px; object-fit: cover; flex-shrink: 0; background: rgba(128,128,128,.16); color: var(--primary-color); display: inline-flex; align-items: center; justify-content: center; font-size: .8rem; }
        .ft-heart-seed em { display: block; font-style: normal; font-weight: 400; font-size: .7rem; color: var(--text-secondary-color, #999); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .ft-heart-seed > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        /* 听歌报告海报 */
        .ft-poster-wrap { display: flex; flex-direction: column; align-items: center; gap: 14px; }
        .ft-poster-wrap canvas { width: min(300px, 72vw); height: auto; border-radius: 18px; box-shadow: 0 18px 50px rgba(0,0,0,.45); background: #101018; }
        .ft-poster-wrap .ft-actions { width: 100%; }
    `;
    document.head.appendChild(style);
}

/* ─────────────────────────── 心动电台 ─────────────────────────── */

export function openHeartRadio({ state, dom, notify, onSongs }) {
    ensureStyle();
    ensureStyle2();
    const favs = Array.isArray(state && state.favoriteSongs) ? state.favoriteSongs.filter((s) => s && s.name) : [];
    const pl = Array.isArray(state && state.playlistSongs) ? state.playlistSongs.filter((s) => s && s.name) : [];
    const seeds = shuffleList(favs.length ? favs : pl).slice(0, 4);
    if (!seeds.length) {
        if (typeof notify === "function") notify("心动电台需要一些口味线索：先收藏或播放几首歌吧", "info");
        return;
    }
    const seedHtml = seeds.map((s) => {
        const cover = toCoverUrl(s.pic);
        const artist = Array.isArray(s.artist) ? s.artist.join(" / ") : (s.artist || "");
        return `<div class="ft-heart-seed">${cover ? `<img src="${esc(cover)}" alt="">` : '<i class="fas fa-music"></i>'}<span>${esc(s.name)}<em>${esc(artist)}</em></span></div>`;
    }).join("");
    const { mask, close } = createModal("ftHeartModal", "💗 心动电台", `
        <div class="ft-heart-seeds">${seedHtml}</div>
        <div class="ft-status" id="ftHeartStatus" style="margin-top:0">根据你的${favs.length ? "收藏" : "播放"}口味，去网易云寻找相似好歌</div>
        <div class="ft-actions"><button type="button" class="ft-btn ft-btn--primary" id="ftHeartGo"><i class="fas fa-wand-magic-sparkles"></i> 生成并播放</button></div>
    `);
    const goBtn = mask.querySelector("#ftHeartGo");
    const statusEl = mask.querySelector("#ftHeartStatus");
    goBtn.addEventListener("click", async () => {
        goBtn.disabled = true;
        statusEl.textContent = "正在搜索相似歌曲…";
        try {
            const takenKeys = new Set();
            const takenNames = new Set();
            const normName = (s) => `${String(s.name || "").trim().toLowerCase()}|${String(Array.isArray(s.artist) ? s.artist.join("/") : (s.artist || "")).toLowerCase()}`;
            [...favs, ...pl].forEach((s) => { takenKeys.add(trackKeyOf(s)); takenNames.add(normName(s)); });
            const pools = await Promise.all(seeds.map(async (seed) => {
                const kw = splitSongArtists(seed)[0] || String(seed.name || "").trim();
                if (!kw) return [];
                try {
                    const list = await API.search(kw, "netease", 10, 1);
                    return (Array.isArray(list) ? list : []).map(normalizeRecSong).filter(Boolean);
                } catch (_) { return []; }
            }));
            const picked = [];
            const seen = new Set();
            for (let round = 0; picked.length < 12; round++) {
                let added = false;
                for (const pool of pools) {
                    const hit = pool.slice(round * 2).find((s) => {
                        const nk = normName(s);
                        return !seen.has(nk) && !takenKeys.has(trackKeyOf(s)) && !takenNames.has(nk);
                    });
                    if (hit) {
                        seen.add(normName(hit));
                        picked.push(hit);
                        added = true;
                        if (picked.length >= 12) break;
                    }
                }
                if (!added) break;
            }
            if (picked.length < 3) throw new Error("相似歌曲太少，稍后再试");
            close();
            bumpAch("heart");
            if (typeof onSongs === "function") await onSongs(picked, seeds);
        } catch (err) {
            statusEl.textContent = "生成失败：" + (err && err.message ? err.message : "请稍后再试");
            goBtn.disabled = false;
        }
    });
}

/* ─────────────────────────── 听歌报告海报 ─────────────────────────── */

function accentColor() {
    try {
        const v = getComputedStyle(document.documentElement).getPropertyValue("--primary-color").trim();
        if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
    } catch (_) { /* ignore */ }
    return "#8b6bff";
}

function hexA(hex, alpha) {
    let h = String(hex).replace("#", "");
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    const n = parseInt(h.slice(0, 6), 16);
    if (!Number.isFinite(n)) return `rgba(139,107,255,${alpha})`;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function clipText(ctx, text, max) {
    const t = String(text || "");
    if (ctx.measureText(t).width <= max) return t;
    let out = t;
    while (out.length > 1 && ctx.measureText(out + "…").width > max) out = out.slice(0, -1);
    return out + "…";
}

function loadPosterImage(url) {
    return new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = "anonymous";
        const timer = setTimeout(() => resolve(null), 5000);
        im.onload = () => { clearTimeout(timer); resolve(im); };
        im.onerror = () => { clearTimeout(timer); resolve(null); };
        im.src = url.includes("?param=") ? url : `${url}?param=300y300`;
    });
}

export function openWeeklyPoster({ stats, topArtists, topSongs, week }) {
    ensureStyle();
    ensureStyle2();
    const { mask } = createModal("ftPosterModal", "🖼 听歌报告海报", `
        <div class="ft-poster-wrap">
            <canvas id="ftPosterCanvas" width="1200" height="1760"></canvas>
            <div class="ft-actions"><button type="button" class="ft-btn ft-btn--primary" id="ftPosterSave" disabled><i class="fas fa-download"></i> 保存海报</button></div>
        </div>
    `);
    const canvas = mask.querySelector("#ftPosterCanvas");
    const saveBtn = mask.querySelector("#ftPosterSave");
    drawReportPoster(canvas, { stats, topArtists, topSongs, week }).then(() => { saveBtn.disabled = false; });
    saveBtn.addEventListener("click", () => {
        try {
            const a = document.createElement("a");
            a.download = `Rashford听歌报告_${dateKeyOf(new Date())}.png`;
            a.href = canvas.toDataURL("image/png");
            a.click();
        } catch (_) { /* ignore */ }
    });
}

async function drawReportPoster(canvas, { stats, topArtists, topSongs, week }) {
    const ctx = canvas.getContext("2d");
    const W = 600;
    const H = 880;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const accent = accentColor();
    const FONT = '"PingFang SC","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif';
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    const md = (d) => `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, "0")}`;
    const weekSec = week.reduce((s, w) => s + (w.sec || 0), 0);

    // 封面图先行加载（CORS 失败则跳过，避免画布被污染导不出图）
    const coverSrc = topSongs[0] ? toCoverUrl(topSongs[0].pic) : "";
    const coverImg = coverSrc ? await loadPosterImage(coverSrc) : null;

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#1c1c28");
    bg.addColorStop(1, "#0e0e14");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W * 0.88, -30, 10, W * 0.88, -30, 460);
    glow.addColorStop(0, hexA(accent, 0.45));
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // 头部
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `600 13px ${FONT}`;
    ctx.fillText("R A S H F O R D · 听歌报告", 44, 66);
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 32px ${FONT}`;
    ctx.fillText(clipText(ctx, "这一周，你在歌里度过", coverImg ? W - 44 - 140 - 44 : W - 88), 44, 112);
    ctx.fillStyle = "rgba(255,255,255,.5)";
    ctx.font = `400 14px ${FONT}`;
    ctx.fillText(`${md(from)} — ${md(now)}`, 44, 140);
    if (coverImg) {
        ctx.save();
        roundRectPath(ctx, W - 44 - 120, 40, 120, 120, 18);
        ctx.clip();
        ctx.drawImage(coverImg, W - 44 - 120, 40, 120, 120);
        ctx.restore();
    }

    // 大数字
    ctx.fillStyle = accent;
    ctx.font = `800 46px ${FONT}`;
    ctx.fillText(formatListenDuration(weekSec), 44, 244);
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.font = `400 15px ${FONT}`;
    ctx.fillText("本周聆听时长", 44, 272);
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 16px ${FONT}`;
    ctx.fillText(`累计 ${formatListenDuration(stats.totalSec)} · 播放 ${stats.totalPlays} 次`, 44, 306);

    // 近 7 天柱状图
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `700 14px ${FONT}`;
    ctx.fillText("近 7 天聆听趋势", 44, 372);
    const chartTop = 392;
    const chartH = 110;
    const maxSec = Math.max(1, ...week.map((w) => w.sec || 0));
    const gap = 12;
    const bw = (W - 88 - gap * 6) / 7;
    week.forEach((w, i) => {
        const x = 44 + i * (bw + gap);
        const h = w.sec > 0 ? Math.max(6, Math.round((w.sec / maxSec) * chartH)) : 4;
        ctx.fillStyle = w.isToday ? accent : "rgba(255,255,255,.15)";
        roundRectPath(ctx, x, chartTop + chartH - h, bw, h, 6);
        ctx.fill();
        ctx.fillStyle = w.isToday ? accent : "rgba(255,255,255,.45)";
        ctx.font = `${w.isToday ? 700 : 400} 12px ${FONT}`;
        const label = String(w.label || "");
        ctx.fillText(label, x + bw / 2 - ctx.measureText(label).width / 2, chartTop + chartH + 22);
    });

    // 榜单
    const weekFrom = from.getTime();
    const weeklySongs = topSongs.filter((s) => (s.last || 0) >= weekFrom);
    const songList = (weeklySongs.length ? weeklySongs : topSongs).slice(0, 3);
    let y = chartTop + chartH + 78;
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `700 14px ${FONT}`;
    ctx.fillText(weeklySongs.length ? "本周循环最多的歌" : "最近循环最多的歌", 44, y);
    songList.forEach((s, i) => {
        y += 46;
        ctx.fillStyle = accent;
        ctx.font = `800 18px ${FONT}`;
        ctx.fillText(String(i + 1), 44, y);
        ctx.fillStyle = "#ffffff";
        ctx.font = `600 17px ${FONT}`;
        ctx.fillText(clipText(ctx, s.name, W - 88 - 32 - 90), 76, y);
        ctx.fillStyle = "rgba(255,255,255,.45)";
        ctx.font = `400 12px ${FONT}`;
        ctx.textAlign = "right";
        ctx.fillText(`${s.count} 次`, W - 44, y);
        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(255,255,255,.5)";
        ctx.font = `400 12px ${FONT}`;
        ctx.fillText(clipText(ctx, s.artist || "未知歌手", 220), 76, y + 18);
    });

    y += 62;
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `700 14px ${FONT}`;
    ctx.fillText("最常听的歌手", 44, y);
    topArtists.slice(0, 3).forEach((a, i) => {
        y += 44;
        ctx.fillStyle = accent;
        ctx.font = `800 18px ${FONT}`;
        ctx.fillText(String(i + 1), 44, y);
        ctx.fillStyle = "#ffffff";
        ctx.font = `600 17px ${FONT}`;
        ctx.fillText(clipText(ctx, a.name, W - 88 - 32 - 90), 76, y);
        ctx.fillStyle = "rgba(255,255,255,.45)";
        ctx.font = `400 12px ${FONT}`;
        ctx.textAlign = "right";
        ctx.fillText(`${a.count} 次`, W - 44, y);
        ctx.textAlign = "left";
    });

    // 底部
    ctx.fillStyle = "rgba(255,255,255,.32)";
    ctx.font = `400 12px ${FONT}`;
    const foot = `Rashford · 生成于 ${now.getFullYear()}.${md(now)}`;
    ctx.fillText(foot, W / 2 - ctx.measureText(foot).width / 2, H - 40);
}
