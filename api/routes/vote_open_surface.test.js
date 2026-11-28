// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
const path = require('path');
const mountVoteSessionRoutes = require('./vote_sessions');
const { VoteSessionService, STATUS } = require('../vote_session_service');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');
const { sha256Hex } = require('../auth/account_tokens');

// Meta migrations run per file; allow generous time under load.
jest.setTimeout(60000);

/**
 * Open vote surface (phase 4): the unauthenticated code-keyed routes
 * against a real meta DB + real tenant DB — host-status enforcement,
 * index-row sweeps, participant tokens, and per-IP budgets.
 */
let fixture;
let models;
let tenants;
let host;
let tenantModels;
let listId;
let watchableIds;
let ipCounter = 0;

function makeReq(overrides = {}) {
  ipCounter += 1;
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    ip: `192.0.2.${ipCounter % 250}`,
    session: { regenerate(cb) { cb(); }, destroy(cb) { cb(); } },
    ...overrides,
  };
}

function makeRes() {
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const res = {
    headers: {},
    statusCode: 200,
    finished,
    status(code) { res.statusCode = code; return res; },
    json(body) { res.body = body; finish(); return res; },
    send(body) { res.body = body; finish(); return res; },
    set(name, value) { res.headers[name] = value; return res; },
  };
  return res;
}

function makeRouter() {
  const routesByMethod = { get: {}, post: {} };
  const router = {
    get: jest.fn((p, ...handlers) => { routesByMethod.get[p] = handlers; }),
    post: jest.fn((p, ...handlers) => { routesByMethod.post[p] = handlers; }),
  };
  return { router, routesByMethod };
}

/** Walk a full middleware chain (limiters included) like the auth tests. */
async function callRoute(chain, req, res) {
  let index = 0;
  const pipeline = new Promise((resolve, reject) => {
    let next;
    const run = () => {
      const handler = chain[index];
      try {
        Promise.resolve(handler(req, res, next)).catch(reject);
      } catch (err) {
        reject(err);
      }
    };
    next = (err) => {
      if (err) {
        reject(err);
        return;
      }
      index += 1;
      if (index >= chain.length) {
        resolve();
        return;
      }
      run();
    };
    run();
  });
  await Promise.race([pipeline, res.finished]);
}

async function seedSession() {
  const service = new VoteSessionService({ models: tenantModels });
  const session = await service.createSession({ listId });
  await models.VoteCodeIndex.create({
    code: session.code,
    account_id: host.id,
    vote_session_id: session.id,
    // Index rows live as long as the session might: same 4h TTL.
    expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000),
  });
  return { service, session };
}

beforeAll(async () => {
  fixture = await setupMetaDb();
  ({ models } = fixture.meta);
  tenants = configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  host = await models.Account.create({ email: 'vote-host@example.com' });
  const handle = await tenants.forAccount(host.id);
  tenantModels = handle.models;
  const list = await tenantModels.List.create({ name: 'Open surface', position: 1 });
  listId = list.id;
  watchableIds = [];
  const titles = ['Alpha', 'Bravo', 'Charlie'];
  for (let i = 0; i < titles.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const w = await tenantModels.Watchable.create({
      title: titles[i], list_id: listId, media_type: 'movie', web_url: 'https://example.com/play',
    });
    watchableIds.push(w.id);
  }
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
});

beforeEach(async () => {
  await tenantModels.VoteCast.destroy({ where: {} });
  await tenantModels.VoteParticipant.destroy({ where: {} });
  await tenantModels.VoteSession.destroy({ where: {} });
  await models.VoteCodeIndex.destroy({ where: {} });
});

describe('open vote surface (phase 4)', () => {
  let routes;

  beforeAll(() => {
    const captured = makeRouter();
    routes = captured.routesByMethod;
    mountVoteSessionRoutes(captured.router, {
      authProvider: { requireLogin: jest.fn() },
      traktClient: null,
      playWatchable: jest.fn(),
    });
  });

  it('joins, starts and votes with the per-participant token', async () => {
    const { session } = await seedSession();

    const joinRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
      params: { code: session.code },
      body: { displayName: 'Alice' },
    }), joinRes);
    expect(joinRes.statusCode).toBe(200);
    const { participantId, participantToken } = joinRes.body;
    expect(participantId).toBeTruthy();
    expect(participantToken).toMatch(/^[0-9a-f]{64}$/);

    const stored = await tenantModels.VoteParticipant.findByPk(participantId);
    expect(stored.token_hash).toBe(sha256Hex(participantToken));

    const startRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/start'], makeReq({
      params: { code: session.code },
      body: { participantId, participantToken },
    }), startRes);
    expect(startRes.statusCode).toBe(200);
    expect(startRes.body.status).toBe(STATUS.ACTIVE);

    const voteRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/vote'], makeReq({
      params: { code: session.code },
      body: {
        participantId,
        participantToken,
        vote: 'want',
        watchableId: startRes.body.currentCandidate.id,
      },
    }), voteRes);
    expect(voteRes.statusCode).toBe(200);
    // Sole participant, unanimous want → the title advanced to finalists.
    expect(voteRes.body.finalists.map((f) => f.id))
      .toEqual([startRes.body.currentCandidate.id]);
  });

  it('rejects a forged participant secret with 403', async () => {
    const { session } = await seedSession();
    const joinRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
      params: { code: session.code },
      body: { displayName: 'Bob' },
    }), joinRes);
    const { participantId, participantToken } = joinRes.body;

    const startRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/start'], makeReq({
      params: { code: session.code },
      body: { participantId, participantToken },
    }), startRes);

    const forgedRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/vote'], makeReq({
      params: { code: session.code },
      body: {
        participantId,
        participantToken: 'f'.repeat(64),
        vote: 'want',
        watchableId: startRes.body.currentCandidate.id,
      },
    }), forgedRes);
    expect(forgedRes.statusCode).toBe(403);
    expect(forgedRes.body).toEqual({ message: 'Invalid participant credentials' });
    expect(await tenantModels.VoteCast.count()).toBe(0);
  });

  it('treats a disabled host exactly like an unknown code', async () => {
    const { session } = await seedSession();
    await models.Account.update(
      { status: 'disabled' },
      { where: { id: host.id } },
    );

    const getRes = makeRes();
    await callRoute(routes.get['/vote-sessions/:code'], makeReq({
      params: { code: session.code },
    }), getRes);
    expect(getRes.statusCode).toBe(404);

    const joinRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
      params: { code: session.code },
      body: { displayName: 'Eve' },
    }), joinRes);
    expect(joinRes.statusCode).toBe(404);

    await models.Account.update(
      { status: 'active' },
      { where: { id: host.id } },
    );
    const backRes = makeRes();
    await callRoute(routes.get['/vote-sessions/:code'], makeReq({
      params: { code: session.code },
    }), backRes);
    expect(backRes.statusCode).toBe(200);
  });

  it('sweeps an expired index row on access', async () => {
    const { session } = await seedSession();
    await models.VoteCodeIndex.update(
      { expires_at: new Date(Date.now() - 1000) },
      { where: { code: session.code } },
    );

    const res = makeRes();
    await callRoute(routes.get['/vote-sessions/:code'], makeReq({
      params: { code: session.code },
    }), res);
    expect(res.statusCode).toBe(404);
    expect(await models.VoteCodeIndex.count({ where: { code: session.code } })).toBe(0);
  });

  it('sweeps the index row when a read cancels an expired session', async () => {
    const { session } = await seedSession();
    // The session itself is past its TTL; the index row is not.
    await tenantModels.VoteSession.update(
      { expires_at: new Date(Date.now() - 1000) },
      { where: { id: session.id } },
    );

    const first = makeRes();
    await callRoute(routes.get['/vote-sessions/:code'], makeReq({
      params: { code: session.code },
    }), first);
    expect(first.statusCode).toBe(200);
    expect(first.body.status).toBe(STATUS.CANCELLED);
    expect(await models.VoteCodeIndex.count({ where: { code: session.code } })).toBe(0);

    const second = makeRes();
    await callRoute(routes.get['/vote-sessions/:code'], makeReq({
      params: { code: session.code },
    }), second);
    expect(second.statusCode).toBe(404);
  });

  it('rate limits open mutations at the per-IP budget with Retry-After', async () => {
    const { session } = await seedSession();
    const fixedIp = '198.51.100.7';
    let blocked;
    for (let i = 0; i < 31; i += 1) {
      const res = makeRes();
      // eslint-disable-next-line no-await-in-loop
      await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
        ip: fixedIp,
        params: { code: session.code },
        body: { displayName: `Player ${i}` },
      }), res);
      if (res.statusCode === 429) {
        blocked = res;
        break;
      }
    }
    expect(blocked).toBeDefined();
    expect(Number(blocked.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(blocked.body).toEqual({ message: 'Too many vote actions from this address, slow down.' });
  });

  it('rate limits open reads at the per-IP budget', async () => {
    const { session } = await seedSession();
    const fixedIp = '198.51.100.9';
    // VOTE_READ_IP is 300/min — sized for a party sharing one NAT IP
    // (5s polling across ~25 clients), not for a single user.
    let blocked;
    for (let i = 0; i < 301; i += 1) {
      const res = makeRes();
      // eslint-disable-next-line no-await-in-loop
      await callRoute(routes.get['/vote-sessions/:code'], makeReq({
        ip: fixedIp,
        params: { code: session.code },
      }), res);
      if (res.statusCode === 429) {
        blocked = res;
        break;
      }
    }
    expect(blocked).toBeDefined();
    expect(Number(blocked.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });

  it('concurrent final votes advance the session exactly once', async () => {
    const { service, session } = await seedSession();
    const join = async (name) => {
      const res = makeRes();
      await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
        params: { code: session.code },
        body: { displayName: name },
      }), res);
      return res.body;
    };
    const alice = await join('Alice');
    const bob = await join('Bob');

    await service.startSession(await service.findByCode(session.code));

    const current = (await service.findByCode(session.code)).current_watchable_id;
    await Promise.allSettled([
      service.castVote(session, {
        participantId: alice.participantId,
        participantToken: alice.participantToken,
        vote: 'want',
      }),
      service.castVote(session, {
        participantId: bob.participantId,
        participantToken: bob.participantToken,
        vote: 'want',
      }),
    ]);

    const after = await service.findByCode(session.code);
    // Sequelize's JSON datatype may hand back either the parsed array or
    // its serialized form depending on the read path.
    const finalists = Array.isArray(after.finalist_ids)
      ? after.finalist_ids
      : JSON.parse(after.finalist_ids);
    // Both votes landed for the same item and the session advanced to
    // the next candidate exactly once — no duplicated finalist, no
    // skipped item (the phase 4 §6 race).
    expect(finalists).toEqual([current]);
    expect(after.current_watchable_id).not.toBeNull();
    expect(after.current_watchable_id).not.toBe(current);
  });

  it('a cancel racing a vote can never be resurrected by the vote', async () => {
    const { service, session } = await seedSession();
    const joinRes = makeRes();
    await callRoute(routes.post['/vote-sessions/:code/join'], makeReq({
      params: { code: session.code },
      body: { displayName: 'Racer' },
    }), joinRes);
    const { participantId, participantToken } = joinRes.body;
    await service.startSession(await service.findByCode(session.code));

    // Whatever the interleaving, the terminal state is cancelled: the
    // vote either rejects on the under-lock re-read, or completes first
    // — and the cancel still lands after it.
    await Promise.allSettled([
      service.castVote(session, { participantId, participantToken, vote: 'want' }),
      service.cancelSession(session),
    ]);

    const after = await service.findByCode(session.code);
    expect(after.status).toBe(STATUS.CANCELLED);
  });
});
