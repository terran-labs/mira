import { wrapDelta } from '../../../shared/wrap'
import type { CreatureEncounterEvent } from '../play/CreatureEncounter'

type Point = { x: number; z: number }
type EncounterKind = CreatureEncounterEvent['kind']

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']
const ROOM_COOLDOWN = { sighting: 90, tow: 120 } satisfies Record<EncounterKind, number>
const WILDLIFE_ROOM_COOLDOWN = 120
const WILDLIFE_SAME_COOLDOWN = 240
const SAME_CREATURE_COOLDOWN = 300
const NEAR_PAD = 25

/** Shared compass orientation: north is -Z and east is +X. The pad is fixed for the room. */
export function creatureLocation(at: Point, pad: Point, wrapSize?: number): string | null {
  const dx = wrapSize ? wrapDelta(pad.x, at.x, wrapSize) : at.x - pad.x
  const dz = wrapSize ? wrapDelta(pad.z, at.z, wrapSize) : at.z - pad.z
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) return null
  if (Math.hypot(dx, dz) <= NEAR_PAD) return 'near the arrival pad'
  const direction = COMPASS[Math.round(Math.atan2(dx, -dz) * 4 / Math.PI) & 7]
  return `${direction} of the arrival pad`
}

/** One host's recent creature lines, shared by all of its bots. */
export class CreatureLines {
  private readonly roomUntil = { sighting: 0, tow: 0, wildlife: 0 }
  private readonly repeatUntil = new Map<string, number>()

  announce(now: number, event: CreatureEncounterEvent, location: string, say: (key: string, context: { feature: string }) => boolean): boolean {
    const { kind, creatureId } = event
    const repeatKey = `${kind}:${creatureId}`
    if (now < this.roomUntil[kind] || now < (this.repeatUntil.get(repeatKey) ?? 0)) return false

    const feature = `${event.name} ${location}`
    if (!say(`creature.${kind}`, { feature })) return false

    this.roomUntil[kind] = now + ROOM_COOLDOWN[kind]
    for (const [key, until] of this.repeatUntil) {
      if (until <= now) this.repeatUntil.delete(key)
    }
    this.repeatUntil.set(repeatKey, now + SAME_CREATURE_COOLDOWN)
    return true
  }

  announceWildlife(
    now: number,
    creatureId: string,
    label: string,
    location: string,
    say: (key: string, context: { feature: string }) => boolean,
  ): boolean {
    const repeatKey = `wildlife:${creatureId}`
    if (now < this.roomUntil.wildlife || now < (this.repeatUntil.get(repeatKey) ?? 0)) return false
    const feature = `${label} ${location}`
    if (!say('wildlife.watch', { feature })) return false
    this.roomUntil.wildlife = now + WILDLIFE_ROOM_COOLDOWN
    for (const [key, until] of this.repeatUntil) {
      if (until <= now) this.repeatUntil.delete(key)
    }
    this.repeatUntil.set(repeatKey, now + WILDLIFE_SAME_COOLDOWN)
    return true
  }

  clear(): void {
    this.roomUntil.sighting = this.roomUntil.tow = this.roomUntil.wildlife = 0
    this.repeatUntil.clear()
  }
}
