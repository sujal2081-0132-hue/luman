# LUMEN — AI Video Studio (MVP, storyboard mode)

Next-generation AI video platform for 60–120s videos in **Realistic / Cartoon /
Anime** styles. This MVP is deliberately honest: the **planning engine is real**
(prompt → script → connected scenes → storyboard → character bible →
ready-to-send model prompts), and **clip generation is Not configured** until
you add a provider API key. No fake videos, no simulated progress.

## Run it

```bash
cd lumen-ai-video
node server/server.js        # http://localhost:4173  (zero npm dependencies)
node tests/run-tests.js      # planner / cost / provider-gating tests
```

Or open `index.html` directly / deploy the folder to Vercel as a static site —
storyboarding works fully in the browser; provider badges will show
"Not configured (backend offline)".

## What works today

- **Dashboard** — stats, credits, recent projects, live provider status badges.
- **Create Studio** — prompt, reference-image upload with preview, duration
  60/90/120s, style (+2D/3D cartoon), target model, 720p/1080p/4K
  (model-dependent), 16:9 / 9:16 / 1:1, fps, camera, lighting, character &
  background consistency, motion intensity, seed, voice/accent/language,
  music mood, dialogue toggle.
- **Real storyboard generation** — scene lengths respect model clip limits
  (Veo 8s / Runway 10s / Kling 15s), narrative beats, quoted-dialogue
  extraction, continuity bible in every scene prompt, previous-scene
  last-frame chaining flags, negative prompts, transitions.
- **Scene editor** — edit visual/camera/duration/transition, reorder,
  duplicate, delete, regenerate a scene's prompt; total duration recalculates.
- **Cost estimator** — live USD + credits (1 credit = $0.01) per model.
- **Characters** — save from description/image, reuse across projects.
- **Projects / History / Credits / Settings** — persisted in localStorage;
  export project JSON or storyboard text; printable storyboard.
- **Backend API** — `/api/health`, `/api/providers`, `/api/plan`,
  `/api/jobs` (503 `PROVIDER_NOT_CONFIGURED` + storyboard when no key;
  async job + per-scene progress + retries when configured),
  `GET /api/jobs/:id`. FFmpeg stitcher in `server/stitch.js`.

## Enable real clip generation (later, when you decide)

1. Get a key from **fal.ai** (recommended first — Kling 3.0, cheapest),
   Runway, or Google AI Studio (Veo via Gemini API).
2. `cp .env.example .env` and set `FAL_KEY=` / `RUNWAY_API_KEY=` /
   `GEMINI_API_KEY=`.
3. Restart `node server/server.js`. Badges flip to "Configured" and
   "Generate clips" runs the real pipeline: per-scene provider calls with
   last-frame continuity chaining → download → FFmpeg stitch → MP4.
   Install `ffmpeg` on the host for the stitch step.

> ⚠️ Provider adapters (`server/providers.js`) use real request shapes from
> public API docs but are **untested against live APIs** (no keys in this
> MVP). Expect minor field adjustments on first live run. Rates in the cost
> estimator are approximate Dec-2026 figures — verify before budgeting.

## Deploy

- **Frontend:** Vercel/Netlify static deploy of this folder (set the backend
  URL in Settings → Backend API base URL if the API is hosted elsewhere).
- **Backend:** any small Node host (Railway / Render / Fly / VPS) with
  `ffmpeg` installed and `.env` keys set.
- **Production data:** run `supabase/schema.sql` in Supabase (Auth + Postgres
  + RLS); swap localStorage/demo profile for Supabase Auth + tables, MP4s to
  Supabase Storage or Cloudflare R2 + CDN. See `ARCHITECTURE.md`.

## Roadmap vs. the 10 phases

| Phase | Status |
|---|---|
| 1 Platform & UI | ✅ Dashboard, Studio, Projects, Characters, History, Credits, Settings (demo auth labelled) |
| 2 Generation workspace | ✅ All inputs incl. consistency/motion/seed/voice |
| 3 Orchestration pipeline | ✅ Planner real; clip/audio/stitch wired behind provider keys |
| 4 Three modes | ✅ Style-token driven (Realistic / Cartoon 2D+3D / Anime) |
| 5 Character consistency | ✅ Character library + bible injection + last-frame chaining |
| 6 Audio | 🟡 Dialogue/VO lines + music mood planned; native model audio or TTS adapter on connect |
| 7 Editing | ✅ Scene edit/reorder/duplicate/delete/regenerate-prompt; clip-level trim after generation connects |
| 8 Backend & AI integration | ✅ API + adapters + retries + credits; queue/DB/storage schema ready for scale |
| 9 Progress | ✅ Honest per-scene pipeline states; polling now, SSE at scale; no fake ETA |
| 10 Final delivery | 🟡 MP4 stitch path built; activates with a provider key + ffmpeg |
