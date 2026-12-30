import {
  agentRuntimeLabel,
  buildAgentRuntime,
  friendlyAgentError,
  resolveCliSandbox,
  toWechatText,
  truncateReply
} from '../agents/index.js';
import { newId, randomToken, startOfDay, truncate } from '../util.js';
import { sanitizeError } from '../redact.js';

const PREFIX = '(?:agents?|助手|智能体|ai)';

function norm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s_\-·]/g, '');
}

/** 把用户输入（序号 / id / 名称 / 名称片段）解析为已启用业务助手的 id。 */
export function resolveAgentToken(token, agents) {
  const raw = String(token || '').trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const agent = agents[Number(raw) - 1];
    return agent ? agent.id : null;
  }
  const lowered = raw.toLowerCase();
  const n = norm(raw);
  const exact = agents.find((a) => a.id.toLowerCase() === lowered || norm(a.name) === n);
  if (exact) return exact.id;
  if (n.length >= 2) {
    const partial = agents.find((a) => norm(a.name).includes(n) || a.id.toLowerCase().includes(lowered));
    if (partial) return partial.id;
  }
  return null;
}

/**
 * 识别平台指令。返回 { command, text }：
 * - command=false：普通消息，text 为原消息
 * - command=true 且 text 非空：带问题的指令（如「/助手 2 你好」「@2 你好」），text 为其中的问题部分
 * - command=true 且 text 为空：纯指令（菜单/切换/新对话等），不进入对话历史
 */
function parseCommand(content) {
  const s = String(content || '').trim();
  const commandLike =
    new RegExp(`^[/!]?\\s*${PREFIX}(?:\\s|$)`, 'i').test(s) ||
    /^[@#]\s*\S+/.test(s) ||
    /^(?:用|找|选择)\s*\S+[\s,，:：]/.test(s) ||
    /^(新对话|新会话|重置对话|切换\S*|业务助手(?:列表|菜单|状态)?)$/.test(s);
  if (!commandLike) return { command: false, text: s };
  const patterns = [
    new RegExp(`^[/!]?\\s*${PREFIX}\\s+(?:use|switch|切换|选择|用)\\s+\\S+\\s+([\\s\\S]+)$`, 'i'),
    new RegExp(`^[/!]?\\s*${PREFIX}\\s+\\S+\\s+([\\s\\S]+)$`, 'i'),
    /^[@#]\s*\S+\s+([\s\S]+)$/,
    /^(?:用|找|选择)\s*\S+[\s,，:：]+\s*([\s\S]+)$/
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m && m[1] && m[1].trim()) return { command: true, text: m[1].trim() };
  }
  return { command: true, text: '' };
}

/**
 * 构造发给业务 Agent 的对话历史：
 * - 只取当前用户自己的消息（ctx.history 本身按用户隔离）
 * - 只带「业务对话」：跳过绑定/平台话术（kind 非 in / chat）与纯指令；带问题的指令保留问题部分
 * - 跳过「新对话」之前的内容；末尾始终是本次要发送的文本
 */
export function buildAgentHistory(history, limit, text, resetAt = 0) {
  const list = [];
  for (const m of Array.isArray(history) ? history : []) {
    if (m.direction !== 'in' && m.direction !== 'out') continue;
    const content = String(m.content || '').trim();
    if (!content) continue;
    if (resetAt && (m.createdAt || 0) <= resetAt) continue;
    if (m.direction === 'in') {
      if (m.kind && m.kind !== 'in') continue; // 绑定等平台指令
      const parsed = parseCommand(content);
      if (parsed.command && !parsed.text) continue;
      list.push({ role: 'user', content: parsed.text });
    } else {
      if (m.kind && m.kind !== 'chat') continue; // 只带业务助手的回复，不带欢迎语/平台提示
      list.push({ role: 'assistant', content });
    }
  }
  const trimmed = list.slice(-Math.max(1, limit));
  while (trimmed.length && trimmed[0].role === 'assistant') trimmed.shift();
  const last = trimmed[trimmed.length - 1];
  if (last && last.role === 'user') last.content = text;
  else trimmed.push({ role: 'user', content: text });
  return trimmed;
}

function pickCurrentAgent(store, userId, agents) {
  const saved = store.getPref(userId, 'agent_current');
  if (saved) {
    const found = agents.find((a) => a.id === saved);
    if (found) return found;
  }
  return agents.find((a) => a.isDefault) || agents[0];
}

function menuText(agents, current) {
  const lines = agents.map((a, i) => {
    const marks = [];
    if (current && a.id === current.id) marks.push('✅ 当前');
    if (a.isDefault) marks.push('默认');
    const desc = a.description ? `\n   ${a.description}` : '';
    return `${i + 1}. ${a.name} · ${agentRuntimeLabel(a)}${marks.length ? `  ${marks.join(' · ')}` : ''}${desc}`;
  });
  return [
    '🤖 业务助手列表',
    '',
    ...lines,
    '',
    `直接发送消息，由当前「${current ? current.name : '—'}」处理。`,
    '切换：发送「切换 2」或「/助手 2」，也可以「@2 你好」「用客服助手 你好」直接指定。',
    '其他：发送「新对话」清空上下文，「/助手 状态」查看用量。'
  ].join('\n');
}

function noAgentsText() {
  return [
    '⚠️ 尚未接入可用的业务助手。',
    '',
    '请管理员登录后台，在「业务智能体」中接入已部署的业务 Agent（HTTP 接口），',
    '或添加服务器上已配置好的本地 AI 工具 / 自定义 Agent 命令。'
  ].join('\n');
}

function statusText(agent, agents, hub, usedToday, sessionId) {
  return [
    '🤖 业务助手状态',
    `当前助手：${agent.name}（${agentRuntimeLabel(agent)}）`,
    `可用助手：${agents.map((a) => a.name).join('、')}`,
    `今日调用：${usedToday}${hub.dailyLimit > 0 ? ` / ${hub.dailyLimit}` : '（不限）'}`,
    `当前会话：${sessionId ? sessionId : '首次对话时创建'}`,
    `上下文：最近 ${hub.historyLimit} 条消息（「新对话」可重置）`
  ].join('\n');
}

async function askAgent(ctx, agent, text, deps) {
  const { store, config, logger } = deps;
  const hub = config.agentHub;
  const userId = ctx.user.id;
  const now = ctx.platform?.now ? ctx.platform.now() : Date.now();

  const usedToday = store.countUsage(userId, 'agent.call', startOfDay(now));
  if (hub.dailyLimit > 0 && usedToday >= hub.dailyLimit) {
    return `⚠️ 今日业务助手调用次数已达上限（${hub.dailyLimit} 次），请明天再试或联系管理员调整额度。`;
  }

  const resetAt = Number(store.getPref(userId, `agent_reset_${agent.id}`) || 0);
  const history = buildAgentHistory(ctx.history, hub.historyLimit, text, resetAt);

  const started = Date.now();
  try {
    const runtime = buildAgentRuntime(agent, { workspaceDir: hub.workspaceDir, logger, sandbox: resolveCliSandbox(config, agent, { logger }) });
    let sessionId = store.getAgentSession(userId, agent.id);
    if (!sessionId && runtime.platformSession) sessionId = newId('as');
    const result = await runtime.invoke({
      text,
      user: ctx.user,
      history,
      sessionId: sessionId || null,
      messageId: ctx.messageId || null
    });
    const finalSessionId = result.sessionId || sessionId;
    if (finalSessionId && finalSessionId !== store.getAgentSession(userId, agent.id)) {
      store.setAgentSession(userId, agent.id, finalSessionId);
    }
    const replies = (result.replies || [])
      .map((r) => truncateReply(toWechatText(r), hub.maxReplyChars))
      .filter(Boolean);
    if (!replies.length) return `「${agent.name}」没有返回内容，请稍后再试。`;

    store.recordUsage(userId, 'agent.call', now);
    store.addLog({
      actor: 'user',
      action: 'agent.call',
      target: userId,
      detail: `「${agent.name}」（${agentRuntimeLabel(agent)}）· ${Date.now() - started}ms`,
      createdAt: now
    });
    return replies.length === 1 ? replies[0] : replies;
  } catch (err) {
    logger.warn?.(`[agent-hub] 「${agent.name}」调用失败: ${err?.message || err}`);
    store.addLog({
      actor: 'user',
      action: 'agent.error',
      target: userId,
      detail: `「${agent.name}」调用失败：${sanitizeError(err?.message || err, 180)}`,
      createdAt: now
    });
    return `😥 业务助手「${agent.name}」暂时不可用：${friendlyAgentError(err)}\n\n可发送「/助手」查看或切换其他助手，或稍后再试。`;
  }
}

async function handleMessage(ctx, deps) {
  const { store, config, logger } = deps;
  const hub = config.agentHub;
  const userId = ctx.user.id;
  const raw = String(ctx.text || '').trim();
  const agents = store.listAgents().filter((a) => a.enabled);
  if (!agents.length) return noAgentsText();

  const current = pickCurrentAgent(store, userId, agents);
  const now = ctx.platform?.now ? ctx.platform.now() : Date.now();
  const usedToday = store.countUsage(userId, 'agent.call', startOfDay(now));

  // 菜单
  if (
    new RegExp(`^[/!]?\\s*${PREFIX}\\s*(菜单|列表|list|帮助|help)?$`, 'i').test(raw) ||
    /^业务助手(列表|菜单)?$/.test(raw)
  ) {
    return menuText(agents, current);
  }

  // 新对话：清空当前助手的会话与上下文
  if (
    new RegExp(`^[/!]?\\s*${PREFIX}\\s*(reset|重置|新对话|新会话)$`, 'i').test(raw) ||
    /^(新对话|新会话|重置对话)$/.test(raw)
  ) {
    store.clearAgentSession(userId, current.id);
    store.setPref(userId, `agent_reset_${current.id}`, String(now));
    return `🆕 已为「${current.name}」开启新对话，之前的上下文不再带入。`;
  }

  // 状态
  if (
    new RegExp(`^[/!]?\\s*${PREFIX}\\s*(status|状态|用量)$`, 'i').test(raw) ||
    /^(助手状态|业务助手状态|ai状态)$/i.test(raw)
  ) {
    return statusText(current, agents, hub, usedToday, store.getAgentSession(userId, current.id));
  }

  // 切换 / 指定助手
  let token = null;
  let rest = '';
  const useCmd = new RegExp(
    `^[/!]?\\s*${PREFIX}\\s+(?:use|switch|切换|选择|用)\\s+(\\S+)(?:\\s+([\\s\\S]+))?$`,
    'i'
  ).exec(raw);
  if (useCmd) {
    token = useCmd[1];
    rest = (useCmd[2] || '').trim();
  }
  if (!token) {
    const generic = new RegExp(`^[/!]?\\s*${PREFIX}\\s+(\\S+)(?:\\s+([\\s\\S]+))?$`, 'i').exec(raw);
    if (generic && (resolveAgentToken(generic[1], agents) || /^\d+$/.test(generic[1]))) {
      token = generic[1];
      rest = (generic[2] || '').trim();
    }
  }
  if (!token) {
    const at = /^[@#]\s*([^\s]+)(?:\s+([\s\S]+))?$/.exec(raw);
    if (at && (resolveAgentToken(at[1], agents) || /^\d+$/.test(at[1]))) {
      token = at[1];
      rest = (at[2] || '').trim();
    }
  }
  if (!token) {
    const plainSwitch = /^切换\s*([^\s]+)$/.exec(raw);
    if (plainSwitch) {
      token = plainSwitch[1];
      rest = '';
    }
  }
  if (!token) {
    const natural = /^(?:用|找|选择)\s*([^\s，,：:]+)(?:[\s,，:：]+([\s\S]*))?$/.exec(raw);
    if (natural && !/^\d+$/.test(natural[1]) && resolveAgentToken(natural[1], agents)) {
      token = natural[1];
      rest = (natural[2] || '').trim();
    }
  }

  if (token) {
    const targetId = resolveAgentToken(token, agents);
    if (!targetId) {
      return `没有找到「${token}」。\n\n${menuText(agents, current)}`;
    }
    store.setPref(userId, 'agent_current', targetId);
    const target = agents.find((a) => a.id === targetId);
    if (!rest) {
      return `✅ 已切换到「${target.name}」（${agentRuntimeLabel(target)}），直接发送消息即可开始。\n发送「/助手」查看全部可用助手。`;
    }
    return askAgent(ctx, target, rest, deps);
  }

  return askAgent(ctx, current, raw, deps);
}

/**
 * 业务智能体路由机器人（BOT_PLUGIN=./src/bot/agent-hub-bot.js 启用）。
 * 平台只做鉴权与路由：把已授权微信用户的消息转发给后台注册的 HTTP / 本地 CLI 业务 Agent。
 * 状态：user_prefs（agent_current、agent_reset_<id>）、agent_sessions（每用户+每助手的会话 ID）、
 *      audit_logs（agent.call / agent.error 记录与每日额度计数）。
 */
export function createBot({ store, config, logger = console } = {}) {
  return {
    id: 'agent-hub',
    name: '业务智能体路由',
    async handle(ctx) {
      return handleMessage(ctx, { store, config, logger });
    }
  };
}
