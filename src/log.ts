import pino from 'pino';

export const log = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: {
    paths: [
      'secret',
      'privateKey',
      'authorization',
      'SOLANA_SIGNER_SECRET',
      'XAI_API_KEY',
      '*.secret',
      '*.privateKey',
    ],
    censor: '[redacted]',
  },
  transport:
    process.env.LOG_PRETTY === '1'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
      : undefined,
});
