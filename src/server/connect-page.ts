const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** The page an app's sign-in button opens. Every value is escaped: the app chose its own name. */
export function connectPage(view: {
  app: string;
  path: string;
  channels: Array<{ id: string; title?: string }>;
  error?: string;
}): string {
  const usable = view.channels.some(channel => channel.title);
  const channels = view.channels.map(({ id, title }) =>
    `<li>${title ? escape(title) : `${escape(id)} <em>needs you to sign in again</em>`}</li>`).join('');
  const button = (action: string, label: string, primary = false) =>
    `<form method="post" action="${escape(`${view.path}/${action}`)}"><button${primary ? ' class="primary"' : ''}>${escape(label)}</button></form>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to YouTube</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 28rem; margin: 12vh auto; padding: 0 1.5rem; }
  h1 { font-size: 1.4rem; line-height: 1.3; }
  ul { padding-left: 1.2rem; }
  button { font: inherit; width: 100%; padding: .7rem 1rem; margin-top: .6rem; border: 1px solid #8888; border-radius: .5rem; background: transparent; color: inherit; cursor: pointer; }
  button.primary { background: #1a5fd0; border-color: #1a5fd0; color: #fff; }
  .error { border-left: 3px solid #d33; padding-left: .8rem; }
</style>
</head>
<body>
<h1>Connect ${escape(view.app)} to YouTube</h1>
${view.error ? `<p class="error" role="alert">${escape(view.error)}</p>` : ''}
${view.channels.length > 0
    ? `<p>${escape(view.app)} will be able to read analytics, reply to comments, and upload and edit videos on:</p><ul>${channels}</ul>`
    : '<p>Sign in to your YouTube channel first.</p>'}
${usable ? button('allow', `Allow ${view.app}`, true) : ''}
${button('channel', view.channels.length > 0 ? 'Add or reconnect a channel' : 'Sign in with Google', !usable)}
${button('deny', 'Cancel')}
</body>
</html>`;
}
