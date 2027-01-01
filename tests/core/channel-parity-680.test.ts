/**
 * Blocking channel parity invariant (#680).
 *
 * Beta (beta.mira.cc) and production (mira.cc) must run identical feature defaults.
 * Every registered parameter resolves identically on both channels, and no source
 * file under shared/, src/, or server/ may reintroduce a betaDefault split.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { defaultForChannel, params } from '../../shared/params'
import '../../shared/previewParams'
import '../../shared/omegaParams'
import '../../shared/launchParams'
import '../../shared/hoverSubParams'
import '../../shared/jetSubParams'
import '../../shared/jetLiquidParams'
import '../../shared/water/surfParams'
import '../../src/audio/params'
import '../../src/fx/post/params'
import '../../src/world/sky/airlessFloorParams'
import '../../src/world/sky/milkyWayParams'
import '../../src/world/sky/skyPlanetAtlas'
import '../../src/world/seabed/keelBend'
import '../../src/world/murmur/params'
import '../../src/world/water/params'
import '../../src/world/water/spray'
import '../../src/world/flora/wheelPrints'
import '../../src/world/terrain/caves/caveBounce'
import '../../src/world/terrain/BenthicReef'
import '../../src/world/terrain/material'
import '../../src/gear/bungee/params'
import '../../src/gear/portal/params'
import '../../src/audio/score/Score'
import '../../src/vehicles/cyber/solarTonneau'
import '../../src/vehicles/cyber/params'
import '../../src/vehicles/skins/showroom'
import '../../src/vehicles/Hovercraft'
import '../../src/vehicles/rey/params'
import '../../src/vehicles/effects/materializeHoldParam'
import '../../src/vehicles/effects/materializeParams'
import '../../src/vehicles/effects/markParams'
import '../../src/vehicles/effects/rideVisibility'
import '../../src/core/ChaseCamera'

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collectTsFiles(full, out)
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(full)
  }
  return out
}

describe('beta and production channel default parity (#680)', () => {
  it('resolves every registered parameter identically on production and beta', () => {
    const registered = params.all()
    expect(registered.length).toBeGreaterThan(100)
    for (const { def } of registered) {
      expect('betaDefault' in def, `${def.id} must not declare betaDefault`).toBe(false)
      expect(defaultForChannel(def, 'production'), def.id).toBe(def.default)
      expect(defaultForChannel(def, 'beta'), def.id).toBe(def.default)
    }
  })

  it('registers a lit underwater view with a usable focus range on both channels (#1819)', () => {
    for (const channel of ['production', 'beta'] as const) {
      const value = (id: string) => Number(defaultForChannel(params.get(id)!.def, channel))
      expect(value('water.nightLight')).toBeGreaterThan(0)
      expect(value('post.underwaterFocus')).toBeGreaterThan(0)
      expect(value('post.underwaterFocusWidth')).toBeGreaterThan(0)
      expect(value('post.underwaterFocusFar')).toBeGreaterThan(value('post.underwaterFocusNear'))
    }
  })

  // The owner, 24 December 2026: "Are space bases turned off right now? If so, this is wrong."
  // Every new world lands beside its own base, on beta and production alike. The older court stays off.
  it('opens every new world with its arrival base', () => {
    expect(params.get('world.spaceBases')?.def.default).toBe(2)
    expect(params.get('world.arrivalCourt')?.def.default).toBe(0)
  })

  it('contains zero betaDefault definitions across shared/, src/, and server/', () => {
    const root = new URL('../..', import.meta.url).pathname
    const offenders: string[] = []
    for (const dir of ['shared', 'src', 'server']) {
      for (const file of collectTsFiles(join(root, dir))) {
        const text = readFileSync(file, 'utf8')
        if (/\bbetaDefault\b/.test(text)) offenders.push(file.slice(root.length))
      }
    }
    expect(offenders).toEqual([])
  })
})
