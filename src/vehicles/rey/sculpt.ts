import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import type { EyePose } from './eyes'
import { GECKO_COLOURS } from '../drivers/GeckoDriver'
import { craftMaterial } from '../omega/craftKit'
import { mergedMaterial } from '../skins/mergeStatic'
import { tailor } from './tailoring'
import { reyBootSize, reyClothValue, reyFaceDepth, reyFingerLength } from './params'
import { capeColor } from './drape'
import { suit, faceWeights, limbWeights, spineWeights } from './skin'
import type { ReySkeleton } from './skeleton'
import { chest, bootForms, farBoard, farCape, farTail, headForms, limbForms, pelvisForms, torsoForms,
  REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z, type AddForm, type SculptLevel, type Surface } from './sculptForms'

export { REY_SCULPT_SOLE_Y } from './sculptForms'

export interface ReySculpt {
  /** Mount at identity under the same rig root as pelvis. The near head mounts under joints.head. */
  readonly object: T.Group
  /** Copies joint matrices after animation. Call for the active LOD and when switching to a new one. */
  update(boardBlend?: number, eyes?: EyePose, breath?: number): void
  /** Sets visibility of both the body and any separately mounted head. */
  setVisible(visible: boolean): void
  setColors(body: string, accent: string, trim?: string): void
  /** Release after removing showroom bindings. Removes the separately mounted head, too. */
  dispose(): void
}

function makePalette(level: SculptLevel): Record<Exclude<Surface, 'jaw' | 'jawBlend'>, T.MeshStandardMaterial> {
  const lamp = (hex: number, intensity: number) => craftMaterial('lamp', hex, { glow: hex, glowStrength: intensity })
  const eyeRoughness = level === 2 ? .21 : .14
  return {
    ceramic: craftMaterial('trim', 0xf2e5cf, { roughness: .34, metalness: .14 }),
    suit: craftMaterial('trim', 0x927a67, { roughness: .88 }),
    // Both articulated tiers share the shell finish. The far cape uses this slot for linen.
    shell: level === 2 ? craftMaterial('trim', 0x723c2b, { roughness: .89 })
      : craftMaterial('trim', 0xe5d4bc, { roughness: .38, metalness: .12 }),
    metal: craftMaterial('trim', 0xb1a89a, { roughness: .39, metalness: .48 }),
    tread: craftMaterial('trim', 0x53493f, { roughness: .83 }),
    gold: level !== 2 ? craftMaterial('trim', 0xb59a79, { roughness: .49, metalness: .30 })
      : craftMaterial('trim', 0xb77b36, { roughness: .36, metalness: .63 }),
    amber: lamp(0xffac31, 1.85),
    core: lamp(0xe98412, 1.08),
    cyan: lamp(0x68dfff, 1.75),
    skin: craftMaterial('trim', GECKO_COLOURS.skin, { roughness: .62 }),
    mouth: craftMaterial('trim', 0x6a2e10, { roughness: .57 }),
    sclera: craftMaterial('trim', 0xffefd7, { roughness: level === 2 ? .21 : .16 }),
    iris: craftMaterial('trim', level === 2 ? 0x2165e8 : 0x3f92f7, { roughness: eyeRoughness, metalness: .12 }),
    irisRim: craftMaterial('trim', 0x132d75, { roughness: level === 2 ? .29 : eyeRoughness }),
    pupil: craftMaterial('trim', 0x060e22, { roughness: level === 2 ? .13 : .10 }),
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
      if (part.userData.reySuit) {
        for (const i of part.index!.array) shadow.push(offset + i)
      } else if (sides) {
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
  frame: T.Matrix4
  inverse: T.Matrix4
}

/** Update only affected vertices in the existing draw, using the neutral form on every edit. */
function applyProportion(geometry: T.BufferGeometry, spans: FormSpan[], scale: T.Vector3, followFoot = false, followFace = false): void {
  const { position, normal } = geometry.attributes
  const stretch = new T.Matrix4().makeScale(scale.x, scale.y, scale.z)
  const transform = new T.Matrix4()
  const normalTransform = new T.Matrix3()
  const vector = new T.Vector3()
  const rest = new T.Vector3()
  for (const span of spans) {
    // Most of a crowd never needs a second copy of the neutral geometry.
    // The spans are disjoint, so each can capture its original on first use.
    const start = span.offset * 3, end = start + span.count * 3
    span.position ??= new Float32Array(position.array.subarray(start, end))
    span.normal ??= new Float32Array(normal.array.subarray(start, end))
    if (scale.x === 1 && scale.y === 1 && scale.z === 1) {
      position.array.set(span.position, span.offset * 3)
      normal.array.set(span.normal, span.offset * 3)
      continue
    }
    transform.copy(span.frame).multiply(stretch).multiply(span.inverse)
    normalTransform.getNormalMatrix(transform)
    for (let i = 0; i < span.position.length; i += 3) {
      const vertex = span.offset + i / 3
      // Boot sizing fades out with the ankle influence. The opening belongs to the shin.
      const fixed = followFoot ? geometry.attributes.skinWeight.getY(vertex)
        : followFace ? 1 - T.MathUtils.smoothstep(span.position[i + 1] - span.frame.elements[13], 0, .13) : 0
      vector.fromArray(span.position, i).applyMatrix4(transform)
      if (fixed) vector.lerp(rest.fromArray(span.position, i), fixed)
      position.setXYZ(vertex, vector.x, vector.y, vector.z)
      vector.fromArray(span.normal, i).applyNormalMatrix(normalTransform)
      if (fixed) vector.lerp(rest.fromArray(span.normal, i), fixed).normalize()
      normal.setXYZ(vertex, vector.x, vector.y, vector.z)
    }
  }
  position.needsUpdate = normal.needsUpdate = true
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
}

export function buildSculpt(joints: ReySkeleton, level: SculptLevel): ReySculpt {
  const { pelvis, torso, head, boardAnchor, leftLeg, rightLeg, leftArm, rightArm } = joints
  const object = new T.Group()
  object.name = `rey-sculpt-${level}`
  const palette = makePalette(level)
  const attachedHead = level === 0
  const baseSlots = Object.entries(palette) as [Surface, T.MeshStandardMaterial][]
  const jawSlots: [Surface, T.MeshStandardMaterial][] = level === 2 ? []
    : (['jawBlend', 'jaw'] as const).map((surface): [Surface, T.MeshStandardMaterial] =>
      [surface, craftMaterial('trim', 0xffffff, { roughness: palette.skin.roughness })])
  const cream = new T.Color(0xffe4b8)
  const tintJaw = () => {
    const skin = palette.skin.color
    const luminance = .2126 * skin.r + .7152 * skin.g + .0722 * skin.b
    const amount = Math.min(.44, .025 + .99 * luminance)
    for (const [i, [, material]] of jawSlots.entries()) material.color.copy(skin).lerp(cream, amount * (i + 1) / 2)
  }
  tintJaw()
  // The head and middle boots never select tread. Reuse that slot for the
  // feather color, with contiguous skin/jaw IDs and equal wet darkening.
  const faceSlots = jawSlots.length === 0 ? baseSlots : baseSlots.flatMap(slot =>
    slot[0] === 'tread' ? [] : slot[0] === 'skin' ? [slot, ...jawSlots] : [slot])
  const bodySlots = level === 1 ? faceSlots : baseSlots
  const bodySurfaces = bodySlots.map(([surface]) => surface)
  const headSurfaces = faceSlots.map(([surface]) => surface)
  const material = mergedMaterial(bodySlots.map(([, source]) => source))
  const headMaterial = attachedHead ? mergedMaterial(faceSlots.map(([, source]) => source)) : undefined
  // Mark the authored materials so the opt-in follows the source through showroom pooling.
  // Rey's face is lit as it is painted in the headlights, where the ground's lift turned the eyes grey (#1065). The
  // body near by and Rey far off share their shader with the vehicles and keep it.
  const face = headMaterial ?? (level === 1 ? material : undefined)
  if (face) face.userData.interpolatePackedColor = face.userData.lampsAsPainted = true
  const bakedBoard = level === 2 && boardAnchor
  const { skeleton } = joints
  const { bones } = skeleton
  const bodyParts: T.BufferGeometry[] = [], headParts: T.BufferGeometry[] = []
  const tunable: Record<Proportion, FormSpan[]> = { face: [], fingers: [], boots: [] }
  let bodyVertices = 0, headVertices = 0

  const core = suit(joints, level, chest)
  const at = (joint: T.Bone, proportion?: Proportion, anchor?: T.Matrix4): AddForm => {
    const separate = attachedHead && joint === head
    const surfaces = separate ? headSurfaces : bodySurfaces
    const index = bones.indexOf(joint)
    const shin = bones.indexOf(joint.parent as T.Bone)
    const arm = joint === leftArm.elbow ? leftArm : rightArm
    const leg = joint === leftLeg.ankle ? leftLeg : rightLeg
    return (surface, geometry, localFrame = anchor, shade) => {
      geometry.clearGroups()
      const count = geometry.attributes.position.count
      const surfaceIds = new Float32Array(count).fill(surfaces.indexOf(surface))
      // The packed shaders resolve material channels at vertices and interpolate them across faces.
      if (shade) for (let i = 0; i < count; i++) surfaceIds[i] = surfaces.indexOf(shade(i))
      geometry.setAttribute('surfaceId', new T.Float32BufferAttribute(surfaceIds, 1))
      const indices = new Uint16Array(count * 4)
      const weights = new Float32Array(count * 4)
      const pos = geometry.attributes.position
      for (let i = 0; i < count; i++) {
        const y = pos.getY(i), z = pos.getZ(i)
        const k = i * 4
        indices[k] = index
        weights[k] = 1
        if (proportion === 'boots') {
          // Keep the shin in slot two for live boot sizing. The toe rolls only in swing.
          const flex = T.MathUtils.smoothstep(y, -.077, .088)
          const toe = (1 - flex) * T.MathUtils.smoothstep(-z, .063, .122)
          indices[k + 1] = shin
          indices[k + 2] = bones.indexOf(leg.toes)
          weights[k] = 1 - flex - toe
          weights[k + 1] = flex
          weights[k + 2] = toe
          continue
        }
        let blend: [T.Bone, number][] | undefined
        if (geometry === core.g) blend = core.weights[i]
        else if (joint === head) blend = faceWeights(joints, y, z)
        else if (joint === torso && geometry.userData.reyCape !== true) blend = spineWeights(joints, y)
        else if (joint === pelvis && level === 2) {
          const chain = joints.tail.bones
          const f = T.MathUtils.clamp(Math.floor(i / geometry.userData.reyRingSize) - .5, 0, chain.length - 1)
          const t = f - Math.floor(f)
          blend = [[chain[Math.floor(f)], 1 - t], [chain[Math.ceil(f)], t]]
        }
        else if (joint === pelvis && level === 0) blend = spineWeights(joints, y - .08)
        else if (joint === leftArm.shoulder || joint === rightArm.shoulder) {
          const a = joint === leftArm.shoulder ? leftArm : rightArm
          blend = limbWeights(y, a.elbow, joint, a.clavicle, -.26, .05)
        } else if (joint === leftArm.elbow || joint === rightArm.elbow) {
          const wrist = T.MathUtils.smoothstep(-y, .192, .267)
          blend = [[joint, 1 - wrist], [arm.wrist, wrist]]
        } else if (joint === leftLeg.hip || joint === rightLeg.hip) {
          blend = limbWeights(y, joint === leftLeg.hip ? leftLeg.knee : rightLeg.knee, joint, pelvis, -.38, .069)
        } else if (joint === leftLeg.knee || joint === rightLeg.knee) {
          const upper = T.MathUtils.smoothstep(y, -.069, .069)
          blend = [[joint, 1 - upper], [joint.parent as T.Bone, upper]]
        }
        blend?.forEach(([bone, weight], j) => {
          indices[k + j] = bones.indexOf(bone)
          weights[k + j] = weight
        })
      }
      geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(indices, 4))
      geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
      if (!separate) geometry.applyMatrix4(joint.matrixWorld)
      if (proportion && localFrame) {
        const frame = separate ? localFrame : new T.Matrix4().multiplyMatrices(joint.matrixWorld, localFrame)
        tunable[proportion].push({
          offset: separate ? headVertices : bodyVertices,
          count,
          frame,
          inverse: frame.clone().invert(),
        })
      }
      if (!separate) {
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
  for (const finger of core.fingers) {
    const frame = new T.Matrix4().multiplyMatrices(torso.matrixWorld, finger.frame)
    tunable.fingers.push({ offset: bodyVertices + finger.offset, count: finger.count, frame, inverse: frame.clone().invert() })
  }
  at(torso)('suit', core.g, undefined, i => core.surfaces[i])
  pelvisForms(at(pelvis), level)
  torsoForms(at(torso), level)
  if (level === 2) {
    farCape(at(torso))
    farTail(at(pelvis))
  }
  const soleFrame = new T.Matrix4().makeTranslation(0, REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z)
  for (const { hip, knee, ankle } of [leftLeg, rightLeg]) {
    limbForms(at(hip), level, 'thigh')
    limbForms(at(knee), level, 'shin', ankle.position.y)
    bootForms(at(ankle, 'boots', soleFrame), level)
  }
  for (const { shoulder, elbow } of [leftArm, rightArm]) {
    limbForms(at(shoulder), level, 'upperArm')
    limbForms(at(elbow), level, 'forearm')
  }
  const bodyIndices = bodyParts.reduce((total, part) => total + part.index!.count, 0)
  const eyes = headForms(at(head, 'face', new T.Matrix4()), level, () => headVertices)
  const shadow: number[] | undefined = attachedHead ? [] : undefined
  const folds = attachedHead ? tailor(bodyParts, core.cuts, bodySurfaces.indexOf('suit'),
    bodySurfaces.indexOf('gold'), material, joints) : undefined
  const bodyGeometry = pack(bodyParts, shadow)
  const fullIndices = bodyGeometry.index!.count
  const body = new T.SkinnedMesh(bodyGeometry, material)
  if (shadow) useShadowRange(body, shadow)
  body.bind(skeleton, new T.Matrix4())
  // Cover the full joint reach without recomputing skinned bounds each frame.
  body.boundingSphere = new T.Sphere(new T.Vector3(), 1.55)
  body.castShadow = true
  body.receiveShadow = true
  body.name = 'rey-sculpt-body'
  object.add(body)

  const headShadow: number[] = []
  const headMesh = headMaterial ? new T.SkinnedMesh(pack(headParts, headShadow), headMaterial) : undefined
  if (headMesh) {
    headMesh.bind(skeleton, head.matrixWorld)
    headMesh.boundingSphere = new T.Sphere(new T.Vector3(0, .16, 0), .42)
    useShadowRange(headMesh, headShadow)
    headMesh.name = 'rey-sculpt-head'
    eyes?.bind(headMesh.geometry, joints)
    eyes?.update(headMesh.geometry, undefined, 1)
    headMesh.castShadow = true
    headMesh.receiveShadow = true
    head.add(headMesh)
  }

  const colour = new T.Color(), ivory = new T.Color(0xf2e5cf), ceramicTint = new T.Color(0xf3ecdf)
  const suitTint = new T.Color(0x9b887a)
  const setColors = (bodyHex: string, accent: string, trim?: string) => {
    palette.ceramic.color.copy(colour.set(bodyHex)).lerp(ivory, .1)
    palette.suit.color.copy(colour).multiply(suitTint).multiplyScalar(reyClothValue.value)
    if (level === 2) palette.shell.color.copy(capeColor(bodyHex))
    else palette.shell.color.copy(palette.ceramic.color).multiply(ceramicTint)
    palette.skin.color.set(accent)
    tintJaw()
    palette.mouth.color.copy(palette.skin.color).multiplyScalar(.21)
    if (trim !== undefined) palette.metal.color.copy(colour.set(trim)).lerp(ivory, .10)
  }
  const scale = new T.Vector3()
  let faceDepth = 1, fingerLength = 1, bootSize = 1
  const update = (boardBlend = 0, pose?: EyePose, breath = 0) => {
    folds?.(body, breath)
    if (faceDepth !== reyFaceDepth.value) {
      faceDepth = reyFaceDepth.value
      applyProportion(headMesh?.geometry ?? bodyGeometry, tunable.face, scale.set(1, 1, faceDepth), false, true)
    }
    if (headMesh) eyes?.update(headMesh.geometry, pose, faceDepth)
    if (fingerLength !== reyFingerLength.value && tunable.fingers.length) {
      fingerLength = reyFingerLength.value
      applyProportion(bodyGeometry, tunable.fingers, scale.set(1, fingerLength, 1))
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
    object, update, setColors,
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
      material.dispose()
      headMaterial?.dispose()
      for (const [, source] of [...baseSlots, ...jawSlots]) source.dispose()
      retire(object)
      if (headMesh) retire(headMesh)
    },
  }
}
