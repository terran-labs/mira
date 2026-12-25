/** The Chime of Fire (#1095). Metres, +X forward, with soles and hand contacts solved in the same frame. */
import * as THREE from 'three/webgpu'
import { solveLimb } from '../rig'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, sides, smooth } from '../worldFauna/sculpt'
import { restOf } from '../worldFauna/skin'
import { chimeBody } from './chimeBody'
import { chimeSurface } from './chimeSurface'

const V = THREE.Vector3
export type ChimePose = 'listen' | 'sing' | 'blow' | 'walk'

const f = { hip: 1.40, ribs: .56, chest: .40, span: .214, throat: .93, reach: .21, arm: .62, tail: .88, beat: 1.62 }

function skeleton(root: THREE.Group) {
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
    const foot = joint(lower, 'Wrist', 0, -f.arm)
    const fingers = joint(foot, 'Fingers', 0, -.127)
    const thumb = joint(foot, 'Thumb', .026, -.061, -s * .012)
    return { s, upper, lower, foot, fingers, thumb }
  })
  // In the straight bind pose the pads sit below zero. Solving the knees
  // brings the pads onto the glass without changing either bone length.
  const heel = f.hip * .355
  const thigh = (f.hip - heel) * .57, shin = (f.hip - heel) * .595
  const sole = f.hip - thigh - shin - heel
  const legs = sides.map(s => {
    const upper = joint(hip, 'Thigh', 0, 0, s * f.span * .66)
    const lower = joint(upper, 'Knee', 0, -thigh)
    const foot = joint(lower, 'Raised heel', 0, -shin - heel)
    const toes = joint(foot, 'Pads')
    return { s, upper, lower, foot, toes }
  })
  return { root, f, hip, tail, tailTip, ribs, breast, neck, bend, nape, throat, head, jaw, crest, mouth, hands, legs, heel, thigh, shin, sole }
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

function moveChime(b: ChimeBones, pose: ChimePose, seconds: number) {
  const { root, hip, tail, tailTip, ribs, neck, bend, nape, head, f, mouth, heel, thigh, shin } = b
  const blow = pose === 'blow', sing = pose === 'sing', walk = pose === 'walk'
  const turn = seconds * Math.PI * 2 / f.beat
  const stride = .55
  // The neck turns before the skull tips. The counterweight lags the turn.
  const listen = pose === 'listen'
  const attend = (delay: number) => listen
    ? smooth(seconds-delay,.13,1.56) * (1-smooth(seconds-delay,2.7,4.15)) : 0
  const reach = attend(0), weight = attend(.31), tilt = attend(.62)
  const breath = .5 + .5*Math.sin(seconds*1.73)
  const held = listen ? smooth(seconds,.12,1.24)*(1-smooth(seconds,2.96,4.18)) : 0
  const pulse = sing ? Math.sin(4 * seconds) : 0
  hip.position.set(.028*weight, f.hip - .064 + (walk ? .022 * Math.cos(2 * turn) : -.033*weight),
    walk ? .032 * Math.sin(turn) : .109*weight)
  hip.rotation.x = -.048*weight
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
    miss = Math.max(miss, solveLimb(leg, root, { upper: thigh, lower: shin, ankle: heel, fore: false },
      { at: new V(x + .078, y, z), turn: new THREE.Quaternion().setFromAxisAngle(new V(0,0,1), pitch),
        pole: new V(1, 0, .095 * s) }))
  }

  tail.rotation.set(0, walk ? .13*Math.sin(turn) : .04 - .37*attend(.32), blow ? -.09 : .04-.087*weight)
  tailTip.rotation.set(0, walk ? .12*Math.sin(turn-.83) : -.34*attend(.75), .11*(weight-attend(.84)))
  ribs.rotation.set(.097*weight, walk ? .068*Math.sin(turn) : -.101*weight,
    blow ? -.07 : sing ? .09 : .013*breath*(1-held) - .078*weight)
  b.breast.position.x = .31 + .018*breath*(1-held) + .042*held
  b.throat.position.x = .086 + .007*breath*(1-held)
  const arch = blow ? .12 : sing ? .064 + .052*pulse : walk ? -.05 : -.052
  neck.rotation.set(.137*reach, -.066*reach, arch*.31 - .169*reach)
  bend.rotation.set(.087*attend(.15), -.125*attend(.15), arch*.35 - .059*attend(.15))
  nape.rotation.set(.032*pulse, -.093*attend(.37), arch*.34 + .099*weight)
  const nod = blow ? -.275 : sing ? .335 + .048*pulse : -.022 - .145*tilt
  head.rotation.set(listen ? .187*tilt : .03*pulse, -.18*tilt,
    nod - neck.rotation.z - bend.rotation.z - nape.rotation.z - ribs.rotation.z)
  b.jaw.rotation.z = blow ? -.063 : 0
  b.crest.rotation.z = .018*(attend(.78) - tilt) + .013*pulse
  mouth.visible = blow
  mouth.rotation.z = -.23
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
    } else {
      const swing = walk ? -s * .33 * Math.cos(turn) : -.145 * s
      at.set(f.chest + (sing ? .715 : .45) + swing, f.hip + f.ribs - (sing ? .14 : .59) + s * .095,
        s * (f.span + (sing ? .36 : .18)))
      wrist.setFromEuler(new THREE.Euler(-s * .54, s * .39, sing ? 2.32 : .84))
    }
    arm.fingers.rotation.x = s * (blow ? 1.08 : pose === 'listen' ? -.095 + .115*tilt : .24)
    arm.thumb.rotation.x = s * (blow ? -.24 : .14*tilt)
    miss = Math.max(miss, solveLimb(arm, root, { fore: true, upper: f.arm, lower: f.arm },
      { at, turn: wrist, pad: new V(0, -.117, blow ? -s * .062 : 0), pole: listen ? new V(-.94, -.83, s*.84) : new V(-.43, -1, s*.38) }))
  }
  return miss
}

/** A glassworker for the lab. No terrain, browser, sound or encounter required. */
export function createChime(mobile = false) {
  const object = new THREE.Group(), root = joint(object, 'Chime')
  const bones = skeleton(root), batch = new FaunaBatch(), surface = chimeSurface(mobile)
  const { palette } = surface
  chimeBody({ palette, batch, mobile, random: randomStream(1095) }, bones)
  const glass = gather(bones.mouth)
  batch.build(object, palette.fur, palette.polished, !mobile)
  function pose(name: ChimePose, level = 0, seconds = 0) {
    root.userData.level = level
    const miss = moveChime(bones, name, seconds)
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
