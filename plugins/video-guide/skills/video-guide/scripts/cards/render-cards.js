// Motion title cards, rendered with HyperFrames (HTML + GSAP, rendered locally by headless Chrome
// and ffmpeg; no account, no API key). Optional: without HyperFrames the video keeps the built-in
// cards drawn by overlay.js, so this script warns and exits 0 instead of failing the build.
//
//   node cards/render-cards.js cards.json out/cards        ->  out/cards/<id>.mp4, one per card
//   node assemble.js out.mp4 --cards out/cards              (make.js: --cards-spec cards.json)
//
// cards.json (see example/cards.example.json):
//   { "brand": "Acme", "guide": "Getting started", "kicker": "Chapter", "of": "of",
//     "accent": "#e4572e", "bg": "#f4f5f7", "fg": "#16181d",       palette, all optional
//     "fontFile": "fonts/MyFace.woff2",                            optional, a .woff2 you may embed
//     "template": "my-card.html",                                  optional, default cards/card.html
//     "cliVersion": "0.10.15",                                     optional, pin the HyperFrames CLI
//     "cards": [ { "id": "intro", "end": 6, "vars": { "kind": "intro", "title": "...", "sub": "..." } },
//                { "id": "ch1", "vars": { "num": 1, "total": 3, "title": "...", "sub": "..." } },
//                { "id": "outro", "end": 5, "vars": { "kind": "outro", "title": "..." } } ] }
// A card's id is the id the scenario's kit.titleCard gives it: "ch<N>" for "N. Title", "intro" for
// an unnumbered card before the first chapter, "outro" after it, or { card: "<id>" } explicitly.
// `end` is the clip length in seconds (default 4.5); a piece longer than its clip holds the last frame.
//
// Where HyperFrames is found, in this order:
//   HYPERFRAMES_CLI=<path to plugin-cli.mjs>, or the skill installed in the working folder with
//   `npx skills add heygen-com/hyperframes --skill hyperframes` (.agents/skills or .claude/skills).
// HyperFrames needs Node 22.19+. It is run with its telemetry, update checks and auto-installs off.
// Cached: a card is rendered again only when its variables, the template, the font or cliVersion
// change. After upgrading HyperFrames without a cliVersion pin, delete the clips to re-render them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const [specFile, outDir] = process.argv.slice(2);
if (!specFile || !outDir) { console.error('usage: node render-cards.js <cards.json> <out dir>'); process.exit(1); }
const S = JSON.parse(fs.readFileSync(specFile, 'utf8'));
const specDir = path.dirname(path.resolve(specFile));
// Skipping also clears clips left by an earlier run, so they cannot be used for a spec they no longer match.
const skip = (why) => {
  if (fs.existsSync(outDir)) for (const f of fs.readdirSync(outDir)) if (f.endsWith('.mp4') || f.endsWith('.key')) fs.rmSync(path.join(outDir, f));
  console.warn(`WARNING: motion cards skipped (${why}); the built-in title cards are used`);
  process.exit(0);
};

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 19)) skip(`HyperFrames needs Node 22.19 or newer, this is ${process.versions.node}`);
const cli = [process.env.HYPERFRAMES_CLI, '.agents/skills/hyperframes/scripts/plugin-cli.mjs', '.claude/skills/hyperframes/scripts/plugin-cli.mjs']
  .filter(Boolean).map((p) => path.resolve(p)).find((p) => fs.existsSync(p));
if (!cli) skip('HyperFrames not installed here: npx skills add heygen-com/hyperframes --skill hyperframes');

const template = S.template ? path.resolve(specDir, S.template) : path.join(__dirname, 'card.html');
const fontFile = S.fontFile ? path.resolve(specDir, S.fontFile) : '';
if (fontFile && !fs.existsSync(fontFile)) { console.error(`fontFile not found: ${fontFile}`); process.exit(1); }

// The HyperFrames project: one composition (the template), its font, nothing else. It lives next to
// the clips and is rewritten on every run, so a project left from an earlier template cannot leak in.
const proj = path.resolve(outDir, '.proj');
fs.mkdirSync(path.join(proj, 'assets', 'fonts'), { recursive: true });
const projFont = path.join(proj, 'assets', 'fonts', 'card.woff2');
if (fontFile) fs.copyFileSync(fontFile, projFont); else fs.rmSync(projFont, { force: true });
// Without a font file the CardFont rule and name are dropped: the renderer then neither asks for a
// missing file nor warns about an unknown family, and uses its bundled Inter (same look on any machine).
const html = fs.readFileSync(template, 'utf8');
fs.writeFileSync(path.join(proj, 'index.html'), fontFile ? html
  : html.replace(/@font-face\s*\{[^}]*card\.woff2[^}]*\}/, '').replace(/"CardFont",\s*/g, ''));
fs.writeFileSync(path.join(proj, 'hyperframes.json'), JSON.stringify({ paths: { assets: 'assets' }, media: { autoProxy: true } }, null, 2));

// The ElevenLabs key is not passed on: HyperFrames has no use for it.
const { ELEVENLABS_API_KEY: _unused, ...clean } = process.env;
const env = { ...clean, DO_NOT_TRACK: '1', HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_NO_AUTO_INSTALL: '1', HYPERFRAMES_NO_OPTIONAL_INSTALL: '1' };
const shared = ['brand', 'guide', 'kicker', 'of', 'accent', 'bg', 'surface', 'fg', 'muted', 'hair'];
const base = Object.fromEntries(shared.filter((k) => S[k] !== undefined).map((k) => [k, S[k]]));
const stamp = crypto.createHash('sha1').update(fs.readFileSync(path.join(proj, 'index.html'))).update(fontFile ? fs.readFileSync(fontFile) : '').update(String(S.cliVersion || '')).digest('hex');
let made = 0;
for (const c of S.cards || []) {
  if (!/^[\w-]+$/.test(c.id || '')) { console.error(`card id must be letters, digits, - or _ (got "${c.id}")`); process.exit(1); }
  const vars = { kind: 'chapter', ...base, ...c.vars };
  const end = Number(c.end || 4.5);
  const key = crypto.createHash('sha1').update(stamp).update(JSON.stringify(vars)).update(String(end)).digest('hex').slice(0, 16);
  const out = path.resolve(outDir, `${c.id}.mp4`);
  const keyFile = out.replace(/\.mp4$/, '.key');
  if (fs.existsSync(out) && fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key) { console.log(`${c.id}: up to date`); continue; }
  const t = Date.now();
  const args = [cli, ...(S.cliVersion ? ['--cli-version', String(S.cliVersion)] : []),
    'render', '--variables', JSON.stringify(vars), '--fps', '50', '--quality', 'delivery', '--end', String(end), '-o', out, '--quiet'];
  const r = spawnSync(process.execPath, args, { cwd: proj, env, stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.status !== 0 || !fs.existsSync(out)) { console.error(`${c.id}: render failed (HyperFrames exit ${r.status})`); process.exit(1); }
  fs.writeFileSync(keyFile, key);
  made += 1;
  console.log(`${c.id}: rendered in ${((Date.now() - t) / 1000).toFixed(0)} s`);
}
console.log(`cards: ${made} rendered, ${(S.cards || []).length - made} up to date -> ${outDir}`);
