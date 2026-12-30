import {
  createContext, useContext, useState, useMemo, useCallback,
} from 'react';
import {
  Dialog, DialogTitle, DialogContent, Tab, Tabs, Box, MenuItem, Button,
} from '@mui/material';
import StreamIcon from '@mui/icons-material/Stream';
import StreamingAccess from './StreamingAccess';

const StreamingServicesContext = createContext(null);

function TabPanel({ children, value, index }) {
  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`streaming-services-tabpanel-${index}`}
    >
      {value === index ? <Box sx={{ pt: 1 }}>{children}</Box> : null}
    </div>
  );
}

export function useStreamingServicesDialog() {
  const ctx = useContext(StreamingServicesContext);
  if (!ctx) {
    throw new Error('useStreamingServicesDialog must be used within StreamingServicesProvider');
  }
  return ctx;
}

export function StreamingServicesProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(0);

  const openDialog = useCallback((initialTab = 0) => {
    setTab(initialTab);
    setOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setOpen(false);
  }, []);

  const value = useMemo(
    () => ({ openDialog, closeDialog, open, tab, setTab }),
    [openDialog, closeDialog, open, tab],
  );

  return (
    <StreamingServicesContext.Provider value={value}>
      {children}
      <Dialog
        open={open}
        onClose={closeDialog}
        maxWidth="md"
        fullWidth
        scroll="paper"
        aria-labelledby="streaming-services-dialog-tabs"
      >
        <DialogTitle id="streaming-services-dialog-tabs" sx={{ pb: 0 }}>
          <Tabs
            value={tab}
            onChange={(_, newValue) => setTab(newValue)}
            aria-label="Streaming services"
          >
            <Tab
              label="Subscriptions"
              id="streaming-services-tab-0"
              aria-controls="streaming-services-tabpanel-0"
            />
            <Tab
              label="Add-ons"
              id="streaming-services-tab-1"
              aria-controls="streaming-services-tabpanel-1"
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
          <StreamingAccess
            onClose={closeDialog}
            embedded
            activeTab={tab}
          />
        </DialogContent>
      </Dialog>
    </StreamingServicesContext.Provider>
  );
}

export function StreamingServicesMenuItem({ onMenuClose }) {
  const { openDialog } = useStreamingServicesDialog();
  return (
    <MenuItem disableRipple sx={{ py: 0.5 }}>
      <Button
        aria-label="streaming services"
        color="primary"
        fullWidth
        startIcon={<StreamIcon />}
        onClick={() => {
          onMenuClose();
          openDialog(0);
        }}
        sx={{ justifyContent: 'flex-start', textTransform: 'none' }}
      >
        Streaming Services...
      </Button>
    </MenuItem>
  );
}
