/**
 * World arch (#993): the arch's own file, which loads only where a world has an arch. What must stay true:
 * a player whose file never comes, or whose ring cannot be made, gets into the world all the same, one whose file
 * comes later has the ring the next time they enter one, and turning the arch on and off while the file is on its way ends in one ring or in none.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { ArchSlot } from '../../src/world/arch/archSlot'
import { worldArch } from '../../src/world/arch/params'
import type { WorldArch } from '../../src/world/arch/WorldArch'

type ArchFile = typeof import('../../src/world/arch/WorldArch')
const FILE = {} as ArchFile
const turn = (on: boolean) => params.set(worldArch.def.id, on)
/** Whatever has just arrived is taken in. */
const settled = () => new Promise<void>(resolve => { setTimeout(resolve, 0) })

function place(load: () => Promise<ArchFile>, playing: () => boolean) {
  const slot = new ArchSlot(load, playing)
  const make = vi.fn(() => ({ update: () => {}, dispose: () => {} }) as unknown as WorldArch)
  slot.make = make
  return { slot, make }
}

beforeEach(() => { turn(false) })
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  turn(worldArch.def.default)
})

it('ends in one arch or none, whatever happens while its file is on the way', async () => {
  let arrive = (): void => {}, playing = true
  const load = vi.fn(() => new Promise<ArchFile>(resolve => { arrive = () => { resolve(FILE) } }))
  const { slot, make } = place(load, () => playing)
  slot.update(0.016)
  await slot.beforeEntry()
  expect(load).not.toHaveBeenCalled()
  // On, off, on and off again before it comes: the world on show has none.
  for (const on of [true, false, true, false]) turn(on)
  arrive()
  await settled()
  slot.update(0.016)
  await slot.beforeEntry()
  expect(slot.arch).toBeNull()
  // On while a world is being entered and too late for its cover: not before the player is in.
  playing = false
  turn(true)
  slot.update(0.016)
  expect(slot.arch).toBeNull()
  playing = true
  slot.update(0.016)
  expect(slot.arch).not.toBeNull()
  for (const on of [false, true]) { turn(on); slot.update(0.016); await slot.beforeEntry() }
  expect(make).toHaveBeenCalledTimes(1)
  expect(load).toHaveBeenCalledTimes(1)
  slot.dispose()
})

it('lets the player in without the ring when its file does not come, and tries again at the next entry', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const load = vi.fn((): Promise<ArchFile> => Promise.resolve(FILE)).mockRejectedValueOnce(new Error('gone'))
  turn(true)
  const { slot } = place(load, () => false)
  await slot.beforeEntry()
  expect(slot.arch).toBeNull()
  expect(said).toHaveBeenCalledTimes(1)
  slot.prefetchEntryFleet()
  await slot.beforeEntry()
  expect(slot.arch).not.toBeNull()
  slot.dispose()
  // One that is never answered at all does not keep the cover up either.
  vi.useFakeTimers()
  const silent = place(() => new Promise<ArchFile>(() => {}), () => false)
  let entered = false
  const entry = silent.slot.beforeEntry().then(() => { entered = true })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(entered).toBe(true)
  await entry
  expect(silent.slot.arch).toBeNull()
  silent.slot.dispose()
})

it('lets the player in without the ring when it cannot be made, and says so once', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  turn(true)
  const { slot, make } = place(() => Promise.resolve(FILE), () => true)
  make.mockImplementation(() => { throw new Error('no') })
  await slot.beforeEntry()
  for (let i = 0; i < 3; i++) slot.update(0.016)
  expect(slot.arch).toBeNull()
  expect(said).toHaveBeenCalledTimes(1)
  slot.dispose()
})
