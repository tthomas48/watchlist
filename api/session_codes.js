const crypto = require('crypto');

/** Ambiguous-char-free alphabet shared by vote codes and device user codes. */
const SESSION_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * @param {number} [length]
 * @returns {string}
 */
function generateSessionCode(length = 6) {
  let code = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) {
    code += SESSION_CODE_CHARS[bytes[i] % SESSION_CODE_CHARS.length];
  }
  return code;
}

module.exports = {
  SESSION_CODE_CHARS,
  generateSessionCode,
};
