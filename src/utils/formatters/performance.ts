import { RetentionPoint, RetentionMetrics, calculateRetentionMetrics, parseRetentionData, formatPercentage } from '../transformers/statistics.js';
import { ParsedAnalytics } from '../transformers/analytics.js';

export const NO_RETENTION_DATA = "No retention data available for the specified video and period.";

/**
 * Points of retention lost in the first 15% of a video before it is flagged.
 * Long videos normally lose a lot of viewers early, and short ones far fewer,
 * so each has a threshold above its typical drop.
 */
const EARLY_DROP_THRESHOLD = 60;
const SHORT_VIDEO_EARLY_DROP_THRESHOLD = 35;

export type RetentionRating = 'above' | 'typical' | 'below' | 'unknown';

export interface DropOffPoint {
  timePercent: number;
  dropAmount: number;
  severity: 'critical' | 'warning';
}

export interface CriticalMoment {
  type: 'hook_problem' | 'expectation_mismatch';
  description: string;
  timeRange: string;
}

export interface RetentionAnalysis {
  metrics: RetentionMetrics;
  retentionData: RetentionPoint[];
  criticalMoments: CriticalMoment[];
  /** See averageRelativeRetention */
  relativeRetention?: number;
  performanceRating: RetentionRating;
}

export function analyzeAudienceRetention(data: ParsedAnalytics, isShortVideo: boolean = false): RetentionAnalysis {
  if (!data.rows || data.rows.length === 0) {
    return {
      metrics: { averageRetention: 0, startRetention: 0, endRetention: 0, totalDrop: 0 },
      retentionData: [],
      criticalMoments: [],
      performanceRating: 'unknown'
    };
  }

  const retentionData = parseRetentionData(data.rows);
  const metrics = calculateRetentionMetrics(retentionData);
  const criticalMoments = findCriticalMoments(retentionData, isShortVideo);
  const relativeRetention = averageRelativeRetention(data.rows);
  const performanceRating = evaluateRetentionPerformance(relativeRetention);

  return {
    metrics,
    retentionData,
    criticalMoments,
    relativeRetention,
    performanceRating
  };
}

export function findCriticalMoments(retentionData: RetentionPoint[], isShortVideo: boolean = false): CriticalMoment[] {
  const moments: CriticalMoment[] = [];
  
  if (retentionData.length === 0) return moments;

  const firstRetention = retentionData[0]?.retentionPercent || 0;
  
  // timePercent is a share of the video's length, not seconds
  // Hook problem detection
  const earlyDropThreshold = isShortVideo ? SHORT_VIDEO_EARLY_DROP_THRESHOLD : EARLY_DROP_THRESHOLD;
  const firstFifteenPercent = retentionData.find(point => point.timePercent >= 15);
  if (firstFifteenPercent && (firstRetention - firstFifteenPercent.retentionPercent) >= earlyDropThreshold) {
    moments.push({
      type: 'hook_problem',
      description: `Retention falls ${earlyDropThreshold} points or more in the first 15% of the video`,
      timeRange: '0-15% of video'
    });
  }
  
  // Expectation mismatch detection
  const thirtyToSixtyPercent = retentionData.filter(point => point.timePercent >= 30 && point.timePercent <= 60);
  if (thirtyToSixtyPercent.length > 0) {
    // Total drop across the section. YouTube returns about 100 points per video,
    // so the drop between neighboring points is always small.
    const start = thirtyToSixtyPercent[0].retentionPercent;
    const end = thirtyToSixtyPercent[thirtyToSixtyPercent.length - 1].retentionPercent;
    
    if (start - end >= 15) {
      moments.push({
        type: 'expectation_mismatch',
        description: 'Retention falls 15 points or more between 30% and 60% of the video',
        timeRange: '30-60% of video'
      });
    }
  }
  
  return moments;
}

/**
 * Average relativeRetentionPerformance, or undefined if YouTube did not return it.
 * 0 is worse than every YouTube video of similar length, 1 is better than every one.
 */
export function averageRelativeRetention(rows: any[][]): number | undefined {
  const values = rows.map(row => row[2]).filter(value => typeof value === 'number');
  if (values.length === 0) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function evaluateRetentionPerformance(relativeRetention: number | undefined): RetentionRating {
  if (relativeRetention === undefined) return 'unknown';
  if (relativeRetention >= 0.6) return 'above';
  if (relativeRetention >= 0.4) return 'typical';
  return 'below';
}

export function formatAudienceRetention(analysis: RetentionAnalysis): string {
  if (analysis.retentionData.length === 0) return NO_RETENTION_DATA;

  let output = "📊 Audience Retention Analysis:\n\n";
  
  const { metrics, criticalMoments, relativeRetention, performanceRating } = analysis;
  
  output += `📈 Key Metrics:\n`;
  output += `• Average Retention: ${formatPercentage(metrics.averageRetention)}\n`;
  output += `• Start Retention: ${formatPercentage(metrics.startRetention)}\n`;
  output += `• End Retention: ${formatPercentage(metrics.endRetention)}\n`;
  output += `• Total Drop: ${formatPercentage(metrics.totalDrop)}\n\n`;
  
  // Rating against videos of similar length
  if (relativeRetention === undefined) {
    output += "ℹ️ Similar-length comparison unavailable\n";
  } else {
    const label = {
      above: "🎯 Above typical for its length",
      typical: "✅ Typical for its length",
      below: "⚠️ Below typical for its length",
      unknown: ""
    }[performanceRating];
    output += `${label}: scores ${relativeRetention.toFixed(2)} (0.5 is the midpoint) against YouTube videos of similar length\n`;
  }
  
  // Critical moments analysis
  if (criticalMoments.length > 0) {
    output += "\n🔍 Critical Moments:\n";
    criticalMoments.forEach(moment => {
      const icon = moment.type === 'hook_problem' ? '🚨' : '⚠️';
      output += `• ${icon} ${moment.description} (${moment.timeRange})\n`;
    });
  }
  
  output += "\n💡 Improvement Strategies:\n";
  output += "• Hook: First 15 seconds should match title/thumbnail\n";
  output += "• Pacing: Maintain energy throughout, avoid slow sections\n";
  output += "• Payoff: Deliver on promises made in title/thumbnail\n";
  output += "• Structure: Use pattern interrupts every 30 seconds\n";

  return output;
}

export function findDropOffPoints(data: ParsedAnalytics, threshold: number = 0.1): DropOffPoint[] {
  if (!data.rows || data.rows.length <= 1) return [];
  
  const dropOffPoints: DropOffPoint[] = [];
  
  for (let i = 1; i < data.rows.length; i++) {
    const drop = data.rows[i-1][1] - data.rows[i][1];
    if (drop > threshold) {
      dropOffPoints.push({
        timePercent: data.rows[i][0] * 100,
        dropAmount: drop * 100,
        severity: drop > 0.2 ? 'critical' : 'warning'
      });
    }
  }
  
  return dropOffPoints;
}

export function formatRetentionDropoffs(dropOffPoints: DropOffPoint[]): string {
  if (!dropOffPoints || dropOffPoints.length === 0) {
    return "✅ No significant retention drop-off points detected! Your video maintains good audience engagement throughout.";
  }

  let output = "🔍 Retention Drop-off Analysis:\n\n";
  
  // Sort by severity and drop amount
  const sortedDrops = dropOffPoints.sort((a, b) => b.dropAmount - a.dropAmount);
  
  output += `Found ${dropOffPoints.length} significant drop-off points:\n\n`;
  
  sortedDrops.forEach((drop, index) => {
    const severity = drop.severity === 'critical' ? '🚨' : '⚠️';
    output += `${severity} Drop ${index + 1}: ${formatPercentage(drop.timePercent)} into video\n`;
    output += `   Audience Loss: ${formatPercentage(drop.dropAmount)}\n`;
    output += `   Severity: ${drop.severity.toUpperCase()}\n\n`;
  });
  
  output += "🛠️ Action Plan:\n";
  
  const criticalDrops = dropOffPoints.filter(d => d.severity === 'critical').length;
  const warningDrops = dropOffPoints.filter(d => d.severity === 'warning').length;
  
  if (criticalDrops > 0) {
    output += `• ${criticalDrops} Critical drops require immediate attention\n`;
    output += "• Review content at these timestamps for:\n";
    output += "  - Slow/boring sections\n";
    output += "  - Technical issues\n";
    output += "  - Misleading expectations\n";
  }
  
  if (warningDrops > 0) {
    output += `• ${warningDrops} Warning drops need optimization\n`;
    output += "• Consider adding pattern interrupts\n";
    output += "• Improve pacing and energy\n";
  }
  
  output += "\n🎯 Target: <10% drops at any single point for optimal performance";

  return output;
}

export function generatePerformanceInsights(analysis: RetentionAnalysis): string[] {
  const insights: string[] = [];
  
  // Overall performance insight
  switch (analysis.performanceRating) {
    case 'above':
      insights.push("🎯 Retention is above typical for videos of this length");
      break;
    case 'typical':
      insights.push("✅ Retention is typical for videos of this length");
      break;
    case 'below':
      insights.push("📈 Retention is below typical for videos of this length - focus on pacing and hooks");
      break;
  }
  
  // Critical moments insights
  if (analysis.criticalMoments.some(m => m.type === 'hook_problem')) {
    insights.push("🎣 Hook needs improvement - first impression not matching expectations");
  }
  
  if (analysis.criticalMoments.some(m => m.type === 'expectation_mismatch')) {
    insights.push("⚠️ Title/thumbnail may be misleading - content not delivering on promise");
  }
  
  // Drop analysis
  if (analysis.metrics.totalDrop > 80) {
    insights.push("📉 Extremely high drop rate - consider shorter format or better pacing");
  } else if (analysis.metrics.totalDrop > 60) {
    insights.push("📊 High drop rate - focus on maintaining interest throughout");
  }
  
  return insights;
}