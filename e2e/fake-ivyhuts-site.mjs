/**
 * A SYNTHETIC stand-in for the Ivyhuts website's public endpoints, for isolated browser review only.
 * It serves the same JSON shapes as /api/search-data and /api/country-listings with obviously fake
 * "Fixture" data. It never contacts the real website and holds no real data.
 *
 *   node e2e/fake-ivyhuts-site.mjs [port]
 */
import { createServer } from 'node:http';

const PORT = Number(process.argv[2] ?? 4321);
const locations = {
  ok: true,
  data: {
    countries: [{ name: 'Germany', cityCount: 2, aliases: ['DE'] }, { name: 'United Kingdom', cityCount: 1, aliases: ['UK'] }],
    cities: [{ name: 'Berlin', country: 'Germany' }, { name: 'Munich', country: 'Germany' }, { name: 'London', country: 'United Kingdom' }],
    universities: [
      { name: 'Fixture Technical University', city: 'Berlin', country: 'Germany', curated: true },
      { name: 'Fixture University of Munich', city: 'Munich', country: 'Germany', curated: false },
      { name: 'Fixture College London', city: 'London', country: 'United Kingdom', curated: true },
    ],
    updatedAt: Date.now(),
    source: 'fixture',
  },
};
const residence = (n, city, currency, price) => ({ propertyId: `fx${n}`, propertyName: `Fixture House ${n}`, slug: `fixture-house-${n}`, city, country: city === 'London' ? 'United Kingdom' : 'Germany', price: { amount: price, currency }, priceDuration: 'week', priceWeekly: price, rating: 4.1, roomType: 'Studio', distanceToCentreKm: 2.5, nearbyUniversities: [city === 'Berlin' ? 'Fixture Technical University' : 'Fixture University of Munich'], amenities: ['Wi-Fi', 'Laundry', n % 2 ? 'Gym' : 'Study room'], billsIncluded: n % 2 === 0, offerText: n === 1 ? 'Fixture offer' : null, available: n !== 3 });
const listings = { Berlin: [1, 2, 3, 4].map((n) => residence(n, 'Berlin', 'EUR', 180 + n * 15)), Munich: [5, 6].map((n) => residence(n, 'Munich', 'EUR', 210 + n * 5)), London: [7].map((n) => residence(n, 'London', 'GBP', 260)) };

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  res.setHeader('content-type', 'application/json');
  // A SYNTHETIC landing page, so the Google Ads review can run a real page check against a local address.
  if (url.pathname === '/landing') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end('<!doctype html><html lang="en"><head><title>Fixture student rooms in Berlin</title><meta name="description" content="Synthetic page for browser review."><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Fixture rooms near campus</h1><p>This is a synthetic page. Compare rooms and send an enquiry.</p><form><button>Send enquiry</button></form></body></html>');
  }
  if (url.pathname === '/api/search-data') return res.end(JSON.stringify(locations));
  if (url.pathname === '/api/country-listings') {
    const cities = (url.searchParams.get('cities') ?? '').split(',').map((c) => c.trim()).filter(Boolean);
    return res.end(JSON.stringify({ ok: true, status: 'complete', residences: cities.flatMap((c) => listings[c] ?? []) }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ ok: false }));
}).listen(PORT, '127.0.0.1', () => console.log(`Synthetic Ivyhuts stand-in on http://localhost:${PORT}`));
