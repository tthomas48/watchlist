import { useContext, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useQuery,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, IconButton, List, ListItem, ListItemText, Paper, Stack, TextField,
  Typography,
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';
import DownloadIcon from '@mui/icons-material/Download';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import LogoutIcon from '@mui/icons-material/Logout';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';
import DialogTabActions from './DialogTabActions';

/** @param {string} value @returns {string|null} formatted date or null */
function formatTimestamp(value) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through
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
  const [searchParams, setSearchParams] = useSearchParams();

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
  const atprotoQuery = useQuery({
    queryKey: ['atproto-status'],
    queryFn: async () => Api.getAtprotoStatus(),
  });

  const [labelDialogOpen, setLabelDialogOpen] = useState(false);
  const [createdToken, setCreatedToken] = useState(null);
  const [copyState, setCopyState] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [atprotoPending, setAtprotoPending] = useState(false);

  const tokenForm = useForm({ defaultValues: { label: '' } });
  const atprotoForm = useForm({ defaultValues: { handle: '' } });

  const sendMessage = (message, severity) => {
    messageContext.sendMessage({ message, severity, open: true });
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

  const handleRevoke = async (token) => {
    try {
      await Api.revokeToken(token.id);
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    } catch (e) {
      sendMessage(e.message, 'error');
    }
  };

  const handleSignOut = async () => {
    try {
      await Api.logout();
    } catch (e) {
      sendMessage(e.message, 'error');
      return;
    }
    navigate('/login', { replace: true });
  };

  const handleExport = async () => {
    let objectUrl;
    try {
      setExporting(true);
      const res = await fetch('/api/export', { credentials: 'include' });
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
        setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      }
    }
  };

  const account = accountQuery.data;
  const tokens = Array.isArray(tokensQuery.data) ? tokensQuery.data : [];
  const atprotoStatus = atprotoQuery.data || { enabled: false, linked: false, identity: null };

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
              {account.email && <Typography variant="body2">{account.email}</Typography>}
              {account.display_name && <Typography variant="body2">{account.display_name}</Typography>}
              <Typography variant="body2" color="text.secondary">
                {`Role: ${account.role || 'user'}`}
              </Typography>
            </Stack>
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
            A zip of your watchlist database and images.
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
            Bearer credentials for TV and script clients.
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
        <DialogTabActions
          onClose={leave}
          closeLabel={onClose ? 'Close' : 'Back'}
          saveDisabled
          extraActions={(
            <Button
              variant="outlined"
              color="inherit"
              startIcon={<LogoutIcon />}
              onClick={handleSignOut}
            >
              Sign out
            </Button>
          )}
        />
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
            autoFocus
            fullWidth
            label="Label"
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setLabelDialogOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={tokenForm.handleSubmit((values) => createTokenMutation.mutate(values))}
            disabled={createTokenMutation.isPending}
          >
            {createTokenMutation.isPending ? 'Creating…' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={!!createdToken}
        onClose={() => setCreatedToken(null)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Token created</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Copy this token now. It will not be shown again.
          </Typography>
          <TextField
            fullWidth
            value={createdToken?.token || ''}
            slotProps={{ input: { readOnly: true } }}
          />
          {copyState && <Alert severity="success" sx={{ mt: 1 }}>{copyState}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button
            startIcon={<ContentCopyIcon />}
            onClick={async () => {
              const ok = await copyToClipboard(createdToken?.token || '');
              setCopyState(ok ? 'Copied' : 'Copy failed');
            }}
          >
            Copy
          </Button>
          <Button variant="contained" onClick={() => setCreatedToken(null)}>Done</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
export default AccountSettings;
