// CommonJS is required by this standalone Node test fixture.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require('node:http');

const payload = {
  business: {
    name: 'A11y Demo Business',
    slug: 'a11y-demo',
    phone: null,
    whatsapp_number: null,
    email: null,
    locale: 'he',
    timezone: 'Asia/Jerusalem',
    storefront_language: 'he',
  },
  about: 'תוכן לדוגמה לבדיקת נגישות של עמוד העסק.',
  storefront_profile: 'other',
  branding: { storefront_theme: 'soft', hero_gallery_layout: 'slider', product_layout: 'cards', service_layout: 'cards' },
  contact_options: {
    products: { whatsapp_enabled: false, crm_enabled: false },
    services: { calendar_enabled: false, whatsapp_enabled: false, crm_enabled: false },
  },
  order_flow: {},
  opening_hours: { days: null, open_now: null, show_out_of_hours_banner: false, banner_message: null },
  catalog: {
    quote_label: 'המחיר מול העסק',
    products: { items: [], total: 0, limit: 20, offset: 0, has_more: false },
    services: { items: [], total: 0, limit: 20, offset: 0, has_more: false },
  },
  gallery: [],
  reviews: { enabled: false, count: 0, average_rating: 0, items: [] },
  sections: { about: true, gallery: false },
  og: { title: 'A11y Demo Business', description: 'בדיקת נגישות', image_url: null },
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1:4001');
  response.setHeader('content-type', 'application/json; charset=utf-8');
  if (request.method === 'GET' && url.pathname === '/api/biz/a11y-demo') {
    response.writeHead(200);
    response.end(JSON.stringify(payload));
    return;
  }
  response.writeHead(404);
  response.end(JSON.stringify({ error: 'not_found' }));
});

server.listen(4001, '127.0.0.1');
