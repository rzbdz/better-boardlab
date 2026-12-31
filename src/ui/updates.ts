/**
 * Which release this page's boardlab has already been served, and whether the one it is looking at now is news. A page
 * shell asks these; a frontend decides what to do about it (a card, a note). Kept here, beside the other things the
 * page tells a person, so every frontend answers "is this an update?" the same way — and a first visit is never an
 * update.
 *
 * The memory is per instance, not per origin: several boardlabs behind one host (an old `/boardlab/`, a mainline
 * `/boardlab-mainline/`, a hub) share one origin and therefore one localStorage. A bare key made each of them the
 * other's "new release" and the update card came back on every page load. The page's own base path names its boardlab.
 */
export interface Release { version: string, revision: string }

const LEGACY_KEY = 'boardlab.seenRelease'
const KEY_PREFIX = 'boardlab.seenRelease@'

/** The boardlab this page belongs to, as its base path (`/boardlab/`, `/boardlab-mainline/`, or `/` at the root). */
export function appScope(pathname: string = typeof location === 'undefined' ? '/' : location.pathname): string {
  const cut = pathname.lastIndexOf('/')
  const base = cut >= 0 ? pathname.slice(0, cut + 1) : '/'
  return base || '/'
}

const keyFor = (scope: string) => `${KEY_PREFIX}${scope}`

/** The release this boardlab's page was last served, or null the first time it is ever asked. */
export function seenRelease(storage: Storage = localStorage, scope: string = appScope()): Release | null {
  try {
    // The old single key belonged to no one instance in particular: forget it instead of guessing whose it was.
    storage.removeItem(LEGACY_KEY)
    const got: unknown = JSON.parse(storage.getItem(keyFor(scope)) ?? 'null')
    return got && typeof got === 'object' && typeof (got as Release).revision === 'string' && typeof (got as Release).version === 'string'
      ? { version: (got as Release).version, revision: (got as Release).revision } : null
  } catch { return null }
}

export function rememberRelease(release: Release, storage: Storage = localStorage, scope: string = appScope()) {
  try {
    storage.removeItem(LEGACY_KEY)
    storage.setItem(keyFor(scope), JSON.stringify(release))
  } catch {}
}

/** Same commit when one revision is a prefix of the other (a short one beside a full one). */
const sameCommit = (a: string, b: string) => a === b || (a.length < b.length ? b.startsWith(a) : a.startsWith(b))

/**
 * Whether `now` is a release this boardlab's page has not been served: an update worth saying so. The first release a
 * page ever sees is not one (it simply started on it), and neither is the same release seen again (a boardd restart, a
 * reload). A version cut from a commit the page already served (an RC turned into a stable, or the next RC of the same
 * commit) is one: the number is what people know the release by.
 */
export function isUpdate(seen: Release | null, now: Release): boolean {
  if (!seen) return false
  if (seen.version === now.version && sameCommit(seen.revision, now.revision)) return false
  return true
}
