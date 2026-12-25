/** First Fire studies (#1095). Metres, +X forward, with soles and hand contacts solved in the same frame. */
import * as THREE from 'three/webgpu'
import { solveLimb } from '../rig'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, sides } from '../worldFauna/sculpt'
import { restOf } from '../worldFauna/skin'
import { chimeBody } from './chimeBody'
import { chimeSurface } from './chimeSurface'

const V = THREE.Vector3
export const chimeForms = ['crane', 'middle', 'broad'] as const
export type ChimeForm = typeof chimeForms[number]
export type ChimePose = 'listen' | 'sing' | 'blow' | 'walk'

// A longer breast shifts the weight forward. The slower walker also has a longer counterweight.
const forms = {
  crane:  { hip: 1.56, ribs: .51, chest: .29, span: .157, throat: 1.01, reach: .17, arm: .642, tail: .74, beat: 1.46 },
  middle: { hip: 1.40, ribs: .56, chest: .40, span: .214, throat: .93, reach: .21, arm: .62, tail: .88, beat: 1.62 },
  broad:  { hip: 1.25, ribs: .61, chest: .54, span: .307, throat: .8, reach: .266, arm: .61, tail: 1.16, beat: 1.86 },
}

function skeleton(root: THREE.Group, form: ChimeForm) {
  const f = forms[form]
  const hip = joint(root, 'Balance', 0, f.hip)
  const tail = joint(hip, 'Tail', -.13, .04)
  const ribs = joint(hip, 'Breath', f.chest * .4, f.ribs * .48)
  const neck = joint(ribs, 'Throat', f.chest * .6, f.ribs * .52)
  const head = joint(neck, 'Head', f.reach, f.throat)
  const mouth = joint(head, 'Pipe at muzzle', .433, -.09)
  const hands = sides.map(s => {
    const upper = joint(ribs, 'Arm', f.chest * .6, .52 * f.ribs - .085, s * f.span)
    const lower = joint(upper, 'Elbow', 0, -f.arm)
    const foot = joint(lower, 'Wrist', 0, -f.arm)
    const fingers = joint(foot, 'Fingers', 0, -.127)
    return { s, upper, lower, foot, fingers }
  })
  const heel = f.hip * .355
  const thigh = (f.hip - heel) * .5
  const legs = sides.map(s => {
    const upper = joint(hip, 'Thigh', 0, 0, s * f.span * .66)
    const lower = joint(upper, 'Knee', 0, -thigh)
    // The metatarsus turns about the ball of the foot. Only the toe pads lie flat.
    const foot = joint(lower, 'Raised heel', 0, -thigh - heel)
    const toes = joint(foot, 'Pads')
    return { s, upper, lower, foot, toes }
  })
  return { root, form, f, hip, tail, ribs, neck, head, mouth, hands, legs, heel, thigh }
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
  mouth.add(stem, bulb)
  return {
    triangles: (stem.geometry.index!.count + bulb.geometry.index!.count) / 3,
    dispose() {
      for (const m of [stem, bulb]) { m.geometry.dispose(); m.material.dispose() }
    },
  }
}

function poseStudy(b: ChimeBones, pose: ChimePose, seconds: number) {
  const { root, hip, tail, ribs, neck, head, f, mouth, heel, thigh } = b
  const blow = pose === 'blow', sing = pose === 'sing', walk = pose === 'walk'
  const turn = seconds * Math.PI * 2 / f.beat
  const stride = .55
  const pulse = sing ? Math.sin(4 * seconds) : 0
  hip.position.set(0, f.hip - .064 + (walk ? .022 * Math.cos(2 * turn) : 0), walk ? .032 * Math.sin(turn) : 0)
  root.position.x = walk ? seconds * 2 * stride / f.beat : 0
  let miss = 0
  for (const leg of b.legs) {
    const s = leg.s, phase = ((turn / (2 * Math.PI) + (s > 0 ? 0 : .5)) % 1 + 1) % 1
    const t = Math.max(0, 2 * phase - 1)
    const x = walk ? stride * (phase < .5 ? .5 - 2 * phase : t * t * (3 - 2 * t) - .5) : (.15 + .26*f.span) * s
    const y = walk ? .135 * Math.sin(Math.PI * t) : 0
    const z = s * f.span * .88
    const pitch = .42 + .18 * x + y
    leg.toes.rotation.z = -pitch
    miss = Math.max(miss, solveLimb(leg, root, { upper: thigh * 1.14, lower: thigh * 1.19, ankle: heel, fore: false },
      { at: new V(x + .078, y, z), turn: new THREE.Quaternion().setFromAxisAngle(new V(0,0,1), pitch),
        pole: new V(1, 0, .095 * s) }))
  }

  tail.rotation.set(0, walk ? .13 * Math.sin(turn) : .05, blow ? -.09 : .04)
  ribs.rotation.set(0, walk ? .068 * Math.sin(turn) : 0, blow ? -.07 : sing ? .09 : 0)
  neck.rotation.set(.032 * pulse, 0, blow ? .12 : sing ? .064 + .052 * pulse : walk ? -.05 : -.092)
  const nod = blow ? -.275 : sing ? .335 + .048 * pulse : -.087
  head.rotation.set(pose === 'listen' ? .135 : .03 * pulse, pose === 'listen' ? -.14 : 0,
    nod - neck.rotation.z - ribs.rotation.z)
  mouth.visible = blow
  mouth.rotation.z = -.23
  const stem = restOf(mouth, root)
  for (const arm of b.hands) {
    const s = arm.s
    const at = new V(), wrist = new THREE.Quaternion()
    if (blow) {
      at.set(s < 0 ? .16 : .385, 0, 0).applyMatrix4(stem)
      wrist.setFromRotationMatrix(stem).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-s * .92, 0, Math.PI)))
    } else if (pose === 'listen') {
      // Rest the palms facing each other, the pads together below the throat.
      at.set(f.chest + .36 + .48 * f.span, f.hip + f.ribs - .181 + s*.015, s*.087)
      wrist.setFromEuler(new THREE.Euler(s*.25, s*.235, 2.07))
    } else {
      const swing = walk ? -s * .33 * Math.cos(turn) : -.145 * s
      at.set(f.chest + (sing ? .715 : .45) + swing, f.hip + f.ribs - (sing ? .14 : .59) + s * .095,
        s * (f.span + (sing ? .36 : .18)))
      wrist.setFromEuler(new THREE.Euler(-s * .54, s * .39, sing ? 2.32 : .84))
    }
    arm.fingers.rotation.x = s * (blow ? 1.08 : pose === 'listen' ? -.095 : .24)
    miss = Math.max(miss, solveLimb(arm, root, { fore: true, upper: f.arm, lower: f.arm },
      { at, turn: wrist, pad: new V(0, -.117, blow ? -s * .062 : 0), pole: new V(-.43, -1, s * .38) }))
  }
  return miss
}

/** A stand-alone study for the lab. No terrain, browser, sound or encounter required. */
export function createChime(form: ChimeForm, mobile = false) {
  const object = new THREE.Group(), root = joint(object, form)
  const bones = skeleton(root, form), batch = new FaunaBatch(), surface = chimeSurface(mobile)
  const { palette } = surface
  chimeBody({ palette, batch, mobile, random: randomStream(1095) }, bones)
  const glass = gather(bones.mouth)
  batch.build(object, palette.fur, palette.polished, !mobile)
  function pose(name: ChimePose, level = 0, seconds = 0) {
    root.userData.level = level
    const miss = poseStudy(bones, name, seconds)
    // Let each note fade along the ribs while the muzzle stays shut.
    surface.breath(name === 'sing' ? (.5 + .5 * Math.sin(seconds * 4)) ** 2 : 0)
    object.updateMatrixWorld(true)
    batch.sync()
    return miss
  }
  pose('listen')
  return { object, pose, bones, boneCount: batch.bones, triangles: batch.triangles.map(n => n + glass.triangles),
    dispose() { glass.dispose(); batch.dispose(); surface.dispose() } }
}
