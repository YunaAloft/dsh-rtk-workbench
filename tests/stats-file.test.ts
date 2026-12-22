import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLifetimeStore, defaultStatsFile } from '../src/stats-file'
import { createStats, type SessionRecord } from '../src/stats'

const directories: string[] = []

/** One isolated ledger path inside a fresh temp directory. */
function ledgerPath(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'rtk-workbench-stats-'))
  directories.push(directory)
  return path.join(directory, 'nested', 'stats.json')
}

afterEach(async () => {
  while (directories.length > 0) {
    const directory = directories.pop()
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }
})

describe('lifetime ledger', () => {
  it('counts compressions, rewrites, fallbacks and guards', async () => {
    const file = ledgerPath()
    const store = createLifetimeStore({ enabled: true, file })
    store.load()
    store.record({ kind: 'compress', inBytes: 1000, outBytes: 200, savedTokens: 190 })
    store.record({ kind: 'rewrite' })
    store.record({ kind: 'rewrite' })
    store.record({ kind: 'fallback' })
    store.record({ kind: 'guard' })
    await store.flush()

    const snapshot = store.snapshot()
    expect(snapshot?.compressions).toBe(1)
    expect(snapshot?.inBytes).toBe(1000)
    expect(snapshot?.outBytes).toBe(200)
    expect(snapshot?.savedTokens).toBe(190)
    expect(snapshot?.rewrites).toBe(2)
    expect(snapshot?.fallbacks).toBe(1)
    expect(snapshot?.guards).toBe(1)

    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(written.version).toBe(2)
    expect(written.compressions).toBe(1)
  })

  it('reloads the previous ledger and keeps accumulating', async () => {
    const file = ledgerPath()
    const first = createLifetimeStore({ enabled: true, file })
    first.load()
    first.record({ kind: 'compress', inBytes: 500, outBytes: 250, savedTokens: 60 })
    await first.flush()

    const second = createLifetimeStore({ enabled: true, file })
    second.load()
    expect(second.snapshot()?.compressions).toBe(1)
    second.record({ kind: 'compress', inBytes: 500, outBytes: 250, savedTokens: 60 })
    await second.flush()
    expect(second.snapshot()?.compressions).toBe(2)
    expect(second.snapshot()?.savedTokens).toBe(120)
  })

  it('persists signed net savings with the measure version and loads old ledgers as legacy', async () => {
    const file = ledgerPath()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        compressions: 2,
        inBytes: 1_000,
        outBytes: 500,
        savedTokens: 10,
        rewrites: 1,
        fallbacks: 0,
        guards: 0,
        updatedAt: '2026-11-05T00:00:00.000Z',
        sessions: {},
      }),
      'utf8',
    )
    const legacy = createLifetimeStore({ enabled: true, file })
    legacy.load()
    expect(legacy.snapshot()).toMatchObject({ savedTokens: 10, netSavedTokens: 0, measureVersion: 1 })
    await legacy.dispose()

    const modern = createLifetimeStore({ enabled: true, file })
    modern.record({ kind: 'compress', inBytes: 1_000, outBytes: 1_200, savedTokens: 1, netSavedTokens: -6 })
    await modern.flush()
    expect(modern.snapshot()).toMatchObject({ netSavedTokens: -6, measureVersion: 2 })
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(written.netSavedTokens).toBe(-6)
    expect(written.measureVersion).toBe(2)
    await modern.dispose()
  })

  it('treats a truncated ledger as empty instead of throwing', () => {
    const file = ledgerPath()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '{"version":1,"compressions":4', 'utf8')
    const store = createLifetimeStore({ enabled: true, file })
    store.load()
    expect(store.snapshot()?.compressions).toBe(0)
  })

  it('leaves no temporary file behind after a flush', async () => {
    const file = ledgerPath()
    const store = createLifetimeStore({ enabled: true, file })
    store.record({ kind: 'rewrite' })
    await store.flush()
    const names = readdirSync(path.dirname(file))
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('writes nothing when persistence is off', async () => {
    const file = ledgerPath()
    const store = createLifetimeStore({ enabled: false, file })
    store.load()
    store.record({ kind: 'compress', inBytes: 10, outBytes: 1, savedTokens: 2 })
    await store.flush()
    expect(store.snapshot()).toBeUndefined()
    expect(() => readFileSync(file, 'utf8')).toThrow()
  })

  it('flushes a single idle record on the timer without waiting for the next event', async () => {
    vi.useFakeTimers()
    try {
      const file = ledgerPath()
      let now = 1_000
      let writes = 0
      const store = createLifetimeStore({
        enabled: true,
        file,
        flushIntervalMs: 1_000,
        now: () => now,
        writeFile: async () => {
          writes += 1
        },
        rename: async () => {},
      })
      store.record({ kind: 'rewrite' })
      expect(writes).toBe(0)
      now += 1_000
      await vi.advanceTimersByTimeAsync(1_000)
      expect(writes).toBe(1)
      await store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a failed flush dirty and retries it on the next flush', async () => {
    const file = ledgerPath()
    let writes = 0
    let fail = true
    const store = createLifetimeStore({
      enabled: true,
      file,
      writeFile: async () => {
        writes += 1
        if (fail) throw new Error('read-only home')
      },
      rename: async () => {},
    })
    store.record({ kind: 'compress', inBytes: 100, outBytes: 20, savedTokens: 20 })
    await store.flush()
    expect(writes).toBe(1)
    expect(store.snapshot()?.compressions).toBe(1)
    fail = false
    await store.flush()
    expect(writes).toBe(2)
    await store.flush()
    expect(writes).toBe(2)
    await store.dispose()
  })

  it('waits for an in-flight write during dispose', async () => {
    const file = ledgerPath()
    let releaseWrite: (() => void) | undefined
    let started = false
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    const store = createLifetimeStore({
      enabled: true,
      file,
      writeFile: async () => {
        started = true
        await gate
      },
      rename: async () => {},
    })
    store.record({ kind: 'rewrite' })
    void store.flush()
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toBe(true)
    let disposed = false
    const disposing = store.dispose().then(() => {
      disposed = true
    })
    await Promise.resolve()
    expect(disposed).toBe(false)
    releaseWrite?.()
    await disposing
    expect(disposed).toBe(true)
  })
})

describe('defaultStatsFile', () => {
  it('sits under the harness home', () => {
    expect(defaultStatsFile({ DSH_HOME: path.join('C:', 'tmp', 'dsh-home') })).toBe(
      path.join('C:', 'tmp', 'dsh-home', 'rtk-workbench', 'stats.json'),
    )
  })
})

/** A complete session record with only the timestamp varied. */
function sessionRecord(lastAt: number): SessionRecord {
  return {
    compressions: 1,
    inBytes: 100,
    outBytes: 10,
    savedTokens: 5,
    netSavedTokens: 5,
    measureVersion: 2,
    compressMs: 1,
    rewrites: 0,
    skipped: { size: 0, scope: 0, marked: 0, payload: 0, ptc: 0, noop: 0 },
    errors: { rtk: 0, timeout: 0 },
    lastAt,
    byTool: [],
    recent: [],
  }
}

describe('session ledger', () => {
  it('writes the session map and reads it back', async () => {
    const file = ledgerPath()
    const stats = createStats()
    stats.recordCompress({ name: 'bash', agent: { id: 's1' } } as never, 1000, 200, 300, 40)
    const store = createLifetimeStore({ enabled: true, file, sessions: () => stats.serializeSessions() })
    store.load()
    store.record({ kind: 'compress', inBytes: 1000, outBytes: 200, savedTokens: 300 })
    await store.flush()

    const reopened = createLifetimeStore({ enabled: true, file })
    const sessions = reopened.sessionsSnapshot()
    expect(sessions.s1?.savedTokens).toBe(300)
    expect(sessions.s1?.compressions).toBe(1)
  })

  it('keeps the newest sessions within the limit', async () => {
    const file = ledgerPath()
    const now = 1_000_000
    const store = createLifetimeStore({
      enabled: true,
      file,
      sessions: () => ({
        oldest: sessionRecord(now - 3000),
        middle: sessionRecord(now - 2000),
        newest: sessionRecord(now - 1000),
      }),
      sessionLimit: 2,
      now: () => now,
    })
    store.load()
    store.record({ kind: 'rewrite' })
    await store.flush()
    expect(Object.keys(store.sessionsSnapshot()).sort()).toEqual(['middle', 'newest'])
  })

  it('drops sessions older than the age limit', async () => {
    const file = ledgerPath()
    const now = 1_000_000
    const store = createLifetimeStore({
      enabled: true,
      file,
      sessions: () => ({
        fresh: sessionRecord(now - 1000),
        stale: sessionRecord(now - 10_000),
      }),
      sessionMaxAgeMs: 5000,
      now: () => now,
    })
    store.load()
    store.record({ kind: 'rewrite' })
    await store.flush()
    expect(Object.keys(store.sessionsSnapshot())).toEqual(['fresh'])
  })

  it('keeps sessions out of the file when persistence is off', async () => {
    const file = ledgerPath()
    const store = createLifetimeStore({ enabled: false, file, sessions: () => ({ s1: sessionRecord(1) }) })
    expect(store.sessionsSnapshot()).toEqual({})
    await store.flush()
    expect(existsSync(file)).toBe(false)
  })
})
