import type { Plugin } from 'vite'
export interface FeedChange { title: string; commit: string }
export interface FeedBeta { version: string; date: string; summary: string; digest: string; url: string; changes?: FeedChange[] }
export interface FeedRelease { version: string; date: string; summary: string; digest: string; url: string; channel?: 'production' | 'beta'; betas?: FeedBeta[]; changes?: FeedChange[] }
export declare const FEED_FILE: string
export declare const OLDER_FILE: string
export interface FeedVideo { id: string; title?: string }
export interface Feed {
  build?: string
  older?: string
  releases: FeedRelease[]
  /** Curated summaries for days whose unpromoted betas are all present across the two feed files. */
  days: Record<string, string>
  /** Optional weekly YouTube videos keyed by Monday Pacific date YYYY-MM-DD (release-notes/weeks.tsv). */
  videos?: Record<string, FeedVideo>
}
export declare const YOUTUBE_ID_RE: RegExp
export declare function weekKey(dayKey: string): string | null
export declare function parseWeeklyVideos(tsv: string): { videos: Record<string, FeedVideo>; problems: string[] }
export declare function readWeeklyVideos(notesRoot: string): Record<string, FeedVideo>
export declare function buildFeeds(repo?: string, limit?: number, building?: string, now?: Date): { recent: Feed; older: Feed | null }
export declare function forPlayers(title: string): boolean
export declare const SUMMARY_MAX: number
export declare function notesSummary(text: string): string
export declare function parseDigest(text: string): { summary: string; digest: string; problems: string[] }
export declare function productionDates(tsv: string): Map<string, string>
export declare function requireDigest(version: string, repo?: string): void
export declare function parseDaySummary(text: string): { summary: string; problems: string[] }
export declare function requireDaySummary(version: string, notesRoot: string): string
export declare function feedInputs(repo?: string): string
export declare function readBetas(tsv: string): { version: string; commit: string; date: string }[]
export declare function buildFeed(repo?: string, limit?: number, building?: string, now?: Date): Feed
export declare function pacificStamp(when: Date): string
export declare function releaseFeed(): Plugin
