import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'

export interface CoreReleaseMetadata {
  version: string
  revision: string
  tag: string
}

export declare const SHIPPED: string[]
export declare function githubReleaseArgs(input: {
  tag: string
  files: string[]
  where: string
  version: string
  notesFile: string
  target?: string
  supportsVerifyTag: boolean
}): string[]
export declare function uncommittedInputs(input: { root: string, run?: (...args: string[]) => string }): string[]
export declare function releaseVersion(packageVersion: string, requested?: string): string
export declare function releaseMetadata(input: {
  version: string
  revision: string
  file: string
  sha256: string
  core: CoreReleaseMetadata
}): {
  version: string
  revision: string
  file: string
  sha256: string
  core: CoreReleaseMetadata
}
export declare function verifyStablePublication(input: {
  root?: string
  release: { version: string, revision: string }
  git?: (...args: string[]) => string
}): string
/** A stable release's tag as this checkout has it: where it belongs, and whether one of that name already stands there. */
export declare function tagTarget(input: {
  root?: string
  version: string
  revision: string
  git?: (...args: string[]) => string
}): { tag: string, revision: string, exists: boolean }
/** The second phase: sign the tag on the verified revision, then verify it; never on a tag already elsewhere. */
export declare function tagRelease(input: {
  root?: string
  version: string
  revision: string
  git?: (...args: string[]) => string
}): { tag: string, created: boolean }
/** The tag as the git repository a release branch goes to has it: there, annotated, peeling to the released revision. */
export declare function verifyBranchTargetTag(input: {
  tag: string
  where: string
  release: { revision: string }
  lsRemote?: (...args: string[]) => string
  /** How the tag's signature is read: null when it verifies, the verifier's own words when it does not. */
  verify?: (repository: string, tag: string) => string | null
}): { tag: string, revision: string }
/** The tag as the repository a release goes to has it: a signed tag object naming the released revision. */
export declare function verifyPublishedTag(input: {
  tag: string
  where: string
  release: { revision: string }
  gh: (...args: string[]) => string
}): { tag: string, revision: string }
export declare function verifyStagedRelease(input: {
  stage: string
  version: string
  revision: string
  core?: CoreReleaseMetadata
  run?: (command: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => string
}): { version: string, revision: string }
