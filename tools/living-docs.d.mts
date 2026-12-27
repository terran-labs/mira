// Types for tools/living-docs.mjs, for the vitest cross-check in tests/core/living-docs-quality.test.ts.
export interface LivingDocument { path: string; purpose?: string; generated?: string[]; watches?: string[] }
export declare function registry(root?: string): LivingDocument[]
export declare function levelsTable(source: string): string
export declare function mobileLevelsTable(source: string): string
export declare function presetsTable(source: string, ids: readonly string[]): string
export declare function mobilePresetsTable(source: string, ids: readonly string[]): string
export declare function axisTable(source: string): string
export declare function phoneSceneTable(source: string): string
export declare function lodTransitionTable(source: string): string
export declare const PRESET_ROWS: readonly string[]
export declare function fill(text: string, generators?: Record<string, () => string>): string
export declare function problems(root?: string): string[]
export declare function drift(): { path: string; since: string; commits: string[] }[]
export declare function testLimitsTable(viteConfig: string, tiers: string): string
export declare function releaseChecksTable(tiers: string, coreNames: readonly string[], scriptOf: (path: string) => string): string
export declare const PRODUCTION_CHECK_TOOLS: Readonly<Record<string, string>>
