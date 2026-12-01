/**
 * Only same-site relative paths are safe return destinations after a login
 * redirect. Backslashes are rejected too: browsers normalize `\` to `/`,
 * so `/\evil.com` would become a protocol-relative navigation.
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeReturnTo(value) {
  if (!value || typeof value !== 'string') {
    return false;
  }
  // Reject backslashes (browsers normalize them to forward slashes, so
  // `/\evil.com` would become a protocol-relative navigation) and any
  // control characters.
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f]/.test(value)) {
    return false;
  }
  if (!value.startsWith('/') || value.startsWith('//')) {
    return false;
  }
  if (/^https?:/i.test(value)) {
    return false;
  }
  return true;
}

module.exports = {
  isSafeReturnTo,
};
