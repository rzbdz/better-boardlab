/** Every command `boardlab` knows, by group: the CLI's own, then those modules contribute. */
import type { CommandGroup } from '../command.ts'
import { bspCommands } from '../../modules/bsp/cli.ts'
import { homeAssistantCommands } from '../../modules/home-assistant/cli.ts'
import { localCommands } from '../../modules/local/cli.ts'
import { scriptSlotCommands } from '../../modules/script-slots/cli.ts'
import { boardCommands } from './boards.ts'
import { labCommands } from './labs.ts'
import { setupCommands } from './setup.ts'

export const COMMAND_GROUPS: CommandGroup[] = [boardCommands, labCommands, localCommands, homeAssistantCommands, scriptSlotCommands, bspCommands, setupCommands]
