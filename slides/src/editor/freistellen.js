/*! Freistell-Kern 1.0.0 – gemeinsames Freistellen für Collegare, Bento und Pinnwand
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Jo (lasjoh-toho) und die Collegare-Mitwirkenden
 *
 * Eine Datei ohne Framework und ohne Build-Schritt. Die einzige Quelle liegt in Collegare
 * (client/public/freistellen/freistellen.js); scripts/freistellen-verteilen.sh kopiert sie nach Bento und in die
 * Pinnwand. Nur hier ändern, dann verteilen.
 *
 * Wunsch Jo (26. Dezember 2026): Freistellen direkt im jeweiligen Programm, auf dem Bild vor dem echten Hintergrund,
 * mit einem Kontrollrahmen, der das Ergebnis vor einer wählbaren Kontrastfarbe zeigt (ganz oder als Lupe). Für
 * kleine Bilder lässt sich in ein großes Fenster wechseln, das ein Abbild der Umgebung zeigt. Werkzeuge aus den drei
 * früheren Umsetzungen (Collegare, Bento, Pinnwand) zusammengeführt: Zauberstab (Ziehen ändert die Toleranz),
 * Farbbereich, Pinsel, Rechteck, Ellipse, „Automatisch vom Rand“, Entfernen/Zurückholen, Umkehren, weiche Kante,
 * Kante verschieben, Rückgängig, leere Ränder abschneiden.
 *
 *   AgFreistellen.open(opt) → Promise<Ergebnis | null>
 *     src       Bildadresse (gleiche Herkunft oder data:/blob:)
 *     target    das Element, das das Bild im Programm zeigt (img oder Rahmen), oder eine Funktion, die es liefert
 *               (für Programme, die neu zeichnen). Damit wird direkt darauf
 *               freigestellt; das Element ist solange unsichtbar, die Arbeitsfläche liegt genau darüber.
 *     page      wovon ein Abbild für das große Fenster gemacht wird (Standard: pageOf(target))
 *     mask      vorhandene Maske (weiß/deckend = sichtbar), gleicher Ausschnitt wie das Bild
 *     crop      {x,y,w,h} als Anteile 0..1, wenn nur ein Ausschnitt des Bildes gezeigt wird (Bento)
 *     backdrop  { src: Adresse oder Canvas, x, y, w, h }: fertiges Abbild der Umgebung fürs Fenster (ohne target)
 *     trim      Vorgabe für „Leere Ränder abschneiden“ (Standard true); false blendet den Schalter aus
 *     title, theme ('light' | 'dark')
 *   Ergebnis: { src (PNG, freigestellt), ar (Höhe/Breite), mask (PNG, weiß = sichtbar, ganzer Ausschnitt),
 *              trim {x,y,w,h} Anteile des Ausschnitts, der übrig blieb, changed }
 *
 *   AgFreistellen.backdropFrom(target, page, { hide?, scale? }) → Promise<backdrop | null>
 *     Abbild von page, in dem target unsichtbar ist, und wo target darin liegt.
 */
(function (root) {
  'use strict';
  if (root.AgFreistellen && root.AgFreistellen.version >= '1.0.0') return;

  var MAX = 1600; // längste Seite der Arbeitskopie
  var OUT_MAX = 4096; // längste Seite des Ergebnisses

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
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'style') e.style.cssText = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /** zusammenhängende (oder mit global=true: alle) ähnlichen Bildpunkte ab den Startpunkten */
  function flood(d, W, H, seeds, tol, ref, global) {
    var hit = new Uint8Array(W * H);
    var t2 = tol * tol * 3;
    var cr, cg, cb;
    if (ref) { cr = ref[0]; cg = ref[1]; cb = ref[2]; } else {
      var r = 0, g = 0, b = 0, n = Math.max(1, seeds.length);
      for (var s = 0; s < seeds.length; s++) { var q = seeds[s] * 4; r += d[q]; g += d[q + 1]; b += d[q + 2]; }
      cr = r / n; cg = g / n; cb = b / n;
    }
    function near(p) {
      var i = p * 4, dr = d[i] - cr, dg = d[i + 1] - cg, db = d[i + 2] - cb;
      return dr * dr + dg * dg + db * db <= t2;
    }
    if (global) { for (var p0 = 0; p0 < W * H; p0++) if (near(p0)) hit[p0] = 1; return hit; }
    var stack = [];
    seeds.forEach(function (p) { if (!hit[p] && near(p)) { hit[p] = 1; stack.push(p); } });
    while (stack.length) {
      var p = stack.pop(), x = p % W;
      if (x > 0 && !hit[p - 1] && near(p - 1)) { hit[p - 1] = 1; stack.push(p - 1); }
      if (x < W - 1 && !hit[p + 1] && near(p + 1)) { hit[p + 1] = 1; stack.push(p + 1); }
      if (p >= W && !hit[p - W] && near(p - W)) { hit[p - W] = 1; stack.push(p - W); }
      if (p < W * (H - 1) && !hit[p + W] && near(p + W)) { hit[p + W] = 1; stack.push(p + W); }
    }
    return hit;
  }

  /** Alpha (eine Zahl je Bildpunkt) über die Leinwand weichzeichnen */
  function blurAlpha(a, W, H, px) {
    var c = canvas(W, H), g = c.getContext('2d'), im = g.createImageData(W, H);
    for (var i = 0; i < W * H; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = a[i]; im.data[i * 4 + 3] = 255; }
    g.putImageData(im, 0, 0);
    var o = canvas(W, H), og = o.getContext('2d');
    og.filter = 'blur(' + px + 'px)';
    og.drawImage(c, 0, 0);
    var r = og.getImageData(0, 0, W, H).data, out = new Uint8ClampedArray(W * H);
    for (var j = 0; j < W * H; j++) out[j] = r[j * 4];
    return out;
  }
  /** fertiges Alpha: erst Kante verschieben (Weichzeichnen + Schwelle), dann weiche Kante */
  function finalAlpha(a, W, H, expand, feather) {
    var m = a;
    if (expand) {
      var b = blurAlpha(m, W, H, Math.abs(expand)), th = expand > 0 ? 20 : 235;
      m = new Uint8ClampedArray(W * H);
      for (var i = 0; i < W * H; i++) m[i] = b[i] >= th ? 255 : 0;
    }
    if (feather) m = blurAlpha(m, W, H, feather);
    return m;
  }
  function alphaCanvas(a, W, H, white) {
    var c = canvas(W, H), g = c.getContext('2d'), im = g.createImageData(W, H);
    for (var i = 0; i < W * H; i++) { var v = a[i]; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = white ? v : 255; im.data[i * 4 + 3] = v; }
    g.putImageData(im, 0, 0);
    return c;
  }

  // ---------------------------------------------------------------- Aussehen
  var CSS = [
    '.agf-shell{position:fixed;inset:0;z-index:2147483000;font:13px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;--f:#1d1d1f;--m:#6b6b70;--l:#d9d9de;--e:#fff;--s:#f1f1f4;--a:#2b579a;color:var(--f)}',
    '.agf-dark{--f:#ececef;--m:#a0a0a8;--l:#3a3a40;--e:#232327;--s:#1a1a1d;--a:#8fb0dc}',
    '.agf-catch{position:absolute;inset:0}',
    '.agf-in-win .agf-catch{background:rgba(0,0,0,.5)}',
    '.agf-in-place .agf-catch{background:transparent;cursor:not-allowed}',
    '.agf-box{position:absolute;background:var(--e);border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;overflow:hidden}',
    '.agf-in-win .agf-box{inset:18px;max-width:1500px;margin:0 auto}',
    '.agf-in-place .agf-box{top:8px;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 16px)}',
    '.agf-in-place .agf-stage,.agf-in-place .agf-only-win,.agf-in-win .agf-only-place{display:none!important}',
    '.agf-inline{display:inline-flex;align-items:center;gap:8px}',
    '.agf-work{position:absolute}',
    '.agf-clip{position:fixed;overflow:hidden;box-shadow:0 0 0 1px rgba(0,120,255,.9),0 0 0 3px rgba(255,255,255,.6)}',
    '.agf-work canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}',
    '.agf-chk{position:fixed;right:16px;bottom:16px;width:280px;background:var(--e);border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.35);overflow:hidden;resize:both;min-width:180px;min-height:150px;display:flex;flex-direction:column}',
    '.agf-chk-head{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--l);cursor:move;user-select:none;font-weight:600}',
    '.agf-chk-head .agf-b{padding:2px 8px;font-weight:400}',
    '.agf-x{border:0!important;font-size:16px;line-height:1}',
    '.agf-chk-view{flex:1;min-height:120px;height:200px;position:relative}',
    '.agf-chk-view canvas{position:absolute;inset:0;width:100%;height:100%}',
    '.agf-chk-sw{display:flex;gap:6px;padding:6px 8px;border-top:1px solid var(--l)}',
    '.agf-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--l)}',
    '.agf-bar2{font-size:12.5px;gap:14px}',
    '.agf-bar strong{font-size:14px;margin-right:6px}',
    '.agf-grow{flex:1}',
    '.agf-seg{display:inline-flex;border:1px solid var(--l);border-radius:7px;overflow:hidden}',
    '.agf-seg .agf-b{border:0;border-radius:0}.agf-seg .agf-b+.agf-b{border-left:1px solid var(--l)}',
    '.agf-b{font:inherit;color:inherit;background:var(--e);border:1px solid var(--l);border-radius:7px;padding:4px 10px;cursor:pointer;white-space:nowrap}',
    '.agf-b:hover:not(:disabled){background:var(--s)}.agf-b:disabled{opacity:.45;cursor:default}',
    '.agf-b.agf-on{background:var(--a);color:#fff}.agf-dark .agf-b.agf-on{color:#111}',
    '.agf-b.agf-pri{background:var(--a);color:#fff;border-color:var(--a)}.agf-dark .agf-b.agf-pri{color:#111}',
    '.agf-bar2 label{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}',
    '.agf-bar2 label span{min-width:22px;color:var(--m);font-variant-numeric:tabular-nums}',
    '.agf-bar2 input[type=range]{width:90px}',
    '.agf-mut{color:var(--m)}',
    '.agf-sw{width:22px;height:22px;border-radius:5px;border:1px solid var(--l);cursor:pointer;padding:0;position:relative;overflow:hidden}',
    '.agf-sw.agf-on{outline:2px solid var(--a);outline-offset:1px}',
    '.agf-sw input{position:absolute;inset:-6px;width:40px;height:40px;opacity:0;cursor:pointer}',
    '.agf-sw-real{width:auto;padding:0 8px;font:inherit;font-size:12px;color:inherit;background:var(--e)}',
    '.agf-check,.agf-sw-check{background-color:#fff;background-image:linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%);background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0}',
    '.agf-sw-check{background-size:10px 10px;background-position:0 0,0 5px,5px -5px,-5px 0}',
    '.agf-stage{flex:1;min-height:0;overflow:auto;display:flex;padding:16px;background:var(--s)}',
    '.agf-view{position:relative;margin:auto;box-shadow:0 2px 12px rgba(0,0,0,.2);touch-action:none;flex:none}',
    '.agf-view>canvas{display:block;position:absolute}',
    '.agf-frame{position:absolute;outline:1px dashed rgba(0,120,255,.8);pointer-events:none}',
    '.agf-mark{position:absolute;border:1.5px dashed #e11;background:rgba(255,0,0,.12);pointer-events:none}',
    '.agf-round{border-radius:50%}',
    '.agf-brush{position:absolute;border:1.5px solid #fff;outline:1px solid #000;border-radius:50%;pointer-events:none}',
    '.agf-err{color:#c62828;padding:6px 12px}',
    '.agf-wait{margin:auto;color:var(--m)}',
  ].join('\n');
  function ensureCss() {
    if (document.getElementById('agf-css')) return;
    document.head.appendChild(h('style', { id: 'agf-css' }, [CSS]));
  }
  function isDark(opt) {
    if (opt.theme === 'dark') return true;
    if (opt.theme === 'light') return false;
    var de = document.documentElement;
    if (de.dataset.theme === 'dark' || de.classList.contains('dark') || de.classList.contains('night')) return true;
    if (de.dataset.theme === 'light' || de.classList.contains('pw-light')) return false;
    return !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  // ---------------------------------------------------------------- Fenster
  var CONTRASTS = [['check', 'Schachbrett'], ['#ffffff', 'Weiß'], ['#111111', 'Schwarz'], ['#19c35a', 'Grün'], ['#e0218a', 'Magenta']];
  var TOOLS = [
    ['wand', 'Zauberstab', 'Klick in eine Fläche: alles Zusammenhängende in ähnlicher Farbe. Beim Klicken nach rechts/unten ziehen vergrößert die Toleranz, nach links/oben verkleinert sie.'],
    ['range', 'Farbbereich', 'Klick auf eine Farbe: alle ähnlichen Farben im ganzen Bild, auch nicht zusammenhängende'],
    ['brush', 'Pinsel', 'Malen: entfernt oder holt zurück, je nach Wahl daneben'],
    ['box', 'Rechteck', 'Rechteck ziehen. Mit Alt bleibt nur das Innere, Umschalt macht ein Quadrat'],
    ['ellipse', 'Ellipse', 'Ellipse ziehen. Mit Alt bleibt nur das Innere, Umschalt macht einen Kreis'],
  ];
  var BG_KEY = 'ag-freistellen-hintergrund';
  var CHECK_KEY = 'ag-freistellen-kontrolle';

  function open(opt) {
    opt = opt || {};
    ensureCss();
    return new Promise(function (resolve) {
      var st = {
        tool: 'wand', restore: false, tol: 30, brush: 30, feather: 1, expand: 0, trim: opt.trim !== false,
        bg: 'check', zoom: 1, W: 0, H: 0, color: null, alpha: null, orig: null, undo: [], changed: false,
        mark: null, drag: null, cursor: null, sx: 0, sy: 0, sw: 0, sh: 0,
        mode: opt.target ? 'place' : 'window', // place = direkt auf dem Bild im Programm, window = eigenes Fenster
        check: 'whole', // Kontrollrahmen: whole = ganzes Bild, lupe = Stelle unter dem Zeiger vergrößert, off
      };
      try {
        var saved = localStorage.getItem(BG_KEY);
        if (saved) st.bg = saved;
        var savedCheck = localStorage.getItem(CHECK_KEY);
        if (savedCheck) st.check = savedCheck;
      } catch (e) { /* egal */ }
      if (st.bg === 'real') st.bg = 'check';
      var winBg = opt.backdrop ? 'real' : st.bg; // Hintergrund im Fenster: echt (Abbild) oder Kontrast
      var bd = null; // Abbild der Umgebung fürs Fenster: { c, x, y, w, h, vx, vy, vw, vh }
      var bdTried = false;
      var k = 1;
      // target darf auch eine Funktion sein: Programme, die neu zeichnen (Pinnwand), liefern so das aktuelle Element
      var getTarget = typeof opt.target === 'function' ? opt.target : function () { return opt.target || null; };
      var target = getTarget() || null;
      var oldVis = target ? target.style.visibility : '';
      function retarget() {
        var t = getTarget();
        if (!t || t === target || !t.isConnected) return;
        if (target) target.style.visibility = oldVis;
        target = t;
        oldVis = t.style.visibility;
        if (st.mode === 'place') t.style.visibility = 'hidden';
      }

      // --- Gerüst: Werkzeugleiste (oben), Bühne (Fenster) oder Auflage (direkt auf dem Bild), Kontrollrahmen
      var dark = isDark(opt);
      var shell = h('div', { class: 'agf-shell' + (dark ? ' agf-dark' : ''), role: 'dialog', 'aria-label': opt.title || 'Freistellen' });
      var catcher = h('div', { class: 'agf-catch' }); // hält Klicks vom Programm fern, Mausrad scrollt weiter
      var box = h('div', { class: 'agf-box' });
      shell.appendChild(catcher);
      shell.appendChild(box);
      var toolBtns = {};
      var toolSeg = h('div', { class: 'agf-seg', role: 'group', 'aria-label': 'Werkzeug' }, TOOLS.map(function (t) {
        var b = h('button', { class: 'agf-b', type: 'button', title: t[2], onclick: function () { st.tool = t[0]; st.mark = null; sync(); } }, [t[1]]);
        toolBtns[t[0]] = b;
        return b;
      }));
      var bRemove = h('button', { class: 'agf-b', type: 'button', title: 'Werkzeuge machen durchsichtig (Alt kehrt um)', onclick: function () { st.restore = false; sync(); } }, ['Entfernen']);
      var bRestore = h('button', { class: 'agf-b', type: 'button', title: 'Werkzeuge holen Entferntes zurück (Alt kehrt um)', onclick: function () { st.restore = true; sync(); } }, ['Zurückholen']);
      var bAuto = h('button', { class: 'agf-b', type: 'button', title: 'Hintergrund, der vom Rand her zusammenhängt und ähnlich aussieht, entfernen (mit der eingestellten Toleranz)', onclick: auto }, ['Automatisch vom Rand']);
      var bUndo = h('button', { class: 'agf-b', type: 'button', title: 'Rückgängig (Strg+Z)', onclick: back }, ['↶']);
      var bMode = h('button', { class: 'agf-b', type: 'button', onclick: function () { setMode(st.mode === 'place' ? 'window' : 'place'); } });
      var bCancel = h('button', { class: 'agf-b', type: 'button', onclick: function () { close(null); } }, ['Abbrechen']);
      var bApply = h('button', { class: 'agf-b agf-pri', type: 'button', onclick: apply }, ['Übernehmen']);
      box.appendChild(h('div', { class: 'agf-bar' }, [
        h('strong', {}, [opt.title || 'Freistellen']), toolSeg,
        h('div', { class: 'agf-seg', role: 'group', 'aria-label': 'Wirkung' }, [bRemove, bRestore]),
        bAuto, h('span', { class: 'agf-grow' }), bUndo, target ? bMode : null, bCancel, bApply,
      ]));

      function slider(label, hint, min, max, key, fmt, after) {
        var out = h('span', {}, [fmt(st[key])]);
        var inp = h('input', { type: 'range', min: min, max: max, value: st[key] });
        inp.addEventListener('input', function () { st[key] = +inp.value; out.textContent = fmt(st[key]); if (after) after(); });
        var l = h('label', { title: hint }, [label + ' ', inp, ' ', out]);
        l._set = function (v) { inp.value = v; out.textContent = fmt(v); };
        return l;
      }
      var id = function (v) { return String(v); };
      var lTol = slider('Toleranz', 'Wie ähnlich die Farbe sein muss (Zauberstab, Farbbereich, „Automatisch vom Rand“)', 2, 100, 'tol', id);
      var lBrush = slider('Pinsel', 'Größe des Pinsels in Bildpunkten des Bildes', 4, 200, 'brush', id);
      var previewSoon = 0;
      function laterPaint() { clearTimeout(previewSoon); previewSoon = setTimeout(paint, 120); }
      var lFeather = slider('Weiche Kante', 'Der Rand wird weich (in Bildpunkten); die Vorschau zeigt es schon', 0, 12, 'feather', id, laterPaint);
      var lExpand = slider('Kante', 'Kante nach außen (+) oder innen (−) verschieben, z. B. gegen einen hellen Saum', -6, 6, 'expand', function (v) { return v > 0 ? '+' + v : String(v); }, laterPaint);
      var bInvert = h('button', { class: 'agf-b', type: 'button', title: 'Sichtbares und Entferntes tauschen', onclick: invert }, ['Umkehren']);
      var bReset = h('button', { class: 'agf-b', type: 'button', title: 'Alles wieder sichtbar', onclick: reset }, ['Alles zeigen']);
      var cTrim = h('input', { type: 'checkbox' });
      cTrim.checked = st.trim;
      cTrim.addEventListener('change', function () { st.trim = cTrim.checked; });
      var lTrim = opt.trim === false ? null : h('label', { title: 'Durchsichtige Ränder beim Übernehmen abschneiden; das Motiv bleibt an seiner Stelle' }, [cTrim, ' Leere Ränder abschneiden']);

      // Kontrastflächen: im Fenster für die Bühne, direkt auf dem Bild für den Kontrollrahmen
      var swBtns = [];
      function swatches(withReal) {
        var row = [];
        function sw(key, label, cls, style) {
          var b = h('button', { class: 'agf-sw ' + (cls || ''), type: 'button', title: label, 'aria-label': 'Hintergrund ' + label, style: style || '', onclick: function () { setBg(key); } }, (cls || '').indexOf('agf-sw-real') >= 0 ? [label] : []);
          b._key = key;
          swBtns.push(b);
          return b;
        }
        if (withReal) row.push(sw('real', 'Echt', 'agf-sw-real agf-only-win'));
        CONTRASTS.forEach(function (c) { row.push(sw(c[0], c[1], c[0] === 'check' ? 'agf-sw-check' : '', c[0] === 'check' ? '' : 'background:' + c[0])); });
        var custom = h('input', { type: 'color', value: '#3366cc', title: 'Eigene Farbe' });
        var swCustom = h('button', { class: 'agf-sw', type: 'button', title: 'Eigene Farbe wählen', 'aria-label': 'Eigene Hintergrundfarbe', style: 'background:conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' }, [custom]);
        swCustom._key = 'custom';
        swBtns.push(swCustom);
        custom.addEventListener('input', function () { setBg(custom.value); });
        row.push(swCustom);
        return row;
      }
      var bZoomOut = h('button', { class: 'agf-b', type: 'button', title: 'Kleiner (Strg + Mausrad)', onclick: function () { zoom(1 / 1.25); } }, ['−']);
      var bZoomFit = h('button', { class: 'agf-b', type: 'button', title: 'Einpassen', onclick: function () { st.zoom = 1; layout(); } }, ['Einpassen']);
      var bZoomIn = h('button', { class: 'agf-b', type: 'button', title: 'Größer (Strg + Mausrad)', onclick: function () { zoom(1.25); } }, ['+']);
      var winOnly = h('span', { class: 'agf-only-win agf-inline' }, [h('span', { class: 'agf-mut' }, ['Hintergrund:'])].concat(swatches(true), [h('div', { class: 'agf-seg', role: 'group', 'aria-label': 'Ansicht' }, [bZoomOut, bZoomFit, bZoomIn])]));
      var bCheck = h('button', { class: 'agf-b agf-only-place', type: 'button', title: 'Kontrollrahmen zeigen oder verbergen', onclick: function () { setCheck(st.check === 'off' ? 'whole' : 'off'); } }, ['Kontrollrahmen']);
      box.appendChild(h('div', { class: 'agf-bar agf-bar2' }, [lTol, lBrush, lFeather, lExpand, bInvert, bReset, lTrim, h('span', { class: 'agf-grow' }), winOnly, target ? bCheck : null]));
      var errBox = h('div', { class: 'agf-err', style: 'display:none' });
      box.appendChild(errBox);

      // Bühne (nur im Fenster)
      var stage = h('div', { class: 'agf-stage' }, [h('p', { class: 'agf-wait' }, ['Bild wird geladen …'])]);
      box.appendChild(stage);
      var viewEl = h('div', { class: 'agf-view' });
      var envC = h('canvas');
      var under = h('div', { style: 'position:absolute' });
      viewEl.appendChild(envC);
      viewEl.appendChild(under);
      // Arbeitsfläche: im Fenster in viewEl, direkt auf dem Bild in place (fest über dem Bild)
      var work = h('div', { class: 'agf-work' });
      var imgC = h('canvas');
      var frame = h('div', { class: 'agf-frame' });
      var markEl = h('div', { class: 'agf-mark', style: 'display:none' });
      var brushEl = h('div', { class: 'agf-brush', style: 'display:none' });
      [imgC, frame, markEl, brushEl].forEach(function (e) { work.appendChild(e); });
      var place = h('div', { class: 'agf-place' });
      var clipEl = h('div', { class: 'agf-clip' });
      place.appendChild(clipEl);

      // Kontrollrahmen (nur direkt auf dem Bild): Ergebnis vor Kontrastfarbe, ganz oder als Lupe
      var chkC = h('canvas');
      var chkView = h('div', { class: 'agf-chk-view' }, [chkC]);
      var bWhole = h('button', { class: 'agf-b', type: 'button', title: 'Das ganze Bild zeigen', onclick: function () { setCheck('whole'); } }, ['Ganz']);
      var bLupe = h('button', { class: 'agf-b', type: 'button', title: 'Die Stelle unter dem Zeiger vergrößert zeigen', onclick: function () { setCheck('lupe'); } }, ['Lupe']);
      var chkHead = h('div', { class: 'agf-chk-head', title: 'Zum Verschieben ziehen' }, [h('span', {}, ['Kontrolle']), h('span', { class: 'agf-grow' }), h('div', { class: 'agf-seg' }, [bWhole, bLupe]),
        h('button', { class: 'agf-b agf-x', type: 'button', title: 'Kontrollrahmen schließen', 'aria-label': 'Kontrollrahmen schließen', onclick: function () { setCheck('off'); } }, ['×'])]);
      var chk = h('div', { class: 'agf-chk' }, [chkHead, chkView, h('div', { class: 'agf-chk-sw' }, swatches(false))]);
      (function dragPanel() {
        var d = null;
        chkHead.addEventListener('pointerdown', function (e) {
          if (e.target.closest('button')) return;
          var r = chk.getBoundingClientRect();
          d = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          chkHead.setPointerCapture(e.pointerId);
        });
        chkHead.addEventListener('pointermove', function (e) {
          if (!d) return;
          chk.style.left = clamp(e.clientX - d.dx, 0, innerWidth - 60) + 'px';
          chk.style.top = clamp(e.clientY - d.dy, 0, innerHeight - 40) + 'px';
          chk.style.right = chk.style.bottom = 'auto';
        });
        chkHead.addEventListener('pointerup', function () { d = null; });
      })();
      shell.appendChild(place);
      shell.appendChild(chk);
      document.body.appendChild(shell);

      function err(msg) { errBox.textContent = msg; errBox.style.display = msg ? '' : 'none'; }
      var raf = 0;
      function close(result) {
        cancelAnimationFrame(raf);
        removeEventListener('keydown', onKey, true);
        removeEventListener('resize', layout);
        if (target) target.style.visibility = oldVis;
        shell.remove();
        resolve(result);
      }

      // Mausrad über der Sperrfläche scrollt das Programm weiter (die Auflage folgt dem Bild)
      catcher.addEventListener('wheel', function (e) {
        if (st.mode !== 'place' || !target) return;
        var el = target.parentElement;
        while (el && el !== document.body) {
          var cs = getComputedStyle(el);
          if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) break;
          el = el.parentElement;
        }
        (el && el !== document.body ? el : document.scrollingElement || document.documentElement).scrollBy(e.deltaX, e.deltaY);
      }, { passive: true });

      // --- Laden
      Promise.all([
        loadImg(opt.src),
        opt.mask ? loadImg(opt.mask).catch(function () { return null; }) : Promise.resolve(null),
        opt.backdrop ? prepBackdrop(opt.backdrop).catch(function () { return null; }) : Promise.resolve(null),
      ]).then(function (r) {
        var img = r[0], m = r[1];
        bd = r[2];
        bdTried = !!opt.backdrop;
        if (!bd && winBg === 'real') winBg = st.bg;
        var c = opt.crop;
        st.orig = img;
        st.sx = c ? c.x * img.naturalWidth : 0;
        st.sy = c ? c.y * img.naturalHeight : 0;
        st.sw = c && c.w > 0 ? c.w * img.naturalWidth : img.naturalWidth;
        st.sh = c && c.h > 0 ? c.h * img.naturalHeight : img.naturalHeight;
        var f = Math.min(1, MAX / Math.max(st.sw, st.sh));
        var W = (st.W = Math.max(1, Math.round(st.sw * f)));
        var H = (st.H = Math.max(1, Math.round(st.sh * f)));
        var cc = canvas(W, H), g = cc.getContext('2d');
        g.drawImage(img, st.sx, st.sy, st.sw, st.sh, 0, 0, W, H);
        try { st.color = g.getImageData(0, 0, W, H); } catch (e) {
          err('Dieses Bild kommt von einer fremden Seite und lässt sich hier nicht bearbeiten. Bitte erst herunterladen und als Datei einfügen.');
          stage.innerHTML = '';
          return;
        }
        var a = new Uint8ClampedArray(W * H);
        for (var i = 0; i < W * H; i++) a[i] = st.color.data[i * 4 + 3]; // vorhandene Durchsichtigkeit bleibt
        if (m) {
          var mc = canvas(W, H), mg = mc.getContext('2d');
          mg.drawImage(m, 0, 0, W, H);
          var md = mg.getImageData(0, 0, W, H).data, hasAlpha = false;
          for (var j = 0; j < W * H && !hasAlpha; j++) if (md[j * 4 + 3] < 250) hasAlpha = true;
          for (var q = 0; q < W * H; q++) a[q] = Math.min(a[q], hasAlpha ? md[q * 4 + 3] : md[q * 4]);
        }
        st.alpha = a;
        imgC.width = W;
        imgC.height = H;
        stage.innerHTML = '';
        setMode(st.mode);
        paint();
      }, function (e) { err(e.message); stage.innerHTML = ''; });

      function prepBackdrop(b) {
        var get = typeof b.src === 'string' ? loadImg(b.src) : Promise.resolve(b.src);
        return get.then(function (src) {
          var Wb = src.naturalWidth || src.width, Hb = src.naturalHeight || src.height;
          // gezeigt wird das Bild mit einem Rand Umgebung (halb so groß wie das Bild, mindestens 60 Punkte)
          var mx = Math.max(60, b.w * 0.5), my = Math.max(60, b.h * 0.5);
          var vx = clamp(b.x - mx, 0, Wb), vy = clamp(b.y - my, 0, Hb);
          var vx2 = clamp(b.x + b.w + mx, 0, Wb), vy2 = clamp(b.y + b.h + my, 0, Hb);
          if (vx2 - vx < 4 || vy2 - vy < 4) return null;
          return { c: src, x: b.x, y: b.y, w: b.w, h: b.h, vx: vx, vy: vy, vw: vx2 - vx, vh: vy2 - vy };
        });
      }

      // --- Art: direkt auf dem Bild oder im Fenster
      function setMode(m) {
        st.mode = m;
        shell.classList.toggle('agf-in-place', m === 'place');
        shell.classList.toggle('agf-in-win', m === 'window');
        bMode.textContent = m === 'place' ? 'Im Fenster' : 'Auf dem Bild';
        bMode.title = m === 'place' ? 'In einem großen Fenster weiterarbeiten, mit einem Abbild der Umgebung' : 'Direkt auf dem Bild im Programm weiterarbeiten';
        if (target) target.style.visibility = m === 'place' ? 'hidden' : oldVis;
        if (m === 'place') { clipEl.appendChild(work); work.style.position = 'absolute'; last = ''; }
        else {
          if (!stage.contains(viewEl)) stage.appendChild(viewEl);
          viewEl.appendChild(work);
          if (!bd && !bdTried && target) {
            bdTried = true;
            backdropFrom(target, opt.page || pageOf(target)).then(prepBackdropMaybe).then(function (b) {
              if (!b) return;
              bd = b;
              winBg = 'real';
              layout();
            });
          }
        }
        layout();
        sync();
      }
      function prepBackdropMaybe(b) { return b ? prepBackdrop(b) : null; }

      // --- Ansicht
      function layout() {
        if (!st.W) return;
        cancelAnimationFrame(raf);
        if (st.mode === 'place') { drawBg(); return follow(); }
        var r = stage.getBoundingClientRect();
        var vw = bd ? bd.vw : st.W, vh = bd ? bd.vh : st.H;
        var fit = Math.min(bd ? 3 : 1.5, (r.width - 32) / vw, (r.height - 32) / vh);
        k = Math.max(0.05, fit * st.zoom);
        viewEl.style.width = vw * k + 'px';
        viewEl.style.height = vh * k + 'px';
        var ix = bd ? (bd.x - bd.vx) * k : 0, iy = bd ? (bd.y - bd.vy) * k : 0;
        var iw = bd ? bd.w * k : st.W * k, ih = bd ? bd.h * k : st.H * k;
        [work, under].forEach(function (e) { e.style.left = ix + 'px'; e.style.top = iy + 'px'; e.style.width = iw + 'px'; e.style.height = ih + 'px'; });
        if (bd) {
          envC.style.display = '';
          envC.width = Math.max(1, Math.round(bd.vw * k * (root.devicePixelRatio || 1)));
          envC.height = Math.max(1, Math.round(bd.vh * k * (root.devicePixelRatio || 1)));
          envC.style.left = '0px'; envC.style.top = '0px'; envC.style.width = bd.vw * k + 'px'; envC.style.height = bd.vh * k + 'px';
        } else envC.style.display = 'none';
        drawBg();
      }
      /** direkt auf dem Bild: die Auflage folgt dem Bild, wenn das Programm scrollt oder zoomt */
      var last = '';
      function follow() {
        if (st.mode !== 'place' || !target) return;
        if (!target.isConnected) retarget();
        var pr = opt.rect ? opt.rect(target) : placeRect(target);
        var r = pr.img, c = pr.clip;
        var key = [r.left, r.top, r.width, r.height, c.left, c.top, c.width, c.height, pr.flip].map(function (v) { return typeof v === 'number' ? Math.round(v) : v; }).join(',');
        if (key !== last) {
          last = key;
          clipEl.style.left = c.left + 'px';
          clipEl.style.top = c.top + 'px';
          clipEl.style.width = c.width + 'px';
          clipEl.style.height = c.height + 'px';
          work.style.left = r.left - c.left + 'px';
          work.style.top = r.top - c.top + 'px';
          work.style.width = r.width + 'px';
          work.style.height = r.height + 'px';
          imgC.style.transform = pr.flip ? 'scaleX(-1)' : '';
          clipEl.style.borderRadius = getComputedStyle(target.parentElement || target).borderRadius || '';
          showMark();
          showBrush();
        }
        raf = requestAnimationFrame(follow);
      }
      function zoom(f) { st.zoom = clamp(st.zoom * f, 0.25, 12); layout(); }
      function drawBg() {
        var real = winBg === 'real' && bd;
        viewEl.classList.toggle('agf-check', !bd && winBg === 'check');
        viewEl.style.background = !bd && winBg !== 'check' && winBg !== 'real' ? winBg : '';
        under.className = bd && winBg === 'check' ? 'agf-check' : '';
        under.style.background = bd && !real && winBg !== 'check' ? winBg : '';
        frame.style.display = bd && st.mode === 'window' ? '' : 'none';
        if (bd) {
          var g = envC.getContext('2d');
          g.clearRect(0, 0, envC.width, envC.height);
          g.drawImage(bd.c, bd.vx, bd.vy, bd.vw, bd.vh, 0, 0, envC.width, envC.height);
          if (!real) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, envC.width, envC.height); }
        }
        var cur = st.mode === 'window' ? winBg : st.bg;
        swBtns.forEach(function (b) {
          var on = b._key === cur || (b._key === 'custom' && cur.charAt(0) === '#' && !CONTRASTS.some(function (c) { return c[0] === cur; }));
          b.classList.toggle('agf-on', on);
        });
        chkView.className = 'agf-chk-view' + (st.bg === 'check' ? ' agf-check' : '');
        chkView.style.background = st.bg === 'check' ? '' : st.bg;
      }
      function setBg(key) {
        if (st.mode === 'window') winBg = key;
        if (key !== 'real') {
          st.bg = key;
          try { localStorage.setItem(BG_KEY, key); } catch (e) { /* egal */ }
        }
        drawBg();
      }
      function setCheck(c) {
        st.check = c;
        try { localStorage.setItem(CHECK_KEY, c); } catch (e) { /* egal */ }
        sync();
        drawCheck();
      }
      function paint() {
        if (!st.color || !st.alpha) return;
        var W = st.W, H = st.H;
        var a = (st.feather || st.expand) && !st.drag ? finalAlpha(st.alpha, W, H, st.expand, st.feather) : st.alpha;
        var out = new ImageData(new Uint8ClampedArray(st.color.data), W, H);
        for (var i = 0; i < W * H; i++) out.data[i * 4 + 3] = a[i];
        imgC.getContext('2d').putImageData(out, 0, 0);
        drawCheck();
      }
      /** Kontrollrahmen: ganzes Bild eingepasst oder Lupe um den Zeiger (vierfach, mindestens Bildpunkte 1:1) */
      function drawCheck() {
        if (st.mode !== 'place' || st.check === 'off' || !st.W) return;
        var vw = chkView.clientWidth || 260, vh = chkView.clientHeight || 200, dpr = root.devicePixelRatio || 1;
        if (chkC.width !== Math.round(vw * dpr)) { chkC.width = Math.round(vw * dpr); chkC.height = Math.round(vh * dpr); }
        var g = chkC.getContext('2d');
        g.clearRect(0, 0, chkC.width, chkC.height);
        g.imageSmoothingEnabled = st.check !== 'lupe';
        if (st.check === 'lupe') {
          var onScreen = work.getBoundingClientRect().width / st.W; // Bildschirmpunkte je Bildpunkt auf der Seite
          var z = Math.max(4 * onScreen, 1) * dpr;
          var c = st.cursor || [st.W / 2, st.H / 2];
          var sw = chkC.width / z, sh = chkC.height / z;
          g.drawImage(imgC, c[0] - sw / 2, c[1] - sh / 2, sw, sh, 0, 0, chkC.width, chkC.height);
          g.strokeStyle = 'rgba(0,0,0,.6)';
          g.lineWidth = dpr;
          var R = (st.tool === 'brush' ? st.brush / 2 : 2) * z;
          g.beginPath(); g.arc(chkC.width / 2, chkC.height / 2, R, 0, Math.PI * 2); g.stroke();
        } else {
          var s = Math.min(chkC.width / st.W, chkC.height / st.H);
          g.drawImage(imgC, (chkC.width - st.W * s) / 2, (chkC.height - st.H * s) / 2, st.W * s, st.H * s);
        }
      }
      function sync() {
        Object.keys(toolBtns).forEach(function (t) { toolBtns[t].classList.toggle('agf-on', t === st.tool); });
        bRemove.classList.toggle('agf-on', !st.restore);
        bRestore.classList.toggle('agf-on', st.restore);
        bUndo.disabled = !st.undo.length;
        [bAuto, bInvert, bReset, bApply].forEach(function (b) { b.disabled = !st.W; });
        lBrush.style.display = st.tool === 'brush' ? '' : 'none';
        imgC.style.cursor = st.tool === 'brush' ? 'none' : 'crosshair';
        chk.style.display = st.mode === 'place' && st.check !== 'off' && st.W ? '' : 'none';
        bCheck.classList.toggle('agf-on', st.check !== 'off');
        bWhole.classList.toggle('agf-on', st.check === 'whole');
        bLupe.classList.toggle('agf-on', st.check === 'lupe');
      }

      // --- Bearbeiten
      function snapshot() {
        st.undo.push(new Uint8ClampedArray(st.alpha));
        if (st.undo.length > 30) st.undo.shift();
        st.changed = true;
      }
      function done() { paint(); sync(); }
      function val(e) { return (st.restore !== !!(e && e.altKey && st.tool !== 'box' && st.tool !== 'ellipse')) ? 255 : 0; }
      function pos(e) {
        var r = imgC.getBoundingClientRect();
        var x = ((e.clientX - r.left) / r.width) * st.W;
        if (imgC.style.transform) x = st.W - x; // gespiegelt
        return [x, ((e.clientY - r.top) / r.height) * st.H];
      }
      function dab(x, y, v) {
        var a = st.alpha, W = st.W, H = st.H, R = st.brush / 2;
        for (var yy = Math.max(0, Math.floor(y - R)); yy <= Math.min(H - 1, Math.ceil(y + R)); yy++)
          for (var xx = Math.max(0, Math.floor(x - R)); xx <= Math.min(W - 1, Math.ceil(x + R)); xx++)
            if ((xx - x) * (xx - x) + (yy - y) * (yy - y) <= R * R) a[yy * W + xx] = v;
      }
      function line(p, q, v) {
        var n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / Math.max(1, st.brush / 4)));
        for (var i = 1; i <= n; i++) dab(p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n, v);
      }
      function wandAt(base, x, y, tol, v, global) {
        var W = st.W, H = st.H, p = Math.floor(y) * W + Math.floor(x);
        if (p < 0 || p >= W * H || x < 0 || x >= W) return;
        var d = st.color.data;
        var hit = flood(d, W, H, [p], tol * 1.6, [d[p * 4], d[p * 4 + 1], d[p * 4 + 2]], global);
        var a = st.alpha;
        a.set(base);
        for (var i = 0; i < W * H; i++) if (hit[i]) a[i] = v;
      }
      function auto() {
        if (!st.color) return;
        var W = st.W, H = st.H, edge = [];
        for (var x = 0; x < W; x++) edge.push(x, (H - 1) * W + x);
        for (var y = 0; y < H; y++) edge.push(y * W, y * W + W - 1);
        var hit = flood(st.color.data, W, H, edge, st.tol * 1.6);
        snapshot();
        for (var i = 0; i < W * H; i++) if (hit[i]) st.alpha[i] = 0;
        done();
      }
      function region(m, keepInside, v) {
        var W = st.W, H = st.H;
        var x0 = Math.min(m.x0, m.x1), x1 = Math.max(m.x0, m.x1), y0 = Math.min(m.y0, m.y1), y1 = Math.max(m.y0, m.y1);
        var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.max(0.5, (x1 - x0) / 2), ry = Math.max(0.5, (y1 - y0) / 2);
        var a = st.alpha;
        snapshot();
        for (var y = 0; y < H; y++)
          for (var x = 0; x < W; x++) {
            var inside = st.tool === 'ellipse' ? ((x - cx) / rx) * ((x - cx) / rx) + ((y - cy) / ry) * ((y - cy) / ry) <= 1 : x >= x0 && x <= x1 && y >= y0 && y <= y1;
            if (inside !== keepInside) a[y * W + x] = v;
          }
        done();
      }
      function sx(x) { return imgC.style.transform ? st.W - x : x; } // Bildpunkt → Anzeige (gespiegelt)
      function showMark() {
        var m = st.mark;
        if (!m) { markEl.style.display = 'none'; return; }
        var s = work.offsetWidth / st.W;
        markEl.style.display = '';
        markEl.className = 'agf-mark' + (st.tool === 'ellipse' ? ' agf-round' : '');
        markEl.style.left = Math.min(sx(m.x0), sx(m.x1)) * s + 'px';
        markEl.style.top = Math.min(m.y0, m.y1) * s + 'px';
        markEl.style.width = Math.abs(m.x1 - m.x0) * s + 'px';
        markEl.style.height = Math.abs(m.y1 - m.y0) * s + 'px';
      }
      function showBrush() {
        var c = st.cursor;
        if (st.tool !== 'brush' || !c) { brushEl.style.display = 'none'; return; }
        var s = work.offsetWidth / st.W;
        brushEl.style.display = '';
        brushEl.style.left = (sx(c[0]) - st.brush / 2) * s + 'px';
        brushEl.style.top = (c[1] - st.brush / 2) * s + 'px';
        brushEl.style.width = brushEl.style.height = st.brush * s + 'px';
      }
      imgC.addEventListener('pointerdown', function (e) {
        if (!st.W || e.button > 0) return;
        e.preventDefault();
        var p = pos(e);
        imgC.setPointerCapture(e.pointerId);
        if (st.tool === 'wand' || st.tool === 'range') {
          snapshot();
          var base = new Uint8ClampedArray(st.undo[st.undo.length - 1]);
          st.drag = { x: p[0], y: p[1], cx: e.clientX, cy: e.clientY, base: base, v: val(e), tol: st.tol };
          wandAt(base, p[0], p[1], st.tol, st.drag.v, st.tool === 'range');
          return done();
        }
        st.drag = { x: p[0], y: p[1], last: p, v: val(e) };
        if (st.tool === 'brush') { snapshot(); dab(p[0], p[1], st.drag.v); done(); }
        else { st.mark = { x0: p[0], y0: p[1], x1: p[0], y1: p[1] }; showMark(); }
      });
      imgC.addEventListener('pointermove', function (e) {
        if (!st.W) return;
        var p = pos(e), d = st.drag;
        st.cursor = p;
        showBrush();
        if (st.check === 'lupe' && !d) drawCheck();
        if (!d) return;
        if (st.tool === 'wand' || st.tool === 'range') {
          var t = clamp(Math.round(d.tol + (e.clientX - d.cx + e.clientY - d.cy) / 4), 0, 100);
          if (t !== d.t) { d.t = t; wandAt(d.base, d.x, d.y, t, d.v, st.tool === 'range'); lTol._set(t); paint(); }
        } else if (st.tool === 'brush') { line(d.last, p, d.v); d.last = p; paint(); }
        else {
          var x1 = p[0], y1 = p[1];
          if (e.shiftKey) { var side = Math.max(Math.abs(x1 - d.x), Math.abs(y1 - d.y)); x1 = d.x + Math.sign(x1 - d.x || 1) * side; y1 = d.y + Math.sign(y1 - d.y || 1) * side; }
          st.mark = { x0: d.x, y0: d.y, x1: x1, y1: y1 };
          showMark();
        }
      });
      function up(e) {
        var d = st.drag;
        st.drag = null;
        if (!d) return;
        if ((st.tool === 'wand' || st.tool === 'range') && d.t != null) st.tol = d.t;
        if ((st.tool === 'box' || st.tool === 'ellipse') && st.mark) {
          var m = st.mark;
          if (Math.abs(m.x1 - m.x0) > 3 && Math.abs(m.y1 - m.y0) > 3) region(m, !!e.altKey, st.restore ? 255 : 0);
          st.mark = null;
          showMark();
        }
        paint();
      }
      imgC.addEventListener('pointerup', up);
      imgC.addEventListener('pointercancel', up);
      imgC.addEventListener('pointerleave', function () { st.cursor = null; showBrush(); });
      stage.addEventListener('wheel', function (e) { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); } }, { passive: false });

      function back() { var p = st.undo.pop(); if (p) { st.alpha = p; done(); } }
      function invert() { snapshot(); for (var i = 0; i < st.alpha.length; i++) st.alpha[i] = 255 - st.alpha[i]; done(); }
      function reset() { snapshot(); st.alpha.fill(255); done(); }

      function apply() {
        if (!st.color) return;
        var W = st.W, H = st.H;
        var a = finalAlpha(st.alpha, W, H, st.expand, st.feather);
        var x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
        if (st.trim) {
          x0 = W; y0 = H; x1 = -1; y1 = -1;
          for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (a[y * W + x] > 8) {
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
          if (x1 < 0) return err('Es ist nichts mehr zu sehen. Mit „Zurückholen“ oder „Rückgängig“ wieder etwas sichtbar machen.');
        }
        var tr = { x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H };
        // Ergebnis in voller Auflösung des Ausschnitts: Maske hochrechnen, auf das Original legen
        var f = Math.min(1, OUT_MAX / Math.max(st.sw * tr.w, st.sh * tr.h));
        var ow = Math.max(1, Math.round(st.sw * tr.w * f)), oh = Math.max(1, Math.round(st.sh * tr.h * f));
        var oc = canvas(ow, oh), og = oc.getContext('2d');
        og.drawImage(st.orig, st.sx + tr.x * st.sw, st.sy + tr.y * st.sh, tr.w * st.sw, tr.h * st.sh, 0, 0, ow, oh);
        var maskC = alphaCanvas(a, W, H, true);
        og.globalCompositeOperation = 'destination-in';
        og.imageSmoothingQuality = 'high';
        og.drawImage(alphaCanvas(a, W, H, false), x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, ow, oh);
        close({ src: oc.toDataURL('image/png'), ar: oh / ow, mask: maskC.toDataURL('image/png'), trim: tr, changed: st.changed || st.feather > 0 || st.expand !== 0 });
      }

      function onKey(e) {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.stopPropagation(); e.preventDefault(); back(); }
        else if (e.key === 'Enter' && e.target && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); apply(); }
        else if (st.mode === 'place' && !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) e.stopPropagation(); // Programmkürzel ruhen
      }
      addEventListener('keydown', onKey, true);
      addEventListener('resize', layout);
    });
  }

  /** die Seite (Folie, Blatt, Pinnwand) um ein Bild: das nächste Elternelement, das deutlich größer ist */
  function pageOf(el) {
    var r = el.getBoundingClientRect(), p = el.parentElement;
    while (p && p !== document.body) {
      var q = p.getBoundingClientRect();
      if (q.width >= r.width * 1.6 && q.height >= r.height * 1.6) return p;
      p = p.parentElement;
    }
    return el.parentElement;
  }

  // ---------------------------------------------------------------- Abbild der Umgebung
  var urlCache = {};
  function toDataUrl(url) {
    if (!url || /^data:/.test(url)) return Promise.resolve(url);
    if (urlCache[url]) return urlCache[url];
    urlCache[url] = fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.blob();
    }).then(function (b) {
      return new Promise(function (res) { var fr = new FileReader(); fr.onload = function () { res(fr.result); }; fr.onerror = function () { res(''); }; fr.readAsDataURL(b); });
    }).catch(function () { return ''; });
    return urlCache[url];
  }
  function cssUrls(v) {
    var out = [], re = /url\((['"]?)([^'")]+)\1\)/g, m;
    while ((m = re.exec(v))) out.push(m[2]);
    return out;
  }
  function matrixOf(el) {
    var tf = getComputedStyle(el).transform;
    if (!tf || tf === 'none') return null;
    var m = /matrix\(([^)]+)\)/.exec(tf);
    if (!m) return null;
    return m[1].split(',').map(Number);
  }
  /** wo das Bild auf dem Bildschirm liegt (object-fit, object-position, Zoom per scale) und was davon sichtbar ist
   *  (Ausschnitt des umgebenden Rahmens mit overflow:hidden); flip = waagrecht gespiegelt */
  function placeRect(el) {
    var flip = false, rotated = false;
    var m = matrixOf(el);
    var pm = el.parentElement ? matrixOf(el.parentElement) : null;
    if (m && (Math.abs(m[1]) > 1e-3 || Math.abs(m[2]) > 1e-3)) rotated = true;
    if (m && m[0] < 0) flip = !flip;
    if (pm && pm[0] < 0 && Math.abs(pm[1]) < 1e-3) flip = !flip;
    var par = el.parentElement, clip = null;
    if (par && getComputedStyle(par).overflow !== 'visible') clip = par.getBoundingClientRect();
    if (rotated || el.tagName !== 'IMG' || !el.naturalWidth) {
      var r0 = el.getBoundingClientRect();
      return { img: r0, clip: clip || r0, flip: flip };
    }
    var old = el.style.transform;
    el.style.transform = 'none';
    var r = el.getBoundingClientRect();
    el.style.transform = old;
    var cs = getComputedStyle(el), fit = cs.objectFit, nw = el.naturalWidth, nh = el.naturalHeight;
    var w = r.width, hh = r.height;
    if (fit === 'contain' || fit === 'scale-down' || fit === 'cover') {
      var s = fit === 'cover' ? Math.max(r.width / nw, r.height / nh) : Math.min(r.width / nw, r.height / nh);
      if (fit === 'scale-down') s = Math.min(1, s);
      w = nw * s; hh = nh * s;
    } else if (fit === 'none') { w = nw; hh = nh; }
    var pos = (cs.objectPosition || '50% 50%').split(' ');
    function off(v, free) { return /%$/.test(v) ? (parseFloat(v) / 100) * free : parseFloat(v) || 0; }
    var x = r.left + off(pos[0], r.width - w), y = r.top + off(pos[1] || '50%', r.height - hh);
    if (m && !rotated) {
      // Zoom (scale) um transform-origin
      var o = (cs.transformOrigin || '0 0').split(' ').map(parseFloat);
      var ox = r.left + (o[0] || 0), oy = r.top + (o[1] || 0), sx = Math.abs(m[0]), sy = m[3];
      x = ox + (x - ox) * sx + m[4]; y = oy + (y - oy) * sy + m[5]; w *= sx; hh *= sy;
    }
    if (pm && pm[0] < 0 && Math.abs(pm[1]) < 1e-3 && par) {
      // der Rahmen ist gespiegelt: Lage im Rahmen spiegeln
      var pr = par.getBoundingClientRect();
      x = pr.left + pr.right - (x + w);
    }
    var img = { left: x, top: y, width: w, height: hh };
    return { img: img, clip: clip || r, flip: flip };
  }

  function backdropFrom(target, page, o) {
    o = o || {};
    if (!target || !page) return Promise.resolve(null);
    var pr = page.getBoundingClientRect();
    if (!pr.width || !pr.height) return Promise.resolve(null);
    var lw = page.offsetWidth || pr.width, lh = page.offsetHeight || pr.height;
    var s = lw / pr.width; // Bildschirm → Seitenmaß (gegen Zoom per transform)
    var tr = placeRect(target).img;
    var scale = o.scale || Math.min(2, Math.max(1, 2400 / Math.max(lw, lh)));
    var hide = [target].concat(o.hide || []);
    var clone = page.cloneNode(true);
    var jobs = [];
    var fams = {};
    (function walk(a, b) {
      if (a.nodeType !== 1) return;
      var cs = getComputedStyle(a);
      var txt = '';
      for (var i = 0; i < cs.length; i++) {
        var p = cs[i];
        txt += p + ':' + cs.getPropertyValue(p) + ';';
      }
      b.setAttribute('style', txt);
      fams[cs.fontFamily] = 1;
      if (hide.indexOf(a) >= 0) b.style.visibility = 'hidden';
      b.style.transition = 'none';
      b.style.animation = 'none';
      if (a.tagName === 'IMG') {
        b.removeAttribute('srcset');
        b.removeAttribute('loading');
        jobs.push(toDataUrl(a.currentSrc || a.src).then(function (u) { if (u) b.setAttribute('src', u); else b.removeAttribute('src'); }));
      } else if (a.tagName === 'CANVAS') {
        try {
          var im = document.createElement('img');
          im.setAttribute('src', a.toDataURL());
          im.setAttribute('style', txt);
          if (hide.indexOf(a) >= 0) im.style.visibility = 'hidden';
          b.parentNode.replaceChild(im, b);
          return;
        } catch (e) { /* fremdes Bild: bleibt leer */ }
      } else if (a.tagName === 'IFRAME' || a.tagName === 'VIDEO' || a.tagName === 'SCRIPT') {
        b.parentNode && b.parentNode.replaceChild(document.createElement('span'), b);
        return;
      } else if (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') {
        b.setAttribute('value', a.value);
        if (a.tagName === 'TEXTAREA') b.textContent = a.value;
      }
      var bg = cs.backgroundImage;
      if (bg && bg.indexOf('url(') >= 0) {
        jobs.push(Promise.all(cssUrls(bg).map(function (u) { return toDataUrl(u).then(function (d) { return [u, d]; }); })).then(function (pairs) {
          var v = bg;
          pairs.forEach(function (p) { v = v.split(p[0]).join(p[1] || ''); });
          b.style.backgroundImage = v;
        }));
      }
      for (var c = a.firstChild, d = b.firstChild; c && d; c = c.nextSibling, d = d.nextSibling) {
        var next = d.nextSibling;
        walk(c, d);
        if (d.parentNode !== b) d = next ? next.previousSibling : b.lastChild; // ersetzt
      }
    })(page, clone);
    clone.style.margin = '0';
    clone.style.transform = 'none';
    clone.style.position = 'relative';
    clone.style.left = clone.style.top = '0';
    clone.style.boxShadow = 'none';
    clone.style.width = lw + 'px';
    clone.style.height = lh + 'px';

    // Schriften der Seite mitnehmen (nur benutzte, nur eigene Herkunft)
    var used = Object.keys(fams).join(',').toLowerCase();
    var fontCss = [];
    try {
      Array.prototype.forEach.call(document.styleSheets, function (sh) {
        var rules;
        try { rules = sh.cssRules; } catch (e) { return; }
        Array.prototype.forEach.call(rules || [], function (r) {
          if (r.type !== 5) return; // CSSFontFaceRule
          var fam = (r.style.getPropertyValue('font-family') || '').replace(/['"]/g, '').trim().toLowerCase();
          if (!fam || used.indexOf(fam) < 0) return;
          var base = sh.href || location.href;
          var src = r.style.getPropertyValue('src');
          fontCss.push(Promise.all(cssUrls(src).map(function (u) {
            var abs = new URL(u, base).href;
            return toDataUrl(abs).then(function (dd) { return [u, dd]; });
          })).then(function (pairs) {
            var t = r.cssText;
            pairs.forEach(function (p) { if (p[1]) t = t.split(p[0]).join(p[1]); });
            return t;
          }));
        });
      });
    } catch (e) { /* ohne Schriften */ }

    return Promise.all([Promise.all(jobs), Promise.all(fontCss)]).then(function (r) {
      var fonts = r[1].join('\n');
      var xhtml = new XMLSerializer().serializeToString(clone);
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + lw * scale + '" height="' + lh * scale + '" viewBox="0 0 ' + lw + ' ' + lh + '">' +
        '<style>' + fonts.replace(/<\/style/gi, '') + '</style>' +
        '<foreignObject x="0" y="0" width="' + lw + '" height="' + lh + '">' + xhtml + '</foreignObject></svg>';
      return loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    }).then(function (img) {
      var c = canvas(lw * scale, lh * scale);
      var g = c.getContext('2d');
      g.drawImage(img, 0, 0, c.width, c.height);
      try { c.getContext('2d').getImageData(0, 0, 1, 1); } catch (e) { return null; } // verdorben: lieber ohne
      return {
        src: c,
        x: (tr.left - pr.left) * s * scale, y: (tr.top - pr.top) * s * scale,
        w: tr.width * s * scale, h: tr.height * s * scale,
      };
    }).catch(function () { return null; });
  }

  root.AgFreistellen = { version: '1.0.0', open: open, backdropFrom: backdropFrom, pageOf: pageOf };
})(typeof window !== 'undefined' ? window : this);
