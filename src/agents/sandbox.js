/**
 * 把自定义 CLI 业务 Agent 放进一次性 Docker 容器里执行。
 * 吸收自 ainooo9/weixin-ai-bot 的「外部用户默认一次性容器」做法：
 *   --rm、--cap-drop ALL、--no-new-privileges、内存/CPU/进程数上限、默认无网络、只挂载该用户自己的工作目录、不继承宿主机环境变量。
 * 这里只做纯函数构造（便于测试）；真正 spawn 由 agents/cli.js 完成。
 */
export function buildDockerRunArgs({
  image,
  command,
  args = [],
  workdir = '/work',
  env = {},
  network = 'none',
  memory = '1g',
  cpus = '1',
  pidsLimit = 256,
  readOnlyRoot = true,
  tmpfs = true
}) {
  const out = ['run', '--rm', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];
  out.push('--network', network || 'none');
  out.push('--memory', String(memory), '--cpus', String(cpus), '--pids-limit', String(pidsLimit));
  if (readOnlyRoot) out.push('--read-only');
  if (tmpfs) out.push('--tmpfs', '/tmp:rw,noexec,nosuid,size=64m');
  out.push('-v', `${workdir}:/work`, '-w', '/work');
  for (const [key, value] of Object.entries(env || {})) {
    if (value === undefined || value === null) continue;
    out.push('-e', `${key}=${value}`);
  }
  out.push(String(image), String(command), ...(Array.isArray(args) ? args.map(String) : []));
  return out;
}
