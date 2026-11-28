// global test, expect, describe, it, afterEach
const mockSendMail = jest.fn().mockResolvedValue({});

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail: mockSendMail })),
}));

const mailer = require('./mailer');

const savedSmtpHost = process.env.SMTP_HOST;
const savedSmtpFrom = process.env.SMTP_FROM;

describe('sign-in notification (phase 4 §3)', () => {
  afterEach(() => {
    if (savedSmtpHost === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = savedSmtpHost;
    if (savedSmtpFrom === undefined) delete process.env.SMTP_FROM;
    else process.env.SMTP_FROM = savedSmtpFrom;
  });

  it('sends when SMTP is configured', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    const out = await mailer.sendLoginNotificationEmail({ email: 'user@example.com' });
    expect(out.delivered).toBe(true);
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'user@example.com',
      subject: 'New sign-in to your Watchlist account',
    }));
  });

  it('skips when SMTP is unset (local console installs)', async () => {
    delete process.env.SMTP_HOST;
    const out = await mailer.sendLoginNotificationEmail({ email: 'user@example.com' });
    expect(out).toEqual({ delivered: false, skipped: true });
  });
});

describe('email-change notice (phase 4 §3)', () => {
  afterEach(() => {
    if (savedSmtpHost === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = savedSmtpHost;
  });

  it('sends to the old address when SMTP is configured', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    const out = await mailer.sendEmailChangeNoticeEmail('old@example.com');
    expect(out.delivered).toBe(true);
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'old@example.com',
      subject: 'Your Watchlist email address was changed',
    }));
  });

  it('skips when SMTP is unset', async () => {
    delete process.env.SMTP_HOST;
    const out = await mailer.sendEmailChangeNoticeEmail('old@example.com');
    expect(out).toEqual({ delivered: false, skipped: true });
  });
});
