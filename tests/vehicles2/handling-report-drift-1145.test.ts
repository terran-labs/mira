/**
 * Invariant check for #1145: tools/handling-report.ts populates finite e-brake drift figures
 * for Buggy, every Cyber build, every Omega build, and Hovercraft. No tuned drift numbers are
 * pinned here; values are reported only, per AGENTS.md.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import {
  buggyDriftFigures,
  cyberDriftFigures,
  hovercraftDriftFigures,
  omegaDriftFigures,
  type Figure,
} from '../../tools/handling-report'
import { CYBER_DRIFT_BUILDS, OMEGA_DRIFT_BUILDS } from './driftScenarios'

beforeAll(initPhysics)

const DRIFT_SUFFIXES = [
  ': turned while held',
  ': greatest slip',
  ': slip after release',
  ': speed after release',
] as const

function expectFiniteDriftBlock(rows: Figure[], expectedPrefixes: readonly string[]) {
  expect(rows).toHaveLength(expectedPrefixes.length * DRIFT_SUFFIXES.length)
  for (let i = 0; i < expectedPrefixes.length; i++) {
    const prefix = expectedPrefixes[i]
    for (let j = 0; j < DRIFT_SUFFIXES.length; j++) {
      const row = rows[i * DRIFT_SUFFIXES.length + j]
      expect(row.label).toBe(`${prefix}${DRIFT_SUFFIXES[j]}`)
      expect(typeof row.value, row.label).toBe('number')
      expect(Number.isFinite(row.value), row.label).toBe(true)
      expect(row.value as number, row.label).toBeGreaterThanOrEqual(0)
    }
  }
}

describe('handling report drift figures stay finite and populated (#1145)', () => {
  it('populates finite e-brake drift rows for Buggy', async () => {
    const rows = await buggyDriftFigures()
    expectFiniteDriftBlock(rows, ['E-brake drift at 28 m/s (0.8 s hold)'])
  })

  it('populates finite e-brake drift rows for every Cyber build', async () => {
    const rows = await cyberDriftFigures()
    expectFiniteDriftBlock(
      rows,
      CYBER_DRIFT_BUILDS.map((b) => `${b.name}, e-brake drift at 28 m/s (0.8 s hold)`),
    )
  })

  it('populates finite e-brake drift rows for every Omega build', async () => {
    const rows = await omegaDriftFigures()
    expectFiniteDriftBlock(
      rows,
      OMEGA_DRIFT_BUILDS.map((b) => `${b.name}, e-brake drift at 28 m/s (0.8 s hold)`),
    )
  })

  it('populates finite e-brake drift rows for Hovercraft tap and hold', async () => {
    const rows = await hovercraftDriftFigures()
    expectFiniteDriftBlock(rows, [
      'E-brake drift at 28 m/s (0.4 s tap)',
      'E-brake drift at 28 m/s (0.8 s hold)',
    ])
  })
})
