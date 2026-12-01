// global test, expect, describe, it, jest, beforeEach
const mountVoteSessionRoutes = require('./vote_sessions');

jest.mock('../auth/require_auth', () => ({
  createRequireAuth: () => (req, res, next) => next(),
}));

jest.mock('../vote_session_service', () => {
  const actual = jest.requireActual('../vote_session_service');
  const mocks = {
    findByCode: jest.fn(),
    startSession: jest.fn(),
    buildSessionResponse: jest.fn(),
    resolveParticipant: jest.fn(),
    // Routes read tenant models through the service (service.models).
    models: {},
  };
  const MockVoteSessionService = jest.fn(() => mocks);
  // eslint-disable-next-line no-underscore-dangle
  MockVoteSessionService.__mocks = mocks;
  return {
    ...actual,
    VoteSessionService: MockVoteSessionService,
  };
});

const { VoteSessionService } = require('../vote_session_service');

// eslint-disable-next-line no-underscore-dangle
const serviceMocks = VoteSessionService.__mocks;

function captureRoutes() {
  const handlers = {};
  const post = jest.fn((path, ...fns) => {
    handlers[path] = fns[fns.length - 1];
  });
  const get = jest.fn((path, ...fns) => {
    handlers[path] = fns[fns.length - 1];
  });
  mountVoteSessionRoutes({ post, get }, {
    authProvider: { requireLogin: jest.fn() },
    receiverFactory: {},
    traktClient: {},
    playWatchable: jest.fn(),
  });
  return handlers;
}

function mockRes() {
  const res = {
    status: jest.fn(() => res),
    json: jest.fn(() => res),
  };
  return res;
}

async function invokeHandler(handler, req, res) {
  handler(req, res, jest.fn());
  // Flush the handler's await chain (resolveTenant + service mocks).
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}

describe('vote_sessions routes', () => {
  it('registers vote session endpoints with rate-limit middleware', () => {
    const post = jest.fn();
    const get = jest.fn();
    const apiRouter = { post, get };
    mountVoteSessionRoutes(apiRouter, {
      authProvider: { requireLogin: jest.fn() },
      receiverFactory: {},
      traktClient: {},
      playWatchable: jest.fn(),
    });
    expect(post).toHaveBeenCalledWith('/vote-sessions', expect.any(Function), expect.any(Function));
    // Open reads: [limiter, handler].
    expect(get).toHaveBeenCalledWith('/vote-sessions/:code', expect.any(Function), expect.any(Function));
    expect(get).toHaveBeenCalledWith('/vote-sessions/:code/img/:watchableId', expect.any(Function), expect.any(Function));
    // Open mutations: [limiter, handler].
    expect(post).toHaveBeenCalledWith('/vote-sessions/:code/join', expect.any(Function), expect.any(Function));
    expect(post).toHaveBeenCalledWith('/vote-sessions/:code/start', expect.any(Function), expect.any(Function));
    expect(post).toHaveBeenCalledWith('/vote-sessions/:code/vote', expect.any(Function), expect.any(Function));
    expect(post).toHaveBeenCalledWith('/vote-sessions/:code/cancel', expect.any(Function), expect.any(Function));
    expect(post).toHaveBeenCalledWith('/vote-sessions/:code/play-winner', expect.any(Function), expect.any(Function));
  });
});

describe('POST /vote-sessions/:code/start', () => {
  let handlers;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = captureRoutes();
  });

  it('returns 400 when participantId or participantToken is missing', async () => {
    const req = {
      params: { code: 'ABC123' },
      body: { participantId: 'p1' },
      account: { id: 1 },
      tenant: { models: { VoteParticipant: { findOne: jest.fn() } } },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue({ id: 'session-1', code: 'ABC123' });

    await invokeHandler(handlers['/vote-sessions/:code/start'], req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'participantId and participantToken are required',
    });
  });

  it('returns 403 when the participant token does not validate', async () => {
    const req = {
      params: { code: 'ABC123' },
      body: { participantId: 'p1', participantToken: 'bogus' },
      account: { id: 1 },
      tenant: { models: {} },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue({ id: 'session-1', code: 'ABC123' });
    const err = new Error('Invalid participant credentials');
    err.status = 403;
    serviceMocks.resolveParticipant.mockRejectedValue(err);

    await invokeHandler(handlers['/vote-sessions/:code/start'], req, res);

    expect(serviceMocks.resolveParticipant).toHaveBeenCalledWith({ id: 'session-1', code: 'ABC123' }, 'p1', 'bogus');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ message: 'Invalid participant credentials' });
  });

  it('starts session for a valid participant', async () => {
    const session = { id: 'session-1', code: 'ABC123', status: 'lobby' };
    const updated = { ...session, status: 'active' };
    const req = {
      params: { code: 'ABC123' },
      body: { participantId: 'p1', participantToken: 'secret' },
      account: { id: 1 },
      tenant: { models: {} },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue(session);
    serviceMocks.resolveParticipant.mockResolvedValue({ id: 'p1' });
    serviceMocks.startSession.mockResolvedValue(updated);
    serviceMocks.buildSessionResponse.mockResolvedValue({ code: 'ABC123', status: 'active' });

    await invokeHandler(handlers['/vote-sessions/:code/start'], req, res);

    expect(serviceMocks.startSession).toHaveBeenCalledWith(session);
    expect(res.json).toHaveBeenCalledWith({ code: 'ABC123', status: 'active' });
  });
});

describe('POST /vote-sessions/:code/vote', () => {
  let handlers;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = captureRoutes();
  });

  it('returns 400 when the participant secret is missing', async () => {
    const req = {
      params: { code: 'ABC123' },
      body: { participantId: 'p1', vote: 'want' },
      account: { id: 1 },
      tenant: { models: {} },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue({ id: 'session-1', code: 'ABC123' });

    await invokeHandler(handlers['/vote-sessions/:code/vote'], req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'participantId, participantToken and vote are required',
    });
  });

  it('passes the participant secret through to castVote', async () => {
    const session = { id: 'session-1', code: 'ABC123', status: 'active' };
    const req = {
      params: { code: 'ABC123' },
      body: {
        participantId: 'p1', participantToken: 'secret', vote: 'want', watchableId: '7',
      },
      account: { id: 1 },
      tenant: { models: {} },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue(session);
    serviceMocks.resolveParticipant.mockResolvedValue({ id: 'p1' });
    serviceMocks.castVote = jest.fn().mockResolvedValue(session);
    serviceMocks.buildSessionResponse.mockResolvedValue({ code: 'ABC123' });

    await invokeHandler(handlers['/vote-sessions/:code/vote'], req, res);

    expect(serviceMocks.castVote).toHaveBeenCalledWith(session, {
      participantId: 'p1',
      participantToken: 'secret',
      vote: 'want',
      watchableId: 7,
    });
    expect(res.json).toHaveBeenCalledWith({ code: 'ABC123' });
  });
});

describe('POST /vote-sessions/:code/join', () => {
  let handlers;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = captureRoutes();
  });

  it('returns the single-use participantToken alongside participantId', async () => {
    const req = {
      params: { code: 'ABC123' },
      body: { displayName: 'Alice' },
      account: { id: 1 },
      tenant: { models: {} },
    };
    const res = mockRes();
    serviceMocks.findByCode.mockResolvedValue(null);
    serviceMocks.buildSessionResponse.mockResolvedValue({ code: 'ABC123', status: 'lobby' });
    serviceMocks.joinSession = jest.fn().mockResolvedValue({
      participant: { id: 'p1' },
      session: { id: 'session-1' },
      participantToken: 'minted-secret',
    });

    await invokeHandler(handlers['/vote-sessions/:code/join'], req, res);

    expect(serviceMocks.joinSession).toHaveBeenCalledWith('ABC123', 'Alice');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      participantId: 'p1',
      participantToken: 'minted-secret',
    }));
  });
});
