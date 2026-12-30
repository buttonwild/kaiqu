import { AgentError, cleanInline } from './errors.js';
import { buildAgentPayload, extractErrorFromPayload, extractHttpAgentResult } from './protocol.js';

const RESTRICTED_HEADERS = new Set(['authorization', 'content-type', 'host', 'content-length', 'connection']);

/**
 * HTTP 业务 Agent：按「平台 ↔ 业务 Agent 协议 v1」POST JSON 到已部署好的 Agent 接口。
 * 不持有任何模型厂商 Key；token 仅用于调用该 Agent 自身，可选。
 */
export function createHttpAgent({ id, name, config, logger = console, fetchImpl = fetch }) {
  const url = config.url;
  const token = config.token || '';
  const timeoutMs = config.timeoutMs || 120000;
  const customHeaders = {};
  for (const [key, value] of Object.entries(config.headers || {})) {
    if (!RESTRICTED_HEADERS.has(String(key).toLowerCase())) customHeaders[key] = String(value);
  }

  async function invoke({ text, user, history = [], sessionId, messageId }) {
    const payload = buildAgentPayload({ agent: { id, name }, sessionId, user, text, messageId, history });
    const headers = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...customHeaders
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let raw = '';
    try {
      try {
        res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal });
      } catch (err) {
        if (err?.name === 'AbortError') {
          throw new AgentError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`, { code: 'ETIMEDOUT' });
        }
        throw new AgentError(`无法连接业务 Agent：${err?.cause?.code || err?.message || err}`, { code: 'ENETWORK' });
      }
      try {
        raw = await res.text();
      } catch {
        raw = '';
      }
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    if (raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
    }

    if (!res.ok) {
      const detail = (data && (extractErrorFromPayload(data) || data.message || data.msg)) || raw || `HTTP ${res.status}`;
      logger.warn?.(`[agent:${name}] HTTP ${res.status}: ${cleanInline(detail, 120)}`);
      throw new AgentError(cleanInline(detail, 160), { code: `HTTP_${res.status}`, status: res.status });
    }
    if (data !== null) {
      const payloadError = extractErrorFromPayload(data);
      if (payloadError) throw new AgentError(cleanInline(payloadError, 180), { code: 'AGENT_ERROR' });
    }

    const { replies, sessionId: returnedSession } = extractHttpAgentResult(data, data === null ? raw : '');
    if (!replies.length) throw new AgentError('Agent 未返回可识别的回复内容', { code: 'EMPTY', status: res.status });
    return { replies, sessionId: returnedSession || sessionId };
  }

  // 平台为该 Agent 生成/维护会话 ID（Agent 可返回自己的 sessionId 覆盖）
  return { id, name, type: 'http', platformSession: true, timeoutMs, invoke };
}
