import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { BOUND_SLOPE, legOn, turnOnSpot, type CreatureLeg, type CreatureMember, type CreaturePath } from '../../src/world/creatures/plan'
import { newCreaturePose, pathSeat, settlePose, standPose, walkPose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { GOAT_MAX_SLOPE, GOAT_MEMBERS, PERCH_SLOPE } from '../../src/world/creatures/worldFauna/goatHabitat'
import { mountainGoat } from '../../src/world/creatures/worldFauna/mountainGoat'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const local = new THREE.Matrix4()
const family = ['nanny', 'kid', 'yearling', 'billy'] as const

// A rigid edge across a bend creases even when both endpoints have legal weights.
function checkSkin(mesh: THREE.SkinnedMesh) {
  const { skinWeight: w, skinIndex: id, position, color } = mesh.geometry.attributes
  // A nonfinite tint turns a whole lock of hair white on the flank.
  expect(color.array.every(Number.isFinite), mesh.name).toBe(true)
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

// A lid can touch the cheek and still blind the goat. Look down the nose
// and across it on a 2 mm grid in the head's frame. Exclude the catchlight
// and the dark skin around the eye from the visible area.
function checkEyes(root: THREE.Object3D, skin: THREE.SkinnedMesh, eyes: THREE.SkinnedMesh) {
  const head = root.getObjectByName('Poll')!.matrixWorld.clone().invert()
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(-1, 0, 0))
  const hit = new THREE.Vector3()
  for (const degrees of [0, 25]) {
    const view = new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(degrees)).multiply(head)
    const width = 160, height = 32
    const depth = new Float32Array(width * height).fill(-Infinity)
    const cornea = new Uint8Array(depth.length), darkEye = cornea.slice(), paleSkin = cornea.slice()
    for (const mesh of [eyes, skin]) {
      const at = skinPlacer(mesh, view)
      const { position, color } = mesh.geometry.attributes
      const points = Array.from({ length: position.count }, (_, i) => at(i, new THREE.Vector3()).multiplyScalar(500))
      const index = mesh.geometry.index!.array
      for (let i = 0; i < index.length; i += 3) {
        const a = points[index[i]], b = points[index[i + 1]], c = points[index[i + 2]]
        const y0 = Math.max(-height / 2, Math.ceil(Math.min(a.y, b.y, c.y)))
        const y1 = Math.min(height / 2 - 1, Math.floor(Math.max(a.y, b.y, c.y)))
        if (y1 < y0 || Math.max(a.x, b.x, c.x) < -40) continue
        const z0 = Math.max(-width / 2, Math.ceil(Math.min(a.z, b.z, c.z)))
        const z1 = Math.min(width / 2 - 1, Math.floor(Math.max(a.z, b.z, c.z)))
        const dark = color.getY(index[i]) < .2
        for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
          ray.origin.set(200, y, z)
          if (!ray.intersectTriangle(a, b, c, false, hit)) continue
          const k = (y + height / 2) * width + z + width / 2
          if (mesh === eyes) cornea[k] = 1
          if (hit.x <= depth[k]) continue
          depth[k] = hit.x
          darkEye[k] = Number(mesh === eyes && dark)
          paleSkin[k] = Number(mesh === skin && !dark)
        }
      }
    }
    for (const side of [0, width / 2]) {
      let exposed = 0, whole = 0, blocked = 0
      for (let row = side; row < depth.length; row += width) {
        let first = -1, last = -1
        for (let k = row; k < row + width / 2; k++) {
          whole += cornea[k]
          if (!darkEye[k]) continue
          if (first < 0) first = k
          last = k
          exposed++
        }
        for (let k = first + 1; k < last; k++) blocked += paleSkin[k]
      }
      const label = `${root.name}, ${degrees} degrees, ${side ? 'right' : 'left'} eye`
      // Even on the far side, a dark curve must remain clear of the lid.
      expect(exposed, label).toBeGreaterThan(whole / 10)
      expect(blocked, label).toBe(0)
    }
  }
}

describe.each([false, true])('Goat family, mobile %s', mobile => {
  it('bends through the neck and limb roots and keeps the planted soles fixed', () => {
    const palette = materials(mobile), batch = new FaunaBatch(), top = new THREE.Group()
    const plane = (x: number, z: number) => .12 * x - .16 * z
    const descent = (x: number) => -PERCH_SLOPE * x
    let ground = plane
    try {
      const goats = family.map((kind, i) => {
        const spec = GOAT_MEMBERS[i], root = joint(top, kind)
        root.scale.setScalar(spec.scale)
        const member = { spec, legs: [], seed: 37, x: 0, z: 0, hx: 1, hz: 0 }
        const model = mountainGoat({ batch, palette, mobile, random: randomStream(37 + i) },
          root, kind, spec.species.legs, trunkHeight(member), (x, z) => ground(x, z))
        return { ...model, member }
      })
      batch.build(top, palette.fur, palette.polished, false)
      const meshes = top.children.filter((o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh && o.name.includes(', '))
      expect(meshes.length).toBeGreaterThan(0)
      for (const mesh of meshes) checkSkin(mesh)
      top.updateMatrixWorld(true)
      const normal = new THREE.Vector3(-ground(1, 0), 1, -ground(0, 1)).normalize()
      const sole = new THREE.Vector3(), vertex = new THREE.Vector3()
      for (const { rig, animate, member } of goats) {
        ground = plane
        const { scale, species } = member.spec
        const skin = meshes.find(m => m.name === rig.root.name + ', near coat')!
        const eyes = meshes.find(m => m.name === rig.root.name + ', near eyes and nose')!
        checkEyes(rig.root, skin, eyes)
        const rest = skinPlacer(skin, new THREE.Matrix4())
        const { position, skinIndex, skinWeight } = skin.geometry.attributes
        // The top of each socket must move with the limb. A blend entirely
        // below the opening still leaves a hard cuff at the shoulder or hip.
        const uses = new Uint8Array(position.count)
        for (const i of skin.geometry.index!.array) uses[i]++
        // A belly vertex pulled towards whichever leg was nearest made a
        // tooth in the outline on every stride, even with normalized weights.
        const limbBones = new Map<THREE.Object3D, number>()
        for (const [j, leg] of rig.legs.entries()) {
          for (const bone of [leg.upper, leg.lower, leg.cannon, leg.foot]) limbBones.set(bone, j)
        }
        const legShare = rig.legs.map(() => new Float32Array(position.count))
        for (let i = 0; i < position.count; i++) {
          if (uses[i] < 2) continue
          for (let k = 0; k < 4; k++) {
            const bone = skin.skeleton.bones[skinIndex.getComponent(i, k)]
            const j = limbBones.get(bone)
            if (j !== undefined) legShare[j][i] += skinWeight.getComponent(i, k)
          }
        }
        const index = skin.geometry.index!.array
        for (let i = 0; i < index.length; i++) {
          const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1]
          if (position.getZ(a) * position.getZ(b) > 0 && position.getX(a) * position.getX(b) > 0) continue
          // Opposing legs must relinquish the belly before reaching a midline.
          if (legShare.some(w => Math.abs(w[a] - w[b]) > .5)) {
            throw Error(`Abrupt pull across ${skin.name} between ${a} and ${b}`)
          }
        }
        const soles = rig.legs.map((leg, j) => {
          const spec = species.legs[j], vertices = []
          let low = Infinity, flank = false
          for (let i = 0; i < position.count; i++) {
            if (uses[i] < 2) continue
            rest(i, vertex)
            if (skinWeight.getX(i) === 1 && skin.skeleton.bones[skinIndex.getX(i)] === leg.foot) {
              vertices.push(i)
              low = Math.min(low, vertex.y)
            }
            if (vertex.y <= spec.hipY * scale || vertex.z * spec.hipZ <= 0) continue
            for (let k = 0; k < 4; k++) {
              const bone = skin.skeleton.bones[skinIndex.getComponent(i, k)]
              if (bone === (spec.fore ? leg.upper.parent : leg.upper) && skinWeight.getComponent(i, k) > 0) flank = true
            }
          }
          expect(flank, leg.upper.name).toBe(true)
          expect(vertices.length).toBeGreaterThan(0)
          return { vertices, low }
        })
        const pose = newCreaturePose(species.legs.length)
        pose.pitch = Math.atan(.12)
        pose.roll = Math.atan(.16)
        for (const [i, leg] of species.legs.entries()) {
          const foot = pose.feet[i]
          foot.x = leg.footX * scale
          foot.z = leg.footZ * scale
          foot.y = ground(foot.x, foot.z)
          foot.hx = 1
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
            pace: Math.sin(t * Math.PI), stride: 2 * t, rest: 0,
            gait: t < .5 ? species.walk : species.fast,
            gaze: t < .5 ? undefined : { eyes: 2.4, head: 2.3, neck: 2.1, chest: 1.9 } })
          applyCreatureLegs(rig, member, pose)
          top.updateMatrixWorld(true)
          const draw = skinPlacer(skin, new THREE.Matrix4())
          for (const [i, leg] of rig.legs.entries()) {
            const foot = pose.feet[i]
            leg.lower.localToWorld(vertex.set(0, -species.legs[i].lower, 0))
            expect(vertex.distanceTo(leg.cannon.getWorldPosition(sole))).toBeLessThan(1e-6)
            if (!foot.swing) {
              // The lowest rendered point has the same clearance perpendicular
              // to the plane as on level ground, even as the trunk turns.
              const { vertices, low } = soles[i]
              let gap = Infinity
              for (const v of vertices) gap = Math.min(gap, draw(v, vertex).dot(normal))
              expect(gap).toBeCloseTo(low, 6)
            }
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

        // Downhill the poll could hit its stop at full reach. Uphill the
        // nose could cross the ground on the way down and on the way up.
        for (const uphill of [false, true]) {
          ground = uphill ? (x: number) => -descent(x) : descent
          rig.tread = ground
          const grazing = newCreaturePose(4)
          standPose(member, { x: 0, z: 0, hx: 1, hz: 0 }, ground, grazing)
          settlePose(member, ground, grazing)
          let lowest = Infinity
          for (const [i, feed] of [.65, .8, .9, 1, 1, 1, .9, .8, .65].entries()) {
            applyCreaturePose(rig, member, grazing)
            animate(5 + (i - 3) * .34, { feed, alert: 0, turn: 0, pace: 0, stride: 0, rest: 0 })
            applyCreatureLegs(rig, member, grazing)
            top.updateMatrixWorld(true)
            const draw = skinPlacer(skin, new THREE.Matrix4())
            for (let i = 0; i < position.count; i++) {
              if (uses[i] < 2 || !/Poll|Mandible/.test(skin.skeleton.bones[skinIndex.getX(i)].name)) continue
              draw(i, vertex)
              lowest = Math.min(lowest, vertex.y - ground(vertex.x, vertex.z))
            }
          }
          expect(Number.isFinite(lowest)).toBe(true)
          expect(lowest, `${skin.name} grazing ${uphill ? 'uphill' : 'downhill'}`).toBeGreaterThan(-.02)
        }
      }
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
})

// A bone that passed level turned half round about its own length in one frame, and the coat wrung round with it: on a
// kid about once a second (#1148). Somebody sees that as a leg that flickers.
it('turns no bone of a leg far in one frame, on its rounds or at rest, on the flat, uphill and down', () => {
  // A kid's legs swing a third faster than its mother's. On its rounds of a real world (seed 894493) no bone passes 53
  // degrees; at a full bound straight up or down the steepest slope here, a foreleg folded under the shoulder gets to
  // about 75. That is quick, and no flip: a flip is 180.
  const MOST = 60, STEEP_KID = 80, FRAME = 1 / 60
  const palette = materials(true), batch = new FaunaBatch(), top = new THREE.Group()
  let rise = 0
  const ground = (x: number) => rise * x
  const found: string[] = []
  try {
    for (const [i, kind] of family.entries()) {
      const spec = GOAT_MEMBERS[i], { species, scale } = spec, root = joint(top, kind)
      root.scale.setScalar(scale)
      const member: CreatureMember = { spec, legs: [], seed: 37, x: 0, z: 0, hx: 1, hz: 0 }
      const { rig, animate } = mountainGoat({ batch, palette, mobile: true, random: randomStream(37 + i) }, root, kind, species.legs, trunkHeight(member), ground)
      const bones = rig.legs.flatMap(leg => [leg.upper, leg.lower, leg.cannon, leg.foot])
      const were = bones.map(() => new THREE.Quaternion()), now = new THREE.Quaternion()
      // The planner bounds over nothing steeper than BOUND_SLOPE: .70 is the most on every round of five Alpine
      // worlds, measured under a body's length. A little more, for ground that is uneven within that length.
      for (const gait of [species.walk, species.fast]) for (const way of [0, 1, -1]) {
        rise = way * (gait.bound ? BOUND_SLOPE + .05 : GOAT_MAX_SLOPE)
        // Off from a stand, ten metres straight on, a graze and a rest there, and a turn on the spot.
        const n = 201, length = 10, path: CreaturePath = {
          n, ds: length / (n - 1), length, x: Float64Array.from({ length: n }, (_, k) => k * length / (n - 1)), z: new Float64Array(n),
          hx: new Float64Array(n).fill(1), hz: new Float64Array(n), u: new Float64Array(n),
        }
        const pose = newCreaturePose(4), seat = { x: 0, z: 0, hx: 1, hz: 0 }
        let clock = 0, worst = 0, says = ''
        const frame = (at: string, look: { feed?: number; rest?: number }) => {
          settlePose(member, ground, pose)
          applyCreaturePose(rig, member, pose)
          animate(clock, { feed: 0, alert: 0, turn: 0, rest: 0, ...look, pace: Math.min(1, pose.speed / (species.walk.speed * scale)), stride: pose.stride, gait: pose.gait })
          applyCreatureLegs(rig, member, pose)
          root.updateMatrixWorld(true)
          for (const [b, bone] of bones.entries()) {
            const turned = THREE.MathUtils.radToDeg(now.setFromRotationMatrix(local.extractRotation(bone.matrixWorld)).angleTo(were[b]))
            if (clock && turned > worst) { worst = turned; says = `${bone.name}, ${at}` }
            were[b].copy(now)
          }
          clock += FRAME
        }
        const walk = (leg: CreatureLeg, name: string) => {
          const from = { ...seat }
          for (let t = 0; t < leg.pre + leg.move + leg.post; t += FRAME) {
            walkPose(member, leg, t, from, ground, pose)
            frame(`${t.toFixed(2)} s into its ${name}`, {})
          }
          pathSeat(leg.path, true, seat)
        }
        walk(legOn(path, gait, scale, gait.speed * scale, 0), gait === species.walk ? 'walk' : 'bound')
        const ease = (t: number) => THREE.MathUtils.smoothstep(Math.min(t, 4 - t), .4, 2)
        for (let t = 0; t < 8; t += FRAME) {
          standPose(member, seat, ground, pose)
          frame(`${t.toFixed(2)} s into its stand`, { feed: ease(t), rest: ease(t - 4) })
        }
        walk(turnOnSpot(spec, seat.x, seat.z, 1, 0, -.8, .6, 0)!, 'turn')
        if (!(worst < (kind === 'kid' && gait.bound && way ? STEEP_KID : MOST))) found.push(`${kind}, slope ${rise}: ${worst.toFixed(1)} degrees, ${says}`)
      }
    }
    expect(found).toEqual([])
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
