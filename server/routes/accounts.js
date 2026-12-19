/**
 * 多用户账号接口
 * POST /api/register  注册（用户名+密码），成功即登录
 * POST /api/login     登录（兼容旧版单口令模式）
 * POST /api/logout    退出
 * GET  /api/me        当前用户信息
 *
 * 会话：无状态 HMAC 签名 Cookie（secret 持久化在 data/secret.key）
 * 密码：node:crypto scrypt + 随机盐
 */

'use strict';

const { Router } = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');

const SESSION_SECONDS = 7 * 24 * 60 * 60; // 7 天
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');

/* ---------- 会话密钥 ---------- */
let SECRET = null;
function getSecret() {
  if (SECRET) return SECRET;
  const keyFile = path.join(DATA_DIR, 'secret.key');
  try {
    SECRET = fs.readFileSync(keyFile, 'utf8').trim();
    if (SECRET) return SECRET;
  } catch { /* 首次生成 */ }
  SECRET = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(keyFile, SECRET);
  } catch (e) {
    console.error('[accounts] secret.key 写入失败（重启后会话失效）:', e.message);
  }
  return SECRET;
}

/* ---------- 会话签名 ---------- */
function sign(payload) {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
}

function makeSessionToken(userId) {
  const body = Buffer.from(JSON.stringify({ u: userId, e: Date.now() + SESSION_SECONDS * 1000 })).toString('base64url');
  return `${body}.${sign(body)}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expect = sign(body);
  try {
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.u || Date.now() > payload.e) return null;
    return payload.u;
  } catch {
    return null;
  }
}

/* ---------- 密码哈希 ---------- */
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function setSessionCookie(res, req, userId) {
  const parts = [
    `session=${makeSessionToken(userId)}`,
    `Max-Age=${SESSION_SECONDS}`,
    'Path=/',
    'SameSite=Lax',
    'HttpOnly',
  ];
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function validUsername(name) {
  return typeof name === 'string' && /^[\w\u4e00-\u9fa5-]{2,20}$/.test(name);
}

function validPassword(pwd) {
  return typeof pwd === 'string' && pwd.length >= 6 && pwd.length <= 64;
}

/**
 * @param {string|null} legacyPassword 旧版单口令（PASSWORD 环境变量），可为空
 */
module.exports = function createAccountsRouter(legacyPassword) {
  const router = Router();

  // 注册
  router.post('/register', (req, res) => {
    const { username, password } = req.body || {};
    if (!validUsername(username)) {
      return res.status(400).json({ success: false, message: '用户名需为 2-20 位字母、数字、下划线或中文' });
    }
    if (!validPassword(password)) {
      return res.status(400).json({ success: false, message: '密码至少 6 位' });
    }
    if (db.findUser(username)) {
      return res.status(409).json({ success: false, message: '用户名已被占用' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const user = db.createUser(username, hashPassword(password, salt), salt);
    setSessionCookie(res, req, user.id);
    console.log(`[accounts] 新用户注册: ${username} (id=${user.id})`);
    res.json({ success: true, username: user.username, id: user.id });
  });

  // 登录（兼容旧版：body 只有 password 且匹配 PASSWORD 环境变量 → 站长账号）
  router.post('/login', (req, res) => {
    const { username, password } = req.body || {};

    if (!username && legacyPassword && password === legacyPassword) {
      const owner = db.findUser('站长') || db.createUser('站长', hashPassword(legacyPassword + '@legacy', 'legacy-salt'), 'legacy-salt');
      setSessionCookie(res, req, owner.id);
      return res.json({ success: true, username: owner.username, id: owner.id });
    }

    if (!validUsername(username) || !password) {
      return res.status(400).json({ success: false, message: '请输入用户名和密码' });
    }
    const user = db.findUser(username);
    if (!user) {
      return res.status(401).json({ success: false, message: '用户名或密码错误' });
    }
    const check = hashPassword(password, user.salt);
    const a = Buffer.from(check);
    const b = Buffer.from(user.pass_hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ success: false, message: '用户名或密码错误' });
    }
    setSessionCookie(res, req, user.id);
    res.json({ success: true, username: user.username, id: user.id });
  });

  // 退出
  router.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', [
      'session=; Max-Age=0; Path=/; SameSite=Lax',
      'rf_guest=; Max-Age=0; Path=/; SameSite=Lax',
      'rf_gid=; Max-Age=0; Path=/; SameSite=Lax',
    ]);
    res.json({ success: true });
  });

  // 当前用户
  router.get('/me', (req, res) => {
    const userId = verifySessionToken(req.cookies && req.cookies.session);
    if (!userId) {
      const guest = process.env.ALLOW_GUEST === '1' && req.cookies && req.cookies.rf_guest === '1';
      return res.json({ logged: false, guest });
    }
    const user = db.findUserById(userId);
    if (!user) {
      const guest = process.env.ALLOW_GUEST === '1' && req.cookies && req.cookies.rf_guest === '1';
      return res.json({ logged: false, guest });
    }
    res.json({ logged: true, username: user.username, id: user.id });
  });

  // 修改密码（需已登录，校验当前密码）
  router.post('/change-password', (req, res) => {
    const userId = verifySessionToken(req.cookies && req.cookies.session);
    if (!userId) return res.status(401).json({ success: false, message: '请先登录' });
    const basic = db.findUserById(userId);
    if (!basic) return res.status(401).json({ success: false, message: '账号不存在' });
    const full = db.findUser(basic.username);
    if (!full) return res.status(401).json({ success: false, message: '账号不存在' });

    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: '请填写当前密码和新密码' });
    }
    if (!validPassword(newPassword)) {
      return res.status(400).json({ success: false, message: '新密码需为 6-64 位' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ success: false, message: '新密码不能与当前密码相同' });
    }
    const check = hashPassword(currentPassword, full.salt);
    const a = Buffer.from(check);
    const b = Buffer.from(full.pass_hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ success: false, message: '当前密码不正确' });
    }
    const newSalt = crypto.randomBytes(16).toString('hex');
    db.updateUserPassword(userId, hashPassword(newPassword, newSalt), newSalt);
    setSessionCookie(res, req, userId); // 保持当前登录状态
    console.log(`[accounts] 用户修改密码: ${full.username} (id=${userId})`);
    res.json({ success: true, message: '密码修改成功' });
  });

  return router;
};

module.exports.verifySessionToken = verifySessionToken;
