import { open, readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Auth, google, youtube_v3, youtubeAnalytics_v2 } from 'googleapis';

type OAuth2Client = Auth.OAuth2Client;
import {
  AnalyticsParams,
  ChannelInfo,
  ComparisonResult,
  DemographicsParams,
  ListUploadsOptions,
  PublicChannelVideosParams,
  PublicChannelVideosResult,
  PublicVideo,
  QuotaExceededError,
  RateLimitError,
  RetentionParams,
  SearchResult,
  UploadMetadata,
  UploadSummary,
  VideoInfo
} from './types.js';
import {
  selectLargestThumbnailUrl,
  transformThumbnails,
  transformVideoThumbnails,
  transformSearchThumbnails,
  transformRegionRestriction
} from '../utils/transformers/thumbnails.js';
import { buildUploadResource, selectUploads, toUploadSummary } from '../utils/transformers/uploads.js';
import { resumableUpload } from './resumable-upload.js';
import { matchesDurationFormat, parseChannelInput } from '../utils/parsers/public-channel.js';

const PAGE_SIZE = 50;
const MAX_SCANNED_VIDEOS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UPLOAD_PAGES = 100;
const UPLOADS_CACHE_MS = 60 * 1000;
const VIDEO_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet&part=status';

// googleapis 128 forwards forHandle to the API but predates its type definition.
type ChannelsListParams = youtube_v3.Params$Resource$Channels$List & { forHandle?: string };

export class YouTubeClient {
  private youtube: youtube_v3.Youtube;
  private youtubeAnalytics: youtubeAnalytics_v2.Youtubeanalytics;

  private uploadsCache?: { fetchedAt: number; videos: UploadSummary[]; truncated: boolean };

  constructor(private readonly auth: OAuth2Client) {
    this.youtube = google.youtube({ version: 'v3', auth });
    this.youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });
  }

  // Comment access is channel-scoped; never use this client to reply on unrelated channels.
  async assertOwnChannel(channelId: string): Promise<void> {
    const { data } = await this.youtube.channels.list({ part: ['id'], mine: true });
    if (!data.items?.some(item => item.id === channelId)) {
      throw new Error('The authenticated YouTube channel does not match the requested channel.');
    }
  }

  async getChannelComments(channelId: string, maxResults: number, pageToken?: string) {
    await this.assertOwnChannel(channelId);
    const { data } = await this.youtube.commentThreads.list({
      part: ['snippet'], allThreadsRelatedToChannelId: channelId,
      moderationStatus: 'published', order: 'time', textFormat: 'plainText', maxResults, pageToken
    });
    const threads = (data.items ?? []).filter(item =>
      item.snippet?.channelId === channelId && item.snippet?.isPublic === true &&
      Boolean(item.id && item.snippet.videoId && item.snippet.topLevelComment?.id)
    );
    const comments = [];
    for (const thread of threads) {
      const snippet = thread.snippet!;
      const top = snippet.topLevelComment!;
      const authorChannelId = top.snippet?.authorChannelId?.value ?? null;
      let ownerAlreadyReplied: boolean | null = null;
      if (snippet.totalReplyCount === 0) {
        ownerAlreadyReplied = false;
      } else {
        try {
          ownerAlreadyReplied = await this.hasChannelReply(top.id!, channelId);
        } catch {
          // Unknown is not safe to treat as unanswered.
        }
      }
      comments.push({
        threadId: thread.id!, parentCommentId: top.id!, videoId: snippet.videoId!,
        authorChannelId, publishedAt: top.snippet?.publishedAt ?? null,
        text: top.snippet?.textDisplay ?? '',
        canReply: snippet.canReply === true && Boolean(authorChannelId) && authorChannelId !== channelId && ownerAlreadyReplied === false,
        ownerAlreadyReplied
      });
    }
    return { channelId, comments, nextPageToken: data.nextPageToken ?? null };
  }

  private async hasChannelReply(parentId: string, channelId: string): Promise<boolean> {
    let pageToken: string | undefined;
    // Full pagination is important: commentThreads replies can be only a subset.
    for (let page = 0; page < 10; page++) {
      const { data } = await this.youtube.comments.list({
        part: ['snippet'], parentId, textFormat: 'plainText', maxResults: 100, pageToken
      });
      if (data.items?.some(item => item.snippet?.authorChannelId?.value === channelId)) return true;
      if (!data.nextPageToken) return false;
      pageToken = data.nextPageToken;
    }
    throw new Error('Could not verify all existing replies; refusing to risk a duplicate.');
  }

  private readonly pendingOrAttemptedReplies = new Set<string>();

  async replyToComment(params: { channelId: string; threadId: string; parentCommentId: string; text: string; publish: boolean }) {
    const { channelId, threadId, parentCommentId, text, publish } = params;
    await this.assertOwnChannel(channelId);
    const { data } = await this.youtube.commentThreads.list({ part: ['snippet'], id: [threadId], textFormat: 'plainText' });
    const thread = data.items?.find(item => item.id === threadId);
    const snippet = thread?.snippet;
    if (!snippet || snippet.channelId !== channelId || !snippet.videoId ||
        snippet.isPublic !== true || snippet.canReply !== true ||
        snippet.topLevelComment?.id !== parentCommentId) {
      throw new Error('Comment thread is not a publicly replyable top-level comment on the authenticated channel.');
    }
    const authorId = snippet.topLevelComment.snippet?.authorChannelId?.value;
    if (!authorId || authorId === channelId) throw new Error('Refusing to reply to the channel’s own or unidentified comment.');
    if (this.pendingOrAttemptedReplies.has(parentCommentId)) {
      throw new Error('A reply was already attempted in this process. Re-list and verify before attempting again.');
    }
    if (await this.hasChannelReply(parentCommentId, channelId)) throw new Error('The channel has already replied to this comment.');
    if (!publish) return { dryRun: true, channelId, threadId, parentCommentId, text };

    // Set synchronously before the write, so concurrent calls cannot both send.
    if (this.pendingOrAttemptedReplies.has(parentCommentId)) throw new Error('A reply was already attempted; re-list before another attempt.');
    this.pendingOrAttemptedReplies.add(parentCommentId);
    try {
      const { data: reply } = await this.youtube.comments.insert({
        part: ['snippet'], requestBody: { snippet: { parentId: parentCommentId, textOriginal: text } }
      }, { retry: false });
      if (!reply.id) throw new Error('No reply ID returned.');
      return { dryRun: false, channelId, threadId, parentCommentId, replyId: reply.id };
    } catch {
      // Insert is not idempotent. Never retry an uncertain result automatically.
      throw new Error('Reply submission failed or its outcome is uncertain. Re-list the thread and check for an existing reply before any retry.');
    }
  }

  // YouTube Data API methods
  // Writes below are never retried: repeating an insert could duplicate it.
  async uploadVideo(filePath: string, video: UploadMetadata, signal?: AbortSignal): Promise<{ id: string }> {
    const file = await open(filePath, 'r');
    try {
      const uploaded = await resumableUpload({
        auth: this.auth, url: VIDEO_UPLOAD_URL, metadata: buildUploadResource(video), file, signal
      });
      if (!uploaded?.id) throw new Error('YouTube returned no video ID. Check list_videos before uploading again. New uploads can take a few minutes to appear there.');
      return { id: uploaded.id };
    } finally {
      this.uploadsCache = undefined;
      await file.close();
    }
  }

  async getVideoStatus(videoId: string): Promise<youtube_v3.Schema$VideoStatus> {
    const { data } = await this.youtube.videos.list({ part: ['status'], id: [videoId] });
    const status = data.items?.[0]?.status;
    if (!status) throw new Error(`Video ${videoId} was not found.`);
    return status;
  }

  async updateVideoStatus(videoId: string, status: youtube_v3.Schema$VideoStatus): Promise<void> {
    try {
      await this.youtube.videos.update({ part: ['status'], requestBody: { id: videoId, status } }, { retry: false });
    } finally {
      this.uploadsCache = undefined;
    }
  }

  async addToPlaylist(playlistId: string, videoId: string): Promise<void> {
    await this.youtube.playlistItems.insert({
      part: ['snippet'],
      requestBody: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } }
    }, { retry: false });
  }

  async addSubtitles(videoId: string, filePath: string, language: string): Promise<void> {
    const body = Readable.from([await readFile(filePath)]);
    await this.youtube.captions.insert({
      part: ['snippet'],
      requestBody: { snippet: { videoId, language, name: `Subtitles (${language})` } },
      media: { body }
    }, { retry: false });
  }

  async setThumbnail(videoId: string, filePath: string): Promise<void> {
    const body = Readable.from([await readFile(filePath)]);
    await this.youtube.thumbnails.set({ videoId, media: { body } }, { retry: false });
  }

  async listUploads(options: ListUploadsOptions) {
    if (!this.uploadsCache || Date.now() - this.uploadsCache.fetchedAt >= UPLOADS_CACHE_MS) {
      this.uploadsCache = await this.fetchUploads();
    }
    const { videos, truncated } = this.uploadsCache;
    return { ...selectUploads(videos, options), truncated };
  }

  private async fetchUploads() {
    const fetchedAt = Date.now();
    const { data: channels } = await this.youtube.channels.list({ part: ['contentDetails'], mine: true });
    const playlistId = channels.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!playlistId) throw new Error('The uploads playlist was not found for this channel.');

    const videos: UploadSummary[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_UPLOAD_PAGES; page++) {
      const { data }: { data: youtube_v3.Schema$PlaylistItemListResponse } = await this.youtube.playlistItems.list({
        part: ['snippet', 'contentDetails', 'status'], playlistId, maxResults: PAGE_SIZE, pageToken
      }).catch(error => {
        // YouTube can answer 404 for the uploads playlist of a channel with no uploads.
        if (!pageToken && Number(error.code) === 404) return { data: {} };
        throw error;
      });
      videos.push(...(data.items ?? []).flatMap(item => toUploadSummary(item) ?? []));
      pageToken = data.nextPageToken ?? undefined;
      if (!pageToken) return { fetchedAt, videos, truncated: false };
    }
    return { fetchedAt, videos, truncated: true };
  }

  async getChannelInfo(): Promise<ChannelInfo> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtube.channels.list({
          part: ['snippet', 'statistics'],
          mine: true
        });
      });

      if (!response.data.items || response.data.items.length === 0) {
        throw new Error('No channel found for the authenticated user');
      }

      const channel = response.data.items[0];
      return {
        id: channel.id!,
        snippet: {
          title: channel.snippet!.title!,
          description: channel.snippet!.description!,
          customUrl: channel.snippet!.customUrl || undefined,
          publishedAt: channel.snippet!.publishedAt!,
          thumbnails: transformThumbnails(channel.snippet!.thumbnails!),
          country: channel.snippet!.country || undefined
        },
        statistics: {
          viewCount: channel.statistics!.viewCount!,
          subscriberCount: channel.statistics!.subscriberCount!,
          hiddenSubscriberCount: channel.statistics!.hiddenSubscriberCount!,
          videoCount: channel.statistics!.videoCount!
        }
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async searchVideos(query: string, maxResults: number = 25): Promise<SearchResult[]> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtube.search.list({
          part: ['snippet'],
          q: query,
          type: ['video'],
          maxResults,
          order: 'relevance'
        });
      });

      return response.data.items?.map(item => ({
        kind: item.kind!,
        etag: item.etag!,
        id: {
          kind: item.id!.kind!,
          videoId: item.id!.videoId || undefined,
          channelId: item.id!.channelId || undefined,
          playlistId: item.id!.playlistId || undefined
        },
        snippet: {
          publishedAt: item.snippet!.publishedAt!,
          channelId: item.snippet!.channelId!,
          title: item.snippet!.title!,
          description: item.snippet!.description!,
          thumbnails: transformSearchThumbnails(item.snippet!.thumbnails!),
          channelTitle: item.snippet!.channelTitle!,
          liveBroadcastContent: item.snippet!.liveBroadcastContent!,
          publishTime: item.snippet!.publishedAt!
        }
      })) || [];
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async getVideoDetails(videoId: string): Promise<VideoInfo> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtube.videos.list({
          part: ['snippet', 'statistics', 'contentDetails'],
          id: [videoId]
        });
      });

      if (!response.data.items || response.data.items.length === 0) {
        throw new Error(`Video not found: ${videoId}`);
      }

      const video = response.data.items[0];
      return {
        id: video.id!,
        snippet: {
          publishedAt: video.snippet!.publishedAt!,
          channelId: video.snippet!.channelId!,
          title: video.snippet!.title!,
          description: video.snippet!.description!,
          thumbnails: transformVideoThumbnails(video.snippet!.thumbnails!),
          channelTitle: video.snippet!.channelTitle!,
          tags: video.snippet!.tags || undefined,
          categoryId: video.snippet!.categoryId!,
          liveBroadcastContent: video.snippet!.liveBroadcastContent!,
          defaultLanguage: video.snippet!.defaultLanguage || undefined,
          defaultAudioLanguage: video.snippet!.defaultAudioLanguage || undefined
        },
        statistics: {
          viewCount: video.statistics!.viewCount!,
          likeCount: video.statistics!.likeCount!,
          favoriteCount: video.statistics!.favoriteCount!,
          commentCount: video.statistics!.commentCount!
        },
        contentDetails: {
          duration: video.contentDetails!.duration!,
          dimension: video.contentDetails!.dimension!,
          definition: video.contentDetails!.definition!,
          caption: video.contentDetails!.caption!,
          licensedContent: video.contentDetails!.licensedContent!,
          regionRestriction: transformRegionRestriction(video.contentDetails!.regionRestriction)
        }
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async getChannelVideos(maxResults: number = 50): Promise<SearchResult[]> {
    try {
      // First get the channel info to get the channel ID
      const channelInfo = await this.getChannelInfo();
      
      const response = await this.withRetry(async () => {
        return await this.youtube.search.list({
          part: ['snippet'],
          channelId: channelInfo.id,
          type: ['video'],
          maxResults,
          order: 'date'
        });
      });

      return response.data.items?.map(item => ({
        kind: item.kind!,
        etag: item.etag!,
        id: {
          kind: item.id!.kind!,
          videoId: item.id!.videoId || undefined,
          channelId: item.id!.channelId || undefined,
          playlistId: item.id!.playlistId || undefined
        },
        snippet: {
          publishedAt: item.snippet!.publishedAt!,
          channelId: item.snippet!.channelId!,
          title: item.snippet!.title!,
          description: item.snippet!.description!,
          thumbnails: transformSearchThumbnails(item.snippet!.thumbnails!),
          channelTitle: item.snippet!.channelTitle!,
          liveBroadcastContent: item.snippet!.liveBroadcastContent!,
          publishTime: item.snippet!.publishedAt!
        }
      })) || [];
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async searchChannelVideos(params: {
    query?: string;
    startDate?: string;
    endDate?: string;
    maxResults?: number;
  }): Promise<SearchResult[]> {
    try {
      const { query, startDate, endDate, maxResults = 25 } = params;
      
      // First get the channel info to get the channel ID
      const channelInfo = await this.getChannelInfo();
      
      // Convert dates to RFC 3339 format if provided
      let publishedAfter: string | undefined;
      let publishedBefore: string | undefined;
      
      if (startDate) {
        publishedAfter = new Date(startDate + 'T00:00:00Z').toISOString();
      }
      
      if (endDate) {
        publishedBefore = new Date(endDate + 'T23:59:59Z').toISOString();
      }

      const response = await this.withRetry(async () => {
        return await this.youtube.search.list({
          part: ['snippet'],
          channelId: channelInfo.id,
          type: ['video'],
          maxResults,
          order: 'date',
          q: query,
          publishedAfter,
          publishedBefore
        });
      });

      return response.data.items?.map(item => ({
        kind: item.kind!,
        etag: item.etag!,
        id: {
          kind: item.id!.kind!,
          videoId: item.id!.videoId || undefined,
          channelId: item.id!.channelId || undefined,
          playlistId: item.id!.playlistId || undefined
        },
        snippet: {
          publishedAt: item.snippet!.publishedAt!,
          channelId: item.snippet!.channelId!,
          title: item.snippet!.title!,
          description: item.snippet!.description!,
          thumbnails: transformSearchThumbnails(item.snippet!.thumbnails!),
          channelTitle: item.snippet!.channelTitle!,
          liveBroadcastContent: item.snippet!.liveBroadcastContent!,
          publishTime: item.snippet!.publishedAt!
        }
      })) || [];
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  // Public channel research
  async getPublicChannelVideos(params: PublicChannelVideosParams): Promise<PublicChannelVideosResult> {
    const channelRef = parseChannelInput(params.channel);

    try {
      const now = Date.now();
      const windowStart = now - params.days * DAY_MS;

      const channelParams: ChannelsListParams = {
        part: ['snippet', 'statistics', 'contentDetails'],
        ...('id' in channelRef ? { id: [channelRef.id] } : { forHandle: channelRef.handle })
      };
      const channelResponse = await this.withRetry(() => this.youtube.channels.list(channelParams));
      const channel = channelResponse.data.items?.[0];
      if (!channel) {
        throw new Error(`No public YouTube channel found for "${params.channel}"`);
      }

      const uploadsPlaylistId = channel.contentDetails?.relatedPlaylists?.uploads;
      const uploads = uploadsPlaylistId
        ? await this.scanUploads(uploadsPlaylistId, windowStart)
        : { videoIds: [], capped: false, lastPublishedAt: undefined };

      const videos = (await this.listPublicVideos(uploads.videoIds))
        .filter(video => Date.parse(video.publishedAt) >= windowStart)
        .filter(video => matchesDurationFormat(video.duration, params.format));

      const byDate = (a: PublicVideo, b: PublicVideo) =>
        Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      // Videos without a view count sort last.
      const byViews = (a: PublicVideo, b: PublicVideo) =>
        Number(b.viewCount ?? -1) - Number(a.viewCount ?? -1) || byDate(a, b);
      videos.sort(params.sortBy === 'date' ? byDate : byViews);

      const coveredFrom = uploads.capped && uploads.lastPublishedAt !== undefined
        ? Math.max(windowStart, uploads.lastPublishedAt)
        : windowStart;

      return {
        channel: {
          id: channel.id!,
          title: channel.snippet?.title ?? '',
          subscriberCount: channel.statistics?.subscriberCount ?? undefined,
          hiddenSubscriberCount: channel.statistics?.hiddenSubscriberCount ?? false
        },
        dateRange: {
          from: new Date(coveredFrom).toISOString(),
          to: new Date(now).toISOString()
        },
        days: params.days,
        format: params.format,
        sortBy: params.sortBy,
        incomplete: uploads.capped,
        scannedCount: uploads.videoIds.length,
        matchedCount: videos.length,
        videos: videos.slice(0, params.maxResults)
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  /** Pages through an uploads playlist (newest first) until the window or the scan cap is passed. */
  private async scanUploads(playlistId: string, windowStart: number) {
    const videoIds = new Set<string>();
    let lastPublishedAt: number | undefined;
    let pageToken: string | undefined;

    do {
      let page: youtube_v3.Schema$PlaylistItemListResponse;
      try {
        const response = await this.withRetry(() => this.youtube.playlistItems.list({
          part: ['contentDetails'],
          playlistId,
          maxResults: PAGE_SIZE,
          pageToken
        }));
        page = response.data;
      } catch (error: any) {
        // YouTube can answer 404 for the uploads playlist of a channel with no public uploads.
        if (!pageToken && Number(error.code) === 404) break;
        throw error;
      }

      const publishTimes: number[] = [];
      let truncated = false;
      for (const item of page.items ?? []) {
        const videoId = item.contentDetails?.videoId;
        if (!videoId) continue;
        if (videoIds.size >= MAX_SCANNED_VIDEOS) {
          truncated = true;
          break;
        }
        videoIds.add(videoId);
        // Absent for private or deleted videos, which says nothing about the window.
        if (item.contentDetails?.videoPublishedAt) {
          lastPublishedAt = Date.parse(item.contentDetails.videoPublishedAt);
          publishTimes.push(lastPublishedAt);
        }
      }

      if (publishTimes.length > 0 && publishTimes.every(time => time < windowStart)) break;

      pageToken = page.nextPageToken ?? undefined;
      if (truncated || (pageToken && videoIds.size >= MAX_SCANNED_VIDEOS)) {
        return { videoIds: [...videoIds], capped: true, lastPublishedAt };
      }
    } while (pageToken);

    return { videoIds: [...videoIds], capped: false, lastPublishedAt };
  }

  /** Fetches video details in batches, leaving out upcoming and currently live streams. */
  private async listPublicVideos(videoIds: string[]): Promise<PublicVideo[]> {
    const videos: PublicVideo[] = [];

    for (let i = 0; i < videoIds.length; i += PAGE_SIZE) {
      const response = await this.withRetry(() => this.youtube.videos.list({
        part: ['snippet', 'statistics', 'contentDetails', 'liveStreamingDetails'],
        id: videoIds.slice(i, i + PAGE_SIZE)
      }));

      for (const video of response.data.items ?? []) {
        const { snippet, statistics, contentDetails } = video;
        if (!video.id || !snippet?.publishedAt) continue;
        if ((snippet.liveBroadcastContent ?? 'none') !== 'none') continue;

        videos.push({
          id: video.id,
          url: `https://www.youtube.com/watch?v=${video.id}`,
          title: snippet.title ?? '',
          description: snippet.description ?? '',
          tags: snippet.tags ?? [],
          publishedAt: snippet.publishedAt,
          duration: contentDetails?.duration ?? undefined,
          wasLivestream: Boolean(video.liveStreamingDetails),
          thumbnailUrl: selectLargestThumbnailUrl(snippet.thumbnails),
          viewCount: statistics?.viewCount ?? undefined,
          likeCount: statistics?.likeCount ?? undefined,
          commentCount: statistics?.commentCount ?? undefined
        });
      }
    }

    return videos;
  }

  // YouTube Analytics API methods
  async getChannelAnalytics(params: AnalyticsParams): Promise<any> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtubeAnalytics.reports.query({
          startDate: params.startDate,
          endDate: params.endDate,
          metrics: params.metrics.join(','),
          dimensions: params.dimensions?.join(','),
          filters: params.filters,
          maxResults: params.maxResults,
          sort: params.sort,
          ids: 'channel==MINE'
        });
      });

      return {
        columnHeaders: response.data.columnHeaders,
        rows: response.data.rows,
        kind: response.data.kind
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async getVideoAnalytics(videoId: string, params: AnalyticsParams): Promise<any> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtubeAnalytics.reports.query({
          startDate: params.startDate,
          endDate: params.endDate,
          metrics: params.metrics.join(','),
          dimensions: params.dimensions?.join(','),
          filters: `video==${videoId}`,
          maxResults: params.maxResults,
          sort: params.sort,
          ids: 'channel==MINE'
        });
      });

      return {
        videoId,
        columnHeaders: response.data.columnHeaders,
        rows: response.data.rows,
        kind: response.data.kind
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  // Channel Health Check methods
  async getChannelOverview(params: { startDate: string; endDate: string }): Promise<any> {
    try {
      const response = await this.withRetry(async () => {
        return await this.youtubeAnalytics.reports.query({
          startDate: params.startDate,
          endDate: params.endDate,
          metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost',
          // No dimension: one totals row, so averages come from YouTube itself
          ids: 'channel==MINE'
        });
      });

      return {
        columnHeaders: response.data.columnHeaders,
        rows: response.data.rows,
        kind: response.data.kind,
        period: `${params.startDate} to ${params.endDate}`
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  async getComparisonMetrics(params: {
    metrics: string[];
    period1Start: string;
    period1End: string;
    period2Start: string;
    period2End: string;
  }): Promise<ComparisonResult<any>> {
    try {
      // Validate required parameters
      if (!params.metrics || !Array.isArray(params.metrics)) {
        throw new Error("metrics parameter is required and must be an array");
      }

      const [period1, period2] = await Promise.all([
        this.withRetry(async () => {
          return await this.youtubeAnalytics.reports.query({
            startDate: params.period1Start,
            endDate: params.period1End,
            metrics: params.metrics.join(','),
            ids: 'channel==MINE'
          });
        }),
        this.withRetry(async () => {
          return await this.youtubeAnalytics.reports.query({
            startDate: params.period2Start,
            endDate: params.period2End,
            metrics: params.metrics.join(','),
            ids: 'channel==MINE'
          });
        })
      ]);

      // Calculate percentage change for each metric
      const period1Data = period1.data;
      const period2Data = period2.data;
      
      let changePercent = 0;
      if (period1Data.rows && period2Data.rows && 
          period1Data.rows.length > 0 && period2Data.rows.length > 0) {
        // Simple comparison of first metric if available
        const period1Value = Number(period1Data.rows[0][0]) || 0;
        const period2Value = Number(period2Data.rows[0][0]) || 0;
        
        if (period1Value > 0) {
          changePercent = ((period2Value - period1Value) / period1Value) * 100;
        }
      }

      return {
        period1: {
          data: period1Data,
          period: `${params.period1Start} to ${params.period1End}`
        },
        period2: {
          data: period2Data,
          period: `${params.period2Start} to ${params.period2End}`
        },
        changePercent: Math.round(changePercent * 100) / 100
      };
    } catch (error) {
      this.handleApiError(error);
      throw error;
    }
  }

  // Demographics and Discovery methods
  async getDemographics(params: DemographicsParams): Promise<any> {
    const filters = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['viewerPercentage'],
      dimensions: ['ageGroup', 'gender'],
      filters,
      sort: 'gender,ageGroup'
    });
  }

  async getGeographicDistribution(params: DemographicsParams): Promise<any> {
    const filters = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['views', 'estimatedMinutesWatched', 'averageViewDuration'],
      dimensions: ['country'],
      filters,
      sort: '-views',
      maxResults: 50
    });
  }

  async getSubscriberAnalytics(params: DemographicsParams): Promise<any> {
    const filters = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['views', 'estimatedMinutesWatched', 'averageViewDuration'],
      dimensions: ['subscribedStatus'],
      filters
    });
  }

  async getTrafficSources(params: DemographicsParams): Promise<any> {
    const filters = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['views', 'estimatedMinutesWatched'],
      dimensions: ['insightTrafficSourceType'],
      filters,
      sort: '-views'
    });
  }

  async getSearchTerms(params: DemographicsParams & { videoId: string }): Promise<any> {
    return this.getChannelAnalytics({
      ...params,
      metrics: ['views'],
      dimensions: ['insightTrafficSourceDetail'],
      filters: `video==${params.videoId};insightTrafficSourceType==YT_SEARCH`,
      sort: '-views',
      maxResults: 25
    });
  }

  async getDeviceTypeAnalytics(params: DemographicsParams): Promise<any> {
    const filters = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['views', 'estimatedMinutesWatched', 'averageViewDuration'],
      dimensions: ['deviceType', 'operatingSystem'],
      filters,
      sort: '-views'
    });
  }

  async getOptimalPostingTime(params: { startDate: string; endDate: string }): Promise<any> {
    // YouTube Analytics API v2 doesn't support hour dimension
    // so this only supports day-of-week analysis
    return await this.getChannelAnalytics({
      ...params,
      metrics: ['views', 'estimatedMinutesWatched', 'subscribersGained'],
      dimensions: ['day'],
      sort: 'day'
    });
  }



  // Content Performance Analytics methods
  async getAudienceRetention(params: RetentionParams): Promise<any> {
    return this.getVideoAnalytics(params.videoId, {
      ...params,
      metrics: ['audienceWatchRatio', 'relativeRetentionPerformance'],
      dimensions: ['elapsedVideoTimeRatio'],
      sort: 'elapsedVideoTimeRatio'
    });
  }

  async getWatchTimeMetrics(params: DemographicsParams): Promise<any> {
    // For video-specific analysis, use only supported metrics and dimensions
    if (params.videoId) {
      return this.getVideoAnalytics(params.videoId, {
        ...params,
        metrics: ['estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'views'],
        dimensions: ['day'],
        sort: 'day'
      });
    } else {
      // For channel-wide analysis
      return this.getChannelAnalytics({
        ...params,
        metrics: ['estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'views'],
        dimensions: ['day'],
        sort: 'day',
        maxResults: 100
      });
    }
  }

  async getPlaylistPerformance(params: DemographicsParams & { playlistId?: string }): Promise<any> {
    const filters = params.playlistId ? `playlist==${params.playlistId}` : undefined;
    
    return this.getChannelAnalytics({
      ...params,
      metrics: ['playlistStarts', 'viewsPerPlaylistStart', 'averageTimeInPlaylist'],
      dimensions: ['playlist'],
      filters,
      sort: '-playlistStarts',
      maxResults: 20
    });
  }

  async getViewerSessionTime(params: AnalyticsParams): Promise<any> {
    return this.getChannelAnalytics({
      ...params,
      metrics: ['estimatedMinutesWatched', 'averageViewDuration'],
      dimensions: ['day'],
      sort: 'day'
    });
  }

  // Engagement Analytics methods
  async getEngagementMetrics(params: { videoId?: string; startDate: string; endDate: string }): Promise<any> {
    const filter = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['likes', 'dislikes', 'comments', 'shares', 'subscribersGained', 'subscribersLost', 'views'],
      dimensions: ['day'],
      filters: filter,
      sort: 'day'
    });
  }

  async getSharingAnalytics(params: { videoId?: string; startDate: string; endDate: string }): Promise<any> {
    const filter = params.videoId ? `video==${params.videoId}` : undefined;
    return this.getChannelAnalytics({
      ...params,
      metrics: ['shares'],
      dimensions: ['sharingService'],
      filters: filter,
      sort: '-shares'
    });
  }

  async getCardEndScreenPerformance(params: { videoId: string; startDate: string; endDate: string }): Promise<any> {
    return this.getChannelAnalytics({
      ...params,
      metrics: ['cardImpressions', 'cardClicks', 'cardClickRate'],
      dimensions: ['video'],
      filters: `video==${params.videoId}`,
      sort: 'video'
    });
  }

  // Utility methods
  private async withRetry<T>(fn: () => Promise<T>, maxRetries: number = 3): Promise<T> {
    for (let i = 0; i < maxRetries; i++) {
      try {
        return await fn();
      } catch (error: any) {
        if (i === maxRetries - 1) {
          throw error;
        }

        // Check if it's a rate limit error
        if (error.code === 429 || error.message?.includes('quotaExceeded')) {
          const delay = Math.pow(2, i) * 1000; // Exponential backoff
          console.error(`Rate limited, retrying in ${delay}ms...`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        throw error;
      }
    }
    throw new Error('Max retries exceeded');
  }

  private handleApiError(error: any): void {
    if (error.code === 403) {
      if (error.message?.includes('quotaExceeded')) {
        throw new QuotaExceededError('Daily quota exceeded');
      }
      if (error.message?.includes('userRateLimitExceeded')) {
        throw new RateLimitError('User rate limit exceeded');
      }
    }
    
    if (error.code === 429) {
      throw new RateLimitError('Rate limit exceeded');
    }

    if (error.code === 401) {
      throw new Error('Authentication failed. Please re-authenticate.');
    }

    // Log the error for debugging
    console.error('YouTube API Error:', {
      code: error.code,
      message: error.message,
      errors: error.errors
    });
  }

}