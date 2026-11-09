/** The `firefly` module: Firefly aBMC racks, reached through their Redfish API and a jump host next to the boards. */
import type { Module } from 'boardlab-core/core/module.ts'
import type { Shell } from '../jump-host/shell.ts'
import { fireflyAbmc } from './driver.ts'

/** Each id is one rack, configured on the page; its boards are listed as `<id>-<device>`. */
export function firefly(options: { shell: Shell, instances?: string[] }): Module<void> {
  return {
    id: 'firefly',
    title: 'Firefly aBMC',
    setup(lab) { for (const id of options.instances ?? ['firefly']) lab.backends.register(id, fireflyAbmc(options.shell)) },
  }
}
