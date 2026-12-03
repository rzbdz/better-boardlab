/**
 * Which release this browser has already been served, and whether the one it is looking at now is news. A page shell
 * asks these; a frontend decides what to do about it (a card, a note). Kept here, beside the other things the page
 * tells a person, so every frontend answers "is this an update?" the same way — and a first visit is never an update.
 */
export interface Release { version: string, revision: string }

const KEY = 'boardlab.seenRelease'

/** The release this browser was last served, or null the first time it is ever asked. */
export function seenRelease(storage: Storage = localStorage): Release | null {
  try {
    const got: unknown = JSON.parse(storage.getItem(KEY) ?? 'null')
    return got && typeof got === 'object' && typeof (got as Release).revision === 'string' && typeof (got as Release).version === 'string'
      ? { version: (got as Release).version, revision: (got as Release).revision } : null
  } catch { return null }
}

export function rememberRelease(release: Release, storage: Storage = localStorage) {
  try { storage.setItem(KEY, JSON.stringify(release)) } catch {}
}

/**
 * Whether `now` is a release this browser has not been served: an update worth saying so. The first release a browser
 * ever sees is not one (it simply started on it), and neither is the same release seen again (a boardd restart). A
 * version cut from a commit the browser already served (an RC turned into a stable, or the next RC of the same commit)
 * is one: the number is what people know the release by.
 */
export function isUpdate(seen: Release | null, now: Release): boolean {
  if (!seen) return false
  return seen.revision !== now.revision || seen.version !== now.version
}
