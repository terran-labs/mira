import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { celebrationById } from '../../src/world/creatures/celebrations'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { createCampCelebration, FESTIVE_CAMP_LAYOUT } from '../../src/world/yetiCamp/celebration'
import { CAST, paintCamp, SIDE, SPAN } from '../../src/world/yetiCamp/contactMap'
import { createContactShadows } from '../../src/world/yetiCamp/contactShadows'
import { createCampFire } from '../../src/world/yetiCamp/fire'
import { yetiGlyph } from '../../src/world/yetiCamp/language/words'
import { createCampObjects } from '../../src/world/yetiCamp/objects'

const pixel = (x: number) => Math.floor((.5 + x / SPAN) * SIDE)
const ground = (x: number, z: number) => .16 * x - .12 * z
const options = { ground, seed: 526290, mobile: true }

describe('Glacial camp contact shadows', () => {
  it('throws shade behind a post and leaves the light path in front clear', () => {
    const bytes = new Uint8Array(SIDE ** 2)
    const post = new THREE.BufferGeometry()
    post.setAttribute('position', new THREE.Float32BufferAttribute([3, ground(3, 4), 4], 3))
    paintCamp(bytes, [post], ground)
    const at = (r: number) => bytes[pixel(.8 * r) * SIDE + pixel(.6 * r)] / 255
    expect(at(5)).toBeGreaterThan(CAST)
    expect(at(4)).toBe(0)
    expect(at(6)).toBeGreaterThan(0)
    expect(at(6)).toBeLessThanOrEqual(CAST)
    expect(at(8)).toBe(0)
    post.dispose()
  })

  it('grounds the actual furniture and removes festive shadows with the decorations', () => {
    const bytes = new Uint8Array(SIDE ** 2)
    const fire = createCampFire(options), camp = createCampObjects({ ...options, glyph: yetiGlyph })
    const holiday = createCampCelebration({ ...options, initialCycle: celebrationById('christmas')! })
    const paint = () => paintCamp(bytes, [fire.stones, ...camp.contactGeometry, ...holiday.contactGeometry], ground)
    const touched = (x: number, z: number, r: number) => {
      for (let j = pixel(z - r); j <= pixel(z + r); j++) {
        for (let i = pixel(x - r); i <= pixel(x + r); i++) if (bytes[j * SIDE + i] > 255 * CAST) return true
      }
      return false
    }
    try {
      paint()
      for (const { x, z } of Object.values(FESTIVE_CAMP_LAYOUT)) expect(touched(x, z, 1.35)).toBe(true)
      holiday.update(0, 1, 2, null)
      paint()
      const hut = FESTIVE_CAMP_LAYOUT.presentHut
      expect(touched(hut.x, hut.z, .8)).toBe(false)
      for (const [x, z] of [[1, 0], [0, -8.5], [-6.88, 1.8], [6.57, -2.08]]) expect(touched(x, z, .75)).toBe(true)
    } finally { fire.dispose(); camp.dispose(); holiday.dispose() }
  })

  it('moves planted feet across a seam on the same sloped sheet, then lifts them without repainting it', () => {
    const pose = newCreaturePose(1), foot = pose.feet[0]
    const hearth = { x: 511, y: 12, z: 0 }, approach = { x: 1, z: 0 }
    const family = { plans: { gathering: { hearth, approach } },
      visitYetiFeet(visit) { visit(pose, 1) },
    } as GlacialResidentsHandle
    const sheet = createContactShadows(ground, {
      hearth, approach, cell: 2, heightAt: (x, z) => 12 + ground(-z, x + 513),
      patchAt: () => true,
    }, family, new THREE.Scene(), 1024)
    sheet.rebuild([])
    const g = sheet.mesh.geometry, p = g.getAttribute('position'), version = sheet.map.version
    const fixed = g.drawRange.count
    Object.assign(foot, { x: -510, z: 0, y: 12 + ground(0, 3), hx: 1, hz: 0 })
    try {
      sheet.update(-513, 0, 10, 0, .4)
      expect(g.drawRange.count).toBeGreaterThan(fixed)
      const first = g.index!.getX(fixed)
      const before = p.getZ(first)
      sheet.update(-513, 0, 10, 1, 2.5)
      expect(p.getZ(first)).toBeGreaterThan(before)
      for (let i = fixed; i < g.drawRange.count; i++) {
        const k = g.index!.getX(i)
        const gap = p.getY(k) - ground(p.getX(k), p.getZ(k))
        expect(gap).toBeGreaterThan(0)
        expect(gap).toBeLessThan(.025)
      }
      foot.y += 1
      sheet.update(-513, 0, 10, 1, 2.5)
      expect(g.drawRange.count).toBe(fixed)
      expect(sheet.map.version).toBe(version)
    } finally { sheet.dispose() }
  })
})
