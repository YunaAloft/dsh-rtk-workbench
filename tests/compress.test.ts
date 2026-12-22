import { describe, expect, it, vi } from 'vitest'
import { createCompressLayer, type CompressLayerOptions } from '../src/compress-layer'
import type { Config } from '../src/config'
import { classifyRtkRun, extractHookOutput } from '../src/rtk/compress'

/** Minimal Config with the documented defaults. */
function baseConfig(overrides: Partial<Config> = {}): Config {
  return {
    rtkPath: '',
    rtkSource: 'auto',
    timeoutMs: 2000,
    coldStartTimeoutMs: 8000,
    rewriteEnabled: true,
    rewriteFallback: 'retry',
    rewriteSandboxGuard: 'auto',
    rewriteSemanticGuard: 'enforce',
    shellTools: ['bash', 'pwsh'],
    rewriteTools: ['bash', 'ops_bash', 'pwsh'],
    rewriteExcludeCommands: ['cat', 'type', 'bat', 'less', 'more', 'head', 'tail'],
    compressEnabled: true,
    compressTools: ['*'],
    excludeTools: [],
    compressThresholdBytes: 2048,
    maxPayloadBytes: 2 * 1024 * 1024,
    compressFileTools: false,
    compressThresholdByFamily: { pytest: 512, cargo: 512, git: 512 },
    spillOriginal: 'auto',
    maxSpillBytes: 1024 * 1024,
    statsPersist: 'off',
    awarenessEnabled: true,
    uiPill: { get: () => true },
    denyEnabled: false,
    pipelineMode: 'plugin-owned',
    annotateRewrites: true,
    annotateStyle: 'short',
    rewriteCacheTtlMs: 600000,
    discoverShellTools: true,
    annotateMinBytes: 500,
    ...overrides,
  }
}

/** Fake round trip: records the call and returns a compressed body. */
function fakeRoundTrip(body = 'compressed', note?: string) {
  return vi.fn(async () => ({
    kind: 'ok' as const,
    output: { text: body, ...(note === undefined ? {} : { note }) },
  }))
}

/** Fake round trip where rtk decided not to change the text. */
function fakeNoop() {
  return vi.fn(async () => ({ kind: 'noop' as const }))
}

/** Fake round trip where the child never produced a usable answer. */
function fakeFailure(reason: 'spawn' | 'timeout' | 'exit' | 'payload' | 'parse') {
  return vi.fn(async () => ({ kind: 'failed' as const, reason }))
}

type LayerOptions = Partial<CompressLayerOptions>

function makeLayer(config: Config, options: LayerOptions = {}) {
  return createCompressLayer({
    binary: 'rtk',
    timeoutMs: 50,
    env: {},
    config,
    ...options,
  })
}

/** Run one result through the listener. */
async function runOnce(
  layer: ReturnType<typeof createCompressLayer>,
  exec: unknown,
  text: string,
  rewrite?: { from: string; to: string; proposal?: string; fallback?: boolean },
) {
  const result = { isError: false, content: [{ type: 'text', text }] } as never
  const next = async (): Promise<never> => ({ kind: 'accept' }) as never
  const decision = (await layer.listener(exec as never, result, next, () => rewrite)) as {
    content?: { type: string; text?: string }[]
  }
  return decision.content?.[0]?.text
}

describe('extractHookOutput', () => {
  it('returns the text and the additionalContext note', () => {
    const response = JSON.stringify({
      hookSpecificOutput: {
        updatedToolOutput: { file: { content: 'converted' } },
        additionalContext: 'RTK compressed this Read output',
      },
    })
    expect(extractHookOutput('read', response)).toEqual({
      text: 'converted',
      note: 'RTK compressed this Read output',
    })
  })

  it('omits the note when rtk did not send one', () => {
    const response = JSON.stringify({ hookSpecificOutput: { updatedToolOutput: { stdout: 'x', stderr: '' } } })
    expect(extractHookOutput('bash', response)).toEqual({ text: 'x' })
  })

  it('rejects malformed responses', () => {
    expect(extractHookOutput('bash', 'not json')).toBeNull()
    expect(extractHookOutput('bash', JSON.stringify({ hookSpecificOutput: {} }))).toBeNull()
  })
})

describe('compression scope', () => {
  it('leaves file-reading calls alone unless the caller opts in', async () => {
    const compress = fakeRoundTrip()
    const layer = makeLayer(baseConfig(), { compress })
    await runOnce(layer, { name: 'read', arguments: { file_path: '/w/a.ts' } }, 'x'.repeat(8000))
    expect(compress).not.toHaveBeenCalled()

    const optedIn = fakeRoundTrip()
    const layer2 = makeLayer(baseConfig({ compressFileTools: true }), { compress: optedIn })
    await runOnce(layer2, { name: 'read', arguments: { file_path: '/w/a.ts' } }, 'x'.repeat(8000))
    expect(optedIn).toHaveBeenCalledTimes(1)
  })

  it('leaves search calls alone as well', async () => {
    const compress = fakeRoundTrip()
    const layer = makeLayer(baseConfig(), { compress })
    await runOnce(layer, { name: 'grep', arguments: { pattern: 'TODO' } }, 'match\n'.repeat(2000))
    expect(compress).not.toHaveBeenCalled()
  })

  it('still compresses JSON and lockfiles through the read shape', async () => {
    const compress = fakeRoundTrip('{}')
    const layer = makeLayer(baseConfig(), { compress })
    await runOnce(layer, { name: 'read', arguments: { file_path: '/w/package-lock.json' } }, '{}'.repeat(2000))
    expect(compress).toHaveBeenCalledTimes(1)
  })

  it('uses the per-verb threshold for small noisy outputs', async () => {
    const compress = fakeRoundTrip('PASS')
    const layer = makeLayer(baseConfig(), { compress })
    // 600 bytes is below the global threshold but above pytest's.
    await runOnce(layer, { name: 'bash', arguments: { command: 'pytest -q' } }, 'line\n'.repeat(120))
    expect(compress).toHaveBeenCalledTimes(1)

    const defaultThreshold = fakeRoundTrip('x')
    const layer2 = makeLayer(baseConfig(), { compress: defaultThreshold })
    await runOnce(layer2, { name: 'bash', arguments: { command: 'node build.js' } }, 'line\n'.repeat(120))
    expect(defaultThreshold).not.toHaveBeenCalled()
  })
})

describe('compression notes and spill', () => {
  it('prepends the additionalContext note ahead of the compressed body', async () => {
    const layer = makeLayer(baseConfig(), {
      compress: fakeRoundTrip('toon', 'RTK compressed this Read output'),
    })
    const text = await runOnce(layer, { name: 'read', arguments: { file_path: '/w/a.json' } }, '{}'.repeat(2000))
    expect(text?.startsWith('[rtk] RTK compressed this Read output\n')).toBe(true)
  })

  it('appends the spill hint when the original is saved elsewhere', async () => {
    const spillOf = vi.fn(async () => '[rtk] original saved: /tmp/x.txt — use read')
    const layer = makeLayer(baseConfig(), { compress: fakeRoundTrip('short'), spillOf })
    const text = await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'line\n'.repeat(2000))
    expect(spillOf).toHaveBeenCalledWith(expect.anything(), 'line\n'.repeat(2000), false)
    expect(text).toContain('[rtk] original saved: /tmp/x.txt')
    expect(text?.endsWith('\nshort')).toBe(true)
  })

  it('does not spill when the setting is off', async () => {
    const spillOf = vi.fn(async () => 'hint')
    const layer = makeLayer(baseConfig({ spillOriginal: 'off' }), { compress: fakeRoundTrip('short'), spillOf })
    await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'line\n'.repeat(2000))
    expect(spillOf).not.toHaveBeenCalled()
  })

  it('rejects a compressed body when notes erase the decision gain, and returns the uncompressed rewrite world', async () => {
    const compressed = vi.fn()
    const skipped = vi.fn()
    const spillOf = vi.fn(async () => `[rtk] original saved: ${'p'.repeat(100)}`)
    const original = 'x'.repeat(4096)
    const layer = makeLayer(baseConfig({ compressThresholdBytes: 512, annotateMinBytes: 500 }), {
      compress: fakeRoundTrip('x'.repeat(4088)),
      spillOf,
      onCompressed: compressed,
      onSkipped: skipped,
    })
    const text = await runOnce(
      layer,
      { name: 'bash', arguments: { command: 'git status' } },
      original,
      { from: 'git status', to: 'rtk git status', proposal: 'rtk git status' },
    )
    expect(compressed).not.toHaveBeenCalled()
    expect(skipped).toHaveBeenCalledWith(expect.anything(), 'noop')
    expect(text).toBe(`[rtk] ran: rtk git status\n${original}`)
  })

  it('records negative net tokens when annotation overhead exceeds body savings, while the A-to-B decision still wins', async () => {
    const compressed = vi.fn()
    const original = 'x'.repeat(4096)
    const body = 'x'.repeat(4092)
    const layer = makeLayer(baseConfig({ compressThresholdBytes: 512, annotateMinBytes: 500 }), {
      compress: fakeRoundTrip(body),
      onCompressed: compressed,
    })
    const exec = { name: 'bash', arguments: { command: 'git status' } }
    const text = await runOnce(layer, exec, original, {
      from: 'git status',
      to: 'rtk git status',
      proposal: 'rtk git status',
    })
    expect(text).toBe(`[rtk] ran: rtk git status\n${body}`)
    const call = compressed.mock.calls[0] as unknown[]
    expect(call[1]).toBe(4096)
    expect(call[2]).toBe(Buffer.byteLength(`[rtk] ran: rtk git status\n${body}`, 'utf8'))
    expect(call[3]).toBe(1)
    expect(call[5]).toBeLessThan(0)
  })

  it('counts UTF-8 bytes rather than characters for the size statistics', async () => {
    const compressed = vi.fn()
    const layer = makeLayer(baseConfig({ compressThresholdBytes: 10, annotateRewrites: false }), {
      compress: fakeRoundTrip('短'),
      onCompressed: compressed,
    })
    const text = await runOnce(layer, { name: 'bash', arguments: { command: 'echo 汉' } }, '汉'.repeat(300))
    expect(text).toBe('短')
    const call = compressed.mock.calls[0] as unknown[]
    expect(call[1]).toBe(900)
    expect(call[2]).toBe(3)
    expect(call[5]).toBeGreaterThan(100)
  })

  it('reports recovery pointers from the accepted output', async () => {
    const onRecall = vi.fn()
    const spillOf = vi.fn(async () => '[rtk] original saved: /tmp/original.txt — use read')
    const layer = makeLayer(baseConfig(), {
      compress: fakeRoundTrip('short\n[full output: rtk recall abcdef123456]'),
      spillOf,
      onRecall,
    })
    await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'line\n'.repeat(2000))
    expect(onRecall).toHaveBeenCalledWith(expect.anything(), {
      hash: 'abcdef123456',
      spill: '/tmp/original.txt',
    })
  })

  it('annotates a fallback as fell back, never as ran', async () => {
    const layer = makeLayer(baseConfig({ compressTools: [] }))
    const text = await runOnce(layer, { name: 'bash', arguments: { command: 'ls -la' } }, 'x'.repeat(4096), {
      from: 'ls -la',
      to: 'rtk ls -la',
      fallback: true,
    })
    expect(text?.startsWith('[rtk] fell back: ls -la\n')).toBe(true)
  })

  it('leaves output another compressor already marked alone', async () => {
    for (const marker of [
      'content trimmed to save tokens: 1200 bytes omitted',
      '[full diff: rtk git diff]',
      'to save tokens; head and tail preserved',
    ]) {
      const compress = fakeRoundTrip('should not run')
      const skipped = vi.fn()
      const layer = makeLayer(baseConfig(), { compress, onSkipped: skipped })
      const text = await runOnce(
        layer,
        { name: 'bash', arguments: { command: 'git log' } },
        `${marker}\n${'line\n'.repeat(600)}`,
      )
      expect(text, marker).toBeUndefined()
      expect(compress, marker).not.toHaveBeenCalled()
      expect(skipped, marker).toHaveBeenCalledWith(expect.anything(), 'marked')
    }
  })

  it('counts a PTC sub-call as skipped instead of silently dropping it', async () => {
    const skipped = vi.fn()
    const compress = fakeRoundTrip('should not run')
    const layer = makeLayer(baseConfig(), { compress, onSkipped: skipped })
    await runOnce(
      layer,
      { name: 'bash', arguments: { command: 'cargo test' }, parent: Symbol('ptc') },
      'x'.repeat(4096),
    )
    expect(compress).not.toHaveBeenCalled()
    expect(skipped).toHaveBeenCalledWith(expect.anything(), 'ptc')
  })

  it('reports bytes and estimated tokens for one compression', async () => {
    const compressed = vi.fn()
    const layer = makeLayer(baseConfig({ compressTools: ['*'] }), {
      compress: fakeRoundTrip('short'),
      onCompressed: compressed,
    })
    await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'a'.repeat(4000))
    const [, inBytes, outBytes, savedTokens] = compressed.mock.calls[0] as [
      unknown,
      number,
      number,
      number,
      number,
    ]
    expect(inBytes).toBe(4000)
    expect(outBytes).toBe(5)
    // 4000 ASCII characters price at 1000 tokens; `short` prices at 2.
    expect(savedTokens).toBe(998)
  })

  it('counts rtk no-ops as skips, never as compressions', async () => {
    const compressed = vi.fn()
    const skipped = vi.fn()
    const failed = vi.fn()
    const layer = makeLayer(baseConfig(), {
      compress: fakeNoop(),
      onCompressed: compressed,
      onSkipped: skipped,
      onFailed: failed,
    })
    const text = await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'x'.repeat(4096))
    expect(text).toBeUndefined()
    expect(compressed).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    expect(skipped).toHaveBeenCalledWith(expect.anything(), 'noop')

    const aborted = new AbortController()
    aborted.abort()
    const skippedAbort = vi.fn()
    const abortedLayer = makeLayer(baseConfig(), { compress: fakeNoop(), onSkipped: skippedAbort })
    await runOnce(
      abortedLayer,
      { name: 'bash', arguments: { command: 'cargo test' }, signal: aborted.signal },
      'x'.repeat(4096),
    )
    expect(skippedAbort).not.toHaveBeenCalled()
  })

  it('reports a failed round trip separately from a skip', async () => {
    const compressed = vi.fn()
    const skipped = vi.fn()
    const failed = vi.fn()
    const layer = makeLayer(baseConfig(), {
      compress: fakeFailure('timeout'),
      onCompressed: compressed,
      onSkipped: skipped,
      onFailed: failed,
    })
    await runOnce(layer, { name: 'bash', arguments: { command: 'cargo test' } }, 'x'.repeat(4096))
    expect(compressed).not.toHaveBeenCalled()
    expect(skipped).not.toHaveBeenCalled()
    expect(failed).toHaveBeenCalledWith(expect.anything(), 'timeout')
  })
})

describe('classifyRtkRun', () => {
  const response = (stdout: string): string =>
    JSON.stringify({ hookSpecificOutput: { updatedToolOutput: { stdout, stderr: '' } } })

  it('returns the output when rtk produced a shorter body', () => {
    expect(classifyRtkRun('bash', 'xxxx', { code: 0, stdout: response('x'), stderr: '' })).toEqual({
      kind: 'ok',
      output: { text: 'x' },
    })
  })

  it('treats empty output and a defensive non-improvement as no-ops', () => {
    expect(classifyRtkRun('bash', 'xxxx', { code: 0, stdout: '', stderr: '' })).toEqual({ kind: 'noop' })
    expect(classifyRtkRun('bash', 'xxxx', { code: 0, stdout: response('yyyy'), stderr: '' })).toEqual({
      kind: 'noop',
    })
  })

  it('separates spawn, timeout, exit and payload failures', () => {
    expect(classifyRtkRun('bash', 'xxxx', { code: null, stdout: '', stderr: '', failure: { kind: 'spawn', message: 'enoent' } })).toEqual({
      kind: 'failed',
      reason: 'spawn',
    })
    expect(classifyRtkRun('bash', 'xxxx', { code: null, stdout: '', stderr: '', failure: { kind: 'timeout', message: 'slow' } })).toEqual({
      kind: 'failed',
      reason: 'timeout',
    })
    expect(classifyRtkRun('bash', 'xxxx', { code: 1, stdout: '', stderr: 'boom' })).toEqual({
      kind: 'failed',
      reason: 'exit',
    })
    expect(classifyRtkRun('bash', 'xxxx', { code: 1, stdout: '', stderr: 'hook stdin exceeds 64 MiB limit' })).toEqual({
      kind: 'failed',
      reason: 'payload',
    })
  })

  it('reports a malformed success as a parse failure', () => {
    expect(classifyRtkRun('bash', 'xxxx', { code: 0, stdout: 'not json', stderr: '' })).toEqual({
      kind: 'failed',
      reason: 'parse',
    })
  })

  it('treats an aborted call as a no-op rather than an rtk error', () => {
    expect(
      classifyRtkRun('bash', 'xxxx', {
        code: null,
        stdout: '',
        stderr: '',
        failure: { kind: 'abort', message: 'cancelled' },
      }),
    ).toEqual({ kind: 'noop' })
  })
})
