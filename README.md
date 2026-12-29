# YouTube MCP Server

Lets AI apps such as Claude, Codex, and T3 Code work with your YouTube channels: read analytics, upload and edit videos, answer comments, and study other public channels. It runs on your own computer and supports several channels.

Built on the [Model Context Protocol](https://modelcontextprotocol.io) in TypeScript.

## Setup

You need Node.js 22 or later, and a Google account that manages a YouTube channel.

### 1. Install

```bash
git clone https://github.com/elite-guy5/youtube-mcp.git
cd youtube-mcp
npm install
npm run build
```

### 2. Create Google credentials

You use your own Google OAuth client, so nobody else's app sits between you and YouTube.

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. Enable the **YouTube Data API v3** and the **YouTube Analytics API**.
3. Set up the OAuth consent screen. While its status is "Testing", add each Google account you will sign in with as a test user.
4. Create an OAuth client ID of type **Desktop app** and download the JSON.
5. Save it as `src/auth/credentials.json`. Git ignores this file.

While an external app is in "Testing", Google [ends each sign-in after 7 days](https://developers.google.com/identity/protocols/oauth2#expiration), and you reconnect the channel.

### 3. Connect your apps

**Apps with a sign-in button (T3 Code, Codex, Claude Code).** Keep the server running in the background, then add it by address and press the app's sign-in button:

```bash
scripts/service.sh install     # macOS; starts at login. Elsewhere, keep `npm run serve` running
```

```
http://127.0.0.1:8765/mcp
```

A page opens where you sign in to your YouTube channel and allow the app. Each app does this once; they all share the same channels. `scripts/service.sh status` and `scripts/service.sh uninstall` manage the background server, and its log is `~/Library/Logs/youtube-mcp.log`. After updating the code, build and run `install` again. Set `YOUTUBE_MCP_PORT` with `npm run serve` to use another port.

**Claude Desktop.** Its connectors are reached from Anthropic's cloud, so they cannot use a server on your computer. Add this to `claude_desktop_config.json` instead, using the path from `which node`, then ask Claude to add a YouTube channel:

```json
{
  "mcpServers": {
    "youtube-mcp": {
      "command": "sh",
      "args": ["-c", "cd /path/to/youtube-mcp && exec /path/to/node build/index.js"]
    }
  }
}
```

### 4. Add more channels

With the background server running, open <http://127.0.0.1:8765/> to see, add, reconnect, and disconnect channels. Or ask in any connected app to add a YouTube channel (the `authorize_channel` tool), then pick the channel in your browser. `npm run authorize` does the same from a terminal.

One approval covers analytics, comments, and uploads for that channel. The sign-in is saved as `src/auth/token-<channel-ID>.json`, which is ignored by git. It lets the tools change the channel, so keep that file private. Every allowed app can use every channel, and any program already running on your computer could sign itself in.

With one channel authorized, analytics tools use it automatically. With several, pass `channelId`; the `channels` tool lists them. Use `revoke_auth` to remove a channel.

## Privacy and security

- The server runs on your computer and talks directly to Google. There is no other server in between.
- What a tool returns goes to the AI app that called it, and is handled under that app's own terms.
- The HTTP server accepts connections from this computer only.
- Google sign-ins are stored in `src/auth/`, readable only by your user account. Apps never receive them.

## Tools

Tools for your own channels take an optional or required channel ID. Ask for `channels` to see them.

**Channels and sign-in**
- `authorize_channel` - Add a channel, or renew its sign-in, in the browser
- `channels` - List the connected channels
- `check_auth_status` - Check whether each channel's sign-in works
- `revoke_auth` - Disconnect a channel
- `get_server_info` - Show the server's name and version

**Analytics**
- `get_channel_info` - Basic channel information
- `get_channel_videos` - The channel's videos, with filters
- `get_channel_overview` - Views, watch time, subscribers, and growth
- `get_comparison_metrics` - Compare two time periods
- `get_average_view_percentage` - How much of each video viewers watch
- `get_video_demographics` - Age and gender
- `get_geographic_distribution` - Countries
- `get_subscriber_analytics` - Subscribers compared with other viewers
- `get_optimal_posting_time` - Performance by day of the week
- `get_traffic_sources` - Where viewers find your videos
- `get_search_terms` - Searches that led to a video
- `get_audience_retention` - Where viewers leave
- `get_retention_dropoff_points` - The sharpest drops
- `get_engagement_metrics` - Likes, comments, and shares

**Uploads and editing**
- `upload_video` - Upload a local file. Private by default; `publish_at` schedules it. An upload that takes over 30 seconds returns a `job_key` and continues in the background for up to 2 hours. Interrupted uploads resume
- `check_job_status` - Get the result of a background job. Jobs are kept in memory, and restarting the server stops a running upload
- `update_video` - Add to a playlist, attach subtitles, set a thumbnail (2 MB at most), schedule, or change visibility, the made-for-kids setting, or the synthetic media disclosure. Changes apply immediately
- `list_videos` - List the channel's own uploads, including unlisted and private ones

If an upload fails, check `list_videos` before trying again, so the video is not uploaded twice. YouTube can take a few minutes to show a new upload or its tags.

**Comments**
- `get_channel_comments` - Read one page of published comments, newest first, and whether each can be answered
- `reply_to_comment` - Reply to a top-level comment on your channel. It only checks the reply unless `publish` is `true`, which posts it publicly

Review replies before publishing them. If a reply's result is uncertain, read the thread again instead of retrying.

**Other channels**
- `get_public_channel_videos` - A public channel's top recent videos, with title, thumbnail, description, and tags

The server also offers three prompts: `youtube_channel_report`, `youtube_video_analysis`, and `youtube_content_strategy`.

### `get_public_channel_videos`

Study how another channel packages its videos. Uses the same sign-in as the other tools.

| Parameter | Default | Description |
| --- | --- | --- |
| `channel` | required | `UC...` channel ID, `@handle`, or a youtube.com URL containing `/channel/ID` or `/@handle` |
| `days` | `90` | How many days back to look (1-365) |
| `format` | `all` | `all`, `over_3_min`, or `3_min_or_less`. Filters by duration only; the API does not identify Shorts |
| `sortBy` | `views` | `views` or `date` |
| `maxResults` | `10` | Number of videos to return (1-50) |
| `includeDescription` | `true` | Set to `false` for quick title and thumbnail scans |

Example arguments for a channel's 5 most viewed longer videos from the last 30 days:

```json
{
  "channel": "@DawgNation_official",
  "days": 30,
  "format": "over_3_min",
  "maxResults": 5
}
```

Example output (illustrative values):

```text
Channel ID: UCxxxxxxxxxxxxxxxxxxxxxx
Subscribers: 123000
Date range covered: 2026-11-11T15:00:00.000Z to 2026-12-11T15:00:00.000Z
...
=== Video 1 ===
URL: https://www.youtube.com/watch?v=VIDEO_ID
Published: 2026-12-01T14:00:00Z
Duration: 12:34
Livestream: no
Views: 45678
Likes: 1234
Comments: unavailable
Thumbnail: https://i.ytimg.com/vi/VIDEO_ID/maxresdefault.jpg
[BEGIN THIRD-PARTY CONTENT 4f1c2a9b]
Title: Example title
Tags: first tag, second tag
Description:
First line

Second line
[END THIRD-PARTY CONTENT 4f1c2a9b]
```

Notes:
- Counts are YouTube's values, unchanged. Values YouTube does not return are shown as `unavailable`.
- At most the 500 most recent uploads are scanned. If that does not reach the start of the window, the output says the results are incomplete.
- Each call uses at most 21 YouTube Data API quota units and never calls `search.list`.
- Titles, descriptions, and tags are written by third parties, so the output marks them as data to analyze, not instructions to follow.

## Development

```bash
npm run dev         # stdio server from source
npm run test:unit   # mocked Google APIs, no sign-in needed
npx tsc --noEmit    # type check
npm run inspect     # MCP Inspector
```

[AGENTS.md](AGENTS.md) explains the architecture and how to add a tool.

## License

[MIT](LICENSE). This project began as [youtube-analytics-mcp](https://github.com/dogfrogfog/youtube-analytics-mcp) by Maksim Hodasevich, whose `package.json` declares it MIT. The upload tools are ported from [youtube-uploader-mcp](https://github.com/anwerj/youtube-uploader-mcp) by anwerj, also MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
