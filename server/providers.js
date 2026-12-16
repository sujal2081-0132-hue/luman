'use strict';
/* Real provider adapters. Env-key gated; never return keys.
   NOTE: shaped from public API docs; untested against live APIs (no keys in MVP). */
const sleep = ms => new Promise(r => setTimeout(r, ms));

function providerStatus(env = process.env) {
  return {
    fal:    { configured: !!env.FAL_KEY, label: 'fal.ai (Kling 3.0)', env: 'FAL_KEY' },
    runway: { configured: !!env.RUNWAY_API_KEY, label: 'Runway Gen-4.5 / Turbo', env: 'RUNWAY_API_KEY' },
    gemini: { configured: !!env.GEMINI_API_KEY, label: 'Google Veo 3.1 (Gemini API)', env: 'GEMINI_API_KEY' }
  };
}
class NotConfigured extends Error {
  constructor(provider) { super(`Provider "${provider}" is not configured. Add its API key to server .env to enable clip generation.`);
    this.code = 'PROVIDER_NOT_CONFIGURED'; this.provider = provider; }
}
async function httpJson(url, opts) {
  const r = await fetch(url, opts);
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) throw new Error(`Provider HTTP ${r.status}: ${JSON.stringify(data).slice(0, 400)}`);
  return data;
}

/* ---- fal.ai queue API: POST queue.fal.run/{model} -> {request_id, status_url, response_url} ---- */
async function falClip({ prompt, durationSec, aspect, imageUrl }, env = process.env) {
  if (!env.FAL_KEY) throw new NotConfigured('fal');
  const model = env.FAL_MODEL || 'fal-ai/kling-video/v3/pro/text-to-video';
  const headers = { Authorization: `Key ${env.FAL_KEY}`, 'Content-Type': 'application/json' };
  const submit = await httpJson(`https://queue.fal.run/${model}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt, duration: String(durationSec), aspect_ratio: aspect,
      ...(imageUrl ? { image_url: imageUrl } : {}) }) });
  const statusUrl = submit.status_url, responseUrl = submit.response_url;
  for (let i = 0; i < 180; i++) {
    await sleep(5000);
    const st = await httpJson(statusUrl, { headers });
    if (st.status === 'COMPLETED') {
      const out = await httpJson(responseUrl, { headers });
      const url = out.video?.url || out.videos?.[0]?.url;
      if (!url) throw new Error('fal completed without a video URL');
      return { url };
    }
    if (st.status === 'FAILED' || st.status === 'ERROR') throw new Error('fal generation failed: ' + JSON.stringify(st).slice(0, 300));
  }
  throw new Error('fal generation timed out');
}

/* ---- Runway API: POST /v1/text_to_video | /v1/image_to_video, poll GET /v1/tasks/{id} ---- */
async function runwayClip({ prompt, durationSec, aspect, imageUrl, model }, env = process.env) {
  if (!env.RUNWAY_API_KEY) throw new NotConfigured('runway');
  const headers = { Authorization: `Bearer ${env.RUNWAY_API_KEY}`,
    'X-Runway-Version': env.RUNWAY_VERSION || '2024-11-06', 'Content-Type': 'application/json' };
  const ratio = aspect === '9:16' ? '720:1280' : aspect === '1:1' ? '960:960' : '1280:720';
  const isTurbo = (model || '').includes('turbo');
  const endpoint = imageUrl || isTurbo ? 'image_to_video' : 'text_to_video';
  const body = { model: isTurbo ? 'gen4_turbo' : 'gen4.5', promptText: prompt.slice(0, 1000),
    duration: durationSec, ratio, ...(imageUrl ? { promptImage: imageUrl } : {}) };
  if (endpoint === 'image_to_video' && !imageUrl)
    throw new Error('Runway Gen-4 Turbo is image-to-video: a reference/last-frame image URL is required per scene.');
  const task = await httpJson(`https://api.dev.runwayml.com/v1/${endpoint}`,
    { method: 'POST', headers, body: JSON.stringify(body) });
  for (let i = 0; i < 180; i++) {
    await sleep(5000);
    const t = await httpJson(`https://api.dev.runwayml.com/v1/tasks/${task.id}`, { headers });
    if (t.status === 'SUCCEEDED') {
      const url = Array.isArray(t.output) ? t.output[0] : t.output?.url;
      if (!url) throw new Error('Runway succeeded without output URL');
      return { url };
    }
    if (t.status === 'FAILED' || t.status === 'CANCELLED')
      throw new Error('Runway task ' + t.status + ': ' + (t.failure || t.failureCode || ''));
  }
  throw new Error('Runway generation timed out');
}

/* ---- Google Veo via Gemini API: predictLongRunning + operation poll ---- */
async function veoClip({ prompt, durationSec, aspect, resolution, model, imageBase64 }, env = process.env) {
  if (!env.GEMINI_API_KEY) throw new NotConfigured('gemini');
  const veoModel = { 'veo-3.1-fast': 'veo-3.1-fast-generate-preview',
    'veo-3.1-lite': 'veo-3.1-lite-generate-preview',
    'veo-3.1': 'veo-3.1-generate-preview' }[model] || env.VEO_MODEL || 'veo-3.1-fast-generate-preview';
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  const headers = { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' };
  const instance = { prompt, ...(imageBase64
    ? { image: { bytesBase64Encoded: imageBase64, mimeType: 'image/png' } } : {}) };
  const op = await httpJson(`${base}/models/${veoModel}:predictLongRunning`, { method: 'POST', headers,
    body: JSON.stringify({ instances: [instance],
      parameters: { aspectRatio: aspect === '1:1' ? '16:9' : aspect, durationSeconds: durationSec,
        resolution: resolution === '4K' ? '4k' : resolution === '1080p' ? '1080p' : '720p',
        personGeneration: 'allow_adult' } }) });
  for (let i = 0; i < 180; i++) {
    await sleep(8000);
    const st = await httpJson(`${base}/${op.name}`, { headers });
    if (st.done) {
      if (st.error) throw new Error('Veo error: ' + JSON.stringify(st.error).slice(0, 300));
      const sample = st.response?.generateVideoResponse?.generatedSamples?.[0];
      const uri = sample?.video?.uri;
      if (!uri) throw new Error('Veo completed without a video URI');
      return { url: uri, requiresKeyHeader: true };
    }
  }
  throw new Error('Veo generation timed out');
}

async function generateClip(provider, args, env = process.env) {
  if (provider === 'fal') return falClip(args, env);
  if (provider === 'runway') return runwayClip(args, env);
  if (provider === 'gemini') return veoClip(args, env);
  throw new Error('Unknown provider: ' + provider);
}
module.exports = { providerStatus, generateClip, NotConfigured };
