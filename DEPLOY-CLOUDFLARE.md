# Kestrel Desk: Cloudflare, invited users, and shared MT5

The Cloudflare Worker serves the app and proxies authorized MT5 requests to the owner's Windows laptop. The browser never receives the bridge token, can never choose a terminal executable or switch the MT5 account, and receives no account login, broker server, balance, or equity.

## Important: restrict the Worker before inviting anyone

In Cloudflare Dashboard, open **Workers & Pages → kestrel-jd → Access → Protect this Worker behind Access**. Select **All traffic** and create an allow policy containing only your friends' email addresses. Do not share the Worker URL until this is enabled. This protects the UI and backend routes together, including shared Neon data, AI requests, and Telegram alerts.

Friends may still need to sign in to the app's Firebase authentication separately. Anyone you invite can use the owner's configured AI quota and Telegram bot and can modify shared workspace records.

## Configure the MT5 bridge token

Generate a long random token on the owner's laptop:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Add it to the project-root `.env` on the laptop:

```dotenv
MT5_BRIDGE_TOKEN=<generated-token>
MT5_TERMINAL_PATH=C:\Program Files\MetaTrader 5\terminal64.exe
```

Use the same token as the Cloudflare Worker Secret named `MT5_BRIDGE_TOKEN` (Workers & Pages → `kestrel-jd` → Settings → Variables and Secrets). Keep it out of the frontend, Git, chat, and messages to invitees. The bridge refuses to start without it.

The terminal path is configured only on the owner's laptop. The bridge uses the already-open MT5 terminal and does not accept a visitor's account credentials or executable path.

## Start a temporary Quick Tunnel

Install `cloudflared` using [Cloudflare's Windows instructions](https://developers.cloudflare.com/tunnel/downloads/). Start MT5 and the secured bridge agent on the laptop:

```powershell
python mt5_bridge_agent.py
```

In a second PowerShell window, run:

```powershell
cloudflared tunnel --url http://127.0.0.1:8765
```

Copy the `https://....trycloudflare.com` URL printed by `cloudflared` into the Worker variable `MT5_TUNNEL_URL` in the Cloudflare dashboard. Do not add a trailing path. Keep both windows open and keep the laptop awake and online.

Quick Tunnels are for testing, not production: the hostname is random and changes whenever the tunnel restarts, so update `MT5_TUNNEL_URL` each time. The URL stops working when `cloudflared` exits. They have no uptime guarantee and a 200-in-flight-request limit. If stable, always-on access is needed, use a domain-backed Cloudflare Tunnel or a VPS instead.

## Deploy and use

Deploy with the repository's existing workflow after resolving any Cloudflare Durable Object deployment errors:

```powershell
npm run deploy
```

The current Cloudflare account has a provisioned `RateLimitDurableObject` missing from this repository's exports. Do not add a `deleted` tombstone unless you intentionally want to permanently delete that namespace's data. Recover its original class or get explicit approval before retiring it.

Open the Worker URL on the laptop or phone and sign in through Access. Friends use the same URL and receive the shared live market feed while the owner laptop, MT5, bridge, and tunnel remain online. The bridge only exposes market data and connection status; it does not expose MT5 account details or provide trade execution.

## Local checks and troubleshooting

- `npm run dev` also proxies `/api/mt5-bridge` to `http://127.0.0.1:8765`, using `MT5_BRIDGE_TOKEN` from `.env`.
- A missing token or tunnel URL returns a configuration error; a stopped laptop, MT5 terminal, or tunnel makes the shared feed unavailable.
- A restarted Quick Tunnel requires updating `MT5_TUNNEL_URL` in Cloudflare.
- If live data is disconnected, check that MT5 is signed in, `python mt5_bridge_agent.py` is running, the Quick Tunnel is active, and the Worker has the current URL and matching token.
- Do not expose port `8765` with router port-forwarding or bind the bridge to `0.0.0.0`.
