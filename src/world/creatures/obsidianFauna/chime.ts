/** The Chime of Fire (#1095). Metres, +X forward, with soles and hand contacts solved in the same frame. */
import * as THREE from 'three/webgpu'
import { drain, orTakenBack, type SliceStep } from '../../../core/sliced'
import { CHIME_STEP } from '../../chime/singer'
import { padTurn, solveLimb } from '../rig'
import { useAnimalLight } from '../worldFauna/coatLight'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, sides, smooth, type Ground } from '../worldFauna/sculpt'
import { restOf } from '../worldFauna/skin'
import { chimeCue, type ChimeMotion } from './chimeEncounter'
import { chimeBodySteps } from './chimeBody'
import { chimeAir, chimeAtlasSteps, chimeSurface } from './chimeSurface'

const V = THREE.Vector3
export { CHIME_STEP }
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
  const air = new THREE.Vector4()
  const work = {
    bubble: 0, seat: new V(), undo: new THREE.Quaternion(), rotation: new THREE.Quaternion(),
    at: new V(), aim: new V(), wrist: new THREE.Quaternion(), turn: new THREE.Euler(),
    pad: new V(), pole: new V(),
  }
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
  const cold = new THREE.Color(0x613f58)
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
    inflate(amount: number, cool: number) {
      bulb.material.emissiveIntensity = 1.46 * (1 - cool)
      bulb.material.color.setHex(0xff8647).lerp(cold, cool)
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

function plant(b: ChimeBones, cycle: number, ground: Ground, sideways = false, offset = .02) {
  const { root, hip, heel, thigh, shin, f } = b
  const step = CHIME_STEP, travel = cycle * 2 * step
  const forward = sideways ? 0 : travel, acrossRow = sideways ? travel : 0
  // Keep the solve in body units, sampling the same ground as the other ages.
  const sampleGround: Ground = f.scale === 1 ? ground : (x,z) => ground(x*f.scale,z*f.scale)/f.scale
  const height = sampleGround(forward,acrossRow)
  root.position.set(forward*f.scale,height*f.scale,acrossRow*f.scale)
  // Finish both footprints before solving either leg. If one would
  // straighten completely, lower the pelvis rather than sliding a toe.
  for (const leg of b.legs) {
    const { s, goal, normal, sample } = leg
    // Both feet are down at .02. A retreat retraces the exact same
    // footprints. A crossing step keeps the legs staggered fore and aft.
    const phase = THREE.MathUtils.euclideanModulo(cycle + offset + (s > 0 ? 0 : .5),1)
    const t = THREE.MathUtils.clamp((phase-.54)/.46,0,1)
    const swing = step * (.54 - 2*phase + 2*smooth(t,0,1))
    const x = sideways ? .5*step*s : swing
    const z = s*f.span*1.16 + (sideways ? swing - .5*step*s : 0)
    const lift = .146*Math.sin(Math.PI*t)**2
    const y = footprint(forward+x+.078,acrossRow+z,sampleGround,normal,sample) - height + lift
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

function moveChime(b: ChimeBones, pose: ChimePose, seconds: number, ground: Ground, motion?: ChimeMotion) {
  const { root, hip, tail, tailTip, ribs, neck, bend, nape, head, f, mouth } = b
  const { seat, undo, rotation, at, aim, wrist, turn: angles, pad, pole } = b.work
  const blow = pose === 'blow'
  const pace = motion?.pace ?? (pose === 'walk' ? 1 : 0)
  const cycle = motion?.strides ?? (pose === 'walk' ? seconds / f.beat : 0)
  const turn = cycle * Math.PI * 2
  const cue = motion?.cue ?? (pose === 'sing' ? chimeCue(0,seconds,0) : undefined)
  const time = cue ? seconds - cue.breathAt : seconds
  const swell = (start: number, full: number, release: number, end: number) =>
    smooth(time,start,full)*(1-smooth(time,release,end))
  const singing = cue ? swell(0,.95,2.65,3.92) : 0
  const fill = cue ? swell(0,.92,1.13,2.95) : 0
  const voice = cue ? swell(.83,1.53,2.09,3.45) : 0
  const bell = cue?.gain ?? 0
  // Let a visitor draw the head to either side, even during a phrase.
  // The heavier chest follows only when the bird is standing still.
  const listen = pose === 'listen'
  const attend = (delay: number) => {
    if (motion) {
      const ear = .58 + .25*Math.sin(.72*(seconds-delay))
      return (1-singing)*(1-pace)*((1-motion.listening)*ear + .54*motion.listening)
    }
    return listen ? smooth(seconds-delay,.13,1.56) * (1-smooth(seconds-delay,2.7,4.15)) : 0
  }
  const reach = attend(0), weight = attend(.31), tilt = attend(.62)
  const breath = .5 + .5*Math.sin(seconds*1.73)
  const held = motion ? reach : listen ? smooth(seconds,.12,1.24)*(1-smooth(seconds,2.96,4.18)) : 0
  b.air.set(fill, voice, bell, breath)
  const dip = blow ? 1 - smooth(seconds,.46,2.54) : 0
  const blowing = blow ? swell(2.18,2.71,3.03,4.08) : 0
  b.work.bubble = blow ? smooth(seconds,2.63,4.23) : 0
  const pulse = bell * Math.sin(4*time)
  const bob = pace*Math.cos(2*turn-.41), swing = pace*Math.sin(turn)
  hip.position.set(.028*weight + .09*dip,
    f.hip - .064 - (.322 + .33*(f.throat-growth.adult.throat))*dip - .019*pace*Math.cos(2*turn) - .033*weight,
    .062*swing + .109*weight)
  hip.rotation.x = -.036*swing - .048*weight
  let miss = plant(b, cycle, ground, motion?.sideways, pose === 'walk' ? 0 : .02)

  const trail = pace*Math.sin(turn-.74)
  tail.rotation.set(0, .19*trail + .04*(1-pace) - .37*attend(.32), blow ? -.09-.245*dip : .04-.087*weight + .046*trail)
  tailTip.rotation.set(0, .14*pace*Math.sin(turn-1.37) - .34*attend(.75), .11*(weight-attend(.84)) + .057*trail)
  ribs.rotation.set(.097*weight, .068*swing - .101*weight,
    blow ? -.07-.54*dip : .095*fill + .034*voice + .013*breath*(1-held)*(1-singing)*(1-pace) - .078*weight)
  b.breast.position.x = .31 + .018*breath*(1-held) + .042*held + .052*fill + .032*blowing
  b.throat.position.x = .086 + .007*breath*(1-held) + .053*voice + .022*blowing
  const arch = blow ? .12-1.03*dip
    : .098*voice + .042*pulse - .052*(1-singing) - .012*pace - f.bow
  const side = motion ? 1-motion.listening : 1
  const look = motion?.look ?? 0
  neck.rotation.set(.137*reach*side, -.066*reach*side - .24*look, arch*.31 - .169*reach)
  bend.rotation.set(.087*attend(.15)*side, -.125*attend(.15)*side - .31*look, arch*.35 - .059*attend(.15))
  nape.rotation.set(.032*pulse, -.093*attend(.37)*side - .25*look, arch*.34 + .099*weight)
  const nod = blow ? -.275-1.085*dip
    : -.022 - .013*singing + .267*voice + .131*bell + .041*pulse - .059*pace - .145*tilt
  head.rotation.set(.187*tilt*side + .03*pulse + .12*look, -.18*tilt*side - .52*look,
    nod - .29*(motion?.bow ?? 0) - neck.rotation.z - bend.rotation.z - nape.rotation.z - ribs.rotation.z)
  // A wader steadies its gaze while the pelvis rolls over each foot.
  // Let the breast take up the little rise and fall of the stride. Keep
  // the neck's own curve and the rise of the ground under the bird.
  neck.position.set(f.chest*.6, f.ribs*.52, 0)
  if (pace) {
    undo.multiplyQuaternions(hip.quaternion, ribs.quaternion).invert()
    neck.quaternion.premultiply(rotation.identity().slerp(undo, pace))
    seat.set(f.chest, f.hip + f.ribs - .064, 0)
    seat.sub(hip.position).applyQuaternion(rotation.copy(hip.quaternion).invert()).sub(ribs.position)
    seat.applyQuaternion(rotation.copy(ribs.quaternion).invert())
    neck.position.lerp(seat, .91*pace)
    // Flex the two curves against each other. Return the nape by the
    // small displacement of the skull so the eyes keep the same line.
    const flex = .076*pace*Math.sin(2*turn-.63)
    const skull = (v: THREE.Vector3) => v.copy(head.position).applyQuaternion(nape.quaternion)
      .add(nape.position).applyQuaternion(bend.quaternion).add(bend.position).applyQuaternion(neck.quaternion)
    skull(seat)
    neck.rotateZ(flex)
    bend.rotateZ(-1.9*flex)
    nape.rotateZ(.9*flex)
    neck.position.add(seat.sub(skull(aim)))
  }
  b.jaw.rotation.z = blow ? -.063 : 0
  b.crest.rotation.z = .018*(attend(.78) - tilt) + .013*pulse - .033*bell - .026*voice
  mouth.visible = blow
  mouth.rotation.set(blow ? .23*Math.sin(2.7*seconds) : 0, 0, -.23, 'ZXY')
  const stem = blow ? restOf(mouth, root) : undefined
  for (const arm of b.hands) {
    const s = arm.s
    if (stem) {
      at.set(s < 0 ? .16 : .385, 0, 0).applyMatrix4(stem)
      wrist.setFromRotationMatrix(stem).multiply(rotation.setFromEuler(angles.set(-s * .92, 0, Math.PI)))
    } else {
      // Blend targets, then solve. Blending solved elbows would shorten
      // the forearm as the hands separate to give the note room.
      at.set(f.chest + .5 - .082*weight, f.hip + f.ribs - .135 + s*.015 + .082*weight,
        s*.087 + .164*weight)
      wrist.setFromEuler(angles.set(s*.25, s*.235, 2.07))
      if (singing) {
        at.lerp(aim.set(f.chest + .49 + (.225 - .145*s)*voice, f.hip + f.ribs - .318 + .178*voice + s*.095,
          s*(f.span + .12 + .24*voice)), singing)
        wrist.slerp(rotation.setFromEuler(angles.set(-s*.54,s*.39,2.32)), singing)
      }
      if (pace) {
        const counter = -s*Math.cos(turn-.32)
        at.lerp(aim.set(f.chest + .62 + .095*counter - .024*bob,
          hip.position.y + f.ribs - .347 + .029*bob + s*.022 + .051*counter,
          s*.144 + hip.position.z*.74), pace)
        wrist.slerp(rotation.setFromEuler(angles.set(s*.17,s*.25,1.59+.057*bob+.11*counter)), pace)
      }
    }
    arm.fingers.rotation.x = s * (blow ? 1.08 : (-.095 + .115*tilt + .335*singing)*(1-pace) + .07*pace)
    arm.thumb.rotation.x = s * (blow ? -.24 : .14*tilt)
    pole.set(-.43, -1, s*.38)
    if (!blow) pole.lerp(aim.set(-.94,-.83,s*.84), (1-pace)*(1-singing))
    miss = Math.max(miss, solveLimb(arm, root, { fore: true, upper: f.arm, lower: f.arm },
      { at, turn: wrist, pad: pad.set(0, -.117, blow ? -s * .062 : 0), pole }))
    // At a folded elbow the upper and lower rotations nearly cancel.
    // Keep a round section through the bend on their angular bisector.
    const { fold } = arm
    fold.quaternion.identity().slerp(arm.lower.quaternion, .5)
    // The inside skin gathers in the crook. Widen its central ring
    // towards the wrist, keeping the point of the elbow in place.
    const curl = smooth(Math.abs(fold.quaternion.z),.2,.505)
    const pleat = .048*curl
    fold.position.set(pleat,0,0).applyQuaternion(fold.quaternion)
    fold.position.y -= f.arm
    fold.scale.set(1 + pleat/.062, 1 - .48*curl, 1)
  }
  return miss
}

/** A glassworker for the lab. No terrain, browser, sound or encounter required. */
export function createChime(mobile = false, age: ChimeAge = 'adult') {
  return drain(chimeSteps(mobile, age))
}
export type Chime = ReturnType<typeof createChime>

/** `createChime`, a piece at a time (#866). Closed early, it takes back what it had made. */
export const chimeSteps = (mobile = false, age: ChimeAge = 'adult', shared?: ReturnType<typeof chimeSurface>) =>
  orTakenBack(made => build(made, mobile, age, shared))

function* build(made: { drop: () => void }, mobile: boolean, age: ChimeAge, shared?: ReturnType<typeof chimeSurface>) {
  yield* chimeAtlasSteps()
  const object = new THREE.Group(), root = joint(object, 'Chime')
  const bones = skeleton(root, age), batch = new FaunaBatch(), surface = shared ?? chimeSurface(mobile)
  const { palette } = surface
  const air = chimeAir()
  // Only a glassblower in the lab uses a pipe. The court has no such meshes.
  let glass: ReturnType<typeof gather> | undefined
  const pipe = () => glass ??= gather(bones.mouth)
  made.drop = () => {
    glass?.dispose()
    batch.dispose()
    if (!shared) surface.dispose()
  }
  yield
  yield* chimeBodySteps({ palette, batch, mobile, random: randomStream(1095) }, bones)
  yield
  yield* batch.buildSteps(object, palette.fur, palette.polished, !mobile)
  yield
  object.traverse(mesh => { if (mesh instanceof THREE.SkinnedMesh) mesh.userData.chimeAir = air })
  root.scale.setScalar(bones.f.scale)
  function pose(name: ChimePose, level = 0, seconds = 0, ground: Ground = levelGlass, motion?: ChimeMotion, distanceSq = 0) {
    root.userData.level = level
    const miss = moveChime(bones, name, seconds, ground, motion)
    if (name === 'blow') pipe().inflate(bones.work.bubble, smooth(seconds,3.85,7.2))
    air.breath(bones.air, distanceSq)
    object.updateMatrixWorld(true)
    // The previous pose may have been beyond the horizon, even during assembly.
    root.visible = true
    batch.sync()
    return miss
  }
  pose('listen')
  return {
    object, pose, bones, surface, get bulb() { return pipe().bulb }, response: air.response,
    shieldBounds: () => batch.fitEllipsoid(root, [
      () => pose('sing',0,2),
      () => pose('walk',0,.25*bones.f.beat),
      () => pose('listen',0,2),
      () => pose('listen'),
    ])!,
    warmMeshes: (camera: THREE.Camera) => batch.warmMeshes(camera),
    boneCount: batch.bones, get triangles() { return batch.triangles.map(n => n + (glass?.triangles ?? 0)) },
    dispose: made.drop }
}
