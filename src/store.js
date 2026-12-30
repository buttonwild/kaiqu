import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isEncrypted, createSecretBox } from './secrets.js';
import { DEFAULT_TEMPLATES } from './templates.js';

const USER_COLUMNS = {
  displayName: 'display_name',
  wechatUserId: 'wechat_user_id',
  status: 'status',
  role: 'role',
  note: 'note',
  source: 'source',
  inviteId: 'invite_id',
  updatedAt: 'updated_at',
  approvedAt: 'approved_at',
  revokedAt: 'revoked_at',
  lastSeenAt: 'last_seen_at',
  messageCount: 'message_count'
};

const BOT_ACCOUNT_COLUMNS = {
  wechatUserId: 'wechat_user_id',
  token: 'token',
  baseUrl: 'base_url',
  ilinkBotId: 'ilink_bot_id',
  status: 'status',
  connectedAt: 'connected_at',
  lastPollAt: 'last_poll_at',
  lastError: 'last_error',
  pollCursor: 'poll_cursor'
};

const toUser = (r) =>
  r
    ? {
        id: r.id,
        displayName: r.display_name,
        wechatUserId: r.wechat_user_id,
        status: r.status,
        role: r.role,
        note: r.note,
        source: r.source,
        inviteId: r.invite_id,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        approvedAt: r.approved_at,
        revokedAt: r.revoked_at,
        lastSeenAt: r.last_seen_at,
        messageCount: r.message_count
      }
    : null;

const toInvite = (r) =>
  r
    ? {
        id: r.id,
        code: r.code,
        title: r.title,
        note: r.note,
        maxUses: r.max_uses,
        usedCount: r.used_count,
        autoApprove: !!r.auto_approve,
        status: r.status,
        expiresAt: r.expires_at,
        createdAt: r.created_at
      }
    : null;

const toMessage = (r) => ({
  id: r.id,
  userId: r.user_id,
  wechatUserId: r.wechat_user_id,
  direction: r.direction,
  content: r.content,
  kind: r.kind || '',
  createdAt: r.created_at
});

const toLog = (r) => ({
  id: r.id,
  actor: r.actor,
  action: r.action,
  target: r.target,
  detail: r.detail,
  createdAt: r.created_at
});

const AUDIT_GENESIS = 'genesis';

/** 审计哈希链：每条记录把上一条的 hash 与当前内容一起做 SHA-256，任何改动都会让后续校验失败。 */
function computeAuditHash(prevHash, row) {
  const payload = JSON.stringify([
    prevHash,
    row.actor ?? null,
    row.action ?? null,
    row.target ?? null,
    row.detail ?? null,
    row.createdAt ?? row.created_at ?? null
  ]);
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

const parseAgentConfig = (raw) => {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
};

const toAgent = (r) =>
  r
    ? {
        id: r.id,
        name: r.name,
        description: r.description,
        type: r.type,
        config: parseAgentConfig(r.config),
        enabled: !!r.enabled,
        isDefault: !!r.is_default,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      }
    : null;

const toBotAccount = (r) =>
  r
    ? {
        userId: r.user_id,
        wechatUserId: r.wechat_user_id,
        token: r.token,
        baseUrl: r.base_url,
        ilinkBotId: r.ilink_bot_id,
        status: r.status,
        connectedAt: r.connected_at,
        lastPollAt: r.last_poll_at,
        lastError: r.last_error,
        pollCursor: r.poll_cursor
      }
    : null;

export class Store {
  /**
   * @param {string} dbPath
   * @param {object} [opts]
   * @param {{encrypt:Function,decrypt:Function,decryptSafe:Function,source:string}} [opts.secretBox]
   *   静态凭证加密盒；不传时：文件库用同目录 .master.key（自动生成，0600），内存库用进程内随机密钥。
   */
  constructor(dbPath, { secretBox = null } = {}) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        /* ignore */
      }
    }
    this.secretBox =
      secretBox ||
      createSecretBox(dbPath === ':memory:' ? {} : { keyFile: path.join(path.dirname(dbPath), '.master.key') });
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.ensureInstanceIdentity();
    this.migrateSecrets();
    this.backfillAuditChain();
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        password_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        token TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_prefs (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, key)
      );
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        config TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_sessions (
        user_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, agent_id)
      );
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        wechat_user_id TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending',
        role TEXT NOT NULL DEFAULT 'member',
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'direct',
        invite_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        approved_at INTEGER,
        revoked_at INTEGER,
        last_seen_at INTEGER,
        message_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        max_uses INTEGER NOT NULL DEFAULT 0,
        used_count INTEGER NOT NULL DEFAULT 0,
        auto_approve INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        expires_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        wechat_user_id TEXT,
        direction TEXT NOT NULL,
        content TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, id);
      CREATE INDEX IF NOT EXISTS idx_messages_time ON messages(created_at);
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        detail TEXT,
        created_at INTEGER NOT NULL,
        prev_hash TEXT,
        hash TEXT
      );
      CREATE TABLE IF NOT EXISTS usage_counters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_counters(user_id, kind, created_at);
      CREATE TABLE IF NOT EXISTS bot_accounts (
        user_id TEXT PRIMARY KEY,
        wechat_user_id TEXT UNIQUE,
        token TEXT,
        base_url TEXT,
        ilink_bot_id TEXT,
        status TEXT NOT NULL DEFAULT 'disconnected',
        connected_at INTEGER,
        last_poll_at INTEGER,
        last_error TEXT,
        poll_cursor TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_bot_accounts_status ON bot_accounts(status);
    `);

    // 兼容旧库：消息表补充 kind 列（in / chat / platform / system）
    const messageColumns = this.db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
    if (!messageColumns.includes('kind')) {
      this.db.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT ''");
    }
    // 兼容旧库：审计表补充哈希链列，并为历史记录补算链
    const auditColumns = this.db.prepare('PRAGMA table_info(audit_logs)').all().map((c) => c.name);
    if (!auditColumns.includes('prev_hash')) this.db.exec('ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT');
    if (!auditColumns.includes('hash')) this.db.exec('ALTER TABLE audit_logs ADD COLUMN hash TEXT');

    const insertSetting = this.db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(DEFAULT_TEMPLATES)) insertSetting.run(key, value);
  }

  /** 每个部署实例一个唯一标识（水印 / 响应头 / 泄露溯源用），首次启动生成后固定。 */
  ensureInstanceIdentity() {
    if (!this.getSetting('instance_id')) {
      this.setSetting('instance_id', crypto.randomBytes(4).toString('hex'));
    }
  }

  getInstance() {
    const id = this.getSetting('instance_id', '');
    const label = this.getSetting('instance_label', '');
    return { id, label };
  }

  /** 把历史明文凭证原地加密：每个用户的 bot_token 与 Agent 访问令牌。 */
  migrateSecrets() {
    const updateBot = this.db.prepare('UPDATE bot_accounts SET token = ? WHERE user_id = ?');
    for (const row of this.db.prepare('SELECT user_id, token FROM bot_accounts WHERE token IS NOT NULL').all()) {
      if (row.token && !isEncrypted(row.token)) {
        updateBot.run(this.secretBox.encrypt(String(row.token)), row.user_id);
      }
    }
    const updateAgent = this.db.prepare('UPDATE agents SET config = ? WHERE id = ?');
    for (const row of this.db.prepare('SELECT id, config FROM agents').all()) {
      const cfg = parseAgentConfig(row.config);
      if (cfg.token && !isEncrypted(cfg.token)) {
        cfg.token = this.secretBox.encrypt(String(cfg.token));
        updateAgent.run(JSON.stringify(cfg), row.id);
      }
    }
  }

  /**
   * 只给旧库（hash 为空）的历史记录补算哈希链；已有哈希的记录即使对不上也不改写，
   * 否则启动时会把被篡改/删除的痕迹「自动修好」，校验就失去意义了。
   */
  backfillAuditChain() {
    const rows = this.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
    const update = this.db.prepare('UPDATE audit_logs SET prev_hash = ?, hash = ? WHERE id = ?');
    let prev = AUDIT_GENESIS;
    for (const r of rows) {
      if (r.hash) {
        prev = r.hash;
        continue;
      }
      const expected = computeAuditHash(prev, r);
      update.run(prev, expected, r.id);
      prev = expected;
    }
  }

  /** 写入前加密配置里的明文令牌（已是密文则保持原样）。 */
  serializeAgentConfig(config) {
    const cfg = { ...(config || {}) };
    if (cfg.token) cfg.token = this.secretBox.encrypt(String(cfg.token));
    return JSON.stringify(cfg);
  }

  rowToAgent(row) {
    const agent = toAgent(row);
    if (agent?.config?.token) {
      agent.config.token = this.secretBox.decryptSafe(agent.config.token) || '';
    }
    return agent;
  }

  rowToBotAccount(row) {
    const acc = toBotAccount(row);
    if (acc?.token) {
      const plain = this.secretBox.decryptSafe(acc.token);
      if (plain === null) {
        acc.token = null;
        acc.lastError = acc.lastError || '凭证无法解密（主密钥变更或数据损坏），请重新扫码连接';
      } else {
        acc.token = plain;
      }
    }
    return acc;
  }

  // ---------------------------------------------------------------- settings
  getSetting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  getSettings() {
    const out = {};
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
    return out;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  setSettings(obj) {
    for (const [key, value] of Object.entries(obj)) this.setSetting(key, value);
  }

  // ---------------------------------------------------------------- admin auth
  getAdmin() {
    return this.db.prepare('SELECT id, password_hash, updated_at FROM admins WHERE id = 1').get() || null;
  }

  setAdminPassword(passwordHash, now = Date.now()) {
    this.db
      .prepare(
        'INSERT INTO admins (id, password_hash, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at'
      )
      .run(passwordHash, now);
  }

  createAdminSession(token, createdAt, expiresAt) {
    this.db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(createdAt);
    this.db.prepare('INSERT INTO admin_sessions (token, created_at, expires_at) VALUES (?, ?, ?)').run(token, createdAt, expiresAt);
  }

  hasAdminSession(token, now = Date.now()) {
    if (!token) return false;
    const row = this.db.prepare('SELECT expires_at FROM admin_sessions WHERE token = ?').get(token);
    return !!row && row.expires_at > now;
  }

  deleteAdminSession(token) {
    this.db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
  }

  // ---------------------------------------------------------------- users
  listUsers({ status = 'all', q = '' } = {}) {
    const where = [];
    const params = [];
    if (status && status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }
    const keyword = String(q || '').trim();
    if (keyword) {
      where.push('(display_name LIKE ? OR wechat_user_id LIKE ? OR note LIKE ? OR id LIKE ?)');
      const like = `%${keyword}%`;
      params.push(like, like, like, like);
    }
    const sql = `SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`;
    return this.db.prepare(sql).all(...params).map(toUser);
  }

  getUser(id) {
    return toUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  }

  getUserByWechat(wechatUserId) {
    if (!wechatUserId) return null;
    return toUser(this.db.prepare('SELECT * FROM users WHERE wechat_user_id = ?').get(wechatUserId));
  }

  createUser(input) {
    const now = input.createdAt ?? Date.now();
    const user = {
      id: input.id || `u_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      displayName: input.displayName,
      wechatUserId: input.wechatUserId ?? null,
      status: input.status || 'pending',
      role: input.role || 'member',
      note: input.note || '',
      source: input.source || 'direct',
      inviteId: input.inviteId ?? null,
      createdAt: now,
      updatedAt: now,
      approvedAt: input.approvedAt ?? null,
      revokedAt: null,
      lastSeenAt: null,
      messageCount: 0
    };
    this.db
      .prepare(
        `INSERT INTO users (id, display_name, wechat_user_id, status, role, note, source, invite_id, created_at, updated_at, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        user.id,
        user.displayName,
        user.wechatUserId,
        user.status,
        user.role,
        user.note,
        user.source,
        user.inviteId,
        user.createdAt,
        user.updatedAt,
        user.approvedAt
      );
    return this.getUser(user.id);
  }

  updateUser(id, patch) {
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = USER_COLUMNS[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      params.push(value);
    }
    if (!sets.length) return this.getUser(id);
    if (!('updatedAt' in patch)) {
      sets.push('updated_at = ?');
      params.push(Date.now());
    }
    params.push(id);
    this.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return this.getUser(id);
  }

  touchUserInbound(id, now = Date.now()) {
    this.db
      .prepare('UPDATE users SET last_seen_at = ?, message_count = message_count + 1 WHERE id = ?')
      .run(now, id);
    return this.getUser(id);
  }

  deleteUser(id) {
    this.db.prepare('DELETE FROM bot_accounts WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM agent_sessions WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM user_prefs WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM usage_counters WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM messages WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  countUsersByStatus() {
    const counts = { pending: 0, active: 0, revoked: 0 };
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS c FROM users GROUP BY status').all()) {
      counts[row.status] = row.c;
    }
    return { ...counts, total: counts.pending + counts.active + counts.revoked };
  }

  countUsersSince(ts) {
    return this.db.prepare('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?').get(ts).c;
  }

  // ---------------------------------------------------------------- invites
  listInvites() {
    return this.db.prepare('SELECT * FROM invites ORDER BY created_at DESC').all().map(toInvite);
  }

  getInvite(id) {
    return toInvite(this.db.prepare('SELECT * FROM invites WHERE id = ?').get(id));
  }

  getInviteByCode(code) {
    return toInvite(this.db.prepare('SELECT * FROM invites WHERE code = ?').get(code));
  }

  createInvite(input) {
    const invite = {
      id: input.id || `inv_${Math.random().toString(36).slice(2, 10)}`,
      code: input.code,
      title: input.title,
      note: input.note || '',
      maxUses: input.maxUses ?? 0,
      usedCount: 0,
      autoApprove: input.autoApprove === false ? 0 : 1,
      status: 'active',
      expiresAt: input.expiresAt ?? null,
      createdAt: input.createdAt ?? Date.now()
    };
    this.db
      .prepare(
        `INSERT INTO invites (id, code, title, note, max_uses, used_count, auto_approve, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        invite.id,
        invite.code,
        invite.title,
        invite.note,
        invite.maxUses,
        invite.usedCount,
        invite.autoApprove,
        invite.status,
        invite.expiresAt,
        invite.createdAt
      );
    return this.getInvite(invite.id);
  }

  incrementInviteUse(id) {
    this.db.prepare('UPDATE invites SET used_count = used_count + 1 WHERE id = ?').run(id);
  }

  updateInviteStatus(id, status) {
    this.db.prepare('UPDATE invites SET status = ? WHERE id = ?').run(status, id);
  }

  deleteInvite(id) {
    this.db.prepare('DELETE FROM invites WHERE id = ?').run(id);
  }

  countUsableInvites(now = Date.now()) {
    return this.db
      .prepare(
        "SELECT COUNT(*) AS c FROM invites WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND (max_uses = 0 OR used_count < max_uses)"
      )
      .get(now).c;
  }

  // ---------------------------------------------------------------- messages
  addMessage({ userId, wechatUserId, direction, content, kind = '', createdAt }) {
    const ts = createdAt ?? Date.now();
    this.db
      .prepare('INSERT INTO messages (user_id, wechat_user_id, direction, content, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId ?? null, wechatUserId ?? null, direction, content, kind || '', ts);
    return ts;
  }

  listMessagesByUser(userId, limit = 100) {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit);
    return rows.map(toMessage).reverse();
  }

  recentMessages(limit = 8) {
    return this.db
      .prepare(
        `SELECT m.*, u.display_name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT ?`
      )
      .all(limit)
      .map((r) => ({ ...toMessage(r), userName: r.user_name }))
      .reverse();
  }

  messageStatsSince(sinceTs) {
    const rows = this.db
      .prepare('SELECT direction, created_at FROM messages WHERE created_at >= ? ORDER BY created_at ASC')
      .all(sinceTs);
    return rows.map((r) => ({ direction: r.direction, createdAt: r.created_at }));
  }

  // ---------------------------------------------------------------- audit logs（哈希链）
  addLog({ actor, action, target = null, detail = null, createdAt }) {
    const ts = createdAt ?? Date.now();
    const detailText = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : null;
    const head = this.db.prepare('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1').get();
    const prevHash = head?.hash || AUDIT_GENESIS;
    const hash = computeAuditHash(prevHash, { actor, action, target, detail: detailText, createdAt: ts });
    const info = this.db
      .prepare('INSERT INTO audit_logs (actor, action, target, detail, created_at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(actor, action, target, detailText, ts, prevHash, hash);
    return Number(info.lastInsertRowid);
  }

  /** 从第一条开始重算整条哈希链；任何记录被改动 / 删除 / 重排都会定位到 brokenAt。 */
  verifyAuditChain() {
    const rows = this.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
    let prev = AUDIT_GENESIS;
    for (const row of rows) {
      const expected = computeAuditHash(prev, row);
      if (row.prev_hash !== prev || row.hash !== expected) {
        return { ok: false, total: rows.length, verified: rows.filter((r) => r.id < row.id).length, brokenAt: row.id, head: prev };
      }
      prev = expected;
    }
    return { ok: true, total: rows.length, verified: rows.length, brokenAt: null, head: prev };
  }

  /** 导出审计（含哈希链字段），按时间正序。 */
  auditChainRows() {
    return this.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
  }

  /** 某用户今天发来的业务消息数（不含平台提示消息），用于每日额度。 */
  countUserMessagesSince(userId, sinceTs) {
    return this.db
      .prepare("SELECT COUNT(*) AS c FROM messages WHERE user_id = ? AND direction = 'in' AND kind IN ('', 'in') AND created_at >= ?")
      .get(userId, sinceTs).c;
  }

  listLogs({ limit = 100, offset = 0 } = {}) {
    return this.db
      .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
      .map(toLog);
  }

  countLogs() {
    return this.db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c;
  }

  // ---------------------------------------------------------------- 用量计数（与审计解耦）
  recordUsage(userId, kind, createdAt = Date.now()) {
    this.db.prepare('INSERT INTO usage_counters (user_id, kind, created_at) VALUES (?, ?, ?)').run(userId, kind, createdAt);
  }

  countUsage(userId, kind, sinceTs) {
    return this.db
      .prepare('SELECT COUNT(*) AS c FROM usage_counters WHERE user_id = ? AND kind = ? AND created_at >= ?')
      .get(userId, kind, sinceTs).c;
  }

  // ---------------------------------------------------------------- user prefs / AI sessions
  getPref(userId, key) {
    const row = this.db.prepare('SELECT value FROM user_prefs WHERE user_id = ? AND key = ?').get(userId, key);
    return row ? row.value : null;
  }

  setPref(userId, key, value, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO user_prefs (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(userId, key, String(value), now);
  }

  deletePref(userId, key) {
    this.db.prepare('DELETE FROM user_prefs WHERE user_id = ? AND key = ?').run(userId, key);
  }

  // ---------------------------------------------------------------- agents（业务智能体）
  listAgents() {
    return this.db
      .prepare('SELECT * FROM agents ORDER BY is_default DESC, created_at ASC')
      .all()
      .map((row) => this.rowToAgent(row));
  }

  getAgent(id) {
    return this.rowToAgent(this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id));
  }

  createAgent(input) {
    const now = input.createdAt ?? Date.now();
    const id = input.id || `agt_${Math.random().toString(36).slice(2, 10)}`;
    this.db
      .prepare(
        `INSERT INTO agents (id, name, description, type, config, enabled, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.description || '',
        input.type,
        this.serializeAgentConfig(input.config),
        input.enabled === false ? 0 : 1,
        input.isDefault ? 1 : 0,
        now,
        now
      );
    return this.getAgent(id);
  }

  updateAgent(id, patch) {
    const columns = { name: 'name', description: 'description', type: 'type', enabled: 'enabled', isDefault: 'is_default' };
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'config') {
        sets.push('config = ?');
        params.push(this.serializeAgentConfig(value));
      } else if (columns[key]) {
        sets.push(`${columns[key]} = ?`);
        params.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
      }
    }
    if (!sets.length) return this.getAgent(id);
    if (!('updatedAt' in patch)) {
      sets.push('updated_at = ?');
      params.push(Date.now());
    }
    params.push(id);
    this.db.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return this.getAgent(id);
  }

  deleteAgent(id) {
    this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM agent_sessions WHERE agent_id = ?').run(id);
  }

  setDefaultAgent(id) {
    this.db
      .prepare('UPDATE agents SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END, updated_at = ? WHERE is_default = 1 OR id = ?')
      .run(id, Date.now(), id);
  }

  /** 保证默认智能体指向一个启用中的条目（没有启用项时清空默认标记）。 */
  ensureDefaultAgent() {
    const agents = this.listAgents();
    const enabled = agents.filter((a) => a.enabled);
    if (!enabled.length) {
      if (agents.some((a) => a.isDefault)) this.db.prepare('UPDATE agents SET is_default = 0').run();
      return;
    }
    if (!enabled.some((a) => a.isDefault)) this.setDefaultAgent(enabled[0].id);
  }

  getAgentSession(userId, agentId) {
    const row = this.db.prepare('SELECT session_id FROM agent_sessions WHERE user_id = ? AND agent_id = ?').get(userId, agentId);
    return row ? row.session_id : null;
  }

  setAgentSession(userId, agentId, sessionId, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO agent_sessions (user_id, agent_id, session_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, agent_id) DO UPDATE SET session_id = excluded.session_id, updated_at = excluded.updated_at`
      )
      .run(userId, agentId, String(sessionId), now);
  }

  clearAgentSession(userId, agentId) {
    this.db.prepare('DELETE FROM agent_sessions WHERE user_id = ? AND agent_id = ?').run(userId, agentId);
  }

  // ---------------------------------------------------------------- bot accounts（每用户独立的 ClawBot 通道）
  getBotAccount(userId) {
    if (!userId) return null;
    return this.rowToBotAccount(this.db.prepare('SELECT * FROM bot_accounts WHERE user_id = ?').get(userId));
  }

  getBotAccountByWechat(wechatUserId) {
    if (!wechatUserId) return null;
    return this.rowToBotAccount(this.db.prepare('SELECT * FROM bot_accounts WHERE wechat_user_id = ?').get(wechatUserId));
  }

  listBotAccounts() {
    return this.db
      .prepare('SELECT * FROM bot_accounts ORDER BY connected_at DESC, user_id ASC')
      .all()
      .map((row) => this.rowToBotAccount(row));
  }

  upsertBotAccount(userId, patch = {}) {
    this.db.prepare("INSERT OR IGNORE INTO bot_accounts (user_id, status) VALUES (?, 'disconnected')").run(userId);
    return this.updateBotAccount(userId, patch);
  }

  updateBotAccount(userId, patch = {}) {
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(patch)) {
      const column = BOT_ACCOUNT_COLUMNS[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      if (key === 'token') {
        params.push(value === null || value === undefined || value === '' ? value : this.secretBox.encrypt(String(value)));
      } else {
        params.push(value);
      }
    }
    if (sets.length) this.db.prepare(`UPDATE bot_accounts SET ${sets.join(', ')} WHERE user_id = ?`).run(...params, userId);
    return this.getBotAccount(userId);
  }

  deleteBotAccount(userId) {
    this.db.prepare('DELETE FROM bot_accounts WHERE user_id = ?').run(userId);
  }

  countBotAccounts() {
    const counts = { connected: 0, expired: 0, disconnected: 0, mock: 0 };
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS c FROM bot_accounts GROUP BY status').all()) {
      counts[row.status] = (counts[row.status] || 0) + row.c;
    }
    return {
      ...counts,
      total: counts.connected + counts.expired + counts.disconnected + counts.mock
    };
  }
}
