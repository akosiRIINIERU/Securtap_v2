#!/usr/bin/env node
// Builds the printable SecurTap User Manual (PDF) with annotated screenshots.
//
//   npm run manual:pdf            -> ../docs/SecurTap_User_Manual.pdf
//   npm run manual:pdf -- --grid  same, with a 10% grid over the screenshots (to place marks)
//   npm run manual:pdf -- --html  also keep the HTML next to the PDF
//
// Part 1: the picture steps from ../manual-images/guide.js (screenshots in ../manual-images/).
// Part 2: the full text manual, src/content/userManual.js (run `npm run manual` first if
//         USER_MANUAL.txt changed).
// Needs a Chromium browser (Edge, Chrome or Brave) to print the PDF; set MANUAL_BROWSER to
// its path if it is not found.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const IMAGES = path.join(ROOT, 'manual-images');
const GUIDE = path.join(IMAGES, 'guide.js');
const TEXT_MANUAL = path.resolve(__dirname, '../src/content/userManual.js');
const LOGO = path.resolve(__dirname, '../assets/title-logo.png');
const OUT_PDF = path.join(ROOT, 'docs', 'SecurTap_User_Manual.pdf');

const args = process.argv.slice(2);
const GRID = args.includes('--grid');
const KEEP_HTML = args.includes('--html');

const guide = require(GUIDE);
const { MANUAL, MANUAL_META } = loadTextManual();

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => Math.round(n * 100) / 100;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function loadTextManual() {
  const src = fs.readFileSync(TEXT_MANUAL, 'utf8').replace(/export const (\w+) =/g, 'exports.$1 =');
  const mod = {};
  new Function('exports', src)(mod);
  return mod;
}

function findImage(name) {
  for (const ext of Object.keys(MIME)) {
    const file = path.join(IMAGES, name + ext);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

// Width / height of a PNG, JPEG or WebP file.
function imageSize(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (kind === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  throw new Error(`Unknown image format: ${file}`);
}

// ---------- marks ----------
// Everything is drawn in "units": 0-100 across the picture's width, 0-(100*ratio) down.
const RED = '#e0262b';

function labelAt(x, y, r, at, H) {
  const gap = 1.6;
  switch (at) {
    case 'above': return { x: clamp(x, 14, 86), y: y - r - gap, align: 'above' };
    case 'left': return { x: x - r - gap, y, align: 'left' };
    case 'right': return { x: x + r + gap, y, align: 'right' };
    default: return { x: clamp(x, 14, 86), y: Math.min(y + r + gap, H - 6), align: 'below' };
  }
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function markSvgAndLabels(marks, H) {
  let under = '';
  let over = '';
  const labels = [];
  for (const m of marks) {
    if (m.circle) {
      const cx = m.circle[0];
      const cy = m.circle[1] * H / 100;
      const r = m.r ?? 8;
      under += `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="none" stroke="#fff" stroke-width="2.6"/>`;
      over += `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="none" stroke="${RED}" stroke-width="1.3"/>`;
      if (m.label) labels.push({ text: m.label, ...labelAt(cx, cy, r, m.at, H) });
    } else if (m.arrow) {
      const [fx, fyP, tx, tyP] = m.arrow;
      const fy = fyP * H / 100;
      const ty = tyP * H / 100;
      const len = Math.hypot(tx - fx, ty - fy) || 1;
      const ux = (tx - fx) / len;
      const uy = (ty - fy) / len;
      const head = 4.2;
      const wing = 2.7;
      const bx = tx - ux * head;
      const by = ty - uy * head;
      const pts = [
        [tx, ty],
        [bx - uy * wing, by + ux * wing],
        [bx + uy * wing, by - ux * wing],
      ].map((p) => p.map(num).join(',')).join(' ');
      under += `<line x1="${num(fx)}" y1="${num(fy)}" x2="${num(bx)}" y2="${num(by)}" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/>`;
      under += `<polygon points="${pts}" fill="#fff" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>`;
      over += `<line x1="${num(fx)}" y1="${num(fy)}" x2="${num(bx)}" y2="${num(by)}" stroke="${RED}" stroke-width="1.4" stroke-linecap="round"/>`;
      over += `<polygon points="${pts}" fill="${RED}"/>`;
      if (m.label) {
        // Label just behind the tail, on the side the arrow comes from.
        const dx = -ux;
        const dy = -uy;
        const at = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 'below' : 'above') : dx > 0 ? 'right' : 'left';
        labels.push({ text: m.label, ...labelAt(fx, fy, 0.4, at, H) });
      }
    }
  }
  return { svg: under + over, labels };
}

function figure(inner, H, marks, extraClass = '') {
  const { svg, labels } = markSvgAndLabels(marks || [], H);
  const grid = GRID ? gridSvg(H) : '';
  const labelHtml = labels
    .map((l) => `<span class="lbl ${l.align}" style="left:${num(l.x)}%;top:${num((l.y / H) * 100)}%">${esc(l.text)}</span>`)
    .join('');
  return `<div class="fig ${extraClass}" style="aspect-ratio:100/${num(H)}">${inner}`
    + `<svg class="marks" viewBox="0 0 100 ${num(H)}">${grid}${svg}</svg>${labelHtml}</div>`;
}

function gridSvg(H) {
  let g = '';
  for (let k = 10; k < 100; k += 10) {
    const y = (k * H) / 100;
    g += `<line x1="${k}" y1="0" x2="${k}" y2="${num(H)}" stroke="#09f" stroke-width=".25"/>`;
    g += `<line x1="0" y1="${num(y)}" x2="100" y2="${num(y)}" stroke="#09f" stroke-width=".25"/>`;
    g += `<text x="${k + 0.6}" y="3" font-size="2.6" fill="#06c">${k}</text><text x="0.6" y="${num(y - 0.6)}" font-size="2.6" fill="#06c">${k}</text>`;
  }
  return g;
}

function screenshot(step, missing) {
  const file = findImage(step.image);
  if (!file) {
    missing.push(step.image);
    const H = 222;
    return figure(`<div class="missing">Screenshot needed<br><b>${esc(step.image)}</b></div>`, H, step.marks);
  }
  const { w, h } = imageSize(file);
  const H = (100 * h) / w;
  const data = fs.readFileSync(file).toString('base64');
  return figure(`<img src="data:${MIME[path.extname(file).toLowerCase()]};base64,${data}" alt="">`, H, step.marks);
}

// ---------- keypad drawing ----------
const KP_H = 168;
const KEYS = { finger: [50, 148, 11], pad: [50, 66, 15] }; // pad: NFC cards are read on the keypad (around the 5)
['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].forEach((k, i) => {
  KEYS[k] = [26 + (i % 3) * 24, 42 + Math.floor(i / 3) * 24, 11];
});

function keypad(kp) {
  let s = `<rect x="8" y="3" width="84" height="${KP_H - 6}" rx="11" fill="#1b2230"/>`;
  s += `<rect x="18" y="9" width="64" height="16" rx="3" fill="#0d1f17" stroke="#2f6b4f" stroke-width=".6"/>`;
  s += `<text x="50" y="20.4" text-anchor="middle" font-family="Consolas,monospace" font-size="8" fill="#7dffb5" letter-spacing=".6">${esc(kp.display || '')}</text>`;
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#']) {
    const [x, y] = KEYS[k];
    s += `<circle cx="${x}" cy="${y}" r="8.6" fill="#2a3445" stroke="#4c5a70" stroke-width=".6"/>`;
    s += `<text x="${x}" y="${y + (k === '*' ? 5.2 : 3.4)}" text-anchor="middle" font-family="Arial,sans-serif" font-size="${k === '*' ? 14 : 10}" font-weight="700" fill="#fff">${k}</text>`;
  }
  // Fingerprint reader
  const [fx, fy] = KEYS.finger;
  s += `<rect x="${fx - 8}" y="${fy - 9}" width="16" height="18" rx="7" fill="#11161f" stroke="#4c5a70" stroke-width=".6"/>`;
  for (let i = 1; i <= 3; i++) {
    s += `<ellipse cx="${fx}" cy="${fy}" rx="${i * 1.9}" ry="${i * 2.4}" fill="none" stroke="#6d7f99" stroke-width=".55"/>`;
  }
  const inner = `<svg class="kp" viewBox="0 0 100 ${KP_H}">${s}</svg>`;
  const marks = (kp.marks || []).map((m) => {
    const [x, y, r] = KEYS[m.key];
    return { circle: [x, (y / KP_H) * 100], r: m.r ?? r, label: m.label, at: m.at };
  });
  return figure(inner, KP_H, marks, 'keypad');
}

// ---------- page ----------
function pictureChapters(missing) {
  return guide.chapters.map((c, ci) => {
    const steps = c.steps.map((st, si) => {
      const pic = st.keypad ? keypad(st.keypad) : st.image ? screenshot(st, missing) : '';
      return `<div class="step ${pic ? 'pic' : 'txt'}"><div class="stext"><span class="n">${si + 1}</span><p>${esc(st.text)}</p></div>${pic}</div>`;
    }).join('');
    return `<section class="chapter" id="c${ci + 1}"><h2><span>${ci + 1}</span>${esc(c.title)}</h2>`
      + (c.intro ? `<p class="intro">${esc(c.intro)}</p>` : '')
      + `<div class="steps">${steps}</div></section>`;
  }).join('');
}

function textManual() {
  const block = (b) => {
    switch (b.type) {
      case 'heading': return `<h4>${esc(b.text)}</h4>`;
      case 'item': return `<div class="li l${b.level || 0}"><span>${esc(b.marker)}</span><p>${esc(b.text)}</p></div>`;
      case 'row': return `<div class="row"><b>${esc(b.term)}</b>${b.desc ? `<p>${esc(b.desc)}</p>` : ''}</div>`;
      case 'pre': return `<pre>${esc(b.text)}</pre>`;
      default: return `<p>${esc(b.text)}</p>`;
    }
  };
  return MANUAL.map((c) => `<section class="tchap"><h3>${c.number}. ${esc(sentence(c.title))}</h3>${c.blocks.map(block).join('')}</section>`).join('');
}

function sentence(t) {
  const keep = /^(PIN|PINS|ID|TUYA|APK|FAQ|SMS|NFC|QR|UPS)$/;
  return t.toLowerCase()
    .replace(/\b(\w+)\b/g, (w) => (keep.test(w.toUpperCase()) ? w.toUpperCase() : w))
    .replace(/^\w/, (c) => c.toUpperCase())
    .replace(/\bsecurtap\b/g, 'SecurTap')
    .replace(/\btuya\b/gi, 'Tuya')
    .replace(/\bwi-fi\b/gi, 'Wi-Fi');
}

function html() {
  const missing = [];
  const pictures = pictureChapters(missing);
  const logo = fs.existsSync(LOGO) ? `<img class="logo" src="data:image/png;base64,${fs.readFileSync(LOGO).toString('base64')}" alt="SecurTap">` : '';
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const toc = guide.chapters.map((c, i) => `<li><span>${i + 1}</span>${esc(c.title)}</li>`).join('');
  const doc = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(guide.title)}</title><style>${CSS}</style></head><body>
<section class="cover">
  ${logo}
  <h1>${esc(guide.title)}</h1>
  <p class="sub">${esc(guide.subtitle)}</p>
  <div class="legend">
    ${figure('<div class="legend-bg"></div>', 40, [{ circle: [24, 50], r: 11, label: 'Tap here', at: 'right' }], 'legend-fig')}
    <p>Look for the <b>red circles and arrows</b>. They show where to tap. The numbers (1, 2, 3) show the order.</p>
  </div>
  <h3>Contents</h3>
  <ol class="toc">${toc}<li class="part2"><span>+</span>Full manual: every detail (Part 2)</li></ol>
  <p class="meta">${esc(MANUAL_META.version || '')} · Printed ${esc(today)} · Android only · Made for Mesa Verte</p>
  ${missing.length ? `<p class="draft">DRAFT: ${missing.length} screenshot(s) missing</p>` : ''}
</section>
<div class="part">PART 1 · STEP BY STEP, WITH PICTURES</div>
${pictures}
<section class="part2-wrap">
  <div class="part">PART 2 · FULL MANUAL (EVERY DETAIL)</div>
  <p class="intro">The same as Settings &gt; User Manual in the app.</p>
  <div class="cols">${textManual()}</div>
</section>
</body></html>`;
  return { doc, missing };
}

const CSS = `
@page { size: A4; margin: 13mm 13mm 14mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Segoe UI", Roboto, Arial, sans-serif; color: #17202c; font-size: 11pt; line-height: 1.4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.cover { min-height: 268mm; display: flex; flex-direction: column; align-items: center; text-align: center; padding-top: 14mm; break-after: page; }
.logo { width: 72mm; }
h1 { font-size: 30pt; margin: 8mm 0 2mm; letter-spacing: .5pt; }
.sub { font-size: 15pt; color: #475569; margin: 0 0 8mm; }
.legend { display: flex; align-items: center; gap: 6mm; text-align: left; background: #fff4f4; border: 1px solid #f3c4c4; border-radius: 4mm; padding: 4mm 6mm; width: 150mm; }
.legend p { margin: 0; font-size: 12pt; }
.legend-fig { width: 52mm; flex: none; }
.legend-bg { position: absolute; inset: 0; background: #eef2f7; border-radius: 2mm; }
.cover h3 { margin: 9mm 0 3mm; font-size: 14pt; }
.toc { list-style: none; padding: 0; margin: 0; width: 150mm; text-align: left; columns: 2; column-gap: 8mm; }
.toc li { padding: 1.3mm 0; font-size: 11.5pt; break-inside: avoid; }
.toc span { display: inline-block; width: 7mm; height: 7mm; line-height: 7mm; text-align: center; border-radius: 50%; background: #17202c; color: #fff; font-weight: 700; font-size: 9pt; margin-right: 2.5mm; }
.toc .part2 span { background: #64748b; }
.meta { margin-top: auto; color: #64748b; font-size: 9.5pt; }
.draft { color: ${RED}; font-weight: 800; font-size: 12pt; }
.part { font-size: 10pt; font-weight: 800; letter-spacing: 1.5pt; color: #64748b; border-bottom: 2px solid #17202c; padding-bottom: 1.5mm; margin-bottom: 5mm; }
.chapter { break-before: page; }
.part + .chapter { break-before: avoid; }
h2 { font-size: 19pt; margin: 0 0 2mm; display: flex; align-items: center; gap: 3mm; break-after: avoid; }
h2 span { display: inline-flex; width: 10mm; height: 10mm; border-radius: 50%; background: ${RED}; color: #fff; font-size: 13pt; align-items: center; justify-content: center; flex: none; }
.intro { font-size: 11.5pt; color: #334155; background: #f1f5f9; border-radius: 2.5mm; padding: 2.5mm 4mm; margin: 0 0 4mm; break-after: avoid; }
.steps { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm 7mm; }
.step { break-inside: avoid; }
.step.txt { grid-column: 1 / -1; }
.stext { display: flex; gap: 3mm; align-items: flex-start; margin-bottom: 2.5mm; }
.stext p { margin: 0; font-size: 12.5pt; line-height: 1.35; font-weight: 500; }
.n { flex: none; width: 8mm; height: 8mm; border-radius: 50%; background: #17202c; color: #fff; font-weight: 800; font-size: 11pt; display: flex; align-items: center; justify-content: center; }
.fig { position: relative; width: 58mm; margin: 0 auto; container-type: inline-size; }
.fig > img, .fig .missing { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 2.5mm; border: 1px solid #cbd5e1; }
.fig .missing { background: #e2e8f0; display: flex; align-items: center; justify-content: center; text-align: center; color: #475569; font-size: 9pt; border-style: dashed; }
.fig.keypad { width: 46mm; }
.fig .kp { position: absolute; inset: 0; width: 100%; height: 100%; }
.marks { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.lbl { position: absolute; white-space: nowrap; background: ${RED}; color: #fff; font-weight: 800; font-size: 5.6cqw; line-height: 1.15; padding: .35em .6em; border-radius: .5em; box-shadow: 0 0 0 .14em #fff, 0 .15em .5em rgba(0,0,0,.35); }
.fig.keypad .lbl { font-size: 6.6cqw; }
.lbl.below { transform: translate(-50%, 0); }
.lbl.above { transform: translate(-50%, -100%); }
.lbl.left { transform: translate(-100%, -50%); }
.lbl.right { transform: translate(0, -50%); }
.part2-wrap { break-before: page; }
.cols { columns: 2; column-gap: 7mm; font-size: 9pt; line-height: 1.35; }
.tchap h3 { font-size: 12pt; margin: 3mm 0 1.5mm; break-after: avoid; column-span: none; }
.tchap h4 { font-size: 9pt; letter-spacing: .4pt; margin: 2.5mm 0 1mm; break-after: avoid; }
.tchap p { margin: 0 0 1.2mm; }
.li { display: flex; gap: 1.5mm; margin-bottom: .8mm; }
.li span { flex: none; min-width: 3.5mm; text-align: right; color: #475569; font-weight: 700; }
.li p { margin: 0; }
.li.l1 { margin-left: 5mm; }
.row { background: #f1f5f9; border-radius: 1.5mm; padding: 1mm 2mm; margin-bottom: 1mm; break-inside: avoid; }
.row p { margin: 0; color: #334155; }
pre { font-size: 7pt; background: #f1f5f9; padding: 2mm; border-radius: 1.5mm; white-space: pre-wrap; }
`;

function findBrowser() {
  const env = process.env.MANUAL_BROWSER;
  if (env && fs.existsSync(env)) return env;
  const local = process.env.LOCALAPPDATA || '';
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean);
  const candidates = [
    ...pf.map((p) => path.join(p, 'Microsoft/Edge/Application/msedge.exe')),
    ...pf.map((p) => path.join(p, 'Google/Chrome/Application/chrome.exe')),
    path.join(local, 'Google/Chrome/Application/chrome.exe'),
    ...pf.map((p) => path.join(p, 'BraveSoftware/Brave-Browser/Application/brave.exe')),
    path.join(local, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ];
  return candidates.find((c) => c && fs.existsSync(c));
}

// ---------- main ----------
const { doc, missing } = html();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'securtap-manual-'));
const htmlFile = KEEP_HTML ? OUT_PDF.replace(/\.pdf$/, '.html') : path.join(tmp, 'manual.html');
fs.mkdirSync(path.dirname(OUT_PDF), { recursive: true });
fs.writeFileSync(htmlFile, doc);

const browser = findBrowser();
if (!browser) {
  console.error('No Chromium browser (Edge / Chrome / Brave) found. Set MANUAL_BROWSER to its path.');
  console.error(`The HTML is at ${htmlFile}: open it and print it to PDF.`);
  process.exit(1);
}
printPdf(browser, htmlFile, OUT_PDF, path.join(tmp, 'profile'))
  .then(() => {
    const steps = guide.chapters.reduce((n, c) => n + c.steps.length, 0);
    console.log(`User manual PDF: ${guide.chapters.length} picture chapters, ${steps} steps, ${MANUAL.length} text chapters -> ${path.relative(process.cwd(), OUT_PDF)}`);
    if (missing.length) console.log(`Missing screenshots (grey boxes): ${missing.join(', ')}`);
    if (KEEP_HTML) console.log(`HTML: ${path.relative(process.cwd(), htmlFile)}`);
  })
  .catch((e) => {
    console.error(`Printing the PDF failed: ${e.message}`);
    console.error(`The HTML is at ${htmlFile}: open it in a browser and print it to PDF.`);
    process.exitCode = 1;
  })
  .finally(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* browser may still hold files */ }
  });

// Prints through the DevTools protocol (the browser's own --print-to-pdf flag hangs on some
// browsers, e.g. Brave).
async function printPdf(browserPath, input, output, profile) {
  const { spawn } = require('child_process');
  const proc = spawn(browserPath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const deadline = Date.now() + 30000;
    while (!fs.existsSync(portFile) || !fs.readFileSync(portFile, 'utf8').includes('\n')) {
      if (Date.now() > deadline) throw new Error('the browser did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('no DevTools connection')); });

    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method) {
        events.forEach((fn) => fn(msg));
      }
    };
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
      const msgId = ++id;
      pending.set(msgId, { res, rej });
      ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    const loaded = new Promise((res) => events.push((m) => m.method === 'Page.loadEventFired' && m.sessionId === sessionId && res()));
    await send('Page.navigate', { url: 'file:///' + input.replace(/\\/g, '/') }, sessionId);
    await loaded;
    const { data } = await send('Page.printToPDF', {
      printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;font-size:8px;color:#64748b;text-align:center;font-family:Arial">SecurTap User Manual · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    }, sessionId);
    fs.writeFileSync(output, Buffer.from(data, 'base64'));
    await send('Browser.close').catch(() => {});
    ws.close();
  } finally {
    setTimeout(() => { try { proc.kill(); } catch { /* already closed */ } }, 1500).unref();
  }
}
