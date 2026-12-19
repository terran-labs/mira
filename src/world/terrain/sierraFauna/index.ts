import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { worldSeed } from '../../../../shared/params'
import { markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { dayNow } from '../../sky/dayCycle'
import { planCreatures, type CreatureMember, type CreaturePlan } from '../../creatures/plan'
import { creaturePose, newCreaturePose, type CreaturePose } from '../../creatures/pose'
import { applyCreaturePose, trunkHeight, type CreatureRig } from '../../creatures/rig'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { joint, materials, randomStream, scenery, type Ground } from './sculpt'
import { muleDeer, type DeerLook } from './deer'
import { SIERRA_DEER_FAMILY, SIERRA_PAD_KEEP_OUT } from './species'
import { beaver, chipmunk, cottontail } from './small'

// The deer family walks its own planned round (species.ts, world/creatures). These are the
// residents that still keep to one spot. Each faces local +X with feet on the sampled ground.
const residents = [
  { name:'Cottontail', kind:'rabbit', x:-3, z:6, yaw:-.22, scale:1,  length:.2, width:.095, search:.39 },
  { name:'Young cottontail', kind:'kit', x:-3.76, z:6.34, yaw:-1.06, scale:.71,  length:.15, width:.07, search:.21 },
  { name:'Beaver on the bank', kind:'beaver', x:5, z:-8, yaw:-.28, scale:1,  length:.59, width:.21, search:1.24 },
  { name:'Chipmunk with a seed', kind:'chipmunk', x:-13, z:0, yaw:-.35, scale:1,  length:.125, width:.04, search:.38 },
]

function fitPatch(land: Ground, pose: typeof residents[number], random: () => number) {
  let best: { x: number; y: number; z: number; height: Ground; cost: number } | undefined
  const start = random()*Math.PI*2
  for (let i = 0; i < 28; i++) {
    const distance = pose.search*Math.sqrt(i/27)
    const angle = start + i*2.399963
    const x = pose.x + Math.cos(angle)*distance
    const z = pose.z + Math.sin(angle)*distance
    const y = land(x,z)
    if (!(y > .025)) continue
    const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw)
    const height: Ground = (dx,dz) => land(x + dx*c + dz*s, z - dx*s + dz*c)
    let spread = 0
    for (const a of [-1,0,1]) {
      for (const b of [-1,1]) {
        const h = height(a*pose.length,b*pose.width)
        if (!(h > .015)) spread = Infinity
        spread = Math.max(spread,Math.abs(h-y))
      }
    }
    const cost = spread / pose.scale + distance*.017
    if (Number.isFinite(cost) && (!best || cost < best.cost)) best = {x,y,z,height,cost}
    if (cost < .008) break
  }
  return best
}

// The moving beaver and its two diverging ripples need a clear, submerged lane.
function swimLane(land: Ground) {
  for (const z of [-18,-21,-24,-28,-33,-40,-48,-60]) {
    for (const x of [4,0,-4,9,-10]) {
      let deep = true
      for (let i = -4; i <= 4 && deep; i++) {
        for (const dz of [-1.55,0,1.55,2.85]) {
          if (!(land(x+i,z+dz) < -.5)) deep = false
        }
      }
      if (deep) return {x,z}
    }
  }
}

function wake(root: THREE.Group, mobile: boolean) {
  const points: number[] = [], indices: number[] = [], colors: number[] = []
  for (const side of [-1,1]) {
    for (let ridge = 0; ridge < 3; ridge++) {
      for (let i = 0; i <= 24; i++) {
        const t = i/24
        const x = .43 - t*1.55 - ridge*.18
        const width = .037 + .49*Math.sqrt(t) + ridge*.06
        const alpha = .27*(1-t)**1.4 * (1-ridge*.23)
        for (const k of [-1,0,1]) {
          points.push(x,.009 + ridge*.002,side*(width + k*(.012+.022*t)))
          colors.push(.88,.98,1,k===0 ? alpha : 0)
        }
        const j = points.length/3 - 3
        if (i) for (const k of [j,j+1]) indices.push(k-3,k-2,k,k,k-2,k+1)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  const ripple = new THREE.Mesh(geometry,scenery(new THREE.MeshBasicNodeMaterial({
    transparent:true, depthWrite:false, vertexColors:true, side:THREE.DoubleSide,
  }),mobile))
  ripple.material.forceSinglePass = true
  ripple.renderOrder = 3
  registerAcrossWater(ripple, 'above')
  root.add(ripple)
  return ripple
}

// Ground-hugging occlusion fades to zero before the perimeter, even on sloping
// patches. All seven residents and their hoof shadows share one draw.
function contactBatch(land: Ground, parent: THREE.Group, mobile: boolean) {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  function shadow(x: number,z: number,yaw: number,rx: number,rz: number,opacity: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const offset = points.length/3
    const segments = rx < .15 ? 8 : 16
    const rings = rx < .15 ? 2 : 4
    for (let i = 0; i <= rings; i++) {
      const r = i/rings
      for (let j = 0; j < segments; j++) {
        const a = j * Math.PI*2/segments
        const dx = rx*r*Math.cos(a), dz = rz*r*Math.sin(a)
        const px = x + dx*c + dz*s, pz = z - dx*s + dz*c
        points.push(px,land(px,pz)+.0035,pz)
        colors.push(.037,.023,.013,opacity*(1-r*r)**3)
        if (i) {
          const n = offset + segments*i + j
          const next = offset + segments*i + (j+1)%segments
          indices.push(n-segments,next,n,next,n-segments,next-segments)
        }
      }
    }
  }
  function finish() {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
    geometry.setIndex(indices)
    const material = scenery(new THREE.MeshBasicNodeMaterial({
      vertexColors:true, transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2,
    }),mobile)
    const mesh = new THREE.Mesh(geometry,material)
    mesh.name = 'Wildlife ground occlusion'
    freezeMatrix(mesh)
    parent.add(mesh)
    registerAcrossWater(mesh, 'above')
    return mesh
  }
  return {shadow,finish}
}

type Pose = (phase: number, curiosity: number, turn: number, seconds: number, depth: number) => void
interface Watcher {
  quietSince?: number
  visit?: number
  dive?: number
}
interface Deer extends Watcher {
  member: CreatureMember
  root: THREE.Group
  rig: CreatureRig
  animate(t: number, look: DeerLook): void
  pose: CreaturePose
  shade: THREE.Mesh
  phase: number
}
// In family order: the doe leads, her fawn follows, the buck brings up the rear.
const DEER = [['Mule deer doe','doe',0x5eb82], ['Spotted fawn','fawn',0x31de4], ['Mule deer buck','buck',0xd5089]] as const

// A soft patch of shade that travels under a walking animal.
function shadeGeometry() {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const rings = 4, segments = 16
  for (let i = 0; i <= rings; i++) {
    const r = i/rings
    for (let j = 0; j < segments; j++) {
      const a = j*Math.PI*2/segments
      points.push(r*Math.cos(a),0,r*Math.sin(a))
      colors.push(.037,.023,.013,.3*(1-r*r)**2)
      if (i) {
        const n = segments*i+j, next = segments*i+(j+1)%segments
        indices.push(n-segments,next,n,next,n-segments,next-segments)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  return geometry
}

/** A patient visitor at a respectful distance earns a look. Passing at speed or closing right
 * in earns nothing, and each look is followed by a long stretch of ordinary life. */
function attention(actor: Watcher, seconds: number, gentle: boolean, distance: number, radius: number, phase: number): number {
  if (!gentle || distance >= radius*radius || distance < 2.5*2.5) actor.quietSince = undefined
  else {
    actor.quietSince ??= seconds
    if (seconds-actor.quietSince > 2.5+.65*Math.sin(phase) &&
        seconds-(actor.visit ?? -Infinity)>18 && actor.dive == null) actor.visit = seconds
  }
  const age = seconds-(actor.visit ?? -Infinity)
  return THREE.MathUtils.smoothstep(age,0,1.4)*(1-THREE.MathUtils.smoothstep(age,2.6,4.8))
}

interface Actor extends Watcher {
  root: THREE.Group
  animate: Pose
  phase: number
  range: number
  radius: number
  swimmer?: boolean
  resume?: number
  crowdedSince?: number
}

/**
 * Local scenery only. No bodies, interaction targets, or separate animation loop.
 * `clear` is false where a trunk or a solid rock fills the disc; it is asked once, while the
 * deer plan their round, never per frame.
 */
export function createSierraFauna(game: Game, ground: Ground, water?: Ground, glacialContacts = false,
  clear?: (x: number, z: number, radius: number) => boolean): {
  update(seconds: number): void
  dispose(): void
  /** The shared plan the walking animals follow, for tools and the lab. */
  creatures: CreaturePlan
} {
  const { scene, camera } = game
  const land = ground
  const mobile = resolvedQualityProfile() === 'mobile'
  const seed = worldSeed.value
  const group = joint(scene,'Sierra wildlife')
  freezeMatrix(group)
  const palette = materials(mobile)
  const ctx = { mobile, palette, random:randomStream(seed ^ 0x72beaf) }
  const contacts = contactBatch(land,group,mobile)
  const actors: Actor[] = []
  const poses = randomStream(seed ^ 0x7139)
  for (const pose of residents) {
    const fit = fitPatch(land,pose,poses)
    if (!fit) continue
    const {x,y,z,height} = fit
    const {kind,scale,name,yaw} = pose
    const root = joint(group,name,x,y,z)
    root.rotation.y = yaw
    root.scale.setScalar(scale)
    freezeMatrix(root)
    const ground: Ground = (dx,dz) => (height(dx*scale,dz*scale)-y)/scale
    const deer = false
    const rabbit = kind === 'rabbit' || kind === 'kit'
    if (glacialContacts && deer) {
      contacts.shadow(x,z,yaw,pose.length*1.48,pose.width*1.76,.25)
    } else if (glacialContacts && rabbit) {
      // Let the paw contacts read separately from the softer shade under the belly.
      contacts.shadow(x,z,yaw,pose.length*1.35,pose.width*1.68,.42)
    } else {
      contacts.shadow(x,z,yaw,pose.length*1.35,pose.width*1.94,deer ? .19 : .52)
    }
    const c = Math.cos(yaw), s = Math.sin(yaw)
    function feet(dx: number,dz: number) {
      const radius = deer ? .114 : kind==='chipmunk' ? .044 : kind==='beaver' ? .136 : .082
      let stampX = dx, rx = radius*scale, rz = rx*.61, opacity = .68
      if (glacialContacts && deer) {
        // The split toes in deer.ts project forward from the sampled sole.
        stampX += .028
        rx = .126*scale
        rz = .085*scale
      } else if (glacialContacts && rabbit) {
        // Cottontail hind paws extend forward from the sampled ankle in small.ts.
        const hind = dx < 0
        stampX += hind ? .032 : .001
        rx = (hind ? .108 : .060)*scale
        rz = (hind ? .043 : .032)*scale
        opacity = hind ? .64 : .56
      }
      const px = x + scale*(stampX*c+dz*s)
      const pz = z + scale*(dz*c-stampX*s)
      contacts.shadow(px,pz,yaw,rx,rz,opacity)
      return ground(dx,dz)
    }
    let animate: Pose
    if (kind === 'beaver') animate = beaver(ctx,root,false,feet)
    else if (kind === 'chipmunk') animate = chipmunk(ctx,root,feet)
    else animate = cottontail(ctx,root,kind==='kit',feet)
    const phase = poses()*36
    const range = Math.max(24, (mobile ? 86 : 156)*pose.length)
    actors.push({root,animate,phase,range,radius:deer ? 13 : 8})
  }
  const shadows = contacts.finish()
  // The deer family: one plan for the world, the same in every client, sampled on the room clock.
  const pad = SIERRA_PAD_KEEP_OUT
  const plan = planCreatures({
    seed, ground: land, water: 0,
    clear: (x,z,r) => Math.hypot(x-pad.x,z-pad.z) > pad.radius+r && (clear?.(x,z,r) ?? true),
  }, [SIERRA_DEER_FAMILY])
  const shade = shadeGeometry()
  const shadeMaterial = scenery(new THREE.MeshBasicNodeMaterial({
    vertexColors:true, transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2,
  }),mobile)
  const herd: Deer[] = plan.groups[0].members.map((member,i) => {
    const [name,kind,salt] = DEER[i]
    const root = joint(group,name)
    root.scale.setScalar(member.spec.scale)
    const {rig,animate} = muleDeer({...ctx,random:randomStream(seed ^ salt)},root,kind,
      member.spec.species.legs,trunkHeight(member),land)
    const patch = new THREE.Mesh(shade,shadeMaterial)
    patch.name = 'Deer shade'
    patch.position.y = .012
    patch.scale.set(.86,1,.36)
    root.add(patch)
    registerAcrossWater(patch,'above')
    return {member,root,rig,animate,pose:newCreaturePose(member.spec.species.legs.length),shade:patch,phase:poses()*36}
  })
  const deerRange = mobile ? 60 : 110
  // The room clock can step when the network first syncs. Follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  const lane = swimLane(land)
  let ripple: ReturnType<typeof wake> | undefined
  if (lane) {
    const name = 'Swimming beaver'
    const root = joint(group,name,lane.x,0,lane.z)
    const swimmer = joint(root,'Swimming pose',0,-.293,0)
    swimmer.rotation.z = .19
    const swim = beaver(ctx,swimmer,true,ground)
    const trail = wake(root,mobile)
    ripple = trail
    const animate: Pose = (t,curiosity,turn,seconds,depth) => {
      const a = t*.186
      root.position.x = lane.x + 2.32*Math.sin(a)
      root.position.z = lane.z + .79*(1-Math.cos(a))
      // Move the wake with the same waves that the lake draws.
      const surface = water?.(root.position.x, root.position.z) ?? 0
      if (!Number.isFinite(surface) || surface <= land(root.position.x, root.position.z)) {
        root.visible = false
        return
      }
      root.position.y = surface
      root.rotation.y = -Math.atan2(.79*Math.sin(a),2.32*Math.cos(a))
      swimmer.position.y = -.293 + .007*Math.sin(3.17*t) + curiosity*.018 - .27*depth
      swimmer.rotation.z = .19 - .18*Math.sin(depth*Math.PI)
      swimmer.visible = depth < 1
      swimmer.rotation.x = .05*Math.sin(t*3.68)
      trail.scale.z = .97 + .075*Math.sin(t*3.17)
      trail.material.opacity = 1-depth
      swim(t,curiosity,turn)
    }
    actors.push({root,animate,phase:0,range:mobile ? 42 : 75,swimmer:true,radius:10})
  }
  markStaticCurveTree(group)
  const previous = camera.position.clone()
  let last = 0
  function update(seconds: number) {
    const dt = seconds-last
    last = seconds
    const eye = camera.position
    const gentle = dt>0 && dt<.6 && eye.distanceToSquared(previous)<(1.4*dt)**2
    previous.copy(eye)
    group.visible = eye.lengthSq() < 150*150
    shadows.visible = eye.lengthSq() < 58*58
    if (!group.visible) {
      for (const actor of actors) actor.quietSince = undefined
      return
    }
    const room = dayNow()
    if (!(Math.abs(room-shown) < 6) || !(dt > 0 && dt < .6)) shown = room
    else shown += dt*(1+Math.max(-.5,Math.min(.5,(room-shown-dt)*.5)))
    for (const deer of herd) {
      const { member, root, pose, phase } = deer
      creaturePose(plan,0,herd.indexOf(deer),shown,land,pose)
      const distance = (eye.x-pose.x)**2+(eye.y-pose.y)**2+(eye.z-pose.z)**2
      root.visible = distance < deerRange*deerRange
      if (!root.visible) { deer.quietSince = undefined; continue }
      applyCreaturePose(deer.rig,member,pose)
      deer.shade.rotation.set(pose.roll,0,pose.pitch)
      // A deer looks up only while it is standing; one on the move keeps its own counsel.
      const curiosity = pose.moving ? 0 : attention(deer,seconds,gentle,distance,13,phase)
      if (pose.moving) deer.quietSince = undefined
      const direction = Math.atan2(pose.z-eye.z,eye.x-pose.x)-pose.yaw
      const toward = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const scan = .55*Math.sin(shown*.37+phase)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      deer.animate(shown%3600+phase,{
        feed: Math.max(pose.graze,pose.drink), alert: Math.max(.75*pose.look,curiosity),
        turn: curiosity > .02 ? toward : scan, rest: pose.rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride,
      })
    }
    for (const actor of actors) {
      const { root, radius, range, phase, animate } = actor
      const distance = eye.distanceToSquared(root.position)
      root.visible = distance < range*range
      if (!root.visible) {
        actor.quietSince = undefined
        if (!actor.swimmer) continue
      }
      // Stay a respectful distance. Passing at speed or closing right in
      // earns no attention. Each visit ends in a long stretch of ordinary life.
      const crowded = distance < 2.5*2.5
      const curiosity = attention(actor,seconds,gentle,distance,radius,phase)
      let depth = 0
      if (actor.swimmer) {
        if (crowded) {
          actor.crowdedSince ??= seconds
          if (seconds-actor.crowdedSince > .75) actor.dive ??= seconds
        } else actor.crowdedSince = undefined
        if (actor.dive != null) {
          if (distance < radius*radius) actor.resume = undefined
          else actor.resume ??= Math.max(actor.dive+12,seconds+3)
          depth = THREE.MathUtils.smoothstep(seconds-actor.dive,0,1.7)
          if (actor.resume != null) {
            depth *= 1-THREE.MathUtils.smoothstep(seconds-actor.resume,0,2.3)
            if (seconds>=actor.resume+2.3) actor.resume = actor.dive = undefined
          }
        }
      }
      const direction = Math.atan2(root.position.z-eye.z,eye.x-root.position.x)-root.rotation.y
      const turn = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      animate(seconds+phase,curiosity,turn,seconds,depth)
    }
  }
  function dispose() {
    group.removeFromParent()
    unregisterAcrossWater(shadows)
    if (ripple) unregisterAcrossWater(ripple)
    for (const deer of herd) unregisterAcrossWater(deer.shade)
    retire(group)
    group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    palette.dispose()
    shadows.material.dispose()
    shadeMaterial.dispose()
    herd.length = 0
    ripple?.material.dispose()
    actors.length = 0
    group.clear()
  }
  update(0)
  return { update, dispose, creatures: plan }
}
