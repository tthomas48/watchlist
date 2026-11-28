import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSwipeable } from 'react-swipeable';
import {
  Box, Button, Container, Typography, Stack, TextField, Card,
  CardMedia, CardContent, LinearProgress,
} from '@mui/material';
import ThumbDownIcon from '@mui/icons-material/ThumbDown';
import ThumbUpIcon from '@mui/icons-material/ThumbUp';
import {
  castVote,
  fetchVoteSession,
  joinVoteSession,
  loadParticipant,
  loadVoterDisplayName,
  saveParticipant,
  saveVoterDisplayName,
  startVoteSession,
  clearParticipant,
} from './service/voteApi';

const EMPTY_PARTICIPANT = { participantId: null, participantToken: null };

function VoteMobile() {
  const { code } = useParams();
  const [displayName, setDisplayName] = useState(() => loadVoterDisplayName());
  const [participant, setParticipant] = useState(() => loadParticipant(code));
  const [joinError, setJoinError] = useState(null);
  const [startError, setStartError] = useState(null);
  const [voteError, setVoteError] = useState(null);
  const [round1VotedFor, setRound1VotedFor] = useState(null);
  const [round2Picked, setRound2Picked] = useState(false);
  const { participantId, participantToken } = participant;

  const sessionQuery = useQuery({
    queryKey: ['vote-session-mobile', code, participantId],
    queryFn: () => fetchVoteSession(code),
    enabled: Boolean(participantId),
    // 5s cadence (phase 4): matches the open vote routes' per-IP read
    // budget with headroom for votes and poster fetches.
    refetchInterval: 5000,
  });

  const joinMutation = useMutation({
    mutationFn: () => joinVoteSession(code, displayName),
  });

  const startMutation = useMutation({
    mutationFn: () => startVoteSession(code, participantId, participantToken),
  });

  const voteMutation = useMutation({
    mutationFn: (payload) => castVote(code, { participantId, participantToken, ...payload }),
  });

  const session = sessionQuery.data;

  /**
   * A rejected participant secret (stale sessionStorage across a server
   * restart or code change) sends the user back to the join form —
   * joining re-mints both values.
   */
  const resetIfParticipantError = (e) => {
    if (String(e?.message || '').toLowerCase().includes('participant')) {
      clearParticipant(code);
      setParticipant(EMPTY_PARTICIPANT);
      return true;
    }
    return false;
  };

  const handleJoin = () => {
    joinMutation.mutate(undefined, {
      onSuccess: (data) => {
        saveVoterDisplayName(displayName);
        saveParticipant(code, data.participantId, data.participantToken);
        setParticipant({
          participantId: data.participantId,
          participantToken: data.participantToken,
        });
        setJoinError(null);
      },
      onError: (e) => setJoinError(e.message),
    });
  };

  useEffect(() => {
    setRound1VotedFor(null);
    setVoteError(null);
  }, [session?.currentCandidate?.id]);

  useEffect(() => {
    if (session?.phase === 'round2') {
      setRound2Picked(false);
    }
  }, [session?.phase]);

  const voting = voteMutation.isPending;

  const submitVote = (payload) => {
    voteMutation.mutate(payload, {
      onSuccess: (_data, variables) => {
        setVoteError(null);
        if (variables.vote === 'pick') {
          setRound2Picked(true);
        } else if (variables.watchableId != null) {
          setRound1VotedFor(variables.watchableId);
        }
        sessionQuery.refetch();
      },
      onError: (e) => {
        // A rejected participant secret (stale sessionStorage) falls back
        // to the join form; everything else (rate limits, finished
        // session) is surfaced instead of silently dropping the vote.
        if (!resetIfParticipantError(e)) {
          setVoteError(e.message);
        }
      },
    });
  };

  const submitSwipe = (vote) => {
    if (!session?.currentCandidate || voting) {
      return;
    }
    submitVote({ vote, watchableId: session.currentCandidate.id });
  };

  const swipeHandlers = useSwipeable({
    onSwipedLeft: () => submitSwipe('reject'),
    onSwipedRight: () => submitSwipe('want'),
    preventScrollOnSwipe: true,
    trackMouse: true,
  });

  if (!participantId) {
    return (
      <Container maxWidth="sm" sx={{ py: 4 }}>
        <Typography variant="h5" gutterBottom>Join voting session</Typography>
        <Stack spacing={2}>
          <TextField
            label="Your name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            fullWidth
          />
          {joinError && <Typography color="error">{joinError}</Typography>}
          <Button
            variant="contained"
            disabled={!displayName.trim() || joinMutation.isPending}
            onClick={handleJoin}
          >
            Join
          </Button>
        </Stack>
      </Container>
    );
  }

  if (sessionQuery.isLoading) {
    return <Container sx={{ py: 4 }}><Typography>Loading…</Typography></Container>;
  }

  if (!session) {
    return <Container sx={{ py: 4 }}><Typography color="error">Session not found</Typography></Container>;
  }

  if (session.status === 'lobby') {
    return (
      <Container maxWidth="sm" sx={{ py: 4, textAlign: 'center' }}>
        <Typography variant="h6" gutterBottom>Waiting for everyone to join</Typography>
        <Typography color="text.secondary" gutterBottom>
          Players joined: {session.participants.length}
        </Typography>
        {session.participants.length > 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {session.participants.map((p) => p.displayName).join(', ')}
          </Typography>
        )}
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          You joined as {displayName || 'player'}
        </Typography>
        {startError && <Typography color="error" sx={{ mb: 2 }}>{startError}</Typography>}
        <Button
          variant="contained"
          size="large"
          disabled={session.participants.length < 1 || startMutation.isPending}
          onClick={() => {
            startMutation.mutate(undefined, {
              onSuccess: () => {
                setStartError(null);
                sessionQuery.refetch();
              },
              onError: (e) => {
                if (!resetIfParticipantError(e)) {
                  setStartError(e.message);
                }
              },
            });
          }}
        >
          Start voting
        </Button>
      </Container>
    );
  }

  if (session.status === 'active' && session.phase === 'round1' && session.currentCandidate) {
    const alreadyVoted = round1VotedFor === session.currentCandidate.id;
    const c = session.currentCandidate;
    return (
      <Container maxWidth="sm" sx={{ py: 2 }} {...swipeHandlers}>
        <Typography variant="h6" align="center" gutterBottom>
          Swipe left = skip · right = want
        </Typography>
        <Card sx={{ touchAction: 'none' }}>
          <CardMedia component="img" height="320" image={c.imageUrl} alt={c.title} />
          <CardContent>
            <Typography variant="h6">{c.title}</Typography>
            {c.overview && (
              <Typography variant="body2" color="text.secondary">{c.overview}</Typography>
            )}
          </CardContent>
        </Card>
        {!alreadyVoted ? (
          <Stack direction="row" spacing={2} justifyContent="center" sx={{ mt: 2 }}>
            <Button
              variant="outlined"
              color="error"
              startIcon={<ThumbDownIcon />}
              disabled={voting}
              onClick={() => submitSwipe('reject')}
            >
              Skip
            </Button>
            <Button
              variant="contained"
              color="success"
              startIcon={<ThumbUpIcon />}
              disabled={voting}
              onClick={() => submitSwipe('want')}
            >
              Want
            </Button>
          </Stack>
        ) : (
          <Typography align="center" sx={{ mt: 2 }}>Vote submitted — waiting for others…</Typography>
        )}
        {voteError && (
          <Typography color="error" align="center" sx={{ mt: 1 }}>{voteError}</Typography>
        )}
      </Container>
    );
  }

  if (session.status === 'final' && session.phase === 'round2') {
    const myPickSubmitted = round2Picked;
    return (
      <Container maxWidth="sm" sx={{ py: 2 }}>
        <Typography variant="h6" align="center" gutterBottom>Pick your favorite</Typography>
        <Stack spacing={2}>
          {session.finalists.map((f) => (
            <Card key={f.id}>
              <Stack direction="row" spacing={2} alignItems="center">
                <CardMedia
                  component="img"
                  sx={{ width: 100, height: 140, objectFit: 'cover' }}
                  image={f.imageUrl}
                  alt={f.title}
                />
                <CardContent sx={{ flex: 1 }}>
                  <Typography variant="subtitle1">{f.title}</Typography>
                  <Button
                    variant="contained"
                    disabled={voting || myPickSubmitted}
                    onClick={() => submitVote({ vote: 'pick', watchableId: f.id })}
                    sx={{ mt: 1 }}
                  >
                    Vote
                  </Button>
                </CardContent>
              </Stack>
            </Card>
          ))}
        </Stack>
        {myPickSubmitted && (
          <Typography align="center" sx={{ mt: 2 }}>Waiting for final results…</Typography>
        )}
        {voteError && (
          <Typography color="error" align="center" sx={{ mt: 2 }}>{voteError}</Typography>
        )}
      </Container>
    );
  }

  if (session.status === 'complete' && session.winner) {
    return (
      <Container sx={{ py: 4, textAlign: 'center' }}>
        <Typography variant="h5" gutterBottom>Winner</Typography>
        <Typography variant="h6">{session.winner.title}</Typography>
      </Container>
    );
  }

  return (
    <Container sx={{ py: 4, textAlign: 'center' }}>
      <Typography>Waiting…</Typography>
      <LinearProgress sx={{ mt: 2 }} />
    </Container>
  );
}

export default VoteMobile;
