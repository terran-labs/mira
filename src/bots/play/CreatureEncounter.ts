import { nearestImage } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { DriveGoal } from '../pilot/types'

type Point = { x: number; y: number; z: number }

export interface CreatureEncounterEvent {
  kind: 'sighting' | 'tow'
  creatureId: string
  species: string
  name: string
  position: Point
}

export type CreatureEncounterSpeaker = (vehicle: Vehicle, event: CreatureEncounterEvent) => boolean

export interface CreatureTarget {
  id: string
  species: string
  name: string
  position: Point
  heading: number
  speed: number
  length: number
  waterline: number
  tail?: { key: number; position: Point }
}

export interface CreatureTow {
  state(): 'pending' | 'attached' | 'off'
  release(): void
}

export interface CreatureTowHooks {
  tryTow(vehicle: Vehicle, tail: NonNullable<CreatureTarget['tail']>): CreatureTow | null
}

export const ENCOUNTER_REACH = 240
const SIGHT_REACH = 32
const APPROACH_TIME = 38
const FOLLOW_TIME = 24
const SHOT_TIME = 2
const TOW_TIME = 5
const TAIL_CHANCE = 0.25

/** One craft follows one live animal. The caller owns selection and preemption. */
export class CreatureEncounter {
  private elapsed = 0
  private sightedAt: number | null = null
  private nextSighting = 0
  private announcedSighting = false
  private triedTow = false
  private shotAt = 0
  private attachedAt: number | null = null
  private tow: CreatureTow | null = null
  readonly goal: DriveGoal & {
    swim: { animalX: number; animalZ: number; clearance: number; tethered: boolean }
  } = { x: 0, z: 0, speed: 0, swim: { animalX: 0, animalZ: 0, clearance: 0, tethered: false } }

  constructor(readonly id: string, private readonly takeTow: boolean) {}

  step(
    dt: number, animal: CreatureTarget, here: Point, wrap: number | undefined,
    emit: (event: CreatureEncounterEvent) => boolean,
    tryTow: (tail: NonNullable<CreatureTarget['tail']>) => CreatureTow | null,
  ): boolean {
    this.elapsed += dt
    const x = wrap ? nearestImage(animal.position.x, here.x, wrap) : animal.position.x
    const z = wrap ? nearestImage(animal.position.z, here.z, wrap) : animal.position.z
    const distance = Math.hypot(x - here.x, animal.position.y - here.y, z - here.z)
    if (animal.id !== this.id || !Number.isFinite(distance) || distance > ENCOUNTER_REACH
      || (this.sightedAt === null ? this.elapsed > APPROACH_TIME : this.elapsed - this.sightedAt > FOLLOW_TIME)) return false

    const event = (kind: CreatureEncounterEvent['kind']): boolean => emit({
      kind, creatureId: animal.id, species: animal.species, name: animal.name, position: { ...animal.position },
    })
    if (distance <= SIGHT_REACH) {
      this.sightedAt ??= this.elapsed
      if (!this.announcedSighting && this.elapsed >= this.nextSighting) {
        this.nextSighting = this.elapsed + 4
        this.announcedSighting = event('sighting')
      }
    }

    if (!animal.tail) this.release()
    const state = this.tow?.state()
    if (state === 'attached' && this.attachedAt === null) {
      this.attachedAt = this.elapsed
      event('tow')
    }
    if (state === 'off' || (state === 'pending' && this.elapsed - this.shotAt >= SHOT_TIME)
      || (this.attachedAt !== null && this.elapsed - this.attachedAt >= TOW_TIME)) this.release()

    const tailRun = this.sightedAt !== null && this.elapsed - this.sightedAt >= 5 && this.takeTow && !this.triedTow && !!animal.tail
    const clearance = animal.length / 2 + 5
    const fx = Math.sin(animal.heading), fz = Math.cos(animal.heading)
    const lead = animal.speed * (tailRun ? 0.5 : 1.5)
    const aft = tailRun ? clearance + 4 : clearance * 0.4
    const flank = tailRun ? 0 : clearance
    const swim = this.goal.swim
    swim.animalX = x; swim.animalZ = z; swim.clearance = clearance
    swim.tethered = state === 'attached' && this.tow !== null
    this.goal.x = x + fx * (lead - aft) + fz * flank
    this.goal.z = z + fz * (lead - aft) - fx * flank
    this.goal.speed = animal.speed + (distance > SIGHT_REACH ? 7 : 2.5)
    const depth = animal.waterline - animal.position.y
    this.goal.subMode = depth > 2 ? 'dive' : undefined
    this.goal.subDepth = Math.max(2, depth)

    if (tailRun && animal.tail) {
      const tail = animal.tail.position
      const tx = wrap ? nearestImage(tail.x, here.x, wrap) : tail.x
      const tz = wrap ? nearestImage(tail.z, here.z, wrap) : tail.z
      const behind = (x - here.x) * fx + (z - here.z) * fz
      if (behind > clearance && Math.hypot(tx - here.x, tail.y - here.y, tz - here.z) <= 15) {
        this.tow = tryTow(animal.tail)
        if (this.tow) {
          this.triedTow = true
          this.shotAt = this.elapsed
        }
      }
    }
    return true
  }

  static wantsTow(random: () => number): boolean { return random() < TAIL_CHANCE }

  release(): void {
    this.tow?.release()
    this.tow = null
    this.attachedAt = null
  }
}
