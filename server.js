import express from 'express';
import helmet from 'helmet';
import http from 'node:http';
import { Server } from 'socket.io';
import {
  initStore,
  getUserById,
  getUserByUsername,
  createUser,
  createSession,
  getSession,
  deleteSession,
  createFriendRequest,
  getPendingRequestsForUser,
  acceptFriendRequest,
  getFriends,
  searchUsers,
  areFriends,
  saveMessage,
  getConversation
} from './store.js';
import { hashPassword, verifyPassword } from './auth.js';

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(
  helmet({
    contentSecurityPolicy: false
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(express.static('public'));

const socketsByUser = new Map();

function addSocket(userId, socketId) {
  const current = socketsByUser.get(userId) || new Set();
  current.add(socketId);
  socketsByUser.set(userId, current);
}

function removeSocket(userId, socketId) {
  const current = socketsByUser.get(userId);
  if (!current) {
    return;
  }
  current.delete(socketId);
  if (current.size === 0) {
    socketsByUser.delete(userId);
  }
}

function isOnline(userId) {
  return (socketsByUser.get(userId)?.size || 0) > 0;
}

function authTokenFromReq(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return null;
  }
  return header.slice('Bearer '.length).trim();
}

async function authMiddleware(req, res, next) {
  const token = authTokenFromReq(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const session = getSession(token);
  if (!session) {
    return res.status(401).json({ error: 'Invalid session' });
  }

  const user = getUserById(session.userId);
  if (!user) {
    return res.status(401).json({ error: 'Invalid session user' });
  }

  req.auth = { token, user };
  next();
}

function sanitizeUser(user) {
  return {
    id: user.id,
    username: user.username
  };
}

function emitPresenceToFriends(userId, online) {
  const friends = getFriends(userId);
  for (const friend of friends) {
    const socketIds = socketsByUser.get(friend.id);
    if (!socketIds) {
      continue;
    }

    for (const socketId of socketIds) {
      io.to(socketId).emit('presence:update', { userId, online });
    }
  }
}

app.post('/api/register', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-20 chars: letters, numbers, underscore' });
    }
    if (password.length < 8 || password.length > 100) {
      return res.status(400).json({ error: 'Password must be 8-100 characters' });
    }

    const { passwordHash, passwordSalt } = await hashPassword(password);
    const user = await createUser({ username, passwordHash, passwordSalt });
    const token = await createSession(user.id);

    res.status(201).json({ token, user: sanitizeUser(user) });
  } catch (error) {
    if (error.message === 'USERNAME_TAKEN') {
      return res.status(409).json({ error: 'Username already taken' });
    }

    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');

    const user = getUserByUsername(username);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const ok = await verifyPassword(password, user.passwordSalt, user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = await createSession(user.id);
    res.json({ token, user: sanitizeUser(user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/logout', authMiddleware, async (req, res) => {
  await deleteSession(req.auth.token);
  res.json({ ok: true });
});

app.get('/api/me', authMiddleware, (req, res) => {
  res.json({ user: sanitizeUser(req.auth.user) });
});

app.get('/api/users/search', authMiddleware, (req, res) => {
  const q = String(req.query.q || '');
  const users = searchUsers(q, req.auth.user.id);
  res.json({ users });
});

app.get('/api/friends', authMiddleware, (req, res) => {
  const friends = getFriends(req.auth.user.id).map((friend) => ({
    ...sanitizeUser(friend),
    online: isOnline(friend.id)
  }));
  res.json({ friends });
});

app.get('/api/friends/requests', authMiddleware, (req, res) => {
  const requests = getPendingRequestsForUser(req.auth.user.id).map((r) => {
    const fromUser = getUserById(r.fromUserId);
    return {
      id: r.id,
      from: fromUser ? sanitizeUser(fromUser) : null,
      createdAt: r.createdAt
    };
  });

  res.json({ requests: requests.filter((r) => r.from) });
});

app.post('/api/friends/request', authMiddleware, async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    if (!username) {
      return res.status(400).json({ error: 'username is required' });
    }

    const toUser = getUserByUsername(username);
    if (!toUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    const request = await createFriendRequest(req.auth.user.id, toUser.id);
    const socketIds = socketsByUser.get(toUser.id) || [];
    for (const socketId of socketIds) {
      io.to(socketId).emit('friend:request:new', {
        id: request.id,
        from: sanitizeUser(req.auth.user),
        createdAt: request.createdAt
      });
    }

    res.status(201).json({ ok: true });
  } catch (error) {
    if (['SELF_FRIEND', 'ALREADY_FRIENDS', 'REQUEST_EXISTS'].includes(error.message)) {
      return res.status(409).json({ error: error.message.toLowerCase().replaceAll('_', ' ') });
    }

    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/friends/requests/:id/accept', authMiddleware, async (req, res) => {
  try {
    const requestId = Number(req.params.id);
    if (!requestId) {
      return res.status(400).json({ error: 'Invalid request id' });
    }

    const accepted = await acceptFriendRequest(requestId, req.auth.user.id);
    const fromUser = getUserById(accepted.fromUserId);

    const recipientSocketIds = socketsByUser.get(accepted.fromUserId) || [];
    for (const socketId of recipientSocketIds) {
      io.to(socketId).emit('friend:accepted', {
        by: sanitizeUser(req.auth.user)
      });
    }

    emitPresenceToFriends(req.auth.user.id, true);
    if (fromUser && isOnline(fromUser.id)) {
      emitPresenceToFriends(fromUser.id, true);
    }

    res.json({ ok: true });
  } catch (error) {
    if (['REQUEST_NOT_FOUND', 'FORBIDDEN', 'NOT_PENDING'].includes(error.message)) {
      return res.status(400).json({ error: error.message.toLowerCase().replaceAll('_', ' ') });
    }

    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/messages/:friendId', authMiddleware, (req, res) => {
  const friendId = Number(req.params.friendId);
  if (!friendId) {
    return res.status(400).json({ error: 'Invalid friend id' });
  }

  if (!areFriends(req.auth.user.id, friendId)) {
    return res.status(403).json({ error: 'You are not friends with this user' });
  }

  const messages = getConversation(req.auth.user.id, friendId).map((m) => ({
    id: m.id,
    fromUserId: m.senderId,
    toUserId: m.recipientId,
    body: m.body,
    createdAt: m.createdAt
  }));

  res.json({ messages });
});

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) {
    return next(new Error('Auth token missing'));
  }

  const session = getSession(token);
  if (!session) {
    return next(new Error('Invalid session'));
  }

  const user = getUserById(session.userId);
  if (!user) {
    return next(new Error('Invalid session user'));
  }

  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  const user = socket.data.user;
  addSocket(user.id, socket.id);
  emitPresenceToFriends(user.id, true);

  socket.on('chat:send', async (payload, ack = () => {}) => {
    try {
      const toUserId = Number(payload?.toUserId);
      const body = String(payload?.body || '').trim();

      if (!toUserId || !body) {
        ack({ ok: false, error: 'Invalid message payload' });
        return;
      }

      if (body.length > 1000) {
        ack({ ok: false, error: 'Message too long (max 1000)' });
        return;
      }

      if (!areFriends(user.id, toUserId)) {
        ack({ ok: false, error: 'You can only message friends' });
        return;
      }

      const toUser = getUserById(toUserId);
      if (!toUser) {
        ack({ ok: false, error: 'Friend does not exist' });
        return;
      }

      const message = await saveMessage(user.id, toUserId, body);
      const eventPayload = {
        id: message.id,
        fromUserId: user.id,
        toUserId,
        body: message.body,
        createdAt: message.createdAt
      };

      const fromSocketIds = socketsByUser.get(user.id) || [];
      for (const socketId of fromSocketIds) {
        io.to(socketId).emit('chat:new', eventPayload);
      }
      const toSocketIds = socketsByUser.get(toUserId) || [];
      for (const socketId of toSocketIds) {
        io.to(socketId).emit('chat:new', eventPayload);
      }

      ack({ ok: true });
    } catch (error) {
      console.error(error);
      ack({ ok: false, error: 'Internal server error' });
    }
  });

  socket.on('disconnect', () => {
    removeSocket(user.id, socket.id);
    if (!isOnline(user.id)) {
      emitPresenceToFriends(user.id, false);
    }
  });
});

async function main() {
  await initStore();
  server.listen(PORT, () => {
    console.log(`MSN throwback server running on http://localhost:${PORT}`);
  });
}

main().catch((error) => {
  console.error('Failed to start server', error);
  process.exit(1);
});
