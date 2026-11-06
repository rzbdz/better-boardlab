/**
 * What a module adds to the page. A module's UI part (`src/modules/<id>/ui.tsx`) shows only when boardd has loaded the
 * module, so the page fits whatever boardd it is served by.
 */
import type { ComponentType } from 'react'
import type { History, PageState } from './api.ts'
import type { Prompt, Run } from './kit.tsx'

export interface ViewProps { state: PageState, onPrompt: (prompt: Prompt) => void, onRun: Run }

export interface ModuleUi {
  /** The module whose UI this is. */
  module: string
  /** Sections of the settings tab. */
  settings?: ComponentType<ViewProps>
  /** Starting a scan, on the scan tab, and what the latest one found beside it. */
  scan?: ComponentType<ViewProps>
  scanResult?: ComponentType<ViewProps>
  /** Its part of the history tab, from what it adds to the history. */
  history?: ComponentType<{ history: History }>
}

/** The module UIs for the modules this boardd has loaded. */
export function loadedUis(uis: ModuleUi[], state: PageState): ModuleUi[] {
  return uis.filter(ui => state.modules.some(module => module.id === ui.module))
}
