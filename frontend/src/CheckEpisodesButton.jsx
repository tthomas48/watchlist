import { useContext } from 'react';
import Button from '@mui/material/Button';
import NotificationImportantIcon from '@mui/icons-material/NotificationImportant';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';

/**
 * Explicit, on-demand "new episodes" check for the selected list (phase 2:
 * replaces the old 24h background refresh with a manual action; phase 3's
 * scheduled sweep script makes it automatic again).
 */
function CheckEpisodesButton({ list }) {
  const messageContext = useContext(MessageContext);
  const queryClient = useQueryClient();
  const api = new Api(messageContext);

  const { mutate, isPending } = useMutation({
    mutationFn: async () => api.checkListEpisodes(list.id),
  });

  const checkEpisodes = () => {
    mutate(undefined, {
      onSuccess: (result) => {
        const checked = result?.checked ?? 0;
        const newNotifications = result?.newNotifications ?? 0;
        messageContext.sendMessage({
          message: newNotifications > 0
            ? `Checked ${checked} show${checked === 1 ? '' : 's'} — ${newNotifications} new notification${newNotifications === 1 ? '' : 's'}`
            : `Checked ${checked} show${checked === 1 ? '' : 's'} — no new episodes`,
          severity: newNotifications > 0 ? 'success' : 'info',
          open: true,
        });
        queryClient.invalidateQueries({ queryKey: ['watchlist'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
      },
    });
  };

  return (
    <Button
      aria-label="check for new episodes"
      color="secondary"
      onClick={checkEpisodes}
      startIcon={<NotificationImportantIcon />}
      disabled={isPending || !list || list.id == null}
    >
      Check for new episodes
    </Button>
  );
}
export default CheckEpisodesButton;
