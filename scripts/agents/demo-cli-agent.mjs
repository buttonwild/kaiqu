#!/usr/bin/env node
/**
 * 示例业务 Agent（本地 CLI / 自定义命令版）。
 *
 * 后台「业务智能体」→ 接入业务助手 → 本地 CLI → 预设「自定义命令」：
 *   命令：node
 *   参数：./scripts/agents/demo-cli-agent.mjs
 *   输出格式：text（或加参数 --json 并把输出格式改为 json）
 *
 * 平台会这样调用：node scripts/agents/demo-cli-agent.mjs "用户消息"
 * 并通过环境变量传入上下文：
 *   CLAW_AGENT_ID / CLAW_AGENT_NAME / CLAW_SESSION_ID / CLAW_USER_ID / CLAW_USER_NAME /
 *   CLAW_USER_ROLE / CLAW_MESSAGE_ID / CLAW_HISTORY_JSON
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const prompt = args.filter((a) => a !== '--json').join(' ').trim();
const user = process.env.CLAW_USER_NAME || '朋友';
const sessionId = process.env.CLAW_SESSION_ID || '';
let history = [];
try {
  history = JSON.parse(process.env.CLAW_HISTORY_JSON || '[]');
} catch {
  history = [];
}

function replyFor(text) {
  if (/工单|报修|故障/.test(text)) {
    return `已为 ${user} 创建工单 #WO-20261229-07，技术支持会在 30 分钟内联系你。`;
  }
  if (/进度|状态/.test(text)) {
    return `工单 #WO-20261229-07 当前状态：处理中（已运行 ${Math.max(1, Math.floor(history.length / 2))} 轮对话）。`;
  }
  if (/你好|在吗|菜单|帮助/.test(text)) {
    const lines = [
      `你好，${user}！我是示例工单助手（本地 CLI Agent）。`,
      '可以发送：创建工单 / 查询进度 / 联系人工。',
      sessionId ? `当前会话：${sessionId.slice(0, 12)}…` : ''
    ];
    return lines.filter(Boolean).join('\n');
  }
  if (/人工|电话/.test(text)) return '人工服务：工作日 9:00–18:00，分机 8001。';
  return `收到「${text}」。我是示例工单助手，试试发送：创建工单 / 查询进度 / 联系人工。`;
}

const reply = replyFor(prompt);

if (asJson) {
  process.stdout.write(JSON.stringify({ reply, sessionId }));
} else {
  process.stdout.write(reply);
}

// 如业务需要持久化自己的状态，可按 sessionId 写入文件（示例只做说明，不真正写入）
void fs;
