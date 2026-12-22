import { useContext, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useQuery,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, IconButton, List, ListItem, ListItemText, Paper, Stack, TextField,
  Typography,
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';
import DownloadIcon from '@mui/icons-material/Download';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import FingerprintIcon from '@mui/icons-material/Fingerprint';
import LogoutIcon from '@mui/icons-material/Logout';
import { startRegistration } from '@simplewebauthn/browser';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';

/** @param {string} value @returns {string|null} formatted date or null */
function formatTimestamp(value) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

/**
 * Clipboard write with a legacy fallback (document.execCommand) for non-secure
 * contexts where navigator.clipboard is unavailable.
 * @param {string} text
 * @returns {Promise<boolean>} whether the copy succeeded
 */
async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    return true;
  } catch {
    return false;
  }
}

function AccountSettings({ onClose, embedded }) {
  const messageContext = useContext(MessageContext);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const leave = onClose ?? (() => navigate('/'));

  const accountQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: async () => Api.getMe(),
    staleTime: 60 * 1000,
  });
  const tokensQuery = useQuery({
    queryKey: ['api-tokens'],
    queryFn: async () => Api.getTokens(),
  });
  const passkeysQuery = useQuery({
    queryKey: ['passkeys'],
    queryFn: async () => Api.getPasskeys(),
  });
  const atprotoQuery = useQuery({
    queryKey: ['atproto-status'],
    queryFn: async () => Api.getAtprotoStatus(),
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const [labelDialogOpen, setLabelDialogOpen] = useState(false);
  const [createdToken, setCreatedToken] = useState(null);
  const [copyState, setCopyState] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [atprotoPending, setAtprotoPending] = useState(false);

  const emailForm = useForm({ defaultValues: { email: '' } });
  const tokenForm = useForm({ defaultValues: { label: '' } });
  const atprotoForm = useForm({ defaultValues: { handle: '' } });

  const sendMessage = (message, severity) => {
    messageContext.sendMessage({ message, severity, open: true });
  };

  const changeEmail = async ({ email }) => {
    try {
      const res = await Api.changeAccountEmail({ email });
      sendMessage(
        `Verification link sent to ${res?.pendingEmail || email}. Click it to confirm your new email address.`,
        'success',
      );
      emailForm.reset({ email: '' });
    } catch (e) {
      sendMessage(e.message, 'error');
    }
  };

  useEffect(() => {
    const atproto = searchParams.get('atproto');
    if (!atproto) return;
    if (atproto === 'linked') {
      sendMessage('Atmosphere account linked.', 'success');
    } else if (atproto === 'confirm') {
      sendMessage('Atmosphere sign-in authorized. Confirm the link below.', 'info');
    } else if (atproto === 'error') {
      sendMessage('Atmosphere sign-in failed.', 'error');
    }
    queryClient.invalidateQueries({ queryKey: ['atproto-status'] });
    const next = new URLSearchParams(searchParams);
    next.delete('atproto');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, queryClient]);

  const connectAtproto = async ({ handle }) => {
    try {
      setAtprotoPending(true);
      const res = await Api.startAtproto({ handle });
      if (res?.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
        return;
      }
      sendMessage('Could not start Atmosphere sign-in.', 'error');
    } catch (e) {
      sendMessage(e.message, 'error');
    } finally {
      setAtprotoPending(false);
    }
  };

  const confirmAtproto = async () => {};
  const disconnectAtproto = async () => {};

  const createTokenMutation = useMutation({
    mutationFn: async ({ label }) => Api.createToken({ label }),
    onSuccess: (res) => {
      setLabelDialogOpen(false);
      setCopyState(null);
      setCreatedToken(res);
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (e) => {
      setLabelDialogOpen(false);
      sendMessage(e.message, 'error');
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id) => Api.revokeToken(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['api-tokens'] }),
    onError: (e) => sendMessage(e.message, 'error'),
  });

  const revokePasskeyMutation = useMutation({
    mutationFn: async (id) => Api.revokePasskey(id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      queryClient.invalidateQueries({ queryKey: ['auth-me'] });
      if (res?.lastPasskey) {
        sendMessage(
          'That was your last passkey — you\'ll receive login links until you add another.',
          'info',
        );
      }
    },
    onError: (e) => sendMessage(e.message, 'error'),
  });

  const handleRevoke = (token) => {
    if (window.confirm(`Revoke "${token.label}"? Clients using it will immediately stop working.`)) {
      revokeMutation.mutate(token.id);
    }
  };

  const handleRevokePasskey = (passkey) => {
    const count = Array.isArray(passkeysQuery.data) ? passkeysQuery.data.length : 0;
    const note = count <= 1
      ? ' This is your last passkey — you\'ll receive login links until you add another.'
      : '';
    if (window.confirm(`Revoke "${passkey.name}"?${note}`)) {
      revokePasskeyMutation.mutate(passkey.id);
    }
  };

  const handleAddPasskey = async () => {
    setPasskeyPending(true);
    try {
      const options = await Api.passkeyRegisterOptions();
      const credential = await startRegistration({ optionsJSON: options });
      await Api.passkeyRegister({ credential });
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      queryClient.invalidateQueries({ queryKey: ['auth-me'] });
      sendMessage('Passkey added.', 'success');
    } catch (e) {
      const name = e?.name || '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        sendMessage('Passkey registration was cancelled.', 'info');
      } else {
        sendMessage(e.message || 'Could not add passkey', 'error');
      }
    } finally {
      setPasskeyPending(false);
    }
  };

  const handleCopy = async () => {
    const ok = await copyToClipboard(createdToken?.token || '');
    setCopyState(ok ? 'copied' : 'failed');
  };

  const handleSignOut = async () => {
    try {
      await Api.logout();
    } catch {
      // leave regardless: the session may already be gone
    }
    window.location.href = '/login';
  };

  /**
   * Download the account's data export (phase 4): a zip of the tenant DB
   * and this account's images. Fetched as a blob so a 429 (one export
   * per hour) surfaces as a message instead of navigating the tab to a
   * JSON error body.
   */
  const handleExport = async () => {
    let objectUrl = null;
    try {
      setExporting(true);
      const res = await fetch('/api/export');
      if (!res.ok) {
        let message = `Export failed (HTTP ${res.status})`;
        const json = await Api.parseJson(res).catch(() => null);
        if (json?.message) {
          message = json.message;
        }
        sendMessage(message, 'error');
        return;
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const filename = disposition.match(/filename="([^"]+)"/)?.[1] || 'watchlist-export.zip';
      const blob = await res.blob();
      objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (e) {
      sendMessage(e.message, 'error');
    } finally {
      setExporting(false);
      if (objectUrl) {
        // Revoke only after the browser has picked the download up —
        // an immediate revoke can abort it in some browsers.
        setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      }
    }
  };

  const dismissCreatedToken = () => {
    setCreatedToken(null);
    setCopyState(null);
  };

  const account = accountQuery.data;
  const tokens = Array.isArray(tokensQuery.data) ? tokensQuery.data : [];
  const passkeys = Array.isArray(passkeysQuery.data) ? passkeysQuery.data : [];
  const atprotoStatus = atprotoQuery.data || { enabled: false, linked: false, identity: null, pendingClaim: null };

  return (
    <Paper
      variant="outlined"
      sx={embedded ? { p: 2, boxShadow: 'none' } : { padding: 4, m: 2 }}
    >
      <Stack direction="column" spacing={3}>
        {!embedded && (
          <Typography variant="h6">Account</Typography>
        )}
        <Box>
          <Typography variant="subtitle1">Account</Typography>
          {accountQuery.isLoading && (
            <Typography variant="body2" color="text.secondary">Loading…</Typography>
          )}
          {account && (
            <Stack sx={{ mt: 0.5 }}>
              <Typography variant="body2">{account.email}</Typography>
              <Typography variant="body2" color="text.secondary">
                {`Role: ${account.role || 'user'}${account.emailVerified ? '' : ' · email unverified'}`}
              </Typography>
            </Stack>
          )}
          <form onSubmit={emailForm.handleSubmit(changeEmail)} noValidate>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1}
              alignItems={{ xs: 'stretch', sm: 'center' }}
              sx={{ mt: 1.5 }}
            >
              <TextField
                {...emailForm.register('email', {
                  required: 'Email is required',
                  pattern: {
                    value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                    message: 'Enter a valid email address',
                  },
                })}
                label="New email address"
                name="email"
                size="small"
                sx={{ minWidth: { sm: 280 } }}
              />
              <Button
                variant="outlined"
                type="submit"
                disabled={emailForm.formState.isSubmitting}
              >
                {emailForm.formState.isSubmitting ? 'Saving…' : 'Change email'}
              </Button>
            </Stack>
          </form>
        </Box>
        <Divider />
        <Box>
          <Stack
            direction="row"
            justifyContent="space-between"
            alignItems="center"
            spacing={1}
          >
            <Typography variant="subtitle1">Passkeys</Typography>
            <Button
              startIcon={<FingerprintIcon />}
              disabled={passkeyPending}
              onClick={handleAddPasskey}
            >
              {passkeyPending ? 'Waiting…' : 'Add passkey'}
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            Day-to-day web sign-in. Email links stay available as a backup.
          </Typography>
          {passkeysQuery.isLoading && (
            <Typography variant="body2" color="text.secondary">Loading…</Typography>
          )}
          {passkeysQuery.isError && (
            <Alert severity="error">
              {passkeysQuery.error?.message || 'Could not load passkeys'}
            </Alert>
          )}
          {!passkeysQuery.isLoading && !passkeysQuery.isError && passkeys.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              No passkeys yet — add one to skip email links next time.
            </Typography>
          )}
          {passkeys.length > 0 && (
            <List dense disablePadding>
              {passkeys.map((passkey) => (
                <ListItem
                  key={passkey.id}
                  secondaryAction={(
                    <IconButton
                      edge="end"
                      aria-label={`revoke ${passkey.name}`}
                      onClick={() => handleRevokePasskey(passkey)}
                    >
                      <DeleteOutlinedIcon />
                    </IconButton>
                  )}
                >
                  <ListItemText
                    primary={(
                      <Stack direction="row" spacing={1} alignItems="center">
                        <span>{passkey.name}</span>
                        {passkey.backedUp ? (
                          <Chip size="small" label="Synced" variant="outlined" />
                        ) : (
                          <Chip size="small" label="Security key" variant="outlined" />
                        )}
                      </Stack>
                    )}
                    secondary={`Added ${formatTimestamp(passkey.createdAt) || 'unknown'}`
                      + ` · Last used ${passkey.lastUsedAt ? formatTimestamp(passkey.lastUsedAt) : 'never'}`}
                  />
                </ListItem>
              ))}
            </List>
          )}
        </Box>
        <Divider />
        <Box>
          <Typography variant="subtitle1">Atmosphere (Bluesky / Popfeed)</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            Your account signs in with Atmosphere. You can refresh/reconnect your Atmosphere identity here.
          </Typography>
          {atprotoQuery.isLoading && (
            <Typography variant="body2" color="text.secondary">Loading…</Typography>
          )}
          {atprotoQuery.isError && (
            <Alert severity="error" sx={{ mb: 1 }}>
              {atprotoQuery.error?.message || 'Could not load Atmosphere status'}
            </Alert>
          )}
          {!atprotoQuery.isLoading && !atprotoStatus.enabled && (
            <Typography variant="body2" color="text.secondary">
              Atmosphere sign-in is not enabled on this server.
            </Typography>
          )}
          {atprotoStatus.enabled && (
            <Stack spacing={1.5}>
              {atprotoStatus.linked && atprotoStatus.identity && (
                <Alert severity="success">
                  Signed in as <strong>{atprotoStatus.identity.handle || atprotoStatus.identity.did}</strong>
                  {atprotoStatus.identity.handle ? ` (${atprotoStatus.identity.did})` : ''}
                </Alert>
              )}
              {!atprotoStatus.linked && (
                <Alert severity="warning">
                  No Atmosphere identity is linked to this account.
                </Alert>
              )}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'flex-start' }}>
                <TextField
                  {...atprotoForm.register('handle')}
                  label="Atmosphere handle"
                  placeholder="you.bsky.social"
                  size="small"
                  sx={{ minWidth: 260 }}
                />
                <Button
                  variant="outlined"
                  disabled={atprotoPending}
                  onClick={atprotoForm.handleSubmit(connectAtproto)}
                >
                  {atprotoPending ? 'Connecting…' : (atprotoStatus.linked ? 'Reconnect' : 'Connect')}
                </Button>
              </Stack>
            </Stack>
          )}
        </Box>
        <Divider />
        <Box>
          <Typography variant="subtitle1">Data</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            A zip of your watchlist database and images — a drop-in for a
            local install (once per hour).
          </Typography>
          <Button
            variant="outlined"
            startIcon={<DownloadIcon />}
            disabled={exporting}
            onClick={handleExport}
          >
            {exporting ? 'Preparing…' : 'Download my data'}
          </Button>
        </Box>
        <Divider />
        <Box>
          <Stack
            direction="row"
            justifyContent="space-between"
            alignItems="center"
            spacing={1}
          >
            <Typography variant="subtitle1">API tokens</Typography>
            <Button
              startIcon={<VpnKeyIcon />}
              onClick={() => {
                tokenForm.reset({ label: '' });
                setLabelDialogOpen(true);
              }}
            >
              New token
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            Bearer credentials for TV and script clients (sent as
            {' '}
            <code>Authorization: Bearer …</code>
            ).
          </Typography>
          {tokensQuery.isLoading && (
            <Typography variant="body2" color="text.secondary">Loading…</Typography>
          )}
          {tokensQuery.isError && (
            <Alert severity="error">
              {tokensQuery.error?.message || 'Could not load tokens'}
            </Alert>
          )}
          {!tokensQuery.isLoading && !tokensQuery.isError && tokens.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              No API tokens yet.
            </Typography>
          )}
          {tokens.length > 0 && (
            <List dense disablePadding>
              {tokens.map((token) => (
                <ListItem
                  key={token.id}
                  secondaryAction={(
                    <IconButton
                      edge="end"
                      aria-label={`revoke ${token.label}`}
                      onClick={() => handleRevoke(token)}
                    >
                      <DeleteOutlinedIcon />
                    </IconButton>
                  )}
                >
                  <ListItemText
                    primary={token.label}
                    secondary={`Created ${formatTimestamp(token.createdAt) || 'unknown'}`
                      + ` · Last used ${token.last_used_at ? formatTimestamp(token.last_used_at) : 'never'}`}
                  />
                </ListItem>
              ))}
            </List>
          )}
        </Box>
        <Divider />
        <Stack direction="row" spacing={2}>
          <Button
            variant="outlined"
            startIcon={<LogoutIcon />}
            onClick={handleSignOut}
          >
            Sign out
          </Button>
          <Button variant="outlined" onClick={leave}>
            {onClose ? 'Close' : 'Back'}
          </Button>
        </Stack>
      </Stack>

      <Dialog
        open={labelDialogOpen}
        onClose={() => setLabelDialogOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>New API token</DialogTitle>
        <DialogContent>
          <TextField
            {...tokenForm.register('label')}
            label="Label"
            name="label"
            variant="outlined"
            autoFocus
            fullWidth
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setLabelDialogOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={tokenForm.handleSubmit(
              ({ label }) => createTokenMutation.mutate({ label: label?.trim() }),
            )}
            disabled={createTokenMutation.isPending}
          >
            {createTokenMutation.isPending ? 'Creating…' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(createdToken)}
        onClose={dismissCreatedToken}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Token created</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mb: 2 }}>
            Copy this token now — it will not be shown again.
          </Alert>
          <TextField
            value={createdToken?.token || ''}
            slotProps={{ input: { readOnly: true } }}
            variant="outlined"
            fullWidth
            onFocus={(e) => e.target.select()}
          />
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 2 }}>
            <Button
              variant="outlined"
              startIcon={<ContentCopyIcon />}
              onClick={handleCopy}
            >
              Copy
            </Button>
            {copyState === 'copied' && (
              <Typography variant="body2" color="secondary.main">Copied!</Typography>
            )}
            {copyState === 'failed' && (
              <Typography variant="body2" color="error">
                Copy failed — select the text and copy manually.
              </Typography>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={dismissCreatedToken}>Done</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}

export default AccountSettings;
