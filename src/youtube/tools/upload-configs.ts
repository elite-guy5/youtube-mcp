import { stat } from 'node:fs/promises';
import { z } from 'zod';
import type { ToolConfig, ToolContext } from '../../types.js';
import { errorResult, jobKey, JobTracker, textResult } from '../../utils/jobs.js';
import { buildStatusUpdate, parseTags } from '../../utils/transformers/uploads.js';
import type { YouTubeClient } from '../youtube-client.js';

const EARLY_RETURN_MS = 30 * 1000;
const HARD_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

const jobs = new JobTracker();

const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/)
  .describe('Channel ID. Call channels to list the channels authorized for uploads; ask the user if there are several.');
const privacy = z.enum(['public', 'unlisted', 'private']);
const publishAt = z.iso.datetime({ offset: true })
  .refine(value => Date.parse(value) > Date.now(), 'must be in the future');
const syntheticMedia = z.boolean().optional().describe(
  "YouTube's disclosure for realistic AI-generated or meaningfully altered content. Omit to leave it unset or unchanged.");

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const failure = (error: unknown) => errorResult(`Error: ${message(error)}`);

/** Client for this channel, checked against the signed-in account before any read or write. */
async function uploadClient(context: ToolContext, id: string): Promise<YouTubeClient> {
  if (!context.getUploadClient) throw new Error('Upload client is unavailable.');
  const client = await context.getUploadClient(id);
  await client.assertOwnChannel(id);
  return client;
}

async function assertFile(path: string, label: string, maxBytes?: number): Promise<void> {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT'
      ? `${label} file not found: ${path}`
      : `Cannot read ${label} file: ${error.message}`);
  });
  if (!info.isFile()) throw new Error(`${label} path is not a file: ${path}`);
  if (maxBytes && info.size > maxBytes) {
    throw new Error(`${label} file is ${(info.size / 1024 / 1024).toFixed(2)} MB; YouTube's limit is ${maxBytes / 1024 / 1024} MB.`);
  }
}

export const uploadTools: ToolConfig[] = [
  {
    name: 'channels',
    description: 'List the YouTube channels authorized for uploading and editing videos.',
    category: 'uploads',
    schema: z.object({}),
    handler: async (_, context) => {
      try {
        const ids = await context.listUploadChannels?.() ?? [];
        if (ids.length === 0) {
          return textResult('No channels are authorized for uploads. The owner must run: npm run authorize:uploads -- <channel-ID>');
        }
        const channels = await Promise.all(ids.map(async id => {
          try {
            const client = await uploadClient(context, id);
            return { id, title: (await client.getChannelInfo()).snippet.title };
          } catch (error) {
            return { id, error: message(error) };
          }
        }));
        return textResult(JSON.stringify(channels));
      } catch (error) {
        return failure(error);
      }
    }
  },
  {
    name: 'upload_video',
    description: 'Upload a local video file to YouTube. Private unless status says otherwise. A long upload returns a job_key for check_job_status. If an upload fails, check list_videos before trying again, to avoid a duplicate. New uploads can take a few minutes to appear there.',
    category: 'uploads',
    schema: z.object({
      file_path: z.string().min(1).describe('Absolute path to the video file'),
      channel_id: channelId,
      title: z.string().trim().min(1).describe('Video title'),
      description: z.string().min(1).describe('Video description'),
      tags: z.string().refine(value => parseTags(value).length > 0, 'needs at least one tag').describe('Comma-separated tags'),
      category_id: z.string().min(1).describe('YouTube category ID, for example 22 (People & Blogs)'),
      video_language: z.string().optional().describe('Language of the title, description, and audio (ISO 639-1)'),
      status: privacy.default('private').describe('Visibility. Default private'),
      publish_at: publishAt.optional().describe('Time to publish, RFC 3339 with offset. The video stays private until then, whatever status says.'),
      made_for_kids: z.boolean().default(false).describe('Whether the video is made for kids. Default false'),
      contains_synthetic_media: syntheticMedia
    }),
    handler: async (params, context) => {
      try {
        await assertFile(params.file_path, 'video');
        const client = await uploadClient(context, params.channel_id);
        const key = jobKey({ tool: 'upload_video', channel_id: params.channel_id, file_path: params.file_path });
        return await jobs.run({ key, earlyReturnMs: EARLY_RETURN_MS, hardTimeoutMs: HARD_TIMEOUT_MS }, async signal => {
          const video = await client.uploadVideo(params.file_path, {
            title: params.title,
            description: params.description,
            tags: parseTags(params.tags),
            categoryId: params.category_id,
            language: params.video_language,
            privacyStatus: params.status,
            publishAt: params.publish_at,
            madeForKids: params.made_for_kids,
            containsSyntheticMedia: params.contains_synthetic_media
          }, signal);
          return textResult(JSON.stringify({
            id: video.id,
            url: `https://www.youtube.com/watch?v=${video.id}`,
            title: params.title,
            privacy_status: params.publish_at ? 'private' : params.status,
            publish_at: params.publish_at
          }));
        });
      } catch (error) {
        return failure(error);
      }
    }
  },
  {
    name: 'check_job_status',
    description: 'Check a long-running job, such as an upload, using the job_key returned by the call that started it. Jobs are forgotten when the server restarts.',
    category: 'uploads',
    schema: z.object({ job_key: z.string().min(1).describe('job_key returned by the original tool call') }),
    handler: async ({ job_key }) => {
      const job = jobs.get(job_key);
      if (!job) return errorResult('Error: unknown job_key. The server may have restarted; check list_videos before uploading again. New uploads can take a few minutes to appear there.');
      if (job.status === 'running') return textResult('Job is still running. Check again later with the same job_key.');
      return job.result;
    }
  },
  {
    name: 'update_video',
    description: 'Change an uploaded video: add it to a playlist, attach subtitles, set the thumbnail, schedule it, or change visibility, the made-for-kids setting, or the synthetic media disclosure. Changes apply immediately. Each one reports success or failure separately.',
    category: 'uploads',
    schema: z.object({
      channel_id: channelId,
      video_id: z.string().min(1).describe('ID of the video to update'),
      playlist_id: z.string().min(1).optional().describe('Playlist to add the video to'),
      subtitle_path: z.string().min(1).optional().describe('Path to a subtitle file, such as .srt or .vtt'),
      subtitle_language: z.string().min(1).default('en').describe('Subtitle language (ISO 639-1). Default en'),
      thumbnail_path: z.string().min(1).optional().describe('Path to a thumbnail image, 2 MB at most'),
      publish_at: publishAt.optional().describe('Time to publish, RFC 3339 with offset. The video stays private until then. Refused for a public video.'),
      privacy_status: privacy.optional().describe('New visibility. Omit to leave unchanged'),
      contains_synthetic_media: syntheticMedia,
      made_for_kids: z.boolean().optional().describe('Whether the video is made for kids. Omit to leave unchanged')
    }),
    handler: async (params, context) => {
      try {
        const statusFields = (['publish_at', 'privacy_status', 'contains_synthetic_media', 'made_for_kids'] as const)
          .filter(field => params[field] !== undefined);
        if (!params.playlist_id && !params.subtitle_path && !params.thumbnail_path && statusFields.length === 0) {
          throw new Error('Provide at least one change: playlist_id, subtitle_path, thumbnail_path, publish_at, privacy_status, contains_synthetic_media, or made_for_kids.');
        }

        // Check everything that can be checked before the first write.
        if (params.subtitle_path) await assertFile(params.subtitle_path, 'subtitle');
        if (params.thumbnail_path) await assertFile(params.thumbnail_path, 'thumbnail', MAX_THUMBNAIL_BYTES);
        const client = await uploadClient(context, params.channel_id);
        const status = statusFields.length > 0
          ? buildStatusUpdate(await client.getVideoStatus(params.video_id), {
              publishAt: params.publish_at,
              privacyStatus: params.privacy_status,
              madeForKids: params.made_for_kids,
              containsSyntheticMedia: params.contains_synthetic_media
            })
          : undefined;

        const results: Record<string, 'success' | 'failed'> = {};
        const errors: Record<string, string> = {};
        const apply = async (fields: readonly string[], change: () => Promise<void>) => {
          try {
            await change();
            for (const field of fields) results[field] = 'success';
          } catch (error) {
            for (const field of fields) {
              results[field] = 'failed';
              errors[field] = message(error);
            }
          }
        };
        if (params.playlist_id) {
          await apply(['playlist'], () => client.addToPlaylist(params.playlist_id, params.video_id));
        }
        if (params.subtitle_path) {
          await apply(['subtitles'], () => client.addSubtitles(params.video_id, params.subtitle_path, params.subtitle_language));
        }
        if (params.thumbnail_path) {
          await apply(['thumbnail'], () => client.setThumbnail(params.video_id, params.thumbnail_path));
        }
        if (status) await apply(statusFields, () => client.updateVideoStatus(params.video_id, status));

        const text = JSON.stringify({
          video_id: params.video_id,
          results,
          ...(Object.keys(errors).length > 0 && { errors })
        });
        return Object.values(results).every(result => result === 'failed') ? errorResult(text) : textResult(text);
      } catch (error) {
        return failure(error);
      }
    }
  },
  {
    name: 'list_videos',
    description: "List a channel's own uploads, including unlisted and private ones, newest first. Use get_channel_videos for analytics work.",
    category: 'uploads',
    schema: z.object({
      channel_id: channelId,
      query: z.string().optional().describe('Case-insensitive text to find in the title or description'),
      privacy_status: privacy.optional().describe('Only videos with this visibility'),
      direction: z.enum(['desc', 'asc']).default('desc').describe('desc for newest first (default), asc for oldest first'),
      max: z.number().int().min(1).max(200).default(25).describe('Videos to return. Default 25, at most 200'),
      offset: z.number().int().min(0).default(0).describe('Matching videos to skip, for paging')
    }),
    handler: async (params, context) => {
      try {
        const client = await uploadClient(context, params.channel_id);
        return textResult(JSON.stringify(await client.listUploads({
          query: params.query,
          privacyStatus: params.privacy_status,
          direction: params.direction,
          max: params.max,
          offset: params.offset
        })));
      } catch (error) {
        return failure(error);
      }
    }
  }
];
