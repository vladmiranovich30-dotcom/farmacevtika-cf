import seed from './seed.json';

const PICKUP = 'Самовывоз · Белица';
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS docs (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS stock (id TEXT PRIMARY KEY, qty INTEGER NOT NULL CHECK (qty >= 0))`,
  `CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS orders (num INTEGER PRIMARY KEY, date TEXT NOT NULL, status TEXT NOT NULL, total REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const err = (status, msg) => json({ error: msg }, status);
const r2 = n => Math.round(n * 100) / 100;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const safeEq = (a, b) => {
  if (!b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const isAdmin = (req, env) => safeEq(req.headers.get('x-admin') || '', String(env.ADMIN_PASSWORD || ''));

let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.batch(SCHEMA.map(q => env.DB.prepare(q)));
  const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM docs').first();
  if (!c || !c.n) {
    const products = seed.products.map(p => ({ ...p, isNew: p.badge === 'New' || Number(p.id) > 10 }));
    const ins = (k, v) => env.DB.prepare('INSERT OR IGNORE INTO docs (key, value) VALUES (?, ?)').bind(k, JSON.stringify(v));
    await env.DB.batch([ins('tree', seed.tree), ins('products', products), ins('promo', seed.promo), ins('costs', {})]);
  }
  ready = true;
}

async function getDocs(env, keys) {
  const { results } = await env.DB.prepare(`SELECT key, value FROM docs WHERE key IN (${keys.map(() => '?').join(',')})`).bind(...keys).all();
  const out = {}; for (const r of results) out[r.key] = JSON.parse(r.value);
  return out;
}
async function getStock(env, ids) {
  if (ids && !ids.length) return {};
  const st = ids
    ? env.DB.prepare(`SELECT id, qty FROM stock WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids)
    : env.DB.prepare('SELECT id, qty FROM stock');
  const { results } = await st.all();
  const m = {}; for (const r of results) m[r.id] = r.qty;
  return m;
}
const need = items => { const m = {}; for (const i of items) m[i.id] = (m[i.id] || 0) + i.qty; return m; };
const lack = (m, stock) => { for (const [id, q] of Object.entries(m)) if (stock[id] !== undefined && q > stock[id]) return { id, left: stock[id] }; return null; };

function findFlavor(tree, id) {
  for (const cat of Object.values(tree)) for (const b of cat || []) for (const s of b.series || []) for (const f of s.flavors || [])
    if (String(f.id) === String(id)) return { price: Number(f.price), name: `${b.name} · ${f.name}`, variant: s.name };
  return null;
}
const findProduct = (products, id) => { const p = products.find(x => String(x.id) === String(id)); return p && { price: Number(p.price), name: p.name }; };

const rowToOrder = r => ({ ...JSON.parse(r.data), num: r.num, date: r.date, status: r.status, total: r.total, discount: r.discount });
async function getOrder(env, num) {
  const r = await env.DB.prepare('SELECT num, date, status, total, discount, data FROM orders WHERE num = ?').bind(num).first();
  return r ? rowToOrder(r) : null;
}
const saveOrderStmt = (env, o) => {
  const { num, date, status, total, discount, ...rest } = o;
  return env.DB.prepare('UPDATE orders SET status = ?, total = ?, discount = ?, data = ? WHERE num = ?')
    .bind(status, total, discount, JSON.stringify(rest), num);
};

async function route(req, env, url) {
  const p = url.pathname, m = req.method;
  const body = (m === 'POST' || m === 'PUT' || m === 'PATCH') ? await req.json().catch(() => ({})) : {};

  if (p.startsWith('/img/') && m === 'GET') {
    const r = await env.DB.prepare('SELECT data FROM images WHERE id = ?').bind(p.slice(5)).first();
    if (!r) return new Response('Not found', { status: 404 });
    const mt = /^data:([^;]+);base64,(.*)$/.exec(r.data);
    if (!mt) return new Response('Bad image', { status: 500 });
    const bin = atob(mt[2]); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, { headers: { 'Content-Type': mt[1], 'Cache-Control': 'public, max-age=31536000, immutable' } });
  }

  if (p === '/api/store' && m === 'GET') {
    const d = await getDocs(env, ['tree', 'products', 'promo']);
    return json({ tree: d.tree, products: d.products, promo: d.promo, stock: await getStock(env) });
  }

  if (p === '/api/orders' && m === 'POST') return placeOrder(env, body);

  if (p === '/api/orders/status' && m === 'POST') {
    const nums = (Array.isArray(body.nums) ? body.nums : []).slice(0, 30).map(Number).filter(Number.isFinite);
    if (!nums.length) return json({});
    const { results } = await env.DB.prepare(`SELECT num, status, total, discount FROM orders WHERE num IN (${nums.map(() => '?').join(',')})`).bind(...nums).all();
    const out = {}; for (const r of results) out[r.num] = { status: r.status, total: r.total, discount: r.discount };
    return json(out);
  }

  if (p.startsWith('/api/admin/') || ((p === '/api/store' || p === '/api/stock' || p === '/api/image') && m !== 'GET')) {
    if (!isAdmin(req, env)) return err(403, 'Нет доступа');
  }

  if (p === '/api/admin/check') return json({ ok: true });

  if (p === '/api/admin/store' && m === 'GET') {
    const d = await getDocs(env, ['tree', 'products', 'promo', 'costs']);
    return json({ ...d, stock: await getStock(env) });
  }

  if (p === '/api/store' && m === 'PUT') {
    const { tree, products, promo, costs } = body;
    if (!isObj(tree) || !Array.isArray(products) || !isObj(promo) || !isObj(costs)) return err(400, 'Неверные данные');
    const clean = Object.fromEntries(Object.entries(costs).filter(([, v]) => Number.isFinite(Number(v)) && Number(v) >= 0).map(([k, v]) => [k, Number(v)]));
    const docs = { tree, products, promo, costs: clean };
    for (const v of Object.values(docs)) if (JSON.stringify(v).length > 1_800_000) return err(413, 'Каталог слишком большой. Уменьшите фото.');
    await env.DB.batch(Object.entries(docs).map(([k, v]) =>
      env.DB.prepare('INSERT INTO docs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, JSON.stringify(v))));
    return json({ ok: true });
  }

  if (p === '/api/stock' && m === 'PUT') {
    const id = String(body.id || ''); const q = body.qty;
    if (!id) return err(400, 'Нет id');
    if (q === null || q === '' || q === undefined) await env.DB.prepare('DELETE FROM stock WHERE id = ?').bind(id).run();
    else {
      const n = Math.floor(Number(q)); if (!(n >= 0)) return err(400, 'Неверное количество');
      await env.DB.prepare('INSERT INTO stock (id, qty) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET qty = excluded.qty').bind(id, n).run();
    }
    return json({ ok: true });
  }

  if (p === '/api/image' && m === 'POST') {
    const data = String(body.data || '');
    if (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 1_500_000) return err(400, 'Неверное фото');
    const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    const id = [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT OR IGNORE INTO images (id, data) VALUES (?, ?)').bind(id, data).run();
    return json({ url: '/img/' + id });
  }

  if (p === '/api/admin/orders' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT num, date, status, total, discount, data FROM orders ORDER BY num DESC LIMIT 500').all();
    return json(results.map(rowToOrder));
  }

  const pm = /^\/api\/admin\/orders\/(\d+)$/.exec(p);
  if (pm && m === 'PATCH') return patchOrder(env, Number(pm[1]), body);

  return err(404, 'Не найдено');
}

async function placeOrder(env, b) {
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) return err(400, 'Укажите имя');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 30) return err(400, 'Корзина пуста');
  const d = await getDocs(env, ['tree', 'products', 'costs']);
  const items = [];
  for (const raw of b.items) {
    const qty = Math.max(1, Math.min(99, parseInt(raw.qty) || 1));
    const f = findFlavor(d.tree, raw.id), src = f || findProduct(d.products, raw.id);
    if (!src) return err(409, 'Товар больше недоступен: ' + String(raw.name || '').slice(0, 60) + '. Обновите страницу.');
    const cost = Number(d.costs[String(raw.id)]) || 0;
    items.push({ id: String(raw.id), name: src.name, variant: f ? f.variant : String(raw.variant || '').slice(0, 80), qty, price: src.price, cost, costKnown: cost > 0 });
  }
  const mneed = need(items), ids = Object.keys(mneed);
  const stock = await getStock(env, ids);
  const l = lack(mneed, stock);
  if (l) {
    const it = items.find(i => i.id === l.id);
    return err(409, l.left > 0 ? `Недостаточно в наличии: ${it.name} (осталось ${l.left})` : `Нет в наличии: ${it.name}`);
  }
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const cost = items.reduce((s, i) => s + i.cost * i.qty, 0);
  const date = new Date().toISOString();
  const data = { items, name, tgUser: String(b.tgUser || '').slice(0, 64), address: PICKUP, comment: String(b.comment || '').trim().slice(0, 500), subtotal, cost, profit: subtotal - cost, stockTaken: true };
  const stmts = ids.filter(id => stock[id] !== undefined).map(id => env.DB.prepare('UPDATE stock SET qty = qty - ? WHERE id = ?').bind(mneed[id], id));
  stmts.push(env.DB.prepare('INSERT INTO orders (num, date, status, total, discount, data) VALUES ((SELECT COALESCE(MAX(num), 1000) + 1 FROM orders), ?, ?, ?, 0, ?) RETURNING num')
    .bind(date, 'new', subtotal, JSON.stringify(data)));
  let res;
  try { res = await env.DB.batch(stmts); }
  catch (e) { return err(409, 'Товар только что закончился. Обновите страницу.'); }
  const num = res[res.length - 1].results[0].num;
  return json({ order: { num, date, status: 'new', address: PICKUP, comment: data.comment, subtotal, discount: 0, total: subtotal,
    items: items.map(({ name, variant, qty, price }) => ({ name, variant, qty, price })) } });
}

async function patchOrder(env, num, body) {
  const o = await getOrder(env, num);
  if (!o) return err(404, 'Заказ не найден');
  const { status, discount } = body;
  const stmts = [];
  if (status !== undefined) {
    if (!['new', 'done', 'cancel'].includes(status)) return err(400, 'Неверный статус');
    const was = o.status === 'cancel', will = status === 'cancel';
    const mneed = need(o.items), ids = Object.keys(mneed);
    if (!was && will && o.stockTaken) {
      for (const id of ids) stmts.push(env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ?').bind(mneed[id], id));
      o.stockTaken = false;
    }
    if (was && !will && !o.stockTaken) {
      const stock = await getStock(env, ids);
      if (lack(mneed, stock)) return err(409, 'Не хватает товара в наличии, вернуть заказ нельзя');
      for (const id of ids) if (stock[id] !== undefined) stmts.push(env.DB.prepare('UPDATE stock SET qty = qty - ? WHERE id = ?').bind(mneed[id], id));
      o.stockTaken = true;
    }
    o.status = status;
  }
  if (discount !== undefined) {
    const d = r2(Number(discount));
    if (!(d >= 0) || d > o.subtotal) return err(400, 'Скидка не может быть больше суммы заказа');
    o.discount = d; o.total = r2(o.subtotal - d); o.profit = r2(o.subtotal - d - o.cost);
  }
  stmts.push(saveOrderStmt(env, o));
  try { await env.DB.batch(stmts); } catch (e) { return err(409, 'Не удалось изменить заказ'); }
  return json({ ok: true, order: o });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/img/')) return env.ASSETS.fetch(req);
    try { await init(env); return await route(req, env, url); }
    catch (e) { console.error(e); return err(500, 'Ошибка сервера'); }
  },
};
