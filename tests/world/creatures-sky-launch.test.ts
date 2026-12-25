import { Box3, Group, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { MODE_PERCH, planFlight, SEAT, type FlightPath, type Perch } from '../../src/world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import { ALPINE_SKY_CAST, birdPoseFrom } from '../../src/world/creatures/skyFauna/alpineSky'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import type { BirdPose } from '../../src/world/creatures/skyFauna/birds/types'

it('opens before the feet leave and folds only after both feet land', () => {
  // Level ground gives every species a seat, including the companions. Use the real
  // leg joints so a change in grip or crouch cannot hide a floating foot.
  const seed = 373048
  const { paths } = planFlight({ seed, canopy: 0, ground: () => 0 },
    { x: 0, z: 0, range: 460 }, ALPINE_SKY_CAST.map(b => b.spec))
  const palette = materials(false), batch = new FaunaBatch()
  try {
    for (const [j, kind] of ALPINE_SKY_CAST.entries()) {
      const path = paths[j], root = new Group()
      root.name = kind.name
      root.scale.setScalar(kind.scale)
      const model = kind.build({ batch, mobile: false, random: randomStream(seed), palette }, root)
      const feet = root.getObjectsByProperty('name', 'Foot')
      expect(feet, kind.name).toHaveLength(2)
      const f = newFlightPose(), p = {} as BirdPose, v = new Vector3()
      const at = (t: number) => {
        const seconds = t - path.phase
        flightPose(path, seconds, f)
        birdPoseFrom(f, seconds, kind.beat, kind.dihedral, .3, p)
        root.position.set(f.x, f.y - model.perch.y * kind.scale * f.perched, f.z)
        root.rotation.set(f.roll, f.yaw, f.pitch * f.level, 'YZX')
        model.pose(p, seconds)
        root.updateMatrixWorld(true)
        return p.flap
      }
      let rests = 0
      for (const [i, a] of path.knots.entries()) {
        const b = path.knots[i + 1]
        if (a.mode !== MODE_PERCH || b?.mode !== MODE_PERCH) continue
        rests++
        at((a.t + b.t) / 2)
        const planted = feet.map(foot => foot.getWorldPosition(v).y)
        for (const edge of [a, b]) {
          for (let frame = -60; frame <= 60; frame++) {
            at(edge.t + frame / 60)
            const open = p.spread * (1 - p.tuck)
            for (const [k, foot] of feet.entries()) {
              const lift = foot.getWorldPosition(v).y - planted[k]
              if (lift > .05 && open < .5) {
                throw Error(`${kind.name} at ${edge.t} + ${frame}/60 s, foot ${lift} m up with wings ${open} open`)
              }
              if (frame * (edge === a ? 1 : -1) >= 0 && Math.abs(lift) > .001) {
                throw Error(`${kind.name} moved a planted foot by ${lift} m`)
              }
            }
          }
        }
        const before = at(b.t - 1 / 60)
        expect(p.spread, kind.name).toBeGreaterThanOrEqual(.5)
        expect(at(b.t + 1 / 60), kind.name).toBeLessThan(before)
        at(a.t + 1 / 60)
        expect(p.spread, kind.name).toBeGreaterThanOrEqual(.5)
      }
      expect(rests, kind.name).toBeGreaterThan(0)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})

it('leaves room for the first downstroke beside a seated eagle', () => {
  // On a level ridge the approach runs along X. Looking back at the same
  // ridge from another bearing must not put the mate in the flight path.
  const seed = 373048, pair = ALPINE_SKY_CAST.slice(0, 2), palette = materials(false)
  try {
    const rigs = pair.map(kind => {
      const root = new Group(), box = new Box3(), f = newFlightPose(), p = {} as BirdPose
      root.scale.setScalar(kind.scale)
      // Leave each part on its own joint so the bounds include every flight feather.
      const model = kind.build({ mobile: false, random: randomStream(seed), palette }, root)
      return (path: FlightPath, seconds: number) => {
        flightPose(path, seconds, f)
        birdPoseFrom(f, seconds, kind.beat, kind.dihedral, .3, p)
        root.position.set(f.x, f.y - model.perch.y * kind.scale * f.perched, f.z)
        root.rotation.set(f.roll, f.yaw, f.pitch * f.level, 'YZX')
        model.pose(p, seconds)
        return box.setFromObject(root, true)
      }
    })
    for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1]]) {
      const seat: Perch = { x: 0, y: 0, z: 0, watch: { fx, fz, ridge: true, style: 'eagle' } }
      const { paths } = planFlight({ seed, canopy: 0, ground: () => 0 }, { x: 0, z: 0, range: 460 },
        pair.map(b => b.spec), { perches: [seat], reserved: { eagle: [seat] } })
      const [lead, mate] = paths
      const a = lead.knots[0], b = mate.knots[0]
      expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThanOrEqual(SEAT)
      let gap = Infinity
      for (let frame = -24; frame <= 24; frame++) {
        const seconds = lead.knots[1].t - lead.phase + frame / 60
        const left = rigs[0](lead, seconds), right = rigs[1](mate, seconds)
        gap = Math.min(gap, Math.max(left.min.z - right.max.z, right.min.z - left.max.z))
      }
      expect(gap, 'wing to seated mate, metres').toBeGreaterThanOrEqual(.2)
    }
  } finally {
    palette.dispose()
  }
})
