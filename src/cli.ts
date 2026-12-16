import 'dotenv/config';
import path from 'node:path';
import { loadConfig } from './config.js';
import { ControlPlane } from './control.js';
import { clearPending, loadPortfolio, savePortfolio } from './portfolio.js';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

const command = process.argv[2];
const meant = process.argv.includes('--i-mean-it');
const config = loadConfig(path.resolve(option('--config') ?? 'config/paper.example.json'));

if (command === 'journal-review') {
  const { readFile } = await import('node:fs/promises');
  const { formatJournalReview, reviewJournal } = await import('./journalReview.js');
  const journalPath = path.resolve(option('--journal') ?? config.paths.journal);
  let text = '';
  try {
    text = await readFile(journalPath, 'utf8');
  } catch (error) {
    if (!missingFile(error)) throw error;
    console.error(`journal file not found: ${journalPath}`);
  }
  console.log(formatJournalReview(reviewJournal(text)));
} else {
  const control = new ControlPlane(path.resolve(config.paths.controlDir));
  if (command === 'kill') {
    control.kill(option('--reason') ?? 'operator');
    const policy = config.risk.onKill;
    const detail =
      policy === 'flatten'
        ? 'The running desk sends a full sell for each marked position.'
        : policy === 'stops'
          ? 'The running desk keeps stops on and does not open new buys.'
          : 'Open positions are not closed.';
    console.log(`kill switch set in ${config.paths.controlDir}. ${detail}`);
  } else if (command === 'pause') {
    control.pause(option('--reason') ?? 'operator');
    console.log('paused. Protective exits still run. New entries do not.');
  } else if (command === 'resume') {
    control.resume();
    console.log('pause cleared. A kill file, if present, is unchanged.');
  } else if (command === 'reset-kill') {
    if (!meant) {
      console.error('Refusing to clear the kill switch without --i-mean-it');
      process.exitCode = 1;
    } else {
      control.resetKill();
      console.log('kill switch cleared. This does not place trades.');
    }
  } else if (command === 'clear-confirmation') {
    const signature = option('--signature');
    if (!meant || !signature) {
      console.error('Usage: tsx src/cli.ts clear-confirmation --signature <sig> --i-mean-it');
      process.exitCode = 1;
    } else {
      const { dropConfirmation } = await import('./execution/confirm.js');
      const file = path.resolve(config.paths.portfolio);
      const book = await loadPortfolio(file, config, Date.now());
      const dropped = dropConfirmation(book, signature);
      await savePortfolio(file, book);
      console.log(dropped ? `dropped unconfirmed signature ${signature}. The book was not filled.` : `${signature} was not pending confirmation`);
    }
  } else if (command === 'clear-pending') {
    const mint = option('--mint');
    if (!meant || !mint) {
      console.error('Usage: tsx src/cli.ts clear-pending --mint <address> --i-mean-it');
      process.exitCode = 1;
    } else {
      const file = path.resolve(config.paths.portfolio);
      const book = await loadPortfolio(file, config, Date.now());
      const cleared = clearPending(book, mint);
      await savePortfolio(file, book);
      console.log(cleared ? `cleared pending mint ${mint}` : `${mint} was not pending`);
    }
  } else if (command === 'track-record') {
    const { readFile, writeFile } = await import('node:fs/promises');
    const { trackRecordCsv, trackRecordFromJournal } = await import('./trackRecord.js');
    let text = '';
    try {
      text = await readFile(path.resolve(config.paths.journal), 'utf8');
    } catch {
      text = '';
    }
    const rows = trackRecordFromJournal(text);
    const jsonPath = path.resolve('data/track-record.json');
    const csvPath = path.resolve('data/track-record.csv');
    await writeFile(jsonPath, JSON.stringify(rows, null, 2));
    await writeFile(csvPath, trackRecordCsv(rows));
    console.log(`wrote ${rows.length} live fills to ${jsonPath} and ${csvPath}`);
  } else {
    console.error(
      'Commands: kill, pause, resume, reset-kill --i-mean-it, clear-pending --mint <address> --i-mean-it, clear-confirmation --signature <sig> --i-mean-it, track-record, journal-review [--journal <file>]',
    );
    process.exitCode = 1;
  }
}

function missingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT';
}
