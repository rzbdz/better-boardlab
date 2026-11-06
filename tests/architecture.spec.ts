import { describe, expect, it } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error: a plain ES module script without type declarations
import { checkArchitecture } from '../scripts/check-architecture.mjs'

type Violation = { file: string, line: number, rule: string, message: string }
const root = join(import.meta.dirname, '..')

describe('architecture', () => {
  it('holds for the repository', () => {
    expect(checkArchitecture(root) as Violation[]).toEqual([])
  })

  it('catches layering, module and naming violations', () => {
    const copy = mkdtempSync(join(tmpdir(), 'arch-'))
    try {
      cpSync(join(root, 'architecture.json'), join(copy, 'architecture.json'))
      cpSync(join(root, 'src'), join(copy, 'src'), { recursive: true })
      const write = (path: string, text: string) => { mkdirSync(join(copy, path, '..'), { recursive: true }); writeFileSync(join(copy, path), text) }
      // The core reaching into a module, naming a product, and reading the environment.
      write('src/core/leak.ts', "import { bsp } from '../modules/bsp/index.ts'\nexport const port = process.env.BSP_PORT\nexport const kind = 'bsp'\n")
      // The page importing the core, and a Node built-in.
      write('src/ui/leak.ts', "import { BoardLab } from '../core/lab.ts'\nimport { readFileSync } from 'node:fs'\nexport { BoardLab, readFileSync }\n")
      // A module using another it neither declares nor requires, and a module nobody set up or catalogued.
      write('src/modules/bmc/leak.ts', "import { LOCAL } from '../local/index.ts'\nexport { LOCAL }\n")
      write('src/modules/zigbee/index.ts', 'export const relay = 1\n')
      const found = (checkArchitecture(copy) as Violation[]).map(item => `${item.file} ${item.rule}: ${item.message}`)
      expect(found).toEqual(expect.arrayContaining([
        expect.stringMatching(/^src\/core\/leak\.ts layers: core may not import modules/),
        expect.stringMatching(/^src\/core\/leak\.ts core: names a product/),
        expect.stringMatching(/^src\/core\/leak\.ts core: reads the environment/),
        expect.stringMatching(/^src\/ui\/leak\.ts layers: ui may not import core/),
        expect.stringMatching(/^src\/ui\/leak\.ts layers: ui runs in a browser/),
        expect.stringMatching(/^src\/modules\/bmc\/leak\.ts modules: module bmc imports module local without declaring it/),
        expect.stringMatching(/^src\/modules\/zigbee modules: module zigbee is not declared/),
        expect.stringMatching(/^src\/modules\/zigbee\/index\.ts modules: module zigbee must set itself up with id 'zigbee'/),
      ]))
    } finally { rmSync(copy, { recursive: true, force: true }) }
  })
})
