# ដាក់ Kestrel Desk ឡើង Cloudflare ជាមួយ cTrader

Frontend, backend និងការភ្ជាប់ cTrader រត់ក្នុង Cloudflare Worker តែមួយ។ Database នៅលើ Neon ដដែល ហើយ Worker ភ្ជាប់ទៅវា។

## ១. យក key ពី cTrader
1. បង្កើត cTrader ID និង demo account ជាមួយ broker ដែលប្រើ cTrader។
2. ចូល https://openapi.ctrader.com → Applications → Add new app ហើយរង់ចាំរហូតដល់ app ត្រូវបានអនុម័ត (Active)។
3. ចម្លង **Client ID** និង **Client Secret**។
4. ចុច **Playground** ជ្រើស scope **accounts** (អានបានតែប៉ុណ្ណោះ មិនអាច trade) រួចចម្លង **Access Token** និង **Refresh Token**។

## ២. បន្ថែមក្នុង file `.env`
```
CTRADER_CLIENT_ID=
CTRADER_CLIENT_SECRET=
CTRADER_ACCESS_TOKEN=
CTRADER_REFRESH_TOKEN=
CTRADER_ENV=demo
```
`NEON_DATABASE_URL`, `GEMINI_API_KEY` និង key ផ្សេងៗដែលមានស្រាប់ ទុកដដែល។
បើ broker ដាក់ឈ្មោះ symbol មានកន្ទុយ (ឧ. `XAUUSD.r`) បន្ថែម `CTRADER_SYMBOL_SUFFIX=.r`។

## ៣. Deploy (ត្រូវការ Node.js 22 ឡើង)
```
npm install
npx wrangler login
npm run deploy
npx wrangler secret bulk .env
```
បន្ទាប់ពីនោះបើក link `https://kestrel-desk.<ឈ្មោះអ្នក>.workers.dev`។
Website មិនមាន password ទេ អ្នកមាន link អាចប្រើបាន។

## សាកលើ localhost ឱ្យដូច Cloudflare
```
npm run dev:cf
```
បើកតាម http://localhost:8787 (ប្រើ cTrader ដូចគ្នា)។ `npm run dev` ជា version ចាស់ដែលប្រើ MT5។

## ៤. Login / Register (Firebase Console)
- Authentication → Sign-in method → បើក **Email/Password** និង **Google**។
- Authentication → Settings → Authorized domains → បន្ថែម `localhost`, `127.0.0.1` និង `kestrel-desk.<ឈ្មោះអ្នក>.workers.dev`។
- Error `ERR_BLOCKED_BY_CLIENT`៖ ad blocker កំពុងរារាំង Firestore សូមបិទវាសម្រាប់ website នេះ។

## ៥. ផ្សេងៗ
- បើប្រើ Self-Host LLM៖ URL ត្រូវចូលបានពី internet (មិនមែន localhost)។

## ចំណាំ
- ពាក្យ "MT5" នៅលើ UI មានន័យថា cTrader ក្នុង version លើ Cloudflare។
- ថ្ងៃសៅរ៍-អាទិត្យ ទីផ្សារមាសបិទ analysis XAUUSD នឹងប្រាប់ថាទិន្នន័យចាស់ (stale)។
- បើឃើញ error "exceeded CPU" ឬ 1102 ត្រូវប្ដូរទៅ Workers Paid plan។
- មើល log៖ `npx wrangler tail`
- កុំ upload file `.env` ទៅ GitHub។
