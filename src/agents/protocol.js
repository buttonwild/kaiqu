/**
 * 平台 ↔ 业务 Agent 的 HTTP 协议（v1）
 *
 * 平台 → Agent（POST JSON）：
 *   {
 *     version: 1,
 *     agent: { id, name },
 *     sessionId,                     // 平台按「用户 + Agent」维护的会话 ID，重复调用保持不变
 *     user: { id, name, role },      // 已通过平台鉴权的微信用户（平台用户 ID，不是微信原始 ID）
 *     message: { text, messageId },  // 本次消息
 *     history: [{ role: 'user'|'assistant', content }]  // 最近若干轮对话（已过滤平台指令）
 *   }
 *
 * Agent → 平台（200，JSON 或纯文本）：
 *   任选其一：{ "reply": "..." } / { "replies": ["...","..."] } / { "text": "..." } /
 *            { "answer": "..." } / { "output": "..." } / { "choices": [{ "message": { "content": "..." } }] }
 *   可选：sessionId（Agent 自行管理会话时返回，平台会持久化并在后续请求带回）
 *   失败：非 2xx 状态码，或 200 返回 { "error": "..." } / { "success": false, "message": "..." }
 */

export const AGENT_PROTOCOL_VERSION = 1;

export function buildAgentPayload({ agent, sessionId, user, text, messageId, history }) {
  return {
    version: AGENT_PROTOCOL_VERSION,
    agent: { id: agent.id, name: agent.name },
    sessionId,
    user: {
      id: user.id,
      name: user.displayName ?? user.name ?? '',
      role: user.role ?? 'member'
    },
    message: { text, messageId: messageId || null },
    history: Array.isArray(history) ? history : []
  };
}

function pickSessionFrom(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const direct = obj.sessionId ?? obj.session_id ?? obj.conversationId ?? obj.conversation_id;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (obj.metadata && typeof obj.metadata === 'object') {
    const nested = obj.metadata.sessionId ?? obj.metadata.session_id ?? obj.metadata.conversation_id;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  if (obj.data && typeof obj.data === 'object') return pickSessionFrom(obj.data);
  return null;
}

/** 把字符串 / 字符串数组 / 消息对象数组统一成纯文本数组。 */
export function toTextReplies(value) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => toTextReplies(item));
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return toTextReplies(value.text);
    if (typeof value.content === 'string') return toTextReplies(value.content);
    if (Array.isArray(value.content)) {
      return value.content
        .map((part) => (typeof part === 'string' ? part : part?.text || ''))
        .filter((part) => typeof part === 'string' && part.trim());
    }
    if (typeof value.message === 'string') return toTextReplies(value.message);
    if (value.message && typeof value.message === 'object') return toTextReplies(value.message.content);
  }
  return [];
}

export function extractErrorFromPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const err = data.error ?? data.err ?? null;
  if (err) {
    if (typeof err === 'string') return err;
    if (typeof err === 'object') return err.message || err.msg || JSON.stringify(err).slice(0, 200);
    return String(err);
  }
  if (data.success === false || data.ok === false || data.is_error === true) {
    return String(data.message || data.msg || data.error_message || data.result || 'Agent 返回失败状态');
  }
  return null;
}

/**
 * 解析 HTTP Agent 的响应，返回 { replies: string[], sessionId: string|null }。
 * 兼容常见的回复字段命名，方便直接对接 Dify / Coze / FastGPT / 自研 Agent / OpenAI 兼容网关。
 */
export function extractHttpAgentResult(data, rawText = '') {
  if (data === null || data === undefined || data === '') {
    const text = String(rawText || '').trim();
    return { replies: text ? [text] : [], sessionId: null };
  }
  if (typeof data === 'string') return { replies: data.trim() ? [data.trim()] : [], sessionId: null };
  if (typeof data !== 'object') return { replies: [String(data)], sessionId: null };

  const sessionId = pickSessionFrom(data);

  if (Array.isArray(data)) {
    const replies = data
      .map((m) => {
        if (typeof m === 'string') return m;
        if (!m || typeof m !== 'object') return '';
        return m.text ?? m.content ?? m.reply ?? m.answer ?? m.message?.content ?? '';
      })
      .flatMap(toTextReplies);
    return { replies, sessionId: sessionId || pickSessionFrom(data[data.length - 1]) || pickSessionFrom(data[0]) };
  }

  const boxes = [data];
  if (data.data && typeof data.data === 'object') boxes.push(data.data);
  if (data.result && typeof data.result === 'object') boxes.push(data.result);
  if (data.payload && typeof data.payload === 'object') boxes.push(data.payload);

  for (const box of boxes) {
    if (Array.isArray(box.choices) && box.choices.length) {
      const msg = box.choices[0]?.message?.content ?? box.choices[0]?.text;
      const replies = toTextReplies(msg);
      if (replies.length) return { replies, sessionId: sessionId || pickSessionFrom(box) };
    }
    if (Array.isArray(box.replies)) {
      const replies = toTextReplies(box.replies);
      if (replies.length) return { replies, sessionId: sessionId || pickSessionFrom(box) };
    }
    for (const key of ['reply', 'answer', 'text', 'output', 'content', 'message']) {
      if (box[key] === undefined) continue;
      const replies = toTextReplies(box[key]);
      if (replies.length) return { replies, sessionId: sessionId || pickSessionFrom(box) };
    }
    if (typeof box.result === 'string') {
      const replies = toTextReplies(box.result);
      if (replies.length) return { replies, sessionId: sessionId || pickSessionFrom(box) };
    }
  }

  return { replies: [], sessionId };
}

/** 从 JSON 输出（自定义 CLI Agent 的 outputFormat=json）中提取回复，支持 {reply|replies|text|result...}。 */
export function extractRepliesFromJson(data) {
  const err = extractErrorFromPayload(data);
  if (err) return { replies: [], sessionId: null, error: err };
  const result = extractHttpAgentResult(data, '');
  return { ...result, error: null };
}
