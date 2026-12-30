import { randomUint32 } from '../util.js';

const CHANNEL_VERSION = '1.0.2';
const DEFAULT_TIMEOUT_MS = 15_000;
const ILINK_APP_ID = 'bot';
// 与官方 @tencent-weixin/openclaw-weixin 客户端 (2.4.10) 一致的版本头格式
const ILINK_APP_CLIENT_VERSION = (2 << 16) | (4 << 8) | 10;

export class ILinkError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'ILinkError';
    this.status = status;
    this.code = code;
  }
}

/**
 * 微信 ClawBot iLink 协议客户端（纯 HTTP/JSON）。
 * 参考腾讯 MIT 许可的 @tencent-weixin/openclaw-weixin 协议实现整理。
 */
export class ILinkClient {
  constructor({
    baseUrl = 'https://ilinkai.weixin.qq.com',
    fetchImpl = (...args) => fetch(...args),
    logger = console,
    channelVersion = CHANNEL_VERSION,
    timeoutMs = DEFAULT_TIMEOUT_MS
  } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.channelVersion = channelVersion;
    this.timeoutMs = timeoutMs;
  }

  buildHeaders(token) {
    const headers = {
      'Content-Type': 'application/json',
      AuthorizationType: 'ilink_bot_token',
      'X-WECHAT-UIN': Buffer.from(String(randomUint32()), 'utf-8').toString('base64'),
      'iLink-App-Id': ILINK_APP_ID,
      'iLink-App-ClientVersion': String(ILINK_APP_CLIENT_VERSION)
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  baseInfo() {
    return { channel_version: this.channelVersion };
  }

  async request(method, endpoint, { token, body, baseUrl = this.baseUrl, timeoutMs = this.timeoutMs } = {}) {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const url = new URL(endpoint, base);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let text;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers: this.buildHeaders(token),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal
      });
      text = await res.text();
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new ILinkError(`请求超时（${timeoutMs}ms）: ${endpoint}`, { code: 'ETIMEDOUT' });
      }
      throw new ILinkError(`网络请求失败: ${err?.message || err}`, { code: 'ENETWORK' });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new ILinkError(`HTTP ${res.status}: ${String(text || '').slice(0, 200)}`, { status: res.status });
    }
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new ILinkError(`响应不是合法 JSON: ${String(text).slice(0, 120)}`);
    }
  }

  /** 获取登录二维码。返回 { qrcode, qrcode_img_content }。 */
  async getBotQrCode({ localTokenList = [], botType = '3', baseUrl = this.baseUrl } = {}) {
    return this.request('POST', `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`, {
      body: { local_token_list: localTokenList },
      baseUrl
    });
  }

  /** 轮询扫码状态（服务端最长挂起约 35s）。 */
  async getQrCodeStatus(qrcode, { verifyCode, baseUrl = this.baseUrl, timeoutMs = 40_000 } = {}) {
    let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
    if (verifyCode) endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`;
    return this.request('GET', endpoint, { baseUrl, timeoutMs });
  }

  /** 长轮询收消息。 */
  async getUpdates({ token, cursor = '', baseUrl = this.baseUrl, timeoutMs = 40_000 } = {}) {
    return this.request('POST', 'ilink/bot/getupdates', {
      token,
      baseUrl,
      timeoutMs,
      body: { get_updates_buf: cursor, base_info: this.baseInfo() }
    });
  }

  /** 发送文本消息（必须带该用户最近一条消息的 context_token）。 */
  async sendMessage({ token, toUserId, contextToken, text, clientId, baseUrl = this.baseUrl, timeoutMs = 15_000 }) {
    const body = {
      msg: {
        from_user_id: '',
        to_user_id: toUserId,
        client_id: clientId,
        message_type: 2,
        message_state: 2,
        context_token: contextToken,
        item_list: [{ type: 1, text_item: { text } }]
      },
      base_info: this.baseInfo()
    };
    const resp = await this.request('POST', 'ilink/bot/sendmessage', { token, baseUrl, timeoutMs, body });
    if (resp.ret !== undefined && resp.ret !== 0) {
      throw new ILinkError(`sendmessage 失败 ret=${resp.ret} ${resp.errmsg || ''}`.trim(), { code: resp.ret });
    }
    return resp;
  }

  async getConfig({ token, userId, contextToken, baseUrl = this.baseUrl, timeoutMs = 10_000 }) {
    return this.request('POST', 'ilink/bot/getconfig', {
      token,
      baseUrl,
      timeoutMs,
      body: { ilink_user_id: userId, context_token: contextToken, base_info: this.baseInfo() }
    });
  }

  async sendTyping({ token, userId, typingTicket, status = 1, baseUrl = this.baseUrl, timeoutMs = 10_000 }) {
    return this.request('POST', 'ilink/bot/sendtyping', {
      token,
      baseUrl,
      timeoutMs,
      body: { ilink_user_id: userId, typing_ticket: typingTicket, status, base_info: this.baseInfo() }
    });
  }
}
