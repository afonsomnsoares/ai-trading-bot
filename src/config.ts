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
    }),
    network: z.object({
      timeoutMs: z.number().int().min(1_000).max(30_000),
      minIntervalMs: z.number().int().min(100).max(10_000),
      solanaRpcUrl: z.string().url(),
      solanaRpcFallbackUrls: z.array(z.string().url()).default([]),
      /** How long a mint-authority read may be reused. Authorities rarely change. */
      mintCacheMs: z.number().int().min(0).max(3_600_000).default(600_000),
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
    }),
    endpoints: z.object({
      dexscreener: z.string().url(),
      pumpfun: z.string().url(),
      raydium: z.string().url(),
      geckoterminal: z.string().url(),
      /** Used when the Pump.fun list route is dead, and as a price fallback. */
      jupiterTokens: z.string().url().default('https://lite-api.jup.ag/tokens/v2/recent'),
      jupiterPrice: z.string().url().default('https://lite-api.jup.ag/price/v3'),
    }),
    filters: z.object({
      minLiquidityUsd: z.number().positive(),
      maxTop10HolderPct: z.number().positive().max(100),
      maxBundlePct: z.number().positive().max(100),
      minVolume5mUsd: z.number().nonnegative(),
      /** Zero disables the check. When enabled, an unknown unique-buyer count is a kill. */
      minUniqueBuyers: z.number().int().nonnegative().default(0),
      /** observe records a social note and does not score or kill on it. */
      socialSignals: z.enum(['off', 'observe']).default('off'),
      minTokenAgeSec: z.number().nonnegative(),
      maxTokenAgeSec: z.number().positive(),
      /**
       * proxy-largest-holder uses the biggest wallet as a stand-in for bundle %.
       * It over-rejects whales and can miss many small bundled wallets.
       * require-source-field kills the token unless a source supplied bundlePct.
       */
      bundleMode: z.enum(['proxy-largest-holder', 'require-source-field']),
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
      })
      .default({ everyNTicks: 10 }),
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
    notes.push('bundle % uses the largest holder as a proxy, not same-slot bundle detection');
  }
  return notes;
}

export function signingModeFor(config: AppConfig, mode: 'paper' | 'live'): SigningMode {
  // Paper never broadcasts. A live-looking signing mode in a paper file is ignored.
  if (mode === 'paper') return 'prepare-only';
  return config.execution.signingMode;
}
