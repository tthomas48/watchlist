import { useState } from 'react';
import { Link as RouterLink, Navigate } from 'react-router-dom';
import {
  Alert, Button, Link, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import Api from '../service/api';

function Setup() {
  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });

  const [sentTo, setSentTo] = useState(null);
  const [submitError, setSubmitError] = useState('');

  const legacyInstall = Boolean(statusQuery.data?.legacyInstall);

  const {
    register, handleSubmit,
    formState: { isSubmitting, errors },
  } = useForm({ defaultValues: { email: '', displayName: '' } });

  if (statusQuery.isLoading) {
    return null;
  }
  if (statusQuery.data && statusQuery.data.setupRequired === false) {
    // An account already exists: nothing left to set up.
    return <Navigate to="/login" replace />;
  }

  const submitSetup = async ({ email, displayName }) => {
    setSubmitError('');
    try {
      if (legacyInstall) {
        // First-run conversion of a legacy single-user install (phase 2 §8).
        await Api.migrateLegacyInstall({ email });
      } else {
        await Api.setupAccount({
          email,
          displayName: displayName?.trim() ? displayName.trim() : undefined,
        });
      }
      setSentTo(email);
    } catch (e) {
      setSubmitError(e.message);
    }
  };

  return (
    <Stack
      alignItems="center"
      justifyContent="center"
      sx={{ minHeight: '100vh', bgcolor: 'background.default', p: 2 }}
    >
      <Paper variant="outlined" sx={{ p: 4, width: '100%', maxWidth: 420 }}>
        <Stack direction="column" alignItems="center" spacing={2}>
          <Typography variant="h5">Set up your Watchlist</Typography>
          {sentTo ? (
            <>
              <Typography variant="h6">Check your email</Typography>
              <Typography variant="body2" color="text.secondary" align="center">
                We sent a sign-in link to
                {' '}
                <strong>{sentTo}</strong>
                .
                {legacyInstall
                  ? ' Opening it signs you in to your converted account.'
                  : ' Opening it creates your admin account and signs you in.'}
              </Typography>
              <Link component={RouterLink} to="/login" variant="body2">
                Continue to sign in
              </Link>
            </>
          ) : (
            <>
              {legacyInstall ? (
                <Typography variant="body2" color="text.secondary" align="center">
                  Found a legacy single-user install — enter your email to
                  convert it. Your lists, titles, episodes and posters are
                  copied to the new account; the old database is kept as a
                  backup.
                </Typography>
              ) : (
                <Typography variant="body2" color="text.secondary" align="center">
                  This first account becomes the admin of your Watchlist.
                  You will sign in with a link emailed to you — there are no
                  passwords.
                </Typography>
              )}
              {submitError && (
                <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
              )}
              {errors.email && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {errors.email.message}
                </Alert>
              )}
              <form onSubmit={handleSubmit(submitSetup)} noValidate>
                <Stack direction="column" alignItems="center" spacing={2}>
                  <TextField
                    {...register('email', {
                      required: 'Email is required',
                      pattern: {
                        value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                        message: 'Enter a valid email address',
                      },
                    })}
                    label="Email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    variant="outlined"
                    fullWidth
                  />
                  {!legacyInstall && (
                    <TextField
                      {...register('displayName')}
                      label="Display name (optional)"
                      name="displayName"
                      variant="outlined"
                      fullWidth
                    />
                  )}
                  <Button
                    variant="contained"
                    type="submit"
                    disabled={isSubmitting}
                    fullWidth
                  >
                    {isSubmitting
                      ? (legacyInstall ? 'Converting…' : 'Sending…')
                      : (legacyInstall ? 'Convert my install' : 'Create admin account')}
                  </Button>
                </Stack>
              </form>
            </>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

export default Setup;
