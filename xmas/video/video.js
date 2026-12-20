// 來源：motion-to-video skill（src/index.js）。本專案修改：draw 可為 async（SVG 轉圖需要解碼）。
// motion-to-video：把「可按時間渲染的畫面」離線逐幀輸出成 MP4（WebCodecs＋Mediabunny）。
import {Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio} from './vendor/mediabunny.min.mjs';
import {timeStretch} from './stretch.js';
export {timeStretch};

const SHORT = {'720p': 720, '1080p': 1080, '4K': 2160}, even = v => 2 * Math.round(v / 2);
/** 短邊對應解析度；ratio 為寬/高。編碼尺寸一律偶數。 */
export function videoSize(ratio, res = '1080p') { const s = SHORT[res]; if (!s) throw new Error('不支援的解析度：' + res); return ratio >= 1 ? {width: even(s * ratio), height: s} : {width: s, height: even(s / ratio)} }
export const bitrateFor = (w, h, fps) => Math.round(Math.max(4e6, w * h * fps * 0.1));

export async function checkSupport({width, height, fps = 30, audio = true, container = 'mp4'}) {
  const mp4 = container === 'mp4', bitrate = bitrateFor(width, height, fps), v = mp4 ? 'avc' : 'vp9', a = mp4 ? 'aac' : 'opus';
  const ok = async f => { try { return await f() } catch { return false } };
  const video = typeof VideoEncoder !== 'undefined' && await ok(() => canEncodeVideo(v, {width, height, bitrate})), sound = !audio || typeof AudioEncoder !== 'undefined' && await ok(() => canEncodeAudio(a, {numberOfChannels: 2, sampleRate: 48000, bitrate: 192000}));
  return {ok: video && sound, video, audio: sound, videoCodec: v, audioCodec: a, reason: !video ? `這個瀏覽器不能編碼 ${mp4 ? 'H.264' : 'VP9'}（${width}×${height}）` : !sound ? `這個瀏覽器不能編碼 ${mp4 ? 'AAC' : 'Opus'} 音訊` : null};
}
export const transcodeHint = 'ffmpeg -i input.webm -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart output.mp4';

/**
 * exportVideo({draw, width, height, fps, speed, start, end, holdSec, audioBuffer, container, signal, onProgress})
 * draw(ctx, sourceTime, {frame, hold, holdElapsed, width, height})：畫出來源時間的完整畫面。
 * 影格 n 對應 sourceTime = start + n / fps × speed；內容結束後定格 holdSec 秒（不新增事件、音訊靜音）。
 */
export async function exportVideo({draw, width, height, fps = 30, speed = 1, start = 0, end, holdSec = 3, audioBuffer = null, container = 'mp4', signal, onProgress}) {
  if (!(end > start)) throw new Error('輸出區間無效：結束時間必須大於開始時間');
  if (width % 2 || height % 2) throw new Error('影片寬高必須是偶數');
  const sup = await checkSupport({width, height, fps, audio: !!audioBuffer, container});
  if (!sup.ok) { const e = new Error(sup.reason); e.code = 'UNSUPPORTED_CODEC'; e.support = sup; throw e }
  const t0 = performance.now(), contentSec = (end - start) / speed, content = Math.ceil(contentSec * fps - 1e-6), frames = content + Math.round(holdSec * fps), total = frames / fps;
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', {alpha: false});
  const output = new Output({format: container === 'mp4' ? new Mp4OutputFormat({fastStart: 'in-memory'}) : new WebMOutputFormat(), target: new BufferTarget()});
  const abort = () => { if (signal?.aborted) throw new DOMException('已取消輸出', 'AbortError') };
  try {
    const vs = new CanvasSource(canvas, {codec: sup.videoCodec, bitrate: bitrateFor(width, height, fps), keyFrameInterval: 2}); output.addVideoTrack(vs, {frameRate: fps});
    let as = null, pcm = null, ap = 0, RATE = 48000;
    if (audioBuffer) { as = new AudioBufferSource({codec: sup.audioCodec, bitrate: 192000}); output.addAudioTrack(as); pcm = await prepareAudio(audioBuffer, {start, end, speed, total, rate: RATE}) }
    await output.start();
    for (let n = 0; n < frames; n++) {
      abort();
      const hold = n >= content, src = hold ? end : start + n / fps * speed;
      ctx.setTransform(1, 0, 0, 1, 0, 0); await draw(ctx, src, {frame: n, hold, holdElapsed: hold ? (n - content) / fps : 0, width, height});
      await vs.add(n / fps, 1 / fps);
      if (as) { const until = Math.min(pcm.length, Math.round((n + 1) / fps * RATE)); if (until - ap >= RATE || n === frames - 1) { await as.add(cut(pcm, ap, until)); ap = until } }   // 每秒一段，與影格交錯寫入
      if (n % 5 === 0) { onProgress?.({phase: 'render', frame: n, frames, ratio: n / frames}); await new Promise(r => setTimeout(r)) }
    }
    onProgress?.({phase: 'finalize', frame: frames, frames, ratio: 1}); abort();
    await output.finalize();
    return {blob: new Blob([output.target.buffer], {type: container === 'mp4' ? 'video/mp4' : 'video/webm'}), extension: container, frames, contentFrames: content, durationSec: total, width, height, fps, speed, videoCodec: sup.videoCodec, audioCodec: audioBuffer ? sup.audioCodec : null, elapsedSec: (performance.now() - t0) / 1000};
  } catch (e) { if (!['canceled', 'finalized'].includes(output.state)) await output.cancel().catch(() => {}); throw e }
  finally { canvas.width = canvas.height = 1 }
}

async function prepareAudio(buf, {start, end, speed, total, rate}) {
  const len = Math.max(1, Math.round((end - start) * rate)), off = new OfflineAudioContext(2, len, rate), s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start(0, start, end - start);
  const cutBuf = await off.startRendering(), out = new AudioBuffer({length: Math.round(total * rate), sampleRate: rate, numberOfChannels: 2}), fade = Math.min(480, len);
  for (let c = 0; c < 2; c++) { let d = cutBuf.getChannelData(c); if (speed !== 1) d = null; if (d) put(out, c, d, fade) }
  if (speed !== 1) timeStretch([cutBuf.getChannelData(0), cutBuf.getChannelData(1)], speed, rate).forEach((d, c) => put(out, c, d, fade));
  return out;
}
function put(out, c, d, fade) { const o = out.getChannelData(c), n = Math.min(d.length, o.length); o.set(d.subarray(0, n)); for (let i = 0; i < fade && i < n; i++) o[n - 1 - i] *= i / fade }
function cut(b, a, z) { const o = new AudioBuffer({length: z - a, sampleRate: b.sampleRate, numberOfChannels: b.numberOfChannels}); for (let c = 0; c < b.numberOfChannels; c++) o.copyToChannel(b.getChannelData(c).subarray(a, z), c); return o }
