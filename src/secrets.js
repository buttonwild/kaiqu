import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 静态凭证加密（AES-256-GCM）。
 *
 * 威胁模型：数据库文件（含备份）被拿走时，机器人 bot_token / Agent 令牌仍是密文；
 * 主密钥来自环境变量 SECRET_KEY，未设置时生成在 data/.master.key（0600，与库分开备份）。
 * 注意：SECRET_KEY（或 .master.key）与数据库放在同一台机器、同一份备份里，等于没加密。
 */
const PREFIX = 'enc:v1:';
const IV_BYTES = 12;

export function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function deriveKey(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest();
}

function readOrCreateKeyFile(keyFile, depth = 0) {
  try {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    throw new Error(`主密钥文件格式不正确：${keyFile}`);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (depth > 2) throw new Error(`无法创建主密钥文件：${keyFile}`);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyFile, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
    return key;
  } catch (err) {
    if (err?.code === 'EEXIST') return readOrCreateKeyFile(keyFile, depth + 1);
    throw err;
  }
}

/**
 * @param {object} opts
 * @param {string} [opts.key]     环境变量 SECRET_KEY（任意字符串，派生 256 位密钥）
 * @param {string} [opts.keyFile] 未提供 key 时读取/生成的主密钥文件
 */
export function createSecretBox({ key = '', keyFile = '' } = {}) {
  let master;
  let source;
  if (key) {
    master = deriveKey(key);
    source = 'env';
  } else if (keyFile) {
    master = readOrCreateKeyFile(keyFile);
    source = 'keyfile';
  } else {
    master = crypto.randomBytes(32);
    source = 'ephemeral';
  }

  function encrypt(value) {
    if (value === null || value === undefined || value === '') return value;
    const plain = String(value);
    if (isEncrypted(plain)) return plain;
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', master, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + [iv, tag, ciphertext].map((b) => b.toString('base64url')).join('.');
  }

  function decrypt(value) {
    if (!isEncrypted(value)) return value;
    const parts = String(value).slice(PREFIX.length).split('.');
    if (parts.length !== 3) throw new Error('密文格式不正确');
    const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', master, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  /** 解密失败（密钥变更 / 密文被篡改）时返回 null，由调用方决定如何降级。 */
  function decryptSafe(value) {
    if (!isEncrypted(value)) return value;
    try {
      return decrypt(value);
    } catch {
      return null;
    }
  }

  return { encrypt, decrypt, decryptSafe, source };
}
