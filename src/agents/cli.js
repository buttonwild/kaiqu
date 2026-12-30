import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentError, cleanInline } from './errors.js';
import { extractRepliesFromJson } from './protocol.js';
import { buildDockerRunArgs } from './sandbox.js';

const MAX_STDOUT = 2 * 1024 * 1024;
const ANSI_RE = /\u001b\[[0-9;]*m/g;

export const CLI_RUNTIME_DEFAULTS = {
  'claude-code': { bin: 'claude', label: 'Claude Code' },
  codex: { bin: 'codex', label: 'Codex' },
  workbuddy: { bin: 'codebuddy', label: 'WorkBuddy' },
  custom: { bin: '', label: '自定义命令' }
};

/**
 * 补全常见的用户工具目录到 PATH：
 * - macOS 从 Finder 双击 .app 启动时不会继承 ~/.zshrc 的 PATH，需要自动包含 Homebrew / ~/.local/bin / nvm 等目录
 * - Windows 需要自动包含 %APPDATA%\npm / %USERPROFILE%\.local\bin / %LOCALAPPDATA%\Programs 等目录
 */
export function augmentedPath(basePath = process.env.PATH || '', platform = process.platform) {
  const home = os.homedir();
  const extra = [];
  if (platform === 'win32') {
    if (process.env.APPDATA) extra.push(path.join(process.env.APPDATA, 'npm'));
    if (process.env.LOCALAPPDATA) {
      extra.push(path.join(process.env.LOCALAPPDATA, 'Programs'));
      extra.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps'));
    }
    extra.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.claude', 'local'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin')
    );
  } else {
    extra.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.claude', 'local'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    );
    // 若通过 nvm 安装了 Node / npm 全局 CLI，把最新版本目录也纳入搜索
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      if (fs.existsSync(nvmDir)) {
        const versions = fs.readdirSync(nvmDir).sort().reverse();
        if (versions[0]) extra.push(path.join(nvmDir, versions[0], 'bin'));
      }
    } catch {
      /* ignore */
    }
  }

  const sep = platform === 'win32' ? ';' : ':';
  const existing = String(basePath || '').split(sep).filter(Boolean);
  const seen = new Set(platform === 'win32' ? existing.map((d) => d.toLowerCase()) : existing);
  const merged = [...existing];
  for (const dir of extra) {
    if (!dir) continue;
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(dir);
  }
  return merged.join(sep);
}

function isRunnableFile(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') {
      fs.accessSync(filePath, fs.constants.F_OK);
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 跨平台查找可执行文件：
 * - macOS / Linux：检查增强后的 PATH（兼容双击 .app 启动）
 * - Windows：自动补齐 PATHEXT（.exe / .cmd / .bat / .com）
 */
export function resolveExecutable(bin, envPath = null, platform = process.platform) {
  if (!bin) return null;
  const searchPath = envPath !== null && envPath !== undefined ? String(envPath) : augmentedPath(process.env.PATH || '', platform);
  const exts =
    platform === 'win32'
      ? ['', ...String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((e) => e.toLowerCase())]
      : [''];
  const isPath = bin.includes('/') || bin.includes('\\');
  if (isPath) {
    for (const ext of exts) {
      const candidate = ext && !bin.toLowerCase().endsWith(ext) ? `${bin}${ext}` : bin;
      if (isRunnableFile(candidate, platform)) return path.resolve(candidate);
    }
    return null;
  }
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of searchPath.split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, ext && !bin.toLowerCase().endsWith(ext) ? `${bin}${ext}` : bin);
      if (isRunnableFile(candidate, platform)) return candidate;
    }
  }
  return null;
}

function safeSegment(value) {
  return String(value || 'x').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'x';
}

export function ensureAgentWorkspace(root, agentId, userId) {
  const dir = path.join(root, safeSegment(agentId), safeSegment(userId));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** 校验并解析项目目录；未配置时退回按用户隔离的工作目录。 */
export function resolveWorkingDirectory({ projectDir, workspaceDir, agentId, userId }) {
  const customDir = String(projectDir || '').trim();
  if (customDir) {
    const resolved = path.resolve(customDir);
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new AgentError(`指定的项目目录不存在：${resolved}`, { code: 'PROJECT_DIR' });
    }
    if (!stat.isDirectory()) {
      throw new AgentError(`指定的项目路径不是文件夹：${resolved}`, { code: 'PROJECT_DIR' });
    }
    return { cwd: resolved, isProjectDir: true };
  }
  return { cwd: ensureAgentWorkspace(workspaceDir, agentId, userId), isProjectDir: false };
}

/** Windows 下安全转义 cmd.exe 参数，用于启动 npm 安装的 .cmd / .bat 包装脚本。 */
function quoteCmdArg(arg) {
  const s = String(arg ?? '');
  if (!s) return '""';
  // cmd.exe 特殊字符与空白处理
  const escaped = s.replace(/([()%!^"<>&|])/g, '^$1');
  return /[\s"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : escaped;
}

/** 运行 CLI 子进程（stdin 关闭，超时先 SIGTERM 再 SIGKILL，兼容 macOS GUI 路径与 Windows .cmd）。 */
export function runCliProcess({ bin, args, cwd, timeoutMs, env, label = '业务助手' }) {
  return new Promise((resolve, reject) => {
    const fullEnv = { ...process.env, PATH: augmentedPath(process.env.PATH || ''), ...(env || {}) };
    const resolvedBin = resolveExecutable(bin, fullEnv.PATH) || bin;
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedBin);

    let child;
    try {
      if (isWinCmd) {
        const comspec = process.env.ComSpec || 'cmd.exe';
        const line = [quoteCmdArg(resolvedBin), ...(args || []).map(quoteCmdArg)].join(' ');
        child = spawn(comspec, ['/d', '/s', '/c', `"${line}"`], {
          cwd,
          env: fullEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true
        });
      } else {
        child = spawn(resolvedBin, args, {
          cwd,
          env: fullEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true
        });
      }
    } catch (err) {
      reject(new AgentError(`无法启动 ${label}：${err?.message || err}`, { code: 'ESPAWN' }));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 2000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      finish(reject, new AgentError(`无法启动 ${label}：${err?.message || err}`, { code: 'ESPAWN' }));
    });
    child.on('close', (code, signal) => {
      if (timedOut) {
        finish(reject, new AgentError(`${label} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`, { code: 'ETIMEDOUT' }));
        return;
      }
      finish(resolve, { code, signal, stdout, stderr });
    });
  });
}

function cliFailure(label, code, stderr, stdout) {
  const detail = cleanInline(stderr, 180) || cleanInline(stdout, 180);
  const message = detail ? `${label} 执行失败：${detail}` : `${label} 执行失败（退出码 ${code}）`;
  return new AgentError(message, { code: 'CLI_ERROR' });
}

/** 从输出中提取 JSON（整体 JSON，或夹带日志时的首个 JSON 对象/数组）。 */
export function parseJsonOutput(stdout) {
  const raw = String(stdout || '')
    .replace(ANSI_RE, '')
    .trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    /* 尝试截取 */
  }
  const objStart = raw.indexOf('{');
  const arrStart = raw.indexOf('[');
  const from = objStart === -1 ? arrStart : arrStart === -1 ? objStart : Math.min(objStart, arrStart);
  if (from === -1) return null;
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));
  if (end <= from) return null;
  try {
    return JSON.parse(raw.slice(from, end + 1));
  } catch {
    return null;
  }
}

function pickSession(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const s =
    obj.session_id ||
    obj.sessionId ||
    obj.conversation_id ||
    obj.metadata?.session_id ||
    obj.metadata?.sessionId ||
    obj.metadata?.conversation_id ||
    null;
  return s ? String(s) : null;
}

/** 解析 Claude Code / WorkBuddy（--output-format json）的输出，兼容单对象或消息数组。 */
export function parsePrintCliOutput(stdout) {
  const data = parseJsonOutput(stdout);
  if (!data) return null;
  if (Array.isArray(data)) {
    let resultObj = null;
    let text = '';
    for (const m of data) {
      if (!m || typeof m !== 'object') continue;
      if (typeof m.result === 'string' || typeof m.response === 'string') resultObj = m;
      const content = m.message?.content ?? m.content;
      if ((m.type === 'assistant' || m.role === 'assistant') && content) {
        if (typeof content === 'string') text = content;
        else if (Array.isArray(content)) {
          const joined = content
            .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
            .map((c) => c.text)
            .join('');
          if (joined) text = joined;
        }
      }
    }
    if (resultObj) {
      return {
        text: String(resultObj.result ?? resultObj.response ?? ''),
        sessionId: pickSession(resultObj) || pickSession(data[0]),
        isError: !!resultObj.is_error,
        errorMessage: resultObj.is_error ? String(resultObj.result || resultObj.error || '') : ''
      };
    }
    return { text, sessionId: pickSession(data[0]) || pickSession(data[data.length - 1]), isError: false, errorMessage: '' };
  }
  const obj = data;
  const rawText = obj.result ?? obj.response ?? obj.text ?? (typeof obj.message?.content === 'string' ? obj.message.content : '');
  const isError = obj.is_error === true || obj.subtype === 'error';
  return {
    text: typeof rawText === 'string' ? rawText : '',
    sessionId: pickSession(obj),
    isError,
    errorMessage: isError ? String(obj.result || obj.error || obj.message || '') : ''
  };
}

/** 解析 Codex CLI `exec --json` 的 JSONL 事件流。 */
export function parseCodexEvents(stdout) {
  let threadId = null;
  let text = '';
  let error = null;
  for (const line of String(stdout || '').split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(s);
    } catch {
      continue;
    }
    if (ev.type === 'thread.started' && ev.thread_id) threadId = String(ev.thread_id);
    else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') text = ev.item.text;
    else if (ev.type === 'turn.failed') error = ev.error?.message || ev.message || 'turn failed';
    else if (ev.type === 'error') error = ev.message || ev.error?.message || error || 'error';
  }
  return { threadId, text, error };
}

/**
 * Claude Code：-p + JSON 输出 + --resume。
 * - 指定了默认项目（projectDir）时在项目目录运行（自动读取 CLAUDE.md / .claude/agents）
 * - 支持指定子 Agent（--agent <name>）与附加角色指令（--append-system-prompt）
 * - 工具权限：未指定项目目录默认 chat-only（--tools ""）；指定项目目录默认 read-only（--tools "Read,Glob,Grep"）
 */
async function invokeClaudeCode({ config, text, sessionId, cwd, isProjectDir, timeoutMs, logger, name }) {
  const extra = config.args || [];
  const hasExplicitToolFlag = extra.some((a) => a === '--tools' || a === '--allowedTools' || a === '--disallowedTools');
  const rawMode = config.toolMode || 'auto';
  const effectiveToolMode = rawMode === 'auto' ? (isProjectDir ? 'read-only' : 'chat-only') : rawMode;

  const buildArgs = (resumeId) => {
    const args = ['-p', text, '--output-format', 'json'];
    if (config.model) args.push('--model', config.model);
    if (config.agentName) args.push('--agent', config.agentName);
    if (config.systemPrompt) args.push('--append-system-prompt', config.systemPrompt);
    if (!hasExplicitToolFlag && !extra.length) {
      if (effectiveToolMode === 'chat-only') args.push('--tools', '');
      else if (effectiveToolMode === 'read-only') args.push('--tools', 'Read,Glob,Grep');
    } else if (!hasExplicitToolFlag && rawMode !== 'auto') {
      if (effectiveToolMode === 'chat-only') args.push('--tools', '');
      else if (effectiveToolMode === 'read-only') args.push('--tools', 'Read,Glob,Grep');
    }
    if (resumeId) args.push('--resume', resumeId);
    args.push(...extra);
    return args;
  };

  const run = async (resumeId) => {
    const result = await runCliProcess({ bin: config.bin, args: buildArgs(resumeId), cwd, timeoutMs, label: name });
    const parsed = parsePrintCliOutput(result.stdout);
    if (parsed?.isError) throw new AgentError(`${name} 返回错误：${cleanInline(parsed.errorMessage || parsed.text || '未知错误', 160)}`, { code: 'CLI_ERROR' });
    if (result.code !== 0 || !parsed) {
      logger.warn?.(`[agent:${name}] claude CLI exit=${result.code}`);
      throw cliFailure(name, result.code, result.stderr, result.stdout);
    }
    if (!parsed.text.trim()) throw new AgentError(`${name} 没有返回内容`, { code: 'EMPTY' });
    return { replies: [parsed.text], sessionId: parsed.sessionId || resumeId || null };
  };

  try {
    return await run(sessionId);
  } catch (err) {
    if (sessionId && err?.code === 'CLI_ERROR') {
      logger.warn?.(`[agent:${name}] 续接会话失败，改为新会话重试`);
      return run(null);
    }
    throw err;
  }
}

/**
 * Codex：codex exec --json（默认只读沙箱 + 指定项目目录或用户工作目录）；续聊 codex exec resume。
 * - 指定 projectDir 时通过 -C <projectDir> 运行（自动读取 AGENTS.md 与项目文件）
 * - 指定 agentName 时通过 -p <profile> 加载 ~/.codex/<profile>.config.toml 或 config.toml 中的 profile
 * - 指定 systemPrompt 时通过 -c developer_instructions=... 传入角色指令
 */
async function invokeCodex({ config, text, sessionId, cwd, timeoutMs, logger, name }) {
  const sandbox = config.sandbox || 'read-only';
  const extra = config.args || [];
  const promptConfigArgs = config.systemPrompt ? ['-c', `developer_instructions=${JSON.stringify(config.systemPrompt)}`] : [];
  const profileArgs = config.agentName ? ['-p', config.agentName] : [];
  const modelArgs = config.model ? ['-m', config.model] : [];

  const buildArgs = (resumeId) =>
    resumeId
      ? ['exec', 'resume', resumeId, text, '--json', '--skip-git-repo-check', ...modelArgs, ...promptConfigArgs, ...extra]
      : [
          'exec',
          '--json',
          '--skip-git-repo-check',
          '--sandbox',
          sandbox,
          '-C',
          cwd,
          ...profileArgs,
          ...modelArgs,
          ...promptConfigArgs,
          text,
          ...extra
        ];

  const run = async (resumeId) => {
    const result = await runCliProcess({ bin: config.bin, args: buildArgs(resumeId), cwd, timeoutMs, label: name });
    const parsed = parseCodexEvents(result.stdout);
    if (parsed.error) throw new AgentError(`${name} 返回错误：${cleanInline(parsed.error, 160)}`, { code: 'CLI_ERROR' });
    if (result.code !== 0 || (!parsed.text && !parsed.threadId)) {
      logger.warn?.(`[agent:${name}] codex CLI exit=${result.code}`);
      throw cliFailure(name, result.code, result.stderr, result.stdout);
    }
    if (!parsed.text.trim()) throw new AgentError(`${name} 没有返回内容`, { code: 'EMPTY' });
    return { replies: [parsed.text], sessionId: parsed.threadId || resumeId || null };
  };

  try {
    return await run(sessionId);
  } catch (err) {
    if (sessionId && err?.code === 'CLI_ERROR') {
      logger.warn?.(`[agent:${name}] Codex 续接线程失败，改为新线程重试`);
      return run(null);
    }
    throw err;
  }
}

/** WorkBuddy（WorkBuddy Code CLI：codebuddy）-p + JSON 输出 + --resume；支持 projectDir、agentName 与 systemPrompt。 */
async function invokeWorkbuddy({ config, text, sessionId, cwd, timeoutMs, logger, name }) {
  const extra = config.args || [];
  const buildArgs = (resumeId) => {
    const args = ['-p', text, '--output-format', 'json'];
    if (config.model) args.push('--model', config.model);
    if (config.agentName) args.push('--agent', config.agentName);
    if (config.systemPrompt) args.push('--append-system-prompt', config.systemPrompt);
    if (resumeId) args.push('--resume', resumeId);
    args.push(...extra);
    return args;
  };

  const run = async (resumeId) => {
    const result = await runCliProcess({ bin: config.bin, args: buildArgs(resumeId), cwd, timeoutMs, label: name });
    const parsed = parsePrintCliOutput(result.stdout);
    if (parsed?.isError) throw new AgentError(`${name} 返回错误：${cleanInline(parsed.errorMessage || parsed.text || '未知错误', 160)}`, { code: 'CLI_ERROR' });
    if (result.code !== 0 || !parsed) {
      logger.warn?.(`[agent:${name}] workbuddy CLI exit=${result.code}`);
      throw cliFailure(name, result.code, result.stderr, result.stdout);
    }
    if (!parsed.text.trim()) throw new AgentError(`${name} 没有返回内容`, { code: 'EMPTY' });
    return { replies: [parsed.text], sessionId: parsed.sessionId || resumeId || null };
  };

  try {
    return await run(sessionId);
  } catch (err) {
    if (sessionId && err?.code === 'CLI_ERROR') {
      logger.warn?.(`[agent:${name}] WorkBuddy 续接会话失败，改为新会话重试`);
      return run(null);
    }
    throw err;
  }
}

/**
 * 自定义本地命令 / 业务 Agent 脚本：
 * - 消息通过参数传入：参数模板里的 {prompt} 会被替换；模板里没有 {prompt} 时把消息追加为最后一个参数
 * - 平台通过环境变量补充上下文：CLAW_USER_ID / CLAW_USER_NAME / CLAW_USER_ROLE / CLAW_SESSION_ID /
 *   CLAW_AGENT_ID / CLAW_AGENT_NAME / CLAW_MESSAGE_ID / CLAW_HISTORY_JSON / CLAW_PROJECT_DIR / CLAW_SYSTEM_PROMPT
 * - stdout 输出即回复（outputFormat=text），或输出 JSON：{ reply | replies | text | output | answer, sessionId? }
 */
async function invokeCustom({ config, text, user, history, sessionId, messageId, cwd, timeoutMs, logger, name, agentId, sandbox }) {
  const template = Array.isArray(config.args) ? config.args.map(String) : [];
  let injected = false;
  const args = template.map((part) => {
    if (part.includes('{prompt}')) {
      injected = true;
      return part.replaceAll('{prompt}', text);
    }
    return part;
  });
  if (!injected) args.push(text);

  const env = {
    CLAW_AGENT_ID: agentId,
    CLAW_AGENT_NAME: name,
    CLAW_SESSION_ID: sessionId || '',
    CLAW_USER_ID: user?.id || '',
    CLAW_USER_NAME: user?.displayName || user?.name || '',
    CLAW_USER_ROLE: user?.role || '',
    CLAW_MESSAGE_ID: messageId || '',
    CLAW_PROJECT_DIR: config.projectDir || '',
    CLAW_SYSTEM_PROMPT: config.systemPrompt || '',
    CLAW_HISTORY_JSON: JSON.stringify(Array.isArray(history) ? history : [])
  };

  let result;
  if (sandbox?.mode === 'docker') {
    const dockerArgs = buildDockerRunArgs({ image: sandbox.image, command: config.bin, args, workdir: cwd, env });
    result = await runCliProcess({ bin: 'docker', args: dockerArgs, timeoutMs, env: { PATH: augmentedPath(process.env.PATH || '') }, label: name });
  } else {
    result = await runCliProcess({ bin: config.bin, args, cwd, timeoutMs, env, label: name });
  }
  if (result.code !== 0) {
    logger.warn?.(`[agent:${name}] custom CLI exit=${result.code}`);
    throw cliFailure(name, result.code, result.stderr, result.stdout);
  }

  if ((config.outputFormat || 'text') === 'json') {
    const parsed = parseJsonOutput(result.stdout);
    if (parsed === null) throw new AgentError(`${name} 的 JSON 输出无法解析`, { code: 'CLI_ERROR' });
    const { replies, sessionId: returned, error } = extractRepliesFromJson(parsed);
    if (error) throw new AgentError(cleanInline(error, 160), { code: 'CLI_ERROR' });
    if (!replies.length) throw new AgentError(`${name} 没有返回内容`, { code: 'EMPTY' });
    return { replies, sessionId: returned || sessionId };
  }

  const out = String(result.stdout || '')
    .replace(ANSI_RE, '')
    .trim();
  if (!out) throw new AgentError(`${name} 没有返回内容`, { code: 'EMPTY' });
  return { replies: [out], sessionId };
}

/** 扫描一个目录下的 Claude Code 子 Agent（.claude/agents/*.md）与 Codex Profile（config.toml）。 */
function scanClaudeAgentsDir(dir, scope) {
  const out = [];
  if (!dir) return out;
  try {
    if (!fs.existsSync(dir)) return out;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;
      const full = path.join(dir, file);
      if (!fs.statSync(full).isFile()) continue;
      const raw = fs.readFileSync(full, 'utf8').slice(0, 4096);
      let name = file.replace(/\.md$/i, '');
      let description = '';
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
      if (fm) {
        const nm = /^name:\s*(.+)$/m.exec(fm[1]);
        const dm = /^description:\s*(.+)$/m.exec(fm[1]);
        if (nm) name = nm[1].trim().replace(/^['"]|['"]$/g, '');
        if (dm) description = dm[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 120);
      }
      out.push({ name, description, scope, file });
    }
  } catch {
    /* ignore */
  }
  return out;
}

function scanCodexProfiles(tomlFile, scope) {
  const out = [];
  if (!tomlFile) return out;
  try {
    if (!fs.existsSync(tomlFile)) return out;
    const raw = fs.readFileSync(tomlFile, 'utf8');
    const re = /^\s*\[profiles\.([^\]]+)\]/gm;
    let m;
    while ((m = re.exec(raw))) {
      const name = m[1].trim().replace(/^['"]|['"]$/g, '');
      if (name) out.push({ name, scope });
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** 检测本机已安装的 AI CLI 工具以及全局可用的 Agent / Profile。 */
export function discoverLocalTools() {
  const home = os.homedir();
  const globalClaudeAgents = scanClaudeAgentsDir(path.join(home, '.claude', 'agents'), 'global');
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const globalCodexProfiles = scanCodexProfiles(path.join(codexHome, 'config.toml'), 'global');

  const tools = ['claude-code', 'codex', 'workbuddy'].map((runtime) => {
    const def = CLI_RUNTIME_DEFAULTS[runtime];
    const resolved = resolveExecutable(def.bin);
    return {
      runtime,
      label: def.label,
      bin: def.bin,
      installed: !!resolved,
      path: resolved,
      globalAgents:
        runtime === 'claude-code'
          ? globalClaudeAgents
          : runtime === 'codex'
            ? globalCodexProfiles
            : []
    };
  });

  return { platform: process.platform, homeDir: home, tools };
}

/** 检测指定项目目录的上下文文件（CLAUDE.md / AGENTS.md）与项目内 Agent / Profile。 */
export function inspectProjectDir(dirPath) {
  const raw = String(dirPath || '').trim();
  if (!raw) return { ok: false, error: '请输入项目目录路径' };
  const resolved = path.resolve(raw);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { ok: false, path: resolved, error: '目录不存在' };
  }
  if (!stat.isDirectory()) return { ok: false, path: resolved, error: '该路径不是文件夹' };

  const home = os.homedir();
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const projectClaudeAgents = scanClaudeAgentsDir(path.join(resolved, '.claude', 'agents'), 'project');
  const globalClaudeAgents = scanClaudeAgentsDir(path.join(home, '.claude', 'agents'), 'global');
  const seenClaude = new Set();
  const claudeAgents = [];
  for (const a of [...projectClaudeAgents, ...globalClaudeAgents]) {
    if (seenClaude.has(a.name)) continue;
    seenClaude.add(a.name);
    claudeAgents.push(a);
  }

  const projectCodexProfiles = scanCodexProfiles(path.join(resolved, '.codex', 'config.toml'), 'project');
  const globalCodexProfiles = scanCodexProfiles(path.join(codexHome, 'config.toml'), 'global');
  const seenCodex = new Set();
  const codexProfiles = [];
  for (const p of [...projectCodexProfiles, ...globalCodexProfiles]) {
    if (seenCodex.has(p.name)) continue;
    seenCodex.add(p.name);
    codexProfiles.push(p);
  }

  return {
    ok: true,
    path: resolved,
    name: path.basename(resolved) || resolved,
    hasClaudeMd: fs.existsSync(path.join(resolved, 'CLAUDE.md')) || fs.existsSync(path.join(resolved, '.claude', 'CLAUDE.md')),
    hasAgentsMd: fs.existsSync(path.join(resolved, 'AGENTS.md')),
    isGit: fs.existsSync(path.join(resolved, '.git')),
    claudeAgents,
    codexProfiles
  };
}

/**
 * 本地 CLI 业务 Agent：复用本机已配置/已登录的 AI 工具（Claude Code / Codex / WorkBuddy），
 * 或任意自写命令/脚本（custom）。支持指定默认项目目录（projectDir）、子 Agent / Profile（agentName）与角色指令（systemPrompt）。
 */
export function createCliAgent({ id, name, config, workspaceDir, logger = console, sandbox = null }) {
  const runtime = config.runtime || 'custom';
  const defaults = CLI_RUNTIME_DEFAULTS[runtime] || CLI_RUNTIME_DEFAULTS.custom;
  const bin = config.bin || defaults.bin;
  const timeoutMs = config.timeoutMs || 120000;
  const normalized = { ...config, bin, runtime, args: Array.isArray(config.args) ? config.args : [] };

  const invokers = {
    'claude-code': invokeClaudeCode,
    codex: invokeCodex,
    workbuddy: invokeWorkbuddy,
    custom: invokeCustom
  };
  const invoker = invokers[runtime] || invokeCustom;

  async function invoke({ text, user, history = [], sessionId, messageId }) {
    const { cwd, isProjectDir } = resolveWorkingDirectory({
      projectDir: normalized.projectDir,
      workspaceDir,
      agentId: id,
      userId: user?.id || 'user'
    });
    try {
      const result = await invoker({
        config: normalized,
        text,
        user,
        history,
        sessionId,
        messageId,
        cwd,
        isProjectDir,
        timeoutMs,
        logger,
        name,
        agentId: id,
        sandbox
      });
      return { replies: result.replies, sessionId: result.sessionId || sessionId || null };
    } catch (err) {
      if (!(err instanceof AgentError)) {
        throw new AgentError(`执行 ${name} 失败：${cleanInline(err?.message || err, 160)}`, { code: 'CLI_ERROR' });
      }
      throw err;
    }
  }

  return { id, name, type: 'cli', runtime, platformSession: runtime === 'custom', timeoutMs, invoke };
}
