/**
 * Marketplace configs: search URLs and metadata.
 * No login required for search; selectors are in lookup.js per site.
 */

export const marketplaces = {
  poshmark: {
    id: 'poshmark',
    name: 'Poshmark',
    landingUrl: 'https://poshmark.com/feed',
    buildSearchUrl(query, opts = {}) {
      const params = new URLSearchParams({
        query: query.trim(),
        type: 'listings',
        src: 'dir',
      });
      if (opts.sold) params.set('availability', 'sold');
      else if (opts.activeOnly) params.set('availability', 'available');
      return `https://poshmark.com/search?${params.toString()}`;
    },
  },
  mercari: {
    id: 'mercari',
    name: 'Mercari',
    landingUrl: null,
    buildSearchUrl(query, opts = {}) {
      const params = new URLSearchParams({ keyword: query.trim() });
      if (opts.sold) params.set('itemStatuses', '2');
      return `https://www.mercari.com/search/?${params.toString()}`;
    },
  },
  depop: {
    id: 'depop',
    name: 'Depop',
    landingUrl: null,
    buildSearchUrl(query) {
      const params = new URLSearchParams({ q: query.trim() });
      return `https://www.depop.com/search/?${params.toString()}`;
    },
  },
  offerup: {
    id: 'offerup',
    name: 'OfferUp',
    landingUrl: null,
    buildSearchUrl(query) {
      const q = encodeURIComponent(query.trim());
      return `https://offerup.com/search?q=${q}`;
    },
  },
};

export function getMarketplace(id) {
  const m = marketplaces[id?.toLowerCase()];
  if (!m) throw new Error(`Unknown marketplace: ${id}. Use one of: ${Object.keys(marketplaces).join(', ')}`);
  return m;
}

export function getAllMarketplaces() {
  return Object.values(marketplaces);
}

export function getMarketplaceIds() {
  return Object.keys(marketplaces);
}
