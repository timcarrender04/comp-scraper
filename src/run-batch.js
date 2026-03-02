#!/usr/bin/env node
/**
 * Run multiple lookups with random delays between runs to reduce detection risk.
 *
 * Usage:
 *   node run-batch.js "query1" "query2" "query3"
 *   QUERIES_FILE=queries.txt node run-batch.js
 *
 * Env (optional):
 *   MIN_DELAY_SEC=60   Min seconds between runs (default 45)
 *   MAX_DELAY_SEC=180  Max seconds between runs (default 120)
 *   NUM_SESSIONS=4     Rotate across N "browsers" (default 4); each run uses session (runIndex-1) % N
 *   BROWSER_PROFILES_DIR=./.browser-profiles  Persist cookies/storage per session (different "browser" per session)
 *   OUTPUT=json        Append each run to JSON array on stdout (one object per line for streaming)
 *   DRY_RUN=1          Print queries and delays only, do not run
 *
 * Safe practice: keep under ~10–15 runs per hour; use MIN_DELAY_SEC >= 45.
 */

import { lookup } from './lookup.js';
import fs from 'fs';

const minDelaySec = parseInt(process.env.MIN_DELAY_SEC || '45', 10);
const maxDelaySec = parseInt(process.env.MAX_DELAY_SEC || '120', 10);
const numSessions = Math.max(1, parseInt(process.env.NUM_SESSIONS || '4', 10));
const outputJson = process.env.OUTPUT === 'json';
const dryRun = process.env.DRY_RUN === '1';

function ms(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function delaySec() {
  return ms(minDelaySec, maxDelaySec);
}

function getQueries() {
  const file = process.env.QUERIES_FILE;
  if (file) {
    const content = fs.readFileSync(file, 'utf8');
    return content
      .split('\n')
      .map((q) => q.trim())
      .filter(Boolean);
  }
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node run-batch.js "query1" "query2" ...');
    console.error('   or: QUERIES_FILE=queries.txt node run-batch.js');
    process.exit(1);
  }
  return args;
}

async function runBatch() {
  const queries = getQueries();
  if (!outputJson) {
    console.log(`Batch: ${queries.length} queries. Delay: ${minDelaySec}-${maxDelaySec}s. Sessions: ${numSessions} (rotate by run).`);
    if (process.env.BROWSER_PROFILES_DIR) console.log(`Profiles dir: ${process.env.BROWSER_PROFILES_DIR}`);
    console.log('');
  }

  const allResults = [];
  for (let i = 0; i < queries.length; i++) {
    const query = queries[i];
    const waitSec = i === 0 ? 0 : delaySec();

    if (i > 0) {
      if (dryRun) {
        if (!outputJson) console.log(`[dry run] Would wait ${waitSec}s then run: ${query}`);
      } else {
        if (!outputJson) console.log(`Waiting ${waitSec}s before next run...`);
        await new Promise((r) => setTimeout(r, waitSec * 1000));
      }
    }

    if (dryRun) {
      if (!outputJson) console.log(`[dry run] Would run: ${query}`);
      continue;
    }

    const sessionId = i % numSessions;
    if (!outputJson) console.log(`Run ${i + 1}/${queries.length}: "${query}" [session ${sessionId}]`);

    try {
      const { query: q, url, results } = await lookup(query, { sessionId });
      const payload = { query: q, url, results, runIndex: i + 1, totalRuns: queries.length };
      allResults.push(payload);

      if (outputJson) {
        console.log(JSON.stringify(payload));
      } else {
        console.log(`  → ${results.length} results, prices: ${results.filter((r) => r.price != null).length}`);
      }
    } catch (err) {
      if (!outputJson) console.error(`  → Error: ${err.message}`);
      if (outputJson) console.log(JSON.stringify({ error: err.message, query, runIndex: i + 1 }));
    }
  }

  if (!outputJson && !dryRun) {
    console.log('');
    console.log(`Done. ${allResults.length} runs completed.`);
  }
}

runBatch().catch((err) => {
  console.error(err);
  process.exit(1);
});
