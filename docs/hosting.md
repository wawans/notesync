# Open NoteSync to the public

This page is for people who want to offer NoteSync to others: with a homepage, a privacy policy and terms, and with paid plans if you like. A copy for yourself, your family or your team needs nothing of this. The [README](../README.md) has all you need for that.

NoteSync has no database. Notes are in the Drive of each user, and prices and purchases are kept by [Polar](https://polar.sh). So the server has nothing to back up, and about 100 MB of memory are enough.

## What you need

- A domain, and a machine with Docker whose ports 80 and 443 are open.
- A name and an e-mail address that everyone may see. Many countries demand a postal address as well.
- For paid plans, an account at Polar, and a bank account in one of [these countries](https://polar.sh/docs/merchant-of-record/supported-countries).

## 1. Create a Google client

Follow [If several people use it](../README.md#if-several-people-use-it) in the README, with `https://notes.example.com/api/auth/callback` as the redirect URI.

- A client from "Personal mode" works for your own account only. Google does not let you change that later, so you need a new one.
- NoteSync only sees files that were made with the same Google project. If you have used NoteSync with another client before, export everything there and import it into the new copy.

## 2. Start it

Put these lines into `.env`, next to `docker-compose.yml`:

```sh
PUBLIC_URL=https://notes.example.com
GOOGLE_CLIENT_ID=the client ID
GOOGLE_CLIENT_SECRET=the client secret
OPERATOR_NAME=your name, or that of your company
OPERATOR_EMAIL=hello@example.com
OPERATOR_ADDRESS=Example Street 1, 12345 Example City
```

Then run `docker compose --profile https up -d`. The name and the e-mail address make the difference to a private copy: the homepage is at `/`, the app at `/app`, the privacy policy at `/privacy`, and the terms at `/terms`.

## 3. Read what you promise

The privacy policy and the terms describe what this program really does, but no lawyer has checked them. Have that done by someone who knows the law of your country. They make these promises in your name:

- You keep no list of visits. So leave the access log of your proxy switched off. Caddy, which comes with NoteSync, has none by default.
- You answer when people ask what you know about them, or want it deleted.
- You announce changes that matter 30 days before, and the end of the service three months before. [Step 6](#6-keep-it-running) says how.
- With paid plans: people get their money back within 14 days, without a reason. If you stop offering NoteSync, they also get it back for the rest of the year they have paid for.

The texts are in `server/site/privacy.ts` and `server/site/terms.ts`. If you change something, change the date in there as well.

## 4. Have Google check your name

Until this is done, Google does not show the name of NoteSync when people connect their Drive.

1. Add your domain to the [Google Search Console](https://search.google.com/search-console) as a **Domain**, and prove that it is yours with the DNS entry it shows. Use the Google account that owns the project.
2. Open [Branding](https://console.cloud.google.com/auth/branding) in the Google Cloud console. Enter `NoteSync` as the name, as on the homepage, and your e-mail address.
3. Enter the addresses of the homepage, the privacy policy and the terms, and your domain as an authorized domain.
4. Click **Verify Branding**. This takes a few minutes. If a person at Google has to look at it, it takes two to three business days.
5. Click **Publish branding** within seven days.

## 5. Sell plans

Without this step, everything is free and without a limit. With it, people can have a number of notes for free, and pay for more, every year or once. Polar is the seller: it takes the payment, takes care of the tax in each country, writes the invoices, and pays you. For that, it keeps a [part of each payment](https://polar.sh/docs/merchant-of-record/fees).

### First without real money

1. Create an account and an organization in the [sandbox of Polar](https://sandbox.polar.sh/start).
2. Open **Settings → Access Tokens** there and click **Create token**. It needs these scopes: `organizations:write`, `products:write`, `checkouts:write`, `customer_sessions:write`, `orders:read` and `subscriptions:read`.
3. Add these lines to `.env`, and run `docker compose --profile https up -d` again. `ADMIN_EMAIL` is the address of the Google account that may set the prices, the way NoteSync shows it in the settings.

   ```sh
   POLAR_TOKEN=the token
   POLAR_SANDBOX=true
   ADMIN_EMAIL=you@example.com
   ```

4. Open NoteSync, connect Google Drive with this account, and open **Settings**. Only you see the section **Prices** there. Nothing is for sale until you have saved prices for the first time.
5. Buy a plan with another Google account. The card number `4242 4242 4242 4242` works with any date in the future and any code.

### Then for real

1. Create an account and an organization at [polar.sh](https://polar.sh/start), and a token with the same scopes.
2. Replace `POLAR_TOKEN` in `.env`, remove `POLAR_SANDBOX`, and start NoteSync again. Set the prices once more, because the sandbox shares nothing with the real Polar.
3. In Polar, open **Finance → Account**, complete the list and submit it for review. Polar wants to know who you are, what you sell, and where to send the money. Until it has agreed, nobody can pay. The section **Prices** says so.

### Day to day

- **Prices** can change at any time, in the settings of NoteSync. The homepage shows the new ones at once. People who pay every year keep the price they have signed up for.
- **Tax** is part of the price in most countries. In the USA, Canada and India, Polar adds it to the price. You can change this in Polar, under **Settings → Payments**.
- **An empty price** takes an offer out of the shop. Without both prices, everything is free. What people have bought stays valid.
- **The currency** is that of your organization in Polar. NoteSync changes it there as well. If you sell other things with the same organization, give those a price in the new currency first.
- **Money back:** open the order in Polar and click **Refund order**. A plan that was paid once ends with that. A yearly plan goes on until you cancel the subscription as well.
- **Plans for testers:** create a discount of 100% with a code in Polar, under **Catalog → Discounts**. They choose a plan in NoteSync and enter the code instead of paying.

## 6. Keep it running

- To update, run `docker compose pull` and `docker compose --profile https up -d`.
- `https://notes.example.com/healthz` answers "ok" as long as NoteSync is running. A service that watches websites can ask for it.
- `docker compose logs notesync` says what went wrong, without anything about the notes.
- To tell everyone something, such as new terms, add a line like this to `.env`, in quotes, and run `docker compose --profile https up -d`. It appears at the top of the homepage and the other public pages, and in the app until people close it. Windows that are open already show it within a day.

  ```sh
  ANNOUNCEMENT="From 1 March on, new terms apply: https://notes.example.com/terms"
  ```

- If you want to stop, announce it three months before. On the same day, take both prices out of the shop and cancel all subscriptions in Polar, so that nobody pays for another year.
- Google limits what all users of a project do in a minute. The free limit is enough for about 5,000 windows that are open at the same moment. The [dashboard](https://console.cloud.google.com/apis/api/drive.googleapis.com/quotas) of your project shows how close you are.
- If you change the code, the [licence](../LICENSE) demands that everyone who uses your copy can get your version. Publish it, and put its address into `repository` in `package.json`. The links to the source code lead there.
