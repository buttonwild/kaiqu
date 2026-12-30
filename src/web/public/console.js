/* 开渠 KaiQu 管理控制台前端逻辑（零依赖） */
(() => {
  'use strict';

  // ------------------------------------------------------------------ 基础工具
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');

  function fmtTime(ts, withSeconds = false) {
    if (!ts) return '—';
    const d = new Date(ts);
    const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return withSeconds ? `${base}:${pad(d.getSeconds())}` : base;
  }
  function fmtShort(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtRelative(ts) {
    if (!ts) return '—';
    const diff = Date.now() - ts;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
    return fmtShort(ts);
  }

  const ICON = {
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14h1M14 20h1M20 17v4h-4"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.2-3.2"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
    robot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 3h6M8.5 13h.01M15.5 13h.01M9 16h6"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4l12 8-12 8z"/></svg>'
  };

  // ------------------------------------------------------------------ 全局状态
  const state = {
    view: 'overview',
    overview: null,
    overviewTimer: null,
    users: { items: [], counts: { pending: 0, active: 0, revoked: 0, total: 0 }, filter: 'all', q: '' },
    connect: { mode: 'ilink', sessions: [], activeId: null, pollTimer: null, tickTimer: null, lastRenderKey: '' },
    logs: [],
    bot: null,
    channels: [],
    channelConfig: null,
    settings: null,
    settingsFields: [],
    agents: [],
    discovery: null,
    setupMode: false,
    packaged: false,
    mock: { wechatUserId: 'wx_test_001', messages: [] },
    modalCleanup: null
  };

  const VIEW_META = {
    overview: ['概览', '查看用户授权、消息与 ClawBot 连接情况'],
    agents: ['业务智能体', '接入你的 AI 服务（Claude Code / Codex / HTTP 接口），配置并启用后自动接管用户对话'],
    connect: ['扫码接入', '直接生成微信官方 ClawBot 开启二维码，无需公网地址；扫码确认即可接入你的 AI 服务，超时提示重扫'],
    users: ['用户管理', '审核申请、查看用户、即时移除权限或断开通道'],
    channel: ['机器人通道', '查看已连接的用户 ClawBot 通道，切换真实微信 / 模拟模式与回复话术'],
    logs: ['操作日志', '所有审核、授权与通道操作都会被记录']
  };

  const STATUS_META = {
    active: ['已授权', 'green'],
    pending: ['待审核', 'amber'],
    revoked: ['已移除', 'red']
  };
  const CHANNEL_STATUS_META = {
    connected: ['已连接', 'green'],
    mock: ['模拟', 'blue'],
    expired: ['凭证失效', 'red'],
    disconnected: ['已断开', 'gray']
  };
  const ROLE_LABEL = { member: '普通用户', vip: 'VIP 用户', staff: '工作人员' };
  const SOURCE_LABEL = { qr: '微信扫码', direct: '直接来信', invite: '邀请扫码', admin: '手动添加' };
  const OUTCOME_LABEL = {
    unknown: '未授权，已发送引导',
    applied: '已提交申请',
    applied_again: '已提交申请',
    pending: '待审核，已提示等待',
    revoked: '已拒绝（权限已移除）',
    connected: '开启成功',
    connected_pending: '已连接，待人工审核',
    reconnected: '已重新连接',
    replied: '已回复',
    noop: '无回复',
    rate_limited: '触发频率限制，已忽略',
    limit_reached: '人数已达上限',
    quota_exceeded: '今日额度已用完',
    handler_error: 'AI 服务异常',
    revoked_midflight: '处理期间被移除权限',
    error: '处理异常'
  };

  const ACTION_META = {
    'admin.login': ['管理员登录', 'blue'],
    'auth.setup': ['初始化密码', 'green'],
    'auth.password': ['修改密码', 'amber'],
    'channel.config': ['通道设置', 'blue'],
    'system.shutdown': ['关闭服务', 'amber'],
    'qr.create': ['生成二维码', 'green'],
    'invite.create': ['创建邀请', 'green'],
    'invite.revoke': ['作废邀请', 'amber'],
    'invite.delete': ['删除邀请', 'red'],
    'user.approve': ['通过申请', 'green'],
    'user.revoke': ['移除权限', 'red'],
    'user.restore': ['恢复权限', 'green'],
    'user.delete': ['删除用户', 'red'],
    'user.update': ['修改资料', 'blue'],
    'user.request': ['新用户访问', 'amber'],
    'user.bind': ['扫码开启', 'green'],
    'connect.rejected': ['接入拒绝', 'amber'],
    'access.denied': ['拒绝访问', 'red'],
    'limit.reached': ['人数上限', 'amber'],
    'quota.exceeded': ['额度用尽', 'amber'],
    'bot.connect': ['ClawBot 已连', 'green'],
    'bot.disconnect': ['断开通道', 'amber'],
    'bot.expired': ['凭证失效', 'red'],
    'bot.poll_error': ['轮询异常', 'amber'],
    'bot.error': ['助手异常', 'red'],
    'settings.update': ['修改话术', 'blue'],
    'audit.export': ['导出审计', 'blue'],
    'agent.call': ['助手调用', 'blue'],
    'agent.error': ['助手异常', 'red'],
    'agent.create': ['接入助手', 'green'],
    'agent.update': ['更新助手', 'blue'],
    'agent.default': ['默认助手', 'green'],
    'agent.delete': ['删除助手', 'red'],
    'agent.test': ['测试助手', 'amber']
  };

  function actorLabel(actor) {
    if (actor === 'admin') return '管理员';
    if (actor === 'system') return '系统';
    if (actor === 'user') return '用户';
    return actor || '系统';
  }
  function avatarClass(seed) {
    let h = 0;
    for (const ch of String(seed || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `av-${h % 6}`;
  }
  function initialOf(name) {
    const s = String(name || '?');
    if (s.startsWith('微信用户 ')) return s.slice(5, 6) || '微';
    return s.trim().slice(0, 1).toUpperCase() || '?';
  }
  function statusPill(status) {
    const [label, tone] = STATUS_META[status] || [status, 'gray'];
    return `<span class="pill ${tone}">${esc(label)}</span>`;
  }
  function channelPill(bot) {
    if (!bot) return '<span class="pill gray">未连接</span>';
    const [label, tone] = CHANNEL_STATUS_META[bot.status] || [bot.status, 'gray'];
    return `<span class="pill ${tone}">${esc(label)}</span>`;
  }
  function sourceText(user) {
    return SOURCE_LABEL[user.source] || user.source || '—';
  }

  // ------------------------------------------------------------------ 网络请求
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'X-Requested-With': 'claw-admin'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* 非 JSON 响应 */
    }
    if (res.status === 401 && !path.startsWith('/api/auth/login')) {
      showLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
    return data;
  }

  // ------------------------------------------------------------------ Toast / Modal
  function toast(message, type = 'ok') {
    const root = $('#toastRoot');
    const el = document.createElement('div');
    el.className = `toast ${type === 'ok' ? '' : type}`;
    const icon = type === 'err' ? '✕' : type === 'warn' ? '!' : '✓';
    el.innerHTML = `<span style="font-weight:700">${icon}</span><span>${esc(message)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s, transform .25s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => el.remove(), 260);
    }, 2800);
  }

  function openModal(html) {
    $('#modalRoot').innerHTML = `<div class="modal-backdrop" data-close-modal><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  }
  function closeModal() {
    if (state.modalCleanup) {
      try {
        state.modalCleanup();
      } catch {
        /* ignore */
      }
      state.modalCleanup = null;
    }
    $('#modalRoot').innerHTML = '';
  }
  function modalHead(title, desc = '') {
    return `<div class="modal-head"><div><h3 class="modal-title">${esc(title)}</h3>${desc ? `<p class="modal-desc">${esc(desc)}</p>` : ''}</div><button class="modal-close" type="button" data-close-modal aria-label="关闭">✕</button></div>`;
  }

  function openConfirm({ title, desc, inputLabel, inputPlaceholder, confirmText = '确认', danger = false, onConfirm }) {
    openModal(`
      ${modalHead(title, desc)}
      <div class="modal-body">
        ${
          inputLabel
            ? `<div class="field"><label class="field-label" for="confirmInput">${esc(inputLabel)}</label><input id="confirmInput" class="input" placeholder="${esc(inputPlaceholder || '')}" maxlength="200"></div>`
            : ''
        }
      </div>
      <div class="modal-foot">
        <button class="btn" type="button" data-close-modal>取消</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" type="button" id="confirmBtn">${esc(confirmText)}</button>
      </div>
    `);
    const input = $('#confirmInput');
    if (input) setTimeout(() => input.focus(), 30);
    const btn = $('#confirmBtn');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await onConfirm(input ? input.value.trim() : '');
      } catch (err) {
        toast(err.message || '操作失败', 'err');
        btn.disabled = false;
      }
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        /* ignore */
      }
      ta.remove();
    }
    toast('已复制到剪贴板');
  }

  // ------------------------------------------------------------------ 登录 / 外壳
  async function showLogin() {
    stopTimers();
    $('#shell').classList.add('hidden');
    $('#loginView').classList.remove('hidden');
    $('#loginError').classList.add('hidden');
    let initialized = true;
    try {
      const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
      const data = await res.json();
      initialized = data?.initialized !== false;
      state.packaged = !!data?.packaged;
    } catch {
      /* ignore */
    }
    state.setupMode = !initialized;
    const confirmWrap = $('#setupConfirmWrap');
    const confirmInput = $('#loginPasswordConfirm');
    if (state.setupMode) {
      $('#loginTitle').textContent = '欢迎使用开渠 · 设置密码';
      $('#loginSub').textContent = '首次启动，先为本机管理控制台设置一个登录密码（至少 6 位）';
      $('#loginPassLabel').textContent = '设置管理员密码';
      $('#loginPassword').placeholder = '请输入 6 位以上新密码';
      $('#loginBtn').textContent = '保存并进入控制台';
      $('#loginFoot').textContent = '密码加密保存在本机数据库，不需要编辑任何配置文件。';
      confirmWrap.classList.remove('hidden');
      confirmInput.required = true;
    } else {
      $('#loginTitle').textContent = '开渠 管理控制台';
      $('#loginSub').textContent = '每人扫码开启自己的微信 ClawBot，统一接入你的 AI 服务';
      $('#loginPassLabel').textContent = '管理员密码';
      $('#loginPassword').placeholder = '请输入管理员密码';
      $('#loginBtn').textContent = '登录控制台';
      $('#loginFoot').textContent = '密码仅保存在本机数据库中，随时可在后台修改。';
      confirmWrap.classList.add('hidden');
      confirmInput.required = false;
      confirmInput.value = '';
    }
    setTimeout(() => $('#loginPassword')?.focus(), 40);
  }

  async function showShell() {
    $('#loginView').classList.add('hidden');
    $('#shell').classList.remove('hidden');
    const shutdownBtn = $('#shutdownBtn');
    if (shutdownBtn) shutdownBtn.classList.toggle('hidden', !state.packaged);
  }

  function stopTimers() {
    if (state.overviewTimer) {
      clearInterval(state.overviewTimer);
      state.overviewTimer = null;
    }
    if (state.connect.pollTimer) {
      clearInterval(state.connect.pollTimer);
      state.connect.pollTimer = null;
    }
    if (state.connect.tickTimer) {
      clearInterval(state.connect.tickTimer);
      state.connect.tickTimer = null;
    }
  }

  function setModeChip(bot) {
    if (!bot) return;
    const chip = $('#modeChip');
    const side = $('#sideMode');
    let cls = 'gray';
    let text = '等待用户接入';
    let sideText = '微信 ClawBot：0 人在线';
    if (bot.mode === 'mock') {
      cls = 'blue';
      text = `模拟通道 · ${bot.connectedCount || 0} 人`;
      sideText = `当前：本地模拟（${bot.connectedCount || 0} 人接入）`;
    } else if (bot.connectedCount > 0) {
      cls = 'green';
      text = `${bot.connectedCount} 个 ClawBot 在线`;
      sideText = `微信 ClawBot：${bot.connectedCount} 人在线${bot.expiredCount ? `，${bot.expiredCount} 人失效` : ''}`;
    } else if (bot.expiredCount > 0) {
      cls = 'red';
      text = `${bot.expiredCount} 个凭证失效`;
      sideText = `微信 ClawBot：${bot.expiredCount} 人需重扫`;
    }
    chip.className = `mode-chip ${cls}`;
    chip.innerHTML = `<span class="dot"></span>${esc(text)}`;
    const inst = state.overview?.instance;
    side.innerHTML = `${esc(sideText)}${inst?.id ? `<br>实例 ${esc(inst.id)}${inst.label ? ` · ${esc(inst.label)}` : ''}` : ''}`;
  }

  function setPending(n) {
    const badge = $('#navPending');
    if (n > 0) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  async function switchView(view) {
    if (view === 'invites') view = 'connect';
    if (!VIEW_META[view]) view = 'overview';
    stopTimers();
    closeModal();
    state.view = view;
    $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
    $('#pageTitle').textContent = VIEW_META[view][0];
    $('#pageSub').textContent = VIEW_META[view][1];
    const viewEl = $('#view');
    viewEl.innerHTML = `<div class="card card-pad"><div class="empty">加载中…</div></div>`;
    try {
      if (view === 'overview') await loadOverview();
      else if (view === 'users') await loadUsers();
      else if (view === 'connect') await loadConnectView();
      else if (view === 'agents') await loadAgents();
      else if (view === 'channel') await loadChannel();
      else if (view === 'logs') await loadLogs();
    } catch (err) {
      if (err.message && err.message.includes('登录')) return;
      viewEl.innerHTML = `<div class="card card-pad"><div class="empty"><b>加载失败</b><span>${esc(err.message || err)}</span><button class="btn sm" id="retryBtn">重试</button></div></div>`;
      $('#retryBtn')?.addEventListener('click', () => switchView(view));
    }
  }

  async function reloadCurrentView() {
    if (state.view === 'overview') await refreshOverview();
    else if (state.view === 'users') await loadUsers();
    else if (state.view === 'connect') await loadConnectView();
    else if (state.view === 'agents') await loadAgents();
    else if (state.view === 'channel') await loadChannel();
    else if (state.view === 'logs') await loadLogs();
  }

  // ------------------------------------------------------------------ 概览
  async function loadOverview() {
    const data = await api('/api/overview');
    renderOverview(data);
    state.overviewTimer = setInterval(async () => {
      if (state.view !== 'overview' || $('#modalRoot').innerHTML) return;
      try {
        const fresh = await api('/api/overview');
        if (state.view === 'overview' && !$('#modalRoot').innerHTML) renderOverview(fresh);
      } catch {
        /* 静默失败 */
      }
    }, 8000);
  }
  async function refreshOverview() {
    const data = await api('/api/overview');
    renderOverview(data);
  }

  function feedItem(log) {
    const meta = ACTION_META[log.action];
    const tone = meta ? meta[1] : 'gray';
    const toneClass = tone === 'green' ? 'green' : tone === 'red' ? 'red' : tone === 'amber' ? 'amber' : tone === 'blue' ? 'blue' : '';
    const text = log.detail || (meta ? meta[0] : log.action);
    return `<div class="log-feed-item">
      <span class="log-time">${esc(fmtRelative(log.createdAt).replace('前', ''))}</span>
      <span class="log-dot ${toneClass}"></span>
      <div class="log-text"><b>${esc(actorLabel(log.actor))}</b> · ${esc(text)}</div>
    </div>`;
  }

  function renderOverview(data) {
    state.overview = data;
    const { stats, bot } = data;
    setModeChip(bot);
    setPending(stats.pendingUsers);

    const maxDay = Math.max(1, ...data.daily.map((d) => d.in + d.out));
    const chart = data.daily
      .map((d) => {
        const inH = d.in ? Math.max(6, Math.round((d.in / maxDay) * 100)) : 0;
        const outH = d.out ? Math.max(6, Math.round((d.out / maxDay) * 100)) : 0;
        return `<div class="chart-col" title="${esc(d.date)}：收到 ${d.in} 条 / 回复 ${d.out} 条">
          <div class="chart-bars">
            <div class="chart-bar in ${d.in ? '' : 'zero'}" style="height:${inH}%"></div>
            <div class="chart-bar out ${d.out ? '' : 'zero'}" style="height:${outH}%"></div>
          </div>
          <div class="chart-label">${esc(d.label)}</div>
        </div>`;
      })
      .join('');

    let botOrb = 'gray';
    let botTitle = '等待用户扫码开启';
    let botSub = '到「扫码接入」一键生成微信官方 ClawBot 二维码即可直连，无需公网地址';
    if (bot.mode === 'mock') {
      botOrb = 'blue';
      botTitle = `本地模拟通道运行中（${bot.connectedCount || 0} 人接入）`;
      botSub = '无需真实微信凭证，可在「扫码接入」与模拟器体验完整流程';
    } else if (bot.connectedCount > 0) {
      botOrb = 'green';
      botTitle = `${bot.connectedCount} 个用户 ClawBot 在线`;
      botSub = bot.expiredCount ? `另有 ${bot.expiredCount} 个用户凭证已失效，重新生成二维码扫码即可恢复` : '所有已连接用户共享你的 AI 服务，纯出站连接无需公网地址';
    } else if (bot.expiredCount > 0) {
      botOrb = 'red';
      botTitle = `${bot.expiredCount} 个用户凭证已失效`;
      botSub = '到「扫码接入」重新生成微信二维码让对方重扫即可恢复';
    }

    const recentUsers = data.recentUsers.length
      ? data.recentUsers
          .map(
            (u) => `<div class="mini-item clickable" data-user="${esc(u.id)}">
              <span class="avatar ${avatarClass(u.id)}">${esc(initialOf(u.displayName))}</span>
              <div class="mini-main"><div class="mini-title ellipsis">${esc(u.displayName)}</div><div class="mini-sub">${esc(sourceText(u))} · ${esc(fmtRelative(u.createdAt))}</div></div>
              ${statusPill(u.status)}
            </div>`
          )
          .join('')
      : `<div class="empty">${ICON.users}<b>还没有用户</b><span>去「扫码接入」生成微信官方二维码，自己或好友扫码确认后即可对话</span></div>`;

    const recentLogs = data.recentLogs.length
      ? data.recentLogs.map(feedItem).join('')
      : `<div class="empty">${ICON.shield}<b>暂无动态</b><span>用户扫码接入、审核与通道操作会显示在这里</span></div>`;
    const activityCard = `<div class="card card-pad">
          <div class="card-head"><div><h3 class="card-title">最新动态</h3><p class="card-desc">审核、扫码与通道事件</p></div><button class="btn sm ghost-primary" type="button" data-go="logs">全部日志 →</button></div>
          <div class="log-feed">${recentLogs}</div>
        </div>`;
    $('#view').innerHTML = `
      <div class="stat-grid">
        <div class="card stat-card">
          <div class="stat-top"><span class="stat-label">已授权用户</span><span class="stat-icon green">${ICON.users}</span></div>
          <div class="stat-value">${stats.activeUsers}</div>
          <div class="stat-sub">总用户 <strong>${stats.totalUsers}</strong> 人</div>
        </div>
        <div class="card stat-card">
          <div class="stat-top"><span class="stat-label">待审核</span><span class="stat-icon amber">${ICON.clock}</span></div>
          <div class="stat-value">${stats.pendingUsers}</div>
          <div class="stat-sub">${stats.pendingUsers > 0 ? '有新的访问申请等待处理' : '暂无待处理申请'}</div>
        </div>
        <div class="card stat-card">
          <div class="stat-top"><span class="stat-label">已移除权限</span><span class="stat-icon red">${ICON.ban}</span></div>
          <div class="stat-value">${stats.revokedUsers}</div>
          <div class="stat-sub">移除后消息会被立即拒绝</div>
        </div>
        <div class="card stat-card">
          <div class="stat-top"><span class="stat-label">今日消息</span><span class="stat-icon blue">${ICON.chat}</span></div>
          <div class="stat-value">${stats.todayMessages}</div>
          <div class="stat-sub">今日新增用户 <strong>${stats.todayNewUsers}</strong> · 在线通道 <strong>${bot.connectedCount || 0}</strong></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card card-pad">
          <div class="card-head">
            <div><h3 class="card-title">近 7 日消息趋势</h3><p class="card-desc">仅统计已通过鉴权的用户收到的消息与机器人的回复</p></div>
            <div class="chart-legend"><span><i class="legend-dot in"></i>收到消息</span><span><i class="legend-dot out"></i>机器人回复</span></div>
          </div>
          <div class="chart">${chart}</div>
        </div>
        <div class="card card-pad">
          <div class="card-head"><div><h3 class="card-title">微信 ClawBot 通道</h3><p class="card-desc">每人开启自己的 ClawBot，接入你的 AI 服务</p></div><span class="mode-chip ${bot.mode === 'mock' ? 'blue' : bot.connectedCount > 0 ? 'green' : bot.expiredCount > 0 ? 'red' : 'gray'}"><span class="dot"></span>${bot.mode === 'mock' ? '模拟模式' : bot.connectedCount > 0 ? `${bot.connectedCount} 在线` : bot.expiredCount > 0 ? `${bot.expiredCount} 失效` : '待接入'}</span></div>
          <div class="channel-mini">
            <div class="channel-state">
              <span class="channel-orb ${botOrb}">${ICON.chat}</span>
              <div><div class="channel-state-title">${esc(botTitle)}</div><div class="channel-state-sub">${esc(botSub)}</div></div>
            </div>
            <div class="kv">
              <div class="kv-row"><span class="kv-key">通道模式</span><span class="kv-val">${bot.mode === 'mock' ? '本地模拟（mock）' : '微信 ClawBot（iLink 直连）'}</span></div>
              <div class="kv-row"><span class="kv-key">已连接 / 失效</span><span class="kv-val">${bot.connectedCount || 0} / ${bot.expiredCount || 0}</span></div>
              <div class="kv-row"><span class="kv-key">网络要求</span><span class="kv-val">仅需本机联网，无需公网地址</span></div>
            </div>
            <div class="field-row">
              <button class="btn primary" style="flex:1" type="button" data-go="connect">${ICON.qr}生成微信开启二维码</button>
              <button class="btn" type="button" data-go="channel">通道详情</button>
            </div>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card card-pad">
          <div class="card-head"><div><h3 class="card-title">最近用户</h3><p class="card-desc">新用户会自动出现在这里</p></div><button class="btn sm ghost-primary" type="button" data-go="users">查看全部 →</button></div>
          <div class="mini-list">${recentUsers}</div>
        </div>
        ${activityCard}
      </div>
    `;

    $$('#view [data-go]').forEach((el) => el.addEventListener('click', () => switchView(el.dataset.go)));
    $$('#view [data-user]').forEach((el) => el.addEventListener('click', () => openUserModal(el.dataset.user)));
  }

  // ------------------------------------------------------------------ 用户管理
  async function loadUsers() {
    const searchWasFocused = document.activeElement && document.activeElement.id === 'userSearch';
    const params = new URLSearchParams({ status: state.users.filter, q: state.users.q });
    const data = await api(`/api/users?${params.toString()}`);
    state.users.items = data.items;
    state.users.counts = data.counts;
    setPending(data.counts.pending);
    renderUsers();
    if (searchWasFocused && $('#userSearch')) {
      const el = $('#userSearch');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }

  function userRow(u) {
    const actions = [];
    if (u.status === 'pending') {
      actions.push(`<button class="btn sm primary" data-act="approve" data-id="${esc(u.id)}">通过</button>`);
      actions.push(`<button class="btn sm ghost-danger" data-act="revoke" data-id="${esc(u.id)}">拒绝</button>`);
      actions.push(`<button class="btn sm ghost" data-act="view" data-id="${esc(u.id)}">详情</button>`);
    } else if (u.status === 'active') {
      actions.push(`<button class="btn sm ghost-danger" data-act="revoke" data-id="${esc(u.id)}">移除权限</button>`);
      actions.push(`<button class="btn sm ghost" data-act="view" data-id="${esc(u.id)}">详情</button>`);
    } else {
      actions.push(`<button class="btn sm ghost-primary" data-act="restore" data-id="${esc(u.id)}">恢复</button>`);
      actions.push(`<button class="btn sm ghost-danger" data-act="delete" data-id="${esc(u.id)}">删除</button>`);
      actions.push(`<button class="btn sm ghost" data-act="view" data-id="${esc(u.id)}">详情</button>`);
    }
    return `<tr>
      <td>
        <div class="user-cell">
          <span class="avatar ${avatarClass(u.id)}">${esc(initialOf(u.displayName))}</span>
          <div style="min-width:0">
            <div class="user-name ellipsis">${esc(u.displayName)}</div>
            <div class="user-id mono">${esc(u.id)}</div>
          </div>
        </div>
      </td>
      <td>${u.wechatUserId ? `<span class="mono">${esc(u.wechatUserId)}</span>` : '<span class="cell-muted">未绑定</span>'}</td>
      <td>${statusPill(u.status)}</td>
      <td>${channelPill(u.bot)}</td>
      <td>${esc(ROLE_LABEL[u.role] || u.role)}</td>
      <td>${esc(sourceText(u))}</td>
      <td class="cell-muted">${esc(fmtRelative(u.lastSeenAt || u.createdAt))}</td>
      <td>${u.messageCount}</td>
      <td><div class="cell-actions">${actions.join('')}</div></td>
    </tr>`;
  }

  function renderUsers() {
    const { items, counts, filter, q } = state.users;
    const tabs = [
      ['all', '全部', counts.total],
      ['active', '已授权', counts.active],
      ['pending', '待审核', counts.pending],
      ['revoked', '已移除', counts.revoked]
    ]
      .map(([key, label, count]) => `<button class="tab ${filter === key ? 'active' : ''}" type="button" data-filter="${key}">${label}<span class="tab-count">${count}</span></button>`)
      .join('');

    const tableBody = items.length
      ? items.map(userRow).join('')
      : '';
    const bodyHtml = items.length
      ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>用户</th><th>微信身份</th><th>权限状态</th><th>ClawBot 通道</th><th>角色</th><th>来源</th><th>最近活跃</th><th>消息</th><th style="text-align:right">操作</th></tr></thead>
          <tbody>${tableBody}</tbody>
        </table></div>`
      : `<div class="empty">${ICON.users}<b>${q ? '没有匹配的用户' : filter === 'pending' ? '没有待审核的申请' : '暂无用户'}</b><span>${q ? '换个关键词试试' : '去「扫码接入」生成一个微信官方二维码，扫码确认开启 ClawBot 后就会出现在这里'}</span></div>`;

    $('#view').innerHTML = `
      <div class="card card-pad">
        <div class="toolbar">
          <div class="tabs">${tabs}</div>
          <div class="field-row">
            <div class="search-box">${ICON.search}<input class="input" id="userSearch" placeholder="搜索昵称 / 微信 ID / 备注" value="${esc(q)}"></div>
            <button class="btn sm" type="button" id="userRefresh">${ICON.refresh}刷新</button>
          </div>
        </div>
        ${bodyHtml}
        <div class="pager"><span>共 ${items.length} 条记录</span><span>移除权限后，用户下一条消息会被立即拒绝</span></div>
      </div>
    `;

    $$('#view [data-filter]').forEach((el) =>
      el.addEventListener('click', () => {
        state.users.filter = el.dataset.filter;
        loadUsers().catch((err) => toast(err.message, 'err'));
      })
    );
    const search = $('#userSearch');
    let searchTimer = null;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.users.q = search.value.trim();
        loadUsers().catch((err) => toast(err.message, 'err'));
      }, 260);
    });
    $('#userRefresh').addEventListener('click', () => loadUsers().catch((err) => toast(err.message, 'err')));
    $$('#view [data-act]').forEach((el) =>
      el.addEventListener('click', () => {
        const user = state.users.items.find((u) => u.id === el.dataset.id);
        if (user) handleUserAction(el.dataset.act, user);
      })
    );
  }

  async function handleUserAction(act, user) {
    try {
      if (act === 'view') return openUserModal(user.id);
      if (act === 'approve') {
        const res = await api(`/api/users/${user.id}/approve`, { method: 'POST' });
        toast(res.notified ? `已通过「${user.displayName}」的申请，并已通知用户` : `已通过「${user.displayName}」的申请`);
        return reloadCurrentView();
      }
      if (act === 'revoke') {
        const isPending = user.status === 'pending';
        return openConfirm({
          title: isPending ? '拒绝该访问申请？' : `移除「${user.displayName}」的访问权限？`,
          desc: isPending
            ? '拒绝后，该用户发送的消息会被直接拒绝；之后仍可在「已移除」列表中恢复。'
            : '移除后立即生效：该用户后续发送给机器人的消息会被直接拒绝，不再进入业务机器人。之后可随时恢复权限。',
          inputLabel: isPending ? '拒绝原因（可选）' : '移除原因（可选）',
          inputPlaceholder: isPending ? '例如：不符合使用范围' : '例如：服务到期 / 违反使用规范',
          confirmText: isPending ? '确认拒绝' : '确认移除权限',
          danger: true,
          onConfirm: async (reason) => {
            const res = await api(`/api/users/${user.id}/revoke`, { method: 'POST', body: { reason } });
            closeModal();
            toast(res.notified ? `已移除「${user.displayName}」的访问权限，并已通知对方` : `已移除「${user.displayName}」的访问权限`);
            if (state.view === 'channel' || state.view === 'connect') await loadOverviewSilent();
            await reloadCurrentView();
          }
        });
      }
      if (act === 'restore') {
        const res = await api(`/api/users/${user.id}/restore`, { method: 'POST' });
        toast(res.notified ? `已恢复「${user.displayName}」的访问权限，并已通知对方` : `已恢复「${user.displayName}」的访问权限`);
        return reloadCurrentView();
      }
      if (act === 'delete') {
        return openConfirm({
          title: `删除用户「${user.displayName}」？`,
          desc: '将同时删除该用户的会话记录，操作不可恢复。若只是暂时停止服务，请使用「移除权限」。',
          confirmText: '确认删除',
          danger: true,
          onConfirm: async () => {
            await api(`/api/users/${user.id}`, { method: 'DELETE' });
            closeModal();
            toast('用户记录已删除');
            await reloadCurrentView();
          }
        });
      }
    } catch (err) {
      toast(err.message || '操作失败', 'err');
    }
  }

  async function loadOverviewSilent() {
    try {
      const data = await api('/api/overview');
      setModeChip(data.bot);
      setPending(data.stats.pendingUsers);
    } catch {
      /* ignore */
    }
  }

  function transcriptHtml(messages) {
    if (!messages.length) return `<div class="transcript-empty">还没有会话记录</div>`;
    return messages
      .map((m) => {
        if (m.direction === 'system') {
          return `<div class="sim-msg system"><div class="sim-bubble">${esc(m.content)}</div></div>`;
        }
        const isIn = m.direction === 'in';
        return `<div class="sim-msg ${isIn ? 'user' : ''}">
          <span class="sim-avatar">${isIn ? '微' : '机'}</span>
          <div><div class="sim-bubble">${esc(m.content)}</div><div class="outcome-chip">${esc(fmtTime(m.createdAt))}</div></div>
        </div>`;
      })
      .join('');
  }

  async function openUserModal(id) {
    let data;
    try {
      data = await api(`/api/users/${id}`);
    } catch (err) {
      return toast(err.message, 'err');
    }
    renderUserModal(data);
  }

  function renderUserModal(data) {
    const { user: u, bot, messages } = data;
    const footActions = [];
    if (u.status === 'pending') {
      footActions.push(`<button class="btn primary" type="button" data-modal-act="approve">通过申请</button>`);
      footActions.push(`<button class="btn ghost-danger" type="button" data-modal-act="revoke">拒绝</button>`);
    } else if (u.status === 'active') {
      footActions.push(`<button class="btn danger" type="button" data-modal-act="revoke">移除访问权限</button>`);
    } else {
      footActions.push(`<button class="btn primary" type="button" data-modal-act="restore">恢复权限</button>`);
      footActions.push(`<button class="btn ghost-danger" type="button" data-modal-act="delete">删除记录</button>`);
    }
    if (bot && (bot.status === 'connected' || bot.status === 'expired')) {
      footActions.push(`<button class="btn ghost-danger" type="button" data-modal-act="disconnect">断开微信通道</button>`);
    }

    openModal(`
      ${modalHead(u.displayName, `用户编号 ${u.id}`)}
      <div class="modal-body">
        <div class="profile-grid">
          <div class="profile-item"><div class="k">权限状态</div><div class="v">${statusPill(u.status)}</div></div>
          <div class="profile-item"><div class="k">ClawBot 通道</div><div class="v">${channelPill(bot)}</div></div>
          <div class="profile-item"><div class="k">微信身份</div><div class="v mono">${u.wechatUserId ? esc(u.wechatUserId) : '未绑定'}</div></div>
          <div class="profile-item"><div class="k">机器人 ID</div><div class="v mono">${bot?.ilinkBotId ? esc(bot.ilinkBotId) : '—'}</div></div>
          <div class="profile-item"><div class="k">来源</div><div class="v">${esc(sourceText(u))}</div></div>
          <div class="profile-item"><div class="k">最近轮询</div><div class="v">${esc(bot?.lastPollAt ? fmtRelative(bot.lastPollAt) : '—')}</div></div>
          <div class="profile-item"><div class="k">首次接入</div><div class="v">${esc(fmtTime(u.createdAt))}</div></div>
          <div class="profile-item"><div class="k">累计业务消息</div><div class="v">${u.messageCount} 条</div></div>
          ${bot?.lastError ? `<div class="profile-item" style="grid-column:1/-1"><div class="k">通道异常</div><div class="v" style="color:var(--red)">${esc(bot.lastError)}</div></div>` : ''}
        </div>

        <div>
          <div class="section-label">资料设置</div>
          <form id="userForm" class="stack" style="gap:10px">
            <div class="field-row" style="align-items:flex-start">
              <div class="field" style="flex:1.2"><label class="field-label" for="uName">显示昵称</label><input id="uName" class="input" maxlength="40" value="${esc(u.displayName)}"></div>
              <div class="field" style="flex:.8"><label class="field-label" for="uRole">角色</label><select id="uRole" class="select">${['member', 'vip', 'staff'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select></div>
            </div>
            <div class="field"><label class="field-label" for="uNote">备注</label><input id="uNote" class="input" maxlength="200" placeholder="例如：XX 公司 · 运营部" value="${esc(u.note)}"></div>
            <div class="field-row" style="justify-content:flex-end"><button class="btn sm" type="submit" id="uSave">保存资料</button></div>
          </form>
        </div>

        <div>
          <div class="section-label">会话记录 <span class="muted" style="font-weight:400">（最近 ${messages.length} 条）</span></div>
          <div class="transcript">${transcriptHtml(messages)}</div>
        </div>
      </div>
      <div class="modal-foot split">
        <div class="field-row" style="gap:6px;flex-wrap:wrap">${footActions.join('')}</div>
        <button class="btn" type="button" data-close-modal>关闭</button>
      </div>
    `);

    const transcript = $('.transcript');
    if (transcript) transcript.scrollTop = transcript.scrollHeight;

    $('#userForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#uSave');
      btn.disabled = true;
      try {
        await api(`/api/users/${u.id}`, {
          method: 'PATCH',
          body: { displayName: $('#uName').value.trim(), role: $('#uRole').value, note: $('#uNote').value.trim() }
        });
        toast('资料已保存');
        await Promise.all([loadUsers().catch(() => {}), openUserModal(u.id)]);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
      }
    });

    $$('#modalRoot [data-modal-act]').forEach((el) =>
      el.addEventListener('click', async () => {
        const act = el.dataset.modalAct;
        if (act === 'revoke' || act === 'delete') {
          closeModal();
          return handleUserAction(act, u);
        }
        try {
          if (act === 'approve') {
            const res = await api(`/api/users/${u.id}/approve`, { method: 'POST' });
            toast(res.notified ? `已通过申请，并已通知「${u.displayName}」` : '已通过申请');
          } else if (act === 'restore') {
            const res = await api(`/api/users/${u.id}/restore`, { method: 'POST' });
            toast(res.notified ? `已恢复权限，并已通知「${u.displayName}」` : '已恢复访问权限');
          } else if (act === 'disconnect') {
            await api(`/api/users/${u.id}/disconnect`, { method: 'POST' });
            toast(`已断开「${u.displayName}」的微信 ClawBot 连接`);
          }
          closeModal();
          await reloadCurrentView();
        } catch (err) {
          toast(err.message, 'err');
        }
      })
    );
  }

  // ------------------------------------------------------------------ 扫码接入（直连微信官方 ClawBot 二维码，零公网依赖）
  const SESSION_STATUS_META = {
    loading: ['获取二维码中…', 'blue'],
    waiting: ['等待微信扫码', 'green'],
    scaned: ['已扫码，待确认', 'blue'],
    need_verifycode: ['需要验证码', 'amber'],
    confirmed: ['已接入', 'green'],
    expired: ['已超时失效', 'red'],
    blocked: ['验证失败', 'red'],
    already_bound: ['已绑定', 'amber'],
    rejected: ['接入被拒', 'red'],
    cancelled: ['已取消', 'gray'],
    error: ['获取失败', 'red']
  };

  function isLiveSession(s) {
    if (!s) return false;
    if (['loading', 'waiting', 'scaned', 'need_verifycode'].includes(s.status)) return true;
    return s.status === 'confirmed' && s.userStatus === 'pending';
  }

  function fmtCountdown(expiresAt) {
    if (!expiresAt) return '';
    const sec = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${pad(m)}:${pad(s)}`;
  }

  function sessionStatusPill(s) {
    if (s.status === 'confirmed' && s.userStatus === 'pending') {
      return '<span class="pill amber">已连接 · 待审核</span>';
    }
    const [label, tone] = SESSION_STATUS_META[s.status] || [s.status, 'gray'];
    return `<span class="pill ${tone}">${esc(label)}</span>`;
  }

  async function copyImageDataUrl(dataUrl) {
    try {
      if (navigator.clipboard && typeof ClipboardItem === 'function') {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        toast('二维码图片已复制，可直接粘贴到微信发送给对方');
        return;
      }
    } catch {
      /* 浏览器未授予图片剪贴板权限时回退下载 */
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `kaiqu-wechat-qr-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('当前浏览器不支持直接复制图片，已为你下载 PNG 二维码');
  }

  async function loadConnectView() {
    const data = await api('/api/connect/sessions');
    state.connect.mode = data.mode || 'ilink';
    state.connect.sessions = data.items || [];
    if (!state.connect.sessions.some((s) => s.sessionId === state.connect.activeId)) {
      state.connect.activeId = state.connect.sessions[0]?.sessionId || null;
    }
    renderConnectShell();
    renderConnectBody(true);
    syncConnectTimers();
  }

  function renderConnectShell() {
    const isMock = state.connect.mode === 'mock';
    $('#view').innerHTML = `
      <div class="card card-pad">
        <div class="card-head">
          <div>
            <h3 class="card-title">一键生成微信官方 ClawBot 二维码</h3>
            <p class="card-desc">直接向微信申请一次性官方开启码（约 5 分钟有效），<b>无需公网 IP 或域名</b>——自己扫码、同事当面扫屏幕、或把二维码发到微信让对方长按识别即可一步接入你的 AI 服务。</p>
          </div>
          <span class="pill ${isMock ? 'blue' : 'green'}">${isMock ? '本地模拟模式' : '直连微信 iLink'}</span>
        </div>
        <form id="connectCreateForm" class="connect-create">
          <div class="field">
            <label class="field-label" for="connectLabel">给谁用 / 备注昵称（可选）</label>
            <input id="connectLabel" class="input" maxlength="40" placeholder="例如：我自己 / 张三 / 客户 A（扫码后自动作为对方昵称）">
          </div>
          <div class="field">
            <span class="field-label">准入方式</span>
            <div class="switch-line"><label class="switch"><input type="checkbox" id="connectAuto" checked><span></span></label><span>扫码后自动通过</span></div>
          </div>
          <div class="field">
            <button class="btn primary lg" type="submit" id="connectCreateBtn">${ICON.qr}生成微信开启二维码</button>
          </div>
        </form>
        <p class="field-hint" style="margin:10px 0 0">每张二维码供 1 位微信用户开启自己的 ClawBot；拉多人只需再点一次生成即可，超时后页面会自动报错并提示重新生成。</p>
      </div>
      <div id="connectBody" class="stack"></div>
    `;

    $('#connectCreateForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await createDirectQr({
        label: $('#connectLabel').value.trim(),
        autoApprove: $('#connectAuto').checked,
        clearInput: true
      });
    });
  }

  async function createDirectQr({ label = '', autoApprove = true, replaceSessionId = null, clearInput = false } = {}) {
    const btn = $('#connectCreateBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在向微信获取二维码…';
    }
    try {
      if (replaceSessionId) {
        await api(`/api/connect/sessions/${encodeURIComponent(replaceSessionId)}/cancel`, { method: 'POST' }).catch(() => {});
      }
      const res = await api('/api/connect/qr', {
        method: 'POST',
        body: { label, autoApprove }
      });
      if (clearInput && $('#connectLabel')) $('#connectLabel').value = '';
      const created = res.session;
      const listRes = await api('/api/connect/sessions');
      state.connect.mode = listRes.mode || state.connect.mode;
      state.connect.sessions = listRes.items || [created];
      state.connect.activeId = created.sessionId;
      renderConnectBody(true);
      syncConnectTimers();
      if (created.status === 'error') {
        toast(created.error || '获取二维码失败，请重试', 'err');
      } else {
        toast(state.connect.mode === 'mock' ? '已创建模拟接入会话' : '微信开启二维码已生成，请使用微信扫码');
      }
    } catch (err) {
      toast(err.message || '生成二维码失败', 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${ICON.qr}生成微信开启二维码`;
      }
    }
  }

  function renderConnectBody(force = false) {
    const root = $('#connectBody');
    if (!root) return;
    const sessions = state.connect.sessions || [];
    const active = sessions.find((s) => s.sessionId === state.connect.activeId) || sessions[0] || null;
    if (active) state.connect.activeId = active.sessionId;

    const renderKey = JSON.stringify({
      activeId: state.connect.activeId,
      mode: state.connect.mode,
      list: sessions.map((s) => [s.sessionId, s.status, s.userStatus, s.error, s.needVerifyCode, s.userDisplayName])
    });
    if (!force && renderKey === state.connect.lastRenderKey) {
      updateConnectCountdown();
      return;
    }
    // 正在输入验证码或模拟微信 ID 时，状态没变不打断输入
    const activeEl = document.activeElement;
    if (!force && activeEl && (activeEl.id === 'connectVerifyInput' || activeEl.id === 'connectMockWx')) {
      return;
    }
    state.connect.lastRenderKey = renderKey;

    if (!active) {
      root.innerHTML = `<div class="card card-pad"><div class="empty">${ICON.qr}<b>点击上方「生成微信开启二维码」立即开始</b><span>程序直接连接微信获取官方二维码，不需要部署公网服务器，不需要配置任何本地链接。</span></div></div>`;
      return;
    }

    const s = active;
    const isFailed = ['expired', 'error', 'blocked', 'rejected', 'already_bound', 'cancelled'].includes(s.status);
    const isWaiting = s.status === 'waiting' || s.status === 'scaned' || s.status === 'loading';
    const isVerify = s.status === 'need_verifycode';
    const isConfirmed = s.status === 'confirmed';
    const isPendingApproval = isConfirmed && s.userStatus === 'pending';
    const titleText = s.label ? `「${s.label}」的微信开启二维码` : '微信 ClawBot 开启二维码';

    let leftHtml = '';
    if (s.mode === 'mock' && isWaiting) {
      leftHtml = `<div class="connect-qr-state"><div class="connect-qr-placeholder">${ICON.chat}<b>本地模拟会话</b><span>点击右侧按钮模拟微信确认开启</span></div></div>`;
    } else if (isConfirmed) {
      leftHtml = `<div class="connect-qr-state"><div class="connect-qr-placeholder ${isPendingApproval ? 'amber' : 'green'}">${isPendingApproval ? ICON.clock : ICON.check}<b>${isPendingApproval ? '已扫码 · 等待审核' : '开启成功'}</b><span>${esc(s.userDisplayName || '用户已连接')}</span></div></div>`;
    } else if (s.qrDataUrl && !isFailed) {
      leftHtml = `<div class="connect-qr-state ${isVerify ? 'dim' : ''}">
        <img src="${s.qrDataUrl}" alt="微信 ClawBot 开启二维码">
        ${isVerify ? '<div class="login-qr-overlay">请在右侧输入手机验证码</div>' : ''}
      </div>`;
    } else {
      leftHtml = `<div class="connect-qr-state"><div class="connect-qr-placeholder ${s.status === 'cancelled' ? '' : 'red'}">${s.status === 'expired' ? ICON.clock : ICON.ban}<b>${esc((SESSION_STATUS_META[s.status] || ['已失效'])[0])}</b><span>点击右侧「重新生成二维码」获取新码</span></div></div>`;
    }

    let statusLine = '';
    if (s.status === 'waiting') {
      statusLine = `<div class="login-status" style="color:var(--brand-ink)"><span class="dot pulse" style="background:var(--brand)"></span>等待微信扫码开启 <span class="connect-countdown" id="connectCountdown" data-expires="${s.expiresAt}">${esc(fmtCountdown(s.expiresAt))}</span></div>`;
    } else if (s.status === 'scaned') {
      statusLine = `<div class="login-status" style="color:var(--blue)"><span class="dot pulse" style="background:var(--blue)"></span>已扫码，请在手机微信上点击「确认开启」… <span class="connect-countdown" id="connectCountdown" data-expires="${s.expiresAt}">${esc(fmtCountdown(s.expiresAt))}</span></div>`;
    } else if (isVerify) {
      statusLine = `<div class="login-status" style="color:var(--amber)"><span class="dot pulse" style="background:#f59e0b"></span>微信安全验证：请输入手机上显示的数字验证码</div>`;
    } else if (isConfirmed && !isPendingApproval) {
      statusLine = `<div class="info-strip green">${ICON.check}<span><b>${s.outcome === 'reconnected' ? '重新连接成功！' : '开启成功！'}</b>「${esc(s.userDisplayName || '该用户')}」已连入你的 AI 服务，现在打开微信里的<b>「微信 ClawBot」</b>直接发消息即可对话。</span></div>`;
    } else if (isPendingApproval) {
      statusLine = `<div class="info-strip amber">${ICON.clock}<span><b>已连接，等待管理员审核</b>：「${esc(s.userDisplayName || '该用户')}」已扫码登记，通过审核后即可开始使用。</span></div>`;
    } else if (s.status === 'expired') {
      statusLine = `<div class="login-error"><b>二维码已超时失效：</b>${esc(s.error || '本次扫码已超过有效期，请重新生成二维码并再次扫码。')}</div>`;
    } else if (isFailed) {
      statusLine = `<div class="login-error"><b>${esc((SESSION_STATUS_META[s.status] || ['开启失败'])[0])}：</b>${esc(s.error || '未能完成接入，请重新生成二维码再试。')}</div>`;
    }

    let extraBody = '';
    if (isVerify) {
      extraBody = `<form id="connectVerifyForm" class="login-verify">
        <input id="connectVerifyInput" class="input mono" inputmode="numeric" maxlength="8" placeholder="输入 4–8 位验证码" required>
        <button class="btn primary" type="submit" id="connectVerifyBtn">提交验证</button>
      </form>${s.error ? `<div class="login-error">${esc(s.error)}</div>` : ''}`;
    } else if (s.mode === 'mock' && isWaiting) {
      extraBody = `<form id="connectMockForm" class="field-row" style="max-width:420px">
        <input id="connectMockWx" class="input mono" maxlength="64" value="wx_${esc(s.sessionId.slice(-6))}" placeholder="模拟微信用户 ID">
        <button class="btn primary" type="submit" id="connectMockBtn">模拟微信确认开启</button>
      </form>`;
    } else if (isWaiting && s.mode === 'ilink') {
      extraBody = `<ol>
        <li><b>自己或当面扫码</b>：直接用手机微信「扫一扫」左侧二维码，在微信中点击确认开启。</li>
        <li><b>发给远程微信好友</b>：点下方「复制二维码图片」或「复制微信链接」发到微信里，对方长按识别或点开即可一步开启。</li>
        <li>本码为一次性微信官方码，约 5 分钟有效；超时会直接报错，点「重新生成二维码」即可。</li>
      </ol>`;
    }

    const actions = [];
    if (isWaiting || isVerify) {
      if (s.qrDataUrl) {
        actions.push(`<button class="btn primary" type="button" id="actCopyImg">复制二维码图片</button>`);
        actions.push(`<a class="btn" href="${s.qrDataUrl}" download="kaiqu-wechat-qr-${esc(s.sessionId)}.png">下载图片</a>`);
      }
      if (s.qrUrl) {
        actions.push(`<button class="btn" type="button" id="actCopyWechatUrl">复制微信链接</button>`);
      }
      actions.push(`<button class="btn" type="button" id="actRegenerate">${ICON.refresh}重新生成</button>`);
      actions.push(`<button class="btn ghost-danger" type="button" id="actCancel">取消</button>`);
    } else if (isPendingApproval && s.userId) {
      actions.push(`<button class="btn primary" type="button" id="actApproveNow">${ICON.check}立即通过审核</button>`);
      actions.push(`<button class="btn" type="button" id="actViewUser">查看用户</button>`);
      actions.push(`<button class="btn" type="button" id="actNewNext">${ICON.plus}再生成一个二维码</button>`);
    } else if (isConfirmed) {
      if (s.userId) actions.push(`<button class="btn" type="button" id="actViewUser">查看该用户</button>`);
      actions.push(`<button class="btn primary" type="button" id="actNewNext">${ICON.plus}再生成一个（拉下一个人）</button>`);
    } else {
      actions.push(`<button class="btn primary" type="button" id="actRegenerate">${ICON.refresh}重新生成二维码</button>`);
    }

    const historyHtml =
      sessions.length > 1
        ? `<div class="card card-pad">
            <div class="card-head">
              <div><h3 class="card-title">近期扫码记录</h3><p class="card-desc">支持同时生成多张二维码给不同同事，点击卡片切换查看状态。</p></div>
              <span class="pill gray">${sessions.length} 条</span>
            </div>
            <div class="connect-history">
              ${sessions
                .map(
                  (item) => `<button type="button" class="connect-item ${item.sessionId === s.sessionId ? 'active' : ''}" data-pick-session="${esc(item.sessionId)}">
                    <div style="min-width:0">
                      <div class="ellipsis" style="font-weight:600;font-size:13.5px">${esc(item.userDisplayName || item.label || '微信开启二维码')}</div>
                      <div class="cell-muted">${esc(fmtRelative(item.createdAt))} · ${item.autoApprove ? '自动通过' : '人工审核'}</div>
                    </div>
                    ${sessionStatusPill(item)}
                  </button>`
                )
                .join('')}
            </div>
          </div>`
        : '';

    root.innerHTML = `
      <div class="card card-pad">
        <div class="card-head">
          <div class="field-row" style="flex-wrap:wrap;gap:8px">
            <h3 class="card-title">${esc(titleText)}</h3>
            ${sessionStatusPill(s)}
            <span class="pill gray">${s.autoApprove ? '自动通过' : '人工审核'}</span>
          </div>
          <span class="cell-muted">创建于 ${esc(fmtTime(s.createdAt, true))}</span>
        </div>
        <div class="login-panel">
          ${leftHtml}
          <div class="login-steps">
            ${statusLine}
            ${extraBody}
            <div class="field-row" style="flex-wrap:wrap;gap:8px;margin-top:4px">${actions.join('')}</div>
          </div>
        </div>
      </div>
      ${historyHtml}
    `;

    $('#actCopyImg')?.addEventListener('click', () => copyImageDataUrl(s.qrDataUrl));
    $('#actCopyWechatUrl')?.addEventListener('click', () => copyText(s.qrUrl));
    $('#actRegenerate')?.addEventListener('click', () =>
      createDirectQr({
        label: s.label,
        autoApprove: s.autoApprove,
        replaceSessionId: isWaiting || isVerify ? s.sessionId : null
      })
    );
    $('#actNewNext')?.addEventListener('click', () =>
      createDirectQr({ label: $('#connectLabel')?.value.trim() || '', autoApprove: $('#connectAuto')?.checked ?? true, clearInput: true })
    );
    $('#actCancel')?.addEventListener('click', async () => {
      try {
        await api(`/api/connect/sessions/${encodeURIComponent(s.sessionId)}/cancel`, { method: 'POST' });
        toast('已取消该二维码');
        await pollConnectSessions(true);
      } catch (err) {
        toast(err.message || '取消失败', 'err');
      }
    });
    $('#actViewUser')?.addEventListener('click', () => s.userId && openUserModal(s.userId));
    $('#actApproveNow')?.addEventListener('click', async () => {
      try {
        await api(`/api/users/${encodeURIComponent(s.userId)}/approve`, { method: 'POST' });
        toast('已通过审核，该用户可立即在微信中对话');
        await pollConnectSessions(true);
        await loadOverviewSilent();
      } catch (err) {
        toast(err.message || '操作失败', 'err');
      }
    });
    $('#connectVerifyForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = ($('#connectVerifyInput')?.value || '').trim();
      if (!/^[0-9]{4,8}$/.test(code)) return toast('请输入 4–8 位数字验证码', 'warn');
      const btn = $('#connectVerifyBtn');
      if (btn) btn.disabled = true;
      try {
        await api(`/api/connect/sessions/${encodeURIComponent(s.sessionId)}/verify`, { method: 'POST', body: { code } });
        toast('验证码已提交，等待微信确认…');
        await pollConnectSessions(true);
      } catch (err) {
        toast(err.message || '提交失败', 'err');
        if (btn) btn.disabled = false;
      }
    });
    $('#connectMockForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const wxId = ($('#connectMockWx')?.value || '').trim();
      const btn = $('#connectMockBtn');
      if (btn) btn.disabled = true;
      try {
        await api(`/api/connect/sessions/${encodeURIComponent(s.sessionId)}/mock-confirm`, {
          method: 'POST',
          body: { wechatUserId: wxId }
        });
        toast('模拟微信开启成功');
        await pollConnectSessions(true);
        await loadOverviewSilent();
      } catch (err) {
        toast(err.message || '操作失败', 'err');
        if (btn) btn.disabled = false;
      }
    });
    $$('[data-pick-session]', root).forEach((el) =>
      el.addEventListener('click', () => {
        state.connect.activeId = el.dataset.pickSession;
        renderConnectBody(true);
      })
    );
    updateConnectCountdown();
  }

  function updateConnectCountdown() {
    const el = $('#connectCountdown');
    if (!el) return;
    const expires = Number(el.dataset.expires || 0);
    if (!expires) return;
    const sec = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
    el.textContent = fmtCountdown(expires);
    el.classList.toggle('urgent', sec <= 60);
    if (sec === 0) pollConnectSessions(false);
  }

  async function pollConnectSessions(force = false) {
    if (state.view !== 'connect') return;
    try {
      const prevMap = new Map((state.connect.sessions || []).map((s) => [s.sessionId, s.status]));
      const data = await api('/api/connect/sessions');
      state.connect.mode = data.mode || state.connect.mode;
      state.connect.sessions = data.items || [];
      for (const s of state.connect.sessions) {
        const prev = prevMap.get(s.sessionId);
        if (prev && prev !== s.status) {
          if (s.status === 'confirmed') {
            toast(`扫码成功！${s.userDisplayName || '新用户'} 已连接微信 ClawBot`);
            loadOverviewSilent();
          } else if (s.status === 'expired') {
            toast('二维码已超时失效，请重新生成并再次扫码', 'warn');
          } else if (s.status === 'rejected' || s.status === 'error' || s.status === 'blocked') {
            toast(s.error || '扫码接入未完成', 'err');
          }
        }
      }
      renderConnectBody(force);
      syncConnectTimers();
    } catch {
      /* 静默重试 */
    }
  }

  function syncConnectTimers() {
    const hasLive = (state.connect.sessions || []).some(isLiveSession);
    if (!hasLive || state.view !== 'connect') {
      if (state.connect.pollTimer) {
        clearInterval(state.connect.pollTimer);
        state.connect.pollTimer = null;
      }
      if (state.connect.tickTimer) {
        clearInterval(state.connect.tickTimer);
        state.connect.tickTimer = null;
      }
      return;
    }
    if (!state.connect.pollTimer) {
      state.connect.pollTimer = setInterval(() => pollConnectSessions(false), 1500);
    }
    if (!state.connect.tickTimer) {
      state.connect.tickTimer = setInterval(updateConnectCountdown, 1000);
    }
  }

  // ------------------------------------------------------------------ 业务智能体
  const AGENT_RUNTIME_HINT = {
    'claude-code':
      '<span><b>Claude Code</b>：调用本机已登录的 <code>claude</code> CLI。指定<b>默认项目目录</b>后自动加载该项目的 <code>CLAUDE.md</code> 与 <code>.claude/agents</code>，默认只读项目文件；也可指定项目内或全局的 <b>Agent</b> 与角色指令。</span>',
    codex:
      '<span><b>Codex</b>：调用本机 <code>codex exec</code>。指定<b>默认项目目录</b>后自动加载该项目的 <code>AGENTS.md</code>，默认 <code>read-only</code> 只读沙箱；也可指定 <code>~/.codex/config.toml</code> 中的 <b>Profile</b> 与角色指令。</span>',
    workbuddy:
      '<span><b>WorkBuddy</b>：调用本机 WorkBuddy Code CLI（<code>codebuddy -p</code>），支持指定<b>默认项目目录</b>、<b>Agent</b> 与角色指令，默认不传 <code>-y</code> 防止未授权改动。</span>',
    custom:
      '<span><b>自定义命令 / 脚本</b>：执行你写好的业务 Agent。消息作为参数传入（支持 <code>{prompt}</code>），身份、会话、项目目录与角色指令通过 <code>CLAW_*</code> 环境变量传入，stdout 输出回复。</span>'
  };
  const AGENT_RUNTIME_BIN = { 'claude-code': 'claude', codex: 'codex', workbuddy: 'codebuddy', custom: '' };

  async function loadAgents() {
    const [data, disc] = await Promise.all([api('/api/agents'), api('/api/agents/discover').catch(() => null)]);
    state.agents = data.items;
    if (disc) state.discovery = disc;
    renderAgents();
  }

  function baseName(p) {
    const s = String(p || '').replace(/[\\/]+$/, '');
    const parts = s.split(/[\\/]/);
    return parts[parts.length - 1] || s;
  }

  function agentCardHtml(a) {
    const isHttp = a.type === 'http';
    const pills = [];
    if (!a.enabled) pills.push('<span class="pill gray">已停用</span>');
    else if (a.isDefault) pills.push('<span class="pill green">默认</span>');
    if (a.type === 'cli' && a.config?.projectDir) {
      pills.push(`<span class="pill blue" title="${esc(a.config.projectDir)}">📁 ${esc(baseName(a.config.projectDir))}</span>`);
    }
    if (a.type === 'cli' && a.config?.agentName) {
      pills.push(`<span class="pill gray">@${esc(a.config.agentName)}</span>`);
    }
    if (a.type === 'cli' && !a.ready) pills.push('<span class="pill amber">待检查</span>');
    return `<div class="agent-card card ${a.enabled ? '' : 'off'}">
      <div class="agent-top">
        <span class="agent-orb ${isHttp ? 'http' : 'cli'}">${isHttp ? ICON.link : ICON.robot}</span>
        <div style="flex:1;min-width:0">
          <div class="agent-name-row"><h4 class="agent-name ellipsis">${esc(a.name)}</h4>${pills.join('')}</div>
          <div class="agent-type">${esc(a.runtimeLabel)}</div>
        </div>
      </div>
      <p class="agent-desc">${a.description ? esc(a.description) : '<span class="muted">暂无简介</span>'}</p>
      <div class="agent-target mono" title="${esc(a.config?.projectDir ? `${a.target} (${a.config.projectDir})` : a.target)}">${esc(a.target)}</div>
      ${a.ready ? '' : `<div class="info-strip amber" style="font-size:12px">${ICON.info}<span>${esc(a.readyReason || '当前环境不可用')}</span></div>`}
      <div class="agent-actions">
        <button class="btn sm" type="button" data-agent-act="test" data-id="${esc(a.id)}">测试</button>
        <button class="btn sm" type="button" data-agent-act="edit" data-id="${esc(a.id)}">编辑</button>
        <button class="btn sm" type="button" data-agent-act="default" data-id="${esc(a.id)}" ${!a.enabled || a.isDefault ? 'disabled' : ''}>设为默认</button>
        <button class="btn sm ghost" type="button" data-agent-act="toggle" data-id="${esc(a.id)}">${a.enabled ? '停用' : '启用'}</button>
        <button class="btn sm ghost-danger" type="button" data-agent-act="delete" data-id="${esc(a.id)}">删除</button>
      </div>
    </div>`;
  }

  function renderDiscoverStrip() {
    const tools = state.discovery?.tools || [];
    if (!tools.length) return '';
    return `<div class="card card-pad">
      <div class="card-head">
        <div><h3 class="card-title">一键接入本机 AI 工具</h3><p class="card-desc">自动检测本机已安装的 Claude Code / Codex / WorkBuddy，点击即可选择默认项目目录与 Agent。</p></div>
      </div>
      <div class="tool-strip">
        ${tools
          .map(
            (t) => `<div class="tool-card ${t.installed ? 'ready' : ''}">
              <div class="tool-meta">
                <div class="tool-name">${esc(t.label)} ${t.installed ? '<span class="pill green">已就绪</span>' : '<span class="pill gray">未检测到</span>'}</div>
                <div class="tool-path mono" title="${esc(t.path || '')}">${t.installed ? esc(t.path) : `未找到 ${esc(t.bin)} 命令`}</div>
              </div>
              <button class="btn sm ${t.installed ? 'primary' : ''}" type="button" data-quick-runtime="${esc(t.runtime)}">${t.installed ? '一键接入' : '手动配置'}</button>
            </div>`
          )
          .join('')}
      </div>
    </div>`;
  }

  function renderAgents() {
    const items = state.agents;
    const cards = items.length
      ? items.map(agentCardHtml).join('')
      : `<div class="card card-pad" style="grid-column:1/-1"><div class="empty">${ICON.robot}<b>还没有接入 AI 助手</b><span>点击上方「一键接入」选择 Claude Code / Codex 并指定你的项目目录，或接入自己的 HTTP 接口。配置启用后即刻接管所有用户对话。</span><div class="field-row" style="margin-top:8px;flex-wrap:wrap;justify-content:center"><button class="btn primary" type="button" data-quick="cli">${ICON.plus}接入本机 AI 工具</button><button class="btn" type="button" data-quick="http">${ICON.plus}接入 HTTP 接口</button></div></div></div>`;

    $('#view').innerHTML = `
      ${renderDiscoverStrip()}
      <div class="card card-pad">
        <div class="card-head">
          <div><h3 class="card-title">已接入的 AI 服务 / 业务助手</h3><p class="card-desc">配置并启用任意助手后，所有扫码开启 ClawBot 的用户消息会自动转发到标有「默认」的助手；接入多个项目或 Agent 时，用户可在微信发 <code>/助手</code> 切换。</p></div>
          <div class="field-row"><button class="btn" type="button" id="agentsRefresh">${ICON.refresh}刷新</button><button class="btn primary" type="button" id="addAgentBtn">${ICON.plus}新增助手</button></div>
        </div>
        <div class="agent-grid">${cards}</div>
      </div>
      <div class="card card-pad">
        <div class="card-head"><div><h3 class="card-title">三种接入方式</h3><p class="card-desc">平台不保存任何模型厂商的 API Key —— 模型、登录态和凭证都留在你本地已配置好的工具 / Agent 里。</p></div></div>
        <div class="how-grid">
          <div class="how-item">
            <span class="how-tag">本地 CLI · AI 工具</span>
            <b>Claude Code / Codex / WorkBuddy</b>
            <p>指定<b>默认项目目录</b>后自动读取 <code>CLAUDE.md</code> / <code>AGENTS.md</code>，可选项目内 <b>Agent / Profile</b> 或填写角色指令；一个工具可建多个卡片对应不同项目，点「设为默认」切换默认项目。</p>
            <code class="how-code">claude -p · codex exec · codebuddy -p</code>
          </div>
          <div class="how-item">
            <span class="how-tag">HTTP 接口</span>
            <b>任意已部署的 AI 服务</b>
            <p>平台按协议 POST JSON 到你的接口（自研服务、Dify、Coze、FastGPT 等）。请求带 <code>user</code>、<code>sessionId</code>、<code>message</code>、<code>history</code>，返回 <code>{"reply":"..."}</code> 即可。</p>
            <code class="how-code">node scripts/agents/demo-http-agent.mjs → http://127.0.0.1:8787/chat</code>
          </div>
          <div class="how-item">
            <span class="how-tag">本地 CLI · 自定义命令</span>
            <b>自己写好的 Agent 脚本</b>
            <p>任何可执行命令：消息作为参数（支持 <code>{prompt}</code> 占位符），身份、会话与项目目录通过 <code>CLAW_*</code> 环境变量传入，stdout 即回复。</p>
            <code class="how-code">node scripts/agents/demo-cli-agent.mjs "{prompt}"</code>
          </div>
        </div>
        <p class="field-hint" style="margin:14px 0 0">用户侧指令：<code>/助手</code> 查看列表 · <code>切换 2</code> / <code>/助手 2</code> / <code>@2 你好</code> 切换或指定 · <code>新对话</code> 重置上下文 · <code>/助手 状态</code> 查看用量。</p>
      </div>
    `;
    bindAgents();
  }

  function bindAgents() {
    $('#addAgentBtn')?.addEventListener('click', () => openAgentModal(null, 'cli', 'claude-code'));
    $('#agentsRefresh')?.addEventListener('click', () => loadAgents().catch((err) => toast(err.message, 'err')));
    $$('#view [data-quick]').forEach((el) => el.addEventListener('click', () => openAgentModal(null, el.dataset.quick)));
    $$('#view [data-quick-runtime]').forEach((el) =>
      el.addEventListener('click', () => openAgentModal(null, 'cli', el.dataset.quickRuntime))
    );
    $$('#view [data-agent-act]').forEach((el) =>
      el.addEventListener('click', () => {
        const agent = state.agents.find((a) => a.id === el.dataset.id);
        if (agent) handleAgentAction(el.dataset.agentAct, agent);
      })
    );
  }

  /** 可视化项目目录选择器（无需手打路径，支持 Mac 与 Windows 盘符）。 */
  function openDirPicker(initialDir, onPick) {
    const host = document.createElement('div');
    host.className = 'dir-picker-backdrop';
    document.body.appendChild(host);
    let currentDir = initialDir || '';

    const close = () => host.remove();
    host.addEventListener('click', (e) => {
      if (e.target === host) close();
    });

    async function load(dir) {
      host.innerHTML = `<div class="dir-picker"><div class="modal-head"><div><h3 class="modal-title">选择默认项目文件夹</h3><p class="modal-desc">选择你的代码库或文档目录，Claude Code / Codex 会自动读取其中的 CLAUDE.md / AGENTS.md。</p></div><button class="modal-close" type="button" id="dpClose">✕</button></div><div class="modal-body"><div class="empty" style="padding:28px">加载目录中…</div></div></div>`;
      $('#dpClose', host).addEventListener('click', close);
      try {
        const res = await api(`/api/fs/dirs?dir=${encodeURIComponent(dir || '')}`);
        if (!res.ok) {
          toast(res.error || '无法打开该目录', 'err');
          if (dir) return load('');
          return close();
        }
        currentDir = res.current;
        const shortcutsHtml = (res.shortcuts || [])
          .map((s) => `<button type="button" class="chip" data-dp-go="${esc(s.path)}">${esc(s.label)}</button>`)
          .join('');
        const rowsHtml = (res.dirs || []).length
          ? res.dirs
              .map(
                (d) => `<button type="button" class="dir-row" data-dp-go="${esc(d.path)}">
                  <span class="ellipsis">📁 ${esc(d.name)}</span>
                  <span class="dir-badges">
                    ${d.hasClaudeMd ? '<span class="pill green">CLAUDE.md</span>' : ''}
                    ${d.hasAgentsMd ? '<span class="pill blue">AGENTS.md</span>' : ''}
                    ${d.isGit && !d.hasClaudeMd && !d.hasAgentsMd ? '<span class="pill gray">Git</span>' : ''}
                  </span>
                </button>`
              )
              .join('')
          : '<div class="empty" style="padding:28px"><span>当前目录下没有子文件夹</span></div>';

        host.innerHTML = `<div class="dir-picker">
          <div class="modal-head">
            <div><h3 class="modal-title">选择默认项目文件夹</h3><p class="modal-desc">双击或单击进入子目录，选好后点右下角「选择此目录」。</p></div>
            <button class="modal-close" type="button" id="dpClose">✕</button>
          </div>
          <div class="modal-body">
            <div class="sim-quick">${shortcutsHtml}</div>
            <div class="dir-path-bar">
              ${res.parent ? `<button type="button" class="btn sm" id="dpUp">↑ 上一级</button>` : ''}
              <input class="input mono" id="dpPathInput" value="${esc(currentDir)}">
              <button type="button" class="btn sm" id="dpJump">进入</button>
            </div>
            <div class="dir-list">${rowsHtml}</div>
          </div>
          <div class="modal-foot split">
            <span class="muted ellipsis" style="font-size:12px;max-width:340px" title="${esc(currentDir)}">当前：${esc(currentDir)}</span>
            <div class="field-row">
              <button class="btn" type="button" id="dpCancel">取消</button>
              <button class="btn primary" type="button" id="dpSelect">选择此目录</button>
            </div>
          </div>
        </div>`;
        $('#dpClose', host).addEventListener('click', close);
        $('#dpCancel', host).addEventListener('click', close);
        $('#dpUp', host)?.addEventListener('click', () => load(res.parent));
        $('#dpJump', host).addEventListener('click', () => load($('#dpPathInput', host).value.trim()));
        $('#dpPathInput', host).addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            load($('#dpPathInput', host).value.trim());
          }
        });
        $$('[data-dp-go]', host).forEach((el) => el.addEventListener('click', () => load(el.dataset.dpGo)));
        $('#dpSelect', host).addEventListener('click', () => {
          close();
          onPick(currentDir);
        });
      } catch (err) {
        toast(err.message || '读取目录失败', 'err');
        close();
      }
    }

    load(currentDir);
  }

  async function handleAgentAction(act, agent) {
    if (act === 'test') return openAgentTestModal(agent);
    if (act === 'edit') return openAgentModal(agent);
    if (act === 'default') {
      try {
        await api(`/api/agents/${agent.id}/default`, { method: 'POST' });
        toast(`已将「${agent.name}」设为默认助手`);
        await loadAgents();
      } catch (err) {
        toast(err.message, 'err');
      }
      return;
    }
    if (act === 'toggle') {
      try {
        await api(`/api/agents/${agent.id}`, { method: 'PATCH', body: { enabled: !agent.enabled } });
        toast(agent.enabled ? `已停用「${agent.name}」` : `已启用「${agent.name}」`);
        await loadAgents();
      } catch (err) {
        toast(err.message, 'err');
      }
      return;
    }
    if (act === 'delete') {
      return openConfirm({
        title: `删除业务助手「${agent.name}」？`,
        desc: '删除后用户将无法再选择该助手，对应的会话记录会被清除。若只是暂时不用，建议「停用」。',
        confirmText: '确认删除',
        danger: true,
        onConfirm: async () => {
          await api(`/api/agents/${agent.id}`, { method: 'DELETE' });
          closeModal();
          toast('业务助手已删除');
          await loadAgents();
        }
      });
    }
  }

  function openAgentModal(agent, presetType, presetRuntime) {
    const editing = !!agent;
    const type = agent?.type || presetType || 'cli';
    const cfg = agent?.config || {};
    const runtime = cfg.runtime || presetRuntime || 'claude-code';
    const preset = ['claude-code', 'codex', 'workbuddy'].includes(runtime);
    const timeoutSec = Math.max(1, Math.round((cfg.timeoutMs || 120000) / 1000));
    const argsText = Array.isArray(cfg.args) ? cfg.args.join(' ') : '';
    const defaultEnabled = editing ? agent.enabled : true;
    const defaultDefault = editing ? agent.isDefault : !state.agents.some((a) => a.isDefault && a.enabled);
    const defaultName =
      agent?.name ||
      (type === 'cli'
        ? { 'claude-code': 'Claude Code 助手', codex: 'Codex 助手', workbuddy: 'WorkBuddy 助手', custom: '' }[runtime] || ''
        : '');

    openModal(`
      ${modalHead(editing ? '编辑业务助手' : '接入业务助手', '选择本机 AI 工具并指定默认项目目录或 Agent，也可接入 HTTP 接口。')}
      <div class="modal-body">
        <div class="field"><label class="field-label" for="agName">助手名称</label><input id="agName" class="input" maxlength="30" placeholder="例如：产品文档顾问 / Codex · 官网项目" value="${esc(defaultName)}"></div>
        <div class="field"><label class="field-label" for="agDesc">简介（显示在用户的「/助手」列表里）</label><input id="agDesc" class="input" maxlength="120" placeholder="例如：基于当前项目回答业务与代码问题" value="${esc(agent?.description || '')}"></div>
        <div class="field">
          <span class="field-label">接入类型</span>
          <div class="seg" id="agTypeSeg">
            <button type="button" class="seg-item ${type === 'cli' ? 'active' : ''}" data-type="cli">本地 AI 工具 / 命令</button>
            <button type="button" class="seg-item ${type === 'http' ? 'active' : ''}" data-type="http">HTTP 接口</button>
          </div>
        </div>

        <div id="agHttpFields" class="stack" style="gap:12px;${type === 'http' ? '' : 'display:none'}">
          <div class="field"><label class="field-label" for="agUrl">Agent 接口地址</label><input id="agUrl" class="input mono" placeholder="http://127.0.0.1:8001/chat" value="${esc(cfg.url || '')}"></div>
          <div class="field">
            <label class="field-label" for="agToken">访问令牌（可选）</label>
            <input id="agToken" class="input" type="password" autocomplete="new-password" placeholder="${editing && cfg.hasToken ? '已配置，留空保持不变' : '将以 Authorization: Bearer <token> 发送给你的 Agent'}">
            <span class="field-hint">令牌只保存在平台服务端，不会在接口或页面中回显。</span>
          </div>
          <div class="field" style="max-width:180px"><label class="field-label" for="agHttpTimeout">超时（秒）</label><input id="agHttpTimeout" class="input" type="number" min="1" max="600" value="${type === 'http' ? timeoutSec : 120}"></div>
          <div class="info-strip">${ICON.info}<span>平台将 POST JSON：<code>version / agent / sessionId / user{id,name,role} / message{text} / history[]</code>；你的 Agent 返回 <code>{"reply":"..."}</code>、<code>{"replies":[...]}</code> 或纯文本均可。</span></div>
        </div>

        <div id="agCliFields" class="stack" style="gap:12px;${type === 'cli' ? '' : 'display:none'}">
          <div class="field">
            <label class="field-label" for="agRuntime">本地工具</label>
            <select id="agRuntime" class="select">
              <option value="claude-code" ${runtime === 'claude-code' ? 'selected' : ''}>Claude Code（claude）</option>
              <option value="codex" ${runtime === 'codex' ? 'selected' : ''}>Codex（codex）</option>
              <option value="workbuddy" ${runtime === 'workbuddy' ? 'selected' : ''}>WorkBuddy（codebuddy）</option>
              <option value="custom" ${runtime === 'custom' ? 'selected' : ''}>自定义命令 / 脚本</option>
            </select>
          </div>
          <div class="info-strip" id="agRuntimeHint">${AGENT_RUNTIME_HINT[runtime] || ''}</div>

          <div class="field">
            <label class="field-label" for="agProjectDir">默认项目目录（可选）</label>
            <div class="field-row">
              <input id="agProjectDir" class="input mono" placeholder="留空则使用独立空白工作目录；点击右侧选择本机项目文件夹" value="${esc(cfg.projectDir || '')}">
              <button class="btn" type="button" id="agPickDirBtn">选择文件夹</button>
            </div>
            <div id="agProjectInspect" class="inspect-box hidden"></div>
          </div>

          <div id="agPresetFields" class="stack" style="gap:12px;${preset ? '' : 'display:none'}">
            <div class="field">
              <label class="field-label" for="agAgentName" id="agAgentNameLabel">${runtime === 'codex' ? '指定 Codex Profile（可选）' : '指定 Agent 名称（可选）'}</label>
              <input id="agAgentName" class="input mono" maxlength="100" placeholder="${runtime === 'codex' ? '例如：docs-helper（对应 ~/.codex/config.toml 的 profile）' : '例如：code-reviewer（对应 .claude/agents/*.md）'}" value="${esc(cfg.agentName || '')}">
              <div id="agDiscoveredAgents" class="sim-quick hidden"></div>
            </div>

            <div class="field">
              <label class="field-label" for="agSystemPrompt">自定义角色指令（可选）</label>
              <textarea id="agSystemPrompt" class="textarea" rows="2" maxlength="4000" placeholder="例如：你是本项目的售后与技术顾问，请基于当前目录里的资料用中文简洁回答，不要修改文件。">${esc(cfg.systemPrompt || '')}</textarea>
            </div>

            <div class="field" id="agClaudeToolField" style="${runtime === 'claude-code' ? '' : 'display:none'}">
              <label class="field-label" for="agClaudeToolMode">Claude Code 文件与工具权限</label>
              <select id="agClaudeToolMode" class="select">
                <option value="auto" ${(cfg.toolMode || 'auto') === 'auto' ? 'selected' : ''}>自动（填了项目目录时只读项目，未填时仅纯对话）</option>
                <option value="read-only" ${cfg.toolMode === 'read-only' ? 'selected' : ''}>只读项目文件（允许 Read / Glob / Grep，推荐）</option>
                <option value="chat-only" ${cfg.toolMode === 'chat-only' ? 'selected' : ''}>仅纯对话（禁用所有本机工具）</option>
                <option value="workspace" ${cfg.toolMode === 'workspace' ? 'selected' : ''}>完整工具权限（允许按本机设置操作文件/命令，谨慎）</option>
              </select>
            </div>

            <div class="field" id="agSandboxField" style="${runtime === 'codex' ? '' : 'display:none'}">
              <label class="field-label" for="agSandbox">Codex 沙箱模式</label>
              <select id="agSandbox" class="select">
                <option value="read-only" ${(cfg.sandbox || 'read-only') === 'read-only' ? 'selected' : ''}>read-only（只读项目，推荐）</option>
                <option value="workspace-write" ${cfg.sandbox === 'workspace-write' ? 'selected' : ''}>workspace-write（可写项目目录）</option>
                <option value="danger-full-access" ${cfg.sandbox === 'danger-full-access' ? 'selected' : ''}>danger-full-access（不隔离，危险）</option>
              </select>
            </div>

            <div class="settings-grid">
              <div class="field"><label class="field-label" for="agModel">模型（可选）</label><input id="agModel" class="input mono" placeholder="留空使用工具默认模型" value="${esc(cfg.model || '')}"></div>
              <div class="field"><label class="field-label" for="agExtraArgs">额外参数（可选）</label><input id="agExtraArgs" class="input mono" placeholder="例如：--max-turns 3" value="${esc(preset ? argsText : '')}"></div>
            </div>
          </div>

          <div id="agCustomFields" class="stack" style="gap:12px;${preset ? 'display:none' : ''}">
            <div class="field">
              <label class="field-label" for="agArgs">命令参数（可选，空格分隔）</label>
              <input id="agArgs" class="input mono" placeholder="例如：/opt/agents/ticket.mjs --json  或  {prompt}" value="${esc(preset ? '' : argsText)}">
              <span class="field-hint">用 <code>{prompt}</code> 指定消息位置；脚本可从 <code>CLAW_USER_NAME</code>、<code>CLAW_PROJECT_DIR</code>、<code>CLAW_SESSION_ID</code> 等环境变量读取上下文。</span>
            </div>
            <div class="field" style="max-width:280px">
              <label class="field-label" for="agOutFmt">输出格式</label>
              <select id="agOutFmt" class="select">
                <option value="text" ${(cfg.outputFormat || 'text') === 'text' ? 'selected' : ''}>纯文本（stdout 整体即回复）</option>
                <option value="json" ${cfg.outputFormat === 'json' ? 'selected' : ''}>JSON（{"reply":"..."} / {"replies":[...]}）</option>
              </select>
            </div>
          </div>

          <div class="field-row" style="align-items:flex-start">
            <div class="field" style="flex:1"><label class="field-label" for="agBin">可执行命令（通常留空自动查找）</label><input id="agBin" class="input mono" placeholder="${AGENT_RUNTIME_BIN[runtime] || 'node'}" value="${esc(cfg.bin || '')}"></div>
            <div class="field" style="width:120px"><label class="field-label" for="agCliTimeout">超时（秒）</label><input id="agCliTimeout" class="input" type="number" min="1" max="600" value="${type === 'cli' ? timeoutSec : 120}"></div>
          </div>
        </div>

        <div class="field-row" style="gap:20px;flex-wrap:wrap">
          <label class="check-line"><span class="switch"><input type="checkbox" id="agEnabled" ${defaultEnabled ? 'checked' : ''}><span></span></span>启用该助手</label>
          <label class="check-line"><span class="switch"><input type="checkbox" id="agDefault" ${defaultDefault ? 'checked' : ''}><span></span></span>设为默认助手（用户扫码后默认连它）</label>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" type="button" data-close-modal>取消</button>
        <button class="btn primary" type="button" id="agSaveBtn">${editing ? '保存修改' : '保存并接入'}</button>
      </div>
    `);

    let currentType = type;
    const seg = $('#agTypeSeg');
    $$('.seg-item', seg).forEach((btn) =>
      btn.addEventListener('click', () => {
        currentType = btn.dataset.type;
        $$('.seg-item', seg).forEach((b) => b.classList.toggle('active', b === btn));
        $('#agHttpFields').style.display = currentType === 'http' ? '' : 'none';
        $('#agCliFields').style.display = currentType === 'cli' ? '' : 'none';
      })
    );

    const runtimeSel = $('#agRuntime');
    const binInput = $('#agBin');
    const projectInput = $('#agProjectDir');
    const inspectBox = $('#agProjectInspect');
    const discoveredBox = $('#agDiscoveredAgents');
    let lastInspect = null;

    function renderDiscoveredChips() {
      const rt = runtimeSel.value;
      let items = [];
      if (rt === 'claude-code') {
        items = lastInspect?.ok
          ? lastInspect.claudeAgents || []
          : (state.discovery?.tools?.find((t) => t.runtime === 'claude-code')?.globalAgents || []);
      } else if (rt === 'codex') {
        items = lastInspect?.ok
          ? lastInspect.codexProfiles || []
          : (state.discovery?.tools?.find((t) => t.runtime === 'codex')?.globalAgents || []);
      }
      if (!items.length) {
        discoveredBox.classList.add('hidden');
        discoveredBox.innerHTML = '';
        return;
      }
      discoveredBox.classList.remove('hidden');
      discoveredBox.innerHTML =
        `<span class="muted" style="font-size:12px;align-self:center">已检测到：</span>` +
        items
          .map(
            (item) =>
              `<button type="button" class="chip" data-pick-agent="${esc(item.name)}" title="${esc(item.description || item.scope)}">${esc(item.name)}${item.scope === 'project' ? ' · 项目' : ''}</button>`
          )
          .join('');
      $$('[data-pick-agent]', discoveredBox).forEach((el) =>
        el.addEventListener('click', () => {
          $('#agAgentName').value = el.dataset.pickAgent;
        })
      );
    }

    async function runProjectInspect() {
      const dir = projectInput.value.trim();
      if (!dir) {
        lastInspect = null;
        inspectBox.classList.add('hidden');
        renderDiscoveredChips();
        return;
      }
      try {
        const res = await api(`/api/agents/inspect-project?dir=${encodeURIComponent(dir)}`);
        lastInspect = res;
        inspectBox.classList.remove('hidden', 'ok', 'err');
        if (!res.ok) {
          inspectBox.classList.add('err');
          inspectBox.textContent = `⚠ ${res.error || '目录无效'}`;
        } else {
          inspectBox.classList.add('ok');
          const tags = [];
          if (res.hasClaudeMd) tags.push('已检测到 CLAUDE.md');
          if (res.hasAgentsMd) tags.push('已检测到 AGENTS.md');
          if (res.claudeAgents?.length) tags.push(`扫描到 ${res.claudeAgents.length} 个 Claude Agent`);
          if (res.codexProfiles?.length) tags.push(`扫描到 ${res.codexProfiles.length} 个 Codex Profile`);
          inspectBox.textContent = `✓ 目录有效（${res.name}）${tags.length ? ` · ${tags.join(' · ')}` : ''}`;
        }
        renderDiscoveredChips();
      } catch {
        inspectBox.classList.add('hidden');
      }
    }

    $('#agPickDirBtn').addEventListener('click', () => {
      openDirPicker(projectInput.value.trim(), (picked) => {
        projectInput.value = picked;
        if (!editing && !$('#agName').value.trim()) {
          const rtLabel = { 'claude-code': 'Claude', codex: 'Codex', workbuddy: 'WorkBuddy', custom: '助手' }[runtimeSel.value] || '助手';
          $('#agName').value = `${rtLabel} · ${baseName(picked)}`.slice(0, 30);
        }
        runProjectInspect();
      });
    });
    let inspectTimer = null;
    projectInput.addEventListener('input', () => {
      clearTimeout(inspectTimer);
      inspectTimer = setTimeout(runProjectInspect, 400);
    });

    const syncRuntimeUi = (setDefaultBin) => {
      const rt = runtimeSel.value;
      const isPreset = rt !== 'custom';
      $('#agPresetFields').style.display = isPreset ? '' : 'none';
      $('#agCustomFields').style.display = isPreset ? 'none' : '';
      $('#agClaudeToolField').style.display = rt === 'claude-code' ? '' : 'none';
      $('#agSandboxField').style.display = rt === 'codex' ? '' : 'none';
      $('#agRuntimeHint').innerHTML = AGENT_RUNTIME_HINT[rt] || '';
      $('#agAgentNameLabel').textContent = rt === 'codex' ? '指定 Codex Profile（可选）' : '指定 Agent 名称（可选）';
      $('#agAgentName').placeholder =
        rt === 'codex' ? '例如：docs-helper（对应 ~/.codex/config.toml 的 profile）' : '例如：code-reviewer（对应 .claude/agents/*.md）';
      binInput.placeholder = AGENT_RUNTIME_BIN[rt] || 'node';
      if (setDefaultBin) {
        const current = binInput.value.trim();
        const presetBins = Object.values(AGENT_RUNTIME_BIN).filter(Boolean);
        if (!current || presetBins.includes(current)) binInput.value = AGENT_RUNTIME_BIN[rt] || '';
      }
      renderDiscoveredChips();
    };
    runtimeSel.addEventListener('change', () => syncRuntimeUi(true));
    if (type === 'cli') {
      syncRuntimeUi(false);
      runProjectInspect();
    }

    $('#agSaveBtn').addEventListener('click', async () => {
      const btn = $('#agSaveBtn');
      const name = $('#agName').value.trim();
      if (!name) return toast('请填写助手名称', 'warn');
      const body = {
        name,
        description: $('#agDesc').value.trim(),
        type: currentType,
        enabled: $('#agEnabled').checked,
        isDefault: $('#agDefault').checked
      };
      if (currentType === 'http') {
        const config = {
          url: $('#agUrl').value.trim(),
          timeoutMs: Math.max(1, Number($('#agHttpTimeout').value || 120)) * 1000
        };
        const token = $('#agToken').value;
        if (!editing || token !== '') config.token = token;
        body.config = config;
      } else {
        const rt = runtimeSel.value;
        const config = {
          runtime: rt,
          bin: binInput.value.trim(),
          projectDir: projectInput.value.trim(),
          timeoutMs: Math.max(1, Number($('#agCliTimeout').value || 120)) * 1000
        };
        if (rt === 'custom') {
          config.args = $('#agArgs').value.trim();
          config.outputFormat = $('#agOutFmt').value;
        } else {
          config.agentName = $('#agAgentName').value.trim();
          config.systemPrompt = $('#agSystemPrompt').value.trim();
          config.model = $('#agModel').value.trim();
          config.args = $('#agExtraArgs').value.trim();
          if (rt === 'claude-code') config.toolMode = $('#agClaudeToolMode').value;
          if (rt === 'codex') config.sandbox = $('#agSandbox').value;
        }
        body.config = config;
      }
      btn.disabled = true;
      try {
        if (editing) await api(`/api/agents/${agent.id}`, { method: 'PATCH', body });
        else await api('/api/agents', { method: 'POST', body });
        closeModal();
        toast(editing ? '业务助手已更新' : '业务助手已接入，已立即生效');
        await loadAgents();
      } catch (err) {
        toast(err.message || '保存失败', 'err');
        btn.disabled = false;
      }
    });
  }

  function openAgentTestModal(agent) {
    openModal(`
      ${modalHead(`测试「${agent.name}」`, `${agent.runtimeLabel} · 仅用于验证连通性，不会发送到微信，也不计入用户额度。`)}
      <div class="modal-body">
        <div class="field"><label class="field-label" for="agTestText">模拟用户消息</label><textarea id="agTestText" class="textarea" rows="2" maxlength="2000">你好，请简单介绍一下你能做什么。</textarea></div>
        <div class="field-row"><button class="btn primary" type="button" id="agTestBtn">${ICON.play}发送测试</button><span class="muted" id="agTestMeta" style="font-size:12.5px"></span></div>
        <div id="agTestResult" class="test-result hidden"></div>
      </div>
      <div class="modal-foot"><button class="btn" type="button" data-close-modal>关闭</button></div>
    `);
    const btn = $('#agTestBtn');
    const meta = $('#agTestMeta');
    const result = $('#agTestResult');
    btn.addEventListener('click', async () => {
      const text = $('#agTestText').value.trim() || '你好，请简单介绍一下你能做什么。';
      btn.disabled = true;
      meta.textContent = '正在调用业务助手…';
      result.classList.add('hidden');
      result.innerHTML = '';
      try {
        const res = await api(`/api/agents/${agent.id}/test`, { method: 'POST', body: { text } });
        meta.textContent = `${res.latencyMs} ms${res.ok ? ` · 返回 ${res.replies.length} 条消息` : ''}`;
        result.classList.remove('hidden');
        if (res.ok) {
          result.innerHTML = res.replies
            .map((r) => `<div class="sim-msg"><span class="sim-avatar">助</span><div class="sim-bubble">${esc(r)}</div></div>`)
            .join('');
        } else {
          result.innerHTML = `<div class="test-error"><b>调用失败</b><span>${esc(res.error || '未知错误')}</span>${res.code ? `<code>${esc(res.code)}</code>` : ''}</div>`;
        }
      } catch (err) {
        meta.textContent = '';
        result.classList.remove('hidden');
        result.innerHTML = `<div class="test-error"><b>请求失败</b><span>${esc(err.message || err)}</span></div>`;
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ------------------------------------------------------------------ 机器人通道（多用户 ClawBot 连接池）
  async function loadChannel() {
    const [botRes, setRes] = await Promise.all([api('/api/bot'), api('/api/settings')]);
    state.bot = botRes.bot;
    state.channels = botRes.channels || [];
    state.channelConfig = botRes.channelConfig || null;
    state.settings = setRes.settings;
    state.settingsFields = setRes.fields;
    setModeChip(state.bot);
    renderChannelView();
  }

  function channelHero(bot) {
    if (bot.mode === 'mock') {
      return {
        orb: 'blue',
        title: `本地模拟通道运行中（${bot.connectedCount || 0} 人接入）`,
        sub: '当前为离线模拟模式，可在「扫码接入」模拟用户开启，并在下方模拟器里验证对话；切回「真实微信」即可直接生成微信官方二维码。',
        actions: `<button class="btn primary" type="button" id="goConnect">${ICON.qr}去扫码接入</button><button class="btn" type="button" id="refreshBot">${ICON.refresh}刷新</button>`
      };
    }
    if (bot.connectedCount > 0) {
      return {
        orb: 'green',
        title: `微信 ClawBot 通道在线 · ${bot.connectedCount} 个用户已连接`,
        sub: bot.expiredCount ? `另有 ${bot.expiredCount} 个用户凭证失效，到「扫码接入」重新生成微信码让对方重扫即可。` : '每个用户开启自己的微信 ClawBot，纯出站直连微信，无需公网地址。',
        actions: `<button class="btn primary" type="button" id="goConnect">${ICON.qr}生成微信开启二维码</button><button class="btn" type="button" id="refreshBot">${ICON.refresh}刷新状态</button>`
      };
    }
    if (bot.expiredCount > 0) {
      return {
        orb: 'red',
        title: `${bot.expiredCount} 个用户的 ClawBot 凭证已失效`,
        sub: '到「扫码接入」重新生成一张微信官方二维码让对方重扫即可恢复连接。',
        actions: `<button class="btn primary" type="button" id="goConnect">${ICON.qr}重新生成二维码</button><button class="btn" type="button" id="refreshBot">${ICON.refresh}刷新状态</button>`
      };
    }
    return {
      orb: 'gray',
      title: '已就绪 · 等待用户扫码开启微信 ClawBot',
      sub: '无需公网 IP 或域名——到「扫码接入」生成微信官方二维码，扫码确认后即可接入你的 AI 服务。',
      actions: `<button class="btn primary" type="button" id="goConnect">${ICON.qr}生成微信开启二维码</button><button class="btn" type="button" id="refreshBot">${ICON.refresh}刷新状态</button>`
    };
  }

  function simChatHtml() {
    if (!state.mock.messages.length) {
      return `<div class="empty" style="padding:24px 12px">${ICON.chat}<b>还没有消息</b><span>在左侧选择一个已接入的用户或输入微信用户 ID，模拟发消息给 AI 助手</span></div>`;
    }
    return state.mock.messages
      .map((m) => {
        if (m.who === 'system') return `<div class="sim-msg system"><div class="sim-bubble">${esc(m.text)}</div></div>`;
        if (m.who === 'user') return `<div class="sim-msg user"><span class="sim-avatar">微</span><div class="sim-bubble">${esc(m.text)}</div></div>`;
        return `<div class="sim-msg"><span class="sim-avatar">助</span><div><div class="sim-bubble">${esc(m.text)}</div>${m.outcome ? `<div class="outcome-chip" style="margin-left:4px">${esc(OUTCOME_LABEL[m.outcome] || m.outcome)}</div>` : ''}</div></div>`;
      })
      .join('');
  }

  function renderChannelView() {
    const bot = state.bot;
    if (!bot) return;
    const hero = channelHero(bot);
    setModeChip(bot);

    const channels = state.channels || [];
    const channelRows = channels
      .map((c) => {
        const canDisconnect = c.status === 'connected' || c.status === 'expired';
        return `<tr>
          <td><div style="font-weight:600">${esc(c.displayName)}</div><div class="cell-muted mono">${esc(c.wechatUserId || '—')}</div></td>
          <td>${c.userStatus ? statusPill(c.userStatus) : '<span class="pill gray">—</span>'}</td>
          <td>${channelPill(c)}</td>
          <td class="mono cell-muted">${esc(c.ilinkBotId || '—')}</td>
          <td class="cell-muted">${esc(c.lastPollAt ? fmtRelative(c.lastPollAt) : c.connectedAt ? fmtShort(c.connectedAt) : '—')}</td>
          <td class="cell-muted" style="max-width:220px;word-break:break-word">${c.lastError ? `<span style="color:var(--red)">${esc(c.lastError)}</span>` : '无'}</td>
          <td><div class="cell-actions">
            <button class="btn sm ghost" type="button" data-ch-view="${esc(c.userId)}">详情</button>
            ${canDisconnect ? `<button class="btn sm ghost-danger" type="button" data-ch-disc="${esc(c.userId)}">断开</button>` : ''}
          </div></td>
        </tr>`;
      })
      .join('');

    const channelListHtml = `<div class="card card-pad">
      <div class="card-head">
        <div><h3 class="card-title">已连接的微信 ClawBot</h3><p class="card-desc">每个用户独立维护通道凭证与长轮询，单个凭证失效或断开不影响其他人。</p></div>
        <span class="pill ${bot.mode === 'mock' ? 'blue' : 'green'}">${channels.length} 条记录</span>
      </div>
      ${
        channels.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr><th>用户</th><th>权限状态</th><th>通道状态</th><th>机器人 ID</th><th>最近活动</th><th>最近异常</th><th style="text-align:right">操作</th></tr></thead>
              <tbody>${channelRows}</tbody>
            </table></div>`
          : `<div class="empty">${ICON.qr}<b>还没有已连接的微信 ClawBot</b><span>到「扫码接入」一键生成微信官方二维码，扫码确认开启后就会出现在这里。</span></div>`
      }
    </div>`;

    let simulator = '';
    if (bot.mode === 'mock') {
      const quickUsers = channels.filter((c) => c.wechatUserId).slice(0, 6);
      simulator = `<div class="card card-pad" id="simCard">
        <div class="card-head">
          <div><h3 class="card-title">本地模拟器</h3><p class="card-desc">模拟任意微信用户通过自己的 ClawBot 发消息给你的 AI 服务，验证对话与权限移除。</p></div>
          <span class="pill blue">mock 模式</span>
        </div>
        <div class="info-strip" style="margin-bottom:16px">${ICON.info}<span>体验路径：到「扫码接入」点击生成模拟会话 → 点「模拟微信确认开启」→ 回到这里点选该用户直接发消息；到「用户管理」移除权限后再发消息即可看到立即拒绝。</span></div>
        <div class="sim-grid">
          <form id="simForm" class="stack" style="gap:12px">
            <div class="field">
              <div class="field-row" style="justify-content:space-between"><label class="field-label" for="simWx">微信用户 ID（模拟）</label><button class="btn sm ghost" type="button" id="simRandom">换一个</button></div>
              <input id="simWx" class="input mono" maxlength="64" value="${esc(state.mock.wechatUserId)}" placeholder="例如 wx_test_001">
              ${
                quickUsers.length
                  ? `<div class="sim-quick" style="margin-top:4px">${quickUsers.map((u) => `<button type="button" class="chip" data-pick-wx="${esc(u.wechatUserId)}">${esc(u.displayName)} (${esc(u.wechatUserId)})</button>`).join('')}</div>`
                  : ''
              }
            </div>
            <div class="field">
              <label class="field-label" for="simText">消息内容</label>
              <div class="field-row"><input id="simText" class="input" maxlength="2000" placeholder="输入用户发送的消息，回车发送"><button class="btn primary" type="submit" id="simSendBtn">${ICON.send}发送</button></div>
            </div>
            <div class="sim-quick">
              ${['你好', '菜单', '/助手', '我的账号', '申请'].map((t) => `<button type="button" class="chip" data-chip="${esc(t)}">${esc(t)}</button>`).join('')}
            </div>
            <p class="field-hint">不同微信用户 ID 代表不同人的 ClawBot。移除权限后，再用该 ID 发消息即可看到立即拒绝的效果。</p>
          </form>
          <div class="sim-chat" id="simChat">${simChatHtml()}</div>
        </div>
      </div>`;
    }

    const fields = state.settingsFields?.length
      ? state.settingsFields
      : Object.keys(state.settings || {}).map((key) => ({ key, label: key }));
    const settingsHtml = `<div class="card card-pad" id="settingsCard">
      <div class="card-head">
        <div><h3 class="card-title">助手名称与回复话术</h3><p class="card-desc">平台在待审核、移除权限、超额等场景自动回复的内容。支持占位符 <code>{bot}</code> 助手名称、<code>{name}</code> 用户昵称、<code>{limit}</code> 限额。</p></div>
      </div>
      <form id="settingsForm" class="stack" style="gap:14px">
        <div class="settings-grid">
          ${fields
            .map((f) => {
              const value = state.settings?.[f.key] ?? '';
              if (f.key === 'bot_name') {
                return `<div class="field full"><label class="field-label" for="set_${f.key}">${esc(f.label)} <code>${esc(f.key)}</code></label><input id="set_${f.key}" class="input" maxlength="20" value="${esc(value)}" style="max-width:320px"></div>`;
              }
              return `<div class="field"><label class="field-label" for="set_${f.key}">${esc(f.label)} <code>${esc(f.key)}</code></label><textarea id="set_${f.key}" class="textarea" rows="3" maxlength="800">${esc(value)}</textarea></div>`;
            })
            .join('')}
        </div>
        <div class="field-row" style="justify-content:flex-end"><button class="btn primary" type="submit" id="settingsSaveBtn">保存设置</button></div>
      </form>
    </div>`;

    const cfg = state.channelConfig || { mode: bot.mode, dataDir: '' };
    const channelConfigHtml = `<div class="card card-pad">
      <div class="card-head">
        <div><h3 class="card-title">通道运行模式</h3><p class="card-desc">默认直连真实微信 ClawBot（纯出站联网，无需公网地址或 .env 配置），也可临时切到模拟模式做离线测试。</p></div>
      </div>
      <form id="channelConfigForm" class="stack" style="gap:12px">
        <div class="field-row" style="flex-wrap:wrap;justify-content:space-between">
          <div class="seg" id="chModeSeg">
            <button type="button" class="seg-item ${cfg.mode === 'ilink' ? 'active' : ''}" data-ch-mode="ilink">真实微信 ClawBot（推荐，直连微信）</button>
            <button type="button" class="seg-item ${cfg.mode === 'mock' ? 'active' : ''}" data-ch-mode="mock">本地模拟（离线调试用）</button>
          </div>
          <button class="btn primary" type="submit" id="chCfgSaveBtn">保存并生效</button>
        </div>
        ${cfg.dataDir ? `<span class="field-hint">本机数据目录：<code>${esc(cfg.dataDir)}</code></span>` : ''}
      </form>
    </div>`;

    $('#view').innerHTML = `
      <div class="card card-pad channel-hero">
        <div class="channel-hero-left">
          <span class="channel-orb ${hero.orb}">${bot.mode === 'mock' ? ICON.chat : ICON.shield}</span>
          <div><h3 class="channel-title">${esc(hero.title)}</h3><p class="channel-sub">${esc(hero.sub)}</p></div>
        </div>
        <div class="channel-actions">${hero.actions}</div>
      </div>
      ${channelConfigHtml}
      ${channelListHtml}
      ${simulator}
      ${settingsHtml}
    `;

    bindChannelEvents();
  }

  function bindChannelEvents() {
    $('#goConnect')?.addEventListener('click', () => switchView('connect'));
    $('#refreshBot')?.addEventListener('click', async () => {
      try {
        await loadChannel();
        toast('状态已刷新');
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // 通道运行模式（免 .env 实时生效）
    let selectedMode = state.channelConfig?.mode || state.bot?.mode || 'ilink';
    $$('#chModeSeg [data-ch-mode]').forEach((el) =>
      el.addEventListener('click', () => {
        selectedMode = el.dataset.chMode;
        $$('#chModeSeg [data-ch-mode]').forEach((b) => b.classList.toggle('active', b === el));
      })
    );
    $('#channelConfigForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#chCfgSaveBtn');
      btn.disabled = true;
      try {
        const res = await api('/api/channel/config', {
          method: 'PATCH',
          body: { mode: selectedMode }
        });
        state.bot = res.bot;
        state.channels = res.channels || [];
        state.channelConfig = res.channelConfig;
        toast('通道模式已切换并立即生效');
        renderChannelView();
      } catch (err) {
        toast(err.message || '保存失败', 'err');
        btn.disabled = false;
      }
    });
    $$('#view [data-ch-view]').forEach((el) => el.addEventListener('click', () => openUserModal(el.dataset.chView)));
    $$('#view [data-ch-disc]').forEach((el) =>
      el.addEventListener('click', () => {
        const ch = (state.channels || []).find((c) => c.userId === el.dataset.chDisc);
        openConfirm({
          title: `断开「${ch?.displayName || el.dataset.chDisc}」的微信通道？`,
          desc: '断开后会清除该用户的 ClawBot 连接凭证并停止轮询，该用户需重新扫码才能继续在微信对话。',
          confirmText: '确认断开',
          danger: true,
          onConfirm: async () => {
            await api(`/api/users/${el.dataset.chDisc}/disconnect`, { method: 'POST' });
            closeModal();
            toast('通道已断开');
            await loadChannel();
          }
        });
      })
    );

    // 模拟器
    const $simForm = $('#simForm');
    if ($simForm) {
      $('#simChat').scrollTop = $('#simChat').scrollHeight;
      $simForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await sendMockMessage();
      });
      $('#simRandom').addEventListener('click', () => {
        const id = `wx_user_${Math.random().toString(36).slice(2, 7)}`;
        state.mock.wechatUserId = id;
        $('#simWx').value = id;
      });
      $$('#simCard [data-pick-wx]').forEach((el) =>
        el.addEventListener('click', () => {
          state.mock.wechatUserId = el.dataset.pickWx;
          $('#simWx').value = el.dataset.pickWx;
          $('#simText')?.focus();
        })
      );
      $$('#simCard [data-chip]').forEach((el) =>
        el.addEventListener('click', async () => {
          $('#simText').value = el.dataset.chip;
          await sendMockMessage();
        })
      );
      $('#simWx').addEventListener('input', (e) => {
        state.mock.wechatUserId = e.target.value.trim() || 'wx_test_001';
      });
    }

    // 话术设置
    const $settingsForm = $('#settingsForm');
    if ($settingsForm) {
      $settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#settingsSaveBtn');
        btn.disabled = true;
        const body = {};
        for (const f of state.settingsFields?.length ? state.settingsFields : Object.keys(state.settings || {}).map((key) => ({ key }))) {
          const el = $(`#set_${f.key}`);
          if (el) body[f.key] = el.value;
        }
        try {
          const res = await api('/api/settings', { method: 'PATCH', body });
          state.settings = res.settings;
          toast('设置已保存，新消息将使用新话术');
          renderChannelView();
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
        }
      });
    }
  }

  async function sendMockMessage() {
    const wxInput = $('#simWx');
    const textInput = $('#simText');
    const wechatUserId = (wxInput?.value || '').trim();
    const text = (textInput?.value || '').trim();
    if (!/^[A-Za-z0-9_@.\-]{1,64}$/.test(wechatUserId)) {
      toast('微信用户 ID 仅支持字母、数字、_ @ . -，最长 64 位', 'warn');
      return;
    }
    if (!text) {
      toast('请输入消息内容', 'warn');
      return;
    }
    state.mock.wechatUserId = wechatUserId;
    state.mock.messages.push({ who: 'user', text });
    textInput.value = '';
    const chat = $('#simChat');
    chat.innerHTML = simChatHtml();
    chat.scrollTop = chat.scrollHeight;
    try {
      const res = await api('/api/mock/inbound', { method: 'POST', body: { wechatUserId, text } });
      if (res.replies && res.replies.length) {
        res.replies.forEach((reply) => state.mock.messages.push({ who: 'bot', text: reply, outcome: res.outcome }));
      } else {
        state.mock.messages.push({ who: 'system', text: `未回复 · ${OUTCOME_LABEL[res.outcome] || res.outcome}` });
      }
    } catch (err) {
      state.mock.messages.push({ who: 'system', text: `发送失败：${err.message}` });
    }
    chat.innerHTML = simChatHtml();
    chat.scrollTop = chat.scrollHeight;
  }

  // ------------------------------------------------------------------ 操作日志
  async function loadLogs() {
    const data = await api('/api/logs?limit=200');
    state.logs = data.items;
    renderLogs(data.total);
  }

  function renderLogs(total) {
    const rows = state.logs
      .map((log) => {
        const meta = ACTION_META[log.action] || [log.action, 'gray'];
        const badgeClass = log.actor === 'admin' ? 'admin' : log.actor === 'user' ? 'user' : 'system';
        return `<tr>
          <td class="cell-muted" style="white-space:nowrap">${esc(fmtTime(log.createdAt, true))}</td>
          <td><span class="log-actor"><span class="log-badge ${badgeClass}">${esc(actorLabel(log.actor).slice(0, 1))}</span>${esc(actorLabel(log.actor))}</span></td>
          <td><span class="pill ${meta[1]}">${esc(meta[0])}</span></td>
          <td><div class="log-detail">${esc(log.detail || '—')}</div></td>
        </tr>`;
      })
      .join('');
    $('#view').innerHTML = `
      <div class="card card-pad">
        <div class="card-head">
          <div><h3 class="card-title">操作日志</h3><p class="card-desc">共 ${total} 条记录，展示最近 ${state.logs.length} 条 · 审计链防篡改，可校验、可导出</p></div>
          <div class="field-row">
            <button class="btn sm" type="button" id="logsVerify">${ICON.shield}校验审计链</button>
            <button class="btn sm" type="button" id="logsExportCsv">导出 CSV</button>
            <button class="btn sm" type="button" id="logsExportJsonl">导出 JSONL</button>
            <button class="btn sm" type="button" id="logsRefresh">${ICON.refresh}刷新</button>
          </div>
        </div>
        ${
          state.logs.length
            ? `<div class="table-wrap"><table class="table" style="min-width:720px"><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table></div>`
            : `<div class="empty">${ICON.shield}<b>暂无日志</b><span>审核、授权与通道操作都会记录在这里</span></div>`
        }
      </div>
    `;
    $('#logsRefresh').addEventListener('click', () => loadLogs().catch((err) => toast(err.message, 'err')));
    $('#logsVerify').addEventListener('click', async () => {
      try {
        const r = await api('/api/audit/verify');
        if (r.ok) toast(`审计链校验通过（共 ${r.total} 条记录，整链一致）`);
        else toast(`审计链在第 ${r.brokenAt} 条记录处断开（已校验 ${r.verified}/${r.total} 条）`, 'err');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    function downloadAudit(format) {
      fetch(`/api/audit/export?format=${format}`, { credentials: 'same-origin' })
        .then(async (res) => {
          if (!res.ok) throw new Error(`导出失败（${res.status}）`);
          const blob = await res.blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `audit-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.${format}`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          toast(`已导出 ${format.toUpperCase()} 审计文件`);
          loadLogs().catch(() => {});
        })
        .catch((err) => toast(err.message, 'err'));
    }
    $('#logsExportCsv').addEventListener('click', () => downloadAudit('csv'));
    $('#logsExportJsonl').addEventListener('click', () => downloadAudit('jsonl'));
  }

  // ------------------------------------------------------------------ 启动
  function bindGlobal() {
    $$('.nav-item').forEach((el) => el.addEventListener('click', () => switchView(el.dataset.view)));
    $('#logoutBtn').addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } catch {
        /* ignore */
      }
      showLogin();
    });
    $('#shutdownBtn')?.addEventListener('click', () => {
      openConfirm({
        title: '关闭开渠服务？',
        desc: '关闭后微信 ClawBot 将停止收发消息，之后双击桌面的「开渠」图标可随时重新启动。',
        confirmText: '确认关闭',
        danger: true,
        onConfirm: async () => {
          await api('/api/system/shutdown', { method: 'POST' });
          closeModal();
          toast('开渠服务已关闭，可以关闭本浏览器标签页');
        }
      });
    });
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#loginPassword');
      const confirmInput = $('#loginPasswordConfirm');
      const errBox = $('#loginError');
      const btn = $('#loginBtn');
      errBox.classList.add('hidden');
      if (state.setupMode) {
        if (input.value.length < 6) {
          errBox.textContent = '管理员密码至少需要 6 位';
          errBox.classList.remove('hidden');
          return;
        }
        if (input.value !== confirmInput.value) {
          errBox.textContent = '两次输入的密码不一致';
          errBox.classList.remove('hidden');
          return;
        }
      }
      btn.disabled = true;
      btn.textContent = state.setupMode ? '保存中…' : '登录中…';
      try {
        const endpoint = state.setupMode ? '/api/auth/setup' : '/api/auth/login';
        await api(endpoint, { method: 'POST', body: { password: input.value } });
        input.value = '';
        confirmInput.value = '';
        const wasSetup = state.setupMode;
        state.setupMode = false;
        await showShell();
        await switchView(wasSetup ? 'agents' : 'overview');
        toast(wasSetup ? '密码已设置，先选择你的 AI 工具和默认项目吧' : '欢迎回来');
      } catch (err) {
        errBox.textContent = err.message || '操作失败';
        errBox.classList.remove('hidden');
        input.select();
      } finally {
        btn.disabled = false;
        btn.textContent = state.setupMode ? '保存并进入控制台' : '登录控制台';
      }
    });
    document.addEventListener('click', (e) => {
      const closer = e.target.closest('[data-close-modal]');
      if (closer && (closer === e.target || closer.tagName === 'BUTTON' || closer.tagName === 'A' || closer.classList.contains('modal-close'))) {
        closeModal();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#modalRoot').innerHTML) closeModal();
    });
  }

  async function boot() {
    bindGlobal();
    try {
      const me = await api('/api/auth/me');
      state.packaged = !!me?.packaged;
      await showShell();
      await switchView('overview');
    } catch {
      await showLogin();
    }
  }

  boot();
})();
