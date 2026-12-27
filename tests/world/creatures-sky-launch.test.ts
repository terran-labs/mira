import { Box3, Group, Matrix4, SkinnedMesh, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { mateSeats, MODE_PERCH, planFlight, SEAT, type FlightPath, type Perch } from '../../src/world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import { ALPINE_SKY_CAST, birdPoseFrom } from '../../src/world/creatures/skyFauna/alpineSky'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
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

it('keeps both eagles clear on the first downstroke and the return glide', () => {
  // On a level ridge the approach runs along X. Looking back at the same
  // ridge from another bearing must not put the mate in the flight path.
  const seed = 373048, pair = ALPINE_SKY_CAST.slice(0, 2), palette = materials(false)
  const batches: FaunaBatch[] = []
  try {
    const rigs = pair.map(kind => {
      const root = new Group(), f = newFlightPose(), p = {} as BirdPose
      root.scale.setScalar(kind.scale)
      const batch = new FaunaBatch(), scene = new Group()
      batches.push(batch)
      root.name = kind.name
      scene.add(root)
      const model = kind.build({ batch, mobile: false, random: randomStream(seed), palette }, root)
      batch.build(scene, palette.fur, palette.polished, false)
      const mesh = scene.children.find((m): m is SkinnedMesh => m instanceof SkinnedMesh && m.name.includes(', near coat'))!
      // Cache the posed vertices once. Group all the faces by the bone
      // carrying their first vertex to bound a close pass cheaply.
      const points = Array.from({ length: mesh.geometry.attributes.position.count }, () => new Vector3())
      const index = mesh.geometry.index!.array
      const parts = mesh.skeleton.bones.map(() => ({ points: [] as Vector3[], box: new Box3() }))
      for (let i = 0; i < index.length; i += 3) {
        const part = parts[mesh.geometry.attributes.skinIndex.getX(index[i])]
        part.points.push(points[index[i]], points[index[i+1]], points[index[i+2]])
      }
      const used = parts.filter(part => part.points.length)
      expect(used.length).toBeGreaterThan(0)
      return (path: FlightPath, seconds: number) => {
        flightPose(path, seconds, f)
        birdPoseFrom(f, seconds, kind.beat, kind.dihedral, .3, p)
        root.position.set(f.x, f.y - model.perch.y * kind.scale * f.perched, f.z)
        root.rotation.set(f.roll, f.yaw, f.pitch * f.level, 'YZX')
        model.pose(p, seconds)
        scene.updateMatrixWorld(true)
        const place = skinPlacer(mesh, new Matrix4())
        for (let i = 0; i < points.length; i++) place(i, points[i])
        for (const part of used) part.box.setFromPoints(part.points)
        return used
      }
    })
    const clearance = .2, nearest = new Vector3()
    const distance = (a: Box3, b: Box3) => b.distanceToPoint(a.clampPoint(b.min, nearest))
    // At a close pass a single box around a wing includes empty space
    // between the primaries. Bound the individual triangles in that case.
    function faces(points: Vector3[], near: Box3) {
      const boxes: Box3[] = []
      for (let i = 0; i < points.length; i += 3) {
        const box = new Box3().expandByPoint(points[i]).expandByPoint(points[i+1]).expandByPoint(points[i+2])
        if (distance(box, near) < clearance) boxes.push(box)
      }
      return boxes
    }
    const ground = { seed, canopy: 0, ground: () => 0 }
    const room = pair[1].spec.follows!.wingRoom!
    for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1]]) {
      const top = { x: 0, y: 0, z: 0 }
      const choices = mateSeats(ground, top, room)
      expect(choices).toHaveLength(2)
      for (const place of choices) {
        const seat: Perch = { ...top, watch: { fx, fz, ridge: true, style: 'eagle', mate: place } }
        const { paths } = planFlight(ground, { x: 0, z: 0, range: 460 }, pair.map(b => b.spec),
          { perches: [seat], reserved: { eagle: [seat] } })
        const [lead, mate] = paths
        const a = lead.knots[0], b = mate.knots[0]
        expect([b.x, b.z]).toEqual([place.x, place.z])
        expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThanOrEqual(SEAT)
        for (const time of [lead.knots[1].t - lead.phase, mate.knots[0].t - mate.phase]) {
          let gap = Infinity
          for (let frame = -84; frame <= 60; frame++) {
            const seconds = time + frame / 60
            const left = rigs[0](lead, seconds), right = rigs[1](mate, seconds)
            for (const u of left) for (const v of right) {
              const coarse = distance(u.box, v.box)
              if (coarse >= clearance) {
                gap = Math.min(gap, coarse)
                continue
              }
              const first = faces(u.points, v.box), second = faces(v.points, u.box)
              for (const one of first) for (const other of second) gap = Math.min(gap, distance(one, other))
            }
          }
          expect(gap, `wing clearance at ${time} s with mate at ${place.z} m`).toBeGreaterThanOrEqual(clearance)
        }
      }
    }
  } finally {
    for (const batch of batches) batch.dispose()
    palette.dispose()
  }
})
