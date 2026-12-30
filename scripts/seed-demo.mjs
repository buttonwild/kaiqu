#!/usr/bin/env node
/**
 * 生成一套演示数据（仅在 CHANNEL_MODE=mock 的本地环境使用）：
 *   BASE_URL=http://127.0.0.1:18320 ADMIN_PASSWORD=admin123 node scripts/seed-demo.mjs
 *
 * 会通过平台 API 创建 3 条邀请，并模拟 4 个微信用户走完「扫码开启个人 ClawBot → 对话 → 移除权限」流程。
 */
const base = (process.env.BASE_URL || 'http://127.0.0.1:18320').replace(/\/+$/, '');
const password = process.env.ADMIN_PASSWORD || 'admin123';

let cookie = '';
async function call(method, path, body, extraHeaders = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...extraHeaders
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const adminHeaders = { 'X-Requested-With': 'claw-admin' };
const admin = (m, p, b) => call(m, p, b, adminHeaders);
const mock = (wechatUserId, text) => admin('POST', '/api/mock/inbound', { wechatUserId, text });
async function mockJoin(inviteCode, wechatUserId) {
  const sess = await call('POST', `/api/join/${inviteCode}/connect`);
  return call('POST', `/api/join/sessions/${sess.sessionId}/mock-confirm`, { wechatUserId });
}

try {
  const status = await call('GET', '/api/auth/status');
  if (!status.initialized) {
    await call('POST', '/api/auth/setup', { password });
  } else {
    await call('POST', '/api/auth/login', { password });
  }
  const existing = await admin('GET', '/api/invites');
  if (existing.items.length > 0) {
    console.log('已存在邀请数据，跳过演示数据生成。');
    process.exit(0);
  }

  const inv1 = (
    await admin('POST', '/api/invites', {
      title: '种子用户体验邀请',
      note: '微信扫码即可开启你的专属 ClawBot，直连平台 AI 服务。',
      maxUses: 20,
      expiresInHours: 72,
      autoApprove: true
    })
  ).invite;
  const inv2 = (
    await admin('POST', '/api/invites', {
      title: 'VIP 内测邀请',
      note: '内测名额有限，开启后需管理员审核。',
      maxUses: 5,
      expiresInHours: 168,
      autoApprove: false
    })
  ).invite;
  const inv3 = (
    await admin('POST', '/api/invites', {
      title: '双十一活动邀请（已作废）',
      note: '活动已结束。',
      maxUses: 0,
      expiresInHours: 0,
      autoApprove: true
    })
  ).invite;
  await admin('POST', `/api/invites/${inv3.id}/revoke`);

  // 林晓：扫码自动开通 → 对话
  await mockJoin(inv1.code, 'wx_linxiao_01');
  await mock('wx_linxiao_01', '菜单');
  await mock('wx_linxiao_01', '1');

  // 陈默：VIP 邀请（需人工审核）→ 待审核
  await mockJoin(inv2.code, 'wx_chenmo_02');

  // 赵敏：直接发消息 → 自动建档待审核
  await mock('wx_zhaomin_03', '你好');

  // 王磊：自动开通后被移除权限
  await mockJoin(inv1.code, 'wx_wanglei_04');
  await mock('wx_wanglei_04', '价格');

  const users = (await admin('GET', '/api/users')).items;
  const byWx = (id) => users.find((u) => u.wechatUserId === id);
  const wanglei = byWx('wx_wanglei_04');
  await admin('PATCH', `/api/users/${byWx('wx_linxiao_01').id}`, { displayName: '林晓', role: 'vip', note: '种子用户 · 产品体验官' });
  await admin('PATCH', `/api/users/${byWx('wx_chenmo_02').id}`, { displayName: '陈默', note: 'VIP 内测 · 申请中' });
  await admin('PATCH', `/api/users/${byWx('wx_zhaomin_03').id}`, { displayName: '赵敏', note: '主动申请' });
  await admin('PATCH', `/api/users/${wanglei.id}`, { displayName: '王磊', note: '试用期结束，已停止服务' });
  await admin('POST', `/api/users/${wanglei.id}/revoke`, { reason: '试用期结束' });
  await mock('wx_wanglei_04', '菜单');

  // 让林晓的会话再多一点内容
  await mock('wx_linxiao_01', 'vip');
  await mock('wx_linxiao_01', '菜单');

  const overview = await admin('GET', '/api/overview');
  console.log('演示数据已生成：');
  console.log('  邀请 1（自动通过）:', `${base}/join?invite=${inv1.code}`);
  console.log('  邀请 2（人工审核）:', `${base}/join?invite=${inv2.code}`);
  console.log('  统计:', JSON.stringify(overview.stats));
} catch (err) {
  console.error('生成演示数据失败：', err.message);
  console.error('请确认服务已通过 CHANNEL_MODE=mock 启动，且 ADMIN_PASSWORD 与 BASE_URL 设置正确。');
  process.exit(1);
}
