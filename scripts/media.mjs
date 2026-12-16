#!/usr/bin/env node
// One pipeline for every image void ships outside the app: README / docs pages
// (docs/media) and the info pages of the site (landing/img). Rules live in
// rules/VOID_STYLE_GUIDE.md, section «Медиа». In short: the same 2px corners and
// 1px #2a2a2f hairline as the app, no shadows, no rounded "mac window" frames.
//
//   node scripts/media.mjs            everything
//   node scripts/media.mjs ui         README buttons, pills, cards, titles, stack
//   node scripts/media.mjs shots      framed screenshots and diagrams
//
// Screenshots are framed from bare sources in media-src/ (local, not in git:
// raw captures are tens of MB). Missing sources are skipped with a warning.
// Needs: playwright (devDependency) and cwebp (brew install webp).
import { chromium } from "playwright";
import { writeFileSync, rmSync, mkdtempSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const FONT = pathToFileURL(join(ROOT, "public/static/fonts")).href;
const SRC = join(ROOT, "media-src");
const TMP = mkdtempSync(join(tmpdir(), "void-media-"));
const ONLY = process.argv[2];

/* ---- the rules (mirror the app: rules/VOID_STYLE_GUIDE.md §3 and «Медиа») ---- */
const RADIUS = 2;            // css px at the size the image is shown
const HAIRLINE = "#2a2a2f";  // --fg-4
const MAX_W = 1760;          // screenshot file width cap (2x of a ~880px README column)
const UI_SCALE = 3;          // README buttons/pills/cards render at 3x: markdown width = png width / 3
// transparent gutter around every README image: GitHub markdown has no margins,
// so this is the spacing between inline images, and it keeps the visible edges
// of screenshots and cards on one line. Site pages get 0: CSS does the spacing.
const GUTTER = { readme: 5, landing: 0 };
// per target padding, top right bottom left. float = <img align="left"> in README:
// the same 5px gutter plus air between the image and the text that wraps it
const PAD = { readme: [5, 5, 5, 5], float: [5, 28, 5, 5], landing: [0, 0, 0, 0] };

/* ---- screenshots: [source in media-src, output, display, target] ----
   display = css width the image is shown at. Radius and hairline are scaled
   from it, so they read as 2px / 1px on screen whatever the file resolution.

   README sizing — one scale for everything, so the page reads as one piece:
   - README chrome (buttons, pills, cards): 1:1, 1 css px = 1 px on screen.
   - app screenshots: APP_K = 0.8 — app text at 80% of its real size (14px body
     → 11.2px, about the README's own small text). display = source px / capture
     dpr × APP_K, so a dialog never gets blown up to fill a slot. The hero is the
     one capped by the column (the 1280px app in 870px, 0.68): it can't grow.
   - diagrams (drawn at 1600 css px, labels 22–26px): DIAGRAM_K puts a 26px
     label at the app's body text on screenshots (14px × APP_K).
   - the gallery is the one exception: thumbnails of a set, scale follows layout.
   Site pages keep fixed slots set by article.css (680 / 600 / 520). */
const README_COL = 880;
const README_BOX = README_COL - 2 * GUTTER.readme; // full-width content box
const APP_K = 0.8;
const DIAGRAM_K = (14 * APP_K) / 26;
const app = (dpr = 2) => ({ k: APP_K, dpr });       // captured at deviceScaleFactor 2
const diagram = { k: DIAGRAM_K, dpr: 2 };
const SHOTS = [];
for (const l of ["en", "ru"]) {
  const r = (name, display, target = "readme") => SHOTS.push([`readme/${name}_${l}.png`, `docs/media/${name}_${l}.webp`, display, target]);
  r("room-chat", README_BOX); // the hero: always the full column
  r("how-scheme", diagram);
  r("how-mesh", diagram);
  r("how-relay", diagram);
  // small shots float left with the text on the right (PAD.float)
  r("security-code", app(), "float");
  r("friends-panel", app(), "float");
  const s = (name, display) => SHOTS.push([`landing/${name}_${l}.png`, `landing/img/${name}_${l}.webp`, display, "landing"]);
  s("room-call", 680);
  s("room-share", 680);
  s("room-alt", 680);
  s("room-link", 600);    // .article-figure.is-mid
  s("safety-code", 520);  // .article-figure.is-narrow
}

/* ---- README ui assets ---- */
const line = (d) => `<svg class="ln" viewBox="0 0 24 24">${d}</svg>`;
// line icons in the style of lucide (ISC); OS logos are the ones on the landing
const ICON = {
  app: line(`<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20M6 6.5h.01M9 6.5h.01"/>`),
  download: line(`<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>`),
  how: line(`<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>`),
  globe: line(`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"/>`),
  lang: line(`<path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"/>`),
  back: line(`<path d="m15 18-6-6 6-6"/>`),
  user: line(`<circle cx="12" cy="8" r="4"/><path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/>`),
  // the app's support heart (settings → support), filled in its pink
  heart: `<svg class="fl ht" viewBox="0 0 24 24"><path d="M12 21s-7-4.35-9.5-8.5C.7 9 2.6 5 6.2 5c2 0 3.4 1.1 4.3 2.4l1.5 2 1.5-2C14.4 6.1 15.8 5 17.8 5c3.6 0 5.5 4 3.7 7.5C19 16.65 12 21 12 21z"/></svg>`,
  doc: line(`<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8"/>`),
  windows: `<svg class="fl" viewBox="0 0 24 24" style="width:20px;height:20px;margin:0 2px"><path d="M0 3.4 9.8 2v9.4H0zM11 1.9 24 0v11.3H11zM0 12.6h9.8V22L0 20.6zM11 12.6h13V24l-13-1.9z"/></svg>`,
  macos: `<svg class="fl" viewBox="0 0 24 24"><path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>`,
};

const ARROW = `<svg class="ar" viewBox="0 0 16 16"><path d="M5 11 11 5M6 5h5v5"/></svg>`;

const CSS = `
@font-face{font-family:jb;src:url(${FONT}/JetBrainsMono-Regular.woff2)}
@font-face{font-family:jb;font-weight:300;src:url(${FONT}/JetBrainsMono-Light.woff2)}
html,body{margin:0;background:transparent}
#w{display:inline-block;padding:${GUTTER.readme}px}
.box{box-sizing:border-box;background:#121215;border:1px solid ${HAIRLINE};border-radius:${RADIUS}px;font-family:jb,monospace;color:#e6e6e8}
svg{flex:none}
.ln{width:24px;height:24px;fill:none;stroke:#e6e6e8;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.fl{width:24px;height:24px;fill:#e6e6e8}
.ar{width:16px;height:16px;fill:none;stroke:#8a8a90;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.s{font-size:11px;letter-spacing:.06em;color:#8a8a90;line-height:1.3}
.t{font-size:16px;letter-spacing:.08em;font-weight:300;line-height:1.25}
.k{font-size:10px;letter-spacing:.14em;color:#5faa7a;margin-bottom:4px}
.b{height:62px;display:flex;align-items:center;gap:14px;padding:0 18px}
.b .t{font-size:14px;letter-spacing:.06em;font-weight:400;margin-top:2px}
/* every card shares one type scale; README sets them at the exact width they
   were rendered for (CARD_FULL at 100%, CARD_HALF at 49.6%), so the text comes
   out the same size on all of them */
.c{height:62px;padding:0 18px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.c .t{font-size:14px;letter-spacing:.06em;font-weight:400}
.c .s{font-size:11px;margin-top:4px}
.pl{display:inline-flex;align-items:center;gap:9px;height:38px;padding:0 15px 0 13px;font-size:12.5px;letter-spacing:.08em;white-space:nowrap}
.pl .ln{width:15px;height:15px;stroke-width:1.6}
.pl .ht{width:15px;height:15px;fill:#e26b7a}
.st{width:870px;padding:16px 18px;display:grid;grid-template-columns:repeat(4,1fr);gap:16px}
.lab{font-size:10px;letter-spacing:.16em;color:#4d4d54;margin-bottom:9px}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{font-size:12px;letter-spacing:.04em;color:#c9c9cd;border:1px solid ${HAIRLINE};background:#16161a;border-radius:${RADIUS}px;padding:4px 8px}
.fd{width:870px;height:28px;display:flex;align-items:center;gap:14px}
.fd b{flex:1;height:1px}
.fd i{width:10px;height:10px;border-radius:50%;box-sizing:border-box;border:1.5px solid}`;

const T = {
  en: {
    nav: [["app", "open in browser"], ["download", "download"], ["how", "how it works"], ["globe", "website"]],
    lang: "русский", back: "back to readme", support: "support the developer",
    btn: { web: ["open in browser", "web"], windows: ["download for", "windows"], macos: ["download for", "macos"] },
    stack: [["server", ["node.js 20", "express", "ws"]], ["client", ["vanilla js", "WebRTC", "Web Audio", "RNNoise"]], ["desktop", ["tauri 2", "rust"]], ["infra", ["docker", "caddy", "coturn"]]],
    codemap: ["code map", "where everything lives in the repo"],
    article: ["habr · in russian", "how i accidentally built a voice chat that can't be wiretapped"],
    cards: { architecture: ["architecture", "the server, the mesh, the relay, the code"], security: ["security", "how to report a vulnerability"], contributing: ["contributing", "issues, pull requests, ground rules"], releases: ["releases", "the latest build and what's new in it"] },
  },
  ru: {
    nav: [["app", "открыть в браузере"], ["download", "скачать"], ["how", "как это устроено"], ["globe", "сайт"]],
    lang: "english", back: "назад к readme", support: "поддержать разработчика",
    btn: { web: ["открыть в браузере", "веб"], windows: ["скачать для", "windows"], macos: ["скачать для", "macos"] },
    stack: [["сервер", ["node.js 20", "express", "ws"]], ["клиент", ["vanilla js", "WebRTC", "Web Audio", "RNNoise"]], ["desktop", ["tauri 2", "rust"]], ["инфра", ["docker", "caddy", "coturn"]]],
    codemap: ["карта кода", "где что лежит в репозитории"],
    article: ["хабр", "как я случайно создал голосовой чат, который невозможно прослушать"],
    cards: { architecture: ["архитектура", "сервер, mesh, релей, код безопасности"], security: ["безопасность", "как сообщить об уязвимости"], contributing: ["как помочь проекту", "issues, pull requests, правила"], releases: ["релизы", "свежая сборка и что в ней нового"] },
  },
};
const NAV = ["web", "download", "how", "site"];
// full-width box = column minus the gutter; a half box fills 49.6% with its gutter
const CARD_FULL = README_BOX;
const CARD_THIRD = Math.round(README_COL * 0.326 - 2 * GUTTER.readme); // download buttons, 32.6% each (3 + two spaces fit one row)
const CARD_HALF = Math.round(README_COL * 0.496 - 2 * GUTTER.readme);

const browser = await chromium.launch();

async function ui() {
  const page = await browser.newPage({ deviceScaleFactor: UI_SCALE, viewport: { width: 1000, height: 400 } });
  const OUT = join(ROOT, "docs/media");
  async function shot(html, name) {
    const file = join(TMP, "a.html");
    writeFileSync(file, `<!doctype html><meta charset=utf-8><style>${CSS}</style><div id="w">${html}</div>`);
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    await page.locator("#w").screenshot({ path: join(OUT, name + ".png"), omitBackground: true });
  }
  const pill = (icon, text) => `<div class="box pl">${ICON[icon]}${text}</div>`;
  const card = (w, title, sub, kicker) =>
    `<div class="box c" style="width:${w}px"><div>${kicker ? `<div class="k">${kicker}</div>` : ""}<div class="t">${title}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>${ARROW}</div>`;

  // footer pills share one width so the pair sits dead center
  const foot = (icon, text) => `<div class="box pl" style="width:250px;justify-content:center">${ICON[icon]}${text}</div>`;
  await shot(foot("user", "crafted by jettsba"), "pill-crafted");
  await shot(foot("doc", "AGPL-3.0 license"), "pill-license");

  // README title: the app's own header lockup (eclipse + wordmark) on one
  // line, inside <h1> with alt="void". dark keeps the eclipse glow, light has none
  for (const [theme, c, glow] of [["dark", "#e6e6e8", "drop-shadow(0 0 4px rgba(255,255,255,.28)) drop-shadow(0 0 12px rgba(245,245,247,.16))"], ["light", "#1f2328", "none"]])
    await shot(`<div style="display:flex;align-items:center;gap:18px;padding:10px;font-family:jb,monospace;font-weight:300;font-size:30px;letter-spacing:.18em;color:${c};line-height:1">
      <i style="width:40px;height:40px;border-radius:50%;box-sizing:border-box;border:2.25px solid ${c};filter:${glow}"></i><span style="margin-top:-7px;margin-right:-.18em">void</span></div>`, `lockup-${theme}`);

  // footer divider: a hairline that fades out at both ends, with the void
  // eclipse in the middle. only above the footer, nowhere else
  for (const [theme, ln, ring] of [["dark", "#30363d", "#6e7681"], ["light", "#d0d7de", "#8c959f"]])
    await shot(`<div class="fd"><b style="background:linear-gradient(90deg,transparent,${ln})"></b><i style="border-color:${ring}"></i><b style="background:linear-gradient(90deg,${ln},transparent)"></b></div>`, `divider-footer-${theme}`);

  // page titles: GitHub underlines h1/h2 and that line can't be styled, so titles are
  // images (a dark and a light variant for <picture>) and sections use h3 + divider.png
  const TITLES = {
    "title-void": ["void", 34],
    "title-architecture_en": ["how void works"], "title-architecture_ru": ["как устроен void"],
    "title-security_en": ["security policy"], "title-security_ru": ["политика безопасности"],
    "title-contributing_en": ["contributing"], "title-contributing_ru": ["как помочь проекту"],
    "title-conduct_en": ["code of conduct"], "title-conduct_ru": ["правила общения"],
  };
  for (const [name, [text, size = 28]] of Object.entries(TITLES))
    for (const [theme, color] of [["dark", "#e6e6e8"], ["light", "#1f2328"]])
      await shot(`<div style="font-family:jb,monospace;font-weight:300;font-size:${size}px;letter-spacing:.12em;color:${color};line-height:1.2;padding:0 2px">${text}</div>`, `${name}-${theme}`);
  for (const [l, t] of Object.entries(T)) {
    for (const [i, [icon, text]] of t.nav.entries()) await shot(pill(icon, text), `pill-nav-${NAV[i]}_${l}`);
    await shot(pill("lang", t.lang), `pill-lang-${l === "en" ? "ru" : "en"}`);
    await shot(pill("back", t.back), `pill-back_${l}`);
    await shot(`<div class="box pl">${ICON.heart}${t.support}</div>`, `pill-support_${l}`);
    for (const [k, [s, big]] of Object.entries(t.btn))
      await shot(`<div class="box b" style="width:${CARD_THIRD}px">${ICON[k === "web" ? "globe" : k]}<div><div class="s">${s}</div><div class="t">${big}</div></div></div>`, `btn-${k}_${l}`);
    await shot(`<div class="box st">${t.stack.map(([lab, xs]) => `<div><div class="lab">${lab}</div><div class="chips">${xs.map((x) => `<span class="chip">${x}</span>`).join("")}</div></div>`).join("")}</div>`, `stack_${l}`);
    await shot(card(CARD_FULL, ...t.codemap), `card-codemap_${l}`);
    await shot(card(CARD_FULL, t.article[1], null, t.article[0]), `card-article_${l}`);
    for (const [k, [title, sub]] of Object.entries(t.cards)) await shot(card(CARD_HALF, title, sub), `card-${k}_${l}`);
  }
  await page.close();
  console.log("ui assets → docs/media");
}

/* Frame = the screenshot in a box with the app's own corner and hairline,
   rendered by the browser at the scale the file is shown at. The border sits
   on top of the image (inset), so it eats nothing from the layout. */
const FRAME_CSS = `
  html,body{margin:0;background:transparent}
  #w{display:inline-block}
  .f{position:relative;border-radius:${RADIUS}px;overflow:hidden}
  .f img{display:block;width:100%;height:100%}
  .f i{position:absolute;inset:0;border:1px solid ${HAIRLINE};border-radius:${RADIUS}px}`;
const tile = (file, style) => `<div class="f" style="${style}"><img src="${pathToFileURL(file).href}"><i></i></div>`;
const sizeOf = (file) => JSON.parse(execFileSync("python3", ["-c",
  `from PIL import Image;import json,sys;im=Image.open(sys.argv[1]);print(json.dumps([im.width,im.height]))`, file]));

async function render(html, cssW, cssH, scale, out) {
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: Math.ceil(cssW), height: Math.ceil(cssH) } });
  const f = join(TMP, "f.html");
  writeFileSync(f, `<!doctype html><style>${FRAME_CSS}</style>${html}`);
  await page.goto(pathToFileURL(f).href);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const png = join(TMP, "f.png");
  await page.locator("#w").screenshot({ path: png, omitBackground: true });
  await page.close();
  // lossless only: lossy webp bands the dark gradients
  execFileSync("cwebp", ["-quiet", "-lossless", "-z", "9", "-exact", png, "-o", join(ROOT, out)]);
  console.log(out);
}

/* README gallery: one image, because GitHub markdown can't lay out a grid —
   inline images get baseline gaps and uneven spacing. Rows keep their tiles
   at equal height (flex-grow = aspect ratio), GAP between everything.
   Row 1: screen share (the hero of the set) + phone. Row 2: cameras + friends. */
const GALLERY = [["screen-share", "phone"], ["cameras", "friends"]];
const GAP = 12;
async function gallery(l) {
  const files = GALLERY.flat().map((n) => join(SRC, `readme/${n}_${l}.png`));
  const lost = files.filter((f) => !existsSync(f));
  if (lost.length) return console.warn(`gallery_${l} skipped, missing: ${lost.join(", ")}`);
  const W = README_COL - 2 * GUTTER.readme;
  let H = 0, rows = "";
  for (const row of GALLERY) {
    const ar = row.map((n) => { const [w, h] = sizeOf(join(SRC, `readme/${n}_${l}.png`)); return w / h; });
    const h = (W - GAP * (row.length - 1)) / ar.reduce((x, y) => x + y, 0);
    rows += `<div style="display:flex;gap:${GAP}px;height:${h}px">${row.map((n, i) =>
      `<div style="flex:${ar[i]} 1 0;min-width:0">${tile(join(SRC, `readme/${n}_${l}.png`), "height:100%")}</div>`).join("")}</div>`;
    H += h;
  }
  H += GAP * (GALLERY.length - 1);
  const g = GUTTER.readme;
  await render(`<div id="w" style="padding:${g}px"><div style="width:${W}px;display:flex;flex-direction:column;gap:${GAP}px">${rows}</div></div>`,
    W + 2 * g, H + 2 * g, MAX_W / (W + 2 * g), `docs/media/gallery_${l}.webp`);
}

async function shots() {
  const missing = [], widths = {};
  for (let [src, out, display, target] of SHOTS) {
    const file = join(SRC, src);
    if (!existsSync(file)) { missing.push(src); continue; }
    const [w, h] = sizeOf(file);
    if (typeof display === "object") display = w / display.dpr * display.k;
    const [pt, pr, pb, pl] = PAD[target];
    // README width in markdown, as % of the column (image includes the padding)
    if (target !== "landing") widths[out] = `${+((display + pl + pr) / README_COL * 100).toFixed(1)}%`;
    const cssH = display * h / w;
    await render(`<div id="w" style="padding:${pt}px ${pr}px ${pb}px ${pl}px">${tile(file, `width:${display}px;height:${cssH}px`)}</div>`,
      display + pl + pr, cssH + pt + pb, Math.min(w, MAX_W) / display, out);
  }
  for (const l of ["en", "ru"]) await gallery(l);
  if (missing.length) console.warn(`skipped, no source in media-src/: ${missing.join(", ")}`);
  writeFileSync(join(SRC, "widths.json"), JSON.stringify(widths, null, 2));
  console.log("markdown widths → media-src/widths.json");
}

if (!ONLY || ONLY === "ui") await ui();
if (!ONLY || ONLY === "shots") await shots();
await browser.close();
rmSync(TMP, { recursive: true, force: true });
