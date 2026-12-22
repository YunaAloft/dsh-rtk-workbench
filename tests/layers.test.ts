import { describe, expect, it, vi } from 'vitest'
import { createCompressLayer } from '../src/compress-layer'
import type { Config } from '../src/config'
import { createRewriteLayer } from '../src/rewrite-layer'
import type { RtkRun } from '../src/rtk/exec'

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
    compressThresholdByFamily: { pytest: 512 },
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

/** Fake tool registry: one definition object per name per scope key. */
function fakeCtx(definitions: Map<string, { execute: (...args: never[]) => unknown; [key: string]: unknown }>) {
  return {
    tools: {
      get: (name: string) => definitions.get(name),
    },
  } as never
}

function makeDefinition(name: string, impl: (...args: never[]) => unknown) {
  return { name, execute: impl } as {
    name: string
    execute: (...args: never[]) => unknown
    [key: string]: unknown
  }
}

/** Call a wrapped definition without fighting the never[] signature. */
function invoke(definition: { execute: unknown }, args: unknown): Promise<unknown> {
  const fn = definition.execute as (a: unknown, e: unknown) => Promise<unknown>
  return fn(args, {})
}

describe('rewrite layer patching', () => {
  it('wraps a writable definition and passes unroutable commands straight through', async () => {
    let called = 0
    const definition = makeDefinition('bash', async () => {
      called += 1
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {} })
    layer.ensurePatched('bash', undefined)
    expect(definition.execute).not.toBe(undefined)
    // `cd /tmp` is a builtin-only command: the wrapper must not spawn rtk.
    const result = await invoke(definition, { command: 'cd /tmp' })
    expect(result).toBe('ok')
    expect(called).toBe(1)
    expect(layer.patchedList()).toContain('bash')
    layer.dispose()
  })

  it('records a skip when the definition is not writable', () => {
    const definition = makeDefinition('bash', async () => 'x')
    Object.defineProperty(definition, 'execute', { value: definition.execute, writable: false })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {} })
    layer.ensurePatched('bash', undefined)
    expect([...layer.skippedList().keys()]).toContain('bash')
    layer.dispose()
  })

  it('patches the dispatch-supplied definition when the registry lookup throws', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (...args: never[]) => {
      seen.push((args[0] as { command: string }).command)
      return 'ok'
    })
    const ctx = {
      tools: {
        get: () => {
          throw new Error('TOOL_COMPOSITION_ERROR')
        },
      },
    } as never
    const run = vi.fn(async (_binary: string, args: readonly string[]): Promise<RtkRun> => ({
      code: args[0] === 'rewrite' ? 0 : 1,
      stdout: 'rtk ls -la',
      stderr: '',
    }))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {}, run })
    layer.ensurePatched('bash', undefined, definition as never)
    expect(layer.patchedList()).toContain('bash')
    expect(await invoke(definition, { command: 'ls -la' })).toBe('ok')
    expect(seen).toEqual(['rtk ls -la'])
    layer.dispose()
  })

  it('re-wraps when another plugin replaces execute underneath us', async () => {
    const definition = makeDefinition('bash', async () => 'first')
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {} })
    layer.ensurePatched('bash', undefined)
    const ours = definition.execute
    definition.execute = async () => 'second'
    layer.ensurePatched('bash', undefined)
    expect(definition.execute).not.toBe(ours)
    const value = await invoke(definition, { command: 'cd /tmp' })
    expect(value).toBe('second')
    layer.dispose()
  })

  it('restores the original execute on dispose', async () => {
    const original = async () => 'orig'
    const definition = makeDefinition('bash', original)
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {} })
    layer.ensurePatched('bash', undefined)
    expect(definition.execute).not.toBe(original)
    layer.dispose()
    expect(definition.execute).toBe(original)
  })
})

describe('compression layer', () => {
  const exec = { name: 'bash', arguments: { command: 'cat big.log' } } as never

  function runLayer(config: Config, rewrite?: { from: string; to: string }) {
    const layer = createCompressLayer({ binary: 'rtk', timeoutMs: 50, env: {}, config })
    const result = { isError: false, content: [{ type: 'text', text: 'x'.repeat(4096) }] } as never
    const next = async (): Promise<never> => ({ kind: 'accept' }) as never
    const rewriteOf = () => rewrite
    return { layer, result, next, rewriteOf }
  }

  it('keeps the original body when it only annotates (A1 regression)', async () => {
    const config = baseConfig({ compressTools: [] })
    const { layer, result, next, rewriteOf } = runLayer(config, { from: 'cat big.log', to: 'rtk read big.log' })
    const decision = await layer.listener(exec, result, next, rewriteOf)
    expect(decision.kind).toBe('accept')
    const content = (decision as { content: { text: string }[] }).content
    expect(content).toHaveLength(1)
    expect(content[0]?.text.startsWith('[rtk] ran: rtk read big.log\n')).toBe(true)
    expect(content[0]?.text.length).toBeGreaterThan(1000)
  })

  it('skips the annotation when the body is shorter than the threshold', async () => {
    const config = baseConfig({ compressTools: [], annotateMinBytes: 500 })
    const layer = createCompressLayer({ binary: 'rtk', timeoutMs: 50, env: {}, config })
    const small = { isError: false, content: [{ type: 'text', text: 'M src/a.ts\n' }] } as never
    const next = async (): Promise<never> => ({ kind: 'accept' }) as never
    const decision = await layer.listener(exec, small, next, () => ({ from: 'git status', to: 'rtk git status' }))
    expect(decision).toEqual({ kind: 'accept' })
  })

  it('does nothing when neither compression nor annotation applies', async () => {
    const config = baseConfig({ compressTools: [] })
    const { layer, result, next, rewriteOf } = runLayer(config)
    const decision = await layer.listener(exec, result, next, rewriteOf)
    expect(decision).toEqual({ kind: 'accept' })
  })

  it('prepends the annotation as its own block for non-text content', async () => {
    const config = baseConfig({ compressTools: [] })
    const layer = createCompressLayer({ binary: 'rtk', timeoutMs: 50, env: {}, config })
    const image = { type: 'image', data: 'x' } as never
    const result = { isError: false, content: [image] } as never
    const next = async (): Promise<never> => ({ kind: 'accept' }) as never
    const decision = await layer.listener(exec, result, next, () => ({ from: 'a', to: 'rtk a' }))
    const content = (decision as { content: { type: string; text?: string }[] }).content
    expect(content).toHaveLength(2)
    expect(content[0]?.text).toBe('[rtk] ran: rtk a')
    expect(content[1]).toBe(image)
  })

  it('never overrides a downstream value replacement', async () => {
    const config = baseConfig()
    const layer = createCompressLayer({ binary: 'rtk', timeoutMs: 50, env: {}, config })
    const result = { isError: false, content: [{ type: 'text', text: 'x'.repeat(4096) }] } as never
    const downstream = { kind: 'accept', value: { replaced: true } } as never
    const next = async (): Promise<never> => downstream
    const decision = await layer.listener(exec, result, next, () => undefined)
    expect(decision).toBe(downstream)
  })

  it('reports a foreign transform when downstream replaced the content', async () => {
    const config = baseConfig({ compressTools: [] })
    let foreign = 0
    const layer = createCompressLayer({
      binary: 'rtk',
      timeoutMs: 50,
      env: {},
      config,
      onForeignTransform: () => {
        foreign += 1
      },
    })
    const result = { isError: false, content: [{ type: 'text', text: 'original' }] } as never
    const downstream = { kind: 'accept', content: [{ type: 'text', text: 'theirs' }] } as never
    const next = async (): Promise<never> => downstream
    await layer.listener(exec, result, next, () => undefined)
    expect(foreign).toBe(1)
  })

  it('skips compression for a real downstream replacement, preserving its blocks and adding only A1 annotation', async () => {
    const config = baseConfig({ annotateMinBytes: 500 })
    const compress = vi.fn(async () => ({ kind: 'ok' as const, output: { text: 'should not run' } }))
    let foreign = 0
    const layer = createCompressLayer({
      binary: 'rtk',
      timeoutMs: 50,
      env: {},
      config,
      compress,
      onForeignTransform: () => {
        foreign += 1
      },
    })
    const result = { isError: false, content: [{ type: 'text', text: 'original '.repeat(600) }] } as never
    const downstreamBlocks = [
      { type: 'text', text: 'downstream '.repeat(80) },
      { type: 'image', data: 'opaque' },
    ]
    const additionalContexts = [{ role: 'user', content: 'kept' }]
    const downstream = { kind: 'accept', content: downstreamBlocks, additionalContexts } as never
    const next = async (): Promise<never> => downstream
    const decision = (await layer.listener(exec, result, next, () => ({
      from: 'git status',
      to: 'rtk git status',
      proposal: 'rtk git status',
    }))) as { content: { type: string; text?: string; data?: string }[]; additionalContexts?: unknown }

    expect(foreign).toBe(1)
    expect(compress).not.toHaveBeenCalled()
    expect(decision.additionalContexts).toBe(additionalContexts)
    expect(decision.content).toHaveLength(3)
    expect(decision.content[0]).toEqual({ type: 'text', text: '[rtk] ran: rtk git status' })
    expect(decision.content[1]).toBe(downstreamBlocks[0])
    expect(decision.content[2]).toBe(downstreamBlocks[1])
  })

  it('does not treat an equal rebuilt content array as foreign', async () => {
    const config = baseConfig()
    const compress = vi.fn(async () => ({ kind: 'ok' as const, output: { text: 'short' } }))
    let foreign = 0
    const layer = createCompressLayer({
      binary: 'rtk',
      timeoutMs: 50,
      env: {},
      config,
      compress,
      onForeignTransform: () => {
        foreign += 1
      },
    })
    const body = 'x'.repeat(4096)
    const result = { isError: false, content: [{ type: 'text', text: body }] } as never
    const rebuilt = { kind: 'accept', content: [{ type: 'text', text: body }] } as never
    const next = async (): Promise<never> => rebuilt
    const decision = (await layer.listener(exec, result, next, () => undefined)) as {
      content: { type: string; text?: string }[]
    }

    expect(foreign).toBe(0)
    expect(compress).toHaveBeenCalledTimes(1)
    expect(decision.content[0]?.text).toBe('short')
  })

  it('skips PTC sub-calls', async () => {
    const config = baseConfig()
    const layer = createCompressLayer({ binary: 'rtk', timeoutMs: 50, env: {}, config })
    const subCall = { name: 'bash', arguments: { command: 'cat x' }, parent: Symbol('parent') } as never
    const result = { isError: false, content: [{ type: 'text', text: 'x'.repeat(4096) }] } as never
    const next = async (): Promise<never> => ({ kind: 'accept' }) as never
    expect(await layer.listener(subCall, result, next, () => ({ from: 'a', to: 'rtk a' }))).toEqual({ kind: 'accept' })
  })
})

describe('semantic guard in the rewrite layer', () => {
  /** A runner that claims every command rewrites to the given proposal. */
  function proposalRunner(target: string) {
    return vi.fn(async () => ({ code: 3, stdout: target, stderr: '' })) as never
  }

  it('runs the original command when the proposal dropped an argument, and counts it', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({
      ctx,
      binary: 'rtk',
      timeoutMs: 100,
      env: {},
      run: proposalRunner('rtk pytest'),
    })
    layer.ensurePatched('bash', undefined)

    await invoke(definition, { command: 'python -m pytest' })
    await invoke(definition, { command: 'python -m pytest' })
    expect(seen).toEqual(['python -m pytest', 'python -m pytest'])
    expect(layer.guardCount()).toBe(2)
    expect(layer.rewriteCount()).toBe(0)
    layer.dispose()
  })

  it('runs the rtk form for next build, whose mapping keeps every argument', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({
      ctx,
      binary: 'rtk',
      timeoutMs: 100,
      env: {},
      run: proposalRunner('rtk next'),
    })
    layer.ensurePatched('bash', undefined)

    await invoke(definition, { command: 'next build' })
    expect(seen).toEqual(['rtk next'])
    expect(layer.rewriteCount()).toBe(1)
    expect(layer.guardCount()).toBe(0)
    layer.dispose()
  })

  it('honours semanticGuard: false as the escape hatch', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({
      ctx,
      binary: 'rtk',
      timeoutMs: 100,
      env: {},
      semanticGuard: false,
      run: proposalRunner('rtk next'),
    })
    layer.ensurePatched('bash', undefined)
    await invoke(definition, { command: 'next build' })
    expect(seen).toEqual(['rtk next'])
    expect(layer.rewriteCount()).toBe(1)
    layer.dispose()
  })

  it('skips the spawn and the rewrite when RTK_DISABLED=1', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const run = vi.fn(async () => ({ code: 3, stdout: 'rtk git status', stderr: '' }))
    const layer = createRewriteLayer({
      ctx,
      binary: 'rtk',
      timeoutMs: 100,
      env: { RTK_DISABLED: '1' },
      run: run as never,
    })
    layer.ensurePatched('bash', undefined)
    await invoke(definition, { command: 'git status' })
    expect(seen).toEqual(['git status'])
    expect(run).not.toHaveBeenCalled()
    expect(layer.rewriteCount()).toBe(0)
    layer.dispose()
  })

  it('does not spawn rtk for a pure command/builtin/exec segment', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const run = vi.fn(async () => ({ code: 3, stdout: 'command rtk grep -rn X a', stderr: '' }))
    const layer = createRewriteLayer({ ctx, binary: 'rtk', timeoutMs: 100, env: {}, run: run as never })
    layer.ensurePatched('bash', undefined)
    await invoke(definition, { command: 'command grep -rn X a' })
    expect(seen).toEqual(['command grep -rn X a'])
    expect(run).not.toHaveBeenCalled()
    layer.dispose()
  })

  it('runs the assembled form of a partially accepted compound command', async () => {
    const seen: string[] = []
    const definition = makeDefinition('bash', async (args: { command: string }) => {
      seen.push(args.command)
      return 'ok'
    })
    const ctx = fakeCtx(new Map([['bash', definition]]))
    const layer = createRewriteLayer({
      ctx,
      binary: 'rtk',
      timeoutMs: 100,
      env: {},
      run: proposalRunner('command rtk grep -rn X a && rtk git status'),
    })
    layer.ensurePatched('bash', undefined)
    await invoke(definition, { command: 'command grep -rn X a && git status' })
    expect(seen).toEqual(['command grep -rn X a && rtk git status'])
    expect(layer.rewriteCount()).toBe(1)
    layer.dispose()
  })
})
