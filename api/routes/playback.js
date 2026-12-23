const debug = require('debug')('watchlist:api');
const spaceSync = require('../atproto/space_sync');

/**
 * Playback, remote, notifications, and logout routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{
 *   authProvider: object,
 *   receivers: object,
 *   playWatchable: Function,
 *   handleError: Function
 * }} deps
 */
function mountPlaybackRoutes(apiRouter, deps) {
  const {
    authProvider, receivers, playWatchable, handleError,
  } = deps;

  apiRouter.get('/logout', (req, res) => {
    // Clears the native accountId session identity.
    req.session.destroy(() => {
      res.redirect('/');
    });
  });

  apiRouter.get('/notifications/:list_id/', authProvider.requireLogin, async (req, res) => {
    const listId = Number(req.params.list_id);
    const notifications = await req.models.Notification.findAll({
      where: { list_id: listId },
    });
    res.json(notifications);
  });

  apiRouter.delete('/notifications/:list_id/:notification_id/', authProvider.requireLogin, async (req, res) => {
    const listId = Number(req.params.list_id);
    const notificationId = req.params.notification_id;
    debug('Deleting notification', listId, notificationId);
    const notifications = await req.models.Notification.findAll({
      where: { list_id: listId, id: notificationId },
    });
    const tasks = [];
    for (let i = 0; i < notifications.length; i += 1) {
      tasks.push(notifications[i].destroy());
    }
    await Promise.all(tasks);
    res.status(204).send();
  });

  apiRouter.post('/play/:service_type/:id/', authProvider.requireLogin, async (req, res) => {
    try {
      const watchable = await req.models.Watchable.findByPk(req.params.id);
      const result = await playWatchable(req, req.params.service_type, watchable);
      if (watchable) {
        await watchable.save();
        if (spaceSync.spacesEnabled()) {
          const list = await req.models.List.findByPk(watchable.list_id);
          if (list) {
            await spaceSync.syncWatchableRecord({
              accountId: req.account.id,
              list,
              watchable,
              models: req.models,
            });
          }
        }
      }
      res.json(result);
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.post('/remote/:service_type/:button', authProvider.requireLogin, async (req, res) => {
    const { button } = req.params;
    const serviceType = req.params.service_type;

    const providerFactory = await receivers.forAccount(
      req.account.id,
      req.tenant.models,
    );
    const provider = providerFactory.getReceiver(serviceType);
    await provider.pushButton(button);
    res.status(200).json('ok');
  });
}

module.exports = mountPlaybackRoutes;
