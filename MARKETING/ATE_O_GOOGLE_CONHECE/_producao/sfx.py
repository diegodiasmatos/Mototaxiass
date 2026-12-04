"""Efeitos sonoros originais (sintetizados aqui): surpresa, passagens (whoosh) e impacto."""
import numpy as np, wave, sys
SR = 44100; DUR = float(sys.argv[2]); out = np.zeros(int(DUR * SR))
rng = np.random.default_rng(3)
def place(x, t, g=1.0):
    i = int(t * SR); m = min(len(x), len(out) - i)
    if m > 0: out[i:i + m] += x[:m] * g
def whoosh(d=0.7):
    n = int(d * SR); t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    # ruído filtrado com corte subindo e descendo
    y = np.zeros(n); a = 0.0
    cut = 400 + 5000 * np.sin(np.pi * t / d) ** 2
    for k in range(n):
        al = np.exp(-2 * np.pi * cut[k] / SR); a = (1 - al) * noise[k] + al * a; y[k] = a
    env = np.sin(np.pi * t / d) ** 2
    return y * env * 0.9
def ding(f=1318.5, d=1.2):
    n = int(d * SR); t = np.arange(n) / SR
    y = sum(np.sin(2 * np.pi * f * h * t) / h for h in (1, 2.01, 3.02)) * np.exp(-t * 4)
    return y * 0.35
def riser(d=0.6):
    n = int(d * SR); t = np.arange(n) / SR
    f = 300 + 1500 * (t / d) ** 2
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * (t / d) ** 1.5 * 0.25
def impact(d=1.4):
    n = int(d * SR); t = np.arange(n) / SR
    body = np.sin(2 * np.pi * (55 + 60 * np.exp(-t * 18)) * t) * np.exp(-t * 3.5)
    return body * 0.9 + rng.standard_normal(n) * np.exp(-t * 25) * 0.25
# surpresa: subida + "ding" duplo
place(riser(), 3.0); place(ding(), 3.6); place(ding(1760, 1.0), 3.78, 0.7)
for t in (8.75, 13.45, 25.25, 33.05): place(whoosh(), t, 0.8)
place(impact(), 37.8, 0.9)
out /= max(1.0, np.abs(out).max() / 0.9)
with wave.open(sys.argv[1], 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((out * 32767).astype(np.int16).tobytes())
print('ok', DUR)
