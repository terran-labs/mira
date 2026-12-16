import { exactPublicBase, exactPublicRoom, publicRoomAddress, type PublicRoomPage } from '../../../shared/publicRooms'
import { parallelRoomName } from '../../net/parallel'
import { twinWorldCode } from './twinActions'
import { fetchPublicDirectory } from './publicDirectory'

export interface NewWorldSelection {
  /** A canonical public room ID or exact public address. */
  address: string
  seed: number
  nameSeed?: number
}

/** Observe one selection. An aborted lookup may never change the next planet's card. */
export async function observeNewWorldOccupancy(address: string, signal: AbortSignal, changed: (page: PublicRoomPage | null) => void): Promise<void> {
  const query = newWorldOccupancyQuery(address)
  if (!query || signal.aborted) return
  try {
    const page = await fetchPublicDirectory<PublicRoomPage>(query, signal)
    if (signal.aborted || !canCreateNewWorld(address, page)) return
    const expires = setTimeout(() => {
      signal.removeEventListener('abort', clear)
      changed(null)
    }, Math.max(0, page.generatedAt + page.ttlMs - Date.now()))
    const clear = () => clearTimeout(expires)
    signal.addEventListener('abort', clear, { once: true })
    changed(page)
  } catch {
    // A failed lookup has no reliable occupancy to show.
  }
}

function selectedPublicRoom(address: string) {
  const exact = publicRoomAddress(address) ?? address
  const room = exactPublicRoom(exact)
  const base = exactPublicBase(exact)
  if (!room || !base) return null
  return { room, recipeId: base.slice(7), slot: Number(exact.slice(base.length + 1)) }
}

/** Query the selected instance directly. A summary may omit its row. */
export function newWorldOccupancyQuery(address: string): URLSearchParams | null {
  const selected = selectedPublicRoom(address)
  return selected ? new URLSearchParams({ recipe: selected.recipeId, slot: String(selected.slot) }) : null
}

/** The action needs a fresh report of a connected human in the selected public instance. */
export function canCreateNewWorld(address: string, page: PublicRoomPage | null, now = Date.now()): boolean {
  return occupiedPublicRoom(address, page, now) !== null
}

function occupiedPublicRoom(address: string, page: PublicRoomPage | null, now: number) {
  const selected = selectedPublicRoom(address)
  if (!selected || !page || page.version !== 1 || !Array.isArray(page.rows)
      || !Number.isFinite(page.generatedAt) || page.generatedAt > now + 5000
      || !Number.isFinite(page.ttlMs) || page.ttlMs <= 0 || now >= page.generatedAt + page.ttlMs) return null
  const occupied = page.rows.some(row => row?.room === selected.room && row.recipeId === selected.recipeId
    && row.slot === selected.slot && Number.isInteger(row.players) && row.players > 0)
  return occupied ? selected : null
}

interface NewWorldNavigation {
  roomURL(room: string): URL
  navigate(url: URL): void
  newRoom?: () => string
}

/** Keep one action for the lobby lifetime. Successful navigation replaces the page. */
export function createNewWorldForMe({ roomURL, navigate, newRoom = parallelRoomName }: NewWorldNavigation) {
  let navigating = false
  return (selected: NewWorldSelection, page: PublicRoomPage | null, now = Date.now()): boolean => {
    if (navigating) return false
    const room = occupiedPublicRoom(selected.address, page, now)
    if (!room) return false
    navigating = true
    try {
      const url = roomURL(newRoom())
      url.searchParams.set('world', twinWorldCode(room.recipeId, selected.seed, selected.nameSeed))
      navigate(url)
      return true
    } catch (error) {
      navigating = false
      throw error
    }
  }
}
