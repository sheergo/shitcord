const express = require('express');
const { AccessToken } = require('livekit-server-sdk');

const app = express();
app.use(express.json());

const SHARED_PASSWORD = process.env.LIVEKIT_SHARED_PASSWORD;
const API_KEY = process.env.LIVEKIT_API_KEY;
const API_SECRET = process.env.LIVEKIT_API_SECRET;

// POST /api/join — validate password, issue LiveKit JWT
app.post('/api/join', async (req, res) => {
  const { password, nickname } = req.body;

  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'password is required' });
  }
  if (!nickname || typeof nickname !== 'string' || nickname.trim().length === 0) {
    return res.status(400).json({ error: 'nickname is required' });
  }

  if (password !== SHARED_PASSWORD) {
    return res.status(401).json({ error: 'wrong password' });
  }

  const identity = Buffer.from(nickname.trim()).toString('base64url');

  const at = new AccessToken(API_KEY, API_SECRET, {
    identity,
    ttl: '24h',
  });

  at.addGrant({
    room: 'lobby',
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
  });

  try {
    const token = await at.toJwt();
    res.json({ token });
  } catch (err) {
    console.error('JWT signing failed:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/health — Docker healthcheck
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Export for testing; listen only when run directly
if (require.main === module) {
  const port = parseInt(process.env.PORT, 10) || 3001;
  app.listen(port, () => {
    console.log(`Auth server listening on port ${port}`);
  });
}

module.exports = app;
