/**
 * A site's submodules: the code a plugin vendors (`modules/<name>/vendor/<kit>`) and anything else a site records as
 * one. `git clone` leaves a submodule directory empty, and a plugin is useless without the code it vendors, so the
 * site copy checks them out and a bundle refuses one that is missing.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

type Run = (args: string[]) => Promise<{ code: number, stderr: string, stdout: string }>

/**
 * Check out every submodule the copy records. Null when it did, else what git said. A site's submodule may be a plain
 * path (`file://`), which git refuses for a clone unless asked: the site's own code runs here, so that is not a
 * boundary this adds.
 */
export async function checkoutSubmodules(dir: string, git: Run): Promise<string | null> {
  if (!existsSync(join(dir, '.gitmodules'))) return null
  const done = await git(['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive', '--quiet'])
  return done.code === 0 ? null : (done.stderr || done.stdout).trim().split('\n').slice(-2).join(' / ')
}

/** Vendor directories (`modules/<name>/vendor/<kit>`) a site records but has not checked out. */
export function emptyVendors(dir: string): string[] {
  const out: string[] = []
  const modules = join(dir, 'modules')
  if (!existsSync(modules)) return out
  for (const plugin of readdirSync(modules).sort()) {
    const vendor = join(modules, plugin, 'vendor')
    if (!existsSync(vendor)) continue
    for (const kit of readdirSync(vendor).sort()) {
      const at = join(vendor, kit)
      // A README or a note beside the submodules is a file, not a vendor directory.
      if (!statSync(at).isDirectory()) continue
      // A submodule that was never initialised is an empty directory, and its own .git is not there.
      if (!existsSync(join(at, '.git')) && !readdirSync(at).length) out.push(`modules/${plugin}/vendor/${kit}`)
    }
  }
  return out
}
