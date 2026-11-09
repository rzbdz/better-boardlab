/** The `bmc` module: SpacemiT BMC racks, reached through their web API and a jump host next to the boards. */
import type { Module } from 'boardlab-core/core/module.ts'
import type { Shell } from '../jump-host/shell.ts'
import { spacemitBmc } from './driver.ts'

/** Each id is one rack, configured on the page; its boards are listed as `<id>-<device>`. */
export function bmc(options: { shell: Shell, instances?: string[] }): Module<void> {
  return {
    id: 'bmc',
    title: 'SpacemiT BMC 集群',
    setup(lab) { for (const id of options.instances ?? ['bmc']) lab.backends.register(id, spacemitBmc(options.shell)) },
  }
}
