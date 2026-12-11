/**
 * Semantic guard for `rtk rewrite` proposals.
 *
 * The cheap checks in {@link decideRewrite} prove that a proposal *looks* like
 * an rtk invocation (it carries an `rtk` segment, adds no control operator and
 * stays a sane length). None of them proves the proposal still runs the command
 * the caller asked for: rtk 1.2.0 drops arguments in a few mappings —
 * `next build` becomes `rtk next`, `python -m pytest` becomes `rtk pytest` — and
 * a dropped argument silently executes a different command.
 *
 * The guard is intentionally strict. It accepts:
 *
 * 1. a **prefix rewrite**: the segment is exactly `rtk <original segment>`;
 * 2. a **known mapping with preserved arguments**: `gradle …` →
 *    `rtk gradlew …`, `next build …` → `rtk next …` (rtk's `next` command always
 *    injects `build`, so dropping the word is not dropping an argument), and the
 *    `read` family (`cat`/`head`/`tail`/…) → `rtk read <path> [--head-lines N]`,
 *    where every non-flag token and every number from the original must survive.
 *
 * Everything else is rejected to the untouched original command. A rejected
 * rewrite costs the rtk inline compression for that call, but the post-execute
 * compression layer still runs on its output, so the guard never turns a
 * successful call into a broken one.
 *
 * One structural case is rejected even though the proposal is a plain prefix
 * rewrite: a **patch producer** (`git diff`, `git show`, `git log -p`) whose
 * stdout is consumed by the next pipeline stage. rtk replaces the patch with a
 * summary table, so `git diff | head` would feed `head` the wrong bytes. The
 * segment stays bare and the pipeline keeps the caller's output.
 *
 * @module dsh-rtk-workbench/rtk/verify
 */

import { splitSegmentsWithSeparators } from './segments'
import { isWrapperRewrite } from './wrappers'

/** Why a proposal was rejected. */
export type GuardReason =
  | 'segment-mismatch'
  | 'env-mismatch'
  | 'tokens-dropped'
  | 'unknown-transform'
  | 'pipe-consumer'

/** Extra context a caller has but the strings alone cannot express. */
export interface GuardContext {
  /** Whether the next pipeline stage consumes this segment's stdout. */
  readonly piped?: boolean
}

/** How a proposal was proven equivalent to the original command. */
export type GuardVia = 'prefix' | 'gradle' | 'next-build' | 'read' | 'wrapper' | 'unchanged'

/** Outcome of checking one proposal. */
export type GuardVerdict = { readonly ok: true; readonly via: GuardVia } | { readonly ok: false; readonly reason: GuardReason }

/** One `NAME=value` word in front of a segment. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S+$/

/** Commands rtk maps to `rtk read`, where the mapping itself is legitimate. */
const READ_FAMILY: ReadonlySet<string> = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'type'])

/** Collapse runs of whitespace so the two sides compare structurally. */
function normalized(segment: string): string {
  return segment.trim().replace(/\s+/g, ' ')
}

/**
 * Peel leading environment assignments off one segment.
 *
 * A rewrite that adds an assignment (`git status` → `FOO=1 rtk git status`)
 * changes the command even when the tail looks identical, so the two sides must
 * carry the same prefix.
 *
 * @param segment - one normalized segment.
 */
function splitEnv(segment: string): { readonly env: readonly string[]; readonly rest: string } {
  const tokens = normalized(segment).split(' ')
  let index = 0
  while (index < tokens.length && ASSIGNMENT.test(tokens[index] ?? '')) index += 1
  return { env: tokens.slice(0, index), rest: tokens.slice(index).join(' ') }
}

/** Every run of digits in a token list (line-window flags keep their number). */
function digitsOf(tokens: readonly string[]): string[] {
  return tokens.flatMap((token) => token.match(/\d+/g) ?? [])
}

/** `git status` → `rtk git status`. */
function isPrefixRewrite(original: string, rewritten: string): boolean {
  return rewritten === `rtk ${original}`
}

/** Index of git's subcommand, skipping global options (`-C dir`, `-c key=value`). */
function gitSubcommandIndex(tokens: readonly string[]): number {
  let index = 1
  while (index < tokens.length) {
    const token = tokens[index] ?? ''
    if (token === '-C' || token === '-c') {
      index += 2
      continue
    }
    if (token.startsWith('-')) {
      index += 1
      continue
    }
    return index
  }
  return -1
}

/**
 * Whether a git invocation ends in a patch on stdout.
 *
 * rtk's `git` filters answer with a stat/summary instead of the patch, so a
 * downstream consumer (`head`, `grep`, `tee`, a script) reads different bytes
 * than the caller asked for. Only the producers that actually lose the patch
 * are listed; `git status`, `git log --oneline` and friends keep their shape.
 *
 * @param segment - one normalized, env-stripped segment.
 */
function emitsPatch(segment: string): boolean {
  const tokens = normalized(segment).split(' ')
  if (tokens[0] !== 'git') return false
  const index = gitSubcommandIndex(tokens)
  if (index === -1) return false
  const subcommand = tokens[index] ?? ''
  const args = tokens.slice(index + 1)
  if (subcommand === 'diff' || subcommand === 'show') return true
  const patchFlag = args.some((arg) => arg === '-p' || arg === '--patch' || arg === '-u')
  if (subcommand === 'log') return patchFlag
  if (subcommand === 'stash' && args[0] === 'show') {
    return args.slice(1).some((arg) => arg === '-p' || arg === '--patch')
  }
  return false
}

/** `gradle build` → `rtk gradlew build` (arguments preserved verbatim). */
function isGradleMapping(original: string, rewritten: string): boolean {
  const from = original.split(' ')
  const to = rewritten.split(' ')
  if (from[0] !== 'gradle' || to[0] !== 'rtk' || to[1] !== 'gradlew') return false
  return from.slice(1).join(' ') === to.slice(2).join(' ')
}

/**
 * `next build [args]` → `rtk next [args]` (arguments preserved verbatim).
 *
 * `rtk next` is not a bare passthrough: its implementation always appends the
 * `build` subcommand before the caller's arguments (falling back to
 * `npx next build` when `next` is not on PATH), so the dropped word is not a
 * dropped argument. rtk 1.2.0 rewrites `next build` and nothing else, which is
 * why `next dev` never reaches this check.
 *
 * @param original - one normalized segment of the caller's command.
 * @param rewritten - the matching segment of rtk's proposal.
 */
function isNextBuildMapping(original: string, rewritten: string): boolean {
  const from = original.split(' ')
  const to = rewritten.split(' ')
  if (from[0] !== 'next' || from[1] !== 'build') return false
  if (to[0] !== 'rtk' || to[1] !== 'next') return false
  return from.slice(2).join(' ') === to.slice(2).join(' ')
}

/**
 * `head -20 f` → `rtk read f --head-lines 20` (path and numbers preserved).
 *
 * The family is excluded from rewriting by default; this entry only matters for
 * a user who removes those verbs from `rewriteExcludeCommands`.
 */
function isReadMapping(original: string, rewritten: string): boolean {
  const from = original.split(' ')
  const to = rewritten.split(' ')
  const verb = from[0] ?? ''
  if (!READ_FAMILY.has(verb)) return false
  if (to[0] !== 'rtk' || to[1] !== 'read') return false
  const files = from.slice(1).filter((token) => !token.startsWith('-'))
  const mapped = to.slice(2)
  if (files.length === 0) return false
  if (!files.every((token) => mapped.includes(token))) return false
  return digitsOf(from.slice(1)).every((digit) => digitsOf(mapped).includes(digit))
}

/**
 * Check one `rtk rewrite` proposal against the command it claims to replace.
 *
 * @param original - the command the caller asked for.
 * @param rewritten - rtk's proposal, as printed on stdout.
 * @param context - facts the strings alone cannot show; `piped` is required when
 *   `original` is one segment of a larger pipeline.
 * @returns whether the proposal may be executed.
 */
export function verifyRewrite(original: string, rewritten: string, context: GuardContext = {}): GuardVerdict {
  const fromParts = splitSegmentsWithSeparators(original)
  const toParts = splitSegmentsWithSeparators(rewritten)
  if (fromParts.length === 0 || fromParts.length !== toParts.length) {
    return { ok: false, reason: 'segment-mismatch' }
  }

  let via: GuardVia = 'unchanged'
  for (let index = 0; index < fromParts.length; index += 1) {
    const from = splitEnv(fromParts[index]?.text ?? '')
    const to = splitEnv(toParts[index]?.text ?? '')
    if (from.env.join(' ') !== to.env.join(' ')) return { ok: false, reason: 'env-mismatch' }
    if (to.rest === from.rest) continue
    const piped = context.piped ?? (fromParts[index + 1]?.opBefore === '|')
    if (piped && emitsPatch(from.rest)) return { ok: false, reason: 'pipe-consumer' }
    if (isPrefixRewrite(from.rest, to.rest)) {
      if (via === 'unchanged') via = 'prefix'
      continue
    }
    if (isGradleMapping(from.rest, to.rest)) {
      if (via === 'unchanged') via = 'gradle'
      continue
    }
    if (isNextBuildMapping(from.rest, to.rest)) {
      if (via === 'unchanged') via = 'next-build'
      continue
    }
    if (isReadMapping(from.rest, to.rest)) {
      if (via === 'unchanged') via = 'read'
      continue
    }
    if (isWrapperRewrite(from.rest, to.rest)) {
      if (via === 'unchanged') via = 'wrapper'
      continue
    }
    const dropped = from.rest.split(' ').some((token) => !to.rest.includes(token))
    return { ok: false, reason: dropped ? 'tokens-dropped' : 'unknown-transform' }
  }

  return { ok: true, via }
}
