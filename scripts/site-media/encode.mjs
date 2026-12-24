// Frames in, the site's three files out: WebM (VP9), MP4 (H.264) and a WebP poster, through ffmpeg.
import { spawnSync } from 'node:child_process';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FPS = 30;
export const MIN_SECONDS = 8;
export const MAX_SECONDS = 20;
export const WEBM_MAX_BYTES = 1.5 * 1024 * 1024;
/** The end crossfades into the first frame, so the loop has no seam */
export const LOOP_FADE_S = 0.7;
const ENCODERS = ['libvpx-vp9', 'libx264', 'libwebp'];

/** Fails with what to do when ffmpeg, or one of the encoders the site needs, is not there. */
export function requireFfmpeg() {
  const version = spawnSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) {
    throw new Error('ffmpeg is not on PATH: install it (it must have libvpx-vp9, libx264 and libwebp) and run `pnpm media:site` again.');
  }
  const encoders = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '';
  const missing = ENCODERS.filter((e) => !new RegExp(`\\s${e}\\s`).test(encoders));
  if (missing.length) throw new Error(`this ffmpeg has no ${missing.join(', ')} encoder: install a build that does.`);
}

function ffmpeg(args, what) {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`ffmpeg failed on ${what}: ${res.stderr?.trim() || res.error?.message}`);
}

/**
 * How long each frame stays up so the clip lasts between MIN and MAX seconds: a recording that ran
 * long plays faster, one that ran short holds its last frame. Pure, and tested.
 */
export function fitDurations(durationsMs, { min = MIN_SECONDS, max = MAX_SECONDS } = {}) {
  const total = durationsMs.reduce((s, d) => s + d, 0) / 1000;
  if (total > max) return durationsMs.map((d) => (d * max) / total);
  if (total < min) return durationsMs.map((d, i) => (i === durationsMs.length - 1 ? d + (min - total) * 1000 : d));
  return [...durationsMs];
}

/**
 * Encodes one clip. `frames` are PNG files with the ms each stays up; the result is
 * `<out>.webm`, `<out>.mp4` and `<out>.webp`. Answers the length in seconds and the files' sizes.
 */
export function encodeClip({ frames, out, width, height, work }) {
  if (frames.length < 2) throw new Error(`${out}: only ${frames.length} frame recorded`);
  const durations = fitDurations(frames.map((f) => f.ms));
  const seconds = durations.reduce((s, d) => s + d, 0) / 1000;
  // The concat demuxer's way of giving each picture its own time; the last file is listed twice, or its duration is dropped
  const list = join(work, 'frames.txt');
  const quote = (p) => `'${p.replaceAll("'", "'\\''")}'`;
  writeFileSync(list, `${frames.map((f, i) => `file ${quote(f.file)}\nduration ${(durations[i] / 1000).toFixed(4)}`).join('\n')}\nfile ${quote(frames.at(-1).file)}\n`);
  const master = join(work, 'master.mkv');
  const fadeAt = Math.max(0, seconds - LOOP_FADE_S).toFixed(3);
  const size = `scale=${width}:${height}:flags=lanczos,setsar=1`;
  ffmpeg(
    [
      ...['-f', 'concat', '-safe', '0', '-i', list],
      ...['-loop', '1', '-t', String(LOOP_FADE_S + 0.5), '-i', frames[0].file],
      '-filter_complex',
      `[0:v]${size},trim=duration=${seconds.toFixed(3)},setpts=PTS-STARTPTS,fps=${FPS},format=yuv444p[body];` +
        `[1:v]${size},setpts=PTS-STARTPTS,fps=${FPS},format=yuv444p[first];` +
        `[body][first]xfade=transition=fade:duration=${LOOP_FADE_S}:offset=${fadeAt},format=yuv444p[v]`,
      ...['-map', '[v]', '-c:v', 'ffv1', master],
    ],
    `${out} (the master)`,
  );
  // VP9 by constant quality: the first CRF whose file fits the budget
  let webmBytes = 0;
  let crf = 0;
  for (crf of [33, 37, 41, 45, 50, 55]) {
    ffmpeg(['-i', master, '-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', '-pix_fmt', 'yuv420p', '-an', `${out}.webm`], `${out}.webm`);
    webmBytes = statSync(`${out}.webm`).size;
    if (webmBytes <= WEBM_MAX_BYTES) break;
  }
  if (webmBytes > WEBM_MAX_BYTES) throw new Error(`${out}.webm is ${(webmBytes / 1048576).toFixed(2)} MB even at CRF ${crf}`);
  ffmpeg(['-i', master, '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', `${out}.mp4`], `${out}.mp4`);
  ffmpeg(['-i', frames[0].file, '-vf', size, '-c:v', 'libwebp', '-quality', '82', '-frames:v', '1', `${out}.webp`], `${out}.webp`);
  return { seconds, crf, webmBytes, mp4Bytes: statSync(`${out}.mp4`).size, posterBytes: statSync(`${out}.webp`).size };
}

/** A still (PNG) to WebP at its own size, for the hero posters. */
export function pngToWebp(png, webp, quality = 84) {
  ffmpeg(['-i', png, '-c:v', 'libwebp', '-quality', String(quality), '-frames:v', '1', webp], webp);
}

/** Three frames of a clip (start, middle, end) as PNGs, for a person to look at before committing. */
export function extractCheckFrames(video, seconds, outPrefix) {
  const at = [0.2, seconds / 2, Math.max(0.2, seconds - 0.05 - LOOP_FADE_S)];
  return at.map((t, i) => {
    const file = `${outPrefix}-${i}.png`;
    ffmpeg(['-ss', t.toFixed(2), '-i', video, '-frames:v', '1', file], file);
    return file;
  });
}
