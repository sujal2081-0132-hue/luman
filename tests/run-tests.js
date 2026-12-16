'use strict';
const assert = require('assert');
const planner = require('../js/planner.js');
const { providerStatus, generateClip } = require('../server/providers.js');
const { buildConcatCommand } = require('../server/stitch.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('✓', name); }
const PROMPT = 'A young photographer chases golden light through Kathmandu alleys. ' +
  'She says "One perfect frame." Rain begins, neon reflects on wet stone, ' +
  'she helps an elderly tea seller, and the clouds finally break over the temples.';

for (const duration of [60, 90, 120]) {
  for (const model of Object.keys(planner.MODELS)) {
    check(`plan ${duration}s / ${model}: scenes sum exactly, clip limits respected`, () => {
      const plan = planner.plan({ prompt: PROMPT, duration, model, style: 'anime' });
      const sum = plan.scenes.reduce((a, s) => a + s.durationSec, 0);
      assert.strictEqual(sum, duration);
      const max = planner.MODELS[model].maxClip;
      plan.scenes.forEach(s => assert.ok(s.durationSec <= max, `${s.durationSec} > ${max}`));
      assert.strictEqual(plan.scenes[0].startSec, 0);
      assert.strictEqual(plan.scenes[plan.scenes.length - 1].endSec, duration);
    });
  }
}
check('continuity bible + style tokens in every scene prompt', () => {
  const plan = planner.plan({ prompt: PROMPT, duration: 90, style: 'cartoon', cartoonMode: '2D',
    character: { name: 'Maya', description: 'red jacket, braided black hair, brass camera' } });
  plan.scenes.forEach(s => {
    assert.ok(s.modelPrompt.includes('Maya') && s.modelPrompt.includes('red jacket'));
    assert.ok(s.modelPrompt.includes('cartoon'));
    assert.ok(s.negativePrompt.includes('morphing'));
  });
  assert.strictEqual(plan.scenes[0].usePreviousLastFrame, false);
  assert.ok(plan.scenes.slice(1).every(s => s.usePreviousLastFrame));
});
check('quoted dialogue is extracted into scenes', () => {
  const plan = planner.plan({ prompt: PROMPT, duration: 60 });
  assert.ok(plan.scenes.some(s => s.dialogue.includes('One perfect frame')));
});
check('short prompt is rejected', () =>
  assert.throws(() => planner.plan({ prompt: 'hi' }), /too short/));
check('cost estimator math (60s tiers)', () => {
  assert.strictEqual(planner.estimateCost({ model: 'veo-3.1-lite', duration: 60 }).usd, 3.00);
  assert.strictEqual(planner.estimateCost({ model: 'veo-3.1-fast', duration: 60 }).usd, 6.00);
  assert.strictEqual(planner.estimateCost({ model: 'veo-3.1', duration: 60 }).usd, 24.00);
  assert.strictEqual(planner.estimateCost({ model: 'kling-3.0-fal', duration: 60 }).usd, 5.04);
  assert.strictEqual(planner.estimateCost({ model: 'kling-3.0-fal', duration: 60, audio: true }).usd, 7.56);
  const e = planner.estimateCost({ model: 'veo-3.1-fast', duration: 120 });
  assert.strictEqual(e.credits, 1200); // 1 credit = $0.01
  assert.strictEqual(planner.estimateCost({ model: 'runway-gen4.5', duration: 60, resolution: '4K' })
    .resolutionSupported, false);
});
check('provider status: unconfigured without keys, never leaks keys', () => {
  const st = providerStatus({});
  assert.ok(Object.values(st).every(p => !p.configured));
  const st2 = providerStatus({ FAL_KEY: 'secret-value' });
  assert.strictEqual(st2.fal.configured, true);
  assert.ok(!JSON.stringify(st2).includes('secret-value'));
});
check('ffmpeg concat command shape', () => {
  const { args } = buildConcatCommand(['a.mp4', 'b.mp4'], 'out.mp4', { musicPath: 'm.mp3' });
  const joined = args.join(' ');
  assert.ok(joined.includes('concat=n=2') && joined.includes('amix') && joined.includes('libx264'));
});

(async () => {
  let threw = null;
  try { await generateClip('fal', { prompt: 'x', durationSec: 5, aspect: '16:9' }, {}); }
  catch (err) { threw = err; }
  assert.ok(threw && threw.code === 'PROVIDER_NOT_CONFIGURED');
  passed++; console.log('✓ unconfigured provider path throws PROVIDER_NOT_CONFIGURED');
  console.log(`\nAll ${passed} checks passed.`);
})().catch(err => { console.error('✗', err); process.exit(1); });
