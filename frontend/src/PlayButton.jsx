import { useContext } from 'react';
import Button from '@mui/material/Button';
import PlayArrow from '@mui/icons-material/PlayArrow';
import Api from './service/api';
import { MessageContext } from './context/MessageContext';

function PlayButton({
  player, id, disabled = false,
}) {
  const messageContext = useContext(MessageContext);
  const api = new Api(messageContext);
  const playAction = async () => {
    if (player === 'browser') {
      // Open synchronously to preserve the user-gesture context (avoids popup blockers),
      // then navigate the window once the API returns the target URL.
      const win = window.open('', 'watchlist_view_window');
      try {
        const result = await api.play(player, id);
        if (result?.uri) {
          if (win) {
            win.location = result.uri;
          } else {
            window.open(result.uri, 'watchlist_view_window');
          }
        } else if (win) {
          win.close();
        }
      } catch (e) {
        if (win && !win.closed) win.close();
        throw e;
      }
      return;
    }
    await api.play(player, id);
  };

  return (
    <Button
      onClick={playAction}
      disabled={disabled}
      variant="outlined"
      color="primary"
      startIcon={<PlayArrow />}
      sx={{ flexGrow: 1 }}
    >
      Play
    </Button>
  );
}
export default PlayButton;
