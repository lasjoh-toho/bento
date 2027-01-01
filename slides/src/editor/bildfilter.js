/*! Bildfilter-Kern 1.0.0 – gemeinsame Bildfilter für Collegare, Bento und Pinnwand
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Jo (lasjoh-toho) und die Collegare-Mitwirkenden
 *
 * Eine Datei ohne Framework und ohne Build-Schritt. Die einzige Quelle liegt in Collegare
 * (client/public/bildfilter/bildfilter.js); scripts/bildfilter-verteilen.sh kopiert sie nach Bento und in die
 * Pinnwand. Nur hier ändern, dann verteilen.
 *
 * Wunsch Jo (1. Januar 2027): „Filter aus Broschüre bitte auch in slides und Pinnwand.“ Dieselben Filter wie im
 * Layout-Editor (Broschüre, Fanzine, Poster) mit demselben Einstellungsformat: Tonwerte, Helligkeitsverlauf,
 * Abwedeln/Nachbelichten, Schärfe, dann Graustufen, Tontrennung, Schwellwert, Dither (Streuung, Atkinson, Muster),
 * Rastern (Punkte, Linien) und Xerox. Vektorisieren bleibt dem Layout-Editor vorbehalten.
 *
 *   AgBildfilter.apply(src, fx, { max, format }) → Promise<data-URL>
 *     fx      Einstellungen wie im Layout-Editor ({ mode: 'gray' | 'poster' | … , thresh, cell, … })
 *     max     längste Seite des Ergebnisses (Standard 1600)
 *     format  'png' (Standard) oder 'auto': JPEG, wenn nichts durchsichtig ist (kleinere Dateien zum Speichern)
 *   AgBildfilter.render(bildOderCanvas, fx, max) → Canvas   dasselbe synchron (max fehlt: gleiche Größe)
 *   AgBildfilter.active(fx) → true, wenn fx etwas verändert
 *   AgBildfilter.describe(fx) → kurzer Name der Einstellung („Dither: Streuung, Helligkeit +20“) oder ''
 *   AgBildfilter.open(opt) → Promise<{ fx, src } | null>   Einstellungen in der Seitenleiste
 *     src       Original (gleiche Herkunft oder data:/blob:)
 *     fx        bisherige Einstellungen
 *     side      Funktion, die das Rechteck der Seitenleiste liefert (dort steht das Fenster); sonst schwebt es rechts
 *     preview   Funktion(url | null): zeigt die Vorschau gleich im Programm (null = Original)
 *     max, format  wie bei apply, für das Ergebnis
 *     paper     Papierfarbe, mit der ein neu gewählter Filter beginnt (z. B. '#ffffff' auf dunklen Folien); sonst durchsichtig
 *     title, theme ('light' | 'dark')
 *   Ergebnis: fx und das fertig gerechnete Bild (src); fx.mode 'none' ohne weitere Werte heißt: Filter entfernt.
 */
(function (root) {
  'use strict';
  if (root.AgBildfilter && root.AgBildfilter.version >= '1.0.0') return;

  var WORK = 1600;

  // ---------------------------------------------------------------- Hilfen
  function loadImg(src) {
    return new Promise(function (res, rej) {
      var i = new Image();
      if (!/^(data|blob):/.test(src)) i.crossOrigin = 'anonymous';
      i.onload = function () { res(i); };
      i.onerror = function () { rej(new Error('Das Bild ließ sich nicht laden.')); };
      i.src = src;
    });
  }
  function canvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function hex(c, fb) {
    var m = /^#?([0-9a-f]{6})$/i.exec(c || '');
    if (!m) return fb;
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i += Math.max(1, Math.floor(s.length / 4000))) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return s.length + ':' + (h >>> 0);
  }
  function prepActive(fx) { return !!fx && !!(fx.grad || fx.flat || fx.ramp || (fx.dabs && fx.dabs.length) || fx.blur || fx.sharp); }
  function active(fx) { return !!fx && ((fx.mode && fx.mode !== 'none' && fx.mode !== 'trace') || !!fx.invert || !!fx.bright || !!fx.contrast || prepActive(fx)); }

  var LABEL = {
    none: ['Original', 'ohne Filter'],
    gray: ['Graustufen', 'mit Druckfarbe: einfarbig getönt'],
    poster: ['Tontrennung', 'wenige Tonstufen, flächig'],
    threshold: ['Schwellwert', 'nur Druckfarbe oder Papier'],
    fs: ['Dither: Streuung', 'Floyd-Steinberg, feine Körnung'],
    atkinson: ['Dither: Atkinson', 'kontrastreich, früher Mac-Look'],
    bayer: ['Dither: Raster', 'Bayer-Muster, gleichmäßige Punkte'],
    halftone: ['Rastern: Punkte', 'Zeitungsraster, Weite und Winkel wählbar'],
    lines: ['Rastern: Linien', 'Linienraster wie im Kupferstich'],
    xerox: ['Xerox', 'Kopierer: hart, körnig, Flecken, Streifen'],
  };
  var GROUPS = [
    { label: 'Tonwerte', modes: [['gray', 'Graustufen'], ['poster', 'Tontrennung'], ['threshold', 'Schwellwert']] },
    { label: 'Dither', modes: [['fs', 'Streuung'], ['atkinson', 'Atkinson'], ['bayer', 'Muster']] },
    { label: 'Rastern', modes: [['halftone', 'Punkte'], ['lines', 'Linien']] },
    { label: 'Kopierer', modes: [['xerox', 'Xerox']] },
  ];
  function groupOf(m) {
    for (var i = 0; i < GROUPS.length; i++) for (var k = 0; k < GROUPS[i].modes.length; k++) if (GROUPS[i].modes[k][0] === m) return GROUPS[i];
    return null;
  }
  function sg(v) { return v > 0 ? '+' + Math.round(v) : String(Math.round(v)); }
  function describe(fx) {
    if (!active(fx)) return '';
    var p = [];
    if (fx.mode && fx.mode !== 'none' && LABEL[fx.mode]) p.push(LABEL[fx.mode][0]);
    if (fx.bright) p.push('Helligkeit ' + sg(fx.bright));
    if (fx.contrast) p.push('Kontrast ' + sg(fx.contrast));
    if (fx.grad) p.push('Gradation ' + sg(fx.grad));
    if (fx.flat || fx.ramp) p.push('Verlauf');
    if (fx.dabs && fx.dabs.length) p.push('Abwedeln');
    if (fx.blur) p.push('weich');
    if (fx.sharp) p.push('geschärft');
    if (fx.invert) p.push('invertiert');
    return p.join(', ');
  }

  // ---------------------------------------------------------------- Rechnen (wie lib/layoutFx.ts im Layout-Editor)
  function blurred(c, r, shrink) {
    var W = c.width, H = c.height;
    var s = canvas(W / shrink, H / shrink);
    var sg2 = s.getContext('2d');
    sg2.filter = 'blur(' + Math.max(0.5, r / shrink).toFixed(2) + 'px)';
    var pad = Math.ceil((r / shrink) * 2);
    sg2.drawImage(c, -pad, -pad, s.width + 2 * pad, s.height + 2 * pad);
    sg2.filter = 'none';
    var o = canvas(W, H);
    var og = o.getContext('2d', { willReadFrequently: true });
    og.imageSmoothingQuality = 'high';
    og.drawImage(s, 0, 0, W, H);
    return og.getImageData(0, 0, W, H).data;
  }

  function prepare(im, c, fx) {
    if (!prepActive(fx)) return;
    var W = im.width, H = im.height, d = im.data, N = W * H, i, j, x, y, k;
    function put() { c.getContext('2d').putImageData(im, 0, 0); }
    if (fx.sharp) {
      put();
      var b = blurred(c, Math.max(1, Math.max(W, H) / 500), 1);
      var a = fx.sharp / 100;
      for (i = 0; i < N * 4; i++) if ((i & 3) !== 3) d[i] = d[i] + (d[i] - b[i]) * a;
    }
    if (fx.flat) {
      put();
      var bf = blurred(c, Math.max(W, H) / 14, 8);
      var s = fx.flat / 100;
      for (i = 0; i < N; i++) {
        var bl = Math.max(16, 0.299 * bf[i * 4] + 0.587 * bf[i * 4 + 1] + 0.114 * bf[i * 4 + 2]);
        var gain = 1 + (Math.min(4, 245 / bl) - 1) * s;
        d[i * 4] *= gain; d[i * 4 + 1] *= gain; d[i * 4 + 2] *= gain;
      }
    }
    if (fx.ramp) {
      var ang = ((fx.rampA || 0) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
      var ext = (Math.abs(ca) * W + Math.abs(sa) * H) / 2 || 1;
      var kk = (fx.ramp / 100) * 160;
      for (y = 0; y < H; y++)
        for (x = 0; x < W; x++) {
          var t = ((x - W / 2) * ca + (y - H / 2) * sa) / ext;
          var ii = (y * W + x) * 4, v = t * kk;
          d[ii] += v; d[ii + 1] += v; d[ii + 2] += v;
        }
    }
    if (fx.dabs && fx.dabs.length) {
      var m = canvas(W, H);
      var mg = m.getContext('2d', { willReadFrequently: true });
      mg.globalCompositeOperation = 'lighter';
      var D = fx.dabs, S = Math.max(W, H);
      for (k = 0; k + 3 < D.length; k += 4) {
        var dx = D[k] * W, dy = D[k + 1] * H, r = Math.max(1, D[k + 2] * S), st = D[k + 3];
        var gr = mg.createRadialGradient(dx, dy, 0, dx, dy, r);
        gr.addColorStop(0, st > 0 ? 'rgba(255,0,0,' + Math.min(1, st) + ')' : 'rgba(0,255,0,' + Math.min(1, -st) + ')');
        gr.addColorStop(1, st > 0 ? 'rgba(255,0,0,0)' : 'rgba(0,255,0,0)');
        mg.fillStyle = gr;
        mg.fillRect(dx - r, dy - r, 2 * r, 2 * r);
      }
      var md = mg.getImageData(0, 0, W, H).data;
      for (i = 0; i < N; i++) {
        var al = md[i * 4 + 3] / 255;
        if (!al) continue;
        var up = (md[i * 4] / 255) * al * 0.85, dn = (md[i * 4 + 1] / 255) * al * 0.85;
        for (j = 0; j < 3; j++) {
          var vv = d[i * 4 + j];
          vv = vv + (255 - vv) * up;
          d[i * 4 + j] = vv * (1 - dn);
        }
      }
    }
    if (fx.grad) {
      var gm = Math.pow(2, -fx.grad / 50);
      var lut = new Uint8ClampedArray(256);
      for (v = 0; v < 256; v++) lut[v] = 255 * Math.pow(v / 255, gm);
      for (i = 0; i < N * 4; i++) if ((i & 3) !== 3) d[i] = lut[d[i]];
    }
    put();
  }

  function render(img, fx, max) {
    var nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
    max = max || Math.max(nw, nh);
    var k = Math.min(1, max / Math.max(nw, nh));
    var W = Math.max(1, Math.round(nw * k)), H = Math.max(1, Math.round(nh * k));
    var c = canvas(W, H);
    var g = c.getContext('2d', { willReadFrequently: true });
    // Rastergröße und Weichzeichnen beziehen sich auf die Arbeitskopie (1600 Punkte) wie im Layout-Editor
    var rel = Math.max(W, H) / Math.min(WORK, Math.max(nw, nh));
    var blur = fx.blur ? 'blur(' + ((fx.blur * Math.max(W, H)) / 1000).toFixed(2) + 'px)' : '';
    g.filter = ('brightness(' + (100 + (fx.bright || 0)) + '%) contrast(' + (100 + (fx.contrast || 0)) + '%) ' + blur).trim();
    g.drawImage(img, 0, 0, W, H);
    g.filter = 'none';
    var im = g.getImageData(0, 0, W, H);
    prepare(im, c, fx);
    var d = im.data, N = W * H, i, x, y;
    var ink = hex(fx.ink, [0, 0, 0]);
    var paper = fx.paper ? hex(fx.paper, [255, 255, 255]) : null;
    var alpha0 = new Uint8ClampedArray(N);
    for (i = 0; i < N; i++) alpha0[i] = d[i * 4 + 3];
    var L = new Float32Array(N);
    for (i = 0; i < N; i++) {
      var a = d[i * 4 + 3] / 255;
      L[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) * a + 255 * (1 - a);
    }
    if (fx.invert) for (i = 0; i < N; i++) L[i] = 255 - L[i];
    function mono(dark) {
      for (var i = 0; i < N; i++) {
        var v = Math.min(1, dark[i]);
        if (paper) {
          d[i * 4] = paper[0] + (ink[0] - paper[0]) * v;
          d[i * 4 + 1] = paper[1] + (ink[1] - paper[1]) * v;
          d[i * 4 + 2] = paper[2] + (ink[2] - paper[2]) * v;
          d[i * 4 + 3] = 255;
        } else {
          d[i * 4] = ink[0]; d[i * 4 + 1] = ink[1]; d[i * 4 + 2] = ink[2];
          d[i * 4 + 3] = Math.min(255 * v, alpha0[i] || 255 * v);
        }
      }
      g.putImageData(im, 0, 0);
      return c;
    }
    var mode = fx.mode || 'none', dark, t, s;
    switch (mode) {
      case 'gray':
        if (!fx.ink) {
          for (i = 0; i < N; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = L[i];
          g.putImageData(im, 0, 0);
          return c;
        }
        dark = new Float32Array(N);
        for (i = 0; i < N; i++) dark[i] = (255 - L[i]) / 255;
        return mono(dark);
      case 'poster': {
        var n = Math.max(2, Math.min(12, fx.levels || 4));
        var q = function (v) { return Math.round((v / 255) * (n - 1)) * (255 / (n - 1)); };
        if (fx.color) {
          for (i = 0; i < N; i++) for (var ch = 0; ch < 3; ch++) d[i * 4 + ch] = q(fx.invert ? 255 - d[i * 4 + ch] : d[i * 4 + ch]);
          g.putImageData(im, 0, 0);
          return c;
        }
        dark = new Float32Array(N);
        for (i = 0; i < N; i++) dark[i] = (255 - q(L[i])) / 255;
        return mono(dark);
      }
      case 'threshold':
        t = fx.thresh == null ? 128 : fx.thresh;
        dark = new Uint8Array(N);
        for (i = 0; i < N; i++) dark[i] = L[i] < t ? 1 : 0;
        return mono(dark);
      case 'fs':
      case 'atkinson': {
        s = Math.max(1, Math.round((fx.cell || 1) * rel));
        var w = Math.ceil(W / s), h = Math.ceil(H / s);
        var e = new Float32Array(w * h);
        if (s === 1) e.set(L);
        else {
          var cnt = new Float32Array(w * h);
          for (y = 0; y < H; y++) for (x = 0; x < W; x++) { var kx = Math.floor(y / s) * w + Math.floor(x / s); e[kx] += L[y * W + x]; cnt[kx]++; }
          for (var kk = 0; kk < e.length; kk++) e[kk] /= cnt[kk] || 1;
        }
        t = fx.thresh == null ? 128 : fx.thresh;
        var small = new Uint8Array(w * h);
        var kern = mode === 'fs' ? [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]] : [[1, 0, 1 / 8], [2, 0, 1 / 8], [-1, 1, 1 / 8], [0, 1, 1 / 8], [1, 1, 1 / 8], [0, 2, 1 / 8]];
        for (y = 0; y < h; y++)
          for (x = 0; x < w; x++) {
            var ix = y * w + x;
            var o = e[ix] < t ? 0 : 255;
            small[ix] = o ? 0 : 1;
            var err = e[ix] - o;
            for (var z = 0; z < kern.length; z++) {
              var xx = x + kern[z][0], yy = y + kern[z][1];
              if (xx >= 0 && xx < w && yy < h) e[yy * w + xx] += err * kern[z][2];
            }
          }
        dark = new Uint8Array(N);
        for (y = 0; y < H; y++) for (x = 0; x < W; x++) dark[y * W + x] = small[Math.floor(y / s) * w + Math.floor(x / s)];
        return mono(dark);
      }
      case 'bayer': {
        var B = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
        s = Math.max(1, Math.round(((fx.cell || 2) / 2) * rel));
        var bias = (fx.thresh == null ? 128 : fx.thresh) - 128;
        dark = new Uint8Array(N);
        for (y = 0; y < H; y++)
          for (x = 0; x < W; x++) dark[y * W + x] = L[y * W + x] < ((B[(Math.floor(y / s) % 8) * 8 + (Math.floor(x / s) % 8)] + 0.5) / 64) * 255 + bias ? 1 : 0;
        return mono(dark);
      }
      case 'halftone':
      case 'lines': {
        var cell = Math.max(3, fx.cell || 10) * rel;
        var an = ((fx.angle == null ? 45 : fx.angle) * Math.PI) / 180;
        var oc = canvas(W, H), hg = oc.getContext('2d');
        if (paper) { hg.fillStyle = 'rgb(' + paper.join(',') + ')'; hg.fillRect(0, 0, W, H); }
        hg.fillStyle = 'rgb(' + ink.join(',') + ')';
        var cos = Math.cos(an), sin = Math.sin(an), R = Math.hypot(W, H);
        for (var v2 = -R; v2 < R; v2 += cell)
          for (var u = -R; u < R; u += cell) {
            var cx = W / 2 + u * cos - v2 * sin, cy = H / 2 + u * sin + v2 * cos;
            if (cx < -cell || cy < -cell || cx > W + cell || cy > H + cell) continue;
            var sx = Math.min(W - 1, Math.max(0, Math.round(cx))), sy = Math.min(H - 1, Math.max(0, Math.round(cy)));
            var dk = (255 - L[sy * W + sx]) / 255;
            if (dk < 0.03) continue;
            if (mode === 'halftone') { hg.beginPath(); hg.arc(cx, cy, (cell / 2) * Math.sqrt(dk) * 1.25, 0, Math.PI * 2); hg.fill(); }
            else { hg.save(); hg.translate(cx, cy); hg.rotate(an); hg.fillRect(-cell / 2 - 0.5, (-cell / 2) * dk, cell + 1, cell * dk); hg.restore(); }
          }
        return oc;
      }
      case 'xerox': {
        var noise = (fx.noise == null ? 35 : fx.noise) / 100;
        t = fx.thresh == null ? 120 : fx.thresh;
        var seed = 7;
        var rnd = function () { return (seed = (seed * 16807) % 2147483647) / 2147483647; };
        var t2 = canvas(W, H), tg = t2.getContext('2d');
        var tmp = tg.createImageData(W, H);
        for (i = 0; i < N; i++) { tmp.data[i * 4] = tmp.data[i * 4 + 1] = tmp.data[i * 4 + 2] = L[i]; tmp.data[i * 4 + 3] = 255; }
        tg.putImageData(tmp, 0, 0);
        var bc = canvas(W, H), bg = bc.getContext('2d', { willReadFrequently: true });
        bg.filter = 'blur(' + Math.max(0.6, W / 900) + 'px)';
        bg.drawImage(t2, 0, 0);
        var Lb = bg.getImageData(0, 0, W, H).data;
        var streak = new Float32Array(W);
        for (x = 0; x < W; x++) streak[x] = rnd() < 0.004 ? 40 + rnd() * 50 : 0;
        for (x = 1; x < W; x++) if (!streak[x] && streak[x - 1] && rnd() < 0.7) streak[x] = streak[x - 1] * 0.8;
        dark = new Uint8Array(N);
        for (y = 0; y < H; y++) for (x = 0; x < W; x++) { var p = y * W + x; dark[p] = Lb[p * 4] + (rnd() - 0.5) * 140 * noise - streak[x] * noise < t ? 1 : 0; }
        var specks = Math.round((N / 9000) * noise);
        for (var sp = 0; sp < specks; sp++) {
          var px = Math.floor(rnd() * W), py = Math.floor(rnd() * H), r = 1 + Math.floor(rnd() * 2.5);
          for (var y2 = py - r; y2 <= py + r; y2++) for (var x2 = px - r; x2 <= px + r; x2++) if (x2 >= 0 && y2 >= 0 && x2 < W && y2 < H && (x2 - px) * (x2 - px) + (y2 - py) * (y2 - py) <= r * r) dark[y2 * W + x2] = 1;
        }
        return mono(dark);
      }
      default:
        if (fx.invert) for (i = 0; i < N; i++) { d[i * 4] = 255 - d[i * 4]; d[i * 4 + 1] = 255 - d[i * 4 + 1]; d[i * 4 + 2] = 255 - d[i * 4 + 2]; }
        g.putImageData(im, 0, 0);
        return c;
    }
  }

  function toUrl(c, format) {
    if (format === 'auto') {
      var px = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      var alpha = false;
      for (var i = 3; i < px.length; i += 4 * 5) if (px[i] < 250) { alpha = true; break; }
      if (!alpha) return c.toDataURL('image/jpeg', 0.9);
    }
    return c.toDataURL('image/png');
  }

  var cache = new Map();
  function apply(src, fx, opt) {
    opt = opt || {};
    var key = hash(src) + JSON.stringify(fx) + (opt.max || WORK) + (opt.format || 'png');
    var p = cache.get(key);
    if (!p) {
      p = loadImg(src).then(function (img) { return toUrl(render(img, fx || { mode: 'none' }, opt.max || WORK), opt.format); });
      cache.set(key, p);
      p.catch(function () { cache.delete(key); });
      if (cache.size > 40) cache.delete(cache.keys().next().value);
    }
    return p;
  }

  // ---------------------------------------------------------------- Seitenleiste
  var CSS = [
    '.agbf{position:fixed;z-index:2147483000;box-sizing:border-box;width:280px;max-height:calc(100vh - 24px);overflow:auto;background:var(--agbf-bg);color:var(--agbf-fg);font:12px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;border:1px solid var(--agbf-line);border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:8px 10px 10px}',
    '.agbf.agbf-docked{border-radius:0;box-shadow:none;border-width:0 0 0 1px}',
    '.agbf{--agbf-bg:#fff;--agbf-fg:#1f2328;--agbf-muted:#667;--agbf-line:#d6d9de;--agbf-on:#0b6b60;--agbf-onbg:#e6f2f0}',
    '.agbf.agbf-dark{--agbf-bg:#22262b;--agbf-fg:#e8eaed;--agbf-muted:#9aa0a6;--agbf-line:#3c4248;--agbf-on:#5fd3c4;--agbf-onbg:#1e3a37}',
    '.agbf *{box-sizing:border-box}',
    '.agbf-head{display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px;margin-bottom:6px}',
    '.agbf-head span{flex:1}',
    '.agbf button{font:inherit;color:inherit;background:var(--agbf-bg);border:1px solid var(--agbf-line);border-radius:6px;padding:3px 6px;cursor:pointer}',
    '.agbf button:disabled{opacity:.45;cursor:default}',
    '.agbf button.agbf-on{background:var(--agbf-onbg);border-color:var(--agbf-on);color:var(--agbf-on);font-weight:600}',
    '.agbf-x{border:0!important;font-size:16px!important;line-height:1;padding:0 4px!important}',
    '.agbf-prev{position:relative;background:repeating-conic-gradient(#ddd 0 25%,#fff 0 50%) 0 0/14px 14px;border-radius:6px;overflow:hidden;line-height:0;touch-action:none}',
    '.agbf-prev img{width:100%;height:auto;display:block}',
    '.agbf-prev canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}',
    '.agbf-prev.agbf-paint{cursor:crosshair}',
    '.agbf-busy{position:absolute;right:6px;bottom:6px;background:rgba(0,0,0,.6);color:#fff;border-radius:4px;padding:2px 6px;line-height:1.3;font-size:11px}',
    '.agbf-row{display:flex;gap:4px;margin-top:5px}',
    '.agbf-row button{flex:1}',
    '.agbf-sec{border-top:1px solid var(--agbf-line);margin-top:8px;padding-top:4px}',
    '.agbf-sechead{display:flex;align-items:center}',
    '.agbf-sechead button{border:0;background:none;padding:2px 0;font-weight:600;text-align:left}',
    '.agbf-sechead button:first-child{flex:1}',
    '.agbf-body{display:flex;flex-direction:column;gap:3px;padding-top:3px}',
    '.agbf-sl{display:grid;grid-template-columns:82px 1fr 40px;gap:4px;align-items:center}',
    '.agbf-sl input{width:100%;margin:0}',
    '.agbf-sl em{font-style:normal;text-align:right;color:var(--agbf-muted);font-variant-numeric:tabular-nums}',
    '.agbf-chips{display:flex;flex-wrap:wrap;gap:3px}',
    '.agbf-chips button{flex:1 1 auto}',
    '.agbf-hint{color:var(--agbf-muted);margin:2px 0}',
    '.agbf-check{display:flex;gap:5px;align-items:center}',
    '.agbf-foot{display:flex;gap:6px;margin-top:10px}',
    '.agbf-foot button{flex:1;padding:5px 6px}',
    '.agbf-foot .agbf-ok{background:var(--agbf-on);border-color:var(--agbf-on);color:#fff;font-weight:600}',
  ].join('\n');
  function injectCss() {
    if (document.getElementById('agbf-css')) return;
    var s = document.createElement('style');
    s.id = 'agbf-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'on') for (var ev in attrs.on) e.addEventListener(ev, attrs.on[ev]);
      else if (k === 'text') e.textContent = attrs[k];
      else if (k === 'cls') e.className = attrs[k];
      else if (attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }

  var current = null;
  function open(opt) {
    if (current) current.close(null);
    injectCss();
    return new Promise(function (resolve) {
      var src = opt.src;
      var fx = Object.assign({ mode: 'none' }, opt.fx || {});
      if (fx.mode === 'trace') fx.mode = 'none';
      var open = { ton: true, verlauf: false, wedeln: false, schaerfe: false, filter: true };
      var brush = null, size = 8, force = 30, lens = [], before = false, url = null, busy = false, timer = 0, seq = 0;
      var box = el('div', { cls: 'agbf' + (opt.theme === 'dark' ? ' agbf-dark' : '') });
      var img = el('img', { alt: '', draggable: 'false', src: src });
      var ov = el('canvas');
      var busyEl = el('span', { cls: 'agbf-busy', text: 'rechnet …' });
      var prev = el('div', { cls: 'agbf-prev' }, [img, ov]);
      var body = el('div');
      var stroke = null;

      function set(p) {
        for (var k in p) { if (p[k] === undefined) delete fx[k]; else fx[k] = p[k]; }
        build();
        compute();
      }
      function compute() {
        clearTimeout(timer);
        var my = ++seq;
        if (!active(fx)) { url = null; show(); if (opt.preview) opt.preview(null); return; }
        busy = true; show();
        timer = setTimeout(function () {
          apply(src, fx).then(function (u) {
            if (my !== seq) return;
            url = u; busy = false; show();
            if (opt.preview) opt.preview(u);
          }, function () { if (my === seq) { busy = false; show(); } });
        }, 120);
      }
      function show() {
        img.src = before || !url ? src : url;
        if (busy && !busyEl.parentNode) prev.appendChild(busyEl);
        if (!busy && busyEl.parentNode) busyEl.remove();
      }

      // Abwedeln/Nachbelichten auf der Vorschau
      function pos(e) { var r = prev.getBoundingClientRect(); return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height, r: r }; }
      function r3(v) { return Math.round(v * 1000) / 1000; }
      function dot(u, v) {
        var w = prev.clientWidth, hh = prev.clientHeight;
        if (ov.width !== w || ov.height !== hh) { ov.width = w; ov.height = hh; }
        var g = ov.getContext('2d'), rr = (size / 100) * Math.max(w, hh);
        var gr = g.createRadialGradient(u * w, v * hh, 0, u * w, v * hh, rr);
        gr.addColorStop(0, brush === 'dodge' ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(u * w - rr, v * hh - rr, 2 * rr, 2 * rr);
      }
      prev.addEventListener('pointerdown', function (e) {
        if (!brush) return;
        prev.setPointerCapture(e.pointerId);
        var q = pos(e);
        stroke = [r3(q.u), r3(q.v), r3(size / 100), r3(((brush === 'dodge' ? 1 : -1) * force) / 100)];
        dot(q.u, q.v);
      });
      prev.addEventListener('pointermove', function (e) {
        if (!brush || !stroke) return;
        var q = pos(e), lu = stroke[stroke.length - 4], lv = stroke[stroke.length - 3];
        if (Math.hypot((q.u - lu) * q.r.width, (q.v - lv) * q.r.height) < ((size / 100) * Math.max(q.r.width, q.r.height)) / 3) return;
        stroke.push(r3(q.u), r3(q.v), r3(size / 100), stroke[3]);
        dot(q.u, q.v);
      });
      function upStroke() {
        var s = stroke;
        stroke = null;
        if (!s) return;
        var k = s.length / 4 > 1 ? 0.45 : 1;
        for (var i = 3; i < s.length; i += 4) s[i] = r3(s[i] * k);
        lens.push(s.length);
        set({ dabs: (fx.dabs || []).concat(s) });
        setTimeout(function () { ov.getContext('2d').clearRect(0, 0, ov.width, ov.height); }, 400);
      }
      prev.addEventListener('pointerup', upStroke);
      prev.addEventListener('pointercancel', upStroke);

      function slider(label, value, min, max, step, on, fmt) {
        var out = el('em', { text: fmt ? fmt(value) : String(value) });
        var inp = el('input', { type: 'range', min: min, max: max, step: step, value: value });
        inp.addEventListener('input', function () { out.textContent = fmt ? fmt(+inp.value) : inp.value; });
        inp.addEventListener('change', function () { on(+inp.value); });
        return el('label', { cls: 'agbf-sl' }, [el('span', { text: label }), inp, out]);
      }
      function check(label, value, on) {
        var c = el('input', { type: 'checkbox' });
        c.checked = !!value;
        c.addEventListener('change', function () { on(c.checked); });
        return el('label', { cls: 'agbf-check' }, [c, label]);
      }
      function btn(label, on, isOn, title, dis) { return el('button', { type: 'button', cls: isOn ? 'agbf-on' : '', title: title, disabled: dis, on: { click: on } }, [label]); }
      function sec(key, title, reset, kids) {
        var head = el('div', { cls: 'agbf-sechead' }, [
          el('button', { type: 'button', 'aria-expanded': String(open[key]), on: { click: function () { open[key] = !open[key]; build(); } } }, [(open[key] ? '▾ ' : '▸ ') + title]),
          reset ? el('button', { type: 'button', title: 'Zurücksetzen', on: { click: reset } }, ['↺']) : null,
        ]);
        return el('div', { cls: 'agbf-sec' }, [head, open[key] ? el('div', { cls: 'agbf-body' }, kids) : null]);
      }
      function pct(v) { return Math.round(v) + ' %'; }
      function pick(k) {
        var fresh = !fx.mode || fx.mode === 'none' || fx.mode === 'gray';
        set({ mode: k, ink: fx.ink || (k === 'gray' ? undefined : '#111111'), paper: fresh && k !== 'gray' ? fx.paper || opt.paper : fx.paper });
      }

      function build() {
        var m = fx.mode || 'none', dabs = fx.dabs || [], g = groupOf(m), kids = [];
        body.textContent = '';
        body.appendChild(sec('ton', 'Tonwerte', fx.bright || fx.contrast || fx.grad ? function () { set({ bright: undefined, contrast: undefined, grad: undefined }); } : null, [
          slider('Helligkeit', fx.bright || 0, -80, 150, 5, function (v) { set({ bright: v || undefined }); }, sg),
          slider('Kontrast', fx.contrast || 0, -80, 200, 5, function (v) { set({ contrast: v || undefined }); }, sg),
          slider('Gradation', fx.grad || 0, -100, 100, 5, function (v) { set({ grad: v || undefined }); }, sg),
        ]));
        body.appendChild(sec('verlauf', 'Helligkeitsverlauf', fx.flat || fx.ramp ? function () { set({ flat: undefined, ramp: undefined, rampA: undefined }); } : null, [
          slider('Schatten weg', fx.flat || 0, 0, 100, 5, function (v) { set({ flat: v || undefined }); }, pct),
          slider('Verlauf', fx.ramp || 0, -100, 100, 5, function (v) { set({ ramp: v || undefined }); }, sg),
          fx.ramp ? slider('Richtung', fx.rampA || 0, 0, 345, 15, function (v) { set({ rampA: v || undefined }); }, function (v) { return v + '°'; }) : null,
        ]));
        body.appendChild(sec('wedeln', 'Abwedeln und Nachbelichten', dabs.length ? function () { set({ dabs: undefined }); lens = []; } : null, [
          el('div', { cls: 'agbf-row' }, [
            btn('Abwedeln', function () { brush = brush === 'dodge' ? null : 'dodge'; prev.classList.toggle('agbf-paint', !!brush); build(); }, brush === 'dodge', 'Mit dem Pinsel auf der Vorschau aufhellen'),
            btn('Nachbelichten', function () { brush = brush === 'burn' ? null : 'burn'; prev.classList.toggle('agbf-paint', !!brush); build(); }, brush === 'burn', 'Mit dem Pinsel auf der Vorschau abdunkeln'),
          ]),
          slider('Pinsel', size, 2, 40, 1, function (v) { size = v; }, pct),
          slider('Stärke', force, 5, 100, 5, function (v) { force = v; }, pct),
          el('div', { cls: 'agbf-row' }, [btn('Letzten Strich weg', function () { var n = lens.pop() || 0; var rest = dabs.slice(0, Math.max(0, dabs.length - n)); set({ dabs: rest.length ? rest : undefined }); }, false, 'Letzten Strich zurücknehmen', !dabs.length || !lens.length)]),
        ]));
        body.appendChild(sec('schaerfe', 'Schärfe', fx.blur || fx.sharp ? function () { set({ blur: undefined, sharp: undefined }); } : null, [
          slider('Weichzeichnen', fx.blur || 0, 0, 20, 0.5, function (v) { set({ blur: v || undefined }); }),
          slider('Schärfen', fx.sharp || 0, 0, 200, 10, function (v) { set({ sharp: v || undefined }); }, pct),
        ]));
        kids.push(el('div', { cls: 'agbf-chips' }, [btn('Ohne', function () { set({ mode: 'none' }); }, m === 'none')].concat(GROUPS.map(function (gr) {
          return btn(gr.label, function () { if (groupOf(m) !== gr) pick(gr.modes[0][0]); }, g === gr);
        }))));
        if (g && g.modes.length > 1) kids.push(el('div', { cls: 'agbf-chips' }, g.modes.map(function (md) { return btn(md[1], function () { pick(md[0]); }, m === md[0], LABEL[md[0]][1]); })));
        if (m !== 'none' && LABEL[m]) kids.push(el('p', { cls: 'agbf-hint', text: LABEL[m][1] }));
        if (m === 'poster') kids.push(slider('Stufen', fx.levels || 4, 2, 12, 1, function (v) { set({ levels: v }); }));
        if (m === 'threshold' || m === 'fs' || m === 'atkinson' || m === 'bayer' || m === 'xerox') kids.push(slider(m === 'bayer' ? 'Helligkeit' : 'Schwelle', fx.thresh == null ? (m === 'xerox' ? 120 : 128) : fx.thresh, 1, 254, 1, function (v) { set({ thresh: v }); }));
        if (m === 'fs' || m === 'atkinson') kids.push(slider('Rastergröße', fx.cell || 1, 1, 12, 1, function (v) { set({ cell: v === 1 ? undefined : v }); }, function (v) { return v === 1 ? 'fein' : v + ' px'; }));
        if (m === 'bayer') kids.push(slider('Rastergröße', fx.cell || 2, 1, 24, 1, function (v) { set({ cell: v }); }, function (v) { return v + ' px'; }));
        if (m === 'halftone' || m === 'lines') {
          kids.push(slider('Rastergröße', fx.cell || 10, 3, 80, 1, function (v) { set({ cell: v }); }, function (v) { return v + ' px'; }));
          kids.push(slider('Winkel', fx.angle == null ? 45 : fx.angle, 0, 180, 5, function (v) { set({ angle: v }); }, function (v) { return v + '°'; }));
        }
        if (m === 'xerox') kids.push(slider('Körnung', fx.noise == null ? 35 : fx.noise, 0, 100, 5, function (v) { set({ noise: v }); }, pct));
        if (m !== 'none' && m !== 'gray' && !(m === 'poster' && fx.color)) {
          var inkIn = el('input', { type: 'color', value: fx.ink || '#111111' });
          inkIn.addEventListener('change', function () { set({ ink: inkIn.value }); });
          var paperIn = el('input', { type: 'color', value: fx.paper || '#ffffff', disabled: !fx.paper });
          paperIn.addEventListener('change', function () { set({ paper: paperIn.value }); });
          kids.push(el('label', { cls: 'agbf-check' }, ['Druckfarbe ', inkIn]));
          kids.push(el('label', { cls: 'agbf-check' }, [check('Papier deckend', !!fx.paper, function (v) { set({ paper: v ? '#ffffff' : undefined }); }), paperIn]));
        }
        kids.push(check('Invertieren', fx.invert, function (v) { set({ invert: v || undefined }); }));
        if (m === 'poster') kids.push(check('Farbig (je Farbkanal)', fx.color, function (v) { set({ color: v || undefined }); }));
        body.appendChild(sec('filter', 'Filter', m !== 'none' ? function () { set({ mode: 'none' }); } : null, kids));
      }

      var beforeBtn = el('button', { type: 'button', title: 'Gedrückt halten: Original zeigen' }, ['Vorher']);
      beforeBtn.addEventListener('pointerdown', function () { before = true; show(); });
      ['pointerup', 'pointerleave'].forEach(function (ev) { beforeBtn.addEventListener(ev, function () { before = false; show(); }); });
      var resetAll = btn('Alles zurück', function () { fx = { mode: 'none' }; lens = []; build(); compute(); }, false, 'Alle Einstellungen zurücksetzen');
      var ok = el('button', { type: 'button', cls: 'agbf-ok', on: { click: function () { finish(true); } } }, ['Übernehmen']);
      var cancel = el('button', { type: 'button', on: { click: function () { finish(false); } } }, ['Abbrechen']);
      box.appendChild(el('div', { cls: 'agbf-head' }, [el('span', { text: opt.title || 'Bildfilter' }), el('button', { type: 'button', cls: 'agbf-x', title: 'Schließen ohne Übernehmen (Esc)', on: { click: function () { finish(false); } } }, ['×'])]));
      box.appendChild(prev);
      box.appendChild(el('div', { cls: 'agbf-row' }, [beforeBtn, resetAll]));
      box.appendChild(body);
      box.appendChild(el('div', { cls: 'agbf-foot' }, [cancel, ok]));
      document.body.appendChild(box);

      var raf = 0;
      function place() {
        var r = typeof opt.side === 'function' ? opt.side() : null;
        if (r && r.width > 160) {
          box.classList.add('agbf-docked');
          box.style.left = r.left + 'px';
          box.style.top = r.top + 'px';
          box.style.width = r.width + 'px';
          box.style.height = r.height + 'px';
          box.style.maxHeight = r.height + 'px';
          box.style.right = '';
        } else {
          box.classList.remove('agbf-docked');
          box.style.left = '';
          box.style.right = '12px';
          box.style.top = '12px';
          box.style.width = '';
          box.style.height = '';
          box.style.maxHeight = '';
        }
        raf = requestAnimationFrame(place);
      }
      place();
      function onKey(e) { if (e.key === 'Escape') finish(false); }
      document.addEventListener('keydown', onKey);

      var done = false;
      function close(result) {
        if (done) return;
        done = true;
        cancelAnimationFrame(raf);
        clearTimeout(timer);
        document.removeEventListener('keydown', onKey);
        box.remove();
        if (current === api) current = null;
        resolve(result);
      }
      function finish(take) {
        if (!take) { if (opt.preview) opt.preview(null); return close(null); }
        ok.disabled = true;
        ok.textContent = 'rechnet …';
        var clean = {};
        for (var k in fx) if (fx[k] !== undefined) clean[k] = fx[k];
        if (!active(clean)) return close({ fx: { mode: 'none' }, src: src });
        apply(src, clean, { max: opt.max || 2400, format: opt.format || 'png' }).then(function (u) { close({ fx: clean, src: u }); }, function () { close(null); });
      }
      var api = { close: close };
      current = api;
      build();
      compute();
    });
  }

  // Synchron für Rechenketten, die schon ein Canvas haben (Pinnwand): gleiche Größe wie die Quelle, wenn max fehlt
  function renderSync(source, fx, max) { return render(source, fx || { mode: 'none' }, max); }

  root.AgBildfilter = { version: '1.0.0', apply: apply, render: renderSync, active: active, describe: describe, open: open, groups: GROUPS, labels: LABEL };
})(typeof window !== 'undefined' ? window : this);
