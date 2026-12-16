'use strict';
/* FFmpeg stitching: normalize + concat scene clips, optional music mix.
   Runs only when real clip files exist and ffmpeg is installed — honest errors otherwise. */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

function ffmpegAvailable() {
  return new Promise(res => execFile('ffmpeg', ['-version'], err => res(!err)));
}
function buildConcatCommand(clipPaths, outputPath, opts = {}) {
  const args = [];
  clipPaths.forEach(p => args.push('-i', p));
  const n = clipPaths.length;
  const norm = clipPaths.map((_, i) =>
    `[${i}:v]scale=${opts.width || 1280}:${opts.height || 720}:force_original_aspect_ratio=decrease,` +
    `pad=${opts.width || 1280}:${opts.height || 720}:(ow-iw)/2:(oh-ih)/2,fps=${opts.fps || 24},setsar=1[v${i}];` +
    `[${i}:a]aresample=48000[a${i}]`).join(';');
  const concat = clipPaths.map((_, i) => `[v${i}][a${i}]`).join('') +
    `concat=n=${n}:v=1:a=1[vout][aout]`;
  let filter = norm + ';' + concat;
  if (opts.musicPath) {
    args.push('-i', opts.musicPath);
    filter += `;[${n}:a]volume=${opts.musicVolume ?? 0.18},aresample=48000[mus];` +
      `[aout][mus]amix=inputs=2:duration=first:dropout_transition=2[afinal]`;
  }
  args.push('-filter_complex', filter, '-map', '[vout]',
    '-map', opts.musicPath ? '[afinal]' : '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', outputPath);
  return { bin: 'ffmpeg', args };
}
async function stitch(clipPaths, outputPath, opts = {}) {
  if (!clipPaths.length) throw new Error('No scene clips to stitch — generation has not produced clips.');
  for (const p of clipPaths)
    if (!fs.existsSync(p)) throw new Error('Missing clip file: ' + p);
  if (!(await ffmpegAvailable()))
    throw new Error('ffmpeg is not installed on this host; install it to enable stitching/render.');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const { bin, args } = buildConcatCommand(clipPaths, outputPath, opts);
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error('ffmpeg failed: ' + String(stderr).slice(-600)));
      else resolve({ outputPath });
    });
  });
}
module.exports = { stitch, buildConcatCommand, ffmpegAvailable };
