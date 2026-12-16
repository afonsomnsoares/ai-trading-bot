import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { LIVE_CONFIRM_PHRASE, type SigningMode, type SourceId } from './types.js';

const weightsSchema = z
  .object({
    momentum: z.number().positive(),
    buySellRatio: z.number().positive(),
    uniqueBuyers: z.number().positive(),
    holderGrowth: z.number().positive(),
    smartMoney: z.number().positive(),
  })
  .superRefine((weights, ctx) => {
    const sum = Object.values(weights).reduce((total, value) => total + value, 0);
    if (Math.abs(sum - 1) > 0.001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `analyst weights must sum to 1 (got ${sum})`,
      });
    }
  });

export const configSchema = z
  .object({
    mode: z.enum(['paper', 'live']),
    loopIntervalMs: z.number().int().min(5_000).max(600_000),
    maxCandidatesPerTick: z.number().int().min(1).max(25),
    approvalTtlMs: z.number().int().min(1_000).max(60_000),
    paths: z.object({
      journal: z.string().min(1),
      portfolio: z.string().min(1),
      controlDir: z.string().min(1),
      outbox: z.string().min(1),
      holderHistory: z.string().min(1),
      /** First and latest dev-wallet balances. A missing file starts empty. */
      devBalances: z.string().min(1).default('data/dev-balances.json'),
      /** Known wallet clusters. A missing file starts empty. Rows expire with filters.clusterCacheMs. */
      clusterCache: z.string().min(1).default('data/bundle-clusters.json'),
    }),
    network: z.object({
      timeoutMs: z.number().int().min(1_000).max(30_000),
      minIntervalMs: z.number().int().min(100).max(10_000),
      solanaRpcUrl: z.string().url(),
      solanaRpcFallbackUrls: z.array(z.string().url()).default([]),
      /** How long a mint-authority read may be reused. Authorities rarely change. */
      mintCacheMs: z.number().int().min(0).max(3_600_000).default(600_000),
      /** Unknown authority or LP is cached for less time than a known revoked value. */
      unknownCacheMs: z.number().int().min(0).max(600_000).default(30_000),
      lpCacheMs: z.number().int().min(0).max(3_600_000).default(300_000),
      /** Held mints are re-priced at least this often. Zero refetches every call. */
      priceMaxAgeMs: z.number().int().min(0).max(120_000).default(10_000),
      solPriceFallbackUsd: z.number().positive(),
    }),
    sources: z.object({
      dexscreener: z.boolean(),
      pumpfun: z.boolean(),
      raydium: z.boolean(),
      geckoterminal: z.boolean(),
      fixture: z.boolean(),
      /** When true, watched-wallet buys are extra candidates. They still pass the filter. */
      copyTrade: z.boolean().default(false),
      /** When true, a PumpPortal websocket buffers new mints and wakes the loop. */
      pumpStream: z.boolean().default(false),
    }),
    endpoints: z.object({
      dexscreener: z.string().url(),
      pumpfun: z.string().url(),
      raydium: z.string().url(),
      geckoterminal: z.string().url(),
      /** Used when the Pump.fun list route is dead, and as a price fallback. */
      jupiterTokens: z.string().url().default('https://lite-api.jup.ag/tokens/v2/recent'),
      jupiterPrice: z.string().url().default('https://lite-api.jup.ag/price/v3'),
      /** Third price source, after DexScreener and Jupiter. */
      geckoPrice: z.string().url().default('https://api.geckoterminal.com/api/v2'),
      pumpStream: z.string().url().default('wss://pumpportal.fun/api/data'),
    }),
    filters: z.object({
      minLiquidityUsd: z.number().positive(),
      maxTop10HolderPct: z.number().positive().max(100),
      maxBundlePct: z.number().positive().max(100),
      minVolume5mUsd: z.number().nonnegative(),
      /** Zero disables the check. When enabled, an unknown unique-buyer count is a kill. */
      minUniqueBuyers: z.number().int().nonnegative().default(0),
      /**
       * observe records a social note and does not score or kill on it.
       * score may nudge the analyst by at most 6 points. It cannot kill or approve.
       */
      socialSignals: z.enum(['off', 'observe', 'score']).default('off'),
      /** off skips the round-trip. require kills when the sell quote is missing or a trap. */
      honeypot: z.enum(['off', 'require']).default('off'),
      /** Zero disables the check. When enabled, an unknown dev holding is a kill. */
      maxDevHoldPct: z.number().min(0).max(100).default(0),
      /** Zero disables the check. When enabled, an unknown Token-2022 transfer fee is a kill. */
      maxTransferTaxPct: z.number().min(0).max(100).default(0),
      /** Zero disables the check. When enabled, an unknown first-slot sniper share is a kill. */
      maxBlock0SniperPct: z.number().min(0).max(100).default(0),
      /**
       * deny keeps the LP kill, including bonding-curve coins with no pool yet.
       * allow skips that LP kill only while the curve is in progress. Mint and freeze still kill.
       * The profile below can open that same gate without this flag.
       */
      curveEntry: z.enum(['deny', 'allow']).default('deny'),
      /**
       * conservative keeps the LP kill unless curveEntry is allow.
       * balanced allows an in-progress curve once progress reaches balancedMinProgressPct.
       * early allows an in-progress curve, tightens the bundle cap, shrinks size, and requires a honeypot round trip.
       * research uses the conservative gates and does not paper-fill.
       * Mint and freeze still kill in every profile. A known unlocked LP still kills.
       */
      profile: z.enum(['conservative', 'balanced', 'early', 'research']).default('conservative'),
      balancedMinProgressPct: z.number().min(1).max(99).default(70),
      /** Applied only in that profile, and only when it is tighter than maxBundlePct. */
      earlyBundleCapPct: z.number().positive().max(100).default(12),
      balancedBundleCapPct: z.number().positive().max(100).default(16),
      /**
       * Zero disables the hard kill. The analyst can still penalize a known drop.
       * When this is above zero, an unknown dev-sold percent is a kill.
       */
      devSoldKillPct: z.number().min(0).max(100).default(0),
      minTokenAgeSec: z.number().nonnegative(),
      maxTokenAgeSec: z.number().positive(),
      /**
       * proxy-largest-holder uses the biggest wallet as a stand-in for bundle %.
       * It over-rejects whales. A same-slot or nearby-slot cluster of distinct wallets can only raise it.
       * require-source-field uses that cluster when the source omitted bundlePct. A sample that is too small stays unknown and is a kill.
       */
      bundleMode: z.enum(['proxy-largest-holder', 'require-source-field']),
      /** Signatures pulled for a young mint. The hard cap is 40 so one mint cannot fan out. */
      bundleSampleSize: z.number().int().min(4).max(40).default(24),
      /** Parsed transactions inside that sample. Zero skips the parsed read. */
      bundleParseSize: z.number().int().min(0).max(24).default(16),
      /** Extra reads that look for a shared funder. Zero leaves that link unknown. */
      bundleFundingLookups: z.number().int().min(0).max(8).default(0),
      /** When true, a cluster score at or above bundleStrictScore is a kill even if bundle % is under the cap. */
      bundleStrict: z.boolean().default(false),
      bundleStrictScore: z.number().min(1).max(100).default(70),
      /** How long a remembered cluster may raise a later read. */
      clusterCacheMs: z.number().int().min(0).max(86_400_000).default(21_600_000),
      /**
       * Estimated RPC calls this process may spend on ownership clustering.
       * Zero is unlimited, so a config that omits this field still clusters.
       * The enricher counts bundleRpcCost for each mint it actually clusters.
       * That counter is process memory. A restart clears it. There is no calendar-day reset.
       * bundleStrict still fail-closes on an unknown score, so do not enable strict and a tight budget together unless that kill is intended.
       */
      clusterRpcBudget: z.number().int().min(0).default(0),
      /**
       * Zero keeps the analyst's 6-point social nudge.
       * Above zero, a 0–100 social score is blended in by this weight and still cannot kill or approve.
       */
      socialWeight: z.number().min(0).max(0.4).default(0),
      denylist: z.array(z.string()),
      trustedLockerOwners: z.array(z.string()),
    }),
    analyst: z.object({
      minScore: z.number().min(0).max(100),
      targets: z.object({
        uniqueBuyers5m: z.number().positive(),
        holderGrowthPct: z.number().positive(),
        momentum5mPct: z.number().positive(),
      }),
      weights: weightsSchema,
    }),
    risk: z.object({
      startingEquitySol: z.number().positive(),
      maxPositionSol: z.number().positive(),
      maxPortfolioPct: z.number().positive().max(100),
      maxOpenPositions: z.number().int().min(1).max(20),
      minPositionSol: z.number().positive(),
      stopLossPct: z.number().positive().max(100),
      trailingStopPct: z.number().positive().max(100),
      dailyLossLimitSol: z.number().positive(),
      maxSlippageBps: z.number().int().min(10).max(500),
      pauseEntriesOnDailyLoss: z.boolean(),
      feeReserveSol: z.number().nonnegative(),
      smartMoneyWallets: z.array(z.string()),
      /** Optional newline-separated addresses, merged with smartMoneyWallets. */
      smartMoneyFile: z.string().default(''),
      /**
       * Each step sells sellPct of the original position once price is up gainPct.
       * Empty keeps a single full exit on the stop or the trail.
       */
      takeProfitSteps: z
        .array(
          z.object({
            gainPct: z.number().positive().max(10_000),
            sellPct: z.number().positive().max(100),
          }),
        )
        .default([]),
      /** Zero disables the timer. Above zero, a full sell fires this many seconds after entry. */
      maxHoldSec: z.number().int().nonnegative().default(0),
      /** Zero disables the check. Above zero, a full sell fires when the dev balance drops by this percent. */
      devSellDropPct: z.number().min(0).max(100).default(0),
      /** Multiplies max position and the portfolio percent while the profile is early. */
      earlySizeScale: z.number().positive().max(1).default(0.4),
      /** Multiplies max position and the portfolio percent while the profile is balanced. */
      balancedSizeScale: z.number().positive().max(1).default(0.65),
      /** linear sizes between the minimum and the profile cap as the score rises. off uses the cap. */
      scoreSizing: z.enum(['off', 'linear']).default('off'),
      /** Zero disables. Above zero, positions that share a dev wallet cannot exceed this entry cost. */
      maxSameDevSol: z.number().nonnegative().default(0),
      /**
       * Optional SOL cap keyed by discovery source (pumpfun, raydium, and so on).
       * An empty map disables it. A present key caps open entry cost for that tag. Zero blocks new buys of that tag.
       */
      maxSolByTag: z.record(z.string(), z.number().nonnegative()).default({}),
      /**
       * freeze: no buys and no stops. Positions stay open.
       * stops: no new buys. Stops, trails, and the other exits still run.
       * flatten: no new buys. Each marked position is sent as a full sell.
       */
      onKill: z.enum(['freeze', 'stops', 'flatten']).default('freeze'),
      /** Zero disables. After this gain from entry, the trail gives back trailTightGivebackPct instead. */
      trailTightenAfterPct: z.number().min(0).max(10_000).default(0),
      trailTightGivebackPct: z.number().min(0).max(100).default(0),
      /** When true, an exit plan may tighten a trail or propose one partial take-profit. It cannot loosen either. */
      exitPlanner: z.boolean().default(false),
    }),
    paper: z.object({
      feeBps: z.number().nonnegative().max(300),
      priorityFeeSol: z.number().nonnegative(),
      exitPriorityFeeSol: z.number().nonnegative().default(0.001),
      /** Added on top of pool impact so paper fills stay worse than the printed price. */
      impactFloorBps: z.number().int().min(0).max(200).default(10),
    }),
    execution: z.object({
      signingMode: z.enum(['prepare-only', 'session-key']),
      jupiterBaseUrl: z.string().url(),
      publicKey: z.string(),
      confirmPhrase: z.string(),
      priorityLevel: z.enum(['medium', 'high', 'veryHigh']).default('medium'),
      priorityLevelExit: z.enum(['medium', 'high', 'veryHigh']).default('high'),
      maxPriorityFeeLamports: z.number().int().min(0).max(20_000_000).default(1_000_000),
      confirmTimeoutMs: z.number().int().min(500).max(120_000).default(25_000),
      confirmPollMs: z.number().int().min(200).max(10_000).default(1_000),
      /** rpc uses sendRawTransaction. jito submits the signed swap as a bundle. Paper never sends either. */
      submitVia: z.enum(['rpc', 'jito']).default('rpc'),
      jitoBlockEngineUrl: z.string().url().default('https://mainnet.block-engine.jito.wtf/api/v1/bundles'),
      jitoTipLamports: z.number().int().min(0).max(100_000_000).default(10_000),
      /**
       * When true, a confirmed live fill reads the wallet token balance.
       * A read failure keeps the Jupiter quote. A zero balance does not book a fill.
       */
      bookWalletDelta: z.boolean().default(true),
      /**
       * How long a broadcast may stay pending before the desk drops it without booking a fill.
       * Zero waits until the signature confirms, fails, or is cleared by hand.
       */
      pendingGiveUpMs: z.number().int().min(0).max(3_600_000).default(600_000),
      /**
       * Off by default. When the mode is live and this is on, size, daily loss, and trade count
       * use these tighter numbers on top of the existing live confirmations.
       */
      liveLimited: z
        .object({
          enabled: z.boolean().default(false),
          maxTradeSol: z.number().positive().max(1).default(0.05),
          dailyLossLimitSol: z.number().positive().default(0.15),
          maxTradesPerDay: z.number().int().min(1).max(20).default(3),
        })
        .default({ enabled: false, maxTradeSol: 0.05, dailyLossLimitSol: 0.15, maxTradesPerDay: 3 }),
      /** A confirmed live fill at or above this gap between quote and wallet is called out. */
      balanceDeviationAlertPct: z.number().min(0).max(100).default(25),
      /** Paper keeps filling. A shadow line records the approved order next to that fill. Nothing is broadcast. */
      shadow: z.boolean().default(false),
    }),
    narrator: z.object({
      enabled: z.boolean(),
      model: z.string().min(1),
      timeoutMs: z.number().int().min(1_000).max(30_000),
    }),
    ai: z
      .object({
        enabled: z.boolean().default(false),
        model: z.string().min(1).default('grok-4.7'),
        /** Hard cap. The scorer also refuses anything above 15. */
        maxAdjustment: z.number().min(0).max(15).default(15),
        timeoutMs: z.number().int().min(1_000).max(30_000).default(8_000),
        cacheMs: z.number().int().min(0).max(3_600_000).default(600_000),
      })
      .default({
        enabled: false,
        model: 'grok-4.7',
        maxAdjustment: 15,
        timeoutMs: 8_000,
        cacheMs: 600_000,
      }),
    alerts: z
      .object({
        everyNTicks: z.number().int().min(1).max(1_000).default(10),
        /** A source that has been failing at least this long is called out on the health line. */
        sourceDegradedMs: z.number().int().min(1_000).max(3_600_000).default(120_000),
        /** Journal a cluster that scored but stayed under the kill line. */
        bundleWatch: z.boolean().default(true),
      })
      .default({ everyNTicks: 10, sourceDegradedMs: 120_000, bundleWatch: true }),
  })
  .superRefine((config, ctx) => {
    if (config.filters.minTokenAgeSec >= config.filters.maxTokenAgeSec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['filters', 'maxTokenAgeSec'],
        message: 'maxTokenAgeSec must be greater than minTokenAgeSec',
      });
    }
    if (config.risk.minPositionSol > config.risk.maxPositionSol) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['risk', 'minPositionSol'],
        message: 'minPositionSol cannot exceed maxPositionSol',
      });
    }
    const scale =
      config.filters.profile === 'early'
        ? config.risk.earlySizeScale
        : config.filters.profile === 'balanced'
          ? config.risk.balancedSizeScale
          : 1;
    if (config.risk.maxPositionSol * scale + 1e-9 < config.risk.minPositionSol) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['risk', 'minPositionSol'],
        message: 'minPositionSol cannot exceed the profile position cap',
      });
    }
    if (config.risk.trailTightenAfterPct > 0 && !(config.risk.trailTightGivebackPct > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['risk', 'trailTightGivebackPct'],
        message: 'a tighter trail needs trailTightGivebackPct above zero',
      });
    }
    const ladderSum = config.risk.takeProfitSteps.reduce((total, step) => total + step.sellPct, 0);
    if (ladderSum > 100.001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['risk', 'takeProfitSteps'],
        message: 'take-profit steps cannot sell more than 100% of the position',
      });
    }
    if (config.mode === 'live') {
      if (config.sources.fixture) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sources', 'fixture'],
          message: 'fixture source cannot be enabled in live mode',
        });
      }
      if (config.execution.confirmPhrase !== LIVE_CONFIRM_PHRASE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['execution', 'confirmPhrase'],
          message: `live config must set confirmPhrase to ${LIVE_CONFIRM_PHRASE}`,
        });
      }
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

function assertRpcUrl(value: string, label: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${label} must be http or https`);
  }
}

export function applyEnvOverrides(config: AppConfig, env: ProcessEnv): AppConfig {
  let network = config.network;
  if (env.SOLANA_RPC_URL) {
    assertRpcUrl(env.SOLANA_RPC_URL, 'SOLANA_RPC_URL');
    network = { ...network, solanaRpcUrl: env.SOLANA_RPC_URL };
  }
  if (env.SOLANA_RPC_FALLBACK_URLS) {
    const urls = env.SOLANA_RPC_FALLBACK_URLS.split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    for (const url of urls) assertRpcUrl(url, 'SOLANA_RPC_FALLBACK_URLS');
    network = { ...network, solanaRpcFallbackUrls: urls };
  }
  if (network === config.network) return config;
  return { ...config, network };
}

export function loadConfig(file: string): AppConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unreadable';
    throw new Error(`Could not read config ${file}: ${message}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid config ${file}: ${detail}`);
  }
  return parsed.data;
}

export interface ProcessEnv {
  LIVE_TRADING?: string | undefined;
  CONFIRM_LIVE?: string | undefined;
  SOLANA_RPC_URL?: string | undefined;
  SOLANA_RPC_FALLBACK_URLS?: string | undefined;
  SOLANA_SIGNER_SECRET?: string | undefined;
  XAI_API_KEY?: string | undefined;
  X_BEARER_TOKEN?: string | undefined;
  ALERT_WEBHOOK_URL?: string | undefined;
}

/**
 * Paper config always stays paper. Environment variables cannot promote it.
 * Live mode requires the config flag, LIVE_TRADING=true, and the exact phrase
 * in both the config file and CONFIRM_LIVE.
 */
export function resolveMode(config: AppConfig, env: ProcessEnv): 'paper' | 'live' {
  if (config.mode === 'paper') return 'paper';
  if (env.LIVE_TRADING !== 'true') {
    throw new Error('Refusing live mode: set LIVE_TRADING=true. Paper config cannot be overridden the other way; this config is already live.');
  }
  if (env.CONFIRM_LIVE !== LIVE_CONFIRM_PHRASE) {
    throw new Error(`Refusing live mode: CONFIRM_LIVE must equal ${LIVE_CONFIRM_PHRASE}`);
  }
  if (config.execution.confirmPhrase !== LIVE_CONFIRM_PHRASE) {
    throw new Error('Refusing live mode: config confirmPhrase mismatch');
  }
  return 'live';
}

export function enabledSources(config: AppConfig): SourceId[] {
  const ids: SourceId[] = [];
  if (config.sources.dexscreener) ids.push('dexscreener');
  if (config.sources.pumpfun) ids.push('pumpfun');
  if (config.sources.raydium) ids.push('raydium');
  if (config.sources.geckoterminal) ids.push('geckoterminal');
  if (config.sources.fixture) ids.push('fixture');
  if (config.sources.copyTrade) ids.push('copy');
  if (config.sources.pumpStream) ids.push('pumpstream');
  return ids;
}

export function riskWarnings(config: AppConfig): string[] {
  const notes: string[] = [];
  if (config.filters.minLiquidityUsd < 10_000) notes.push('min liquidity is under $10,000');
  if (config.filters.maxTop10HolderPct > 40) notes.push('top-10 holder cap is above 40%');
  if (config.filters.maxBundlePct > 25) notes.push('bundle cap is above 25%');
  if (config.risk.maxPositionSol > 1) notes.push('max position is above 1 SOL');
  if (config.risk.maxPortfolioPct > 10) notes.push('max portfolio percent is above 10%');
  if (config.filters.bundleMode === 'proxy-largest-holder') {
    notes.push('bundle % uses the largest holder as a proxy. A same-slot or adjacent-slot cluster can only raise it');
  }
  if (config.filters.curveEntry === 'allow' || config.filters.profile === 'early') {
    notes.push('bonding-curve entry is allowed before LP burn or lock is proven');
  }
  if (config.filters.profile === 'balanced') {
    notes.push(`balanced profile can enter a curve once progress reaches ${config.filters.balancedMinProgressPct}%`);
  }
  if (config.filters.profile === 'research') notes.push('research profile journals decisions and does not paper-fill');
  if (config.execution.liveLimited.enabled) notes.push('live limited caps size, daily loss, and the number of live buys');
  if (config.filters.bundleStrict) notes.push('bundle strict mode can kill on cluster score even when bundle percent is under the cap');
  if (config.filters.bundleStrict && config.filters.clusterRpcBudget > 0) {
    notes.push('bundle strict still fail-closes on an unknown cluster score, and a cluster RPC budget leaves that score unknown once it is spent');
  }
  if (config.risk.onKill === 'flatten') notes.push('kill switch sends a full sell for each marked position');
  if (config.risk.onKill === 'stops') notes.push('kill switch blocks new buys and still runs stops');
  if (config.execution.submitVia === 'jito') notes.push('live session-key sends go through Jito');
  return notes;
}

export function signingModeFor(config: AppConfig, mode: 'paper' | 'live'): SigningMode {
  // Paper never broadcasts. A live-looking signing mode in a paper file is ignored.
  if (mode === 'paper') return 'prepare-only';
  return config.execution.signingMode;
}
