import { useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useQuery,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import {
  Typography, Paper, TextField, Stack, Box,
} from '@mui/material';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';
import DialogTabActions from './DialogTabActions';

function Settings({ onClose, embedded }) {
  const messageContext = useContext(MessageContext);
  const api = new Api(messageContext);

  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const leave = onClose ?? (() => navigate('/'));

  const { data, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: async () => api.getSettings(),
    staleTime: Infinity, // do not refresh data
  });

  const { mutate } = useMutation({
    mutationFn: async (newSettings) => {
      const res = await api.saveSettings(newSettings);
      if (res) {
        queryClient.invalidateQueries({ queryKey: ['settings'] });
        leave();
        return true;
      }
      return false;
    },
  });
  const { register, handleSubmit } = useForm();

  if (isLoading) {
    return (<h5>Loading...</h5>);
  }
  const formData = data || {};
  return (
    <Paper
      variant="outlined"
      sx={embedded ? {
        p: 2, boxShadow: 'none',
        display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, boxSizing: 'border-box',
      } : { padding: 4 }}
    >
      <Box
        component="form"
        onSubmit={handleSubmit(mutate)}
        sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      >
        <Box sx={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
          <Stack
              direction="column"
              justifyContent="flex-start"
              alignItems="center"
              spacing={2}
          >
            {!embedded && (
            <Typography variant="h6" sx={{
              color: 'text.paper',
            }}>
              Settings
            </Typography>
            )}
            <TextField {...register('googletv_host')} label="Google TV Host" variant="outlined" sx={{
              color: 'text.paper',
            }} defaultValue={formData.googletv_host} />
            <TextField {...register('googletv_port')} label="Google TV Port" variant="outlined" sx={{
              color: 'text.paper',
            }} defaultValue={formData.googletv_port} />
          </Stack>
        </Box>
        <DialogTabActions
          onClose={leave}
          closeLabel={onClose ? 'Close' : 'Cancel'}
          saveType="submit"
        />
      </Box>
    </Paper>
  );
}
export default Settings;
