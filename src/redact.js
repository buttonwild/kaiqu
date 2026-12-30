/**
 * 审计日志脱敏：写库前抹掉手机号、证件号、邮箱、链接、密钥/令牌等敏感片段。
 * 会话原文仍保存在 messages 表（仅管理员可见），审计日志只留可追溯的最小信息。
 */
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const INVISIBLE_RE = /[\u200b\u200c\u200d\u2060\u2061\ufeff]/g;

const RULES = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <凭证>'],
  [/\b(?:sk|pk|ak)[-_][A-Za-z0-9_-]{8,}\b/g, '<凭证>'],
  [
    /\b(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1=<凭证>'
  ],
  [/\b\d{17}[\dXx]\b/g, '<证件号>'],
  [/\b\d{12,}\b/g, '<长数字>'],
  [/\b1[3-9]\d{9}\b/g, '<手机号>'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<邮箱>'],
  [/https?:\/\/[^\s，。；）)】]+/gi, '<链接>']
];

/** 单行化 + 脱敏 + 截断。max 为 0 表示不截断。 */
export function redactText(value, { max = 160 } = {}) {
  let s = String(value ?? '')
    .replace(CONTROL_RE, ' ')
    .replace(INVISIBLE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, replacement] of RULES) s = s.replace(re, replacement);
  if (max > 0 && s.length > max) s = `${s.slice(0, Math.max(1, max - 1))}…`;
  return s;
}

/** 错误信息脱敏：去堆栈换行、抹掉 URL 里的查询串与各类令牌、限制长度。 */
export function sanitizeError(value, max = 200) {
  return redactText(value, { max }) || '未知错误';
}
