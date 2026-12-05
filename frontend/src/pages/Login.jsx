import { useState } from 'react';
import {
  Link as RouterLink, Navigate, useNavigate, useSearchParams,
} from 'react-router-dom';
import {
  Alert, Button, Divider, Link, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { startAuthentication } from '@simplewebauthn/browser';
import Api from '../service/api';

function Login() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const linkInvalid = searchParams.get('link') === 'invalid';
  const returnTo = searchParams.get('returnTo') || undefined;

  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });

  const [sentTo, setSentTo] = useState(null);
  const [submitError, setSubmitError] = useState('');
  const [resendPending, setResendPending] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);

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

  const afterLogin = () => {
    const dest = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')
      ? returnTo
      : '/';
    navigate(dest, { replace: true });
  };

  const signInWithPasskey = async () => {
    setSubmitError('');
    setPasskeyPending(true);
    try {
      const options = await Api.passkeyLoginOptions();
      const credential = await startAuthentication({ optionsJSON: options });
      await Api.passkeyLogin({ credential });
      afterLogin();
    } catch (e) {
      // NotAllowedError / AbortError: user cancelled or no passkey for this site.
      const name = e?.name || '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setSubmitError('No passkey available for this site, or the prompt was cancelled. Use an email link instead.');
      } else {
        setSubmitError(e.message || 'Passkey sign-in failed');
      }
    } finally {
      setPasskeyPending(false);
    }
  };

  const requestLink = async ({ email }) => {
    setSubmitError('');
    try {
      await Api.requestLoginLink({ email, returnTo });
      setSentTo(email);
    } catch (e) {
      setSubmitError(e.message);
    }
  };

  const resendLink = async () => {
    setSubmitError('');
    setResendPending(true);
    try {
      await Api.requestLoginLink({ email: sentTo, returnTo });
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
      minHeight: '100vh', 
      bgcolor: 'background.default', 
      p: 2 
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
              <Typography variant="h6">Sign in</Typography>
              {linkInvalid && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  That sign-in link is invalid or has expired.
                </Alert>
              )}
              {submitError && (
                <Alert severity="error" sx={{ width: '100%' }}>{submitError}</Alert>
              )}
              <Button
                variant="contained"
                fullWidth
                disabled={passkeyPending}
                onClick={signInWithPasskey}
              >
                {passkeyPending ? 'Waiting for passkey…' : 'Sign in with a passkey'}
              </Button>
              <Divider sx={{ width: '100%' }}>or</Divider>
              {errors.email && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {errors.email.message}
                </Alert>
              )}
              <form onSubmit={handleSubmit(requestLink)} noValidate style={{ width: '100%' }}>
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
                    variant="outlined"
                    type="submit"
                    disabled={isSubmitting}
                    fullWidth
                  >
                    {isSubmitting ? 'Sending…' : 'Email me a sign-in link'}
                  </Button>
                </Stack>
              </form>
              <Link
                component={RouterLink}
                to={returnTo ? `/register?returnTo=${encodeURIComponent(returnTo)}` : '/register'}
                variant="body2"
              >
                Need an account? Register
              </Link>
            </>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

export default Login;
