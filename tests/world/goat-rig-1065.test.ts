import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { GOAT_MEMBERS } from '../../src/world/creatures/worldFauna/goatHabitat'
import { mountainGoat } from '../../src/world/creatures/worldFauna/mountainGoat'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const family = ['nanny', 'kid', 'yearling', 'billy'] as const

// A rigid edge across a bend creases even when both endpoints have legal weights.
function checkSkin(mesh: THREE.SkinnedMesh) {
  const { skinWeight: w, skinIndex: id, position } = mesh.geometry.attributes
  const bones = mesh.skeleton.bones
  const shared = new Set<string>()
  for (let i = 0; i < position.count; i++) {
    let sum = 0
    for (let k = 0; k < 4; k++) {
      const weight = w.getComponent(i, k), bone = bones[id.getComponent(i, k)]
      if (!bone || !(weight >= 0 && weight <= 1)) throw Error(`Invalid weight at ${mesh.name} vertex ${i}`)
      sum += weight
      if (weight > 0 && weight < 1) shared.add(bone.name)
    }
    if (Math.abs(sum - 1) > 1e-6) throw Error(`Weights sum to ${sum} on ${mesh.name} vertex ${i}`)
  }
  const indices = mesh.geometry.index!.array
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i], b = indices[i % 3 === 2 ? i - 2 : i + 1]
    if (w.getX(a) === 1 && w.getX(b) === 1 && id.getX(a) !== id.getX(b)) {
      throw Error(`Rigid seam on ${mesh.name} from ${bones[id.getX(a)].name} to ${bones[id.getX(b)].name}`)
    }
  }
  if (mesh.name.includes('near coat')) {
    for (const bone of bones) {
      if (/Pelvis|Loin|Chest|neck|Neck|Poll|blade|upper arm|thigh|forearm|gaskin|cannon/.test(bone.name)) {
        expect(shared.has(bone.name), bone.name).toBe(true)
      }
    }
  }
}

describe.each([false, true])('Goat family, mobile %s', mobile => {
  it('bends through the neck and limb roots and keeps the planted soles fixed', () => {
    const palette = materials(mobile), batch = new FaunaBatch(), top = new THREE.Group()
    const ground = (x: number, z: number) => .12 * x - .16 * z
    try {
      const goats = family.map((kind, i) => {
        const spec = GOAT_MEMBERS[i], root = joint(top, kind)
        root.scale.setScalar(spec.scale)
        const member = { spec, legs: [], seed: 37, x: 0, z: 0, hx: 1, hz: 0 }
        const model = mountainGoat({ batch, palette, mobile, random: randomStream(37 + i) },
          root, kind, spec.species.legs, trunkHeight(member), ground)
        return { ...model, member }
      })
      batch.build(top, palette.fur, palette.polished, false)
      const meshes = top.children.filter((o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh && o.name.includes(', '))
      expect(meshes.length).toBeGreaterThan(0)
      for (const mesh of meshes) checkSkin(mesh)
      const sole = new THREE.Vector3(), vertex = new THREE.Vector3()
      for (const { rig, animate, member } of goats) {
        const { scale, species } = member.spec
        const pose = newCreaturePose(species.legs.length)
        pose.pitch = Math.atan(.12)
        pose.roll = Math.atan(.16)
        for (const [i, leg] of species.legs.entries()) {
          const foot = pose.feet[i]
          foot.x = leg.footX * scale
          foot.z = leg.footZ * scale
          foot.y = ground(foot.x, foot.z)
        }
        // The body turns over three planted hooves while one swings. Include
        // both ends of the graze and a look back across the shoulder.
        for (let j = 0; j <= 12; j++) {
          const t = j / 12
          pose.yaw = .2 * Math.sin(t * Math.PI)
          pose.hx = Math.cos(pose.yaw)
          pose.hz = -Math.sin(pose.yaw)
          const raised = pose.feet[0]
          raised.swing = t
          raised.y = ground(raised.x, raised.z) + species.walk.lift * scale * Math.sin(t * Math.PI)
          applyCreaturePose(rig, member, pose)
          animate(t, { feed: Math.max(0, 1 - t * 2), alert: Math.max(0, 2*t - 1), turn: 2.3,
            pace: Math.sin(t * Math.PI), stride: t, rest: 0 })
          applyCreatureLegs(rig, member, pose)
          top.updateMatrixWorld(true)
          for (const [i, leg] of rig.legs.entries()) {
            const foot = pose.feet[i]
            const p = leg.foot.getWorldPosition(sole)
            expect(Math.hypot(p.x - foot.x, p.y - foot.y, p.z - foot.z)).toBeLessThan(1e-6)
          }
          for (const mesh of meshes) {
            if (!mesh.name.startsWith(rig.root.name + ',')) continue
            const placed = skinPlacer(mesh, new THREE.Matrix4())
            for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
              if (!Number.isFinite(placed(i, vertex).lengthSq())) throw Error(`Nonfinite ${mesh.name} vertex ${i}`)
            }
          }
        }
      }
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
})
