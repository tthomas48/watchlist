import React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box, Typography, Paper, Stack, FormControlLabel, Checkbox,
} from '@mui/material';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import DialogTabActions from './DialogTabActions';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';

function StreamingAccess({ onClose, embedded, activeTab = 0 }) {
  const messageContext = React.useContext(MessageContext);
  const api = new Api(messageContext);
  const navigate = useNavigate();
  const leave = onClose ?? (() => navigate('/'));
  const queryClient = useQueryClient();

  const catalogQuery = useQuery({
    queryKey: ['streaming-catalog'],
    queryFn: () => api.getStreamingCatalog(),
    staleTime: 5 * 60 * 1000,
  });
  const accessQuery = useQuery({
    queryKey: ['streaming-access'],
    queryFn: () => api.getStreamingAccess(),
    staleTime: 0,
  });

  const [direct, setDirect] = React.useState(() => new Set());
  const [addonsByHost, setAddonsByHost] = React.useState(() => ({}));
  const [receivers, setReceivers] = React.useState(() => ({}));

  React.useEffect(() => {
    const a = accessQuery.data;
    if (!a) {
      return;
    }
    setDirect(new Set(a.directServiceIds || []));
    const add = {};
    Object.entries(a.addonsByHost || {}).forEach(([host, arr]) => {
      add[host] = new Set(Array.isArray(arr) ? arr : []);
    });
    setAddonsByHost(add);
    setReceivers({ ...(a.receiversEnabled || {}) });
  }, [accessQuery.data]);

  const saveMutation = useMutation({
    mutationFn: (body) => api.putStreamingAccess(body),
  });

  if (catalogQuery.isLoading || accessQuery.isLoading) {
    return <Typography sx={{ p: 2 }}>Loading…</Typography>;
  }
  if (catalogQuery.isError || accessQuery.isError) {
    return (
      <Typography color="error" sx={{ p: 2 }}>
        {catalogQuery.error?.message || accessQuery.error?.message || 'Error'}
      </Typography>
    );
  }

  const catalog = catalogQuery.data;
  const services = catalog?.services || [];

  const toggleDirect = (id) => () => {
    setDirect((prev) => {
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id);
      } else {
        n.add(id);
      }
      return n;
    });
  };

  const toggleAddon = (hostId, addonId) => () => {
    setAddonsByHost((prev) => {
      const next = { ...prev };
      const set = new Set(next[hostId] ? [...next[hostId]] : []);
      if (set.has(addonId)) {
        set.delete(addonId);
      } else {
        set.add(addonId);
      }
      if (set.size === 0) {
        delete next[hostId];
      } else {
        next[hostId] = set;
      }
      return next;
    });
  };

  const handleSave = () => {
    const addObj = {};
    Object.entries(addonsByHost).forEach(([host, set]) => {
      if (set && set.size > 0) {
        addObj[host] = [...set];
      }
    });
    saveMutation.mutate({
      country: catalog.country,
      directServiceIds: [...direct],
      addonsByHost: addObj,
      receiversEnabled: receivers,
    }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['streaming-access'] });
        onClose?.();
      },
    });
  };

  return (
    <Paper
      variant="outlined"
      sx={embedded ? {
        p: 2, m: 0, maxWidth: 'none', boxShadow: 'none',
        display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, boxSizing: 'border-box',
      } : {
        p: 2, m: 2, maxWidth: 720,
        display: 'flex', flexDirection: 'column',
      }}
    >
      {!embedded && (
      <Typography variant="h6" gutterBottom>Streaming access</Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Catalog region:
        {' '}
        <strong>{catalog.country}</strong>
        . Enable the services and add-ons you subscribe to (including free apps such as Tubi).
        The add-item dialog uses this in Subscription mode.
      </Typography>

      <Box sx={{ flex: 1, overflow: 'auto', minHeight: 0, pr: 1 }}>
        {activeTab === 0 && (
          <Box>
            <Typography variant="subtitle1">Direct subscriptions (native apps)</Typography>
            <Stack spacing={0.5} sx={{ mb: 2 }}>
              {services.map((s) => (
                <FormControlLabel
                  key={s.id}
                  control={(
                    <Checkbox
                      checked={direct.has(s.id)}
                      onChange={toggleDirect(s.id)}
                    />
                  )}
                  label={`${s.name} (${s.id})`}
                />
              ))}
            </Stack>
          </Box>
        )}

        {activeTab === 1 && (
          <Box>
            <Typography variant="subtitle1">Add-on channels (on each host)</Typography>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
              e.g. Disney+ billed through Hulu — enable Disney+ under Hulu here.
            </Typography>
            {(() => {
              const addonHosts = services.filter((s) => direct.has(s.id) && (s.addons || []).length > 0);
              if (addonHosts.length === 0) {
                return (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                    Select at least one subscription in the Subscriptions tab to see available add-ons.
                  </Typography>
                );
              }
              return (
                <Stack spacing={2} sx={{ mb: 2 }}>
                  {addonHosts.map((s) => (
                    <Box key={s.id}>
                      <Typography variant="body2" fontWeight={600}>{s.name}</Typography>
                      <Stack direction="column" spacing={0} sx={{ pl: 1 }}>
                        {(s.addons || []).map((a) => (
                          <FormControlLabel
                            key={`${s.id}-${a.id}`}
                            control={(
                              <Checkbox
                                size="small"
                                checked={Boolean(addonsByHost[s.id]?.has(a.id))}
                                onChange={toggleAddon(s.id, a.id)}
                              />
                            )}
                            label={`${a.name} (${a.id})`}
                          />
                        ))}
                      </Stack>
                    </Box>
                  ))}
                </Stack>
              );
            })()}
          </Box>
        )}
      </Box>

      <DialogTabActions
        onClose={leave}
        closeLabel={onClose ? 'Close' : 'Back'}
        onSave={handleSave}
        savePending={saveMutation.isPending}
      />
    </Paper>
  );
}

export default StreamingAccess;
