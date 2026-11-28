async function parseVoteJson(res) {
  try {
    return await res.json();
  } catch (e) {
    return null;
  }
}

export async function fetchVoteSession(code) {
  const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}`);
  const json = await parseVoteJson(res);
  if (!res.ok) {
    throw new Error(json?.message || `HTTP ${res.status}`);
  }
  return json;
}

export async function joinVoteSession(code, displayName) {
  const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
  const json = await parseVoteJson(res);
  if (!res.ok) {
    throw new Error(json?.message || `HTTP ${res.status}`);
  }
  return json;
}

export async function startVoteSession(code, participantId, participantToken) {
  const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ participantId, participantToken }),
  });
  const json = await parseVoteJson(res);
  if (!res.ok) {
    throw new Error(json?.message || `HTTP ${res.status}`);
  }
  return json;
}

export async function castVote(code, {
  participantId, participantToken, vote, watchableId,
}) {
  const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}/vote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ participantId, participantToken, vote, watchableId }),
  });
  const json = await parseVoteJson(res);
  if (!res.ok) {
    throw new Error(json?.message || `HTTP ${res.status}`);
  }
  return json;
}

export function participantStorageKey(code) {
  return `watchlist.vote.participant.${code}`;
}

/**
 * The join response's participantToken is the voting secret (phase 4);
 * both id and token live in sessionStorage per session code. A stale or
 * unparsable entry is treated as "not joined" so the join form reappears
 * (joining re-mints both values).
 */
export function loadParticipant(code) {
  const raw = sessionStorage.getItem(participantStorageKey(code));
  if (!raw) {
    return { participantId: null, participantToken: null };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      participantId: parsed.id ?? null,
      participantToken: parsed.token ?? null,
    };
  } catch {
    return { participantId: null, participantToken: null };
  }
}

export function saveParticipant(code, participantId, participantToken) {
  sessionStorage.setItem(
    participantStorageKey(code),
    JSON.stringify({ id: participantId, token: participantToken }),
  );
}

export function clearParticipant(code) {
  sessionStorage.removeItem(participantStorageKey(code));
}

const voterDisplayNameKey = 'watchlist.vote.displayName';

export function loadVoterDisplayName() {
  try {
    return localStorage.getItem(voterDisplayNameKey) || '';
  } catch (e) {
    return '';
  }
}

export function saveVoterDisplayName(displayName) {
  const name = String(displayName || '').trim();
  if (!name) {
    return;
  }
  try {
    localStorage.setItem(voterDisplayNameKey, name);
  } catch (e) {
    // ignore quota / private mode errors
  }
}
