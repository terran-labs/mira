import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { BEAR_FAMILIES, bearSlide, type BearMember } from '../../src/world/creatures/glacialFauna/bearFamily'
import { BEAR_LOOK_COUNT, bearLookAtRest, polarBear, type BearLook } from '../../src/world/creatures/glacialFauna/polarBear'
import { legOn, turnOnSpot, type CreatureLeg } from '../../src/world/creatures/plan'
import { newCreaturePose, settlePose, standPose, walkPose, type CreatureGround } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

function build(info: BearMember, mobile = false, variant = 0) {
  const top = new THREE.Group(), root = joint(top, info.name), palette = materials(mobile), batch = new FaunaBatch()
  const member = { spec: info.spec, seed: info.salt, legs: [], x: 0, z: 0, hx: 1, hz: 0 }
  root.scale.setScalar(member.spec.scale)
  const bear = polarBear({ mobile, batch, palette, random: randomStream(member.seed) }, root,
    info.kind, variant, member.spec.species.legs, trunkHeight(member))
  batch.build(top, palette.fur, palette.polished, false)
  const meshes = (top.children as THREE.SkinnedMesh[]).filter(m => m.isSkinnedMesh && m.name.startsWith(info.name + ','))
  const pose = newCreaturePose(4)
  function run(set: Partial<BearLook>, t: number, ground: CreatureGround = () => 0, hole?: { x: number; z: number }, step?: CreatureLeg) {
    if (step) walkPose(member, step, t, member, ground, pose)
    else standPose(member, member, ground, pose)
    settlePose(member, ground, pose)
    const pace = pose.speed / (member.spec.species.walk.speed * member.spec.scale)
    const look = { ...bearLookAtRest(), pace, stride: pose.stride, ...set }
    bear.posture(pose, member, look, t, ground, hole)
    applyCreaturePose(bear.rig, member, pose)
    bear.animate(t, look)
    applyCreatureLegs(bear.rig, member, pose)
    bear.paws(pose, member)
    top.updateMatrixWorld(true)
    return bear.rig.legs.map(l => l.foot.getWorldPosition(new THREE.Vector3()))
  }
  return { bear, meshes, run, pose, batch, dispose: () => { batch.dispose(); palette.dispose() } }
}

// Select the face once in the bind pose, then follow the skin as the chin
// swings under the nose. Checking just the nose misses a buried lower lip.
function muzzleClearance({ bear, meshes }: ReturnType<typeof build>) {
  const root = bear.rig.root, poll = root.getObjectByName('Poll')!
  const point = new THREE.Vector3(), world = new THREE.Matrix4()
  const face = root.worldToLocal(poll.getWorldPosition(point)).x
  const close = meshes.filter(m => m.name.includes(', near ')).map(mesh => {
    const { position } = mesh.geometry.attributes, vertices: number[] = []
    for (let i = 0; i < position.count; i++) if (position.getX(i) > face) vertices.push(i)
    return { mesh, vertices }
  })
  return (ground: CreatureGround) => {
    let low = Infinity
    for (const { mesh, vertices } of close) {
      const place = skinPlacer(mesh, world)
      for (const i of vertices) {
        place(i, point)
        low = Math.min(low, point.y - ground(point.x, point.z))
      }
    }
    return low
  }
}

describe('Glacial polar bears', () => {
  it.each(Array.from({ length: BEAR_LOOK_COUNT }, (_, i) => i))(
    'keeps skin bound through the spine, neck and limb roots at every distance for look %i', variant => {
      for (const mobile of [false, true]) for (const info of BEAR_FAMILIES.flat()) {
        const { meshes, batch, dispose } = build(info, mobile, variant)
        expect(meshes.length).toBeGreaterThan(0)
        const bones = meshes[0].skeleton.bones
        expect(bones.length).toBeLessThanOrEqual(32)
        console.info(info.name, variant, mobile ? 'mobile' : 'desktop', batch.triangles, bones.length, meshes.map(m => m.geometry.attributes.position.count))
        for (const mesh of meshes) {
          const { skinWeight: w, skinIndex: slot } = mesh.geometry.attributes
          const blended = new Set<string>()
          for (let i = 0; i < w.count; i++) {
            let sum = 0
            for (let k = 0; k < 4; k++) {
              const bone = bones[slot.getComponent(i, k)], share = w.getComponent(i, k)
              if (!bone || !(share >= 0 && share <= 1)) throw new Error('Invalid joint in ' + mesh.name)
              sum += share
              if (share > .01 && share < .99) blended.add(bone.name)
            }
            if (!(Math.abs(sum - 1) < 1e-5)) throw new Error('Unbound skin in ' + mesh.name)
          }
          // A single edge spanning a change of rigid joints leaves a hard crease in a bend.
          const edges = mesh.geometry.index!.array
          for (let j = 0; j < edges.length; j++) {
            const a = edges[j], b = edges[j % 3 === 2 ? j - 2 : j + 1]
            if (w.getX(a) === 1 && w.getX(b) === 1 && slot.getX(a) !== slot.getX(b)) {
              throw new Error(mesh.name + ' rigid seam between ' + bones[slot.getX(a)].name + ' and ' + bones[slot.getX(b)].name)
            }
          }
          if (mesh.name.endsWith('coat')) for (const bone of bones) {
            if (/Pelvis|Loin|Chest|[Nn]eck|Poll|blade|thigh|upper arm/.test(bone.name)) {
              expect(blended.has(bone.name), mesh.name + ' ' + bone.name).toBe(true)
            }
          }
        }
        dispose()
      }
    })

  it('covers both eyes with skin when the bear closes its lids', () => {
    const ray = new THREE.Ray(), hit = new THREE.Vector3()
    for (const mobile of [false, true]) for (const info of BEAR_FAMILIES[0].slice(0, 2)) {
      const { run, bear, meshes, dispose } = build(info, mobile)
      const head = bear.rig.root.getObjectByName('Poll')!
      const coat = meshes.find(m => m.name.endsWith('near coat'))!
      const glass = meshes.find(m => m.name.endsWith('near eyes and nose'))!
      const eye = glass.skeleton.bones.findIndex(b => b.name === 'Gaze')
      const { skinIndex } = glass.geometry.attributes
      const index = coat.geometry.index!.array
      for (const rest of [0, 1]) {
        run({ rest }, 2.7)
        const into = head.matrixWorld.clone().invert()
        const iris = skinPlacer(glass, into), skin = skinPlacer(coat, into)
        const points = Array.from({ length: coat.geometry.attributes.position.count }, (_, i) => skin(i, new THREE.Vector3()))
        // Look straight out from the cornea. A closed lid must cover the
        // edges of the eye too, where the corners travel the least.
        const visible = new Set<number>()
        for (let i = 0; i < skinIndex.count; i++) {
          if (skinIndex.getX(i) !== eye) continue
          iris(i, ray.origin)
          const side = Math.sign(ray.origin.z)
          ray.direction.set(.54, .29, .79 * side).normalize()
          let covered = false
          for (let j = 0; j < index.length; j += 3) {
            const a = points[index[j]], b = points[index[j + 1]], c = points[index[j + 2]]
            if (a.x < 0 && b.x < 0 && c.x < 0) continue
            if (ray.intersectTriangle(c, b, a, true, hit)) { covered = true; break }
          }
          if (!covered) visible.add(side)
        }
        expect(visible.size, info.name).toBe(rest ? 0 : 2)
      }
      dispose()
    }
  })

  it('closes the seated haunch at every distance and keeps the top of the knee facing up', () => {
    for (const mobile of [false, true]) {
      const { run, bear, meshes, dispose } = build(BEAR_FAMILIES[1][0], mobile)
      run({ sit: 1 }, 0)
      const into = bear.rig.root.matrixWorld.clone().invert()
      for (const mesh of meshes.filter(m => m.name.endsWith('coat'))) {
        const { position, normal, skinWeight, skinIndex } = mesh.geometry.attributes
        const index = mesh.geometry.index!.array
        const place = skinPlacer(mesh, into)
        const points = Array.from({ length: position.count }, (_, i) => place(i, new THREE.Vector3()))
        // Weld the two copies of a seam by their posed position. Single triangles are hairs.
        const ids = new Map<string, number>(), edges = new Map<number, number>()
        const visits = new Uint16Array(points.length)
        for (const i of index) visits[i]++
        const vertex = points.map(p => {
          const key = p.toArray().map(x => Math.round(x * 1e5)).join(' ')
          if (!ids.has(key)) ids.set(key, ids.size)
          return ids.get(key)!
        })
        const transforms = mesh.skeleton.bones.map((bone, i) =>
          into.clone().multiply(bone.matrixWorld).multiply(mesh.skeleton.boneInverses[i]))
        const face = new THREE.Vector3(), light = new THREE.Vector3(), tmp = new THREE.Vector3()
        for (let j = 0; j < index.length; j += 3) {
          const a = index[j], b = index[j + 1], c = index[j + 2]
          if (visits[a] === 1 && visits[b] === 1 && visits[c] === 1) continue
          for (let k = 0; k < 3; k++) {
            const u = vertex[index[j + k]], v = vertex[index[j + (k + 1) % 3]]
            if (u === v) continue
            const key = Math.min(u, v) * points.length + Math.max(u, v)
            edges.set(key, (edges.get(key) ?? 0) + (u < v ? 1 : -1))
          }
          // The dark cup in the lab had no open edges. Its upward faces were lit from underneath.
          const p = points[a]
          if (position.getX(a) >= 0 || Math.abs(p.z) < .29 || p.y < .5) continue
          face.subVectors(points[b], p).cross(tmp.subVectors(points[c], p)).normalize()
          if (face.y <= .5) continue
          light.setScalar(0)
          for (const i of [a, b, c]) for (let k = 0; k < 4; k++) {
            tmp.fromBufferAttribute(normal as THREE.BufferAttribute, i).transformDirection(transforms[skinIndex.getComponent(i, k)])
            light.addScaledVector(tmp, skinWeight.getComponent(i, k))
          }
          if (light.normalize().y < -.35) throw new Error('Inverted knee on ' + mesh.name)
        }
        expect([...edges.values()].every(x => x === 0), mesh.name).toBe(true)
      }
      dispose()
    }
  })

  it('keeps weight over fixed supports while reaching, sniffing and sitting across a slope', () => {
    const slope = (x: number, z: number) => .12 * x + .17 * z
    for (const info of BEAR_FAMILIES[0]) {
      const { run, dispose } = build(info)
      const start = run({}, 0, slope)
      for (let k = 0; k <= 10; k++) {
        const amount = k / 10
        for (const v of [{ feed: amount }, { alert: 1, turn: 2 * amount }, { pace: 1, stride: amount }, { sit: amount }]) {
          const paws = run(v, amount, slope)
          for (let i = 0; i < (v.sit ? 2 : 4); i++) expect(paws[i].distanceTo(start[i])).toBeLessThan(1e-5)
        }
      }
      dispose()
    }
  })

  it('keeps the whole muzzle above the snow when sniffing across a dip', () => {
    for (const info of BEAR_FAMILIES[0].slice(0, 2)) {
      const model = build(info), clearance = muzzleClearance(model)
      for (const grade of [-.27, 0, .27]) {
        let low = Infinity
        for (const dip of [.024, .025]) {
          const ground = (x: number, z: number) => grade * x + .08 * z
            - dip * THREE.MathUtils.smoothstep(x / info.spec.scale, .6, .86)
          model.run({ feed: 1 }, 2.7, ground)
          low = Math.min(low, clearance(ground))
        }
        expect(Number.isFinite(low) && low >= 0, info.name).toBe(true)
      }
      model.dispose()
    }
  })

  it('lowers the muzzle uphill without burying it or jerking the neck at full reach', () => {
    const model = build(BEAR_FAMILIES[0][0]), clearance = muzzleClearance(model)
    const neck = ['Neck base', 'Middle neck', 'Upper neck', 'Poll'].map(name => {
      const joint = model.bear.rig.root.getObjectByName(name)!
      return { joint, before: new THREE.Quaternion() }
    })
    for (const degrees of [0, 10, 20]) {
      const grade = Math.tan(THREE.MathUtils.degToRad(degrees)), ground = (x: number) => grade * x
      let last = 0, hitch = 0, low = Infinity
      // The same 1.2 second dip and visible hitch limit as the shared neck test.
      for (let frame = 0; frame <= 72; frame++) {
        model.run({ feed: frame / 72 }, 2.7, ground)
        low = Math.min(low, clearance(ground))
        let turn = 0
        for (const { joint, before } of neck) {
          if (frame) turn = Math.max(turn, before.angleTo(joint.quaternion))
          before.copy(joint.quaternion)
        }
        hitch = Math.max(hitch, Math.abs(turn - last))
        last = turn
      }
      expect(Number.isFinite(low) && low >= 0, degrees + ' degree slope').toBe(true)
      expect(THREE.MathUtils.radToDeg(hitch)).toBeLessThan(.8)
    }
    model.dispose()
  })

  it('hands a sloping stance to a reach without a jump at the wrist or hock', () => {
    const slope = (x: number, z: number) => .14 * x + .2 * z
    for (const info of BEAR_FAMILIES[0].slice(0, 2)) {
      const { bear, run, dispose } = build(info)
      const joints = bear.rig.legs.flatMap(l => [l.lower, l.cannon, l.foot])
      run({}, 2, slope)
      const rest = joints.map(joint => joint.getWorldPosition(new THREE.Vector3()))
      for (const begin of [{ rest: 1e-5 }, { sit: 1e-5 }, { inspect: 1e-5 }]) {
        run(begin, 2, slope)
        joints.forEach((joint, i) => {
          const there = joint.getWorldPosition(new THREE.Vector3())
          expect(there.distanceTo(rest[i]), joint.name).toBeLessThan(1e-5)
        })
      }
      dispose()
    }
  })

  // The walk and the paws' own pose once disagreed on the way a leg's bones face, so each leg spun by up to 19 degrees round
  // its own length in the frame its paw left the snow, and back as it landed (#1148). Looked at over a millionth of a second,
  // so that no walk can be too quick for it: the fastest bone we have, a goat kid's forearm, turns 58 degrees in a frame,
  // which is .004 degrees in this time. The limit is over a hundred times that, and a tenth of the smallest spin worth curing.
  it('keeps the bones of a leg facing the same way as its paw leaves the snow, lands or settles to rest', () => {
    const INSTANT = 1e-6, MOST = .5, FRAME = 1 / 60
    const spun: string[] = []
    let changes = 0
    for (const info of BEAR_FAMILIES.flat()) {
      const { bear, run, pose, dispose } = build(info)
      const gait = info.spec.species.walk, scale = info.spec.scale, n = 41
      const path = { n, ds: .1, length: 4, x: Float64Array.from({ length: n }, (_, i) => i * .1),
        hx: new Float64Array(n).fill(1), z: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n) }
      const walk = legOn(path, gait, scale, gait.speed * scale, 0)
      const turn = turnOnSpot(info.spec, 0, 0, 1, 0, -1, 0, 0)!
      const bones = bear.rig.legs.map(l => [l.upper, l.lower, l.cannon])
      const facing = (leg: number) => bones[leg].map(bone => bone.getWorldQuaternion(new THREE.Quaternion()))
      const compare = (what: string, leg: number, before: THREE.Quaternion[]) => facing(leg).forEach((now, k) => {
        const by = THREE.MathUtils.radToDeg(now.angleTo(before[k]))
        if (!(by < MOST)) spun.push(info.name + ', ' + bones[leg][k].name + ' ' + what + ': ' + by.toFixed(1))
      })
      for (const ground of [() => 0, (x: number, z: number) => .12 * x - .16 * z]) {
        for (const step of [walk, turn]) {
          const up = (t: number) => { run({}, t, ground, undefined, step); return pose.feet.map(foot => foot.swing > 0) }
          let was = up(0)
          for (let t = FRAME; t < step.pre + step.move + step.post; t += FRAME) {
            const now = up(t)
            for (let leg = 0; leg < 4; leg++) {
              if (now[leg] === was[leg]) continue
              let before = t - FRAME, after = t
              while (after - before > INSTANT) {
                const middle = (before + after) / 2
                if (up(middle)[leg] === was[leg]) before = middle; else after = middle
              }
              up(before)
              const held = facing(leg)
              up(after)
              compare(now[leg] ? 'lifting' : 'landing', leg, held)
              changes++
            }
            was = now
          }
        }
        for (const begin of [{ rest: 1e-5 }, { sit: 1e-5 }, { inspect: 1e-5 }]) for (let leg = 0; leg < 4; leg++) {
          run({}, 2, ground)
          const held = facing(leg)
          run(begin, 2, ground)
          compare('settling', leg, held)
        }
      }
      dispose()
    }
    expect(changes).toBeGreaterThan(100)
    expect(spun).toEqual([])
  })

  it('keeps supporting pads planted and flush with a slope walking forward and turning around', () => {
    const slope = (x: number, z: number) => .12 * x - .16 * z
    for (const info of BEAR_FAMILIES[0].slice(0, 2)) {
      const { bear, run, pose, dispose } = build(info)
      const normal = new THREE.Vector3(-.12, 1, .16).normalize(), up = new THREE.Vector3()
      const gait = info.spec.species.walk, scale = info.spec.scale, n = 81
      const path = { n, ds: .1, length: 8, x: Float64Array.from({ length: n }, (_, i) => i * .1),
        hx: new Float64Array(n).fill(1), z: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n) }
      const walk = legOn(path, gait, scale, gait.speed * scale, 0)
      const turn = turnOnSpot(info.spec, 0, 0, 1, 0, -1, 0, 0)!
      for (const step of [walk, turn]) {
        const contact: (THREE.Vector3 | undefined)[] = []
        let planted = 0, lifted = 0
        for (let t = 0; t < step.pre + step.move + step.post; t += 1 / 30) {
          const paws = run({}, t, slope, undefined, step)
          for (const [i, foot] of pose.feet.entries()) {
            if (!foot.stance) { contact[i] = undefined; lifted++; continue }
            const there = contact[i] ??= new THREE.Vector3(foot.x, foot.y, foot.z)
            if (paws[i].distanceTo(there) > 1e-5) throw new Error('Sliding support in ' + info.name)
            up.set(0, 1, 0).transformDirection(bear.rig.legs[i].foot.matrixWorld)
            if (up.distanceTo(normal) > 1e-5) throw new Error('Pad tilted away from slope in ' + info.name)
            planted++
          }
        }
        expect(Math.min(lifted, planted)).toBeGreaterThan(0)
      }
      dispose()
    }
  })

  it('carries the paws clear of the belly from flank to back on a slope', () => {
    const slope = (x: number, z: number) => .17 * z - .068 * x
    for (const [adult] of BEAR_FAMILIES) {
      const { bear, run, meshes, dispose } = build(adult)
      const coat = meshes.find(m => m.name.endsWith('middle coat'))!
      const { position } = coat.geometry.attributes
      const point = new THREE.Vector3()
      for (const roll of [.5, .65, 1]) {
        const pads = run({ roll }, 4, slope)
        // Looking along the rolling trunk, the pads must extend past the
        // underside between the four legs even halfway through the turn.
        const into = bear.rig.trunk.matrixWorld.clone().invert()
        const place = skinPlacer(coat, into)
        let belly = Infinity
        for (let i = 0; i < position.count; i++) {
          if (Math.abs(position.getX(i)) < .1) belly = Math.min(belly, place(i, point).y)
        }
        expect(Number.isFinite(belly)).toBe(true)
        for (const pad of pads) {
          expect(pad.y).toBeGreaterThan(slope(pad.x, pad.z))
          expect(pad.applyMatrix4(into).y).toBeLessThan(belly)
        }
      }
      dispose()
    }
  })

  it('slides only on a solid runout below a descent, with the same pose on a paused clock', () => {
    const info = BEAR_FAMILIES[0][0], n = 81, x = Float64Array.from({ length: n }, (_, i) => i * .2)
    const path = { n, x, ds: .2, length: 16, hx: new Float64Array(n).fill(1),
      z: new Float64Array(n), hz: new Float64Array(n), u: x }
    const leg = { path, gait: info.spec.species.walk, start: 2, pre: 1, speed: 1, move: 17, post: 1, ramp: 1, to: 0 }
    const member = { spec: info.spec, seed: info.salt, legs: [leg], x: 0, z: 0, hx: 1, hz: 0 }
    const group = { members: [member], phase: .6, cycle: 60, stops: [], id: 70 }
    const descent = (x: number) => Math.max(0, 5 - x) * .13
    const ice = (x: number) => x >= 5
    const slide = bearSlide(group, 0, descent, ice)
    const dry = bearSlide(group, 0, descent, () => false)
    const flat = bearSlide(group, 0, () => 0, ice)
    const lead = bearSlide(group, 0, descent, (x, z) => ice(x) && !(x > 7 && x < 9 && z > .2))
    let down = false
    for (let t = 0; t < group.cycle; t += .25) {
      const amount = slide(t)
      expect(slide(t)).toBe(amount)
      expect(dry(t) + flat(t) + lead(t)).toBe(0)
      if (amount > 0) {
        down = true
        expect(ice(t + group.phase - leg.start - leg.pre - leg.ramp / 2)).toBe(true)
      }
    }
    expect(down).toBe(true)
  })

  it('keeps skin finite through deep folds and puts a fishing paw in the same place after seeking', () => {
    const { run, meshes, dispose } = build(BEAR_FAMILIES[0][0])
    const hole = { x: 1.5, z: 0 }, at = new THREE.Vector3()
    // Seek to the actual dip. An arbitrary frame is usually between dips and hides a stale clock.
    const reach = (t: number) => run({ fish: 1 }, t, undefined, hole)[0]
    const right = run({ rest: 1 }, 0)[0]
    let peak = 0, travel = 0
    for (let t = .1; t <= 40; t += .1) {
      const distance = right.distanceTo(reach(t))
      if (distance > travel) { travel = distance; peak = t }
    }
    expect(travel).toBeGreaterThan(.01)
    const first = reach(peak)
    for (const pose of [{ feed: 1 }, { roll: .5 }, { roll: 1 }, { slide: 1 }, { sit: 1 }, { play: 1 }, { inspect: 1 }]) {
      run(pose, 13)
      for (const mesh of meshes) {
        const place = skinPlacer(mesh, new THREE.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          if (!Number.isFinite(place(i, at).lengthSq())) throw new Error('Non-finite vertex in ' + mesh.name)
        }
      }
    }
    expect(reach(peak).distanceTo(first)).toBeLessThan(1e-6)
    expect(run({ fish: 1 }, 5)[0].distanceTo(run({ rest: 1 }, 5)[0])).toBeLessThan(1e-6)
    dispose()
  })
})
