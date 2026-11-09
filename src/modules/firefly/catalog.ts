/** Offers the firefly module to boardd: Firefly aBMC racks, reached through their web API and a jump host. */
import { instances, type CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { sharedShell } from '../jump-host/shell.ts'
import { firefly } from './index.ts'

export const entry: CatalogEntry = {
  id: 'firefly', about: 'Firefly aBMC（instances：每个集群一个实例名）',
  create: (settings, context) => firefly({ shell: sharedShell(context.stateDir), instances: instances(settings, 'firefly') }),
}
