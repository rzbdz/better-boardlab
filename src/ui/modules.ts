/** The UI parts of the modules the page knows; each shows only when boardd has its module. */
import { homeAssistantUi } from '../modules/home-assistant/ui.tsx'
import { localUi } from '../modules/local/ui.tsx'
import { scriptSlotsUi } from '../modules/script-slots/ui.tsx'
import type { ModuleUi } from './extensions.ts'

export const MODULE_UIS: ModuleUi[] = [localUi, homeAssistantUi, scriptSlotsUi]
