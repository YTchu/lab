// 變速不變調（WSOLA）。channels: Float32Array[]；speed 2 = 兩倍速。
export function timeStretch(channels, speed, rate = 48000) {
  const N = channels[0].length, win = Math.round(rate * 0.04) & ~1, hop = win / 2, seek = Math.round(rate * 0.01), outLen = Math.round(N / speed);
  const mix = new Float32Array(N); for (const c of channels) for (let i = 0; i < N; i++) mix[i] += c[i];
  const w = Float32Array.from({length: win}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / win)), out = channels.map(() => new Float32Array(outLen + win));
  let prev = 0;
  for (let k = 0; k * hop < outLen; k++) {
    const ideal = Math.round((k * hop) * speed); let best = ideal;
    if (k) { const ref = prev + hop; let bs = -Infinity; for (let d = -seek; d <= seek; d += 4) { const p = ideal + d; if (p < 0 || p + win > N) continue; let s = 0, e = 1e-9; for (let i = 0; i < hop; i += 4) { const a = mix[p + i], b = mix[ref + i] || 0; s += a * b; e += a * a } s /= Math.sqrt(e); if (s > bs) { bs = s; best = p } } }
    channels.forEach((c, ci) => { for (let i = 0; i < win; i++) out[ci][k * hop + i] += (c[best + i] || 0) * (k || i >= hop ? w[i] : 1) });
    prev = best;
  }
  return out.map(o => o.subarray(0, outLen));
}
