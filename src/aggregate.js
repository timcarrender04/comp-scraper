#!/usr/bin/env node
/**
 * Search multiple marketplaces and aggregate results for supply/demand.
 *
 * Usage:
 *   node aggregate.js "rose"
 *   node aggregate.js "vintage jacket" poshmark mercari depop
 *   MARKETPLACES=poshmark,mercari,depop node aggregate.js "rose"
 *
 * Env:
 *   MARKETPLACES=poshmark,mercari,depop  (default: all)
 *   DELAY_BETWEEN_MS=3000                delay between each marketplace when sequential (default 3000)
 *   AGGREGATE_PARALLEL=1                 run marketplaces in parallel (faster)
 *   AGGREGATE_CONCURRENCY=2              max concurrent lookups when parallel (default 2)
 *   OUTPUT=json                          output one JSON object with aggregated results
 */

import { lookup, getMarketplaceIds } from './lookup.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const STOPWORDS = new Set(['size', 'the', 'of', 'with', 'for', 'and', 'men', 'womens', 'mens', 'women', 'tee', 'shirt', 'medium', 'large', 'small', 'xl', 'xxl', 'm', 'l', 's']);
function getSubstantiveTerms(query) {
  if (!query || typeof query !== 'string') return [];
  const words = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return [...new Set(words)];
}

function titleMatchesQuery(title, terms) {
  if (!terms.length) return true;
  const t = (title || '').toLowerCase();
  return terms.some((term) => t.includes(term));
}

function filterByRelevance(results, query) {
  const terms = getSubstantiveTerms(query);
  if (!terms.length) return results;
  return results.filter((r) => titleMatchesQuery(r.title, terms));
}

function getMarketplacesList() {
  const env = process.env.MARKETPLACES;
  if (env) return env.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return getMarketplaceIds();
}

async function runWithConcurrency(tasks, concurrency) {
  const results = [];
  const executing = new Set();
  for (const [i, task] of tasks.entries()) {
    const p = Promise.resolve().then(() => task()).then((r) => ({ i, r }));
    results.push(p);
    const e = p.then(() => { executing.delete(e); });
    executing.add(e);
    if (executing.size >= concurrency) await Promise.race(executing);
  }
  return Promise.all(results).then((arr) => arr.sort((a, b) => a.i - b.i).map((x) => x.r));
}

export async function aggregateSearch(query, options = {}) {
  const {
    marketplaces = getMarketplacesList(),
    delayBetweenMs = parseInt(process.env.DELAY_BETWEEN_MS || '3000', 10),
    parallel = process.env.AGGREGATE_PARALLEL === '1',
    concurrency = Math.max(1, parseInt(process.env.AGGREGATE_CONCURRENCY || '2', 10)),
  } = options;
  const byMarketplace = {};
  const allResults = [];

  if (parallel && marketplaces.length > 1) {
    const tasks = marketplaces.map((m) => () =>
      lookup(query, { marketplace: m })
        .then(({ marketplace, results }) => ({ marketplace, results }))
        .catch((err) => ({ marketplace: m, results: [], error: err.message }))
    );
    const outcomes = await runWithConcurrency(tasks, concurrency);
    for (const { marketplace, results, error } of outcomes) {
      byMarketplace[marketplace] = { count: results.length, results };
      if (error) byMarketplace[marketplace].error = error;
      results.forEach((r) => allResults.push(r));
    }
  } else {
    for (let i = 0; i < marketplaces.length; i++) {
      const m = marketplaces[i];
      if (i > 0) await delay(delayBetweenMs);
      try {
        const { marketplace, results } = await lookup(query, { marketplace: m });
        byMarketplace[marketplace] = { count: results.length, results };
        results.forEach((r) => allResults.push(r));
      } catch (err) {
        byMarketplace[m] = { count: 0, results: [], error: err.message };
      }
    }
  }

  const filtered = filterByRelevance(allResults, query);
  const byMarketplaceFiltered = {};
  for (const r of filtered) {
    const m = r.marketplace;
    if (!byMarketplaceFiltered[m]) byMarketplaceFiltered[m] = { count: 0, results: [] };
    byMarketplaceFiltered[m].count++;
    byMarketplaceFiltered[m].results.push(r);
  }
  const pricesFiltered = filtered.filter((r) => r.price != null).map((r) => r.price);
  const totalWithPriceF = pricesFiltered.length;
  const priceSumF = pricesFiltered.reduce((a, b) => a + b, 0);

  const round2 = (n) => (n != null && typeof n === 'number' ? Math.round(n * 100) / 100 : n);
  const summary = {
    query,
    marketplaces: Object.keys(byMarketplace),
    totalListings: filtered.length,
    totalWithPrice: totalWithPriceF,
    avgPrice: totalWithPriceF ? round2(priceSumF / totalWithPriceF) : null,
    minPrice: pricesFiltered.length ? round2(Math.min(...pricesFiltered)) : null,
    maxPrice: pricesFiltered.length ? round2(Math.max(...pricesFiltered)) : null,
    byMarketplace: Object.fromEntries(
      Object.entries(byMarketplaceFiltered).map(([k, v]) => {
        const withPrice = v.results.filter((r) => r.price != null);
        const prices = withPrice.map((r) => r.price);
        const n = prices.length;
        return [
          k,
          {
            count: v.count,
            withPrice: n,
            avgPrice: n ? round2(prices.reduce((a, b) => a + b, 0) / n) : null,
            minPrice: n ? round2(Math.min(...prices)) : null,
            maxPrice: n ? round2(Math.max(...prices)) : null,
          },
        ];
      })
    ),
  };

  return { summary, results: filtered, byMarketplace: byMarketplaceFiltered };
}

async function main() {
  const args = process.argv.slice(2);
  const query = process.env.SEARCH_QUERY || args[0] || 'rose';
  const marketplaces = args.length > 1 ? args.slice(1) : getMarketplacesList();
  const outputJson = process.env.OUTPUT === 'json';

  if (!outputJson) console.log('Aggregate search:', query, '| marketplaces:', marketplaces.join(', '));

  const { summary, results, byMarketplace } = await aggregateSearch(query, { marketplaces });

  if (outputJson) {
    console.log(JSON.stringify({ summary, results, byMarketplace }, null, 0));
    return;
  }

  console.log('\n--- Summary ---');
  console.log('Total listings:', summary.totalListings);
  console.log('With price:', summary.totalWithPrice);
  if (summary.avgPrice != null) {
    console.log('Price: min $' + summary.minPrice + ', max $' + summary.maxPrice + ', avg $' + summary.avgPrice.toFixed(2));
  }
  console.log('By marketplace:', JSON.stringify(summary.byMarketplace, null, 2));
  console.log('\n--- Results (sample) ---');
  results.slice(0, 20).forEach((r, i) => {
    const p = r.price != null ? ` ${r.priceDisplay}` : '';
    console.log(`  ${i + 1}. [${r.marketplace}] ${r.title || r.url}${p}`);
  });
  if (results.length > 20) console.log('  ... and', results.length - 20, 'more');
}

const isMain = process.argv[1]?.endsWith('aggregate.js');
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
