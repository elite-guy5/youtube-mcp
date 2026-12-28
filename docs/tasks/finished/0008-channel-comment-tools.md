# Channel-scoped comment tools

Goal: Extend the existing MCP with authenticated video-comment reads and optional exact replies, preserving analytics and requiring a separate owner-authorized token.

Implementation:
- Register two config-driven tools, `get_channel_comments` and `reply_to_comment`, using existing Google API client.
- Validate authenticated channel and thread ownership; page through replies to check for existing owner response; refuse uncertain/ineligible targets.
- Return viewer text as third-party data; default publish operation to dry run. Avoid write retries and duplicate attempts within a server process.
- Use an opt-in, separately stored OAuth credential scoped to YouTube's required comment permission, with an explicit owner CLI. No auto-login during comment calls.
- Mock API tests cover new tool registration, scope, pagination, dry run, exact reply, inappropriate targets, duplicate and uncertain write handling. Run native unit suite, typecheck, build, then enumerate through actual stdio MCP.

Live write verification must not create unsolicited public test comments. The channel owner must authorize the separate credential and confirm the old bot is off before enabling any replacement reply workflow.
