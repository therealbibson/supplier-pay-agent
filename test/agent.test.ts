/**
 * PayBridge agent tests — no secrets, no network, no transactions.
 *
 * Run with: npm test
 *
 * Covers what the AskBots round 1 review (27 Nov 2026) asked for: an
 * automated test command for the payment and agent flow. The live path
 * (firm quote -> swap -> payout) needs a funded wallet and mainnet, so
 * it is covered here at the boundaries that can run offline:
 *   - config: chain, corridors, token/reactor/registry addresses, tag
 *   - attribution: the tag suffix is well-formed and deterministic
 *   - CLI: invalid supplier / amount / currency are rejected before
 *     any network call or transaction (exit code non-zero)
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  ATTRIBUTION_TAG,
  CHAIN,
  IDENTITY_REGISTRY,
  LOCAL_STABLECOINS,
  TEXTILE_REACTOR,
  TOKENS,
} from '../src/config.js'
import { attributionSuffix } from '../src/attribution.js'

const execFileAsync = promisify(execFile)
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

describe('config', () => {
  it('targets Celo mainnet (42220)', () => {
    assert.equal(CHAIN.id, 42220)
  })

  it('lists the six accepted local-stablecoin corridors', () => {
    assert.deepEqual([...LOCAL_STABLECOINS], [
      'cNGN',
      'IDRX',
      'wARS',
      'wBRL',
      'wMXN',
      'wCOP',
    ])
  })

  it('has a valid address for every token', () => {
    for (const [symbol, address] of Object.entries(TOKENS)) {
      assert.match(address, ADDRESS, `${symbol} address is malformed`)
    }
  })

  it('has valid Textile reactor and ERC-8004 registry addresses', () => {
    assert.match(TEXTILE_REACTOR, ADDRESS)
    assert.match(IDENTITY_REGISTRY, ADDRESS)
  })

  it('uses the assigned attribution tag verbatim', () => {
    // Assigned by Loops House at registration; see the note in src/config.ts
    // — it must not be re-derived from the repo slug.
    assert.match(ATTRIBUTION_TAG, /^celo_[0-9a-f]{12}$/)
    assert.equal(ATTRIBUTION_TAG, 'celo_7f040b6e9d4f')
  })
})

describe('attribution', () => {
  it('produces a non-empty hex suffix, deterministically', () => {
    const first = attributionSuffix()
    assert.match(first, /^0x[0-9a-f]+$/)
    assert.equal(first, attributionSuffix())
  })
})

describe('agent CLI — invalid input is rejected before any network call', () => {
  async function runCli(args: string[]) {
    try {
      await execFileAsync('npx', ['tsx', 'src/agent.ts', ...args], {
        cwd: new URL('..', import.meta.url).pathname,
        timeout: 30_000,
      })
      return { code: 0, output: '' }
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string }
      return { code: e.code ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` }
    }
  }

  it('rejects a malformed supplier address', async () => {
    const { code, output } = await runCli([
      '--supplier',
      'not-an-address',
      '--amount',
      '50',
      '--currency',
      'cNGN',
    ])
    assert.notEqual(code, 0)
    assert.match(output, /--supplier/)
  })

  it('rejects a missing amount', async () => {
    const { code, output } = await runCli([
      '--supplier',
      '0x811bc3F5A10574185cB83d9B6C169423D67A6BB9',
      '--currency',
      'cNGN',
    ])
    assert.notEqual(code, 0)
    assert.match(output, /--amount/)
  })

  it('rejects a currency outside the accepted corridors', async () => {
    const { code, output } = await runCli([
      '--supplier',
      '0x811bc3F5A10574185cB83d9B6C169423D67A6BB9',
      '--amount',
      '50',
      '--currency',
      'USDC',
    ])
    assert.notEqual(code, 0)
    assert.match(output, /--currency must be one of/)
  })
})
