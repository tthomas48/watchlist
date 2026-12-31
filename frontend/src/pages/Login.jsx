import { useState } from 'react';
import {
  Navigate, useNavigate, useSearchParams,
} from 'react-router-dom';
import {
  Alert, Button, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import Api from '../service/api';
import useAppName from '../hooks/useAppName';

function Login() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const returnTo = searchParams.get('returnTo') || undefined;
  const atprotoError = searchParams.get('atproto') === 'error';
  const appName = useAppName();

  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });

  const [submitError, setSubmitError] = useState('');

  const {
    register, handleSubmit,
    formState: { isSubmitting, errors },
  } = useForm({ defaultValues: { handle: '' } });

  if (statusQuery.isLoading) {
    return null;
  }
  if (statusQuery.data?.setupRequired) {
    return <Navigate to="/setup" replace />;
  }

  const startLogin = async ({ handle }) => {
    setSubmitError('');
    try {
      const res = await Api.startAtproto({ handle, returnTo });
      if (res?.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
        return;
      }
      setSubmitError('Could not start Atmosphere sign-in.');
    } catch (e) {
      setSubmitError(e.message || 'Could not start Atmosphere sign-in.');
    }
  };

  return (
    <Stack
      sx={{
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        bgcolor: 'background.default',
        p: 2,
      }}
    >
      <Paper variant="outlined" sx={{ p: 4, width: '100%', maxWidth: 420 }}>
        <Stack direction="column" alignItems="center" spacing={2}>
          <Typography variant="h5">{appName}</Typography>
          <Typography variant="h6">Sign in with Atmosphere</Typography>
          <Typography variant="body2" color="text.secondary" align="center">
            Use your Bluesky / Atmosphere handle to sign in.
          </Typography>
          {atprotoError && (
            <Alert severity="error" sx={{ width: '100%' }}>
              Atmosphere sign-in failed. Please try again.
            </Alert>
          )}
          {submitError && (
            <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
          )}
          {errors.handle && (
            <Alert severity="error" sx={{ width: '100%' }}>
              {errors.handle.message}
            </Alert>
          )}
          <form onSubmit={handleSubmit(startLogin)} noValidate style={{ width: '100%' }}>
            <Stack direction="column" alignItems="center" spacing={2}>
              <TextField
                {...register('handle', { required: 'Handle is required' })}
                label="Atmosphere handle"
                name="handle"
                placeholder="you.bsky.social"
                autoComplete="username"
                variant="outlined"
                fullWidth
              />
              <Button
                variant="contained"
                type="submit"
                disabled={isSubmitting}
                fullWidth
              >
                {isSubmitting ? 'Connecting…' : 'Continue with Atmosphere'}
              </Button>
            </Stack>
          </form>
        </Stack>
      </Paper>
    </Stack>
  );
}

export default Login;
