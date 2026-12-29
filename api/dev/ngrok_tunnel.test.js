const ngrok = require('@ngrok/ngrok');
const { startNgrokTunnel, stopNgrokTunnel } = require('./ngrok_tunnel');

jest.mock('@ngrok/ngrok', () => ({
  forward: jest.fn(),
}));

describe('ngrok_tunnel', () => {
  const saved = {};

  beforeEach(() => {
    ['NGROK_ENABLED', 'NGROK_AUTHTOKEN', 'NGROK_DOMAIN', 'APP_URL'].forEach((k) => {
      saved[k] = process.env[k];
      delete process.env[k];
    });
    ngrok.forward.mockReset();
  });

  afterEach(async () => {
    await stopNgrokTunnel();
    Object.keys(saved).forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });

  test('returns null when disabled', async () => {
    const url = await startNgrokTunnel({ port: 8000 });
    expect(url).toBeNull();
    expect(ngrok.forward).not.toHaveBeenCalled();
  });

  test('throws when enabled without authtoken', async () => {
    process.env.NGROK_ENABLED = 'true';
    await expect(startNgrokTunnel({ port: 8000 })).rejects.toThrow('NGROK_AUTHTOKEN');
  });

  test('starts tunnel and returns public url', async () => {
    process.env.NGROK_ENABLED = 'true';
    process.env.NGROK_AUTHTOKEN = 'token-123';
    const close = jest.fn().mockResolvedValue(undefined);
    ngrok.forward.mockResolvedValue({ url: () => 'https://example.ngrok-free.app/', close });

    const url = await startNgrokTunnel({ port: 9980 });

    expect(url).toBe('https://example.ngrok-free.app');
    expect(ngrok.forward).toHaveBeenCalledWith({
      addr: 9980,
      authtoken: 'token-123',
    });
  });

  test('passes reserved domain when configured', async () => {
    process.env.NGROK_ENABLED = 'true';
    process.env.NGROK_AUTHTOKEN = 'token-123';
    process.env.NGROK_DOMAIN = 'pelican-immune-remarkably.ngrok-free.app';
    const close = jest.fn().mockResolvedValue(undefined);
    ngrok.forward.mockResolvedValue({ url: () => 'https://pelican-immune-remarkably.ngrok-free.app', close });

    const url = await startNgrokTunnel({ port: 8000 });

    expect(url).toBe('https://pelican-immune-remarkably.ngrok-free.app');
    expect(ngrok.forward).toHaveBeenCalledWith({
      addr: 8000,
      authtoken: 'token-123',
      domain: 'pelican-immune-remarkably.ngrok-free.app',
    });
  });
});
