/**
 * Weekly Updates video card (#536): renders a 100% procedural SVG poster with zero image files
 * and zero third-party network requests until the player explicitly taps Play, then swaps in a
 * privacy-enhanced YouTube embed (youtube-nocookie.com) inside the same locked 16:9 frame so
 * nothing already on screen shifts.
 */
import { CARD_CLOSE } from '../cardClose'

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/
const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export interface WeeklyVideoSpec {
  readonly id: string
  readonly title?: string
}

export type WeeklyVideos = Readonly<Record<string, WeeklyVideoSpec>>

export interface WeeklyVideo {
  readonly week: string
  readonly id: string
  readonly label: string
  readonly title: string
}

/** True only for a strict 11-character YouTube video ID. */
export function isValidYouTubeId(value: unknown): value is string {
  return typeof value === 'string' && YOUTUBE_ID_RE.test(value)
}

/** Privacy-enhanced YouTube embed URL for a validated video ID. */
export function youtubeEmbedUrl(id: string): string {
  if (!isValidYouTubeId(id)) throw new Error(`Invalid YouTube video ID: ${String(id)}`)
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`
}

/** Map a Pacific calendar day YYYY-MM-DD to its Monday YYYY-MM-DD without reading local timezone. */
export function weekKey(dayKey: string): string | null {
  const m = DAY_KEY_RE.exec(dayKey.trim())
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  const utc = new Date(Date.UTC(y, mo - 1, d))
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== mo - 1 || utc.getUTCDate() !== d) return null
  const offsetFromMonday = (utc.getUTCDay() + 6) % 7
  utc.setUTCDate(utc.getUTCDate() - offsetFromMonday)
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}-${String(utc.getUTCDate()).padStart(2, '0')}`
}

/** Readable week title from its Monday YYYY-MM-DD key, e.g. "Week of 14 December". */
export function weekLabel(weekStart: string, newestYear?: number): string {
  const m = DAY_KEY_RE.exec(weekStart)
  if (!m) return weekStart
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3])
  const monthName = MONTHS[month - 1] ?? ''
  return `Week of ${day} ${monthName}${newestYear !== undefined && year !== newestYear ? ` ${year}` : ''}`
}

/** Parse optional `videos` map from a feed response, dropping any malformed week keys or IDs. */
export function parseWeeklyVideos(body: unknown): WeeklyVideos {
  const raw = body && typeof body === 'object' && 'videos' in body ? (body as { videos?: unknown }).videos : null
  const out: Record<string, WeeklyVideoSpec> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (weekKey(key) !== key) continue
    let id: unknown
    let title: string | undefined
    if (typeof value === 'string') {
      id = value.trim()
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const rec = value as { id?: unknown; title?: unknown }
      id = typeof rec.id === 'string' ? rec.id.trim() : undefined
      if (typeof rec.title === 'string' && rec.title.trim()) title = rec.title.trim().slice(0, 80)
    }
    if (!isValidYouTubeId(id)) continue
    out[key] = title ? { id, title } : { id }
  }
  return out
}

/** Deterministic integer hash for seeding each week's procedural SVG poster geometry. */
function hashSeed(input: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

/**
 * 100% procedural inline SVG artwork for a weekly video poster: orbital horizon arcs, subtle
 * starfield and a centered play mark. Zero bitmaps, zero external requests, unique per week.
 */
export function posterSvg(seedKey: string): string {
  let state = hashSeed(seedKey) || 1
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const gradId = `mira-vp-${state.toString(36)}`
  const glowId = `mira-vg-${state.toString(36)}`
  const horizonY = Math.round(256 + next() * 26)
  const sunX = Math.round(135 + next() * 370)
  const sunY = Math.round(horizonY - 30 - next() * 50)
  const stars: string[] = []
  for (let i = 0; i < 24; i++) {
    const x = Math.round(24 + next() * 592)
    const y = Math.round(18 + next() * (horizonY - 46))
    const r = (0.8 + next() * 1.35).toFixed(2)
    const op = (0.22 + next() * 0.58).toFixed(2)
    stars.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" fill-opacity="${op}"/>`)
  }
  const orbitTilt = (-10 + next() * 20).toFixed(1)
  return `<svg class="update-video-art" viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0b101b"/>
        <stop offset="56%" stop-color="#172235"/>
        <stop offset="100%" stop-color="#2c241d"/>
      </linearGradient>
      <radialGradient id="${glowId}" cx="${(sunX / 640 * 100).toFixed(1)}%" cy="${(sunY / 360 * 100).toFixed(1)}%" r="52%">
        <stop offset="0%" stop-color="#ffd59e" stop-opacity="0.42"/>
        <stop offset="45%" stop-color="#7fa8e8" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#0b101b" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="640" height="360" fill="url(#${gradId})"/>
    <rect width="640" height="360" fill="url(#${glowId})"/>
    ${stars.join('')}
    <g transform="rotate(${orbitTilt} 320 180)" fill="none" stroke="#fff" stroke-opacity="0.14">
      <ellipse cx="320" cy="212" rx="250" ry="74" stroke-width="1"/>
      <ellipse cx="320" cy="218" rx="188" ry="52" stroke-width="0.9" stroke-dasharray="4 7"/>
    </g>
    <circle cx="${sunX}" cy="${sunY}" r="7" fill="#fff5e6" fill-opacity="0.72"/>
    <path d="M0 ${horizonY + 24} Q 320 ${horizonY - 38} 640 ${horizonY + 28} L640 360 L0 360 Z" fill="#0d0e12" fill-opacity="0.88"/>
    <path d="M0 ${horizonY + 24} Q 320 ${horizonY - 38} 640 ${horizonY + 28}" fill="none" stroke="#ffdcb0" stroke-opacity="0.34" stroke-width="1.4"/>
  </svg>`
}

const PLAY_TRIANGLE = '<svg class="update-video-play-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8.5 5.5v13l10.5-6.5z"/></svg>'

/**
 * Render one weekly video list item for the Updates timeline.
 * Before Play is tapped, no iframe and no YouTube URL exist in the DOM.
 * Clicking Play replaces the poster inside the fixed 16:9 stage without moving anything on screen.
 */
export function weekVideoEntry(video: WeeklyVideo): HTMLLIElement {
  const item = document.createElement('li')
  item.className = 'update-week-video'
  item.dataset.week = video.week
  item.dataset.videoId = video.id

  const card = document.createElement('div')
  card.className = 'update-video-card'

  const head = document.createElement('div')
  head.className = 'update-video-head'
  const meta = document.createElement('div')
  meta.className = 'update-video-meta'
  const kicker = document.createElement('span')
  kicker.className = 'update-video-kicker'
  kicker.textContent = 'Weekly video'
  const heading = document.createElement('span')
  heading.className = 'update-video-title'
  heading.textContent = video.title
  meta.append(kicker, heading)

  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'card-close update-video-close'
  close.setAttribute('aria-label', `Close ${video.title} video`)
  close.innerHTML = CARD_CLOSE
  close.hidden = true

  head.append(meta, close)

  const stage = document.createElement('div')
  stage.className = 'update-video-stage'

  const buildPoster = (): HTMLButtonElement => {
    const poster = document.createElement('button')
    poster.type = 'button'
    poster.className = 'update-video-poster'
    poster.setAttribute('aria-label', `Play ${video.title} on YouTube`)
    poster.insertAdjacentHTML('beforeend', posterSvg(`${video.week}:${video.id}`))
    const overlay = document.createElement('span')
    overlay.className = 'update-video-overlay'
    const badge = document.createElement('span')
    badge.className = 'update-video-play-ring'
    badge.insertAdjacentHTML('beforeend', PLAY_TRIANGLE)
    const note = document.createElement('span')
    note.className = 'update-video-play-note'
    note.textContent = 'Play on YouTube'
    overlay.append(badge, note)
    poster.append(overlay)
    poster.addEventListener('click', () => {
      const iframe = document.createElement('iframe')
      iframe.className = 'update-video-frame'
      iframe.src = youtubeEmbedUrl(video.id)
      iframe.title = video.title
      iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share')
      iframe.setAttribute('allowfullscreen', '')
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
      stage.replaceChildren(iframe)
      card.dataset.playing = 'true'
      close.hidden = false
    })
    return poster
  }

  close.addEventListener('click', () => {
    const poster = buildPoster()
    stage.replaceChildren(poster)
    delete card.dataset.playing
    close.hidden = true
    poster.focus()
  })

  stage.append(buildPoster())
  card.append(head, stage)
  item.append(card)
  return item
}
