import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { Config } from './config'
import { compressWithRtk, pickShape, type CompressFailureReason, type HookOutput } from './rtk/compress'
import { verbOf } from './rtk/rewrite'
import type { RecallPointer, SkipReason } from './stats'
import { estimateSavedTokens, estimateTokens } from './tokens'
import { commandOf, decideTool, pathOf, patternOf } from './toolmap'

type AcceptDecision = Extract<PostToolDecision, { kind: 'accept' }>
type Blocks = NonNullable<AcceptDecision['content']>

/** Rewrite metadata recorded for one call; read back by the annotator. */
interface RewriteInfo {
  readonly from: string
  readonly to: string
  readonly proposal?: string
  readonly fallback?: boolean
}

/**
 * Content that already shows a compression (or another plugin's) mark.
 *
 * `content trimmed to save tokens` / `full diff: rtk` / `head and tail
 * preserved` are dsh-token-saver's markers: co-installing it would otherwise
 * let this layer trim already-trimmed text a second time.
 */
const ALREADY_MARKED =
  /\[rtk\b|\[ACP\b|\[x\d+\]|\(\d+ filtered\)|\[spill\b|rtk recall [0-9a-f]{6,}|content trimmed to save tokens|full diff: rtk|head and tail preserved/i

/** Everything the compression layer needs from the surrounding plugin. */
export interface CompressLayerOptions {
  readonly binary: string
  readonly timeoutMs: number
  readonly env: NodeJS.ProcessEnv
  readonly config: Config
  /**
   * Session directory for one call. rtk attributes a saving to the project of
   * its own process cwd, so the hook child has to run in the session directory.
   */
  readonly cwdOf?: (exec: ToolExecution) => string | undefined
  /** Per-call budget (the cold-start budget applies until the probe settles). */
  readonly timeoutOf?: () => number
  /** Injectable round trip; tests replace it to observe the decision only. */
  readonly compress?: typeof compressWithRtk
  /**
   * Spill the pre-compression text. The plugin decides whether this environment
   * needs it (sandboxed shell, broken recall store, no recall hint); returning
   * `undefined` leaves rtk's own hint in place.
   */
  readonly spillOf?: (
    exec: ToolExecution,
    text: string,
    rtkOfferedRecall: boolean,
  ) => Promise<string | undefined>
  /** Optional sink for timing diagnostics (`RTK_WORKBENCH_DEBUG=1`). */
  readonly log?: (message: string) => void
  /** Session counters: one call per compression pass. */
  readonly onCompressed?: (
    exec: ToolExecution,
    inBytes: number,
    outBytes: number,
    savedTokens: number,
    ms: number,
    netSavedTokens: number,
  ) => void
  /** Session counters: one call per deliberately skipped result. */
  readonly onSkipped?: (exec: ToolExecution, reason: SkipReason) => void
  /** Session counters: one call per failed rtk invocation (not a no-op). */
  readonly onFailed?: (exec: ToolExecution, reason: CompressFailureReason) => void
  /**
   * Called once per result whose content a *downstream* listener already
   * replaced. This is the only reliable, name-free signal that another result
   * transformer shares the waterfall.
   */
  readonly onForeignTransform?: () => void
  /** Called after an accepted compression with any recovery pointer it exposed. */
  readonly onRecall?: (exec: ToolExecution, pointer: RecallPointer) => void
}

/** Extract the plain text of a result when every block is text. */
function textOf(blocks: readonly { type: string; text?: string }[]): string | undefined {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type !== 'text' || typeof block.text !== 'string') return undefined
    parts.push(block.text)
  }
  return parts.length === 0 ? undefined : parts.join('\n')
}

/** Whether a downstream decision replaced the value instead of the content. */
function replacedValue(decision: PostToolDecision): boolean {
  return decision.kind === 'accept' && Object.hasOwn(decision, 'value')
}

/**
 * Structural equality for downstream content blocks.
 *
 * A downstream listener may rebuild an equal array to annotate metadata or copy
 * the result. That is not a foreign transformation and must not disable
 * compression; a changed block (or text) is.
 */
function sameContent(left: Blocks, right: Blocks): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

/** Model-facing rewrite note, or `undefined` when annotation is off/below threshold. */
function rewriteNote(rewrite: RewriteInfo | undefined, config: Config, bodyLength: number | undefined): string | undefined {
  if (rewrite === undefined || !config.annotateRewrites) return undefined
  if (bodyLength !== undefined && bodyLength < config.annotateMinBytes) return undefined
  if (rewrite.fallback === true) return `[rtk] fell back: ${rewrite.from}`
  const named = config.annotateStyle === 'full' ? rewrite.to : (rewrite.proposal ?? rewrite.to)
  return `[rtk] ran: ${named}`
}

/**
 * Build the `tools/post-execute` listener.
 *
 * Invariants (each one is a bug that has already existed):
 *
 * 1. `next()` is always awaited first. Returning without it short-circuits every
 *    listener behind us — cc-safety-net's "not checked" notice, the spill policy.
 * 2. We transform the content the *downstream* decision carries, not the raw
 *    dispatch result: another listener may already have replaced it.
 * 3. A downstream `value` replacement wins; we never override it with content.
 * 4. Text is extracted whenever we are going to annotate too — annotating must
 *    never replace an unreadable result with an annotation-only body.
 * 5. Nothing here may throw: a throwing listener turns success into `isError`.
 */
export function createCompressLayer(options: CompressLayerOptions) {
  const { binary, timeoutMs, env, config } = options
  const roundTrip = options.compress ?? compressWithRtk

  /**
   * Compress and/or annotate one settled tool result.
   *
   * @param exec - the call that just ran.
   * @param result - the normalized dispatch result (for `isError` only).
   * @param content - the content to transform (downstream decision applied).
   * @param rewrite - rewrite information when this call was rewritten.
   */
  async function run(
    exec: ToolExecution,
    result: Readonly<ToolExecutionResult>,
    content: Blocks,
    rewrite:
      | { readonly from: string; readonly to: string; readonly proposal?: string; readonly fallback?: boolean }
      | undefined,
  ): Promise<Blocks | undefined> {
    // A PTC sub-call result reaches the program, not the model, unless the outer
    // run_code prints it; touching it would only cost a spawn. Counted as `ptc`
    // so the unstamped bytes are visible instead of silently missing.
    if (exec.parent !== undefined) {
      options.onSkipped?.(exec, 'ptc')
      return undefined
    }

    const decision = decideTool(exec.name, config)
    const text = textOf(content)
    const rewriteAnnotation = rewriteNote(rewrite, config, text?.length)
    options.log?.(
      `result ${exec.name}: isError=${String(result.isError)} blocks=${String(content.length)} text=${String(text?.length ?? -1)} compress=${String(decision.compress)} annotate=${String(rewriteAnnotation !== undefined)}`,
    )
    if (!decision.compress && rewriteAnnotation === undefined) return undefined
    // Never turn a failed, bodyless result into an annotation-only body: the
    // model would lose the failure text and see a command that "printed nothing".
    if (result.isError && (text === undefined || text === '')) return undefined
    const command = commandOf(exec.arguments)
    const path = pathOf(exec.arguments)
    const pattern = patternOf(exec.arguments)

    let compressed: HookOutput | null = null
    let acceptedSpillHint: string | undefined
    if (decision.compress && !result.isError && text !== undefined) {
      const shape = pickShape(path, text)
      // A file-reading or search call is left alone unless the caller opted in:
      // the host already bounds those results, and rtk's cap would truncate
      // source the caller asked for exactly. JSON and lockfiles stay — rtk's
      // read shape is where their summary actually pays off.
      const fileShaped = command === undefined && (path !== undefined || pattern !== undefined)
      const inScope = !fileShaped || config.compressFileTools || shape === 'read'
      const verb = command === undefined ? undefined : verbOf(command)
      const threshold =
        verb === undefined
          ? config.compressThresholdBytes
          : (config.compressThresholdByFamily[verb] ?? config.compressThresholdBytes)
      const worthIt =
        inScope && text.length >= threshold && text.length <= config.maxPayloadBytes && !ALREADY_MARKED.test(text)
      if (worthIt) {
        const started = Date.now()
        const cwd = options.cwdOf?.(exec)
        const outcome = await roundTrip({
          binary,
          shape,
          // The REWRITTEN command: rtk's `is_rtk_command` gate reads it to skip
          // output rtk itself already produced (m0-findings §1 E1d).
          command: rewrite?.to ?? command ?? '',
          path: path ?? '',
          text,
          env,
          timeoutMs: options.timeoutOf?.() ?? timeoutMs,
          signal: exec.signal,
          ...(cwd === undefined ? {} : { cwd }),
        })
        const elapsed = Date.now() - started
        if (outcome.kind === 'ok') {
          const candidate = outcome.output
          const candidateNotes: string[] = []
          if (rewriteAnnotation !== undefined) candidateNotes.push(rewriteAnnotation)
          if (candidate.note !== undefined) candidateNotes.push(`[rtk] ${candidate.note}`)
          const candidateSpill = config.spillOriginal === 'off'
            ? undefined
            : await options.spillOf?.(exec, text, candidate.text.includes('rtk recall'))
          if (candidateSpill !== undefined) candidateNotes.push(candidateSpill)
          const finalBody = candidateNotes.length === 0
            ? candidate.text
            : `${candidateNotes.join('\n')}\n${candidate.text}`
          const rewriteWorld = rewriteAnnotation === undefined ? text : `${rewriteAnnotation}\n${text}`
          const decisionGain = estimateTokens(rewriteWorld) - estimateTokens(finalBody)
          if (decisionGain > 0) {
            compressed = candidate
            acceptedSpillHint = candidateSpill
            const inBytes = Buffer.byteLength(text, 'utf8')
            const outBytes = Buffer.byteLength(finalBody, 'utf8')
            // Price both texts instead of the byte delta: a compression that drops
            // ASCII while keeping CJK saves fewer tokens than its byte count suggests.
            const savedTokens = estimateSavedTokens(text, candidate.text)
            const netSavedTokens = estimateTokens(text) - estimateTokens(finalBody)
            options.onCompressed?.(exec, inBytes, outBytes, savedTokens, elapsed, netSavedTokens)
            const hash = /rtk recall ([0-9a-f]{6,})\b/i.exec(finalBody)?.[1]
            const spill = /^\[rtk\] original saved: (.+?)(?: — |$)/m.exec(finalBody)?.[1]
            if (hash !== undefined || spill !== undefined) {
              options.onRecall?.(exec, {
                ...(hash === undefined ? {} : { hash }),
                ...(spill === undefined ? {} : { spill }),
              })
            }
            options.log?.(
              `compress ${exec.name}: ${String(inBytes)} -> ${String(outBytes)} B in ${String(elapsed)} ms (net ${String(netSavedTokens)} tok)`,
            )
          } else {
            options.onSkipped?.(exec, 'noop')
            options.log?.(
              `compress ${exec.name}: rejected after notes (decision gain ${String(decisionGain)} tok) in ${String(elapsed)} ms`,
            )
          }
        } else if (outcome.kind === 'noop') {
          // A cancelled call is a no-op result but not a skipped result; it
          // must not show up as "no gain" in the session counters.
          if (exec.signal?.aborted !== true) options.onSkipped?.(exec, 'noop')
          options.log?.(`compress ${exec.name}: no gain in ${String(elapsed)} ms`)
        } else {
          options.onFailed?.(exec, outcome.reason)
          options.log?.(`compress ${exec.name}: failed (${outcome.reason}) in ${String(elapsed)} ms`)
        }
      } else if (!inScope) {
        options.onSkipped?.(exec, 'scope')
      } else if (text.length < threshold) {
        options.onSkipped?.(exec, 'size')
      } else if (text.length > config.maxPayloadBytes) {
        options.onSkipped?.(exec, 'payload')
      } else if (ALREADY_MARKED.test(text)) {
        options.onSkipped?.(exec, 'marked')
      }
    }

    const body = compressed?.text ?? text
    const notes: string[] = []
    // Annotation eligibility is decided against the original text R, in both
    // the compressed and uncompressed worlds; compression must not hide a note
    // to make its net-savings calculation look better.
    if (rewriteAnnotation !== undefined) notes.push(rewriteAnnotation)
    // rtk's own note (converted Read output) travels first: the model must see
    // it before it considers the body authoritative.
    if (compressed?.note !== undefined) notes.push(`[rtk] ${compressed.note}`)
    if (compressed !== null && acceptedSpillHint !== undefined) notes.push(acceptedSpillHint)
    if (notes.length === 0 && compressed === null) return undefined

    // Unreadable content (images, mixed blocks): prepend the notes as their own
    // block rather than pretending the rest is text.
    if (body === undefined) {
      return notes.length === 0 ? undefined : [{ type: 'text', text: notes.join('\n') }, ...content]
    }

    return [{ type: 'text', text: notes.length === 0 ? body : `${notes.join('\n')}\n${body}` }]
  }

  return {
    /**
     * The registered `tools/post-execute` listener.
     *
     * @param exec - the call that just ran.
     * @param result - its normalized result.
     * @param next - the remaining listeners; always awaited.
     * @param rewriteOf - rewrites recorded by the rewrite layer for this call.
     */
    async listener(
      exec: ToolExecution,
      result: Readonly<ToolExecutionResult>,
      next: () => Promise<PostToolDecision>,
      rewriteOf: (
        exec: object,
      ) => RewriteInfo | undefined,
    ): Promise<PostToolDecision> {
      const base = await next()
      try {
        if (base.kind !== 'accept') return base
        // A downstream `value` replacement re-renders the result; overriding it
        // with content would silently discard their decision.
        if (replacedValue(base)) return base
        const downstreamContent = base.content
        const content = downstreamContent ?? result.content
        const rewrite = rewriteOf(exec)
        if (downstreamContent !== undefined && downstreamContent !== result.content) {
          const foreign = !sameContent(downstreamContent, result.content)
          if (foreign) {
            options.onForeignTransform?.()
            // Respect another listener's content. Do not compress or rewrite it;
            // only an independent rewrite annotation may still explain the call.
            const note = rewriteNote(rewrite, config, textOf(downstreamContent)?.length)
            if (note === undefined) return base
            return {
              kind: 'accept',
              content: [{ type: 'text', text: note }, ...downstreamContent],
              ...(base.additionalContexts !== undefined ? { additionalContexts: base.additionalContexts } : {}),
            }
          }
        }
        const blocks = await run(exec, result, content, rewrite)
        if (blocks === undefined) return base
        // Rebuild the content-carrying accept variant explicitly: spreading the
        // union member would keep the `content?: never` branch in play.
        return {
          kind: 'accept',
          content: blocks,
          ...(base.additionalContexts !== undefined ? { additionalContexts: base.additionalContexts } : {}),
        }
      } catch {
        return base
      }
    },
  }
}
