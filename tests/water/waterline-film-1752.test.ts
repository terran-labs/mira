import { describe, expect, it } from 'vitest'
import { Color, PerspectiveCamera, Scene } from 'three/webgpu'
import { readFlashSwitches, flashSwitchNames } from '../../src/core/flashSwitches'
import { lensFilmFor } from '../../src/world/water/lensFilm'
import { Waterline } from '../../src/world/water/waterline'

describe('the optical film on the split lens', () => {
  const tint = new Color(.03, .22, .16)
  function setup() {
    const sheet = new Waterline(new Scene())
    const camera = new PerspectiveCamera()
    function frame(y: number, dt: number, kind: 'water' | 'lava' | null = 'water') {
      camera.position.y = y
      camera.updateMatrixWorld()
      sheet.update(camera, kind ? 0 : -Infinity, kind, tint, dt, 0)
      return lensFilmFor(camera)
    }
    return { sheet, camera, frame }
  }

  it('drains once on the emerging camera without waking the droplet mesh', () => {
    const { sheet, frame, camera } = setup()
    try {
      frame(-1, .4)
      expect(frame(1, 0)?.drain(false)).toBe(0)
      const film = frame(1, .15)!
      expect(film.drain(false)).toBeGreaterThan(0)
      expect(film.drain(true)).toBe(0)
      expect(film.tint).toEqual(tint)
      expect(sheet.mesh.visible).toBe(false)
      expect(lensFilmFor(new PerspectiveCamera())).toBeUndefined()
      expect(frame(2, 2)?.drain(false)).toBe(0)
      expect(frame(2, .1)?.drain(false)).toBe(0)
    } finally { sheet.dispose() }
    expect(lensFilmFor(camera)).toBeUndefined()
  })

  it('ignores brief wave grazes, lava and dry cockpit transitions and clears on reset', () => {
    const { sheet, camera, frame } = setup()
    try {
      frame(-.01, .016)
      expect(frame(.02, .016)?.drain(false)).toBe(0)
      expect(frame(-1, .4, 'lava')).toBeUndefined()
      expect(frame(.5, .1)?.drain(false)).toBe(0)
      frame(-1, .4)
      expect(frame(1, .1, null)).toBeUndefined()
      expect(frame(1, .1)?.drain(false)).toBe(0)
      frame(-1, .5)
      expect(frame(1, .1)?.drain(false)).toBeGreaterThan(0)
      expect(frame(-1, .1)?.drain(false)).toBe(0)
      sheet.reset()
      expect(lensFilmFor(camera)).toBeUndefined()
      expect(frame(1, .1)?.drain(false)).toBe(0)
    } finally { sheet.dispose() }
  })

  it('keeps the field diagnostic independent of shore contact and spray presets', () => {
    expect(readFlashSwitches('').meniscus0).toBe(false)
    expect(flashSwitchNames(readFlashSwitches('?water.meniscus=0'))).toEqual(['water.meniscus=0'])
  })
})
