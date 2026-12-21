const crypto = require('crypto');

const PREFIX = 'v1:';

function keyMaterial() {
  const secret = process.env.SESSION_SECRET || process.env.APP_SECRET || '';
  if (!secret) throw new Error('SESSION_SECRET is required for ATProto session encryption');
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest();
}

function encryptJson(value) {
  if (value == null) return null;
  const iv = crypto.randomBytes(12);
  const key = keyMaterial();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

function decryptJson(payload) {
  if (!payload) return null;
  const raw = String(payload);
  if (!raw.startsWith(PREFIX)) {
    // Legacy/plaintext JSON fallback (should not happen in prod).
    try { return JSON.parse(raw); } catch { return null; }
  }
  const buf = Buffer.from(raw.slice(PREFIX.length), 'base64url');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const key = keyMaterial();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

module.exports = { encryptJson, decryptJson };
