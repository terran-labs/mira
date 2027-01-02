import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Check each sprite separately so one guarded material cannot hide a sibling.
// Hand-built quads often split geometry and shaders across methods, so also
// check the module that builds a transparent, camera-facing or instanced plane.
function offenders(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/(?! soft-particle-exempt:)[^\n]*/g, '')
  const exemption = /\/\/ soft-particle-exempt: \S[^\n]+/
  const depth = /\b(?:softenParticle|softParticleDepthFactor|sceneAlongRay)\s*\(/
  const missing: string[] = []
  const sprites = [...code.matchAll(/\bnew\s+(?:\w+\.)?(?:Sprite|Points)(?:Node)?Material\s*\(/g)]
  for (const [i, sprite] of sprites.entries()) {
    const at = sprite.index!
    const line = code.lastIndexOf('\n', at)
    const above = code.slice(code.lastIndexOf('\n', line - 1) + 1, line)
    if (exemption.test(above)) continue
    const body = code.slice(at, sprites[i + 1]?.index)
    if (!depth.test(body)) missing.push(sprite[0])
  }
  const quad = /\b(cameraWorldMatrix|cameraRight|camRight|uprightQuad|billboard)\b/i.test(code)
    || (code.includes('InstancedBufferGeometry') && code.includes('PlaneGeometry'))
  if (quad && /transparent\s*:\s*true|applyFireBlend\(/.test(code) && !depth.test(code)
    && !exemption.test(code) && /new\s+(?:\w+\.)?\w*Material\s*\(/.test(code)) missing.push('transparent quad')
  return missing
}

it('requires depth contact or a documented exemption on sprites and particle quads', () => {
  const missing: string[] = []
  for (const file of globSync('src/**/*.{ts,tsx,js}')) {
    const source = readFileSync(file, 'utf8')
    if (!source.includes('Material')) continue
    for (const kind of offenders(source)) missing.push(file + ' ' + kind)
  }
  expect(missing).toEqual([])
})

it('rejects a second hard sprite and an unguarded hand-built billboard', () => {
  expect(offenders('const a = new T.SpriteNodeMaterial(); softenParticle(a, .1); new SpriteMaterial()')).toHaveLength(1)
  expect(offenders('new MeshBasicNodeMaterial({ transparent: true }); cameraWorldMatrix.mul(q)')).toHaveLength(1)
})
