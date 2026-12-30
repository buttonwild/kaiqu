/**
 * 示例业务机器人（规则型）。
 *
 * 接入自己的业务逻辑只需要导出一个对象：
 *   export default {
 *     id: 'my-bot',
 *     name: '我的业务机器人',
 *     async handle(ctx) {
 *       // ctx.text            用户发来的文本
 *       // ctx.user            已通过鉴权的平台用户 { id, displayName, role, roleLabel, ... }
 *       // ctx.history         最近 12 条会话记录（含收发）
 *       // ctx.bot.name        机器人名称
 *       // ctx.reply(text)     需要分多条发送时主动调用
 *       // return string       返回一条回复（与 ctx.reply 二选一）
 *     }
 *   }
 *
 * 并在环境变量 BOT_PLUGIN 中指向该文件即可替换本示例。
 */

function formatTime(ts) {
  const d = new Date(ts + 8 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function truncate(text, max = 60) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const MENU = [
  '🤖 「{bot}」服务菜单',
  '',
  '回复数字即可使用：',
  '1️⃣ 产品与服务介绍',
  '2️⃣ 价格方案',
  '3️⃣ 联系人工客服',
  '4️⃣ 我的账号信息',
  '',
  '发送「菜单」随时回到这里。'
].join('\n');

export const demoBot = {
  id: 'demo',
  name: '业务助手（示例）',

  async handle(ctx) {
    const text = String(ctx.text || '').trim();
    const compact = text.replace(/\s+/g, '');
    const bot = ctx.bot?.name || '业务助手';

    if (/^(菜单|帮助|help|开始|你好|您好|\?|？)$/i.test(compact)) {
      return MENU.replace('{bot}', bot);
    }

    if (/^(1|产品介绍|产品与服务|产品|业务)$/.test(compact)) {
      return [
        '📦 产品与服务',
        '',
        '• 智能客服：7×24 小时自动应答常见问题',
        '• 预约登记：在微信里直接提交预约信息',
        '• 进度查询：随时查询订单与服务进度',
        '',
        '回复「菜单」返回主菜单。'
      ].join('\n');
    }

    if (/^(2|价格方案|价格|报价|多少钱)$/.test(compact)) {
      return [
        '💰 价格方案',
        '',
        '• 基础版：¥99 / 月，适合个人与小型团队',
        '• 专业版：¥299 / 月，支持多人协作与数据看板',
        '• 定制方案：按需定制，欢迎联系人工客服',
        '',
        '回复「3」联系人工客服，回复「菜单」返回。'
      ].join('\n');
    }

    if (/^(3|联系人工客服|人工客服|人工|客服)$/.test(compact)) {
      return [
        '👩‍💼 人工客服',
        '',
        '服务时间：工作日 9:00 – 18:00',
        '客服电话：400-000-0000',
        '也可以直接在这里留言，客服上线后会第一时间回复你。'
      ].join('\n');
    }

    if (/^(4|我的账号|我的账号信息|我的信息|账号|账号信息)$/.test(compact)) {
      const u = ctx.user;
      return [
        '👤 我的账号',
        '',
        `昵称：${u.displayName}`,
        `角色：${u.roleLabel}`,
        `用户编号：${u.id}`,
        `开通时间：${formatTime(u.approvedAt || u.createdAt)}`,
        `累计消息：${u.messageCount} 条`
      ].join('\n');
    }

    if (/^(时间|现在几点|几点)$/.test(compact)) {
      return `🕐 现在是 ${formatTime(ctx.platform.now())}（北京时间）`;
    }

    if (/^( vip|会员)$/i.test(compact) && ctx.user.role === 'vip') {
      return '🌟 VIP 专属通道已开启：专属客服经理会在 10 分钟内联系你。';
    }

    return [
      `已收到你的消息：「${truncate(text)}」`,
      '',
      '我是示例业务机器人，回复「菜单」查看可以使用的功能。'
    ].join('\n');
  }
};

export default demoBot;
