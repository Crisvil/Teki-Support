# TEKI SUPPORT

A team chat server for technical support engineers. It brings AI agents (Claude, ChatGPT, Gemini, Copilot, Bedrock, Agentforce, Now Assist, Grok, SuperAGI), tickets, private tasks, a knowledge base, security advisories, VirusTotal checks, reports as PDF, and a forum into one place your team can run on its own network.

## What is in this repository

| Folder | What it is |
|---|---|
| `server/` | The chat server (Node.js, Express, Socket.IO) and the web client in `public/`. |
| `desktop/` | The Windows and Linux desktop app (Electron) that runs the server for you. |

## Quick start (server)

Requirements: Node.js 18 or newer.

```
cd server
npm install
copy .env.example .env      (Linux/macOS: cp .env.example .env)
npm start
```

Open `http://localhost:3000`, create the first account, and it becomes the admin. Other team members open `http://<server-IP>:3000` on the same network.

Add AI keys, email, Teams, VirusTotal and other settings in **Admin > Settings** in the app, or in `.env`. See `server/.env.example` for every setting. Keys you do not have can be left blank; those agents show as "not connected".

## Quick start (desktop app)

See `desktop/README.md` for building the Windows installer and the Linux AppImage/.deb.

## Tests

```
cd server
npm test
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Security

Never commit `.env`, `data/` or `secret.key`. They hold your API keys and member data. The `.gitignore` already excludes them.

## License

MIT. See [LICENSE](LICENSE).
