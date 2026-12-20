/**
 * #775: nested Three.js TSL Loop() calls must never shadow an enclosing Loop()'s counter variable.
 *
 * Three.js LoopNode names every single-parameter loop counter `i` unless an explicit `name`
 * property is passed on the loop descriptor (or multiple descriptors are passed to a single
 * `Loop(outer, inner, ({ i, j }) => ...)` call). Destructuring `({ i: j })` only renames the
 * JavaScript variable; WGSL still emits nested `for ( var i : i32 = ... )`, silently collapsing
 * 2D neighborhood searches to the 1D diagonal `(i, i)`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors, stripWgslComments } from '../lib/shaderScope'

const SRC_ROOT = resolve(import.meta.dirname, '../../src')

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsFiles(full))
    else if (entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

/**
 * The source with comments, strings and template literals blanked to spaces, same length, so
 * brackets and calls can be matched on it while offsets still index the original text.
 * (TypeScript 7 in this repo ships no compiler API, so the scan is done on text.)
 */
function maskSource(src: string): string {
  const out = src.split('')
  let i = 0
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ' }
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; blank(i, end); i = end; continue }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; blank(i, end); i = end; continue }
    if (c === "'" || c === '"' || c === '`') {
      let k = i + 1
      while (k < src.length && src[k] !== c) k += src[k] === '\\' ? 2 : 1
      blank(i + 1, k); i = k + 1; continue
    }
    i++
  }
  return out.join('')
}

const OPEN = '([{', CLOSE = ')]}'

/** Index of the bracket closing the one at `open` (in masked text), or -1. */
function closingBracket(masked: string, open: number): number {
  let depth = 0
  for (let k = open; k < masked.length; k++) {
    if (OPEN.includes(masked[k])) depth++
    else if (CLOSE.includes(masked[k])) { depth--; if (depth === 0) return k }
  }
  return -1
}

/** The top-level arguments of a call whose parentheses span (open, close), as [from, to) ranges. */
function callArguments(masked: string, open: number, close: number): Array<[number, number]> {
  const args: Array<[number, number]> = []
  let depth = 0, from = open + 1
  for (let k = open + 1; k < close; k++) {
    if (OPEN.includes(masked[k])) depth++
    else if (CLOSE.includes(masked[k])) depth--
    else if (masked[k] === ',' && depth === 0) { args.push([from, k]); from = k + 1 }
  }
  if (masked.slice(from, close).trim()) args.push([from, close])
  return args
}

/** The WGSL counter a Loop() parameter declares: its descriptor's `name`, else i, j, k by slot. */
function loopCounterName(original: string, range: [number, number], slotIndex: number): string {
  const text = original.slice(range[0], range[1])
  const named = /^\s*\{[\s\S]*?\bname\s*:\s*(['"`])([A-Za-z_]\w*)\1/.exec(text)
  return named ? named[2] : String.fromCharCode('i'.charCodeAt(0) + slotIndex)
}

function importsTslLoop(source: string): boolean {
  return /import\s*\{[^}]*\bLoop\b[^}]*\}\s*from\s*['"]three\/tsl['"]/.test(source)
}

/**
 * Nested Loop() calls in one source file whose counter repeats an enclosing Loop()'s. A Fn()
 * starts a fresh scope (it compiles as its own WGSL function). Nesting through a helper called
 * inside a loop body is not seen here; the built-shader sweep in this file covers that.
 */
export function findNestedTslLoopCollisions(sourceText: string, fileLabel: string, requireImport = true): string[] {
  if (requireImport && !importsTslLoop(sourceText)) return []
  const masked = maskSource(sourceText)
  const offenders: string[] = []
  const lineOf = (index: number) => sourceText.slice(0, index).split('\n').length
  const callRe = /\b(Loop|Fn)\s*\(/g

  const scan = (from: number, to: number, active: ReadonlyArray<{ name: string; line: number }>): void => {
    let at = from
    while (at < to) {
      callRe.lastIndex = at
      const m = callRe.exec(masked)
      if (!m || m.index >= to) return
      const open = m.index + m[0].length - 1
      const close = closingBracket(masked, open)
      if (close < 0 || close > to) return
      if (m[1] === 'Fn') {
        scan(open + 1, close, [])
      } else {
        const args = callArguments(masked, open, close)
        const line = lineOf(m.index)
        const own: Array<{ name: string; line: number }> = []
        for (let idx = 0; idx < args.length - 1; idx++) {
          const counter = loopCounterName(sourceText, args[idx], idx)
          const outer = active.find(v => v.name === counter)
          if (outer) offenders.push(`${fileLabel}:${line} Loop counter '${counter}' shadows enclosing Loop at line ${outer.line}`)
          if (own.some(v => v.name === counter)) offenders.push(`${fileLabel}:${line} Loop declares duplicate counter '${counter}'`)
          own.push({ name: counter, line })
        }
        const body = args[args.length - 1]
        if (body) scan(body[0], body[1], [...active, ...own])
      }
      at = close + 1
    }
  }

  scan(0, masked.length, [])
  return offenders
}

/** Nested for-loops that redeclare an enclosing loop's counter, in WGSL (`var i`) or GLSL (`int i`). */
export function findWgslShadowedForLoops(wgsl: string): string[] {
  const clean = stripWgslComments(wgsl)
  const offenders: string[] = []
  const scopeStack: Array<string | null> = []
  let pendingForVar: string | null = null

  const tokenRe = /for\s*\(\s*(?:var|int|uint)\s+([A-Za-z_]\w*)\b|\{|\}/g
  for (const m of clean.matchAll(tokenRe)) {
    const tok = m[0]
    if (m[1]) {
      pendingForVar = m[1]
    } else if (tok === '{') {
      if (pendingForVar && scopeStack.includes(pendingForVar)) {
        offenders.push(`nested WGSL for-loop shadows counter '${pendingForVar}'`)
      }
      scopeStack.push(pendingForVar)
      pendingForVar = null
    } else if (tok === '}') {
      scopeStack.pop()
    }
  }
  return offenders
}

describe('nested TSL Loop() counter isolation (#775)', () => {
  it('catches unnamed and colliding nested Loop() calls while allowing multi-param, named, and sibling loops', () => {
    const badRenamedDestructure = `
      import { Loop } from 'three/tsl'
      Loop({ start: -1, end: 2 }, ({ i: j }) => {
        Loop({ start: -1, end: 2 }, ({ i }) => { void i; void j })
      })
    `
    expect(findNestedTslLoopCollisions(badRenamedDestructure, 'bad1.ts')).toHaveLength(1)

    const badCountNest = `
      import { Loop } from 'three/tsl'
      Loop(3, ({ i: yi }) => { Loop(3, ({ i: xi }) => { void yi; void xi }) })
    `
    expect(findNestedTslLoopCollisions(badCountNest, 'bad2.ts')).toHaveLength(1)

    const badSameExplicitName = `
      import { Loop } from 'three/tsl'
      Loop({ start: 0, end: 3, name: 'k' } as never, () => {
        Loop({ start: 0, end: 2, name: 'k' } as never, () => {})
      })
    `
    expect(findNestedTslLoopCollisions(badSameExplicitName, 'bad3.ts')).toHaveLength(1)

    const goodCases = `
      import { Loop } from 'three/tsl'
      Loop({ start: -1, end: 2 }, { start: -1, end: 2 }, ({ i, j }) => { void i; void j })
      Loop({ start: 0, end: 3, name: 'yi' } as never, ({ yi }: any) => {
        Loop({ start: 0, end: 3, name: 'xi' } as never, ({ xi }: any) => { void yi; void xi })
      })
      Loop(4, ({ i }) => { void i })
      Loop(4, ({ i }) => { void i })
    `
    expect(findNestedTslLoopCollisions(goodCases, 'good.ts')).toEqual([])
  })

  it('has zero nested TSL Loop() counter collisions anywhere in src/', () => {
    const offenders: string[] = []
    for (const file of collectTsFiles(SRC_ROOT)) {
      const source = readFileSync(file, 'utf8')
      if (!source.includes('Loop(')) continue
      offenders.push(...findNestedTslLoopCollisions(source, relative(SRC_ROOT, file)))
    }
    expect(offenders).toEqual([])
  })

  it('compiles terrain Voronoi cellsFn and lavaBanks crackle with distinct i and j counters in WGSL and GLSL', () => {
    const ground = createTerrainMaterial()
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    try {
      ground.setLook(0, true, true, 1e6)
      ground.setLavaBanks()
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
      const wgsl = buildStages(new T.Mesh(geo, ground.material), T.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(findWgslShadowedForLoops(wgsl.fragment)).toEqual([])
      expect(wgsl.fragment).toMatch(/for\s*\(\s*var\s+i\s*:\s*i32\s*=\s*-1\s*;\s*i\s*<\s*2\s*;/)
      expect(wgsl.fragment).toMatch(/for\s*\(\s*var\s+j\s*:\s*i32\s*=\s*-1\s*;\s*j\s*<\s*2\s*;/)
      expect(wgsl.fragment).not.toMatch(/vec2<f32>\(\s*f32\(\s*i\s*\)\s*,\s*f32\(\s*i\s*\)\s*\)/)
      // WebGL 2 builds the same loops as GLSL `for ( int i = -1; ...)`.
      const glsl = buildStages(new T.Mesh(geo, ground.material), T.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      expect(findWgslShadowedForLoops(glsl.fragment)).toEqual([])
      expect(glsl.fragment).toMatch(/for\s*\(\s*int\s+j\s*=\s*-\s*1\s*;/)
    } finally {
      ground.dispose()
      geo.dispose()
    }
  })

  it('flags a shadowed counter in WGSL and GLSL text', () => {
    expect(findWgslShadowedForLoops('for ( var i : i32 = 0; i < 2; i ++ ) { for ( var i : i32 = 0; i < 2; i ++ ) { } }')).toHaveLength(1)
    expect(findWgslShadowedForLoops('for ( int i = 0; i < 2; i ++ ) { for ( int i = 0; i < 2; i ++ ) { } }')).toHaveLength(1)
    expect(findWgslShadowedForLoops('for ( int i = 0; i < 2; i ++ ) { for ( int j = 0; j < 2; j ++ ) { } }')).toEqual([])
  })
})
