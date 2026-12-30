import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { newId, sleep } from '../util.js';
import { ILinkClient } from './ilink.js';
import { sanitizeError } from '../redact.js';
import { encodeWatermark, resolveWatermarkTag, watermarkText } from '../watermark.js';

const MAX_TEXT_CHUNK = 1800;
const SESSION_RETENTION_MS = 15 * 60 * 1000;

/** 微信单条消息有长度限制，这里按段落切分，超长段落再硬切。 */
export function splitText(text, max = MAX_TEXT_CHUNK) {
  const raw = String(text ?? '');
  if (raw.length <= max) return raw.trim() ? [raw] : [];
  const chunks = [];
  let current = '';
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const paragraph of raw.split(/\n{2,}/)) {
    let p = paragraph;
    while (p.length > max) {
      flush();
      chunks.push(p.slice(0, max));
      p = p.slice(max);
    }
    if (current && current.length + p.length + 2 > max) flush();
    current = current ? `${current}\n\n${p}` : p;
  }
  flush();
  return chunks;
}

/** 从 iLink 消息中提取可读文本（语音优先使用转写文本）。 */
export function extractText(msg) {
  const items = Array.isArray(msg?.item_list) ? msg.item_list : [];
  let out = '';
  for (const item of items) {
    switch (item?.type) {
      case 1:
        out += item.text_item?.text ?? '';
        break;
      case 3:
        out += item.voice_item?.text ? item.voice_item.text : '[语音]';
        break;
      case 2:
        out += '[图片]';
        break;
      case 4:
        out += '[文件]';
        break;
      case 5:
        out += '[视频]';
        break;
      default:
        break;
    }
  }
  return out.trim();
}

/**
 * 多用户微信 ClawBot 通道管理器：
 *   - 每个用户扫描邀请码后，开启并绑定「自己的」微信 ClawBot，但统一连入平台背后的 AI 服务；
 *   - 平台为每个已连接用户维护独立的长轮询（getupdates）与发送通道；
 *   - 某个用户的凭证失效（-14）或被管理员断开，不影响其他用户的通道。
 */
export class ChannelManager {
  constructor({ store, config, logger = console, client = null, now = () => Date.now() }) {
    this.store = store;
    this.config = config;
    this.logger = logger;
    this.now = now;
    this.mode = config.channelMode; // 'ilink' | 'mock'
    // 外发隐形水印（默认关闭；WATERMARK=on 开启）
    this.watermarkEnabled = Boolean(config.watermarkEnabled);
    this.client = client || new ILinkClient({ baseUrl: config.ilinkBaseUrl, logger });
    this.onInbound = null;
    this.onConnect = null;

    this.contextTokens = new Map(); // userId / wechatUserId -> { token, toUserId, at }
    this.typingTickets = new Map(); // `${userId}:${to}` -> { ticket, at }
    this.workers = new Map(); // userId -> { gen }
    this.connectSessions = new Map(); // sessionId -> session state
    this.stopped = false;
  }

  setInboundHandler(fn) {
    this.onInbound = fn;
  }

  setConnectHandler(fn) {
    this.onConnect = fn;
  }

  init() {
    if (this.mode !== 'ilink') return;
    const accounts = this.store.listBotAccounts().filter((a) => a.status === 'connected' && a.token);
    let resumed = 0;
    for (const acc of accounts) {
      if (!this.store.getUser(acc.userId)) continue;
      this.startUserPoll(acc.userId);
      resumed += 1;
    }
    if (resumed > 0) {
      this.logger.log?.(`[channel] 已自动恢复 ${resumed} 个用户的微信 ClawBot 轮询`);
    }
  }

  shutdown() {
    this.stopped = true;
    for (const userId of [...this.workers.keys()]) this.stopUserPoll(userId);
    for (const session of this.connectSessions.values()) {
      session.cancelled = true;
      session.verifyWaiter?.(false);
    }
  }

  /** 在后台实时切换通道模式（mock ↔ ilink）或更新对外访问地址，无需重启进程。 */
  reconfigure({ mode, publicUrl } = {}) {
    if (publicUrl !== undefined) {
      const cleanUrl = String(publicUrl || '').trim().replace(/\/+$/, '');
      if (cleanUrl) this.config.publicUrl = cleanUrl;
    }
    if (mode !== undefined) {
      const nextMode = String(mode).trim().toLowerCase() === 'ilink' ? 'ilink' : 'mock';
      if (nextMode !== this.mode) {
        for (const userId of [...this.workers.keys()]) this.stopUserPoll(userId);
        for (const session of this.connectSessions.values()) {
          session.cancelled = true;
          session.verifyWaiter?.(false);
        }
        this.connectSessions.clear();
        this.mode = nextMode;
        this.config.channelMode = nextMode;
        if (nextMode === 'ilink' && !this.stopped) {
          this.init();
        }
      }
    }
    return this.status();
  }

  pruneConnectSessions() {
    const cutoff = this.now() - SESSION_RETENTION_MS;
    for (const [id, s] of this.connectSessions.entries()) {
      if (s.updatedAt < cutoff && !['loading', 'waiting', 'scaned', 'need_verifycode'].includes(s.status)) {
        this.connectSessions.delete(id);
      }
    }
  }

  serializeSession(s) {
    if (!s) return null;
    let userStatus = s.userStatus ?? null;
    let userDisplayName = s.userDisplayName ?? null;
    if (s.status === 'confirmed' && s.userId) {
      const fresh = this.store.getUser(s.userId);
      if (fresh) {
        userStatus = fresh.status;
        userDisplayName = fresh.displayName;
      }
    }
    return {
      sessionId: s.id,
      direct: !s.inviteId,
      label: s.label || '',
      autoApprove: !!s.autoApprove,
      mode: s.mode,
      status: s.status,
      qrDataUrl: s.qrDataUrl || null,
      qrUrl: s.qrUrl || null,
      needVerifyCode: !!s.needVerifyCode,
      userId: s.userId || null,
      userDisplayName,
      userStatus,
      outcome: s.outcome || null,
      reason: s.reason || null,
      error: s.error || null,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      expiresAt: s.expiresAt,
      botName: this.store.getSetting('bot_name', 'AI 助手'),
      invite: s.inviteId ? { title: s.inviteTitle, note: s.inviteNote, autoApprove: s.inviteAutoApprove } : null
    };
  }

  /** 直接生成一张一次性微信官方 ClawBot 开启二维码（零公网地址依赖，超时自动报错提示重扫）。 */
  async startDirectConnect({ label = '', autoApprove = true } = {}) {
    return this.startUserConnect({
      id: null,
      code: null,
      title: String(label || '').trim().slice(0, 40),
      note: '',
      autoApprove: autoApprove !== false
    });
  }

  /** 列出近期扫码会话（按创建时间倒序，便于管理后台展示与实时刷新）。 */
  listConnectSessions({ limit = 20 } = {}) {
    this.pruneConnectSessions();
    const now = this.now();
    const list = [];
    for (const session of this.connectSessions.values()) {
      if (['waiting', 'scaned'].includes(session.status) && session.expiresAt <= now) {
        session.status = 'expired';
        session.qrDataUrl = null;
        session.qrUrl = null;
        session.error = '二维码已过期超时，请重新生成二维码并再次扫码。';
        session.updatedAt = now;
      }
      list.push(this.serializeSession(session));
    }
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return list.slice(0, limit);
  }

  // ------------------------------------------------------------------ 每用户扫码开启 ClawBot
  async startUserConnect(invite = {}) {
    this.pruneConnectSessions();
    const now = this.now();
    const id = newId('cn');
    const autoApprove = invite?.autoApprove !== false;
    const label = invite?.id ? '' : String(invite?.label ?? invite?.title ?? '').trim().slice(0, 40);
    const session = {
      id,
      inviteId: invite?.id || null,
      inviteCode: invite?.code || null,
      inviteTitle: invite?.title || '',
      inviteNote: invite?.note || '',
      inviteAutoApprove: autoApprove,
      label,
      autoApprove,
      mode: this.mode,
      status: this.mode === 'mock' ? 'waiting' : 'loading',
      qrcode: null,
      qrDataUrl: null,
      qrUrl: null,
      baseUrl: this.config.ilinkBaseUrl,
      needVerifyCode: false,
      pendingVerifyCode: null,
      verifyWaiter: null,
      cancelled: false,
      userId: null,
      userDisplayName: null,
      userStatus: null,
      outcome: null,
      reason: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + (this.config.connectTtlMs || 5 * 60 * 1000)
    };
    this.connectSessions.set(id, session);

    if (this.mode === 'mock') {
      return this.serializeSession(session);
    }

    let qr;
    try {
      qr = await this.client.getBotQrCode({ localTokenList: [], baseUrl: this.config.ilinkBaseUrl });
    } catch (err) {
      session.status = 'error';
      session.error = `获取微信 ClawBot 开启二维码失败：${sanitizeError(err?.message || err, 120)}`;
      session.updatedAt = this.now();
      return this.serializeSession(session);
    }
    if (!qr?.qrcode || !qr?.qrcode_img_content) {
      session.status = 'error';
      session.error = '微信 ClawBot 二维码响应异常，请点击「重新生成二维码」重试。';
      session.updatedAt = this.now();
      return this.serializeSession(session);
    }

    let qrDataUrl = null;
    try {
      qrDataUrl = await QRCode.toDataURL(qr.qrcode_img_content, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 440,
        color: { dark: '#0B1F17', light: '#FFFFFF' }
      });
    } catch (err) {
      this.logger.warn?.(`[channel] 二维码渲染失败: ${err?.message || err}`);
    }

    session.qrcode = qr.qrcode;
    session.qrUrl = qr.qrcode_img_content;
    session.qrDataUrl = qrDataUrl;
    session.status = 'waiting';
    session.updatedAt = this.now();

    this.runConnectLoop(session).catch((err) => {
      this.logger.error?.(`[channel] 扫码接入循环异常: ${err?.stack || err}`);
      if (!session.cancelled && session.status !== 'confirmed') {
        session.status = 'error';
        session.error = `扫码接入异常：${sanitizeError(err?.message || err, 120)}`;
        session.updatedAt = this.now();
      }
    });

    return this.serializeSession(session);
  }

  getConnectSession(sessionId) {
    const session = this.connectSessions.get(sessionId);
    if (!session) return null;
    const now = this.now();
    if (['waiting', 'scaned'].includes(session.status) && session.expiresAt <= now) {
      session.status = 'expired';
      session.qrDataUrl = null;
      session.qrUrl = null;
      session.error = '二维码已超时失效，请重新生成二维码并再次扫码。';
      session.updatedAt = now;
    }
    return this.serializeSession(session);
  }

  submitConnectVerifyCode(sessionId, code) {
    const session = this.connectSessions.get(sessionId);
    if (!session) {
      const err = new Error('连接会话不存在或已过期');
      err.status = 404;
      throw err;
    }
    const clean = String(code ?? '').trim();
    if (!/^[0-9]{4,8}$/.test(clean)) {
      const err = new Error('验证码应为 4–8 位数字');
      err.status = 400;
      throw err;
    }
    if (session.status !== 'need_verifycode') {
      const err = new Error('当前不需要输入验证码');
      err.status = 409;
      throw err;
    }
    session.pendingVerifyCode = clean;
    session.needVerifyCode = false;
    session.status = 'scaned';
    session.error = null;
    session.updatedAt = this.now();
    session.verifyWaiter?.(true);
    session.verifyWaiter = null;
    return this.serializeSession(session);
  }

  cancelConnectSession(sessionId) {
    const session = this.connectSessions.get(sessionId);
    if (!session) return null;
    session.cancelled = true;
    session.verifyWaiter?.(false);
    session.verifyWaiter = null;
    if (['loading', 'waiting', 'scaned', 'need_verifycode'].includes(session.status)) {
      session.status = 'cancelled';
      session.qrDataUrl = null;
      session.qrUrl = null;
      session.updatedAt = this.now();
    }
    return this.serializeSession(session);
  }

  /** 模拟通道下，在落地页点击「模拟微信确认开启」完成整条接入流程。 */
  async mockConfirmConnect(sessionId, wechatUserId) {
    if (this.mode !== 'mock') {
      const err = new Error('仅模拟通道支持此操作');
      err.status = 400;
      throw err;
    }
    const session = this.connectSessions.get(sessionId);
    if (!session) {
      const err = new Error('连接会话不存在或已过期');
      err.status = 404;
      throw err;
    }
    if (session.status === 'confirmed') return this.serializeSession(session);
    if (session.status !== 'waiting' || session.expiresAt <= this.now()) {
      session.status = 'expired';
      session.error = '会话已过期，请刷新重试。';
      session.updatedAt = this.now();
      return this.serializeSession(session);
    }
    const wxId = String(wechatUserId || '').trim() || `wx_${Math.random().toString(36).slice(2, 8)}`;
    if (!/^[A-Za-z0-9_@.\-]{1,64}$/.test(wxId)) {
      const err = new Error('微信用户 ID 仅支持字母、数字、_ @ . -，最长 64 位');
      err.status = 400;
      throw err;
    }
    await this.finalizeConnectSession(session, {
      wechatUserId: wxId,
      ilinkBotId: `mock-bot-${wxId}`,
      token: null,
      baseUrl: null,
      mode: 'mock'
    });
    return this.serializeSession(session);
  }

  waitForSessionVerifyCode(session, timeoutMs = 120_000) {
    return new Promise((resolve) => {
      if (session.pendingVerifyCode) return resolve(true);
      const timer = setTimeout(() => {
        if (session.verifyWaiter === done) session.verifyWaiter = null;
        resolve(false);
      }, timeoutMs);
      const done = (ok) => {
        clearTimeout(timer);
        resolve(!!ok);
      };
      session.verifyWaiter = done;
    });
  }

  async finalizeConnectSession(session, { wechatUserId, ilinkBotId, token, baseUrl, mode }) {
    if (!this.onConnect) {
      session.status = 'error';
      session.error = '平台未配置接入处理器。';
      session.updatedAt = this.now();
      return;
    }
    const result = await this.onConnect({
      inviteId: session.inviteId,
      label: session.label,
      autoApprove: session.autoApprove,
      wechatUserId,
      ilinkBotId,
      token,
      baseUrl,
      mode,
      now: this.now()
    });
    session.qrDataUrl = null;
    session.qrUrl = null;
    session.needVerifyCode = false;
    session.updatedAt = this.now();
    if (!result?.ok) {
      session.status = 'rejected';
      session.outcome = result?.outcome || 'rejected';
      session.reason = result?.reason || 'rejected';
      session.userStatus = result?.userStatus || null;
      session.error = result?.error || '无法开启，请联系管理员。';
      return;
    }
    session.status = 'confirmed';
    session.outcome = result.outcome;
    session.userId = result.user.id;
    session.userDisplayName = result.user.displayName;
    session.userStatus = result.user.status;
    session.error = null;
    if (mode === 'ilink') {
      this.startUserPoll(result.user.id);
    }
  }

  async runConnectLoop(session) {
    while (!this.stopped && !session.cancelled && session.qrcode) {
      const remaining = session.expiresAt - this.now();
      if (remaining <= 0) {
        session.status = 'expired';
        session.qrDataUrl = null;
        session.qrUrl = null;
        session.needVerifyCode = false;
        session.error = '二维码已过期超时，请重新生成二维码并再次扫码。';
        session.updatedAt = this.now();
        return;
      }
      let res;
      try {
        res = await this.client.getQrCodeStatus(session.qrcode, {
          baseUrl: session.baseUrl,
          verifyCode: session.pendingVerifyCode || undefined,
          timeoutMs: Math.min(40_000, Math.max(2_000, remaining))
        });
      } catch (err) {
        if (this.stopped || session.cancelled) return;
        if (err?.code === 'ETIMEDOUT') {
          if (this.now() >= session.expiresAt) {
            session.status = 'expired';
            session.qrDataUrl = null;
            session.qrUrl = null;
            session.error = '二维码已过期超时，请重新生成二维码并再次扫码。';
            session.updatedAt = this.now();
            return;
          }
          continue;
        }
        session.status = 'error';
        session.error = `查询扫码状态失败：${sanitizeError(err?.message || err, 120)}`;
        session.updatedAt = this.now();
        return;
      }
      if (this.stopped || session.cancelled) return;

      const status = res?.status;
      switch (status) {
        case 'wait':
          session.status = 'waiting';
          session.updatedAt = this.now();
          break;
        case 'scaned':
          if (session.pendingVerifyCode) session.pendingVerifyCode = null;
          session.status = 'scaned';
          session.needVerifyCode = false;
          session.error = null;
          session.updatedAt = this.now();
          break;
        case 'need_verifycode': {
          const wasWrong = !!session.pendingVerifyCode;
          session.pendingVerifyCode = null;
          session.status = 'need_verifycode';
          session.needVerifyCode = true;
          session.error = wasWrong ? '验证码不正确，请重新输入手机上显示的数字。' : null;
          session.updatedAt = this.now();
          const ok = await this.waitForSessionVerifyCode(session);
          if (!ok) {
            if (!this.stopped && !session.cancelled) {
              session.status = 'expired';
              session.needVerifyCode = false;
              session.error = '等待验证码超时，请刷新二维码重试。';
              session.updatedAt = this.now();
            }
            return;
          }
          continue;
        }
        case 'verify_code_blocked':
          session.pendingVerifyCode = null;
          session.status = 'blocked';
          session.needVerifyCode = false;
          session.error = '验证码错误次数过多，请刷新页面重新获取二维码。';
          session.updatedAt = this.now();
          return;
        case 'binded_redirect':
          session.status = 'already_bound';
          session.error = '该微信已开启过此机器人实例，请先在微信中确认或刷新重试。';
          session.updatedAt = this.now();
          return;
        case 'scaned_but_redirect':
          if (res.redirect_host) session.baseUrl = `https://${res.redirect_host}`;
          break;
        case 'expired':
          session.status = 'expired';
          session.qrDataUrl = null;
          session.qrUrl = null;
          session.needVerifyCode = false;
          session.error = '二维码已过期超时，请重新生成二维码并再次扫码。';
          session.updatedAt = this.now();
          return;
        case 'confirmed': {
          if (!res.bot_token) {
            session.status = 'error';
            session.error = '开启失败：微信未返回连接凭证。';
            session.updatedAt = this.now();
            return;
          }
          const wechatUserId = res.ilink_user_id || res.ilink_bot_id;
          await this.finalizeConnectSession(session, {
            wechatUserId,
            ilinkBotId: res.ilink_bot_id || null,
            token: res.bot_token,
            baseUrl: res.baseurl || session.baseUrl,
            mode: 'ilink'
          });
          return;
        }
        default:
          break;
      }
      await sleep(this.config.loginPollMs);
    }
  }

  // ------------------------------------------------------------------ 每用户独立长轮询
  startUserPoll(userId) {
    if (this.mode !== 'ilink' || this.stopped) return;
    const acc = this.store.getBotAccount(userId);
    if (!acc?.token || acc.status !== 'connected') return;

    const prev = this.workers.get(userId);
    const gen = (prev?.gen || 0) + 1;
    const worker = { gen };
    this.workers.set(userId, worker);

    const token = acc.token;
    const baseUrl = acc.baseUrl || this.config.ilinkBaseUrl;
    let cursor = acc.pollCursor || '';
    let failures = 0;

    const isActive = () => !this.stopped && this.workers.get(userId)?.gen === gen;

    const loop = async () => {
      while (isActive()) {
        let resp;
        try {
          resp = await this.client.getUpdates({ token, baseUrl, cursor, timeoutMs: 40_000 });
        } catch (err) {
          if (!isActive()) return;
          if (err?.code === 'ETIMEDOUT') continue;
          failures += 1;
          const message = sanitizeError(err?.message || err, 200);
          this.store.updateBotAccount(userId, { lastError: message });
          if (failures === 1) {
            this.store.addLog({ actor: 'system', action: 'bot.poll_error', target: userId, detail: message, createdAt: this.now() });
          }
          await sleep(Math.min(30_000, 1500 * 2 ** Math.min(failures - 1, 4)));
          continue;
        }
        if (!isActive()) return;

        const retCode = resp?.errcode ?? resp?.ret ?? 0;
        if (retCode === -14) {
          this.store.updateBotAccount(userId, {
            status: 'expired',
            lastError: '微信登录凭证已失效（-14），请重新扫码连接。'
          });
          this.store.addLog({
            actor: 'system',
            action: 'bot.expired',
            target: userId,
            detail: '用户微信 ClawBot 凭证已失效（-14），需重新扫码',
            createdAt: this.now()
          });
          if (isActive()) this.workers.delete(userId);
          return;
        }
        if (retCode !== 0) {
          failures += 1;
          this.store.updateBotAccount(userId, {
            lastError: `errcode ${retCode}: ${sanitizeError(resp?.errmsg || '', 120)}`.trim()
          });
          await sleep(Math.min(30_000, 1500 * 2 ** Math.min(failures - 1, 4)));
          continue;
        }

        failures = 0;
        const patch = { lastPollAt: this.now(), lastError: null };
        if (resp?.get_updates_buf) {
          cursor = resp.get_updates_buf;
          patch.pollCursor = cursor;
        }
        this.store.updateBotAccount(userId, patch);

        for (const msg of Array.isArray(resp?.msgs) ? resp.msgs : []) {
          if (!isActive()) return;
          this.dispatch(userId, msg).catch((err) => this.logger.error?.(`[channel] 处理消息异常: ${err?.stack || err}`));
        }
      }
    };
    loop().catch((err) => this.logger.error?.(`[channel] 用户 ${userId} 轮询异常: ${err?.stack || err}`));
  }

  stopUserPoll(userId) {
    const prev = this.workers.get(userId);
    if (prev) prev.gen += 1;
    this.workers.delete(userId);
  }

  rememberContext(userId, wechatUserId, token) {
    if (!token) return;
    const entry = { token, toUserId: wechatUserId, at: this.now() };
    if (userId) this.contextTokens.set(userId, entry);
    if (wechatUserId) this.contextTokens.set(wechatUserId, entry);
  }

  async dispatch(userId, msg) {
    if (!msg || msg.message_type === 2) return; // 跳过机器人自己发出的消息
    const acc = this.store.getBotAccount(userId);
    const from = msg.from_user_id || acc?.wechatUserId;
    if (!from) return;
    const contextToken = msg.context_token || '';
    this.rememberContext(userId, from, contextToken);
    const result = await this.onInbound?.({
      userId,
      wechatUserId: from,
      text: extractText(msg),
      contextToken,
      messageId: msg.message_id || null,
      send: (text) => this.sendText(from, contextToken, text, { userId }),
      typing: () => this.sendTyping(from, contextToken, { userId })
    });
    if (result) this.lastInbound = { at: this.now(), outcome: result.outcome };
  }

  resolveAccount({ userId, wechatUserId } = {}) {
    if (userId) {
      const byId = this.store.getBotAccount(userId);
      if (byId) return byId;
    }
    if (wechatUserId) {
      const byWx = this.store.getBotAccountByWechat(wechatUserId);
      if (byWx) return byWx;
    }
    return null;
  }

  // ------------------------------------------------------------------ 发送
  async sendText(to, contextToken, text, { userId } = {}) {
    if (this.mode === 'mock') return { ok: true, mock: true };
    const acc = this.resolveAccount({ userId, wechatUserId: to });
    if (!acc?.token || acc.status !== 'connected') throw new Error('该用户的微信 ClawBot 未连接');
    const baseUrl = acc.baseUrl || this.config.ilinkBaseUrl;
    const tag = this.watermarkEnabled ? resolveWatermarkTag(this.store) : null;
    const overhead = tag ? encodeWatermark(tag).length : 0;
    const chunks = splitText(text, Math.max(200, MAX_TEXT_CHUNK - overhead));
    let last = null;
    for (const chunk of chunks) {
      try {
        last = await this.client.sendMessage({
          token: acc.token,
          baseUrl,
          toUserId: to,
          contextToken,
          text: watermarkText(chunk, tag),
          clientId: `claw-${randomUUID()}`
        });
      } catch (err) {
        if (err?.code === -14) {
          this.stopUserPoll(acc.userId);
          this.store.updateBotAccount(acc.userId, {
            status: 'expired',
            lastError: '发送消息时凭证失效（-14），请重新扫码连接。'
          });
          this.store.addLog({ actor: 'system', action: 'bot.expired', target: acc.userId, detail: '发送消息返回 -14', createdAt: this.now() });
        } else {
          this.store.updateBotAccount(acc.userId, { lastError: `发送失败: ${sanitizeError(err?.message || err, 200)}` });
        }
        throw err;
      }
    }
    return last || { ok: true };
  }

  async sendTyping(to, contextToken, { userId } = {}) {
    if (this.mode !== 'ilink') return;
    const acc = this.resolveAccount({ userId, wechatUserId: to });
    if (!acc?.token || acc.status !== 'connected') return;
    const baseUrl = acc.baseUrl || this.config.ilinkBaseUrl;
    const cacheKey = `${acc.userId}:${to}`;
    try {
      let entry = this.typingTickets.get(cacheKey);
      const now = this.now();
      if (!entry || now - entry.at > 24 * 60 * 60 * 1000) {
        const config = await this.client.getConfig({ token: acc.token, baseUrl, userId: to, contextToken });
        if (!config?.typing_ticket) return;
        entry = { ticket: config.typing_ticket, at: now };
        this.typingTickets.set(cacheKey, entry);
      }
      await this.client.sendTyping({ token: acc.token, baseUrl, userId: to, typingTicket: entry.ticket, status: 1 });
    } catch {
      /* 「正在输入」失败不影响主流程 */
    }
  }

  /** 主动通知（仅能在用户最近 24 小时内发过消息、且其 ClawBot 仍连接时送达）。 */
  async notify(wechatUserId, text, { userId } = {}) {
    if (this.mode === 'mock') return { delivered: true };
    const acc = this.resolveAccount({ userId, wechatUserId });
    if (!acc?.token || acc.status !== 'connected') return { delivered: false, reason: 'not_connected' };
    const entry = this.contextTokens.get(acc.userId) || this.contextTokens.get(wechatUserId);
    if (!entry || this.now() - entry.at > this.config.contextTokenTtlMs) {
      return { delivered: false, reason: 'no_context_token' };
    }
    try {
      await this.sendText(entry.toUserId || wechatUserId, entry.token, text, { userId: acc.userId });
      return { delivered: true };
    } catch (err) {
      return { delivered: false, reason: sanitizeError(err?.message || err, 200) };
    }
  }

  // ------------------------------------------------------------------ 模拟通道
  async simulateInbound(wechatUserId, text) {
    if (this.mode !== 'mock') throw new Error('仅模拟通道支持此操作');
    const user = this.store.getUserByWechat(wechatUserId);
    const contextToken = `mock-ctx-${wechatUserId}`;
    this.rememberContext(user?.id, wechatUserId, contextToken);
    const result = await this.onInbound?.({
      userId: user?.id || null,
      wechatUserId,
      text,
      contextToken,
      messageId: `mock-${this.now()}`,
      send: (reply) => this.sendText(wechatUserId, contextToken, reply, { userId: user?.id }),
      typing: async () => {}
    });
    return result ?? { outcome: 'no_handler', replies: [] };
  }

  // ------------------------------------------------------------------ 状态与断开
  listChannels() {
    const users = new Map(this.store.listUsers({}).map((u) => [u.id, u]));
    return this.store.listBotAccounts().map((acc) => {
      const user = users.get(acc.userId);
      return {
        userId: acc.userId,
        displayName: user?.displayName || '已删除用户',
        userStatus: user?.status || null,
        wechatUserId: acc.wechatUserId || user?.wechatUserId || null,
        ilinkBotId: acc.ilinkBotId,
        status: acc.status,
        connected: acc.status === 'connected' && !!acc.token,
        connectedAt: acc.connectedAt,
        lastPollAt: acc.lastPollAt,
        lastError: acc.lastError
      };
    });
  }

  status() {
    const counts = this.store.countBotAccounts();
    if (this.mode === 'mock') {
      return {
        mode: 'mock',
        connected: true,
        status: 'mock',
        publicUrl: this.config.publicUrl,
        connectedCount: counts.mock + counts.connected,
        expiredCount: 0,
        totalCount: counts.total
      };
    }
    const connectedCount = counts.connected;
    const expiredCount = counts.expired;
    return {
      mode: 'ilink',
      connected: connectedCount > 0,
      status: connectedCount > 0 ? 'connected' : expiredCount > 0 ? 'expired' : 'idle',
      publicUrl: this.config.publicUrl,
      connectedCount,
      expiredCount,
      totalCount: counts.total
    };
  }

  async disconnectUser(userId, { actor = 'admin', detail = null } = {}) {
    const user = this.store.getUser(userId);
    const acc = this.store.getBotAccount(userId);
    this.stopUserPoll(userId);
    this.contextTokens.delete(userId);
    if (acc?.wechatUserId) this.contextTokens.delete(acc.wechatUserId);
    for (const key of [...this.typingTickets.keys()]) {
      if (key.startsWith(`${userId}:`)) this.typingTickets.delete(key);
    }
    if (acc) {
      this.store.updateBotAccount(userId, {
        token: null,
        baseUrl: null,
        ilinkBotId: null,
        status: 'disconnected',
        connectedAt: null,
        lastPollAt: null,
        lastError: null,
        pollCursor: null
      });
    }
    this.store.addLog({
      actor,
      action: 'bot.disconnect',
      target: userId,
      detail: detail || `断开用户「${user?.displayName || userId}」的微信 ClawBot 连接`,
      createdAt: this.now()
    });
    return this.status();
  }
}
