/**
 * World arch (#993): where the ways off a far arch's deck end in the picture, and where the stone's own end.
 *
 *   npx tsx tools/dev/world-arch/farview-deck.ts [recipe:seed ...]
 *
 * Both are walked by the same functions (contract.ts `archShore`, `archRampRun`). The stone walks over the world's
 * own ground, the picture over its copy of it, which is held down beside the deck so that no dune lies across it
 * (farMesh.ts `heldUnderDeck`). So they part only where the two grounds do. A WAY line for each end gives metres out
 * from the opening and up from its sill: the picture's, the stone's, and what the picture's would be with nothing held
 * down. No picture and no browser. It generates each world twice: run it on a build machine, not beside somebody at work.
 */
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_OPENING_HEIGHT, archRampRun, archShore } from '../../../src/world/arch/contract'
import { buildFarDeck, farDrawnHeight } from '../../../src/world/arch/farMesh'
import { buildFarWorld, farHeightAt } from '../../../src/world/arch/farWorld'

const worlds = process.argv.slice(2)
for (const text of worlds.length > 0 ? worlds : [...['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp'].map(name => `${name}:${canonicalSeed(name)}`), 'volcanic:982014']) {
  const [recipe, seed] = text.split(':'), dest = { recipe, seed: Number(seed ?? 1) }
  const far = buildFarWorld(dest), real = asPlayed(generateTerrain(dest.seed, archWorldSettings(dest))), { site } = far, { p, n } = site.pose, sill = p[1] - ARCH_OPENING_HEIGHT / 2, deck = buildFarDeck(far, site)
  for (const dir of [1, -1] as const) {
    const from = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK, causeway = site.wet && dir > 0
    const walk = (heightAt: (x: number, z: number) => number): [number, number] => {
      const ground = (out: number): number => heightAt(p[0] + n[0] * dir * out, p[2] + n[2] * dir * out) - sill, shore = causeway ? archShore(ground) : from, { length, end } = archRampRun(out => ground(shore + out))
      return [shore + length, end]
    }
    // The farthest point on top of the picture's own way, on its middle line.
    let foot: [number, number] = [0, 0]
    for (let i = 0; i < deck.local.length; i += 3) if (Math.abs(deck.local[i]) < 1e-3 && deck.local[i + 2] * dir > foot[0] && deck.normals[i + 1] > 0.6) foot = [deck.local[i + 2] * dir, deck.local[i + 1]]
    const stone = walk((x, z) => farHeightAt(real, x, z)), loose = walk((x, z) => farDrawnHeight(far, x, z)), say = ([out, up]: [number, number]): string => `${out.toFixed(2)} m out at ${up.toFixed(2)}`
    console.log(`WAY ${text}, ${dir > 0 ? 'front' : 'back'}${causeway ? ', a causeway' : ''}: the picture's ends ${say(foot)}, the stone's ${say(stone)}: ${(foot[0] - stone[0]).toFixed(2)} m and ${(foot[1] - stone[1]).toFixed(2)} m apart; with nothing held down ${say(loose)}`)
  }
}
