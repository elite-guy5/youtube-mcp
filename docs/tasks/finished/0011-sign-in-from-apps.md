# Sign in from the apps

**Goal:** add YouTube channels from T3 Code, Codex, and Claude instead of a terminal.

- Apps show a sign-in button only for servers with an address, so `src/http.ts` serves MCP at `http://127.0.0.1:8765/mcp` and `scripts/service.sh` keeps it running on macOS.
- The button opens an approval page that signs in to Google when needed, then allows the app. Apps get this server's own tokens and never see a Google one.
- `http://127.0.0.1:8765/` lists the connected channels and adds, reconnects, or disconnects them. Apps control their own settings screens, so this page is separate from them.
- `authorize_channel` adds a channel from a chat. It covers Claude Desktop, whose connectors cannot reach a local address, and adding a second channel anywhere.
- Refresh tokens are not replaced on use, because sessions of one app share them.
- Each HTTP request stands alone, so restarting the server does not disturb the apps. Upload jobs in progress are still lost on restart.
