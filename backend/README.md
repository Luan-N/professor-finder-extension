# Professor Finder API

Vanilla TypeScript Cloudflare Worker for Professor Finder's server-side AI requests through Kilo's OpenAI-compatible gateway.

## Routes

- `GET /health` returns the service status.
- `POST /v1/ai` runs the Professor Finder agent with the anonymous `kilo-auto/small` route.

Production endpoint: `https://api.professorfinder.app`

The AI route accepts the professor directory, selected professor context, page text, question, and conversation history.

The agent also has a focused SJSU CS syllabus lookup tool. It reads the official syllabus index and newest term page on demand, filters by course and/or instructor surnames, fetches matching official PDF files, and extracts their text for the model. SJSU professor comparisons use both this syllabus evidence and Rate My Professors reviews. PDF downloads and extracted context are size-limited; the extracted syllabus text is sent to Kilo with the user's question. No syllabus content is cached.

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
