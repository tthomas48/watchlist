const debug = require('debug')('watchlist:atproto:space');

const SPACE_TYPE = 'app.creditsroll.library';
const SPACE_SKEY = 'self';

const SETTINGS_COLLECTION = 'app.creditsroll.settings';
const STREAMING_PREFS_COLLECTION = 'app.creditsroll.streamingPrefs';
const MOOD_MAP_COLLECTION = 'app.creditsroll.moodMap';
const LIST_PREFS_COLLECTION = 'app.creditsroll.listPrefs';

let spaceRefModPromise;
let SpaceRefCtor;

async function getSpaceRef() {
  if (!spaceRefModPromise) {
    // eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
    spaceRefModPromise = import('@atproto/lex-space');
  }
  const mod = await spaceRefModPromise;
  SpaceRefCtor = mod.SpaceRef || SpaceRefCtor;
  return mod.SpaceRef;
}

/**
 * Minimal space schema compatible with @atproto/lex-space SpaceClient/SpaceReader.
 * We avoid generated lex schemas; this provides the fields the SDK reads.
 */
function librarySpaceSchema() {
  return {
    $type: SPACE_TYPE,
    spaceType: SPACE_TYPE,
    key: 'literal:self',
    collections: [
      { $type: SETTINGS_COLLECTION },
      { $type: STREAMING_PREFS_COLLECTION },
      { $type: MOOD_MAP_COLLECTION },
      { $type: LIST_PREFS_COLLECTION },
    ],
    spaceRefFor(authority, skey = SPACE_SKEY) {
      const actual = skey == null ? SPACE_SKEY : String(skey);
      if (actual !== SPACE_SKEY) {
        throw new Error(`Unsupported library space key: ${actual}`);
      }
      if (!SpaceRefCtor) {
        throw new Error('SpaceRef not loaded; call librarySpaceRef() before spaceRefFor()');
      }
      return SpaceRefCtor.parse(`at:space/${authority}/${SPACE_TYPE}/${actual}`);
    },
  };
}

async function librarySpaceRef(authorityDid) {
  const SpaceRef = await getSpaceRef();
  return SpaceRef.parse(`at:space/${authorityDid}/${SPACE_TYPE}/${SPACE_SKEY}`);
}

async function openLibrarySpace(session) {
  // eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
  const { SpaceClient, personalspace } = await import('@atproto/lex-space');
  // eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
  const { Client } = await import('@atproto/lex');

  if (!session?.did) throw new Error('ATProto session is missing DID');
  const client = new Client(session);
  const schema = librarySpaceSchema();
  const ref = await librarySpaceRef(session.did);
  // @atproto-labs/fetch requires an explicit safeFetch on server runtimes.
  const safeFetch = globalThis.fetch;
  if (typeof safeFetch !== 'function') {
    throw new Error('global fetch is required for ATProto space access');
  }

  try {
    const space = SpaceClient.openSpace(schema, ref, {
      agent: client.agent || client,
      safeFetch,
    });
    // Touch the space to ensure access (credential exchange).
    await space.authorize();
    return {
      space, client, ref, created: false,
    };
  } catch (e) {
    const msg = String(e?.message || e);
    const errName = String(e?.error || e?.name || '');
    debug(`open space failed (${errName}): ${msg}`);
    // If not found, create it (personal space policy).
    if (errName === 'SpaceNotFound' || msg.includes('SpaceNotFound')) {
      const created = await SpaceClient.createSpace(client.agent || client, schema, {
        skey: SPACE_SKEY,
        policy: personalspace.policy.$build({}),
      }, { safeFetch });
      return {
        space: created, client, ref, created: true,
      };
    }
    throw e;
  }
}

module.exports = {
  SPACE_TYPE,
  SPACE_SKEY,
  SETTINGS_COLLECTION,
  STREAMING_PREFS_COLLECTION,
  MOOD_MAP_COLLECTION,
  LIST_PREFS_COLLECTION,
  librarySpaceSchema,
  librarySpaceRef,
  openLibrarySpace,
};
