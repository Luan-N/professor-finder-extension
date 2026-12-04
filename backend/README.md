# Professor Finder API

Vanilla TypeScript Cloudflare Worker for Professor Finder's server-side AI requests through Kilo's OpenAI-compatible gateway.

## Routes

- `GET /health` returns the service status.
- `POST /v1/ai` runs the Professor Finder agent with the anonymous `kilo-auto/small` route.

Production endpoint: `https://api.professorfinder.app`

The AI route accepts the professor directory, selected professor context, page text, question, and conversation history.

## Local development

1. Run `npm run dev`.
2. Open `http://localhost:8787/health` for the local Worker, or `https://api.professorfinder.app/health` for production.

## Checks

```sh
npx tsc --noEmit
npm test -- --run
```

## Production configuration

The Worker currently calls Kilo anonymously and does not require a provider key. Anonymous access, model routing, availability, and rate limits may change. Set `ALLOWED_ORIGINS` to the published Chrome extension origin if browser CORS applies. Do not log raw questions, reviews, or webpage text.
