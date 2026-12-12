import type { PublicVideoFormat } from '../../youtube/types.js';

export type ChannelRef = { id: string } | { handle: string };

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
// Handles may use letters and digits from any script, plus _ - . and the middle dot.
const HANDLE = /^@[\p{L}\p{M}\p{N}_.\-·]{1,30}$/u;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const THREE_MINUTES = 180;

function parseIdOrHandle(value: string): ChannelRef | undefined {
  if (CHANNEL_ID.test(value)) return { id: value };
  if (HANDLE.test(value)) return { handle: value };
  return undefined;
}

function parseChannelUrl(value: string): ChannelRef | undefined {
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!YOUTUBE_HOSTS.has(url.hostname)) return undefined;

    const [first = '', second = ''] = url.pathname.split('/').slice(1).map(decodeURIComponent);
    if (first === 'channel') return CHANNEL_ID.test(second) ? { id: second } : undefined;
    return first.startsWith('@') ? parseIdOrHandle(first) : undefined;
  } catch {
    return undefined; // Not a URL, or malformed percent-encoding
  }
}

export function parseChannelInput(input: string): ChannelRef {
  const value = input.trim();
  const ref = parseIdOrHandle(value) ?? parseChannelUrl(value);
  if (!ref) {
    throw new Error(
      `Invalid channel "${input}". Use a UC... channel ID, an @handle, ` +
      'or a youtube.com URL containing /channel/ID or /@handle.'
    );
  }
  return ref;
}

/** Converts an ISO 8601 duration such as "PT1H2M3S" to seconds. */
export function parseDurationSeconds(duration: string | undefined): number | undefined {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration ?? '');
  if (!match || match.slice(1).every(part => part === undefined)) return undefined;
  const [days, hours, minutes, seconds] = match.slice(1).map(part => Number(part ?? 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

/** Videos with an unknown duration only match "all". */
export function matchesDurationFormat(duration: string | undefined, format: PublicVideoFormat): boolean {
  if (format === 'all') return true;
  const seconds = parseDurationSeconds(duration);
  if (seconds === undefined) return false;
  return format === 'over_3_min' ? seconds > THREE_MINUTES : seconds <= THREE_MINUTES;
}
