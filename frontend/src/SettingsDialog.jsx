import {
  createContext, useContext, useState, useMemo, useCallback, useEffect,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Dialog, DialogTitle, DialogContent, Tab, Tabs, MenuItem, Button,
} from '@mui/material';
import SettingsIcon from '@mui/icons-material/Settings';
import Settings from './Settings';
import MoodsSettings from './MoodsSettings';
import PeopleSettings from './PeopleSettings';
import AccountSettings from './AccountSettings';
import TabPanel from './TabPanel';

const SettingsDialogContext = createContext(null);

export function useSettingsDialog() {
  const ctx = useContext(SettingsDialogContext);
  if (!ctx) {
    throw new Error('useSettingsDialog must be used within SettingsProvider');
  }
  return ctx;
}

export function SettingsProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(0);
  const [searchParams] = useSearchParams();

  const openDialog = useCallback((initialTab = 0) => {
    setTab(initialTab);
    setOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setOpen(false);
  }, []);

  const atproto = searchParams.get('atproto');
  useEffect(() => {
    if (!atproto) return;
    if (atproto === 'confirm' || atproto === 'linked' || atproto === 'error') {
      openDialog(3);
    }
  }, [atproto, openDialog]);

  const value = useMemo(
    () => ({ openDialog, closeDialog, open, tab, setTab }),
    [openDialog, closeDialog, open, tab],
  );

  return (
    <SettingsDialogContext.Provider value={value}>
      {children}
      <Dialog
        open={open}
        onClose={closeDialog}
        maxWidth="md"
        fullWidth
        scroll="paper"
        aria-labelledby="settings-dialog-tabs"
      >
        <DialogTitle id="settings-dialog-tabs" sx={{ pb: 0 }}>
          <Tabs
            value={tab}
            onChange={(_, newValue) => setTab(newValue)}
            aria-label="Settings"
          >
            <Tab
              label="People"
              id="settings-tab-0"
              aria-controls="settings-tabpanel-0"
            />
            <Tab
              label="Moods"
              id="settings-tab-1"
              aria-controls="settings-tabpanel-1"
            />
            <Tab
              label="Remote ADB"
              id="settings-tab-2"
              aria-controls="settings-tabpanel-2"
            />
            <Tab
              label="Account"
              id="settings-tab-3"
              aria-controls="settings-tabpanel-3"
            />
          </Tabs>
        </DialogTitle>
        <DialogContent
          dividers
          sx={{
            height: { xs: '60vh', sm: 480 },
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <TabPanel
            value={tab}
            index={0}
            idBase="settings"
            sx={{ pt: 1, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >
            <PeopleSettings onClose={closeDialog} embedded />
          </TabPanel>
          <TabPanel
            value={tab}
            index={1}
            idBase="settings"
            sx={{ pt: 1, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >
            <MoodsSettings onClose={closeDialog} embedded />
          </TabPanel>
          <TabPanel
            value={tab}
            index={2}
            idBase="settings"
            sx={{ pt: 1, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >
            <Settings onClose={closeDialog} embedded />
          </TabPanel>
          <TabPanel
            value={tab}
            index={3}
            idBase="settings"
            sx={{ pt: 1, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >
            <AccountSettings onClose={closeDialog} embedded />
          </TabPanel>
        </DialogContent>
      </Dialog>
    </SettingsDialogContext.Provider>
  );
}

export function SettingsMenuItem({ onMenuClose }) {
  const { openDialog } = useSettingsDialog();
  return (
    <MenuItem disableRipple sx={{ py: 0.5 }}>
      <Button
        aria-label="settings"
        color="primary"
        fullWidth
        startIcon={<SettingsIcon />}
        onClick={() => {
          onMenuClose();
          openDialog(0);
        }}
        sx={{ justifyContent: 'flex-start' }}
      >
        Settings...
      </Button>
    </MenuItem>
  );
}
