/**
 * DSH runtime compatibility manifest gate.
 *
 * DSH 0.4.0 refuses to load a bundle whose `engines.dsh` (or, absent that,
 * `@deepseek-ai/dsh-*` peers) does not accept the running runtime. The failure
 * is silent for the plugin: the bundle is skipped at boot with only a
 * `bundle.skipped` warning, so a stale upper bound looks like "the plugin
 * vanished after upgrading DSH" (observed with 3.7.12 on DSH 0.4.0-rc.1).
 *
 * This suite pins two things:
 *   1. `engines.dsh` exists and every DSH peer range carries the same upper
 *      bound; `engines.dsh` wins the compatibility check, so peer drift would
 *      otherwise stay hidden.
 *   2. The real installed DSH runtime accepts the manifest according to DSH's
 *      own `evaluatePluginCompatibility()`. Runs under the Electron full gate;
 *      the plain-Node `--unit` subset self-skips this case.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

test('engines.dsh and DSH peer ranges share one upper bound', () => {
  const range = pkg.engines?.dsh
  assert.equal(typeof range, 'string', 'package.json must declare engines.dsh')
  assert.match(
    range,
    /^>=\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? <\d+\.\d+\.\d+-0$/,
    `engines.dsh must use the explicit "<next-major>.0.0-0" upper bound, got ${range}`,
  )
  const upper = range.split(' ').at(-1)
  const dshPeers = Object.entries(pkg.peerDependencies ?? {})
    .filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  assert.ok(dshPeers.length > 0, 'package.json must declare its DSH peer dependencies')
  for (const [name, peer] of dshPeers) {
    assert.equal(peer.split(' ').at(-1), upper, `${name} upper bound must track engines.dsh (${upper})`)
  }
})

const hasDshRuntime = !!process.versions.electron

test(
  'the installed DSH runtime accepts the plugin manifest',
  { skip: hasDshRuntime ? false : 'needs Electron runtime (DSH app.asar) to load dsh-app-boot' },
  async () => {
    const { anchors } = await import('../lib/dsh.js')
    const failures = []
    for (const anchor of anchors()) {
      let entry
      try {
        entry = createRequire(anchor).resolve('@deepseek-ai/dsh-app-boot')
      } catch (error) {
        failures.push(`${anchor}: ${error?.code ?? error}`)
        continue
      }
      const mod = await import(pathToFileURL(entry).href)
      const runtimeVersion = mod.getDshRuntimeVersion()
      const issue = mod.evaluatePluginCompatibility(pkg, {}, runtimeVersion)
      assert.equal(
        issue,
        undefined,
        `DSH ${runtimeVersion} rejects engines.dsh ${pkg.engines.dsh}: ${JSON.stringify(issue?.requirements)}`,
      )
      return
    }
    assert.fail(`could not resolve @deepseek-ai/dsh-app-boot from any anchor: ${failures.join('; ')}`)
  },
)
