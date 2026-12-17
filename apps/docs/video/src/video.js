// Semola launch video. One clock drives everything: window.seek(seconds)
// sets every element's state as a pure function of time, so frames can be
// rendered in any order and always come out the same.
let resolveReady;
window.videoReady = new Promise((resolve) => (resolveReady = resolve));

(async () => {
  "use strict";

  // Layout is measured below (widths, wrapped titles), so fonts must be in first.
  await Promise.all([
    document.fonts.load('650 100px "Inter"'),
    document.fonts.load('450 48px "Inter"'),
    document.fonts.load('400 36px "JetBrains Mono"'),
  ]);
  await document.fonts.ready;
  await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));

  const D = window.DATA;
  const query = new URLSearchParams(location.search);
  const W = Number(query.get("w")) || 1920;
  const H = Number(query.get("h")) || 1080;
  const PORTRAIT = H > W;
  const FPS = 60;
  const DURATION = 26.7;

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, cls, html) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html !== undefined) node.innerHTML = html;
    return node;
  };

  document.body.classList.toggle("portrait", PORTRAIT);
  const stage = $("#stage");
  stage.style.width = `${W}px`;
  stage.style.height = `${H}px`;

  /* Math ------------------------------------------------------------------ */
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, k) => a + (b - a) * k;
  const prog = (t, a, b) => (!Number.isFinite(a) ? 0 : b <= a ? (t >= a ? 1 : 0) : clamp((t - a) / (b - a)));
  const ease = {
    linear: (x) => x,
    inQuad: (x) => x * x,
    inCubic: (x) => x * x * x,
    outCubic: (x) => 1 - (1 - x) ** 3,
    outQuart: (x) => 1 - (1 - x) ** 4,
    outQuint: (x) => 1 - (1 - x) ** 5,
    outExpo: (x) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x)),
    inOutCubic: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
    inOutQuint: (x) => (x < 0.5 ? 16 * x ** 5 : 1 - (-2 * x + 2) ** 5 / 2),
    outBack: (x, s = 1.6) => 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2,
  };
  const mulberry = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  /** Sets opacity, transform and blur in one go; hides fully transparent nodes. */
  const css = (node, { o = 1, x = 0, y = 0, s = 1, r = 0, blur = 0, extra = "", pre = "" } = {}) => {
    if (o <= 0.002) {
      // Opacity too: a child set to visibility: visible would otherwise still show.
      node.style.visibility = "hidden";
      node.style.opacity = "0";
      return false;
    }
    node.style.visibility = "visible";
    node.style.opacity = o >= 0.999 ? "1" : o.toFixed(4);
    node.style.transform = `${pre}translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${s.toFixed(5)}) rotate(${r.toFixed(3)}deg)${extra}`;
    node.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : "none";
    return true;
  };

  /* Kinetic words ------------------------------------------------------------ */
  /** Wraps each word (or each letter) of an element in a .w span. Child elements count as one word. */
  const split = (node, { letters = false } = {}) => {
    const words = [];
    const walk = (parent) => {
      for (const child of [...parent.childNodes]) {
        if (child.nodeType === 3) {
          const frag = document.createDocumentFragment();
          const parts = letters ? [...child.textContent] : child.textContent.split(/(\s+)/);
          for (const part of parts) {
            if (!part) continue;
            if (/^\s+$/.test(part)) {
              frag.append(document.createTextNode(part));
              continue;
            }
            const w = el("span", "w");
            w.textContent = part;
            frag.append(w);
            words.push(w);
          }
          child.replaceWith(frag);
        } else if (child.nodeType === 1) {
          child.classList.add("w");
          words.push(child);
        }
      }
    };
    walk(node);
    for (const w of words) w._fs = parseFloat(getComputedStyle(w).fontSize);
    return words;
  };

  /** Words rise in from below with blur, staggered; later they leave upward. */
  const words = (list, t, t0, opts = {}) => {
    const { stagger = 0.045, dur = 0.55, dy = 0.42, blur = 12, out = Infinity, outDur = 0.3, outStagger = 0.015, s0 = 1 } = opts;
    let shown = false;
    list.forEach((w, i) => {
      const k = ease.outQuint(prog(t, t0 + i * stagger, t0 + i * stagger + dur));
      const q = ease.inCubic(prog(t, out + i * outStagger, out + i * outStagger + outDur));
      const fs = w._fs || 48;
      shown =
        css(w, {
          o: Math.min(1, k * 1.25) * (1 - q),
          y: (1 - k) * dy * fs - q * 0.25 * fs,
          s: lerp(s0, 1, k),
          blur: (1 - k) * blur + q * 10,
        }) || shown;
    });
    return shown;
  };

  /** Scene envelope: blur-and-scale in, push-and-blur out. */
  const envelope = (t, a, b, { inDur = 0.45, outDur = 0.35, sIn = 0.955, sOut = 1.06, bIn = 10, bOut = 12 } = {}) => {
    const k = ease.outCubic(prog(t, a, a + inDur));
    const q = ease.inCubic(prog(t, b - outDur, b));
    return { o: Math.min(1, k * 1.3) * (1 - q), s: lerp(sIn, 1, k) * lerp(1, sOut, q), blur: (1 - k) * bIn + q * bOut };
  };

  /* Layout per aspect ratio --------------------------------------------------- */
  const M = PORTRAIT ? 56 : 140; // side margin
  const L = PORTRAIT
    ? {
        node: { x: 540, y: 400 },
        code: { route: 26, client: 26, panelY: 420, pad: [28, 30] },
        tiles: { cols: 3, w: 312, h: 132, gap: 20 },
      }
    : {
        node: { x: 960, y: 290 },
        code: { route: 36, client: 32, panelY: 340, pad: [34, 44] },
        tiles: { cols: 6, w: 282, h: 150, gap: 22 },
      };

  /** In portrait, titles may wrap: put each subline under its title. Returns the block's bottom. */
  const stackSub = (title, sub) => {
    const top = title.offsetHeight + (PORTRAIT ? 22 : 26);
    sub.style.top = `${top}px`;
    return title.parentElement.offsetTop + top + sub.offsetHeight;
  };

  /* Grain: one static noise tile, so it dithers gradients without eating bitrate. */
  {
    const size = 256;
    const canvas = el("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(size, size);
    const rand = mulberry(42);
    for (let i = 0; i < size * size; i++) {
      const v = 128 + (rand() + rand() + rand() - 1.5) * 120;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    $("#grain").style.backgroundImage = `url(${canvas.toDataURL()})`;
  }

  const glow = $("#glow");
  const flash = $("#flash");

  /* ===================================================================== */
  /* 1. Hook: 331 packages -> 1                                               */
  /* ===================================================================== */
  const hook = (() => {
    const root = $("#s-hook");
    const canvas = $("#swarm");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    // A swarm of squares, one per dependency of an assembled stack. Their number
    // is not shown or claimed anywhere; it only has to read as "a lot".
    const N = 300;
    const node = L.node;
    const IMPACT = 1.42;

    const eyebrow = split($("#hook-eyebrow"));
    const sub = split($("#hook-sub"));
    const many = $("#hook-many");
    const one = $("#hook-one");
    // "Your backend stack." starts centred in the block and rises when "One package." lands.
    const shift = one.offsetHeight / 2;

    // Sprites: a rounded square at several blur radii, in grey and in gold, for depth of field.
    const BLURS = [0, 1.5, 3, 5, 8, 12];
    const sprite = (color, blur) => {
      const base = 64;
      const pad = Math.ceil(blur * 2.5) + 2;
      const c = el("canvas");
      c.width = c.height = base + pad * 2;
      const g = c.getContext("2d");
      g.filter = blur ? `blur(${blur}px)` : "none";
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(pad, pad, base, base, base * 0.22);
      g.fill();
      return { c, pad, base };
    };
    const SPRITES = {
      grey: BLURS.map((b) => sprite("oklch(0.78 0.01 265)", b)),
      gold: BLURS.map((b) => sprite("oklch(0.88 0.12 88)", b)),
    };
    const drawSprite = (set, x, y, size, blur, alpha) => {
      if (alpha <= 0.003) return;
      let i = 0;
      while (i < BLURS.length - 1 && BLURS[i + 1] <= blur) i++;
      const sp = SPRITES[set][i];
      const scale = size / sp.base;
      const full = sp.c.width * scale;
      ctx.globalAlpha = alpha;
      ctx.drawImage(sp.c, x - full / 2, y - full / 2, full, full);
    };

    // Particles: the /why page's one square per package, as a field in depth.
    const rand = mulberry(331);
    const maxD = Math.hypot(Math.max(node.x, W - node.x), Math.max(node.y, H - node.y));
    const parts = [];
    const textY = PORTRAIT ? H * 0.58 : H * 0.6;
    for (let i = 0; i < N; i++) {
      let x;
      let y;
      // Keep the headline readable: few particles right behind it.
      for (let tries = 0; tries < 12; tries++) {
        // Denser toward the middle of the frame.
        const gx = (rand() + rand() + rand()) / 3;
        const gy = (rand() + rand() + rand()) / 3;
        x = lerp(-0.12, 1.12, rand() < 0.55 ? gx : rand()) * W;
        y = lerp(-0.12, 1.12, rand() < 0.55 ? gy : rand()) * H;
        const dx = (x - W / 2) / (W * (PORTRAIT ? 0.5 : 0.36));
        const dy = (y - textY) / (H * (PORTRAIT ? 0.2 : 0.17));
        if (dx * dx + dy * dy > 1 || rand() < 0.1) break;
      }
      const z = rand() ** 1.25;
      const d = Math.hypot(x - node.x, y - node.y) / maxD;
      parts.push({
        x,
        y,
        z,
        size: lerp(8, 46, z ** 1.9),
        blur: z > 0.62 ? ((z - 0.62) / 0.38) * 12 : ((0.3 - Math.min(z, 0.3)) / 0.3) * 1.8,
        ph: rand() * Math.PI * 2,
        ph2: rand() * Math.PI * 2,
        start: 0.5 + d * 0.42 + rand() * 0.14,
        dur: 0.36 + rand() * 0.1,
        swirl: (rand() < 0.5 ? -1 : 1) * (0.5 + rand() * 0.6),
      });
    }
    // Normalise so the last one lands exactly at IMPACT.
    const last = Math.max(...parts.map((p) => p.start + p.dur));
    for (const p of parts) {
      p.start *= IMPACT / last;
      p.dur *= IMPACT / last;
    }
    const firstArrival = Math.min(...parts.map((p) => p.start + p.dur));

    const drift = (p, t) => {
      const gather = lerp(1.18, 1, ease.outCubic(prog(t, 0, 0.7)));
      const amp = 10 + p.z * 14;
      return {
        x: node.x + (p.x - node.x) * gather + Math.sin(t * 1.1 + p.ph) * amp,
        y: node.y + (p.y - node.y) * gather + Math.cos(t * 0.9 + p.ph2) * amp,
      };
    };
    const position = (p, t) => {
      if (t <= p.start) return { ...drift(p, t), k: 0 };
      const k = prog(t, p.start, p.start + p.dur);
      const e = ease.inCubic(k);
      const o = drift(p, p.start);
      const dx = o.x - node.x;
      const dy = o.y - node.y;
      const a = p.swirl * e;
      const r = 1 - e;
      return { x: node.x + (dx * Math.cos(a) - dy * Math.sin(a)) * r, y: node.y + (dx * Math.sin(a) + dy * Math.cos(a)) * r, k };
    };

    const square = (x, y, s, radius) => {
      ctx.beginPath();
      ctx.roundRect(x - s / 2, y - s / 2, s, s, radius);
      ctx.fill();
    };

    const draw = (t) => {
      ctx.clearRect(0, 0, W, H);
      let absorbed = 0;
      // Field and streaks.
      for (const p of parts) {
        if (t >= p.start + p.dur) {
          absorbed++;
          continue;
        }
        const now = position(p, t);
        const k = now.k;
        // Bright near the focal plane, dim far away, soft and large up close.
        const focus = 1 - Math.min(1, Math.abs(p.z - 0.5) * 1.4);
        const alpha = lerp(0.32, 0.9, focus) * (p.z > 0.78 ? 0.55 : 1) * Math.min(1, 0.35 + t * 5);
        const size = p.size * lerp(1, 0.3, k);
        const blur = p.blur * (1 - k);
        if (k > 0) {
          const prev = position(p, t - 0.05);
          const gold = Math.min(1, k * 1.6);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = `oklch(${lerp(0.7, 0.88, gold)} ${lerp(0.01, 0.12, gold)} ${gold > 0.05 ? 88 : 265} / ${alpha * 0.6 * Math.min(1, k * 4)})`;
          ctx.lineWidth = Math.max(1.5, size * 0.55);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(now.x, now.y);
          ctx.stroke();
        }
        const g = Math.min(1, k * 1.8);
        drawSprite("grey", now.x, now.y, size, blur, alpha * (1 - g));
        drawSprite("gold", now.x, now.y, size, blur, alpha * g);
      }
      ctx.globalAlpha = 1;

      // The one package.
      if (t >= firstArrival - 0.05) {
        const grow = absorbed / N;
        const pulse = t > IMPACT ? ease.outBack(prog(t, IMPACT, IMPACT + 0.45), 3) : 0;
        const settle = t > IMPACT ? 1 : 0;
        const s = lerp(12, 34, grow) * (settle ? lerp(1.9, 1, pulse) : 1) + (settle ? 10 : 0);
        ctx.save();
        ctx.shadowColor = "oklch(0.86 0.13 88 / 0.9)";
        ctx.shadowBlur = lerp(20, 60, grow) + (settle ? 30 : 0);
        ctx.fillStyle = "oklch(0.88 0.12 88)";
        square(node.x, node.y, s, s * 0.22);
        ctx.restore();

        // Impact: a bloom and one shockwave ring.
        if (t >= IMPACT) {
          const b = prog(t, IMPACT, IMPACT + 0.55);
          const bloom = ctx.createRadialGradient(node.x, node.y, 0, node.x, node.y, lerp(80, 520, ease.outCubic(b)));
          bloom.addColorStop(0, `oklch(0.95 0.08 88 / ${0.55 * (1 - b)})`);
          bloom.addColorStop(1, "oklch(0.86 0.13 88 / 0)");
          ctx.fillStyle = bloom;
          ctx.fillRect(0, 0, W, H);
          const w = prog(t, IMPACT, IMPACT + 0.85);
          if (w < 1) {
            ctx.strokeStyle = `oklch(0.9 0.1 88 / ${0.55 * (1 - w) ** 1.5})`;
            ctx.lineWidth = lerp(5, 1, w);
            ctx.beginPath();
            ctx.arc(node.x, node.y, lerp(30, Math.max(W, H) * 0.75, ease.outCubic(w)), 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }
      return absorbed;
    };

    const A = 0;
    const B = 3.95;
    return {
      render(t) {
        const env = envelope(t, A - 1, B, { outDur: 0.32, sOut: 1.0, bOut: 0 });
        // A small zoom-in through the collapse, and a punch on impact.
        const punch = t > IMPACT ? Math.exp(-(t - IMPACT) * 9) * Math.sin((t - IMPACT) * 40) * 0.012 : 0;
        const zoom = lerp(1, 1.045, ease.inOutCubic(prog(t, 0.4, IMPACT))) - lerp(0, 0.045, ease.outCubic(prog(t, IMPACT, IMPACT + 0.6)));
        root.style.transformOrigin = `${node.x}px ${node.y}px`;
        if (!css(root, { o: env.o, s: zoom + punch })) return;

        draw(t);
        // Fade the canvas field as the brand takes over (the node becomes the logo).
        canvas.style.opacity = String(1 - ease.inCubic(prog(t, 3.62, 3.9)));

        words(eyebrow, t, 0.06, { stagger: 0.03, dur: 0.4, out: 3.42 });
        const inK = ease.outExpo(prog(t, 0, 0.32));
        const outK = ease.inCubic(prog(t, 3.42, 3.72));
        const slide = ease.inOutQuint(prog(t, IMPACT - 0.05, IMPACT + 0.4));
        css(many, {
          o: Math.min(1, inK * 1.5) * (1 - outK) * lerp(1, 0.5, slide),
          y: shift * (1 - slide) - outK * 40,
          s: lerp(1.18, 1, inK),
          blur: (1 - inK) * 18 + outK * 12,
        });
        const oneK = ease.outExpo(prog(t, IMPACT, IMPACT + 0.5));
        css(one, {
          o: Math.min(1, oneK * 2) * (1 - outK),
          y: -outK * 40 + (1 - oneK) * 50,
          s: lerp(1.5, 1, oneK),
          blur: (1 - oneK) * 20 + outK * 12,
        });
        words(sub, t, 1.72, { stagger: 0.06, out: 3.45 });

        return { glowO: ease.outCubic(prog(t, IMPACT, IMPACT + 0.5)) * 0.9, glowX: node.x, glowY: node.y };
      },
      range: [A, B],
    };
  })();

  /* ===================================================================== */
  /* 2. Brand                                                                  */
  /* ===================================================================== */
  const brand = (() => {
    const root = $("#s-brand");
    const logo = $("#brand-logo");
    const name = split($("#brand-name"), { letters: true });
    const tag = split($("#brand-tag"));
    const A = 3.6;
    const B = 6.0;
    return {
      range: [A, B],
      render(t) {
        const env = envelope(t, A - 1, B, { outDur: 0.34 });
        if (!css(root, { o: env.o, s: env.s, blur: env.blur })) return;
        const k = prog(t, 3.64, 4.2);
        const back = ease.outBack(k, 2.2);
        css(logo, {
          o: Math.min(1, k * 3),
          s: lerp(0.12, 1, back),
          r: lerp(-14, 0, ease.outCubic(k)),
          y: Math.sin(t * 2.2) * 4 * k,
          blur: (1 - ease.outCubic(k)) * 8,
        });
        words(name, t, 3.92, { stagger: 0.028, dur: 0.5, dy: 0.3 });
        words(tag, t, 4.2, { stagger: 0.06 });
        return { glowO: 1, glowX: L.node.x, glowY: L.node.y + 10 };
      },
    };
  })();

  /* ===================================================================== */
  /* Code panels                                                              */
  /* ===================================================================== */
  const lineLength = (line) => line.reduce((sum, token) => sum + token.t.length, 0);
  const totalChars = (lines) => lines.reduce((sum, line) => sum + lineLength(line), 0) + lines.length - 1;
  const textOf = (lines) => lines.map((line) => line.map((token) => token.t).join("")).join("\n");

  const codeHTML = (lines, n) => {
    let out = "";
    let left = n;
    for (let li = 0; li < lines.length; li++) {
      if (li > 0) {
        if (left <= 0) break;
        out += "\n";
        left--;
      }
      for (const token of lines[li]) {
        if (left <= 0) break;
        const text = token.t.slice(0, left);
        left -= text.length;
        out += `<span style="color:${token.c}">${esc(text)}</span>`;
      }
    }
    return out;
  };

  const tokensHTML = (lines) => codeHTML(lines, Infinity);

  /** Line and column of the n-th character. */
  const cursorAt = (lines, n) => {
    let left = n;
    for (let li = 0; li < lines.length; li++) {
      const len = lineLength(lines[li]);
      if (left <= len) return { line: li, col: left };
      left -= len + 1;
    }
    return { line: lines.length - 1, col: lineLength(lines[lines.length - 1]) };
  };

  /** Character index of `needle` in the code, plus an offset. */
  const indexOf = (lines, needle, offset = 0, from = 0) => {
    const i = textOf(lines).indexOf(needle, from);
    if (i < 0) throw new Error(`video: "${needle}" not in code`);
    return i + offset;
  };

  const makePanel = (selector, spec, fontSize) => {
    const panel = $(selector);
    $(".fname", panel).textContent = spec.file;
    const pre = $("pre.code", panel);
    pre.style.fontSize = `${fontSize}px`;
    const wrap = $(".code-wrap", panel);
    wrap.style.padding = `${L.code.pad[0]}px ${L.code.pad[1]}px`;
    // Measure the monospace cell.
    pre.innerHTML = `<span>${"M".repeat(100)}</span>`;
    const cw = pre.firstChild.getBoundingClientRect().width / 100;
    const lh = fontSize * 1.6;
    pre.style.height = `${spec.lines.length * lh}px`;
    pre.innerHTML = "";
    const caret = $(".caret", panel);
    caret.style.height = `${lh * 0.78}px`;
    const hl = $(".hl", panel);
    hl.style.height = `${lh * 0.86}px`;
    let last = -1;
    return {
      panel,
      lines: spec.lines,
      cw,
      lh,
      pos: (line, col) => ({ x: L.code.pad[1] + col * cw, y: L.code.pad[0] + line * lh }),
      type(n) {
        if (n === last) return;
        last = n;
        pre.innerHTML = codeHTML(spec.lines, n);
      },
      caret(n, on) {
        const c = cursorAt(spec.lines, n);
        const p = this.pos(c.line, c.col);
        caret.style.left = `${p.x - 1}px`;
        caret.style.top = `${p.y + lh * 0.11}px`;
        caret.style.opacity = on ? "1" : "0";
        return p;
      },
      highlight(line, col, len, o) {
        const p = this.pos(line, col);
        hl.style.left = `${p.x - 4}px`;
        hl.style.top = `${p.y + lh * 0.07}px`;
        hl.style.width = `${len * cw + 8}px`;
        hl.style.opacity = String(o);
      },
    };
  };

  /* ===================================================================== */
  /* 3. Typed end to end                                                       */
  /* ===================================================================== */
  const typed = (() => {
    const root = $("#s-typed");
    const cam = $("#typed-cam");
    const head = $("#typed-head");
    const title = split($(".title", head));
    const subEl = $(".sub", head);
    const headBottom = stackSub($(".title", head), subEl);
    const sub = split(subEl);
    const panelY = Math.max(L.code.panelY, headBottom + (PORTRAIT ? 70 : 56));

    const route = makePanel("#route-panel", D.code.route, L.code.route);
    const client = makePanel("#client-panel", D.code.client, L.code.client);
    for (const p of [route, client]) {
      p.panel.style.left = `${M}px`;
      p.panel.style.top = `${panelY}px`;
      p.panel.style.width = `${W - 2 * M}px`;
    }

    // Route: hover on `id` in `const { id } = c.req.params;`.
    const routeTotal = totalChars(route.lines);
    const idAt = cursorAt(route.lines, indexOf(route.lines, "const { id }", 8));
    const popup = $(".popup", route.panel);
    popup.innerHTML = tokensHTML(D.idHover);
    const popupPos = route.pos(idAt.line + 1, idAt.col);
    popup.style.left = `${popupPos.x - 22}px`;
    popup.style.top = `${popupPos.y + 10}px`;

    // Client: type the lookup function with two completions.
    const cl = client.lines;
    const c0 = indexOf(cl, "export const lookup");
    const cA = indexOf(cl, "client.users.", "client.users.".length);
    const cAccept1 = cA + "get".length;
    const cB = indexOf(cl, "return user.", "return user.".length);
    const cAccept2 = cB + "email".length;
    const cEnd = totalChars(cl);

    const complete = $(".complete", client.panel);
    const clist = $(".clist", complete);
    const cdetail = $(".cdetail", complete);
    const icon =
      '<svg viewBox="0 0 24 24"><path d="M12 3.5 19.5 7.75v8.5L12 20.5 4.5 16.25v-8.5z"/><path d="M4.5 7.75 12 12l7.5-4.25M12 12v8.5"/></svg>';
    const setCompletion = (items, selected) => {
      const key = items.map((i) => i.name).join() + selected;
      if (complete._key === key) return;
      complete._key = key;
      clist.innerHTML = items.map((item, i) => `<li class="${i === selected ? "on" : ""}">${icon}<span>${item.name}</span></li>`).join("");
      const sig = items[selected].sig;
      cdetail.style.display = sig ? "" : "none";
      clist.style.borderRight = sig ? "" : "0";
      if (sig) cdetail.innerHTML = tokensHTML(sig);
    };
    const placeCompletion = (charIndex) => {
      const c = cursorAt(cl, charIndex);
      const p = client.pos(c.line + 1, c.col);
      const maxLeft = W - 2 * M - complete.offsetWidth - 24;
      complete.style.left = `${Math.min(p.x - 14, maxLeft)}px`;
      // Below the line when it fits on screen, above it otherwise (as editors do).
      const headH = client.panel.querySelector(".phead").offsetHeight;
      const below = p.y + 8;
      const fits = panelY + headH + below + complete.offsetHeight < H - 16;
      complete.style.top = `${fits ? below : p.y - client.lh - complete.offsetHeight - 8}px`;
    };

    const pointer = $("#pointer");

    // Typing schedule for the client: [t0, t1, from, to].
    const S = [
      [8.78, 9.42, c0, cA],
      [9.98, 10.4, cAccept1, cB],
      [10.98, 11.12, cAccept2, cEnd],
    ];
    const clientChars = (t) => {
      if (t < S[0][0]) return c0;
      let n = c0;
      for (const [t0, t1, from, to] of S) {
        if (t >= t0) n = Math.round(lerp(from, to, prog(t, t0, t1)));
      }
      if (t >= 9.95 && n < cAccept1) n = cAccept1;
      if (t >= 10.95 && n < cAccept2) n = cAccept2;
      return n;
    };

    /** Camera: keep focus point f at screen point c while scaling by s. */
    const camera = (s, fx, fy, cx, cy, extraX = 0, extraY = 0) => {
      cam.style.transformOrigin = "0 0";
      cam.style.transform = `translate3d(${(cx - fx * s + extraX).toFixed(2)}px, ${(cy - fy * s + extraY).toFixed(2)}px, 0) scale(${s.toFixed(5)})`;
    };

    const A = 5.85;
    const B = 12.0;
    return {
      range: [A, B],
      render(t) {
        const env = envelope(t, A, B);
        if (!css(root, { o: env.o, s: env.s, blur: env.blur })) return;
        words(title, t, A + 0.08, { stagger: 0.05 });
        words(sub, t, A + 0.3, { stagger: 0.035 });

        // Route panel in, typed, hovered, then out.
        const rin = ease.outQuart(prog(t, A + 0.05, A + 0.55));
        const rout = ease.inCubic(prog(t, 8.25, 8.5));
        css(route.panel, { o: Math.min(1, rin * 1.4) * (1 - rout), y: (1 - rin) * 110 - rout * 60, s: lerp(0.94, 1, rin) * lerp(1, 0.94, rout), blur: (1 - rin) * 8 + rout * 10, pre: `perspective(1800px) rotateX(${((1 - rin) * 28 - rout * 8).toFixed(3)}deg) ` });
        const n = Math.round(lerp(0, routeTotal, ease.linear(prog(t, 6.2, 7.3))));
        route.type(n);
        const typingRoute = t < 7.4;
        route.caret(n, typingRoute && (t < 7.3 || Math.floor(t * 3) % 2 === 0));
        const hov = prog(t, 7.68, 7.78) * (1 - prog(t, 8.25, 8.35));
        route.highlight(idAt.line, idAt.col, 2, hov);
        const pk = ease.outCubic(prog(t, 7.72, 7.9)) * (1 - prog(t, 8.28, 8.4));
        css(popup, { o: pk, y: (1 - pk) * 8 });

        // Pointer glides to `id`.
        const target = route.pos(idAt.line, idAt.col + 1);
        const panelX = M;
        const pm = ease.inOutCubic(prog(t, 7.25, 7.68));
        const po = prog(t, 7.2, 7.35) * (1 - prog(t, 8.3, 8.45));
        css(pointer, {
          o: po,
          x: panelX + lerp(target.x + 320, target.x - 6, pm),
          y: panelY + 78 + lerp(target.y + 230, target.y + route.lh * 0.55, pm),
        });

        // Client panel.
        const cin = ease.outQuart(prog(t, 8.42, 8.95));
        css(client.panel, { o: Math.min(1, cin * 1.4), y: (1 - cin) * 120, s: lerp(0.94, 1, cin), blur: (1 - cin) * 10, pre: `perspective(1800px) rotateX(${((1 - cin) * 26).toFixed(3)}deg) ` });
        const cn = clientChars(t);
        client.type(cn);
        const typingClient = S.some(([t0, t1]) => t >= t0 - 0.05 && t <= t1 + 0.05);
        client.caret(cn, t > 8.7 && (typingClient || Math.floor(t * 3) % 2 === 0));

        // Completions.
        let co = 0;
        if (t >= 9.42 && t < 9.98) {
          setCompletion(D.completions, t < 9.68 ? 0 : D.completions.findIndex((c) => c.name === "get"));
          placeCompletion(cA);
          co = ease.outCubic(prog(t, 9.42, 9.52)) * (1 - prog(t, 9.93, 9.98));
        } else if (t >= 10.4 && t < 10.98) {
          setCompletion(D.fields, D.fields.findIndex((c) => c.name === "email"));
          placeCompletion(cB);
          co = ease.outCubic(prog(t, 10.4, 10.5)) * (1 - prog(t, 10.93, 10.98));
        }
        css(complete, { o: co, y: (1 - co) * 6 });

        // Camera: a slow push anchored on the panel top edge, so the code grows
        // toward the viewer without ever rising into the headline. A small extra
        // push lands on each popup.
        const beat = ease.inOutCubic(prog(t, 7.5, 7.9)) * (1 - ease.inOutCubic(prog(t, 8.3, 8.7))) +
          ease.inOutCubic(prog(t, 9.3, 9.6)) * (1 - ease.inOutCubic(prog(t, 11.2, 11.7)));
        const s = lerp(1, 1.025, ease.inOutCubic(prog(t, A, B))) + 0.02 * beat;
        camera(s, W / 2, panelY, W / 2, panelY);
        return null;
      },
    };
  })();

  /* ===================================================================== */
  /* 4. Durable workflows                                                      */
  /* ===================================================================== */
  const durable = (() => {
    const root = $("#s-durable");
    const cam = $("#durable-cam");
    const C = D.crash;
    const steps = C.steps;
    const crashAt = C.crash;
    const h1 = split($("#dur-h1"));
    const s1El = $("#dur-s1");
    const s3El = $("#dur-s3");
    const b1 = stackSub($("#dur-h1"), s1El);
    const b3 = stackSub($("#dur-h3"), s3El);
    const h2 = split($("#dur-h2"));
    const h3 = split($("#dur-h3"));
    const s1 = split(s1El);
    const s3 = split(s3El);
    const killWord = $("#dur-h2 .kill");

    $("#wf-name").textContent = C.workflow;
    $("#wf-exec").textContent = C.executionId;
    const status = $("#wf-status");
    const statusTxt = $(".txt", status);
    const statusDot = $(".dot", status);

    const wf = $("#wf");
    const body = $("#wf-body");
    const panelW = W - 2 * M;
    const headH = 84;
    let geo;
    if (PORTRAIT) {
      const rowH = 128;
      const top = 180;
      geo = {
        bodyH: top + steps.length * rowH + 24,
        stepPos: (i) => ({ x: 36, y: top + (i + 0.5) * rowH }),
        lane: (k) => ({ x: k === 0 ? 610 : 850 }),
        node: (k, i) => ({ x: k === 0 ? 610 : 850, y: top + (i + 0.5) * rowH }),
        at: (k, p) => ({ x: k === 0 ? 610 : 850, y: top + rowH * 0.5 + p * (steps.length - 1) * rowH }),
        railStart: (k) => ({ x: k === 0 ? 610 : 850, y: top + rowH * 0.5 }),
      };
    } else {
      const labelW = 440;
      const trackX = 36 + labelW;
      const colW = (panelW - trackX - 40) / steps.length;
      const rowsTop = 132;
      const laneH = 200;
      geo = {
        bodyH: rowsTop + 2 * laneH + 20,
        stepX: (i) => trackX + (i + 0.5) * colW,
        lane: (k) => ({ y: rowsTop + (k + 0.5) * laneH, top: rowsTop + k * laneH }),
        node: (k, i) => ({ x: trackX + (i + 0.5) * colW, y: rowsTop + (k + 0.5) * laneH }),
        at: (k, p) => ({ x: trackX + colW * 0.5 + p * (steps.length - 1) * colW, y: rowsTop + (k + 0.5) * laneH }),
        trackX,
        colW,
        laneH,
        rowsTop,
      };
    }
    body.style.height = `${geo.bodyH}px`;
    wf.style.left = `${M}px`;
    wf.style.width = `${panelW}px`;
    const panelY = PORTRAIT ? Math.max(b1, b3) + 44 : Math.max(340, Math.max(b1, b3) + 50);
    wf.style.top = `${panelY}px`;

    // Step labels.
    steps.forEach((name, i) => {
      const step = el("div", "step", `<span class="n">${i + 1}</span><span>${name}</span>`);
      if (PORTRAIT) {
        const p = geo.stepPos(i);
        step.style.left = `${p.x}px`;
        step.style.top = `${p.y}px`;
        step.style.transform = "translateY(-50%)";
        step.style.flexDirection = "row";
        step.style.gap = "18px";
        step.style.alignItems = "baseline";
      } else {
        step.style.left = `${geo.stepX(i)}px`;
        step.style.top = "22px";
      }
      body.append(step);
    });

    const lanes = [
      { label: "Process A" },
      { label: "Process B" },
    ].map((info, k) => {
      const label = el(
        "div",
        "lane-label",
        `<span class="who">${info.label}</span><span class="chip"></span>`,
      );
      const rail = el("div", "rail");
      const fill = el("div", "fill");
      const dot = el("div", "head-dot");
      if (PORTRAIT) {
        const x = geo.lane(k).x;
        label.style.left = `${x - 130}px`;
        label.style.width = "260px";
        label.style.top = "16px";
        label.style.height = "140px";
        label.style.alignItems = "center";
        label.style.textAlign = "center";
        $(".who", label).style.display = "flex";
        $(".who", label).style.flexDirection = "column";
        $(".who", label).style.alignItems = "center";
        const a = geo.node(k, 0);
        const b = geo.node(k, steps.length - 1);
        for (const bar of [rail, fill]) {
          bar.style.left = `${a.x - (bar === fill ? 2 : 1)}px`;
          bar.style.top = `${a.y}px`;
          bar.style.width = bar === fill ? "4px" : "2px";
          bar.style.height = `${b.y - a.y}px`;
          bar.style.transformOrigin = "top";
        }
      } else {
        const ln = geo.lane(k);
        label.style.left = "36px";
        label.style.top = `${ln.top}px`;
        label.style.height = `${geo.laneH}px`;
        const a = geo.node(k, 0);
        const b = geo.node(k, steps.length - 1);
        for (const bar of [rail, fill]) {
          bar.style.left = `${a.x}px`;
          bar.style.top = `${a.y - (bar === fill ? 2 : 1)}px`;
          bar.style.width = `${b.x - a.x}px`;
          bar.style.height = bar === fill ? "4px" : "2px";
          bar.style.transformOrigin = "left";
        }
        const sep = el("div", "lane-sep");
        sep.style.left = "36px";
        sep.style.right = "36px";
        sep.style.top = `${ln.top}px`;
        body.append(sep);
      }
      body.append(label, rail, fill, dot);
      const nodes = steps.map((_, i) => {
        const n = el("div", "node");
        const p = geo.node(k, i);
        n.style.left = `${p.x}px`;
        n.style.top = `${p.y}px`;
        body.append(n);
        return n;
      });
      return { label, chip: $(".chip", label), who: $(".who", label), fill, dot, nodes, vertical: PORTRAIT };
    });

    const ICON = {
      ok: '<svg viewBox="0 0 16 16"><path d="M4.5 8.25l2.25 2.25 4.75-5" pathLength="1"/></svg>',
      x: '<svg viewBox="0 0 16 16"><path d="M5.5 5.5l5 5m0-5l-5 5" pathLength="1"/></svg>',
      re: '<svg viewBox="0 0 16 16"><path d="M11.2 6.1A3.6 3.6 0 1 0 11.6 9M11.4 3.6v2.6H8.8"/></svg>',
    };

    /** Node state at time t, with the time it entered that state. */
    const setNode = (node, state, since, t) => {
      if (node._state !== state) {
        node._state = state;
        node.innerHTML =
          state === "run"
            ? '<span class="ring"></span><span class="core"></span>'
            : state === "done"
              ? ICON.ok
              : state === "dead"
                ? `<span class="ring"></span>${ICON.x}`
                : state === "replay"
                  ? ICON.re
                  : "";
      }
      const age = t - since;
      const st = node.style;
      st.transform = "none";
      if (state === "idle") {
        st.borderColor = "var(--line-strong)";
        st.background = "var(--surface-1)";
      } else if (state === "run") {
        st.borderColor = "var(--text)";
        st.background = "var(--surface-1)";
        const f = (age * 1.4) % 1;
        const ring = node.firstChild;
        ring.style.transform = `scale(${1 + f * 0.9})`;
        ring.style.opacity = String(0.6 * (1 - f));
      } else if (state === "done") {
        st.borderColor = "var(--text)";
        st.background = "var(--text)";
        const path = node.querySelector("path");
        path.style.stroke = "var(--surface-1)";
        path.style.strokeDasharray = "1";
        path.style.strokeDashoffset = String(1 - ease.outCubic(prog(age, 0.03, 0.25)));
        st.transform = `scale(${lerp(1.18, 1, ease.outBack(prog(age, 0, 0.3)))})`;
      } else if (state === "dead") {
        st.borderColor = "var(--danger)";
        st.background = "var(--danger-soft)";
        const path = node.querySelector("path");
        path.style.stroke = "var(--danger)";
        path.style.strokeDasharray = "1";
        path.style.strokeDashoffset = String(1 - ease.outCubic(prog(age, 0.02, 0.2)));
        const ring = node.firstChild;
        const f = prog(age, 0, 0.9);
        ring.style.borderColor = "var(--danger)";
        ring.style.transform = `scale(${lerp(1, 3.2, ease.outCubic(f))})`;
        ring.style.opacity = String(0.95 * (1 - f));
        st.transform = `scale(${lerp(1.35, 1, ease.outBack(prog(age, 0, 0.35), 2.5))})`;
      } else if (state === "replay") {
        st.borderColor = "var(--text-3)";
        st.background = "var(--surface-1)";
        node.querySelector("path").style.stroke = "var(--text-2)";
        st.transform = `scale(${lerp(0.7, 1, ease.outBack(prog(age, 0, 0.3), 2.2))})`;
      }
    };

    // The run, as a timeline. at(i) is the track position of step i (0..1).
    const at = (i) => i / (steps.length - 1);
    const KILL = 14.05;
    const B_START = 15.0;
    const A = 11.78;
    const B = 17.45;
    // Process A: [arrive, run, done] per step up to the crash.
    const aSteps = [];
    {
      let t = 12.4;
      for (let i = 0; i <= crashAt; i++) {
        aSteps.push({ move: [t, t + 0.25], run: t + 0.25, done: i < crashAt ? t + 0.5 : Infinity });
        t += 0.55;
      }
    }
    const bSteps = [];
    {
      let t = B_START;
      for (let i = 0; i < steps.length; i++) {
        if (i < crashAt) {
          bSteps.push({ move: [t, t + 0.12], replay: t + 0.12 });
          t += 0.16;
        } else {
          bSteps.push({ move: [t, t + 0.2], run: t + 0.2, done: t + 0.5 });
          t += 0.55;
        }
      }
    }
    const B_DONE = bSteps.at(-1).done + 0.15;

    const progressOf = (list, t) => {
      let p = 0;
      list.forEach((s, i) => {
        if (t >= s.move[0]) p = lerp(i === 0 ? 0 : at(i - 1), at(i), ease.inOutCubic(prog(t, s.move[0], s.move[1])));
      });
      return p;
    };

    const placeHead = (lane, k, p, visible, color) => {
      const pos = geo.at(k, p);
      lane.dot.style.left = `${pos.x}px`;
      lane.dot.style.top = `${pos.y}px`;
      lane.dot.style.opacity = String(visible);
      lane.dot.style.background = color;
      lane.fill.style.transform = lane.vertical ? `scaleY(${p})` : `scaleX(${p})`;
    };

    const chip = (lane, html, color) => {
      if (lane.chip._html !== html) {
        lane.chip._html = html;
        lane.chip.innerHTML = html;
      }
      lane.chip.style.color = color;
    };

    return {
      range: [A, B],
      render(t) {
        const env = envelope(t, A, B);
        if (!css(root, { o: env.o, s: env.s, blur: env.blur })) return;

        // Headlines.
        words(h1, t, A + 0.1, { stagger: 0.05, out: KILL - 0.22, outDur: 0.2 });
        words(s1, t, A + 0.32, { stagger: 0.035, out: KILL - 0.22, outDur: 0.2 });
        words(h2, t, KILL, { stagger: 0.035, dur: 0.35, dy: 0, s0: 1.25, blur: 16, out: 15.02, outDur: 0.18 });
        const red = 1 - prog(t, KILL + 0.5, KILL + 1.0) * 0.0;
        killWord.style.color = `color-mix(in oklch, var(--danger) ${(red * 100).toFixed(0)}%, var(--text))`;
        // Chromatic split on the slam.
        const g = Math.exp(-Math.max(0, t - KILL) * 14) * (t >= KILL ? 1 : 0);
        $("#dur-h2").style.textShadow = g > 0.02 ? `${(10 * g).toFixed(1)}px 0 oklch(0.65 0.25 25 / ${0.8 * g}), ${(-10 * g).toFixed(1)}px 0 oklch(0.8 0.12 220 / ${0.6 * g})` : "none";
        words(h3, t, 15.1, { stagger: 0.05 });
        words(s3, t, 15.4, { stagger: 0.03 });

        // Panel in.
        const pin = ease.outQuart(prog(t, A + 0.05, A + 0.55));
        css(wf, { o: Math.min(1, pin * 1.4), y: (1 - pin) * 80, s: lerp(0.97, 1, pin), blur: (1 - pin) * 8 });

        // Process A.
        const la = lanes[0];
        const pa = progressOf(aSteps, t);
        const killed = t >= KILL;
        aSteps.forEach((s, i) => {
          let state = "idle";
          let since = 0;
          if (t >= s.run) [state, since] = ["run", s.run];
          if (t >= s.done) [state, since] = ["done", s.done];
          if (i === crashAt && killed) [state, since] = ["dead", KILL];
          setNode(la.nodes[i], state, since, t);
        });
        for (let i = crashAt + 1; i < steps.length; i++) {
          setNode(la.nodes[i], "idle", 0, t);
          la.nodes[i].style.opacity = killed ? "0.45" : "1";
        }
        const aRunning = t >= aSteps[0].move[0] && !killed;
        placeHead(la, 0, pa, aRunning ? 1 : killed ? Math.max(0, 1 - (t - KILL) / 0.5) : 0, killed ? "var(--danger)" : "var(--text)");
        la.fill.style.background = killed ? "var(--text-4)" : "var(--text)";
        la.fill.style.opacity = t >= aSteps[0].move[0] ? "1" : "0";
        if (!killed) chip(la, t >= aSteps[0].move[0] ? "Running" : "Idle", t >= aSteps[0].move[0] ? "var(--text-2)" : "var(--text-3)");
        else chip(la, `Killed <span class="mono" style="font-size:.85em;opacity:.85">${C.exit}</span>`, "var(--danger)");
        la.who.style.color = t >= aSteps[0].move[0] ? "var(--text)" : "var(--text-3)";

        // Process B.
        const lb = lanes[1];
        const claiming = t >= KILL + 0.35 && t < B_START;
        const bRunning = t >= B_START && t < B_DONE;
        const bDone = t >= B_DONE;
        const pb = bDone ? 1 : progressOf(bSteps, t);
        bSteps.forEach((s, i) => {
          let state = "idle";
          let since = 0;
          if (s.replay !== undefined && t >= s.replay) [state, since] = ["replay", s.replay];
          if (s.run !== undefined && t >= s.run) [state, since] = ["run", s.run];
          if (s.done !== undefined && t >= s.done) [state, since] = ["done", s.done];
          setNode(lb.nodes[i], state, since, t);
        });
        placeHead(lb, 1, pb, bRunning ? 1 : 0, "var(--text)");
        lb.fill.style.opacity = t >= B_START ? "1" : "0";
        lb.fill.style.background = "var(--text)";
        if (claiming) {
          const lease = prog(t, KILL + 0.35, B_START);
          chip(lb, `Claiming <span class="lease"><i></i></span>`, "var(--text-2)");
          const bar = lb.chip.querySelector(".lease i");
          if (bar) bar.style.transform = `scaleX(${lease})`;
        } else if (bRunning) chip(lb, "Running", "var(--text-2)");
        else if (bDone) chip(lb, `<span style="font-weight:600">✓ Completed</span>`, "var(--ok)");
        else chip(lb, "Idle", "var(--text-3)");
        lb.who.style.color = t >= KILL + 0.35 ? "var(--text)" : "var(--text-3)";

        // Status in the header.
        let st = ["Running", "var(--text-2)", "var(--text)"];
        if (t >= KILL) st = ["Process A killed", "var(--danger)", "var(--danger)"];
        if (t >= B_START) st = ["Resumed on process B", "var(--text-2)", "var(--text)"];
        if (bDone) st = ["Completed", "var(--ok)", "var(--ok)"];
        if (statusTxt.textContent !== st[0]) statusTxt.textContent = st[0];
        status.style.color = st[1];
        statusDot.style.background = st[2];
        statusDot.style.opacity = bDone || t < 12.4 ? "1" : String(0.55 + 0.45 * Math.cos(t * 5.2));

        // Camera: a slow push, a shake and an RGB split on the kill.
        const shakeK = t >= KILL ? Math.exp(-(t - KILL) * 7) : 0;
        const sx = Math.sin(t * 97) * 16 * shakeK;
        const sy = Math.cos(t * 73) * 11 * shakeK;
        const push = lerp(1, 1.035, ease.inOutCubic(prog(t, A, B))) + 0.025 * shakeK;
        cam.style.transformOrigin = `${W / 2}px ${panelY + 200}px`;
        cam.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) scale(${push.toFixed(5)})`;
        cam.style.filter =
          shakeK > 0.15
            ? `drop-shadow(${(9 * shakeK).toFixed(1)}px 0 0 oklch(0.65 0.25 25 / ${(0.55 * shakeK).toFixed(2)})) drop-shadow(${(-9 * shakeK).toFixed(1)}px 0 0 oklch(0.8 0.12 220 / ${(0.45 * shakeK).toFixed(2)}))`
            : "none";
        // Red flash.
        const fk = t >= KILL ? Math.exp(-(t - KILL) * 6.5) : 0;
        return { flash: fk };
      },
    };
  })();

  /* ===================================================================== */
  /* 5. Toolkit                                                                */
  /* ===================================================================== */
  const toolkit = (() => {
    const root = $("#s-toolkit");
    const cam = $("#toolkit-cam");
    // A selection of modules, not the full list: the last tile says "and more".
    // Glyphs are copied from apps/docs/src/components/ModuleGlyph.astro.
    const MODULES = [
      ["api", '<circle cx="5" cy="12" r="2"/><path d="M7 12h3m0 0c2.5 0 2.5-6 5-6h2.5M10 12h7.5M10 12c2.5 0 2.5 6 5 6h2.5"/><circle cx="19.75" cy="6" r="1.25"/><circle cx="19.75" cy="12" r="1.25"/><circle cx="19.75" cy="18" r="1.25"/>'],
      ["queue", '<rect x="2.75" y="8.25" width="5" height="7.5" rx="1.25"/><rect x="9.5" y="8.25" width="5" height="7.5" rx="1.25"/><path d="M17 12h4.25M19 9.75 21.25 12 19 14.25"/>'],
      ["workflow", '<circle cx="5.5" cy="6" r="2.25"/><circle cx="5.5" cy="18" r="2.25"/><circle cx="18.5" cy="12" r="2.25"/><path d="M7.75 6H11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H7.75M13 12h3.25"/>'],
      ["orm", '<ellipse cx="12" cy="6" rx="7" ry="2.75"/><path d="M5 6v12c0 1.5 3.1 2.75 7 2.75s7-1.25 7-2.75V6"/><path d="M5 12c0 1.5 3.1 2.75 7 2.75s7-1.25 7-2.75"/>'],
      ["schema", '<path d="M8.5 4.5H8a2 2 0 0 0-2 2v3c0 1.25-.75 2.25-2 2.5 1.25.25 2 1.25 2 2.5v3a2 2 0 0 0 2 2h.5M15.5 4.5h.5a2 2 0 0 1 2 2v3c0 1.25.75 2.25 2 2.5-1.25.25-2 1.25-2 2.5v3a2 2 0 0 1-2 2h-.5"/><path d="M10 9.75h4M10 14.25h2.5"/>'],
      ["cache", '<path d="M13.25 3 5.5 13.25h6.25L10.75 21l7.75-10.25h-6.25z"/>'],
      ["pubsub", '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>'],
      ["cron", '<circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3 2"/>'],
      ["policy", '<path d="M12 3.25 4.75 6v5.5c0 4.4 3.1 7.85 7.25 9.25 4.15-1.4 7.25-4.85 7.25-9.25V6z"/><path d="m9 12 2.25 2.25L15.25 10"/>'],
      ["i18n", '<circle cx="12" cy="12" r="8.25"/><path d="M3.75 12h16.5M12 3.75c2.2 2.3 3.3 5 3.3 8.25s-1.1 5.95-3.3 8.25c-2.2-2.3-3.3-5-3.3-8.25S9.8 6.05 12 3.75z"/>'],
      ["otel", '<rect x="3" y="4.5" width="11" height="3" rx="1.5"/><rect x="7" y="10.5" width="9" height="3" rx="1.5"/><rect x="10.5" y="16.5" width="10.5" height="3" rx="1.5"/>'],
      ["and more", '<path d="M12 6v12M6 12h12"/>'],
    ].map(([name, glyph]) => ({ name, glyph, more: name === "and more" }));
    const h1 = split($("#tk-h1"));
    const s1El = $("#tk-s1");
    const s2El = $("#tk-s2");
    const b1 = stackSub($("#tk-h1"), s1El);
    const b2 = stackSub($("#tk-h2"), s2El);
    const s1 = split(s1El);
    const h2 = split($("#tk-h2"));
    const s2 = split(s2El);

    const T = L.tiles;
    const grid = $("#grid");
    const rows = Math.ceil(MODULES.length / T.cols);
    const gridW = T.cols * T.w + (T.cols - 1) * T.gap;
    const gridH = rows * T.h + (rows - 1) * T.gap;
    const gridX = (W - gridW) / 2;
    // Centre the grid and the import line together in the space under the headline.
    const impGap = PORTRAIT ? 40 : 56;
    const impH = PORTRAIT ? 78 : 92;
    const top0 = Math.max(b1, b2) + (PORTRAIT ? 40 : 44);
    const gridY = top0 + Math.max(0, (H - 60 - top0 - (gridH + impGap + impH)) / 2);
    Object.assign(grid.style, { left: `${gridX}px`, top: `${gridY}px`, width: `${gridW}px`, height: `${gridH}px` });
    grid.style.perspectiveOrigin = "50% 50%";

    const rand = mulberry(17);
    const tiles = MODULES.map((m, i) => {
      const row = Math.floor(i / T.cols);
      const inRow = Math.min(T.cols, MODULES.length - row * T.cols);
      const col = i % T.cols;
      const offset = ((T.cols - inRow) * (T.w + T.gap)) / 2;
      const tile = el(
        "div",
        "tile",
        `<span class="glyph"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${m.glyph}</svg></span><span class="meta"><span class="name">${m.name}</span></span>`,
      );
      Object.assign(tile.style, { left: `${offset + col * (T.w + T.gap)}px`, top: `${row * (T.h + T.gap)}px`, width: `${T.w}px`, height: `${T.h}px` });
      if (m.more) tile.classList.add("more");
      grid.append(tile);
      const cx = offset + col * (T.w + T.gap) + T.w / 2 - gridW / 2;
      const cy = row * (T.h + T.gap) + T.h / 2 - gridH / 2;
      const dist = Math.hypot(cx / gridW, cy / gridH);
      return {
        tile,
        m,
        delay: dist * 0.35 + rand() * 0.12,
        z: -900 - rand() * 900,
        dx: cx * (0.6 + rand() * 0.8),
        dy: cy * (0.6 + rand() * 0.8) + (rand() - 0.5) * 200,
        rx: (rand() - 0.5) * 70,
        ry: (rand() - 0.5) * 70,
      };
    });
    const queue = tiles.find((x) => x.m.name === "queue");

    const imp = $("#import");
    const impPre = $("pre.code", imp);
    const impLine = [D.code.importLine];
    const impTotal = totalChars(impLine);
    impPre.innerHTML = tokensHTML(impLine);
    const impW = imp.offsetWidth;
    impPre.style.width = `${impPre.offsetWidth}px`;
    const impY = gridY + gridH + impGap;
    imp.style.top = `${impY}px`;

    const A = 17.22;
    const B = 22.85;
    const T0 = 17.28;
    const PICK = 20.3;
    return {
      range: [A, B],
      render(t) {
        const env = envelope(t, A, B);
        if (!css(root, { o: env.o, s: env.s, blur: env.blur })) return;
        words(h1, t, A + 0.12, { stagger: 0.05, out: 19.7, outDur: 0.22 });
        words(s1, t, A + 0.4, { stagger: 0.03, out: 19.7, outDur: 0.22 });
        words(h2, t, 19.9, { stagger: 0.06 });
        words(s2, t, PICK, { stagger: 0.07 });

        const pick = ease.inOutCubic(prog(t, PICK, PICK + 0.4));
        for (const x of tiles) {
          const k = ease.outExpo(prog(t, T0 + x.delay, T0 + x.delay + 0.95));
          const on = x === queue;
          const lift = on ? pick : 0;
          const dim = on ? 0 : pick;
          const o = Math.min(1, k * 1.6) * lerp(1, 0.22, dim);
          if (o <= 0.002) {
            x.tile.style.visibility = "hidden";
            continue;
          }
          x.tile.style.visibility = "visible";
          x.tile.style.opacity = o.toFixed(4);
          x.tile.style.transform = `translate3d(${(x.dx * (1 - k)).toFixed(2)}px, ${(x.dy * (1 - k) - lift * 8).toFixed(2)}px, ${(x.z * (1 - k)).toFixed(2)}px) rotateX(${(x.rx * (1 - k)).toFixed(3)}deg) rotateY(${(x.ry * (1 - k)).toFixed(3)}deg) scale(${(1 + lift * 0.1).toFixed(4)})`;
          const blur = (1 - k) * 14 + dim * 2.5;
          x.tile.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : "none";
          x.tile.classList.toggle("is-on", on && pick > 0.3);
        }

        // The import line types in, then the queue lights up.
        const ik = ease.outQuart(prog(t, 19.7, 20.05));
        css(imp, { o: Math.min(1, ik * 1.4), x: -impW / 2, y: (1 - ik) * 30, blur: (1 - ik) * 8 });
        const n = Math.round(lerp(0, impTotal, prog(t, 19.78, 20.28)));
        if (imp._n !== n) {
          imp._n = n;
          impPre.innerHTML = codeHTML(impLine, n);
        }

        // Camera: a slow dolly, then a nudge toward the picked tile.
        const qx = gridX + parseFloat(queue.tile.style.left) + T.w / 2;
        const qy = gridY + parseFloat(queue.tile.style.top) + T.h / 2;
        const drift = lerp(1, 1.03, ease.inOutCubic(prog(t, A, B)));
        const nudge = ease.inOutCubic(prog(t, PICK, PICK + 1.2));
        const ox = lerp(W / 2, qx, 0.35 * nudge);
        const oy = lerp(gridY + gridH / 2, qy, 0.35 * nudge);
        cam.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
        cam.style.transform = `scale(${(drift + 0.04 * nudge).toFixed(5)})`;
        return { glowO: pick * 0.55, glowX: qx, glowY: qy };
      },
    };
  })();

  /* ===================================================================== */
  /* 6. End card                                                               */
  /* ===================================================================== */
  const end = (() => {
    const root = $("#s-end");
    const logo = $("#end-logo");
    const name = split($("#end-name"), { letters: true });
    const tag = split($("#end-tag"));
    const install = $("#end-install");
    const url = $("#end-url");
    const installW = install.offsetWidth;
    const A = 22.62;
    return {
      range: [A, DURATION + 1],
      render(t) {
        const env = envelope(t, A, DURATION + 10, { inDur: 0.4 });
        if (!css(root, { o: env.o, s: env.s, blur: env.blur })) return;
        const k = prog(t, A, A + 0.5);
        css(logo, { o: Math.min(1, k * 3), s: lerp(0.3, 1, ease.outBack(k, 1.8)), r: lerp(-10, 0, ease.outCubic(k)), blur: (1 - ease.outCubic(k)) * 8 });
        words(name, t, A + 0.1, { stagger: 0.025, dur: 0.45, dy: 0.3 });
        words(tag, t, A + 0.25, { stagger: 0.05, dur: 0.45 });
        const ik = ease.outQuint(prog(t, A + 0.38, A + 0.85));
        css(install, { o: Math.min(1, ik * 1.4), x: -installW / 2, y: (1 - ik) * 24, blur: (1 - ik) * 8 });
        const uk = ease.outQuint(prog(t, A + 0.48, A + 0.95));
        css(url, { o: Math.min(1, uk * 1.4), y: (1 - uk) * 20, blur: (1 - uk) * 8 });
        const logoBox = logo.offsetTop + logo.offsetHeight / 2;
        return { glowO: ease.outCubic(k) * 0.85, glowX: W / 2, glowY: logoBox };
      },
    };
  })();

  /* Clock ---------------------------------------------------------------------- */
  const scenes = [
    [hook, $("#s-hook")],
    [brand, $("#s-brand")],
    [typed, $("#s-typed")],
    [durable, $("#s-durable")],
    [toolkit, $("#s-toolkit")],
    [end, $("#s-end")],
  ];
  flash.style.background = "radial-gradient(120% 120% at 50% 50%, oklch(0.62 0.2 25 / 0.18), oklch(0.55 0.22 25 / 0.55))";

  const seek = (t) => {
    let glow0 = { glowO: 0, glowX: W / 2, glowY: H / 2 };
    let flashO = 0;
    for (const [scene, node] of scenes) {
      const [a, b] = scene.range;
      if (t < a - 0.001 || t > b + 0.001) {
        node.style.display = "none";
        continue;
      }
      node.style.display = "";
      const out = scene.render(t);
      if (!out) continue;
      if (out.glowO !== undefined && out.glowO > glow0.glowO) glow0 = out;
      if (out.flash) flashO = Math.max(flashO, out.flash);
    }
    css(glow, { o: glow0.glowO, x: glow0.glowX, y: glow0.glowY });
    flash.style.opacity = flashO.toFixed(4);
  };

  seek(0);
  window.FPS = FPS;
  window.DURATION = DURATION;
  window.SIZE = { w: W, h: H };
  window.seek = seek;
  window.renderFrame = (i) => seek(i / FPS);

  const parked = query.get("t");
  if (parked !== null) seek(Number(parked));
  resolveReady(true);
})().catch((error) => {
  window.videoError = String(error && error.stack ? error.stack : error);
  resolveReady(false);
});
