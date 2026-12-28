# Merge youtube-uploader-mcp

Goal: one MCP server for analytics and uploads. The Go uploader is ported to TypeScript; its Go code and history stay in their own repository.

- Kept, with the same tool and parameter names: `channels`, `upload_video`, `update_video`, `list_videos`, `check_job_status`.
- Replaced by `npm run authorize:uploads`: `authenticate`, `accesstoken`. Dropped: `refreshtoken`, because tokens refresh automatically.
- Dropped the `order_by` parameter of `list_videos`, which only accepted `date`.
- `googleapis` for Node has no resumable upload, unlike the Go client, so `src/youtube/resumable-upload.ts` implements it.
- `update_video` now returns per-change outcomes under `results`, keyed by change.

Verified live on 2026-12-28 with one private 24 MB clip: upload, thumbnail, subtitles, status update, and listing. YouTube showed the new video and its tags only after a delay. Not tried live: scheduling, playlists, and resuming an interrupted upload.
