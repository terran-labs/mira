import * as THREE from 'three/webgpu'
import { beforeAll, expect, it, vi } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { CastHandle } from '../../src/world/creatures/cast'
import { setCelebrationOverride } from '../../src/world/creatures/celebrations'
import { outsideTrack } from '../../src/world/creatures/glacialFauna/yetiPassage'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { setWorldPeople } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

beforeAll(initPhysics)

// Bound every vertex by the bones that skin it. A weighted average cannot
// reach farther than its farthest contributor. For a close call use the
// shader's actual weights so empty corners of a box never fail the test.
function silhouette(meshes: THREE.SkinnedMesh[]) {
  const boxes = new Map<THREE.Object3D, { box: THREE.Box3; points: number[] }>()
  const point = new THREE.Vector3(), tmpMat = new THREE.Matrix4()
  // Pre-extract raw typed arrays per skinned mesh so exact skinning does zero per-vertex
  // BufferAttribute/Vector3 overhead and projects each bone's skin matrix to 4 floats once.
  const skinnedMeshes = meshes.map(mesh => {
    const { position, skinWeight, skinIndex } = mesh.geometry.attributes
    const { bones, boneInverses } = mesh.skeleton
    const count = position.count
    const pos = new Float32Array(count * 3)
    const idx = new Uint16Array(count * 4)
    const wt = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) {
      pos[i * 3] = position.getX(i)
      pos[i * 3 + 1] = position.getY(i)
      pos[i * 3 + 2] = position.getZ(i)
      for (let j = 0; j < 4; j++) {
        const w = skinWeight.getComponent(i, j)
        const k = skinIndex.getComponent(i, j)
        idx[i * 4 + j] = k
        wt[i * 4 + j] = w
        if (!w) continue
        const bone = bones[k]
        if (!boxes.has(bone)) boxes.set(bone, { box: new THREE.Box3(), points: [] })
        const { box, points } = boxes.get(bone)!
        point.fromBufferAttribute(position, i).applyMatrix4(boneInverses[k])
        box.expandByPoint(point)
        points.push(point.x, point.y, point.z)
      }
    }
    return {
      mesh, bones, boneInverses, count, pos, idx, wt,
      // Cached world skinning matrices (bone.matrixWorld * boneInverses[k]) per tick.
      skinMats: new Float64Array(bones.length * 16),
      proj: new Float64Array(bones.length * 4),
      skinTick: -1,
    }
  })
  const parts = [...boxes].map(([bone, { box, points }]) => ({
    bone, points: new Float64Array(points), c: box.getCenter(new THREE.Vector3()), r: box.getSize(new THREE.Vector3()).multiplyScalar(.5),
  }))
  return (x: number, z: number, detail: 'box' | 'vertices' | 'skin', tick = 0) => {
    let far = -Infinity
    if (detail === 'skin') {
      for (const sm of skinnedMeshes) {
        const { bones, boneInverses, count, pos, idx, wt, skinMats, proj } = sm
        if (sm.skinTick !== tick) {
          sm.skinTick = tick
          // Matches skinPlacer(mesh, identity): bones[k].matrixWorld * boneInverses[k].
          for (let k = 0; k < bones.length; k++) {
            tmpMat.multiplyMatrices(bones[k].matrixWorld, boneInverses[k])
            skinMats.set(tmpMat.elements, k * 16)
          }
        }
        // Project each bone's 4x4 matrix onto direction (x, 0, z) once: 4 numbers per bone.
        for (let k = 0; k < bones.length; k++) {
          const o = k * 16, p = k * 4
          proj[p] = skinMats[o] * x + skinMats[o + 2] * z
          proj[p + 1] = skinMats[o + 4] * x + skinMats[o + 6] * z
          proj[p + 2] = skinMats[o + 8] * x + skinMats[o + 10] * z
          proj[p + 3] = skinMats[o + 12] * x + skinMats[o + 14] * z
        }
        for (let i = 0; i < count; i++) {
          const pi = i * 3, vi = i * 4
          const vx = pos[pi], vy = pos[pi + 1], vz = pos[pi + 2]
          let acc = 0
          const w0 = wt[vi]
          if (w0) { const p = idx[vi] * 4; acc += w0 * (proj[p] * vx + proj[p + 1] * vy + proj[p + 2] * vz + proj[p + 3]) }
          const w1 = wt[vi + 1]
          if (w1) { const p = idx[vi + 1] * 4; acc += w1 * (proj[p] * vx + proj[p + 1] * vy + proj[p + 2] * vz + proj[p + 3]) }
          const w2 = wt[vi + 2]
          if (w2) { const p = idx[vi + 2] * 4; acc += w2 * (proj[p] * vx + proj[p + 1] * vy + proj[p + 2] * vz + proj[p + 3]) }
          const w3 = wt[vi + 3]
          if (w3) { const p = idx[vi + 3] * 4; acc += w3 * (proj[p] * vx + proj[p + 1] * vy + proj[p + 2] * vz + proj[p + 3]) }
          if (acc > far) far = acc
        }
      }
    } else for (const { bone, c, r, points } of parts) {
      const e = bone.matrixWorld.elements
      const u = e[0]*x + e[2]*z, v = e[4]*x + e[6]*z, w = e[8]*x + e[10]*z
      const origin = e[12]*x + e[14]*z
      const bound = origin + u*c.x + v*c.y + w*c.z + Math.abs(u)*r.x + Math.abs(v)*r.y + Math.abs(w)*r.z
      if (bound <= far) continue
      if (detail === 'box') { far = bound; continue }
      for (let k = 0; k < points.length; k += 3) {
        far = Math.max(far, origin + u*points[k] + v*points[k+1] + w*points[k+2])
      }
    }
    return far
  }
}

// Check triangles, not just the few prop centres with physics colliders.
// A triangle's projected box contains its whole face. Bucket nearby boxes
// together for the many frames when nobody is within reach of that prop.
function furniture(camp: THREE.Object3D) {
  type Box = { l: number; r: number; b: number; t: number; name: string }
  type Face = Box & { mesh: THREE.Mesh; k: number }
  const bins = new Map<string, Box & { faces: Face[] }>()
  const triangle = new THREE.Triangle(), point = new THREE.Vector3(), nearest = new THREE.Vector3()
  function toFace(face: Face, x: number, z: number) {
    const { index, attributes: { position } } = face.mesh.geometry
    let k = face.k
    for (const vertex of [triangle.a, triangle.b, triangle.c]) {
      vertex.fromBufferAttribute(position, index?.getX(k) ?? k).y = 0
      k++
    }
    point.set(x, 0, z)
    return triangle.closestPointToPoint(point, nearest).distanceToSquared(point)
  }
  camp.traverseVisible(mesh => {
    if (!(mesh instanceof THREE.Mesh) || !/^(Yeti camp (frame|wool|festive)|Hearth stones)/.test(mesh.name)) return
    const { index, attributes: { position: p } } = mesh.geometry
    const margin = mesh.name.startsWith('Hearth') ? .6 : .05
    for (let k = 0; k < (index?.count ?? p.count); k += 3) {
      const i = index?.getX(k) ?? k, j = index?.getX(k+1) ?? k+1, n = index?.getX(k+2) ?? k+2
      const l = Math.min(p.getX(i), p.getX(j), p.getX(n)), r = Math.max(p.getX(i), p.getX(j), p.getX(n))
      const b = Math.min(p.getZ(i), p.getZ(j), p.getZ(n)), t = Math.max(p.getZ(i), p.getZ(j), p.getZ(n))
      const key = `${Math.floor(l)},${Math.floor(b)},${margin}`
      if (!bins.has(key)) bins.set(key, { l, r, b, t, name: mesh.name, faces: [] })
      const bin = bins.get(key)!
      bin.l = Math.min(bin.l, l); bin.r = Math.max(bin.r, r)
      bin.b = Math.min(bin.b, b); bin.t = Math.max(bin.t, t)
      bin.faces.push({ l, r, b, t, name: mesh.name, mesh, k })
    }
  })
  const groups = [...bins.values()]
  for (const name of ['frame', 'wool', 'festive', 'Hearth']) {
    expect(groups.some(g => g.faces.some(f => f.name.includes(name))), name).toBe(true)
  }
  const distance2 = (p: Box, x: number, z: number) =>
    Math.max(0, p.l - x, x - p.r)**2 + Math.max(0, p.b - z, z - p.t)**2
  return (i: number, x: number, z: number, time: number | string) => {
    for (const bin of groups) {
      const margin = bin.name.startsWith('Hearth') ? .6 : .05
      const limit = (coatRadius(i) - .025 + margin)**2
      if (distance2(bin, x, z) >= limit) continue
      for (const face of bin.faces) if (distance2(face, x, z) < limit && toFace(face, x, z) < limit)
        throw Error(`Walker ${i} at ${x},${z} within ${margin} of ${face.name} at ${time}: ${nearest.x},${nearest.z}`)
    }
  }
}

it('leaves five centimetres between dressed Yetis for a full Glacial day, including the baby', () => {
  const seed = 526290, start = 1_800_000_000
  let now = start
  setDayClock(() => now)
  setWorldPeople(() => [{ id: 7, x: 0, y: 4000, z: 0, radius: 2 }])
  setCelebrationOverride('winter-solstice')
  applyPlanet('ice', seed, { nameSeed: canonicalNameSeed('ice'), source: 'preset', fresh: true })
  snapSeaLevel()
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = {
    scene, camera, world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, isPaused: false,
    coveredIdle: false, worldDrawDue: () => false, add: (system: unknown) => system, remove() {},
  } as unknown as Game
  const terrain = new ProceduralTerrain(game, seed)
  // Exercise all villagers even while the camera watches the outdoor fire.
  const interior = vi.spyOn(terrain.caverns, 'interiorVisible').mockReturnValue(true)
  const family = (terrain as unknown as { fauna: CastHandle }).fauna.glacial!
  try {
    const { hearth: h, seats, approach: a } = family.plans.gathering!
    camera.position.set(h.x, h.y + 6, h.z)
    camera.updateMatrixWorld()
    family.update(.1)
    family.update(30.1)
    const roots = scene.getObjectByName('Glacial residents')!.children.filter(n => /Yeti/.test(n.name) && !(n instanceof THREE.Mesh))
    const rider = YETI_FAMILY.length
    const villagers = roots.filter(root => root.name.startsWith('Cavern Yeti'))
    expect(villagers.length).toBeGreaterThan(6)
    expect(roots).toHaveLength(rider + 1 + villagers.length)
    const independent = roots.filter((_, i) => i !== rider)
    const carrier = YETI_FAMILY.findIndex(m => m.carries)
    const bodies = independent.map(() => [] as THREE.SkinnedMesh[])
    scene.traverse(m => {
      if (!(m instanceof THREE.SkinnedMesh)) return
      let root: THREE.Object3D | null = m.skeleton.bones[0]
      while (root && !roots.includes(root)) root = root.parent
      if (!root) return
      const i = roots.indexOf(root)
      bodies[i === rider ? carrier : independent.indexOf(root)].push(m)
    })
    expect(bodies).toHaveLength(YETI_FAMILY.length + villagers.length)
    for (const body of bodies) {
      expect(body.some(m => m.name.endsWith('near coat'))).toBe(true)
      expect(body.some(m => m.name.endsWith('festive outfit'))).toBe(true)
    }
    expect(bodies[carrier].some(m => m.name.endsWith('near wool pack'))).toBe(true)
    expect(bodies[carrier].some(m => m.name.includes('baby, near coat'))).toBe(true)
    const support = bodies.map(silhouette)
    const check = furniture(scene.getObjectByName('Yeti camp')!)
    // A parked truck bends the rear approaches toward the tree. Check
    // the whole bend against the actual props, including between frames.
    for (const { index, member } of family.residents.yeti) {
      const leg = member.legs.find(l => !l.still)
      if (!leg) continue
      const parked = outsideTrack(family.plans.gathering!, member, index)?.(leg.path)
      if (!parked) continue
      for (let k = 0; k < parked.x.length; k++) {
        const x = parked.x[k] - h.x, z = parked.z[k] - h.z
        check(index, x*a.z - z*a.x, x*a.x + z*a.z, 'parked approach')
      }
    }
    function clearance(t: number) {
      let home = 0, grown = false
      for (const { pose, index } of family.residents.yeti) {
        const x = pose.x - h.x, z = pose.z - h.z
        if (x*x + z*z >= 25*25) continue
        home++
        const age = YETI_FAMILY[index].age
        grown ||= age === 'elder' || age === 'adult'
        if (x*x + z*z < 14*14) check(index, x*a.z - z*a.x, x*a.x + z*a.z, t)
      }
      if (home < 3 || !grown) throw Error(`Only ${home} at the fire at ${t}, grown host: ${grown}`)
    }
    const day = effectiveDayLength()
    // Conservative horizontal reach per Yeti from its root position, derived from its dressed
    // bounding boxes plus stride/arm-swing margin so pairs far apart never burn matrix updates.
    const bound = new Float64Array(bodies.length)
    for (const root of roots) root.updateWorldMatrix(true, true)
    for (let i = 0; i < bodies.length; i++) {
      const p = independent[i].position
      let r = 0
      for (let k = 0; k < 8; k++) {
        const angle = k * Math.PI / 4, x = Math.cos(angle), z = Math.sin(angle)
        r = Math.max(r, support[i](x, z, 'box') - (p.x * x + p.z * z))
      }
      bound[i] = Math.max(r + 1.2, 2.5)
    }
    const updatedAt = new Int32Array(bodies.length).fill(-1)
    const outdoorCount = YETI_FAMILY.length
    const isMoving = new Uint8Array(bodies.length)
    let tickIdx = 0
    let minimum = Infinity, walked = false, seated = false, comparisons = 0
    let worst = ''
    for (let t = .25; t <= day; t += .25) {
      tickIdx++
      now = start + t
      family.update(30.1 + t)
      clearance(t)
      isMoving.fill(0)
      for (const one of family.residents.yeti) {
        if (one.pose.speed > 0 || one.pose.rest <= .95) isMoving[one.index] = 1
      }
      walked ||= family.residents.yeti.some(one => one.pose.speed > 0)
      seated ||= family.residents.yeti.every(({ pose, index }) => pose.rest > .9 &&
        Math.hypot(pose.x - seats[index].x, pose.z - seats[index].z) < .01)
      const checkIdle = tickIdx % 4 === 0
      for (let i = 1; i < bodies.length; i++) for (let j = 0; j < i; j++) {
        // Indoor cavern villagers stand planted all day; checking their idle cycle over the first 60 s
        // and periodically thereafter avoids 6,480 identical skinning passes per villager pair.
        if (i >= outdoorCount && j >= outdoorCount && t > 60 && tickIdx % 16 !== 0) continue
        // When both outdoor Yetis are seated still at the hearth, sample their idle sway every 1 s
        // while keeping full 0.25 s cadence whenever either Yeti is moving or transitioning.
        if (!isMoving[i] && !isMoving[j] && !checkIdle) continue
        const a = independent[i].position, b = independent[j].position
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz)
        if (d > bound[i] + bound[j] + .25) continue
        if (updatedAt[i] !== tickIdx) {
          independent[i].updateWorldMatrix(true, true)
          if (i === carrier) roots[rider].updateWorldMatrix(true, true)
          updatedAt[i] = tickIdx
        }
        if (updatedAt[j] !== tickIdx) {
          independent[j].updateWorldMatrix(true, true)
          if (j === carrier) roots[rider].updateWorldMatrix(true, true)
          updatedAt[j] = tickIdx
        }
        const x = dx / d, z = dz / d
        // A separating plane covers every triangle, including the hair tips.
        comparisons++
        let gap = -support[j](-x, -z, 'box', tickIdx) - support[i](x, z, 'box', tickIdx)
        if (gap < .05) gap = -support[j](-x, -z, 'vertices', tickIdx) - support[i](x, z, 'vertices', tickIdx)
        if (gap < .05) gap = -support[j](-x, -z, 'skin', tickIdx) - support[i](x, z, 'skin', tickIdx)
        if (!Number.isFinite(gap)) throw Error(`Invalid coat gap for ${i} and ${j} at ${t}`)
        if (gap < minimum) worst = `${i} and ${j} at ${t}, centres ${d}`
        minimum = Math.min(minimum, gap)
      }
    }
    console.info('Glacial coat clearance lower bound', { h, day, comparisons, minimum, worst, seated, walked })
    expect(minimum, worst).toBeGreaterThanOrEqual(.05)
    expect(walked && seated).toBe(true)
    // A car requesting the aisle moves the two back rows and both front
    // seats. Check the entire transfer as well as the outside places.
    const group = family.plans.yeti!.group
    const dusk = group.cycle + family.plans.campRest!.arrive - group.phase
    const car = { id: 8, x: h.x - 5*a.x, y: h.y + 1, z: h.z - 5*a.z, driving: true }
    for (let tick = 0; tick <= 180; tick++) {
      const t = dusk + 35 + tick / 10
      const cars = tick < 120 ? [car] : []
      family.residents.watch(cars, t, .1)
      for (const one of family.residents.yeti) family.residents.advance(one, t, t, [], cars)
      clearance(t)
    }
  } finally {
    interior.mockRestore()
    terrain.dispose()
    game.world.free()
    setDayClock(roomSeconds)
    setWorldPeople(() => [])
    setCelebrationOverride('auto')
  }
// 77 to 119 s in 38 suites on 28 December 2026. Once a busy machine took it past 120 s, and by itself it passed on the same commit: the limit is for a hang.
}, 300_000)
