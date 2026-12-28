export interface AnalyticsParams {
  startDate: string;
  endDate: string;
  metrics: string[];
  dimensions?: string[];
  filters?: string;
  maxResults?: number;
  sort?: string;
}

export interface VideoAnalyticsParams extends AnalyticsParams {
  videoId: string;
}

export interface ChannelInfo {
  id: string;
  snippet: {
    title: string;
    description: string;
    customUrl?: string;
    publishedAt: string;
    thumbnails: {
      default?: { url: string };
      medium?: { url: string };
      high?: { url: string };
    };
    country?: string;
  };
  statistics: {
    viewCount: string;
    subscriberCount: string;
    hiddenSubscriberCount: boolean;
    videoCount: string;
  };
}

export interface VideoInfo {
  id: string;
  snippet: {
    publishedAt: string;
    channelId: string;
    title: string;
    description: string;
    thumbnails: {
      default?: { url: string };
      medium?: { url: string };
      high?: { url: string };
      standard?: { url: string };
      maxres?: { url: string };
    };
    channelTitle: string;
    tags?: string[];
    categoryId: string;
    liveBroadcastContent: string;
    defaultLanguage?: string;
    defaultAudioLanguage?: string;
  };
  statistics: {
    viewCount: string;
    likeCount: string;
    favoriteCount: string;
    commentCount: string;
  };
  contentDetails: {
    duration: string;
    dimension: string;
    definition: string;
    caption: string;
    licensedContent: boolean;
    regionRestriction?: {
      allowed?: string[];
      blocked?: string[];
    };
  };
}

export interface SearchResult {
  kind: string;
  etag: string;
  id: {
    kind: string;
    videoId?: string;
    channelId?: string;
    playlistId?: string;
  };
  snippet: {
    publishedAt: string;
    channelId: string;
    title: string;
    description: string;
    thumbnails: {
      default?: { url: string };
      medium?: { url: string };
      high?: { url: string };
    };
    channelTitle: string;
    liveBroadcastContent: string;
    publishTime: string;
  };
}

// YouTube API Error types
export class QuotaExceededError extends Error {
  constructor(quotaType: string) {
    super(`YouTube API quota exceeded: ${quotaType}`);
    this.name = 'QuotaExceededError';
  }
}

export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
  }
}

// Channel Health Check types
export interface ChannelOverviewMetrics {
  views: number;
  estimatedMinutesWatched: number;
  averageViewDuration: number;
  subscribersGained: number;
  subscribersLost: number;
}

export interface ComparisonResult<T> {
  period1: T;
  period2: T;
  changePercent: number;
}

export interface ChannelHealthData {
  date: string;
  metrics: ChannelOverviewMetrics;
}

// Demographics and Discovery types
export interface DemographicsParams extends AnalyticsParams {
  videoId?: string;
}

export interface DemographicsData {
  ageGroup: string;
  gender: string;
  viewerPercentage: number;
}

export interface GeographicData {
  country: string;
  views: number;
  estimatedMinutesWatched: number;
  averageViewDuration: number;
}

export interface TrafficSourceData {
  sourceType: string;
  views: number;
  estimatedMinutesWatched: number;
}

// Content Performance Analytics types
export interface RetentionParams extends AnalyticsParams {
  videoId: string;
}

export interface RetentionPoint {
  elapsedVideoTimeRatio: number;
  audienceWatchRatio: number;
  relativeRetentionPerformance?: number;
}

export interface RetentionDropOff {
  timePercent: number;
  dropAmount: number;
  severity: 'critical' | 'warning';
}

// Watch time metrics types
export interface WatchTimeMetrics {
  estimatedMinutesWatched: number;
  averageViewDuration: number;
  averageViewPercentage: number;
}

// Playlist performance types
export interface PlaylistPerformance {
  playlistId?: string;
  playlistStarts: number;
  viewsPerPlaylistStart: number;
  averageTimeInPlaylist: number;
}

// Public channel research types
export type PublicVideoFormat = 'all' | 'over_3_min' | '3_min_or_less';
export type PublicVideoSort = 'views' | 'date';

export interface PublicChannelVideosParams {
  channel: string;
  days: number;
  format: PublicVideoFormat;
  sortBy: PublicVideoSort;
  maxResults: number;
}

/** Optional fields are ones YouTube did not return; they are never defaulted to 0. */
export interface PublicVideo {
  id: string;
  url: string;
  title: string;
  description: string;
  tags: string[];
  publishedAt: string;
  /** ISO 8601 duration exactly as returned by YouTube, e.g. "PT4M13S" */
  duration?: string;
  wasLivestream: boolean;
  thumbnailUrl?: string;
  viewCount?: string;
  likeCount?: string;
  commentCount?: string;
}

export interface PublicChannelVideosResult {
  channel: {
    id: string;
    title: string;
    subscriberCount?: string;
    hiddenSubscriberCount: boolean;
  };
  /** ISO timestamps. `from` is later than requested when the scan cap cut the window short. */
  dateRange: { from: string; to: string };
  days: number;
  format: PublicVideoFormat;
  sortBy: PublicVideoSort;
  /** True when the 500-video scan cap was hit before reaching the start of the window. */
  incomplete: boolean;
  scannedCount: number;
  /** Videos that passed every filter, before maxResults was applied. */
  matchedCount: number;
  videos: PublicVideo[];
}

export type PrivacyStatus = 'public' | 'unlisted' | 'private';

export interface UploadMetadata {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  language?: string;
  privacyStatus: PrivacyStatus;
  publishAt?: string;
  madeForKids: boolean;
  containsSyntheticMedia?: boolean;
}

/** Undefined means leave the current value unchanged. */
export interface StatusChanges {
  publishAt?: string;
  privacyStatus?: PrivacyStatus;
  madeForKids?: boolean;
  containsSyntheticMedia?: boolean;
}

export interface UploadSummary {
  id: string;
  title: string;
  description: string;
  published_at: string;
  privacy_status: string;
  thumbnail_url: string;
}

export interface ListUploadsOptions {
  query?: string;
  privacyStatus?: PrivacyStatus;
  direction: 'asc' | 'desc';
  max: number;
  offset: number;
}
