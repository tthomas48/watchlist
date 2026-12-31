const crypto = require('crypto');
const debug = require('debug')('watchlist:atproto:oauth');
const { metaDb } = require('../meta_db');
const mailer = require('../auth/mailer');
const { encryptJson, decryptJson } = require('./crypto');
const { createOAuthStateStore } = require('./state_store');
const { resolveDidIdentity } = require('./identity');

let clientPromise;
const pendingSessions = new Map(); // did -> session (when row not linked yet)
const locks = new Map();

async function requestLock(name, fn) {
  const prev = locks.get(name) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  locks.set(name, prev.then(() => current));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(name) === current) locks.delete(name);
  }
}

/** @returns {boolean} */
function atprotoEnabled() {
  return String(process.env.ATPROTO_ENABLED || '').trim().toLowerCase() === 'true';
}

/** @returns {string} */
function appBaseUrl() {
  return mailer.appUrl().replace(/\/$/, '');
}

/**
 * Scope for Popfeed list/item/log writes. Configurable because granular scope
 * support varies by PDS (Phase 0.2).
 *
 * When ATPROTO_SPACES_ENABLED=true, also request Creditsroll library space
 * scopes (personal space, authority=self). No fallback: PDS must support spaces.
 */
function atprotoScope() {
  const base = String(process.env.ATPROTO_SCOPE || 'atproto transition:generic').trim();
  const spaces = String(process.env.ATPROTO_SPACES_ENABLED || '').trim().toLowerCase() === 'true';
  if (!spaces) return base;
  const spaceScopes = [
    'space:app.creditsroll.library?authority=self&manage=create&manage=update&manage=delete',
    'space:app.creditsroll.library?authority=self',
  ];
  const parts = new Set(base.split(/\s+/).filter(Boolean));
  spaceScopes.forEach((s) => parts.add(s));
  return Array.from(parts).join(' ');
}

function clientMetadata() {
  const base = appBaseUrl();
  return {
    client_id: `${base}/api/auth/atproto/client-metadata.json`,
    client_name: process.env.ATPROTO_CLIENT_NAME || 'Creditsroll',
    client_uri: base,
    redirect_uris: [`${base}/api/auth/atproto/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    scope: atprotoScope(),
    response_types: ['code'],
    application_type: 'web',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'ES256',
    dpop_bound_access_tokens: true,
    jwks_uri: `${base}/api/auth/atproto/jwks.json`,
  };
}

async function getKeyset() {
  // Persist a single ES256 private JWK in AppConfig so client metadata/JWKS is
  // stable across restarts. Stored in control-plane DB (sensitive, never export).
  // eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
  const { JoseKey } = await import('@atproto/jwk-jose');
  const { AppConfig } = metaDb().models;
  let row = await AppConfig.findByPk('atproto.oauth.jwk_es256');
  if (!row) {
    const key = await JoseKey.generate(['ES256'], undefined, 'atproto-key-1');
    const jwk = JSON.stringify(key.privateJwk);
    [row] = await AppConfig.findOrCreate({
      where: { key: 'atproto.oauth.jwk_es256' },
      defaults: { value: jwk },
    });
    if (row.value !== jwk) {
      // Race: another process created it; use stored value.
    }
  }
  let jwkValue = row.value;
  if (!jwkValue || jwkValue[0] !== '{') {
    const key = await JoseKey.generate(['ES256'], undefined, 'atproto-key-1');
    jwkValue = JSON.stringify(key.privateJwk);
    await row.update({ value: jwkValue });
  } else {
    // Normalize older/stored keys: `use` is deprecated for private JWKs.
    try {
      const parsed = JSON.parse(jwkValue);
      if (parsed && parsed.use) {
        delete parsed.use;
        if (!parsed.key_ops) parsed.key_ops = ['sign'];
        jwkValue = JSON.stringify(parsed);
        await row.update({ value: jwkValue });
      }
    } catch {
      // fall through to fromImportable which will throw a useful error
    }
  }
  const key = await JoseKey.fromImportable(jwkValue, 'atproto-key-1');
  return [key];
}

function encodeState(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function decodeState(value) {
  try {
    return JSON.parse(Buffer.from(String(value || ''), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

async function getClient() {
  if (clientPromise) return clientPromise;
  clientPromise = (async () => {
    // eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
    const { NodeOAuthClient } = await import('@atproto/oauth-client-node');
    const keyset = await getKeyset();
    const stateStore = createOAuthStateStore();
    const sessionStore = {
      async set(sub, session) {
        const { AtprotoIdentity } = metaDb().models;
        const row = await AtprotoIdentity.findOne({ where: { did: sub } });
        if (!row) {
          debug(`sessionStore.set pending for unlinked DID ${sub}`);
          pendingSessions.set(sub, session);
          return;
        }
        await row.update({ encrypted_session: encryptJson(session), revoked_at: null });
      },
      async get(sub) {
        const { AtprotoIdentity } = metaDb().models;
        const row = await AtprotoIdentity.findOne({ where: { did: sub } });
        if (!row || !row.encrypted_session) return pendingSessions.get(sub);
        try {
          const data = decryptJson(row.encrypted_session);
          // Normalize DPoP JWK for newer jose key validation / older stored shapes.
          if (data && data.dpopJwk) {
            if (typeof data.dpopJwk === 'string') {
              try { data.dpopJwk = JSON.parse(data.dpopJwk); } catch { /* ignore */ }
            }
            if (data.dpopJwk && typeof data.dpopJwk === 'object') {
              if (data.dpopJwk.use) {
                delete data.dpopJwk.use;
                if (!data.dpopJwk.key_ops) data.dpopJwk.key_ops = ['sign'];
              }
            }
          }
          // Some stores may have nested key material; normalize common shape.
          if (data && data.dpopKey && !data.dpopJwk && typeof data.dpopKey === 'object') {
            const jwk = data.dpopKey.privateJwk || data.dpopKey.jwk || data.dpopKey;
            if (jwk && typeof jwk === 'object') data.dpopJwk = jwk;
          }
          return data;
        } catch (e) {
          debug(`sessionStore.get decrypt/read failed for ${sub}: ${e.message}`);
          return undefined;
        }
      },
      async del(sub) {
        pendingSessions.delete(sub);
        const { AtprotoIdentity } = metaDb().models;
        const row = await AtprotoIdentity.findOne({ where: { did: sub } });
        if (row) await row.update({ encrypted_session: null, revoked_at: new Date() });
      },
    };

    const handleResolver = String(process.env.ATPROTO_HANDLE_RESOLVER || '').trim() || undefined;
    if (handleResolver) {
      debug(`using custom ATProto handle resolver: ${handleResolver}`);
    }

    return new NodeOAuthClient({
      clientMetadata: clientMetadata(),
      keyset,
      requestLock,
      ...(handleResolver ? { handleResolver } : {}),
      stateStore: {
        // Return the store promises: the client awaits them, and a dropped
        // `set` would hand out an authorize URL whose state row never lands
        // (the callback would then 400). `del` is best-effort cleanup.
        async set(key, internalState) { return stateStore.set(key, internalState); },
        async get(key) { return stateStore.get(key); },
        async del(key) {
          return stateStore.del(key).catch((e) => debug(`state del failed: ${e.message}`));
        },
      },
      sessionStore,
    });
  })();
  return clientPromise;
}

/**
 * Build the OAuth state handed to the client. The library stores it
 * server-side in the state store (keyed by its own random `state` nonce) and
 * returns it on callback, so every field the callback needs — mode and the
 * post-login returnTo (e.g. /activate/<code> for a pending TV sign-in) —
 * must be encoded here, or the callback silently falls back to '/'.
 * @param {string} handle
 * @param {{ accountId?: number|null, mode?: 'login'|'link', returnTo?: string|null }} opts
 */
async function startAuthorization(handle, { accountId, mode, returnTo }) {
  const client = await getClient();
  const state = encodeState({
    accountId,
    mode,
    returnTo,
    nonce: crypto.randomBytes(8).toString('hex'),
  });
  const url = await client.authorize(handle, { state });
  return { url: String(url) };
}

async function handleCallback(params) {
  const client = await getClient();
  const { session, state } = await client.callback(params);
  const decoded = decodeState(state) || {};
  return { session, state: decoded, did: session.did };
}

function consumePendingSession(did) {
  const session = pendingSessions.get(did);
  pendingSessions.delete(did);
  return session;
}

module.exports = {
  atprotoEnabled,
  appBaseUrl,
  atprotoScope,
  clientMetadata,
  getClient,
  startAuthorization,
  handleCallback,
  consumePendingSession,
  resolveDidIdentity,
};
