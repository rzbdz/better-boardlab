/**
 * The `liquid-modern` module: the settings of the liquid-modern page, as a module so that page keeps them the way every
 * other setting is kept — a view under this module's id. The module has nothing to run on the server: its `ui.ts` is
 * the whole of it, and boardd loads it for that view alone.
 */
import type { Module } from 'boardlab-core/core/module.ts'

export function modern(): Module {
  return {
    id: 'modern',
    title: 'Modern',
    setup() {
      return {}
    },
  }
}
