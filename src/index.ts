import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { AiScorer } from './ai/client.js';
import { sendAlert } from './alerts.js';
import { narrate } from './agents/narrator.js';
import { applyEnvOverrides, loadConfig, resolveMode, riskWarnings, signingModeFor, type AppConfig, type ProcessEnv } from './config.js';
import { ControlPlane } from './control.js';
import { LiveExecutor, PaperExecutor, reconcileConfirmations, type Executor } from './execution/executor.js';
import { keypairFromSecret } from './execution/jupiter.js';
import { findDanglingLiveIntents, Journal } from './journal.js';
import { log } from './log.js';
import { HostLimiter, HttpClient } from './net/http.js';
import { runTick, type Runtime } from './orchestrator.js';
import { loadPortfolio } from './portfolio.js';
import { SourceBreaker } from './sources/breaker.js';
import { loadDevBook } from './sources/devWallet.js';
import { loadHolderBook, OnChainEnricher } from './sources/enrich.js';
import { buildSources } from './sources/index.js';
import { PumpStreamSource } from './sources/pumpStream.js';
import { searchMintNarrative } from './sources/xSearch.js';
import { loadClusterBook } from './sources/ownership.js';
import { PriceBook } from './sources/prices.js';
import { RpcPool } from './sources/rpcPool.js';
import { looksLikeAddress, sleep } from './util.js';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

async function main(): Promise<void> {
  const configPath = path.resolve(option('--config') ?? 'config/paper.example.json');
  const once = process.argv.includes('--once');
  const env: ProcessEnv = process.env;
  const config = absolutize(applyEnvOverrides(loadConfig(configPath), env));
  const mode = resolveMode(config, env);
  if (mode === 'live') {
    const dangling = await findDanglingLiveIntents(config.paths.journal);
    if (dangling.length > 0) {
      throw new Error(
        `Refusing to start: ${dangling.length} live intent(s) have no execution result. Reconcile the wallet, then append matching execution lines or move the journal.`,
      );
    }
  }

  const control = new ControlPlane(config.paths.controlDir);
  if (control.isKilled() && config.risk.onKill === 'freeze') {
    log.error({ reason: control.killReason() }, 'kill switch is set; not starting');
    process.exitCode = 2;
    return;
  }
  if (control.isKilled()) {
    log.warn({ policy: config.risk.onKill, reason: control.killReason() }, 'kill switch is set; new entries stay blocked');
  }

  const http = new HttpClient({
    timeoutMs: config.network.timeoutMs,
    limiter: new HostLimiter(config.network.minIntervalMs),
  });
  const rpc = new RpcPool([config.network.solanaRpcUrl, ...config.network.solanaRpcFallbackUrls], {
    timeoutMs: config.network.timeoutMs,
    mintTtlMs: config.network.mintCacheMs,
    lpTtlMs: config.network.lpCacheMs,
    unknownTtlMs: config.network.unknownCacheMs,
  });
  config.risk.smartMoneyWallets = await loadWatchlist(config);
  const portfolio = await loadPortfolio(config.paths.portfolio, config, Date.now());
  const holders = await loadHolderBook(config.paths.holderHistory);
  const devBook = await loadDevBook(config.paths.devBalances);
  const clusters = await loadClusterBook(config.paths.clusterCache);
  const sourceBreaker = new SourceBreaker();
  const journal = new Journal(config.paths.journal, control);
  const prices = new PriceBook(http, config.endpoints.dexscreener, config.endpoints.jupiterPrice, config.endpoints.geckoPrice);
  const pumpStream = config.sources.pumpStream
    ? new PumpStreamSource(config.endpoints.pumpStream, () => Date.now())
    : undefined;
  const scorer = new AiScorer(config.ai, env.XAI_API_KEY, () => Date.now());
  const signing = signingModeFor(config, mode);

  let signer: ReturnType<typeof keypairFromSecret> | undefined;
  if (mode === 'live' && signing === 'session-key') {
    signer = keypairFromSecret(env.SOLANA_SIGNER_SECRET ?? '');
    const pubkey = signer.publicKey.toBase58();
    if (config.execution.publicKey && config.execution.publicKey !== pubkey) {
      throw new Error('execution.publicKey does not match the session key');
    }
    log.warn({ pubkey }, 'session key loaded; this key can sign swaps');
  }

  const liveChain = {
    sendRawTransaction: (raw: Uint8Array) => rpc.sendRawTransaction(raw),
    signatureState: (signature: string) => rpc.signatureState(signature),
    tokenBalance: async (owner: string, mint: string) => {
      try {
        return await rpc.tokenBalance(new PublicKey(owner), mint);
      } catch {
        return undefined;
      }
    },
  };

  const executor: Executor =
    mode === 'paper'
      ? new PaperExecutor(portfolio, config.paths.portfolio, config)
      : new LiveExecutor({
          config,
          http,
          chain: liveChain,
          signer,
          portfolio,
          portfolioPath: config.paths.portfolio,
        });

  const runtime: Runtime = {
    config,
    control,
    journal,
    portfolio,
    sources: buildSources(config, http, () => Date.now(), pumpStream),
    enricher: new OnChainEnricher(config, mode, http, rpc, holders, devBook, clusters),
    executor,
    holders,
    sourceBreaker,
    now: () => Date.now(),
    solPrice: async () => {
      const liveSources =
        config.sources.dexscreener || config.sources.pumpfun || config.sources.raydium || config.sources.geckoterminal;
      if (!liveSources) return { usd: config.network.solPriceFallbackUsd, stale: false };
      return prices.solPrice(config.network.solPriceFallbackUsd, config.network.priceMaxAgeMs);
    },
    mark: (mint) => prices.mark(mint, config.network.priceMaxAgeMs),
    rememberPrice: (mint, priceUsd) => prices.remember(mint, priceUsd),
    narrate: (brief) => narrate(brief, config, env.XAI_API_KEY),
    adjustScore: (view) => scorer.adjust(view),
    readDevBalance: (wallet, mint) => rpc.devTokenBalanceRaw(wallet, mint),
    searchX: env.X_BEARER_TOKEN
      ? (query) => searchMintNarrative(http, env.X_BEARER_TOKEN ?? '', query)
      : undefined,
    reconcile:
      mode === 'live'
        ? () =>
            reconcileConfirmations(portfolio, liveChain, config.paths.portfolio, Date.now(), {
              bookWalletDelta: config.execution.bookWalletDelta,
              owner: signer?.publicKey.toBase58() || config.execution.publicKey || undefined,
              tokenBalance: (owner, mint) => liveChain.tokenBalance(owner, mint),
              pendingGiveUpMs: config.execution.pendingGiveUpMs,
            })
        : undefined,
    spendableSol: async () => {
      if (mode !== 'live') return undefined;
      try {
        const owner =
          signer?.publicKey ?? (config.execution.publicKey ? new PublicKey(config.execution.publicKey) : undefined);
        if (!owner) return undefined;
        const lamports = await rpc.getBalance(owner);
        return lamports / 1_000_000_000;
      } catch {
        return undefined;
      }
    },
    modeLiveIntent: mode === 'live',
  };

  log.warn(
    {
      mode,
      signing,
      config: configPath,
      warnings: riskWarnings(config),
    },
    'starting. Paper is the default. This is not financial advice. Meme coins can go to zero.',
  );
  if (mode === 'live') {
    log.warn('LIVE mode is on. prepare-only still does not broadcast. session-key will broadcast.');
  }

  const stop = (signal: string) => {
    pumpStream?.stop();
    control.requestStop(signal);
    log.warn({ signal }, 'shutdown requested; finishing the current step');
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  let ticks = 0;
  try {
    pumpStream?.start();
    do {
      const summary = await runTick(runtime);
      ticks += 1;
      await reportHealth(ticks, summary, runtime, rpc.lastError, env.ALERT_WEBHOOK_URL);
      if (once || summary.stopped || loopShouldStop(control, config.risk.onKill)) break;
      await sleepOrStop(config.loopIntervalMs, control, config.risk.onKill, pumpStream);
    } while (!loopShouldStop(control, config.risk.onKill));
  } finally {
    pumpStream?.stop();
  }
}

async function reportHealth(
  ticks: number,
  summary: Awaited<ReturnType<typeof runTick>>,
  runtime: Runtime,
  rpcError: string | undefined,
  webhookUrl: string | undefined,
): Promise<void> {
  const due = ticks % runtime.config.alerts.everyNTicks === 0;
  if (due) {
    log.info(
      {
        ticks,
        discovered: summary.discovered,
        killed: summary.killed,
        filled: summary.filled,
        sourceErrors: summary.sourceErrorDetails,
        rpc: rpcError ?? 'ok',
        openPositions: runtime.portfolio.positions.length,
        pending: runtime.portfolio.pendingMints.length + runtime.portfolio.pendingConfirmations.length,
        timings: summary.sourceTimings,
        breakers: runtime.sourceBreaker?.snapshot(Date.now()) ?? [],
      },
      'health',
    );
    await runtime.journal.write({
      at: new Date().toISOString(),
      runId: summary.runId,
      type: 'health',
      payload: {
        sourceErrors: summary.sourceErrorDetails,
        timings: summary.sourceTimings,
        breakers: runtime.sourceBreaker?.snapshot(Date.now()) ?? [],
        rpc: rpcError ?? null,
        discovered: summary.discovered,
        killed: summary.killed,
        filled: summary.filled,
        openPositions: runtime.portfolio.positions.length,
        pending: runtime.portfolio.pendingMints.length + runtime.portfolio.pendingConfirmations.length,
        profile: runtime.config.filters.profile,
      },
    });
  }
  const lines: string[] = [];
  if (summary.filled > 0) lines.push(`Filled ${summary.filled}.`);
  if (summary.notes.some((note) => note.includes('daily loss'))) lines.push('Daily loss limit is blocking new entries.');
  const deviations = summary.notes.filter((note) => note.includes('balance deviation'));
  if (deviations.length > 0) lines.push(deviations.join(' '));
  if (summary.stopped && runtime.control.isKilled()) lines.push('Kill switch is set. Positions were not closed.');
  if (!summary.stopped && runtime.control.isKilled() && runtime.config.risk.onKill === 'stops') {
    lines.push('Kill switch is set. New entries are blocked. Stops still run.');
  }
  if (runtime.control.isKilled() && runtime.config.risk.onKill === 'flatten') {
    lines.push('Kill switch is set. Marked positions were sent to flatten.');
  }
  const degraded = (runtime.sourceBreaker?.snapshot(Date.now()) ?? []).filter(
    (row) => row.state === 'open' && row.openForMs >= runtime.config.alerts.sourceDegradedMs,
  );
  if (due && degraded.length > 0) {
    lines.push(degraded.map((row) => `${row.source} degraded for ${Math.max(1, Math.round(row.openForMs / 60_000))} min`).join('. '));
  }
  if (due && summary.sourceErrorDetails.length > 0) lines.push(`Sources: ${summary.sourceErrorDetails.join(' | ')}`);
  if (due && rpcError) lines.push(`RPC: ${rpcError}`);
  if (lines.length === 0) return;
  try {
    await sendAlert(webhookUrl, lines.join(' '));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'alert failed';
    log.warn({ message }, 'alert webhook failed');
  }
}

async function loadWatchlist(config: AppConfig): Promise<string[]> {
  const found = new Set(config.risk.smartMoneyWallets);
  if (!config.risk.smartMoneyFile) return [...found];
  try {
    const text = await readFile(config.risk.smartMoneyFile, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const address = line.split('#')[0]?.trim() ?? '';
      if (looksLikeAddress(address)) found.add(address);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw error;
    log.warn({ file: config.risk.smartMoneyFile }, 'smart money file is missing; using the config list only');
  }
  return [...found];
}

function absolutize(config: ReturnType<typeof loadConfig>): ReturnType<typeof loadConfig> {
  return {
    ...config,
    paths: {
      journal: path.resolve(config.paths.journal),
      portfolio: path.resolve(config.paths.portfolio),
      controlDir: path.resolve(config.paths.controlDir),
      outbox: path.resolve(config.paths.outbox),
      holderHistory: path.resolve(config.paths.holderHistory),
      devBalances: path.resolve(config.paths.devBalances),
      clusterCache: path.resolve(config.paths.clusterCache),
    },
  };
}

function loopShouldStop(control: ControlPlane, onKill: AppConfig['risk']['onKill']): boolean {
  if (control.isMemoryStopped()) return true;
  return control.isKilled() && onKill === 'freeze';
}

async function sleepOrStop(
  ms: number,
  control: ControlPlane,
  onKill: AppConfig['risk']['onKill'],
  stream?: PumpStreamSource,
): Promise<void> {
  let left = ms;
  while (left > 0 && !loopShouldStop(control, onKill)) {
    if (stream && stream.pending() > 0) return;
    const step = Math.min(stream ? 50 : 250, left);
    if (!stream) {
      await sleep(step);
    } else {
      await wakeOrTimeout(step, stream);
    }
    left -= step;
  }
}

function wakeOrTimeout(ms: number, stream: PumpStreamSource): Promise<void> {
  return new Promise((resolve) => {
    const unlisten = stream.listen(() => {
      clearTimeout(timer);
      unlisten();
      resolve();
    });
    const timer = setTimeout(() => {
      unlisten();
      resolve();
    }, ms);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'startup failed';
  log.error(message);
  process.exitCode = 1;
});
