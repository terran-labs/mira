import { isBotId } from '../../../shared/protocol'
import { wrapDistance } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import { chimeCue, type ChimeCue } from '../creatures/obsidianFauna/chimeEncounter'
import { CHIME_INTAKE } from './singer'
import type { ChimeSite, ChoirSeat } from './sites'
import { pitchOf, wordFor } from './figure'

const REPLY_SECONDS = 4

export function choirChord(word: readonly number[]): number[] {
  const [low, middle, high] = word.map(pitchOf)
  return [low / 2, middle, high < 440 ? high * 2 : high]
}

/** Bass, middle and treble are shared by the skins, the ash and the
 * three spatial voices. The two children take turns leading the treble. */
export class Choir {
  readonly chord: number[]
  seats: readonly ChoirSeat[]
  pulse = 0
  private parkedAt = Infinity
  private greeted = false
  private echo?: { start: number; notes: number[] }
  private previous = -Infinity
  constructor(public site: ChimeSite, readonly size: number, seed: number, index: number) {
    this.seats = site.sanctuary!.choir
    this.chord = choirChord(wordFor(seed, index))
  }

  /** The same court on ground somebody has shaped (#542). */
  settle(site: ChimeSite) {
    this.site = site
    this.seats = site.sanctuary!.choir
  }

  horn(now: number, at: Pick<WorldPerson,'x'|'y'|'z'> | undefined, hz: number) {
    if (!at || !Number.isFinite(now + hz) || hz < 80 || hz > 1200 || !this.close(at, 25)) return
    if (this.echo && now < this.echo.start + REPLY_SECONDS) return
    this.echo = { start: now, notes: [hz*.5, hz*1.25, hz*1.5] }
  }

  private close(at: Pick<WorldPerson,'x'|'y'|'z'>, radius: number) {
    return Math.abs(at.y-this.site.y) < 7 && wrapDistance(this.site.x,this.site.z,at.x,at.z,this.size) < radius
  }

  /** The caller keeps the existing agreed visit. In the court, a car
   * can also stop beyond the caller's hearing, beside another singer. */
  perform(now: number, cars: readonly WorldPerson[], cue?: ChimeCue): ChimeCue | undefined {
    if (now < this.previous - 1) { this.echo = undefined; this.parkedAt = Infinity; this.greeted = false }
    this.previous = now
    let parked = false, passing = false
    for (const car of cars) {
      if (!this.close(car,20) || isBotId(car.id)) continue
      if (Math.hypot(car.vx ?? 0,car.vz ?? 0) < .45) parked = true
      else passing = true
    }
    if (!parked) { this.parkedAt = Infinity; this.greeted = false }
    else if (!this.greeted) {
      this.parkedAt = Math.min(now,this.parkedAt)
      if (now-this.parkedAt >= 1.35) {
        this.greeted = true
        if (!this.echo) this.echo = { start: now, notes: [this.chord[0], this.chord[1]*1.5, this.chord[2]*.75] }
      }
    }
    if (this.echo && now >= this.echo.start + REPLY_SECONDS) this.echo = undefined
    if (this.echo) cue = chimeCue(this.echo.start,now,3)
    this.pulse = Math.max(cue?.gain ?? 0, passing ? .6 : 0)
    return cue
  }

  /** The master retains a note until the next attack, then relaxes in the rest. */
  writing(now: number) {
    if (this.echo && now >= this.echo.start + CHIME_INTAKE && now < this.echo.start + REPLY_SECONDS) {
      return { at: this.echo.start + CHIME_INTAKE, notes: this.echo.notes }
    }
    const start = Math.floor(now / 30)*30, t = now-start
    if (t >= 22) return { at: start+22, notes: [] }
    const beat = Math.min(3,Math.floor(t/4))
    return { at: start+beat*4, notes: beat === 3 ? this.chord : [this.chord[beat]] }
  }

  get pitches() { return this.echo?.notes ?? this.chord }
  seatFor(voice: number, time: number) {
    const turn = Math.floor(time/30) & 1
    return voice === 0 ? 1 : voice === 1 ? (turn ? 0 : 2) : 3 + turn
  }
}
