#!/usr/bin/env node
/**
 * Stealth Puppeteer lookup — search Poshmark, Mercari, Depop (no login).
 * Uses puppeteer-extra + stealth plugin, HAR-derived headers, and human-like delays.
 *
 * Multiple runs: use run-batch.js with MIN_DELAY_SEC/MAX_DELAY_SEC (e.g. 45–120s between runs)
 * to avoid rate limits and lockouts.
 */

import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { getMarketplace, getMarketplaceIds } from './marketplaces.js';

puppeteer.use(StealthPlugin());

// Multiple fingerprints = different "browsers" from same server (rotate via sessionId)
const FINGERPRINTS = [
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
    viewport: { width: 1920, height: 1080 },
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
    viewport: { width: 1440, height: 900 },
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    viewport: { width: 1536, height: 864 },
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
    viewport: { width: 1680, height: 1050 },
    acceptLanguage: 'en-US,en;q=0.9',
  },
];

function ms(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function delay(minMs = 400, maxMs = 1200) {
  return new Promise((r) => setTimeout(r, ms(minMs, maxMs)));
}

// Per-marketplace extraction (runs in browser via page.evaluate)
const EXTRACTORS = {
  poshmark: () => {
    const parsePrice = (text) => {
      if (!text) return null;
      const m = String(text).replace(/,/g, '').match(/\$?([\d.]+)/);
      return m ? parseFloat(m[1]) : null;
    };
    const items = [];
    const tiles = document.querySelectorAll('div[data-et-name="listing"][data-et-prop-location="listing_tile"]');
    tiles.forEach((tile) => {
      const titleEl = tile.querySelector('a.tile__title');
      const linkEl = tile.querySelector('a[href*="/listing/"]');
      const url = linkEl?.href?.split('?')[0];
      if (!url) return;
      let title = titleEl?.textContent?.trim();
      if (!title) title = tile.querySelector('img[alt]')?.getAttribute('alt')?.trim();
      if (!title && url) {
        const m = url.match(/\/listing\/(.+)-[a-f0-9]{24}$/i);
        if (m) title = m[1].replace(/-/g, ' ');
      }
      const priceEl = tile.querySelector('span.fw--bold');
      const priceDisplay = priceEl?.textContent?.trim() || null;
      const price = parsePrice(priceDisplay);
      const likeEl = tile.querySelector('[data-et-name="like"] span');
      const likes = likeEl ? parseInt(likeEl.textContent?.trim() || '0', 10) : null;
      items.push({
        url,
        title: title || '(no title)',
        price,
        priceDisplay: priceDisplay || (price != null ? `$${price}` : null),
        likes: likes !== null && !isNaN(likes) ? likes : null,
      });
    });
    return items.slice(0, 48);
  },
  mercari: () => {
    const parsePrice = (text) => {
      if (!text) return null;
      const m = String(text).replace(/,/g, '').match(/\$?([\d.]+)/);
      return m ? parseFloat(m[1]) : null;
    };
    const isJunkTitle = (t) => {
      if (!t || !t.trim()) return true;
      const s = String(t).trim();
      if (s.toUpperCase() === 'SOLD') return true;
      if (/^\d+%$/.test(s)) return true;
      return false;
    };
    const origin = window.location.origin;
    const items = [];
    const seen = new Set();
    const wrappers = document.querySelectorAll('a[data-testid="ProductThumbWrapper"], a[href^="/us/item/"]');
    wrappers.forEach((a) => {
      const href = a.getAttribute('href');
      const url = (href?.startsWith('http') ? href : origin + href)?.split('?')[0];
      if (!url || seen.has(url)) return;
      seen.add(url);
      const container = a.querySelector('[data-testid="ItemContainer"]');
      const priceEl = a.querySelector('[data-testid="ProductThumbItemPrice"]');
      const priceText = priceEl?.textContent?.trim();
      let price = parsePrice(priceText);
      if (price == null) {
        const parent = a.closest('[data-itemprice]');
        if (parent) price = parseInt(parent.getAttribute('data-itemprice'), 10) / 100;
      }
      const priceP = a.querySelector('[data-testid="ProductThumbItemPrice"]');
      const titleEl = priceP?.previousElementSibling || container?.querySelector('p:not([data-testid="ProductThumbItemPrice"])');
      let title = titleEl?.textContent?.trim();
      if (!title) title = a.querySelector('img[alt]')?.getAttribute('alt')?.trim();
      title = title || '(no title)';
      if (isJunkTitle(title)) return;
      const priceDisplay = price != null ? `$${price}` : (priceText || null);
      items.push({
        url,
        title,
        price,
        priceDisplay: priceDisplay || (price != null ? `$${price}` : null),
        likes: null,
      });
    });
    return items.slice(0, 48);
  },
  depop: () => {
    const parsePrice = (text) => {
      if (!text) return null;
      const m = String(text).replace(/,/g, '').match(/[$£]?([\d,.]+)/);
      return m ? parseFloat(m[1].replace(/,/g, '')) : null;
    };
    const origin = window.location.origin;
    const items = [];
    const listItems = document.querySelectorAll('li a[href*="/products/"]');
    const seen = new Set();
    listItems.forEach((a) => {
      const href = a.getAttribute('href');
      const full = href && href.startsWith('http') ? href : origin + (href && href.startsWith('/') ? href : '/' + (href || ''));
      const url = full && full.split('?')[0];
      if (!url || !url.includes('/products/') || seen.has(url)) return;
      seen.add(url);
      const li = a.closest('li');
      const priceEl = li ? li.querySelector('p[aria-label="Price"], [class*="styles_price"]') : null;
      const priceDisplay = priceEl ? priceEl.textContent.trim() : null;
      const price = parsePrice(priceDisplay);
      const titleEl = a.querySelector('[data-testid="productTitle"], [class*="title"], [class*="Title"]');
      const title = a.getAttribute('aria-label') || (titleEl && titleEl.textContent.trim());
      let fallbackTitle = '(no title)';
      if (!title && url) {
        const slug = url.split('/products/')[1];
        if (slug) fallbackTitle = slug.replace(/\/$/, '').replace(/-/g, ' ').slice(0, 80);
      }
      items.push({
        url,
        title: title || fallbackTitle,
        price,
        priceDisplay: priceDisplay || (price != null ? `$${price}` : null),
        likes: null,
      });
    });
    return items.slice(0, 48);
  },
  offerup: () => {
    const parsePrice = (text) => {
      if (!text) return null;
      const m = String(text).replace(/,/g, '').match(/\$?([\d,.]+)/);
      return m ? parseFloat(m[1].replace(/,/g, '')) : null;
    };
    const origin = window.location.origin;
    const items = [];
    const seen = new Set();
    const links = document.querySelectorAll('a[href*="/item/detail/"]');
    links.forEach((a) => {
      const href = a.getAttribute('href');
      const full = href && href.startsWith('http') ? href : (origin + (href && href.startsWith('/') ? href : '/' + (href || '')));
      const url = full && full.split('?')[0];
      if (!url || !url.includes('/item/detail/') || seen.has(url)) return;
      seen.add(url);
      const card = a.closest('article, [class*="card"], [class*="Card"], [class*="listing"], [class*="item"]') || a;
      const priceEl = card.querySelector('[class*="price"], [class*="Price"], [data-testid*="price"]') || a.querySelector('[class*="price"]');
      const priceDisplay = priceEl ? priceEl.textContent.trim() : null;
      let price = parsePrice(priceDisplay);
      const titleEl = a.querySelector('[class*="title"], [class*="Title"], [data-testid*="title"]') || a;
      let title = a.getAttribute('aria-label') || titleEl?.textContent?.trim();
      if (!title && a.querySelector('img[alt]')) title = a.querySelector('img[alt]').getAttribute('alt');
      title = title || '(no title)';
      if (price == null && title) {
        const fromTitle = parsePrice(title);
        if (fromTitle != null) {
          price = fromTitle;
        }
      }
      const finalPriceDisplay = price != null ? `$${price}` : (priceDisplay || null);
      items.push({
        url,
        title,
        price,
        priceDisplay: finalPriceDisplay,
        likes: null,
      });
    });
    return items.slice(0, 48);
  },
};

export async function lookup(query, options = {}) {
  const wantHeaded = process.env.HEADED === '1';
  const hasDisplay = Boolean(process.env.DISPLAY);
  const headless = !wantHeaded || !hasDisplay;
  const { slowMo = 50, timeout = 30000, sessionId = 0, marketplace: marketplaceId = 'poshmark', sold: optionsSold } = options;
  const marketplaceIdEnv = process.env.MARKETPLACE;
  const mid = (marketplaceIdEnv || marketplaceId).toLowerCase();
  const marketplace = getMarketplace(mid);
  const extractor = EXTRACTORS[mid];
  if (!extractor) throw new Error(`No extractor for marketplace: ${mid}`);
  const sold = optionsSold ?? (process.env.POSHMARK_SOLD === '1' || process.env.MERCARI_SOLD === '1');

  const sessionIdEnv = process.env.SESSION_ID;
  const sid = sessionIdEnv !== undefined ? parseInt(sessionIdEnv, 10) : sessionId;
  const fp = FINGERPRINTS[Math.abs(sid) % FINGERPRINTS.length];
  const windowSize = `${fp.viewport.width},${fp.viewport.height}`;

  if (wantHeaded && !hasDisplay) {
    console.warn('HEADED=1 ignored: no DISPLAY (use headless or run where X is available).');
  }

  const useProfile = process.env.BROWSER_PROFILES_DIR !== undefined;
  const userDataDir = useProfile
    ? `${process.env.BROWSER_PROFILES_DIR}/session-${Math.abs(sid) % FINGERPRINTS.length}`
    : undefined;

  const launchOpts = {
    headless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--disable-gpu',
      `--window-size=${windowSize}`,
    ],
    defaultViewport: null,
    slowMo,
    ignoreDefaultArgs: ['--enable-automation'],
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (userDataDir) launchOpts.userDataDir = userDataDir;

  const browser = await puppeteer.launch(launchOpts);

  const page = await browser.newPage();

  await page.setUserAgent(fp.userAgent);
  await page.setExtraHTTPHeaders({
    'Accept-Language': fp.acceptLanguage,
  });
  await page.setViewport(fp.viewport);

  const fast = process.env.FAST === '1';
  const delayLanding = fast ? [600, 1200] : [1500, 3500];
  const delaySearch = fast ? [800, 1800] : [2000, 4500];
  const waitUntil = fast ? 'domcontentloaded' : 'networkidle2';

  try {
    if (marketplace.landingUrl) {
      await page.goto(marketplace.landingUrl, { waitUntil: 'domcontentloaded', timeout });
      await delay(...delayLanding);
    }

    const searchUrl = marketplace.buildSearchUrl(query, (mid === 'poshmark' || mid === 'mercari') ? { sold } : {});
    await page.goto(searchUrl, { waitUntil, timeout });
    await delay(...delaySearch);

    if (process.env.DUMP_HTML === '1') {
      const html = await page.content();
      const fs = await import('fs');
      const fname = `${mid}-search-page.html`;
      fs.writeFileSync(fname, html, 'utf8');
      console.warn(`Wrote ${fname} for inspection.`);
    }

    const results = await page.evaluate(extractor);
    const listingType = (mid === 'poshmark' || mid === 'mercari') && sold ? 'sold' : 'active';
    const withMarketplace = results.map((r) => ({ ...r, marketplace: mid, listingType }));

    return { query, url: searchUrl, marketplace: mid, listingType, results: withMarketplace };
  } finally {
    await browser.close();
  }
}

export { getMarketplace, getMarketplaceIds, getAllMarketplaces } from './marketplaces.js';

async function main() {
  const args = process.argv.slice(2);
  const query = process.env.SEARCH_QUERY || args[0] || 'rose + olive';
  const marketplaceArg = args[1] ?? process.env.MARKETPLACE ?? 'poshmark';
  const outputJson = process.env.OUTPUT === 'json';

  if (!outputJson) console.log('Searching (stealth):', query, '|', marketplaceArg);

  const out = await lookup(query, { marketplace: marketplaceArg });
  const { url, marketplace, results, listingType } = out;

  if (outputJson) {
    console.log(JSON.stringify({ query, url, marketplace, listingType, results }, null, 0));
    return;
  }
  console.log('Marketplace:', marketplace, '| URL:', url);
  console.log('Results:', results.length);
  results.forEach((r, i) => {
    const priceStr = r.price != null ? ` ${r.priceDisplay}` : '';
    const likesStr = r.likes != null ? ` (${r.likes} likes)` : '';
    console.log(`  ${i + 1}. [${r.marketplace}] ${r.title || r.url}${priceStr}${likesStr}`);
  });
  if (results.some((r) => r.price != null)) {
    const withPrice = results.filter((r) => r.price != null);
    const avg = withPrice.reduce((s, r) => s + r.price, 0) / withPrice.length;
    const min = Math.min(...withPrice.map((r) => r.price));
    const max = Math.max(...withPrice.map((r) => r.price));
    console.log(`\nPrice range: $${min} - $${max}  avg: $${avg.toFixed(2)}  (n=${withPrice.length})`);
  }
}

const isMain = process.argv[1]?.endsWith('lookup.js');
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
