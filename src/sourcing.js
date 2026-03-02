#!/usr/bin/env node
/**
 * Thrift sourcing: buy or pass based on comps and your cost.
 *
 * Runs an aggregate search (or uses piped JSON), then recommends whether to buy
 * at the given thrift price based on comp prices, fees, and minimum profit target.
 *
 * Usage:
 *   node sourcing.js "under armor fleece jacket" 8
 *   THRIFT_COST=8 MIN_PROFIT=5 node sourcing.js "under armor fleece jacket"
 *   node aggregate.js "query" | node sourcing.js "query" 8   # reuse comps (SOURCE_FROM_STDIN=1)
 *
 * Env:
 *   SEARCH_QUERY / args[0]   search term
 *   THRIFT_COST / args[1]    what you pay at thrift (required)
 *   MIN_PROFIT               minimum profit after fees (default 5)
 *   FEE_RATE                 assumed fee as decimal, e.g. 0.15 for 15% (default 0.15)
 *   OUTPUT=json             emit JSON with recommendation and reason
 *   SOURCE_FROM_STDIN=1     read aggregate JSON from stdin instead of running search
 */

import { aggregateSearch } from './aggregate.js';

function parseNum(val, defaultVal) {
  if (val === undefined || val === null || val === '') return defaultVal;
  const n = parseFloat(val);
  return Number.isFinite(n) ? n : defaultVal;
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return null;
  const i = (p / 100) * (sortedArr.length - 1);
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  if (lo === hi) return sortedArr[lo];
  return sortedArr[lo] + (i - lo) * (sortedArr[hi] - sortedArr[lo]);
}

export function recommend(summary, thriftCost, options = {}) {
  const { minProfit = 5, feeRate = 0.15, oversaturateCount = 250 } = options;
  const prices = summary.results?.filter((r) => r.price != null).map((r) => r.price) ?? [];
  const totalListings = summary.summary?.totalListings ?? summary.results?.length ?? 0;
  const totalWithPrice = summary.summary?.totalWithPrice ?? prices.length;
  const avgPrice = summary.summary?.avgPrice ?? (prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null);
  const minPrice = summary.summary?.minPrice ?? (prices.length ? Math.min(...prices) : null);
  const maxPrice = summary.summary?.maxPrice ?? (prices.length ? Math.max(...prices) : null);

  if (!prices.length) {
    return {
      recommendation: 'pass',
      reason: 'No comps with prices. Cannot estimate resale value.',
      thriftCost,
      minProfit,
      estimatedNet: null,
      estimatedProfit: null,
      summary: { totalListings, totalWithPrice: 0, avgPrice: null, minPrice: null, maxPrice: null },
    };
  }

  const sorted = [...prices].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  const p25 = percentile(sorted, 25);
  // Use 25th percentile as conservative "sell price" (price to move)
  const conservativePrice = p25 ?? median ?? avgPrice;
  const estimatedNet = conservativePrice * (1 - feeRate);
  const estimatedProfit = estimatedNet - thriftCost;

  let recommendation = 'pass';
  let reason = '';

  if (thriftCost >= maxPrice) {
    reason = `Your cost ($${thriftCost}) is at or above the highest comp ($${maxPrice}). No margin.`;
  } else if (estimatedProfit < minProfit) {
    reason = `Est. profit ~$${estimatedProfit.toFixed(2)} (sell ~$${conservativePrice.toFixed(0)}, net ~$${estimatedNet.toFixed(2)} after ~${Math.round(feeRate * 100)}% fees). Below your $${minProfit} minimum.`;
  } else if (totalListings >= oversaturateCount && avgPrice < 15) {
    reason = `Market is saturated (${totalListings} listings) and avg comp is low ($${avgPrice.toFixed(2)}). Hard to stand out.`;
  } else {
    recommendation = 'buy';
    reason = `Est. profit ~$${estimatedProfit.toFixed(2)} (sell ~$${conservativePrice.toFixed(0)}, net ~$${estimatedNet.toFixed(2)} after fees). ${totalListings} comps; avg $${avgPrice.toFixed(2)}.`;
  }

  return {
    recommendation,
    reason,
    thriftCost,
    minProfit,
    feeRate,
    estimatedNet: Math.round(estimatedNet * 100) / 100,
    estimatedProfit: Math.round(estimatedProfit * 100) / 100,
    conservativeSellPrice: Math.round(conservativePrice * 100) / 100,
    summary: {
      totalListings,
      totalWithPrice,
      avgPrice: avgPrice != null ? Math.round(avgPrice * 100) / 100 : null,
      minPrice,
      maxPrice,
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const query = process.env.SEARCH_QUERY || args[0];
  const thriftCostArg = process.env.THRIFT_COST ?? args[1];
  const thriftCost = parseNum(thriftCostArg, NaN);
  const minProfit = parseNum(process.env.MIN_PROFIT, 5);
  const feeRate = parseNum(process.env.FEE_RATE, 0.15);
  const outputJson = process.env.OUTPUT === 'json';
  const fromStdin = process.env.SOURCE_FROM_STDIN === '1';

  if (!query || !query.trim()) {
    console.error('Usage: node sourcing.js "<search query>" <thrift_cost>');
    console.error('   or: THRIFT_COST=8 SEARCH_QUERY="under armor jacket" node sourcing.js');
    process.exit(1);
  }
  if (!Number.isFinite(thriftCost) || thriftCost < 0) {
    console.error('Provide a valid thrift cost (number): args[1] or THRIFT_COST');
    process.exit(1);
  }

  let aggregateResult;
  if (fromStdin) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    aggregateResult = JSON.parse(raw);
  } else {
    if (!outputJson) console.log('Running comps for:', query.trim(), '...');
    aggregateResult = await aggregateSearch(query.trim());
  }

  const result = recommend(aggregateResult, thriftCost, { minProfit, feeRate });

  if (outputJson) {
    console.log(JSON.stringify(result, null, 0));
    return;
  }

  console.log('\n--- Thrift sourcing ---');
  console.log('Query:', query.trim());
  console.log('Your cost: $' + thriftCost);
  console.log('Min profit target: $' + minProfit);
  console.log('Comps: ' + result.summary.totalWithPrice + ' with price (of ' + result.summary.totalListings + ')');
  console.log('Price range: $' + result.summary.minPrice + ' - $' + result.summary.maxPrice + ' (avg $' + result.summary.avgPrice + ')');
  console.log('');
  console.log(result.recommendation.toUpperCase() + ': ' + result.reason);
  if (result.estimatedNet != null) {
    console.log('(Est. sell ~$' + result.conservativeSellPrice + ' → net ~$' + result.estimatedNet + ' → profit ~$' + result.estimatedProfit + ')');
  }
}

const isMain = process.argv[1]?.endsWith('sourcing.js');
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
