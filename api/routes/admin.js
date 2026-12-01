const fs = require('fs');
const debug = require('debug')('watchlist:admin');
const { asyncHandler } = require('../route_helpers');
const { createRequireAuth } = require('../auth/require_auth');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');

/**
 * Minimal hosted admin (phase 4 §5): list accounts with per-tenant
 * counts, disable/enable accounts. No frontend UI — curl/docs only
 * until a Settings → Admin tab is wanted.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object }} deps
 */
function mountAdminRoutes(apiRouter, deps) {
  const { authProvider } = deps;
  const requireAuth = createRequireAuth(authProvider);

  // Stacks on requireLogin's auth + per-account rate limit; adds the
  // role check. (Disabled accounts are already rejected upstream.)
  const requireAdmin = (req, res, next) => {
    if (req.account.role !== 'admin') {
      res.status(403).json({ message: 'admin only' });
      return;
    }
    next();
  };

  const serializeAccount = (account, counts) => ({
    id: account.id,
    email: account.email,
    displayName: account.display_name,
    role: account.role,
    status: account.status,
    emailVerified: Boolean(account.email_verified_at),
    createdAt: account.created_at,
    lists: counts ? counts.lists : 0,
    watchables: counts ? counts.watchables : 0,
  });

  async function accountCounts(accountId) {
    // An account without a tenant DB yet (seeded, never logged in) has
    // no file to open — report zeros rather than forcing creation.
    if (!fs.existsSync(tenantManager().tenantPath(accountId))) {
      return null;
    }
    const handle = await tenantManager().forAccount(accountId);
    return {
      lists: await handle.models.List.count(),
      watchables: await handle.models.Watchable.count(),
    };
  }

  apiRouter.get(
    '/admin/accounts',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const accounts = await metaDb().models.Account.findAll({
        order: [['id', 'ASC']],
      });
      const rows = [];
      // Sequential on purpose: opening every tenant at once would spike
      // memory on a hosted instance for zero benefit.
      for (let i = 0; i < accounts.length; i += 1) {
        const account = accounts[i];
        // eslint-disable-next-line no-await-in-loop
        const counts = await accountCounts(account.id).catch((e) => {
          debug(`counting tenant ${account.id} failed: ${e.message}`);
          return null;
        });
        rows.push(serializeAccount(account, counts));
      }
      res.json(rows);
    }),
  );

  apiRouter.post(
    '/admin/accounts/:id/disable',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const account = await metaDb().models.Account.findByPk(req.params.id);
      if (!account) {
        res.status(404).json({ message: 'account not found' });
        return;
      }
      if (account.id === req.account.id) {
        // There is no re-enable path without an admin: a self-disable
        // (the only admin) would lock the operator out of the instance.
        res.status(400).json({ message: 'you cannot disable your own account' });
        return;
      }
      // Conditional update: idempotent for already-disabled targets.
      const [flipped] = await metaDb().models.Account.update(
        { status: 'disabled' },
        { where: { id: account.id, status: 'active' } },
      );
      if (flipped === 0) {
        res.json(serializeAccount(account, null));
        return;
      }
      // Post-condition: the instance must never end up with zero active
      // admins (no re-enable path exists without one). Two admins racing
      // each other's disable both pass a pre-check, so the check runs
      // AFTER the flip and reverts this request's own target.
      const activeAdmins = await metaDb().models.Account.count({
        where: { role: 'admin', status: 'active' },
      });
      if (activeAdmins === 0) {
        await metaDb().models.Account.update(
          { status: 'active' },
          { where: { id: account.id } },
        );
        res.status(400).json({ message: 'cannot disable the last active admin' });
        return;
      }
      // Every authed request re-checks status, so existing sessions and
      // bearer tokens are dead immediately; open vote codes of a
      // disabled host stop resolving on the vote routes.
      const updated = await metaDb().models.Account.findByPk(account.id);
      res.json(serializeAccount(updated, null));
    }),
  );

  apiRouter.post(
    '/admin/accounts/:id/enable',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const account = await metaDb().models.Account.findByPk(req.params.id);
      if (!account) {
        res.status(404).json({ message: 'account not found' });
        return;
      }
      if (account.status !== 'active') {
        await account.update({ status: 'active' });
      }
      res.json(serializeAccount(account, null));
    }),
  );
}

module.exports = mountAdminRoutes;
