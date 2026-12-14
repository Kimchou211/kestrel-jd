const BRIDGE_PREFIX = '/api/mt5-bridge';
const ALLOWED_TIMEFRAMES = new Set(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1']);
const PRIVATE_RESPONSE_HEADERS = { 'Cache-Control': 'no-store' };

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: PRIVATE_RESPONSE_HEADERS });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export async function proxyMt5BridgeRequest(
  requestUrl: string,
  method: string,
  bridgeUrlValue: string | undefined,
  bridgeTokenValue: string | undefined,
  requireHttps = false
): Promise<Response> {
  const bridgeUrlText = bridgeUrlValue?.trim() || '';
  const bridgeToken = bridgeTokenValue?.trim() || '';
  if (!bridgeUrlText || !bridgeToken) {
    return jsonResponse({ detail: 'The secure MT5 bridge is not configured.' }, 503);
  }

  let sourceUrl: URL;
  let bridgeUrl: URL;
  try {
    sourceUrl = new URL(requestUrl);
    bridgeUrl = new URL(bridgeUrlText);
  } catch {
    return jsonResponse({ detail: 'The secure MT5 bridge URL is invalid.' }, 503);
  }

  if (
    !['http:', 'https:'].includes(bridgeUrl.protocol) ||
    (requireHttps && bridgeUrl.protocol !== 'https:') ||
    bridgeUrl.username ||
    bridgeUrl.password ||
    bridgeUrl.pathname !== '/' ||
    bridgeUrl.search ||
    bridgeUrl.hash
  ) {
    return jsonResponse({ detail: 'The secure MT5 bridge URL is invalid.' }, 503);
  }

  let endpoint: string;
  const isConnect = sourceUrl.pathname === `${BRIDGE_PREFIX}/mt5/connect`;
  if (isConnect) {
    if (method !== 'POST') return jsonResponse({ detail: 'Method not allowed.' }, 405);
    endpoint = '/mt5/connect';
  } else {
    const marketMatch = sourceUrl.pathname.match(/^\/api\/mt5-bridge\/mt5\/market\/([^/]+)$/);
    if (!marketMatch) return jsonResponse({ detail: 'MT5 bridge endpoint not found.' }, 404);
    if (method !== 'GET') return jsonResponse({ detail: 'Method not allowed.' }, 405);

    let symbol: string;
    try {
      symbol = decodeURIComponent(marketMatch[1]);
    } catch {
      return jsonResponse({ detail: 'Invalid MT5 symbol.' }, 400);
    }
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(symbol)) {
      return jsonResponse({ detail: 'Invalid MT5 symbol.' }, 400);
    }
    endpoint = `/mt5/market/${encodeURIComponent(symbol)}`;
  }

  const targetUrl = new URL(endpoint, bridgeUrl.origin);
  if (!isConnect) {
    const timeframe = sourceUrl.searchParams.get('timeframe') || 'M15';
    const barsText = sourceUrl.searchParams.get('bars') || '140';
    const bars = Number(barsText);
    const suffix = sourceUrl.searchParams.get('suffix') || '';
    if (!ALLOWED_TIMEFRAMES.has(timeframe)) {
      return jsonResponse({ detail: 'Invalid MT5 timeframe.' }, 400);
    }
    if (!Number.isInteger(bars) || bars < 1 || bars > 500) {
      return jsonResponse({ detail: 'MT5 candle count must be between 1 and 500.' }, 400);
    }
    if (!/^[A-Za-z0-9._-]{0,24}$/.test(suffix)) {
      return jsonResponse({ detail: 'Invalid MT5 symbol suffix.' }, 400);
    }
    targetUrl.searchParams.set('timeframe', timeframe);
    targetUrl.searchParams.set('bars', String(bars));
    if (suffix) targetUrl.searchParams.set('suffix', suffix);
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers: {
        Authorization: `Bearer ${bridgeToken}`,
        ...(isConnect ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(isConnect ? { body: '{}' } : {}),
      redirect: 'manual',
    });
  } catch {
    return jsonResponse({ detail: "Could not reach the owner's MT5 bridge." }, 502);
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonResponse({ detail: 'The MT5 bridge returned an unexpected redirect.' }, 502);
  }

  let payload: unknown;
  try {
    payload = await upstream.json();
  } catch {
    return jsonResponse({ detail: 'The MT5 bridge returned an invalid response.' }, 502);
  }

  if (isConnect) {
    if (!upstream.ok || !isRecord(payload) || payload.connected !== true) {
      return jsonResponse(
        { detail: "The owner's MT5 terminal is unavailable. Check MT5 and the bridge agent." },
        upstream.status >= 400 && upstream.status < 500 ? upstream.status : 503
      );
    }
    const terminalBuild = finiteNumber(payload.terminalBuild);
    return jsonResponse({
      connected: true,
      terminalName: typeof payload.terminalName === 'string' ? payload.terminalName : 'MetaTrader 5',
      ...(terminalBuild !== undefined && terminalBuild >= 0 ? { terminalBuild } : {}),
    }, upstream.status);
  }

  if (!upstream.ok) {
    const detail = isRecord(payload) && typeof payload.detail === 'string'
      ? payload.detail.slice(0, 300)
      : "The owner's MT5 terminal could not return market data.";
    return jsonResponse({ detail }, upstream.status);
  }
  if (!isRecord(payload) || !Array.isArray(payload.candles)) {
    return jsonResponse({ detail: 'The MT5 bridge returned invalid market data.' }, 502);
  }

  const candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> = [];
  for (const candle of payload.candles) {
    if (!isRecord(candle)) {
      return jsonResponse({ detail: 'The MT5 bridge returned invalid market data.' }, 502);
    }
    const time = finiteNumber(candle.time);
    const open = finiteNumber(candle.open);
    const high = finiteNumber(candle.high);
    const low = finiteNumber(candle.low);
    const close = finiteNumber(candle.close);
    const volume = finiteNumber(candle.volume);
    if (
      time === undefined ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined ||
      volume === undefined
    ) {
      return jsonResponse({ detail: 'The MT5 bridge returned invalid market data.' }, 502);
    }
    candles.push({ time, open, high, low, close, volume });
  }
  const digits = finiteNumber(payload.digits);
  const point = finiteNumber(payload.point);
  const bid = finiteNumber(payload.bid);
  const ask = finiteNumber(payload.ask);
  if (
    typeof payload.symbol !== 'string' ||
    typeof payload.mt5Symbol !== 'string' ||
    typeof payload.timeframe !== 'string' ||
    digits === undefined ||
    point === undefined ||
    point <= 0 ||
    bid === undefined ||
    bid <= 0 ||
    ask === undefined ||
    ask < bid ||
    candles.length === 0
  ) {
    return jsonResponse({ detail: 'The MT5 bridge returned invalid market data.' }, 502);
  }

  return jsonResponse({
    symbol: payload.symbol,
    mt5Symbol: payload.mt5Symbol,
    timeframe: payload.timeframe,
    digits,
    point,
    bid,
    ask,
    candles,
  }, upstream.status);
}
