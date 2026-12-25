import { Group, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { MODE_PERCH, planFlight } from '../../src/world/creatures/flight/plan'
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
