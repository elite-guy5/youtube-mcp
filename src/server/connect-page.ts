export type ChannelView = { id: string; title?: string; picture?: string };

const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

const button = (action: string, label: string, style = '') =>
  `<form method="post" action="${escape(action)}"><button class="${style}">${escape(label)}</button></form>`;

/** Channel pictures come from Google's image hosts, the only ones PAGE_POLICY allows. */
export const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src https://*.ggpht.com https://*.googleusercontent.com; frame-ancestors 'none'; base-uri 'none'";

function layout(title: string, error: string | undefined, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; --line: light-dark(#ddd, #444); --soft: light-dark(#666, #aaa); --fill: light-dark(#f1f1ef, #383836); }
  body { font: 16px/1.5 system-ui, sans-serif; background: light-dark(#fff, #2b2b29); max-width: 40rem; margin: 10vh auto; padding: 0 1.5rem; }
  h1 { font-size: 1.5rem; line-height: 1.3; margin: 0 0 .25rem; }
  h2 { font-size: 1.05rem; margin: 2rem 0 .75rem; }
  p { margin: .25rem 0; }
  .soft { color: var(--soft); font-size: .9rem; }
  .channel { display: grid; grid-template-columns: 2.5rem 1fr auto; gap: 0 .9rem; align-items: center; padding: .9rem 0; border-top: 1px solid var(--line); }
  .picture { width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--fill); display: grid; place-items: center; object-fit: cover; }
  .name { overflow-wrap: anywhere; }
  .add { border-top: 1px solid var(--line); padding-top: .9rem; }
  button, summary { font: inherit; color: inherit; cursor: pointer; border-radius: .5rem; }
  button { padding: .55rem 1rem; border: 1px solid var(--line); background: transparent; }
  button:hover, summary:hover { background: var(--fill); }
  button.primary { background: #1a5fd0; border-color: #1a5fd0; color: #fff; }
  button.danger { color: light-dark(#b3261e, #f2a396); border-color: currentColor; }
  details.menu { display: contents; }
  details.menu > summary { list-style: none; padding: .2rem .7rem; font-weight: 600; }
  details.menu > summary::-webkit-details-marker { display: none; }
  details.menu::details-content { grid-column: 2 / -1; }
  .choices { display: flex; flex-wrap: wrap; gap: .6rem; padding-top: .7rem; }
  .choices p { flex-basis: 100%; }
  .error { border-left: 3px solid #d33; padding-left: .8rem; margin: 1rem 0; }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
${body}
</body>
</html>`;
}

function channelRow({ id, title, picture }: ChannelView, menu = ''): string {
  const name = title ?? id;
  return `<div class="channel">
${picture ? `<img class="picture" src="${escape(picture)}" alt="">` : `<span class="picture" aria-hidden="true">${title ? escape([...title][0] ?? '') : '!'}</span>`}
<div class="name">${escape(name)}<p class="soft">${title ? escape(id) : 'Needs you to sign in again'}</p></div>
${menu}
</div>`;
}

/** Lists the connected channels, with a way to add, reconnect, and disconnect them. */
export function channelsPage(view: { channels: ChannelView[]; error?: string }): string {
  const rows = view.channels.map(channel => channelRow(channel, `<details class="menu">
<summary aria-label="Options for ${escape(channel.title ?? channel.id)}">&middot;&middot;&middot;</summary>
<div class="choices">
<p class="soft">Disconnecting stops every app from using this channel until you connect it again.</p>
${button('/channels', 'Reconnect')}
${button(`/channels/${channel.id}/disconnect`, 'Disconnect', 'danger')}
</div>
</details>`)).join('');
  return layout('YouTube', view.error, `<p class="soft">Channels your connected apps can use</p>
<h2>Connected channels</h2>
${rows || '<p class="soft">None yet.</p>'}
<div class="add">${button('/channels', view.channels.length > 0 ? '+ Connect another channel' : '+ Connect a channel', view.channels.length > 0 ? '' : 'primary')}</div>`);
}

/** The page an app's sign-in button opens. Every value is escaped: the app chose its own name. */
export function connectPage(view: { app: string; path: string; channels: ChannelView[]; error?: string }): string {
  const usable = view.channels.some(channel => channel.title);
  const some = view.channels.length > 0;
  return layout(`Connect ${view.app} to YouTube`, view.error, `${some
    ? `<p>${escape(view.app)} will be able to read analytics, reply to comments, and upload and edit videos on:</p><h2>Connected channels</h2>${view.channels.map(channel => channelRow(channel)).join('')}`
    : '<p>Sign in to your YouTube channel first.</p>'}
<div class="add">${button(`${view.path}/channel`, some ? '+ Connect another channel' : 'Sign in with Google', usable ? '' : 'primary')}</div>
<div class="choices">${usable ? button(`${view.path}/allow`, `Allow ${view.app}`, 'primary') : ''}${button(`${view.path}/deny`, 'Cancel')}</div>`);
}
