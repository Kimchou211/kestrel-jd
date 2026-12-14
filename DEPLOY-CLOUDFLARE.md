# Kestrel Desk: public registration, Cloudflare, and shared MT5

The app is public on its `workers.dev` URL. Anyone can create an account with Google or Email/Password; no invitation list or custom domain is required. The backend verifies Firebase ID tokens before allowing API access. Email/Password accounts must verify their email first.

## Enable public sign-in

In Firebase Console → **Authentication → Sign-in method**, enable **Google** and **Email/Password**. Under **Authentication → Settings → Authorized domains**, add the Worker's hostname, for example `kestrel-jd.krenkinchou.workers.dev`.

Do not protect the Worker with an Access email allowlist. If **Protect this Worker behind Access** was previously enabled, disable it so any Firebase-verified account can reach the app.

All authenticated users share the configured Neon workspace and can use the owner's AI quota, Telegram bot, and live MT5 market feed. They can also change or delete shared workspace records. Public registration allows unknown users to consume API quota, generate Telegram alerts, and modify shared data; there is no per-user usage cap configured in the app.

## Configure the MT5 bridge token

Generate a long random token on the owner's laptop:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Add it to the project-root `.env` on the laptop:

```dotenv
MT5_BRIDGE_TOKEN=<generated-token>
MT5_TERMINAL_PATH=
```

Leave `MT5_TERMINAL_PATH` blank so the bridge can auto-discover the already-running terminal. On this machine, explicitly passing the executable path caused MT5 IPC initialization to fail.

Set the same value as the Cloudflare Worker Secret `MT5_BRIDGE_TOKEN` in **Workers & Pages → kestrel-jd → Settings → Variables and Secrets**. Keep it out of the frontend, Git, chat, and messages to users. The bridge refuses to start without it.

The terminal path is configured only on the owner's laptop. The bridge uses the already-open MT5 terminal and does not accept a visitor's account credentials or executable path. The app does not return account login, broker server, balance, or equity.

## Start a temporary Quick Tunnel

Install `cloudflared` using [Cloudflare's Windows instructions](https://developers.cloudflare.com/tunnel/downloads/). Start MT5 and the secured bridge agent from the project folder:

```powershell
python mt5_bridge_agent.py
```

In a second PowerShell window, run:

```powershell
cloudflared tunnel --url http://127.0.0.1:8765
```

Copy the `https://....trycloudflare.com` URL printed by `cloudflared` into the Worker Secret `MT5_TUNNEL_URL`. Do not add a trailing path. Keep both windows open and keep the laptop awake and online.

Quick Tunnels are for testing, not production: the hostname is random and changes whenever the tunnel restarts, so update `MT5_TUNNEL_URL` each time. The URL stops working when `cloudflared` exits. They have no uptime guarantee and a 200-in-flight-request limit. If stable, always-on access is needed, use a domain-backed Cloudflare Tunnel or a VPS instead.

## Deploy and use

Deploy with the repository's existing workflow after resolving any Cloudflare Durable Object deployment errors:

```powershell
npm run deploy
```

The original `RateLimitDurableObject` class has been recovered from the deployed Worker and restored as a live SQLite-backed export and `RATE_LIMITER` binding. Do not add a `deleted` tombstone unless you intentionally want to permanently delete that namespace's data.

The deployment target is the existing `kestrel-jd` Worker at `https://kestrel-jd.krenkinchou.workers.dev`, which preserves its current URL and Durable Object namespaces.

Open the public Worker URL on a phone or computer, then select **Get started** and sign in with Google or register with Email/Password. Friends can use the shared live market feed while the owner laptop, MT5, bridge, and tunnel remain online. Firebase verification protects API calls; it does not limit how much each user can spend or send.

## Official news and scheduled event analysis

The Worker configuration runs a one-minute Cron. It stores relevant Federal Reserve and SEC RSS headlines, and refreshes the Federal Reserve FOMC calendar and BEA machine-readable release schedule in Neon. Cron trigger changes can take up to 15 minutes to propagate after deployment; see [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

The current free official schedule coverage includes FOMC, GDP, and PCE. The BLS calendar is returning HTTP 403 to this environment, so CPI, PPI, and NFP are not automatically scheduled. No dates or consensus forecasts are guessed. FRED is intentionally not used because its API terms prohibit AI-connected use and storing/caching FRED content.

For supported high-impact events, the Worker attempts one strict-mode ICT/BBMA analysis for XAUUSD and BTCUSD around 10 minutes before release, using the live shared MT5 bridge and the configured LLM provider. The result is a stored signal only; the app does not place orders. This scheduled work consumes the configured provider quota and depends on Neon, the MT5 terminal, bridge, tunnel, and LLM provider being available at that time.

## Local checks and troubleshooting

- `npm run dev` also proxies `/api/mt5-bridge` to `http://127.0.0.1:8765`, using `MT5_BRIDGE_TOKEN` from `.env`.
- A missing token or tunnel URL returns a configuration error; a stopped laptop, MT5 terminal, or tunnel makes the shared feed unavailable.
- A restarted Quick Tunnel requires updating `MT5_TUNNEL_URL` in Cloudflare.
- If live data is disconnected, check that MT5 is signed in, `python mt5_bridge_agent.py` is running, the Quick Tunnel is active, and the Worker has the current URL and matching token.
- Do not expose port `8765` with router port-forwarding or bind the bridge to `0.0.0.0`.
