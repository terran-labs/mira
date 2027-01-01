import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { ItMarker } from '../../src/net/ItMarker'
import { renderedEnvelope } from '../../src/ui/nameplates/anchors'
import { GuideArrow } from '../../src/world/guide/GuideArrow'
import { Waypoint } from '../../src/world/guide/waypoint'
import { guideArrowSize } from '../../src/world/guide/params'
import { HillMarker } from '../../src/modes/HillMarker'

function sceneWithMarkers(kind: VehicleKind = 'buggy') {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(80, 390 / 844, 0.05, 4000)
  camera.position.set(10.4, 0.9, -4.8)
  camera.lookAt(0, 1.6, 0)
  const game = { scene, camera } as Game
  const v = { kind, object: new THREE.Group(), zorb: { active: false } } as unknown as Vehicle
  const w = new Waypoint(), guide = new GuideArrow(game, w, () => v), tag = new ItMarker(game)
  tag.local = tag.target = v
  const pick = () => w.toggle({ id: 'shelf', name: 'Shelf', kind: 'Creature', group: 'creature', words: 'ice', x: 340, y: 1, z: 406, radius: 12 }, 2048)
  const step = (dt = 1 / 60) => {
    w.update(dt, v.object.position, 2048)
    guide.update(dt)
    tag.update(dt)
  }
  const dispose = () => { guide.dispose(); tag.dispose() }
  return { v, camera, game, guide, tag, pick, step, dispose }
}

function bounds(mesh: THREE.Mesh) {
  mesh.updateMatrixWorld(true)
  return new THREE.Box3().setFromObject(mesh, true)
}

describe('vehicle overhead slots', () => {
  const fleet: VehicleKind[] = ['buggy', 'buggy-classic', 'buggy-syn3h', 'hovercraft', 'jet', 'tank', 'omega', 'cyber', 'rey']
  it.each(fleet)('keeps both markers clear of a pitching %s, including the beam', kind => {
    const { v, guide, tag, pick, step, dispose } = sceneWithMarkers(kind)
    const original = guideArrowSize.value
    try {
      pick()
      for (const size of [0.5, 1, 2]) {
        guideArrowSize.value = size
        v.object.rotation.x = size * 0.78
        for (let i = 0; i < 90; i++) step()
        step(NaN)
        const roof = renderedEnvelope(v, new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(),
          { radius: 0, reach: 0, rise: 0, top: 0 }).top
        const a = bounds(guide.mesh), b = bounds(tag.mesh)
        expect(guide.mesh.visible && tag.mesh.visible).toBe(true)
        expect(a.min.y).toBeGreaterThan(roof)
        expect(b.min.y).toBeGreaterThan(a.max.y)
        expect(a.intersectsBox(b)).toBe(false)
        for (const mesh of [guide.mesh, tag.mesh]) expect(mesh.matrixWorld.elements.every(Number.isFinite)).toBe(true)
      }
    } finally { guideArrowSize.value = original; dispose() }
  })

  it('opens and closes the gap gradually without ever drawing one marker through the other', () => {
    const { guide, tag, pick, step, dispose } = sceneWithMarkers()
    try {
      step()
      const original = tag.mesh.position.y
      pick()
      step()
      const first = tag.mesh.position.y
      for (let i = 0; i < 60; i++) {
        step()
        if (guide.mesh.visible && tag.mesh.visible) expect(bounds(guide.mesh).max.y).toBeLessThan(bounds(tag.mesh).min.y)
      }
      const raised = tag.mesh.position.y
      expect(first).toBeGreaterThan(original)
      expect(first).toBeLessThan(raised)
      expect(guide.mesh.visible).toBe(true)
      pick()
      step()
      expect(tag.mesh.position.y).toBeLessThan(raised)
      expect(tag.mesh.position.y).toBeGreaterThan(original)
      for (let i = 0; i < 90; i++) step()
      expect(tag.mesh.position.y).toBeCloseTo(original)
    } finally { dispose() }
  })

  it.each([
    { aspect: 390 / 844, distance: 7 },
    { aspect: 1440 / 900, distance: 10 },
    { aspect: 390 / 844, distance: 23 },
    { aspect: 1440 / 900, distance: 32 },
  ])('keeps the dart and diamond apart in projection at $distance metres through orbits and dives', ({ aspect, distance }) => {
    const { camera, guide, tag, pick, step, dispose } = sceneWithMarkers()
    camera.aspect = aspect
    camera.updateProjectionMatrix()
    const p = new THREE.Vector3()
    function screenRange(mesh: THREE.Mesh) {
      mesh.updateMatrixWorld(true)
      const positions = mesh.geometry.getAttribute('position')
      let top = -Infinity, bottom = Infinity
      for (let i = 0; i < positions.count; i++) {
        p.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
        if (p.z >= -camera.near) continue
        p.applyMatrix4(camera.projectionMatrix)
        top = Math.max(top, p.y)
        bottom = Math.min(bottom, p.y)
      }
      return { top, bottom }
    }
    try {
      pick()
      let together = 0
      for (let i = 0; i < 180; i++) {
        const angle = i * Math.PI / 90
        camera.position.set(distance * Math.sin(angle), 2 + distance * 0.8 * Math.sin(angle), distance * Math.cos(angle))
        camera.lookAt(0, 1.2, 0)
        step()
        if (!guide.mesh.visible || !tag.mesh.visible) continue
        const dart = screenRange(guide.mesh), diamond = screenRange(tag.mesh)
        expect(dart.top).toBeLessThan(diamond.bottom)
        if (dart.bottom > -1 && diamond.bottom < 1) together++
      }
      expect(together).toBeGreaterThan(0)
    } finally { dispose() }
  })

  it('closes both glass shapes without gaps and retires their geometry independently', () => {
    const { guide, tag, dispose } = sceneWithMarkers()
    const released: THREE.BufferGeometry[] = []
    try {
      for (const mesh of [guide.mesh, tag.mesh]) {
        const g = mesh.geometry, p = g.getAttribute('position'), optics = g.getAttribute('optics')
        g.addEventListener('dispose', () => released.push(g))
        expect(mesh.material.transparent && mesh.material.forceSinglePass).toBe(true)
        expect(mesh.material.depthWrite).toBe(false)
        // With only front faces lit, every facet edge must have an oppositely
        // wound neighbour. Otherwise a turn reveals a hole in the glass.
        const edges = new Set<string>()
        const point = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i)
        let volume = 0
        for (let i = 0; i < p.count; i += 3) {
          if (optics.getZ(i) !== 0) continue // the beam is an open strip
          const a = point(i), b = point(i + 1), c = point(i + 2)
          volume += a.dot(b.clone().cross(c)) / 6
          for (const [u, v] of [[a, b], [b, c], [c, a]]) {
            const start = u.toArray().join(','), end = v.toArray().join(',')
            if (!edges.delete(end + '/' + start)) edges.add(start + '/' + end)
          }
        }
        expect(volume).toBeGreaterThan(0)
        expect(edges.size).toBe(0)
      }
      tag.dispose()
      expect(released).toEqual([tag.mesh.geometry])
    } finally { dispose() }
    expect(released).toEqual([tag.mesh.geometry, guide.mesh.geometry])
  })

  it('does not move a remote carrier or dispose the compass material when modes change', () => {
    const { game, guide, tag, pick, step, dispose } = sceneWithMarkers()
    const hill = new HillMarker(game, { heightAt: () => 0 })
    const material = guide.mesh.material
    let released = 0
    material.addEventListener('dispose', () => released++)
    try {
      expect(tag.mesh.material).toBe(material)
      expect([...hill.precompileMeshes()][0].material).toBe(material)
      tag.target = { object: new THREE.Group(), zorb: { active: false }, kind: 'jet' } as unknown as Vehicle
      tag.target.object.position.x = 15
      step()
      const remote = tag.mesh.position.clone()
      pick()
      step()
      expect(tag.mesh.position.equals(remote)).toBe(true)
      tag.dispose()
      hill.dispose()
      expect(released).toBe(0)
      expect(guide.mesh.visible).toBe(true)
    } finally { hill.dispose(); dispose() }
    expect(released).toBe(1)
  })
})
