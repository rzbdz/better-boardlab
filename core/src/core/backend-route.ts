/** The shapes of a backend instance and a board's route. */
import type { Backend, BoardTarget, LabConfig } from './backend.ts'

export interface Instance {
  id: string
  backend: Backend
  /** Configured on the page with access settings and switched on there; the default one has none. */
  configurable: boolean
  /** The kind it was added as, at runtime (see `offer`); null for one a module registered itself. */
  kind: string | null
  /** The module that brought this backend (its id), or null for one boardd's own code registers: a page groups a module's labs under that module's section. */
  owner: string | null
}

/** A lock target as its backend addresses it, with what reaching the backend takes. */
export interface Route { id: string, backend: Backend, config: LabConfig, target: BoardTarget, isBoard: boolean }
