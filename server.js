import express from 'express';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Load .env manually (no dotenv dep needed in Node 20+)
try {
  const env = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '.env'), 'utf8');
  for (const line of env.split('\n')) {
    const [k, ...v] = line.split('=');
    if (k && v.length) process.env[k.trim()] = v.join('=').trim();
  }
} catch {}

const __dirname = dirname(fileURLToPath(import.meta.url));
const app  = express();
const PORT = process.env.PORT || 3000;
const SHOP = process.env.SHOPIFY_DOMAIN;
const TOKEN = process.env.SHOPIFY_ACCESS_TOKEN;

// ─── CACHE ───────────────────────────────────────────────────────────────────
// Complete past months are cached indefinitely; current month re-fetches each call.
const cache = new Map();

// ─── SHOPIFY HELPERS ─────────────────────────────────────────────────────────
function monthBounds(year, month) {
  // AEST = UTC+10. Build ISO strings with explicit offset so Shopify interprets correctly.
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = new Date(year, month, 0).getDate(); // month is 1-indexed, day 0 = last day of prev
  return {
    min: `${year}-${pad(month)}-01T00:00:00+10:00`,
    max: `${year}-${pad(month)}-${pad(lastDay)}T23:59:59+10:00`,
  };
}

function extractNextLink(linkHeader) {
  if (!linkHeader) return null;
  const match = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
  if (!match) return null;
  const url = new URL(match[1]);
  return url.searchParams.get('page_info');
}

async function fetchMonthRevenue(year, month) {
  const key = `${year}-${month}`;
  const now  = new Date();
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;

  if (!isCurrentMonth && cache.has(key)) return cache.get(key);

  const { min, max } = monthBounds(year, month);
  let total = 0;
  let pageInfo = null;
  let firstPage = true;

  do {
    let url;
    if (firstPage) {
      url = `https://${SHOP}/admin/api/2024-01/orders.json?status=any&financial_status=paid&created_at_min=${encodeURIComponent(min)}&created_at_max=${encodeURIComponent(max)}&limit=250&fields=total_price`;
    } else {
      url = `https://${SHOP}/admin/api/2024-01/orders.json?limit=250&fields=total_price&page_info=${pageInfo}`;
    }

    const res = await fetch(url, {
      headers: { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' },
    });

    if (!res.ok) throw new Error(`Shopify ${res.status}: ${await res.text()}`);

    const { orders } = await res.json();
    for (const o of orders) total += parseFloat(o.total_price || 0);

    pageInfo  = extractNextLink(res.headers.get('link'));
    firstPage = false;
  } while (pageInfo);

  if (!isCurrentMonth) cache.set(key, total);
  return total;
}

// ─── REVENUE ENDPOINT ────────────────────────────────────────────────────────
app.get('/api/revenue', async (req, res) => {
  try {
    const months  = [];
    const revenue = [];

    // FY26 starts Jul 2025
    let year = 2025, month = 7;
    const now = new Date();

    while (year < now.getFullYear() || (year === now.getFullYear() && month <= now.getMonth() + 1)) {
      const rev = await fetchMonthRevenue(year, month);

      const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      months.push(`${monthNames[month - 1]} ${String(year).slice(2)}`);
      revenue.push(Math.round(rev * 100) / 100);

      month++;
      if (month > 12) { month = 1; year++; }
    }

    res.json({ months, revenue, fetchedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Revenue fetch error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── STATIC + HEALTH ─────────────────────────────────────────────────────────
app.use(express.static(join(__dirname, 'public')));
app.get('/health', (_, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`YAKD Analytics running on port ${PORT}`));
