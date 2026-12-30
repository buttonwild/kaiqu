import { clampInt } from '../util.js';

export const CLI_RUNTIME_IDS = ['claude-code', 'codex', 'workbuddy', 'custom'];
export const CLAUDE_TOOL_MODES = ['auto', 'chat-only', 'read-only', 'workspace'];
const PRESET_BINS = { 'claude-code': 'claude', codex: 'codex', workbuddy: 'codebuddy', custom: '' };
const RESTRICTED_HEADERS = ['authorization', 'content-type', 'host', 'content-length', 'connection'];

function fail(message) {
  const err = new Error(message);
  err.status = 400;
  throw err;
}

function normalizeArgs(input) {
  let parts;
  if (Array.isArray(input)) parts = input.map((x) => String(x));
  else if (typeof input === 'string') parts = input.trim() ? input.trim().split(/\s+/) : [];
  else parts = [];
  parts = parts.filter((p) => p !== '');
  if (parts.length > 50) fail('参数数量不能超过 50 个');
  if (parts.some((p) => p.length > 1000)) fail('单个参数不能超过 1000 个字符');
  return parts;
}

function normalizeHttpConfig(raw, prev) {
  const urlStr = String(raw.url ?? prev.url ?? '').trim();
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    fail('请输入合法的 HTTP 接口地址（以 http:// 或 https:// 开头）');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail('接口地址仅支持 http 或 https');
  if (urlStr.length > 500) fail('接口地址过长');

  // token 为 undefined 时保留已保存的令牌；传空字符串表示清除
  let token;
  if (raw.token === undefined) token = prev.token || '';
  else token = String(raw.token).trim();
  if (token.length > 500) fail('访问令牌过长');

  const headers = {};
  const srcHeaders = raw.headers !== undefined ? raw.headers : prev.headers || {};
  if (srcHeaders && typeof srcHeaders === 'object' && !Array.isArray(srcHeaders)) {
    for (const [key, value] of Object.entries(srcHeaders)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(key)) fail(`自定义请求头名称不合法：${key}`);
      if (RESTRICTED_HEADERS.includes(key.toLowerCase())) fail(`请求头 ${key} 由平台管理，不能自定义`);
      headers[key] = String(value).slice(0, 300);
    }
  }
  return {
    url: parsed.toString(),
    token,
    headers,
    timeoutMs: clampInt(raw.timeoutMs ?? prev.timeoutMs, 1000, 600000, 120000)
  };
}

function normalizeCliConfig(raw, prev) {
  const runtime = String(raw.runtime ?? prev.runtime ?? 'custom').trim();
  if (!CLI_RUNTIME_IDS.includes(runtime)) fail('不支持的本地工具类型');
  // 切换预设时，如果没填 bin 就使用该预设的默认命令
  const binInput = raw.bin !== undefined ? String(raw.bin).trim() : prev.runtime === runtime ? String(prev.bin || '').trim() : '';
  const bin = binInput || PRESET_BINS[runtime];
  if (!bin) fail('请填写要执行的命令（如 node、python3 或脚本路径）');
  if (bin.length > 300) fail('命令过长');

  const model = String(raw.model ?? prev.model ?? '').trim();
  if (model.length > 100) fail('模型名称过长');

  const projectDir = String(raw.projectDir ?? prev.projectDir ?? '').trim();
  if (projectDir.length > 500) fail('项目目录路径过长');

  const agentName = String(raw.agentName ?? prev.agentName ?? '').trim();
  if (agentName.length > 100) fail('Agent / Profile 名称过长');
  if (agentName && !/^[A-Za-z0-9._\-\u4e00-\u9fa5/]+$/.test(agentName)) {
    fail('Agent / Profile 名称只能包含字母、数字、中文及 . _ - /');
  }

  const systemPrompt = String(raw.systemPrompt ?? prev.systemPrompt ?? '').trim();
  if (systemPrompt.length > 4000) fail('角色指令不能超过 4000 个字符');

  const argsInput = raw.args !== undefined ? raw.args : raw.extraArgs !== undefined ? raw.extraArgs : prev.args;
  const args = normalizeArgs(argsInput);

  const timeoutMs = clampInt(raw.timeoutMs ?? prev.timeoutMs, 1000, 600000, 120000);
  const config = { runtime, bin, model, projectDir, agentName, systemPrompt, args, timeoutMs };

  if (runtime === 'claude-code') {
    const toolMode = String(raw.toolMode ?? prev.toolMode ?? 'auto').trim();
    if (!CLAUDE_TOOL_MODES.includes(toolMode)) fail('工具权限模式不合法');
    config.toolMode = toolMode;
  }
  if (runtime === 'codex') {
    const sandbox = String(raw.sandbox ?? prev.sandbox ?? 'read-only');
    if (!['read-only', 'workspace-write', 'danger-full-access'].includes(sandbox)) fail('沙箱模式不合法');
    config.sandbox = sandbox;
  }
  if (runtime === 'custom') {
    const outputFormat = String(raw.outputFormat ?? prev.outputFormat ?? 'text');
    if (!['text', 'json'].includes(outputFormat)) fail('输出格式仅支持 text 或 json');
    config.outputFormat = outputFormat;
  }
  return config;
}

/**
 * 校验并规范化后台提交的业务助手配置。
 * 返回 { name, description, type, config, enabled, isDefault }；
 * HTTP 配置的 token 规则：不传（undefined）沿用旧值，空字符串表示清除。
 */
export function normalizeAgentInput(body, existing = null) {
  if (!body || typeof body !== 'object') fail('请求体格式错误');
  const type = String(body.type ?? existing?.type ?? '').trim();
  if (!['http', 'cli'].includes(type)) fail('接入类型仅支持 http 或 cli');

  const name = String(body.name ?? existing?.name ?? '').trim();
  if (name.length < 1 || name.length > 30) fail('助手名称长度需在 1–30 个字符之间');
  const description = String(body.description ?? existing?.description ?? '').trim();
  if (description.length > 120) fail('助手简介不能超过 120 个字符');

  const rawConfig = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
  const prevConfig = existing && existing.type === type ? existing.config || {} : {};
  const config = type === 'http' ? normalizeHttpConfig(rawConfig, prevConfig) : normalizeCliConfig(rawConfig, prevConfig);

  return {
    name,
    description,
    type,
    config,
    enabled: body.enabled !== undefined ? !!body.enabled : existing ? existing.enabled : true,
    isDefault: body.isDefault !== undefined ? !!body.isDefault : existing ? existing.isDefault : false
  };
}

/** 返回给管理端的配置（隐藏 token 明文，只暴露 hasToken 标记）。 */
export function publicAgentConfig(agent) {
  if (agent.type === 'http') {
    const { token, ...rest } = agent.config || {};
    return { ...rest, hasToken: !!token };
  }
  return agent.config || {};
}
