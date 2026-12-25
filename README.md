# Telegram Media Market (Bot + Mini App)

People sell their own photos and videos inside Telegram groups. The group sees a blurred, locked preview with a **🔓 Unlock & Pay ₦X** button. Buyers pay with **Paystack Checkout** (card, bank transfer or USSD), and the money goes into **your Paystack account**. The bot sends the original to the buyer's private chat (`protect_content`).

**Several files, one price.** A seller can post up to 10 photos and videos together. The group sees one blurred collage with one price and one **Unlock** button, and the buyer gets every file as a single album after paying once.

**Sellers don't need a bank account to start.** Each sale adds to their **balance**. When they want their money, they tap **Withdraw**, and only then are they asked for their bank account (verified through Paystack). An admin approves the withdrawal, paid through a Paystack Transfer or by you paying them yourself.

- **Backend:** Node.js and TypeScript, [grammY](https://grammy.dev), Express, Prisma (MySQL), sharp, multer (memory storage only)
- **Mini App:** React, Vite, Tailwind CSS v4, `@twa-dev/sdk` (in `/miniapp`)
- **Hosting:** one Render Web Service serves the bot webhook, the Mini App API, the Paystack webhook and the built Mini App. MySQL is hosted elsewhere.

---

## How it works

```
Seller (Mini App) ──upload + "this is my own content" ──▶ private storage channel → file_id
                                   └─ sharp blur(35) preview ──▶ group post: "🔓 Unlock & Pay ₦X" · "🚩 Report"

Buyer taps Unlock ─▶ Mini App checkout opens right there ─▶ "Pay" opens Paystack Checkout
Buyer pays ───────▶ money settles in YOUR Paystack account
               └──▶ charge.success webhook ─▶ verify with Paystack ─▶ PAID ─▶ original sent to buyer's DM (DELIVERED)

Seller's balance ─▶ "Withdraw" ─▶ (adds bank account the first time) ─▶ withdrawal request
Admin section ────▶ pay the withdrawal (one Paystack Transfer, or "mark paid manually"), or reject it
                ├─▶ disputes: refund the buyer (Paystack Refund) or reject
                └─▶ moderation: take down listings, ban users, manage admins (owner only)
```

- **No files are written to disk.** Uploads stay in memory (`multer.memoryStorage()`) and the originals are kept in Telegram's cloud by posting them to a private channel. The database stores only the `file_id`.
- **Money is stored in kobo** (`Int`). Fee = `max(price × PLATFORM_FEE_PERCENT%, MIN_PLATFORM_FEE_KOBO)`. The buyer pays price + fee, and the full price goes to the seller's balance.
- **Production uses webhooks** (`/api/telegram/webhook`, protected with a secret token). **Development uses long polling**, chosen automatically from `NODE_ENV`.

### Payments

Each order is one Paystack transaction, and the order reference is the Paystack reference. A payment is confirmed in any of four ways, all idempotent and all re-checked with `GET /transaction/verify/:reference`:

1. the `charge.success` webhook,
2. the page Paystack redirects the buyer to after paying (`/payment/callback`),
3. the buyer tapping **"I've paid, check now"** in the Mini App,
4. a background job that re-checks recent unpaid checkouts every 6 minutes, in case a webhook was missed.

The order moves `PENDING → PAID` in one atomic update. The original is then sent to the buyer (`DELIVERED`). Failed deliveries (for example, the buyer blocked the bot) are retried every 2 minutes. Underpayments are logged and flagged to the buyer instead of being delivered.

### Admin section

Open it from the **🛡 Admin** button in the Mini App, or send **`/admin`** to the bot.

| Tab | What you can do |
|---|---|
| 📊 **Overview** | New uploads not yet checked, money collected, platform fees, withdrawals waiting, sellers' unwithdrawn balances, paid to sellers, refunds, open disputes and reports, users, recent activity log |
| 💸 **Withdrawals** | Sellers' withdrawal requests with the bank account and the sales included. **Pay via Paystack** (one Transfer from your Paystack balance), **Mark paid manually** (you paid from your bank app), or **Reject** (money goes back to the seller's balance) |
| 🧾 **Orders** | Every order (paid, unpaid, refunded) and where the seller's earnings are (in balance, in a withdrawal, withdrawn, on hold). **Refund buyer** on any paid order. **Check with Paystack** when a buyer says they paid but the order is still unpaid |
| ⚖️ **Disputes** | Buyers open disputes from *My Purchases → Report a problem*. Paystack chargebacks show up here too. While a dispute is open, that sale is **on hold**: it is taken out of any unpaid withdrawal and can't be withdrawn until you **Refund buyer** or **Reject** the dispute |
| 📸 **Uploads** | A thumbnail grid of everything sellers post: **New** (not checked yet), **Reported**, **Live**, **Removed**, **All**. Tap one to view the original photo or video full-screen, then **✓ Looks fine**, **Remove…** (you write the message the seller receives), **Ban seller…**, **Dismiss reports** or **Skip**. After each action the next upload opens, so you can go through a backlog quickly |
| 👥 **Users** | Search users and see their sales, purchases, removed listings and bank. **Ban / Unban.** The owner also sees **Make admin / Remove admin** |

**Who can get in**

- **Owner:** the Telegram account in `SUPER_ADMIN_TG_ID` (send `/id` to the bot to get yours). The owner is always an admin, can't be banned, and is the **only** person who can make or remove admins.
- **Admins:** people the owner promoted in *Users*. They can do everything except change admin roles or ban the owner. Only the owner can ban another admin.
- **Everyone else** gets `403` from every `/api/admin/*` route. The check runs on the server using the signed Telegram login (`initData`), so a hidden button can't be bypassed.

**What a ban does:** the user can no longer use the bot or the Mini App (no selling, no buying). Their listings are taken down if you tick the box, their group posts are deleted, and new purchases of their items are blocked. They can't request new withdrawals. A withdrawal they already requested stays in the Withdrawals tab for you to pay or reject.

**What a refund does:** the full amount goes back to the buyer through the Paystack Refund API. The buyer loses access to the item, and the sale's earnings are removed from the seller's balance (or from their withdrawal, if it hasn't been paid yet). If the seller **already withdrew** that money, the admin section asks you to confirm, because the platform then covers the loss.

**Uploads go live immediately, and checking them is silent.** No post waits for approval. You check the **New** list whenever you have time. Sellers never see whether a post was checked, and marking one *Looks fine* sends nothing. The only time a seller hears from you is when you remove a post, and they receive your message as you wrote it. Removing a post deletes it from the group. People who already bought it keep their file.

The viewer loads files through `/api/admin-media/...` using signed links that expire after an hour, streamed straight from Telegram. The bot token never reaches the browser and nothing is saved to disk. If a file won't load, the viewer offers to send it to your Telegram chat instead.

**Content rule:** sellers must tick *"This photo or video is my own"* before posting. Anyone can tap **🚩 Report** under a group post or in the checkout screen, and admins get a DM when an item is reported or a dispute is opened.

---

## Project layout

```
├── prisma/
│   ├── schema.prisma               # MySQL models
│   └── migrations/                 # 0001_init, 0002_checkout_admin (applied by `npm start`)
├── src/
│   ├── index.ts                    # boot: DB, bot, HTTP, webhook/polling, sweeper
│   ├── config/env.ts               # zod-validated environment
│   ├── bot/                        # grammY bot, handlers, deep links
│   ├── server/
│   │   ├── app.ts                  # Express app (routes + static Mini App)
│   │   ├── auth.ts                 # Telegram initData HMAC validation
│   │   ├── miniappApi.ts           # /api/miniapp/*
│   │   ├── adminApi.ts             # /api/admin/* (admins only)
│   │   ├── adminMedia.ts           # signed media stream for the admin uploads viewer
│   │   ├── paymentCallback.ts      # page Paystack returns buyers to
│   │   └── paystackWebhook.ts      # /api/webhooks/paystack
│   ├── services/                   # paystack, orders, payouts/refunds/disputes, moderation, listings, users
│   └── lib/                        # prisma, money, ids, audit, logger
├── miniapp/                        # React + Vite + Tailwind Mini App
│   └── src/pages/                  # Home, BankSetup, SellMedia, Checkout, Withdraw, Admin (+ admin/ tabs)
├── render.yaml
└── .env.example
```

---

## 1. Telegram setup

1. **Create the bot:** in [@BotFather](https://t.me/BotFather), send `/newbot` and copy the token into `BOT_TOKEN`.
2. **Allow groups:** BotFather → your bot → *Bot Settings* → *Allow Groups* → **On**. Group privacy can stay on, because the bot only needs commands and button presses.
3. **Configure the Mini App (required).** Every bot button opens the Mini App. In groups (Unlock, Report, Sell) that has to go through `t.me/...?startapp=` links, because Telegram does not allow `web_app` buttons in groups, and those links only work once a Mini App is set up here. Pick one option:
   - **Main Mini App (simplest):** BotFather → your bot → *Bot Settings* → *Configure Mini App* → *Enable Mini App*, then set the URL to `https://<your-service>.onrender.com/`. Links look like `https://t.me/<bot>?startapp=sell_<groupId>`. Leave `MINIAPP_SHORT_NAME` empty.
   - **Named Mini App:** send `/newapp` with the same URL and pick a short name, e.g. `market`. Set `MINIAPP_SHORT_NAME=market`. Links look like `https://t.me/<bot>/market?startapp=...`.
   - **Recommended: the Named Mini App.** Some Telegram apps open the bot chat instead of the Main Mini App from group links. Named links (`t.me/<bot>/<name>`) open the Mini App directly everywhere.
   - If neither is set up, group buttons open the bot chat instead. The server checks this on start-up: it logs an error and DMs the admins with these steps. Once it's fixed, the server updates the buttons on existing pinned launchers and posts by itself (spaced out to respect Telegram's limits).
4. **Create the storage channel (`MEDIA_STORAGE_CHANNEL_ID`):**
   1. Create a **private** Telegram channel, e.g. "Media Vault". Keep it private, because anyone who joins it could see the originals.
   2. Add your bot as an **administrator** with permission to *Post Messages*.
   3. Post any message in the channel and forward it to [@RawDataBot](https://t.me/RawDataBot) (or a similar bot) to read the chat id. It looks like `-1001234567890`.
   4. Set `MEDIA_STORAGE_CHANNEL_ID=-1001234567890`.
5. **Connect a group:** add the bot to a group. It registers the group and posts a launcher message with a **📸 Sell Photo / Video** button. If the bot is an admin with *Pin Messages*, it pins that message. Admins can run `/setup` later to repost it.
6. **Auto-repost:** every `REPOST_INTERVAL_MINUTES` (default 60) each live post is posted again at the bottom of its group, with the same blurred preview, price and buttons, and the old copy is deleted. It goes one post at a time: at most one repost per group per minute, alternating between sellers, sent silently. Paused and removed posts and banned sellers are skipped. Set `REPOST_INTERVAL_MINUTES=0` to turn it off. Give the bot *Delete Messages* in the group so old copies can be removed.
7. **Sell reminders:** every `SELL_REMINDER_HOURS` (default 2) the bot posts a short "want to sell?" message with a **📸 Sell Photo / Video** button in each group. It's sent silently, and the previous reminder is deleted first so the chat doesn't fill up. Set `SELL_REMINDER_HOURS=0` to turn reminders off.

---

## 2. External MySQL

You need MySQL 8 reachable from Render over the internet with TLS. Any of these work:

| Provider | Notes |
|---|---|
| **Aiven for MySQL** | Free plan available. Take the *Service URI* and replace `?ssl-mode=REQUIRED` (Prisma ignores it) with `?sslaccept=accept_invalid_certs`, which is encrypted but doesn't verify Aiven's project CA. For full verification, commit Aiven's `ca.pem` next to `schema.prisma` and use `?sslcert=ca.pem` instead. |
| **Railway MySQL** | Use the **public** `MYSQL_PUBLIC_URL` (TCP proxy host and port), not the internal one. |
| **PlanetScale (MySQL/Vitess)** | Works as is: the schema uses no foreign keys. Create a password with *read/write*, and use the Prisma connection string with `?sslaccept=strict`. |

Set it as:

```
DATABASE_URL=mysql://USER:PASSWORD@HOST:PORT/DBNAME?sslaccept=strict
```

Tables are created by the committed migration. `npm start` runs `prisma migrate deploy` before the server starts, so a new database is ready on the first deploy. To create the tables by hand, run `npx prisma migrate deploy`.

---

## 3. Paystack setup

You only need a standard Paystack account. **Dedicated Virtual Accounts are not used.**

1. **API keys:** Dashboard → *Settings* → *API Keys & Webhooks*. Copy the secret and public keys into `PAYSTACK_SECRET_KEY` and `PAYSTACK_PUBLIC_KEY`.
2. **Webhook URL:** on the same page, set the webhook URL to
   ```
   https://<your-service>.onrender.com/api/webhooks/paystack
   ```
   Every request is checked against the `x-paystack-signature` header (HMAC-SHA512 with your secret key). The server handles `charge.success`, `transfer.success`, `transfer.failed`, `transfer.reversed`, `refund.processed`, `refund.failed` and `charge.dispute.create`.
3. **Checkout:** nothing else to set up. Buyers pay on Paystack's hosted page, and the money lands in your Paystack balance or settles to your bank as usual. After paying, buyers are sent to `https://<your-service>.onrender.com/payment/callback`, which confirms the payment and sends them back to Telegram.
4. **Paying withdrawals:** pick one per request.
   - **Pay via Paystack (Transfers):** Transfers must be enabled on your Paystack account. Turn off the OTP requirement (*Settings* → *Preferences* → *Transfers*), and keep enough money in your **Paystack balance** (*Settings* → *Payout*: settle to balance, or top it up). If Transfers aren't available to you yet, use the next option.
   - **Mark paid manually:** pay the seller from your own bank app using the account shown on the request, then tap *Mark paid manually*. The seller is notified. Sellers' bank accounts are still verified through Paystack (`/bank/resolve`) when they add them.
   - A whole withdrawal is paid as **one** transfer, so you pay one transfer fee per withdrawal, not one per sale. Sellers can only withdraw once their balance reaches `MIN_WITHDRAWAL_KOBO` (default ₦500), and can have one withdrawal open at a time.
5. **Refunds** use the Paystack Refund API on the original transaction. They need enough Paystack balance, or Paystack deducts them from your next settlement.
6. **Fees:** Paystack charges per transaction (and per transfer if you use Transfers). These come out of the platform fee, so set `PLATFORM_FEE_PERCENT` and `MIN_PLATFORM_FEE_KOBO` to cover them.

---

## 4. Deploy to Render

1. Push this repository to GitHub or GitLab.
2. In Render, choose **New → Blueprint** and select the repository. Render reads `render.yaml` and creates one Web Service.
   (To set it up by hand instead: **New → Web Service**, Runtime *Node*, with these commands.)
   - **Build command:** `npm install --include=dev && npm run build` (`npm run build` generates the Prisma client, compiles the server **and** installs and builds the Mini App into `miniapp/dist`)
   - **Start command:** `npm start`
   - **Health check path:** `/healthz`
3. Fill in the environment variables listed in `.env.example`, including **`SUPER_ADMIN_TG_ID`** (your Telegram id: deploy once, send `/id` to the bot, set it, then redeploy). `WEBHOOK_URL` is optional on Render: it defaults to the service's `RENDER_EXTERNAL_URL`. Set it if you use a custom domain.
4. Deploy. On boot, the server applies migrations, sets the Telegram webhook to `<WEBHOOK_URL>/api/telegram/webhook`, registers the bot commands, and sets the chat menu button to open the Mini App.
5. Stop any local `npm run dev` that uses the same bot token: long polling removes the webhook and takes the bot away from Render. The server now refuses to poll while a webhook is set, unless `FORCE_POLLING=true`. Use a separate test bot for local development.
6. Point BotFather's Mini App URL (step 1.3) and Paystack's webhook URL (step 3.2) at the service URL.

> If the service URL shows *"Mini App build not found"*, the Build Command skipped the Mini App. Set it to the one above (Render → your service → *Settings* → *Build & Deploy*), then *Manual Deploy → Clear build cache & deploy*. Don't put build steps in the Start Command: it runs on every restart and Render times out services that take too long to open their port.
>
> `--include=dev` matters: with `NODE_ENV=production`, a plain `npm install` skips devDependencies such as TypeScript, Vite and Tailwind, and the build fails.
>
> Use an always-on instance type (Starter or above). The free tier sleeps when idle, which delays Telegram and Paystack webhooks and pauses the retry sweeper.

The server keeps some state in memory (rate limits, retry backoff), so run **one instance**. Payments stay correct with more instances because the database updates are atomic, but each instance would run its own sweeper.

---

## 5. Local development

```bash
cp .env.example .env            # fill in values; NODE_ENV=development
npm install
npx prisma migrate deploy       # or: npx prisma migrate dev
npm run dev                     # API on :3000, bot in long-polling mode

cd miniapp && npm install && npm run dev   # Vite on :5173, proxies /api to :3000
```

Telegram only opens Mini Apps over **HTTPS**. To test the Mini App on a phone, expose Vite with a tunnel (`cloudflared tunnel --url http://localhost:5173` or `ngrok http 5173`). Set `WEBHOOK_URL` to the tunnel URL so the bot's buttons point to it, and use the same URL in BotFather. In development the bot still long-polls; `WEBHOOK_URL` is only used for links.

To receive Paystack webhooks locally, tunnel port 3000 and set the Paystack test webhook URL to `<tunnel>/api/webhooks/paystack`.

### Verify the build

```bash
npm run build          # server + Mini App
```

---

## Bot commands

| Where | Command / action | What it does |
|---|---|---|
| DM | `/start` | Registers the user, shows their balance and the menu: **Open Mini App**, **Balance & Withdraw**, **My Purchases / Sales**, plus **🛡 Admin** for admins |
| DM | `/start unlock_<code>` | Starts checkout for an item. If the buyer already owns it, the bot sends the file again |
| DM | `/start sell_<groupId>` | Opens the Sell screen with that group preselected |
| DM | `/purchases`, `/sales` | Purchase and sales summary; each purchase button opens it in the Mini App |
| DM | `/id` | Shows your Telegram id (use it for `SUPER_ADMIN_TG_ID`) |
| DM | `/admin` | Opens the admin section (admins only) |
| Group | add the bot / `/setup` (admins) | Saves `GroupConfig` and posts (and pins) the **📸 Sell Photo / Video** launcher |
| Group | `/sell` | Replies with a Sell link for this group |
| Group | **🔓 Unlock & Pay** | DMs the buyer a Paystack Checkout link. If they have never started the bot, sends a deep link to start it first |
| Group | **🚩 Report** | Reports the item to the admins |

Banned users get "your account has been banned" for every command and button.

## API

All `/api/miniapp/*` and `/api/admin/*` routes require the `X-Telegram-Init-Data` header. `/api/admin/*` also requires the admin role.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/miniapp/me[?group=<id>]` | Profile, admin and ban flags, payout bank, groups the user can sell in, fee config |
| GET | `/api/miniapp/banks` | Nigerian banks (Paystack, cached for 12 h) |
| GET | `/api/miniapp/bank/resolve?bankCode&accountNumber` | Look up the account name |
| POST | `/api/miniapp/bank` | Save the bank account used for withdrawals (also updates a withdrawal still waiting for approval) |
| GET | `/api/miniapp/wallet` | Balance (available, on hold, being withdrawn, withdrawn), bank on file, withdrawal history |
| POST | `/api/miniapp/withdrawals` | Withdraw the whole available balance (`409` if no bank yet, below the minimum, or one already open) |
| POST | `/api/miniapp/withdrawals/:id/cancel` | Cancel a withdrawal that hasn't been processed |
| POST | `/api/miniapp/media` | multipart: one or more `files` (up to 10; `file` also accepted), `title`, `description`, `priceNaira` (for the whole post), `groupChatId`, `ownershipConfirmed=true`. No bank account needed |
| GET / PATCH | `/api/miniapp/listings[/:shortCode]` | The seller's listings / pause, resume, delete |
| GET | `/api/miniapp/purchases` | The buyer's purchases, refunds and disputes |
| GET | `/api/miniapp/items/:shortCode` | Item details and the caller's access state |
| POST | `/api/miniapp/orders/:shortCode` | Create or fetch the pending order and its Paystack Checkout link |
| GET | `/api/miniapp/orders/status/:reference` | Poll order status |
| POST | `/api/miniapp/orders/verify/:reference` | "I've paid": re-check with Paystack |
| POST | `/api/miniapp/purchases/:shortCode/deliver` | Resend a purchased file to the DM |
| POST | `/api/miniapp/purchases/:reference/dispute` | Open a dispute (`{reason}`) |
| POST | `/api/miniapp/items/:shortCode/report` | Report a listing (`{reason}`) |
| GET | `/api/admin/overview` | Stats and recent activity |
| GET | `/api/admin/withdrawals?status=REQUESTED\|PROCESSING\|PAID\|FAILED\|REJECTED\|ALL` | Withdrawal requests |
| GET | `/api/admin/withdrawals/:id/orders` | Sales included in a withdrawal |
| POST | `/api/admin/withdrawals/:id/pay` | `{method: PAYSTACK\|MANUAL, note?}` |
| POST | `/api/admin/withdrawals/:id/reject` | `{reason}` (money returns to the seller's balance) |
| GET | `/api/admin/orders?view=paid\|pending\|refunded\|all&q=` | Orders |
| POST | `/api/admin/orders/:reference/refund` | `{reason, amountKobo?, force?}` (returns `428` if the seller already withdrew the money and `force` is not set) |
| POST | `/api/admin/orders/:reference/verify` | Re-check an unpaid order with Paystack |
| GET / POST | `/api/admin/disputes`, `/api/admin/disputes/:id/resolve` | `{action: refund\|reject, note}` |
| GET | `/api/admin/listings?filter=new\|reported\|live\|removed\|all&q=` | Uploads with signed `thumbUrl` / `mediaUrl`, reports and review state |
| POST | `/api/admin/listings/review` | `{shortCodes[]}`: mark as checked (silent) |
| POST | `/api/admin/listings/:shortCode/takedown` | `{reason}`: remove the post, and `reason` is sent to the seller as written |
| POST | `/api/admin/listings/:shortCode/{preview,restore}` | Send the original to your DM / restore a removed post (as paused) |
| GET | `/api/admin-media/:shortCode/{thumb,full}?exp&sig` | Signed media stream for the admin viewer (supports Range) |
| POST | `/api/admin/reports/dismiss` | `{shortCode}` |
| GET | `/api/admin/users?filter=all\|sellers\|banned\|admins&q=` | Users |
| POST | `/api/admin/users/:tgId/{ban,unban}` | `{reason, removeListings}` |
| POST | `/api/admin/users/:tgId/role` | `{role: ADMIN\|USER}`, **owner only** |
| POST | `/api/webhooks/paystack` | Paystack events (signature-verified, raw body) |
| POST | `/api/telegram/webhook` | Telegram updates (production, secret token) |
| GET | `/payment/callback` | Paystack return page |
| GET | `/healthz` | Liveness and DB check |

## Operations

- **Audit trail:** every important step is written to `AuditEvent` and shown in *Admin → Overview*, for example `ORDER_PAID`, `ORDER_DELIVERED`, `PAYOUT_INITIATED`, `PAYOUT_MANUAL`, `PAYOUT_TRANSFERRED`, `ORDER_REFUNDED`, `DISPUTE_OPENED`, `LISTING_REPORTED`, `LISTING_REMOVED`, `USER_BANNED`, `ADMIN_GRANTED`.
- **Failed Paystack transfer:** the withdrawal is marked *Failed*, the money goes back to the seller's balance, and the seller and admins get a DM. The seller fixes their bank details and withdraws again. If Paystack refuses the transfer right away (for example, insufficient balance), the request stays *Waiting* so you can retry or pay manually.
- **Upgrading:** migration `0007_auto_repost` adds `previewFileId` and `lastRepostedAt` to listings. Posts made before it are reposted by copying their current group message. Migration `0006_multi_media` adds the `MediaItem` table (the files of each post) and copies every existing listing into it as a one-file post. Migration `0005_group_reminders` adds two columns to `GroupConfig` for the sell reminders. Migration `0004_upload_review` adds the silent review fields and a thumbnail id to listings. Existing uploads appear under *New*, and video uploads made before it have no thumbnail in the grid. Migration `0003_withdrawals` adds the `Withdrawal` table. Sales already made appear in sellers' balances. Migration `0002_checkout_admin` removed the Dedicated Virtual Account columns and added the admin, refund, dispute and report tables. `npm start` applies pending migrations automatically. Set `SUPER_ADMIN_TG_ID` before deploying.
- **Limits:** up to 10 photos/videos per post, 18 MB each and 60 MB in total. All files are held in memory during the upload, so keep the total well below your instance's RAM (`MAX_TOTAL_UPLOAD_BYTES` in `src/server/miniappApi.ts`). Photos over Telegram's 10 MB photo limit are re-encoded in memory. Prices range from ₦100 to ₦1,000,000.
- **Content protection:** delivered files use `protect_content`, which blocks forwarding and saving in Telegram clients. It cannot stop someone photographing their screen.
