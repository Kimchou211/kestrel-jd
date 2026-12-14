# ដាក់ Kestrel Desk ឡើង Cloudflare ជាមួយ MetaTrader 5

Frontend និង backend រត់ក្នុង Cloudflare Worker។ MT5 ភ្ជាប់ពី browser ទៅ bridge agent ដែលរត់លើកុំព្យូទ័រ Windows របស់អ្នក។ Worker មិនអាចចូលទៅ `localhost` របស់កុំព្យូទ័រអ្នកបានទេ។

## ១. Deploy កម្មវិធី
```
npm install
npx wrangler login
npm run deploy
```

Secrets សម្រាប់ backend ដូចជា `NEON_DATABASE_URL` និង `GEMINI_API_KEY` ត្រូវដាក់ជា **Secret** ក្នុង Cloudflare Dashboard របស់ Worker។ កុំដាក់ MT5 login/password ក្នុង Cloudflare ព្រោះ terminal ដំណើរការនៅលើកុំព្យូទ័ររបស់អ្នក។
`MT5_BRIDGE_URL` គឺជា **Variable** (មិនមែន Secret) ហើយគួរជា `http://127.0.0.1:8765` សម្រាប់ bridge លើកុំព្យូទ័រដែលកំពុងប្រើ browser។ តម្លៃចាស់ដូចជា `/bridge` នឹងត្រូវមិនអើពើ។

## ២. ភ្ជាប់ MT5 លើ Windows
1. បើក website ដែលបាន deploy នៅលើ browser និងកុំព្យូទ័រដូចគ្នានឹង MT5។
2. ក្នុងផ្ទាំង **MT5 Terminal** ទាញយក `mt5_bridge_agent.py`។
3. បើក MT5 ហើយចូល broker account របស់អ្នក។
4. ក្នុង PowerShell រត់៖
```
pip install MetaTrader5 fastapi uvicorn pandas pydantic python-dotenv
python mt5_bridge_agent.py
```
5. ក្នុង website កំណត់ **MT5 Bridge Endpoint URL** ជា `http://127.0.0.1:8765` រួចចុច **Save Path & Connect MT5**។

ត្រូវទុក MT5 និង bridge agent ឲ្យដំណើរការ ខណៈពេលប្រើព័ត៌មានទីផ្សារផ្ទាល់។ Browser អាចស្នើសុំសិទ្ធិចូល local network; អនុញ្ញាតសម្រាប់ website នេះ។ បើប្រើ browser ផ្សេង ឬកុំព្យូទ័រផ្សេង ត្រូវដំណើរការ bridge លើម៉ាស៊ីននោះដែរ។
Bridge អនុញ្ញាត browser origin របស់ website ខាងលើតាមលំនាំដើម។ បើប្រើ custom domain សូមកំណត់ `MT5_BRIDGE_ALLOWED_ORIGINS=https://your-domain.example` ក្នុង `.env` លើកុំព្យូទ័រដែលដំណើរការ bridge ហើយ restart agent។ កុំប្រើ `*` សម្រាប់ origin។

## សាកលើ localhost
```
npm run dev:cf
```
បើកតាម http://localhost:8787 ហើយភ្ជាប់ទៅ MT5 bridge ដូចខាងលើ។

## ៤. Login / Register (Firebase Console)
- Authentication → Sign-in method → បើក **Email/Password** និង **Google**។
- Authentication → Settings → Authorized domains → បន្ថែម `localhost`, `127.0.0.1` និង `kestrel-desk.<ឈ្មោះអ្នក>.workers.dev`។
- Error `ERR_BLOCKED_BY_CLIENT`៖ ad blocker កំពុងរារាំង Firestore សូមបិទវាសម្រាប់ website នេះ។

## ៥. ផ្សេងៗ
- បើប្រើ Self-Host LLM៖ URL ត្រូវចូលបានពី internet (មិនមែន localhost)។

## ចំណាំ
- បើមិនភ្ជាប់ MT5 កម្មវិធីប្រើ synthetic/demo market data មិនមែនតម្លៃ broker ផ្ទាល់ទេ។
- បើឃើញ error "exceeded CPU" ឬ 1102 ត្រូវប្ដូរទៅ Workers Paid plan។
- មើល log៖ `npx wrangler tail`
- កុំ upload file `.env` ទៅ GitHub។
