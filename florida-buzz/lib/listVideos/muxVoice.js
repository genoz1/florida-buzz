'use strict';

const { spawnSync } = require('node:child_process');

function ffmpegBin() {
  try {
    return require('ffmpeg-static');
  } catch {
    return 'ffmpeg';
  }
}

function run(args) {
  const result = spawnSync(ffmpegBin(), args, {
    encoding: 'utf8',
    maxBuffer: 30 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${(result.stderr || result.stdout || '').slice(-1200)}`);
  }
}

function concatSilent(clips, outFile) {
  const inputs = clips.flatMap((file) => ['-i', file]);
  const n = clips.length;
  const concat = clips.map((_, i) => `[${i}:v]`).join('') + `concat=n=${n}:v=1:a=0[v]`;
  run(['-y', ...inputs, '-filter_complex', concat, '-map', '[v]', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outFile]);
}

function muxVoice(videoFile, voiceFile, outFile) {
  run([
    '-y',
    '-i', videoFile,
    '-i', voiceFile,
    '-filter_complex', '[0:v]tpad=stop_mode=clone:stop=-1[v]',
    '-map', '[v]',
    '-map', '1:a:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-shortest',
    outFile,
  ]);
}

module.exports = { muxVoice, concatSilent, ffmpegBin };
