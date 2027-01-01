import { wrapDelta } from '../../../shared/wrap'

type Point = { x: number; y: number; z: number }

// Radius in metres, then seconds for one gesture. A flock high above
// the Rift and a submerged whale need more reach than a bank animal.
export const greetingProfiles = {
  yeti: [34, 3.1],
  bigfoot: [35, 3.4],
  waft: [27, 3],
  dewCarrier: [26, 2.7],
  chime: [26, 2.4],
  whale: [65, 3.8],
  murmur: [150, 5],
  capybara: [23, 1.9],
  heron: [24, 2.4],
  tumbler: [20, 1.8],
  tortoise: [28, 3.2],
  goat: [24, 2.4],
  seal: [24, 2.4],
  gecko: [18, 2.4],
  concert: [42, 2.4],
  craft: [74, 2.4],
} as const

// Each actor reads the edges since its last pose. A second driver across the
// map must not overwrite a nearby toot between two animation frames.
const edges = Array.from({ length: 16 }, () => ({ x: 0, y: 0, z: 0, expires: 0 }))
let serial = 0

export function signalGreeting(at: Point) {
  if (!Number.isFinite(at.x + at.y + at.z)) return
  const edge = edges[serial++ % edges.length]
  edge.x = at.x
  edge.y = at.y
  edge.z = at.z
  edge.expires = performance.now() + 750
}

// One instance per resident, independent of the mesh level. Only the short
// delivery window uses wall time. Gestures follow the actor's animation clock.
export class GreetingReply {
  private seen = serial
  private start = -Infinity
  private ready = -Infinity
  private readonly range: number
  private readonly duration: number
  private previous = -Infinity
  private readonly delay: number
  x = 0
  z = 0
  began = false

  constructor(kind: keyof typeof greetingProfiles, member = 0) {
    this.range = greetingProfiles[kind][0]
    this.duration = greetingProfiles[kind][1]
    this.delay = .15 + (member * .173) % .55
  }

  sample(now: number, at: Point, size: number, occupied: boolean): number {
    this.began = false
    if (!Number.isFinite(now) || now < this.previous) this.start = this.ready = -Infinity
    if (occupied) this.start = -Infinity
    this.previous = now
    if (this.seen !== serial) {
      const first = Math.max(this.seen, serial - edges.length)
      this.seen = serial
      // Consume a greeting even during a duet or a hug. Never replay it later.
      if (!occupied && Number.isFinite(now) && now >= this.ready && Number.isFinite(at.x + at.y + at.z)) {
        const clock = performance.now()
        for (let i = first; i < serial; i++) {
          const e = edges[i % edges.length]
          if (clock > e.expires) continue
          const dx = wrapDelta(at.x, e.x, size), dz = wrapDelta(at.z, e.z, size)
          if (dx*dx + dz*dz + (at.y - e.y)**2 > this.range**2) continue
          this.x = at.x + dx
          this.z = at.z + dz
          this.start = now + this.delay
          this.ready = this.start + this.duration + 4
          this.began = true
          break
        }
      }
    }
    const phase = (now - this.start) / this.duration
    return phase > 0 && phase < 1 ? Math.sin(Math.PI * phase)**2 : 0
  }
}
