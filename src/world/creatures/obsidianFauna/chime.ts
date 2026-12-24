/** First Fire studies (#1095). Metres, +X forward, with soles and hand contacts solved in the same frame. */
import * as THREE from 'three/webgpu'
import { solveLimb } from '../rig'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream, sides } from '../worldFauna/sculpt'
import { restOf } from '../worldFauna/skin'
import { chimeBody } from './chimeBody'

const V = THREE.Vector3
export const chimeForms = ['call', 'choir', 'loop'] as const
export type ChimeForm = typeof chimeForms[number]
export type ChimePose = 'listen' | 'sing' | 'blow' | 'walk'

const forms = {
  call:  { hip: 1.53, ribs: .69, span: .236, waist: .105, seat: .178, throat: .38, reach: .14, arm: .50, stem: -.21 },
  choir: { hip: 1.44, ribs: .91, span: .311, waist: .122, seat: .162, throat: .30, reach: .05, arm: .48, stem: -.79 },
  loop:  { hip: 1.39, ribs: .79, span: .217, waist: .096, seat: .221, throat: .33, reach: .09, arm: .54, stem: -.46 },
}

function skeleton(root: THREE.Group, form: ChimeForm) {
  const f = forms[form]
  const hip = joint(root, 'Balance', 0, f.hip)
  const ribs = joint(hip, 'Breath', 0, f.ribs * .48)
  const neck = joint(ribs, 'Throat', 0, f.ribs * .52)
  const head = joint(neck, 'Head', f.reach, f.throat)
  const eyes = joint(head, 'Eyes')
  const cheeks = joint(head, 'Breath in cheeks', .112, -.061)
  const jaw = joint(head, 'Lower lip', .118, -.095)
  const mouth = joint(head, 'Stem at lips', .202, -.097)
  const hands = sides.map(s => {
    const upper = joint(ribs, 'Shoulder', 0, .52 * f.ribs - .055, s * f.span)
    const lower = joint(upper, 'Elbow', 0, -f.arm)
    const foot = joint(lower, 'Wrist', 0, -f.arm)
    const fingers = joint(foot, 'Fingers', 0, -.127)
    return { s, upper, lower, foot, fingers }
  })
  const legs = sides.map(s => {
    const upper = joint(hip, 'Hip', 0, 0, s * f.seat * .58)
    const lower = joint(upper, 'Knee', 0, -f.hip / 2)
    const foot = joint(lower, 'Sole', 0, -f.hip / 2)
    return { s, upper, lower, foot }
  })
  return { root, form, f, hip, ribs, neck, head, cheeks, jaw, mouth, eyes, hands, legs }
}
export type ChimeBones = ReturnType<typeof skeleton>

/** Glass stays out of the body batch. It follows the lips while the hands turn the cooler part of the stem. */
function gather(mouth: THREE.Group) {
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(.019, .023, .92, 10, 1, true),
    new THREE.MeshStandardNodeMaterial({ color: 0x743621, roughness: .36 }))
  stem.position.x = .46
  stem.rotation.z = -Math.PI / 2
  const section = [[.015,.85],[.048,.917],[.096,.95],[.135,1.04],[.113,1.125],[.065,1.17],[0,1.18]]
  const bulb = new THREE.Mesh(new THREE.LatheGeometry(section.map(([r,x]) => new THREE.Vector2(r,x)), 16),
    new THREE.MeshStandardNodeMaterial({ color: 0xffab26, emissive: 0xff5510, emissiveIntensity: 1.5, roughness: .18 }))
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
  const { root, hip, ribs, neck, head, eyes, cheeks, jaw, f, form, mouth } = b
  const call = form === 'call', choir = form === 'choir', loop = form === 'loop'
  const blow = pose === 'blow', sing = pose === 'sing', walk = pose === 'walk'
  const turn = seconds * Math.PI * 1.25
  // In a step each planted sole moves backwards at the speed of the root.
  const fold = loop ? .061 : .018
  hip.position.set(call && !walk ? .055 : 0, f.hip - fold + (walk ? .016 * Math.cos(2 * turn) : 0),
    walk ? .037 * Math.sin(turn) : loop ? -.057 : 0)
  root.position.x = walk ? seconds * .75 : 0
  const stride = .6
  let miss = 0
  for (const leg of b.legs) {
    const s = leg.s, phase = ((turn / (2 * Math.PI) + (s > 0 ? 0 : .5)) % 1 + 1) % 1
    const t = Math.max(0, 2 * phase - 1)
    const x = walk ? stride * (phase < .5 ? .5 - 2 * phase : t * t * (3 - 2 * t) - .5) : (call ? .21 : choir ? .058 : .146) * s
    const y = walk ? .13 * Math.sin(Math.PI * t) : 0
    const z = s * (choir ? .103 : .165)
    const half = (f.hip - .078) * .5
    miss = Math.max(miss, solveLimb(leg, root, { upper: half, lower: half, ankle: .116, fore: false },
      { at: new V(x, y, z), turn: new THREE.Quaternion(), pole: new V(1, 0, .21 * s) }))
  }
  const lean = call ? -.185 : choir ? .016 : -.064
  ribs.rotation.set(loop ? .136 : 0, walk ? .12 * Math.sin(turn) : 0, walk ? -.06 : lean + (sing ? .055 : 0))
  neck.rotation.set(0, 0, call ? -.18 : .025)
  head.rotation.set(loop && !blow ? .19 : 0, blow ? (loop ? -.44 : 0) : walk ? 0 : -.105,
    (blow ? -.17 : sing ? .195 : -.086) - neck.rotation.z - ribs.rotation.z)
  eyes.position.set(0, blow ? -.018 : sing ? .004 : -.006, blow ? 0 : .011)
  cheeks.scale.set(blow ? 1.29 : 1, blow ? 1.33 : 1, blow ? 1.21 : 1)
  jaw.rotation.z = sing ? -.52 : blow ? -.117 : 0
  mouth.visible = blow
  mouth.rotation.z = f.stem + .17
  const stem = restOf(mouth, root)
  for (const arm of b.hands) {
    const s = arm.s
    const at = new V(), wrist = new THREE.Quaternion()
    if (blow) {
      // Near and far grip pass either side of the same hollow stem.
      at.set(s < 0 ? .215 : .492, 0, 0).applyMatrix4(stem)
      wrist.setFromRotationMatrix(stem).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-s * .92, 0, Math.PI)))
    } else if (walk) {
      at.set(-s * .31 * Math.cos(turn), f.hip + f.ribs - .99, s * (f.span + .13))
    } else {
      const cup = loop && s > 0
      at.set(cup ? .26 : call ? .64 : .41, f.hip + f.ribs + (cup ? .09 : sing ? -.105 : call ? -.43 : -.35),
        s * (cup ? .445 : choir ? .65 : .485))
      wrist.setFromEuler(new THREE.Euler(-s * .34, s * .4, cup ? 2.81 : sing ? 2.48 : 1.92))
    }
    arm.fingers.rotation.x = s * (blow ? 1.08 : .18)
    miss = Math.max(miss, solveLimb(arm, root, { fore: true, upper: f.arm, lower: f.arm },
      { at, turn: wrist, pad: new V(0, -.117, blow ? -s * .062 : 0), pole: new V(-.63, -1, s * .26) }))
  }
  return miss
}

/** A stand-alone study for the lab. No terrain, browser, sound or encounter required. */
export function createChime(form: ChimeForm, mobile = false) {
  const object = new THREE.Group(), root = joint(object, form)
  const bones = skeleton(root, form), batch = new FaunaBatch(), palette = materials(mobile)
  palette.fur.map = palette.fur.bumpMap = null
  chimeBody({ palette, batch, mobile, random: randomStream(1095) }, bones)
  const glass = gather(bones.mouth)
  batch.build(object, palette.fur, palette.polished, !mobile)
  function pose(name: ChimePose, level = 0, seconds = 0) {
    root.userData.level = level
    const miss = poseStudy(bones, name, seconds)
    object.updateMatrixWorld(true)
    batch.sync()
    return miss
  }
  pose('listen')
  return { object, pose, bones, boneCount: batch.bones, triangles: batch.triangles.map(n => n + glass.triangles),
    dispose() { glass.dispose(); batch.dispose(); palette.dispose() } }
}
