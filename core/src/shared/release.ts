/**
 * A client and a boardd that are not the same release, told from the one request a client already makes.
 *
 * A CLI does not poll, and nothing has to be allowed: it sends the release it is (`x-boardlab-client`) with every request,
 * and the gateway answers, on the same reply, which release it serves and — when the two differ — that one of them is
 * behind. The comparison is the one `boardlab version` prints: the version decides, and a revision that is a prefix of the
 * other is the same commit (a client install writes the short one, a release the full one).
 *
 * What "behind" compares to is the *other side*, not a newer release somewhere: a boardd whose own update source is stale
 * (or gone) still knows a client is not it. So the sentence is true without a second request, whoever is behind. That is
 * what makes a client that has fallen behind learn it from ordinary work — and a page can offer to upgrade the machine a
 * request came from, the clients module's job, which is left as it is.
 *
 * Nothing here is a module's or a vendor's: only the shapes of a release.
 */
export interface Release { version: string, revision: string }

/** The headers a client sends its release in, and the ones the gateway answers the relation with. */
export const CLIENT_RELEASE_HEADER = 'x-boardlab-client'
export const SERVER_RELEASE_HEADER = 'x-boardlab-release'
export const RELEASE_BEHIND_HEADER = 'x-boardlab-behind'

/** `a` and `b` name the same build: the same version, and a revision one is a prefix of the other (short versus full). */
export function sameRelease(a: Release, b: Release): boolean {
  const sameCommit = (x: string, y: string) => x === y || (x.length < y.length ? y.startsWith(x) : x.startsWith(y))
  // The version is compared the way versions order (`v1.0.2` and `1.0.2` are the same release): a source that writes
  // the tag's `v` must not look newer than the same release forever.
  return compareReleases(a.version, b.version) === 0 && (!a.revision || !b.revision || sameCommit(a.revision, b.revision))
}

/**
 * `0.4.0rc2` against `0.3.29`: the numbers decide, and a pre-release (`rc1`, `rc2`, `beta`) comes before the final
 * release of the same version. A version that cannot be read compares as text, so nothing is called newer by accident.
 * The distribution's `system` module reads the same ordering for its update check.
 */
export function compareReleases(a: string, b: string): number {
  const parse = (value: string) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-.]?([0-9A-Za-z.-]+))?$/.exec(value.trim())
    return match ? { parts: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? '' } : null
  }
  const left = parse(a), right = parse(b)
  if (!left || !right) return a === b ? 0 : a < b ? -1 : 1
  for (let i = 0; i < 3; i++) if (left.parts[i] !== right.parts[i]) return left.parts[i]! - right.parts[i]!
  if (!left.pre !== !right.pre) return left.pre ? -1 : 1
  if (left.pre === right.pre) return 0
  const rc = (value: string) => /^rc(\d+)$/i.exec(value)
  const l = rc(left.pre), r = rc(right.pre)
  if (l && r) return Number(l[1]) - Number(r[1])
  return left.pre < right.pre ? -1 : 1
}

/**
 * Which side a reply is behind: `'client'` when the caller's release is older than the one the boardd serves (the case
 * the client is told about), `'boardd'` when the boardd is the older one (a CLI ahead of its boardd, which an update is
 * about to settle). Null when they are the same release, or when the caller sent no release (a page, an older CLI).
 */
export function releaseRelation(client: Release | null, server: Release): 'client' | 'boardd' | null {
  if (!client?.version || !client.revision) return null
  if (sameRelease(client, server)) return null
  return compareReleases(client.version, server.version) < 0 ? 'client' : 'boardd'
}

/** The header value a client sends: `<version> <revision>`, each without spaces (a value curl and a proxy pass as is). */
export function clientRelease(value: Release | null | undefined): string | null {
  if (!value?.version || !value.revision) return null
  const clean = (text: string) => text.replace(/\s+/g, '').slice(0, 80)
  return `${clean(value.version)} ${clean(value.revision)}`
}

/** Parse what a client sent, or null when it sent nothing usable. */
export function parseClientRelease(value: string | string[] | undefined): Release | null {
  const text = Array.isArray(value) ? value[0] : value
  if (!text) return null
  const [version, revision] = text.trim().split(/\s+/)
  return version && revision ? { version, revision } : null
}
