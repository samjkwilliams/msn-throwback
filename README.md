# MSN Messenger Throwback

A retro-style messenger app inspired by classic MSN Messenger, with:

- account signup/login
- friend requests and accept flow
- online/offline presence
- real-time 1:1 chat with message history

## Why this architecture

This app follows a practical real-time chat architecture:

- `Express` for HTTP APIs and static app hosting
- `Socket.IO` for low-latency bidirectional messaging and connection handling
- token-based session auth for both API and socket connections
- server-side friendship checks before delivering messages
- password hashing via Node `crypto.scrypt` (memory-hard KDF)

Research references:

- Socket.IO rooms and server patterns: https://socket.io/docs/v4/rooms/
- Socket.IO middleware/auth handshake: https://socket.io/docs/v4/middlewares/
- Express production hardening guidance: https://expressjs.com/en/advanced/best-practice-security.html
- OWASP password storage recommendations: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- MDN WebSocket client API background: https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API

## Run locally

1. Install dependencies:

```bash
npm install
```

2. Start server:

```bash
npm run dev
```

3. Open:

`http://localhost:3000`

## Notes

- Data is stored in `data/store.json`.
- This is an MVP for local/learning use. For internet-scale production, move to a real database, add CSRF/rate limiting/email verification, and use HTTPS-only secure cookies or stronger auth/session controls.
