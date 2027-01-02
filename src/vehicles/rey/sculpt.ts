import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { GECKO_COLOURS } from '../drivers/GeckoDriver'
import { craftMaterial } from '../omega/craftKit'
import { mergedMaterial } from '../skins/mergeStatic'
import { ReyEyes } from './eyes'
import { reyBootSize, reyFaceDepth, reyFingerLength } from './params'
import { bootForms, farBoard, farCape, farTail, handForms, headForms, limbForms, pelvisForms, torsoForms,
  REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z, type AddForm, type SculptLevel, type Surface } from './sculptForms'

export { REY_SCULPT_SOLE_Y } from './sculptForms'

export interface ReySculptJoints {
  readonly chestLight?: T.Object3D
  readonly pelvis: T.Group
  readonly torso: T.Group
  readonly head: T.Group
  /** Optional anchor under the rig root for the single-draw distant board. */
  readonly boardAnchor?: T.Group
  readonly leftLeg: { readonly hip: T.Group; readonly knee: T.Group; readonly ankle: T.Group }
  readonly rightLeg: { readonly hip: T.Group; readonly knee: T.Group; readonly ankle: T.Group }
  readonly leftArm: { readonly shoulder: T.Group; readonly elbow: T.Group; readonly wrist?: T.Group }
  readonly rightArm: { readonly shoulder: T.Group; readonly elbow: T.Group; readonly wrist?: T.Group }
}

export interface ReySculpt {
  /** Mount at identity under the same rig root as pelvis. The near head mounts under joints.head. */
  readonly object: T.Group
  /** Copies joint matrices after animation. Call for the active LOD and when switching to a new one. */
  /** `grip` closes the left hand, `gripRight` the right. Leave the second out to close both alike. */
  update(boardBlend?: number, blink?: number, gaze?: number, grip?: number, elevation?: number, gripRight?: number, holding?: boolean, supportGrip?: number): void
  setCollarLight(strength: number): void
  setFlashlight(strength: number): void
  /** Sets visibility of both the body and any separately mounted head. */
  setVisible(visible: boolean): void
  setColors(body: string, skinHex: string, trim?: string): void
  /** Release after removing showroom bindings. Removes the separately mounted head, too. */
  dispose(): void
}

function makePalette(level: SculptLevel): Record<Exclude<Surface, 'jaw' | 'jawBlend'>, T.MeshStandardMaterial> {
  const lamp = (hex: number, intensity: number) => craftMaterial('lamp', hex, { glow: hex, glowStrength: intensity })
  const eyeRoughness = level === 2 ? .21 : .085
  return {
    ceramic: craftMaterial('trim', 0xf2e5cf, { roughness: .34, metalness: .14 }),
    suit: craftMaterial('trim', 0x293541, { roughness: .71, metalness: .09 }),
    // Both articulated tiers share the shell finish. The far cape uses this slot for linen.
    shell: level === 2 ? craftMaterial('trim', 0xe6d6bc, { roughness: .82 })
      : craftMaterial('trim', 0xa8b2b7, { roughness: .38, metalness: .32 }),
    metal: craftMaterial('trim', 0xb1a89a, { roughness: .39, metalness: .48 }),
    tread: craftMaterial('trim', 0x172432, { roughness: .83 }),
    gold: level !== 2 ? craftMaterial('trim', 0xd69b4d, { roughness: .32, metalness: .55 })
      : craftMaterial('trim', 0xb77b36, { roughness: .36, metalness: .63 }),
    amber: lamp(0xffac31, 15),
    core: lamp(0xe98412, 2.1),
    cyan: lamp(0x68dfff, 3.6),
    skin: craftMaterial('trim', GECKO_COLOURS.skin, { roughness: .64 }),
    mouth: craftMaterial('trim', 0x6a2e10, { roughness: .57 }),
    sclera: craftMaterial('trim', 0xffefd7, { roughness: level === 2 ? .21 : .16 }),
    iris: craftMaterial('trim', 0xf79923, { roughness: eyeRoughness, metalness: .12 }),
    irisRim: craftMaterial('trim', 0x45200a, { roughness: level === 2 ? .29 : eyeRoughness }),
    pupil: craftMaterial('trim', 0x110906, { roughness: level === 2 ? .13 : .10 }),
    enamel: craftMaterial('trim', 0xffdabb, { roughness: .31, metalness: .19 }),
  }
}

/** Uses showroom surfaceId colors so skin and ceramic retain independent finishes in one draw. */
function pack(parts: T.BufferGeometry[], shadow?: number[]): T.BufferGeometry {
  const geometry = mergeGeometries(parts)
  if (shadow) {
    let offset = 0
    for (const part of parts) {
      const sides: number | undefined = part.userData.reyRingSize
      const count = part.attributes.position.count
      if (sides) {
        // Keep the ends and every other ring. Omit small decorations like piping,
        // fasteners and pupils that are entirely inside the silhouette.
        const step = Math.max(1, Math.ceil(sides / 8))
        const last = count / sides - 1
        for (let row = 0; row < last; row += 2) {
          const lower = offset + row * sides
          const upper = offset + Math.min(row + 2, last) * sides
          for (let j = 0; j < sides; j += step) {
            const k = j + step < sides ? j + step : 0
            shadow.push(lower + j, upper + j, lower + k, upper + j, upper + k, lower + k)
          }
        }
      } else if (part instanceof T.SphereGeometry && part.hasAttribute('skinIndex')) {
        // Pelvis and palms. Facial details belong to the separately packed head.
        for (const i of part.index!.array) shadow.push(offset + i)
      }
      offset += count
    }
  }
  for (const part of parts) part.dispose()
  if (!geometry) throw new Error('Incompatible Rey sculpt geometry')
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** One vertex buffer and skeleton for both passes. A second index range lets
 * each cascade draw the posed outline without redrawing all the armor. */
function useShadowRange(mesh: T.Mesh, shadow: number[]): void {
  const g = mesh.geometry
  const main = g.index!.array
  const visible = main.length
  const indices = new Uint16Array(visible + shadow.length)
  indices.set(main)
  indices.set(shadow, visible)
  const count = shadow.length
  g.setIndex(new T.BufferAttribute(indices, 1))
  g.setDrawRange(0, visible)
  mesh.onBeforeShadow = () => g.setDrawRange(visible, count)
  mesh.onAfterShadow = () => g.setDrawRange(0, visible)
}

type Proportion = 'face' | 'fingers' | 'boots'

interface FormSpan {
  offset: number
  count: number
  position?: Float32Array
  normal?: Float32Array
  held?: { position: ArrayLike<number>; normal: ArrayLike<number> }
  frame: T.Matrix4
  inverse: T.Matrix4
  /** Which hand a finger span belongs to. */
  side?: -1 | 1
}

/** Update only affected vertices in the existing draw, using the neutral form on every edit. */
function applyProportion(geometry: T.BufferGeometry, spans: FormSpan[], scale: T.Vector3, followFoot = false, gripLeft = 0, gripRight = gripLeft, holding = false, supportGrip = 0): void {
  const { position, normal } = geometry.attributes
  const stretch = new T.Matrix4().makeScale(scale.x, scale.y, scale.z)
  const transform = new T.Matrix4()
  const normalTransform = new T.Matrix3()
  const vector = new T.Vector3()
  const rest = new T.Vector3()
  const local = new T.Vector3()
  const curl = new T.Matrix4()
  const axis = new T.Vector3(1, 0, 0)
  for (const span of spans) {
    // Most of a crowd never needs a second copy of the neutral geometry.
    // The spans are disjoint, so each can capture its original on first use.
    const start = span.offset * 3, end = start + span.count * 3
    span.position ??= new Float32Array(position.array.subarray(start, end))
    span.normal ??= new Float32Array(normal.array.subarray(start, end))
    const grasp = span.side === 1 ? Number(holding) : supportGrip
    if (grasp === 1 && span.held) {
      position.array.set(span.held.position, start)
      normal.array.set(span.held.normal, start)
      continue
    }
    const grip = span.side === 1 ? gripRight : gripLeft
    if (!grasp && !grip && scale.x === 1 && scale.y === 1 && scale.z === 1) {
      position.array.set(span.position, span.offset * 3)
      normal.array.set(span.normal, span.offset * 3)
      continue
    }
    transform.copy(span.frame).multiply(stretch).multiply(span.inverse)
    normalTransform.getNormalMatrix(transform)
    for (let i = 0; i < span.position.length; i += 3) {
      const vertex = span.offset + i / 3
      // Boot sizing fades out with the ankle influence. The opening belongs to the shin.
      const fixed = followFoot ? geometry.attributes.skinWeight.getY(vertex) : 0
      vector.fromArray(span.position, i).applyMatrix4(transform)
      let bend = 0
      if (grip > 0) {
        // Unroll the finger along its knuckle axis. As the hand closes,
        // wrap that length around the rim, carrying the skin normals with it.
        local.copy(vector).applyMatrix4(span.inverse)
        const radius = .027 / grip
        bend = Math.max(0, -local.y) / radius
        if (bend > 0) {
          local.y = -(radius + local.z) * Math.sin(bend)
          local.z = (radius + local.z) * Math.cos(bend) - radius
          vector.copy(local).applyMatrix4(span.frame)
          axis.set(1, 0, 0).transformDirection(span.frame)
          curl.makeRotationAxis(axis, bend)
        }
      }
      if (grasp && span.held) vector.lerp(rest.fromArray(span.held.position, i), grasp)
      if (fixed) vector.lerp(rest.fromArray(span.position, i), fixed)
      position.setXYZ(vertex, vector.x, vector.y, vector.z)
      vector.fromArray(span.normal, i).applyNormalMatrix(normalTransform)
      if (bend > 0) vector.transformDirection(curl)
      if (grasp && span.held) vector.lerp(rest.fromArray(span.held.normal, i), grasp).normalize()
      if (fixed) vector.lerp(rest.fromArray(span.normal, i), fixed).normalize()
      normal.setXYZ(vertex, vector.x, vector.y, vector.z)
    }
  }
  position.needsUpdate = normal.needsUpdate = true
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
}

export function buildSculpt(joints: ReySculptJoints, level: SculptLevel): ReySculpt {
  const { pelvis, torso, head, boardAnchor, leftLeg, rightLeg, leftArm, rightArm } = joints
  const object = new T.Group()
  object.name = `rey-sculpt-${level}`
  const palette = makePalette(level)
  const attachedHead = level === 0
  const baseSlots = Object.entries(palette) as [Surface, T.MeshStandardMaterial][]
  const jawSlots: [Surface, T.MeshStandardMaterial][] = level === 2 ? []
    : (['jawBlend', 'jaw'] as const).map((surface): [Surface, T.MeshStandardMaterial] =>
      [surface, craftMaterial('trim', 0xffffff, { roughness: palette.skin.roughness })])
  // The existing throat gradient feathers the reflection into the cheeks.
  // Vary the source colour, keeping the shared showroom pipeline unchanged.
  const setCollarLight = (strength: number) => {
    for (let i = 0; i < jawSlots.length; i++) {
      jawSlots[i][1].emissive.copy(palette.cyan.color).multiplyScalar(strength * (i ? .16 : .055))
    }
  }
  const cream = new T.Color(0xffe4b8)
  const tintJaw = () => {
    const skin = palette.skin.color
    const luminance = .2126 * skin.r + .7152 * skin.g + .0722 * skin.b
    const amount = Math.min(.36, .025 + .68 * luminance)
    for (const [i, [, material]] of jawSlots.entries()) material.color.copy(skin).lerp(cream, amount * (i + 1) / 2)
  }
  tintJaw()
  // The head and middle mesh omit tread and limb ceramic. Put the
  // enamel in the ceramic slot to keep all sixteen packed indices stable.
  const faceSlots = jawSlots.length === 0 ? baseSlots : baseSlots.flatMap(slot =>
    slot[0] === 'tread' || slot[0] === 'enamel' ? []
      : slot[0] === 'ceramic' ? [['enamel', palette.enamel] as [Surface, T.MeshStandardMaterial]]
        : slot[0] === 'skin' ? [slot, ...jawSlots] : [slot])
  const bodySlots = level === 1 ? faceSlots : baseSlots
  const bodySurfaces = bodySlots.map(([surface]) => surface)
  const headSurfaces = faceSlots.map(([surface]) => surface)
  const material = mergedMaterial(bodySlots.map(([, source]) => source))
  const headMaterial = attachedHead ? mergedMaterial(faceSlots.map(([, source]) => source)) : undefined
  // Mark the authored materials so the opt-in follows the source through showroom pooling.
  if (headMaterial) headMaterial.userData.interpolatePackedColor = true
  if (level === 1) material.userData.interpolatePackedColor = true
  const bakedBoard = level === 2 && boardAnchor
  const mirrors = new Map<T.Object3D, T.Bone>()
  const bones: T.Bone[] = []
  const bodyParts: T.BufferGeometry[] = [], headParts: T.BufferGeometry[] = []
  const tunable: Record<Proportion, FormSpan[]> = { face: [], fingers: [], boots: [] }
  let bodyVertices = 0, headVertices = 0

  const updateBones = () => {
    for (const [source, bone] of mirrors) {
      if (source.matrixAutoUpdate) bone.matrix.compose(source.position, source.quaternion, source.scale)
      else bone.matrix.copy(source.matrix)
      bone.matrixWorldNeedsUpdate = true
    }
  }
  const addJoint = (joint: T.Group, parent: T.Group | null) => {
    const bone = new T.Bone()
    bone.matrixAutoUpdate = false
    mirrors.set(joint, bone)
    bones.push(bone)
    const owner = parent ? mirrors.get(parent)! : object
    owner.add(bone)
  }
  addJoint(pelvis, null)
  addJoint(torso, pelvis)
  for (const { hip, knee, ankle } of [leftLeg, rightLeg]) {
    addJoint(hip, pelvis)
    addJoint(knee, hip)
    addJoint(ankle, knee)
  }
  for (const { shoulder, elbow, wrist } of [leftArm, rightArm]) {
    addJoint(shoulder, torso)
    addJoint(elbow, shoulder)
    if (wrist && level !== 2) addJoint(wrist, elbow)
  }
  if (!attachedHead) addJoint(head, torso)
  if (bakedBoard) addJoint(bakedBoard, null)
  updateBones()
  object.updateMatrixWorld(true)

  const at = (joint: T.Group, proportion?: Proportion, anchor?: T.Matrix4, side?: -1 | 1): AddForm => {
    const bone = mirrors.get(joint)
    const index = bone ? bones.indexOf(bone) : -1
    const shin = proportion === 'boots' ? bones.indexOf(bone!.parent as T.Bone) : -1
    const surfaces = bone ? bodySurfaces : headSurfaces
    return (surface, geometry, localFrame = anchor, shade, held) => {
      geometry.clearGroups()
      const count = geometry.attributes.position.count
      const surfaceIds = new Float32Array(count).fill(surfaces.indexOf(surface))
      // The packed shaders resolve material channels at vertices and interpolate them across faces.
      if (shade) for (let i = 0; i < count; i++) surfaceIds[i] = surfaces.indexOf(shade(i))
      geometry.setAttribute('surfaceId', new T.Float32BufferAttribute(surfaceIds, 1))
      if (bone) {
        const indices = new Uint16Array(count * 4)
        const weights = new Float32Array(count * 4)
        for (let i = 0; i < count; i++) {
          indices[4 * i] = index
          // Bend through the instep, leaving the tread rigid and the upper band on the shin.
          const flex = shin < 0 ? 0 : T.MathUtils.smoothstep(geometry.attributes.position.getY(i), -.077, .088)
          if (flex) indices[4 * i + 1] = shin
          weights[4 * i] = 1 - flex
          weights[4 * i + 1] = flex
        }
        geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(indices, 4))
        geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
        geometry.applyMatrix4(bone.matrixWorld)
        held?.applyMatrix4(bone.matrixWorld)
      }
      if (proportion && localFrame) {
        const frame = bone ? new T.Matrix4().multiplyMatrices(bone.matrixWorld, localFrame) : localFrame
        tunable[proportion].push({
          offset: bone ? bodyVertices : headVertices,
          count,
          frame,
          inverse: frame.clone().invert(),
          held: held && { position: held.attributes.position.array, normal: held.attributes.normal.array },
          side,
        })
      }
      held?.dispose()
      if (bone) {
        bodyParts.push(geometry)
        bodyVertices += count
      } else {
        headParts.push(geometry)
        headVertices += count
      }
    }
  }
  // Board and head sit at opposite ends of the index buffer so both can be toggled in one draw.
  if (bakedBoard) farBoard(at(bakedBoard))
  const boardIndices = bodyParts[0]?.index?.count ?? 0
  pelvisForms(at(pelvis), level)
  const addTorso = at(torso)
  torsoForms((surface, geometry, ...args) => {
    // The innermost ring of the lens ends at its centre. Sample it before skinning
    // moves the vertices into bind space, so a new breastplate moves the lamp too.
    if (surface === 'core' && level === 0 && joints.chestLight) {
      const vertices = geometry.getAttribute('position')
      joints.chestLight.position.fromBufferAttribute(vertices, vertices.count - 1)
    }
    addTorso(surface, geometry, ...args)
  }, level)
  if (level === 2) {
    farCape(at(torso))
    farTail(at(pelvis))
  }
  const soleFrame = new T.Matrix4().makeTranslation(0, REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z)
  for (const [i, { hip, knee, ankle }] of [leftLeg, rightLeg].entries()) {
    limbForms(at(hip), level, 'thigh')
    limbForms(at(knee), level, 'shin', ankle.position.y)
    bootForms(at(ankle, 'boots', soleFrame), level, i === 0 ? -1 : 1)
  }
  for (const [i, { shoulder, elbow, wrist }] of [leftArm, rightArm].entries()) {
    const side = i === 0 ? -1 : 1
    limbForms(at(shoulder), level, 'upperArm')
    limbForms(at(elbow), level, 'forearm')
    const forearm = at(elbow, 'fingers', undefined, side)
    if (!wrist || level === 2) handForms(forearm, level, side)
    else {
      // The authored forms use the elbow as their origin. Keep the sleeve on
      // the forearm while the palm and all three pads turn about the cuff.
      const hand = at(wrist, 'fingers', undefined, side)
      const local = new T.Matrix4().makeTranslation(0, -wrist.position.y, 0)
      handForms((surface, geometry, frame, shade, held) => {
        if (surface === 'ceramic') forearm(surface, geometry, frame, shade)
        else hand(surface, geometry.applyMatrix4(local), frame?.premultiply(local), shade, held?.applyMatrix4(local))
      }, level, side)
    }
  }
  const bodyIndices = bodyParts.reduce((total, part) => total + part.index!.count, 0)
  const eyes = attachedHead ? new ReyEyes(() => headVertices) : undefined
  headForms(at(head, 'face', new T.Matrix4()), level, eyes)
  const shadow: number[] | undefined = attachedHead ? [] : undefined
  const bodyGeometry = pack(bodyParts, shadow)
  const fullIndices = bodyGeometry.index!.count
  const body = new T.SkinnedMesh(bodyGeometry, material)
  if (shadow) useShadowRange(body, shadow)
  const skeleton = new T.Skeleton(bones)
  body.bind(skeleton, new T.Matrix4())
  // Cover the full joint reach without recomputing skinned bounds each frame.
  body.boundingSphere = new T.Sphere(new T.Vector3(), 1.55)
  body.castShadow = true
  body.receiveShadow = true
  body.name = 'rey-sculpt-body'
  object.add(body)

  const headShadow: number[] = []
  const headMesh = headMaterial ? new T.Mesh(pack(headParts, headShadow), headMaterial) : undefined
  if (headMesh) {
    useShadowRange(headMesh, headShadow)
    headMesh.name = 'rey-sculpt-head'
    headMesh.castShadow = true
    headMesh.receiveShadow = true
    head.add(headMesh)
  }

  const colour = new T.Color(), ivory = new T.Color(0xf2e5cf), ceramicTint = new T.Color(0xaebfd0)
  // The breastplate has a warm pearl finish, still tinted by custom paint.
  const champagne = new T.Color(0xffdabb)
  const setColors = (bodyHex: string, skinHex: string, trim?: string) => {
    palette.ceramic.color.copy(colour.set(bodyHex)).lerp(ivory, .1)
    palette.enamel.color.copy(palette.ceramic.color).multiply(champagne)
    // Keep the knitted pressure layer dark even with the factory ivory paint.
    palette.suit.color.set(0x273443).lerp(colour, .014)
    if (level === 2) palette.shell.color.copy(colour).lerp(ivory, .2)
    else palette.shell.color.copy(palette.ceramic.color).multiply(ceramicTint)
    palette.skin.color.set(skinHex)
    tintJaw()
    palette.mouth.color.copy(palette.skin.color).multiplyScalar(.21)
    if (trim !== undefined) palette.metal.color.copy(colour.set(trim)).lerp(ivory, .10)
  }
  const scale = new T.Vector3()
  let faceDepth = 1, fingerLength = 1, bootSize = 1, handGrip = 0, handGripRight = 0, heldPose = false, supportPose = 0
  const update = (boardBlend = 0, blink = 0, gaze = 0, grip = 0, elevation = 0, gripRight = grip, holding = false, supportGrip = 0) => {
    updateBones()
    if (faceDepth !== reyFaceDepth.value) {
      faceDepth = reyFaceDepth.value
      applyProportion(headMesh?.geometry ?? bodyGeometry, tunable.face, scale.set(1, 1, faceDepth))
    }
    if (headMesh) eyes?.update(headMesh.geometry, blink, gaze, faceDepth, elevation)
    if ((fingerLength !== reyFingerLength.value || grip !== handGrip || gripRight !== handGripRight || holding !== heldPose || supportGrip !== supportPose) && tunable.fingers.length) {
      handGrip = grip
      handGripRight = gripRight
      heldPose = holding
      supportPose = supportGrip
      fingerLength = reyFingerLength.value
      applyProportion(bodyGeometry, tunable.fingers, scale.set(1, fingerLength, 1), false, handGrip, handGripRight, holding, supportGrip)
    }
    if (bootSize !== reyBootSize.value) {
      bootSize = reyBootSize.value
      // The tread grows in its own plane. Sole height and cuff height stay at their authored positions.
      applyProportion(bodyGeometry, tunable.boots, scale.set(bootSize, 1, bootSize), true)
    }
    if (!attachedHead) {
      const start = boardBlend >= .5 ? 0 : boardIndices
      bodyGeometry.setDrawRange(start, (head.visible ? fullIndices : bodyIndices) - start)
    }
  }
  update()
  let disposed = false
  return {
    object, update, setColors, setCollarLight,
    setFlashlight(strength) {
      palette.core.emissive.copy(palette.core.color).multiplyScalar(strength)
    },
    setVisible(visible) {
      object.visible = visible
      if (headMesh) headMesh.visible = visible
    },
    dispose() {
      if (disposed) return
      disposed = true
      object.removeFromParent()
      headMesh?.removeFromParent()
      headMesh?.geometry.dispose()
      bodyGeometry.dispose()
      skeleton.dispose()
      material.dispose()
      headMaterial?.dispose()
      for (const [, source] of [...baseSlots, ...jawSlots]) source.dispose()
      retire(object)
      if (headMesh) retire(headMesh)
    },
  }
}
