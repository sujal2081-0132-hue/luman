'use strict';
/* LUMEN backend — zero npm dependencies. Serves frontend + REST API.
   Storyboard planning always works. Clip jobs require a provider key in .env. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const planner = require('../js/planner.js');
const { providerStatus, generateClip } = require('./providers.js');
const { stitch } = require('./stitch.js');

// Minimal .env loader (KEY=value lines), never overrides real env.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — storyboard mode */ }

const ROOT = path.join(__dirname, '..');
const PORT = process.env.PORT || 4173;
const jobs = new Map(); // MVP in-memory store; production: Postgres + Redis/BullMQ (see ARCHITECTURE.md)
const MIME = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript',
  '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.mp4':'video/mp4' };

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 2e6) reject(new Error('Body too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
}

async function runJob(job) {
  job.status = 'generating-scenes';
  const plan = job.plan;
  for (const scene of job.scenes) {
    let attempt = 0, lastErr = null;
    while (attempt < 3 && scene.status !== 'done') {
      attempt++;
      scene.status = 'generating'; scene.attempts = attempt;
      try {
        const out = await generateClip(plan.provider, {
          prompt: scene.modelPrompt, durationSec: scene.durationSec,
          aspect: plan.aspect, resolution: plan.resolution, model: plan.model,
          // Continuity: previous scene's clip/last frame is passed as reference where the
          // provider accepts an image input (URL form). Frame extraction is a worker step.
          imageUrl: scene.usePreviousLastFrame ? job.scenes[scene.index - 2]?.lastFrameUrl : job.referenceImageUrl
        });
        scene.status = 'done'; scene.clipUrl = out.url; lastErr = null;
      } catch (err) { lastErr = err; scene.error = err.message; }
    }
    if (scene.status !== 'done') {
      job.status = 'failed';
      job.error = `Scene ${scene.index} failed after 3 attempts: ${lastErr?.message}`;
      return;
    }
  }
  job.status = 'stitching';
  try {
    const dir = path.join(ROOT, 'output', job.id);
    fs.mkdirSync(dir, { recursive: true });
    const local = [];
    for (const scene of job.scenes) {
      const file = path.join(dir, `scene-${scene.index}.mp4`);
      const r = await fetch(scene.clipUrl, scene.clipUrl.includes('generativelanguage')
        ? { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY } } : {});
      if (!r.ok) throw new Error('Clip download failed: HTTP ' + r.status);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      local.push(file);
    }
    const dims = plan.aspect === '9:16' ? [720, 1280] : plan.aspect === '1:1' ? [960, 960] : [1280, 720];
    await stitch(local, path.join(dir, 'final.mp4'), { width: dims[0], height: dims[1], fps: plan.fps });
    job.outputUrl = `/output/${job.id}/final.mp4`;
    job.status = 'done';
  } catch (err) {
    job.status = 'failed';
    job.error = 'Stitch/render failed: ' + err.message + ' (scene clip URLs are preserved on the job)';
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
      return res.end();
    }
    if (url.pathname === '/api/health')
      return json(res, 200, { ok: true, service: 'lumen', mode: 'storyboard-first',
        providers: providerStatus() });
    if (url.pathname === '/api/providers')
      return json(res, 200, { providers: providerStatus() });
    if (url.pathname === '/api/plan' && req.method === 'POST') {
      const body = await readBody(req);
      try { return json(res, 200, { plan: planner.plan(body.input || body) }); }
      catch (err) { return json(res, 400, { code: 'INVALID_INPUT', message: err.message }); }
    }
    if (url.pathname === '/api/jobs' && req.method === 'POST') {
      const body = await readBody(req);
      let plan;
      try { plan = planner.plan(body.input || body); }
      catch (err) { return json(res, 400, { code: 'INVALID_INPUT', message: err.message }); }
      const status = providerStatus()[plan.provider];
      if (!status.configured)
        return json(res, 503, { code: 'PROVIDER_NOT_CONFIGURED', provider: plan.provider,
          message: `${status.label} is not configured (set ${status.env} in server .env). ` +
            'Storyboard is ready; no credits charged.', plan });
      const job = { id: 'job-' + Date.now().toString(36), status: 'queued', createdAt: Date.now(),
        plan, referenceImageUrl: body.referenceImageUrl || null,
        scenes: plan.scenes.map(s => ({ ...s, status: 'queued', attempts: 0 })),
        creditsEstimate: plan.estimate.credits, outputUrl: null, error: null };
      jobs.set(job.id, job);
      runJob(job).catch(err => { job.status = 'failed'; job.error = err.message; });
      return json(res, 202, { job: publicJob(job) });
    }
    const jobMatch = url.pathname.match(/^\/api\/jobs\/([\w-]+)$/);
    if (jobMatch && req.method === 'GET') {
      const job = jobs.get(jobMatch[1]);
      if (!job) return json(res, 404, { code: 'NOT_FOUND', message: 'Job not found' });
      return json(res, 200, { job: publicJob(job) });
    }
    if (url.pathname.startsWith('/api/'))
      return json(res, 404, { code: 'NOT_FOUND', message: 'Unknown API route' });

    // Static frontend (path-traversal safe)
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT) || rel.startsWith('server') || rel === '.env')
      return json(res, 403, { message: 'Forbidden' });
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (err) { json(res, 500, { code: 'SERVER_ERROR', message: err.message }); }
});
function publicJob(job) {
  return { id: job.id, status: job.status, createdAt: job.createdAt,
    creditsEstimate: job.creditsEstimate, outputUrl: job.outputUrl, error: job.error,
    scenes: job.scenes.map(s => ({ index: s.index, status: s.status, attempts: s.attempts,
      durationSec: s.durationSec, clipUrl: s.clipUrl || null, error: s.error || null })) };
}
if (require.main === module)
  server.listen(PORT, () => console.log(`LUMEN running at http://localhost:${PORT} ` +
    `(providers: ${Object.entries(providerStatus()).map(([k, v]) => k + '=' + (v.configured ? 'configured' : 'NOT configured')).join(', ')})`));
module.exports = { server, jobs };
