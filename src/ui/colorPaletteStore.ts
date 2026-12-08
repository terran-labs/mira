/**
 * Per-user saved vehicle colour palettes (issue 460).
 *
 * Pure storage and list helpers with no DOM dependency: reads and writes a versioned JSON payload
 * under `mira.savedPalettes` in `localStorage`, validates hex colours, deduplicates identical
 * `(body, accent)` pairs, and stays resilient to corrupt or unavailable storage.
 */

export interface SavedColorPalette {
  readonly id: string
  readonly body: string
  readonly accent: string
  readonly label: string
}

export interface PaletteStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const PALETTE_STORAGE_KEY = 'mira.savedPalettes'
export const PALETTE_SCHEMA_VERSION = 1
export const MAX_SAVED_PALETTES = 24
export const MAX_PALETTE_LABEL = 28

const HEX_COLOR = /^#[0-9a-f]{6}$/i

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : null
}

export function cleanPaletteLabel(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_PALETTE_LABEL)
}

export function paletteDisplayLabel(entry: Pick<SavedColorPalette, 'body' | 'accent' | 'label'>): string {
  return entry.label || `${entry.body.toUpperCase()} / ${entry.accent.toUpperCase()}`
}

export function paletteMatches(
  entry: Pick<SavedColorPalette, 'body' | 'accent'>,
  body: string,
  accent: string,
): boolean {
  const b = normalizeHex(body)
  const a = normalizeHex(accent)
  return b !== null && a !== null && entry.body === b && entry.accent === a
}

function makePaletteId(body: string, accent: string): string {
  return `${body.slice(1)}-${accent.slice(1)}`
}

function defaultStorage(): PaletteStorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Parse and sanitize stored palettes; returns an empty list when missing or malformed. */
export function loadSavedPalettes(storage: PaletteStorageLike | null = defaultStorage()): SavedColorPalette[] {
  if (!storage) return []
  let raw: string | null = null
  try {
    raw = storage.getItem(PALETTE_STORAGE_KEY)
  } catch {
    return []
  }
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const record = parsed as { version?: unknown; items?: unknown }
  if (record.version !== PALETTE_SCHEMA_VERSION || !Array.isArray(record.items)) return []

  const out: SavedColorPalette[] = []
  const seen = new Set<string>()
  for (const item of record.items) {
    if (out.length >= MAX_SAVED_PALETTES) break
    if (!item || typeof item !== 'object') continue
    const candidate = item as { id?: unknown; body?: unknown; accent?: unknown; label?: unknown }
    const body = normalizeHex(candidate.body)
    const accent = normalizeHex(candidate.accent)
    if (!body || !accent) continue
    const key = makePaletteId(body, accent)
    if (seen.has(key)) continue
    seen.add(key)
    const id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim().slice(0, 48) : key
    out.push({ id, body, accent, label: cleanPaletteLabel(candidate.label) })
  }
  return out
}

/** Persist the saved palettes list safely; ignores quota or privacy-mode storage errors. */
export function persistSavedPalettes(
  items: readonly SavedColorPalette[],
  storage: PaletteStorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false
  try {
    storage.setItem(PALETTE_STORAGE_KEY, JSON.stringify({
      version: PALETTE_SCHEMA_VERSION,
      items: items.slice(0, MAX_SAVED_PALETTES),
    }))
    return true
  } catch {
    return false
  }
}

export interface SavePaletteResult {
  readonly items: SavedColorPalette[]
  readonly entry: SavedColorPalette | null
  readonly updated: boolean
}

/**
 * Save a `(body, accent)` pair at the front of the list. If the exact pair is already saved,
 * updates its label (preserving any existing label when the new input is blank) and promotes it
 * to the top without creating duplicates.
 */
export function savePalettePair(
  current: readonly SavedColorPalette[],
  input: { body: string; accent: string; label?: string },
): SavePaletteResult {
  const body = normalizeHex(input.body)
  const accent = normalizeHex(input.accent)
  if (!body || !accent) return { items: [...current], entry: null, updated: false }

  const nextLabel = cleanPaletteLabel(input.label)
  const existingIndex = current.findIndex(item => item.body === body && item.accent === accent)
  if (existingIndex >= 0) {
    const existing = current[existingIndex]
    const entry: SavedColorPalette = {
      id: existing.id,
      body,
      accent,
      label: nextLabel || existing.label,
    }
    const items = [entry, ...current.filter((_, idx) => idx !== existingIndex)].slice(0, MAX_SAVED_PALETTES)
    return { items, entry, updated: true }
  }

  const entry: SavedColorPalette = {
    id: makePaletteId(body, accent),
    body,
    accent,
    label: nextLabel,
  }
  const items = [entry, ...current].slice(0, MAX_SAVED_PALETTES)
  return { items, entry, updated: false }
}

/** Remove a saved palette entry by id. */
export function removePalettePair(
  current: readonly SavedColorPalette[],
  id: string,
): SavedColorPalette[] {
  return current.filter(item => item.id !== id)
}
