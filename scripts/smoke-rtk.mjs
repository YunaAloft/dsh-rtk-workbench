#!/usr/bin/env node
/**
 * Platform smoke test for a bundled rtk binary.
 *
 * Proves the contracts this plugin depends on, on a real machine:
 *   - the binary executes and reports the version `package.json` pins;
 *   - `rtk rewrite` still answers with a plain `rtk …` prefix and 0/3;
 *   - `rtk hook claude` still answers PostToolUse with the documented
 *     `hookSpecificOutput.updatedToolOutput` shape (with the plugin pipeline);
 *   - `rtk hook check` still answers for `/rtk explain`.
 *
 * Usage: node scripts/smoke-rtk.mjs <path-to-rtk>
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const binary = process.argv[2]
if (binary === undefined || !existsSync(binary)) {
  console.error('usage: node scripts/smoke-rtk.mjs <path-to-rtk>')
  process.exit(2)
}

/** Run the binary and return its outcome. */
function run(args, input, env = process.env) {
  const result = spawnSync(binary, args, { encoding: 'utf8', input, timeout: 30_000, env })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error }
}

const version = run(['--version'])
if (version.error !== undefined || version.status !== 0) {
  console.error(`version check failed: ${version.error?.message ?? version.stderr.trim()}`)
  process.exit(1)
}
console.log(`version: ${version.stdout.trim()}`)

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const expected = manifest.dshRtkVersion
const reported = version.stdout.trim().split(/\s+/).pop()
if (reported !== expected) {
  console.error(`version mismatch: binary reports ${String(reported)}, package.json pins ${String(expected)}`)
  process.exit(1)
}

if (process.platform !== 'win32') {
  // A tarball packed on Windows records 0644; the plugin repairs it at resolution
  // time, and this check proves the repair is the only thing missing.
  const { chmodSync, statSync } = await import('node:fs')
  const mode = statSync(binary).mode & 0o777
  console.log(`mode: 0${mode.toString(8)}`)
  if ((mode & 0o100) === 0) chmodSync(binary, 0o755)
}

const rewrite = run(['rewrite', 'git status'])
if (rewrite.error !== undefined || ![0, 3].includes(rewrite.status) || !rewrite.stdout.trim().startsWith('rtk ')) {
  console.error(`rewrite contract failed: ${rewrite.error?.message ?? `exit ${String(rewrite.status)}: ${rewrite.stdout.trim()}`}`)
  process.exit(1)
}
console.log(`rewrite: ${rewrite.stdout.trim()} (exit ${String(rewrite.status)})`)

const check = run(['hook', 'check', '--agent', 'claude', 'git status'])
if (check.error !== undefined || check.status !== 0 || !check.stdout.trim().startsWith('rtk ')) {
  console.error(`hook check contract failed: ${check.error?.message ?? `exit ${String(check.status)}: ${check.stdout.trim()}`}`)
  process.exit(1)
}
console.log(`hook check: ${check.stdout.trim()}`)

// Without a pipeline file rtk has no after_tool rules, so an empty stdout is the
// correct answer; the point is that the process ran and exited cleanly.
const emptyHookPayload = JSON.stringify({
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'cat sample.log' },
  tool_response: { stdout: 'PASS test_0 ok\n'.repeat(200), stderr: '', interrupted: false },
})
const emptyHook = run(['hook', 'claude'], emptyHookPayload)
if (emptyHook.error !== undefined) {
  console.error(`hook spawn failed: ${emptyHook.error.message}`)
  process.exit(1)
}
if (emptyHook.status !== 0) {
  console.error(`hook exited ${String(emptyHook.status)}: ${emptyHook.stderr.trim()}`)
  process.exit(1)
}
console.log(`hook (no pipeline): exit 0, ${String(emptyHook.stdout.trim().length)} bytes of output`)

// The plugin-owned pipeline is what turns PostToolUse into compressed output.
// Use the same shape the plugin injects, and a failure body large enough for the
// term filter to act on.
const configDir = mkdtempSync(join(tmpdir(), 'rtk-smoke-'))
const largeFailure = [
  '='.repeat(80),
  'FAILURES',
  '='.repeat(80),
  'E       assert 2 == 3',
  'FAILED tests/test_math.py::test_add - assert 2 == 3',
  ' tests/test_other.py::test_x PASSED\n'.repeat(80),
  '1 failed, 80 passed in 0.42s',
  '',
].join('\n')
const hookPayload = JSON.stringify({
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'python -m pytest -q' },
  tool_response: { stdout: largeFailure, stderr: '', interrupted: false },
})
let contractError
try {
  writeFileSync(
    join(configDir, 'pipeline.toml'),
    ['schema_version = 1', '', '[pipeline]', 'name = "dsh-rtk-workbench"', 'extends = "rtk:posthook"', ''].join('\n'),
    'utf8',
  )
  const hook = run(['hook', 'claude'], hookPayload, { ...process.env, RTK_CONFIG_DIR: configDir })
  if (hook.error !== undefined) {
    contractError = `hook spawn failed: ${hook.error.message}`
  } else if (hook.status !== 0) {
    contractError = `hook exited ${String(hook.status)}: ${hook.stderr.trim()}`
  } else {
    try {
      const parsed = JSON.parse(hook.stdout)
      const updated = parsed?.hookSpecificOutput?.updatedToolOutput
      if (typeof updated?.stdout !== 'string') {
        contractError = 'hook output is missing hookSpecificOutput.updatedToolOutput.stdout'
      } else if (!updated.stdout.includes('assert 2 == 3')) {
        contractError = 'compressed output dropped the assertion line'
      } else {
        console.log(`hook contract: ${String(updated.stdout.length)} bytes, assertion preserved`)
      }
    } catch {
      contractError = `hook output is not JSON: ${hook.stdout.slice(0, 200)}`
    }
  }
} catch (error) {
  contractError = `hook contract failed: ${error instanceof Error ? error.message : String(error)}`
} finally {
  rmSync(configDir, { recursive: true, force: true })
}

if (contractError !== undefined) {
  console.error(contractError)
  process.exit(1)
}
console.log('smoke ok')
