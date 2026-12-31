const debug = require('debug')('watchlist:mailer');
const { getAppName } = require('../app_name');

/**
 * Public base URL for links in email (APP_URL supersedes the legacy
 * OAUTH_HOST alias).
 * @returns {string}
 */
function appUrl() {
  const raw = process.env.APP_URL
    || process.env.OAUTH_HOST
    || `http://localhost:${process.env.PORT || 8000}`;
  return raw.replace(/\/$/, '');
}

let transporterPromise = null;

/**
 * Lazily build the nodemailer transport from SMTP_* env. When SMTP is not
 * configured (typical local install) mail is logged to the console instead —
 * including the login links, so local self-hosting works without a mail
 * server.
 * @returns {Promise<import('nodemailer').Transporter|null>}
 */
async function getTransporter() {
  if (!process.env.SMTP_HOST) {
    return null;
  }
  if (transporterPromise == null) {
    // eslint-disable-next-line global-require
    const nodemailer = require('nodemailer');
    transporterPromise = Promise.resolve(nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_PORT) === '465',
      auth: process.env.SMTP_USER ? {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASSWORD,
      } : undefined,
    }));
  }
  return transporterPromise;
}

/**
 * @param {{ to: string, subject: string, text: string, html?: string }} mail
 */
async function sendMail({
  to, subject, text, html,
}) {
  const from = process.env.SMTP_FROM || 'watchlist@localhost';
  const transporter = await getTransporter();
  if (!transporter) {
    debug(`SMTP unset — logging mail instead of sending (to=${to})`);
    // eslint-disable-next-line no-console
    console.log(`[mailer:console] to=${to} subject="${subject}"\n${text}`);
    return { delivered: false, console: true };
  }
  await transporter.sendMail({
    from, to, subject, text, html,
  });
  return { delivered: true };
}

/**
 * The passwordless login / account-verification email.
 * @param {{ email?: string|null }} account
 * @param {string} linkUrl absolute /api/auth/link?token=... URL
 */
async function sendLoginLinkEmail(account, linkUrl) {
  return sendMail({
    to: String(account.email),
    subject: `Your ${getAppName()} sign-in link`,
    text: [
      `Sign in to ${getAppName()} by opening this link:`,
      '',
      linkUrl,
      '',
      'The link is single-use and expires soon. If you did not request it, you can ignore this email.',
    ].join('\n'),
  });
}

/**
 * Hosted hardening (phase 4 §3): every email-link login notifies the
 * account's address — the best early warning that a mailbox has been
 * compromised. Only sent when SMTP is configured: on a local
 * console-only install it would just spam the server log (the link
 * itself already prints there).
 * @param {{ email?: string|null }} account
 */
async function sendLoginNotificationEmail(account) {
  if (!process.env.SMTP_HOST) {
    debug(`SMTP unset — skipping sign-in notification (to=${account.email})`);
    return { delivered: false, skipped: true };
  }
  return sendMail({
    to: String(account.email),
    subject: `New sign-in to your ${getAppName()} account`,
    text: [
      `A new sign-in link was just used to access your ${getAppName()} account.`,
      '',
      'If this was you, no action is needed.',
      'If this was not you, someone may have access to your mailbox:',
      'secure the mailbox, then sign in with a fresh link and review your account.',
    ].join('\n'),
  });
}

/**
 * Notice to the OLD address after an email change completes (phase 4
 * §3): the previous address keeps hearing from the account so a
 * hijacked change cannot silently take over the recovery root. Skipped
 * when SMTP is unset, like the sign-in notification.
 * @param {string} oldEmail
 */
async function sendEmailChangeNoticeEmail(oldEmail) {
  if (!process.env.SMTP_HOST) {
    debug(`SMTP unset — skipping email-change notice (to=${oldEmail})`);
    return { delivered: false, skipped: true };
  }
  return sendMail({
    to: String(oldEmail),
    subject: `Your ${getAppName()} email address was changed`,
    text: [
      `The email address on your ${getAppName()} account was just changed.`,
      '',
      'If you requested this change, no action is needed.',
      'If you did not, someone may have access to your account:',
      'sign in via a link sent to your mailbox and change the address back.',
    ].join('\n'),
  });
}

/**
 * Device/TV sign-in email (phase 6 flow B): opens the activation page
 * after proving mailbox control. Console-logged when SMTP is unset.
 * @param {{ email: string, deviceName?: string }} opts
 * @param {string} linkUrl
 */
async function sendDeviceLoginEmail({ email, deviceName }, linkUrl) {
  const name = deviceName || 'a device';
  return sendMail({
    to: String(email),
    subject: `Sign in to ${getAppName()} on ${name}`,
    text: [
      `Sign in to ${getAppName()} on ${name} by opening this link:`,
      '',
      linkUrl,
      '',
      'The link is single-use and expires soon. If you did not request it, you can ignore this email.',
    ].join('\n'),
  });
}

/**
 * Optional confirmation after a device is approved (phase 6 §5).
 * Skipped when SMTP is unset (local console installs).
 * @param {{ email?: string|null }} account
 * @param {string} deviceName
 */
async function sendDeviceApprovedNoticeEmail(account, deviceName) {
  if (!process.env.SMTP_HOST) {
    debug(`SMTP unset — skipping device-approved notice (to=${account.email})`);
    return { delivered: false, skipped: true };
  }
  return sendMail({
    to: String(account.email),
    subject: `New device signed in: ${deviceName}`,
    text: [
      `A device named "${deviceName}" was just approved for your ${getAppName()} account.`,
      '',
      'If this was you, no action is needed.',
      'If this was not you, revoke the token under Settings → API tokens.',
    ].join('\n'),
  });
}

/**
 * Passkey revoked due to counter regression (possible clone).
 * Skipped when SMTP is unset.
 * @param {{ email?: string|null }} account
 * @param {string} [passkeyName]
 */
async function sendPasskeyRevokedEmail(account, passkeyName) {
  if (!process.env.SMTP_HOST) {
    debug(`SMTP unset — skipping passkey-revoked notice (to=${account.email})`);
    return { delivered: false, skipped: true };
  }
  const label = passkeyName || 'A passkey';
  return sendMail({
    to: String(account.email),
    subject: `A ${getAppName()} passkey was revoked`,
    text: [
      `${label} on your ${getAppName()} account was revoked because it looked like a cloned authenticator.`,
      '',
      'You can still sign in with an email link, then add a new passkey under Settings.',
      'If you did not expect this, secure your mailbox and review your account.',
    ].join('\n'),
  });
}

module.exports = {
  appUrl,
  sendMail,
  sendLoginLinkEmail,
  sendLoginNotificationEmail,
  sendEmailChangeNoticeEmail,
  sendDeviceLoginEmail,
  sendDeviceApprovedNoticeEmail,
  sendPasskeyRevokedEmail,
};
