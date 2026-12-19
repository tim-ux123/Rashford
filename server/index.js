/**
 * Solara 独立 Node.js 服务器
 * 替代 wrangler pages dev，完全不依赖 Cloudflare/Wrangler
 *
 * 路由结构（与 Cloudflare Pages Functions 完全一致）：
 *   GET  /              → index.html（需要认证）
 *   GET  /login         → login.html（公开）
 *   POST /api/login     → 登录
 *   GET/POST/DELETE /api/storage → 数据持久化（SQLite）
 *   GET  /proxy         → 音乐 API 代理（带内存缓存）
 *   GET  /palette       → 专辑封面调色板分析（带内存缓存）
 *   *                   → 静态文件（css/, js/, favicon 等）
 */

'use strict';

const express     = require('express');
const cookieParser = require('cookie-parser');
const path        = require('path');
const fs          = require('fs');
const crypto      = require('node:crypto');
const { Readable } = require('node:stream');

const createAuthMiddleware  = require('./routes/auth');
const createAccountsRouter  = require('./routes/accounts');
const createStorageRouter   = require('./routes/storage');
const createProxyRouter     = require('./routes/proxy');
const createPaletteRouter   = require('./routes/palette');

const PORT     = parseInt(process.env.PORT  || '8787', 10);
const HOST     = process.env.HOST || '0.0.0.0';
const PASSWORD = process.env.PASSWORD || null;
const ROOT_DIR = path.join(__dirname, '..');  // 项目根目录（index.html, css/, js/ 等）

const app = express();

// ─── 进程级兜底：任何漏网的流/网络异常只记日志，不让播放服务整体退出 ──────────
process.on('uncaughtException', (err) => {
  console.error('[Server] uncaughtException:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[Server] unhandledRejection:', err && err.stack ? err.stack : err);
});

// ─── 基础中间件 ────────────────────────────────────────────────────────────────
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

// ─── 公开路由（在认证中间件之前）──────────────────────────────────────────────

// 账号体系：注册/登录/退出/当前用户（auth 中间件也配了公开路径白名单，双保险）
app.use('/api', createAccountsRouter(PASSWORD));

// GET /login → 提供 login.html
app.get('/login', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'login.html'));
});

// GET /api/public-url → 当前公网隧道地址（守护脚本写入 data/public-url.txt，登录页展示与复制）
app.get('/api/public-url', (req, res) => {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'data', 'public-url.txt'), 'utf8').trim();
    const match = raw.match(/https?:\/\/[^\s"']+/);
    res.json({ url: match ? match[0] : '' });
  } catch (_) {
    res.json({ url: '' });
  }
});

// GET /guest → 游客模式入口（需开启 ALLOW_GUEST=1）：分配独立游客空间后进入播放器
app.get('/guest', (req, res) => {
  if (process.env.ALLOW_GUEST !== '1') return res.redirect(302, '/login');
  let gid = req.cookies && req.cookies.rf_gid;
  if (!gid || !/^[a-f0-9]{16,32}$/.test(gid)) {
    gid = crypto.randomBytes(10).toString('hex');
  }
  const maxAge = 7 * 24 * 3600 * 1000;
  res.cookie('rf_guest', '1', { httpOnly: true, sameSite: 'lax', maxAge });
  res.cookie('rf_gid', gid, { httpOnly: true, sameSite: 'lax', maxAge });
  res.redirect(302, '/');
});

// ─── 认证中间件（公开路径会被自动跳过，见 routes/auth.js）───────────────────
app.use(createAuthMiddleware(PASSWORD));

// ─── 受保护的 API 路由 ──────────────────────────────────────────────────────────
app.use('/api/storage', createStorageRouter());
app.use('/proxy',       createProxyRouter());
app.use('/palette',     createPaletteRouter());

// ─── 音频流同源代理（转发到 solara-relay /stream；内网穿透场景必需）────────────
const RELAY_URL = process.env.RELAY_URL || 'http://127.0.0.1:8788';
app.get('/stream', async (req, res) => {
  try {
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await fetch(`${RELAY_URL}/stream?${new URLSearchParams(req.query).toString()}`, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      const err = await upstream.text().catch(() => '');
      res.status(502).send('relay stream failed: ' + err.slice(0, 200));
      return;
    }
    res.status(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    const body = Readable.fromWeb(upstream.body);
    // 上游流可能中途断开（relay 重启/客户端取消）：必须兜住 error，否则未捕获异常会打挂整个服务
    body.on('error', () => {
      try { res.destroy(); } catch (_) {}
    });
    res.on('close', () => {
      try { body.destroy(); } catch (_) {}
    });
    body.pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).send('relay unreachable: ' + e.message);
    else { try { res.destroy(); } catch (_) {} }
  }
});

// ─── 预热代理（转发到 relay /warm：服务端提前整曲下载入缓存，切歌秒开）──────
app.get('/warm', async (req, res) => {
  try {
    const upstream = await fetch(`${RELAY_URL}/warm?${new URLSearchParams(req.query).toString()}`);
    const text = await upstream.text();
    res.status(upstream.ok ? 200 : 502).type('json').send(text.slice(0, 500));
  } catch (e) {
    res.status(502).json({ ok: false, error: e.message });
  }
});

// ─── 静态文件服务（css/, js/, favicon.png 等）──────────────────────────────────
app.use(express.static(ROOT_DIR, {
  index: false,          // 不自动提供 index.html（由认证中间件控制）
  dotfiles: 'ignore',    // 拒绝访问 .env, .git 等隐藏文件
  // 前端更新频繁：用 no-cache（协商缓存）替代 no-store，刷新仍保证拿到最新内容，
  // 但未变更的 JS/CSS 走 304 空响应，避免每次刷新重传全部资源
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  },
}));

// ─── 主页（index.html，需要已通过认证中间件）──────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

// ─── 404 兜底 ──────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).send('Not Found');
});

// ─── 启动 ──────────────────────────────────────────────────────────────────────
app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🌟 Solara Standalone Server');
  console.log('  ─────────────────────────────────────');
  console.log(`  Ready on http://${HOST}:${PORT}`);
  console.log(`  Password: ${PASSWORD ? '✓ configured' : '✗ not set (open access)'}`);
  console.log('  ─────────────────────────────────────');
  console.log('');
});
