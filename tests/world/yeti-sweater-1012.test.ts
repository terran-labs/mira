import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { celebrationById } from '../../src/world/creatures/celebrations'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { yeti, yetiLookAtRest, type YetiLook } from '../../src/world/creatures/glacialFauna/yeti'
import { YETI_FAMILY, YETI_RIDER } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { createYetiCelebrationWardrobe, YETI_OUTFIT_RANGE, type YetiWardrobeTarget } from '../../src/world/creatures/glacialFauna/yetiCelebration'
import { newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { foldKnees, restHands } from '../../src/world/creatures/glacialFauna/yetiHands'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'

const V = THREE.Vector3

function checkKnit(mesh: THREE.SkinnedMesh) {
  const { position, normal, uv, skinIndex, skinWeight } = mesh.geometry.attributes
  const index = mesh.geometry.index!.array
  // A wrap from the last stitch back to zero packs several repeats into one triangle.
  for (let i = 0; i < index.length; i += 3) {
    const a = uv.getX(index[i]), b = uv.getX(index[i + 1]), c = uv.getX(index[i + 2])
    if (Math.max(a, b, c) - Math.min(a, b, c) > .5) throw new Error(mesh.name + ' stretches a column of stitches')
  }
  const starts = new Map<string, number>()
  let seams = 0
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i)
    if (!Number.isInteger(u)) continue
    const key = [position.getX(i), position.getY(i), position.getZ(i), uv.getY(i)].join(',')
    if (u === 0) starts.set(key, i)
    const first = starts.get(key)
    if (!u || first === undefined) continue
    seams++
    for (const attr of [normal, skinIndex, skinWeight]) {
      for (let j = 0; j < attr.itemSize; j++) {
        if (attr.getComponent(first, j) !== attr.getComponent(i, j)) throw new Error(mesh.name + ' splits at the seam')
      }
    }
  }
  expect(seams).toBeGreaterThan(0)
}

// The last two panels of a hat are the crown and tuft. Seen from above,
// every stitch in the open top of the hat must be inside the wool.
function checkTuft(mesh: THREE.SkinnedMesh) {
  // The solid core alone has to cover the crown, even without the near fringe.
  const { position } = mesh.geometry.attributes
  const indices = mesh.geometry.index!.array.subarray(0, mesh.geometry.drawRange.count)
  const starts: number[] = []
  let last = -1
  for (let i = 0; i < indices.length; i += 3) {
    if (indices[i] > last) starts.push(i)
    last = Math.max(last, indices[i], indices[i + 1], indices[i + 2])
  }
  const crown = indices[starts.at(-2)!], tuft = indices[starts.at(-1)!]
  let top = -Infinity
  for (let i = crown; i < tuft; i++) top = Math.max(top, position.getY(i))
  const wool: THREE.Triangle[] = []
  for (let i = starts.at(-1)!; i < indices.length; i += 3)
    wool.push(new THREE.Triangle().setFromAttributeAndIndices(position, indices[i], indices[i + 1], indices[i + 2]))
  const stitch = new THREE.Ray(), hit = new V()
  for (let i = crown; i < tuft; i++) {
    if (position.getY(i) !== top) continue
    stitch.origin.fromBufferAttribute(position, i)
    for (const y of [-1, 1]) {
      stitch.direction.set(0, y, 0)
      expect(wool.some(t => stitch.intersectTriangle(t.a, t.b, t.c, false, hit)), mesh.name).toBe(true)
    }
  }
}

// The sweater is sewn as three disjoint panels, followed by accessories.
// Read the actual knit triangles, including the dip in the collar.
function sweater(mesh: THREE.SkinnedMesh, posed = false) {
  const place = skinPlacer(mesh, new THREE.Matrix4())
  const { position } = mesh.geometry.attributes, index = mesh.geometry.index!.array
  let i = 0
  const panel = (parts = 1) => {
    const triangles: THREE.Triangle[] = []
    for (let part = 0; part < parts; part++) {
      let last = index[i]
      while (i < index.length && index[i] <= last) {
        const a = index[i++], b = index[i++], c = index[i++]
        last = Math.max(last, a, b, c)
        triangles.push(posed ? new THREE.Triangle(place(a, new V()), place(b, new V()), place(c, new V()))
          : new THREE.Triangle().setFromAttributeAndIndices(position, a, b, c))
      }
    }
    const bounds = new THREE.Box3().setFromPoints(triangles.flatMap(t => [t.a, t.b, t.c]))
    return { triangles, bounds, axis: bounds.getCenter(new V()) }
  }
  // Each sleeve has a separate patch for the shoulder cap.
  return [panel(), panel(2), panel(2)]
}

// Bind each covered skin vertex to the triangle above it on the actual sweater.
// Follow that triangle through the pose, including the dip at the throat.
// The outward normal comes from the bind ray, independent of index winding.
function coveredSkin(mesh: THREE.SkinnedMesh, bare: THREE.BufferGeometry, target: YetiWardrobeTarget,
  panels: ReturnType<typeof sweater>) {
  const { position, skinIndex } = bare.attributes
  const probes: { vertex: number; panel: number; face: number; weights: THREE.Vector3; sign: number }[] = []
  const point = new V(), hit = new V(), normal = new V(), ray = new THREE.Ray()
  for (const vertex of new Set(bare.index!.array.subarray(0, bare.userData.bodyLocks.start))) {
    const bone: THREE.Object3D = mesh.skeleton.bones[skinIndex.getX(vertex)]
    const panel = 1 + target.bones.arms.findIndex(a => a.upper === bone || a.lower === bone || a.foot === bone)
    const { axis, triangles, bounds } = panels[panel]
    point.fromBufferAttribute(position, vertex)
    if (point.y < bounds.min.y || point.y > bounds.max.y) continue
    ray.origin.set(axis.x, point.y, axis.z)
    ray.direction.subVectors(point, ray.origin).normalize()
    const face = triangles.findIndex(f => ray.intersectTriangle(f.a, f.b, f.c, false, hit))
    if (face < 0) continue
    const f = triangles[face], weights = new V()
    f.getBarycoord(hit, weights)
    probes.push({ vertex, panel, face, weights, sign: Math.sign(f.getNormal(normal).dot(ray.direction)) })
  }
  expect(probes.length).toBeGreaterThan(0)
  return (posed: ReturnType<typeof sweater>) => {
    const place = skinPlacer(mesh, new THREE.Matrix4())
    const visible = new Set(mesh.geometry.index!.array.subarray(0, mesh.geometry.drawRange.count))
    let outside = 0
    for (const { vertex, panel, face, weights, sign } of probes) {
      if (!visible.has(vertex)) continue
      const f = posed[panel].triangles[face]
      hit.copy(f.a).multiplyScalar(weights.x).addScaledVector(f.b, weights.y).addScaledVector(f.c, weights.z)
      if (place(vertex, point).sub(hit).dot(f.getNormal(normal)) * sign > 1e-5) outside++
    }
    return outside
  }
}

// Clothing must not cut a band out of the hood, legs or forearms.
// Each guard has three private vertices, so its tip identifies it exactly.
function exposedRoots(mesh: THREE.SkinnedMesh, bare: THREE.BufferGeometry, target: YetiWardrobeTarget,
  panels: ReturnType<typeof sweater>) {
  const { position, skinIndex } = bare.attributes
  const { start, end } = bare.userData.bodyLocks
  const index = bare.index!.array
  const shown = new Set(mesh.geometry.index!.array.subarray(0, mesh.geometry.drawRange.count))
  let missing = 0
  for (let i = start; i < end; i += 3) {
    const bone: THREE.Object3D = mesh.skeleton.bones[skinIndex.getX(index[i])]
    const arm = target.bones.arms.findIndex(a => a.upper === bone || a.lower === bone || a.foot === bone)
    const { bounds } = panels[arm + 1]
    const y = (position.getY(index[i]) + position.getY(index[i + 1])) / 2
    if (y > bounds.max.y || y < bounds.min.y) {
      if (!shown.has(index[i + 2])) missing++
    }
  }
  return missing
}

// Identify the comb's triangles from their UVs, independently of how the
// wardrobe hides them. Both corners have the same U and the tip runs along U.
function inspect(mesh: THREE.SkinnedMesh, target: YetiWardrobeTarget, panels: ReturnType<typeof sweater>, posed = false) {
  const place = skinPlacer(mesh, new THREE.Matrix4())
  const { position, skinIndex, uv } = mesh.geometry.attributes, index = mesh.geometry.index!.array
  const ray = new THREE.Ray(), tip = new V(), hit = new V(), other = new V()
  function crosses(triangles: THREE.Triangle[]) {
    ray.direction.subVectors(tip, ray.origin).normalize()
    const length2 = ray.origin.distanceToSquared(tip)
    return triangles.some(t => ray.intersectTriangle(t.a, t.b, t.c, false, hit) && ray.origin.distanceToSquared(hit) < length2)
  }
  let locks = 0, outside = 0
  const shown = Math.min(mesh.geometry.drawRange.count, index.length)
  for (let i = 0; i < shown; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2]
    if (uv.getX(a) !== uv.getX(b) || Math.abs(Math.abs(uv.getY(a) - uv.getY(b)) - .014) > 1e-6 ||
      uv.getX(c) <= uv.getX(a)) continue
    locks++
    const bone: THREE.Object3D = mesh.skeleton.bones[skinIndex.getX(a)]
    const arm = target.bones.arms.findIndex(l => l.upper === bone || l.lower === bone || l.foot === bone)
    const { bounds, axis, triangles } = panels[arm + 1]
    if (posed) {
      place(c, tip)
      place(a, ray.origin).lerp(place(b, other), .5)
    } else {
      tip.fromBufferAttribute(position, c)
      ray.origin.fromBufferAttribute(position, a).lerp(other.fromBufferAttribute(position, b), .5)
    }
    if (Math.max(ray.origin.y, tip.y) < bounds.min.y || Math.min(ray.origin.y, tip.y) > bounds.max.y) continue
    // Every pose checks the segment from the root to the tip against the knit.
    // In the bind pose a radial ray catches even a root already outside the cloth.
    if (crosses(triangles)) outside++
    else if (!posed) {
      ray.origin.set(axis.x, tip.y, axis.z)
      if (crosses(triangles)) outside++
    }
  }
  return { locks, outside }
}

it.each([true, false])('keeps skin and guard hairs inside the sweater and restores them on undressing (mobile %s)', mobile => {
  const group = new THREE.Group(), batch = new FaunaBatch(), palette = materials(mobile)
  const shapes: Record<string, object> = {}
  const poseModels: ((look: YetiLook) => void)[] = []
  const packs: { dispose(): void }[] = []
  const flat = () => 0
  const baby = { ...YETI_RIDER, age: 'baby' as const, carries: false, spec: { ...YETI_RIDER, side: 0, lag: 0 } }
  // Hall residents share the family moulds but wear the next six outfits.
  const hall = [1, 3, 0, 2, 1, 3].map(i => YETI_FAMILY[i])
  const targets: YetiWardrobeTarget[] = [...YETI_FAMILY, baby, ...hall].map((info, index) => {
    const root = joint(group, info.name)
    root.scale.setScalar(info.spec.scale)
    const member = { spec: info.spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: info.salt }
    const make = () => yeti({ mobile, palette, batch, detail: 1, carries: info.carries, random: randomStream(526290 ^ info.salt) },
      root, info.age, 0, info.spec.species.legs, trunkHeight(member))
    const model = info.carries ? make() : batch.alike(shapes[info.age] ??= {}, make)
    if (model.pack) packs.push(model.pack)
    const look = yetiLookAtRest()
    poseModels.push(next => {
      Object.assign(look, next)
      const pose = newCreaturePose(2)
      standPose(member, member, flat, pose)
      settlePose(member, flat, pose)
      model.posture(pose, member, look, flat)
      applyCreaturePose(model.rig, member, pose)
      model.animate(1, look)
      applyCreatureLegs(model.rig, member, pose)
      foldKnees(model.bones, info.spec.species.legs, look.sit)
      restHands(model.bones, look, pose, 1, flat)
    })
    return { index, look, name: info.name, root, bones: model.bones, age: info.age, carries: !!info.carries, seed: info.salt }
  })
  batch.build(group, palette.fur, palette.polished, !mobile)
  const coats = targets.map(t => group.children.filter((m): m is THREE.SkinnedMesh =>
    m instanceof THREE.SkinnedMesh && m.skeleton.bones.some(b => b.uuid === t.bones.pelvis.uuid) && /(?:near|middle) coat$/.test(m.name)))
  const wearing = (i: number) => [0, 1, 3, 5, 6, 8].includes(i % 11)
  const original = coats.map(pair => pair.map(m => m.geometry))
  const cycle = celebrationById('winter-solstice')!
  const wardrobe = createYetiCelebrationWardrobe(group, targets, null, mobile, true)
  const restored = () => coats.forEach((pair, i) => pair.forEach((mesh, j) => expect(mesh.geometry === original[i][j]).toBe(true)))
  try {
    wardrobe.preparation.now()
    wardrobe.sync(cycle)
    const sewing = wardrobe.preparation
    expect(sewing.done).toBe(false)
    for (const _ of sewing.steps()) {
      if (wardrobe.meshes.length || group.children.some(m => m.userData.yetiRoot))
        throw new Error('An unfinished outfit appeared in the village')
    }
    expect(wardrobe.meshes).toHaveLength(targets.length)
    const winter = wardrobe.meshes[0]
    wardrobe.sync(celebrationById('lunar-new-year')!)
    const change = wardrobe.preparation
    change.steps().next()
    expect(wardrobe.meshes[0]).toBe(winter)
    wardrobe.sync(cycle)
    expect(change.done).toBe(true)
    expect(wardrobe.meshes[0]).toBe(winter)
    const atLevel = (level: number) => {
      for (const { root } of targets) {
        root.userData.level = level
        root.userData.dist2 = 9
      }
      wardrobe.sync(cycle)
      return wardrobe.meshes.map(m => Math.min(m.geometry.index!.count, m.geometry.drawRange.count) / 3)
    }
    const near = atLevel(0), far = atLevel(2)
    const failures: string[] = []
    targets.forEach((t, i) => {
      expect(coats[i]).toHaveLength(2)
      checkKnit(wardrobe.meshes[i])
      if (![1, 6].includes(i % 11)) {
        checkTuft(wardrobe.meshes[i])
        expect(near[i] - far[i]).toBeLessThanOrEqual(150)
      }
      const panels = wearing(i) && sweater(wardrobe.meshes[i])
      for (const [j, m] of coats[i].entries()) {
        if (!panels) { expect(m.geometry === original[i][j]).toBe(true); continue }
        const { locks, outside } = inspect(m, t, panels)
        expect(locks).toBeGreaterThan(0)
        expect(exposedRoots(m, original[i][j], t, panels)).toBe(0)
        if (outside) failures.push(i + ' ' + m.name + ' ' + outside)
      }
    })
    atLevel(0)
    const skin = coats.map((pair, i) => wearing(i) ? pair.map((mesh, j) =>
      coveredSkin(mesh, original[i][j], targets[i], sweater(wardrobe.meshes[i]))) : [])
    for (const pose of [{}, { alert: 1, turn: .7 }, { alert: 1, turn: -.7 }, { wave: .6 }, { wave: 1 },
      { sit: .5 }, { sit: 1, huddle: 1 }, { sit: 1 }, { sit: 1, pat: true },
      { sit: .92, wave: .75 }, { pace: 1, stride: .25 }, { pace: 1, stride: .75 }]) {
      for (const apply of poseModels) apply({ ...yetiLookAtRest(), ...pose })
      group.updateMatrixWorld(true)
      wardrobe.sync(cycle)
      for (const [i, t] of targets.entries()) {
        if (!wearing(i)) continue
        const panels = sweater(wardrobe.meshes[i], true)
        for (const [j, m] of coats[i].entries()) {
          const exposed = skin[i][j](panels)
          if (exposed) failures.push(i + ' ' + m.name + ' skin ' + exposed + ' ' + JSON.stringify(pose))
          const { outside } = inspect(m, t, panels, true)
          if (outside) failures.push(i + ' ' + m.name + ' ' + outside + ' ' + JSON.stringify(pose))
        }
      }
    }
    expect(failures).toEqual([])
    // Taking a sweater off while seated restores every triangle, including
    // the bent knees. Standing up then gives back the untouched source mesh.
    for (const apply of poseModels) apply({ ...yetiLookAtRest(), sit: 1 })
    wardrobe.sync(cycle)
    wardrobe.sync(null)
    coats.forEach((pair, i) => pair.forEach((mesh, j) => {
      expect(mesh.geometry.index === original[i][j].index).toBe(true)
      expect(mesh.geometry.drawRange.count).toBe(original[i][j].index!.count)
    }))
    for (const apply of poseModels) apply(yetiLookAtRest())
    wardrobe.sync(null)
    restored()
    wardrobe.sync(cycle)
    wardrobe.preparation.now()
    for (const t of targets) t.root.userData.dist2 = (YETI_OUTFIT_RANGE + 1) ** 2
    wardrobe.sync(cycle)
    restored()
    for (const t of targets) t.root.userData.dist2 = 9
    wardrobe.sync(cycle)
    wardrobe.sync(null)
    restored()
  } finally {
    wardrobe.dispose()
    for (const pack of packs) pack.dispose()
    batch.dispose()
    palette.dispose()
  }
})
