/** Christmas stills only. Local +Z looks out of camp, +X is right from the visitor's side.
 * All the feet, grips and returned landmarks are solved in world metres. */
import * as T from 'three/webgpu'
import { ReyRig } from './vehicles/rey/ReyRig'
import { REY_SCULPT_SOLE_Y as SOLE_Y, REY_SCULPT_SOLE_Z as SOLE_Z } from './vehicles/rey/sculptForms'
import { gestures } from './world/yetiCamp/life/gestures'
import { yetiLockWidth } from '../shared/faunaParams'
import { markStaticCurveTree } from './world/curve'
import { type CreatureMember } from './world/creatures/plan'
import { newCreaturePose, settlePose, standPose, type CreatureGround } from './world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, padTurn, solveLimb, trunkHeight } from './world/creatures/rig'
import { FaunaBatch } from './world/creatures/worldFauna/batch'
import { joint, materials, randomStream, scenery } from './world/creatures/worldFauna/sculpt'
import { yeti, yetiLookAtRest, type Yeti } from './world/creatures/glacialFauna/yeti'
import { YETI_FAMILY, YETI_RIDER } from './world/creatures/glacialFauna/yetiSpecies'
import { campHands, foldKnees, hold, palmPad, restHands } from './world/creatures/glacialFauna/yetiHands'
import { newYetiCue, type YetiPoint } from './world/creatures/glacialFauna/yetiLife'
import { currentSeaLeads } from './world/terrain/seaIce'
import { leadEdgeAt, type LeadPlan } from './world/terrain/seaLeads'
import { BEAR_FAMILIES } from './world/creatures/glacialFauna/bearFamily'
import { bearLookAtRest, polarBear } from './world/creatures/glacialFauna/polarBear'
import { iceSkin } from './world/creatures/iceFauna/skin'
import { buildFox, buildPenguin, buildSeal, buildNarwhal, type IceBuilder } from './world/creatures/iceFauna/models'
import { newWhalePose, newFoxPose, newPenguinPose, newSealPose } from './world/creatures/iceFauna/pose'
import { createCampFire } from './world/yetiCamp/fire'

const V = T.Vector3, Q = T.Quaternion
const { sin, cos, PI } = Math
const up = new V(0, 1, 0)
type Arm = Yeti['bones']['arms'][number]
type Player = Yeti & { root: T.Group; member: CreatureMember; index: number }
type Place = { origin: YetiPoint; approach: { x: number; z: number } }
type Fire = ReturnType<typeof createCampFire>
type Landmark = YetiPoint & { name: string }
type StageOptions = {
  scene: T.Object3D; live: T.Group; ground: CreatureGround; camp: Place; fire: Fire; seed: number; leads?: () => LeadPlan | null
}

declare global {
  interface Window { miraStage?: ReturnType<typeof christmasStage> }
}

// The two visitors have their own skeletons, faces, heights and coat streams.
const guests = [
  { ...YETI_FAMILY[6], name: 'Silver visitor', salt: 0xd4825, spec: { ...YETI_FAMILY[6].spec, scale: .81 } },
  { ...YETI_FAMILY[3], name: 'Golden visitor', salt: 0x153af, spec: { ...YETI_FAMILY[3].spec, scale: .53 } },
]
const family = [...YETI_FAMILY, {
  ...YETI_RIDER, age: 'baby' as const,
  spec: { species: YETI_RIDER.species, scale: YETI_RIDER.scale, lag: 0, side: 0 },
}, ...guests]

/** Move the free tips only. Locks are independent triangles grown after the skin.
 * Keep a copy of their rest points so scrubbing backwards never accumulates a bend. */
function comb(mesh: T.SkinnedMesh) {
  const p = mesh.geometry.attributes.position, ix = mesh.geometry.index!.array
  const used = new Uint8Array(p.count)
  for (const v of ix) used[v]++
  const tips: number[] = []
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i+1], c = ix[i+2]
    if (used[a] !== 1 || used[b] !== 1 || used[c] !== 1) continue
    const tip = Math.max(a,b,c)
    if (tip - Math.min(a,b,c) !== 2 || p.getY(tip) < .19 || p.getY(tip) > 2.19) continue
    const x = p.getX(tip), z = p.getZ(tip)
    const l = Math.hypot(x-p.getX(tip-1), p.getY(tip)-p.getY(tip-1), z-p.getZ(tip-1))
    if (l > .035 && l < .29) tips.push(tip,x,z,l)
  }
  return (wind: number) => {
    for (let i = 0; i < tips.length; i += 4) {
      const offset = tips[i+3]*wind
      p.setX(tips[i], tips[i+1] - .53*offset)
      p.setZ(tips[i], tips[i+2] - .29*offset)
    }
    p.needsUpdate = true
  }
}

function shoulder(p: Player, arm: Arm) {
  return arm.upper.getWorldPosition(new V())
}

function reach(p: Player, arm: Arm, goal: T.Vector3, palm: T.Vector3, fingers: T.Vector3, pole: T.Vector3) {
  const inverse = p.root.quaternion.clone().invert()
  const turn = padTurn(fingers.clone().negate(), palm, new Q()).premultiply(inverse)
  return hold(p.bones, arm, p.root.worldToLocal(goal.clone()), turn, pole, 1)
}

function hand(p: Player, side: number) {
  return p.bones.arms.find(arm => arm.s === side)!
}

function pad(p: Player, arm: Arm) {
  return arm.foot.localToWorld(palmPad(p.bones, new V()))
}

// Close the last few millimetres from the palm the first wrist actually achieved.
function clasp(a: Player, left: Arm, b: Player, right: Arm, at: T.Vector3, normal: T.Vector3, fingers: T.Vector3) {
  const pole = (arm: Arm) => new V(-.36,-1,.48*arm.s)
  reach(a, left, at, normal, fingers, pole(left))
  reach(b, right, pad(a,left), normal.clone().negate(), fingers, pole(right))
  left.fingers.rotation.z = .56
  right.fingers.rotation.z = .48
}


// Rey's boots face -Z. Keep the original thigh, shin and sleeve lengths, resolving
// the hinge into the plane of the raised knee or the relaxed, outboard elbow.
function foldRey(upper: T.Group, lower: T.Group, target: T.Vector3, pole: T.Vector3, length: number) {
  const a = lower.position.length(), b = length
  const axis = target.clone().sub(upper.position)
  const d = T.MathUtils.clamp(axis.length(), Math.abs(a-b)+.0001, a+b-.0001)
  axis.normalize()
  const along = (d*d + a*a - b*b)/(2*d)
  pole.addScaledVector(axis, -pole.dot(axis)).normalize()
  const elbow = axis.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0,a*a-along*along)))
  const down = new V(0,-1,0)
  upper.quaternion.setFromUnitVectors(down, elbow.clone().normalize())
  const end = axis.multiplyScalar(d).sub(elbow).normalize()
  lower.quaternion.setFromUnitVectors(down,end.applyQuaternion(upper.quaternion.clone().invert()))
}

// Keep the party on the unbroken sheet, with open water on frame right.
// Sample the actual ragged mask rather than treating the capsule as the shore.
function shore(plan: LeadPlan, camp: Place): Place {
  let best = Infinity, chosen: Place | undefined
  for (let i = 0; i < plan.caps.length; i += 5) {
    const [ax, az, bx, bz, radius] = plan.caps.subarray(i,i+5)
    const midX = (ax+bx)/2, midZ = (az+bz)/2
    const base = Math.atan2(bz-az,bx-ax) + PI/2
    if (radius < 6) continue
    for (let j = 0; j < (ax === bx && az === bz ? 16 : 2); j++) {
      const a = base+j*PI+(j>>1)*PI/8, vx = cos(a), vz = sin(a)
      const edge = (r: number,z: number) => leadEdgeAt(plan,midX-r*vx-z*vz,midZ-r*vz+z*vx)
      let left = 0, right = radius+5
      if (edge(left,0)>-6 || edge(right,0)<0) continue
      for (let n = 0; n < 13; n++) {
        const d = (left+right)*.5
        if (edge(d,0)<0) left = d
        else right = d
      }
      const x = midX-right*vx, z = midZ-right*vz
      if (Math.max(Math.abs(x),Math.abs(z))>plan.size/2-26) continue
      let cost = Math.hypot(x-camp.origin.x,z-camp.origin.z)/plan.size
      for (const along of [-5,-3,-1,-.5,0,.5,1,3,5]) {
        const lip = edge(right,along)
        cost += Math.abs(lip) + 18*Math.max(0,-lip-.23)
        cost += 4*Math.max(0,edge(right-6,along)+5.2)
        for (const across of [1,3,6,9,12,15]) cost += 40*Math.max(0,.45-edge(right+across,along))
      }
      if (cost < best) {
        best = cost
        chosen = { origin:{ x,y:plan.sea,z }, approach:{ x:-vz,z:vx } }
      }
    }
  }
  if (!chosen) throw new Error('No open stretch of sea ice on this world')
  return chosen
}

// Thumb dents in the bonnet, pebbles pushed into the hubs, two forked sticks bent over the seat.
function snowCar() {
  const root = new T.Group()
  root.name = 'The smaller buggy'
  const snow = 0xddebf3, packed = 0x9ebcca, stone = 0x455669, bark = 0x694433
  const paint = scenery(new T.MeshStandardNodeMaterial({ vertexColors:true, roughness:.87 }),false)
  const shapes: T.BufferGeometry[] = []
  function add(g:T.BufferGeometry, color:number) {
    const p = g.attributes.position
    const shades = new Float32Array(p.count*3), tint = new T.Color(color)
    for (let i=0; i<p.count; i++) {
      const x=p.getX(i), y=p.getY(i), z=p.getZ(i)
      const drift = 1+.059*sin(39*x+24*z)*cos(27*y)+.061*sin(95*y-103*z+33*x)
      tint.clone().multiplyScalar(drift).toArray(shades,3*i)
    }
    g.setAttribute('color',new T.BufferAttribute(shades,3))
    const part = new T.Mesh(g,paint)
    part.castShadow = part.receiveShadow = true
    shapes.push(g)
    root.add(part)
    return part
  }
  function lump(x:number,y:number,z:number,a:number,b:number,c:number,color=snow,power=.74) {
    const g = new T.SphereGeometry(1,40,24), p = g.attributes.position
    const f = (n:number) => Math.sign(n)*Math.abs(n)**power
    for (let i=0; i<p.count; i++) {
      const u=p.getX(i), v=p.getY(i), w=p.getZ(i)
      const d = 1+.048*sin(5*u+3*x)*cos(4*w-2*z)+.017*cos(15*v-6*x)*sin(12*w+7*u)
      p.setXYZ(i,a*f(u)*d,b*f(v)*d,c*f(w)*d)
    }
    g.computeVertexNormals()
    const part = add(g,color)
    part.position.set(x,y,z)
    return part
  }
  function twig(points:number[][], r:number) {
    const curve = new T.CatmullRomCurve3(points.map(([x,y,z])=>new V(x,y,z)))
    return add(new T.TubeGeometry(curve,28,r,10,false),bark)
  }
  lump(.01,.287,0,.88,.206,.396,snow,.49)
  lump(.48,.466,.002,.414,.155,.341,snow,.58).rotation.z = -.17
  lump(-.42,.55,-.02,.147,.245,.349,packed).rotation.z = .21
  lump(-.134,.482,0,.219,.065,.286,packed)
  lump(.919,.267,0,.087,.065,.465,0xb8d1dc)
  for (const s of [-1,1]) {
    lump(.872,.464,.225*s,.059,.066,.076,0xf7d598)
    lump(-.16,.443,s*.37,.512,.08,.057)
    twig([[-.49,.49,.322*s],[-.43,.91,.329*s],[-.35,1.075,.293*s],
      [-.11,1.09+.067*s,.27*s],[.083,.985,.284*s],[.32,.538,.321*s]],.029)
    twig([[-.43,.92,.328*s],[-.492,1.012,.337*s],[-.592,1.058,.35*s]],.014)
    lump(-.275,1.083+s*.044,.29*s,.14,.048,.052)
  }
  const wheels: { x:number; z:number; r:number; parts:T.Mesh[] }[] = []
  for (const end of [-1,1]) for (const s of [-1,1]) {
    const x = end*.627+.025*s, z = .48*s, r = .257+.016*s-.013*end
    const wheel = lump(x,r,z,r,r,.142,packed,1)
    const rim = lump(x,r,z+s*.099,r*.66,r*.66,.073,snow,1)
    const hub = lump(x,r,z+s*.163,.077,.075,.038,stone,1)
    wheels.push({x,z,r,parts:[wheel,rim,hub]})
  }
  // A child's steering wheel is an uneven loop, tied back onto the stick.
  twig([[.25,.415,.008],[.13,.599,.03],[.064,.705,.028]],.019)
  twig(Array.from({length:12},(_,i)=>{
    const a=i*PI*2/11
    return [.064+.08*sin(a),.704+.079*sin(a),.03+.143*cos(a)]
  }),.017)
  // Pin the patting hand to the uneven tread itself. Its height changes with the snow.
  const rear = wheels.find(w => w.x < 0 && w.z > 0)!.parts[0]
  const { position, normal } = rear.geometry.attributes
  const desired = new V(-.122,.23,.066), v = new V()
  let nearest = 0, distance = Infinity
  for (let i=0; i<position.count; i++) {
    const d = v.fromBufferAttribute(position,i).distanceToSquared(desired)
    if (d < distance) { nearest = i; distance = d }
  }
  return { root, tread() {
    const at = rear.localToWorld(new V().fromBufferAttribute(position,nearest))
    const inward = new V().fromBufferAttribute(normal,nearest).transformDirection(rear.matrixWorld).negate()
    return { at, inward }
  }, settle(ground:CreatureGround) {
    for (const {x,z,r,parts} of wheels) {
      const at = root.localToWorld(new V(x,0,z))
      const y = (ground(at.x,at.z)-root.position.y)/root.scale.y+r-.012
      for (const part of parts) part.position.y = y
    }
  }, dispose() {
    for (const shape of shapes) shape.dispose()
    paint.dispose()
    root.removeFromParent()
  } }
}

export function christmasStage({ scene, live, ground: snow, camp, fire, seed, leads = currentSeaLeads }: StageOptions) {
  let shot = '', seconds = 0, size = 0
  let ice: Place | undefined, frame = camp
  const ground = (x:number,z:number) => shot === 'family-portrait' || shot === 'narwhal-visit' ? frame.origin.y : snow(x,z)
  const wildlife = scene.getObjectByName('Glacial fauna')
  const visible = wildlife?.visible ?? true

  const top = joint(scene, 'Christmas cast')
  const palette = materials(false), batch = new FaunaBatch()
  const coat = { mobile: false, palette, batch, detail: 2, lockWidth: yetiLockWidth.value }
  const players: Player[] = family.map(({ name, spec, age, salt }, index) => {
    const root = joint(top, name + ' ' + index)
    root.scale.setScalar(spec.scale)
    const member = { spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: salt }
    const variant = [1,0,2,0,1,2,1,0,2,0,0,1,2][index]
    const actor = yeti({ ...coat, random: randomStream(seed ^ salt) }, root, age, variant, spec.species.legs, trunkHeight(member))
    return { ...actor, root, member, index }
  })
  const bears = BEAR_FAMILIES[0].map(({ name, spec, kind, salt }) => {
    const root = joint(top,name)
    root.scale.setScalar(spec.scale)
    const member = { spec, legs:[], x:0,z:0,hx:1,hz:0,seed:salt }
    const model = polarBear({ ...coat,random:randomStream(seed^salt) },root,kind,1,spec.species.legs,trunkHeight(member))
    return { ...model, root, member }
  })
  const sea = joint(scene,'Visitors from the ice')
  const sleek = iceSkin(false), wet = new FaunaBatch()
  const iceActors: T.Group[] = []
  function build<P>(name: string, model: IceBuilder<P>, scale: number, furry = false) {
    const root = joint(furry ? top : sea,name)
    const animal = model({ mobile:false, batch:furry ? batch : wet, palette:furry ? palette : sleek,
      random:randomStream(seed ^ (0x5ee + iceActors.length)) },scale)
    root.add(animal.root)
    iceActors.push(root)
    return { root, model:animal.model, scale }
  }
  const whale = build('Narwhal',buildNarwhal,1)
  const birds = [1.04,.78,.96].map((s,i)=>build('Penguin '+i,buildPenguin,s))
  const foxes = [1.05,.82].map((s,i)=>build('Arctic fox '+i,buildFox,s,true))
  const seals = [.82,.59].map((s,i)=>build('Weddell seal '+i,buildSeal,s))
  wet.build(sea,sleek.fur,sleek.polished,true)
  markStaticCurveTree(sea)
  sea.visible = false
  const beachFire = createCampFire({ seed, mobile:false, ground:()=>0 })
  scene.add(beachFire.root)
  beachFire.root.visible = false
  batch.build(top, palette.fur, palette.polished, true, ground)
  const coats = players.map(p => comb(top.getObjectByName(p.root.name + ', near coat') as T.SkinnedMesh))
  const rey = new ReyRig()
  rey.setColors('#1768b4','#49e6ff')
  const little = snowCar()
  top.add(rey.object,little.root)
  markStaticCurveTree(top)
  fire.warm(top)
  beachFire.warm(top)
  top.visible = false
  let buggy: (YetiPoint & { heading:number }) | undefined, tusk: YetiPoint | undefined
  let clipped = false
  const seated: T.Group[] = []
  let faces: Landmark[] = []
  const point = (x: number, z: number) => {
    const { origin: o, approach: f } = frame
    const px = o.x + x*f.z + z*f.x, pz = o.z - x*f.x + z*f.z
    return new V(px, ground(px,pz), pz)
  }
  const yaw = () => Math.atan2(frame.approach.x, frame.approach.z)
  function pose(index: number, x: number, z: number, heading: number, options: {
    turn?: number; nod?: number; tilt?: number; lean?: number; sway?: number
    sit?: boolean; smile?: number; foot?: number; kick?: number; hop?: number; wave?: number
  } = {}) {
    const p = players[index], { member, bones: b, root } = p, k = root.scale.x
    const t = seconds + index*4.615, { sit, foot = 0, kick = 0 } = options
    if (sit) {
      root.userData.level = 0
      seated.push(root)
    }
    const at = point(x,z), theta = heading - yaw()
    const stance = newCreaturePose(2)
    standPose(member, { x: at.x, z: at.z, hx: cos(theta), hz: sin(theta) }, ground, stance)
    settlePose(member, ground, stance)
    const cue = newYetiCue()
    cue.nod = options.nod ?? 0
    cue.lean = options.lean ?? 0
    cue.sway = options.sway ?? 0
    const look = { ...yetiLookAtRest(), cue, sit: sit ? 1 : 0, alert: 1,
      tilt: options.tilt ?? .27*sin(t), turn: options.turn ?? 0, wave: options.wave ?? 0 }
    if (foot) {
      // Move the hips over the planted foot without sliding that foot.
      stance.y -= k*(.12 - .085*kick)
      stance.roll = .065*foot
    }
    p.posture(stance, member, look, ground)
    root.visible = true
    root.quaternion.identity()
    applyCreaturePose(p.rig, member, stance)
    p.animate(t, look)
    if (foot) b.pelvis.position.z = .161*foot
    b.lids.rotation.z = b.lidArc
    b.jaw.rotation.z = -.035 - .18*(options.smile ?? .21)
    applyCreatureLegs(p.rig, member, stance)
    if (foot) {
      const free = foot > 0 ? 1 : 0
      const limb = b.limbs[free]
      solveLimb(limb, root, member.spec.species.legs[free], {
        at: new V(.09+.34*kick, .16+.37*kick, -foot*(.25+.099*kick)),
        pole: new V(.86,.36,-foot*.29),
        turn: new Q().setFromEuler(new T.Euler(0,.24*foot,-.19-.39*kick)),
      })
      limb.toes.rotation.z = .14*kick
      root.position.y += k*(options.hop ?? 0)
    }
    if (sit) {
      foldKnees(b, member.spec.species.legs, 1)
      restHands(b, look, stance, t, ground)
    }
    return p
  }

  function dance() {
    size = 6.25
    // A loose arc at the front leaves a sightline through the two smallest dancers.
    const order = [5,2,7,8,3,0,11,1,12,4,9,6,10]
    const ring = order.map((id,i) => {
      const t = seconds*4.9 + [1.8,.65,1.45,1.29,-.55,.95,1.8,1.42,2.8,1.17,.87,1.95,2.9][i]
      const kick = .55+.45*sin(t)
      const small = players[id].root.scale.x < .6
      // The nearest shoulders line up in projection in a perfect circle. Stagger
      // the near and far partners in depth and leave room to see each face.
      const a = [.41,.79,1.33,1.85,2.31,2.74,3.16,3.61,4.05,4.47,4.98,5.5,5.88][i]
      const r = [3.98,4.22,4.02,4.98,3.43,4.48,4.4,4.51,3.61,4.98,4.07,4.21,3.89][i]
      const foot = [1,1,-1,1,-1,-1,1,-1,1,1,-1,-1,1][i]
      const neighbour = [1,-1,-1,-1,1,-1,1,-1,1,1,1,1,-1][i]
      const turn = id === 4 ? -.82 : id === 8 ? .81 : -.61*neighbour
      const p = pose(id, r*sin(a), r*cos(a), -PI/2-a + (i === 1 || i === 11 ? .48 : .21)*neighbour, {
        turn, nod: small ? -.31 : .11*sin(t+i), tilt: .53*cos(t),
        foot, kick, hop: small ? .34*Math.max(0,sin(t-.34))**2 : 0, smile: .83+.14*cos(t),
      })
      for (const arm of p.bones.arms) {
        const s = arm.s, high = s === -foot || small || i === 6
        // The grown dancers lift their palms from the elbow. Children fling the whole arm up.
        const tall = p.root.scale.x > .75
        const lift = high ? (tall ? 1.28+.19*kick : 2.2+.42*kick) : .91+.37*cos(t+.37)
        arm.clavicle.rotation.x = -s*(tall ? .09 : .23)*kick
        arm.upper.rotation.set(-s*lift, 0, .19+.18*sin(t+s))
        arm.lower.rotation.set(-s*(high ? (tall ? 1.16 : .28) : .55), .19*s, .53+.21*cos(t))
        if (id === 9 && s > 0) {
          // Sweep the elder's free hand out below the shoulder as the knee comes up.
          arm.upper.rotation.set(-1.12,0,.22)
          arm.lower.rotation.set(-.31,.17,.36+.12*cos(t))
        }
        arm.foot.rotation.set(.12*s,-s*.66,.16*sin(t))
        arm.fingers.rotation.z = .11+.09*cos(t)
      }
      coats[id](.25+.16*sin(t-.62))
      return p
    })
    for (const i of [2,6,9]) {
      const a = ring[i], b = ring[i+1], l = hand(a,1), r = hand(b,-1)
      const start = shoulder(a,l), end = shoulder(b,r)
      const target = start.clone().lerp(end,.5)
      // Dip the side pairs' clasps under the line of sight to their partners.
      target.y += (i === 6 ? .23 : -.52)+.08*sin(seconds*3+i)
      clasp(a,l,b,r,target,end.sub(start).normalize(),up)
    }
  }

  function guest(x: number, z: number, heading: number, seated: boolean) {
    const body = rey.object
    body.visible = true
    body.rotation.y = yaw()-heading-PI/2
    body.position.copy(point(x,z))
    // Seated, the suit ends 149 mm below the centre of the pelvis.
    body.position.y += seated ? .168 : .889
    rey.pelvis.rotation.set(0,0,0)
    rey.torso.rotation.set(seated ? -.125 : -.035, 0, seated ? -.048 : .025)
    rey.head.rotation.set(seated ? .23+.036*cos(seconds) : .068,
      seated ? .08+.06*sin(seconds*.8) : .05, seated ? -.14 : .074)
    for (const side of [-1,1]) {
      const leg = side < 0 ? rey.leftLeg : rey.rightLeg
      const arm = side < 0 ? rey.leftArm : rey.rightArm
      const boot = body.localToWorld(new V(side*(seated ? .223 : .164),0,seated ? -.595+.042*side : .049*side))
      boot.y = ground(boot.x,boot.z)
      const d = .08, norm = new V(ground(boot.x-d,boot.z)-ground(boot.x+d,boot.z),2*d,
        ground(boot.x,boot.z-d)-ground(boot.x,boot.z+d)).normalize()
      const bootTurn = new Q().setFromUnitVectors(up,norm).multiply(body.quaternion)
      const ankle = boot.sub(new V(0,SOLE_Y,SOLE_Z).applyQuaternion(bootTurn))
      foldRey(leg.hip,leg.knee,rey.pelvis.worldToLocal(ankle),new V(.16*side,1,-1),leg.ankle.position.length())
      leg.ankle.quaternion.copy(leg.knee.getWorldQuaternion(new Q()).invert()).multiply(bootTurn)
      if (seated) {
        const palm = leg.knee.getWorldPosition(new V()).addScaledVector(norm,.077)
        // Palms lie on the knee caps with the three fingertips towards the warmth.
        foldRey(arm.shoulder,arm.elbow,rey.torso.worldToLocal(palm),new V(.56*side,-1,0),.263)
      } else {
        arm.shoulder.rotation.set(.13,.05*side,side*.17)
        arm.elbow.rotation.set(.27,0,0)
      }
    }
    rey.syncPose(0, seated ? .74 : 0, seated ? -1.48 : 0)
    const eyes = rey.head.localToWorld(new V(0,.226,-.154))
    faces.push({ name:'Rey', x:eyes.x, y:eyes.y, z:eyes.z })
  }

  function fireside() {
    size = 4.3
    const x = -2.26, z = -.76, h = .83
    guest(x,z,h,true)
    // From the far side the child can nuzzle Rey's shoulder without hiding the suit.
    pose(5, x+.49*sin(h), z-.49*cos(h), h+.12,
      { sit:true, sway:.23, tilt:.87, nod:-.18, turn:-.26, smile:.39 })
    const teacher = pose(0,2.21,-.84,PI-.62,{ sit:true, nod:.12, turn:-.26, tilt:.43, smile:.51 })
    const cue = newYetiCue()
    // The same visitor sign used by the live lesson, caught on its first stroke.
    gestures(0,seconds,cue,{ gathering:{ ...camp, hearth:camp.origin, seed, phase:0, seats:[], stop:0, parking:camp.origin },
      hour:20, settled:1, speech:{ speaker:0, voiceOpen:.7, meaning:'visitor', untilCall:-.55-.43*sin(seconds),replyDelay:2.3 } },1)
    campHands(teacher.bones,cue)
    pose(2,-1.12,-3.36,1.06,{sit:true,turn:-.3,nod:.24})
    pose(4,.72,-3.52,1.57,{sit:true,turn:.48,nod:.19,tilt:-.25})
    pose(10,.93,-2.04,1.33,{sit:true,turn:.43,nod:-.24,tilt:-.36})
  }

  function mark(root: T.Group) {
    const eye = root.getObjectByName('eyes') ?? root.getObjectByName('Gaze') ?? root
    const {x,y,z} = eye.getWorldPosition(new V())
    faces.push({ name:root.name,x,y,z })
  }

  function park(x: number, z: number, heading: number) {
    const p = point(x,z)
    buggy = { x:p.x,y:p.y,z:p.z,heading:yaw()-PI/2-heading }
  }

  function onIce(p: { root:T.Group; model:{ stand:number }; scale:number }, x:number,z:number,h:number) {
    const { root } = p
    root.visible = true
    root.position.copy(point(x,z)).y += p.model.stand*p.scale
    root.rotation.set(0,yaw()-h,0,'YXZ')
  }

  function surface(x:number, z:number, h:number, portrait:boolean) {
    onIce(whale,x,z,h)
    // The tusk comes up with the whole animal. Keep the turn at the neck small.
    whale.root.position.y = frame.origin.y - (portrait ? .42 : .47) + .045*sin(seconds)
    whale.root.rotation.z = portrait ? .86 : 1.01
    whale.model.pose({ ...newWhalePose(), arch:.11, headPitch:portrait ? -.19 : -.25, headYaw:portrait ? -.08 : -.13,
      stroke:.055,strokePhase:seconds*1.5, flipperL:.55,flipperR:.68,bend:.27 },seconds)
    mark(whale.root)
    const end = whale.root.getObjectByName('head')!.localToWorld(new V(2.683,.017,-.09))
    tusk = {x:end.x,y:end.y,z:end.z}
  }

  function visit() {
    size = 5.2
    surface(1.47,-.66,2.65,false)
    const child = pose(3,-.48,.07,.23,{ nod:.13, smile:.74, lean:.16, turn:-.08, tilt:-.33 })
    const a = hand(child,1), target = point(.06,.31)
    target.y += .86+.052*sin(seconds*2.2)
    const outward = new V(1,-.12,.1).applyAxisAngle(up,yaw())
    reach(child,a,target,outward,new V(.52,1,.05).applyAxisAngle(up,yaw()),new V(-.19,-1,.92))
    a.fingers.rotation.z = .08
    pose(4,-1.74,-.68,.48,{sit:true,nod:.21,tilt:.45,turn:.09,smile:.42})
    pose(10,-1.47,.51,.04,{sit:true,nod:-.16,turn:.19})
    pose(2,-1.12,-2.25,.72,{turn:.15,nod:.28,tilt:-.38})
    pose(9,-3.33,-2.28,.62,{sit:true,nod:.16,turn:.16})
    beachFire.root.visible = true
    beachFire.root.position.copy(point(-3.64,-.12))
    beachFire.root.rotation.y = yaw()
    beachFire.root.updateMatrixWorld(true)
    beachFire.update(seconds,.89,2,2)
  }

  function portrait() {
    // The camera looks along the ice edge. Centre the family between the car and the whale.
    const centre = point(-3.95,0)
    frame = { origin:{ x:centre.x,y:centre.y,z:centre.z }, approach:frame.approach }
    size = 7.5
    park(-5.34,-1.99,.94)
    guest(-3.27,.31,1.4,false)
    const back = [9,4,7,8,0]
    for (const [i,id] of back.entries()) {
      const x = -2.67+1.39*i, z = -2.14-.76*cos(.84*(i-2))
      pose(id,x,z,PI/2+.071*x,{turn:.021*x,tilt:.43*sin(i*4+.7),nod:.035,smile:.64+.2*cos(i),wave:i === 0 ? 1 : 0})
    }
    pose(1,.47,-.64,1.63,{sit:true,smile:.65,tilt:-.4})
    pose(2,-1.96,-.55,1.34,{sit:true,turn:-.17,tilt:.58,smile:.65})
    pose(6,1.84,-.65,1.79,{sit:true,turn:.11,tilt:-.27,smile:.54})
    pose(3,-.88,.17,1.36,{turn:-.16,smile:.73,wave:.95})
    pose(5,1.03,.63,1.72,{sit:true,turn:.13,nod:-.09,smile:.58})
    pose(10,.04,.82,1.6,{sit:true,nod:-.12,tilt:.72,smile:.72})
    for (const [i,bear] of bears.entries()) {
      const groundPos = point([2.93,2.15,3.4][i],[.26,1.31,1.42][i])
      const h = [1.95,1.86,2.15][i]-yaw(), t = seconds+3.4*i
      const stance = newCreaturePose(4), { member,root } = bear
      root.visible = true
      standPose(member,{x:groundPos.x,z:groundPos.z,hx:cos(h),hz:sin(h)},ground,stance)
      settlePose(member,ground,stance)
      const look = { ...bearLookAtRest(),alert:1,turn:[.19,.13,.32][i],sit:i===2?1:0 }
      bear.posture(stance,member,look,t,ground)
      applyCreaturePose(bear.rig,member,stance)
      bear.animate(t,look)
      applyCreatureLegs(bear.rig,member,stance)
      bear.paws(stance,member)
      const lid = root.getObjectByName('Eyelids')!
      lid.position.set(.161,.038,0)
      lid.scale.z = 1
      mark(root)
    }
    for (const [i,bird] of birds.entries()) {
      onIce(bird,-2.56+i*.57,1.32+.17*sin(i*2),1.23+.18*i)
      bird.model.pose({ ...newPenguinPose(),headRoll:.17*cos(i*3),headPitch:-.09,
        headYaw:.16-.14*i,flipperSpread:i===0?.54:.2,bill:i===0?.43:0 },seconds)
      mark(bird.root)
    }
    for (const [i,seal] of seals.entries()) {
      onIce(seal,-5.12+i*1.09,1.35-.25*i,1.03+.33*i)
      seal.model.pose({ ...newSealPose(),headPitch:-.17,headYaw:.18-.23*i,
        bend:-.46,arch:.24,foreR:.19 },seconds)
      mark(seal.root)
    }
    for (const [i,fox] of foxes.entries()) {
      onIce(fox,-.57+.96*i,1.87-.23*i,1.27+.6*i)
      fox.model.pose({ ...newFoxPose(),headYaw:.23-.48*i,ears:1,headPitch:-.14,
        headRoll:i===0?.145:-.09,tailSway:-.64+.97*i },seconds)
      mark(fox.root)
    }
    surface(5.36,-1.08,2.21,true)
  }

  function swing() {
    size = 2.35
    const turn = sin(seconds*2.2), lift = cos(seconds*3)
    // Keep a clear column of open snow under the child even from a low camera.
    const big = pose(1,1.59,4.21,.105,{nod:.32,turn:-.8,tilt:.43,lean:.04,smile:1})
    const small = pose(3,3.45,4.23,PI-.12,{nod:-.86,turn:.82,tilt:-.55,smile:1})
    // Swing the feet out, pivoting about the chest. Both knees tuck behind.
    const b = small.bones, root = small.root
    root.rotateZ(-.39-.085*lift)
    root.position.y += .69+.098*lift
    root.position.addScaledVector(new V(0,0,1).applyAxisAngle(up,yaw()),.16*turn)
    for (const [i,limb] of b.limbs.entries()) {
      const s = i ? -1 : 1
      solveLimb(limb,root,small.member.spec.species.legs[i],{
        at:new V(-.43+.18*s,.37+.09*s,.29*s),pole:new V(1,.37,.31*s),
        turn:new Q().setFromEuler(new T.Euler(0,-.2*s,-.62-.22*s)),
      })
    }
    for (const s of [-1,1]) {
      const child = hand(small,-s), adult = hand(big,s)
      // Roll both shoulders forward into the grip without stretching either arm.
      adult.clavicle.rotation.y = s*(s > 0 ? .5 : .16)
      child.clavicle.rotation.y = -s*(s > 0 ? .36 : .19)
      const start = shoulder(small,child), end = shoulder(big,adult)
      const across = end.clone().sub(start).setY(0).normalize()
      const target = start.clone().addScaledVector(across,.371).addScaledVector(up,.106-.06*s)
      reach(small,child,target,up.clone().negate(),across,new V(-.25,-.82,-s*.72))
      reach(big,adult,pad(small,child),up,across.negate(),new V(-.34,-.93,.48*s))
      child.fingers.rotation.z = .8
      adult.fingers.rotation.z = .7
    }
    coats[small.index](.47)
    coats[big.index](.15)
    // Leave the fire visible beyond the adult and the space behind the child clear.
    pose(2,-2.92,-2.48,.96,{foot:1,kick:.89,turn:-.49,wave:1,smile:.78})
    pose(5,-3.42,1.42,-.11,{foot:-1,kick:.68,wave:1,smile:.75})
    pose(6,-1.68,-3.99,1.44,{foot:1,kick:.72,tilt:.39,smile:.69})
    pose(9,-4.2,-.13,.32,{foot:-1,kick:.55,turn:.34,smile:.48})
  }

  function buggyPair() {
    // The clear strip leading out from the hearth doubles as their workshop.
    const centre = point(5.4,8.1)
    frame = {origin:{x:centre.x,y:centre.y,z:centre.z},approach:camp.approach}
    size = 5.6
    park(2.22,-1.19,2.06)
    const car = little.root
    car.visible = true
    car.position.copy(point(-1.22,.87))
    car.rotation.y = yaw()-.71
    little.settle(ground)
    const child = pose(3,-2.54,1.02,-.82,{lean:.31,nod:.62,smile:.41,turn:-.46,tilt:.24})
    const wheel = little.tread()
    const right = hand(child,1)
    reach(child,right,wheel.at,wheel.inward,new V(1,0,-.48).applyAxisAngle(up,yaw()),new V(-.18,-.4,.89))
    right.fingers.rotation.z = .17
    pose(5,-.97,-.17,1.42,{nod:.34,tilt:.49,turn:-.33,smile:.71,wave:.99})
    pose(10,-.14,1.63,2.97,{sit:true,nod:.18,turn:.27,tilt:.53})
    pose(2,-2.43,-.94,.92,{nod:.36,turn:-.18,smile:.49,tilt:-.3})
    pose(7,-.44,-2.14,1.88,{sit:true,nod:.49,turn:-.13,smile:.58,tilt:.38})
  }

  function at(time: number) {
    if (!Number.isFinite(time)) throw new Error('Stage time must be finite')
    seconds = time
    const shoreShot = shot === 'narwhal-visit' || shot === 'family-portrait'
    if (shoreShot && !ice) {
      const plan = leads()
      if (!plan?.count) throw new Error('Wait for Glacial’s sea leads before staging the shore')
      ice = shore(plan,camp)
    }
    frame = shoreShot ? ice! : camp
    if (wildlife) wildlife.visible = visible && !shoreShot
    sea.visible = shoreShot
    beachFire.root.visible = false
    beachFire.update(0,0,0,1)
    for (const root of iceActors) root.visible = false
    for (const bear of bears) bear.root.visible = false
    buggy = tusk = undefined
    faces = []
    seated.length = 0
    for (const p of players) p.root.visible = false
    top.visible = true
    live.visible = false
    rey.object.visible = little.root.visible = false
    if (shot === 'ring-dance') dance()
    else {
      for (const groom of coats) groom(0)
      if (shot === 'narwhal-visit') visit()
      else if (shot === 'family-portrait') portrait()
      else if (shot === 'dance-close') swing()
      else if (shot === 'snow-buggy') buggyPair()
      else fireside()
    }
    for (const p of players) if (p.root.visible) {
      const pos = p.bones.gaze.getWorldPosition(new V())
      faces.push({ name: p.root.name, x: pos.x, y: pos.y, z: pos.z })
    }
    const placed = [...players,...bears].map(p=>p.root).concat(iceActors).filter(p=>p.visible)
    batch.sync()
    wet.sync()
    for (const root of seated) {
      const drawn = top.getObjectByName(root.name + ', near coat')?.visible
      console.info('[miraStage]',shot,root.name,'seated level',root.userData.level,drawn ? 'near' : 'culled')
    }
    clipped = placed.some(p=>!p.visible)
    sea.updateMatrixWorld(true)
    top.updateMatrixWorld(true)
    return { ...frame, shot, seconds, size, faces, buggy, tusk }
  }

  function show(name: string) {
    if (!['ring-dance','rey-at-the-fire','narwhal-visit','family-portrait','dance-close','snow-buggy'].includes(name)) throw new Error('Unknown stage shot ' + name)
    shot = name
    return at(0)
  }

  function update(night: number) {
    if (!shot) return
    live.visible = false
    fire.update(seconds, night, 2, shot === 'ring-dance' ? 3 : 2)
    // A camera can be across the horizon at show() and only arrive later.
    if (clipped) at(seconds)
  }

  return { show, at, update, dispose() {
    if (wildlife) wildlife.visible = visible
    sea.removeFromParent()
    wet.dispose()
    sleek.dispose()
    beachFire.dispose()
    top.removeFromParent()
    little.dispose()
    rey.dispose()
    batch.dispose()
    palette.dispose()
  } }
}
