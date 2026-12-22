class Api {
  constructor(messageContext) {
    this.messageContext = messageContext;
  }

  async handleResponse(res) {
    if (res.status === 401) {
      const returnTo = encodeURIComponent(
        `${window.location.pathname}${window.location.search}`,
      );
      window.location.href = `/login?returnTo=${returnTo}`;
      return null;
    }
    if (res.status === 204) {
      return null;
    }
    let json = await Api.parseJson(res);
    if (!res.ok) {
      if (json == null) {
        json = {
          message: 'unknown error',
          status: res.status,
        };
      }
      this.messageContext.sendMessage({
        message: json.message,
        status: res.status,
        severity: 'error',
        open: true,
      });
      throw new Error(`[${res.status}]: ${json.message}`);
    } else if (json != null && json.message) {
      this.messageContext.sendMessage({
        message: json.message,
        status: res.status,
        severity: 'success',
        open: true,
      });
    }
    return json;
  }

  static async parseJson(res) {
    try {
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  async getWatchlist(list, sort, showHidden, filters = {}) {
    if (!list || list.id == null) {
      return [];
    }
    const params = new URLSearchParams();
    if (sort) {
      params.set('sort', sort);
    }
    if (showHidden) {
      params.set('hidden', 'true');
    }
    Object.entries(filters || {}).forEach(([key, value]) => {
      if (value != null && String(value).trim() !== '') {
        params.set(key, String(value));
      }
    });
    const qs = params.toString();
    const res = await fetch(`/api/lists/${list.id}/items?${qs}`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getLists() {
    const res = await fetch('/api/lists', {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async createList({ name, description }) {
    const res = await fetch('/api/lists', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description }),
    });
    return this.handleResponse(res);
  }

  async updateList(id, body) {
    const res = await fetch(`/api/lists/${id}`, {
      method: 'PATCH',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async deleteList(id) {
    const res = await fetch(`/api/lists/${id}?confirm=true`, {
      method: 'DELETE',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getCapabilities() {
    const res = await fetch('/api/capabilities', {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getStreamingAvailability({
    type, imdbId, tmdbId, country, includeRentals = false, mode = 'subscription',
  }) {
    const params = new URLSearchParams({ type });
    if (imdbId != null && String(imdbId).trim() !== '') {
      params.set('imdb_id', String(imdbId));
    }
    if (tmdbId != null && String(tmdbId).trim() !== '') {
      params.set('tmdb_id', String(tmdbId));
    }
    if (country) {
      params.set('country', country);
    }
    if (includeRentals) {
      params.set('includeRentals', 'true');
    }
    if (mode) {
      params.set('mode', mode);
    }
    const res = await fetch(`/api/streaming/availability?${params.toString()}`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getWatchableRentals(id) {
    const res = await fetch(`/api/watchables/${id}/rentals`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async refreshWatchableStreaming(id) {
    const res = await fetch(`/api/watchables/${id}/streaming/refresh`, {
      method: 'POST',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
    });
    return this.handleResponse(res);
  }

  async traktSearch(query, type = 'movie,show') {
    const params = new URLSearchParams({ q: query, type });
    const res = await fetch(`/api/trakt/search?${params.toString()}`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async addItemToList(listId, { type, traktId, personIds }) {
    const body = { type, traktId: Number(traktId) };
    if (personIds !== undefined) {
      body.personIds = personIds;
    }
    const res = await fetch(`/api/lists/${listId}/items`, {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async getNotifications(list) {
    if (!list || list.id == null) {
      return [];
    }
    const res = await fetch(`/api/notifications/${list.id}/`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async deleteNotification(list, id) {
    const res = await fetch(`/api/notifications/${list.id}/${id}/`, {
      method: 'DELETE',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async checkListEpisodes(listId) {
    const res = await fetch(`/api/lists/${listId}/check-episodes`, {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async checkWatchableEpisodes(watchableId) {
    const res = await fetch(`/api/watchables/${watchableId}/check-episodes`, {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async reconnect() {
    const res = await fetch('/api/reconnect/', {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async play(serviceType, id) {
    const res = await fetch(`/api/play/${serviceType}/${id}`, {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getSettings() {
    const res = await fetch('/api/settings', {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async saveSettings(settings) {
    const res = await fetch('/api/settings', {
      method: 'POST',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(settings),
    });
    return this.handleResponse(res);
  }

  async getMoods() {
    const res = await fetch('/api/moods', { withCredentials: true });
    return this.handleResponse(res);
  }

  async saveMoods(payload) {
    const res = await fetch('/api/moods', {
      method: 'PUT',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return this.handleResponse(res);
  }

  async getGenres() {
    const res = await fetch('/api/genres', { withCredentials: true });
    return this.handleResponse(res);
  }

  async createGenre(label) {
    const res = await fetch('/api/genres', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    return this.handleResponse(res);
  }

  async getPeople() {
    const res = await fetch('/api/people', { withCredentials: true });
    return this.handleResponse(res);
  }

  async createPerson({ name, avatarUrl }) {
    const body = { name };
    if (avatarUrl) body.avatarUrl = avatarUrl;
    const res = await fetch('/api/people', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async updatePerson(id, { name, avatarUrl }) {
    const body = {};
    if (name !== undefined) body.name = name;
    if (avatarUrl !== undefined) body.avatarUrl = avatarUrl;
    const res = await fetch(`/api/people/${id}`, {
      method: 'PATCH',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async deletePerson(id) {
    const res = await fetch(`/api/people/${id}`, {
      method: 'DELETE',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async uploadPersonAvatar(id, file) {
    const form = new FormData();
    form.append('avatar', file);
    const res = await fetch(`/api/people/${id}/avatar`, {
      method: 'POST',
      withCredentials: true,
      body: form,
    });
    return this.handleResponse(res);
  }

  async getWatchable(id) {
    const res = await fetch(`/api/watchables/${id}/`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async saveWatchable(id, watchable) {
    const res = await fetch(`/api/watchables/${id}/`, {
      method: 'POST',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(watchable),
    });
    return this.handleResponse(res);
  }

  async deleteWatchable(id) {
    const res = await fetch(`/api/watchables/${id}/`, {
      method: 'DELETE',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
    });
    return this.handleResponse(res);
  }

  async getEpisodes(id) {
    const res = await fetch(`/api/watchables/${id}/episodes/`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async updateEpisode(watchableId, episodeId, watched) {
    const res = await fetch(`/api/watchables/${watchableId}/episodes/${episodeId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ watched }),
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async updateImage(id, imageUrl) {
    const res = await fetch(`/api/img/${id}/`, {
      method: 'POST',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ imageUrl }),
    });
    return this.handleResponse(res);
  }

  async createWatchable(watchable) {
    const res = await fetch('/api/watchables/', {
      method: 'PUT',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(watchable),
    });
    return this.handleResponse(res);
  }

  async pushButton(serviceType, button) {
    const res = await fetch(`/api/remote/${serviceType}/${button}/`, {
      method: 'POST',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        button,
      }),
    });
    return this.handleResponse(res);
  }

  async getStreamingCatalog() {
    const res = await fetch('/api/streaming/catalog', {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getStreamingAccess() {
    const res = await fetch('/api/streaming/access', {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async putStreamingAccess(body) {
    const res = await fetch('/api/streaming/access', {
      method: 'PUT',
      withCredentials: true,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async lookupRogerEbert(id) {
    const res = await fetch(`/api/watchables/${id}/rogerebert-lookup`, {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getTrailer(id) {
    const res = await fetch(`/api/watchables/${id}/trailer`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async createVoteSession({
    listId, serviceType, useListFilters = false, filters = {},
  }) {
    const body = {
      list_id: listId,
      service_type: serviceType,
    };
    if (useListFilters) {
      body.use_list_filters = true;
      if (filters.genre) body.genre = filters.genre;
      if (filters.mood) body.mood = filters.mood;
      if (filters.decade) body.decade = Number(filters.decade);
      if (filters.media_type) body.media_type = filters.media_type;
      if (filters.q) body.q = filters.q;
      if (filters.personId) body.personId = Number(filters.personId);
    }
    // Always forward Video Store Mode (default playable-only when omitted).
    if (filters.video_store === true || filters.video_store === 'true') {
      body.video_store = true;
    }
    const res = await fetch('/api/vote-sessions', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse(res);
  }

  async playVoteWinner(code) {
    const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}/play-winner`, {
      method: 'POST',
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  async getVoteSession(code) {
    const res = await fetch(`/api/vote-sessions/${encodeURIComponent(code)}`, {
      withCredentials: true,
    });
    return this.handleResponse(res);
  }

  // Passwordless auth + account endpoints. Unlike the instance methods above
  // these are static: the login/register/setup pages render outside the app
  // shell (no MessageContext), so they surface errors themselves from the
  // thrown Error's message.

  static async getAuthStatus() {
    const res = await fetch('/api/auth/status', {
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not check account status');
    }
    return json;
  }

  static async setupAccount({ email, displayName }) {
    const res = await fetch('/api/auth/setup', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, displayName }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'setup failed');
    }
    return json;
  }

  // First-run web conversion of a legacy single-user install (phase 2 §8).
  static async migrateLegacyInstall({ email }) {
    const res = await fetch('/api/auth/migrate', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'conversion failed');
    }
    return json;
  }

  static async register({ email, displayName }) {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, displayName }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'registration failed');
    }
    return json;
  }

  static async requestLoginLink({ email, returnTo }) {
    const res = await fetch('/api/auth/link-request', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, returnTo }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not send the sign-in link');
    }
    return json;
  }

  static async getDeviceLogin(userCode) {
    const res = await fetch(`/api/device/${encodeURIComponent(userCode)}`, {
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not load device sign-in');
    }
    return json;
  }

  static async approveDeviceLogin(userCode) {
    const res = await fetch(`/api/device/${encodeURIComponent(userCode)}/approve`, {
      method: 'POST',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not approve device');
    }
    return json;
  }

  static async denyDeviceLogin(userCode) {
    const res = await fetch(`/api/device/${encodeURIComponent(userCode)}/deny`, {
      method: 'POST',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not deny device');
    }
    return json;
  }

  // Deliberately skips handleResponse: a 401 here is the "not signed in"
  // signal for the App auth gate, not a redirect trigger.
  static async getMe() {
    const res = await fetch('/api/auth/me', {
      withCredentials: true,
    });
    if (res.status === 401) {
      return null;
    }
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not load account');
    }
    return json;
  }

  static async logout() {
    const res = await fetch('/api/auth/logout', {
      method: 'POST',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'sign out failed');
    }
    return json;
  }

  static async getAtprotoStatus() {
    const res = await fetch('/api/auth/atproto/status', {
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not load ATProto status');
    }
    return json;
  }

  static async startAtproto({ handle, returnTo }) {
    const res = await fetch('/api/auth/atproto/start', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle, returnTo }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not start ATProto sign-in');
    }
    return json;
  }

  static async changeAccountEmail({ email }) {
    const res = await fetch('/api/auth/account/email', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not change email');
    }
    return json;
  }

  static async getTokens() {
    const res = await fetch('/api/tokens', {
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not load tokens');
    }
    return json;
  }

  static async createToken({ label }) {
    const res = await fetch('/api/tokens', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not create token');
    }
    return json;
  }

  static async revokeToken(id) {
    const res = await fetch(`/api/tokens/${id}`, {
      method: 'DELETE',
      withCredentials: true,
    });
    if (!res.ok) {
      const json = await Api.parseJson(res);
      throw new Error(json?.message || 'could not revoke token');
    }
    return null;
  }

  // Phase 7 passkeys

  static async passkeyLoginOptions({ email } = {}) {
    const res = await fetch('/api/auth/passkey/login/options', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(email ? { email } : {}),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not start passkey login');
    }
    return json;
  }

  static async passkeyLogin({ credential }) {
    const res = await fetch('/api/auth/passkey/login', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'passkey login failed');
    }
    return json;
  }

  static async passkeyRegisterOptions() {
    const res = await fetch('/api/auth/passkey/register/options', {
      method: 'POST',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not start passkey registration');
    }
    return json;
  }

  static async passkeyRegister({ name, credential }) {
    const res = await fetch('/api/auth/passkey/register', {
      method: 'POST',
      withCredentials: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, credential }),
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'passkey registration failed');
    }
    return json;
  }

  static async getPasskeys() {
    const res = await fetch('/api/auth/passkeys', {
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not load passkeys');
    }
    return json;
  }

  static async revokePasskey(id) {
    const res = await fetch(`/api/auth/passkeys/${id}`, {
      method: 'DELETE',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not revoke passkey');
    }
    return json;
  }

  static async dismissPasskeyPrompt() {
    const res = await fetch('/api/auth/passkey/prompt-dismiss', {
      method: 'POST',
      withCredentials: true,
    });
    const json = await Api.parseJson(res);
    if (!res.ok) {
      throw new Error(json?.message || 'could not dismiss prompt');
    }
    return json;
  }
}
export default Api;
