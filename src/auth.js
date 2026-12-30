import crypto from 'node:crypto';
import { randomToken } from './util.js';

export const SESSION_COOKIE = 'kaiqu_sid';

/** 按实例 ID 生成独立 Cookie 名，避免同机多端口 / Open WebUI 等本地服务 Cookie 串扰。 */
export function sessionCookieName(instanceId = '') {
  const safe = String(instanceId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  return safe ? `${SESSION_COOKIE}_${safe}` : SESSION_COOKIE;
}

/** 生成 scrypt 密码哈希：scrypt$<salt>$<hash> */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/**
 * 首次启动初始化管理员密码：
 * - 显式配置了 ADMIN_PASSWORD 环境变量时直接写入（兼容 Docker / .env / 自动化测试）
 * - 未配置 ADMIN_PASSWORD 时留空，首次打开管理后台可在浏览器里直接设置密码（无需编辑 .env）
 */
export function initAdminPassword(store, config, now = Date.now()) {
  if (!store.getAdmin() && config.adminPasswordProvided) {
    store.setAdminPassword(hashPassword(config.adminPassword), now);
  }
}

export function createAdminSession(store, config, now = Date.now()) {
  const token = randomToken(32);
  store.createAdminSession(token, now, now + config.sessionTtlMs);
  return { token, expiresAt: now + config.sessionTtlMs };
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function getSessionToken(req, instanceId = '') {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[sessionCookieName(instanceId)] || null;
}

export function sessionCookie(token, config, secure = false, instanceId = '') {
  const name = sessionCookieName(instanceId);
  const maxAge = Math.floor(config.sessionTtlMs / 1000);
  return `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(instanceId = '') {
  const name = sessionCookieName(instanceId);
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
