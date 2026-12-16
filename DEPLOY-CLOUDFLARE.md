# Kestrel Desk: public registration, Cloudflare, and shared cTrader feed

The app is public on its `workers.dev` URL. Anyone can create an account with Google or Email/Password; no invitation list or custom domain is required. The backend verifies Firebase ID tokens before allowing API access. Email/Password accounts must verify their email first.

## Enable public sign-in

In Firebase Console → **Authentication → Sign-in method**, enable **Google** and **Email/Password**. Under **Authentication → Settings → Authorized domains**, add the Worker's hostname, for example `kestrel-jd.krenkinchou.workers.dev`.

Do not protect the Worker with an Access email allowlist. If **Protect this Worker behind Access** was previously enabled, disable it so any Firebase-verified account can reach the app.

All authenticated users share the configured Neon workspace and can use the owner's AI quota, Telegram bot, and read-only cTrader market feed. They can also change or delete shared workspace records. Public registration allows unknown users to consume API quota, generate Telegram alerts, and modify shared data; there is no per-user usage cap configured in the app.

## Configure cTrader Open API

Register a cTrader Open API application and complete its OAuth authorization for the owner's cTrader account. Use the `accounts` read-only scope for market data; do not grant trading scope. See the [official cTrader authentication guide](https://help.ctrader.com/open-api/account-authentication/) and [API endpoints](https://help.ctrader.com/open-api/proxies-endpoints/).

In **Workers & Pages → kestrel-jd → Settings → Variables and Secrets**, configure:

| Name | Type | Purpose |
| --- | --- | --- |
| `CTRADER_CLIENT_ID` | Secret | Registered Open API application ID |
| `CTRADER_CLIENT_SECRET` | Secret | Open API application secret |
| `CTRADER_ACCESS_TOKEN` | Secret | OAuth access token for the selected cTrader account |
| `CTRADER_REFRESH_TOKEN` | Secret | Allows the Worker to refresh expired access tokens |
| `CTRADER_ENV` | Variable | `demo` for initial testing; set to `live` only after validating the feed |
| `CTRADER_ACCOUNT_ID` | Secret (optional) | Select one authorized account when the token grants access to multiple accounts |
| `CTRADER_SYMBOL_SUFFIX` | Variable (optional) | Broker-specific suffix, if required by the symbol names |

Keep all token values and the client secret out of the frontend, source control, `.env` attachments, and chat. The Worker returns quotes and candles only; it does not expose account login, balance, or equity and does not place orders. The cTrader access token expires periodically, so provide the refresh token to keep the hosted feed available without manual laptop work.

The Worker connects to cTrader Open API over WebSocket and maintains a shared connection in its Durable Object. The website continues to use Firebase for user sign-in; cTrader authorization is separate and is configured once for the shared feed.

## Deploy and use

Deploy with the repository's existing workflow after resolving any Cloudflare Durable Object deployment errors:

```powershell
npm run deploy
```

The original `RateLimitDurableObject` class has been recovered from the deployed Worker and restored as a live SQLite-backed export and `RATE_LIMITER` binding. Do not add a `deleted` tombstone unless you intentionally want to permanently delete that namespace's data.

The deployment target is the existing `kestrel-jd` Worker at `https://kestrel-jd.krenkinchou.workers.dev`, which preserves its current URL and Durable Object namespaces.

Open the public Worker URL on a phone or computer, then select **Get started** and sign in with Google or register with Email/Password. The hosted cTrader feed does not require the owner's laptop, MT5 terminal, bridge agent, or tunnel to be running. Firebase verification protects API calls; it does not limit how much each user can spend or send.

## Official news and scheduled event analysis

The Worker configuration runs a one-minute Cron. It stores relevant Federal Reserve and SEC RSS headlines, and refreshes the Federal Reserve FOMC calendar and BEA machine-readable release schedule in Neon. Cron trigger changes can take up to 15 minutes to propagate after deployment; see [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

The current free official schedule coverage includes FOMC, GDP, and PCE. The BLS calendar is returning HTTP 403 to this environment, so CPI, PPI, and NFP are not automatically scheduled. No dates or consensus forecasts are guessed. FRED is intentionally not used because its API terms prohibit AI-connected use and storing/caching FRED content.

For supported high-impact events, the Worker attempts one strict-mode ICT/BBMA analysis for XAUUSD and BTCUSD around 10 minutes before release, using the shared cTrader feed and configured LLM provider. The result is a stored signal only; the app does not place orders. This scheduled work consumes the configured provider quota and depends on Neon, cTrader Open API, and the LLM provider being available at that time.

## Local checks and troubleshooting

- The deployed Worker serves `/api/ctrader/status`, `/api/ctrader/market`, and the live `/api/watchlist`; these endpoints require a verified Firebase user.
- The legacy Node `npm run dev` server does not host the Cloudflare Durable Object. Use the deployed site or the Worker development workflow to test cTrader integration.
- If the feed is unavailable, verify the Cloudflare cTrader credentials, OAuth account authorization, environment (`demo`/`live`), account ID, and broker symbol names/suffixes. Never add credentials to client-side settings.
