/**
 * Releases and update detection for About and the update banner.
 *
 * The running version is the build's calendar version (vite.config.ts defines __MIRA_BUILD__
 * from MIRA_RELEASE_VERSION, which tools/release.sh sets; a dev build carries a git label and
 * has no version, so it never prompts). The latest version is the newest entry in
 * /v/versions.json, which every production deploy writes with the release it ships
 * (tools/frozen-versions.mjs prepare). The notes come from /releases.json (tools/release-feed.mjs).
 *
 * Both files are fetched from the site root without a Referer: the Worker serves a pinned
 * (?v=) page's assets by its Referer, and these must describe the live site, not the pin.
 */
import { olderUrl, parseDaySummaries, parseFeed, type DaySummaries, type Release } from './days'
import { parseWeeklyVideos, type WeeklyVideos } from './video'
import { bareVersion, isNewer, latestVersion } from './version'

declare const __MIRA_BUILD__: string | undefined

export type { Release }

export const FEED_URL = '/releases.json'
export const VERSIONS_URL = '/v/versions.json'

/** This build's version, or null for a dev build. */
export function runningVersion(): string | null {
  return bareVersion(typeof __MIRA_BUILD__ === 'string' ? __MIRA_BUILD__ : null)
}

/** The address as the page was entered: the lobby cleans ?v= from the bar while it shows. */
const entrySearch = typeof location === 'undefined' ? '' : location.search
const entryPinned = entrySearch ? bareVersion(new URLSearchParams(entrySearch).get('v')) : null
/** The version named by ?v= when this page is a pinned frozen release, else null. */
export function pinnedVersion(search = entrySearch): string | null {
  if (search === entrySearch) return entryPinned
  return search ? bareVersion(new URLSearchParams(search).get('v')) : null
}

const rootFetch = (url: string) => fetch(url, { cache: 'no-cache', referrerPolicy: 'no-referrer', credentials: 'omit' })

/** The feed: its releases, curated days, optional weekly videos, and older history path. */
export interface Feed { releases: Release[]; days: DaySummaries; videos: WeeklyVideos; older: string | null }

function readFeed(body: unknown): Feed {
  return {
    releases: parseFeed(body, location.hostname),
    days: parseDaySummaries(body),
    videos: parseWeeklyVideos(body),
    older: olderUrl(body),
  }
}

let feed: Promise<Feed> | undefined
/** Share the current request until a newer build is detected. Retry after a failure. */
export function loadFeedInfo(refresh = false): Promise<Feed> {
  if (refresh) feed = undefined
  const request = feed ??= rootFetch(FEED_URL)
    .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json() })
    .then(readFeed)
  request.catch(() => { if (feed === request) feed = undefined })
  return feed
}

/** The feed's releases, newest first. */
export const loadFeed = (): Promise<Release[]> => loadFeedInfo().then(f => f.releases)

const older = new Map<string, Promise<Feed>>()
/**
 * The older history named by the feed. Called only when the player presses Show more, never
 * before: the first load carries the recent releases alone. A failure is not cached.
 */
export function loadOlder(url: string): Promise<Feed> {
  let request = older.get(url)
  if (!request) {
    request = rootFetch(url)
      .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json() })
      .then(readFeed)
    request.catch(() => older.delete(url))
    older.set(url, request)
  }
  return request
}

/** The newest version the live site serves, or null when it cannot be read. */
export async function liveVersion(): Promise<string | null> {
  try {
    const response = await rootFetch(VERSIONS_URL)
    if (!response.ok) return null
    const body = await response.json() as { versions?: unknown }
    return Array.isArray(body.versions) ? latestVersion(body.versions) : null
  } catch { return null }
}

const CHECK_EVERY = 10 * 60 * 1000

/**
 * Check for a newer live version shortly after start, every ten minutes while the page is
 * visible and whenever it becomes visible again. Calls `found` once per newer version. Never
 * reloads. Does nothing on a dev build or a pinned page.
 */
export function watchForUpdates(found: (version: string) => void, signal: AbortSignal, first = 4000): void {
  const running = runningVersion()
  if (!running || pinnedVersion()) return
  let reported = running, timer = 0, inFlight = false
  const check = async () => {
    if (inFlight || signal.aborted) return
    clearTimeout(timer)
    if (!document.hidden) {
      inFlight = true
      try {
        const live = await liveVersion()
        if (!signal.aborted && live && isNewer(live, reported)) { reported = live; found(live) }
      } finally {
        inFlight = false
      }
    }
    if (!signal.aborted) timer = window.setTimeout(check, CHECK_EVERY)
  }
  timer = window.setTimeout(check, first)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void check() }, { signal })
  signal.addEventListener('abort', () => clearTimeout(timer))
}
