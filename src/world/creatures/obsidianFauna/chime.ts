/** The Chime of Fire (#1095). Metres, +X forward, with soles and hand contacts solved in the same frame. */
import * as THREE from 'three/webgpu'
import { padTurn, solveLimb } from '../rig'
import { useAnimalLight } from '../worldFauna/coatLight'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, sides, smooth, type Ground } from '../worldFauna/sculpt'
import { restOf } from '../worldFauna/skin'
import { chimeBody } from './chimeBody'
import { chimeSurface } from './chimeSurface'

const V = THREE.Vector3
export type ChimePose = 'listen' | 'sing' | 'blow' | 'walk'

// One skeleton through growth. The throat lengthens before the full
// sweep of the bell develops. Body scale also sets stride and reach in metres.
const growth = {
  child: { scale: .62, throat: .75, span: .248, beat: 1.37, eye: 1.16, bellX: -.494, bellY: .268, arch: .335, rim: .078, bow: -.038, silver: 0 },
  adult: { scale: 1, throat: .93, span: .248, beat: 1.62, eye: 1, bellX: -.885, bellY: .339, arch: .437, rim: .078, bow: 0, silver: 0 },
  elder: { scale: 1.045, throat: .965, span: .269, beat: 1.85, eye: 1, bellX: -1.106, bellY: .223, arch: .437, rim: .087, bow: .094, silver: 1 },
}
export type ChimeAge = keyof typeof growth

function skeleton(root: THREE.Group, age: ChimeAge) {
  const f = { hip: 1.40, ribs: .56, chest: .40, reach: .21, arm: .62, tail: .88, ...growth[age] }
  const hip = joint(root, 'Balance', 0, f.hip)
  const tail = joint(hip, 'Tail', -.13, .04)
  const tailTip = joint(tail, 'Tail tip', -.37, -.167)
  const ribs = joint(hip, 'Breath', f.chest * .4, f.ribs * .48)
  const breast = joint(ribs, 'Keel', .31, .04)
  const neck = joint(ribs, 'Neck', f.chest * .6, f.ribs * .52)
  const bend = joint(neck, 'Neck bend', -.054, f.throat * .31)
  const nape = joint(bend, 'Nape', -.023, f.throat * .35)
  const throat = joint(bend, 'Throat', .086, .238)
  const head = joint(nape, 'Head', f.reach + .077, f.throat * .34)
  const jaw = joint(head, 'Jaw', .126, -.065)
  const crest = joint(head, 'Crest', .054, .115)
  const mouth = joint(head, 'Pipe at muzzle', .433, -.09)
  const hands = sides.map(s => {
    const upper = joint(ribs, 'Arm', f.chest * .6, .52 * f.ribs - .085, s * f.span)
    const lower = joint(upper, 'Elbow', 0, -f.arm)
    const fold = joint(upper, 'Elbow fold', 0, -f.arm)
    const foot = joint(lower, 'Wrist', 0, -f.arm)
    const fingers = joint(foot, 'Fingers', 0, -.127)
    const thumb = joint(foot, 'Thumb', .026, -.061, -s * .012)
    return { s, upper, lower, fold, foot, fingers, thumb }
  })
  // In the straight bind pose the pads sit below zero. Solving the knees
  // brings the pads onto the glass without changing either bone length.
  const heel = f.hip * .355
  const thigh = (f.hip - heel) * .57, shin = (f.hip - heel) * .595
  const sole = f.hip - thigh - shin - heel
  const air = new V()
  const work = { bubble:0 }
  const legs = sides.map(s => {
    const upper = joint(hip, 'Thigh', 0, 0, s * f.span * .66)
    const lower = joint(upper, 'Knee', 0, -thigh)
    const foot = joint(lower, 'Raised heel', 0, -shin - heel)
    const toes = joint(foot, 'Pads')
    const goal = { at:new V(), turn:new THREE.Quaternion(), pole:new V(1,0,.095*s) }
    return { s, upper, lower, foot, toes, goal, normal:new THREE.Quaternion(), sample:new V() }
  })
  return { root, f, air, work, hip, tail, tailTip, ribs, breast, neck, bend, nape, throat, head, jaw, crest, mouth, hands, legs, heel, thigh, shin, sole }
}
export type ChimeBones = ReturnType<typeof skeleton>

/** The stem follows the closed muzzle. Both hands turn the cooler length of the pipe. */
function gather(mouth: THREE.Group) {
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(.019, .023, .92, 10, 1, true),
    new THREE.MeshStandardNodeMaterial({ color: 0x8d748c, roughness: .29 }))
  stem.position.x = .46
  stem.rotation.z = -Math.PI / 2
  const section = [new THREE.Vector2(.018,.854)]
  for (let i = 1; i <= 11; i++) {
    const t = i * Math.PI / 11
    section.push(new THREE.Vector2(.129*Math.sin(t), 1.044 - .139*Math.cos(t)))
  }
  const glass = new THREE.LatheGeometry(section, 22)
  const bulb = new THREE.Mesh(glass, new THREE.MeshStandardNodeMaterial({
    color: 0xff8647, emissive: 0xff7824, emissiveIntensity: 1.46, roughness: .18,
  }))
  bulb.rotation.z = stem.rotation.z
  useAnimalLight(stem.material)
  useAnimalLight(bulb.material)
  mouth.add(stem, bulb)
  return {
    bulb,
    inflate(amount: number) {
      // The lathe axis points along the stem after the quarter turn.
      // Keep the throat of the gather fixed on the end of the pipe.
      const length = .62 + .38*amount, radius = .52 + .48*amount
      bulb.scale.set(radius,length,radius)
      bulb.position.x = .854*(1-length)
    },
    triangles: (stem.geometry.index!.count + bulb.geometry.index!.count) / 3,
    dispose() {
      for (const m of [stem, bulb]) { m.geometry.dispose(); m.material.dispose() }
    },
  }
}

const ahead = new V(1,0,0), across = new V(0,0,1)
const pads = [[0,0], [-.148,0], [-.11,0], [.266,0], [.289,0], [.194,.144], [.194,-.144]]
const levelGlass: Ground = () => 0

/** Sample an entire footprint. The longest toe and the back toe set the
 * pitch. Lift the plane just enough for the highest contact. */
function footprint(x: number, z: number, ground: Ground, turn: THREE.Quaternion, p: THREE.Vector3) {
  const rise = (ground(x+.266,z) - ground(x-.11,z))/.376
  const cross = (ground(x+.194,z+.144) - ground(x+.194,z-.144))/.288
  padTurn(p.set(-rise,1,-cross), ahead, turn)
  let y = -Infinity
  for (const [u,v] of pads) {
    p.set(u,0,v).applyQuaternion(turn)
    y = Math.max(y, ground(x+p.x,z+p.z) - p.y)
  }
  return y
}

function plant(b: ChimeBones, walking: boolean, cycle: number, ground: Ground) {
  const { root, hip, heel, thigh, shin, f } = b
  const step = .55, travel = walking ? cycle * 2 * step : 0
  // Keep the solve in body units, sampling the same ground as the other ages.
  const sampleGround: Ground = f.scale === 1 ? ground : (x,z) => ground(x*f.scale,z*f.scale)/f.scale
  const height = sampleGround(travel,0)
  root.position.set(travel*f.scale,height*f.scale,0)
  // Finish both footprints before solving either leg. If one would
  // straighten completely, lower the pelvis rather than sliding a toe.
  for (const leg of b.legs) {
    const { s, goal, normal, sample } = leg
    const phase = THREE.MathUtils.euclideanModulo(cycle + (s > 0 ? 0 : .5),1)
    const t = walking ? THREE.MathUtils.clamp((phase-.54)/.46,0,1) : 0
    const x = walking ? step * (.54 - 2*phase + 2*smooth(t,0,1)) : .206*s
    const z = s*f.span*1.16
    const lift = .146*Math.sin(Math.PI*t)**2
    const y = footprint(travel+x+.078,z,sampleGround,normal,sample) - height + lift
    const pitch = .42 + .18*x + lift
    goal.at.set(x+.078,y,z)
    goal.turn.setFromAxisAngle(across,pitch)
    leg.toes.quaternion.copy(goal.turn).invert().multiply(normal)
    leg.toes.rotateZ(-.125*Math.sin(2*Math.PI*t)*Math.sin(Math.PI*t))
    const ankle = sample.set(0,heel,0).applyQuaternion(goal.turn).add(goal.at)
    const joint = leg.upper.position
    const dx = ankle.x - hip.position.x - joint.x
    const dz = ankle.z - hip.position.z - joint.z*Math.cos(hip.rotation.x)
    const reach = Math.sqrt(Math.max(0,(thigh+shin-.014)**2 - dx*dx - dz*dz))
    hip.position.y = Math.min(hip.position.y, ankle.y + reach + joint.z*Math.sin(hip.rotation.x))
  }
  let miss = 0
  for (const leg of b.legs) {
    miss = Math.max(miss, solveLimb(leg, root, { upper:thigh, lower:shin, ankle:heel, fore:false }, leg.goal))
  }
  return miss
}

function moveChime(b: ChimeBones, pose: ChimePose, seconds: number, ground: Ground) {
  const { root, hip, tail, tailTip, ribs, neck, bend, nape, head, f, mouth } = b
  const blow = pose === 'blow', sing = pose === 'sing', walk = pose === 'walk'
  const turn = seconds * Math.PI * 2 / f.beat
  // The neck turns before the skull tips. The counterweight lags the turn.
  const listen = pose === 'listen'
  const attend = (delay: number) => listen
    ? smooth(seconds-delay,.13,1.56) * (1-smooth(seconds-delay,2.7,4.15)) : 0
  const reach = attend(0), weight = attend(.31), tilt = attend(.62)
  const breath = .5 + .5*Math.sin(seconds*1.73)
  const held = listen ? smooth(seconds,.12,1.24)*(1-smooth(seconds,2.96,4.18)) : 0
  // An intake, a held breath and a slower release. The rise of the
  // keel leads the throat, which in turn leads the bell.
  const swell = (start: number, full: number, release: number, end: number) =>
    smooth(seconds,start,full)*(1-smooth(seconds,release,end))
  const fill = sing ? swell(0,.92,1.13,2.95) : 0
  const voice = sing ? swell(.83,1.53,2.09,3.45) : 0
  const bell = sing ? swell(1.37,2.09,2.74,4.1) : 0
  b.air.set(fill, voice, bell)
  const dip = blow ? 1 - smooth(seconds,.46,2.54) : 0
  const blowing = blow ? swell(2.18,2.71,3.03,4.08) : 0
  b.work.bubble = blow ? smooth(seconds,2.63,4.23) : 0
  const pulse = bell * Math.sin(4*seconds)
  const bob = walk ? Math.cos(2*turn-.41) : 0
  hip.position.set(.028*weight + .09*dip, f.hip - .064 - (.322 + .33*(f.throat-growth.adult.throat))*dip + (walk ? -.019 * Math.cos(2 * turn) : -.033*weight),
    walk ? .062 * Math.sin(turn) : .109*weight)
  hip.rotation.x = walk ? -.036*Math.sin(turn) : -.048*weight
  let miss = plant(b, walk, seconds / f.beat, ground)

  tail.rotation.set(0, walk ? .13*Math.sin(turn) : .04 - .37*attend(.32), blow ? -.09-.245*dip : .04-.087*weight)
  tailTip.rotation.set(0, walk ? .12*Math.sin(turn-.83) : -.34*attend(.75), .11*(weight-attend(.84)))
  ribs.rotation.set(.097*weight, walk ? .068*Math.sin(turn) : -.101*weight,
    blow ? -.07-.54*dip : sing ? .095*fill + .034*voice : .013*breath*(1-held) - .078*weight)
  b.breast.position.x = .31 + .018*breath*(1-held) + .042*held + .052*fill + .032*blowing
  b.throat.position.x = .086 + .007*breath*(1-held) + .053*voice + .022*blowing
  const arch = blow ? .12-1.03*dip
    : (sing ? .098*voice + .042*pulse : walk ? -.064 : -.052) - f.bow
  neck.rotation.set(.137*reach, -.066*reach, arch*.31 - .169*reach)
  bend.rotation.set(.087*attend(.15), -.125*attend(.15), arch*.35 - .059*attend(.15))
  nape.rotation.set(.032*pulse, -.093*attend(.37), arch*.34 + .099*weight)
  const nod = blow ? -.275-1.085*dip : sing ? -.035 + .267*voice + .131*bell + .041*pulse
    : walk ? -.081 : -.022 - .145*tilt
  head.rotation.set(listen ? .187*tilt : .03*pulse, -.18*tilt,
    nod - neck.rotation.z - bend.rotation.z - nape.rotation.z - ribs.rotation.z)
  // A wader steadies its gaze while the pelvis rolls over each foot.
  // Let the breast take up the little rise and fall of the stride. Keep
  // the neck's own curve and the rise of the ground under the bird.
  neck.position.set(f.chest*.6, f.ribs*.52, 0)
  if (walk) {
    const undo = new THREE.Quaternion().multiplyQuaternions(hip.quaternion, ribs.quaternion).invert()
    neck.quaternion.premultiply(undo)
    const seat = new V(f.chest, f.hip + f.ribs - .064, 0)
    seat.sub(hip.position).applyQuaternion(hip.quaternion.clone().invert()).sub(ribs.position)
    seat.applyQuaternion(ribs.quaternion.clone().invert())
    neck.position.lerp(seat, .91)
  }
  b.jaw.rotation.z = blow ? -.063 : 0
  b.crest.rotation.z = .018*(attend(.78) - tilt) + .013*pulse - .033*bell
  mouth.visible = blow
  mouth.rotation.set(blow ? .23*Math.sin(2.7*seconds) : 0, 0, -.23, 'ZXY')
  const stem = restOf(mouth, root)
  for (const arm of b.hands) {
    const s = arm.s
    const at = new V(), wrist = new THREE.Quaternion()
    if (blow) {
      at.set(s < 0 ? .16 : .385, 0, 0).applyMatrix4(stem)
      wrist.setFromRotationMatrix(stem).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-s * .92, 0, Math.PI)))
    } else if (listen) {
      // Draw the hands slightly up and in as the weight shifts to the front foot.
      at.set(f.chest + .5 - .082*weight, f.hip + f.ribs - .135 + s*.015 + .082*weight,
        s*.087 + .164*weight)
      wrist.setFromEuler(new THREE.Euler(s*.25, s*.235, 2.07))
    } else if (walk) {
      // Carry the hands together below the keel. The neck, rather than
      // opposite arm swings, balances the stride.
      at.set(f.chest + .62 - .024*bob, hip.position.y + f.ribs - .347 + .029*bob + s*.022,
        s*.144 + hip.position.z*.74)
      wrist.setFromEuler(new THREE.Euler(s*.17,s*.25,1.59+.057*bob))
    } else {
      at.set(f.chest + .49 + (.225 - .145*s)*voice, f.hip + f.ribs - .318 + .178*voice + s*.095,
        s*(f.span + .12 + .24*voice))
      wrist.setFromEuler(new THREE.Euler(-s*.54, s*.39, 2.32))
    }
    arm.fingers.rotation.x = s * (blow ? 1.08 : listen ? -.095 + .115*tilt : walk ? .07 : .24)
    arm.thumb.rotation.x = s * (blow ? -.24 : .14*tilt)
    miss = Math.max(miss, solveLimb(arm, root, { fore: true, upper: f.arm, lower: f.arm },
      { at, turn: wrist, pad: new V(0, -.117, blow ? -s * .062 : 0), pole: listen ? new V(-.94, -.83, s*.84) : new V(-.43, -1, s*.38) }))
    // At a folded elbow the upper and lower rotations nearly cancel.
    // Keep a round section through the bend on their angular bisector.
    const { fold } = arm
    fold.quaternion.identity().slerp(arm.lower.quaternion, .5)
    // The inside skin gathers in the crook. Widen its central ring
    // towards the wrist, keeping the point of the elbow in place.
    const curl = smooth(Math.abs(fold.quaternion.z),.2,.505)
    const pleat = .066*curl
    fold.position.set(pleat,0,0).applyQuaternion(fold.quaternion)
    fold.position.y -= f.arm
    fold.scale.set(1 + pleat/.063, 1 - .68*curl, 1)
  }
  return miss
}

/** A glassworker for the lab. No terrain, browser, sound or encounter required. */
export function createChime(mobile = false, age: ChimeAge = 'adult') {
  const object = new THREE.Group(), root = joint(object, 'Chime')
  const bones = skeleton(root, age), batch = new FaunaBatch(), surface = chimeSurface(mobile)
  const { palette } = surface
  chimeBody({ palette, batch, mobile, random: randomStream(1095) }, bones)
  const glass = gather(bones.mouth)
  batch.build(object, palette.fur, palette.polished, !mobile)
  root.scale.setScalar(bones.f.scale)
  function pose(name: ChimePose, level = 0, seconds = 0, ground: Ground = levelGlass) {
    root.userData.level = level
    const miss = moveChime(bones, name, seconds, ground)
    glass.inflate(bones.work.bubble)
    surface.breath(bones.air.x, bones.air.y, bones.air.z)
    object.updateMatrixWorld(true)
    batch.sync()
    return miss
  }
  pose('listen')
  return { object, pose, bones, bulb: glass.bulb, response: surface.response, boneCount: batch.bones, triangles: batch.triangles.map(n => n + glass.triangles),
    dispose() { glass.dispose(); batch.dispose(); surface.dispose() } }
}
