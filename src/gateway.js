import { renderTemplate } from './templates.js';
import { redactText, sanitizeError } from './redact.js';
import { createWebhookNotifier } from './webhook.js';
import { startOfDay } from './util.js';

const APPLY_TEXTS = new Set(['申请', '申请使用', '开通', 'apply']);

function normalizeText(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, 4000);
}

function defaultDisplayName(wechatUserId) {
  const compact = String(wechatUserId).replace(/[^A-Za-z0-9]/g, '');
  const tail = compact.slice(-4).toUpperCase().padStart(4, '0');
  return `微信用户 ${tail}`;
}

export function publicUser(user) {
  return {
    id: user.id,
    displayName: user.displayName,
    status: user.status,
    role: user.role,
    note: user.note,
    source: user.source,
    createdAt: user.createdAt,
    approvedAt: user.approvedAt,
    lastSeenAt: user.lastSeenAt,
    messageCount: user.messageCount
  };
}

/**
 * 消息网关：所有进入 AI 服务的消息都先经过这里完成鉴权，并负责用户扫码开启 ClawBot 时的准入校验。
 *
 * 权限判定完全实时查库，不缓存白名单：
 *   - active  → 交给 AI 服务 / 业务插件处理
 *   - pending → 回复「等待审核」
 *   - revoked → 立即拒绝（移除权限即时生效）
 *   - 新用户  → 自动建立待审核档案并引导通过邀请扫码接入
 */
export class Gateway {
  constructor({ store, handler, config, logger = console, now = () => Date.now() }) {
    this.store = store;
    this.handler = handler;
    this.config = config;
    this.logger = logger;
    this.now = now;
    this.queues = new Map();
    this.rateBuckets = new Map();
    this.maxUsers = config.maxUsers ?? 0;
    this.dailyMessageLimit = config.dailyMessageLimit ?? 0;
    this.webhook = createWebhookNotifier({
      url: config.webhookUrl,
      secret: config.webhookSecret,
      instanceId: store?.getSetting?.('instance_id', '') || '',
      logger
    });
  }

  /** 新用户数达到上限（MAX_USERS）后不再建档。 */
  userCapReached() {
    const max = this.maxUsers;
    return max > 0 && this.store.countUsersByStatus().total >= max;
  }

  async rejectUserCap(env, replies, now, wechatUserId) {
    const max = this.maxUsers;
    this.audit('limit.reached', null, `新用户 ${wechatUserId} 因用户数达到上限（${max} 人）被拦截`, 'system', now);
    this.webhook.emit('user.limit_reached', { wechatUserId, maxUsers: max });
    await this.send(env, null, this.render('msg_limit', { limit: max }), replies, { enforceActive: false });
    return { outcome: 'limit_reached', replies };
  }

  render(key, vars = {}) {
    const settings = this.store.getSettings();
    const template = settings[key] ?? '';
    return renderTemplate(template, { bot: settings.bot_name || 'AI 助手', ...vars });
  }

  audit(action, target, detail, actor = 'system', now = this.now()) {
    this.store.addLog({ actor, action, target, detail, createdAt: now });
  }

  allowRate(wechatUserId, now) {
    const limit = this.config.rateLimitPerMinute;
    const windowStart = now - 60_000;
    const buckets = (this.rateBuckets.get(wechatUserId) || []).filter((t) => t > windowStart);
    if (buckets.length >= limit) {
      this.rateBuckets.set(wechatUserId, buckets);
      return false;
    }
    buckets.push(now);
    this.rateBuckets.set(wechatUserId, buckets);
    return true;
  }

  enqueue(key, task) {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.then(task, task);
    const tracked = run.then(
      () => undefined,
      () => undefined
    );
    this.queues.set(key, tracked);
    tracked.finally(() => {
      if (this.queues.get(key) === tracked) this.queues.delete(key);
    });
    return run;
  }

  /**
   * 用户扫描微信官方 ClawBot 二维码（直连扫码或通过邀请）并在微信确认开启后调用：
   *   - 已移除权限的用户：直接拒绝，不能通过重新扫码激活
   *   - 已授权用户重新扫码（例如凭证过期重连）：直接刷新其 ClawBot 凭证，不额外消耗邀请名额
   *   - 新用户 / 待审核用户：校验准入与人数上限 → 建档/更新 → 写入该用户专属 ClawBot 凭证
   */
  async completeConnect({
    inviteId = null,
    label = '',
    autoApprove = true,
    wechatUserId,
    ilinkBotId = null,
    token = null,
    baseUrl = null,
    mode = 'ilink',
    now = this.now()
  }) {
    const wxId = String(wechatUserId || '').trim();
    if (!wxId) {
      return { ok: false, outcome: 'invalid_user', reason: 'invalid_user', error: '未能识别微信身份，请重试。' };
    }

    return this.enqueue(`connect:${wxId}`, async () => {
      let invite = null;
      if (inviteId) {
        invite = this.store.getInvite(inviteId);
        if (!invite) {
          this.audit('connect.rejected', null, `扫码接入失败（${wxId}）：邀请不存在`, 'user', now);
          return { ok: false, outcome: 'rejected', reason: 'invite_missing', error: '邀请链接不存在。' };
        }
        if (invite.status !== 'active') {
          this.audit('connect.rejected', null, `扫码接入失败（${wxId}）：邀请「${invite.title}」已作废`, 'user', now);
          return { ok: false, outcome: 'rejected', reason: 'invite_revoked', error: '该邀请已作废，请联系管理员重新获取。' };
        }
        if (invite.expiresAt && invite.expiresAt <= now) {
          this.audit('connect.rejected', null, `扫码接入失败（${wxId}）：邀请「${invite.title}」已过期`, 'user', now);
          return { ok: false, outcome: 'rejected', reason: 'invite_expired', error: '该邀请已过期，请联系管理员重新获取。' };
        }
      }

      const existing = this.store.getUserByWechat(wxId);
      if (existing && existing.status === 'revoked') {
        this.audit('access.denied', existing.id, `已拒绝 ${wxId} 扫码接入：访问权限已被移除，不能再次接入`, 'system', now);
        this.webhook.emit('access.denied', { userId: existing.id, wechatUserId: wxId, reason: 'revoked_connect' });
        return {
          ok: false,
          outcome: 'revoked',
          reason: 'revoked',
          userStatus: 'revoked',
          error: this.render('msg_revoked')
        };
      }

      const accountStatus = mode === 'mock' ? 'mock' : 'connected';

      // 已授权用户重新扫码（如凭证过期后重连）：直接刷新凭证，不额外扣减邀请名额
      if (existing && existing.status === 'active') {
        this.store.upsertBotAccount(existing.id, {
          wechatUserId: wxId,
          token,
          baseUrl,
          ilinkBotId,
          status: accountStatus,
          connectedAt: now,
          lastError: null,
          pollCursor: null
        });
        this.audit('bot.connect', existing.id, `用户「${existing.displayName}」重新连接微信 ClawBot`, 'user', now);
        return {
          ok: true,
          outcome: 'reconnected',
          user: publicUser(existing),
          invite: invite ? { id: invite.id, title: invite.title } : null
        };
      }

      // 新用户或待审核用户：校验邀请名额与人数上限
      if (invite && invite.maxUses > 0 && invite.usedCount >= invite.maxUses) {
        this.audit('connect.rejected', existing?.id ?? null, `扫码接入失败（${wxId}）：邀请「${invite.title}」名额已用完`, 'user', now);
        return { ok: false, outcome: 'rejected', reason: 'invite_exhausted', error: '邀请名额已用完，请联系管理员。' };
      }
      if (!existing && this.userCapReached()) {
        const max = this.maxUsers;
        this.audit('limit.reached', null, `新用户 ${wxId} 因用户数达到上限（${max} 人）被拦截`, 'system', now);
        this.webhook.emit('user.limit_reached', { wechatUserId: wxId, maxUsers: max });
        return {
          ok: false,
          outcome: 'limit_reached',
          reason: 'limit_reached',
          error: this.render('msg_limit', { limit: max })
        };
      }

      const shouldAutoApprove = invite ? !!invite.autoApprove : autoApprove !== false;
      const nextStatus = shouldAutoApprove ? 'active' : 'pending';
      const cleanLabel = invite ? '' : String(label || '').trim().slice(0, 40);
      let target;
      if (existing) {
        const patch = {
          source: invite ? 'invite' : 'qr',
          inviteId: invite?.id || existing.inviteId || null,
          status: nextStatus,
          approvedAt: shouldAutoApprove ? now : null,
          revokedAt: null
        };
        if (cleanLabel && existing.displayName.startsWith('微信用户 ')) {
          patch.displayName = cleanLabel;
        }
        target = this.store.updateUser(existing.id, patch);
      } else {
        target = this.store.createUser({
          displayName: cleanLabel || defaultDisplayName(wxId),
          wechatUserId: wxId,
          status: nextStatus,
          source: invite ? 'invite' : 'qr',
          inviteId: invite?.id || null,
          createdAt: now,
          approvedAt: shouldAutoApprove ? now : null
        });
      }

      if (invite) this.store.incrementInviteUse(invite.id);
      this.store.upsertBotAccount(target.id, {
        wechatUserId: wxId,
        token,
        baseUrl,
        ilinkBotId,
        status: accountStatus,
        connectedAt: now,
        lastError: null,
        pollCursor: null
      });

      this.audit(
        'user.bind',
        target.id,
        invite
          ? `通过邀请「${invite.title}」开启微信 ClawBot：${wxId}（${shouldAutoApprove ? '自动通过' : '需人工审核'}）`
          : `扫码开启微信 ClawBot：${target.displayName}（${wxId}，${shouldAutoApprove ? '自动通过' : '需人工审核'}）`,
        'user',
        now
      );
      this.audit('bot.connect', target.id, `用户「${target.displayName}」已连接微信 ClawBot`, 'system', now);
      this.webhook.emit('user.bound', {
        userId: target.id,
        wechatUserId: wxId,
        inviteId: invite?.id || null,
        inviteTitle: invite?.title || cleanLabel || '直接扫码接入',
        autoApprove: shouldAutoApprove,
        status: target.status
      });

      return {
        ok: true,
        outcome: shouldAutoApprove ? 'connected' : 'connected_pending',
        user: publicUser(target),
        invite: invite ? { id: invite.id, title: invite.title } : null
      };
    });
  }

  /**
   * 入站消息入口。envelope: { userId?, wechatUserId, text, contextToken?, messageId?, send?, typing? }
   * 返回 { outcome, replies }。
   */
  async handleInbound(envelope) {
    const wechatUserId = String(envelope.wechatUserId || '').trim();
    const queueKey = envelope.userId || wechatUserId;
    if (!queueKey) return { outcome: 'invalid_sender', replies: [] };
    const text = normalizeText(envelope.text);
    const replies = [];
    const result = await this.enqueue(queueKey, async () => {
      const now = this.now();
      if (!this.allowRate(queueKey, now)) return { outcome: 'rate_limited', replies };
      try {
        return await this.process({ ...envelope, wechatUserId, text, replies, now });
      } catch (err) {
        this.logger.error?.(`[gateway] process failed: ${err?.stack || err}`);
        return { outcome: 'error', replies, error: String(err?.message || err) };
      }
    });
    return { ...result, replies };
  }

  recordInbound(user, text, now, kind = 'in') {
    if (!user) return;
    this.store.addMessage({
      userId: user.id,
      wechatUserId: user.wechatUserId,
      direction: 'in',
      content: text || '（空消息）',
      kind,
      createdAt: now
    });
  }

  async process(env) {
    const { userId, wechatUserId, text, now, replies } = env;
    let user = (userId ? this.store.getUser(userId) : null) || this.store.getUserByWechat(wechatUserId);

    // 1) 首次出现的微信用户：自动建档为待审核（人数达到上限时直接拒绝）
    if (!user) {
      if (this.userCapReached()) return this.rejectUserCap(env, replies, now, wechatUserId);
      user = this.store.createUser({
        displayName: defaultDisplayName(wechatUserId),
        wechatUserId,
        status: 'pending',
        source: 'direct',
        createdAt: now
      });
      this.recordInbound(user, text, now);
      const applied = APPLY_TEXTS.has(text.toLowerCase());
      const preview = redactText(text, { max: 24 });
      this.audit('user.request', user.id, `新用户 ${wechatUserId} 发来消息：「${preview || '（空消息）'}」`, 'user', now);
      await this.send(env, user, this.render(applied ? 'msg_applied' : 'msg_unknown'), replies, { enforceActive: false });
      return { outcome: applied ? 'applied' : 'unknown', replies, user: publicUser(user) };
    }

    // 2) 非 active 状态
    this.recordInbound(user, text, now);

    if (user.status === 'pending') {
      if (APPLY_TEXTS.has(text.toLowerCase())) {
        await this.send(env, user, this.render('msg_applied'), replies, { enforceActive: false });
        return { outcome: 'applied_again', replies };
      }
      await this.send(env, user, this.render('msg_pending'), replies, { enforceActive: false });
      return { outcome: 'pending', replies };
    }

    if (user.status === 'revoked') {
      this.audit('access.denied', user.id, `已拒绝 ${wechatUserId || user.wechatUserId} 的消息：访问权限已被移除`, 'system', now);
      this.webhook.emit('access.denied', { userId: user.id, wechatUserId: wechatUserId || user.wechatUserId, reason: 'revoked' });
      await this.send(env, user, this.render('msg_revoked'), replies, { enforceActive: false });
      return { outcome: 'revoked', replies };
    }

    // 3) active：先检查每日消息额度，再交给 AI 服务 / 业务插件
    const dailyLimit = this.dailyMessageLimit;
    if (dailyLimit > 0 && this.store.countUserMessagesSince(user.id, startOfDay(now)) > dailyLimit) {
      this.audit('quota.exceeded', user.id, `用户 ${wechatUserId || user.wechatUserId} 今日消息数已超过上限（${dailyLimit} 条/天）`, 'system', now);
      this.webhook.emit('quota.exceeded', { userId: user.id, wechatUserId: wechatUserId || user.wechatUserId, limit: dailyLimit });
      await this.send(env, user, this.render('msg_quota', { limit: dailyLimit }), replies, { enforceActive: true });
      return { outcome: 'quota_exceeded', replies };
    }
    user = this.store.touchUserInbound(user.id, now);
    return this.runHandler({ env, user, text, now, replies });
  }

  async runHandler({ env, user, text, now, replies }) {
    try {
      await env.typing?.();
    } catch {
      /* 输入状态失败不影响主流程 */
    }

    const ctx = {
      text,
      messageId: env.messageId || null,
      user: {
        ...publicUser(user),
        roleLabel: user.role === 'vip' ? 'VIP 用户' : user.role === 'staff' ? '工作人员' : '普通用户'
      },
      history: this.store.listMessagesByUser(user.id, 12),
      bot: { name: this.store.getSetting('bot_name', 'AI 助手') },
      platform: { now: () => this.now() },
      reply: (content) => this.send(env, user, content, replies, { enforceActive: true, kind: 'chat' })
    };

    let output;
    try {
      output = await this.handler.handle(ctx);
    } catch (err) {
      this.logger.error?.(`[gateway] handler error: ${err?.stack || err}`);
      this.audit('bot.error', user.id, sanitizeError(err?.message || err, 200), 'system', now);
      await this.send(env, user, '抱歉，服务暂时不可用，请稍后再试。', replies);
      return { outcome: 'handler_error', replies };
    }

    if (typeof output === 'string' && output.trim()) {
      await this.send(env, user, output, replies, { kind: 'chat' });
    } else if (Array.isArray(output)) {
      for (const item of output) {
        if (typeof item === 'string' && item.trim()) await this.send(env, user, item, replies, { kind: 'chat' });
      }
    }

    // 处理期间管理员可能已经移除权限：发送前 send() 会再次校验 active，未发出则不回复
    const fresh = this.store.getUser(user.id);
    if (!fresh || fresh.status !== 'active') return { outcome: 'revoked_midflight', replies };
    return { outcome: replies.length ? 'replied' : 'noop', replies };
  }

  /** 发送一条平台消息并记录到会话。enforceActive=true 时会在发送前重新确认用户仍为 active。 */
  async send(env, userOrId, content, replies, { enforceActive = true, kind = 'platform' } = {}) {
    const text = String(content ?? '').trim();
    if (!text) return false;
    const user = typeof userOrId === 'string' ? this.store.getUser(userOrId) : userOrId;
    if (enforceActive) {
      const fresh = user?.id ? this.store.getUser(user.id) : null;
      if (!fresh || fresh.status !== 'active') return false;
    }
    try {
      if (env.send) await env.send(text);
    } catch (err) {
      this.logger.error?.(`[gateway] send failed: ${sanitizeError(err?.message || err, 200)}`);
      // 发送失败只记录「未送达」，不把回复原文写进系统消息（避免敏感内容二次落库）
      this.store.addMessage({
        userId: user?.id ?? null,
        wechatUserId: env.wechatUserId || user?.wechatUserId || null,
        direction: 'system',
        content: `[发送失败] 回复未送达（${text.length} 字，内容不记录）`,
        kind: 'system',
        createdAt: this.now()
      });
      return false;
    }
    this.store.addMessage({
      userId: user?.id ?? null,
      wechatUserId: env.wechatUserId || user?.wechatUserId || null,
      direction: 'out',
      content: text,
      kind,
      createdAt: this.now()
    });
    replies.push(text);
    return true;
  }
}
