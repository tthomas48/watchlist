const spaceSync = require('../atproto/space_sync');
const { getCapabilities } = require('../capabilities');
const {
  getMoodsPayload,
  getGenresPayload,
  ensureGenre,
  replaceMoodsAndMappings,
} = require('../moods_service');

/**
 * Settings, moods/genres, reconnect, and capabilities routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object, receivers: object, handleError: Function }} deps
 */
function mountSettingsRoutes(apiRouter, deps) {
  const { authProvider, receivers, handleError } = deps;

  apiRouter.get('/capabilities', authProvider.requireLogin, async (req, res) => {
    res.json(await getCapabilities());
  });

  apiRouter.get('/settings', authProvider.requireLogin, async (req, res) => {
    try {
      if (spaceSync.spacesEnabled()) {
        const synced = await spaceSync.ensureSettingsProjection({
          accountId: req.account.id,
          models: req.models,
        });
        if (synced?.row) {
          res.json(synced.row);
          return;
        }
      }
      const settings = await req.models.Settings.findOne();
      res.json(settings);
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.post('/settings', authProvider.requireLogin, async (req, res) => {
    const newSettings = req.body;
    let settings = await req.models.Settings.findOne();
    if (!settings) {
      settings = req.models.Settings.build({
        googletv_host: newSettings.googletv_host,
        googletv_port: newSettings.googletv_port,
      });
    } else {
      settings.googletv_host = newSettings.googletv_host;
      settings.googletv_port = newSettings.googletv_port;
    }
    const saved = await settings.save();
    await receivers.updateForAccount(req.account.id, req.tenant.models, saved);
    // S3 space sync (no-op when ATPROTO_SPACES_ENABLED is not true).
    await spaceSync.syncSettings({ accountId: req.account.id, row: saved, models: req.models });
    res.json(saved);
  });

  apiRouter.get('/moods', authProvider.requireLogin, async (req, res) => {
    try {
      if (spaceSync.spacesEnabled()) {
        const synced = await spaceSync.ensureMoodMapProjection({
          accountId: req.account.id,
          models: req.models,
        });
        if (synced?.payload) {
          res.json(synced.payload);
          return;
        }
      }
      res.json(await getMoodsPayload(req.models));
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.put('/moods', authProvider.requireLogin, async (req, res) => {
    try {
      const payload = await replaceMoodsAndMappings(req.models, req.body);
      if (spaceSync.spacesEnabled()) {
        await spaceSync.syncMoodMap({
          accountId: req.account.id,
          moods: payload.moods,
          mappings: payload.mappings,
          models: req.models,
        });
      }
      res.json(payload);
    } catch (e) {
      if (e.status) {
        res.status(e.status).json({ message: e.message });
        return;
      }
      handleError(res, e);
    }
  });

  apiRouter.get('/genres', authProvider.requireLogin, async (req, res) => {
    try {
      res.json(await getGenresPayload(req.models));
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.post('/genres', authProvider.requireLogin, async (req, res) => {
    try {
      const label = req.body?.label ?? req.body?.slug;
      res.json(await ensureGenre(req.models, label));
    } catch (e) {
      if (e.status) {
        res.status(e.status).json({ message: e.message });
        return;
      }
      handleError(res, e);
    }
  });

  apiRouter.post('/reconnect', authProvider.requireLogin, async (req, res) => {
    const settings = await req.models.Settings.findOne();
    if (!settings) {
      res.status(500).json({ error: 'player has not been configured' });
      return;
    }
    await receivers.updateForAccount(req.account.id, req.tenant.models, settings);
    res.json({});
  });
}

module.exports = mountSettingsRoutes;
