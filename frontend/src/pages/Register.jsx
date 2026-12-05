import { useState } from 'react';
import {
  Link as RouterLink, Navigate, useSearchParams,
} from 'react-router-dom';
import {
  Alert, Button, Link, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import Api from '../service/api';

function Register() {
  const [searchParams] = useSearchParams();
  const returnTo = searchParams.get('returnTo');

  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });

  const [sentTo, setSentTo] = useState(null);
  const [submitError, setSubmitError] = useState('');
  const [resendPending, setResendPending] = useState(false);

  const {
    register, handleSubmit,
    formState: { isSubmitting, errors },
  } = useForm({ defaultValues: { email: '', displayName: '' } });

  if (statusQuery.isLoading) {
    return null;
  }
  if (statusQuery.data?.setupRequired) {
    // No accounts exist yet: the first account must come from /setup.
    return <Navigate to="/setup" replace />;
  }

  const submitRegister = async ({ email, displayName }) => {
    setSubmitError('');
    try {
      await Api.register({
        email,
        displayName: displayName?.trim() ? displayName.trim() : undefined,
      });
      setSentTo(email);
    } catch (e) {
      setSubmitError(e.message);
    }
  };

  const resendLink = async () => {
    setSubmitError('');
    setResendPending(true);
    try {
      await Api.requestLoginLink({ email: sentTo });
    } catch (e) {
      setSubmitError(e.message);
    } finally {
      setResendPending(false);
    }
  };

  return (
    <Stack
      sx={{ 
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh', bgcolor: 'background.default', p: 2 
      }}
    >
      <Paper variant="outlined" sx={{ p: 4, width: '100%', maxWidth: 420 }}>
        <Stack direction="column" alignItems="center" spacing={2}>
          <Typography variant="h5">Watchlist</Typography>
          {sentTo ? (
            <>
              <Typography variant="h6">Check your email</Typography>
              <Typography variant="body2" color="text.secondary" align="center">
                We sent a sign-in link to
                {' '}
                <strong>{sentTo}</strong>
                . Opening it will sign you in.
              </Typography>
              {submitError && (
                <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
              )}
              <Button
                variant="outlined"
                onClick={resendLink}
                disabled={resendPending}
              >
                {resendPending ? 'Sending…' : 'Resend link'}
              </Button>
              <Link
                component="button"
                type="button"
                variant="body2"
                onClick={() => {
                  setSentTo(null);
                  setSubmitError('');
                }}
              >
                Use a different address
              </Link>
            </>
          ) : (
            <>
              <Typography variant="h6">Create an account</Typography>
              {submitError && (
                <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
              )}
              {errors.email && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {errors.email.message}
                </Alert>
              )}
              <form onSubmit={handleSubmit(submitRegister)} noValidate>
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
                  <TextField
                    {...register('displayName')}
                    label="Display name (optional)"
                    name="displayName"
                    variant="outlined"
                    fullWidth
                  />
                  <Button
                    variant="contained"
                    type="submit"
                    disabled={isSubmitting}
                    fullWidth
                  >
                    {isSubmitting ? 'Sending…' : 'Create account'}
                  </Button>
                </Stack>
              </form>
              <Link component={RouterLink} to={returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : '/login'} variant="body2">
                Already have an account? Sign in
              </Link>
            </>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

export default Register;
