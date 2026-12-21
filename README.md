# Фармацевтика — Telegram Mini App (Cloudflare, бесплатно)

Файлы:
- public/index.html — магазин
- src/worker.js — сервер (Cloudflare Worker)
- src/seed.json — стартовый каталог
- wrangler.jsonc — настройки (сюда вписывается ID базы D1)

Пароль администратора хранится в Cloudflare как секрет ADMIN_PASSWORD (в файлах его нет).
Данные (товары, остатки, заказы, фото) хранятся в базе D1 и не пропадают при обновлениях.
