/**
 * The third vehicle colour, Trim (issue 529), on the vehicles. Bugs these catch: a chosen trim
 * that never reaches the parts it should paint; a later body or accent change wiping the trim;
 * the default (gloss black) or a grey trim tinting a detailed cabin it should leave as drawn; a
 * coloured trim repainting a cabin outright instead of tinting it faintly.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { DEFAULT_TRIM } from '../../shared/protocol'
import { trimTint } from '../../src/vehicles/skins/trimTint'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { harness } from './harness'

beforeAll(initPhysics)
const PURPLE = 0x9a30e0

describe('the trim colour on vehicles', () => {
  it('is kept by a vehicle when a later change gives only body and accent', () => {
    const h = harness()
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 2, 0))
    expect(v.colors.trim).toBe(DEFAULT_TRIM)
    v.setColors('#112233', '#445566', '#aa00cc')
    v.setColors('#223344', '#556677')
    expect(v.colors).toMatchObject({ body: '#223344', accent: '#556677', trim: '#aa00cc' })
  })

  it('tints a cabin faintly by a coloured trim, and leaves it as drawn for black or grey', () => {
    const base = new THREE.Color(0x23262b), out = new THREE.Color()
    for (const neutral of [DEFAULT_TRIM, '#808080', '#000000', '#ffffff']) expect(trimTint(out, base, new THREE.Color(neutral)).equals(base)).toBe(true)
    trimTint(out, base, new THREE.Color(PURPLE))
    expect(out.equals(base)).toBe(false)
    // Toward purple (more blue and red than green), and far from a repaint.
    expect(out.b - out.g).toBeGreaterThan(base.b - base.g)
    expect(Math.abs(out.r - base.r) + Math.abs(out.g - base.g) + Math.abs(out.b - base.b)).toBeLessThan(0.05)
  })

  it('paints the Omega\'s gloss black trim, and only tints its seats and cabin', () => {
    const omega = new OmegaBody()
    const gloss = omega.glbMaterial('gloss')!, seat = omega.glbMaterial('seat')!, cabin = omega.glbMaterial('cabin')!
    const seat0 = seat.color.clone(), cabin0 = cabin.color.clone()
    omega.setColors(0x1f4b8e, 0x0c0e11, DEFAULT_TRIM)
    expect(seat.color.equals(seat0)).toBe(true)
    omega.setColors(0x1f4b8e, 0x0c0e11, PURPLE)
    expect(gloss.color.getHex()).toBe(PURPLE)
    expect(seat.color.equals(seat0)).toBe(false)
    expect(cabin.color.equals(cabin0)).toBe(false)
    expect(seat.color.getHex()).not.toBe(PURPLE)
  })

  it('paints the buggy\'s cockpit tub and scoop interiors, given before or after it builds', async () => {
    const skin = new MiraBuggySkin()
    skin.setColors(0x1768b4, 0x49e6ff, PURPLE)
    await skin.ready
    const parts = (skin as unknown as { trimMaterials: THREE.MeshStandardMaterial[] }).trimMaterials
    expect(parts.length).toBeGreaterThanOrEqual(2)
    for (const m of parts) expect(m.color.getHex()).toBe(PURPLE)
  })

  it('paints the jet\'s intakes and cockpit shell', () => {
    const jet = new NextJet(SHIPPED_JET, .6)
    jet.setColors(0x1768b4, 0x49e6ff, PURPLE)
    for (const key of ['dark', 'trim'] as const) expect((jet.materials[key] as THREE.MeshStandardMaterial).color.getHex()).toBe(PURPLE)
  })

  it('paints the Cyber\'s black cladding and only tints its cabin', () => {
    const skin = new CyberSkin(CYBER_WHEELS)
    const seat = skin.mapGlbMaterial('CyberSeat'), seat0 = seat.color.clone()
    skin.setColors(0xc8cfd6, 0xc82028, PURPLE)
    expect(skin.mapGlbMaterial('CyberCladding').color.getHex()).toBe(PURPLE)
    expect(seat.color.equals(seat0)).toBe(false)
    expect(seat.color.getHex()).not.toBe(PURPLE)
    skin.dispose()
  })
})
