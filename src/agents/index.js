import fs from 'node:fs';
import path from 'node:path';
import {
  CLI_RUNTIME_DEFAULTS,
  createCliAgent,
  discoverLocalTools,
  inspectProjectDir,
  resolveExecutable
} from './cli.js';
import { createHttpAgent } from './http.js';
import { publicAgentConfig } from './validate.js';

export { AgentError, friendlyAgentError, toWechatText, truncateReply } from './errors.js';
export { buildAgentPayload, extractHttpAgentResult, extractRepliesFromJson, AGENT_PROTOCOL_VERSION } from './protocol.js';
export { CLI_RUNTIME_DEFAULTS, discoverLocalTools, inspectProjectDir } from './cli.js';
export { CLAUDE_TOOL_MODES, CLI_RUNTIME_IDS, normalizeAgentInput, publicAgentConfig } from './validate.js';

export function agentRuntimeLabel(agent) {
  if (agent.type === 'http') return 'HTTP 接口';
  const runtime = agent.config?.runtime || 'custom';
  return `本地 CLI · ${CLI_RUNTIME_DEFAULTS[runtime]?.label || runtime}`;
}

export function agentTarget(agent) {
  if (agent.type === 'http') return agent.config?.url || '';
  const runtime = agent.config?.runtime || 'custom';
  const bin = agent.config?.bin || CLI_RUNTIME_DEFAULTS[runtime]?.bin || '';
  const parts = [];
  if (runtime === 'claude-code' || runtime === 'workbuddy') parts.push(`${bin} -p`);
  else if (runtime === 'codex') parts.push(`${bin} exec`);
  else {
    const args = Array.isArray(agent.config?.args) ? agent.config.args.join(' ') : '';
    parts.push(args ? `${bin} ${args}` : bin);
  }
  if (agent.config?.projectDir) parts.push(`📁 ${path.basename(agent.config.projectDir) || agent.config.projectDir}`);
  if (agent.config?.agentName) parts.push(`@${agent.config.agentName}`);
  return parts.join('  ·  ');
}

/** 检查本地 CLI 是否存在于 PATH 且项目目录（如已配置）有效。 */
export function agentReadiness(agent) {
  if (agent.type === 'http') return { ready: true };
  const runtime = agent.config?.runtime || 'custom';
  const bin = agent.config?.bin || CLI_RUNTIME_DEFAULTS[runtime]?.bin || '';
  if (!bin) return { ready: false, reason: '未填写命令' };
  if (!resolveExecutable(bin)) return { ready: false, reason: `当前电脑上未找到可执行文件 ${bin}` };
  if (agent.config?.projectDir) {
    try {
      if (!fs.statSync(path.resolve(agent.config.projectDir)).isDirectory()) {
        return { ready: false, reason: `项目路径不是文件夹：${agent.config.projectDir}` };
      }
    } catch {
      return { ready: false, reason: `项目目录不存在：${agent.config.projectDir}` };
    }
  }
  return { ready: true };
}

/** 管理端列表条目：隐藏密钥 + 派生展示字段。 */
export function serializeAgentForAdmin(agent) {
  const readiness = agentReadiness(agent);
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    type: agent.type,
    config: publicAgentConfig(agent),
    enabled: agent.enabled,
    isDefault: agent.isDefault,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    runtimeLabel: agentRuntimeLabel(agent),
    target: agentTarget(agent),
    ready: readiness.ready,
    readyReason: readiness.reason || null
  };
}

/** 根据数据库记录构建可调用的 Agent 运行时。 */
export function buildAgentRuntime(row, { workspaceDir, logger = console, fetchImpl = fetch, sandbox = null } = {}) {
  if (row.type === 'http') {
    return createHttpAgent({ id: row.id, name: row.name, config: row.config || {}, logger, fetchImpl });
  }
  if (row.type === 'cli') {
    return createCliAgent({ id: row.id, name: row.name, config: row.config || {}, workspaceDir, logger, sandbox });
  }
  const err = new Error(`不支持的智能体类型：${row.type}`);
  err.code = 'AGENT_TYPE';
  throw err;
}

/**
 * 可选沙箱：配置了 AGENT_SANDBOX_IMAGE 时，自定义 CLI 业务 Agent 放进一次性 Docker 容器执行
 * （每用户独立容器隔离；预设型 CLI 工具暂不接管）。
 */
export function resolveCliSandbox(config, row) {
  if (!config || row?.type !== 'cli') return null;
  const image = config.agentHub?.sandboxImage || '';
  if (!image) return null;
  if ((row.config?.runtime || 'custom') !== 'custom') return null;
  return { mode: 'docker', image };
}
