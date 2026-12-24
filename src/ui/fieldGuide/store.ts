/**
 * Which animals this player has met (issue #885).
 *
 * Local only: one versioned JSON payload under `mira.fieldGuide` in the browser's saved data.
 * Nothing is sent to the room server and nothing is shared between players. Pure storage with
 * no DOM dependency, resilient to corrupt or unavailable storage: a guide that cannot save
 * still fills in for the visit.
 */

export interface GuideStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface Sighting {
  /** When the animal was first met, milliseconds since the epoch. */
  readonly at: number
  /** The registry's own name for it, kept so an animal with no written page still has one. */
  readonly label?: string
}

export const GUIDE_STORAGE_KEY = 'mira.fieldGuide'
export const GUIDE_SCHEMA_VERSION = 1
/** A registry could hand over any number of ids; the saved list stays small whatever it does. */
export const MAX_SIGHTINGS = 400
const MAX_LABEL = 60

function defaultStorage(): GuideStorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export class FieldGuideStore {
  private seen: Map<string, Sighting> | null = null
  private readonly storage: GuideStorageLike | null

  /** Pass `null` for no storage at all; leave it out for the browser's own. */
  constructor(storage?: GuideStorageLike | null) {
    this.storage = storage === undefined ? defaultStorage() : storage
  }

  /** Read on first use, so a guide that is switched off never touches storage. */
  private load(): Map<string, Sighting> {
    if (this.seen) return this.seen
    const seen = new Map<string, Sighting>()
    this.seen = seen
    try {
      const raw = this.storage?.getItem(GUIDE_STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : null
      const entries = parsed && typeof parsed === 'object' ? (parsed as { seen?: unknown }).seen : null
      if (entries && typeof entries === 'object') {
        for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
          if (seen.size >= MAX_SIGHTINGS || !key || !value || typeof value !== 'object') continue
          const { at, label } = value as { at?: unknown; label?: unknown }
          seen.set(key, {
            at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
            label: typeof label === 'string' && label ? label.slice(0, MAX_LABEL) : undefined,
          })
        }
      }
    } catch {
      // Corrupt or unreadable: start an empty guide and overwrite it on the next sighting.
    }
    return seen
  }

  has(key: string): boolean {
    return this.load().has(key)
  }

  get(key: string): Sighting | undefined {
    return this.load().get(key)
  }

  get count(): number {
    return this.load().size
  }

  keys(): string[] {
    return [...this.load().keys()]
  }

  /** Record a first meeting. Returns false when it was already met (or the guide is full). */
  add(key: string, at: number, label?: string): boolean {
    const seen = this.load()
    if (!key || seen.has(key) || seen.size >= MAX_SIGHTINGS) return false
    seen.set(key, { at, label: label ? label.slice(0, MAX_LABEL) : undefined })
    try {
      this.storage?.setItem(GUIDE_STORAGE_KEY, JSON.stringify({ v: GUIDE_SCHEMA_VERSION, seen: Object.fromEntries(seen) }))
    } catch {
      // Storage full or refused (private browsing): the guide still fills in for this visit.
    }
    return true
  }
}
