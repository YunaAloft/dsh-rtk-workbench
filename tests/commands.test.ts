import { describe, expect, it, vi } from 'vitest'
import { COMMAND_HINT, createCommandHandler, HELP } from '../src/commands'
import type { Config } from '../src/config'

/** Minimal Config with the documented defaults. */
function baseConfig(): Config {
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
    rewriteExcludeCommands: ['cat'],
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
  }
}

/** Deterministic rtk substitute: no process is spawned by the command tests. */
async function fakeRun(_binary: string, args: readonly string[]) {
  if (args[0] === '--version') return { code: 0, stdout: 'rtk 1.1.1\n', stderr: '' }
  if (args[0] === 'recall') return { code: 0, stdout: 'hash\tcommand\nabc123\tgit status\n', stderr: '' }
  if (args[0] === 'pipeline') return { code: 0, stdout: 'Pipeline: dsh-rtk-workbench\nInherits: rtk:posthook\n', stderr: '' }
  if (args[0] === 'methods') return { code: 0, stdout: 'methods\nterm\n', stderr: '' }
  if (args[0] === 'trust') return { code: 0, stdout: '', stderr: '' }
  return { code: 0, stdout: 'ok', stderr: '' }
}

/** Handler wired to a fake registry; no rtk process is involved. */
function makeHandler(config: Config, overrides: Record<string, unknown> = {}) {
  return createCommandHandler({
    ctx: { tools: { schemas: () => [{ name: 'bash' }, { name: 'pwsh' }, { name: 'some_tool' }] } } as never,
    config,
    binary: 'rtk',
    binarySource: 'path',
    run: fakeRun,
    pipeline: () => ({ mode: 'plugin-owned', dir: 'C:/tmp/pipeline', health: 'ok', trust: [] }),
    env: {},
    timeoutMs: 500,
    patched: () => ['bash'],
    skipped: () => new Map(),
    stats: () => ({
      lines: ['session    : 1 compressions'],
      report: 'session    : test',
      json: '{"session":"test"}',
      summary: { calls: 1, savedBytes: 100 },
    }),
    rewrites: () => ({ calls: 0, fallbacks: 0, learned: [] }),
    foreignTransforms: () => 0,
    capability: () => ({ state: 'ok', detail: 'test' }),
    setUiPill: async () => {},
    ...overrides,
  } as never)
}

describe('/rtk command handler', () => {
  it('lists how each visible tool resolved', async () => {
    const outcome = await makeHandler(baseConfig()).handle({ rawInput: ' tools ', agent: {} })
    expect(outcome.kind).toBe('success')
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('bash')
    expect(text).toContain('rewrite + compress')
    expect(text).toContain('powershell')
    // The `*` wildcard is summarized on one line instead of listing every tool.
    expect(text).toContain("compress: every tool's text result")
    expect(text).toContain('patched:')
  })

  it('prefers getAll over schemas when the host exposes both', async () => {
    const handler = makeHandler(baseConfig(), {
      ctx: {
        tools: {
          getAll: () => [{ name: 'bash' }],
          schemas: () => {
            throw new Error('schemas must not be called when getAll exists')
          },
        },
      },
    })
    const outcome = await handler.handle({ rawInput: ' tools ', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('bash')
    expect(text).not.toContain('ops_bash')
    expect(text).not.toContain('source     : config')
  })

  it('falls back to schemas when getAll throws on a host that still exposes both', async () => {
    const handler = makeHandler({ ...baseConfig(), compressTools: ['other'] }, {
      ctx: {
        tools: {
          getAll: () => {
            throw new Error('TOOL_COMPOSITION_ERROR')
          },
          schemas: () => [{ name: 'bash' }, { name: 'other' }],
        },
      },
    })
    const outcome = await handler.handle({ rawInput: ' tools ', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('other')
    expect(text).not.toContain('source     : config')
  })

  it('falls back to configured tools and labels the source when the host list throws', async () => {
    const handler = makeHandler(baseConfig(), {
      ctx: {
        tools: {
          getAll: () => {
            throw new Error('TOOL_COMPOSITION_ERROR')
          },
        },
      },
    })
    const outcome = await handler.handle({ rawInput: ' tools ', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('source     : config (host tool list unavailable)')
    expect(text).toContain('ops_bash')
  })

  it('falls back to configured tools when the host exposes no list API', async () => {
    const handler = makeHandler(baseConfig(), { ctx: { tools: {} } })
    const outcome = await handler.handle({ rawInput: ' tools ', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('source     : config (host tool list unavailable)')
    expect(text).toContain('ops_bash')
  })

  it('toggles a switch by mutating the live config', async () => {
    const config = baseConfig()
    const handler = makeHandler(config)
    expect(await handler.handle({ rawInput: 'off rewrite', agent: {} })).toEqual({
      kind: 'success',
      text: 'rewrite off',
    })
    expect(config.rewriteEnabled).toBe(false)
    expect(await handler.handle({ rawInput: 'on compress', agent: {} })).toEqual({
      kind: 'success',
      text: 'compress on',
    })
  })

  it('rejects an unknown toggle target', async () => {
    const outcome = await makeHandler(baseConfig()).handle({ rawInput: 'off everything', agent: {} })
    expect(outcome.kind).toBe('error')
  })

  it('persists the pill switch instead of flipping it locally', async () => {
    const setUiPill = vi.fn(async () => {})
    const handler = makeHandler(baseConfig(), { setUiPill })
    expect(await handler.handle({ rawInput: 'off ui', agent: {} })).toEqual({
      kind: 'success',
      text: 'ui off (saved)',
    })
    expect(setUiPill).toHaveBeenCalledWith(false)
  })

  it('reports why the pill switch could not be saved', async () => {
    const setUiPill = vi.fn(async () => { throw new Error('no profile entry is available to save this switch') })
    const outcome = await makeHandler(baseConfig(), { setUiPill }).handle({ rawInput: 'on ui', agent: {} })
    expect(outcome.kind).toBe('error')
    expect(outcome.kind === 'error' ? outcome.text : '').toContain('no profile entry')
  })

  it('falls back to help text for an unknown subcommand', async () => {
    const outcome = await makeHandler(baseConfig()).handle({ rawInput: 'nope', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('/rtk <subcommand>')
  })

  it('appends the session summary to status', async () => {
    const outcome = await makeHandler(baseConfig()).handle({ rawInput: 'status', agent: { id: 's1' } })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('session    : 1 compressions')
    expect(text).toContain('pipeline   : plugin-owned')
  })

  it('serves the session report and its JSON form', async () => {
    const handler = makeHandler(baseConfig())
    const report = await handler.handle({ rawInput: 'stats', agent: {} })
    expect(report.kind === 'success' ? report.text : '').toContain('session    : test')
    const json = await handler.handle({ rawInput: 'stats --json', agent: {} })
    expect(json.kind === 'success' ? json.text : '').toBe('{"session":"test"}')
  })

  it('warns when a broken pipeline produced no savings', async () => {
    const handler = makeHandler(baseConfig(), {
      pipeline: () => ({ mode: 'plugin-owned', dir: '', health: 'problems', detail: 'x', trust: [] }),
      stats: () => ({
        lines: [],
        report: '',
        json: '',
        summary: { calls: 6, savedBytes: 0 },
      }),
    })
    const outcome = await handler.handle({ rawInput: 'status', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('the injected pipeline is not active')
  })

  it('shows the semantic guard verdict in explain', async () => {
    const accepted = vi.fn(async (_binary: string, args: readonly string[]) =>
      args[0] === 'hook'
        ? { code: 0, stdout: 'rtk next\n', stderr: '' }
        : { code: 0, stdout: 'ok', stderr: '' },
    )
    const acceptedOutcome = await makeHandler(baseConfig(), { run: accepted }).handle({
      rawInput: 'explain next build',
      agent: {},
    })
    const acceptedText = acceptedOutcome.kind === 'success' ? (acceptedOutcome.text ?? '') : ''
    expect(acceptedText).toContain('would rewrite to: rtk next')
    expect(acceptedText).toContain('guard: accept — next-build')

    const rejected = vi.fn(async (_binary: string, args: readonly string[]) =>
      args[0] === 'hook'
        ? { code: 0, stdout: 'rtk pytest\n', stderr: '' }
        : { code: 0, stdout: 'ok', stderr: '' },
    )
    const rejectedOutcome = await makeHandler(baseConfig(), { run: rejected }).handle({
      rawInput: 'explain python -m pytest',
      agent: {},
    })
    const rejectedText = rejectedOutcome.kind === 'success' ? (rejectedOutcome.text ?? '') : ''
    expect(rejectedText).toContain('guard: reject — tokens-dropped')
  })

  it('explains why Windows grep with backslash escapes is deferred locally', async () => {
    const outcome = await makeHandler(baseConfig(), { platform: 'win32' }).handle({
      rawInput: "explain grep -n 'a\\*b' t.txt",
      agent: {},
    })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('pre-filter : deferred locally (Windows grep backslash escape risk)')
    const linux = await makeHandler(baseConfig(), { platform: 'linux' }).handle({
      rawInput: "explain grep -n 'a\\*b' t.txt",
      agent: {},
    })
    const linuxText = linux.kind === 'success' ? (linux.text ?? '') : ''
    expect(linuxText).toContain('pre-filter : eligible')
  })

  it('recalls this session\'s latest hash, reports a spill path, and explains when nothing is recoverable', async () => {
    const run = vi.fn(async (_binary: string, args: readonly string[]) => {
      if (args[0] === 'recall' && args[1] === 'abc123') return { code: 0, stdout: 'the restored original\n', stderr: '' }
      return fakeRun(_binary, args)
    })
    const byHash = await makeHandler(baseConfig(), {
      run,
      lastRecall: () => ({ hash: 'abc123', spill: '/tmp/original.txt' }),
    }).handle({ rawInput: 'recall last', agent: { id: 's1' } })
    expect(byHash.kind === 'success' ? byHash.text : '').toContain('the restored original')
    expect(run.mock.calls.some(([, args]) => args[0] === 'recall' && args[1] === 'abc123')).toBe(true)

    const spill = await makeHandler(baseConfig(), {
      lastRecall: () => ({ spill: '/tmp/original.txt' }),
    }).handle({ rawInput: 'recall last', agent: { id: 's1' } })
    expect(spill.kind).toBe('success')
    expect(spill.kind === 'success' ? spill.text : '').toContain('/tmp/original.txt')
    expect(spill.kind === 'success' ? spill.text : '').toContain('read tool')

    const none = await makeHandler(baseConfig(), { lastRecall: () => undefined }).handle({
      rawInput: 'recall last',
      agent: { id: 's2' },
    })
    expect(none.kind).toBe('error')
    expect(none.kind === 'error' ? none.text : '').toContain('本会话没有可恢复记录')
    expect(HELP).toContain('recall <hash|last>')
  })

  it('keeps the ghost hint to subcommands the help text documents', () => {
    expect(COMMAND_HINT).toBe('help · status · on/off <switch>')
    for (const subcommand of ['help', 'status', 'on|off']) expect(HELP).toContain(subcommand)
  })

  it('reports the web route exposure in doctor', async () => {
    const authenticated = await makeHandler(baseConfig(), {
      webRoute: () => ({ mounted: true, auth: 'authenticated' }),
    }).handle({ rawInput: 'doctor', agent: {} })
    const authenticatedText = authenticated.kind === 'success' ? (authenticated.text ?? '') : ''
    expect(authenticatedText).toContain('web route  : /api/rtk-workbench (authenticated via client-connection)')

    const failClosed = await makeHandler(baseConfig(), {
      webRoute: () => ({ mounted: true, auth: 'fail-closed' }),
    }).handle({ rawInput: 'doctor', agent: {} })
    const failClosedText = failClosed.kind === 'success' ? (failClosed.text ?? '') : ''
    expect(failClosedText).toContain('FAIL-CLOSED')

    const headless = await makeHandler(baseConfig()).handle({ rawInput: 'doctor', agent: {} })
    const headlessText = headless.kind === 'success' ? (headless.text ?? '') : ''
    expect(headlessText).toContain('web route  : not mounted (headless profile)')
  })

  it('reports RTK_DISABLED in doctor only when it is set', async () => {
    const disabled = await makeHandler(baseConfig(), { env: { RTK_DISABLED: '1' } }).handle({
      rawInput: 'doctor',
      agent: {},
    })
    const disabledText = disabled.kind === 'success' ? (disabled.text ?? '') : ''
    expect(disabledText).toContain('disabled   : RTK_DISABLED=1 (automatic rewrite skipped)')

    const normal = await makeHandler(baseConfig()).handle({ rawInput: 'doctor', agent: {} })
    const normalText = normal.kind === 'success' ? (normal.text ?? '') : ''
    expect(normalText).not.toContain('RTK_DISABLED=1')
  })

  it('appends the known-bias note to /rtk gain', async () => {
    const outcome = await makeHandler(baseConfig()).handle({ rawInput: 'gain', agent: {} })
    const text = outcome.kind === 'success' ? (outcome.text ?? '') : ''
    expect(text).toContain('ok')
    expect(text).toContain('当前内置 rtk 的 rtk-wide 统计有两个已知偏差')
    expect(text).toContain('以 /rtk status 为准')
  })
})
