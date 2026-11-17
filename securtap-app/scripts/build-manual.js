#!/usr/bin/env node
// Turns ../USER_MANUAL.txt (the one manual you edit) into
// src/content/userManual.js, which Settings > User Manual displays.
//
//   npm run manual
//
// Run it after every edit to USER_MANUAL.txt, then reload the app.
// Recognised layout in the .txt file:
//   ===== / "N. TITLE" / =====   chapter
//   Title + line of ----        sub-heading
//   ALL CAPS LINE               sub-heading
//   - item, * item, 1. item, a. item          list items
//   term<3+ spaces>description, term .... description   two-column rows
//   lines with "->" arrows      diagram (shown in a fixed-width box)
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../../USER_MANUAL.txt');
const OUT = path.resolve(__dirname, '../src/content/userManual.js');

const text = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
const lines = text.split('\n');

const RULE = /^={10,}\s*$/;
const DASHES = /^\s*-{3,}\s*$/;
const BULLET = /^(\s*)(-|\*|\d{1,2}\.|[a-z]\.)\s+(.*)$/;
const DOTS = /^(\s*)(\S.*?)\s\.{3,}\s(.+)$/;
const TWO_COL = /^(\s*)(\S.*?\S|\S)\s{3,}(\S.*)$/;
const indentOf = (l) => l.match(/^\s*/)[0].length;
const isCapsHeading = (l) =>
  indentOf(l) <= 4 && /[A-Z]/.test(l) && !/[a-z]/.test(l) && l.trim().length < 60;
// Lines that start something new (never glued onto a paragraph).
const startsBlock = (l) => BULLET.test(l) || DOTS.test(l) || TWO_COL.test(l) || isDiagram(l);
const isDiagram = (l) => / -> /.test(l) && /\S\s{2,}\S/.test(l.trim());

// 1) Split into chapters.
const chapters = [];
let meta = { title: '', subtitle: '', version: '' };
for (let i = 0; i < lines.length; i++) {
  if (RULE.test(lines[i]) && i + 2 < lines.length && RULE.test(lines[i + 2])) {
    const m = lines[i + 1].trim().match(/^(\d+)\.\s+(.*)$/);
    if (m) {
      chapters.push({ number: Number(m[1]), title: m[2], start: i + 3 });
      i += 2;
    } else if (!meta.title && lines[i + 1].trim()) {
      // Header block: title, subtitle
      meta.title = lines[i + 1].trim();
      meta.subtitle = (lines[i + 2] && !RULE.test(lines[i + 2]) ? lines[i + 2] : '').trim();
    }
  }
}
// Header block is "=== / TITLE / subtitle / ===": read it directly.
if (RULE.test(lines[0])) {
  meta.title = lines[1].trim();
  meta.subtitle = lines[2].trim();
}
const versionLine = lines.find((l) => /^Version\s/.test(l));
if (versionLine) meta.version = versionLine.split(/\s{3,}/)[0].trim();

chapters.forEach((c, idx) => {
  let end = idx + 1 < chapters.length ? chapters[idx + 1].start - 3 : lines.length;
  const body = lines.slice(c.start, end);
  // Drop the closing "End of manual" frame.
  while (body.length && (RULE.test(body[body.length - 1]) || !body[body.length - 1].trim() || /End of manual/.test(body[body.length - 1]))) {
    body.pop();
  }
  c.blocks = parseBody(body);
  delete c.start;
});

// 2) Parse one chapter body into blocks.
function parseBody(body) {
  const blocks = [];
  let current = null; // block that continuation lines append to
  let contIndent = 0;

  const push = (b, indent) => {
    blocks.push(b);
    current = b;
    contIndent = indent;
  };

  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    if (!line.trim()) {
      current = null;
      continue;
    }
    if (DASHES.test(line)) continue;

    // Sub-heading with underline
    if (i + 1 < body.length && DASHES.test(body[i + 1])) {
      push({ type: 'heading', text: line.trim() }, 0);
      current = null;
      continue;
    }
    if (isCapsHeading(line) && !TWO_COL.test(line)) {
      push({ type: 'heading', text: line.trim() }, 0);
      current = null;
      continue;
    }

    // Diagram: keep consecutive diagram-ish lines together, fixed width
    if (isDiagram(line)) {
      const pre = [line];
      while (i + 1 < body.length && body[i + 1].trim() && !BULLET.test(body[i + 1])) {
        pre.push(body[++i]);
      }
      const min = Math.min(...pre.map(indentOf));
      push({ type: 'pre', text: pre.map((l) => l.slice(min)).join('\n') }, 0);
      current = null;
      continue;
    }

    const ind = indentOf(line);

    // Continuation of the previous item / row / paragraph
    const continues = current && (
      current.type === 'text'
        ? ind === current.indent && !startsBlock(line) && !isCapsHeading(line)
        : ind >= contIndent && ind > 0 && !BULLET.test(line)
    );
    if (continues) {
      const t = line.trim();
      if (current.type === 'row') current.desc = current.desc ? `${current.desc} ${t}` : t;
      else current.text = `${current.text} ${t}`;
      continue;
    }

    let m = line.match(DOTS);
    if (m) {
      push({ type: 'row', term: m[2].trim(), desc: m[3].trim() }, line.indexOf(m[3]) - 2);
      continue;
    }

    m = line.match(BULLET);
    if (m) {
      const marker = m[2];
      const level = m[1].length >= 6 ? 1 : 0;
      push(
        { type: 'item', marker: marker === '-' || marker === '*' ? '•' : marker, level, text: m[3].trim() },
        m[1].length + marker.length + 1
      );
      continue;
    }

    m = line.match(TWO_COL);
    if (m && ind <= 6) {
      push({ type: 'row', term: m[2].trim(), desc: m[3].trim() }, line.indexOf(m[3]) - 2);
      continue;
    }

    // A short term alone on its line whose description starts on the next,
    // deeper-indented line (e.g. "Push notifications").
    const next = body[i + 1] || '';
    if (ind <= 6 && next.trim() && indentOf(next) >= ind + 8 && !BULLET.test(next) && line.trim().length < 30) {
      push({ type: 'row', term: line.trim(), desc: '' }, indentOf(next) - 2);
      continue;
    }

    push({ type: 'text', text: line.trim(), indent: ind }, ind + 1);
  }
  blocks.forEach((b) => delete b.indent);
  return blocks;
}

const out =
  '// GENERATED by scripts/build-manual.js from USER_MANUAL.txt. Do not edit by hand:\n' +
  '// edit USER_MANUAL.txt, then run `npm run manual`.\n' +
  `export const MANUAL_META = ${JSON.stringify(meta, null, 2)};\n\n` +
  `export const MANUAL = ${JSON.stringify(chapters, null, 2)};\n`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);
console.log(`User manual: ${chapters.length} chapters -> ${path.relative(process.cwd(), OUT)}`);
