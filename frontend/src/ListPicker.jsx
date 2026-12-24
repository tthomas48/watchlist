import { useContext, useEffect, useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import {
  NativeSelect, Box, IconButton, Menu, MenuItem, Dialog, DialogTitle,
  DialogContent, DialogActions, Button, TextField, Typography,
} from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import PublicIcon from '@mui/icons-material/Public';
import CheckIcon from '@mui/icons-material/Check';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';

/**
 * Local list picker (phase 2): lists are rows in the account's own DB.
 * The stored selection (watchlist.trakt_list localStorage key) migrates to
 * the local list row — matched by local id, else the first list. A ⋮ menu
 * manages create / rename / delete (delete is behind a confirm dialog).
 */
function ListPicker({ list, setList }) {
  const messageContext = useContext(MessageContext);
  const queryClient = useQueryClient();
  const api = new Api(messageContext);
  const [menuAnchorEl, setMenuAnchorEl] = useState(null);
  const [dialogMode, setDialogMode] = useState(null); // 'create' | 'rename' | 'delete'
  const [nameValue, setNameValue] = useState('');
  const menuOpen = Boolean(menuAnchorEl);
  const hasList = Boolean(list && list.id != null);

  const query = useQuery({ queryKey: ['lists'], queryFn: async () => api.getLists() });

  // Selection migration / revalidation: runs whenever the lists refetch
  // (so deleting the selected list falls back to another one).
  useEffect(() => {
    const lists = query.data;
    if (!Array.isArray(lists)) {
      return;
    }
    if (hasList && lists.some((l) => l.id === list.id)) {
      return;
    }
    if (lists.length === 0) {
      if (list !== null) {
        setList(null);
      }
      return;
    }
    setList(lists[0]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const name = String(nameValue || '').trim();
      if (!name) {
        throw new Error('Enter a name');
      }
      return api.createList({ name });
    },
  });

  const renameMutation = useMutation({
    mutationFn: async () => {
      const name = String(nameValue || '').trim();
      if (!name) {
        throw new Error('Enter a name');
      }
      return api.updateList(list.id, { name });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => api.deleteList(list.id),
  });

  const shareMutation = useMutation({
    mutationFn: async () => api.updateList(list.id, { shareOnPopfeed: !list?.share_on_popfeed }),
  });

  const closeDialog = () => {
    setDialogMode(null);
    setNameValue('');
  };

  const afterListMutation = (nextList) => {
    queryClient.invalidateQueries({ queryKey: ['lists'] });
    queryClient.invalidateQueries({ queryKey: ['watchlist'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
    if (nextList) {
      setList(nextList);
    }
    closeDialog();
  };

  const submitDialog = () => {
    if (dialogMode === 'create') {
      createMutation.mutate(undefined, {
        onSuccess: (created) => afterListMutation(created),
        onError: (e) => messageContext.sendMessage({
          message: e.message, severity: 'error', open: true,
        }),
      });
    } else if (dialogMode === 'rename') {
      renameMutation.mutate(undefined, {
        onSuccess: (updated) => afterListMutation(updated),
        onError: (e) => messageContext.sendMessage({
          message: e.message, severity: 'error', open: true,
        }),
      });
    } else if (dialogMode === 'delete') {
      deleteMutation.mutate(undefined, {
        onSuccess: () => afterListMutation(null),
        onError: (e) => messageContext.sendMessage({
          message: e.message, severity: 'error', open: true,
        }),
      });
    }
  };

  if (query.isLoading) {
    return (
      <FormControl fullWidth>
          <InputLabel variant="standard" htmlFor="uncontrolled-native">
              List
          </InputLabel>
      </FormControl>
    );
  }

  const dialogPending = createMutation.isPending
    || renameMutation.isPending
    || deleteMutation.isPending;

  const listDialog = (
    <Dialog open={dialogMode != null} onClose={closeDialog} maxWidth="xs" fullWidth>
      {dialogMode === 'create' && (
        <>
          <DialogTitle>New list</DialogTitle>
          <DialogContent>
            <TextField
              autoFocus
              fullWidth
              label="Name"
              value={nameValue}
              onChange={(e) => setNameValue(e.target.value)}
              sx={{ mt: 1 }}
            />
          </DialogContent>
        </>
      )}
      {dialogMode === 'rename' && (
        <>
          <DialogTitle>Rename list</DialogTitle>
          <DialogContent>
            <TextField
              autoFocus
              fullWidth
              label="Name"
              value={nameValue}
              onChange={(e) => setNameValue(e.target.value)}
              sx={{ mt: 1 }}
            />
          </DialogContent>
        </>
      )}
      {dialogMode === 'delete' && (
        <>
          <DialogTitle>Delete list</DialogTitle>
          <DialogContent>
            <Typography>
              Delete
              {' '}
              <strong>{list?.name}</strong>
              ? Its titles, episodes and notifications are removed, and vote
              sessions for the list are cancelled. This cannot be undone.
            </Typography>
          </DialogContent>
        </>
      )}
      <DialogActions>
        <Button onClick={closeDialog}>Cancel</Button>
        <Button
          variant="contained"
          color={dialogMode === 'delete' ? 'error' : 'primary'}
          disabled={dialogPending
            || (dialogMode !== 'delete' && !String(nameValue || '').trim())}
          onClick={submitDialog}
        >
          {dialogMode === 'delete' ? 'Delete' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}>
      <FormControl fullWidth>
        <InputLabel variant="standard" htmlFor="uncontrolled-native">
          List
        </InputLabel>
        <NativeSelect
          value={hasList ? String(list.id) : ''}
          onChange={(e) => setList(query.data.find((l) => String(l.id) === e.target.value) || null)}
        >
          {(query.data || []).map((item) => (
            <option key={item.id} value={String(item.id)}>{item.name}</option>
          ))}
        </NativeSelect>
      </FormControl>
      <IconButton
        aria-label="manage lists"
        aria-haspopup="true"
        onClick={(e) => setMenuAnchorEl(e.currentTarget)}
        size="small"
        sx={{ flexShrink: 0 }}
      >
        <MoreVertIcon />
      </IconButton>
      <Menu
        anchorEl={menuAnchorEl}
        open={menuOpen}
        onClose={() => setMenuAnchorEl(null)}
      >
        <MenuItem
          onClick={() => {
            setMenuAnchorEl(null);
            setNameValue('');
            setDialogMode('create');
          }}
        >
          <PlaylistAddIcon sx={{ mr: 1.5 }} />
          New list…
        </MenuItem>
        <MenuItem
          disabled={!hasList}
          onClick={() => {
            setMenuAnchorEl(null);
            setNameValue(list?.name || '');
            setDialogMode('rename');
          }}
        >
          <EditIcon sx={{ mr: 1.5 }} />
          Rename…
        </MenuItem>
        <MenuItem
          disabled={!hasList}
          onClick={() => {
            setMenuAnchorEl(null);
            setDialogMode('delete');
          }}
        >
          <DeleteIcon sx={{ mr: 1.5 }} />
          Delete…
        </MenuItem>
        <MenuItem
          disabled={!hasList || shareMutation.isPending}
          onClick={() => {
            shareMutation.mutate(undefined, {
              onSuccess: (updated) => {
                setMenuAnchorEl(null);
                afterListMutation(updated);
                messageContext.sendMessage({
                  message: updated?.share_on_popfeed
                    ? 'List marked to share on Popfeed (publishing happens in sync).'
                    : 'List unshared on Popfeed.',
                  severity: 'success',
                  open: true,
                });
              },
              onError: (e) => messageContext.sendMessage({
                message: e.message,
                severity: 'error',
                open: true,
              }),
            });
          }}
        >
          {list?.share_on_popfeed ? <CheckIcon sx={{ mr: 1.5 }} /> : <PublicIcon sx={{ mr: 1.5 }} />}
          {list?.share_on_popfeed ? 'Shared on Popfeed' : 'Share on Popfeed'}
        </MenuItem>
      </Menu>
      {listDialog}
    </Box>
  );
}
export default ListPicker;
