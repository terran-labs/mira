import {expect,it} from 'vitest'
import * as T from 'three/webgpu'
import {addNightReadability,vehicleNightAmount} from '../../src/vehicles/skins/nightReadability'
it('fades the readability aid out during daylight and leaves viewers unchanged',()=>{
 const scene=new T.Scene();expect(vehicleNightAmount(scene)).toBe(0)
 scene.userData.headlightLevel=.625;expect(vehicleNightAmount(scene)).toBe(.625)
})
it('gives plain vehicle paint a shader of its own, or the first drawn decides the dusk rule for a plain prop too (#1156)',()=>{
 const root=new T.Group(),paint=new T.MeshStandardMaterial(),prop=new T.MeshStandardMaterial()
 root.add(new T.Mesh(new T.BoxGeometry(),paint));addNightReadability(root)
 expect(paint.customProgramCacheKey()).not.toBe(prop.customProgramCacheKey())
})
it('retains source emission and does not modify transparent cockpit materials',()=>{
 const root=new T.Group(),paint=new T.MeshStandardNodeMaterial(),glass=new T.MeshPhysicalMaterial({transparent:true})
 const source=paint.emissive;source.setRGB(.1,.2,.3)
 root.add(new T.Mesh(new T.BoxGeometry(),paint),new T.Mesh(new T.BoxGeometry(),glass))
 const originalGlass=glass.onBeforeRender
 addNightReadability(root)
 expect(paint.emissive).toBe(source);expect(paint.emissive.toArray()).toEqual([.1,.2,.3])
 expect(paint.emissiveNode).toBeTruthy();expect(glass.onBeforeRender).toBe(originalGlass)
})
