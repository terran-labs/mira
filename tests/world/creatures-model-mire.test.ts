import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CREATURE_PLANS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { ripplePadBend } from '../../shared/previewParams'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'
import { BUGGY_HULL } from '../../src/vehicles/buggyHull'
import { chassisGap } from '../../src/world/terrain/sceneryContact'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { setWorldVehicles } from '../../src/world/people'
import { curveRadius, rigidCurveMatrix } from '../../src/world/curve'
import { FaunaBatch, type Bend } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import {
  greatBlueHeron, buildCapybara, buildTreeFrog, type HeronPose,
} from '../../src/world/creatures/mireFauna/models'
import { frogSeats } from '../../src/world/creatures/mireFauna/bank'
import { capybara, capybaraPlace, frog, heron, ROUND, type Moment } from '../../src/world/creatures/mireFauna/motion'
import { grow } from '../../src/world/terrain/mireFlora/flora'
import { MIRE_LOD } from '../../src/world/terrain/mireFlora/grove'
import { lobeGrove } from '../../src/world/terrain/mireFlora/lobeGrove'
import { LodField } from '../../src/world/lod/lodTransitions'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

class MarshBatch extends FaunaBatch {
  bound = new Set<THREE.Object3D>()

  override add(anchor: THREE.Object3D, glossy: boolean, levels: (THREE.BufferGeometry | undefined)[], bend?: Bend) {
    for (const bone of bend?.bones ?? [anchor]) this.bound.add(bone)
    for (const g of levels) {
      if (!g) continue
      const { position,normal,color,uv } = g.attributes
      for (const attr of [position,normal,color,uv]) {
        expect(attr.count).toBe(position.count)
        expect(attr.array.every(Number.isFinite)).toBe(true)
      }
      const index = g.getIndex()!.array
      const used = new Uint16Array(position.count)
      for (const n of index) used[n]++
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
      for (let i=0;i<index.length;i+=3) {
        a.fromBufferAttribute(normal,index[i])
        b.fromBufferAttribute(normal,index[i+1])
        c.fromBufferAttribute(normal,index[i+2])
        if (!(Math.min(a.lengthSq(),b.lengthSq(),c.lengthSq()) > .99)) throw Error('Missing normal')
        // The coat generator gives loose guard hairs a single normal.
        if (used[index[i]] > 1 && a.equals(b) && b.equals(c)) throw Error('Flat body triangle')
      }
    }
    super.add(anchor,glossy,levels,bend)
  }
}

function sample(mobile: boolean) {
  return {mobile,palette:materials(mobile),batch:new MarshBatch(),random:randomStream(4)}
}

function nearSkin(root: THREE.Group, visit: (p: THREE.Vector3, mesh: THREE.SkinnedMesh, i: number) => void) {
  root.updateMatrixWorld(true)
  const v = new THREE.Vector3()
  for (const m of root.parent!.children) if (m instanceof THREE.SkinnedMesh && m.name.startsWith(`${root.name}, near`)) {
    const placed = skinPlacer(m,new THREE.Matrix4())
    for (let i=0;i<m.geometry.attributes.position.count;i++) visit(placed(i,v),m,i)
  }
}

function rig(ctx: ReturnType<typeof sample>, root: THREE.Group, budget: number[], bones: number) {
  const top = new THREE.Group()
  top.add(root)
  const {batch,palette} = ctx
  batch.build(top,palette.fur,palette.polished,false)
  console.info('Mire triangles',batch.triangles)
  expect(batch.bound.size).toBeLessThanOrEqual(bones)
  for (const level of [0,1,2]) {
    expect(batch.triangles[level]).toBeLessThanOrEqual(budget[level])
    root.userData.level = level
    batch.sync()
    const draws = top.children.filter((m): m is THREE.SkinnedMesh => m.visible && m instanceof THREE.SkinnedMesh)
    expect(draws.length).toBeGreaterThan(0)
    expect(draws.length).toBeLessThanOrEqual(level ? 1 : 2)
    if (level === 0) {
      const bound = new Set<THREE.Object3D>()
      for (const m of draws) {
        for (let i=0;i<m.geometry.attributes.position.count;i++) {
          for (const slot of slotsOf(m,i,true)) bound.add(m.skeleton.bones[slot])
        }
      }
      for (const anchor of batch.bound) {
        expect(root.getObjectById(anchor.id)).toBe(anchor)
        expect(bound.has(anchor)).toBe(true)
      }
    }
  }
  return {
    bounds() {
      const box = new THREE.Box3()
      nearSkin(root,p=>box.expandByPoint(p))
      expect([...box.min.toArray(),...box.max.toArray()].every(Number.isFinite)).toBe(true)
      return box
    },
    dispose() { batch.dispose(); palette.dispose() },
  }
}

const still: HeronPose = { spread:0,flex:0,tuck:0,flap:0,dihedral:0,tail:0,tailTwist:0,tailPitch:0,
  headYaw:0,headPitch:0,legs:1,grip:0,level:0,stride:0,beak:0 }

function bankPair(water: number) {
  const ctx = sample(false), top = new THREE.Group()
  const bank = {x:0,z:0,dx:1,dz:0,pools:[-2,-2,-2],wades:[-1,-1]}
  const plan = {bank,water,offset:0,frogs:[]}
  const host = capybara(ctx,plan,1), bird = heron(ctx,plan,0,host)
  top.add(host.root,bird.root)
  ctx.batch.build(top,ctx.palette.fur,ctx.palette.polished,false)
  function pose(t: number, ground: Moment['ground'], surface?: Moment['surface']) {
    const frame = {t,now:t,ground,surface,visitors:[],size:2048,night:0}
    host.pose(frame)
    bird.pose(frame)
    top.updateMatrixWorld(true)
  }
  return {host,bird,pose,dispose() { ctx.batch.dispose(); ctx.palette.dispose() }}
}

it('lays the long toes on the bank and keeps the awake gaze level as the belly settles', () => {
  const {host,bird,pose,dispose} = bankPair(-5)
  try {
    // At the loop boundary the heron rides on the back. It lands on the
    // bank at 5 s, takes its first step at 6 and flies again at 60.
    const feet = ['left','right'].map(side=>bird.root.getObjectByName(side+' leg foot')!)
    const onBack = (foot: THREE.Object3D) =>
      host.model.perch.worldToLocal(foot.localToWorld(new THREE.Vector3(.115,.002,0)))
    for (const t of [0,5.5,58.72,63]) {
      const roots = t===0 || t===63 ? [host.root] : [host.root,bird.root]
      pose(t,()=>0)
      const seated = t===0 ? feet.map(onBack) : []
      const heads = roots.map(root=>root.getObjectByName('head')!)
      const level = heads.map(head=>head.getWorldQuaternion(new THREE.Quaternion()))
      const muzzle = host.model.nose.getWorldPosition(new THREE.Vector3())
      const height = muzzle.y
      for (const [sx,sz] of [[.17,0],[-.17,0],[0,.17],[0,-.17]]) {
        const ground = (x: number,z: number) => sx*x+sz*z
        pose(t,ground)
        for (const [i,toe] of seated.entries())
          expect(onBack(feet[i]).distanceTo(toe)).toBeLessThan(.006)
        if (host.stance.doze===1) {
          host.model.nose.getWorldPosition(muzzle)
          expect((muzzle.y-ground(muzzle.x,muzzle.z))/Math.hypot(1,sx,sz)).toBeCloseTo(height,2)
        }
        for (const [k,root] of roots.entries()) {
          if (!host.stance.doze)
            expect(heads[k].getWorldQuaternion(new THREE.Quaternion()).angleTo(level[k])).toBeLessThan(Math.PI/180)
          // The heel alone used to pass while the tip cut 2 cm into the bank.
          const toes = new Map<THREE.Object3D,number>()
          const local = new THREE.Vector3()
          nearSkin(root,(p,mesh,i)=>{
            const bone = mesh.skeleton.bones[mesh.geometry.attributes.skinIndex.getX(i)]
            if (!bone.name.endsWith(' foot') || bone.worldToLocal(local.copy(p)).x<.09) return
            const gap = (p.y-ground(p.x,p.z))/Math.hypot(1,sx,sz)
            toes.set(bone,Math.min(toes.get(bone)??Infinity,gap))
          })
          expect(toes.size).toBe(root===host.root ? 4 : 2)
          for (const [bone,gap] of toes) expect(Math.abs(gap),bone.name).toBeLessThan(.006)
        }
      }
    }
  } finally { dispose() }
})

it('rides a crest and trough together while the paddles clear the shallows', () => {
  const {host,bird,pose,dispose} = bankPair(0)
  try {
    const bed = (x: number) => -.5+.17*(x+2)
    pose(0,bed)
    const y = host.root.position.y, seat = bird.root.position.y, beat = host.stance.float
    for (const wave of [-.03,.03]) {
      pose(0,bed,()=>wave)
      expect(host.stance.float).toBe(beat)
      expect(host.root.position.y-y).toBeCloseTo(wave,5)
      expect(bird.root.position.y-seat).toBeCloseTo(wave,5)
    }
    let low = Infinity
    for (const t of [0,3,7,10,14,16]) {
      pose(t,bed,()=>-.03)
      nearSkin(host.root,(p,m,i)=>{
        const bone = m.skeleton.bones[m.geometry.attributes.skinIndex.getX(i)]
        if (bone.name.endsWith(' foot')) low = Math.min(low,p.y-bed(p.x))
      })
    }
    expect(Number.isFinite(low)).toBe(true)
    expect(low).toBeGreaterThan(-.002)
  } finally { dispose() }
})

it('carries both toes continuously through takeoff and landing at either end of the visit', () => {
  const {bird,pose,dispose} = bankPair(0)
  try {
    const ground = (x: number) => x*.24
    const feet = ['left','right'].map(side=>bird.root.getObjectByName(side+' leg foot')!)
    // Sixteenths of the longest game update. A change of support used to
    // move a toe a centimetre in the first slice, however short the slice.
    const dt = .1/16
    for (const edge of [60,64,1,5]) {
      const last = feet.map(()=>new THREE.Vector3()), motion = last.map(p=>p.clone())
      const toe = new THREE.Vector3(), step = new THREE.Vector3()
      let jump = 0
      for (let j=-16;j<=16;j++) {
        pose(edge+j*dt,ground)
        for (const [k,foot] of feet.entries()) {
          foot.localToWorld(toe.set(.115,.002,0))
          step.subVectors(toe,last[k])
          if (j>-15) jump = Math.max(jump,step.distanceTo(motion[k]))
          last[k].copy(toe)
          motion[k].copy(step)
        }
      }
      expect(jump,'change of toe travel at '+edge+' s').toBeLessThan(.001)
    }
  } finally { dispose() }
})

it.each([false,true])('folds the heron neck and trails its legs in flight (mobile %s)',mobile => {
  const ctx = sample(mobile), root = new THREE.Group()
  const bird = greatBlueHeron(ctx,root)
  const check = rig(ctx,root,[6000,1600,260],16)
  bird.pose(still,0)
  const standing = check.bounds()
  expect(standing.min.y).toBeCloseTo(bird.perch.y,2)
  // Folded feathers stay on the flank, below the crown and above the knees.
  let feathers = 0
  const wing = /^(shoulder|wrist|hand)/
  nearSkin(root,(p,mesh,i)=>{
    const onWing = slotsOf(mesh,i,true).some(slot=>{
      const bone = mesh.skeleton.bones[slot]
      return wing.test(bone.name) || wing.test(bone.parent!.name)
    })
    if (!onWing) return
    feathers++
    if (Math.abs(p.z) > .23 || Math.abs(p.y) > .15) throw Error('Unfolded wing at rest '+p.toArray())
  })
  expect(feathers).toBeGreaterThan(0)
  // When the capybara dips into the pool, both wings must clear the flanks.
  bird.pose({...still,dip:1},0)
  const braced = check.bounds()
  expect(braced.min.z).toBeLessThan(-.23)
  expect(braced.max.z).toBeGreaterThan(.23)
  const flight = {...still,spread:1,level:1,legs:0}
  bird.pose(flight,0)
  const flying = check.bounds()
  expect(flying.max.z-flying.min.z).toBeGreaterThan(.95*bird.span)
  expect(flying.max.z-flying.min.z).toBeLessThan(1.05*bird.span)
  expect(flying.min.x).toBeLessThan(standing.min.x)
  expect(flying.max.y).toBeLessThan(standing.max.y)
  bird.pose({...still,stretch:1},0)
  expect(check.bounds().max.y).toBeGreaterThan(standing.max.y)
  for (const sign of [-1,1]) {
    bird.pose({...still,restLeg:sign,shake:1,ruffle:1,beak:1},.47)
    check.bounds()
    bird.pose({...flight,flex:1,flap:sign,tailTwist:sign,headYaw:sign},.21)
    check.bounds()
  }
  check.dispose()
})

it.each([false,true])('moves the capybara perch with its back and keeps the nose above water (mobile %s)',mobile => {
  const ctx = sample(mobile)
  const {model,root} = buildCapybara(ctx)
  // Four three-bone legs, a rolling back in three parts, neck, head, two ears and lids.
  const check = rig(ctx,root,[9000,2400,500],20)
  const rest = {headYaw:0,headPitch:0,blink:0,stride:0,gait:0,loaf:0,float:0,side:0}
  const point = new THREE.Vector3()
  model.pose(rest,0)
  check.bounds()
  const height = model.perch.getWorldPosition(point).y
  model.pose({...rest,loaf:1,blink:1},1)
  check.bounds()
  expect(model.perch.getWorldPosition(point).y).toBeLessThan(height)
  model.pose({...rest,float:1},1)
  check.bounds()
  expect(model.nose.getWorldPosition(point).y).toBeGreaterThan(model.waterline)
  expect(model.perch.getWorldPosition(point).y).toBeLessThan(model.waterline)
  for (const side of [-1,1]) {
    model.pose({...rest,side,headYaw:side},1)
    check.bounds()
  }
  check.dispose()
})

it.each([false,true])('keeps the frog attached through a leap and expands the calling sac (mobile %s)',mobile => {
  const ctx = sample(mobile)
  const {model,root} = buildTreeFrog(ctx)
  // Keep a smooth iris, brow and folded thigh at the leaf's viewing distance.
  const check = rig(ctx,root,[7000,1600,400],16)
  const rest = {headYaw:0,headPitch:0,blink:0,crouch:0,leap:0,cling:0,call:0}
  model.pose(rest,0)
  const crouched = check.bounds()
  const throat = root.getObjectByName('throat')!
  const width = throat.scale.x
  model.pose({...rest,call:1,blink:1},1)
  expect(throat.scale.x).toBeGreaterThan(width)
  model.pose({...rest,leap:.5},1)
  expect(check.bounds().min.x).toBeLessThan(crouched.min.x)
  model.pose({...rest,cling:1,crouch:1,headPitch:1},1)
  check.bounds()
  check.dispose()
})

// Measure the posed skin against the triangles under it, including the tilt of a moving leaf.
function checkLeaf(root: THREE.Group, leaf: THREE.BufferGeometry, at: THREE.Matrix4, seat: typeof frogSeats.ripple[number]) {
  const near: THREE.Triangle[] = []
  const q = new THREE.Vector3(), n = new THREE.Vector3()
  const vertex = (i: number) => new THREE.Vector3().fromBufferAttribute(leaf.attributes.position,leaf.index!.getX(i)).applyMatrix4(at)
  for (let k=0;k<leaf.index!.count;k+=3) {
    const face = new THREE.Triangle(vertex(k),vertex(k+1),vertex(k+2))
    if (face.closestPointToPoint(root.position,q).distanceTo(root.position)<.12) near.push(face)
  }
  expect(near.length).toBeGreaterThan(0)
  const centre = new THREE.Vector3(seat.centre.x,seat.height,seat.centre.z).applyMatrix4(at)
  const up = seat.tilt.clone().transformDirection(at)
  let deepest = 0, lowest = Infinity, radius = 0
  nearSkin(root,v=>{
    const height = q.subVectors(v,centre).dot(up)
    if (height < .003) radius = Math.max(radius,q.addScaledVector(up,-height).length())
    let gap = Infinity, side = 0
    for (const face of near) {
      const d = face.closestPointToPoint(v,q).distanceTo(v)
      if (d<gap) { gap = d; side = face.getNormal(n).dot(q.subVectors(v,q))<0 ? -1 : 1 }
    }
    lowest = Math.min(lowest,gap)
    if (side<0) deepest = Math.max(deepest,gap)
  })
  expect(radius).toBeGreaterThan(0)
  expect(radius).toBeLessThanOrEqual(seat.radius)
  if (deepest>.012 || lowest>.012) throw Error(`${root.name}: ${deepest.toFixed(3)} m through its leaf, ${lowest.toFixed(3)} m off it`)
}

// A light brush carries the frog without changing its hop. Measure in
// each drawn leaf's own space so a frog left at the resting height fails.
it('rides the spring at both ends of a hop and keeps its own time', () => {
  const ctx = sample(false)
  const site = {kind:'ripple' as const,x:14,y:18,z:-18,scale:.83,yaw:.72,radius:5}
  const grove = lobeGrove(new THREE.Scene(),[site],2048,new THREE.MeshBasicMaterial(),
    {field:new LodField(MIRE_LOD,1),masked:false})
  const item = grove.items[0], {root,pose,pivot} = frog(ctx,undefined,0)
  const top = new THREE.Group()
  top.add(root,pivot!)
  ctx.batch.build(top,ctx.palette.fur,ctx.palette.polished,false)
  const frame = (t: number): Moment => ({t,now:1_800_000_000+t,night:1,ground:()=>0,visitors:[],size:2048})
  try {
    const origins: THREE.Vector3[] = []
    for (const [index,t] of [1,5].entries()) {
      const leaf = item.leaves[index+2]
      const onLeaf = () => {
        grove.update(.016,site,111)
        const matrix = new THREE.Matrix4()
        const mesh = item.cups[0].mesh
        mesh.getMatrixAt(index+2,matrix)
        root.updateMatrix()
        return matrix.invert().multiply(root.matrix)
      }
      pose(frame(t),item)
      const rest = onLeaf()
      leaf.tilt.setFromAxisAngle(new THREE.Vector3(1,0,0),.12)
      pose({...frame(t),visitors:[{...site,id:1}]},item)
      const riding = onLeaf()
      for (let i=0;i<16;i++) expect(riding.elements[i]).toBeCloseTo(rest.elements[i],4)
      const mesh = item.cups[0].mesh, at = new THREE.Matrix4()
      mesh.getMatrixAt(index+2,at)
      checkLeaf(root,mesh.geometry,at,frogSeats.ripple[index])
      // A flat-world test missed toes buried a centimetre deep in the game.
      // Projection must preserve every foot's contact with the drawn face.
      const origin = new THREE.Vector3().setFromMatrixPosition(at)
      origins.push(origin)
      const rider = pivot!.getWorldPosition(new THREE.Vector3())
      for (const distance of [5,40]) {
        const bend = new THREE.Vector3(site.x+distance,site.z,1/curveRadius(2048,.75))
        const blade = rigidCurveMatrix(bend,origin,new THREE.Matrix4())
        const skin = rigidCurveMatrix(bend,rider,new THREE.Matrix4())
        const expected = new THREE.Vector3()
        const feet = new Set<THREE.Object3D>()
        let slip = 0
        nearSkin(root,(p,mesh,i)=>{
          const bone = mesh.skeleton.bones[mesh.geometry.attributes.skinIndex.getX(i)]
          if (!bone.name.endsWith(' foot')) return
          feet.add(bone)
          expected.copy(p).applyMatrix4(blade)
          slip = Math.max(slip,p.applyMatrix4(skin).distanceTo(expected))
        })
        expect(feet.size).toBe(4)
        expect(slip).toBeLessThan(.0001)
      }
    }
    pose(frame(3.285),item)
    const mid = root.position.clone()
    expect(pivot!.position.distanceTo(origins[0].lerp(origins[1],.5))).toBeLessThan(.0001)
    pose(frame(0),item)
    expect(mid.y-root.position.y).toBeGreaterThan(.05)
    pose({...frame(3.285),visitors:[{...site,id:1}]},item)
    expect(root.position).toEqual(mid)
  } finally {
    grove.dispose()
    ctx.batch.dispose()
    ctx.palette.dispose()
  }
})

// Park a Buggy with its rear corner across the jump and both lips free.
// The control must actually enter the solid hull, not just its bounding circle.
it('clears a parked Buggy without moving either lip or delaying a hop', async () => {
  await initPhysics()
  const {game,terrain,world} = harness(0,false)
  const buggy = createVehicle(game,terrain,'buggy',new THREE.Vector3())
  const chassis = buggy.body
  const remote = createVehicle(game,terrain,'buggy',new THREE.Vector3())
  remote.isLocal = false
  const replica = remote.body
  replica.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased,true)
  const site = {kind:'ripple' as const,x:0,y:0,z:0,scale:1,yaw:.55,radius:5}
  const material = new THREE.MeshBasicMaterial()
  const grove = lobeGrove(new THREE.Scene(),[site],2048,material,{field:new LodField(MIRE_LOD,1),masked:false})
  const item = grove.items[0], ctx = sample(false), {root,pose} = frog(ctx,undefined,0)
  const frame: Moment = {t:3.285,now:1_800_000_003.285,night:0,ground:()=>0,visitors:[],size:2048}
  try {
    pose(frame,item)
    const car = root.position.clone().sub(new THREE.Vector3(1.28,.4,1.87))
    const cars = [{id:1,x:car.x+frame.size,y:car.y,z:car.z,...buggy.standingPlan(),chassis}]
    expect(remote.standingPlan()).toEqual(buggy.standingPlan())
    chassis.setTranslation(car,true)
    replica.setTranslation(car,true)
    world.propagateModifiedBodyPositionsToColliders()
    const roof = car.y+Math.max(...BUGGY_HULL.filter((_,j)=>j%3===1))
    expect(chassisGap(chassis,root.position)).toBeLessThan(0)
    const apex = root.position.clone()
    frame.vehicles = cars
    pose(frame,item)
    expect(root.position.y-roof).toBeGreaterThan(.2)
    console.log('Mire parked Buggy apex',root.position.y-roof,'m above roof')
    // A vehicle too high to clear must not launch a frog into the sky.
    frame.vehicles = [{id:2,x:car.x,y:car.y,z:car.z,radius:4}]
    pose(frame,item)
    expect(root.position).toEqual(apex)
    console.log('Mire above lift limit, change from ordinary hop in metres',root.position.distanceTo(apex))
    // Each replay needs a separate frog. The height belongs to that launch.
    const plain = frog(ctx,undefined,0), friend = frog(ctx,undefined,0)
    const free = new THREE.Vector3()
    for (const fps of [20,30,60]) {
      let before = 0, through = 0, slip = 0
      for (let j=0;j<ROUND*fps;j++) {
        frame.t = j/fps
        frame.now = 1_800_000_000+frame.t
        frame.vehicles = []
        plain.pose(frame,item)
        free.copy(plain.root.position)
        if (chassisGap(chassis,free)<0) before++
        frame.vehicles = cars
        pose(frame,item)
        if (chassisGap(chassis,root.position)<0) through++
        if (root.userData.contact===1) slip = Math.max(slip,free.distanceTo(root.position))
      }
      console.log('Mire parked Buggy',fps,'fps',before,'unadjusted',through,'through of',ROUND*fps)
      expect(before).toBeGreaterThan(0)
      expect(through).toBe(0)
      expect(slip).toBe(0)
    }
    for (const fps of [30,60,120]) for (const falling of [false,true]) {
      const previous = new THREE.Vector3(), previousFree = new THREE.Vector3()
      let difference = 0, ordinary = 0, step = 0, lift: number | undefined, deviation = 0
      for (let j=0;j<=fps;j++) {
        frame.t = 2.8+j/fps
        frame.now = 1_800_000_000+frame.t
        // The room keeps time between physics steps. At 120 Hz the
        // vehicle holds its last pose for two different pictures.
        const time = Math.floor(j*60/fps)/60-.2
        const at = {x:apex.x+20*(time-.285),y:car.y+(falling ? .85-4.905*time*time : 0),z:apex.z}
        chassis.setTranslation(at,true)
        replica.setTranslation(at,true)
        world.propagateModifiedBodyPositionsToColliders()
        const vehicle = {...cars[0],...at,vx:20,vy:falling ? -9.81*time : 0}
        frame.vehicles = []
        plain.pose(frame,item)
        free.copy(plain.root.position)
        frame.vehicles = [vehicle]
        pose(frame,item)
        frame.vehicles = [{...vehicle,...remote.standingPlan(),chassis:replica}]
        friend.pose(frame,item)
        difference = Math.max(difference,friend.root.position.distanceTo(root.position))
        if (j) {
          ordinary = Math.max(ordinary,previousFree.distanceTo(free))
          step = Math.max(step,previous.distanceTo(root.position))
        }
        previous.copy(root.position)
        previousFree.copy(free)
        const s = THREE.MathUtils.clamp((frame.t-3)/.57,0,1), share = 4*s*(1-s)
        if (share>.001) lift ??= (root.position.y-free.y)/share
        deviation = Math.max(deviation,Math.abs(root.position.y-free.y-(lift??0)*share))
      }
      console.log('Mire metres per frame',fps,'fps ordinary',ordinary,falling ? 'falling' : '20 m/s',step,
        'replica gap',difference,'lift',lift,'arc error',deviation)
      if (falling) expect(lift).toBe(0) // Clear overhead at launch. A later fall meets the shield.
      else expect(lift).toBeGreaterThan(0)
      expect(difference).toBe(0)
      expect(deviation).toBeLessThan(.000001)
      expect(step).toBeLessThanOrEqual(ordinary+4*lift!/(.57*fps)+.000001)
    }
  } finally {
    grove.dispose()
    material.dispose()
    ctx.batch.dispose()
    ctx.palette.dispose()
    world.free()
  }
})

// The driver's leaf can tilt while a second player's spring is asleep.
// Both wait for the same signal and then cross once, even over the clock wrap.
it.each([0,1])('brings the hop off lip %i forward only when the room agrees', side => {
  const site = {kind:'ripple' as const,x:18,y:2,z:4,scale:1,yaw:.7,radius:5}
  const material = new THREE.MeshBasicMaterial()
  const grove = lobeGrove(new THREE.Scene(),[site],2048,material,{field:new LodField(MIRE_LOD,1),masked:false})
  const item = grove.items[0], leaf = item.leaves[2+side]
  const ctx = sample(false), driver = frog(ctx,undefined,0), friend = frog(ctx,undefined,0)
  const calls: CreatureEvent[] = []
  const begin = side ? 5 : 15
  const frame = (s: number): Moment => ({t:(begin+s)%20,now:1_800_000_000+s,night:0,ground:()=>0,visitors:[],size:2048})
  resetCreatureEvents()
  setCreatureRoom({active:()=>true,speaksFor:id=>id===1,send:e=>calls.push(e)})
  setWorldVehicles(()=>[{...site,id:1}])
  try {
    driver.pose(frame(0),item)
    const rest = driver.root.position.clone()
    const down = new THREE.Vector3(0,-1,0)
    const axis = rest.clone().sub(new THREE.Vector3(site.x+leaf.x,site.y+leaf.y,site.z+leaf.z)).cross(down).normalize()
    leaf.tilt.setFromAxisAngle(axis,-ripplePadBend.value)
    driver.pose(frame(0),item)
    expect(driver.root.position.y).toBeGreaterThan(rest.y)
    expect(calls).toHaveLength(0)
    leaf.tilt.setFromAxisAngle(axis,ripplePadBend.value)
    driver.pose(frame(0),item)
    expect(driver.root.position.y).toBeLessThan(rest.y)
    expect(calls).toHaveLength(1)
    expect(calls[0].plan).toBe(CREATURE_PLANS.mirePadFrogs)
    const bent = driver.root.position.clone()
    driver.pose(frame(2.5),item)
    expect(driver.root.position).toEqual(bent)
    const agreed = decodeCreatureEvent(encodeCreatureEvent(calls[0]))!
    receiveCreatureEvent(agreed)
    const tilt = leaf.tilt.clone()
    setWorldVehicles(()=>[])
    let highest = -Infinity
    for (let n=0;n<=11*60;n++) {
      const at = frame(n/60)
      leaf.tilt.copy(tilt)
      driver.pose(at,item)
      leaf.tilt.identity()
      friend.pose(at,item)
      // Each pivot interpolates its two blade origins by the same share.
      // Only the very small shift of the spring neck differs.
      expect(driver.pivot!.position.distanceTo(friend.pivot!.position)).toBeLessThan(.03)
      highest = Math.max(highest,friend.root.position.y)
      if (n===4*60) {
        expect(friend.root.position.distanceTo(rest)).toBeGreaterThan(.25)
        expect(driver.root.position.distanceTo(friend.root.position)).toBeLessThan(.0001)
        resetCreatureEvents([agreed])
      }
    }
    expect(highest).toBeGreaterThan(Math.max(rest.y,friend.root.position.y)+.08)
    expect(driver.root.position.distanceTo(friend.root.position)).toBeLessThan(.0001)
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents()
    setWorldVehicles(()=>[])
    grove.dispose()
    material.dispose()
    ctx.batch.dispose()
    ctx.palette.dispose()
  }
})

// Found in pictures (#863): the frogs sat level on leaves that stand almost upright, so from one side
// only their toes came through and from the other half a frog. Measured on the leaf the game grows.
it.each(['lantern','crown'] as const)('keeps a resting frog on the outside of its %s leaf',kind => {
  const plant = {kind,x:0,z:0,y:0,scale:1.3,yaw:.7}
  const leaf = grow(kind,0,802)
  const at = new THREE.Matrix4().makeRotationY(plant.yaw).scale(new THREE.Vector3().setScalar(plant.scale))
  for (let i=0;i<3;i++) {
    const ctx = sample(false), {root,pose} = frog(ctx,plant,i)
    const top = new THREE.Group()
    top.add(root)
    ctx.batch.build(top,ctx.palette.fur,ctx.palette.polished,false)
    // Mid rest on each side of the hop, whatever the frog's own start.
    for (const t of [8,17.4]) {
      pose({t:t-3*i-(kind==='crown' ? 1 : 0)+20,now:5,night:1,ground:() => 0,visitors:[],size:2048} satisfies Moment)
      checkLeaf(root,leaf,at,frogSeats[kind][i][t===8 ? 1 : 0])
    }
    ctx.batch.dispose()
    ctx.palette.dispose()
  }
  leaf.dispose()
})

it('bounds by choice, turns to the visitor and comes back with the bird still on the perch', () => {
  const {host,bird,dispose,pose:poseSlope} = bankPair(0)
  const plan = {bank:{x:0,z:0,dx:1,dz:0,pools:[-2,-2,-2],wades:[-1,-1]},water:0,offset:0,frogs:[]}
  const place = capybaraPlace(plan,1), at = new THREE.Vector3()
  const ground = (x:number) => .04*x
  const visitor = {id:7,x:1,y:.5,z:2,vx:8,driving:true}
  const frame: Moment = {t:0,now:0,night:0,ground,visitors:[],vehicles:[],size:2048}
  const nose = at.clone(), last = at.clone(), rotation = new THREE.Quaternion(), prior = rotation.clone()
  const feet = ['fore L','fore R','hind L','hind R'].map(name => host.root.getObjectByName(name+' foot')!)
  const paw = at.clone()
  let flight = 0, loadHind = 0, loadFore = 0, arched = 0
  try {
    for (let n=0;n<=6*120;n++) {
      frame.t = ROUND+23+n/120
      frame.now = 1800000000+frame.t
      const yaw = place(frame.t,at)
      host.pose(frame)
      const alone = host.stance.headYaw
      frame.visitors = frame.vehicles = [visitor]
      host.pose(frame)
      const {stance:p,root,model} = host
      if (Math.hypot(at.x-root.position.x,at.z-root.position.z)>1e-6 || root.rotation.y!==yaw)
        throw Error('visitor changed the route')
      model.nose.getWorldPosition(nose)
      model.nose.getWorldQuaternion(rotation)
      if (!nose.toArray().every(Number.isFinite) || !rotation.toArray().every(Number.isFinite) ||
          (n && (nose.distanceTo(last)>.09 || rotation.angleTo(prior)>.15))) throw Error('snapped at '+frame.t)
      last.copy(nose)
      prior.copy(rotation)
      if (p.gallop!>.9) {
        expect(p.headPitch).toBeLessThan(0)
        expect(p.headYaw).toBeGreaterThan(alone)
        const [a,b,c,d] = p.prints!
        if (feet.every(foot => {
          foot.getWorldPosition(paw)
          return paw.y-ground(paw.x)>.01
        })) flight++
        if (c.lift<.001 && a.lift>.5) loadHind++
        if (a.lift<.001 && c.lift>.5) loadFore++
        arched = Math.max(arched,Math.abs(root.position.z))
      }
      frame.visitors = frame.vehicles = []
    }
    expect(Math.min(flight,loadFore,loadHind)).toBeGreaterThan(0)
    expect(arched).toBeGreaterThan(.05)
    // The reported bank rises about 30 cm per metre. The feet can all
    // clear a rise while a folded foreleg or the breast goes through it.
    let low = Infinity
    const slope = (x:number) => .31*x
    for (let j=0;j<=48;j++) {
      poseSlope(ROUND+25.72+j/26,slope)
      nearSkin(host.root,p => { low = Math.min(low,p.y-slope(p.x)) })
    }
    expect(Number.isFinite(low)).toBe(true)
    expect(low).toBeGreaterThan(-.01)
    // On the first pause past the last bound, the shoulders must not
    // collapse towards the uphill forepaws just because speed reached zero.
    poseSlope(ROUND+29,slope)
    const chest = host.root.getObjectByName('chest')!.getWorldPosition(at)
    const hip = host.root.getObjectByName('pelvis')!.getWorldPosition(last)
    expect(chest.y-hip.y).toBeGreaterThan(.08)
    for (let t=65;t<120;t+=.25) {
      frame.t = ROUND+t
      frame.now = 1800000000+frame.t
      host.pose(frame)
      bird.pose(frame)
      expect(host.stance.gallop).toBe(0)
      bird.root.localToWorld(at.set(-.044,-.568,0))
      expect(at.distanceTo(host.model.perch.getWorldPosition(nose))).toBeLessThan(.002)
    }
  } finally { dispose() }
})
