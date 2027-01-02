import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { yeti, yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { YETI_FAMILY, YETI_RIDER } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { turnOnSpot } from '../../src/world/creatures/plan'
import { newCreaturePose, settlePose, standPose, walkPose } from '../../src/world/creatures/pose'
import { applyCreaturePose, applyCreatureLegs, trunkHeight } from '../../src/world/creatures/rig'
import { carryPose, ride, transferTime } from '../../src/world/creatures/glacialFauna/yetiCarry'
import { campHands, foldKnees, palmPad, restHands } from '../../src/world/creatures/glacialFauna/yetiHands'
import { cueFor, newYetiCue } from '../../src/world/creatures/glacialFauna/yetiLife'
import { followGaze } from '../../src/world/creatures/gaze'

const baby = { ...YETI_RIDER, age: 'baby' as const, spec: { ...YETI_RIDER, side: 0, lag: 0 } }
const family = [...YETI_FAMILY, baby]

function model(mobile = false, detail = 1, index = 1, variant = 0, shorn = false) {
  const top = new THREE.Group(), root = joint(top,'Yeti')
  const info = family[index]
  const member = { spec: info.spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: info.salt }
  root.scale.setScalar(member.spec.scale)
  const palette = materials(mobile), batch = new FaunaBatch()
  const y = yeti({ batch, palette, mobile, detail, shorn, carries: 'carries' in info && info.carries, random: randomStream(info.salt) }, root, info.age, variant,
    member.spec.species.legs, trunkHeight(member))
  batch.build(top, palette.fur, palette.polished, false)
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.skeleton.bones.some(bone => bone.uuid === y.bones.pelvis.uuid))
  return { y, member, batch, meshes, top, dispose() { y.pack?.dispose(); batch.dispose(); palette.dispose() } }
}

describe('Yeti skin', () => {
  it('rolls both palms toward the fire without snapping to the other wrist stop', () => {
    const { y, member, top, dispose } = model(false, 1, 0)
    const ground = () => 0, pose = newCreaturePose(2)
    const b = y.bones, cue = newYetiCue()
    const look = { ...yetiLookAtRest(), sit: 1, cue }
    const previous = b.arms.map(() => new THREE.Quaternion())
    const current = new THREE.Quaternion()
    try {
      standPose(member, member, ground, pose)
      settlePose(member, ground, pose)
      y.posture(pose, member, look, ground)
      // Sweep the pad through both edges of a warming gesture. A small
      // change of the requested normal used to turn a palm over 70 degrees.
      for (let i = 0; i <= 160; i++) {
        for (const side of [-1, 1]) {
          const hand = side < 0 ? cue.left : cue.right
          hand.x = .76
          hand.y = -.24
          hand.z = side * .28
          hand.weight = .97
          hand.palm.x = .86
          hand.palm.y = -.5
          hand.palm.z = side * (.96 * i / 160 - .68)
        }
        applyCreaturePose(y.rig, member, pose)
        y.animate(0, look)
        applyCreatureLegs(y.rig, member, pose)
        foldKnees(b, member.spec.species.legs, 1)
        restHands(b, look, pose, 0, ground)
        campHands(b, cue)
        top.updateMatrixWorld(true)
        for (const [j, arm] of b.arms.entries()) {
          arm.foot.getWorldQuaternion(current)
          if (i) expect(current.angleTo(previous[j])).toBeLessThan(.1)
          previous[j].copy(current)
        }
      }
    } finally { dispose() }
  })

  it('lets a walking Yeti lift a palm in reply and return it to the stride', () => {
    const { y, top, dispose } = model(false, 1, 1)
    try {
      const arm = y.bones.arms.find(a => a.s > 0)!
      const look = { ...yetiLookAtRest(), pace: 1, stride: .25, replyBeat: 1 }
      const palm = (wave: number) => {
        look.wave = wave
        y.animate(1, look)
        top.updateMatrixWorld(true)
        return arm.foot.getWorldPosition(new THREE.Vector3())
      }
      const rest = palm(0)
      expect(palm(1).y).toBeGreaterThan(rest.y)
      expect(palm(0).distanceTo(rest)).toBeLessThan(1e-5)
    } finally { dispose() }
  })

  it('articulates a sign from the chest at each age and releases it when the cue clears', () => {
    const p = new THREE.Vector3()
    for (const index of [0, 1, 3, 4]) {
      const { y, top, dispose } = model(false, 1, index)
      try {
        const b = y.bones, arm = b.arms.find(a => a.s > 0)!
        const look = { ...yetiLookAtRest(), sit: 1, cue: newYetiCue() }
        const act = () => {
          y.animate(1, look)
          campHands(b, look.cue)
          top.updateMatrixWorld(true)
          return b.chest.worldToLocal(arm.foot.localToWorld(palmPad(b, p))).clone()
        }
        const rest = act(), shut = b.jaw.rotation.z
        const hand = look.cue.right
        hand.x = .68; hand.y = .29; hand.z = .53
        hand.palm.x = hand.weight = look.cue.voiceOpen = 1
        look.cue.lean = .1
        const raised = act()
        const target = b.chest.worldToLocal(arm.upper.getWorldPosition(p))
          .addScaledVector(new THREE.Vector3(hand.x, hand.y - .14, hand.z - .62), b.spec.upper / .64)
        expect(raised.distanceTo(target)).toBeLessThan(.015)
        expect(b.jaw.rotation.z).toBeLessThan(shut)
        // Reuse the same output on the next frame, away from the fire.
        cueFor(index, 2, look.cue, { hour: 21, settled: 0 })
        expect(act().distanceTo(rest)).toBeLessThan(1e-5)
        expect(b.jaw.rotation.z).toBe(shut)
      } finally { dispose() }
    }
  })

  it('keeps the surface attached to real bones through every distance switch', () => {
    for (const [i] of family.entries()) {
      const mobile = i % 2 === 0
      const { meshes, y, batch, dispose } = model(mobile, i % 3, i, i % 3)
      expect(batch.bones).toBeLessThanOrEqual(32)
      const nearLimit = (mobile ? [5000, 9000, 12500] : [12000, 24000, 35000])[i % 3]
      const totals = batch.triangles.map((n, l) => n + (y.pack?.triangles[l] ?? 0))
      expect(totals[0]).toBeLessThanOrEqual(nearLimit)
      // The NPC lead approved 4,000 phone and 6,000 desktop triangles for
      // the middle coat, including the sling, on 25 December 2026 (#1012).
      expect(totals[1]).toBeLessThanOrEqual(mobile ? 4000 : 6000)
      expect(totals[2]).toBeLessThanOrEqual(1300)
      expect(Boolean(y.pack)).toBe(Boolean(YETI_FAMILY[i]?.carries))
      let attached = 0
      for (const { geometry, skeleton } of [...meshes, ...y.pack?.meshes ?? []]) {
        const { skinIndex, skinWeight, position, color, uv, normal } = geometry.attributes
        const shared = new Set<THREE.Object3D>()
        const index = geometry.index!
        for (let k = 0; k < index.count; k++) {
          if (index.getX(k) >= position.count) throw Error('Triangle runs off the skin')
        }
        if (position.count > 65535) expect(index.array).toBeInstanceOf(Uint32Array)
        for (let i = 0; i < position.count; i++) {
          if (!Number.isFinite(position.getX(i) + position.getY(i) + position.getZ(i))) throw Error('Broken surface')
          if (!Number.isFinite(color.getX(i) + color.getY(i) + color.getZ(i)
              + uv.getX(i) + uv.getY(i) + normal.getX(i) + normal.getY(i) + normal.getZ(i))) throw Error('Broken coat shading')
          let sum = 0
          for (let j = 0; j < 4; j++) {
            const w = skinWeight.getComponent(i, j), bone = skeleton.bones[skinIndex.getComponent(i, j)]
            if (!bone || w < 0 || !Number.isFinite(w)) throw Error('Invalid bone or weight')
            sum += w
            if (w > 0 && w < 1) shared.add(bone)
          }
          if (Math.abs(sum-1) > 1e-5) throw Error('Unbound skin')
        }
        if (shared.has(y.bones.pelvis) && !y.pack?.meshes.some(m => m.geometry === geometry)) {
          attached++
          const { neck, nape, ribs, arms, limbs } = y.bones
          for (const bone of [neck, nape, ribs, ...arms.map(a => a.upper), ...limbs.map(l => l.upper)]) {
            expect(shared.has(bone), bone.name).toBe(true)
          }
        }
      }
      expect(attached).toBe(batch.triangles.length)
      dispose()
    }
  })

  it('covers both eyes at the bottom of a blink, even with a bowed head', () => {
    const ray = new THREE.Ray(), hit = new THREE.Vector3()
    for (const mobile of [false, true]) for (const index of [1, family.length - 1]) {
      const { y, top, meshes, dispose } = model(mobile, 1, index, 0, true)
      try {
        const coat = meshes.find(m => m.name.endsWith('near coat'))!
        const glass = meshes.find(m => m.name.endsWith('near eyes and nose'))!
        const eye = glass.skeleton.bones.findIndex(bone => bone.uuid === y.bones.gaze.uuid)
        const { skinIndex } = glass.geometry.attributes
        const faces = coat.geometry.index!.array
        y.rig.root.userData.level = 0
        y.animate(0, { ...yetiLookAtRest(), huddle: 1, tilt: .7, turn: .65, alert: 1 })
        for (const closed of [false, true]) {
          // Sweep the same lid in the posed skull, independent of when this member blinks.
          y.bones.lids.rotation.z = closed ? 0 : y.bones.lidArc
          top.updateMatrixWorld(true)
          const local = y.bones.skull.matrixWorld.clone().invert()
          const iris = skinPlacer(glass, local), skin = skinPlacer(coat, local)
          const points = Array.from({ length: coat.geometry.attributes.position.count }, (_, i) => skin(i, new THREE.Vector3()))
          const visible = new Set<number>()
          for (let i = 0; i < skinIndex.count; i++) {
            if (skinIndex.getX(i) !== eye) continue
            iris(i, ray.origin)
            const side = Math.sign(ray.origin.z)
            if (visible.has(side)) continue
            ray.direction.set(1, .18, .31 * side).normalize()
            let hidden = false
            for (let j = 0; j < faces.length; j += 3) {
              const a = points[faces[j]], b = points[faces[j+1]], c = points[faces[j+2]]
              if (a.x < ray.origin.x && b.x < ray.origin.x && c.x < ray.origin.x) continue
              if (ray.intersectTriangle(c, b, a, true, hit)) { hidden = true; break }
            }
            if (!hidden) visible.add(side)
          }
          expect(visible.size, family[index].age).toBe(closed ? 0 : 2)
        }
      } finally { dispose() }
    }
  })

  it.each([false, true])('keeps the pupils and catchlights at the coat switch (phone %s)', mobile => {
    const { y, meshes, dispose } = model(mobile)
    try {
      for (const name of ['near eyes and nose', 'middle coat']) {
        const { skeleton, geometry } = meshes.find(m => m.name.endsWith(name))!
        const gaze = skeleton.bones.findIndex(bone => bone.uuid === y.bones.gaze.uuid)
        const { skinIndex, skinWeight, position, color } = geometry.attributes
        const dark = new Set<number>(), light = new Set<number>()
        for (let i = 0; i < position.count; i++) {
          if (skinIndex.getX(i) !== gaze || !skinWeight.getX(i)) continue
          const eye = Math.sign(position.getZ(i))
          if (color.getX(i) < .02 && color.getZ(i) < .02) dark.add(eye)
          if (color.getX(i) > .5 && color.getZ(i) > .5) light.add(eye)
        }
        expect(dark.size, name).toBe(2)
        expect(light.size, name).toBe(2)
      }
    } finally { dispose() }
  })

  it('looks with its eyes before its head and keeps the same shoulder on a pass behind', () => {
    const { y, dispose } = model()
    const v = { ...yetiLookAtRest(), alert: 1, gaze: followGaze(undefined, 0, .7, 0) }
    followGaze(v.gaze, .7, .7, 1/60)
    y.animate(4, v)
    expect(y.bones.gaze.position.z).toBeLessThan(0)
    expect(v.gaze.eyes).toBeGreaterThan(v.gaze.head)
    followGaze(v.gaze, Math.PI - .01, .7, 4)
    y.animate(4, v)
    const before = y.bones.skull.getWorldQuaternion(new THREE.Quaternion())
    followGaze(v.gaze, -Math.PI + .01, .7, 1/60)
    y.animate(4, v)
    expect(y.bones.skull.getWorldQuaternion(new THREE.Quaternion()).angleTo(before)).toBeLessThan(1e-5)
    dispose()
  })

  it('seats the baby inside the moving sling and leaves both arms free at every distance', () => {
    const adult = model(false, 1, 4), child = model(false, 1, family.length - 1)
    const { y, member } = adult, ground = () => 0
    const c = newCreaturePose(2), rider = newCreaturePose(2)
    const look = { ...yetiLookAtRest(), pace: 1 }
    const babyLook = { ...yetiLookAtRest(), gaze: followGaze(undefined, 0, .82, 0) }
    for (let i = 0; i < 60; i++) {
      standPose(member, { x: 127 + i / 60, z: -127, hx: .6, hz: .8 }, ground, c)
      settlePose(member, ground, c)
      c.speed = .9
      c.moving = true
      y.rig.root.userData.level = child.y.rig.root.userData.level = Math.floor(i / 20)
      look.stride = i / 60
      const down = carryPose(look, c, false)
      y.posture(c, member, look, ground)
      applyCreaturePose(y.rig, member, c)
      y.animate(look.stride, look)
      applyCreatureLegs(y.rig, member, c)
      const free = y.bones.arms.map(a => a.foot.getWorldPosition(new THREE.Vector3()))
      followGaze(babyLook.gaze, .72, .82, 1 / 60)
      babyLook.turn = babyLook.gaze.head
      const missed = ride(y, c, child.y, child.member, rider, babyLook, down, ground, look.stride, 1)
      if (i === 0) expect(child.y.bones.gaze.position.z).toBeLessThan(0)
      expect(missed).toBeLessThan(.004)
      y.bones.arms.forEach((a, j) => expect(a.foot.getWorldPosition(new THREE.Vector3()).distanceTo(free[j])).toBeLessThan(1e-5))
      const pack = y.pack!, hip = child.y.bones.pelvis.getWorldPosition(new THREE.Vector3())
      expect(hip.distanceTo(y.seat.getWorldPosition(new THREE.Vector3()))).toBeLessThan(.001)
      const level = y.rig.root.userData.level
      pack.meshes.forEach((mesh, j) => expect(mesh.visible).toBe(j === level))
      expect(pack.meshes[level]?.visible).toBe(true)
      // Measure the posed seat in the pack's own frame. Its back must come
      // up behind the child's hips, with head and both feet outside.
      adult.top.updateMatrixWorld(true)
      const mesh = pack.meshes[level], box = new THREE.Box3(), p = new THREE.Vector3()
      const into = pack.load.matrixWorld.clone().invert(), place = skinPlacer(mesh, into)
      const { skinIndex, skinWeight } = mesh.geometry.attributes
      for (let k = 0; k < skinIndex.count; k++) {
        if (skinWeight.getX(k) === 1 && mesh.skeleton.bones[skinIndex.getX(k)].uuid === pack.load.uuid)
          box.expandByPoint(place(k, p))
      }
      expect(box.containsPoint(hip.applyMatrix4(into))).toBe(true)
      expect(child.y.bones.skull.getWorldPosition(p).applyMatrix4(into).y).toBeGreaterThan(box.max.y)
      for (const leg of child.y.bones.limbs)
        expect(leg.foot.getWorldPosition(p).applyMatrix4(into).y).toBeLessThan(box.min.y)
    }
    adult.dispose()
    child.dispose()
  })

  it('keeps the cloth outside the chest and back as the shoulders move', () => {
    // Cast out from inside the ribcage. The ray must leave the shorn skin
    // before it reaches the belt, the shoulder bands or the seat.
    const { y, meshes, top, dispose } = model(false, 1, YETI_FAMILY.findIndex(f => f.carries), 0, true)
    const p = new THREE.Vector3(), hit = new THREE.Vector3(), ray = new THREE.Ray()
    for (const set of [{}, { wave: 1 }, { tilt: 1, alert: 1, turn: .7 }, { huddle: 1, turn: -.7 },
      { pace: 1, stride: .25 }, { pace: 1, stride: .75 }, { sit: .5 }, { sit: 1, lower: 1, down: .65 }, { down: 1 }]) {
      y.animate(1, { ...yetiLookAtRest(), ...set })
      top.updateMatrixWorld(true)
      const chest = y.bones.chest.matrixWorld.clone().invert()
      for (const [level, cloth] of y.pack!.meshes.entries()) {
        const body = meshes.find(m => m.name.endsWith(['near', 'middle', 'far'][level] + ' coat'))!
        const skin = skinPlacer(body, chest), fabric = skinPlacer(cloth, chest)
        const rest = cloth.geometry.attributes.position
        const edge = (i: number) => fabric(i, new THREE.Vector3())
        const original = (i: number) => new THREE.Vector3().fromBufferAttribute(rest, i)
        const stretch = (a: number, b: number) => {
          const ratio = edge(a).distanceTo(edge(b)) / original(a).distanceTo(original(b))
          if (!(Math.abs(1 - ratio) < .12))
            throw Error(`Shoulder band edge ${a} to ${b} at level ${level} changed by a factor of ${ratio} in ${JSON.stringify(set)}`)
        }
        for (const { start, rows, cols } of y.pack!.loops[level]) {
          const step = cols + 1
          for (let j = 0; j <= cols; j++) expect(edge(start+j).distanceTo(edge(start+rows*step+j))).toBeLessThan(.001)
          for (let k = start; k < start + rows*step; k += step) {
            stretch(k, k+cols)
            stretch(k, k+step)
            stretch(k+cols, k+cols+step)
          }
        }
        const index = body.geometry.index!.array
        const points = Array.from({ length: body.geometry.attributes.position.count }, (_, k) => skin(k, new THREE.Vector3()))
        let front = 0, back = 0
        for (let i = 0; i < cloth.geometry.attributes.position.count; i++) {
          fabric(i, p)
          // Keep the rays inside the ribcage and below the neck opening.
          if (Math.abs(p.z) > .35 || Math.abs(p.x) < .25 || p.y > .17 || p.y < -.29) continue
          ray.origin.set(0, p.y, p.z)
          ray.direction.set(Math.sign(p.x), 0, 0)
          let skinX = Infinity
          for (let j = 0; j < index.length; j += 3) {
            const a = points[index[j]], b = points[index[j+1]], c = points[index[j+2]]
            if (p.y < Math.min(a.y,b.y,c.y) || p.y > Math.max(a.y,b.y,c.y)) continue
            if (ray.intersectTriangle(a, b, c, false, hit)) skinX = Math.min(skinX, Math.abs(hit.x))
          }
          if (!(skinX < Math.abs(p.x)))
            throw Error(`Cloth vertex ${i} inside torso at ${p.toArray()} on level ${level} in ${JSON.stringify(set)}, skin at ${skinX}`)
          if (p.x > 0) front++
          else back++
        }
        expect(Math.min(front, back)).toBeGreaterThan(0)
      }
    }
    dispose()
  })

  it('holds the baby within a layer of fur through the stride and crouch', () => {
    const adult = model(false, 1, YETI_FAMILY.findIndex(f => f.carries), 0, true)
    const child = model(false, 1, family.length - 1, 0, true)
    const pose = newCreaturePose(2), rider = newCreaturePose(2), ground = () => 0
    const { y, member } = adult
    const ray = new THREE.Ray(), hit = new THREE.Vector3()
    function surface(mesh: THREE.SkinnedMesh, into: THREE.Matrix4, start: THREE.Vector3, way: number) {
      const place = skinPlacer(mesh, into), index = mesh.geometry.index!.array
      ray.origin.copy(start)
      ray.direction.set(way, 0, 0)
      let nearest = Infinity
      const points = Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) => place(i, new THREE.Vector3()))
      for (let i = 0; i < index.length; i += 3) {
        const a = points[index[i]], b = points[index[i+1]], c = points[index[i+2]]
        if (ray.intersectTriangle(a, b, c, false, hit)) nearest = Math.min(nearest, hit.distanceTo(start))
      }
      return start.x + way * nearest
    }
    let min = Infinity, max = -Infinity
    for (let i = 0; i < 16; i++) {
      const t = i / 12, look = { ...yetiLookAtRest(), pace: i < 12 ? 1 : 0, stride: t, sit: Math.max(0, (i-11)/4) }
      standPose(member, member, ground, pose)
      settlePose(member, ground, pose)
      y.posture(pose, member, look, ground)
      applyCreaturePose(y.rig, member, pose)
      y.animate(t, look)
      ride(y, pose, child.y, child.member, rider, yetiLookAtRest(), 0, ground, t)
      adult.top.updateMatrixWorld(true)
      child.top.updateMatrixWorld(true)
      const into = y.bones.chest.matrixWorld.clone().invert()
      const centre = child.y.bones.pelvis.getWorldPosition(new THREE.Vector3()).applyMatrix4(into)
      centre.y += .11
      const belly = surface(child.meshes[0], into, centre, 1)
      centre.x = 0
      const back = surface(adult.meshes[0], into, centre, -1)
      const gap = (back - belly) * member.spec.scale
      min = Math.min(min, gap)
      max = Math.max(max, gap)
    }
    console.info('Belly to back in metres', { min, max })
    expect(min).toBeGreaterThan(-.025)
    expect(max).toBeLessThan(.065)
    child.dispose()
    adult.dispose()
  })

  it('encloses the folded and loaded cloth inside the carrier shield through a wave and stride', () => {
    const { y, batch, top, dispose } = model(false, 1, YETI_FAMILY.findIndex(f => f.carries))
    const pack = y.pack!, p = new THREE.Vector3()
    const poses = [{}, { wave: 1 }, { pace: 1, stride: .25 }, { sit: 1, lower: 1, down: .65 }, { down: 1 }]
      .map(v => () => y.animate(1, { ...yetiLookAtRest(), ...v }))
    const shell = batch.fitEllipsoid(y.rig.root, poses)!
    pack.protect(shell, poses)
    let extent = 0
    for (const pose of poses) {
      pose()
      top.updateMatrixWorld(true)
      for (const mesh of pack.meshes) {
        const place = skinPlacer(mesh, new THREE.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          place(i, p)
          extent = Math.max(extent, Math.hypot((p.x - shell.offsetX) / shell.rx,
            (p.y - shell.offsetY) / shell.ry, p.z / shell.rz))
        }
      }
    }
    expect(extent).toBeLessThan(1)
    dispose()
  })

  it('turns gently away from the sling when a passing car interrupts a short stop', () => {
    const { y, member, dispose } = model(false, 1, family.findIndex(f => 'carries' in f && f.carries))
    const c = newCreaturePose(2), look = yetiLookAtRest()
    const previous = new THREE.Quaternion(), current = new THREE.Quaternion()
    try {
      standPose(member, member, () => 0, c)
      c.since = 3
      c.until = 18
      settlePose(member, () => 0, c)
      for (let frame = 0; frame <= 60; frame++) {
        // The trip is booked before the first foot moves.
        if (frame === 2) {
          c.moving = true
          c.since = c.until = 0
        }
        carryPose(look, c, frame > 0, 1 / 60)
        y.animate(3 + frame / 60, look)
        y.bones.skull.getWorldQuaternion(current)
        if (frame === 0) {
          expect(look.glance).toBeGreaterThan(0)
          expect(Math.abs(look.rock!)).toBeGreaterThan(0)
        } else {
          expect(current.angleTo(previous)).toBeLessThan(THREE.MathUtils.degToRad(4))
        }
        previous.copy(current)
      }
      expect(look.glance).toBe(0)
      expect(look.rock).toBe(0)
    } finally { dispose() }
  })

  it.each([0, -.29, .29])('supports the baby in both directions on a cross slope of %s', slope => {
    const adult = model(false, 1, family.findIndex(f => 'carries' in f && f.carries))
    const small = model(false, 1, family.length - 1)
    const { y, member } = adult
    const ground = (_x: number, z: number) => z * slope
    const c = newCreaturePose(2), rider = newCreaturePose(2)
    const look = { ...yetiLookAtRest(), alert: .8 }, babyLook = yetiLookAtRest()
    const planted = [new THREE.Vector3(), new THREE.Vector3()]
    let onSnow = false
    const sample = (i: number) => {
      const t = 7.5 + i / 60
      standPose(member, member, ground, c)
      c.since = 2 + i / 60
      c.until = 58 - i / 60
      c.look = 1
      const level = Math.floor(i / 20) % 3
      y.bones.root.userData.level = small.y.bones.root.userData.level = level
      settlePose(member, ground, c)
      look.sit = 0
      const down = carryPose(look, c, false)
      y.posture(c, member, look, ground)
      applyCreaturePose(y.rig, member, c)
      y.animate(t, look)
      applyCreatureLegs(y.rig, member, c)
      foldKnees(y.bones, member.spec.species.legs, look.sit)
      restHands(y.bones, look, c, t, ground)
      const missed = ride(y, c, small.y, small.member, rider, babyLook, down, ground, t)
      if (!(missed < .004)) throw Error(`Lost contact by ${missed} metres at frame ${i}`)
      // Through the wobble and the shared glance a change of detail must
      // neither shift the feet nor separate the small hand from the fur.
      const time = transferTime(c)
      if (time >= 6.5 && time <= 7.6) {
        const arm = y.bones.arms[1], little = small.y.bones.arms[1]
        const forearm = new THREE.Line3(arm.foot.getWorldPosition(new THREE.Vector3()), arm.lower.getWorldPosition(new THREE.Vector3()))
        const palm = little.foot.localToWorld(palmPad(small.y.bones, new THREE.Vector3()))
        const distance = palm.distanceTo(forearm.closestPointToPoint(palm, true, new THREE.Vector3()))
        // The outer wrist is 14 to 18 cm from its bone before the coat.
        if (!(distance > .13 * member.spec.scale && distance < .19 * member.spec.scale))
          throw Error(`Child missed the sleeve at frame ${i}, radius ${distance}`)
      }
      if (down >= .83) {
        for (const [index, limb] of small.y.bones.limbs.entries()) {
          const foot = limb.foot.getWorldPosition(new THREE.Vector3())
          if (!onSnow) planted[index].copy(foot)
          if (foot.distanceTo(planted[index]) > .001) throw Error(`Child's planted foot slipped at frame ${i}`)
        }
        onSnow = true
      }
      return y.bones.arms.flatMap(arm => {
        const hand = palmPad(y.bones, new THREE.Vector3())
        arm.foot.localToWorld(hand)
        const leg = small.y.bones.limbs[arm.s > 0 ? 0 : 1]
        const heel = leg.foot.getWorldPosition(new THREE.Vector3())
        if (down <= .24) {
          const hip = small.y.bones.pelvis.getWorldPosition(new THREE.Vector3())
          expect(hip.distanceTo(y.seat.getWorldPosition(new THREE.Vector3()))).toBeLessThan(.001)
        }
        if (arm.s > 0 && look.carry === 1) {
          const torso = new THREE.Line3(small.y.bones.pelvis.getWorldPosition(new THREE.Vector3()),
            small.y.bones.ribs.getWorldPosition(new THREE.Vector3()))
          expect(hand.distanceTo(torso.closestPointToPoint(hand, true, new THREE.Vector3()))).toBeLessThan(.45 * small.member.spec.scale)
        }
        if (down >= .7) {
          // Once the legs hang straight, both soles approach their respective
          // patches of snow together. Neither should pop up through the slope.
          const lift = heel.y - ground(heel.x, heel.z)
          if (lift < -.001) throw Error('Foot through the snow')
          if (down >= .84 && lift > .001) throw Error('Released above the snow')
        }
        return [hand, arm.lower.getWorldPosition(new THREE.Vector3())]
      })
    }
    let last = sample(0)
    let plantedFrames = 0
    for (let i = 1; i <= 56 * 60; i++) {
      const next = sample(i)
      if (look.down === 1) plantedFrames++
      // A pole reversal swung an elbow across most of a metre in a single frame.
      next.forEach((p, k) => {
        const step = p.distanceTo(last[k])
        if (step > .16) throw Error(`${k < 2 ? 'Left' : 'Right'} ${k % 2 ? 'elbow' : 'hand'} jumped ${step} m at frame ${i}`)
      })
      if (i === 184 || i === 303 || i === 623) {
        const held = sample(i)
        next.forEach((p, j) => expect(p.distanceTo(held[j])).toBeLessThan(1e-5))
      }
      last = next
    }
    expect(plantedFrames).toBeGreaterThanOrEqual(10 * 60)
    adult.dispose()
    small.dispose()
  })

  it('keeps a child’s palm still while pressing sloping snow', () => {
    const { y, member, top, dispose } = model(false, 1, 3)
    const ground = (x: number, z: number) => -.16 * z + .08 * x
    const pose = newCreaturePose(2), look = { ...yetiLookAtRest(), sit: 1, pat: true }
    member.hx = .6
    member.hz = .8
    standPose(member, member, ground, pose)
    settlePose(member, ground, pose)
    y.posture(pose, member, look, ground)
    const where = (t: number) => {
      applyCreaturePose(y.rig, member, pose)
      y.animate(t, look)
      applyCreatureLegs(y.rig, member, pose)
      foldKnees(y.bones, member.spec.species.legs, look.sit)
      restHands(y.bones, look, pose, t, ground)
      top.updateMatrixWorld(true)
      return palmPad(y.bones, new THREE.Vector3()).applyMatrix4(y.bones.arms[1].foot.matrixWorld)
    }
    const a = where(2.5), b = where(3.5)
    expect(Math.abs(a.y - ground(a.x, a.z))).toBeLessThan(.002)
    expect(a.distanceTo(b)).toBeLessThan(.002)
    dispose()
  })

  it('keeps the heel and toes continuous when a turn interrupts sitting down', () => {
    const { y, member, dispose } = model()
    const pose = newCreaturePose(2), look = yetiLookAtRest()
    const ground = (x: number, z: number) => .12 * x - .08 * z
    const turn = turnOnSpot(member.spec, 0, 0, 1, 0, 0, 1, 0)!
    try {
      for (const [side, leg] of y.bones.limbs.entries()) {
        // Hold a real walking step in mid air. A second vehicle can ask for
        // a turn at any point while the walker settles back into its seat.
        let into = 0
        for (; into < turn.move; into += .01) {
          walkPose(member, turn, into, member, ground, pose)
          if (pose.feet[side].swing >= .5) break
        }
        expect(pose.feet[side].lift).toBeGreaterThan(0)
        const last = new THREE.Vector3(), p = new THREE.Vector3()
        const previous = new THREE.Quaternion(), q = new THREE.Quaternion()
        let distance = 0, angle = 0
        for (let i = 0; i <= 1024; i++) {
          walkPose(member, turn, into, member, ground, pose)
          settlePose(member, ground, pose)
          look.sit = 1 - Math.abs(i / 512 - 1)
          y.posture(pose, member, look, ground)
          applyCreaturePose(y.rig, member, pose)
          y.animate(0, look)
          applyCreatureLegs(y.rig, member, pose)
          foldKnees(y.bones, member.spec.species.legs, look.sit)
          leg.cannon.getWorldPosition(p)
          leg.toes.getWorldQuaternion(q)
          if (i) {
            distance = Math.max(distance, last.distanceTo(p))
            angle = Math.max(angle, previous.angleTo(q))
          }
          last.copy(p)
          previous.copy(q)
        }
        expect(distance).toBeLessThan(.02)
        expect(angle).toBeLessThan(.05)
      }
    } finally { dispose() }
  })

  it('lands the last step of a turn while it sits without a jump at the heel', () => {
    const { y, member, dispose } = model()
    const pose = newCreaturePose(2), look = yetiLookAtRest()
    const ground = (x: number, z: number) => .12 * x - .08 * z
    const turn = turnOnSpot(member.spec, 0, 0, 1, 0, 0, 1, 0)!
    const whole = turn.pre + turn.move + turn.post, sitting = 1.6
    try {
      const heel = (side: number, begun: number, t: number) => {
        walkPose(member, turn, Math.min(whole, t), member, ground, pose)
        settlePose(member, ground, pose)
        look.sit = Math.min(1, Math.max(0, (t - begun) / sitting))
        y.posture(pose, member, look, ground)
        applyCreaturePose(y.rig, member, pose)
        y.animate(0, look)
        applyCreatureLegs(y.rig, member, pose)
        foldKnees(y.bones, member.spec.species.legs, look.sit)
        return y.bones.limbs[side].cannon.getWorldPosition(new THREE.Vector3())
      }
      for (const side of [0, 1]) for (let k = -6; k < 12; k++) {
        const begun = whole * k / 12
        let longest = 0, from = 0
        for (let t = 0; t < whole; t += 1 / 60) {
          const step = heel(side, begun, t).distanceTo(heel(side, begun, t + 1 / 60))
          if (step > longest) { longest = step; from = t }
        }
        // Real motion is shared among the parts of a frame. A jump stays whole in one of them.
        let part = 0
        for (let j = 0; j < 16; j++) part = Math.max(part, heel(side, begun, from + j / 960).distanceTo(heel(side, begun, from + (j + 1) / 960)))
        expect(part, `foot ${side}, sitting from ${begun.toFixed(2)} s, ${from.toFixed(2)} s in`).toBeLessThan(.004 + longest / 4)
      }
    } finally { dispose() }
  })

  it.each([0, .13, -.2])('keeps each planted foot still through a sit on gradient %s', slope => {
    const { y, member, top, dispose } = model()
    const ground = (x: number, z: number) => slope * (.7 * x - z)
    const feet: (THREE.Vector3 | undefined)[] = []
    for (let i = 0; i <= 100; i++) {
      const pose = newCreaturePose(2), look = yetiLookAtRest()
      standPose(member, member, ground, pose)
      settlePose(member, ground, pose)
      look.sit = 1-Math.abs(i/50-1)
      look.wave = Math.sin(look.sit*Math.PI)
      y.posture(pose, member, look, ground)
      applyCreaturePose(y.rig, member, pose)
      y.animate(i/20, look)
      applyCreatureLegs(y.rig, member, pose)
      foldKnees(y.bones, member.spec.species.legs, look.sit)
      restHands(y.bones, look, pose, i / 20, ground)
      top.updateMatrixWorld(true)
      if (look.sit === 1) {
        for (const arm of y.bones.arms) {
          const knee = y.bones.limbs[arm.s > 0 ? 0 : 1].lower.getWorldPosition(new THREE.Vector3())
          expect(knee.z * arm.s).toBeGreaterThan(0)
          const hand = palmPad(y.bones, new THREE.Vector3()).applyMatrix4(arm.foot.matrixWorld)
          expect(hand.distanceTo(knee)).toBeLessThan(.19)
        }
      }
      expect(pose.feet.some(f => f.stance)).toBe(true)
      for (const [j, foot] of pose.feet.entries()) {
        const p = y.bones.limbs[j].foot.getWorldPosition(new THREE.Vector3())
        expect(p.distanceTo(new THREE.Vector3(foot.x, foot.y, foot.z))).toBeLessThan(1e-5)
        const normal = new THREE.Vector3(-.7*slope, 1, slope).normalize()
        const face = new THREE.Vector3(0, 1, 0).transformDirection(y.bones.limbs[j].foot.matrixWorld)
        if (foot.stance) expect(face.distanceTo(normal)).toBeLessThan(1e-5)
        else {
          // Pads beneath the leading toes, measured from the ball of each foot.
          for (const side of [-1, 1]) {
            const toe = new THREE.Vector3(.09, -.036, .11 * side).applyMatrix4(y.bones.limbs[j].toes.matrixWorld)
            expect(toe.y).toBeGreaterThanOrEqual(ground(toe.x, toe.z) - .001)
          }
        }
        if (foot.stance && feet[j]) expect(p.distanceTo(feet[j]!)).toBeLessThan(1e-5)
        feet[j] = foot.stance ? p : undefined
      }
      top.traverse(b => { if (!b.matrixWorld.elements.every(Number.isFinite)) throw Error(b.name) })
    }
    dispose()
  })
})
