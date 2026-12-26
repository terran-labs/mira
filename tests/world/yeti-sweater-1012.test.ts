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
// The sweater is sewn as three disjoint panels, followed by accessories.
// Read the actual knit triangles, including the dip in the collar.
function sweater(mesh: THREE.SkinnedMesh, posed = false) {
  const place = skinPlacer(mesh, new THREE.Matrix4())
  const { position } = mesh.geometry.attributes, index = mesh.geometry.index!.array
  let i = 0
  const panel = () => {
    const triangles: THREE.Triangle[] = []
    let last = index[i]
    while (i < index.length && index[i] <= last) {
      const a = index[i++], b = index[i++], c = index[i++]
      last = Math.max(last, a, b, c)
      triangles.push(posed ? new THREE.Triangle(place(a, new V()), place(b, new V()), place(c, new V()))
        : new THREE.Triangle().setFromAttributeAndIndices(position, a, b, c))
    }
    const bounds = new THREE.Box3().setFromPoints(triangles.flatMap(t => [t.a, t.b, t.c]))
    return { triangles, bounds, axis: bounds.getCenter(new V()) }
  }
  return [panel(), panel(), panel()]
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

it.each([true, false])('keeps guard hairs inside the sweater and restores them on undressing (mobile %s)', mobile => {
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
  const wardrobe = createYetiCelebrationWardrobe(group, targets, null, mobile)
  const restored = () => coats.forEach((pair, i) => pair.forEach((mesh, j) => expect(mesh.geometry === original[i][j]).toBe(true)))
  try {
    wardrobe.sync(cycle)
    const failures: string[] = []
    targets.forEach((t, i) => {
      expect(coats[i]).toHaveLength(2)
      const panels = wearing(i) && sweater(wardrobe.meshes[i])
      for (const [j, m] of coats[i].entries()) {
        if (!panels) { expect(m.geometry === original[i][j]).toBe(true); continue }
        const { locks, outside } = inspect(m, t, panels)
        expect(locks).toBeGreaterThan(0)
        if (outside) failures.push(i + ' ' + m.name + ' ' + outside)
      }
    })
    for (const pose of [{ wave: 1 }, { sit: .5 }, { sit: 1, huddle: 1 }, { sit: 1 }, { sit: 1, pat: true },
      { sit: .92, wave: .75 }, { pace: 1, stride: .25 }, { pace: 1, stride: .75 }]) {
      for (const apply of poseModels) apply({ ...yetiLookAtRest(), ...pose })
      group.updateMatrixWorld(true)
      wardrobe.sync(cycle)
      for (const [i, t] of targets.entries()) {
        if (!wearing(i)) continue
        const panels = sweater(wardrobe.meshes[i], true)
        for (const m of coats[i]) {
          const { outside } = inspect(m, t, panels, true)
          if (outside) failures.push(i + ' ' + m.name + ' ' + outside + ' ' + JSON.stringify(pose))
        }
      }
    }
    expect(failures).toEqual([])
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
