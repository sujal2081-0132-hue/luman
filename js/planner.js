/* LUMEN planner — real deterministic planning logic, shared browser + Node (UMD). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LumenPlanner = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MODELS = {
    'veo-3.1-fast':   { id:'veo-3.1-fast', label:'Google Veo 3.1 Fast', provider:'gemini', maxClip:8,  allowedClips:[4,6,8], rates:{'720p':0.10,'1080p':0.12,'4K':0.35}, audio:true,  note:'Clips 4/6/8s; 4K model-dependent.' },
    'veo-3.1-lite':   { id:'veo-3.1-lite', label:'Google Veo 3.1 Lite', provider:'gemini', maxClip:8,  allowedClips:[4,6,8], rates:{'720p':0.05,'1080p':0.08}, audio:true, note:'Budget tier; no 4K.' },
    'veo-3.1':        { id:'veo-3.1', label:'Google Veo 3.1 Standard', provider:'gemini', maxClip:8, allowedClips:[4,6,8], rates:{'720p':0.40,'1080p':0.40,'4K':0.60}, audio:true, note:'Premium; 4K where supported.' },
    'runway-gen4.5':  { id:'runway-gen4.5', label:'Runway Gen-4.5', provider:'runway', maxClip:10, allowedClips:null, rates:{'720p':0.12,'1080p':0.12}, audio:false, note:'2–10s clips, 720p native.' },
    'runway-gen4-turbo':{ id:'runway-gen4-turbo', label:'Runway Gen-4 Turbo (image→video)', provider:'runway', maxClip:10, allowedClips:[5,10], rates:{'720p':0.05,'1080p':0.05}, audio:false, note:'Image-to-video; needs reference frame.' },
    'kling-3.0-fal':  { id:'kling-3.0-fal', label:'Kling 3.0 (via fal.ai)', provider:'fal', maxClip:15, allowedClips:null, rates:{'720p':0.084,'1080p':0.14}, audio:true, audioRate:{'720p':0.126,'1080p':0.196}, note:'Up to 15s clips; audio tier priced separately.' }
  };

  var STYLE_TOKENS = {
    realistic: 'photorealistic, cinematic live-action, natural skin texture, realistic facial expressions and body movement, natural lighting and shadows, realistic environmental physics, high-quality textures, shot on cinema camera, shallow depth of field',
    cartoon:   'polished 3D cartoon animation (2D option in settings), consistent character design, expressive facial animation, smooth squash-and-stretch motion, colorful environment, cartoon physics, clean shapes, family-film lighting',
    anime:     'Japanese anime style, manga-inspired character design, detailed painted backgrounds, cinematic anime lighting, smooth character animation, consistent character proportions, expressive eyes and facial expressions, anime camera language'
  };
  var NEGATIVE = 'morphing face, changing outfit, extra limbs, extra fingers, warped hands, flicker, temporal inconsistency, text overlay, watermark, logo, low quality, blurry, distorted proportions';

  var BEATS = [
    { name:'Opening / establishing', camera:'slow establishing dolly-in', action:'establish the world, subject and mood' },
    { name:'Introduction', camera:'medium tracking shot', action:'introduce the main subject and goal' },
    { name:'Development', camera:'over-the-shoulder follow', action:'the subject acts on the goal; environment reacts' },
    { name:'Complication', camera:'handheld push-in', action:'an obstacle or surprise raises the stakes' },
    { name:'Escalation', camera:'dynamic arc / orbit shot', action:'action intensifies; clear cause and effect' },
    { name:'Turning point', camera:'close-up, slow push', action:'a decision or discovery changes direction' },
    { name:'Climax', camera:'wide cinematic crane move', action:'peak action and emotion' },
    { name:'Resolution', camera:'gentle pull-back', action:'outcome lands; calm returns' },
    { name:'Closing / final frame', camera:'slow pull-out to wide', action:'memorable final image, hold for end card' }
  ];

  function splitSentences(text) {
    // Strip quoted dialogue first so punctuation inside quotes doesn't
    // fragment narration sentences (dialogue is handled separately).
    var clean = String(text || '').replace(/["“][^"”]{2,120}["”]/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    var parts = clean.match(/[^.!?\n]+[.!?]?/g) || [clean];
    return parts.map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 15; });
  }

  function extractDialogue(prompt) {
    var lines = [], re = /["“]([^"”]{2,120})["”]/g, m;
    while ((m = re.exec(String(prompt || ''))) !== null) lines.push(m[1].trim());
    return lines;
  }

  function sceneDurations(total, model) {
    var durations = [], remaining = total;
    if (model.allowedClips) {
      var clips = model.allowedClips.slice().sort(function(a,b){return b-a;});
      while (remaining > 0) {
        var pick = null;
        for (var i = 0; i < clips.length; i++) {
          var c = clips[i];
          if (c <= remaining && (remaining - c === 0 || remaining - c >= clips[clips.length-1])) { pick = c; break; }
        }
        if (!pick) pick = Math.min(remaining, model.maxClip);
        durations.push(pick); remaining -= pick;
      }
    } else {
      while (remaining > 0) {
        var d = Math.min(model.maxClip, remaining);
        // Avoid a tiny tail clip: rebalance last two.
        if (remaining - d > 0 && remaining - d < 3) d = Math.ceil(remaining / 2);
        durations.push(d); remaining -= d;
      }
    }
    return durations;
  }

  function characterBible(input) {
    var c = input.character || null;
    if (c && (c.description || c.name)) {
      return 'CHARACTER BIBLE — ' + (c.name || 'Main character') + ': ' + (c.description || '') +
        '. Identical face, hairstyle, clothing, colors and body proportions in every scene; never redesign the character.';
    }
    return 'CHARACTER BIBLE — Main character exactly as described in the prompt; identical face, hairstyle, clothing, colors and body proportions in every scene; never redesign the character.';
  }

  function plan(input) {
    input = input || {};
    var prompt = String(input.prompt || '').trim();
    if (prompt.length < 10) throw new Error('Prompt is too short — describe the video in at least a sentence.');
    var duration = [60, 90, 120].indexOf(+input.duration) >= 0 ? +input.duration : 60;
    var style = STYLE_TOKENS[input.style] ? input.style : 'realistic';
    var model = MODELS[input.model] || MODELS['veo-3.1-fast'];
    var resolution = input.resolution || '720p';
    var aspect = input.aspect || '16:9';
    var bible = characterBible(input);
    var sentences = splitSentences(prompt);
    var dialogue = extractDialogue(prompt);
    var durations = sceneDurations(duration, model);
    var n = durations.length;
    var t = 0;
    // Place each quoted dialogue line once, spread through the story;
    // the final line lands in the closing scene. Other scenes get narration.
    var dialogueAt = {};
    dialogue.forEach(function (line, k) {
      var idx = (k === dialogue.length - 1) ? n - 1
        : Math.min(n - 2, Math.floor((k + 1) * n / (dialogue.length + 1)));
      while (dialogueAt[idx] && idx < n - 1) idx++;
      dialogueAt[idx] = line;
    });

    var scenes = durations.map(function (dur, i) {
      var beat = BEATS[Math.min(BEATS.length - 1, Math.floor(i * BEATS.length / n))];
      var source = sentences[Math.min(sentences.length - 1, Math.floor(i * sentences.length / n))] || prompt;
      var camera = input.camera && input.camera !== 'auto' ? input.camera : beat.camera;
      var vo = '';
      if (input.dialogue !== false) {
        vo = dialogueAt[i] ? 'Dialogue: "' + dialogueAt[i] + '"'
          : 'Voiceover beat ' + (i + 1) + ' (' + beat.name + '): narrate — "' + source.replace(/[.!?]+$/, '') + '."';
      }
      var visual = beat.name + ': ' + source + ' Goal of this scene: ' + beat.action + '.';
      var continuity = bible + ' Same environment geography, ' + (input.lighting || 'consistent motivated lighting') +
        ', same time of day and color grade as previous scene; begin on the previous scene\u2019s final framing/movement direction.';
      var modelPrompt = [
        STYLE_TOKENS[style] + (style === 'cartoon' && input.cartoonMode ? ' Render as ' + input.cartoonMode + ' animation.' : ''),
        visual,
        bible,
        'Camera: ' + camera + '. Lighting: ' + (input.lighting || 'cinematic, consistent') +
          '. Motion intensity: ' + (input.motion == null ? 5 : input.motion) + '/10. ' +
          aspect + ', ' + resolution + ', ' + (input.fps || 24) + 'fps.',
        i > 0 ? 'Continuity: start from the supplied previous-scene last frame reference; match character, clothing, environment, lighting and movement direction exactly.' : 'Continuity: establish the master look every later scene must match.',
        vo ? 'Audio: ' + vo + ' Music mood: ' + (input.music || 'cinematic underscore') + '.' : 'Audio: ambient sound, music mood: ' + (input.music || 'cinematic underscore') + '.'
      ].join(' ');
      var scene = {
        id: 'scene-' + (i + 1), index: i + 1, beat: beat.name,
        startSec: t, endSec: t + dur, durationSec: dur,
        visual: visual, camera: camera, dialogue: vo,
        continuity: continuity, modelPrompt: modelPrompt,
        negativePrompt: NEGATIVE,
        usePreviousLastFrame: i > 0,
        transitionToNext: i === n - 1 ? 'Fade out / end card' : 'Match-cut on movement (continuous action)',
        status: 'storyboard-ready'
      };
      t += dur;
      return scene;
    });

    var estimate = estimateCost({ model: model.id, resolution: resolution, duration: duration, audio: input.dialogue !== false });
    return {
      title: input.title || (sentences[0] ? sentences[0].slice(0, 64) : 'Untitled video'),
      prompt: prompt, style: style, duration: duration, resolution: resolution,
      aspect: aspect, fps: input.fps || 24, model: model.id, provider: model.provider,
      characterBible: bible, seed: input.seed == null || input.seed === '' ? null : +input.seed,
      consistency: { character: input.charConsistency == null ? 90 : +input.charConsistency,
                     background: input.bgConsistency == null ? 85 : +input.bgConsistency },
      script: scenes.map(function (s) { return '[' + fmt(s.startSec) + '–' + fmt(s.endSec) + '] ' + s.beat + ' — ' + s.visual + (s.dialogue ? ' | ' + s.dialogue : ''); }).join('\n'),
      scenes: scenes, estimate: estimate,
      pipeline: [
        { step: 'Analyze prompt', state: 'done', by: 'planner' },
        { step: 'Create script', state: 'done', by: 'planner' },
        { step: 'Storyboard + character bible', state: 'done', by: 'planner' },
        { step: 'Generate scene clips (' + n + ')', state: 'waiting-provider', by: model.label },
        { step: 'Generate audio', state: 'waiting-provider', by: model.audio ? 'model native audio / TTS adapter' : 'TTS adapter' },
        { step: 'Stitch scenes (FFmpeg)', state: 'waiting-clips', by: 'backend worker' },
        { step: 'Final render MP4', state: 'waiting-clips', by: 'backend worker' }
      ]
    };
  }

  function fmt(sec) { var m = Math.floor(sec / 60), s = sec % 60; return m + ':' + (s < 10 ? '0' : '') + s; }

  function estimateCost(opts) {
    opts = opts || {};
    var model = MODELS[opts.model] || MODELS['veo-3.1-fast'];
    var resolution = opts.resolution || '720p';
    var duration = +opts.duration || 60;
    var rate = model.rates[resolution];
    var supported = rate != null;
    if (!supported) rate = model.rates['1080p'] || model.rates['720p'];
    if (opts.audio && model.audioRate && model.audioRate[resolution] != null) rate = model.audioRate[resolution];
    var usd = Math.round(rate * duration * 100) / 100;
    return { model: model.id, provider: model.provider, resolution: resolution,
      resolutionSupported: supported, ratePerSec: rate, duration: duration,
      usd: usd, credits: Math.round(usd * 100), // 1 credit = $0.01
      scenes: sceneDurations(duration, model).length,
      note: supported ? model.note : resolution + ' not offered by ' + model.label + ' — priced at nearest tier; pick a model that supports it.' };
  }

  return { MODELS: MODELS, STYLE_TOKENS: STYLE_TOKENS, plan: plan,
           estimateCost: estimateCost, sceneDurations: sceneDurations, fmt: fmt };
});
