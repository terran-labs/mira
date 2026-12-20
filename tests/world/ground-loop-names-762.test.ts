/**
 * Nested shader loops in the Sierra ground keep distinct WGSL variable names (#762). In TSL, `({ i: j })` only
 * renames the JS binding: two nested Loops both emit `var i`, the inner shadows the outer, and a 3x3 cell search
 * visits only its three diagonal neighbours. The talus stones (elevationZonesShader.ts stoneCells) were broken that
 * way until 19 December 2026.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { buildStages } from '../lib/shaderScope'

/** Loop variables declared inside an enclosing loop with the same name, in WGSL source. */
export function shadowedLoopVars(wgsl: string): string[] {
  const found: string[] = []
  const open: { name: string; depth: number }[] = []
  let depth = 0
  const token = /for\s*\(\s*var\s+(\w+)|[{}]/g
  for (let m = token.exec(wgsl); m; m = token.exec(wgsl)) {
    if (m[1]) {
      if (open.some(o => o.name === m![1])) found.push(m[1])
      open.push({ name: m[1], depth: depth + 1 })
    } else if (m[0] === '{') depth++
    else {
      depth--
      while (open.length && open[open.length - 1].depth > depth) open.pop()
    }
  }
  return found
}

it('finds a shadowed loop variable in a sample', () => {
  expect(shadowedLoopVars('for ( var i : i32 = 0; i < 2; i ++ ) { for ( var i : i32 = 0; i < 2; i ++ ) { } }')).toEqual(['i'])
  expect(shadowedLoopVars('for ( var a : i32 = 0; a < 2; a ++ ) { for ( var b : i32 = 0; b < 2; b ++ ) { } } for ( var a : i32 = 0; a < 1; a ++ ) { }')).toEqual([])
})

it('builds the Sierra ground with no nested loop shadowing another', () => {
  const saved = qualityProfile.value
  try {
    for (const profile of [1, 2]) {
      params.set(qualityProfile.def.id, profile)
      const surface = createTerrainMaterial()
      const geo = new THREE.PlaneGeometry(4, 4)
      for (const n of ['volcanic', 'road', 'cavity']) geo.setAttribute(n, new THREE.BufferAttribute(new Float32Array(4), 1))
      surface.setLook(2, false, false, 230, false, true, 4)
      const { fragment } = buildStages(new THREE.Mesh(geo, surface.material), THREE.WGSLNodeBuilder)
      expect(shadowedLoopVars(fragment)).toEqual([])
    }
  } finally {
    params.set(qualityProfile.def.id, saved)
  }
})
