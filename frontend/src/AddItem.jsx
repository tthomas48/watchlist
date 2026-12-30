import {
  useState, useContext, useEffect, useMemo,
} from 'react';
import { styled, alpha } from '@mui/material/styles';
import {
  Button, Menu, MenuItem, Dialog, DialogTitle, DialogContent, TextField, DialogActions,
  List, ListItemButton, ListItemAvatar, Typography, Box, CircularProgress,
  ToggleButton, ToggleButtonGroup, Tab, Tabs,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import { useQueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';
import { getTraktId, getTitle, getTraktIds } from './traktDisplay';
import { useStreamingServicesDialog } from './StreamingServicesDialog';
import PeopleMultiSelect from './PeopleMultiSelect';

function streamingAvailabilityLines(data) {
  if (!data?.ok || !data.show?.streamingOptions) {
    return [];
  }
  const lines = [];
  Object.values(data.show.streamingOptions).forEach((arr) => {
    if (!Array.isArray(arr)) {
      return;
    }
    arr.forEach((o) => {
      const name = o.service?.name || o.service?.id || 'Service';
      const typ = o.type || '';
      lines.push(`${name}${typ ? ` (${typ})` : ''}`);
    });
  });
  return [...new Set(lines)].slice(0, 12);
}

function StreamingAvailabilityBlock({
  query, streamMode, onStreamModeChange, providerPick, onProviderPick,
}) {
  const { openDialog } = useStreamingServicesDialog();
  const modeToggle = (
    <ToggleButtonGroup
      exclusive
      fullWidth
      size="small"
      value={streamMode}
      onChange={(_, v) => {
        if (v != null) {
          onStreamModeChange(v);
          onProviderPick(null);
        }
      }}
      sx={{ mt: 2, mb: 1 }}
    >
      <ToggleButton value="subscription">Subscription</ToggleButton>
      <ToggleButton value="all">All services</ToggleButton>
    </ToggleButtonGroup>
  );

  if (!query.isFetched && !query.isFetching) {
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Button
          variant="outlined"
          size="small"
          onClick={() => query.refetch()}
          disabled={!query.isEnabled && false}
        >
          Check availability
        </Button>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          Manual lookup (uses streaming API quota).
        </Typography>
      </Box>
    );
  }
  if (query.isFetching) {
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={20} />
          <Typography variant="caption" color="text.secondary">Streaming availability…</Typography>
        </Box>
      </Box>
    );
  }
  if (query.isError) {
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Typography variant="caption" color="error" sx={{ display: 'block' }}>
          {query.error?.message || 'Streaming lookup failed'}
        </Typography>
      </Box>
    );
  }
  const d = query.data;
  if (!d?.ok) {
    let msg = 'No streaming data.';
    if (d?.reason === 'not_configured') {
      msg = 'Streaming availability is not configured on the server.';
    } else if (d?.reason === 'not_found') {
      msg = 'Not found in streaming catalog.';
    } else if (d?.reason === 'missing_ids') {
      msg = 'No IMDB/TMDB id on this row for lookup.';
    }
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {msg}
        </Typography>
      </Box>
    );
  }

  if (d.subscriptionProfileEmpty && streamMode === 'subscription') {
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Configure which services you use to see matching links here.
        </Typography>
        <Button variant="outlined" size="small" onClick={() => openDialog(0)}>
          Streaming access settings
        </Button>
      </Box>
    );
  }

  const lines = streamingAvailabilityLines(d);
  const matchedProviders = Array.isArray(d?.matchedProviders) ? d.matchedProviders : [];
  const selectValue = providerPick
    ? JSON.stringify({
      link: providerPick.link,
      serviceId: providerPick.serviceId ?? null,
      addonId: providerPick.addonId ?? null,
    })
    : '';

  if (!lines.length) {
    return (
      <Box sx={{ mt: 2 }}>
        {modeToggle}
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          No known streaming options for this region (third-party data; may be incomplete).
        </Typography>
      </Box>
    );
  }
  return (
    <Box sx={{ mt: 2 }}>
      {modeToggle}
      <Typography variant="caption" sx={{ display: 'block', mb: 0.5, color: 'text.secondary' }}>
        Where to stream (informational; third-party)
      </Typography>
      <Typography variant="body2" component="div" sx={{ color: 'text.primary' }}>
        {lines.join(' · ')}
      </Typography>
      {matchedProviders.length > 0 && (
        <TextField
          select
          fullWidth
          size="small"
          label="Choose provider link"
          value={selectValue}
          onChange={(e) => {
            const { value } = e.target;
            if (!value) {
              onProviderPick(null);
              return;
            }
            try {
              const o = JSON.parse(value);
              onProviderPick({
                link: o.link,
                serviceId: o.serviceId,
                addonId: o.addonId,
              });
            } catch {
              onProviderPick(null);
            }
          }}
          sx={{
            mt: 1,
            '& .MuiInputBase-input': { color: 'text.secondary' },
            '& .MuiInputLabel-root': { color: 'text.secondary' },
          }}
        >
          <MenuItem value="" sx={{ color: 'text.secondary' }}>
            No provider URL
          </MenuItem>
          {matchedProviders.map((m) => {
            const label = `${m.serviceName || 'Service'}${m.addonName ? ` via ${m.addonName}` : ''}${m.type ? ` (${m.type})` : ''}`;
            const key = `${m.link}|${m.serviceId || ''}|${m.addonId || ''}|${m.type || ''}|${m.country || ''}`;
            const optVal = JSON.stringify({
              link: m.link,
              serviceId: m.serviceId,
              addonId: m.addonId,
            });
            return (
              <MenuItem key={key} value={optVal} sx={{ color: 'text.secondary' }}>
                {label}
              </MenuItem>
            );
          })}
        </TextField>
      )}
    </Box>
  );
}

const StyledMenu = styled((props) => (
  <Menu
    elevation={0}
    anchorOrigin={{
      vertical: 'bottom',
      horizontal: 'right',
    }}
    transformOrigin={{
      vertical: 'top',
      horizontal: 'right',
    }}
    {...props}
  />
))(({ theme }) => ({
  '& .MuiPaper-root': {
    borderRadius: 6,
    marginTop: theme.spacing(1),
    minWidth: 200,
    color:
      theme.palette.mode === 'light' ? 'rgb(55, 65, 81)' : theme.palette.grey[300],
    boxShadow:
      'rgb(255, 255, 255) 0px 0px 0px 0px, rgba(0, 0, 0, 0.05) 0px 0px 0px 1px, rgba(0, 0, 0, 0.1) 0px 10px 15px -3px, rgba(0, 0, 0, 0.05) 0px 4px 6px -2px',
    '& .MuiMenu-list': {
      padding: '4px 0',
    },
    '& .MuiMenuItem-root': {
      '& .MuiSvgIcon-root': {
        fontSize: 18,
        color: theme.palette.text.secondary,
        marginRight: theme.spacing(1.5),
      },
      '&:active': {
        backgroundColor: alpha(
          theme.palette.primary.main,
          theme.palette.action.selectedOpacity,
        ),
      },
    },
  },
}));

function useDebounced(value, ms) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

function traktPosterSrc(row) {
  const id = getTraktId(row);
  const t = row?.type;
  if (!id || (t !== 'movie' && t !== 'show')) {
    return null;
  }
  return `/api/img/trakt/${encodeURIComponent(t)}/${encodeURIComponent(id)}`;
}

function rowYear(row) {
  const inner = row?.[row.type];
  if (inner?.year != null) {
    return String(inner.year);
  }
  return '';
}

const ADD_TAB_TRAKT = 0;
const ADD_TAB_LOCAL = 1;

function AddDialogTabPanel({ children, value, index }) {
  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`add-item-tabpanel-${index}`}
    >
      {value === index ? <Box sx={{ pt: 1 }}>{children}</Box> : null}
    </div>
  );
}

const AddItem = ({ list, videoStoreMode = false, onEnableVideoStore }) => {
  const messageContext = useContext(MessageContext);
  const api = new Api(messageContext);
  const queryClient = useQueryClient();
  const { register, getValues, reset, watch } = useForm();
  const localTitleValue = watch('title');
  const [anchorEl, setAnchorEl] = useState(null);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addTab, setAddTab] = useState(ADD_TAB_TRAKT);
  const [searchScope, setSearchScope] = useState('movie,show');
  const [searchQuery, setSearchQuery] = useState('');
  const [pickedRow, setPickedRow] = useState(null);
  const [streamMode, setStreamMode] = useState('subscription');
  const [providerPick, setProviderPick] = useState(null);
  const [selectedPeople, setSelectedPeople] = useState([]);
  const debouncedSearch = useDebounced(searchQuery, 800);
  const open = Boolean(anchorEl);
  const listReady = Boolean(list && list.id != null);

  const capabilitiesQuery = useQuery({
    queryKey: ['capabilities'],
    queryFn: () => api.getCapabilities(),
    staleTime: 5 * 60 * 1000,
    enabled: listReady,
  });
  const streamingEnabled = capabilitiesQuery.data?.streamingEnabled === true;

  const streamParams = useMemo(() => {
    if (!addDialogOpen || addTab !== ADD_TAB_TRAKT || !streamingEnabled || !pickedRow) {
      return null;
    }
    const type = pickedRow.type;
    if (type !== 'movie' && type !== 'show') {
      return null;
    }
    const ids = getTraktIds(pickedRow);
    const imdbId = ids?.imdb ?? null;
    const tmdbId = ids?.tmdb ?? null;
    if (!imdbId && (tmdbId == null || String(tmdbId).trim() === '')) {
      return null;
    }
    return { type, imdbId, tmdbId };
  }, [addDialogOpen, addTab, pickedRow, streamingEnabled]);

  const streamingQuery = useQuery({
    queryKey: ['streaming-availability', 'trakt-add', streamParams, streamMode],
    queryFn: () => api.getStreamingAvailability({ ...streamParams, mode: streamMode }),
    enabled: false,
    retry: false,
  });

  const handleClose = () => {
    setAnchorEl(null);
  };

  const addTraktWebsite = async () => {
    handleClose();
    window.open('https://trakt.tv/search', '_watchlist', 'noreferrer');
  };

  const handleClick = (event) => {
    setAnchorEl(event.currentTarget);
  };

  const resetAddDialogForm = () => {
    setSearchQuery('');
    setSearchScope('movie,show');
    setPickedRow(null);
    setStreamMode('subscription');
    setProviderPick(null);
    setSelectedPeople([]);
    reset({ title: '' });
  };

  const closeAddDialog = () => {
    setAddDialogOpen(false);
    setAddTab(ADD_TAB_TRAKT);
    resetAddDialogForm();
  };

  const openAddDialog = () => {
    setAddDialogOpen(true);
    setAddTab(ADD_TAB_TRAKT);
    resetAddDialogForm();
    handleClose();
  };

  const traktSearchQuery = useQuery({
    queryKey: ['trakt-search', debouncedSearch, searchScope],
    queryFn: () => api.traktSearch(debouncedSearch, searchScope),
    enabled: addDialogOpen && addTab === ADD_TAB_TRAKT && debouncedSearch.trim().length >= 2,
  });

  const addTraktMutation = useMutation({
    mutationFn: async () => {
      if (!list || list.id == null) {
        throw new Error('Select a list first');
      }
      if (!pickedRow) {
        throw new Error('Select a title');
      }
      const id = getTraktId(pickedRow);
      const type = pickedRow.type;
      if (!id || (type !== 'show' && type !== 'movie')) {
        throw new Error('Invalid selection');
      }
      // No Trakt write: hydrate + store locally (phase 2).
      const added = await api.addItemToList(list.id, {
        type,
        traktId: id,
        personIds: selectedPeople.map((p) => p.id),
      });
      if (added?.id && providerPick?.link) {
        // Persist the chosen streaming link (the add route leaves web_url
        // empty; this is the same explicit save the old flow performed).
        await api.saveWatchable(added.id, {
          hidden: added.hidden,
          comment: added.comment,
          noautoadvance: added.noautoadvance,
          webUrl: providerPick.link,
          streamingServiceId: providerPick.serviceId ?? null,
          streamingAddonId: providerPick.addonId ?? null,
        });
      }
      return added;
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const values = getValues();
      const title = String(values.title || '').trim();
      if (!title) {
        throw new Error('Enter a title');
      }
      if (!list || list.id == null) {
        throw new Error('Select a list first');
      }
      const watchable = {
        title,
        list_id: list.id,
        noautoadvance: true,
        personIds: selectedPeople.map((p) => p.id),
      };
      await api.createWatchable(watchable);
    },
  });

  const ensureVisibleAfterAdd = (watchable, { pickedProviderLink = null } = {}) => {
    const hasPlayUrl = Boolean(watchable?.web_url || pickedProviderLink);
    if (hasPlayUrl) {
      return;
    }
    if (!videoStoreMode && typeof onEnableVideoStore === 'function') {
      onEnableVideoStore();
      messageContext.sendMessage({
        message: 'No play link yet — showing Video Store items. Use Edit to add a URL later.',
        severity: 'info',
        open: true,
      });
      return;
    }
    messageContext.sendMessage({
      message: 'No play link yet. Use Edit to add a URL later.',
      severity: 'info',
      open: true,
    });
  };

  const finishAdd = (watchable, opts = {}) => {
    queryClient.invalidateQueries({ queryKey: ['watchlist'] });
    ensureVisibleAfterAdd(watchable, opts);
    closeAddDialog();
    handleClose();
  };

  const handleAddError = (e, opts = {}) => {
    // handleResponse already surfaced the toast. A duplicate add (409) is
    // effectively a success state — the title is on the list — so close
    // and refresh like a normal add instead of dead-ending the dialog.
    if (/is already on/.test(String(e?.message || ''))) {
      finishAdd(e?.data?.watchable, opts);
    }
  };

  const addDialog = (
    <Dialog
      open={addDialogOpen}
      onClose={closeAddDialog}
      maxWidth="sm"
      fullWidth
      scroll="paper"
      aria-labelledby="add-item-dialog-tabs"
    >
      <DialogTitle id="add-item-dialog-tabs" sx={{ pb: 0 }}>
        <Tabs
          value={addTab}
          onChange={(_, v) => setAddTab(v)}
          aria-label="How to add a title"
        >
          <Tab label="Trakt" id="add-item-tab-0" aria-controls="add-item-tabpanel-0" />
          <Tab label="Local only" id="add-item-tab-1" aria-controls="add-item-tabpanel-1" />
        </Tabs>
      </DialogTitle>
      <DialogContent dividers>
        <AddDialogTabPanel value={addTab} index={ADD_TAB_TRAKT}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          Choose movies, TV shows, or both, then search Trakt.
        </Typography>
        <ToggleButtonGroup
          exclusive
          fullWidth
          size="small"
          value={searchScope}
          onChange={(_, v) => {
            if (v != null) {
              setSearchScope(v);
              setPickedRow(null);
              setProviderPick(null);
            }
          }}
          sx={{ mb: 2 }}
        >
          <ToggleButton value="movie">Movie</ToggleButton>
          <ToggleButton value="show">TV show</ToggleButton>
          <ToggleButton value="movie,show">Both</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          fullWidth
          label="Search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPickedRow(null);
            setProviderPick(null);
          }}
          sx={{ mb: 2 }}
        />
        {traktSearchQuery.isFetching && <CircularProgress size={28} sx={{ mb: 1 }} />}
        {traktSearchQuery.isError && (
          <Typography color="error" variant="body2">{traktSearchQuery.error?.message}</Typography>
        )}
        <List dense sx={{ maxHeight: 360, overflow: 'auto' }}>
          {(traktSearchQuery.data?.results || []).map((row) => {
            const id = getTraktId(row);
            const title = getTitle(row) || '(no title)';
            const key = `${row.type}-${id}`;
            const selected = pickedRow
              && pickedRow.type === row.type
              && getTraktId(pickedRow) === id;
            const poster = traktPosterSrc(row);
            const year = rowYear(row);
            return (
              <ListItemButton
                key={key}
                selected={Boolean(selected)}
                onClick={() => {
                  setPickedRow(row);
                  setProviderPick(null);
                }}
              >
                <ListItemAvatar sx={{ minWidth: 56 }}>
                  {poster ? (
                    <Box
                      component="img"
                      src={poster}
                      alt=""
                      sx={{ width: 40, height: 60, objectFit: 'cover', borderRadius: 0.5 }}
                    />
                  ) : (
                    <Box sx={{ width: 40, height: 60, bgcolor: 'action.hover', borderRadius: 0.5 }} />
                  )}
                </ListItemAvatar>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body1" sx={{ lineHeight: 1.2 }} color="text.secondary">
                    {title}
                    {row.type ? ` (${row.type})` : ''}
                  </Typography>
                  {year ? (
                    <Typography variant="body2" color="text.secondary">{year}</Typography>
                  ) : null}
                </Box>
              </ListItemButton>
            );
          })}
        </List>
        {streamingEnabled && streamParams && (
          <StreamingAvailabilityBlock
            query={streamingQuery}
            streamMode={streamMode}
            onStreamModeChange={setStreamMode}
            providerPick={providerPick}
            onProviderPick={setProviderPick}
          />
        )}
        </AddDialogTabPanel>
        <AddDialogTabPanel value={addTab} index={ADD_TAB_LOCAL}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Add a title that is not linked to Trakt (manual entry only). This is generally
          used for things like YouTube or Kanopy videos.
        </Typography>
        <TextField
          autoFocus
          fullWidth
          variant="standard"
          id="add-local-title"
          label="Title"
          multiline
          maxRows={4}
          {...register('title')}
        />
        </AddDialogTabPanel>
        <Box sx={{ mt: 2 }}>
          <PeopleMultiSelect
            value={selectedPeople}
            onChange={setSelectedPeople}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={closeAddDialog}>Close</Button>
        {addTab === ADD_TAB_TRAKT && (
        <Button
          variant="contained"
          disabled={!pickedRow || addTraktMutation.isPending}
          onClick={() => addTraktMutation.mutate(undefined, {
            onSuccess: (data) => finishAdd(data, { pickedProviderLink: providerPick?.link }),
            onError: (e) => handleAddError(e, { pickedProviderLink: providerPick?.link }),
          })}
        >
          Add to list
        </Button>
        )}
        {addTab === ADD_TAB_LOCAL && (
        <Button
          variant="contained"
          disabled={
            createMutation.isPending
            || !String(localTitleValue || '').trim()
          }
          onClick={() => createMutation.mutate(undefined, {
            onSuccess: (data) => finishAdd(data),
            onError: (e) => handleAddError(e),
          })}
        >
          Save
        </Button>
        )}
      </DialogActions>
    </Dialog>
  );

  return (
    <div>
      <Button
        variant="outlined"
        onClick={handleClick}
        disabled={!listReady}
        aria-controls={open ? 'demo-customized-menu' : undefined}
        aria-haspopup="true"
        aria-expanded={open ? 'true' : undefined}
        disableElevation
        endIcon={<KeyboardArrowDownIcon />}
      >
        Add
      </Button>
      <StyledMenu
        id="demo-customized-menu"
        slotProps={{
          list: {
            'aria-labelledby': 'demo-customized-button',
          },
        }}
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
      >
        <MenuItem
          onClick={openAddDialog}
          disabled={!listReady}
          disableRipple
        >
          <SearchIcon />
          Add title
        </MenuItem>
        <MenuItem onClick={addTraktWebsite} disableRipple>
          <OpenInNewIcon />
          Open Trakt search
        </MenuItem>
      </StyledMenu>
      {addDialog}
    </div>
  );
};
export default AddItem;
