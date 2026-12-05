import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { GameHover, hoverRearGlow } from '../../src/vehicles/hover/GameHover'
import { DUCT_FAN } from '../../src/vehicles/hover/DuctFan'
import { HOVER_DESIGN } from '../../src/vehicles/Hovercraft'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { REAR_HALO_LIP, REAR_VIEW_UNIFORM, rearHaloWeight, rearViewWeight } from '../../src/vehicles/jetgen/JetPlume'
import { camHeight } from '../../src/core/ChaseCamera'
import { params } from '../../shared/params'

/**
 * The hovercraft's rear thrust seen from behind (issue 342, the owner: "looks absolutely perfect
 * from the side, but it should be more visible from behind. I should still be able to see the
 * rotating fans with the flame at full"). What must stay true, whatever the glow is tuned to:
 * the side view takes none of it, the chase view takes all of it, it keeps off the duct fans,
 * it is on the one shared material, and the jet has none.
 */
describe('thruster rear-view glow', () => {
  /** How end-on a point `along` metres down a cone is seen from `eye` (the craft's frame, +Z astern). */
  const endOn = (eye: T.Vector3, along: number) => Math.abs(eye.clone().sub(new T.Vector3(0, 0, along)).normalize().z)

  it('adds nothing to the side view and all of itself to the chase view', () => {
    // Side on, and up to 15 degrees round toward the tail or the nose, from close to far, for
    // every point of a flame 1.5 m long. At 4 m and nearer, perspective alone brings its far
    // end a few degrees round.
    for (const distance of [4, 6.25, 12, 30]) for (const round of [-15, 0, 15]) for (const along of [0, .75, 1.5]) {
      const a = round * Math.PI / 180, eye = new T.Vector3(Math.cos(a) * distance, .6, .75 + Math.sin(a) * distance)
      expect(rearViewWeight(endOn(eye, along)), `side, ${distance} m, ${round} degrees round, ${along} m along`).toBe(0)
    }
    // The chase camera: behind, raised by camera.height per metre of distance, wherever the
    // player has set that (the registry's own range).
    for (const rise of [0, camHeight.value, camHeight.def.max!]) for (const distance of [3, 6.25, 16]) {
      expect(rearViewWeight(endOn(new T.Vector3(0, rise * distance, distance), 0)), `chase, ${distance} m, raised ${rise}`).toBe(1)
    }
    // And it comes in steadily between, with no step for a turning camera to cross.
    let last = 0
    for (let i = 0; i <= 90; i++) {
      const w = rearViewWeight(Math.sin(i * Math.PI / 180))
      expect(w).toBeGreaterThanOrEqual(last); expect(w - last).toBeLessThan(.06)
      last = w
    }
  })

  it('keeps off the duct fans, is whole at the lip and gone by the sheath\'s edge', () => {
    const hover = new GameHover(HOVER_DESIGN)
    try {
      const fans = hover.levels[0].fan!, nozzle = (hover as unknown as { rear: { r: number; ry: number } }).rear
      const m = new T.Matrix4(), centre = new T.Vector3()
      let checked = 0
      for (let i = 0; i < fans.object.count; i++) {
        fans.object.getMatrixAt(i, m); centre.setFromMatrixPosition(m)
        // Every point of the disc the blades sweep, in nozzle radii from the cone's axis.
        for (let k = 0; k < 64; k++) for (const r of [0, .5, 1]) {
          const a = k / 64 * Math.PI * 2, x = centre.x + Math.cos(a) * DUCT_FAN.radius * r, y = centre.y + Math.sin(a) * DUCT_FAN.radius * r
          expect(rearHaloWeight(Math.hypot(x / nozzle.r, y / nozzle.ry))).toBe(0)
          checked++
        }
      }
      expect(checked).toBe(2 * 64 * 3)
      expect(rearHaloWeight(REAR_HALO_LIP)).toBe(1)
      for (const swell of [0, .5, 1]) expect(rearHaloWeight(1.8 + swell, swell)).toBe(0)
    } finally { hover.dispose() }
  })

  it('is drawn by the one shared thruster material, in both water halves', () => {
    const hover = new GameHover(HOVER_DESIGN), jet = new GameJet()
    try {
      const reaches = (node: unknown) => { let found = false; (node as T.Node).traverse(n => { if ((n as { name?: string }).name === REAR_VIEW_UNIFORM) found = true }); return found }
      for (const mesh of [hover.plume.mesh, hover.plume.beyond]) {
        const material = mesh.material as T.MeshBasicNodeMaterial
        // Both water halves of the hovercraft's flame are the jet's own two materials: no second program.
        expect([jet.plume.mesh.material, jet.plume.beyond.material]).toContain(material)
        expect(reaches(material.colorNode)).toBe(true)
      }
    } finally { hover.dispose(); jet.dispose() }
  })

  it('is the hovercraft\'s, from hover.rearGlow, and the jet has none', () => {
    const hover = new GameHover(HOVER_DESIGN), jet = new GameJet()
    const was = hoverRearGlow.value
    try {
      expect(params.get('hover.rearGlow')).toBe(hoverRearGlow)
      const sent = (plume: { mesh: T.Mesh; beyond: T.Mesh }) => [plume.mesh, plume.beyond].map(m => (m.userData.thrusterRear as T.Vector4).x)
      // On by default, so the beta shows it; 0 is the flame as it was.
      expect(hoverRearGlow.def.default).toBeGreaterThan(0)
      for (const value of [was, 0, 2.5]) {
        hoverRearGlow.value = value
        hover.update(0, 1, false, true, .02, 2.2)
        expect(sent(hover.plume)).toEqual([value, value])
      }
      jet.plume.set(1, false, .02)
      expect(sent(jet.plume)).toEqual([0, 0])
    } finally { hoverRearGlow.value = was; hover.dispose(); jet.dispose() }
  })
})
