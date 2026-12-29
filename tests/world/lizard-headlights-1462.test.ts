import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { courtMaterials, courtStandIns } from '../../src/world/creatures/drylandFauna/lizards/court'
import { headlightAnimals } from '../../src/world/creatures/worldFauna/coatLight'

it('lights the bunks, ledge and pebbles once in the phone beam without more textures',()=>{
  const make=(on:boolean)=>{
    const was=headlightAnimals.value
    headlightAnimals.value=on
    try {
      const paints=courtMaterials(true)
      const court=courtStandIns(new T.Group(),true,paints)
      return {meshes:court.meshes,dispose(){ court.dispose(); paints.dispose() }}
    } finally { headlightAnimals.value=was }
  }
  const off=make(false),on=make(true)
  const bytes=(text:string)=>new TextEncoder().encode(text).length
  const pools=(text:string)=>(text.match(/inverseSqrt\(/g)??[]).length
  const samplers=(text:string)=>(text.match(/:\s*sampler\b/g)??[]).length
  try {
    for (const name of ['Weave','Sandstone','Pebbles']) {
      const before=off.meshes.find(m=>m.name===name)!,after=on.meshes.find(m=>m.name===name)!
      const sun=[new T.DirectionalLight()]
      for (const features of [[],['shader-f16']]) {
        const original=buildStages(before,T.WGSLNodeBuilder,sun,features)
        const {vertex,fragment}=buildStages(after,T.WGSLNodeBuilder,sun,features)
        expect(shaderScopeErrors(vertex,fragment,'wgsl'),name).toEqual([])
        expect(pools(fragment)-pools(original.fragment),name).toBe(1)
        expect(samplers(fragment),name).toBe(samplers(original.fragment))
        console.info('Bunk shaders',name,features.length?'f16':'f32','vertex',bytes(original.vertex),bytes(vertex),
          'fragment',bytes(original.fragment),bytes(fragment))
      }
      const {vertex,fragment}=buildStages(after,T.GLSLNodeBuilder,sun)
      expect(shaderScopeErrors(vertex,fragment,'glsl'),name).toEqual([])
    }
  } finally { off.dispose(); on.dispose() }
})
