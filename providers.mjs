const fidelityOrigins = ['https://www.fondosfidelity.es', 'https://www.fidelity.ch'];
const vanguardRegions = [
  { origin: 'https://www.es.vanguard', catalog: '/profesionales/producto' },
  { origin: 'https://www.ie.vanguard', catalog: '/products' },
];
const browserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const catalogs = new Map();
const profileFields = 'portId fundCurrency identifiers(altIds: ["ISIN"]) { altIdValue altId }';

export function checkedNav(isin, value, date, currency, source) {
  const price = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
  const timestamp = Date.parse(date);
  if (!Number.isFinite(price) || price <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > today || Date.parse(today) - timestamp > 7 * 86400000
    || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error('Invalid or stale NAV');
  }
  return { isin, price, asOf: date, currency, retrievedAt: new Date().toISOString(), source };
}

async function officialFetch(url, options, attempt) {
  const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  attempt.httpStatus = response.status;
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Provider request failed');
  }
  return response;
}

async function fidelityQuote(isin, origin, attempt) {
  const params = new URLSearchParams({ id: isin, countries: 'es', country: 'es', languages: 'es,en', language: 'es' });
  const response = await officialFetch(`${origin}/api/ce/fdh/FundData.json?${params}`, {
    headers: { 'User-Agent': browserAgent, Accept: 'application/json' },
  }, attempt);
  const data = await response.json();
  const pricing = data[isin]?.priceData;
  if (!pricing?.nav) throw new Error('ISIN not found or no NAV');
  return checkedNav(isin, pricing.nav.value, pricing.nav.date, pricing.currency, origin);
}

async function graphql(origin, operationName, portIds, query, attempt) {
  const response = await officialFetch(`${origin}/gpx/graphql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9',
      'apollographql-client-name': 'gpx', 'Content-Type': 'application/json',
      Origin: origin, 'User-Agent': browserAgent, 'x-consumer-id': 'sp7',
    },
    body: JSON.stringify({ operationName, variables: { portIds }, query }),
  }, attempt);
  const data = await response.json();
  if (data.errors?.length || !Array.isArray(data.data?.funds)) throw new Error('Invalid GraphQL response');
  return data.data.funds;
}

export function extractPortIds(html) {
  const raw = html.match(/"portIds":"([^"]+)"/)?.[1];
  if (!raw) throw new Error('Vanguard catalog not found');
  const ids = raw.replace(/\\n/g, '').split(',').map(id => id.trim());
  if (!ids.length || ids.some(id => !/^[A-Z0-9]+$/.test(id))) throw new Error('Invalid Vanguard catalog');
  return [...new Set(ids)];
}

async function loadCatalog(region) {
  const catalogAttempt = { source: region.origin, stage: 'catalog' };
  const attempts = [catalogAttempt];
  try {
    const response = await officialFetch(region.origin + region.catalog, {
      headers: { 'User-Agent': browserAgent, Accept: 'text/html' },
    }, catalogAttempt);
    const portIds = extractPortIds(await response.text());
    const lookupAttempt = { source: region.origin, stage: 'identifiers' };
    attempts.push(lookupAttempt);
    const funds = await graphql(region.origin, 'FundFinderSearchQuery', portIds,
      `query FundFinderSearchQuery($portIds: [String!]!) { funds(portIds: $portIds) { profile { ${profileFields} } } }`, lookupAttempt);
    return { funds, attempts };
  } catch (error) {
    attempts.at(-1).error = error.message;
    return { funds: [], attempts };
  }
}

function catalog(region) {
  if (!catalogs.has(region.origin)) catalogs.set(region.origin, loadCatalog(region));
  return catalogs.get(region.origin);
}

function hasIsin(profile, isin) {
  return profile?.identifiers?.some(id => id?.altId === 'ISIN' && id.altIdValue === isin);
}

async function vanguardQuote(isin, region, attempts) {
  const { funds, attempts: catalogAttempts } = await catalog(region);
  attempts.push(...catalogAttempts);
  const matches = funds.filter(fund => hasIsin(fund.profile, isin));
  if (matches.length !== 1) {
    attempts.push({ source: region.origin, stage: 'lookup', error: matches.length ? 'Ambiguous ISIN' : 'ISIN not found' });
    return null;
  }
  const attempt = { source: region.origin, stage: 'nav' };
  attempts.push(attempt);
  try {
    const portId = matches[0].profile.portId;
    const response = await graphql(region.origin, 'OfficialNav', [portId],
      `query OfficialNav($portIds: [String!]!) { funds(portIds: $portIds) { profile { ${profileFields} } pricingDetails { navPrices(limit: 1) { items { price asOfDate currencyCode } } } } }`, attempt);
    if (response.length !== 1 || !hasIsin(response[0].profile, isin)) throw new Error('ISIN mismatch');
    const fund = response[0];
    const nav = fund.pricingDetails?.navPrices?.items?.[0];
    if (!nav || nav.currencyCode !== fund.profile.fundCurrency) throw new Error('NAV currency mismatch');
    return checkedNav(isin, nav.price, nav.asOfDate, nav.currencyCode, region.origin);
  } catch (error) {
    attempt.error = error.message;
    return null;
  }
}

export async function fetchOfficialNav(isin) {
  const attempts = [];
  for (const origin of fidelityOrigins) {
    const attempt = { source: origin, stage: 'nav' };
    attempts.push(attempt);
    try {
      const quote = await fidelityQuote(isin, origin, attempt);
      return { isin, quote, attempts };
    } catch (error) {
      attempt.error = error.message;
    }
  }
  for (const region of vanguardRegions) {
    const quote = await vanguardQuote(isin, region, attempts);
    if (quote) return { isin, quote, attempts };
  }
  return { isin, quote: null, attempts };
}
