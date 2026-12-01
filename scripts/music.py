#!/usr/bin/env python3
"""推廣影片的配樂產生器（只用 numpy，不需要任何音樂素材，沒有版權問題）。

用法：
  python music.py --out music.wav --duration 30 --bpm 124 --mood energetic --drop 3.9 --cuts 3.9,7.7,11.6
mood：energetic（電子、遊戲、科技）、upbeat（明亮、生活、App）、chill（輕鬆、lo-fi）、epic（預告片、史詩）、corporate（簡報、B2B）
--drop：從這裡開始全部樂器進來（通常是開場鉤子之後）；--cuts：每個轉場的秒數，會在那裡放一個小「咻」或打擊，讓剪接有節奏。
"""
import argparse
import wave

import numpy as np

SR = 44100


def note_freq(n):
    return 440.0 * 2 ** ((n - 69) / 12)


KEYS = {k: i for i, k in enumerate(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])}

MOODS = {
    # 和弦：(根音距離調性主音的半音, 'min'/'maj')；每小節一個
    'energetic': dict(bpm=126, prog=[(0, 'min'), (8, 'maj'), (3, 'maj'), (10, 'maj')], key='A', four=True, arp=True, lead=True, swing=0.0, bright=1.0),
    'upbeat': dict(bpm=116, prog=[(0, 'maj'), (7, 'maj'), (9, 'min'), (5, 'maj')], key='D', four=True, arp=True, lead=False, swing=0.0, bright=1.1),
    'chill': dict(bpm=86, prog=[(0, 'maj7'), (9, 'min7'), (2, 'min7'), (7, 'dom7')], key='F', four=False, arp=False, lead=False, swing=0.12, bright=0.6),
    'epic': dict(bpm=92, prog=[(0, 'min'), (8, 'maj'), (5, 'min'), (7, 'maj')], key='D', four=False, arp=True, lead=False, swing=0.0, bright=0.8),
    'corporate': dict(bpm=108, prog=[(0, 'maj'), (9, 'min'), (5, 'maj'), (7, 'maj')], key='C', four=False, arp=True, lead=False, swing=0.0, bright=0.9),
}
CHORD = {'maj': [0, 4, 7], 'min': [0, 3, 7], 'maj7': [0, 4, 7, 11], 'min7': [0, 3, 7, 10], 'dom7': [0, 4, 7, 10]}


def env_adsr(n, a=0.005, d=0.1, s=0.6, r=0.1):
    a_n, d_n, r_n = int(a * SR), int(d * SR), int(r * SR)
    s_n = max(0, n - a_n - d_n - r_n)
    e = np.concatenate([
        np.linspace(0, 1, max(1, a_n), endpoint=False),
        np.linspace(1, s, max(1, d_n), endpoint=False),
        np.full(s_n, s),
        np.linspace(s, 0, max(1, r_n)),
    ])
    return e[:n] if len(e) >= n else np.pad(e, (0, n - len(e)))


def saw(f, n, phase=0.0):
    t = np.arange(n) / SR
    return 2 * ((f * t + phase) % 1.0) - 1


try:
    from scipy.signal import lfilter as _lfilter
except Exception:  # 沒有 scipy 也能跑（慢一點）
    _lfilter = None


def onepole(x, cutoff):
    """一階低通：y[n] = r*y[n-1] + a*x[n]。"""
    a = 1 - np.exp(-2 * np.pi * min(cutoff, SR * 0.45) / SR)
    r = 1 - a
    if _lfilter is not None:
        return _lfilter([a], [1, -r], x)
    # 分段用累加和解遞迴（段長讓 r^-L 不會溢位）
    L = max(64, int(200 * np.log(10) / max(1e-9, -np.log(r))))
    L = min(L, 8192)
    y = np.empty_like(x, dtype=float)
    prev = 0.0
    for i in range(0, len(x), L):
        seg = x[i:i + L]
        k = np.arange(len(seg))
        rp = r ** k
        y[i:i + len(seg)] = a * rp * np.cumsum(seg / rp) + prev * r * rp
        prev = y[i + len(seg) - 1]
    return y


def lowpass_fast(x, cutoff):
    return onepole(onepole(x, cutoff), cutoff)


def kick(bright=1.0):
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    f = 45 + 110 * np.exp(-t * 28)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t * 7)
    click = np.random.randn(n) * np.exp(-t * 300) * 0.25 * bright
    return np.tanh((body + click) * 1.6) * 0.9


def clap():
    n = int(0.3 * SR)
    t = np.arange(n) / SR
    noise = np.random.randn(n)
    bursts = sum(np.exp(-np.clip(t - d, 0, None) * 60) * (t >= d) for d in (0, 0.011, 0.022))
    x = noise * (bursts * 0.5 + np.exp(-t * 18) * 0.6)
    hp = x - lowpass_fast(x, 900)
    return hp * 0.55


def hat(open_=False):
    n = int((0.25 if open_ else 0.06) * SR)
    t = np.arange(n) / SR
    x = np.random.randn(n)
    x = x - lowpass_fast(x, 7000)
    return x * np.exp(-t * (14 if open_ else 70)) * 0.3


def tom(f0=110):
    n = int(0.6 * SR)
    t = np.arange(n) / SR
    f = f0 * (1 + 0.6 * np.exp(-t * 20))
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 6)
    return np.tanh(x * 2) * 0.8


def whoosh(length=0.6, rev=True):
    n = int(length * SR)
    t = np.arange(n) / SR
    x = np.random.randn(n)
    env = (t / length) ** 2.2 if rev else np.exp(-t * 6)
    lo = lowpass_fast(x, 1200)
    hi = x - lowpass_fast(x, 3000)
    k = t / length
    y = (lo * (1 - k) + hi * k) * env
    return y / (np.abs(y).max() + 1e-9) * 0.35


def impact():
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    f = 38 + 60 * np.exp(-t * 12)
    sub = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.2)
    noise = lowpass_fast(np.random.randn(n), 2500) * np.exp(-t * 5) * 0.8
    return np.tanh((sub + noise) * 1.5) * 0.8


def synth_note(freq, n, kind='pad', bright=1.0):
    t = np.arange(n) / SR
    if kind == 'pad':
        x = sum(saw(freq * d, n, ph) for d, ph in ((1, 0), (1.006, .3), (0.994, .6), (2.003, .1)))
        x = lowpass_fast(x / 4, 900 * bright)
        return x * env_adsr(n, 0.25, 0.3, 0.8, 0.4)
    if kind == 'bass':
        x = saw(freq, n) * 0.6 + np.sin(2 * np.pi * freq * t) * 0.8
        x = lowpass_fast(x, 380 * bright)
        return np.tanh(x * 1.5) * env_adsr(n, 0.004, 0.08, 0.7, 0.03)
    if kind == 'pluck':
        x = saw(freq, n) * 0.5 + saw(freq * 2.001, n) * 0.25
        hi = lowpass_fast(x, 4200 * bright) * np.exp(-t * 22)
        lo = lowpass_fast(x, 900) * np.exp(-t * 8)
        return hi * 0.7 + lo * 0.6
    if kind == 'lead':
        vib = 1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.clip(t * 3, 0, 1)
        ph = np.cumsum(freq * vib) / SR
        x = (2 * (ph % 1) - 1) * 0.5 + (2 * ((ph * 1.005) % 1) - 1) * 0.5
        x = lowpass_fast(x, 2600 * bright)
        return x * env_adsr(n, 0.01, 0.15, 0.7, 0.12)
    if kind == 'strings':
        vib = 1 + 0.003 * np.sin(2 * np.pi * 5 * t)
        ph = np.cumsum(freq * vib) / SR
        x = sum(2 * ((ph * d + o) % 1) - 1 for d, o in ((1, 0), (1.004, .2), (0.996, .5)))
        x = lowpass_fast(x / 3, 1500)
        return x * env_adsr(n, 0.4, 0.3, 0.85, 0.5)
    raise ValueError(kind)


def place(buf, x, at, gain=1.0):
    i = int(at * SR)
    if i >= len(buf) or i + len(x) <= 0:
        return
    if i < 0:
        x, i = x[-i:], 0
    j = min(len(buf), i + len(x))
    buf[i:j] += x[:j - i] * gain


def main():
    import sys
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--duration', type=float, required=True)
    ap.add_argument('--bpm', type=float, default=0)
    ap.add_argument('--mood', default='energetic', choices=list(MOODS))
    ap.add_argument('--drop', type=float, default=0.0)
    ap.add_argument('--cuts', default='')
    ap.add_argument('--key', default='')
    ap.add_argument('--seed', type=int, default=7)
    a = ap.parse_args()

    np.random.seed(a.seed)
    M = MOODS[a.mood]
    bpm = a.bpm or M['bpm']
    beat = 60.0 / bpm
    bar = beat * 4
    dur = a.duration + 1.5
    N = int(dur * SR)
    root = 45 + KEYS.get((a.key or M['key']).upper(), 9)  # A2 附近
    bright = M['bright']
    cuts = [float(c) for c in a.cuts.split(',') if c.strip()]
    drop = a.drop
    end = a.duration

    drums = np.zeros(N)
    bass = np.zeros(N)
    pads = np.zeros(N)
    keys = np.zeros(N)
    fx = np.zeros(N)
    duck = np.ones(N)  # 跟著大鼓「抽」的音量（sidechain 感）

    K, C, HC, HO = kick(bright), clap(), hat(), hat(True)
    nbars = int(np.ceil(dur / bar))
    rng = np.random.default_rng(a.seed)
    lead_pat = rng.choice([0, 2, 4, 7, 9, 12], size=16)

    # 小節格線對齊主段開始的那一刻（剪接點對拍子，主段一定從小節頭進來）
    grid0 = (drop % bar) - bar if drop > 0 else 0.0
    for b in range(nbars + 2):
        t_bar = grid0 + b * bar
        if t_bar >= dur:
            break
        ci = int(round((t_bar - drop) / bar))
        chord_root, quality = M['prog'][ci % len(M['prog'])]
        notes = [root + 12 + chord_root + iv for iv in CHORD[quality]]
        built = t_bar >= drop - 1e-6
        outro = t_bar >= end - bar * 0.99

        # 鋪底和弦（整段都有，前奏比較暗）
        n = int(bar * SR)
        kind = 'strings' if a.mood == 'epic' else 'pad'
        pad = sum(synth_note(note_freq(x), n, kind, bright * (1.0 if built else 0.55)) for x in notes) / len(notes)
        place(pads, pad, t_bar, 0.5 if built else 0.42)

        if built and not outro:
            for q in range(4):
                tb = t_bar + q * beat
                if M['four']:
                    place(drums, K, tb, 1.0)
                    i0 = int(tb * SR)
                    dn = int(0.22 * SR)
                    duck[i0:i0 + dn] = np.minimum(duck[i0:i0 + dn], 0.35 + 0.65 * np.linspace(0, 1, len(duck[i0:i0 + dn])) ** 0.7)
                    place(drums, HC, tb + beat / 2 + M['swing'] * beat, 0.8)
                    if q % 2 == 1:
                        place(drums, C, tb, 0.9)
                elif a.mood == 'chill':
                    if q in (0, 2) or (q == 3 and b % 2):
                        place(drums, K * 0.8, tb + (0.5 * beat if q == 3 else 0), 0.8)
                    if q in (1, 3):
                        place(drums, lowpass_fast(C, 3000), tb, 0.7)
                    for e in range(2):
                        place(drums, HC, tb + e * beat / 2 + (M['swing'] * beat if e else 0), 0.45)
                elif a.mood == 'epic':
                    if q == 0:
                        place(drums, tom(70), tb, 1.0)
                    if q == 2 or (q == 3 and b % 2):
                        place(drums, tom(95), tb + (beat / 2 if q == 3 else 0), 0.8)
                    if q in (1, 3):
                        place(drums, C, tb, 0.5)
                else:  # corporate
                    if q in (0, 2):
                        place(drums, K * 0.7, tb, 0.85)
                    if q in (1, 3):
                        place(drums, C * 0.8, tb, 0.7)
                    place(drums, HC, tb + beat / 2, 0.5)
            # 貝斯：八分音符
            for e in range(8):
                tb = t_bar + e * beat / 2
                f = note_freq(root + chord_root - (0 if e % 4 else 0))
                if a.mood == 'chill' and e % 2:
                    continue
                place(bass, synth_note(f, int(beat / 2 * SR * 0.92), 'bass', bright), tb, 0.55)
            # 琶音
            if M['arp']:
                arp_notes = notes + [notes[0] + 12]
                for s in range(16 if a.mood != 'epic' else 8):
                    step = beat / 4 if a.mood != 'epic' else beat / 2
                    tb = t_bar + s * step
                    nn = arp_notes[(s * 2 + b) % len(arp_notes)] + 12
                    place(keys, synth_note(note_freq(nn), int(step * SR * 1.6), 'pluck', bright), tb, 0.22)
            # 旋律（每兩小節後半）
            if M['lead'] and b % 2 == 1:
                for s in range(8):
                    tb = t_bar + s * beat / 2
                    nn = root + 24 + chord_root + int(lead_pat[(s + b) % 16])
                    if s in (3, 7):
                        continue
                    place(keys, synth_note(note_freq(nn), int(beat / 2 * SR * 0.95), 'lead', bright), tb, 0.12)
        elif not built:
            # 前奏：只有輕的 hi-hat 和貝斯長音
            for e in range(8):
                place(drums, HC, t_bar + e * beat / 2, 0.25 if a.mood != 'epic' else 0.0)
            place(bass, synth_note(note_freq(root + chord_root), int(bar * SR), 'bass', 0.5), t_bar, 0.25)

    # 進主歌前的上升音效＋重擊
    if drop > 0.3:
        w = whoosh(min(drop, bar))
        place(fx, w, drop - len(w) / SR, 0.9)
        place(fx, impact(), drop, 0.8)
        # 鼓滾
        roll_start = max(0, drop - bar / 2)
        n_hits = 8
        for i in range(n_hits):
            place(drums, C, roll_start + i * (bar / 2) / n_hits, 0.25 + 0.5 * i / n_hits)
    # 每個剪接點一個小咻
    for c in cuts:
        if abs(c - drop) < 0.05:
            continue
        w = whoosh(0.35)
        place(fx, w, c - 0.33, 0.45)
    # 結尾重擊＋和弦拉長
    place(fx, impact(), max(0, end - bar * 0.99 if end > bar else end - 0.5), 0.6)

    mix = (drums * 0.9 + bass * duck + pads * duck + keys * duck * 0.9 + fx)
    # 開頭淡入、結尾淡出
    fi = int(0.05 * SR)
    mix[:fi] *= np.linspace(0, 1, fi)
    fo_start = int(max(0, end - 1.0) * SR)
    fo = np.ones(N)
    fo[fo_start:] = np.linspace(1, 0, N - fo_start) ** 1.5
    mix *= fo
    mix = np.tanh(mix * 1.1)
    mix /= (np.abs(mix).max() + 1e-9)
    mix *= 0.89
    # 簡單的立體聲：琶音、hi-hat 稍微左右開
    left = mix + keys * duck * 0.06
    right = mix - keys * duck * 0.06
    st = np.stack([left, right], axis=1)
    st /= (np.abs(st).max() + 1e-9) / 0.89
    st = st[:int((a.duration + 0.2) * SR)]
    with wave.open(a.out, 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes((st * 32767).astype('<i2').tobytes())
    print(f'· 配樂：{a.out}（{a.mood}，{bpm:g} BPM，{a.duration:.1f} 秒，主段從 {drop:.2f}s）')


if __name__ == '__main__':
    main()
