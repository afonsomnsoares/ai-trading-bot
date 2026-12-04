import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, resolveMode } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { applyFilters } from '../src/agents/filter.js';
import { mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import { LIVE_CONFIRM_PHRASE, WSOL_MINT } from '../src/types.js';
import { looksLikeAddress, redact } from '../src/util.js';

const config = loadConfig(path.resolve('config/fixture.json'));

describe('hard filters', () => {
  it('rejects an active mint authority and does not treat unknown LP as safe', () => {
    const now = Date.now();
    const [clean, active, thin] = fixtureCandidates(now);
    assert.ok(clean && active && thin);
    assert.notEqual(clean.mint, WSOL_MINT);
    for (const candidate of [clean, active, thin]) {
      assert.equal(looksLikeAddress(candidate.mint), true, candidate.mint);
    }

    const pass = applyFilters(clean, mergeSnapshot(base(clean, now)), config.filters);
    assert.equal(pass.decision, 'pass', JSON.stringify(pass.failures));

    const killed = applyFilters(active, mergeSnapshot(base(active, now)), config.filters);
    assert.equal(killed.decision, 'kill');
    assert.ok(killed.failures.some((failure) => failure.rule === 'mint_authority_revoked'));

    const thinVerdict = applyFilters(thin, mergeSnapshot(base(thin, now)), config.filters);
    assert.equal(thinVerdict.decision, 'kill');
    assert.ok(thinVerdict.failures.some((failure) => failure.rule === 'lp_burned_or_locked'));
  });

  it('does not let a fixture hint bless a live-shaped candidate', () => {
    const now = Date.now();
    const clean = fixtureCandidates(now)[0];
    assert.ok(clean);
    const disguised = { ...clean, source: 'dexscreener' as const };
    const snap = mergeSnapshot({
      candidate: disguised,
      now,
      mode: 'paper',
      bundleMode: 'proxy-largest-holder',
      smartWallets: [],
    });
    const verdict = applyFilters(disguised, snap, config.filters);
    assert.equal(verdict.decision, 'kill');
    assert.ok(verdict.failures.some((failure) => failure.rule === 'mint_authority_revoked'));
  });
});

describe('live gate', () => {
  it('keeps a paper config in paper even if the live env vars are set', () => {
    const mode = resolveMode(config, {
      LIVE_TRADING: 'true',
      CONFIRM_LIVE: LIVE_CONFIRM_PHRASE,
    });
    assert.equal(mode, 'paper');
  });

  it('refuses a live config without both confirmations', () => {
    const live = loadConfig(path.resolve('config/live.example.json'));
    assert.throws(() => resolveMode(live, {}), /LIVE_TRADING/);
    assert.throws(() => resolveMode(live, { LIVE_TRADING: 'true', CONFIRM_LIVE: 'yes' }), /CONFIRM_LIVE/);
    assert.equal(
      resolveMode(live, { LIVE_TRADING: 'true', CONFIRM_LIVE: LIVE_CONFIRM_PHRASE }),
      'live',
    );
  });

  it('rejects fixture data in a live config', () => {
    const live = loadConfig(path.resolve('config/live.example.json'));
    live.sources.fixture = true;
    assert.throws(() => loadConfig(writeTemp(live)), /fixture source cannot be enabled/);
  });
});

describe('controls and redaction', () => {
  it('pause blocks entries and still allows exits; kill blocks both', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ctl-'));
    const control = new ControlPlane(dir);
    assert.equal(control.entriesBlocked(), false);
    control.pause('test');
    assert.equal(control.entriesBlocked(), true);
    assert.equal(control.exitsBlocked(), false);
    control.kill('test');
    assert.equal(control.exitsBlocked(), true);
  });

  it('redacts secret-shaped keys', () => {
    const cleaned = redact({ XAI_API_KEY: 'secret-value', mint: 'abc', nested: { privateKey: 'nope' } });
    assert.deepEqual(cleaned, { XAI_API_KEY: '[redacted]', mint: 'abc', nested: { privateKey: '[redacted]' } });
  });
});

function base(candidate: ReturnType<typeof fixtureCandidates>[number], now: number) {
  return {
    candidate,
    now,
    mode: 'paper' as const,
    bundleMode: config.filters.bundleMode,
    smartWallets: config.risk.smartMoneyWallets,
  };
}

function writeTemp(value: unknown): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cfg-')), 'config.json');
  writeFileSync(file, JSON.stringify(value));
  return file;
}
