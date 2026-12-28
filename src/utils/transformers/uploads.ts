import type { youtube_v3 } from 'googleapis';
import type { ListUploadsOptions, StatusChanges, UploadMetadata, UploadSummary } from '../../youtube/types.js';

export function parseTags(raw: string): string[] {
  return raw.split(',').map(tag => tag.trim()).filter(Boolean);
}

export function buildUploadResource(video: UploadMetadata): youtube_v3.Schema$Video {
  return {
    snippet: {
      title: video.title,
      description: video.description,
      tags: video.tags,
      categoryId: video.categoryId,
      ...(video.language && { defaultLanguage: video.language, defaultAudioLanguage: video.language })
    },
    status: {
      // YouTube only accepts a publish time on a private video.
      privacyStatus: video.publishAt ? 'private' : video.privacyStatus,
      selfDeclaredMadeForKids: video.madeForKids,
      ...(video.publishAt && { publishAt: video.publishAt }),
      ...(video.containsSyntheticMedia !== undefined && { containsSyntheticMedia: video.containsSyntheticMedia })
    }
  };
}

/**
 * videos.update replaces the whole status part and resets anything missing, so current values are
 * carried over. containsSyntheticMedia is sent only when the caller sets it, so that an unrelated
 * update does not overwrite a disclosure changed since the read.
 */
export function buildStatusUpdate(
  current: youtube_v3.Schema$VideoStatus,
  changes: StatusChanges
): youtube_v3.Schema$VideoStatus {
  if (changes.publishAt) {
    if (current.privacyStatus === 'public') {
      throw new Error('Video is already public; scheduling would unpublish it.');
    }
    if (changes.privacyStatus && changes.privacyStatus !== 'private') {
      throw new Error('publish_at requires privacy_status private.');
    }
  }
  const privacyStatus = changes.publishAt ? 'private' : changes.privacyStatus ?? current.privacyStatus;
  const publishAt = changes.publishAt ?? current.publishAt;
  return {
    privacyStatus,
    ...(privacyStatus === 'private' && publishAt && { publishAt }),
    license: current.license,
    embeddable: current.embeddable ?? false,
    publicStatsViewable: current.publicStatsViewable ?? false,
    selfDeclaredMadeForKids: changes.madeForKids ?? current.selfDeclaredMadeForKids ?? false,
    ...(changes.containsSyntheticMedia !== undefined && { containsSyntheticMedia: changes.containsSyntheticMedia })
  };
}

export function toUploadSummary(item: youtube_v3.Schema$PlaylistItem): UploadSummary | undefined {
  const id = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
  if (!id) return undefined;
  const thumbnails = item.snippet?.thumbnails;
  return {
    id,
    title: item.snippet?.title ?? '',
    description: item.snippet?.description ?? '',
    published_at: item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || '',
    privacy_status: item.status?.privacyStatus ?? '',
    thumbnail_url: thumbnails?.medium?.url || thumbnails?.default?.url || thumbnails?.high?.url || ''
  };
}

export function selectUploads(uploads: UploadSummary[], options: ListUploadsOptions) {
  const query = options.query?.trim().toLowerCase();
  const sign = options.direction === 'asc' ? 1 : -1;
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const matched = uploads
    .filter(video => !options.privacyStatus || video.privacy_status === options.privacyStatus)
    .filter(video => !query || video.title.toLowerCase().includes(query) || video.description.toLowerCase().includes(query))
    .sort((a, b) => sign * (compare(a.published_at, b.published_at) || compare(a.id, b.id)));
  return {
    videos: matched.slice(options.offset, options.offset + options.max),
    total_matched: matched.length,
    offset: options.offset,
    max: options.max
  };
}
