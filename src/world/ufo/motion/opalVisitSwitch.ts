/**
 * The UFO Studies' "See on a world" switch (#630): `?ufo=<shape>.<finish>` on a playtest link the
 * studies page opens. The owner, 16 December 2026: "Give me a way from this UFO studies page to
 * actually see them on a world as well."
 *
 * Startup reads it once, synchronously, and takes it out of both the in-memory query and the
 * address before anything else captures the URL, so a reload, a saved session, a shared link and
 * every later visit carry none. It is honoured only on a deliberate playtest visit (autoplay into a
 * fresh parallel room) and only for the shapes and finishes below; anything else is dropped
 * quietly. This module has no runtime dependencies on the craft code: ordinary entry loads none.
 */
import type { CraftClassId, CraftStyleId } from '../craft/types'
import { isParallelRoom } from '../../../net/parallel'

export interface OpalShape {
  readonly id: 'triangle' | 'pyramid' | 'boomerang'
  readonly label: string
  readonly classId: CraftClassId
  readonly form: string
  readonly seed: number
  /** The finish the studies pair it with first. */
  readonly finish: CraftStyleId
  /** Greatest extent in metres for a world visit: near enough to read, never filling the view. */
  readonly visitScale: number
}

/** The three shapes the owner kept: "The black triangle, the pyramid and the boomerang are all super fun shapes." */
export const OPAL_SHAPES: readonly OpalShape[] = [
  { id: 'triangle', label: 'Triangle', classId: 'triangle', form: 'black-triangle', seed: 2, finish: 'opal-pearl-shell', visitScale: 42 },
  { id: 'pyramid', label: 'Pyramid', classId: 'pyramid', form: 'square', seed: 6, finish: 'opal-facets', visitScale: 36 },
  { id: 'boomerang', label: 'Boomerang', classId: 'triangle', form: 'boomerang', seed: 8, finish: 'opal-satin-sweep', visitScale: 48 },
]

/** The finishes on offer, in the order the studies show them. */
export const OPAL_FINISHES: readonly CraftStyleId[] = ['opal-pearl-shell', 'opal-facets', 'opal-satin-sweep']

export interface OpalVisitChoice { readonly shape: OpalShape; readonly finish: CraftStyleId }

export const UFO_VISIT_SWITCH = 'ufo'

/** The switch value for a shape and finish, as the studies page writes it. */
export function ufoVisitValue(shape: OpalShape['id'], finish: CraftStyleId): string {
  return `${shape}.${finish}`
}

/** A switch value as allowed, or null. */
export function readUfoVisit(value: string | null | undefined): OpalVisitChoice | null {
  if (!value || value.length > 40) return null
  const [id, finish, extra] = value.split('.')
  if (extra !== undefined) return null
  const shape = OPAL_SHAPES.find(s => s.id === id)
  if (!shape || !(OPAL_FINISHES as readonly string[]).includes(finish)) return null
  return { shape, finish: finish as CraftStyleId }
}

/**
 * Take the switch out of `query` and out of the current address (history state and every other
 * part of the URL kept), and say what to show, or null. Call once, before the URL is captured.
 */
export function takeUfoVisit(query: URLSearchParams, loc: { href: string } = location, hist: Pick<History, 'state' | 'replaceState'> = history): OpalVisitChoice | null {
  const raw = query.get(UFO_VISIT_SWITCH)
  if (raw === null) return null
  query.delete(UFO_VISIT_SWITCH)
  try {
    const url = new URL(loc.href)
    if (url.searchParams.has(UFO_VISIT_SWITCH)) {
      url.searchParams.delete(UFO_VISIT_SWITCH)
      hist.replaceState(hist.state, '', url.pathname + url.search + url.hash)
    }
  } catch { /* An address that cannot be rewritten still has its in-memory switch removed. */ }
  // Only a deliberate playtest visit: straight into play, in a fresh parallel room of its own.
  if (query.get('autoplay') !== '1' || !isParallelRoom(query.get('room') ?? '')) return null
  return readUfoVisit(raw)
}
