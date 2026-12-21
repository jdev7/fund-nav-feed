import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fetchOfficialNav } from './providers.mjs';

export function parseIsins(input) {
  const isins = [...new Set((input || '').split(',').map(value => value.trim().toUpperCase()))];
  if (!isins.length || isins.some(isin => !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin))) {
    throw new Error('Supply one or more valid-format ISINs separated by commas');
  }
  if (isins.length > 10) throw new Error('Maximum 10 ISINs per request');
  return isins;
}

export function mergeQuote(previous, result, runId, runAttempt, completedAt) {
  if (previous && (previous.schemaVersion !== 1 || previous.isin !== result.isin)) {
    throw new Error('Invalid previous snapshot');
  }
  let quote = previous?.quote || null;
  let status = 'unavailable';
  if (result.quote) {
    if (quote && (result.quote.asOf < quote.asOf || result.quote.currency !== quote.currency)) {
      status = result.quote.currency !== quote.currency ? 'currency_mismatch' : 'older';
    } else {
      quote = result.quote;
      status = 'ok';
    }
  }
  return { schemaVersion: 1, isin: result.isin, runId, runAttempt, completedAt, status, quote, attempts: result.attempts };
}

async function readPrevious(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function main() {
  const isins = parseIsins(process.env.NAV_ISINS);
  const runId = process.env.GITHUB_RUN_ID;
  const runAttempt = process.env.GITHUB_RUN_ATTEMPT;
  if (!/^\d+$/.test(runId || '') || !/^\d+$/.test(runAttempt || '')) throw new Error('Missing GitHub run identity');
  const dir = new URL('./nav/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const results = await Promise.all(isins.map(fetchOfficialNav));
  const completedAt = new Date().toISOString();
  const snapshots = await Promise.all(results.map(async result => {
    const path = new URL(`${result.isin}.json`, dir);
    const previous = await readPrevious(path);
    return { path, snapshot: mergeQuote(previous, result, runId, runAttempt, completedAt) };
  }));
  // The workflow publishes all requested files in a single Git commit after this succeeds.
  for (const { path, snapshot } of snapshots) {
    await writeFile(path, JSON.stringify(snapshot, null, 2) + '\n');
    console.log(JSON.stringify(snapshot));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
