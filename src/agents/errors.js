export class AgentError extends Error {
  constructor(message, { code, status } = {}) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.status = status;
  }
}

const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function truncate(text, max = 160) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function cleanInline(text, max = 180) {
  return truncate(
    String(text ?? '')
      .replace(ANSI_RE, '')
      .replace(/\s+/g, ' ')
      .trim(),
    max
  );
}

/** 将 Agent 返回的 Markdown 转成适合微信阅读的纯文本。 */
export function toWechatText(input) {
  let text = String(input ?? '').replace(/\r\n?/g, '\n');
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code) => `\n${code.trim()}\n`);
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => (label === url ? label : `${label}（${url}）`));
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s{0,3}>\s?/gm, '');
  text = text.replace(/^\s{0,3}([-*_])(\s*\1){2,}\s*$/gm, '———');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1');
  text = text.replace(/__([^_\n]+)__/g, '$1');
  text = text.replace(/~~([^~\n]+)~~/g, '$1');
  text = text.replace(/`([^`\n]+)`/g, '$1');
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export function truncateReply(text, maxChars) {
  const s = String(text ?? '').trim();
  if (!maxChars || s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 16))}\n…（内容过长已截断）`;
}

/** 把 Agent 调用错误转成给微信用户的友好提示（不暴露内部细节）。 */
export function friendlyAgentError(err) {
  const code = err?.code || '';
  if (code === 'ETIMEDOUT') return '响应超时了，请稍后再试';
  if (code === 'HTTP_401' || code === 'HTTP_403') return '接口鉴权失败，请联系管理员检查 Agent 的访问令牌';
  if (code === 'HTTP_404') return '接口地址不存在，请联系管理员检查 Agent 配置';
  if (code === 'HTTP_429') return '请求过于频繁，请稍后再试';
  if (code === 'ENETWORK' || code === 'ESPAWN' || code === 'ECONNREFUSED') return '连接不上业务助手服务，请稍后再试';
  if (code === 'CLI_ERROR') return '业务助手执行失败，请稍后再试或联系管理员';
  if (code === 'EMPTY') return '业务助手没有返回内容，请稍后再试';
  return truncate(err?.message || err || '未知错误', 120);
}
