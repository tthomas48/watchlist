import { useState, useContext, useRef } from 'react';
import {
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import {
  Alert,
  Box,
  CardActionArea,
  CardHeader,
  Card,
  CardActions,
  IconButton,
  Menu,
  MenuItem,
  Button,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import MenuIcon from '@mui/icons-material/Menu';
import LiveTv from '@mui/icons-material/LiveTv';
import OndemandVideo from '@mui/icons-material/OndemandVideo';
import CommentIcon from '@mui/icons-material/Comment';
import AddCommentIcon from '@mui/icons-material/AddComment';
import Edit from '@mui/icons-material/Edit';
import PlayButton from './PlayButton';
import TrailerButton from './TrailerButton';
import ViewOnTraktButton from './ViewOnTraktButton';
import HideButton from './HideButton';
import CommentButton from './CommentButton';
import ForRentTicketIcon from './ForRentTicketIcon';
import { MessageContext } from './context/MessageContext';
import Api from './service/api';
import { useWatchableDetail } from './WatchableDetailDialog';
import { useWatchableEdit } from './WatchableEditDialog';
import PersonAvatar from './PersonAvatar';

const overlayAlertSx = {
  '& .MuiAlert-root': {
    borderRadius: 0,
    py: 0,
    alignItems: 'center',
  },
  '& .MuiAlert-message': { py: 0.5, width: '100%' },
  '& .MuiAlert-icon': { py: 0, mr: 0.5, alignSelf: 'center' },
};

function WatchlistItem({
  item,
  player,
  saveWatchable,
  notifications,
  list,
}) {
  const messageContext = useContext(MessageContext);
  const [closedNotification, setClosedNotification] = useState(false);
  const queryClient = useQueryClient();
  const api = new Api(messageContext);
  const { openDetail } = useWatchableDetail();
  const { openEdit } = useWatchableEdit();
  const [anchorEl, setAnchorEl] = useState(null);
  const open = Boolean(anchorEl);
  const trailerTriggerRef = useRef(null);
  const commentTriggerRef = useRef(null);

  let notification = null;
  if (notifications) {
    for (let i = 0; i < notifications.length; i += 1) {
      if (notifications[i].watchable_id === item.id) {
        notification = notifications[i];
        break;
      }
    }
  }

  const { mutate: dismissNotification } = useMutation({
    mutationFn: async (n) => {
      setClosedNotification(true);
      await api.deleteNotification(list, n.id);
      return true;
    },
  });

  const handleDismissNotification = (n) => {
    dismissNotification(n, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['notifications', list] });
      },
    });
  };

  const handleClick = (event) => {
    setAnchorEl(event.currentTarget);
  };
  const handleClose = () => {
    setAnchorEl(null);
  };
  const detailAction = () => openDetail(item, player);

  const showInfoNotification = notification != null && !closedNotification;

  var sidebarStyle = {
    writingMode: 'vertical-rl',
    transform: 'rotate(180deg)',
    flex: '0 0 auto',
    padding: '0 0 0 0',
    margin: '0 0 0 0',
    alignItems: 'center',
    justifyContent: 'center',
    width: '2.5em',
    display: 'flex',
    fontSize: '1.25em',
  };
  var sidebar = '';
  if (!item.web_url) {
    sidebar = (<Alert
      sx={sidebarStyle}
      severity="warning">No url has been specified.</Alert>);
  } else if (showInfoNotification) {
    sidebar = (<Box sx={sidebarStyle}>
      {notification.message} on {item.streaming_service_id}
    </Box>);
  } else {
    sidebar = (<Box sx={sidebarStyle}>
      {item.streaming_service_id}
    </Box>
    );
  }



  return (
    <Card
      key={item.title}
      sx={(theme) => ({
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        cornerShape: 'squircle',
        borderRadius: 5,
        border: `1px solid ${alpha(theme.palette.primary.main, 0.15)}`,
        boxShadow: '0 8px 24px hsla(0, 0%, 0%, 0.45)',
        backgroundImage: `linear-gradient(180deg, ${alpha(theme.palette.primary.main, 0.06)} 0%, transparent 48px)`,
        transition: 'box-shadow 0.25s ease, transform 0.25s ease',
        '&:hover': {
          boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
          transform: 'translateY(-2px)',
        },
        '&:hover .watchlist-poster-img': {
          transform: 'scale(1.02)',
        },
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
          '& .watchlist-poster-img': { transition: 'none' },
          '&:hover': {
            transform: 'none',
          },
          '&:hover .watchlist-poster-img': {
            transform: 'none',
          },
        },
      })}
    >
      <Box>
          <CardActionArea
            onClick={detailAction}
            sx={{
              flex: 1,
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'stretch',
              minHeight: 0,
            }}
          >

        {sidebar}

        <Box
          sx={{
            position: 'relative',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            maxWidth: 'calc(100% - 2.5em)',
          }}
        >
            <CardHeader
              title={item.title}
              slotProps={{
                title: {
                  noWrap: true,
                  sx: {
                    color: 'primary.main',
                    fontSize: '1rem',
                    fontWeight: 600,
                  },
                },
              }}
              sx={{
                overflow: 'hidden',
                flexShrink: 0,
                '& .MuiCardHeader-content': { overflow: 'hidden' },
              }}
            />
            <Box
              sx={{
                position: 'relative',
                width: '100%',
                aspectRatio: '2 / 3',
                flexShrink: 0,
              }}
            >
              <Box
                sx={{
                  position: 'absolute',
                  inset: 0,
                  bgcolor: '#000',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                }}
              >
                <Box
                  className="watchlist-poster-img"
                  component="img"
                  src={`/api/img/${item.id}`}
                  alt={item.title}
                  sx={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    objectPosition: 'center',
                    display: 'block',
                    transition: 'transform 0.25s ease',
                  }}
                />
              </Box>

              {getRecommenders(item)}


              {!item.web_url
                && item.streaming
                && item.streaming.checkedAt
                && !item.streaming.stale
                && Array.isArray(item.streaming.subscription)
                && item.streaming.subscription.length === 0 && (
                  <Box
                    sx={{
                      position: 'absolute',
                      top: 4,
                      right: 4,
                      zIndex: 1,
                      pointerEvents: 'none',
                      width: 52,
                      height: 52,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      filter: 'drop-shadow(0 2px 6px rgba(0,0,0,0.55))',
                    }}
                    aria-label="No subscription match; rent options may be available"
                    title="For rent — rent / buy options may be available"
                  >
                    <ForRentTicketIcon sx={{ width: 48, height: 48, color: 'primary.main' }} />
                  </Box>
                )}
            </Box>
        </Box>
                  </CardActionArea>

      </Box>
      <CardActions disableSpacing sx={{ color: 'primary.main', flexShrink: 0, mt: 'auto' }}>
        <PlayButton player={player} id={item.id} disabled={!item.web_url} />
        {/* Keep triggers mounted (hidden) so Trailer/Comment dialogs survive menu close */}
        <Box sx={{ display: 'none' }} aria-hidden>
          <TrailerButton
            id={item.id}
            trailerUrl={item.trailer_url}
            title={item.title}
            buttonRef={trailerTriggerRef}
          />
          <CommentButton
            item={item}
            saveWatchable={saveWatchable}
            buttonRef={commentTriggerRef}
          />
        </Box>
        <IconButton
          id={`watchlist-item-menu-${item.id}`}
          color="primary"
          aria-controls={open ? `watchlist-item-menu-list-${item.id}` : undefined}
          aria-haspopup="true"
          aria-expanded={open ? 'true' : undefined}
          aria-label="more actions"
          onClick={handleClick}
        >
          <MenuIcon />
        </IconButton>
        <Menu
          id={`watchlist-item-menu-list-${item.id}`}
          anchorEl={anchorEl}
          open={open}
          onClose={handleClose}
          slotProps={{
            list: {
              'aria-labelledby': `watchlist-item-menu-${item.id}`,
            },
          }}
        >
          <MenuItem
            onClick={() => {
              handleClose();
              // Defer so triggers stay mounted after menu unmount cycle
              window.setTimeout(() => trailerTriggerRef.current?.click(), 0);
            }}
          >
            <Button startIcon={<OndemandVideo />} tabIndex={-1}>
              Trailer
            </Button>
          </MenuItem>
          <MenuItem
            onClick={() => {
              handleClose();
              window.setTimeout(() => commentTriggerRef.current?.click(), 0);
            }}
          >
            <Button
              startIcon={item.comment ? <CommentIcon /> : <AddCommentIcon />}
              tabIndex={-1}
            >
              {item.comment ? 'Comment' : 'Add comment'}
            </Button>
          </MenuItem>
          <MenuItem
            onClick={() => {
              handleClose();
              window.setTimeout(() => openEdit(item.id), 0);
            }}
          >
            <Button startIcon={<Edit />} tabIndex={-1}>
              Edit
            </Button>
          </MenuItem>
          <MenuItem onClick={handleClose}>
            <ViewOnTraktButton disabled={!item.trakt_id} traktId={item.trakt_id}
              mediaType={item.media_type} />
          </MenuItem>
          <MenuItem onClick={handleClose}>
            <HideButton item={item} saveWatchable={saveWatchable} />
          </MenuItem>
        </Menu>
      </CardActions>
    </Card>
  );
}

function getRecommenders(item) {
  return Array.isArray(item.recommenders) && item.recommenders.length > 0 && (
    <Box
      sx={{
        position: 'absolute',
        top: 8,
        left: 8,
        zIndex: 1,
        pointerEvents: 'none',
        display: 'flex',
        alignItems: 'center',
      }}
      title={item.recommenders.map((p) => p.name).join(', ')}
      aria-label={`Recommended by ${item.recommenders.map((p) => p.name).join(', ')}`}
    >
      {item.recommenders.slice(0, 2).map((person, index) => (
        <PersonAvatar
          key={person.id}
          person={person}
          size={48}
          className="sticker"
          sx={{
            ml: index === 0 ? 0 : -1.5,
            transform: 'rotate(random(-45deg, 45deg))',
            zIndex: 2 - index,
          }}
        />
      ))}
      {item.recommenders.length > 2 && (
        <Box
          sx={{
            ml: -1.5,
            zIndex: 0,
            width: 48,
            height: 48,
            borderRadius: '50%',
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 2px 8px rgba(0,0,0,0.28)',
            border: '2px solid rgba(255,255,255,0.35)',
            fontWeight: 700,
            fontSize: 14,
          }}
        >
          {`+${item.recommenders.length - 2}`}
        </Box>
      )}
    </Box>
  );
}
export default WatchlistItem;
