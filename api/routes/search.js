const { parseOptionalIntQuery } = require('../route_helpers');

/**
 * Trakt search routes (read-only).
 *
 * @param {import('express').Router} apiRouter
 * @param {{
 *   authProvider: object,
 *   traktClient: object,
 *   traktSearchLimiter: Function,
 *   handleError: Function
 * }} deps
 */
function mountSearchRoutes(apiRouter, deps) {
  const {
    authProvider, traktClient, traktSearchLimiter, handleError,
  } = deps;

  apiRouter.get(
    '/trakt/search',
    authProvider.requireLogin,
    traktSearchLimiter,
    async (req, res) => {
      try {
        const q = (req.query.q || req.query.query || '').trim();
        const type = (req.query.type || 'movie,show').trim();
        if (!q) {
          res.status(400).json({ message: 'Missing search query (q)' });
          return;
        }
        const fields = (req.query.fields || '').trim() || undefined;
        const limit = parseOptionalIntQuery(req.query.limit, { min: 1, max: 100 });
        const page = parseOptionalIntQuery(req.query.page, { min: 1, max: 1000 });
        const pagination = limit != null || page != null;

        // Phase 3: the app-level client (shared identity, meta cache,
        // outbound budget). Personalized recommendation boosting is gone —
        // it was meaningless once Trakt became one shared read-only account.
        let results = await traktClient.searchText(q, type, {
          fields,
          limit,
          page,
          pagination,
        });

        const isPaginatedSearch = results
          && typeof results === 'object'
          && !Array.isArray(results)
          && Array.isArray(results.data);
        if (isPaginatedSearch) {
          results = results.data;
        }

        res.json({ results });
      } catch (e) {
        handleError(res, e);
      }
    },
  );
}

module.exports = mountSearchRoutes;
