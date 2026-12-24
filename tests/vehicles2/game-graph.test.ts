/**
 * What the running game loads. The owner's rule of 15 November 2026: one approved design per
 * vehicle, and code for designs that are not shipped must not be in what the game loads.
 *
 * This walks the static and dynamic imports from the game's entry (index.html loads
 * src/main.ts) through every ordinary-play path. The opt-in Sun portal opens the separate
 * Lab document only after a deliberate visit.
 *
 * Code inside `if (import.meta.env.DEV) { ... }` is not followed: a production build replaces the
 * flag with false and drops the block, so nothing it imports ships (a local production build of
 * 7ef139712 emitted no trace of the development logo study panel Shell.ts loads there, #747).
 * Only a real if statement with that exact condition is recognised (parsed, not pattern-matched); a
 * negated or combined condition, any `else`, and everything after the block are still followed.
 */
import {existsSync,readFileSync} from 'node:fs'
import {dirname,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe,expect,it} from 'vitest'
import {parseAst} from 'vite'
import {TANK_AVAILABLE,VEHICLE_KINDS} from '../../src/vehicles'

const root=fileURLToPath(new URL('../../',import.meta.url))
const IMPORT=/(?:import|export)\s+(?:type\s+)?(?:[^'"()]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g
function file(base:string){for(const end of ['','.ts','.tsx','.js','.mjs','/index.ts'])if(existsSync(base+end)&&!/\/$/.test(base+end)&&(end!==''||/\.[a-z]+$/.test(base)))return base+end;return null}
/**
 * Where the bodies of real `if (import.meta.env.DEV) { ... }` statements lie in `source`, as
 * [start, end) offsets: a production build replaces the flag with false and drops them. Parsed with
 * Vite's own parser (parseAst, TypeScript syntax), so a guard written in a string or a comment is
 * not one, and an apostrophe in a comment is only a comment. A module that does not parse keeps
 * every import: when in doubt the check follows it.
 */
export function devOnlyRanges(source:string):[number,number][]{
 if(!source.includes('import.meta.env.DEV'))return []
 let ast:unknown
 try{ast=parseAst(source,{lang:'ts'} as never)}catch{return []}
 const ranges:[number,number][]=[]
 const visit=(node:unknown)=>{
  if(!node||typeof node!=='object')return
  if(Array.isArray(node)){for(const n of node)visit(n);return}
  const n=node as {type?:string;test?:{start:number;end:number};consequent?:{start:number;end:number}}
  if(n.type==='IfStatement'&&n.test&&n.consequent&&source.slice(n.test.start,n.test.end).replace(/\s+/g,'')==='import.meta.env.DEV')
   ranges.push([n.consequent.start,n.consequent.end])
  for(const v of Object.values(node))if(v&&typeof v==='object')visit(v)
 }
 visit(ast)
 return ranges
}
/** The relative imports a module's text makes, static and dynamic, outside development-only blocks. Type-only imports ship nothing. */
export function importsOf(source:string){
 const dev=devOnlyRanges(source)
 // Block comments are blanked to the same length, so every match keeps its original position.
 const text=source.replace(/\/\*[\s\S]*?\*\//g,c=>c.replace(/[^\n]/g,' '))
 const out:{path:string;dynamic:boolean}[]=[]
 for(const m of text.matchAll(IMPORT)){
  if(/^import\s+type\s/.test(m[0])||/^export\s+type\s/.test(m[0]))continue
  if(dev.some(([from,to])=>m.index!>=from&&m.index!<to))continue
  out.push({path:(m[1]??m[2]).replace(/\?.*$/,''),dynamic:m[2]!==undefined})
 }
 return out
}
/** Every source file reachable from `entry`, as repository paths. Type-only imports are skipped: they ship nothing. */
function reachable(entry:string){
 const seen=new Set<string>(),queue=[resolve(root,entry)]
 while(queue.length){
  const at=queue.pop()!;if(seen.has(at))continue;seen.add(at)
  if(!/\.(ts|tsx|js|mjs)$/.test(at))continue
  for(const imp of importsOf(readFileSync(at,'utf8'))){
   const target=file(resolve(dirname(at),imp.path))
   // Keep following other dynamic imports. A static portal import or a second route
   // to a workbench would put the Lab in ordinary play and must still fail this check.
   if(at===resolve(root,'src/ui/Shell.ts') && imp.dynamic && imp.path==='./galaxy/creationPortal')continue
   if(target)queue.push(target)
  }
 }
 return [...seen].map(f=>relative(root,f)).sort()
}

describe('what the game loads',()=>{
 const game=reachable('src/main.ts')
 it('is a real graph: the vehicles and their shared code are in it',()=>{
  for(const f of ['src/vehicles/index.ts','src/vehicles/Vehicle.ts','src/vehicles/MiraBuggy.ts','src/vehicles/Jet.ts','src/vehicles/Hovercraft.ts','src/vehicles/Tank.ts','src/vehicles/jetgen/GameJet.ts','src/vehicles/effects/index.ts'])expect(game,f).toContain(f)
  expect(game.length).toBeGreaterThan(100)
 })
 it('contains no design study, lab or viewer',()=>{
  // The jet's study designs live in jetgen/designs.ts; the game takes its one design from jetgen/shipped.ts.
  const studies=game.filter(f=>/^src\/vehicles\/(hovergen|tankDesigns)\/|^src\/vehicles\/jetgen\/designs\.ts$|^src\/dev\/|^labs\/|^tools\/|\/viewer\.ts$|^src\/vehicles\/ClassicBuggy/.test(f))
  expect(studies).toEqual([])
 })
 it('offers each available vehicle once',()=>{
  expect(VEHICLE_KINDS).toEqual([{kind:'buggy',name:'Buggy'},{kind:'jet',name:'Jet'},{kind:'hovercraft',name:'Hovercraft'},...(TANK_AVAILABLE?[{kind:'tank',name:'Tank'}]:[]),{kind:'cyber',name:'Cyber'},{kind:'omega',name:'Omega'},{kind:'rey',name:'Rey'}])
 })
})

describe('what a production build keeps',()=>{
 const panel="import('../dev/miraLogoStudyPanel')"
 const follows=(src:string)=>importsOf(src).map(i=>i.path)
 it('does not follow an import behind the exact development guard',()=>{
  expect(follows(`if (import.meta.env.DEV) {\n  void ${panel}.then(m => { m.x({ a: '}' }) })\n}`)).toEqual([])
 })
 it('still follows the same import unguarded, or behind any other condition, or in an else',()=>{
  // Negative controls: each of these ships in a production build, so the check must see it.
  expect(follows(`void ${panel}`)).toEqual(['../dev/miraLogoStudyPanel'])
  expect(follows(`if (!import.meta.env.DEV) { void ${panel} }`)).toEqual(['../dev/miraLogoStudyPanel'])
  expect(follows(`if (import.meta.env.DEV && open) { void ${panel} }`)).toEqual(['../dev/miraLogoStudyPanel'])
  expect(follows(`if (import.meta.env.DEV) { void import('./a') } else { void ${panel} }`)).toEqual(['../dev/miraLogoStudyPanel'])
  expect(follows(`if (import.meta.env.DEV) { void import('./a') }\nimport { m } from '../dev/miraLogoStudyPanel'`)).toEqual(['../dev/miraLogoStudyPanel'])
 })
 it('reads comments and strings as such: an apostrophe in a comment hides nothing, and a guard in text is no guard',()=>{
  expect(follows("if (import.meta.env.DEV) { // don't ship this\n  void import('./dev')\n}\nvoid import('./live')\n")).toEqual(['./live'])
  expect(follows("if (import.meta.env.DEV) { /* it's local */ void import('./dev') }\nvoid import('./live')")).toEqual(['./live'])
  expect(follows("const note = 'if (import.meta.env.DEV) {'\nvoid import('./live')\n// if (import.meta.env.DEV) { }\nvoid import('./also')")).toEqual(['./live', './also'])
  expect(follows("/* if (import.meta.env.DEV) { */ void import('./live') /* } */")).toEqual(['./live'])
 })
 it('follows everything in a module it cannot parse',()=>{
  expect(follows("if (import.meta.env.DEV) { void import('./dev')\nvoid import('./live')")).toEqual(['./dev', './live'])
 })
})
