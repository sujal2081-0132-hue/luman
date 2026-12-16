# LUMEN — AI Video Platform Architecture

**Status: MVP, storyboard mode.** The planning layer (prompt → script → scenes →
storyboard → character bible → ready-to-send per-scene model prompts) is real,
working logic. Clip generation goes through real provider API adapters on the
backend and is **Not configured** until an API key is added. Nothing is faked:
no simulated videos, no fake progress.

## 1. System separation

```
┌─────────────────────────────┐   ┌──────────────────────────────┐
│ FRONTEND (static SPA)       │   │ BACKEND API (Node)           │
│ index.html + css + js       │──▶│ server/server.js             │
│ Dashboard, Studio, Projects │   │ /api/plan  /api/jobs         │
│ Characters, Credits, etc.   │   │ /api/providers /api/health   │
│ localStorage in MVP         │   │ validates, estimates credits │
└─────────────────────────────┘   └──────────────┬───────────────┘
                                                 │ enqueue
                                  ┌──────────────▼───────────────┐
                                  │ ORCHESTRATION WORKER         │
                                  │ (in-process in MVP;          │
                                  │  Redis/BullMQ or SQS at scale)│
                                  │ per-scene generation, retries│
                                  │ last-frame chaining, stitch  │
                                  └──────────────┬───────────────┘
                                                 │ HTTPS APIs
                                  ┌──────────────▼───────────────┐
                                  │ AI INFERENCE (hosted)        │
                                  │ fal.ai Kling · Runway · Veo  │
                                  │ TTS / music adapters (next)  │
                                  └──────────────────────────────┘
   Supabase: Auth + Postgres + Storage (schema in supabase/schema.sql)
   Object storage: Supabase Storage / Cloudflare R2 / S3 + CDN for MP4s
```

- **Frontend** — vanilla HTML/CSS/JS, no build step. Deploys anywhere static
  (Vercel/Netlify). Never holds API keys.
- **Backend API** — zero-dependency Node in the MVP. Owns keys, validation,
  credit estimation, job creation, progress reads.
- **Orchestration worker** — runs the long pipeline asynchronously. In the MVP
  it runs in-process with an in-memory job store; production splits it into
  worker processes consuming a queue (Redis + BullMQ, or SQS).
- **AI inference** — hosted provider APIs. Swappable behind
  `server/providers.js` (`generateClip(provider, args)`), so adding a model
  never rebuilds the app.

## 2. Generation pipeline (prompt → 60–120s MP4)

1. **Analyze prompt** — planner extracts sentences, quoted dialogue, beats.
2. **Script** — narrative beats (opening → introduction → development →
   complication → escalation → turning point → climax → resolution → closing)
   mapped across the requested duration.
3. **Scene split** — scene lengths respect the target model's clip limits
   (Veo 4/6/8s, Runway 2–10s, Kling up to 15s), summing exactly to 60/90/120s.
4. **Storyboard** — per scene: visual description, camera, dialogue/VO line,
   continuity notes, transition, and a ready-to-send model prompt containing
   style tokens + character bible + negative prompt.
5. **Character bible** — one locked description (face, hair, clothing,
   proportions) injected into *every* scene prompt; saved characters and
   reference images feed it.
6. **Per-scene clips** — provider adapter per scene, with **continuity
   chaining**: scene N+1 is generated with scene N's last frame as its
   reference/first-frame image where the model supports image input, plus the
   same bible, environment, lighting and movement direction in the prompt.
   This is what prevents "disconnected clips".
7. **Audio** — Veo/Kling native audio where available; otherwise a TTS
   adapter (voice gender/accent/language from Studio) + music bed, timed to
   scene boundaries.
8. **Stitch** — FFmpeg (`server/stitch.js`): normalize resolution/fps,
   concat, mix music under dialogue, H.264/AAC MP4 with faststart.
9. **Deliver** — MP4 to object storage + CDN, preview + download, credit
   ledger settled on actual provider seconds.

## 3. Provider routing

| Model | Provider | Clip length | ~Rate (Dec 2026, verify) | Audio | Notes |
|---|---|---|---|---|---|
| Veo 3.1 Lite | Gemini API | 4/6/8s | $0.05/s 720p | native | budget |
| Veo 3.1 Fast | Gemini API | 4/6/8s | $0.10/s 720p | native | default |
| Veo 3.1 Standard | Gemini API | 4/6/8s | $0.40/s | native | premium, 4K where supported |
| Runway Gen-4 Turbo | Runway | 5/10s | $0.05/s | no | image-to-video only |
| Runway Gen-4.5 | Runway | 2–10s | $0.12/s 720p | no | strong motion |
| Kling 3.0 | fal.ai | up to 15s | $0.084/s silent, $0.126/s with audio (720p) | optional | fewest seams |

Routing rules (implemented in planner + adapters): style does not force a
provider — all three styles are prompt-token driven; duration/resolution/
budget pick the model; 4K is offered only where the model supports it (Veo);
image-to-video models require a reference/last-frame image. Rates are
approximate researched Dec-2026 figures — **verify before budgeting**.

### Cost math (provider cost only, before retries)
- 60s budget tier: **$3.00** (Veo Lite / Runway Turbo) – **$5.04** Kling silent
  ($7.56 with audio) – **$6.00** Veo Fast – **$7.20** Runway Gen-4.5.
- 60s Veo Standard: **~$24.00**. 90s ≈ 1.5×, 120s ≈ 2× the 60s figures.
- Credits: 1 credit = $0.01, so 60s budget ≈ 300–760 credits. Retries of
  failed scenes add cost; the worker caps retries at 3/scene and the ledger
  records actuals.

## 4. Queue, retries, progress

- `POST /api/jobs` validates, plans, estimates credits, and either returns
  **503 `PROVIDER_NOT_CONFIGURED`** with the storyboard (current state) or
  creates an async job (202) — generation of 1–2 minutes of video takes
  minutes, never a blocking request.
- Per-scene state machine: queued → generating → done/failed, max 3 attempts
  with the error recorded. One failed scene fails the job but preserves
  completed clip URLs so a resume only regenerates what's missing.
- Progress: MVP polls `GET /api/jobs/:id` every 5s (scene counts + status).
  Scale path: Server-Sent Events from the API, backed by Redis pub/sub from
  workers. **No ETA is shown** unless a provider returns a reliable one.

## 5. Auth, database, storage, credits

- **Auth:** Supabase Auth (email/OAuth). MVP UI has a clearly-labelled demo
  profile in localStorage; production swaps in Supabase JWTs verified by the
  backend. API keys for providers stay server-side only.
- **Postgres:** `profiles`, `projects`, `scenes`, `characters`,
  `generation_jobs`, `credit_ledger` — see `supabase/schema.sql`, with
  row-level security so users only see their own rows.
- **Storage:** reference images, character images, scene clips and final
  MP4s in Supabase Storage (MVP) → Cloudflare R2/S3 + CDN at scale (egress
  cost matters for video).
- **Credits:** balance on profile + append-only ledger. Storyboard = free.
  Job creation reserves the estimate; completion settles actual provider
  seconds; failure refunds the unspent reservation.

## 6. GPU requirements

- **Hosted APIs (recommended, current design): no GPUs at all.** You pay
  per generated second; the backend is a small CPU host.
- **Self-hosting** open models (Wan 2.x, LTX-Video, HunyuanVideo) needs
  **A100/H100-class GPUs (40–80GB VRAM)** per concurrent generation, plus
  queueing, model storage and much slower iteration. Only worth it at high,
  steady volume where per-second API cost exceeds GPU rental + engineering.
  The adapter interface (`generateClip`) is where a self-hosted worker would
  plug in without touching the frontend.

## 7. Infrastructure tiers

| Tier | Frontend | Backend/worker | DB/Auth/Storage | Inference |
|---|---|---|---|---|
| MVP (now) | static files, any host / Vercel | 1 small Node host (or local) | localStorage → Supabase free tier | none connected (storyboard mode) |
| Launch | Vercel | Node API + 1 worker (Railway/Render/Fly) + Redis/BullMQ | Supabase low tier, R2 for MP4s | fal.ai pay-per-second |
| Scale | Vercel + CDN | autoscaled workers, SQS, SSE progress | Postgres read replicas, R2/S3 + CDN | multi-provider routing, volume deals |

## 8. Honesty rules enforced in code

- Unconfigured provider ⇒ UI badge "Not configured", pipeline steps
  "Waiting — provider not configured", API 503 with the storyboard, **zero
  credits charged**.
- Provider adapters are real request shapes from public docs but **untested
  against live APIs** (no keys yet) — labelled as such in the README.
- No ETA, no fake percentages: progress is real per-scene state only.
