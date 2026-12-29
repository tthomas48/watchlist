import { useState } from 'react';
import {
  Link as RouterLink, Navigate, useParams, useNavigate,
} from 'react-router-dom';
import {
  Alert, Button, Link, Paper, Stack, Typography,
} from '@mui/material';
import { useQuery, useMutation } from '@tanstack/react-query';
import Api from '../service/api';
import useAppName from '../hooks/useAppName';

const CLIENT_LABELS = {
  androidtv: 'Android TV',
  roku: 'Roku',
  appletv: 'Apple TV',
  web: 'Web',
  other: 'Device',
};

/**
 * Phase 6 device activation page: approve or deny a pending TV login.
 */
function ActivateDevice() {
  const { userCode } = useParams();
  const navigate = useNavigate();
  const [done, setDone] = useState(null);
  const appName = useAppName();

  const meQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => Api.getMe(),
    retry: false,
    staleTime: 30 * 1000,
  });

  const deviceQuery = useQuery({
    queryKey: ['device-login', userCode],
    queryFn: () => Api.getDeviceLogin(userCode),
    enabled: Boolean(meQuery.data && userCode),
    retry: false,
  });

  const decideMutation = useMutation({
    mutationFn: async (decision) => {
      if (decision === 'approve') {
        return Api.approveDeviceLogin(userCode);
      }
      return Api.denyDeviceLogin(userCode);
    },
    onSuccess: (_data, decision) => {
      setDone(decision);
    },
  });

  if (meQuery.isLoading) {
    return null;
  }

  if (!meQuery.data) {
    const returnTo = encodeURIComponent(`/activate/${userCode}`);
    return <Navigate to={`/login?returnTo=${returnTo}`} replace />;
  }

  if (done) {
    return (
      <Stack
        alignItems="center"
        justifyContent="center"
        sx={{ minHeight: '100vh', bgcolor: 'background.default', p: 2 }}
      >
        <Paper variant="outlined" sx={{ p: 4, width: '100%', maxWidth: 420 }}>
          <Stack spacing={2} alignItems="center">
            <Typography variant="h5">{appName}</Typography>
            <Typography variant="h6">
              {done === 'approve' ? 'Device signed in' : 'Sign-in denied'}
            </Typography>
            <Typography variant="body2" color="text.secondary" align="center">
              {done === 'approve'
                ? 'You can return to your TV — it should finish signing in shortly.'
                : 'The device will not be signed in. You can close this page.'}
            </Typography>
            <Button variant="contained" onClick={() => navigate('/')}>
              {`Back to ${appName}`}
            </Button>
          </Stack>
        </Paper>
      </Stack>
    );
  }

  const device = deviceQuery.data;
  const clientLabel = CLIENT_LABELS[device?.clientType] || 'Device';
  const loadError = deviceQuery.isError
    ? (deviceQuery.error?.message || 'Could not load this device sign-in request.')
    : '';

  return (
    <Stack
      alignItems="center"
      justifyContent="center"
      sx={{ minHeight: '100vh', bgcolor: 'background.default', p: 2 }}
    >
      <Paper variant="outlined" sx={{ p: 4, width: '100%', maxWidth: 420 }}>
        <Stack spacing={2} alignItems="center">
          <Typography variant="h5">{appName}</Typography>
          <Typography variant="h6">Sign in a device?</Typography>

          {deviceQuery.isLoading && (
            <Typography variant="body2" color="text.secondary">
              Loading…
            </Typography>
          )}

          {loadError && (
            <Alert severity="error" sx={{ width: '100%' }}>{loadError}</Alert>
          )}

          {device && device.status !== 'pending' && (
            <Alert severity="info" sx={{ width: '100%' }}>
              This request is already
              {' '}
              {device.status}
              .
            </Alert>
          )}

          {device && device.status === 'pending' && (
            <>
              <Typography variant="body1" align="center">
                Sign in
                {' '}
                <strong>{device.deviceName}</strong>
                {' '}
                (
                {clientLabel}
                )?
              </Typography>
              <Typography variant="body2" color="text.secondary" align="center">
                Code
                {' '}
                <strong>{device.userCode}</strong>
              </Typography>
              {decideMutation.isError && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {decideMutation.error?.message || 'Something went wrong'}
                </Alert>
              )}
              <Stack direction="row" spacing={2} sx={{ width: '100%' }}>
                <Button
                  variant="outlined"
                  color="inherit"
                  fullWidth
                  disabled={decideMutation.isPending}
                  onClick={() => decideMutation.mutate('deny')}
                >
                  Deny
                </Button>
                <Button
                  variant="contained"
                  fullWidth
                  disabled={decideMutation.isPending}
                  onClick={() => decideMutation.mutate('approve')}
                >
                  Approve
                </Button>
              </Stack>
            </>
          )}

          <Link component={RouterLink} to="/" variant="body2">
            Cancel
          </Link>
        </Stack>
      </Paper>
    </Stack>
  );
}

export default ActivateDevice;
