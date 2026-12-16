'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('lumen_' + k)); return v ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('lumen_' + k, JSON.stringify(v)); }
};
let projects = store.get('projects', []);
let characters = store.get('characters', []);
let history = store.get('history', []);
let ledger = store.get('ledger', []);
let credits = store.get('credits', 1000);
let settings = store.get('settings', { style:'realistic', duration:60, api:'' });
let profile = store.get('profile', null);
let providers = null; // null = unknown/offline
let current = null;   // current plan
let refImageData = '';

const PROVIDER_INFO = [
  { id:'fal', name:'fal.ai — Kling 3.0', env:'FAL_KEY', desc:'Cheapest multi-model gateway. Up to 15s clips, ~$0.084/s silent 720p.' },
  { id:'runway', name:'Runway Gen-4.5 / Turbo', env:'RUNWAY_API_KEY', desc:'Strong image-to-video. Gen-4.5 ~$0.12/s, Turbo ~$0.05/s.' },
  { id:'gemini', name:'Google Veo 3.1', env:'GEMINI_API_KEY', desc:'Native audio + dialogue. Fast ~$0.10/s, Lite ~$0.05/s, Standard ~$0.40/s.' }
];

function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); setTimeout(() => t.classList.add('hidden'), 3400); }
function saveAll() { store.set('projects', projects); store.set('characters', characters); store.set('history', history);
  store.set('ledger', ledger); store.set('credits', credits); store.set('settings', settings); store.set('profile', profile); }

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  renderAll();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => showView(b.dataset.view));
document.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => showView(b.dataset.goto));

async function loadProviders() {
  try {
    const r = await fetch((settings.api || '') + '/api/providers');
    if (!r.ok) throw new Error('bad');
    providers = (await r.json()).providers;
  } catch { providers = null; }
  renderProviders();
}
function providerBadge(p) {
  if (providers === null) return '<span class="badge off">Not configured (backend offline)</span>';
  return providers[p.id]?.configured
    ? '<span class="badge on">Configured ✓</span>'
    : '<span class="badge off">Not configured</span>';
}
function renderProviders() {
  const html = PROVIDER_INFO.map(p => `<div class="card"><h3>${p.name}</h3><p>${p.desc}</p>
    ${providerBadge(p)}<p class="hint">Backend env: <code>${p.env}</code></p></div>`).join('');
  $('providerGrid').innerHTML = html;
  $('settingsProviders').innerHTML = html;
  const any = providers && Object.values(providers).some(p => p.configured);
  $('modePill').textContent = any ? 'Generation connected' : 'Storyboard mode';
}

function renderAll() {
  $('creditPill').textContent = credits.toLocaleString() + ' credits';
  $('authBtn').textContent = profile ? profile.name : 'Sign in';
  const scenes = projects.reduce((a, p) => a + (p.plan?.scenes?.length || 0), 0);
  $('statGrid').innerHTML = [
    [projects.length, 'Projects'], [scenes, 'Storyboard scenes planned'],
    [characters.length, 'Saved characters'], [credits.toLocaleString(), 'Credits (storyboard = free)']
  ].map(([n, l]) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`).join('');
  const card = p => `<div class="card"><span class="badge info">${esc(p.plan.style)}</span>
    <span class="badge ${p.status === 'storyboard-ready' ? 'off' : 'on'}">${esc(p.status)}</span>
    <h3>${esc(p.plan.title)}</h3><p>${esc(p.plan.prompt.slice(0, 130))}…</p>
    <p class="hint">${p.plan.duration}s · ${p.plan.scenes.length} scenes · ${esc(p.plan.aspect)} · ${esc(p.plan.resolution)} · est. $${p.plan.estimate.usd.toFixed(2)} to generate</p>
    <div class="actions"><button class="btn ghost" onclick="openProject('${p.id}')">Open storyboard</button>
    <button class="btn ghost" onclick="deleteProject('${p.id}')">Delete</button></div></div>`;
  $('recentGrid').innerHTML = projects.slice(0, 3).map(card).join('') || '<div class="card"><p>No projects yet — create your first storyboard.</p></div>';
  $('projectGrid').innerHTML = projects.map(card).join('') || '<div class="card"><p>No projects yet.</p></div>';
  $('charGrid').innerHTML = characters.map(c => `<div class="card">
    ${c.image ? `<img src="${c.image}" style="width:100%;height:150px;object-fit:cover;border-radius:12px">` : ''}
    <h3>${esc(c.name)}</h3><p>${esc(c.description)}</p>
    <button class="btn ghost" onclick="deleteCharacter('${c.id}')">Delete</button></div>`).join('')
    || '<div class="card"><p>No saved characters yet.</p></div>';
  $('fCharacter').innerHTML = '<option value="">None — from prompt</option>' +
    characters.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('historyList').innerHTML = history.map(h => `<div class="list-row"><div><strong>${esc(h.title)}</strong><br>
    <small>${new Date(h.at).toLocaleString()} · ${esc(h.detail)}</small></div>
    <span class="badge info sp">${esc(h.kind)}</span></div>`).join('') || '<div class="card"><p>No history yet.</p></div>';
  $('creditStats').innerHTML = [[credits.toLocaleString(), 'Credit balance'],
    ['$' + (credits / 100).toFixed(2), 'Equivalent provider spend'],
    [ledger.length, 'Ledger entries'], ['Free', 'Storyboard planning']]
    .map(([n, l]) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`).join('');
  $('ledgerList').innerHTML = ledger.map(l => `<div class="list-row"><div>${esc(l.label)}<br>
    <small>${new Date(l.at).toLocaleString()}</small></div>
    <strong class="sp">${l.delta > 0 ? '+' : ''}${l.delta} credits</strong></div>`).join('')
    || '<div class="card"><p>No credit movements yet. Storyboards are free; nothing is charged while providers are not configured.</p></div>';
  renderProviders();
}
window.deleteProject = id => { projects = projects.filter(p => p.id !== id); saveAll(); renderAll(); toast('Project deleted'); };
window.deleteCharacter = id => { characters = characters.filter(c => c.id !== id); saveAll(); renderAll(); };
window.openProject = id => { const p = projects.find(x => x.id === id); if (!p) return;
  current = p; showView('studio'); renderPlan(); };

/* ---------- Studio ---------- */
const modelSel = $('fModel');
modelSel.innerHTML = Object.values(LumenPlanner.MODELS)
  .map(m => `<option value="${m.id}">${m.label} — max ${m.maxClip}s/clip</option>`).join('');

function studioInput() {
  const ch = characters.find(c => c.id === $('fCharacter').value) || null;
  return { title: $('fTitle').value.trim(), prompt: $('fPrompt').value,
    duration: +$('fDuration').value, style: $('fStyle').value, cartoonMode: $('fCartoon').value,
    model: $('fModel').value, resolution: $('fRes').value, aspect: $('fAspect').value,
    fps: +$('fFps').value, camera: $('fCamera').value, lighting: $('fLighting').value,
    charConsistency: +$('fCharCons').value, bgConsistency: +$('fBgCons').value,
    motion: +$('fMotion').value, seed: $('fSeed').value, character: ch,
    music: $('fMusic').value, voice: $('fVoice').value, accent: $('fAccent').value,
    dialogue: $('fDialogue').checked && $('fVoice').value !== 'No voice',
    referenceImage: refImageData ? 'uploaded' : null };
}
function updateEstimate() {
  const i = studioInput();
  const e = LumenPlanner.estimateCost({ model: i.model, resolution: i.resolution, duration: i.duration, audio: i.dialogue });
  $('estimateBox').innerHTML = `<strong>Cost estimate if generated:</strong> ${e.scenes} scenes × model clips ·
    $${e.ratePerSec.toFixed(3)}/s → <strong>$${e.usd.toFixed(2)} (${e.credits.toLocaleString()} credits)</strong>
    for ${e.duration}s at ${e.resolution}.<br><span class="hint">${esc(e.note)} Storyboard now: free. ` +
    (e.credits > credits ? `⚠ Estimate exceeds your ${credits.toLocaleString()} credits.` : `Balance after generation would be ${(credits - e.credits).toLocaleString()} credits.`) + '</span>';
  $('cartoonWrap').classList.toggle('hidden', i.style !== 'cartoon');
  $('charVal').textContent = i.charConsistency + '%'; $('bgVal').textContent = i.bgConsistency + '%';
  $('motionVal').textContent = i.motion + '/10';
}
['fDuration','fStyle','fModel','fRes','fDialogue','fVoice','fCharCons','fBgCons','fMotion']
  .forEach(id => $(id).addEventListener('input', updateEstimate));

$('fRef').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => { refImageData = r.result; $('refPreview').src = refImageData; $('refPreview').classList.remove('hidden'); };
  r.readAsDataURL(f);
});

$('sampleBtn').onclick = () => {
  $('fTitle').value = 'The Last Frame of Kathmandu';
  $('fPrompt').value = 'A young Kathmandu street photographer named Maya chases golden light through old brick alleys at dawn. She whispers "One perfect frame, that is all I need." Rain begins and neon reflects on wet stone as she helps an elderly tea seller move his cart under cover. He smiles and says "Light always returns, child." The clouds break, sunbeams hit the temple roofs, and Maya finally captures her perfect frame as pigeons burst into the sky.';
  showView('studio'); updateEstimate();
};

$('studioForm').addEventListener('submit', e => {
  e.preventDefault();
  try {
    const input = studioInput();
    const plan = LumenPlanner.plan(input);
    current = { id: 'p' + Date.now(), createdAt: Date.now(), status: 'storyboard-ready', input, plan };
    projects.unshift(current);
    history.unshift({ at: Date.now(), kind: 'storyboard', title: plan.title,
      detail: `${plan.duration}s · ${plan.scenes.length} scenes · ${plan.style} · storyboard-ready (provider not configured)` });
    saveAll(); renderAll(); renderPlan();
    toast('Storyboard ready — ' + plan.scenes.length + ' connected scenes');
  } catch (err) { toast(err.message); }
});

function retime() {
  let t = 0;
  current.plan.scenes.forEach((s, i) => { s.index = i + 1; s.id = 'scene-' + (i + 1);
    s.startSec = t; t += s.durationSec; s.endSec = t; s.usePreviousLastFrame = i > 0; });
  current.plan.duration = t;
  current.plan.estimate = LumenPlanner.estimateCost({ model: current.plan.model,
    resolution: current.plan.resolution, duration: t, audio: true });
  const p = projects.find(x => x.id === current.id);
  if (p) p.plan = current.plan;
  saveAll();
}
window.sceneAction = (idx, act) => {
  const scenes = current.plan.scenes;
  if (act === 'up' && idx > 0) [scenes[idx - 1], scenes[idx]] = [scenes[idx], scenes[idx - 1]];
  if (act === 'down' && idx < scenes.length - 1) [scenes[idx + 1], scenes[idx]] = [scenes[idx], scenes[idx + 1]];
  if (act === 'del' && scenes.length > 1) scenes.splice(idx, 1);
  if (act === 'dup') scenes.splice(idx + 1, 0, JSON.parse(JSON.stringify(scenes[idx])));
  if (act === 'regen') {
    const s = scenes[idx];
    s.modelPrompt = LumenPlanner.STYLE_TOKENS[current.plan.style] + ' ' + s.visual + ' ' +
      current.plan.characterBible + ' Camera: ' + s.camera + '. ' + current.plan.aspect + ', ' +
      current.plan.resolution + '.' + (idx > 0 ? ' Start from previous scene last-frame reference; match character, clothing, environment and lighting exactly.' : '');
    toast('Scene ' + (idx + 1) + ' prompt regenerated');
  }
  retime(); renderPlan(); renderAll();
};
window.sceneEdit = (idx, field, value) => {
  const s = current.plan.scenes[idx];
  if (field === 'durationSec') { s.durationSec = Math.max(2, Math.min(15, +value || s.durationSec)); retime(); renderPlan(); }
  else { s[field] = value; saveAll(); }
};

function renderPlan() {
  if (!current) return;
  const p = current.plan;
  $('outputEmpty').classList.add('hidden');
  const body = $('outputBody'); body.classList.remove('hidden');
  const anyConfigured = providers && providers[p.provider]?.configured;
  body.innerHTML = `
    <span class="badge info">${esc(p.style)}</span> <span class="badge off">Storyboard-ready</span>
    <h2 style="margin:10px 0 4px">${esc(p.title)}</h2>
    <p class="sub">${p.duration}s · ${p.scenes.length} scenes · ${esc(p.aspect)} · ${esc(p.resolution)} · ${p.fps}fps ·
    model: ${esc(LumenPlanner.MODELS[p.model].label)} · est. generation $${p.estimate.usd.toFixed(2)} (${p.estimate.credits.toLocaleString()} credits)</p>
    <div class="banner small"><strong>Character bible (locked for every scene):</strong> ${esc(p.characterBible)}</div>
    <h3>Production pipeline</h3>
    <ul class="pipe">${p.pipeline.map(s => `<li>${s.state === 'done' ? '✅' : '⏳'} ${esc(s.step)}
      <span class="st ${s.state === 'done' ? 'done' : 'waiting'}">${s.state === 'done' ? 'Completed' :
        (anyConfigured ? 'Ready to run' : 'Waiting — provider not configured')}</span></li>`).join('')}</ul>
    <div class="actions">
      <button class="btn primary" id="genClipsBtn">${anyConfigured ? 'Generate clips via backend' : 'Generate clips — Not configured'}</button>
      <button class="btn ghost" id="exportJson">Export project JSON</button>
      <button class="btn ghost" id="exportText">Download storyboard (.txt)</button>
      <button class="btn ghost" onclick="window.print()">Print storyboard</button>
    </div>
    <p class="hint" id="genMsg">${anyConfigured ? '' : 'Connecting fal.ai / Runway / Veo in the backend .env enables real clip generation from this exact storyboard. No credits charged now.'}</p>
    <h3>Scenes — edit, reorder, duplicate</h3>
    ${p.scenes.map((s, i) => `<div class="scene">
      <div class="scene-head"><b>Scene ${s.index}</b><span class="time">${LumenPlanner.fmt(s.startSec)}–${LumenPlanner.fmt(s.endSec)}</span>
      <span class="badge info">${esc(s.beat)}</span>
      ${s.usePreviousLastFrame ? '<span class="badge info">⇤ prev. last-frame reference</span>' : '<span class="badge info">master look</span>'}
      <span class="scene-actions">
        <button class="icon-btn" onclick="sceneAction(${i},'up')">↑</button>
        <button class="icon-btn" onclick="sceneAction(${i},'down')">↓</button>
        <button class="icon-btn" onclick="sceneAction(${i},'dup')">Duplicate</button>
        <button class="icon-btn" onclick="sceneAction(${i},'regen')">Regenerate prompt</button>
        <button class="icon-btn" onclick="sceneAction(${i},'del')">Delete</button></span></div>
      <label style="margin-top:12px">Visual <textarea rows="2" onchange="sceneEdit(${i},'visual',this.value)">${esc(s.visual)}</textarea></label>
      <div class="row3">
        <label>Camera <input value="${esc(s.camera)}" onchange="sceneEdit(${i},'camera',this.value)"></label>
        <label>Duration (s) <input type="number" min="2" max="15" value="${s.durationSec}" onchange="sceneEdit(${i},'durationSec',this.value)"></label>
        <label>Transition <input value="${esc(s.transitionToNext)}" onchange="sceneEdit(${i},'transitionToNext',this.value)"></label>
      </div>
      ${s.dialogue ? `<p>🎙 <em>${esc(s.dialogue)}</em></p>` : ''}
      <p class="hint">Continuity: ${esc(s.continuity)}</p>
      <details><summary>Ready-to-send model prompt</summary><pre>${esc(s.modelPrompt)}</pre>
      <p class="hint">Negative: ${esc(s.negativePrompt)}</p></details>
    </div>`).join('')}`;
  $('exportJson').onclick = () => download(current.plan.title.replace(/\W+/g, '-') + '.json',
    JSON.stringify(current, null, 2), 'application/json');
  $('exportText').onclick = () => download(current.plan.title.replace(/\W+/g, '-') + '-storyboard.txt',
    storyboardText(), 'text/plain');
  $('genClipsBtn').onclick = generateClips;
}
function storyboardText() {
  const p = current.plan;
  return `LUMEN STORYBOARD — ${p.title}\n${p.duration}s · ${p.style} · ${p.aspect} · ${p.resolution} · ${LumenPlanner.MODELS[p.model].label}\n` +
    `Estimated generation cost: $${p.estimate.usd.toFixed(2)} (${p.estimate.credits} credits)\n\n${p.characterBible}\n\nSCRIPT\n${p.script}\n\n` +
    p.scenes.map(s => `SCENE ${s.index} [${LumenPlanner.fmt(s.startSec)}-${LumenPlanner.fmt(s.endSec)}] ${s.beat}\nVisual: ${s.visual}\nCamera: ${s.camera}\n` +
      (s.dialogue ? `Audio: ${s.dialogue}\n` : '') + `Continuity: ${s.continuity}\nModel prompt: ${s.modelPrompt}\nNegative: ${s.negativePrompt}\nTransition: ${s.transitionToNext}\n`).join('\n');
}
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
async function generateClips() {
  const msg = $('genMsg');
  msg.textContent = 'Contacting backend…';
  try {
    const r = await fetch((settings.api || '') + '/api/jobs', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input: current.input }) });
    const data = await r.json();
    if (r.status === 503 && data.code === 'PROVIDER_NOT_CONFIGURED') {
      msg.innerHTML = '⚠ <strong>Not configured:</strong> ' + esc(data.message) +
        ' Your storyboard is saved and ready. No credits were charged.';
      history.unshift({ at: Date.now(), kind: 'generation-blocked', title: current.plan.title,
        detail: 'Provider not configured — stayed storyboard-ready, 0 credits charged' });
      saveAll(); return;
    }
    if (!r.ok) throw new Error(data.message || 'Backend error');
    msg.textContent = 'Job created: ' + data.job.id + ' — polling status…';
    pollJob(data.job.id);
  } catch (err) {
    msg.innerHTML = '⚠ Backend unreachable (static preview). Clip generation is <strong>Not configured</strong> here — ' +
      'run <code>node server/server.js</code> with a provider key in <code>.env</code> to enable it. No credits charged.';
  }
}
async function pollJob(id) {
  const msg = $('genMsg');
  for (let i = 0; i < 120; i++) {
    await new Promise(r => setTimeout(r, 5000));
    try {
      const r = await fetch((settings.api || '') + '/api/jobs/' + id);
      const { job } = await r.json();
      const done = job.scenes.filter(s => s.status === 'done').length;
      msg.textContent = `Generating scenes: ${done}/${job.scenes.length} completed · status: ${job.status}` +
        (job.outputUrl ? ' · ' + job.outputUrl : '');
      if (job.status === 'done' || job.status === 'failed') {
        history.unshift({ at: Date.now(), kind: 'generation', title: current.plan.title,
          detail: job.status + (job.outputUrl ? ' · ' + job.outputUrl : ' · ' + (job.error || '')) });
        saveAll(); return;
      }
    } catch { msg.textContent = 'Lost contact with backend while polling.'; return; }
  }
}

/* ---------- Characters / auth / settings / credits ---------- */
$('charForm').addEventListener('submit', e => {
  e.preventDefault();
  const file = $('cImg').files[0];
  const save = image => { characters.unshift({ id: 'c' + Date.now(), name: $('cName').value.trim(),
    description: $('cDesc').value.trim(), image }); saveAll(); renderAll(); e.target.reset(); toast('Character saved'); };
  if (file) { const r = new FileReader(); r.onload = () => save(r.result); r.readAsDataURL(file); }
  else save('');
});
$('authBtn').onclick = () => $('authModal').classList.remove('hidden');
$('authClose').onclick = () => $('authModal').classList.add('hidden');
$('authForm').addEventListener('submit', e => { e.preventDefault();
  profile = { name: $('aName').value.trim(), email: $('aEmail').value.trim() };
  saveAll(); renderAll(); $('authModal').classList.add('hidden'); toast('Demo profile saved'); });
$('settingsForm').addEventListener('submit', e => { e.preventDefault();
  settings = { style: $('sStyle').value, duration: +$('sDuration').value, api: $('sApi').value.trim().replace(/\/$/, '') };
  $('fStyle').value = settings.style; $('fDuration').value = settings.duration;
  saveAll(); loadProviders(); updateEstimate(); toast('Settings saved'); });
$('resetBtn').onclick = () => { if (confirm('Delete all local LUMEN data?')) {
  Object.keys(localStorage).filter(k => k.startsWith('lumen_')).forEach(k => localStorage.removeItem(k)); location.reload(); } };
$('topupBtn').onclick = () => { credits += 1000;
  ledger.unshift({ at: Date.now(), label: 'Demo credit top-up', delta: 1000 }); saveAll(); renderAll(); };

$('fStyle').value = settings.style; $('fDuration').value = settings.duration;
$('sStyle').value = settings.style; $('sDuration').value = settings.duration; $('sApi').value = settings.api || '';
updateEstimate(); renderAll(); loadProviders();
