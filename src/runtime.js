import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

let seaModule = null;
try {
  // 在 CJS 打包产物与 ESM 开发模式中均安全加载内置 node:sea
  const req = typeof require === 'function' ? require : createRequire(import.meta.url);
  seaModule = req('node:sea');
} catch {
  seaModule = null;
}

/** 是否运行在 Node.js 单文件可执行发行版（SEA）中。 */
export function isPackaged() {
  try {
    return Boolean(seaModule && typeof seaModule.isSea === 'function' && seaModule.isSea());
  } catch {
    return false;
  }
}

/**
 * 读取前端静态文件文本：
 * - 发行版（SEA）：直接从可执行文件内置资源读取（零外部文件依赖）
 * - 开发模式：从 src/web/public/ 实时读取
 */
export function readPublicAsset(name, rootDir) {
  if (isPackaged() && seaModule?.getAsset) {
    try {
      return seaModule.getAsset(`public/${name}`, 'utf8');
    } catch {
      /* fallback to disk */
    }
  }
  const file = path.join(rootDir, 'src', 'web', 'public', name);
  return fs.readFileSync(file, 'utf8');
}

/** 读取二进制前端静态资源（图标 PNG / ICO），同时兼容 SEA 内置资源与开发目录。 */
export function readPublicAssetBuffer(name, rootDir) {
  if (isPackaged() && seaModule?.getAsset) {
    try {
      return Buffer.from(seaModule.getAsset(`public/${name}`));
    } catch {
      /* fallback to disk */
    }
  }
  const file = path.join(rootDir, 'src', 'web', 'public', name);
  return fs.readFileSync(file);
}

/** 发行版默认数据目录（Mac/Win 均有稳定写权限，不依赖工作目录）。 */
export function defaultDataDir(rootDir) {
  if (!isPackaged()) return path.join(rootDir, 'data');
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'KaiQu');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'KaiQu');
  }
  return path.join(home, '.local', 'share', 'kaiqu');
}

/** 使用系统默认浏览器打开指定地址（跨 macOS / Windows / Linux）。 */
export function openInBrowser(url) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) return false;
  try {
    if (process.platform === 'darwin') {
      spawn('open', [target], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return true;
    }
    spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

/** 获取本机可用局域网 IPv4 地址（便于手机在同一 Wi-Fi 下扫码访问）。 */
export function localLanIps() {
  const ips = [];
  try {
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets || {})) {
      for (const net of entries || []) {
        if (!net || net.internal || net.family !== 'IPv4') continue;
        if (!ips.includes(net.address)) ips.push(net.address);
      }
    }
  } catch {
    /* ignore */
  }
  return ips;
}

/** 列出指定目录下的子文件夹（供后台可视化选择项目目录，不读取文件内容）。 */
export function listSubdirectories(inputDir = '') {
  const home = os.homedir();
  const shortcuts = [];
  const addShortcut = (label, dir) => {
    try {
      if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        shortcuts.push({ label, path: dir });
      }
    } catch {
      /* ignore */
    }
  };
  addShortcut('用户主目录', home);
  addShortcut('桌面', path.join(home, 'Desktop'));
  addShortcut('文档', path.join(home, 'Documents'));
  addShortcut('下载', path.join(home, 'Downloads'));
  if (process.platform === 'win32') {
    for (const drive of ['C', 'D', 'E', 'F']) {
      addShortcut(`${drive} 盘`, `${drive}:\\`);
    }
  }

  let current = String(inputDir || '').trim();
  if (!current || current === '~') current = home;
  else if (current.startsWith('~/') || current.startsWith('~\\')) current = path.join(home, current.slice(2));
  current = path.resolve(current);

  let stat;
  try {
    stat = fs.statSync(current);
  } catch {
    return { ok: false, error: `目录不存在：${current}`, current, shortcuts };
  }
  if (!stat.isDirectory()) {
    current = path.dirname(current);
  }

  const parent = path.dirname(current);
  const dirs = [];
  try {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name === 'node_modules' || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue;
      let isDir = entry.isDirectory();
      const full = path.join(current, entry.name);
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(full).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      const hasClaudeMd = fs.existsSync(path.join(full, 'CLAUDE.md')) || fs.existsSync(path.join(full, '.claude', 'CLAUDE.md'));
      const hasAgentsMd = fs.existsSync(path.join(full, 'AGENTS.md'));
      const isGit = fs.existsSync(path.join(full, '.git'));
      dirs.push({ name: entry.name, path: full, hasClaudeMd, hasAgentsMd, isGit });
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } catch (err) {
    return { ok: false, error: `无法读取目录：${err?.message || err}`, current, parent: parent !== current ? parent : null, shortcuts };
  }

  return {
    ok: true,
    current,
    parent: parent !== current ? parent : null,
    shortcuts,
    dirs: dirs.slice(0, 300)
  };
}

/** 探测指定 host:port 是否有服务正在监听（TCP 连接可达即为占用）。 */
export function probeTcpPort(host, port, timeoutMs = 200) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const done = (occupied) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve(occupied);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * 内核级独占绑定探测：即便本机防火墙拦截了回环 TCP 连接，也能直接由系统内核判定
 * 127.0.0.1 或 ::1 是否已被占用（彻底杜绝 macOS/Windows 上 0.0.0.0 的影子绑定）。
 */
function probeBindOccupied(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (err) => {
      resolve(err?.code === 'EADDRINUSE');
    });
    srv.once('listening', () => {
      srv.close(() => resolve(false));
    });
    try {
      srv.listen({ host, port, exclusive: true });
    } catch (err) {
      resolve(err?.code === 'EADDRINUSE');
    }
  });
}

/**
 * 双栈探测本机端口占用（同时检测 127.0.0.1 与 ::1，结合 TCP 连接探测 + 内核绑定探测）：
 * 解决 macOS/Windows 上 Open WebUI / Docker 绑定 [::]:port、[::1]:port 或 127.0.0.1:port 时，
 * Node 仅监听 0.0.0.0:port 不报 EADDRINUSE 却被其他服务抢占流量的隐蔽冲突。
 */
export async function probePortDualStack(port, timeoutMs = 200) {
  const [connV4, connV6] = await Promise.all([
    probeTcpPort('127.0.0.1', port, timeoutMs),
    probeTcpPort('::1', port, timeoutMs)
  ]);
  const [bindV4, bindV6] = await Promise.all([
    connV4 ? true : probeBindOccupied('127.0.0.1', port),
    connV6 ? true : probeBindOccupied('::1', port)
  ]);
  const ipv4 = connV4 || bindV4;
  const ipv6 = connV6 || bindV6;
  return { occupied: ipv4 || ipv6, ipv4, ipv6 };
}

export async function isPortOccupied(port, timeoutMs = 200) {
  const res = await probePortDualStack(port, timeoutMs);
  return res.occupied;
}

/**
 * 校验目标 host:port 的 /healthz 是否确实属于当前开渠实例（防止被 Open WebUI 等服务假阳性匹配）。
 * 返回 { status: 'match' | 'mismatch' | 'unreachable', data }。
 */
export async function verifyKaiQuHealth({ host = '127.0.0.1', port, bootNonce = '', instanceId = '', timeoutMs = 1200 }) {
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(`http://${formattedHost}:${port}/healthz`, {
      redirect: 'manual',
      signal: controller.signal
    });
    if (res.status !== 200) return { status: 'mismatch', data: null };
    const appHeader = res.headers.get('x-kaiqu-app');
    let data = null;
    try {
      data = await res.json();
    } catch {
      return { status: 'mismatch', data: null };
    }
    const ok =
      appHeader === 'kaiqu' &&
      data?.ok === true &&
      data?.app === 'kaiqu' &&
      (!bootNonce || data?.bootNonce === bootNonce) &&
      (!instanceId || data?.instanceId === instanceId);
    return { status: ok ? 'match' : 'mismatch', data };
  } catch {
    return { status: 'unreachable', data: null };
  } finally {
    clearTimeout(timer);
  }
}

function listenOnce(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * 防碰撞安全监听：
 * 1. 监听前双栈（IPv4 + IPv6）主动探测，避免隐蔽的同端口双栈影子绑定；
 * 2. 监听后通过随机 bootNonce 自检 127.0.0.1 与 localhost 的 /healthz 身份，确认未被其他服务劫持；
 * 3. 未显式指定 PORT 时自动顺延扫描空闲端口（最多 maxScan 个，仍满则回退系统临时端口 0）；
 * 4. 显式指定 PORT 且冲突时明确报错中止，绝不静默碰撞。
 */
export async function listenSafely(
  app,
  { startPort, host = '0.0.0.0', allowFallback = true, maxScan = 50, bootNonce = '', instanceId = '' }
) {
  const candidates = [];
  if (allowFallback) {
    const start = Number(startPort) || 0;
    if (start > 0) {
      for (let i = 0; i <= maxScan; i++) {
        const p = start + i;
        if (p <= 65535) candidates.push(p);
      }
    }
    candidates.push(0);
  } else {
    candidates.push(Number(startPort));
  }

  const isLocalOrWildcard = !host || host === '0.0.0.0' || host === '::' || host === '127.0.0.1' || host === '::1' || host === 'localhost';
  const skippedPorts = [];

  for (const candidate of candidates) {
    if (candidate > 0 && isLocalOrWildcard) {
      const probe = await probePortDualStack(candidate);
      if (probe.occupied) {
        const stack = [probe.ipv4 && 'IPv4', probe.ipv6 && 'IPv6'].filter(Boolean).join('+');
        if (!allowFallback) {
          const err = new Error(
            `端口 ${candidate} 已被本机其他服务占用（${stack}），为避免与 Open WebUI 等本地服务冲突已中止启动；请更换 PORT 或留空让开渠自动避让。`
          );
          err.code = 'EADDRINUSE';
          throw err;
        }
        skippedPorts.push({ port: candidate, reason: `occupied(${stack})` });
        continue;
      }
    }

    let server;
    try {
      server = await listenOnce(app, candidate, host);
    } catch (err) {
      if (err?.code === 'EADDRINUSE' && allowFallback) {
        skippedPorts.push({ port: candidate, reason: 'EADDRINUSE' });
        continue;
      }
      throw err;
    }

    const actualPort = server.address()?.port ?? candidate;
    if (bootNonce) {
      const directHost = host === '::1' ? '::1' : isLocalOrWildcard ? '127.0.0.1' : host;
      const direct = await verifyKaiQuHealth({ host: directHost, port: actualPort, bootNonce, instanceId });
      if (direct.status === 'mismatch') {
        await closeServer(server);
        if (!allowFallback) {
          const err = new Error(`端口 ${actualPort} 启动自检发现被其他服务抢占，为避免冲突已中止启动。`);
          err.code = 'EADDRINUSE';
          throw err;
        }
        skippedPorts.push({ port: actualPort, reason: 'self_check_mismatch' });
        continue;
      }

      if (isLocalOrWildcard) {
        const localhostCheck = await verifyKaiQuHealth({ host: 'localhost', port: actualPort, bootNonce, instanceId });
        if (localhostCheck.status === 'mismatch') {
          await closeServer(server);
          if (!allowFallback) {
            const err = new Error(
              `端口 ${actualPort} 在 localhost 上已被其他本地服务（如 Open WebUI）占用，请更换 PORT 或留空自动避让。`
            );
            err.code = 'EADDRINUSE';
            throw err;
          }
          skippedPorts.push({ port: actualPort, reason: 'localhost_shadowed' });
          continue;
        }
      }
    }

    return {
      server,
      port: actualPort,
      shifted: Number(startPort) > 0 && actualPort !== Number(startPort),
      skippedPorts
    };
  }

  throw new Error(`未能找到可用监听端口（起始端口 ${startPort}）。`);
}
