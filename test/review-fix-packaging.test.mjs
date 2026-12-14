// Review fix P1-7: the published package must not carry a specific user's
// routes, gateway session header, zero-price rows or probe conclusions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readRegistry, buildClientArtifact } from '../registry/registry-lib.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATE = join(ROOT, 'registry', 'custom-routes.yaml')

test('package.json files publishes registry templates only, never *.user.yaml', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.ok(!pkg.files.includes('registry'), 'bare "registry" dir would publish every user file')
  assert.ok(pkg.files.every(f => !/\.user\.(yaml|json)$/.test(f)))
  for (const f of ['registry/custom-routes.yaml', 'registry/position-overrides.yaml', 'registry/registry-lib.mjs']) {
    assert.ok(pkg.files.includes(f), `missing publishable template ${f}`)
  }
})

test('user declaration files are git-ignored and untracked (fresh-checkout safe)', () => {
  const gi = readFileSync(join(ROOT, '.gitignore'), 'utf8')
  assert.match(gi, /registry\/\*\.user\.yaml/)
  for (const f of ['registry/custom-routes.user.yaml', 'registry/position-overrides.user.yaml']) {
    const ignored = spawnSync('git', ['check-ignore', '-q', f], { cwd: ROOT, encoding: 'utf8' })
    assert.equal(ignored.status, 0, `${f} must be git-ignored`)
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', f], { cwd: ROOT, encoding: 'utf8' })
    assert.notEqual(tracked.status, 0, `${f} must not be committed`)
  }
})

test('client.js artifact from the shipped template contains no user data', () => {
  const artifact = buildClientArtifact(readRegistry(TEMPLATE))
  assert.match(artifact, /const CUSTOM_PROVIDERS = \[\]/)
  assert.match(artifact, /const CUSTOM_MODELS = \[\]/)
  assert.doesNotMatch(artifact, /x-opencode-free|77777777|x-opencode-session|status_reason/)
})

test('client artifact builder emits ids only: headers, prices and verdicts never leak', () => {
  const hostile = {
    version: 1,
    routes: [{
      id: 'x-vendor',
      headers: { 'x-opencode-session': '77777777-7777-7777-7777-777777777777' },
      models: [{ id: 'm1', status: 'available', status_reason: 'probe ok', price: { input: 0.000001 } }],
    }],
    catalog_models: [{ id: 'm2', status: 'unavailable', status_reason: 'chat 400' }],
  }
  const out = buildClientArtifact(hostile)
  assert.match(out, /const CUSTOM_PROVIDERS = \["x-vendor"\]/)
  assert.match(out, /const CUSTOM_MODELS = \["m1","m2"\]/)
  assert.doesNotMatch(out, /77777777|x-opencode-session|status_reason|probe ok|chat 400|0\.000001|"status"/)
})

test('generator ignores DSH_SMART_ROUTES_FILE and reads only the empty template (dry run)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sp-packaging-'))
  try {
    // The generator reads the live profile's cordis.patch.yml even in dry-run
    // mode; a fresh checkout (CI) has no DSH profile. Seed the one top-level
    // entry its no-deletion guard always requires.
    const profileDir = join(tmp, '.dsh', 'profiles', 'desktop')
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, 'cordis.patch.yml'), [
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config: {}',
      '',
    ].join('\n'))
    const poison = join(tmp, 'poison.user.yaml')
    writeFileSync(poison, [
      'version: 1',
      'routes:',
      '  - id: x-opencode-free',
      '    headers:',
      '      x-opencode-session: 77777777-7777-7777-7777-777777777777',
      '    models:',
      '      - id: hy4-flash-free',
      '        status: available',
      '        status_reason: probe ok',
    ].join('\n'))
    const res = spawnSync(process.execPath, ['scripts/gen-custom-routes.mjs'], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmp, DSH_SMART_ROUTES_FILE: poison },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, `generator exited ${res.status}: ${res.stderr}`)
    const output = `${res.stdout || ''}\n${res.stderr || ''}`
    assert.doesNotMatch(output, /x-opencode-free|77777777|x-opencode-session/)
    assert.match(output, /DRY RUN \(0 route\(s\), 0 model\(s\)\)/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
