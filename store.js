import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const storePath = path.join(process.cwd(), 'data', 'store.json');

const defaultStore = {
  users: [],
  sessions: [],
  friendRequests: [],
  friendships: [],
  messages: [],
  counters: {
    user: 1,
    friendRequest: 1,
    message: 1
  }
};

let db = structuredClone(defaultStore);
let writeQueue = Promise.resolve();

function nowIso() {
  return new Date().toISOString();
}

async function persist() {
  await fs.writeFile(storePath, JSON.stringify(db, null, 2), 'utf8');
}

function queueWrite(mutator) {
  writeQueue = writeQueue.then(async () => {
    await mutator();
    await persist();
  });
  return writeQueue;
}

export async function initStore() {
  try {
    const raw = await fs.readFile(storePath, 'utf8');
    db = JSON.parse(raw);
  } catch {
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    db = structuredClone(defaultStore);
    await persist();
  }
}

export function getUserById(userId) {
  return db.users.find((u) => u.id === Number(userId)) || null;
}

export function getUserByUsername(username) {
  return db.users.find((u) => u.username.toLowerCase() === username.toLowerCase()) || null;
}

export async function createUser({ username, passwordHash, passwordSalt }) {
  const existing = getUserByUsername(username);
  if (existing) {
    throw new Error('USERNAME_TAKEN');
  }

  let user;
  await queueWrite(async () => {
    user = {
      id: db.counters.user++,
      username,
      passwordHash,
      passwordSalt,
      createdAt: nowIso()
    };
    db.users.push(user);
  });

  return user;
}

export async function createSession(userId, ttlHours = 24 * 14) {
  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + ttlHours * 60 * 60 * 1000);

  await queueWrite(async () => {
    db.sessions.push({
      token,
      userId,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString()
    });
  });

  return token;
}

export function getSession(token) {
  const session = db.sessions.find((s) => s.token === token);
  if (!session) {
    return null;
  }

  if (new Date(session.expiresAt).getTime() < Date.now()) {
    return null;
  }

  return session;
}

export async function deleteSession(token) {
  await queueWrite(async () => {
    db.sessions = db.sessions.filter((s) => s.token !== token);
  });
}

function pair(a, b) {
  const low = Math.min(Number(a), Number(b));
  const high = Math.max(Number(a), Number(b));
  return [low, high];
}

export function areFriends(a, b) {
  const [user1Id, user2Id] = pair(a, b);
  return db.friendships.some((f) => f.user1Id === user1Id && f.user2Id === user2Id);
}

export async function createFriendRequest(fromUserId, toUserId) {
  if (fromUserId === toUserId) {
    throw new Error('SELF_FRIEND');
  }
  if (areFriends(fromUserId, toUserId)) {
    throw new Error('ALREADY_FRIENDS');
  }

  const existing = db.friendRequests.find(
    (r) =>
      r.status === 'pending' &&
      ((r.fromUserId === fromUserId && r.toUserId === toUserId) ||
        (r.fromUserId === toUserId && r.toUserId === fromUserId))
  );

  if (existing) {
    throw new Error('REQUEST_EXISTS');
  }

  let request;
  await queueWrite(async () => {
    request = {
      id: db.counters.friendRequest++,
      fromUserId,
      toUserId,
      status: 'pending',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    db.friendRequests.push(request);
  });

  return request;
}

export function getPendingRequestsForUser(userId) {
  return db.friendRequests.filter((r) => r.toUserId === userId && r.status === 'pending');
}

export async function acceptFriendRequest(requestId, currentUserId) {
  const request = db.friendRequests.find((r) => r.id === Number(requestId));
  if (!request) {
    throw new Error('REQUEST_NOT_FOUND');
  }
  if (request.toUserId !== currentUserId) {
    throw new Error('FORBIDDEN');
  }
  if (request.status !== 'pending') {
    throw new Error('NOT_PENDING');
  }

  const [user1Id, user2Id] = pair(request.fromUserId, request.toUserId);

  await queueWrite(async () => {
    request.status = 'accepted';
    request.updatedAt = nowIso();

    if (!db.friendships.some((f) => f.user1Id === user1Id && f.user2Id === user2Id)) {
      db.friendships.push({ user1Id, user2Id, createdAt: nowIso() });
    }
  });

  return request;
}

export function getFriends(userId) {
  const friends = [];
  for (const friendship of db.friendships) {
    if (friendship.user1Id === userId) {
      friends.push(getUserById(friendship.user2Id));
    } else if (friendship.user2Id === userId) {
      friends.push(getUserById(friendship.user1Id));
    }
  }

  return friends.filter(Boolean);
}

export function searchUsers(query, currentUserId) {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }

  return db.users
    .filter((u) => u.id !== currentUserId && u.username.toLowerCase().includes(q))
    .slice(0, 20)
    .map((u) => ({ id: u.id, username: u.username }));
}

export async function saveMessage(senderId, recipientId, body) {
  let message;
  await queueWrite(async () => {
    message = {
      id: db.counters.message++,
      senderId,
      recipientId,
      body,
      createdAt: nowIso()
    };
    db.messages.push(message);
  });
  return message;
}

export function getConversation(userA, userB, limit = 100) {
  return db.messages
    .filter(
      (m) =>
        (m.senderId === userA && m.recipientId === userB) ||
        (m.senderId === userB && m.recipientId === userA)
    )
    .slice(-limit);
}
