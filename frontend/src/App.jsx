import { useState, useEffect } from 'react';
import {
  Link as RouterLink,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import {
  Typography, Toolbar, Container, AppBar, IconButton, Menu, MenuItem, Box,
  ToggleButton, ToggleButtonGroup, Tooltip, Button,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import Grid from '@mui/material/Grid';
import MenuIcon from '@mui/icons-material/Menu';
import LogoutIcon from '@mui/icons-material/Logout';
import Api from './service/api';
import ListPicker from './ListPicker';
import PlayerPicker from './PlayerPicker';
import CheckEpisodesButton from './CheckEpisodesButton';
import { SettingsProvider, SettingsMenuItem } from './SettingsDialog';
import { StreamingServicesProvider, StreamingServicesMenuItem } from './StreamingServicesDialog';
import ShowHiddenButton from './ShowHiddenButton';
import ShowMissingUrlsButton from './ShowMissingUrlsButton';
import ReconnectButton from './ReconnectButton';
import SortPicker from './SortPicker';
import BrowseFilterSummary from './BrowseFilterSummary';
import AddItem from './AddItem';
import StartVotingButton from './StartVotingButton';
import useLocalStorage from './hooks/useLocalStorage';
import MessageContextWrapper from './context/MessageContext';
import { WatchableEditProvider, useWatchableEdit } from './WatchableEditDialog';
import { WatchableDetailProvider, useWatchableDetail } from './WatchableDetailDialog';
import { defaultBrowseFilters } from './browseFilters';
import useAppName from './hooks/useAppName';

function AppTitle() {
  const { closeEdit } = useWatchableEdit();
  const { closeDetail } = useWatchableDetail();
  const appName = useAppName();

  return (
    <Typography
      variant="h6"
      noWrap
      component={RouterLink}
      to="/"
      onClick={() => {
        closeDetail();
        closeEdit();
      }}
      sx={{
        flexShrink: 0,
        width: { xs: '100%', sm: 'auto' },
        textAlign: { xs: 'center', sm: 'left' },
        color: 'inherit',
        textDecoration: 'none',
        cursor: 'pointer',
        '&:hover': {
          opacity: 0.85,
        },
      }}
    >
      {appName}
    </Typography>
  );
}

const listStorageKey = 'watchlist.trakt_list';
const localStorageKey = 'watchlist.player';
const hiddenStorageKey = 'watchlist.hidden';
const sortStorageKey = 'watchlist.sort';
const filtersStorageKey = 'watchlist.browseFilters';
const viewModeByListKey = 'watchlist.viewModeByList';
const videoStoreByListKey = 'watchlist.videoStoreByList';

function listIdFromList(list) {
  // Local list rows (phase 2); the id keys per-list view preferences.
  if (list?.id == null) return null;
  return String(list.id);
}

/**
 * Auth gate for the app shell: first run (setupRequired) goes to /setup,
 * otherwise a missing session (getMe returns null on 401) goes to /login
 * with the current location as returnTo. getMe deliberately bypasses
 * handleResponse so the gate cannot trigger its 401 redirect loop.
 * @returns {{ loading: boolean, redirect: string|null }}
 */
function useAuthBootstrap() {
  const location = useLocation();
  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });
  const meQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: async () => Api.getMe(),
    enabled: statusQuery.isFetched,
    retry: false,
    staleTime: 60 * 1000,
  });
  if (!statusQuery.isFetched || meQuery.isPending) {
    return { loading: true, redirect: null };
  }
  if (meQuery.isError) {
    // Other failures: render the shell and let its data queries surface
    // errors (handleResponse redirects on a real 401).
    return { loading: false, redirect: null };
  }
  if (meQuery.data == null) {
    const returnTo = encodeURIComponent(
      `${location.pathname}${location.search}`,
    );
    return { loading: false, redirect: `/login?returnTo=${returnTo}` };
  }
  return { loading: false, redirect: null };
}

function App() {
  const auth = useAuthBootstrap();
  const navigate = useNavigate();
  const [anchorEl, setAnchorEl] = useState(null);
  const open = Boolean(anchorEl);
  const handleClick = (event) => {
    setAnchorEl(event.currentTarget);
  };
  const handleClose = () => {
    setAnchorEl(null);
  };
  const handleLogout = async () => {
    try {
      await Api.logout();
    } catch (e) {
      // ignore; still clear local session by navigating
    }
    navigate('/login', { replace: true });
  };

  const [list, setList] = useLocalStorage(listStorageKey, '');
  const [player, setPlayer] = useLocalStorage(localStorageKey, '');
  const [sort, setSort] = useLocalStorage(sortStorageKey, '');
  const [showHidden, setShowHidden] = useLocalStorage(hiddenStorageKey, false);
  const [browseFilters, setBrowseFilters] = useLocalStorage(
    filtersStorageKey,
    defaultBrowseFilters(),
  );
  const [viewModeByList, setViewModeByList] = useLocalStorage(viewModeByListKey, {});
  const [videoStoreByList, setVideoStoreByList] = useLocalStorage(videoStoreByListKey, {});

  const listId = listIdFromList(list);

  // Restore Flat/Shelves + Video Store Mode for the selected list
  useEffect(() => {
    if (!listId) return;
    const stored = viewModeByList?.[listId];
    const nextMode = stored === 'shelves' ? 'shelves' : 'flat';
    const nextVideoStore = Boolean(videoStoreByList?.[listId]);
    setBrowseFilters((prev) => {
      const current = prev && typeof prev === 'object' ? prev : defaultBrowseFilters();
      if (current.viewMode === nextMode && Boolean(current.videoStoreMode) === nextVideoStore) {
        return current;
      }
      return { ...current, viewMode: nextMode, videoStoreMode: nextVideoStore };
    });
  // Only react to list changes; per-list maps update from toggle handlers
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId]);

  const setViewMode = (nextMode) => {
    if (!nextMode) return;
    setBrowseFilters((prev) => {
      const current = prev && typeof prev === 'object' ? prev : defaultBrowseFilters();
      return { ...current, viewMode: nextMode };
    });
    if (listId) {
      setViewModeByList((prev) => ({
        ...(prev && typeof prev === 'object' ? prev : {}),
        [listId]: nextMode,
      }));
    }
  };

  const setVideoStoreMode = (nextOn) => {
    const on = Boolean(nextOn);
    setBrowseFilters((prev) => {
      const current = prev && typeof prev === 'object' ? prev : defaultBrowseFilters();
      return { ...current, videoStoreMode: on };
    });
    if (listId) {
      setVideoStoreByList((prev) => ({
        ...(prev && typeof prev === 'object' ? prev : {}),
        [listId]: on,
      }));
    }
  };

  // 80px margin is space for remote control
  if (auth.redirect) {
    return <Navigate to={auth.redirect} replace />;
  }
  if (auth.loading) {
    return null;
  }
  return (
    <Container maxWidth={false} sx={{ bgcolor: 'background.default', minHeight: '100vh', marginBottom: '80px' }}>
      <WatchableEditProvider>
      <MessageContextWrapper>
      <SettingsProvider>
      <StreamingServicesProvider>
      <WatchableDetailProvider>
        <AppBar
          position="static"
          sx={{
            bgcolor: 'topBar.main',
            color: 'topBar.contrastText',
          }}
        >
          <Container maxWidth="xl">
            <Toolbar
              disableGutters
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 2,
                width: '100%',
                py: 1,
              }}
            >
              <AppTitle />
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: { xs: 1, sm: 2 },
                  flexWrap: 'nowrap',
                  justifyContent: { xs: 'stretch', sm: 'flex-end' },
                  ml: { xs: 0, sm: 'auto' },
                  width: { xs: '100%', sm: 'auto' },
                  minWidth: 0,
                }}
              >
                <Box sx={{
                  flex: { xs: '1 1 0', sm: '0 0 auto' },
                  minWidth: { xs: 0, sm: 160 },
                  maxWidth: { xs: 'none', sm: 280 },
                  width: { sm: 280 },
                }}
                >
                  <ListPicker list={list} setList={setList} />
                </Box>
                <Box sx={{
                  flex: { xs: '1 1 0', sm: '0 0 auto' },
                  minWidth: { xs: 0, sm: 140 },
                  maxWidth: { xs: 'none', sm: 220 },
                  width: { sm: 220 },
                }}
                >
                  <PlayerPicker setPlayer={setPlayer} player={player} />
                </Box>
                <IconButton
                  id="basic-button"
                  aria-controls={open ? 'basic-menu' : undefined}
                  aria-haspopup="true"
                  aria-expanded={open ? 'true' : undefined}
                  onClick={handleClick}
                  color="inherit"
                  edge="end"
                  sx={{ flexShrink: 0 }}
                >
                  <MenuIcon />
                </IconButton>
                <Menu
                  id="basic-menu"
                  anchorEl={anchorEl}
                  open={open}
                  onClose={handleClose}
                  slotProps={{
                    list: {
                      'aria-labelledby': 'basic-button',
                    },
                  }}
                >
                  <MenuItem onClick={handleClose}>
                    <CheckEpisodesButton list={list}></CheckEpisodesButton>
                  </MenuItem>
                  <MenuItem
                    onClick={(e) => {
                      // Keep menu open when toggling the vote-filter checkbox
                      if (e.target.closest?.('input[type="checkbox"]')
                        || e.target.closest?.('.MuiFormControlLabel-root')) {
                        e.stopPropagation();
                        return;
                      }
                      handleClose();
                    }}
                  >
                    <StartVotingButton list={list} player={player} filters={browseFilters} />
                  </MenuItem>
                  <MenuItem onClick={handleClose}>
                    <ShowHiddenButton showHidden={showHidden}
                      setShowHidden={setShowHidden}></ShowHiddenButton>
                  </MenuItem>
                  <MenuItem onClick={handleClose}>
                    <ShowMissingUrlsButton
                      showMissingUrls={Boolean(browseFilters?.videoStoreMode)}
                      setShowMissingUrls={setVideoStoreMode}
                    />
                  </MenuItem>
                  {player !== 'adb-googletv' ? null : (
                  <MenuItem onClick={handleClose}>
                    <ReconnectButton player={player}></ReconnectButton>
                  </MenuItem>
                  )}
                  <StreamingServicesMenuItem onMenuClose={handleClose} />
                  <SettingsMenuItem onMenuClose={handleClose} />
                  <MenuItem onClick={handleClose}>
                    <Button
                      aria-label="logout"
                      color="secondary"
                      onClick={handleLogout}
                      startIcon={<LogoutIcon />}
                    >
                      Logout
                    </Button>
                  </MenuItem>
                </Menu>
              </Box>
            </Toolbar>
          </Container>
        </AppBar>
        <AppBar
          position="static"
          color="default"
          elevation={0}
          className="SortBar"
          sx={{
            borderBottom: 1,
            borderColor: 'divider',
            bgcolor: 'background.default',
          }}
        >
          <Container maxWidth="xl">
            <Toolbar
              disableGutters
              variant="dense"
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 2,
                py: 1.5,
                minHeight: { xs: 48, sm: 52 },
              }}
            >
              <Box sx={{ minWidth: 140, maxWidth: 220, flexShrink: 0 }}>
                <SortPicker sort={sort} setSort={setSort} />
              </Box>
              <BrowseFilterSummary filters={browseFilters} setFilters={setBrowseFilters} />
              <ToggleButtonGroup
                exclusive
                size="small"
                value={browseFilters?.viewMode || 'flat'}
                onChange={(_e, next) => setViewMode(next)}
                aria-label="view mode"
                sx={{ flexShrink: 0 }}
              >
                <ToggleButton value="flat">Flat</ToggleButton>
                <ToggleButton value="shelves">Shelves</ToggleButton>
              </ToggleButtonGroup>
              <Tooltip title="Show titles without a Play URL (browse / rent later)">
                <ToggleButton
                  size="small"
                  value="video-store"
                  selected={Boolean(browseFilters?.videoStoreMode)}
                  onChange={() => setVideoStoreMode(!browseFilters?.videoStoreMode)}
                  aria-label="Video store mode"
                  sx={{ flexShrink: 0 }}
                >
                  Video store
                </ToggleButton>
              </Tooltip>
              <Box sx={{ flexShrink: 0, ml: { xs: 0, sm: 'auto' } }}>
                <AddItem
                  list={list}
                  videoStoreMode={Boolean(browseFilters?.videoStoreMode)}
                  onEnableVideoStore={() => setVideoStoreMode(true)}
                />
              </Box>
            </Toolbar>
          </Container>
        </AppBar>
        <Box sx={{ bgcolor: 'background.default', p: 1 }}>
          <Grid container spacing={2} className="App">
            <Grid size={12}>
              <Outlet context={{
                list,
                player,
                showHidden,
                sort,
                browseFilters,
                setBrowseFilters,
                setVideoStoreMode,
              }}
              />
            </Grid>
          </Grid>
        </Box>
      </WatchableDetailProvider>
      </StreamingServicesProvider>
      </SettingsProvider>
      </MessageContextWrapper>
      </WatchableEditProvider>
    </Container >
  );
}

export default App;
