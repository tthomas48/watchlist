#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Hard-cutover helper (#1): attach an Atmosphere DID to an existing local account.
 *
 * Use this when local tenant data already exists under a legacy account and you
 * want Atmosphere sign-in to log into that account.
 *
 * Usage:
 *   node scripts/atproto-adopt-account.js --account-id 1 --did did:plc:...
 *   node scripts/atproto-adopt-account.js --account-id 1 --lookup-handle alice.bsky.social
 */

require('dotenv').config();

const crypto = require('crypto');
const { createMetaDb } = require('../models/meta');
const { configureMetaDb, metaDb } = require('../api/meta_db');
const paths = require('../api/paths');
const { resolveDidIdentity } = require('../api/atproto/identity');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => { i += 1; return argv[i]; };
    if (arg === '--account-id') out.accountId = Number(next());
    else if (arg.startsWith('--account-id=')) out.accountId = Number(arg.split('=')[1]);
    else if (arg === '--did') out.did = String(next() || '').trim();
    else if (arg.startsWith('--did=')) out.did = arg.slice('--did='.length).trim();
    else if (arg === '--lookup-handle') out.lookupHandle = String(next() || '').trim();
    else if (arg.startsWith('--lookup-handle=')) out.lookupHandle = arg.slice('--lookup-handle='.length).trim();
    else if (arg === '--handle') out.handle = String(next() || '').trim();
    else if (arg === '--pds-url') out.pdsUrl = String(next() || '').trim();
    else if (arg === '--force') out.force = true;
    else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return out;
}

async function lookupHandle(handle) {
  const h = String(handle || '').trim().replace(/^@/, '').toLowerCase();
  if (!h) throw new Error('handle is required');

  // Try handle's own domain first (ATProto handle resolution), then bsky.social.
  const candidates = [
    `https://${h}/.well-known/atproto-did`,
    `https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(h)}`,
  ];

  for (let i = 0; i < candidates.length; i += 1) {
    const url = candidates[i];
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(url);
      if (res.ok) {
        // eslint-disable-next-line no-await-in-loop
        const text = (await res.text()).trim();
        if (text.startsWith('did:')) return text;
        try {
          const json = JSON.parse(text);
          if (typeof json?.did === 'string' && json.did.startsWith('did:')) return json.did;
        } catch {
          // ignore
        }
      }
    } catch {
      // try next
    }
  }
  throw new Error(`Could not resolve handle to DID: ${h}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const accountId = Number(args.accountId);
  if (!Number.isFinite(accountId) || accountId < 1) {
    console.error('Usage: node scripts/atproto-adopt-account.js --account-id <id> (--did <did:plc:...> | --lookup-handle <handle>)');
    process.exit(2);
  }

  let did = args.did ? String(args.did).trim() : null;
  if (!did && args.lookupHandle) {
    did = await lookupHandle(args.lookupHandle);
    console.log(`Resolved handle ${args.lookupHandle} -> ${did}`);
  }
  if (!did || !did.startsWith('did:')) {
    console.error('A valid DID is required (--did or --lookup-handle)');
    process.exit(2);
  }

  const dataDir = process.env.DATA_DIR || paths.dataDir();
  configureMetaDb(createMetaDb({ dataDir }));
  const { Account, AtprotoIdentity } = metaDb().models;

  const account = await Account.findByPk(accountId);
  if (!account) {
    console.error(`Account not found: ${accountId}`);
    process.exit(1);
  }

  const existingForDid = await AtprotoIdentity.findOne({ where: { did } });
  if (existingForDid && Number(existingForDid.account_id) !== accountId && !args.force) {
    console.error(`DID ${did} is already linked to account ${existingForDid.account_id} (use --force to override)`);
    process.exit(1);
  }

  let resolved = { handle: args.handle || null, pdsUrl: args.pdsUrl || null };
  if (!resolved.handle || !resolved.pdsUrl) {
    try {
      const lookedUp = await resolveDidIdentity(did);
      resolved = {
        handle: resolved.handle || lookedUp.handle || (args.lookupHandle ? String(args.lookupHandle).replace(/^@/, '').toLowerCase() : null),
        pdsUrl: resolved.pdsUrl || lookedUp.pdsUrl || null,
      };
    } catch (e) {
      console.error(`Warning: could not resolve DID document (${e.message})`);
    }
  }

  let row = existingForDid;
  if (!row) {
    row = await AtprotoIdentity.findOne({ where: { account_id: accountId }, order: [['updatedAt', 'DESC']] });
  }
  if (!row) {
    row = await AtprotoIdentity.create({
      id: crypto.randomUUID(),
      account_id: accountId,
      did,
      handle: resolved.handle,
      pds_url: resolved.pdsUrl,
      scopes: null,
      claimed_at: new Date(),
      last_verified_at: null,
      revoked_at: null,
    });
  } else {
    await row.update({
      account_id: accountId,
      did,
      handle: resolved.handle || row.handle || null,
      pds_url: resolved.pdsUrl || row.pds_url || null,
      revoked_at: null,
      claimed_at: row.claimed_at || new Date(),
    });
  }

  console.log(JSON.stringify({
    ok: true,
    accountId,
    did: row.did,
    handle: row.handle,
    pdsUrl: row.pds_url,
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
