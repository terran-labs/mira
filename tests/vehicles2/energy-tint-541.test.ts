/**
 * Non-black Zorb & force-field energy tint picker (#541).
 *
 * Ensures a black or near-black preferred channel (such as Omega's dark accent) never renders
 * an invisible/murky black Zorb shield or energy field: it steps through luminous vehicle
 * channels (e.g. Neptune Blue body, or a third trim channel) and falls back to electric cyan
 * when every painted channel on the vehicle is black.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { fxLuminousEnergy } from '../../shared/previewParams'
import { initPhysics } from '../../src/core/physics'
import {
  DEFAULT_ENERGY_TINT,
  isDarkEnergyColor,
  pickEnergyColor,
  pickEnergyTint,
} from '../../src/vehicles/effects/energyTint'
import { createVehicle } from '../../src/vehicles'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_COLOURS } from '../../src/vehicles/omega/omegaBody'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { fxLuminousEnergy.value = fxLuminousEnergy.def.default })

const hex = (c: THREE.ColorRepresentation) => `#${new THREE.Color(c).getHexString()}`
const luma = (c: THREE.ColorRepresentation) => {
  const col = new THREE.Color(c)
  return 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b
}

describe('non-black Zorb and force-field energy tint picker (#541)', () => {
  it('flags black and near-black colors as dark while keeping bright accents luminous', () => {
    expect(isDarkEnergyColor('#000000')).toBe(true)
    expect(isDarkEnergyColor('#11161d')).toBe(true)
    expect(isDarkEnergyColor('#1c1f24')).toBe(true)
    expect(isDarkEnergyColor(OMEGA_COLOURS.trim)).toBe(true)
    expect(isDarkEnergyColor(OMEGA_COLOURS.paint)).toBe(false)
    expect(isDarkEnergyColor('#ff6e30')).toBe(false)
    expect(isDarkEnergyColor('#49e6ff')).toBe(false)
  })

  it('picks lifted Neptune Blue for Omega dark-trim palette, cyan for all-black stealth, and preserves bright accents', () => {
    // Omega dark trim/accent resolves to luminous lifted Neptune Blue paint (#541 + graduated #558).
    const omegaTint = pickEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint])
    expect(isDarkEnergyColor(omegaTint)).toBe(false)
    expect(luma(omegaTint)).toBeGreaterThan(luma(OMEGA_COLOURS.paint))
    const omegaRgb = new THREE.Color(omegaTint)
    expect(omegaRgb.b).toBeGreaterThan(omegaRgb.g)
    expect(omegaRgb.g).toBeGreaterThan(omegaRgb.r)

    // With fx.luminousEnergy turned off, falls back to exact raw Neptune Blue paint and raw gold trim.
    fxLuminousEnergy.value = 0
    expect(pickEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint])).toBe(hex(OMEGA_COLOURS.paint))
    expect(pickEnergyTint('#0a0c0e', ['#121417', '#ffaa22'])).toBe('#ffaa22')
    fxLuminousEnergy.value = fxLuminousEnergy.def.default

    // Forward-compatible 3-channel build (e.g. black accent + black body + bright gold trim).
    const goldTint = pickEnergyTint('#0a0c0e', ['#121417', '#ffaa22'])
    expect(isDarkEnergyColor(goldTint)).toBe(false)
    expect(luma(goldTint)).toBeGreaterThanOrEqual(luma('#ffaa22'))
    const goldRgb = new THREE.Color(goldTint)
    expect(goldRgb.r).toBeGreaterThan(goldRgb.g)
    expect(goldRgb.g).toBeGreaterThan(goldRgb.b)

    // All-black stealth build -> crisp electric cyan fallback.
    expect(pickEnergyTint('#000000', ['#08090a', '#101215'])).toBe(DEFAULT_ENERGY_TINT)

    // Bright custom accent stays untouched.
    expect(pickEnergyTint('#38f2ff', ['#101215'])).toBe('#38f2ff')

    const c = pickEnergyColor('#050505', ['#0b0b0b'])
    expect(c.getHexString()).toBe(new THREE.Color(DEFAULT_ENERGY_TINT).getHexString())
  })

  it('wires non-black energy tint into Omega, Buggy wings, Hovercraft, and Jet canopies/Zorbs', () => {
    const expectedBlue = pickEnergyTint(OMEGA_COLOURS.trim, [OMEGA_COLOURS.paint])
    const expectedBlueHex = new THREE.Color(expectedBlue).getHexString()
    const h = harness()
    try {
      const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 0)
      // Paint Omega with Neptune Blue body and black accent -> Zorb/force-field resolves to luminous Neptune Blue.
      omega.setColors(OMEGA_COLOURS.paint, OMEGA_COLOURS.trim)
      expect(omega.energyTint()).toBe(expectedBlue)
      const omegaLive = omega.object.userData.vehicleColors as { accent: THREE.Color }
      expect(omegaLive.accent.getHexString()).toBe(expectedBlueHex)

      // Paint Omega all-black -> Zorb/force-field resolves to electric cyan.
      omega.setColors('#070809', '#040506')
      expect(omega.energyTint()).toBe(DEFAULT_ENERGY_TINT)
      expect(omegaLive.accent.getHexString()).toBe(new THREE.Color(DEFAULT_ENERGY_TINT).getHexString())
      omega.dispose()

      // Hovercraft & Jet force-field/canopy live energy tints avoid black on stealth paints.
      const hover = createVehicle(h.game, h.terrain, 'hovercraft', new THREE.Vector3(0, 2, 0))
      hover.setColors('#1f4b8e', '#08090a')
      expect(hover.energyTint()).toBe(pickEnergyTint('#08090a', ['#1f4b8e']))
      hover.setColors('#050607', '#08090a')
      expect(hover.energyTint()).toBe(DEFAULT_ENERGY_TINT)
      hover.dispose()

      const jet = createVehicle(h.game, h.terrain, 'jet', new THREE.Vector3(0, 2, 0))
      jet.setColors('#050607', '#08090a')
      expect(jet.energyTint()).toBe(DEFAULT_ENERGY_TINT)
      jet.dispose()
    } finally {
      h.world.free()
    }

    // Buggy wing force field avoids black when accent is black while keeping painted parts true.
    const buggySkin = new MiraBuggySkin()
    const wingLook = (buggySkin as unknown as { wingLook: { accentColor: THREE.Color } }).wingLook
    buggySkin.setColors('#1f4b8e', '#090a0c')
    expect(wingLook.accentColor.getHexString()).toBe(new THREE.Color(pickEnergyTint('#090a0c', ['#1f4b8e'])).getHexString())
    buggySkin.setColors('#060708', '#090a0c')
    expect(wingLook.accentColor.getHexString()).toBe(new THREE.Color(DEFAULT_ENERGY_TINT).getHexString())
  })
})
