/**
 * 平台回复话术默认值，可在管理后台「机器人通道 → 回复话术」中修改。
 * 占位符：{bot} 机器人名称，{name} 用户昵称，{limit} 限额。
 */
export const DEFAULT_TEMPLATES = {
  bot_name: 'AI 助手',
  msg_welcome:
    '🎉 已开启「{bot}」！直接发消息就能开始对话。',
  msg_pending:
    '⏳ 你的微信 ClawBot 已连接，正在等待管理员审核。\n审核通过后直接在这里发消息即可使用。',
  msg_revoked: '你的访问权限已被移除。如需恢复使用，请联系管理员。',
  msg_unknown:
    '👋 你还没有访问权限。\n\n请扫描管理员提供的邀请二维码开启你的微信 ClawBot，也可以直接回复「申请」提交人工审核。',
  msg_applied: '✅ 申请已提交，请等待管理员审核。审核通过后，直接在这里发消息即可使用。',
  msg_approved: '✅ 管理员已通过你的申请，现在可以直接发消息使用「{bot}」了。',
  msg_restored: '✅ 管理员已恢复你的访问权限，可以继续使用了。',
  msg_limit: '当前使用人数已达上限（{limit} 人），暂时无法加入，请稍后再试。',
  msg_quota: '今天的使用次数已用完（每天 {limit} 次），明天再来吧。'
};

/** 管理后台允许修改的话术键 */
export const EDITABLE_TEMPLATES = [
  'bot_name',
  'msg_welcome',
  'msg_pending',
  'msg_revoked',
  'msg_unknown',
  'msg_applied',
  'msg_approved',
  'msg_restored',
  'msg_limit',
  'msg_quota'
];

export const TEMPLATE_LABELS = {
  bot_name: '助手名称',
  msg_welcome: '开启成功欢迎语',
  msg_pending: '待审核提示',
  msg_revoked: '权限被移除提示',
  msg_unknown: '未授权用户首次来消息',
  msg_applied: '提交申请回执',
  msg_approved: '审核通过通知',
  msg_restored: '恢复权限通知',
  msg_limit: '人数达到上限提示',
  msg_quota: '当天次数用完提示'
};

export function renderTemplate(template, vars = {}) {
  return String(template ?? '').replace(/\{(\w+)\}/g, (match, key) => {
    const v = vars[key];
    return v === undefined || v === null ? match : String(v);
  });
}
