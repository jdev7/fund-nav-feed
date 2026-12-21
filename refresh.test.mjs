import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeQuote, parseIsins } from './refresh.mjs';
import { extractPortIds, checkedNav } from './providers.mjs';

const isin = 'IE0007987708';
const original = { isin, price: 42, currency: 'EUR', asOf: '2026-12-18', retrievedAt: '2026-12-21T09:00:00Z', source: 'https://www.es.vanguard' };
const previous = { schemaVersion: 1, isin, quote: original };
const now = '2026-12-21T20:00:00Z';

test('accepts and deduplicates arbitrary input ISINs without using an allowlist', () => {
  assert.deepEqual(parseIsins('ie0007987708, IE00B42W4L06, IE0007987708'), [isin, 'IE00B42W4L06']);
  assert.throws(() => parseIsins('../nav.json'));
  assert.throws(() => parseIsins(''));
});

test('extracts numeric and alphanumeric identifiers from the provider catalog', () => {
  assert.deepEqual(extractPortIds('{"portIds":"9922,E001,E189\\n\\n"}'), ['9922', 'E001', 'E189']);
  assert.throws(() => extractPortIds('no catalog'));
});

test('retains the previous quote and retrieval time when a source fails', () => {
  const snapshot = mergeQuote(previous, { isin, quote: null, attempts: [{ httpStatus: 403 }] }, '123', '1', now);
  assert.deepEqual(snapshot.quote, original);
  assert.equal(snapshot.status, 'unavailable');
  assert.equal(snapshot.runId, '123');
});

test('rejects a regressing valuation date and currency changes', () => {
  for (const [incoming, status] of [
    [{ ...original, price: 41, asOf: '2026-12-17', retrievedAt: now }, 'older'],
    [{ ...original, currency: 'USD', retrievedAt: now }, 'currency_mismatch'],
  ]) {
    const snapshot = mergeQuote(previous, { isin, quote: incoming, attempts: [] }, '124', '1', now);
    assert.deepEqual(snapshot.quote, original);
    assert.equal(snapshot.status, status);
  }
});

test('records the new successful retrieval on the same valuation date', () => {
  const quote = { ...original, retrievedAt: now };
  const snapshot = mergeQuote(previous, { isin, quote, attempts: [] }, '125', '1', now);
  assert.deepEqual(snapshot.quote, quote);
  assert.equal(snapshot.status, 'ok');
});

test('supports actual currency and rejects stale or invalid NAVs', () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(checkedNav(isin, 42, today, 'USD', 'https://www.es.vanguard').currency, 'USD');
  assert.throws(() => checkedNav(isin, 42, '2020-01-01', 'EUR', 'https://www.es.vanguard'));
  assert.throws(() => checkedNav(isin, -42, today, 'EUR', 'https://www.es.vanguard'));
});
