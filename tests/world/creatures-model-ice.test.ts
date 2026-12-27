import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { FaunaBatch, type Bend } from '../../src/world/creatures/worldFauna/batch'
import {
  buildFox, buildPenguin, buildSeal, buildBeluga, buildNarwhal, type IceBuilder, type IceHeadPose,
} from '../../src/world/creatures/iceFauna/models'
import { newBody, newSealPose, sealAt } from '../../src/world/creatures/iceFauna/pose'
import type { IceWorld, SealMember } from '../../src/world/creatures/iceFauna/plan'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

function checkSurface(mesh: THREE.BufferGeometry, fur: boolean) {
  const { position, normal, color, uv } = mesh.attributes
  for (const attribute of [position,normal,color,uv]) {
    expect(attribute.count).toBe(position.count)
    expect(attribute.array.every(Number.isFinite)).toBe(true)
  }
  const index = mesh.getIndex()!.array
  const uses = new Uint16Array(position.count)
  for (const i of index) uses[i]++
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < index.length; i += 3) {
    a.fromBufferAttribute(normal,index[i])
    b.fromBufferAttribute(normal,index[i+1])
    c.fromBufferAttribute(normal,index[i+2])
    if (!(a.lengthSq() > .99 && b.lengthSq() > .99 && c.lengthSq() > .99)) throw Error('Invalid normal')
    // Only the individual guard hairs in Sculpt are single triangles.
    const hair = fur && uses[index[i]] === 1 && uses[index[i+1]] === 1 && uses[index[i+2]] === 1
    if (!hair && a.equals(b) && b.equals(c)) throw Error('Flat body surface')
  }
}

class Sample extends FaunaBatch {
  anchors: THREE.Object3D[] = []
  bounds = new Map<THREE.Object3D, THREE.Box3>()
  constructor(readonly fur: boolean) { super() }
  override add(anchor: THREE.Object3D, glossy: boolean, levels: (THREE.BufferGeometry | undefined)[], bend?: Bend) {
    for (const bone of bend?.bones ?? [anchor]) if (!this.anchors.includes(bone)) this.anchors.push(bone)
    levels.forEach((mesh,i) => {
      if (mesh) checkSurface(mesh, this.fur && i === 0)
    })
    if (!glossy) {
      expect(levels.every(Boolean)).toBe(true)
      // One skin over several bones cannot come apart. Only stiff parts are asked below whether they still meet.
      if (!bend) {
        levels[0]!.computeBoundingBox()
        this.bounds.set(anchor.parent!, levels[0]!.boundingBox!.clone())
      }
    }
    super.add(anchor,glossy,levels,bend)
  }
}

/** Where the visible skin follows this joint or its children, in the joint's frame. */
function extent(mesh: THREE.SkinnedMesh, joint: THREE.Object3D): THREE.Box3 {
  const at = skinPlacer(mesh, joint.matrixWorld.clone().invert())
  const point = new THREE.Vector3(), box = new THREE.Box3()
  const belongs = mesh.skeleton.bones.map(bone => !!joint.getObjectById(bone.id))
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    const { skinIndex, skinWeight } = mesh.geometry.attributes
    let share = 0
    for (let k = 0; k < 4; k++) {
      if (belongs[skinIndex.getComponent(i, k)]) share += skinWeight.getComponent(i, k)
    }
    if (share >= .5) box.expandByPoint(at(i, point))
  }
  expect(box.isEmpty(), joint.name + ' has no skin').toBe(false)
  return box
}

function animal<P extends IceHeadPose>(name: string, build: IceBuilder<P>, neutral: P,
  bones: number, limits: readonly number[]) {
  it.each([false,true])(name+' has a connected rig and smooth detail levels (mobile %s)', mobile => {
    const palette = materials(mobile)
    const batch = new Sample(name === 'Fox')
    const { model,root } = build({ palette, batch, mobile, random: randomStream(3) })
    const top = new THREE.Group()
    top.add(root)
    batch.build(top,palette.fur,palette.polished,false)
    console.info(name,batch.triangles)
    expect(batch.anchors.length).toBeLessThanOrEqual(bones)
    expect(root.getObjectById(model.nose.id)).toBe(model.nose)
    for (const anchor of batch.anchors) {
      expect(anchor.parent?.name).toBeTruthy()
      expect(root.getObjectById(anchor.id)).toBe(anchor)
    }
    for (const level of [0,1,2]) {
      root.userData.level = level
      batch.sync()
      const visible = top.children.filter((node): node is THREE.SkinnedMesh =>
        node.visible && node instanceof THREE.SkinnedMesh)
      expect(visible.length).toBeGreaterThan(0)
      expect(visible.length).toBeLessThanOrEqual(level ? 1 : 2)
      const whale = name === 'Beluga' || name === 'Narwhal'
      expect(batch.triangles[level]).toBeLessThanOrEqual(whale && mobile && !level ? 5000 : limits[level])
      const bound = new Set<THREE.Object3D>()
      for (const mesh of visible) {
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          // The two whales are swimming bodies (seaFauna/swimBody.ts): their skin is shared along the spine by design.
          for (const slot of slotsOf(mesh, i, whale || name === 'Penguin' || name === 'Seal' || name === 'Fox')) bound.add(mesh.skeleton.bones[slot])
        }
      }
      if (!level) for (const anchor of batch.anchors) expect(bound.has(anchor)).toBe(true)
    }
    function pose(p: P) {
      model.pose(p,1.25)
      root.updateMatrixWorld(true)
      for (const anchor of batch.anchors) {
        if (!anchor.matrixWorld.elements.every(Number.isFinite)) throw Error('Invalid pose on ' + anchor.name)
      }
      // Catch a separated neck, spine, paw or flipper at either end of a control.
      for (const [node,box] of batch.bounds) {
        const parent = node.parent && batch.bounds.get(node.parent)
        if (parent && !box.clone().applyMatrix4(node.matrix).intersectsBox(parent)) {
          throw Error('Gap at ' + node.name)
        }
      }
      return batch.anchors.map(anchor => anchor.matrixWorld.toArray())
    }
    const rest = pose(neutral)
    for (const key of Object.keys(neutral)) {
      for (const amount of [-1,1]) pose({ ...neutral, [key]: amount })
    }
    pose(Object.fromEntries(Object.keys(neutral).map(k => [k,1])) as unknown as P)
    const coat = top.children.find((node): node is THREE.SkinnedMesh =>
      node instanceof THREE.SkinnedMesh && node.material === palette.fur)!
    if (name === 'Penguin') {
      // A spread swimming stroke used to lift a flipper above the back on ice.
      for (const flap of [-1,0,1]) for (const flipperSpread of [0,.4,1]) {
        pose({ ...neutral, prone:1, flap, flipperSpread })
        for (const id of ['flipperL','flipperR']) {
          const wing = root.getObjectByName(id)!
          const box = extent(coat, wing)
          const tip = box.getCenter(new THREE.Vector3())
          tip.y = box.min.y
          tip.transformDirection(wing.matrixWorld)
          expect(tip.x).toBeLessThan(0)
          expect(Math.abs(tip.y)).toBeLessThan(Math.abs(tip.x))
        }
      }
    }
    // A curled fox's nose should disappear into its brush, not hang beside it.
    if (name === 'Fox') {
      pose({ ...neutral, curl:1, blink:1 })
      const brush = root.getObjectByName('tail2')!
      const nose = brush.worldToLocal(model.nose.getWorldPosition(new THREE.Vector3()))
      expect(extent(coat, brush).containsPoint(nose)).toBe(true)
    }
    expect(pose(neutral)).toEqual(rest)
    batch.dispose()
    palette.dispose()
  })
}

const look = {headYaw:0,headPitch:0,headRoll:0,blink:0}
animal('Penguin',buildPenguin,{...look,prone:0,stride:0,gait:0,flap:0,flipperSpread:0,
  kickPhase:0,kick:0,bill:0,display:0},18,[2500,1000,300])
animal('Seal',buildSeal,{...look,bend:0,strokePhase:0,stroke:0,arch:0,hump:0,humpPhase:0,foreL:0,foreR:0,
  scratch:0,yawn:0},20,[8000,3500,1200])
animal('Fox',buildFox,{...look,stride:0,gait:0,crouch:0,pounce:0,curl:0,tailLift:0,tailSway:0,
  ears:0,playBow:0},24,[6000,2500,400])
const whale = {...look,strokePhase:0,stroke:0,bend:0,arch:0,flipperL:0,flipperR:0,melon:0,purse:0,blowhole:0}
animal('Beluga',buildBeluga,whale,15,[9000,3000,1200])
animal('Narwhal',buildNarwhal,whale,14,[9000,3000,1200])

it('turns the beluga towards the visitor without swinging the chest or carrying a gesture into the next loop', async () => {
  const { belugaMoment } = await import('../../src/world/creatures/iceFauna/models/beluga')
  const palette = materials(false), batch = new FaunaBatch()
  try {
    const { root, model } = buildBeluga({ palette, batch, mobile:false, random:randomStream(3) })
    const p = { ...whale }
    const at = (kind: Parameters<typeof belugaMoment>[0], t: number) => {
      belugaMoment(kind,t,p)
      model.pose(p,t)
      root.updateMatrixWorld(true)
      return model.nose.getWorldPosition(new THREE.Vector3())
    }
    const rest = at('swim',0)
    expect(at('curious',4).z).toBeGreaterThan(rest.z)
    expect(root.getObjectByName('chest')!.rotation.y).toBe(0)
    at('push',4)
    expect(at('swim',1_800_000_000).distanceTo(rest)).toBeLessThan(1e-6)
    expect(p).toMatchObject({ melon:0, purse:0, headYaw:0 })
  } finally {
    batch.dispose()
    palette.dispose()
  }
})

// The hitch used to pulse the lounging arch, which lifts chest and tail together: the seal rocked
// on one point of its belly like a boat while it slid along at a steady ease. A seal that floats,
// sinks into the ice or slides backward is what this would catch.
it('Seal hitches along on its chest or its hips and never slides backward', () => {
  const palette = materials(false)
  const batch = new FaunaBatch(), top = new THREE.Group()
  const { model, root } = buildSeal({ palette, batch, mobile: false, random: randomStream(3) })
  top.add(root)
  batch.build(top, palette.fur, palette.polished, false)
  batch.sync()
  const skin = top.children.find((node): node is THREE.SkinnedMesh =>
    node.visible && node instanceof THREE.SkinnedMesh && node.material === palette.fur)!
  const worldFrame = new THREE.Matrix4()
  root.position.y = model.stand
  const seal: SealMember = { scale: 1, a: [5,0], b: [0,0], ha: [1,0], hb: [1,0], period: 60, offset: 0 }
  const world: IceWorld = { seed: 1, size: 2048, ground: () => 0, ice: 0 }
  const body = newBody(), pose = newSealPose(), v = new THREE.Vector3()
  let before = -Infinity, humped = 0
  // The hitch is the first 14 seconds of the round, from spot b to spot a along +X.
  for (let step = 0; step < 280; step++) {
    const t = step * 0.05
    sealAt(seal,0,world,t,body,pose)
    expect(body.act).toBe('hitch')
    expect(body.x).toBeGreaterThanOrEqual(before)
    before = body.x
    humped = Math.max(humped,pose.hump)
    model.pose(pose,t)
    root.updateMatrixWorld(true)
    let low = Infinity
    const at = skinPlacer(skin, worldFrame)
    for (let i = 0; i < skin.geometry.attributes.position.count; i++) low = Math.min(low, at(i, v).y)
    // A pale strip opens under the belly if the skin only skims the ice.
    expect(low,'floating at ' + t.toFixed(2) + ' s').toBeLessThan(0)
    expect(low,'sinking at ' + t.toFixed(2) + ' s').toBeGreaterThan(-.03)
  }
  expect(humped).toBe(1)
  expect(before).toBeCloseTo(5,6)
  batch.dispose()
  palette.dispose()
})
