/**
 * Where the boardctrl sources are for the chain tests: beside this checkout (`../boardctrl`), or wherever
 * `BOARDLAB_BOARDCTRL` names it. The distribution no longer carries them — board hosts are set up from a tree the
 * `boardctrl` module fetches when it needs one — so the tests read a checkout of the boardctrl repository itself.
 */
import { resolve } from 'node:path'

export const BOARDCTRL = process.env.BOARDLAB_BOARDCTRL ?? resolve(process.cwd(), '..', 'boardctrl')
