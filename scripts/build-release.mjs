#!/usr/bin/env node
/**
 * 开渠 KaiQu 独立发行版打包脚本（用户无需安装 Node.js 或任何研发环境，双击即用）。
 *
 * 用法：
 *   node scripts/build-release.mjs                    # 打包当前系统（macOS 或 Windows）
 *   node scripts/build-release.mjs --target macos-arm64
 *   node scripts/build-release.mjs --target macos-x64
 *   node scripts/build-release.mjs --target windows-x64
 *   node scripts/build-release.mjs --target all       # 一次产出 Mac (arm64 + x64) 与 Windows (x64) 三个独立发行包
 *
 * 可选环境变量：
 *   NODE_DIST_URL=https://npmmirror.com/mirrors/node  # 国内下载官方 Node 二进制加速镜像
 *
 * 原理：
 *   1. 使用 esbuild 将 src/ 与全部纯 JS 依赖（express / qrcode）打成单个 dist/build/kaiqu.cjs
 *   2. 使用 Node.js 原生 Single Executable Application（node --build-sea）将 JS 与前端页面内嵌进官方 Node 二进制
 *   3. 封装为 macOS 的「开渠 KaiQu.app」（.zip）与 Windows 的单文件「kaiqu.exe」（.zip）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '1.0.0';
const NODE_VER = process.version; // 必须与当前构建机的 Node 主/次版本一致，确保 SEA blob 格式匹配
const SEA_SENTINEL = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2');

const BUILD_DIR = path.join(ROOT, 'dist', 'build');
const RELEASE_DIR = path.join(ROOT, 'dist', 'release');
const CACHE_DIR = path.join(ROOT, '.release-cache');
const ASSETS_DIR = path.join(ROOT, 'assets');
const MAC_ICNS = path.join(ASSETS_DIR, 'AppIcon.icns');
const WIN_ICO = path.join(ASSETS_DIR, 'icon.ico');

const TARGETS = {
  'macos-arm64': { os: 'darwin', arch: 'arm64', archiveExt: 'tar.gz', nodeDist: `node-${NODE_VER}-darwin-arm64`, binInArchive: 'bin/node' },
  'macos-x64': { os: 'darwin', arch: 'x64', archiveExt: 'tar.gz', nodeDist: `node-${NODE_VER}-darwin-x64`, binInArchive: 'bin/node' },
  'windows-x64': { os: 'win32', arch: 'x64', archiveExt: 'zip', nodeDist: `node-${NODE_VER}-win-x64`, binInArchive: 'node.exe' }
};

function currentTarget() {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macos-arm64' : 'macos-x64';
  if (process.platform === 'win32') return 'windows-x64';
  return 'macos-arm64';
}

function parseTargets() {
  const args = process.argv.slice(2);
  let raw = 'current';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) raw = args[++i];
    else if (args[i].startsWith('--target=')) raw = args[i].slice('--target='.length);
  }
  if (raw === 'all') return ['macos-arm64', 'macos-x64', 'windows-x64'];
  if (raw === 'mac') return ['macos-arm64', 'macos-x64'];
  if (raw === 'win' || raw === 'windows') return ['windows-x64'];
  if (raw === 'current') return [currentTarget()];
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const t of list) {
    if (!TARGETS[t]) {
      console.error(`不支持的目标：${t}，可选：${Object.keys(TARGETS).join(', ')}, all, current`);
      process.exit(1);
    }
  }
  return list;
}

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function hasSeaSentinel(binaryPath) {
  try {
    const buf = fs.readFileSync(binaryPath);
    return buf.includes(SEA_SENTINEL);
  } catch {
    return false;
  }
}

async function bundleApp() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const outfile = path.join(BUILD_DIR, 'kaiqu.cjs');
  const req = createRequire(import.meta.url);
  let esbuild;
  try {
    esbuild = req('esbuild');
  } catch {
    console.error('缺少构建依赖 esbuild，请先执行：npm install');
    process.exit(1);
  }
  console.log('→ 正在打包应用代码与依赖（express + qrcode）…');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'server.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile,
    external: ['node:*'],
    logLevel: 'info'
  });
  return outfile;
}

async function downloadFile(url, dest, timeoutMs = 180_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const total = Number(res.headers.get('content-length') || 0);
    const ws = fs.createWriteStream(dest);
    let loaded = 0;
    let lastPct = -1;
    for await (const chunk of res.body) {
      ws.write(chunk);
      loaded += chunk.length;
      if (total > 0) {
        const pct = Math.floor((loaded / total) * 100);
        if (pct >= lastPct + 20) {
          lastPct = pct;
          console.log(`  已下载 ${pct}%（${(loaded / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB）`);
        }
      }
    }
    await new Promise((resolve, reject) => {
      ws.end(() => resolve());
      ws.on('error', reject);
    });
  } finally {
    clearTimeout(timer);
  }
}

async function ensureOfficialNodeBinary(targetKey) {
  const spec = TARGETS[targetKey];
  // 如果当前构建目标正好是本机且当前 node 自带 SEA sentinel（如 GitHub Actions 官方 Node），直接复用
  if (spec.os === process.platform && spec.arch === process.arch && hasSeaSentinel(process.execPath)) {
    console.log(`→ 复用本机官方 Node 二进制：${process.execPath}`);
    return process.execPath;
  }

  const targetCacheDir = path.join(CACHE_DIR, spec.nodeDist);
  const cachedBin = path.join(targetCacheDir, spec.os === 'win32' ? 'node.exe' : 'node');
  if (fs.existsSync(cachedBin) && hasSeaSentinel(cachedBin)) {
    console.log(`→ 复用已缓存的官方 Node 二进制：${cachedBin}`);
    return cachedBin;
  }

  fs.mkdirSync(targetCacheDir, { recursive: true });
  const archiveName = `${spec.nodeDist}.${spec.archiveExt}`;
  const archivePath = path.join(CACHE_DIR, archiveName);

  const mirrors = [];
  if (process.env.NODE_DIST_URL) mirrors.push(process.env.NODE_DIST_URL.replace(/\/+$/, ''));
  mirrors.push('https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node');

  let downloaded = false;
  let lastErr = null;
  for (const base of mirrors) {
    const url = `${base}/${NODE_VER}/${archiveName}`;
    try {
      console.log(`→ 正在下载官方 Node 运行时（${targetKey}）：${url}`);
      await downloadFile(url, archivePath);
      downloaded = true;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`  下载失败（${err.message}），尝试下一个镜像…`);
    }
  }
  if (!downloaded) {
    throw new Error(`无法下载官方 Node 二进制（${archiveName}）：${lastErr?.message || lastErr}`);
  }

  const innerPath = `${spec.nodeDist}/${spec.binInArchive}`;
  if (spec.archiveExt === 'tar.gz') {
    run('tar', ['-xzf', archivePath, '-C', targetCacheDir, '--strip-components=2', innerPath]);
    fs.chmodSync(cachedBin, 0o755);
  } else {
    if (process.platform === 'win32') {
      run('powershell', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${archivePath}' -DestinationPath '${targetCacheDir}' -Force; Copy-Item '${path.join(targetCacheDir, spec.nodeDist, 'node.exe')}' '${cachedBin}' -Force`
      ]);
    } else {
      run('unzip', ['-o', '-j', archivePath, innerPath, '-d', targetCacheDir]);
    }
  }
  try {
    fs.unlinkSync(archivePath);
  } catch {
    /* ignore */
  }
  if (!fs.existsSync(cachedBin) || !hasSeaSentinel(cachedBin)) {
    throw new Error(`提取的 Node 二进制不包含 SEA 标记：${cachedBin}`);
  }
  return cachedBin;
}

/** 将 KaiQu 图标（assets/icon.ico）与应用元信息写入 Windows node.exe 副本，再交由 node --build-sea 注入代码。 */
async function prepareBrandedWindowsNode(nodeBin, targetKey) {
  if (!fs.existsSync(WIN_ICO)) return nodeBin;
  let ResEdit;
  try {
    ResEdit = await import('resedit');
  } catch {
    console.warn('  未安装 resedit，跳过 Windows exe 图标写入');
    return nodeBin;
  }
  const brandedBin = path.join(BUILD_DIR, `node-branded-${targetKey}.exe`);
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const exeData = fs.readFileSync(nodeBin);
  const exe = ResEdit.NtExecutable.from(exeData, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(WIN_ICO));
  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const targetGroupId = iconGroups[0]?.id ?? 1;
  const targetLang = iconGroups[0]?.lang ?? 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    targetGroupId,
    targetLang,
    iconFile.icons.map((item) => item.data)
  );

  // 更新 Windows 文件属性（产品名 / 描述 / 版本号）
  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length > 0) {
    const vi = viList[0];
    const [maj = 1, min = 0, pat = 0] = VERSION.split('.').map((n) => Number(n) || 0);
    vi.setFileVersion(maj, min, pat, 0, targetLang);
    vi.setProductVersion(maj, min, pat, 0, targetLang);
    vi.setStringValues(
      { lang: targetLang, codepage: 1200 },
      {
        CompanyName: 'KaiQu',
        FileDescription: '开渠 KaiQu · 微信 ClawBot 接入平台',
        FileVersion: `${maj}.${min}.${pat}.0`,
        InternalName: 'kaiqu',
        OriginalFilename: 'kaiqu.exe',
        ProductName: '开渠 KaiQu',
        ProductVersion: VERSION
      }
    );
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  const outBuf = Buffer.from(exe.generate());
  fs.writeFileSync(brandedBin, outBuf);
  if (!hasSeaSentinel(brandedBin)) {
    throw new Error('写入 Windows 图标后 SEA 标记丢失');
  }
  console.log(`→ 已将 KaiQu 图标与应用信息写入 Windows 运行时（${path.relative(ROOT, WIN_ICO)}）`);
  return brandedBin;
}

function buildSeaBinary({ bundlePath, nodeBin, outputBin, targetKey }) {
  const pub = path.join(ROOT, 'src', 'web', 'public');
  const seaConfigPath = path.join(BUILD_DIR, `sea-${targetKey}.json`);
  const assets = {
    'public/admin.html': path.join(pub, 'admin.html'),
    'public/join.html': path.join(pub, 'join.html'),
    'public/console.css': path.join(pub, 'console.css'),
    'public/console.js': path.join(pub, 'console.js')
  };
  if (fs.existsSync(path.join(pub, 'icon.png'))) assets['public/icon.png'] = path.join(pub, 'icon.png');
  if (fs.existsSync(path.join(pub, 'favicon.ico'))) assets['public/favicon.ico'] = path.join(pub, 'favicon.ico');

  const seaConfig = {
    main: bundlePath,
    mainFormat: 'commonjs',
    executable: nodeBin,
    output: outputBin,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));
  fs.mkdirSync(path.dirname(outputBin), { recursive: true });
  if (fs.existsSync(outputBin)) fs.unlinkSync(outputBin);
  console.log(`→ 正在合成独立可执行文件（${targetKey}）…`);
  run(process.execPath, [`--build-sea=${seaConfigPath}`]);
  if (TARGETS[targetKey].os !== 'win32') {
    fs.chmodSync(outputBin, 0o755);
  }
  // macOS 上对 Mach-O 做 ad-hoc 签名，防止 Apple Silicon 系统直接拦截启动
  if (TARGETS[targetKey].os === 'darwin' && process.platform === 'darwin') {
    run('codesign', ['--sign', '-', '--force', outputBin]);
  }
}

function buildMacPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>开渠 KaiQu</string>
  <key>CFBundleDisplayName</key>
  <string>开渠 KaiQu</string>
  <key>CFBundleIdentifier</key>
  <string>com.kaiqu.app</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleExecutable</key>
  <string>kaiqu</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

function macReadmeText() {
  return [
    `开渠 KaiQu v${VERSION}（macOS 独立版，无需安装 Node.js）`,
    '',
    '使用方法：',
    '1. 将「开渠 KaiQu.app」拖到「应用程序」文件夹（或直接原地双击启动）。',
    '2. 首次启动如果系统提示“无法验证开发者”：',
    '   方式一：按住 Control 键点击「开渠 KaiQu.app」→ 选择「打开」→ 点击「仍要打开」。',
    '   方式二：在终端执行一次：xattr -cr "开渠 KaiQu.app"',
    '3. 启动后会自动在默认浏览器打开管理后台（默认 http://127.0.0.1:18320/admin，遇占用自动避让）：',
    '   - 首次打开直接在网页设置管理员密码，无需任何命令行或 .env 文件；',
    '   - 在「业务智能体」一键选择已安装的 Claude Code / Codex，指定默认项目目录或 Agent；',
    '   - 在「扫码接入」一键生成微信官方 ClawBot 二维码（无需公网地址或域名）：自己扫、当面扫、或复制图片/微信链接发微信让对方长按识别即可一步开启；超时自动提示重新生成。',
    '4. 数据保存在：~/Library/Application Support/KaiQu',
    '5. 需要退出时，在管理后台左侧栏底部点击「关闭开渠服务」即可。',
    ''
  ].join('\n');
}

function winReadmeText() {
  return [
    `开渠 KaiQu v${VERSION}（Windows 独立版，无需安装 Node.js）`,
    '',
    '使用方法：',
    '1. 先完整解压本压缩包到任意文件夹（不要直接在压缩包内双击）。',
    '2. 双击「kaiqu.exe」启动（如 Windows Defender 弹出提示，点击「更多信息 → 仍要运行」）。',
    '3. 启动后会自动打开默认浏览器进入管理后台（默认 http://127.0.0.1:18320/admin，遇占用自动避让）：',
    '   - 首次打开直接在网页设置管理员密码，无需任何命令行或 .env 文件；',
    '   - 在「业务智能体」一键选择已安装的 Claude Code / Codex，指定默认项目目录或 Agent；',
    '   - 在「扫码接入」一键生成微信官方 ClawBot 二维码（无需公网地址或域名）：自己扫、当面扫、或复制图片/微信链接发微信让对方长按识别即可一步开启；超时自动提示重新生成。',
    '4. 数据保存在：%LOCALAPPDATA%\\KaiQu',
    '5. 需要退出时，关闭窗口或在管理后台左侧栏底部点击「关闭开渠服务」即可。',
    ''
  ].join('\r\n');
}

function zipFolder(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  if (process.platform === 'darwin') {
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', sourceDir, zipPath]);
  } else if (process.platform === 'win32') {
    run('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${sourceDir}' -DestinationPath '${zipPath}' -Force`
    ]);
  } else {
    run('zip', ['-r', '-q', zipPath, path.basename(sourceDir)], { cwd: path.dirname(sourceDir) });
  }
}

async function buildTarget(targetKey, bundlePath) {
  const spec = TARGETS[targetKey];
  const nodeBin = await ensureOfficialNodeBinary(targetKey);
  const stageDir = path.join(RELEASE_DIR, `kaiqu-${targetKey}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  if (spec.os === 'darwin') {
    const appDir = path.join(stageDir, '开渠 KaiQu.app');
    const macosDir = path.join(appDir, 'Contents', 'MacOS');
    const resDir = path.join(appDir, 'Contents', 'Resources');
    fs.mkdirSync(macosDir, { recursive: true });
    fs.mkdirSync(resDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), buildMacPlist());
    if (fs.existsSync(MAC_ICNS)) {
      fs.copyFileSync(MAC_ICNS, path.join(resDir, 'AppIcon.icns'));
      console.log(`→ 已写入 macOS 应用图标：${path.relative(ROOT, MAC_ICNS)}`);
    }
    const binOut = path.join(macosDir, 'kaiqu');
    buildSeaBinary({ bundlePath, nodeBin, outputBin: binOut, targetKey });
    if (process.platform === 'darwin') {
      run('codesign', ['--sign', '-', '--force', '--deep', appDir]);
    }
    fs.writeFileSync(path.join(stageDir, '使用说明.txt'), macReadmeText(), 'utf8');
  } else {
    const brandedWinNode = await prepareBrandedWindowsNode(nodeBin, targetKey);
    const binOut = path.join(stageDir, 'kaiqu.exe');
    buildSeaBinary({ bundlePath, nodeBin: brandedWinNode, outputBin: binOut, targetKey });
    fs.writeFileSync(path.join(stageDir, '使用说明.txt'), winReadmeText(), 'utf8');
  }

  const zipPath = path.join(RELEASE_DIR, `kaiqu-v${VERSION}-${targetKey}.zip`);
  console.log(`→ 正在压缩发行包：${path.relative(ROOT, zipPath)}`);
  zipFolder(stageDir, zipPath);
  const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(1);
  console.log(`✓ 完成 ${targetKey}：${path.relative(ROOT, zipPath)}（${sizeMb} MB）`);
}

async function main() {
  const targets = parseTargets();
  console.log(`开渠 KaiQu v${VERSION} 独立发行版构建（Node ${NODE_VER}），目标：${targets.join(', ')}`);
  const bundlePath = await bundleApp();
  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  for (const t of targets) {
    await buildTarget(t, bundlePath);
  }
  console.log('\n全部发行包已输出到 dist/release/（用户下载解压后双击即可使用，无需安装 Node.js）。');
}

main().catch((err) => {
  console.error('构建失败：', err?.stack || err);
  process.exit(1);
});
