const debug = require('debug')('watchlist:mailer');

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
    subject: 'Your Watchlist sign-in link',
    text: [
      'Sign in to Watchlist by opening this link:',
      '',
      linkUrl,
      '',
      'The link is single-use and expires soon. If you did not request it, you can ignore this email.',
    ].join('\n'),
  });
}

module.exports = {
  appUrl,
  sendMail,
  sendLoginLinkEmail,
};
