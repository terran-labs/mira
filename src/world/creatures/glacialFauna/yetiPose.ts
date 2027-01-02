import * as THREE from 'three/webgpu'
import { carryHead, placeOf } from '../chain'
import type { CreatureMember } from '../plan'
import type { CreaturePose, CreatureGround } from '../pose'
import type { CreatureRig } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import type { BipedBuild, YetiLook } from './yeti'
import { pressSnow } from './yetiHands'
import type { YetiSkeleton } from './yetiSkeleton'

const { sin, cos, PI } = Math
const { lerp, clamp } = THREE.MathUtils

/** Both steps are reversible functions of sit. A planted foot never interpolates
 * between two points on the snow. The hips lower first to keep the ankle in reach. */
function sitDown(pose: CreaturePose, scale: number, tall: number, sit: number, ground?: CreatureGround) {
  const seat = (ground ? ground(pose.x, pose.z) : pose.y) - (1.05 - .225 * tall) * scale
  pose.y = lerp(pose.y, seat, smooth(sit, 0, 1))
  for (const [i, foot] of pose.feet.entries()) {
    const progress = smooth(sit, .18 + .36*i, .54 + .36*i)
    if (!progress) continue
    // A detour can start while this foot is still stepping into its seat.
    // Lift and toe pitch follow the same arc on either side of mid swing.
    // Blend that arc so the walking phase wrapping from 1 to 0 is harmless.
    const arc = Math.min(foot.swing, 1 - foot.swing)
    const clearance = ground && !foot.stance ? foot.y - ground(foot.x, foot.z) : foot.lift
    const step = .67 * scale * progress
    foot.x += pose.hx * step
    foot.z += pose.hz * step
    foot.swing = progress === 1 ? 0 : progress + arc * Math.max(0, 1 - 2 * progress)
    foot.stance = progress === 1 ? 1 : 0
    foot.y = ground ? ground(foot.x, foot.z) + clearance * (1 - progress) : foot.y - progress * foot.lift
    foot.lift *= 1 - progress
  }
}

export function yetiMotion(rig: CreatureRig, b: YetiSkeleton, build: BipedBuild) {
  const forest = build.forest
  const angles = new THREE.Euler(), wanted = new THREE.Quaternion(), frame = new THREE.Quaternion()
  const chest = new THREE.Vector3(), chestTurn = new THREE.Quaternion()
  const mouth = new THREE.Vector3(.332, -.143, 0), at = new THREE.Vector3()
  function posture(pose: CreaturePose, member: CreatureMember, v: YetiLook, ground?: CreatureGround) {
    rig.tread = ground
    const scale = member.spec.scale
    // Read before the sit adds its own step: `foldKnees` eases out of the walk by it.
    for (const [i, limb] of b.limbs.entries()) limb.aloft = pose.feet[i].stance ? 0 : sin(PI * pose.feet[i].swing)
    if (v.sit > 0) sitDown(pose, scale, build.tall, v.sit, ground)
    // The walking rig points a lifted foot down. A Yeti has a long forefoot,
    // so let its toes unroll from the ball and clear the uphill edge as well.
    for (const [i, { toes }] of b.limbs.entries()) {
      const foot = pose.feet[i], swing = sin(PI * foot.swing)
      toes.rotation.z = .41 * swing
      if (!swing) continue
      let height = .14 * scale * swing
      if (ground) {
        const x = foot.x + .34 * scale * foot.hx, z = foot.z + .34 * scale * foot.hz
        const dx = .13 * scale * foot.hz, dz = .13 * scale * foot.hx
        const snow = Math.max(ground(x - dx, z + dz), ground(x + dx, z - dz))
        const rise = snow - (foot.y - foot.lift)
        if (Number.isFinite(rise) && rise > 0) height += rise * Math.min(1, swing / .75)
      }
      if (height > foot.lift) {
        foot.y += height - foot.lift
        foot.lift = height
      }
    }
  }

  function animate(t: number, v: YetiLook) {
    const sit = clamp(v.sit, 0, 1), pace = clamp(v.pace, 0, 1)*(1-sit), carry = clamp(v.carry, 0, 1)
    const huddle = v.huddle*(1-carry), play = v.play*(1-sit)*(1-pace)*(1-carry)
    // A direct reply may use the free arm at a walk. A spontaneous wave
    // still fades out as the family leaves a stop.
    const wave = v.wave * (v.replyBeat === undefined ? 1-pace : 1) * (1-carry)
    const beat = v.replyBeat ?? 0
    const reply = v.replyBeat === undefined ? 0 : wave
    const step = 2*PI*v.stride, sway = sin(step+.43)*pace, twist = cos(step-.29)*pace
    const breath = sin(1.26*t+.26*sin(.54*t))
    const bounce = play * (.5+.5*sin(3.3*t)) ** 2
    const lowerChild = v.lower ?? 0, glance = v.glance ?? 0
    const fold = 4 * sit * (1 - sit)
    const press = v.pat ? pressSnow(t, v) : 0
    const cue = v.cue
    const idle = (1-v.alert)*(1-pace)*(1-huddle)*(1-press)
    const scan = (lag: number) => .39*Math.tanh(2.2*sin((t-lag)*.31+.49*sin(.43*(t-lag))))*idle
    const welcome = v.welcome ?? 0
    const limit = forest ? 1.85 : .82 + 1.48 * welcome
    const meet = v.meet ?? 0
    const look = (part: 'head' | 'chest' | 'neck' | 'eyes', lag: number) => {
      const free = clamp(v.gaze?.[part] ?? v.turn, -limit, limit) * v.alert + scan(lag)
      // The child's feet still face forward. Turn the shoulders under the
      // neck and let the pupils finish the last part of the turn.
      if (!meet) return free
      const face = meet < 0 ? 1.58 : -1.29
      return lerp(free, part === 'neck' ? .8*face : part === 'eyes' ? 1.1*face : face, Math.abs(meet))
    }
    b.pelvis.position.set(0, -.125*bounce-(forest ? .045 : .012)*pace, (forest ? .059 : .038)*sway)
    b.pelvis.rotation.set(.036*sway, .062*twist, 0)
    b.spine.spread(-.28*lowerChild-.14*twist+(forest ? .39 : .17 + .39*welcome)*look('chest', .33)+.48*play*sin(t*1.25) + (cue?.twist ?? 0),
      -.069*pace-.37*fold-.105*sit-.24*huddle-.08*build.stoop+.019*breath-.09*bounce-.19*press-.34*lowerChild - (cue?.lean ?? 0),
      .052*sway+.27*press+.25*lowerChild + (cue?.sway ?? 0) + (v.rock ?? 0))
    b.chest.position.set(0, (.34 + .011 * breath) * build.tall, 0)
    if (!forest) {
      b.lumbar.position.set(0, .23 * build.tall, 0)
      b.ribs.position.set(0, .32 * build.tall, 0)
    }
    if (sit && !forest) {
      // Roll onto the tailbone as the feet come forward. The lower spine
      // leans back, the ribs turn over it. Keep the breastbone where it
      // was so the face, pack and reaching hands still meet their marks.
      const tuck = smooth(sit, .12, .95)
      placeOf(b.chest, b.trunk, chest, chestTurn)
      b.pelvis.rotateZ(.12 * tuck)
      b.lumbar.rotateZ(.01 * tuck)
      b.ribs.rotateZ(-.245 * tuck)
      // Draw the soft abdomen up as each knee passes it. Offset the
      // ribs in waist space so that only the lap follows this lift.
      const lap = smooth(sit, .39, .69) * (1 - .55 * smooth(sit, .79, 1))
      at.set(0, .29 * build.tall * lap, 0)
      b.lumbar.position.add(at)
      b.ribs.position.sub(at.applyQuaternion(frame.copy(b.lumbar.quaternion).invert()))
      placeOf(b.ribs, b.trunk, at, frame)
      frame.invert()
      b.chest.position.subVectors(chest, at).applyQuaternion(frame)
      b.chest.quaternion.multiplyQuaternions(frame, chestTurn)
    }
    const pitch = -.04-.35*press+.46*glance-.17*fold-.14*huddle-.036*build.stoop+.075*v.alert+.031*pace*sin(2*step)-.57*meet - (cue?.nod ?? 0)
    const roll = .28*v.tilt+.11*glance+.11*play*sin(2.1*t) + (cue?.tilt ?? 0)
    b.cervical.spread(.47*look('neck', .17), pitch-.12*huddle, -.05*sway+.3*roll)
    placeOf(b.chest, b.root, at, frame)
    wanted.setFromEuler(angles.set(roll, lerp(look('head', .065), -1.17*glance, Math.abs(glance)), pitch-.33*huddle,'YZX')).premultiply(frame.invert())
    carryHead(b.cervical, b.skull, mouth, wanted, .86)
    b.gaze.position.z = -.018 * clamp(look('eyes', 0)-.84*look('head', .065), -1, 1)
    // Keep the snow in sight on the way down, then meet the parent's eyes.
    const snow = v.watchSnow ?? 0
    const watching = smooth(Math.max(snow, Math.abs(meet)), 0, .28)
    b.gaze.position.y = -.028 - .009 * snow
    const blink = (1-watching)*smooth(cos(t*1.07+.31*sin(.63*t)), .988, .9998)
    b.lids.position.y = b.gaze.position.y
    b.lids.position.z = b.gaze.position.z
    b.lids.rotation.z = b.lidArc * (1 - blink) * (1 - .13 * huddle)
    // The cheek corners stay on the skull while the lower lip opens.
    const opening = Math.max(clamp(cue?.voiceOpen ?? 0, 0, 1), welcome * (.84 + .09 * breath))
    b.jaw.rotation.z = .075*v.alert-.055*play*(.5+.5*sin(t*2.9))-.009*(1+breath) - .22 * opening
    for (const [i, limb] of b.arms.entries()) {
      const { s, clavicle, upper, lower, foot, thumb, fingers } = limb
      const hello = s > 0 ? wave : 0
      const fling = play*(.5+.5*sin(t*3.3+i*PI))
      const swing = (forest ? .46 : .36)*pace*sin(step-1.95)*s
      const lifting = s > 0 ? carry : 0
      clavicle.rotation.set(-s*(.68*hello+.22*fling), s*.09*pace*sin(step), .075*lifting)
      let fwd = lerp(-.09+swing, .62, sit)
      fwd = lerp(fwd, .73, huddle)
      const out = lerp(forest ? .13+.028*pace : .19+.11*pace, 1.35, hello)+1.6*fling*(1-hello)
      upper.rotation.set(-s*out, 0, fwd)
      const bend = lerp(lerp(forest ? .28+.11*pace : .35+.16*pace, .94, sit), 1.64, huddle)
      // Bigfoot's longer arm needs a bent elbow. The wrist and fingertips
      // follow the forearm a beat later, with the palm above his shoulder.
      const sweep = forest ? 1.07+.4*sin(t*3.2) : .48+.19*sin(t*2.6)
      lower.rotation.set(-s*hello*sweep, s*(.58*sit+1.04*huddle), lerp(bend, forest ? .4 : .67, hello))
      foot.rotation.set(0, s*(.46*(1-hello)-.61*hello), .13-.84*sit+.24*hello*sin(2.6*t-.52))
      if (forest) foot.rotation.x = -.22*hello*sin(t*3.2-.56)
      fingers.rotation.z = .28+.49*lifting-.22*hello+.07*sin(t*1.38)
      thumb.rotation.x = -s*(.19+.32*lifting)
      if (s > 0 && reply) {
        // Two successive arcs bring the palm up beside the face. The
        // wrist trails the elbow, with fingers uncurling on the upstroke.
        clavicle.rotation.x = -.34 * reply
        upper.rotation.set(-lerp(.19, 1.16 + .08 * sin(beat), reply), 0, lerp(fwd, .45, reply))
        lower.rotation.set(-reply * (1.44 + .27 * sin(beat - .35)), .58 * sit * (1 - reply), lerp(bend, -.24, reply))
        foot.rotation.set(-.43 * reply * sin(beat - .92), lerp(.46, .19 * cos(beat), reply),
          lerp(.13 - .84 * sit, -.18 + .12 * sin(beat - .65), reply))
        fingers.rotation.z = lerp(.28 + .07 * sin(t * 1.38), .04 + .05 * cos(beat - 1), reply)
        thumb.rotation.x -= .45 * reply
      }
    }
  }
  return { posture, animate }
}
