const authScreen = document.getElementById('auth-screen');
const appScreen = document.getElementById('app-screen');
const authForm = document.getElementById('auth-form');
const registerBtn = document.getElementById('register-btn');
const authMsg = document.getElementById('auth-msg');
const friendMsg = document.getElementById('friend-msg');
const chatMsg = document.getElementById('chat-msg');
const titlebarUser = document.getElementById('titlebar-user');

const friendsEl = document.getElementById('friends');
const requestsEl = document.getElementById('requests');
const messagesEl = document.getElementById('messages');
const chatHeader = document.getElementById('chat-header');
const addFriendForm = document.getElementById('add-friend-form');
const messageForm = document.getElementById('message-form');

const tokenKey = 'msn_throwback_token';

let token = localStorage.getItem(tokenKey) || null;
let currentUser = null;
let friends = [];
let requests = [];
let activeFriendId = null;
let socket = null;

function setMsg(el, text, timeout = 3500) {
  el.textContent = text || '';
  if (text && timeout) {
    setTimeout(() => {
      if (el.textContent === text) {
        el.textContent = '';
      }
    }, timeout);
  }
}

async function api(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    ...options,
    headers
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }

  return data;
}

function renderFriends() {
  friendsEl.innerHTML = '';
  if (!friends.length) {
    const li = document.createElement('li');
    li.textContent = 'No contacts yet.';
    li.className = 'friend-item';
    friendsEl.appendChild(li);
    return;
  }

  for (const friend of friends) {
    const li = document.createElement('li');
    li.className = `friend-item ${friend.id === activeFriendId ? 'active' : ''}`;
    li.innerHTML = `<span>${friend.username}</span><span class="status ${friend.online ? 'online' : 'offline'}"></span>`;
    li.addEventListener('click', () => openConversation(friend.id));
    friendsEl.appendChild(li);
  }
}

function renderRequests() {
  requestsEl.innerHTML = '';
  if (!requests.length) {
    const li = document.createElement('li');
    li.textContent = 'No pending requests.';
    li.className = 'request-item';
    requestsEl.appendChild(li);
    return;
  }

  for (const request of requests) {
    const li = document.createElement('li');
    li.className = 'request-item';
    const btn = document.createElement('button');
    btn.textContent = 'Accept';
    btn.addEventListener('click', () => acceptRequest(request.id));

    const label = document.createElement('div');
    label.textContent = request.from.username;

    li.appendChild(label);
    li.appendChild(btn);
    requestsEl.appendChild(li);
  }
}

function messageBubble(message) {
  const bubble = document.createElement('div');
  bubble.className = `bubble ${message.fromUserId === currentUser.id ? 'mine' : ''}`;
  const body = document.createElement('div');
  body.textContent = message.body;

  const meta = document.createElement('div');
  meta.className = 'meta';
  const sender = message.fromUserId === currentUser.id ? 'You' : (friends.find((f) => f.id === message.fromUserId)?.username || 'Friend');
  meta.textContent = `${sender} • ${new Date(message.createdAt).toLocaleTimeString()}`;

  bubble.appendChild(body);
  bubble.appendChild(meta);
  return bubble;
}

async function openConversation(friendId) {
  activeFriendId = friendId;
  const friend = friends.find((f) => f.id === friendId);
  chatHeader.textContent = friend ? `Chat with ${friend.username}` : 'Chat';
  renderFriends();

  try {
    const { messages } = await api(`/api/messages/${friendId}`);
    messagesEl.innerHTML = '';
    for (const message of messages) {
      messagesEl.appendChild(messageBubble(message));
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (error) {
    setMsg(chatMsg, error.message);
  }
}

async function loadFriendsAndRequests() {
  const [friendData, requestData] = await Promise.all([api('/api/friends'), api('/api/friends/requests')]);
  friends = friendData.friends;
  requests = requestData.requests;
  renderFriends();
  renderRequests();

  if (activeFriendId && !friends.some((f) => f.id === activeFriendId)) {
    activeFriendId = null;
    messagesEl.innerHTML = '';
    chatHeader.textContent = 'Select a friend to chat';
  }
}

function connectSocket() {
  if (socket) {
    socket.disconnect();
  }

  socket = io({ auth: { token } });

  socket.on('connect_error', (err) => {
    setMsg(chatMsg, err.message || 'Socket connection failed');
  });

  socket.on('presence:update', ({ userId, online }) => {
    friends = friends.map((f) => (f.id === userId ? { ...f, online } : f));
    renderFriends();
  });

  socket.on('friend:request:new', ({ id, from, createdAt }) => {
    requests.unshift({ id, from, createdAt });
    renderRequests();
  });

  socket.on('friend:accepted', () => {
    loadFriendsAndRequests().catch((error) => setMsg(chatMsg, error.message));
  });

  socket.on('chat:new', (message) => {
    const isCurrentConversation =
      activeFriendId &&
      (message.fromUserId === activeFriendId || message.toUserId === activeFriendId) &&
      (message.fromUserId === currentUser.id || message.toUserId === currentUser.id);

    if (isCurrentConversation) {
      messagesEl.appendChild(messageBubble(message));
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  });
}

function showApp() {
  authScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
  titlebarUser.textContent = `MSN Messenger - Signed in as ${currentUser.username}`;
}

function showAuth() {
  appScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
}

async function bootstrap() {
  if (!token) {
    showAuth();
    return;
  }

  try {
    const me = await api('/api/me');
    currentUser = me.user;
    showApp();
    await loadFriendsAndRequests();
    connectSocket();
  } catch {
    token = null;
    localStorage.removeItem(tokenKey);
    showAuth();
  }
}

authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(authForm);
  const username = String(formData.get('username') || document.getElementById('username').value || '').trim();
  const password = String(formData.get('password') || document.getElementById('password').value || '');

  try {
    const { token: newToken, user } = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    token = newToken;
    currentUser = user;
    localStorage.setItem(tokenKey, token);
    setMsg(authMsg, '');
    showApp();
    await loadFriendsAndRequests();
    connectSocket();
  } catch (error) {
    setMsg(authMsg, error.message);
  }
});

registerBtn.addEventListener('click', async () => {
  const username = String(document.getElementById('username').value || '').trim();
  const password = String(document.getElementById('password').value || '');

  try {
    const { token: newToken, user } = await api('/api/register', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    token = newToken;
    currentUser = user;
    localStorage.setItem(tokenKey, token);
    setMsg(authMsg, '');
    showApp();
    await loadFriendsAndRequests();
    connectSocket();
  } catch (error) {
    setMsg(authMsg, error.message);
  }
});

addFriendForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = String(document.getElementById('friend-username').value || '').trim();
  if (!username) {
    return;
  }

  try {
    await api('/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ username })
    });
    document.getElementById('friend-username').value = '';
    setMsg(friendMsg, 'Friend request sent.', 2000);
  } catch (error) {
    setMsg(friendMsg, error.message);
  }
});

messageForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('message-input');
  const body = String(input.value || '').trim();

  if (!body || !activeFriendId) {
    return;
  }

  socket.emit('chat:send', { toUserId: activeFriendId, body }, (result) => {
    if (!result?.ok) {
      setMsg(chatMsg, result?.error || 'Failed to send');
      return;
    }
    input.value = '';
    chatMsg.textContent = '';
  });
});

async function acceptRequest(requestId) {
  try {
    await api(`/api/friends/requests/${requestId}/accept`, { method: 'POST' });
    requests = requests.filter((r) => r.id !== requestId);
    renderRequests();
    await loadFriendsAndRequests();
  } catch (error) {
    setMsg(friendMsg, error.message);
  }
}

bootstrap();
