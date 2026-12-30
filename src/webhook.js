import crypto from 'node:crypto';

/**
 * 出站事件 Webhook：把平台里发生的事（用户绑定/审核/移除/配额用尽等）POST 给发布者自己的服务。
 * 吸收自 openilink-hub 的 Bridge / Webhook 思路；签名头：X-Claw-Signature: sha256=<hmac-sha256(secret, body)>。
 * 未配置 WEBHOOK_URL 时为空操作。发送失败只告警，不影响主流程。
 */
const MAX_ERR = 160;

export function signWebhookBody(secret, body) {
  return `sha256=${crypto.createHmac('sha256', String(secret ?? '')).update(body).digest('hex')}`;
}

export function createWebhookNotifier({ url = '', secret = '', instanceId = '', logger = console, timeoutMs = 5000 } = {}) {
  const enabled = !!url;
  let last = Promise.resolve(true);

  function emit(event, data = {}) {
    if (!enabled) return Promise.resolve(false);
    const body = JSON.stringify({ event, at: Date.now(), instance: instanceId || null, data });
    const signature = signWebhookBody(secret, body);
    const run = (async () => {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-claw-event': event,
            'x-claw-instance': instanceId || '',
            'x-claw-signature': signature
          },
          body,
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) logger.warn?.(`[webhook] ${event} -> HTTP ${res.status}`);
        return res.ok;
      } catch (err) {
        logger.warn?.(`[webhook] ${event} 发送失败: ${String(err?.message || err).slice(0, MAX_ERR)}`);
        return false;
      }
    })();
    last = run.catch(() => false);
    return last;
  }

  /** 等所有已发出的事件投递完成（测试与优雅退出用）。 */
  function flush() {
    return last;
  }

  return { enabled, emit, flush };
}
