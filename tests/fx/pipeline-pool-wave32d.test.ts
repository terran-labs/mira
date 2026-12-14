import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import { ArrivalLook, ArrivalMaterials } from '../../src/vehicles/effects/arrivalLook'
import { Emitters } from '../../src/fx/Emitters'
import { LavaAmbient } from '../../src/fx/LavaAmbient'
import { Lasers } from '../../src/weapons/Lasers'
import type { Terrain } from '../../src/world/Terrain'

describe('Wave 32D shared FX & weapon pipeline pool (#151)', () => {
  it('shares one MeshBasicNodeMaterial for green and red laser firing glows with distinct per-mesh tint', () => {
    const glowMat = (Lasers as unknown as { glowMaterial(n: string, c: T.Color): T.MeshBasicNodeMaterial })
      .glowMaterial('gear beam glow', new T.Color(0.25, 1.6, 0.45))
    const geo = new T.SphereGeometry(1, 20, 14)
    const greenMesh = new T.Mesh(geo, glowMat)
    const redMesh = new T.Mesh(geo, glowMat)
    greenMesh.userData.glowColor = new T.Color(0.25, 1.6, 0.45)
    redMesh.userData.glowColor = new T.Color(4.4, 0.42, 0.28)
    try {
      expect(greenMesh.material).toBe(redMesh.material)
      expect(validateShaderMesh(greenMesh)).toEqual([])
      expect(buildStages(greenMesh, T.WGSLNodeBuilder).fragment).toBe(buildStages(redMesh, T.WGSLNodeBuilder).fragment)
    } finally {
      geo.dispose()
      glowMat.dispose()
    }
  })

  it('unifies ArrivalMaterials volumeFor(1) and volumeFor(2) into one runtime-octave shader', () => {
    const shared = new ArrivalMaterials()
    const terrain = { size: 400, heightAt: () => 0, liquidHeightAt: () => -Infinity } as unknown as Terrain
    const look = new ArrivalLook(1, terrain, shared)
    try {
      expect(shared.volumeFor(1)).toBe(shared.volumeFor(2))
      expect(look.volume.material).toBe(shared.volume)
      expect(look.volume.userData.arrival.octaves).toBe(1)

      look.setLevel(2)
      expect(look.volume.material).toBe(shared.volume)
      expect(look.volume.userData.arrival.octaves).toBe(2)

      let sawOctaves = 0
      look.drawCoveredVolume(1, () => { sawOctaves = look.volume.userData.arrival.octaves })
      expect(sawOctaves).toBe(1)
      expect(look.volume.userData.arrival.octaves).toBe(2)
      expect(look.volume.material).toBe(shared.volume)

      expect(validateShaderMesh(look.volume)).toEqual([])
    } finally {
      look.dispose()
      shared.dispose()
    }
  })

  it('pools flame, embers, and smoke materials across Emitters and LavaAmbient with ref-counted disposal', () => {
    const scene = new T.Scene()
    const emitters = new Emitters(scene)
    emitters.addVent({ x: 0, y: 0, z: 0 }, { kind: 'flame', radius: 1, height: 4, intensity: 1 })
    emitters.addVent({ x: 2, y: 0, z: 0 }, { kind: 'embers', radius: 1, height: 4, intensity: 1 })
    emitters.addVent({ x: 4, y: 0, z: 0 }, { kind: 'smoke', radius: 1, height: 4, intensity: 1 })
    emitters.prepareBatches()

    const ambient = new LavaAmbient(scene)
    ambient.prepareBatches(true)

    const vf = scene.getObjectByName('lava-vent-flame') as T.Mesh
    const ve = scene.getObjectByName('lava-vent-embers') as T.Mesh
    const vs = scene.getObjectByName('lava-vent-smoke') as T.Mesh
    try {
      expect(vf.material).toBe(ambient.flames.material)
      expect(ve.material).toBe(ambient.glow.material)
      expect(vs.material).toBe(ambient.smoke.material)
      expect((vf.material as T.Material).name).toBe('lava-flame')
      expect((ve.material as T.Material).name).toBe('lava-embers')
      expect((vs.material as T.Material).name).toBe('lava-smoke')
      expect(vf.userData.lavaParticle.mode).toBe(0)
      expect(ambient.flames.userData.lavaParticle.mode).toBe(1)

      for (const [ventMesh, ambMesh] of [[vf, ambient.flames], [ve, ambient.glow], [vs, ambient.smoke]] as const) {
        expect(validateShaderMesh(ventMesh)).toEqual([])
        expect(validateShaderMesh(ambMesh)).toEqual([])
        const w1 = buildStages(ventMesh, T.WGSLNodeBuilder)
        const w2 = buildStages(ambMesh, T.WGSLNodeBuilder)
        expect(w1.vertex).toBe(w2.vertex)
        expect(w1.fragment).toBe(w2.fragment)
      }

      // Disposing Emitters must not dispose materials still held by LavaAmbient.
      let flameDisposed = false
      ;(ambient.flames.material as T.Material).addEventListener('dispose', () => { flameDisposed = true })
      emitters.dispose()
      expect(flameDisposed).toBe(false)
      ambient.dispose()
      expect(flameDisposed).toBe(true)
    } finally {
      emitters.dispose()
      ambient.dispose()
    }
  })
})
