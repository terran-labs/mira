import { mountDuneSound, type Resonance } from '../../audio/DuneHum'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import { showSand } from '../terrain/duneRelief'
import { setDunePath } from './clearing'
import { findFace } from './face'
import { humEnvelope, type Song } from './mode'
import { duneTrack } from './track'

export interface SingingDune {
  readonly sound: Readonly<Resonance>
  update(seconds: number): void
  dispose(): void
}

/** The bank belongs to the terrain. Courts only reserve space, even with wildlife hidden. */
export function* duneSteps(ctx: WorldFaunaContext) {
  const face = yield* findFace(ctx, ctx.desertCourts)
  if (!face) return
  const { game, data, sampler } = ctx
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const track = duneTrack(face, data.size, ground)
  const sound = { x: 0, y: 0, z: 0, hz: 0, strength: 0 }
  const clear = setDunePath(data, face)
  const silence = mountDuneSound(sound)
  let song: Song | undefined
  let held = -Infinity, previous = -Infinity
  function update(seconds: number) {
    if (held === -Infinity || (!game.isPaused && seconds !== previous)) {
      held = dayNow()
      const next = track(held, worldVehicles())
      if (next && next !== song) {
        sound.x = next.x
        sound.z = next.z
        sound.y = ground(next.x, next.z)
        sound.hz = next.mode.frequency
      }
      song = next
      sound.strength = song ? song.strength * humEnvelope(held - song.start, song.strength) : 0
    }
    previous = seconds
    showSand(face!, song, held, game.camera.position, data.size)
  }
  function dispose() {
    silence()
    clear()
    showSand(face!, undefined, 0, game.camera.position, data.size)
  }
  update(0)
  return { sound, update, dispose } satisfies SingingDune
}
