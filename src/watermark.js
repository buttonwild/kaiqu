import crypto from 'node:crypto';

/**
 * 外发消息隐形水印：把实例标识编码成不可见字符（零宽/格式字符）附在消息末尾。
 * 用途：分销出去的每一份部署/码都带唯一标识，消息被截图转存、内容被搬到别处时可回溯来源实例。
 *
 * 编码表刻意避开 ZWJ（U+200D），避免破坏 emoji 组合序列（👨‍👩‍👧 等）。
 * 每个字节 → 4 个不可见字符（2 bit/字符）。
 */
const ZW = ['\u200b', '\u200c', '\u2060', '\u2061'];
const ZW_SET = new Set(ZW);
const ZW_RUN_RE = /[\u200b\u200c\u2060\u2061]+/g;
const TAG_PREFIX = 'cw1:';

export function encodeWatermark(tag) {
  if (!tag) return '';
  const bytes = Buffer.from(`${TAG_PREFIX}${tag}`, 'utf8');
  let out = '';
  for (const b of bytes) {
    out += ZW[(b >> 6) & 3] + ZW[(b >> 4) & 3] + ZW[(b >> 2) & 3] + ZW[b & 3];
  }
  return out;
}

export function stripWatermark(text) {
  return String(text ?? '').replace(ZW_RUN_RE, '');
}

/** 从文本中提取水印标签；没有或格式不对返回 null。 */
export function extractWatermark(text) {
  const s = String(text ?? '');
  let run = '';
  const runs = [];
  for (const ch of s) {
    if (ZW_SET.has(ch)) run += ch;
    else if (run) {
      runs.push(run);
      run = '';
    }
  }
  if (run) runs.push(run);
  for (const candidate of runs) {
    if (candidate.length % 4 !== 0) continue;
    const bytes = [];
    for (let i = 0; i < candidate.length; i += 4) {
      let b = 0;
      for (let j = 0; j < 4; j++) b = (b << 2) | ZW.indexOf(candidate[i + j]);
      bytes.push(b);
    }
    const decoded = Buffer.from(bytes).toString('utf8');
    if (decoded.startsWith(TAG_PREFIX)) return decoded.slice(TAG_PREFIX.length);
  }
  return null;
}

/** 清理旧水印后追加当前标签；tag 为空时保持纯文本。 */
export function watermarkText(text, tag) {
  const clean = stripWatermark(text);
  if (!tag) return clean;
  return `${clean}${encodeWatermark(tag)}`;
}

/** 分销标签摘要（6 位十六进制），避免把标签原文（可能含买家信息）直接编码进消息。 */
export function labelDigest(label) {
  return crypto.createHash('sha256').update(String(label), 'utf8').digest('hex').slice(0, 6);
}

/** 从实例设置解析水印标签：`<实例ID>.<分销标签摘要>`；未初始化时返回 null。 */
export function resolveWatermarkTag(store) {
  const id = store?.getSetting?.('instance_id', '');
  if (!id) return null;
  const label = store.getSetting('instance_label', '');
  return label ? `${id}.${labelDigest(label)}` : id;
}
