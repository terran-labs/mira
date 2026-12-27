import * as T from 'three/webgpu'
import { attribute, dot, float, normalView, positionGeometry, positionViewDirection, sin, smoothstep, uv, vec3 } from 'three/tsl'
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
import { polarForm, type PolarRig, type Species } from './forms'
import type { Swimmer } from './motion'

const CLOSE = 3
const levels = registerLodKind({
  id: 'glacial.smallLife', levels: ['near','middle','far'], transition: 'dither', shadow: 'none',
  reaches: () => [3, Math.max(3.5, Math.min(7, 5.2*faunaRange.value))],
})

function finish(species: Species, glass: boolean) {
  const m = new T.MeshStandardNodeMaterial({ vertexColors:true, transparent:glass, depthWrite:!glass,
    side:glass ? T.FrontSide : T.DoubleSide })
  m.maskNode = lodDitherKeep(attribute<'float'>('lodFade','float'))
  if (glass) {
    lampsAsPainted(m)
    m.userData.ownNightLook = true
    const rim = float(1).sub(dot(normalView,positionViewDirection).abs()).pow(1.3)
    const p = positionGeometry
    const rib = p.y.add(p.x.abs().mul(.14)).mul(38)
    const clear = smoothstep(.45,2.8,rib.fwidth()).oneMinus()
    const fibre = smoothstep(.52,1,sin(rib)).mul(clear)
    m.opacityNode = uv().y.add(rim.mul(.53)).add(fibre.mul(.084)).min(.85)
    m.roughnessNode = fibre.mul(.16).add(.27)
  } else {
    m.outputNode = animalOutput
    m.roughnessNode = uv().y
    if (species === 'angel') {
      lampsAsPainted(m)
      // Only the visceral mass carries this weight. Neither head nor mantle emits.
      m.emissiveNode = vec3(1,.235,.038).mul(uv().x).mul(nightVisNode.mul(2.45).add(.22))
    } else {
      // The silvery sides pick up the vehicle's own beam. No light in the fish.
      m.metalness = .22
    }
  }
  applyCurve(m)
  return m
}

type Slot = { start:number; count:number; indices: Uint16Array; bones: ArrayLike<number>; owner:number; fade:number }

/** All three distances share one draw and skeleton. Each distance has a fixed
 * set of vertex slots. Change only the index list when the membership changes,
 * and only the fading vertices while two outlines trade pixels. */
function pack(forms: T.BufferGeometry[], count: number, stride: number) {
  const geo = new T.BufferGeometry()
  const capacities = [CLOSE,count,count]
  const total = forms.reduce((n,g,i) => n+g.attributes.position.count*capacities[i],0)
  const indices = forms.reduce((n,g,i) => n+g.index!.count*capacities[i],0)
  const index = new T.BufferAttribute(new Uint16Array(indices),1).setUsage(T.DynamicDrawUsage)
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
  }
  const skin = geo.getAttribute('skinIndex') as T.BufferAttribute
  skin.setUsage(T.DynamicDrawUsage)
  const fade = new T.BufferAttribute(new Float32Array(total).fill(1),1).setUsage(T.DynamicDrawUsage)
  geo.setAttribute('lodFade',fade)
  let start = 0
  const slots = forms.map((form,tier) => Array.from({length:capacities[tier]},(): Slot => {
    const slot = {start, count:form.attributes.position.count, indices:Uint16Array.from(form.index!.array, i => start+i),
      bones:form.attributes.skinIndex.array, owner:-1, fade:1}
    start += slot.count
    return slot
  }))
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
  return { geo, add, commit }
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

export class PolarDraw {
  readonly meshes: T.SkinnedMesh<T.BufferGeometry,T.MeshStandardNodeMaterial>[] = []
  private readonly rigs: PolarRig[] = []
  private readonly skeleton: T.Skeleton
  private readonly field: LodField
  private readonly pieces: ReturnType<typeof pack>[] = []
  private readonly distances: Float32Array
  private readonly order: number[]
  private readonly close: Uint8Array

  private readonly species: Species
  private readonly count: number
  private readonly group: T.Group

  constructor(species: Species, count: number, group: T.Group) {
    this.species = species
    this.count = count
    this.group = group
    this.field = new LodField(levels,count)
    this.order = Array.from({length:count},(_,i) => i)
    this.distances = new Float32Array(count)
    this.close = new Uint8Array(count)
    const example = polarForm(species)
    const filler = new T.Bone()
    this.skeleton = new T.Skeleton(Array<T.Bone>(count*example.bones.length).fill(filler))
    const name = species === 'angel' ? 'Sea angels' : 'Silver cod'
    for (const glass of species === 'angel' ? [false,true] : [false]) {
      const mesh = meshFor(standIn(),finish(species,glass),this.skeleton,glass ? name+' glass' : name)
      this.meshes.push(mesh)
      group.add(mesh)
    }
  }

  *build(): Generator<SliceStep,void> {
    const shapes: PolarRig[] = []
    try {
      for (let l = 0; l < 3; l++) { shapes.push(polarForm(this.species,l)); yield }
      let b = 0
      for (let i = 0; i < this.count; i++) {
        const rig = i < 3 ? shapes[i] : polarForm(this.species)
        this.rigs.push(rig)
        for (const bone of rig.bones) this.skeleton.bones[b++] = bone
        this.group.add(rig.root)
        if (i%6 === 0) yield
      }
      this.skeleton.calculateInverses()
      for (let i = 0; i < this.meshes.length; i++) {
        const piece = pack(shapes.map(s => s.parts[i]),this.count,this.rigs[0].bones.length)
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

  sync(swimmers: readonly Swimmer[], eye: T.Vector3, size: number, dt: number, reach: number) {
    const { field, distances, close } = this
    const ranges = levels.reaches()
    field.begin()
    for (const i of this.order) {
      const a = swimmers[i]
      const x = nearestImage(a.x,eye.x,size), z = nearestImage(a.z,eye.z,size)
      const d = Math.hypot(x-eye.x, a.y-eye.y, z-eye.z)
      const show = a.visible && d < 48*reach && !overHorizon(x,z,1,a.y+1)
      distances[i] = show ? d : Infinity
      if (!show) { close[i] = 0; continue }
      const rig = this.rigs[i]
      rig.root.position.set(x,a.y,z)
      rig.root.rotation.set(a.roll,a.yaw,a.pitch,'YZX')
      rig.root.scale.setScalar(a.length/(this.species === 'angel' ? 16.82 : 28))
      rig.pose(a.phase,a.turn)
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
