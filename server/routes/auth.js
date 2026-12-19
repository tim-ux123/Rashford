/**
 * 认证中间件（多用户版）
 *
 * 模式：
 *   - 设置了 PASSWORD 环境变量 → 门禁模式：必须登录（或旧版口令 cookie，归入站长账号）
 *   - 未设置 PASSWORD          → 开放模式：游客可直接使用（共享数据），登录者拥有独立数据
 *
 * 通过后在 req.user 挂载 { id, username }，storage 路由据此隔离数据。
 */

const db = require('../db');
const { verifySessionToken } = require('./accounts');

const PUBLIC_PATH_PATTERNS = [
  /^\/login(?:\/|$)/,
  /^\/api\/login(?:\/|$)/,
  /^\/api\/register(?:\/|$)/,
  /^\/api\/logout(?:\/|$)/,
  /^\/api\/me(?:\/|$)/,
];

const PUBLIC_FILE_EXTENSIONS = new Set([
  '.css', '.js', '.png', '.svg', '.jpg', '.jpeg',
  '.gif', '.webp', '.ico', '.txt', '.map', '.json',
  '.woff', '.woff2',
]);

function hasPublicExtension(pathname) {
  const lastDotIndex = pathname.lastIndexOf('.');
  if (lastDotIndex === -1) return false;
  return PUBLIC_FILE_EXTENSIONS.has(pathname.slice(lastDotIndex).toLowerCase());
}

function isPublicPath(pathname) {
  return (
    PUBLIC_PATH_PATTERNS.some(pattern => pattern.test(pathname)) ||
    hasPublicExtension(pathname)
  );
}

/**
 * @param {string|null} password - 来自环境变量 PASSWORD
 * @returns {import('express').RequestHandler}
 */
module.exports = function createAuthMiddleware(password) {
  return (req, res, next) => {
    if (isPublicPath(req.path)) return next();

    // 1. 有效会话 → 对应用户
    const userId = verifySessionToken(req.cookies && req.cookies.session);
    if (userId) {
      const user = db.findUserById(userId);
      if (user) {
        req.user = { id: user.id, username: user.username };
        return next();
      }
    }

    // 2. 旧版口令 cookie（btoa(PASSWORD)）→ 站长账号（用户 1）
    if (typeof password === 'string') {
      const cookieAuth = req.cookies && req.cookies.auth;
      const expected = Buffer.from(password).toString('base64');
      if (cookieAuth && cookieAuth === expected) {
        req.user = { id: 1, username: '站长' };
        return next();
      }
    }

    // 3. 游客模式：显式开启 ALLOW_GUEST=1 且已通过 /guest 入口进入（携带游客 cookie）
    //    每个游客按随机 gid 隔离数据空间（uguest_xxx:），互不影响
    if (typeof password !== 'string' && process.env.ALLOW_GUEST === '1' && req.cookies && req.cookies.rf_guest === '1') {
      const gid = req.cookies.rf_gid && /^[a-f0-9]{16,32}$/.test(req.cookies.rf_gid) ? req.cookies.rf_gid : 'shared';
      req.user = { id: `guest_${gid}`, username: '游客' };
      return next();
    }

    // 4. 门禁模式未登录
    if (req.path.startsWith('/proxy') || req.path.startsWith('/api/') || req.path.startsWith('/palette') || req.path.startsWith('/stream')) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Login required' });
    }
    return res.redirect(302, '/login');
  };
};
