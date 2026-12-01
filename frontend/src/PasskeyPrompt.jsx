import { useState } from 'react';
import {
  Alert, Button, Snackbar, Stack,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { startRegistration } from '@simplewebauthn/browser';
import Api from './service/api';

/**
 * Soft nudge after an email-link login until the account has a passkey
 * (phase 7). Dismissible for the session; disappears once one exists.
 */
function PasskeyPrompt() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const meQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: async () => Api.getMe(),
    staleTime: 60 * 1000,
  });

  const open = Boolean(meQuery.data?.promptPasskey);

  const dismiss = async () => {
    try {
      await Api.dismissPasskeyPrompt();
      queryClient.invalidateQueries({ queryKey: ['auth-me'] });
    } catch {
      // Still hide locally if the call fails.
      queryClient.setQueryData(['auth-me'], (prev) => (
        prev ? { ...prev, promptPasskey: false } : prev
      ));
    }
  };

  const addPasskey = async () => {
    setBusy(true);
    setError('');
    try {
      const options = await Api.passkeyRegisterOptions();
      const credential = await startRegistration({ optionsJSON: options });
      await Api.passkeyRegister({ credential });
      queryClient.invalidateQueries({ queryKey: ['auth-me'] });
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
    } catch (e) {
      const name = e?.name || '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setError('Passkey registration was cancelled.');
      } else {
        setError(e.message || 'Could not add passkey');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Snackbar
      open={open}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: { xs: 96, sm: 24 } }}
    >
      <Alert
        severity="info"
        variant="filled"
        sx={{ width: '100%', maxWidth: 480 }}
        action={(
          <Stack direction="row" spacing={1}>
            <Button color="inherit" size="small" disabled={busy} onClick={addPasskey}>
              {busy ? 'Waiting…' : 'Add passkey'}
            </Button>
            <Button color="inherit" size="small" onClick={dismiss}>
              Not now
            </Button>
          </Stack>
        )}
      >
        {error || 'Add a passkey so you can skip the email link next time.'}
      </Alert>
    </Snackbar>
  );
}

export default PasskeyPrompt;
