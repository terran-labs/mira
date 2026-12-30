import * as T from 'three/webgpu'
import {
  attribute, diffuseColor, dot, float, normalView, normalWorld, positionGeometry, positionView,
  positionViewDirection, sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl'
import { nearestImage } from '../../../../../shared/wrap'
import { faunaRange } from '../../../../../shared/faunaParams'
import { retire } from '../../../../core/retire'
import type { SliceStep } from '../../../../core/sliced'
import { animalOutput } from '../../../../fx/post/animalHistory'
import { lampsAsPainted } from '../../../../vehicles/effects/lampDarkGround'
import { applyCurve, overHorizon } from '../../../curve'
import { lodDitherKeep, lodFadeValue } from '../../../lod/lodFadeNode'
import { LodField, registerLodKind } from '../../../lod/lodTransitions'
import { nightVisNode } from '../../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import { polarForm, polarFormSteps, type PolarRig, type Species } from './forms'
import type { Swimmer } from './motion'

const lamp = () => uniform(new T.Color(1,.236,.043))
const CLOSE = 3
const levels = registerLodKind({
  id: 'glacial.smallLife', levels: ['near','middle','far'], transition: 'dither', shadow: 'none',
  reaches: () => [3, Math.max(3.5, Math.min(7, 5.2*faunaRange.value))],
})

/** A wet scale reflects a narrow image of the lamps. Keep that highlight
 * directional and limit the diffuse return, even at the centre of the beam. */
class SwimmerLighting extends T.PhysicalLightingModel {
  constructor(private readonly cod: T.Node<'bool'>) { super() }

  override direct(input: Parameters<T.PhysicalLightingModel['direct']>[0], builder: T.NodeBuilder) {
    const source = input as typeof input & { lightNode?: { light?: { isSpotLight?: boolean } } }
    if (!source.lightNode?.light?.isSpotLight) return super.direct(input,builder)
    // Three types both light inputs as generic nodes, but a spot always
    // supplies RGB and a view-space direction.
    const incident = input.lightColor as T.Node<'vec3'>
    const peak = incident.r.max(incident.g).max(incident.b)
    const half = positionViewDirection.add(input.lightDirection as T.Node<'vec3'>).normalize()
    const flash = normalView.dot(half).clamp().pow(32)
    const returnScale = flash.mul(2.35).add(1).div(peak.mul(.72).add(1))
    super.direct({...input, lightColor:this.cod.select(incident.mul(returnScale),incident)},builder)
  }

  override indirect(builder: T.NodeBuilder) {
    super.indirect(builder)
    // Dim light scattered down from the lead still catches the upper flank
    // on the mobile profile, where the headlight is a pool on the ground.
    const { indirectDiffuse } = (builder as unknown as {
      context: { reflectedLight: { indirectDiffuse: T.Node<'vec3'> } }
    }).context.reflectedLight
    const sky = smoothstep(-.48,.56,normalWorld.y).mul(nightVisNode)
    const flank = diffuseColor.rgb.mul(vec3(.055,.088,.118)).mul(sky)
    indirectDiffuse.addAssign(this.cod.select(flank,vec3(0)))
  }
}

export function swimmerMaterial(species: Species, glass: boolean, strength = lamp()) {
  const m = new T.MeshStandardNodeMaterial({ vertexColors:true, transparent:glass, depthWrite:!glass,
    side:glass ? T.FrontSide : T.DoubleSide })
  m.name = glass ? 'Sea angel mantle' : species === 'angel' ? 'Sea angel core' : 'Silver cod scales'
  lampsAsPainted(m)
  m.maskNode = lodDitherKeep(attribute<'float'>('lodFade','float'))
  const p = positionGeometry
  const facing = dot(normalView,positionViewDirection).abs()
  if (glass) {
    m.userData.ownNightLook = true
    const rim = float(1).sub(facing).pow(1.3)
    const rib = p.y.add(p.x.abs().mul(.14)).mul(38)
    const clear = smoothstep(.45,2.8,rib.fwidth()).oneMinus()
    const fibre = smoothstep(.52,1,sin(rib)).mul(clear)
    m.opacityNode = uv().y.add(rim.mul(.53)).add(fibre.mul(.084)).min(.85)
    m.roughnessNode = fibre.mul(.16).add(.27)
    // Light scattered by the clear tissue around the core. The wing tips
    // and the tail are outside its reach, leaving just the sky on the rim.
    const tissue = p.sub(vec3(0,1.55,.17)).mul(vec3(.156,.142,.25))
    const warmth = smoothstep(.035,1,dot(tissue,tissue)).oneMinus()
    const sky = smoothstep(-.55,.65,normalWorld.y).mul(rim)
    m.emissiveNode = vec3(.32,.096,.025).mul(warmth)
      .add(vec3(.014,.047,.071).mul(sky)).mul(nightVisNode)
  } else {
    m.outputNode = animalOutput
    m.roughnessNode = uv().y
    // Both opaque draws use the same attributes and pipeline. Select the species per draw
    // so the two skeletons keep their own uniforms without compiling the water graph twice.
    const cod = uniform(species === 'cod' ? 1 : 0).greaterThan(.5)
    m.metalness = species === 'cod' ? .32 : 0
    m.setupLightingModel = () => new SwimmerLighting(cod)

    // The mass rolls into shade at its edges. Once it occupies only
    // a few pixels, preserve the amber point seen from the chase camera.
    const distant = smoothstep(5,11,positionView.length())
    const centre = smoothstep(.04,.92,facing).mul(.88).add(.12)
    const core = centre.mul(1.18).mul(distant.oneMinus()).add(distant.mul(2.45))
    const throat = smoothstep(2.1,6.8,p.y).oneMinus().mul(.105)
    const light = uv().x.mul(core).add(uv().x.oneMinus().mul(throat))
    const amber = strength.mul(light.mul(nightVisNode).add(uv().x.mul(.22)))
    m.emissiveNode = cod.select(vec3(0),amber)

    // Tiny broken rows on the back, filtered out when a speckle is
    // narrower than a pixel. These coordinates follow the bending skin.
    const x = p.x.mul(9.9).add(p.z.mul(2.3)), y = p.z.mul(12.7).add(p.y.mul(10.5))
    const dots = sin(x.add(sin(y))).mul(sin(y.add(sin(x.mul(.61)))))
    const ink = smoothstep(.51,.9,dots).mul(smoothstep(1,4,x.fwidth().max(y.fwidth())).oneMinus())
    m.colorNode = cod.select(vec3(1).mul(ink.mul(uv().x).mul(.63).oneMinus()),vec3(1))
  }
  applyCurve(m)
  return m
}

type Slot = { start:number; count:number; indices: Uint16Array; bones: ArrayLike<number>; owner:number; fade:number }

type PackedPiece = {
  geo: T.BufferGeometry
  add(tier: number, member: number, weight: number): void
  commit(): boolean
  triangles: number[]
}

/** All three distances share one draw and skeleton. Each distance has a fixed
 * set of vertex slots. Change only the index list when the membership changes,
 * and only the fading vertices while two outlines trade pixels. */
function* packSteps(forms: T.BufferGeometry[], count: number, stride: number): Generator<SliceStep, PackedPiece> {
  const geo = new T.BufferGeometry()
  const capacities = [CLOSE,count,count]
  const total = forms.reduce((n,g,i) => n+g.attributes.position.count*capacities[i],0)
  const indices = forms.reduce((n,g,i) => n+g.index!.count*capacities[i],0)
  const index = new T.BufferAttribute(new Uint16Array(indices),1).setUsage(T.StreamDrawUsage)
  geo.setIndex(index)
  for (const [key, attr] of Object.entries(forms[0].attributes)) {
    const ArrayType = key === 'skinIndex' ? Uint16Array : Float32Array
    const array = new ArrayType(total*attr.itemSize)
    let at = 0
    forms.forEach((form,tier) => {
      const src = form.attributes[key].array
      for (let j = 0; j < capacities[tier]; j++) {
        array.set(src,at)
        at += src.length
      }
    })
    geo.setAttribute(key,new T.BufferAttribute(array,attr.itemSize))
    yield
  }
  const skin = geo.getAttribute('skinIndex') as T.BufferAttribute
  skin.setUsage(T.StreamDrawUsage)
  const fade = new T.BufferAttribute(new Float32Array(total).fill(1),1).setUsage(T.StreamDrawUsage)
  geo.setAttribute('lodFade',fade)
  let start = 0
  const slots: Slot[][] = []
  for (let tier = 0; tier < forms.length; tier++) {
    const form = forms[tier], tierSlots: Slot[] = []
    for (let j = 0; j < capacities[tier]; j++) {
      const slot = {start, count:form.attributes.position.count, indices:Uint16Array.from(form.index!.array, i => start+i),
        bones:form.attributes.skinIndex.array, owner:-1, fade:1}
      start += slot.count
      tierSlots.push(slot)
      if (j % 8 === 7) yield
    }
    slots.push(tierSlots)
  }
  let dirty = true, previous = -1, length = 0
  const used = [0,0,0]
  function add(tier: number, member: number, weight: number) {
    const slot = slots[tier][used[tier]++]
    if (slot.owner !== member) {
      slot.owner = member
      const at = slot.start*4
      for (let j = 0; j < slot.bones.length; j++) skin.array[at+j] = slot.bones[j]+member*stride
      skin.needsUpdate = true
    }
    if (slot.fade !== weight) {
      slot.fade = weight
      fade.array.fill(weight,slot.start,slot.start+slot.count)
      fade.needsUpdate = true
    }
    length += slot.indices.length
  }
  const prior = [-1,-1,-1]
  function commit() {
    if (previous !== length || prior[0] !== used[0] || prior[1] !== used[1]) dirty = true
    if (dirty) {
      let offset = 0
      for (let k = 0; k < 3; k++) {
        for (let i = 0; i < used[k]; i++) {
          const section = slots[k][i].indices
          index.array.set(section,offset)
          offset += section.length
        }
        prior[k] = used[k]
      }
      index.needsUpdate = true
      geo.setDrawRange(0,length)
      previous = length
      dirty = false
    }
    used.fill(0)
    length = 0
    return previous > 0
  }
  // A real triangle lets the covered pass upload the complete buffer when out of range.
  add(2,0,1)
  commit()
  const triangles = forms.map((g,tier)=>g.index!.count*capacities[tier]/3)
  return { geo, add, commit, triangles }
}

function meshFor(geometry: T.BufferGeometry, material: T.MeshStandardNodeMaterial, skeleton: T.Skeleton, name: string) {
  const mesh = new T.SkinnedMesh(geometry,material)
  mesh.name = name
  mesh.userData.articulatedFauna = true
  mesh.bindMode = T.DetachedBindMode
  mesh.bind(skeleton,new T.Matrix4())
  mesh.matrixWorldAutoUpdate = mesh.matrixAutoUpdate = mesh.frustumCulled = mesh.visible = false
  if (material.transparent) registerAcrossWater(mesh,'below')
  return mesh
}

// A single triangle with the final layout lets the renderer prepare its
// pipelines while the real skins are still on the late job.
function standIn() {
  const g = new T.BufferGeometry()
  g.setIndex([0,1,2])
  g.setAttribute('position',new T.Float32BufferAttribute([0,0,0, .001,0,0, 0,.001,0],3))
  g.computeVertexNormals()
  g.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(9),3))
  g.setAttribute('uv',new T.Float32BufferAttribute(new Float32Array(6),2))
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Uint16Array(12),4))
  g.setAttribute('skinWeight',new T.Float32BufferAttribute([1,0,0,0, 1,0,0,0, 1,0,0,0],4))
  g.setAttribute('lodFade',new T.Float32BufferAttribute([1,1,1],1))
  return g
}

/** Metres within which they are drawn, before the animals' own range setting. */
export const POLAR_SEEN = 48

type SwimRig = Omit<PolarRig, 'pose'> & { pose(phase: number, turn: number, act: number): void }
interface SwimSkin {
  form(level?: number): SwimRig
  formSteps?(level?: number): Generator<SliceStep, SwimRig>
  name: string
  centimetres: number
  levels: typeof levels
  glass: boolean
}

type Pose = Omit<Swimmer,'offset'> & { act?: number }

/** One palette per group. A glass animal has a second pass over the same bones. */
export class SwimDraw {
  readonly lamp = lamp()
  private readonly skin: SwimSkin
  readonly meshes: T.SkinnedMesh<T.BufferGeometry,T.MeshStandardNodeMaterial>[] = []
  private readonly rigs: SwimRig[] = []
  private readonly skeleton: T.Skeleton
  private readonly field: LodField
  private readonly pieces: PackedPiece[] = []
  private readonly distances: Float32Array
  private readonly order: number[]
  private readonly close: Uint8Array

  private readonly count: number
  private readonly group: T.Group

  constructor(skin: SwimSkin, count: number, group: T.Group) {
    this.skin = skin
    this.count = count
    this.group = group
    this.field = new LodField(skin.levels,count)
    this.order = Array.from({length:count},(_,i) => i)
    this.distances = new Float32Array(count)
    this.close = new Uint8Array(count)
    const example = skin.form()
    const filler = new T.Bone()
    this.skeleton = new T.Skeleton(Array<T.Bone>(count*example.bones.length).fill(filler))
    const { name } = skin
    for (const glass of skin.glass ? [false,true] : [false]) {
      const material = swimmerMaterial(skin.glass ? 'angel' : 'cod',glass,this.lamp)
      if (skin.levels !== levels) material.name = glass ? name+' glass' : name
      const mesh = meshFor(standIn(),material,this.skeleton,glass ? name+' glass' : name)
      this.meshes.push(mesh)
      group.add(mesh)
    }
  }

  *build(): Generator<SliceStep,void> {
    const shapes: SwimRig[] = []
    try {
      for (let l = 0; l < 3; l++) {
        shapes.push(this.skin.formSteps ? yield* this.skin.formSteps(l) : this.skin.form(l))
        yield
      }
      let b = 0
      for (let i = 0; i < this.count; i++) {
        const rig = i < 3 ? shapes[i] : this.skin.form()
        this.rigs.push(rig)
        for (const bone of rig.bones) this.skeleton.bones[b++] = bone
        this.group.add(rig.root)
        if (i%6 === 0) yield
      }
      this.skeleton.calculateInverses()
      for (let i = 0; i < this.meshes.length; i++) {
        const piece = yield* packSteps(shapes.map(s => s.parts[i]),this.count,this.rigs[0].bones.length)
        this.pieces.push(piece)
        this.meshes[i].geometry.dispose()
        this.meshes[i].geometry = piece.geo
        yield
      }
    } finally {
      for (const shape of shapes) {
        for (const part of shape.parts) part.dispose()
        shape.parts.length = 0
      }
    }
  }

  /** Follow a moving mouth with a stream, even while two skins overlap. */
  point(member: number, bone: number, local: T.Vector3) {
    return this.rigs[member].bones[bone].localToWorld(local)
  }

  triangles(level: number) {
    return this.pieces.reduce((n,p)=>n+p.triangles[level],0)
  }

  animals(swimmers: readonly Swimmer[]) {
    const angel = this.skin.glass, name = this.skin.name.replace(/s$/, '')
    return swimmers.map((a,i) => {
      const shown = this.meshes[0].visible && Number.isFinite(this.distances[i])
      const {x,y,z} = shown ? this.rigs[i].root.position : a
      return {name:name+' '+i,
        act:angel ? (a.phase < 2*Math.PI ? 'row' : 'glide') : 'swim', x,y,z,shown}
    })
  }

  sync(swimmers: readonly Pose[], eye: T.Vector3, size: number, dt: number, reach: number) {
    const { field, distances, close } = this
    const ranges = this.skin.levels.reaches()
    field.begin()
    for (const i of this.order) {
      const a = swimmers[i]
      const x = nearestImage(a.x,eye.x,size), z = nearestImage(a.z,eye.z,size)
      const d = Math.hypot(x-eye.x, a.y-eye.y, z-eye.z)
      const show = a.visible && d < POLAR_SEEN*reach && !overHorizon(x,z,1,a.y+1)
      distances[i] = show ? d : Infinity
      if (!show) { close[i] = 0; continue }
      const rig = this.rigs[i]
      rig.root.position.set(x,a.y,z)
      rig.root.rotation.set(a.roll,a.yaw,a.pitch,'YZX')
      rig.root.scale.setScalar(a.length/this.skin.centimetres)
      rig.pose(a.phase,a.turn,a.act ?? 0)
    }
    // Keep a slot until its old skin has completely dissolved. A small
    // preference for incumbents keeps neighbours from trading every frame.
    this.order.sort((a,b) => distances[a]-distances[b] + .25*(close[b]-close[a]))
    let occupied = 0
    for (const i of this.order) occupied += close[i]
    for (let rank = 0; rank < this.count; rank++) {
      const i = this.order[rank]
      if (!Number.isFinite(distances[i])) break
      const canUse = rank < CLOSE && (close[i] || occupied < CLOSE)
      const distance = canUse ? distances[i] : Math.max(4,distances[i])
      const level = field.step(i,distance,dt,ranges)
      const needs = level === 0 || field.from[i] === 0 ? 1 : 0
      occupied += needs-close[i]
      close[i] = needs
    }
    // Write in member order, independent of camera order, so most frames
    // update just the bone palette.
    for (let i = 0; i < this.count; i++) if (Number.isFinite(distances[i])) {
      for (const p of this.pieces) {
        p.add(field.level[i], i, field.mix[i])
        if (field.mix[i] < 1) p.add(field.from[i], i, lodFadeValue(field.mix[i],true))
      }
    }
    for (let j = 0; j < this.meshes.length; j++) this.meshes[j].visible = this.pieces[j].commit()
  }

  dispose() {
    for (const mesh of this.meshes) {
      if (mesh.material.transparent) unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.material.dispose()
      retire(mesh)
    }
    for (const rig of this.rigs) rig.root.removeFromParent()
    this.skeleton.dispose()
  }
}

export class PolarDraw extends SwimDraw {
  constructor(species: Species, count: number, group: T.Group) {
    const glass = species === 'angel'
    super({ name: glass ? 'Sea angels' : 'Silver cod', centimetres: glass ? 16.82 : 28,
      form: level => polarForm(species, level),
      formSteps: level => polarFormSteps(species, level), glass, levels }, count, group)
  }
}
