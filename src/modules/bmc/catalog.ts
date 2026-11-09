/** Offers the bmc module to boardd: SpacemiT BMC racks, reached through their web API and a jump host. */
import { instances, type CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { sharedShell } from '../jump-host/shell.ts'
import { bmc } from './index.ts'

export const entry: CatalogEntry = {
  id: 'bmc', about: 'SpacemiT BMC 集群（instances：每个集群一个实例名）',
  create: (settings, context) => bmc({ shell: sharedShell(context.stateDir), instances: instances(settings, 'bmc') }),
}
