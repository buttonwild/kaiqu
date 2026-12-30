import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import { clearSessionCookie, createAdminSession, getSessionToken, hashPassword, sessionCookie, verifyPassword } from '../auth.js';
import { EDITABLE_TEMPLATES, TEMPLATE_LABELS, renderTemplate } from '../templates.js';
import {
  agentRuntimeLabel,
  buildAgentRuntime,
  discoverLocalTools,
  inspectProjectDir,
  normalizeAgentInput,
  resolveCliSandbox,
  serializeAgentForAdmin
} from '../agents/index.js';
import { clampInt, dayKey, newId, randomCode, startOfDay } from '../util.js';
import { sanitizeError } from '../redact.js';
import { resolveWatermarkTag } from '../watermark.js';
import { listSubdirectories, localLanIps, readPublicAsset, readPublicAssetBuffer } from '../runtime.js';
import { DEFAULT_PORT } from '../config.js';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function createLimiter({ max, windowMs }) {
  const buckets = new Map();
  return {
    hit(key, now = Date.now()) {
      const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) {
        buckets.set(key, arr);
        return false;
      }
      arr.push(now);
      buckets.set(key, arr);
      return true;
    },
    reset(key) {
      buckets.delete(key);
    }
  };
}

const ROLES = new Set(['member', 'vip', 'staff']);

function publicBotAccount(acc) {
  if (!acc) return null;
  return {
    userId: acc.userId,
    wechatUserId: acc.wechatUserId,
    ilinkBotId: acc.ilinkBotId,
    status: acc.status,
    connected: (acc.status === 'connected' && !!acc.token) || acc.status === 'mock',
    connectedAt: acc.connectedAt,
    lastPollAt: acc.lastPollAt,
    lastError: acc.lastError
  };
}

export function createWebApp({ store, config, channel, gateway, logger = console, onShutdown = null, bootNonce = '' }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '256kb' }));
  const instanceId = store.getSetting('instance_id', '');
  function audit(entry) {
    store.addLog(entry);
  }
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-KaiQu-App', 'kaiqu');
    // 实例标识随响应头下发：接口被抓包/截图/搬运后可定位来源部署
    if (instanceId) res.setHeader('X-Claw-Instance', instanceId);
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const loginLimiter = createLimiter({ max: 8, windowMs: 10 * 60 * 1000 });
  const connectLimiter = createLimiter({ max: 30, windowMs: 10 * 60 * 1000 });
  // 邀请信息查询：防批量扫邀请码；连接状态轮询：落地页每 1.5s 轮询一次，留足多标签页余量
  const inviteLookupLimiter = createLimiter({ max: 120, windowMs: 10 * 60 * 1000 });
  const sessionStatusLimiter = createLimiter({ max: 1200, windowMs: 10 * 60 * 1000 });
  const publicDir = path.join(config.rootDir, 'src', 'web', 'public');

  // ------------------------------------------------------------------ helpers
  function renderSetting(key, vars = {}) {
    const settings = store.getSettings();
    return renderTemplate(settings[key] ?? '', { bot: settings.bot_name || 'AI 助手', ...vars });
  }

  async function notifyTemplate(user, key, vars = {}) {
    if (!user?.wechatUserId) return false;
    const text = renderSetting(key, { name: user.displayName, ...vars });
    if (!text.trim()) return false;
    const result = await channel.notify(user.wechatUserId, text, { userId: user.id });
    if (result.delivered) {
      store.addMessage({
        userId: user.id,
        wechatUserId: user.wechatUserId,
        direction: 'out',
        content: text,
        kind: 'platform',
        createdAt: Date.now()
      });
      return true;
    }
    return false;
  }

  function serializeInvite(inv, now = Date.now()) {
    const joinUrl = `${config.publicUrl}/join?invite=${inv.code}`;
    const expired = !!inv.expiresAt && inv.expiresAt <= now;
    const usedUp = inv.maxUses > 0 && inv.usedCount >= inv.maxUses;
    return {
      ...inv,
      joinUrl,
      expired,
      usedUp,
      usable: inv.status === 'active' && !expired && !usedUp
    };
  }

  function requireAdmin(req, res, next) {
    const token = getSessionToken(req, instanceId);
    if (!token || !store.hasAdminSession(token, Date.now())) {
      return res.status(401).json({ error: '未登录或登录已过期' });
    }
    req.adminToken = token;
    next();
  }

  function csrfGuard(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Requested-With') !== 'claw-admin') {
      return res.status(403).json({ error: '请求校验失败，请刷新页面后重试' });
    }
    next();
  }

  // ------------------------------------------------------------------ 管理员登录与首次初始化
  app.get('/api/auth/status', (req, res) => {
    res.json({ initialized: !!store.getAdmin(), packaged: !!config.packaged });
  });

  app.post('/api/auth/setup', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!loginLimiter.hit(ip)) throw httpError(429, '操作过于频繁，请 10 分钟后再试');
    if (store.getAdmin()) throw httpError(409, '管理员密码已设置，请直接登录');
    const password = String(req.body?.password ?? '');
    if (password.length < 6) throw httpError(400, '管理员密码至少需要 6 位');
    if (password.length > 128) throw httpError(400, '管理员密码过长');
    store.setAdminPassword(hashPassword(password), Date.now());
    loginLimiter.reset(ip);
    const session = createAdminSession(store, config);
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.setHeader('Set-Cookie', sessionCookie(session.token, config, secure, instanceId));
    audit({ actor: 'admin', action: 'auth.setup', detail: `首次设置管理员密码（IP ${ip}）` });
    res.json({ ok: true, expiresAt: session.expiresAt });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!loginLimiter.hit(ip)) throw httpError(429, '尝试次数过多，请 10 分钟后再试');
    const password = String(req.body?.password ?? '');
    const admin = store.getAdmin();
    if (!admin) throw httpError(409, '尚未设置管理员密码，请先完成初始化设置');
    if (!verifyPassword(password, admin.password_hash)) throw httpError(401, '密码不正确');
    loginLimiter.reset(ip);
    const session = createAdminSession(store, config);
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.setHeader('Set-Cookie', sessionCookie(session.token, config, secure, instanceId));
    audit({ actor: 'admin', action: 'admin.login', detail: `IP ${ip}` });
    res.json({ ok: true, expiresAt: session.expiresAt });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = getSessionToken(req, instanceId);
    if (token) store.deleteAdminSession(token);
    res.setHeader('Set-Cookie', clearSessionCookie(instanceId));
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ 邀请落地页：扫码开启个人 ClawBot（公开）
  app.get('/api/join/invites/:code', (req, res) => {
    if (!/^[A-Za-z0-9]{4,40}$/.test(req.params.code)) throw httpError(404, '邀请链接无效');
    const ip = req.ip || 'unknown';
    if (!inviteLookupLimiter.hit(ip)) throw httpError(429, '请求过于频繁，请稍后再试');
    const now = Date.now();
    const invite = store.getInviteByCode(req.params.code);
    if (!invite) throw httpError(404, '邀请链接无效');
    const expired = !!invite.expiresAt && invite.expiresAt <= now;
    const usedUp = invite.maxUses > 0 && invite.usedCount >= invite.maxUses;
    let reason = null;
    if (invite.status !== 'active') reason = 'revoked';
    else if (expired) reason = 'expired';
    else if (usedUp) reason = 'used_up';
    res.json({
      title: invite.title,
      note: invite.note,
      autoApprove: invite.autoApprove,
      expiresAt: invite.expiresAt,
      usable: !reason,
      reason,
      mode: channel.mode,
      botName: store.getSetting('bot_name', 'AI 助手')
    });
  });

  app.post('/api/join/:code/connect', async (req, res) => {
    if (!/^[A-Za-z0-9]{4,40}$/.test(req.params.code)) throw httpError(404, '邀请链接无效');
    const ip = req.ip || 'unknown';
    if (!connectLimiter.hit(ip)) throw httpError(429, '操作过于频繁，请稍后再试');
    const now = Date.now();
    const invite = store.getInviteByCode(req.params.code);
    if (!invite) throw httpError(404, '邀请链接无效');
    if (invite.status !== 'active') throw httpError(410, '邀请链接已作废，请联系管理员重新获取');
    if (invite.expiresAt && invite.expiresAt <= now) throw httpError(410, '邀请链接已过期，请联系管理员重新获取');
    if (invite.maxUses > 0 && invite.usedCount >= invite.maxUses) throw httpError(410, '邀请名额已用完，请联系管理员');

    const session = await channel.startUserConnect(invite);
    res.json(session);
  });

  app.get('/api/join/sessions/:id', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const ip = req.ip || 'unknown';
    if (!sessionStatusLimiter.hit(ip)) throw httpError(429, '请求过于频繁，请稍后再试');
    const session = channel.getConnectSession(req.params.id);
    if (!session) throw httpError(404, '连接会话不存在或已过期');
    res.json(session);
  });

  app.post('/api/join/sessions/:id/verify', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const ip = req.ip || 'unknown';
    if (!connectLimiter.hit(ip)) throw httpError(429, '操作过于频繁，请稍后再试');
    try {
      const session = channel.submitConnectVerifyCode(req.params.id, req.body?.code);
      res.json(session);
    } catch (err) {
      if (err.status) throw httpError(err.status, err.message);
      throw err;
    }
  });

  app.post('/api/join/sessions/:id/cancel', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const session = channel.cancelConnectSession(req.params.id);
    if (!session) throw httpError(404, '连接会话不存在');
    res.json(session);
  });

  app.post('/api/join/sessions/:id/mock-confirm', async (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const ip = req.ip || 'unknown';
    if (!connectLimiter.hit(ip)) throw httpError(429, '操作过于频繁，请稍后再试');
    try {
      const session = await channel.mockConfirmConnect(req.params.id, req.body?.wechatUserId);
      res.json(session);
    } catch (err) {
      if (err.status) throw httpError(err.status, err.message);
      throw err;
    }
  });

  // ------------------------------------------------------------------ 管理端 API
  const admin = express.Router();
  admin.use(requireAdmin);
  admin.use(csrfGuard);

  admin.get('/auth/me', (req, res) => {
    res.json({ ok: true, usingDefaultPassword: config.adminUsingDefaultPassword, packaged: !!config.packaged });
  });

  admin.post('/auth/password', (req, res) => {
    const oldPassword = String(req.body?.oldPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    const adminRow = store.getAdmin();
    if (!adminRow || !verifyPassword(oldPassword, adminRow.password_hash)) throw httpError(400, '当前密码不正确');
    if (newPassword.length < 8) throw httpError(400, '新密码至少需要 8 位');
    store.setAdminPassword(hashPassword(newPassword), Date.now());
    audit({ actor: 'admin', action: 'auth.password', detail: '管理员修改了登录密码' });
    res.json({ ok: true });
  });

  admin.get('/overview', (req, res) => {
    const now = Date.now();
    const todayStart = startOfDay(now);
    const counts = store.countUsersByStatus();

    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - 6);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(weekStart);
      d.setDate(d.getDate() + i);
      const start = d.getTime();
      days.push({ date: dayKey(start), label: `${d.getMonth() + 1}/${d.getDate()}`, in: 0, out: 0 });
    }
    const byDate = new Map(days.map((d) => [d.date, d]));
    let todayMessages = 0;
    for (const row of store.messageStatsSince(weekStart.getTime())) {
      const bucket = byDate.get(dayKey(row.createdAt));
      if (!bucket) continue;
      if (row.direction === 'in') bucket.in += 1;
      else if (row.direction === 'out') bucket.out += 1;
      if (row.createdAt >= todayStart && (row.direction === 'in' || row.direction === 'out')) todayMessages += 1;
    }

    res.json({
      stats: {
        totalUsers: counts.total,
        activeUsers: counts.active,
        pendingUsers: counts.pending,
        revokedUsers: counts.revoked,
        usableInvites: store.countUsableInvites(now),
        todayMessages,
        todayNewUsers: store.countUsersSince(todayStart)
      },
      bot: channel.status(),
      instance: {
        id: instanceId,
        label: store.getSetting('instance_label', ''),
        watermarkTag: resolveWatermarkTag(store),
        watermarkEnabled: Boolean(config.watermarkEnabled)
      },
      daily: days,
      recentUsers: store.listUsers({}).slice(0, 6),
      recentLogs: store.listLogs({ limit: 8 })
    });
  });

  // ---- 用户管理
  admin.get('/users', (req, res) => {
    const status = ['all', 'active', 'pending', 'revoked'].includes(req.query.status) ? req.query.status : 'all';
    const q = String(req.query.q || '').slice(0, 80);
    const accounts = new Map(store.listBotAccounts().map((a) => [a.userId, publicBotAccount(a)]));
    const items = store.listUsers({ status, q }).map((u) => ({
      ...u,
      bot: accounts.get(u.id) || null
    }));
    res.json({ items, counts: store.countUsersByStatus() });
  });

  admin.get('/users/:id', (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    const bot = publicBotAccount(store.getBotAccount(user.id));
    res.json({ user, bot, messages: store.listMessagesByUser(user.id, 100) });
  });

  admin.patch('/users/:id', (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    const patch = {};
    if (req.body.displayName !== undefined) {
      const name = String(req.body.displayName).trim();
      if (name.length < 1 || name.length > 40) throw httpError(400, '昵称长度需在 1–40 个字符之间');
      patch.displayName = name;
    }
    if (req.body.role !== undefined) {
      if (!ROLES.has(req.body.role)) throw httpError(400, '角色不合法');
      patch.role = req.body.role;
    }
    if (req.body.note !== undefined) {
      const note = String(req.body.note).trim();
      if (note.length > 200) throw httpError(400, '备注不能超过 200 个字符');
      patch.note = note;
    }
    if (!Object.keys(patch).length) throw httpError(400, '没有需要修改的内容');
    const updated = store.updateUser(user.id, patch);
    const fieldLabels = { displayName: '昵称', role: '角色', note: '备注' };
    audit({
      actor: 'admin',
      action: 'user.update',
      target: user.id,
      detail: `修改「${user.displayName}」的资料：${Object.keys(patch).map((k) => fieldLabels[k] || k).join('、')}`
    });
    res.json({ user: updated });
  });

  admin.post('/users/:id/approve', async (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    if (user.status === 'active') throw httpError(409, '该用户已是授权状态');
    const now = Date.now();
    const updated = store.updateUser(user.id, { status: 'active', approvedAt: now, revokedAt: null });
    audit({ actor: 'admin', action: 'user.approve', target: user.id, detail: `通过用户「${user.displayName}」的访问申请` });
    gateway?.webhook?.emit?.('user.approved', { userId: updated.id, wechatUserId: updated.wechatUserId });
    const notified = await notifyTemplate(updated, 'msg_approved');
    res.json({ user: store.getUser(user.id), notified });
  });

  admin.post('/users/:id/revoke', async (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    if (user.status === 'revoked') throw httpError(409, '该用户已被移除访问权限');
    const reason = String(req.body?.reason ?? '').trim().slice(0, 200);
    const now = Date.now();
    const updated = store.updateUser(user.id, { status: 'revoked', revokedAt: now });
    audit({
      actor: 'admin',
      action: 'user.revoke',
      target: user.id,
      detail: `移除「${user.displayName}」的访问权限${reason ? `，原因：${reason}` : ''}`
    });
    gateway?.webhook?.emit?.('user.revoked', { userId: updated.id, wechatUserId: updated.wechatUserId, reason });
    const notified = await notifyTemplate(updated, 'msg_revoked');
    res.json({ user: store.getUser(user.id), notified });
  });

  admin.post('/users/:id/restore', async (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    if (user.status !== 'revoked') throw httpError(409, '只有已移除权限的用户可以恢复');
    const now = Date.now();
    const updated = store.updateUser(user.id, { status: 'active', revokedAt: null, approvedAt: user.approvedAt || now });
    audit({ actor: 'admin', action: 'user.restore', target: user.id, detail: `恢复「${user.displayName}」的访问权限` });
    gateway?.webhook?.emit?.('user.restored', { userId: updated.id, wechatUserId: updated.wechatUserId });
    const notified = await notifyTemplate(updated, 'msg_restored');
    res.json({ user: store.getUser(user.id), notified });
  });

  admin.post('/users/:id/disconnect', async (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    await channel.disconnectUser(user.id);
    res.json({
      user: store.getUser(user.id),
      bot: publicBotAccount(store.getBotAccount(user.id)),
      status: channel.status()
    });
  });

  admin.delete('/users/:id', (req, res) => {
    const user = store.getUser(req.params.id);
    if (!user) throw httpError(404, '用户不存在');
    if (user.status === 'active') throw httpError(409, '请先移除该用户的访问权限，再删除记录');
    channel.stopUserPoll(user.id);
    store.deleteUser(user.id);
    audit({ actor: 'admin', action: 'user.delete', target: user.id, detail: `删除用户「${user.displayName}」及其会话与通道记录` });
    res.json({ ok: true });
  });

  // ---- 扫码接入：直接向微信申请一次性官方 ClawBot 二维码（零公网地址依赖，超时提示重扫）
  admin.get('/connect/sessions', (req, res) => {
    res.json({ mode: channel.mode, items: channel.listConnectSessions({ limit: 20 }) });
  });

  admin.post('/connect/qr', async (req, res) => {
    const label = String(req.body?.label ?? '').trim().slice(0, 40);
    const autoApprove = req.body?.autoApprove !== false;
    const session = await channel.startDirectConnect({ label, autoApprove });
    audit({
      actor: 'admin',
      action: 'qr.create',
      target: session.sessionId,
      detail: `生成微信 ClawBot 扫码二维码${label ? `（备注：${label}）` : ''}，${autoApprove ? '自动通过' : '需人工审核'}`
    });
    res.json({ session });
  });

  admin.get('/connect/sessions/:id', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const session = channel.getConnectSession(req.params.id);
    if (!session) throw httpError(404, '连接会话不存在或已清理');
    res.json({ session });
  });

  admin.post('/connect/sessions/:id/verify', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    try {
      const session = channel.submitConnectVerifyCode(req.params.id, req.body?.code);
      res.json({ session });
    } catch (err) {
      if (err.status) throw httpError(err.status, err.message);
      throw err;
    }
  });

  admin.post('/connect/sessions/:id/cancel', (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    const session = channel.cancelConnectSession(req.params.id);
    if (!session) throw httpError(404, '连接会话不存在');
    res.json({ session });
  });

  admin.post('/connect/sessions/:id/mock-confirm', async (req, res) => {
    if (!/^cn_[A-Za-z0-9_-]{6,40}$/.test(req.params.id)) throw httpError(404, '连接会话不存在');
    try {
      const session = await channel.mockConfirmConnect(req.params.id, req.body?.wechatUserId);
      res.json({ session });
    } catch (err) {
      if (err.status) throw httpError(err.status, err.message);
      throw err;
    }
  });

  // ---- 邀请管理（保留兼容）
  admin.get('/invites', (req, res) => {
    const now = Date.now();
    res.json({ items: store.listInvites().map((inv) => serializeInvite(inv, now)) });
  });

  admin.post('/invites', (req, res) => {
    const title = String(req.body?.title ?? '').trim();
    if (title.length < 1 || title.length > 40) throw httpError(400, '邀请名称长度需在 1–40 个字符之间');
    const note = String(req.body?.note ?? '').trim().slice(0, 120);
    const maxUses = clampInt(req.body?.maxUses, 0, 100000, 0);
    const expiresInHours = clampInt(req.body?.expiresInHours, 0, 24 * 365, 0);
    const autoApprove = req.body?.autoApprove !== false;
    const now = Date.now();
    let code = randomCode(10);
    for (let i = 0; i < 10 && store.getInviteByCode(code); i++) code = randomCode(10);
    const invite = store.createInvite({
      id: newId('inv'),
      code,
      title,
      note,
      maxUses,
      autoApprove,
      expiresAt: expiresInHours > 0 ? now + expiresInHours * 3600 * 1000 : null,
      createdAt: now
    });
    audit({
      actor: 'admin',
      action: 'invite.create',
      target: invite.id,
      detail: `创建邀请「${title}」，${maxUses === 0 ? '不限次数' : `限 ${maxUses} 人`}，${autoApprove ? '自动通过' : '需人工审核'}`
    });
    res.json({ invite: serializeInvite(invite, now) });
  });

  admin.post('/invites/:id/revoke', (req, res) => {
    const invite = store.getInvite(req.params.id);
    if (!invite) throw httpError(404, '邀请不存在');
    if (invite.status === 'revoked') throw httpError(409, '该邀请已作废');
    store.updateInviteStatus(invite.id, 'revoked');
    audit({ actor: 'admin', action: 'invite.revoke', target: invite.id, detail: `作废邀请「${invite.title}」` });
    res.json({ invite: serializeInvite(store.getInvite(invite.id)) });
  });

  admin.delete('/invites/:id', (req, res) => {
    const invite = store.getInvite(req.params.id);
    if (!invite) throw httpError(404, '邀请不存在');
    store.deleteInvite(invite.id);
    audit({ actor: 'admin', action: 'invite.delete', target: invite.id, detail: `删除邀请「${invite.title}」` });
    res.json({ ok: true });
  });

  admin.get('/invites/:id/qr', async (req, res) => {
    const invite = store.getInvite(req.params.id);
    if (!invite) throw httpError(404, '邀请不存在');
    const joinUrl = `${config.publicUrl}/join?invite=${invite.code}`;
    const dataUrl = await QRCode.toDataURL(joinUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 560,
      color: { dark: '#0B1F17', light: '#FFFFFF' }
    });
    res.json({ dataUrl, joinUrl });
  });

  // ---- 业务智能体（HTTP 接口 / 本地 CLI 工具 / 自定义 Agent 命令）
  admin.get('/agents/discover', (req, res) => {
    res.json(discoverLocalTools());
  });

  admin.get('/agents/inspect-project', (req, res) => {
    res.json(inspectProjectDir(req.query.dir));
  });

  admin.get('/fs/dirs', (req, res) => {
    res.json(listSubdirectories(req.query.dir));
  });

  admin.get('/agents', (req, res) => {
    res.json({ items: store.listAgents().map(serializeAgentForAdmin) });
  });

  admin.post('/agents', (req, res) => {
    const input = normalizeAgentInput(req.body, null);
    const isFirst = store.listAgents().length === 0;
    const makeDefault = input.isDefault || isFirst;
    const created = store.createAgent({ ...input, isDefault: makeDefault });
    if (makeDefault) store.setDefaultAgent(created.id);
    store.ensureDefaultAgent();
    const agent = store.getAgent(created.id);
    audit({
      actor: 'admin',
      action: 'agent.create',
      target: agent.id,
      detail: `接入业务助手「${agent.name}」（${agentRuntimeLabel(agent)}）`
    });
    res.json({ agent: serializeAgentForAdmin(agent) });
  });

  admin.patch('/agents/:id', (req, res) => {
    const existing = store.getAgent(req.params.id);
    if (!existing) throw httpError(404, '业务助手不存在');
    const input = normalizeAgentInput(req.body, existing);
    const { isDefault, ...rest } = input;
    store.updateAgent(existing.id, isDefault ? { ...rest, isDefault: true } : rest);
    if (isDefault) store.setDefaultAgent(existing.id);
    store.ensureDefaultAgent();
    const agent = store.getAgent(existing.id);
    audit({
      actor: 'admin',
      action: 'agent.update',
      target: agent.id,
      detail: `更新业务助手「${agent.name}」（${agentRuntimeLabel(agent)}）`
    });
    res.json({ agent: serializeAgentForAdmin(agent) });
  });

  admin.post('/agents/:id/default', (req, res) => {
    const agent = store.getAgent(req.params.id);
    if (!agent) throw httpError(404, '业务助手不存在');
    if (!agent.enabled) throw httpError(409, '请先启用该助手，再设为默认');
    store.setDefaultAgent(agent.id);
    audit({ actor: 'admin', action: 'agent.default', target: agent.id, detail: `将「${agent.name}」设为默认业务助手` });
    res.json({ agent: serializeAgentForAdmin(store.getAgent(agent.id)) });
  });

  admin.delete('/agents/:id', (req, res) => {
    const agent = store.getAgent(req.params.id);
    if (!agent) throw httpError(404, '业务助手不存在');
    store.deleteAgent(agent.id);
    store.ensureDefaultAgent();
    audit({ actor: 'admin', action: 'agent.delete', target: agent.id, detail: `删除业务助手「${agent.name}」` });
    res.json({ ok: true });
  });

  admin.post('/agents/:id/test', async (req, res) => {
    const agent = store.getAgent(req.params.id);
    if (!agent) throw httpError(404, '业务助手不存在');
    const text = String(req.body?.text ?? '').trim() || '你好，请简单介绍一下你能做什么。';
    if (text.length > 2000) throw httpError(400, '测试内容不能超过 2000 个字符');
    const started = Date.now();
    try {
      const runtime = buildAgentRuntime(agent, { workspaceDir: config.agentHub.workspaceDir, logger, sandbox: resolveCliSandbox(config, agent) });
      const sessionId = newId('test');
      const result = await runtime.invoke({
        text,
        user: { id: 'admin_test', displayName: '管理员', role: 'staff' },
        history: [{ role: 'user', content: text }],
        sessionId,
        messageId: null
      });
      const latencyMs = Date.now() - started;
      audit({
        actor: 'admin',
        action: 'agent.test',
        target: agent.id,
        detail: `测试业务助手「${agent.name}」成功 · ${latencyMs}ms`
      });
      res.json({ ok: true, replies: result.replies, sessionId: result.sessionId || sessionId, latencyMs });
    } catch (err) {
      const latencyMs = Date.now() - started;
      const message = sanitizeError(err?.message || err, 200);
      audit({
        actor: 'admin',
        action: 'agent.test',
        target: agent.id,
        detail: `测试业务助手「${agent.name}」失败：${message}`
      });
      res.json({ ok: false, error: message, code: err?.code || null, latencyMs });
    }
  });

  // ---- 机器人通道（多用户 ClawBot 连接池 + 后台实时配置，无需改 .env）
  admin.get('/bot', (req, res) => {
    const port = config.port || DEFAULT_PORT;
    const lanUrls = localLanIps().map((ip) => `http://${ip}:${port}`);
    res.json({
      bot: channel.status(),
      channels: channel.listChannels(),
      channelConfig: {
        mode: channel.mode,
        publicUrl: config.publicUrl,
        port,
        lanUrls,
        dataDir: config.dataDir,
        packaged: !!config.packaged
      }
    });
  });

  admin.patch('/channel/config', (req, res) => {
    const patch = {};
    if (req.body?.mode !== undefined) {
      const m = String(req.body.mode).trim().toLowerCase();
      if (!['mock', 'ilink'].includes(m)) throw httpError(400, '通道模式仅支持 mock 或 ilink');
      patch.mode = m;
    }
    if (req.body?.publicUrl !== undefined) {
      const rawUrl = String(req.body.publicUrl).trim().replace(/\/+$/, '');
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw httpError(400, '请输入合法的对外访问地址（以 http:// 或 https:// 开头）');
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw httpError(400, '对外访问地址仅支持 http 或 https');
      if (rawUrl.length > 300) throw httpError(400, '对外访问地址过长');
      patch.publicUrl = rawUrl;
    }
    if (!Object.keys(patch).length) throw httpError(400, '没有需要保存的通道配置');
    if (patch.mode) store.setSetting('channel_mode', patch.mode);
    if (patch.publicUrl) store.setSetting('public_url', patch.publicUrl);
    const status = channel.reconfigure(patch);
    audit({
      actor: 'admin',
      action: 'channel.config',
      detail: `更新通道配置：${patch.mode ? `模式=${patch.mode}` : ''}${patch.mode && patch.publicUrl ? '，' : ''}${patch.publicUrl ? `地址=${patch.publicUrl}` : ''}`
    });
    const port = config.port || DEFAULT_PORT;
    res.json({
      bot: status,
      channels: channel.listChannels(),
      channelConfig: {
        mode: channel.mode,
        publicUrl: config.publicUrl,
        port,
        lanUrls: localLanIps().map((ip) => `http://${ip}:${port}`),
        dataDir: config.dataDir,
        packaged: !!config.packaged
      }
    });
  });

  admin.post('/system/shutdown', (req, res) => {
    if (!onShutdown || !config.packaged) throw httpError(403, '仅桌面独立发行版支持在后台关闭服务');
    audit({ actor: 'admin', action: 'system.shutdown', detail: '管理员从控制台关闭了开渠服务' });
    res.json({ ok: true });
    setTimeout(() => onShutdown(), 150).unref();
  });

  // ---- 回复话术
  admin.get('/settings', (req, res) => {
    res.json({
      settings: store.getSettings(),
      fields: EDITABLE_TEMPLATES.map((key) => ({ key, label: TEMPLATE_LABELS[key] }))
    });
  });

  admin.patch('/settings', (req, res) => {
    const patch = {};
    for (const key of EDITABLE_TEMPLATES) {
      if (req.body?.[key] === undefined) continue;
      const value = String(req.body[key]).trim();
      if (key === 'bot_name') {
        if (value.length < 1 || value.length > 20) throw httpError(400, '助手名称长度需在 1–20 个字符之间');
        patch[key] = value;
      } else {
        if (value.length < 1 || value.length > 800) throw httpError(400, `「${TEMPLATE_LABELS[key]}」长度需在 1–800 个字符之间`);
        patch[key] = value;
      }
    }
    if (!Object.keys(patch).length) throw httpError(400, '没有需要保存的内容');
    store.setSettings(patch);
    audit({ actor: 'admin', action: 'settings.update', detail: `修改回复话术：${Object.keys(patch).join(', ')}` });
    res.json({ settings: store.getSettings() });
  });

  // ---- 审计：哈希链校验与导出
  admin.get('/audit/verify', (req, res) => {
    res.json(store.verifyAuditChain());
  });

  admin.get('/audit/export', (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'jsonl';
    const rows = store.auditChainRows();
    const chain = store.verifyAuditChain();
    audit({
      actor: 'admin',
      action: 'audit.export',
      target: 'audit',
      detail: `导出审计日志（${format}，${rows.length} 条，链校验${chain.ok ? '通过' : '失败'}）`
    });
    const stamp = dayKey(Date.now()).replace(/-/g, '');
    if (format === 'csv') {
      const cell = (v) => {
        const txt = v === null || v === undefined ? '' : String(v);
        return /[",\n\r]/.test(txt) ? `"${txt.replace(/"/g, '""')}"` : txt;
      };
      const header = ['id', 'actor', 'action', 'target', 'detail', 'createdAt', 'prevHash', 'hash'];
      const csv = [header.join(',')]
        .concat(
          rows.map((r) =>
            [r.id, r.actor, r.action, r.target, r.detail, r.created_at, r.prev_hash, r.hash].map(cell).join(',')
          )
        )
        .join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="audit-${stamp}.csv"`);
      res.send(`${csv}\n`);
      return;
    }
    const lines = rows.map((r) =>
      JSON.stringify({
        id: r.id,
        actor: r.actor,
        action: r.action,
        target: r.target,
        detail: r.detail,
        createdAt: r.created_at,
        prevHash: r.prev_hash,
        hash: r.hash
      })
    );
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-${stamp}.jsonl"`);
    res.send(`${lines.join('\n')}\n`);
  });

  // ---- 日志
  admin.get('/logs', (req, res) => {
    const limit = clampInt(req.query.limit, 1, 500, 100);
    const offset = clampInt(req.query.offset, 0, 1_000_000, 0);
    res.json({ items: store.listLogs({ limit, offset }), total: store.countLogs() });
  });

  // ---- 模拟通道（仅 mock 模式）
  admin.post('/mock/inbound', async (req, res) => {
    if (channel.mode !== 'mock') throw httpError(404, '当前不是模拟通道');
    const wechatUserId = String(req.body?.wechatUserId ?? '').trim();
    const text = String(req.body?.text ?? '');
    if (!/^[A-Za-z0-9_@.\-]{1,64}$/.test(wechatUserId)) throw httpError(400, '微信用户 ID 仅支持字母、数字、_ @ . -，最长 64 位');
    if (text.length > 2000) throw httpError(400, '消息内容过长');
    const result = await channel.simulateInbound(wechatUserId, text);
    res.json(result);
  });

  app.get('/healthz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      app: 'kaiqu',
      instanceId,
      ...(bootNonce ? { bootNonce } : {})
    });
  });

  app.use('/api', admin);

  // ------------------------------------------------------------------ 静态资源与页面（兼容开发目录与单文件 SEA 内置资源）
  function sendAsset(res, name, contentType) {
    try {
      const content = readPublicAsset(name, config.rootDir);
      res.setHeader('Content-Type', contentType);
      res.send(content);
    } catch {
      res.status(404).send('Not Found');
    }
  }
  function sendBinaryAsset(res, name, contentType) {
    try {
      const buf = readPublicAssetBuffer(name, config.rootDir);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buf);
    } catch {
      res.status(404).send('Not Found');
    }
  }
  app.get('/', (req, res) => res.redirect('/admin'));
  app.get('/admin', (req, res) => sendAsset(res, 'admin.html', 'text/html; charset=utf-8'));
  app.get('/join', (req, res) => sendAsset(res, 'join.html', 'text/html; charset=utf-8'));
  app.get('/console.css', (req, res) => sendAsset(res, 'console.css', 'text/css; charset=utf-8'));
  app.get('/console.js', (req, res) => sendAsset(res, 'console.js', 'application/javascript; charset=utf-8'));
  app.get('/icon.png', (req, res) => sendBinaryAsset(res, 'icon.png', 'image/png'));
  app.get('/favicon.ico', (req, res) => sendBinaryAsset(res, 'favicon.ico', 'image/x-icon'));
  app.use(express.static(publicDir, { index: false }));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: '接口不存在' });
  });
  app.use((req, res) => {
    res.status(404).send('Not Found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = Number(err.status) || 500;
    if (status >= 500) logger.error?.(`[web] ${req.method} ${req.originalUrl} -> ${err.stack || err}`);
    const message =
      status >= 500 && !err.expose ? '服务器内部错误，请稍后重试' : err.type === 'entity.parse.failed' ? '请求体格式错误' : err.message || '请求失败';
    if (res.headersSent) return;
    res.status(status).json({ error: message });
  });

  return app;
}
