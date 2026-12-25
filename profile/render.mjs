// render.mjs — vẽ mọi thẻ thành SVG (sáng + tối) và ghi README.md.
//
// Nguyên tắc GitHub: thẻ được nạp như ảnh, nên không có JavaScript, không có
// hover, không nạp tệp ngoài. Mọi chuyển động phải là CSS keyframes nằm trong
// chính tệp SVG. Font nhúng base64, cắt còn đúng những ký tự thẻ dùng.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import * as simpleIcons from "simple-icons";
import subsetFont from "subset-font";

const here = dirname(fileURLToPath(import.meta.url));
const cardsDir = join(here, "cards");
mkdirSync(cardsDir, { recursive: true });

const config = JSON.parse(readFileSync(join(here, "config.json"), "utf8"));
const ghPath = join(here, "data", "github.json");
const gh = existsSync(ghPath)
  ? JSON.parse(readFileSync(ghPath, "utf8"))
  : { sample: true };

const SAMPLE = gh.sample !== false;

// Font: ưu tiên bản trong repo (tự chứa, chạy được trên runner), rồi mới tới
// font hệ thống. Runner Ubuntu không có JetBrains Mono, nên đường dẫn tuyệt đối
// một mình làm workflow chết ở bước render.
const FONT_CANDIDATES = {
  regular: [
    join(here, "fonts", "JetBrainsMono-Regular.ttf"),
    "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
  ],
  bold: [
    join(here, "fonts", "JetBrainsMono-Bold.ttf"),
    "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
  ],
};

function pickFont(weight) {
  const hit = FONT_CANDIDATES[weight].find((p) => existsSync(p));
  if (!hit) {
    throw new Error(
      `Không tìm thấy font ${weight}. Đặt JetBrainsMono-${weight === "bold" ? "Bold" : "Regular"}.ttf ` +
        `vào profile/fonts/ hoặc cài fonts-jetbrains-mono.`
    );
  }
  return hit;
}

// ── tiện ích ────────────────────────────────────────────────────────────────
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const num = (n) => new Intl.NumberFormat("vi-VN").format(n);

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Toàn bộ ký tự sẽ xuất hiện trong thẻ — dùng để cắt font.
const charset = new Set();
const track = (s) => {
  for (const ch of String(s)) charset.add(ch);
  return s;
};

// Băm ngắn từ chuỗi, kiểu git short hash.
function shortHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0").slice(0, 7);
}

// ── bảng màu ────────────────────────────────────────────────────────────────
function palette(mode) {
  const c = config.colors;
  return {
    card: c[mode].card,
    border: c[mode].border,
    text: c[mode].text,
    muted: c[mode].muted,
    accent: mode === "light" ? c.accentLight : c.accentDark,
    squares: mode === "light" ? c.squaresLight : c.squaresDark,
  };
}

// ── nhúng font ──────────────────────────────────────────────────────────────
const fontCache = new Map();
async function fontB64(weight) {
  if (fontCache.has(weight)) return fontCache.get(weight);
  const path = pickFont(weight);
  const text = [...charset].join("") + " ";
  const subset = await subsetFont(readFileSync(path), text, { targetFormat: "woff" });
  const b64 = subset.toString("base64");
  fontCache.set(weight, b64);
  return b64;
}

// ── CSS dùng chung trong mỗi SVG ────────────────────────────────────────────
function commonCss(p, fontRegular, fontBold) {
  return `
    @font-face{font-family:"JBM";font-weight:400;src:url(data:font/woff;base64,${fontRegular}) format("woff")}
    @font-face{font-family:"JBM";font-weight:700;src:url(data:font/woff;base64,${fontBold}) format("woff")}
    text{font-family:"JBM",ui-monospace,monospace;fill:${p.text}}
    .muted{fill:${p.muted}}
    .accent{fill:${p.accent}}
    .sq{fill:${p.squares[0]}}
    .pop{opacity:0;animation:pop var(--dur,4200ms) ease-out infinite both;animation-delay:var(--d,0ms)}
    @keyframes pop{0%{opacity:0;transform:scale(.55)}6%{opacity:1;transform:scale(1)}
      88%{opacity:1;transform:scale(1)}94%{opacity:0;transform:scale(.55)}100%{opacity:0;transform:scale(.55)}}
    @media(prefers-reduced-motion:reduce){
      .pop{animation:none !important;opacity:1 !important;transform:none !important}
      .fade{animation:none !important;opacity:1 !important}
      .grow{animation:none !important;transform:none !important}
    }`;
}

function svgFrame(w, h, p, body, extraCss = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">
<style>${extraCss}</style>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="${p.card}" stroke="${p.border}"/>
${body}
</svg>`;
}

// ── thẻ 1: header ───────────────────────────────────────────────────────────
// Ảnh cắt vuông quanh mặt, vẽ lại thành lưới ô vuông theo 5 bậc màu.
async function cardHeader(mode) {
  const p = palette(mode);
  const W = 1280, H = 420;
  const GRID = 40, CELL = 7, GAP = 2, STEP = CELL + GAP;
  const faceW = GRID * STEP;
  const faceX = 48, faceY = (H - faceW) / 2;

  // Đọc ảnh, cắt vuông giữa-trên (nơi có mặt), thu về 40x40, lấy độ sáng.
  const { data } = await sharp(join(here, "avatar.jpg"))
    .resize(GRID, GRID, { fit: "cover", position: "north" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const shades = p.squares; // 5 bậc: rỗng → đậm
  let cells = "";
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const v = data[y * GRID + x] / 255;
      // Nền sáng → ô rỗng; càng tối càng đậm.
      let idx = 0;
      if (v < 0.88) idx = 1;
      if (v < 0.68) idx = 2;
      if (v < 0.46) idx = 3;
      if (v < 0.24) idx = 4;
      const fill = idx === 0 ? p.squares[0] : shades[idx];
      const d = (x + y) * 9;
      cells += `<rect class="pop" x="${faceX + x * STEP}" y="${faceY + y * STEP}" width="${CELL}" height="${CELL}" rx="1.6" fill="${fill}" style="--d:${d}ms;--dur:13000ms"/>`;
    }
  }

  // Tên bằng lưới ô 5x7 pixel font.
  const NAME = track(config.name.toUpperCase());
  const GLYPHS = {
    K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    N: ["10001", "11001", "11001", "10101", "10011", "10011", "10001"],
    G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
    0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    3: ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
    4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  };

  const NCELL = 13, NGAP = 3, NSTEP = NCELL + NGAP;
  const nameX = faceX + faceW + 84;
  const nameY = 118;
  let nameSquares = "";
  let col = 0;
  const lettersW = NAME.length * 5 + (NAME.length - 1);
  const totalW = lettersW * NSTEP;
  const startX = nameX + Math.max(0, (W - nameX - 48 - totalW) / 2);

  let order = 0;
  for (const ch of NAME) {
    const g = GLYPHS[ch] || GLYPHS[" "];
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 5; x++) {
        if (g[y][x] !== "1") continue;
        // col đã nhảy 6 cột mỗi chữ (5 ô chữ + 1 ô cách), không nhân 6 lần nữa
        const px = startX + (col + x) * NSTEP;
        const py = nameY + y * NSTEP;
        const d = 900 + order * 26;
        order++;
        nameSquares += `<rect class="pop" x="${px}" y="${py}" width="${NCELL}" height="${NCELL}" rx="2" fill="${p.accent}" style="--d:${d}ms;--dur:13000ms"/>`;
      }
    }
    col += 6;
  }

  track(config.role);
  track(config.location);
  track("@" + config.username);

  const role = `<text class="muted" x="${startX}" y="${nameY + 7 * NSTEP + 34}" font-size="22">${esc(track(config.role))}</text>`;
  const loc = `<text class="muted" x="${startX}" y="${nameY + 7 * NSTEP + 66}" font-size="18">${esc(track(config.location))} · @${esc(config.username)}</text>`;

  return svgFrame(
    W, H, p,
    `<g>${cells}</g><g>${nameSquares}</g>${role}${loc}`,
    commonCss(p, await fontB64("regular"), await fontB64("bold"))
  );
}

// ── thẻ 2: about dạng git log ───────────────────────────────────────────────
async function cardAbout(mode) {
  const p = palette(mode);
  const W = 1280;
  const rowH = 62;
  const H = 78 + config.about.length * rowH + 26;
  const x0 = 48, dotX = 96, textX = 148;

  // Mốc thời gian thật: 0 ngày, 8 ngày, 34 ngày, 210 ngày trước.
  const offsets = [0, 8, 34, 210];
  const now = new Date();

  let rows = "";
  let line = "";
  config.about.forEach((a, i) => {
    const d = new Date(now.getTime() - (offsets[i] ?? i * 30) * 864e5);
    const date = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
    const hash = shortHash(a.text);
    track(hash); track(a.when); track(a.text); track(date);

    const y = 70 + i * rowH;
    const label = i === 0 ? "(HEAD -> main)" : "";
    track(label);

    rows += `<text class="accent" x="${x0}" y="${y}" font-size="17">*</text>`;
    rows += `<text x="${x0 + 22}" y="${y}" font-size="16" class="muted">${hash}</text>`;
    rows += `<text x="${x0 + 96}" y="${y}" font-size="16">${esc(a.text)}</text>`;
    if (label) rows += `<text x="${x0 + 100 + a.text.length * 9.6}" y="${y}" font-size="15" class="accent">${esc(label)}</text>`;
    rows += `<text x="${x0}" y="${y + 20}" font-size="13" class="muted">${esc(a.when)} · ${date}</text>`;

    if (i < config.about.length - 1) {
      line += `<line x1="${dotX}" y1="${y + 10}" x2="${dotX}" y2="${y + rowH - 6}" stroke="${p.border}" stroke-width="2" class="grow" style="transform-origin:${dotX}px ${y + 10}px;--d:${400 + i * 300}ms"/>`;
    }
  });

  track("git log --graph");
  const head = `<text x="${x0}" y="40" font-size="16" class="muted">git log --graph</text>`;

  return svgFrame(
    W, H, p,
    `${head}${line.replace(/class="grow"/g, 'class="pop"')}${rows}`,
    commonCss(p, await fontB64("regular"), await fontB64("bold"))
  );
}

// ── thẻ 4: stats (nửa rộng) ─────────────────────────────────────────────────
function cardStats(mode) {
  const p = palette(mode);
  const W = 630, H = 320;
  const items = [
    { label: "commit", value: gh.commits ?? 0 },
    { label: "PR", value: gh.prs ?? 0 },
    { label: "issue", value: gh.issues ?? 0 },
    { label: "sao", value: gh.stars ?? 0 },
    { label: "kho", value: gh.repos ?? 0 },
  ];
  const max = Math.max(...items.map((i) => i.value), 1);
  const baseY = H - 66;
  const slotW = (W - 96) / items.length;
  const blockH = 12, blockGap = 3, maxBlocks = 8;

  let body = `<text x="48" y="44" font-size="16" class="muted">số liệu</text>`;
  items.forEach((it, i) => {
    // Thang log để số nhỏ vẫn thấy.
    const norm = Math.log10(it.value + 1) / Math.log10(max + 1);
    const n = Math.max(1, Math.round(norm * maxBlocks));
    const cx = 48 + slotW * i + slotW / 2;
    track(num(it.value)); track(it.label);

    for (let b = 0; b < n; b++) {
      const y = baseY - (b + 1) * (blockH + blockGap);
      const shade = p.squares[Math.min(4, 1 + Math.round((b / Math.max(1, n - 1)) * 3))];
      body += `<rect class="pop" x="${cx - 22}" y="${y}" width="44" height="${blockH}" rx="2" fill="${shade}" style="--d:${i * 90 + b * 55}ms;--dur:12000ms"/>`;
    }
    body += `<text x="${cx}" y="${baseY + 26}" font-size="22" text-anchor="middle">${esc(num(it.value))}</text>`;
    body += `<text x="${cx}" y="${baseY + 50}" font-size="13" text-anchor="middle" class="muted">${esc(it.label)}</text>`;
  });

  if (SAMPLE) body += sampleTag(p, W);
  return svgFrame(W, H, p, body, commonCss(p, "", ""));
}

// ── thẻ 5: languages (nửa rộng) ─────────────────────────────────────────────
function cardLanguages(mode) {
  const p = palette(mode);
  const W = 630, H = 320;
  const langs = gh.languages || [];
  const CELL = 30, GAP = 6;
  const gridX = 48, gridY = 66;

  let body = `<text x="48" y="44" font-size="16" class="muted">ngôn ngữ · 100 ô, mỗi ô 1%</text>`;
  let order = 0;
  for (let i = 0; i < 100; i++) {
    const x = gridX + (i % 10) * (CELL + GAP);
    const y = gridY + Math.floor(i / 10) * (CELL + GAP);
    // Ô nào thuộc ngôn ngữ nào: cộng dồn phần trăm.
    let acc = 0, idx = 0;
    for (let k = 0; k < langs.length; k++) {
      acc += langs[k].percent;
      if (i < acc) { idx = k; break; }
      idx = k;
    }
    const l = langs[idx];
    const fill = l ? (idx === 0 ? p.accent : p.squares[Math.max(1, 4 - idx)]) : p.squares[0];
    body += `<rect class="pop" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="3" fill="${fill}" style="--d:${order * 14}ms;--dur:12000ms"/>`;
    order++;
  }

  // Chú giải.
  const legendX = gridX + 10 * (CELL + GAP) + 26;
  const legendW = W - legendX - 40;
  let ly = 78;
  langs.slice(0, 5).forEach((l, i) => {
    track(l.name);
    const shade = i === 0 ? p.accent : p.squares[Math.max(1, 4 - i)];
    body += `<rect x="${legendX}" y="${ly - 10}" width="11" height="11" rx="2" fill="${shade}"/>`;
    body += `<text x="${legendX + 18}" y="${ly}" font-size="14" class="muted">${esc(l.name)}</text>`;
    body += `<text x="${legendX + legendW}" y="${ly}" font-size="14" text-anchor="end">${l.percent.toFixed(1)}%</text>`;
    ly += 30;
  });

  if (SAMPLE) body += sampleTag(p, W);
  return svgFrame(W, H, p, body, commonCss(p, "", ""));
}

// ── thẻ 6: streak ───────────────────────────────────────────────────────────
function cardStreak(mode) {
  const p = palette(mode);
  const W = 1280, H = 260;
  const days = (gh.calendar || []).slice(-371);
  const CELL = 12, GAP = 3;
  const startX = 48, startY = 70;

  // Cột = tuần. 371 ngày ≈ 53 tuần.
  const weeks = [];
  for (const d of days) {
    const dt = new Date(d.date + "T00:00:00Z");
    const wd = (dt.getUTCDay() + 6) % 7; // thứ 2 = 0
    const wk = Math.floor((days.indexOf(d) + 7 - wd) / 7);
    if (!weeks[wk]) weeks[wk] = [];
    weeks[wk][wd] = d;
  }

  const lvl = (n) => (n === 0 ? 0 : n < 3 ? 1 : n < 6 ? 2 : n < 10 ? 3 : 4);
  let body = `<text x="48" y="44" font-size="16" class="muted">một năm đóng góp</text>`;
  let order = 0;
  weeks.forEach((w, wi) => {
    if (!w) return;
    for (let d = 0; d < 7; d++) {
      const day = w[d];
      if (!day) continue;
      const fill = p.squares[lvl(day.count)];
      body += `<rect class="pop" x="${startX + wi * (CELL + GAP)}" y="${startY + d * (CELL + GAP)}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}" style="--d:${order * 6}ms;--dur:14000ms"/>`;
      order++;
    }
  });

  const s = gh.streak || { current: 0, longest: 0 };
  const statsX = startX + weeks.length * (CELL + GAP) + 40;
  const fmt = (iso) => {
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    return `${d}.${m}.${y}`;
  };
  const rows = [
    ["tổng đóng góp", num(gh.totalContributions ?? 0)],
    ["chuỗi hiện tại", `${s.current} ngày`],
    ["chuỗi dài nhất", `${s.longest} ngày`],
    ["khoảng", `${fmt(s.longestStart)} – ${fmt(s.longestEnd)}`],
  ];
  rows.forEach(([k, v], i) => {
    track(k); track(v);
    body += `<text x="${statsX}" y="${startY + 16 + i * 34}" font-size="14" class="muted">${esc(k)}</text>`;
    body += `<text x="${statsX + 150}" y="${startY + 16 + i * 34}" font-size="17">${esc(v)}</text>`;
  });

  if (SAMPLE) body += sampleTag(p, W);
  return svgFrame(W, H, p, body, commonCss(p, "", ""));
}

// ── thẻ 7: projects ─────────────────────────────────────────────────────────
function cardProjectHeading(mode) {
  const p = palette(mode);
  track("kho mã");
  return svgFrame(
    1280, 96, p,
    `<text x="48" y="56" font-size="24">kho mã</text>
     <text x="150" y="56" font-size="15" class="muted">tự viết, không tính bản sao</text>`,
    commonCss(p, "", "")
  );
}

function cardProject(mode, proj, i) {
  const p = palette(mode);
  const W = 630, H = 190;
  track(proj.name); track(proj.description); track(proj.language);
  proj.tags.forEach(track);

  let body = `<text x="40" y="52" font-size="20">${esc(proj.name)}</text>`;
  body += `<text x="40" y="86" font-size="14" class="muted">${esc(proj.description.slice(0, 88))}${proj.description.length > 88 ? "…" : ""}</text>`;
  body += `<circle cx="46" cy="118" r="5" fill="${p.accent}"/>`;
  body += `<text x="60" y="123" font-size="14" class="muted">${esc(proj.language)}</text>`;

  let tx = 40;
  proj.tags.forEach((t) => {
    const w = t.length * 8.6 + 22;
    body += `<rect x="${tx}" y="140" width="${w}" height="26" rx="13" fill="none" stroke="${p.border}"/>`;
    body += `<text x="${tx + w / 2}" y="158" font-size="12" text-anchor="middle" class="muted">${esc(t)}</text>`;
    tx += w + 10;
  });

  // Toàn bộ thẻ là một khối bấm được: bọc <a> ngoài, ở README.
  return svgFrame(W, H, p, body, commonCss(p, "", ""));
}

// ── thẻ 8: links ────────────────────────────────────────────────────────────
function cardLink(mode, link) {
  const p = palette(mode);
  const W = 300, H = 76;
  const icon = simpleIcons[`si${cap(link.icon)}`];
  const path = icon?.path;

  track(link.label);
  let body = `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="${p.card}" stroke="${p.border}"/>`;
  if (path) {
    body += `<g transform="translate(24,26) scale(1)"><path d="${path}" fill="${p.muted}"/></g>`;
  } else {
    body += `<rect x="24" y="26" width="24" height="24" rx="5" fill="${p.muted}"/>`;
  }
  body += `<text x="62" y="46" font-size="16">${esc(link.label)}</text>`;
  return body;
}

// ── thẻ 9: footer ───────────────────────────────────────────────────────────
function cardFooter(mode) {
  const p = palette(mode);
  const W = 1280, H = 150;
  const N = 46, CELL = 18, GAP = 5;
  track("git push origin main");
  track("Everything up-to-date");
  track("Cập nhật");

  let body = `<text x="48" y="52" font-size="18">git push origin main</text>`;
  for (let i = 0; i < N; i++) {
    body += `<rect class="pop" x="${48 + i * (CELL + GAP)}" y="72" width="${CELL}" height="${CELL}" rx="3" fill="${p.squares[i % 5]}" style="--d:${i * 26}ms;--dur:11000ms"/>`;
  }
  body += `<text x="${48 + N * (CELL + GAP) + 20}" y="89" font-size="15" class="muted">Everything up-to-date</text>`;
  if (gh.fetchedAt) {
    const d = new Date(gh.fetchedAt);
    const when = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    track(when);
    body += `<text x="48" y="126" font-size="13" class="muted">số liệu lấy lúc ${when}</text>`;
  } else {
    body += `<text x="48" y="126" font-size="13" class="muted">dữ liệu mẫu</text>`;
  }
  return svgFrame(W, H, p, body, commonCss(p, "", ""));
}

function sampleTag(p, W) {
  return `<text x="${W - 40}" y="44" font-size="12" text-anchor="end" fill="${p.accent}">Sample data</text>`;
}

// ── ghi thẻ ─────────────────────────────────────────────────────────────────
const out = {};

async function write(name, svg) {
  writeFileSync(join(cardsDir, name), svg);
  out[name] = svg.length;
}

await write("header-light.svg", await cardHeader("light"));
await write("header-dark.svg", await cardHeader("dark"));
await write("about-light.svg", await cardAbout("light"));
await write("about-dark.svg", await cardAbout("dark"));

const statsLight = cardStats("light"), statsDark = cardStats("dark");
await write("stats-light.svg", statsLight);
await write("stats-dark.svg", statsDark);
await write("languages-light.svg", cardLanguages("light"));
await write("languages-dark.svg", cardLanguages("dark"));
await write("streak-light.svg", cardStreak("light"));
await write("streak-dark.svg", cardStreak("dark"));
await write("projects-heading-light.svg", cardProjectHeading("light"));
await write("projects-heading-dark.svg", cardProjectHeading("dark"));

for (const [i, proj] of config.projects.entries()) {
  await write(`project-${i + 1}-light.svg`, cardProject("light", proj, i));
  await write(`project-${i + 1}-dark.svg`, cardProject("dark", proj, i));
}
for (const [i, link] of config.links.entries()) {
  const W = 300, H = 76;
  const pL = palette("light"), pD = palette("dark");
  const fr = await fontB64("regular");
  await write(
    `link-${i + 1}-light.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"><style>${commonCss(pL, fr, fr)}</style>${cardLink("light", link)}</svg>`
  );
  await write(
    `link-${i + 1}-dark.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"><style>${commonCss(pD, fr, fr)}</style>${cardLink("dark", link)}</svg>`
  );
}
await write("footer-light.svg", cardFooter("light"));
await write("footer-dark.svg", cardFooter("dark"));

// ── README.md ───────────────────────────────────────────────────────────────
const CARD = "https://raw.githubusercontent.com/" + config.username + "/" + config.username + "/main/profile/cards";

function pic(base, alt, width, style = "") {
  return `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="${CARD}/${base}-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="${CARD}/${base}-light.svg">
  <img src="${CARD}/${base}-light.svg" alt="${alt}" width="${width}"${style ? ` style="${style}"` : ""}>
</picture>`;
}

let md = `<div align="center">\n\n${pic("header", `${config.name} — ${config.role}`, "100%")}\n\n</div>\n\n`;
md += `<div align="center">\n\n${pic("about", "Giới thiệu dạng git log", "100%")}\n\n</div>\n\n`;

md += `<div align="center">\n<table><tr><td valign="top" width="50%">\n${pic("stats", "Số liệu GitHub", "100%")}\n</td><td valign="top" width="50%">\n${pic("languages", "Tỉ lệ ngôn ngữ", "100%")}\n</td></tr></table>\n\n</div>\n\n`;

md += `<div align="center">\n\n${pic("streak", "Chuỗi ngày đóng góp", "100%")}\n\n</div>\n\n`;

md += `<div align="center">\n\n${pic("projects-heading", "Kho mã", "100%")}\n\n</div>\n\n`;
md += `<div align="center">\n<table>\n`;
for (let i = 0; i < config.projects.length; i += 2) {
  md += `<tr>\n`;
  for (let j = i; j < Math.min(i + 2, config.projects.length); j++) {
    const p = config.projects[j];
    md += `<td valign="top" width="50%"><a href="${p.url}">${pic(`project-${j + 1}`, p.name, "100%", "border:0")}</a></td>\n`;
  }
  md += `</tr>\n`;
}
md += `</table>\n\n</div>\n\n`;

md += `<div align="center">\n<table>\n<tr>\n`;
for (let i = 0; i < config.links.length; i++) {
  md += `<td><a href="${config.links[i].url}">${pic(`link-${i + 1}`, config.links[i].label, "100%", "border:0")}</a></td>\n`;
}
md += `</tr>\n</table>\n\n</div>\n\n`;

md += `<div align="center">\n\n${pic("footer", "git push origin main", "100%")}\n\n</div>\n`;

writeFileSync(join(here, "..", "README.md"), md);

// ── trang xem trước ─────────────────────────────────────────────────────────
const preview = `<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><title>Xem trước thẻ hồ sơ</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;padding:40px 20px;font:15px/1.6 system-ui,sans-serif;max-width:880px;margin:0 auto}
  h1{font-size:18px;margin:0 0 8px}
  p.note{color:#666;margin:0 0 28px;font-size:14px}
  .gh{max-width:1280px}
  .gh img{width:100%;height:auto;display:block;margin-bottom:14px}
  .pair{display:flex;gap:14px}.pair>div{flex:1}
  .quad{display:flex;gap:10px}.quad>div{flex:1}
  [data-theme="dark"]{background:#0d1117;color:#e6edf3}
  [data-theme="dark"] p.note{color:#8b949e}
  .toggle{display:flex;gap:8px;margin-bottom:24px}
  .toggle button{padding:6px 14px;border-radius:6px;border:1px solid #888;background:none;color:inherit;cursor:pointer}
  .toggle button[aria-pressed="true"]{background:#8883;font-weight:600}
</style></head>
<body data-theme="light">
<div class="toggle"><button id="l" aria-pressed="true">Sáng</button><button id="d" aria-pressed="false">Tối</button></div>
<div class="gh" id="stage"></div>
<script>
const cards = [
  {base:"header", full:true}, {base:"about", full:true},
  {base:"stats", pair:true}, {base:"languages", pair:true},
  {base:"streak", full:true}, {base:"projects-heading", full:true},
${config.projects.map((p, i) => `  {base:"project-${i + 1}", pair:true, href:${JSON.stringify(p.url)}},`).join("\n")}
  {base:"footer", full:true},
  ${config.links.map((l, i) => `{base:"link-${i + 1}", quad:true, href:${JSON.stringify(l.url)}},`).join("")}
];
const stage = document.getElementById('stage');
const theme = () => document.body.dataset.theme;
function build(){
  stage.innerHTML = '';
  let pair = null, quad = null;
  const flush = () => {
    if (pair) { const w = document.createElement('div'); w.className = 'pair'; w.appendChild(pair); stage.appendChild(w); pair = null; }
    if (quad) { const w = document.createElement('div'); w.className = 'quad'; w.appendChild(quad); stage.appendChild(w); quad = null; }
  };
  for (const c of cards){
    if (!c.pair && !c.quad) flush();
    const img = new Image();
    img.src = 'profile/cards/' + c.base + '-' + theme() + '.svg';
    img.alt = c.base;
    if (c.href){ const a = document.createElement('a'); a.href = c.href; a.appendChild(img); img.style.marginBottom = '0'; img.style.display='block'; }
    if (c.full) { flush(); stage.appendChild(img); }
    else if (c.pair) { if (!pair){ pair = document.createElement('div'); pair.style.flex='1'; } pair.appendChild(c.href ? (()=>{const a=document.createElement('a');a.href=c.href;a.appendChild(img);return a;})() : img); }
    else if (c.quad) { if (!quad){ quad = document.createElement('div'); quad.style.display='flex'; quad.style.gap='10px'; quad.style.flex='1'; } const cell=document.createElement('div'); cell.style.flex='1'; if(c.href){const a=document.createElement('a');a.href=c.href;a.appendChild(img);cell.appendChild(a);}else cell.appendChild(img); quad.appendChild(cell); }
  }
  flush();
}
document.getElementById('l').onclick = () => { document.body.dataset.theme='light'; document.getElementById('l').setAttribute('aria-pressed','true'); document.getElementById('d').setAttribute('aria-pressed','false'); build(); };
document.getElementById('d').onclick = () => { document.body.dataset.theme='dark'; document.getElementById('d').setAttribute('aria-pressed','true'); document.getElementById('l').setAttribute('aria-pressed','false'); build(); };
build();
</script>
</body></html>`;
writeFileSync(join(here, "..", "preview.html"), preview);

console.log(`Đã vẽ ${Object.keys(out).length} tệp SVG vào ${cardsDir}`);
if (SAMPLE) console.log("Dữ liệu mẫu: các thẻ số liệu mang nhãn 'Sample data'.");
