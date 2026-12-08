// Shared gear batches going back to no draw once idle (pulse.ts RingEdges, pester/cloud.ts).
// Bug it catches: a warm-up frame counter that only drains while an owner is active, so a
// warm-up landing while the batch was in use left it, and its far-side water half, drawing an
// empty instance every frame for the rest of the session.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { RingEdges } from '../../src/weapons/pulse'
import { PesterCloud } from '../../src/weapons/pester/cloud'

describe('idle gear batches', () => {
  it('hides the ring edges at the first commit with no ring, whatever a warm-up did', () => {
    const systems: System[] = []
    const game = {
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(),
      add(s: System) { systems.push(s); return s }, remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
    } as unknown as Game
    const edges = new RingEdges(game)
    try {
      const warm = systems[0]
      // A ring alive during a warm-up frame, then gone.
      warm.update!(1 / 60, 0)
      edges.set(0, new THREE.Matrix4().makeTranslation(0, 10, 0), 1)
      edges.commit()
      expect(edges.mesh.visible).toBe(true)
      warm.update!(1 / 60, 0)
      edges.set(0, null, 0)
      edges.commit()
      expect(edges.mesh.visible).toBe(false)
      // The warm-up still draws it, empty, for its own frames (warm.ts exposeBatch).
      warm.prepareWorldDraw!()
      expect(edges.mesh.visible).toBe(true)
      warm.update!(1 / 60, 0)
      expect(edges.mesh.visible).toBe(false)
    } finally { edges.dispose() }
  })

  it('lets the Pester cloud finish a warm-up with no Pester out, then stop drawing', () => {
    const cloud = new PesterCloud()
    try {
      expect(cloud.drawing).toBe(false)
      cloud.warm()
      expect(cloud.drawing).toBe(true)
      for (let f = 0; f < 4 && cloud.drawing; f++) cloud.update(f / 60)
      expect(cloud.drawing).toBe(false)
      expect(cloud.light.visible).toBe(false)
    } finally { cloud.dispose() }
  })
})
