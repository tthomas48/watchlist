import { useState } from 'react';
import {
  Link as RouterLink, Navigate, useSearchParams,
} from 'react-router-dom';
import {
  Alert, Button, Divider, Link, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import Api from '../service/api';

const traktLoginHref = (returnTo) => (
  `${window.location.origin}/api/login?returnTo=${encodeURIComponent(returnTo)}`
);

function Login() {
  const [searchParams] = useSearchParams();
  const linkInvalid = searchParams.get('link') === 'invalid';
  const returnTo = searchParams.get('returnTo') || '/';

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
  } = useForm({ defaultValues: { email: '' } });

  if (statusQuery.isLoading) {
    return null;
  }
  if (statusQuery.data?.setupRequired) {
    return <Navigate to="/setup" replace />;
  }

  const requestLink = async ({ email }) => {
    setSubmitError('');
    try {
      await Api.requestLoginLink({ email });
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
      alignItems="center"
      justifyContent="center"
      sx={{ minHeight: '100vh', bgcolor: 'background.default', p: 2 }}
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
              <Typography variant="h6">Sign in</Typography>
              {linkInvalid && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  That sign-in link is invalid or has expired.
                </Alert>
              )}
              {submitError && (
                <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
              )}
              {errors.email && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {errors.email.message}
                </Alert>
              )}
              <form onSubmit={handleSubmit(requestLink)} noValidate>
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
                  <Button
                    variant="contained"
                    type="submit"
                    disabled={isSubmitting}
                    fullWidth
                  >
                    {isSubmitting ? 'Sending…' : 'Email me a sign-in link'}
                  </Button>
                </Stack>
              </form>
              <Link component={RouterLink} to="/register" variant="body2">
                Need an account? Register
              </Link>
              <Divider sx={{ width: '100%' }} />
              <Typography variant="body2" color="text.secondary">
                Or continue with Trakt
              </Typography>
              <Button
                variant="outlined"
                href={traktLoginHref(returnTo)}
                fullWidth
              >
                Sign in with Trakt
              </Button>
            </>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

export default Login;
