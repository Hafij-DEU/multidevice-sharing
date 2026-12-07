// The picture on top of a page: a small animated scene that shows what the page does (a file going
// from the phone to the PC, copied text showing up on the phone, devices finding each other…). Drawn
// in the page's two colours and the theme's own (panel, text), so it follows light, dark and every
// palette. Pure SVG + CSS animation; still when the system asks for reduced motion.
import type { CSSProperties } from 'react';
import { PAGE, type PageId } from '../registry.ts';

// ---- drawing kit: a 400 × 200 picture --------------------------------------------------------------
const pc = (x: number, y: number, w = 120, h = 78) =>
  `<rect class="pa-dev" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>` +
  `<rect class="pa-scr" x="${x + 6}" y="${y + 6}" width="${w - 12}" height="${h - 12}" rx="4"/>` +
  `<rect class="pa-dev" x="${x + w / 2 - 7}" y="${y + h}" width="14" height="12"/>` +
  `<rect class="pa-dev" x="${x + w / 2 - 26}" y="${y + h + 11}" width="52" height="6" rx="3"/>`;
const laptop = (x: number, y: number, w = 104, h = 66) =>
  `<rect class="pa-dev" x="${x}" y="${y}" width="${w}" height="${h}" rx="7"/>` +
  `<rect class="pa-scr" x="${x + 5}" y="${y + 5}" width="${w - 10}" height="${h - 10}" rx="3"/>` +
  `<path class="pa-dev" d="M${x - 12} ${y + h + 2}h${w + 24}l-8 9h${-(w + 8)}z"/>`;
const phone = (x: number, y: number, w = 46, h = 86) =>
  `<rect class="pa-dev" x="${x}" y="${y}" width="${w}" height="${h}" rx="${w * 0.2}"/>` +
  `<rect class="pa-scr" x="${x + 5}" y="${y + 10}" width="${w - 10}" height="${h - 20}" rx="${w * 0.08}"/>`;
/** A page of text, centred on 0,0. */
const doc = `<path class="pa-paper" d="M-12 -16h17l8 8v24h-25z"/><path class="pa-fold" d="M5 -16v8h8"/><path class="pa-lines" d="M-6 -3h12M-6 3h12M-6 9h8"/>`;
const folder = `<path class="pa-fill" d="M-20 -12h14l5 5h21v20h-40z"/>`;
const bell = `<path class="pa-fill" d="M-9 4c0-4 0-13 9-13s9 9 9 13l3 3h-24zM-3 9a3 3 0 0 0 6 0z"/>`;
const check = `<circle class="pa-fill" r="9"/><path class="pa-tick" d="M-4 0l3 3 5-6"/>`;
const bt = `<path class="pa-stroke" d="M-6 -6l12 12-6 5v-22l6 5-12 12"/>`;
const cursor = `<path class="pa-cursor" d="M0 0V17l4.6-4.2 3 6.8 3-1.3-3-6.7H14z"/>`;
const play = `<path class="pa-fill" d="M-6 -8l14 8-14 8z"/>`;
/** Moves its content from 0,0 by dx,dy, again and again (fading in and out); `delay` in seconds. */
const fly = (dx: number, dy: number, body: string, { dur = 3, delay = 0 } = {}) =>
  `<g class="pa-fly" style="--dx:${dx}px;--dy:${dy}px;animation-duration:${dur}s;animation-delay:${delay}s">${body}</g>`;
const at = (x: number, y: number, body: string) => `<g transform="translate(${x} ${y})">${body}</g>`;
const pop = (body: string, delay = 0, dur = 3) => `<g class="pa-pop" style="animation-delay:${delay}s;animation-duration:${dur}s">${body}</g>`;
const ring = (x: number, y: number, r: number, delay: number) =>
  `<circle class="pa-ring" cx="${x}" cy="${y}" r="${r}" style="animation-delay:${delay}s"/>`;
const dash = (d: string) => `<path class="pa-dash" d="${d}"/>`;
const bar = (x: number, y: number, w: number, delay: number, dur = 3) =>
  `<rect class="pa-track" x="${x}" y="${y}" width="${w}" height="8" rx="4"/>` +
  `<rect class="pa-grow" x="${x}" y="${y}" width="${w}" height="8" rx="4" style="animation-delay:${delay}s;animation-duration:${dur}s"/>`;

const SCENES: Partial<Record<PageId, string>> = {
  Send: phone(70, 60) + pc(240, 46) + at(93, 100, fly(207, -15, doc)),
  Received: pc(50, 46) + phone(290, 60) + at(313, 100, fly(-203, -15, doc)) + at(110, 88, pop(folder, 1.5)),
  Files:
    phone(60, 60) + pc(230, 40) +
    at(83, 100, fly(167, -20, doc)) +
    at(268, 82, pop(folder, 1.2)) + at(314, 82, pop(`<path class="pa-fill2" d="M-20 -12h14l5 5h21v20h-40z"/>`, 1.8)),
  Clipboard:
    laptop(48, 64) + phone(300, 56) +
    at(100, 48, pop(`<rect class="pa-pill" x="-20" y="-13" width="40" height="26" rx="13"/><path class="pa-stroke3" d="M-6 -6h10v12h-10zM-2 -9h9v12"/>`, 0)) +
    at(104, 96, fly(220, 0, `<rect class="pa-fill" x="-16" y="-10" width="32" height="20" rx="5"/><path class="pa-tick" d="M-9 -2h18M-9 4h11"/>`, { delay: 0.4 })) +
    at(323, 82, pop(`<path class="pa-lines2" d="M-12 0h24M-12 8h24M-12 16h14"/>`, 2.1)),
  Notifications:
    phone(60, 60) + pc(220, 40) +
    at(83, 96, fly(170, -26, bell)) +
    at(300, 60, pop(`<rect class="pa-pill" x="-26" y="-10" width="52" height="20" rx="6"/><path class="pa-lines2" d="M-16 -2h32M-16 4h20"/>`, 2.1)),
  Network:
    pc(140, 50) + phone(40, 70) + phone(314, 70) +
    ring(200, 88, 30, 0) + ring(200, 88, 30, 1) + ring(200, 88, 30, 2) +
    at(63, 62, pop(check, 1.4)) + at(337, 62, pop(check, 1.8)),
  'No Wi-Fi':
    pc(40, 46) + phone(300, 60) +
    dash('M165 100H290') +
    at(228, 100, `<g class="pa-beat">${bt}</g>`) +
    at(228, 46, `<path class="pa-stroke2" d="M-14 0a20 20 0 0 1 28 0M-9 6a12 12 0 0 1 18 0M0 12h.01M-16 -8l32 24"/>`),
  Appearance:
    pc(130, 36, 140, 90) +
    `<rect class="pa-hue" x="136" y="42" width="128" height="78" rx="4"/>` +
    at(160, 172, `<circle class="pa-sw pa-sw1" r="9"/>`) + at(200, 172, `<circle class="pa-sw pa-sw2" r="9"/>`) + at(240, 172, `<circle class="pa-sw pa-sw3" r="9"/>`) +
    at(320, 60, `<g class="pa-spin"><circle class="pa-fill" r="10"/><path class="pa-stroke" d="M0 -18v4M0 14v4M-18 0h4M14 0h4M-13 -13l3 3M10 10l3 3M-13 13l3-3M10 -10l3-3"/></g>`),
  General:
    pc(140, 40) +
    at(200, 26, `<rect class="pa-pill" x="-34" y="-11" width="68" height="22" rx="11"/><circle class="pa-fill" cx="-20" r="5"/><path class="pa-lines2" d="M-10 0h34"/>`) +
    at(84, 90, pop(`<path class="pa-fill" d="M0 -20l16 6v10c0 10-7 17-16 21-9-4-16-11-16-21v-10z"/><path class="pa-tick" d="M-6 0l4 4 8-8"/>`, 0.4, 3.2)) +
    at(316, 90, `<g class="pa-beat"><circle class="pa-fill" r="16"/><path class="pa-tick" d="M0 -8v7M-6 -4a8 8 0 1 0 12 0"/></g>`),
  Remote:
    phone(50, 54, 56, 96) +
    `<rect class="pa-pad" x="58" y="70" width="40" height="56" rx="4"/>` +
    at(70, 108, `<circle class="pa-finger" r="5"/>`) +
    pc(220, 40) + at(252, 62, `<g class="pa-move">${cursor}</g>`),
  'Keyboard and mouse':
    pc(40, 40) + phone(300, 56) +
    `<rect class="pa-pad" x="70" y="150" width="60" height="16" rx="3"/>` +
    at(120, 70, fly(190, 14, cursor, { dur: 3.2 })) +
    dash('M170 80H290'),
  'Android Desk':
    phone(50, 60) + pc(190, 30, 170, 104) +
    at(73, 100, fly(150, -20, `<rect class="pa-fill" x="-10" y="-10" width="20" height="20" rx="5"/>`)) +
    at(250, 66, pop(`<rect class="pa-pill" x="-26" y="-18" width="52" height="40" rx="4"/><rect class="pa-fill2" x="-26" y="-18" width="52" height="8" rx="3"/>`, 1.5)) +
    at(312, 72, pop(`<rect class="pa-pill" x="-22" y="-16" width="44" height="34" rx="4"/><rect class="pa-fill" x="-22" y="-16" width="44" height="7" rx="3"/>`, 2)),
  Extendo:
    pc(40, 40) + `<rect class="pa-dev" x="230" y="44" width="130" height="86" rx="10"/><rect class="pa-scr" x="237" y="51" width="116" height="72" rx="5"/>` +
    at(120, 70, fly(170, 6, `<rect class="pa-fill" x="-18" y="-12" width="36" height="24" rx="3"/>`, { dur: 3.4 })) +
    dash('M165 80H226'),
  Webcam:
    phone(60, 56) + pc(220, 40) +
    at(83, 78, `<g class="pa-beat"><circle class="pa-fill" r="9"/><circle class="pa-scr" r="4"/></g>`) +
    at(110, 98, fly(150, -18, `<path class="pa-fill" d="M-12 -8h16v16h-16zM4 -3l8-5v16l-8-5z"/>`)) +
    at(280, 80, pop(`<circle class="pa-fill2" r="14"/><path class="pa-tick" d="M-6 6a8 8 0 0 1 12 0M0 -2a4 4 0 1 0 0 .01"/>`, 1.6)),
  Sound:
    pc(40, 40) + phone(300, 56) +
    at(100, 79, `<path class="pa-fill" d="M-4 -6h4l6-6v24l-6-6h-4z"/>`) +
    ring(120, 79, 18, 0) + ring(120, 79, 18, 0.8) +
    at(150, 79, fly(150, 20, `<path class="pa-fill" d="M-2 -10v14a5 5 0 1 1-3-4.6V-12l12 3v4z"/>`, { dur: 2.6 })),
  Continue:
    pc(40, 40) + phone(300, 56) +
    `<path class="pa-lines2" d="M58 58h80M58 68h80M58 98h60"/><rect class="pa-mark" x="56" y="76" width="86" height="12" rx="3"/>` +
    at(100, 82, fly(222, 6, doc, { delay: 0.3 })) +
    at(323, 92, pop(`<rect class="pa-mark" x="-16" y="-5" width="32" height="10" rx="3"/>`, 2.1)),
  'Watch party':
    laptop(40, 56) + laptop(256, 56) +
    at(92, 86, play) + at(308, 86, play) +
    bar(56, 108, 72, 0, 4) + bar(272, 108, 72, 0, 4),
  'Share to Xiaomi':
    phone(70, 56) + phone(284, 56) +
    at(160, 86, fly(80, 0, `<path class="pa-stroke" d="M-10 0h20M4 -6l6 6-6 6"/>`, { dur: 2 })) +
    at(240, 112, fly(-80, 0, `<path class="pa-stroke" d="M10 0h-20M-4 -6l-6 6 6 6"/>`, { dur: 2, delay: 1 })),
  Sync:
    pc(40, 44) + phone(300, 58) +
    at(100, 82, folder) + at(323, 100, `<g transform="scale(.6)">${folder}</g>`) +
    at(210, 92, `<g class="pa-spin"><path class="pa-stroke" d="M-16 0a16 16 0 0 1 28-10M12 -16v6h-6M16 0a16 16 0 0 1-28 10M-12 16v-6h6"/></g>`),
  Guests:
    pc(40, 40) +
    `<g class="pa-qr">${[0, 1, 2, 3, 4].flatMap((r) => [0, 1, 2, 3, 4].filter((c) => (r * 3 + c * 7) % 3 !== 1).map((c) => `<rect x="${76 + c * 10}" y="${52 + r * 10}" width="8" height="8" rx="1"/>`)).join('')}</g>` +
    phone(300, 54) + `<rect class="pa-scan" x="40" y="48" width="120" height="3" rx="1.5"/>` +
    at(323, 98, pop(doc, 1.6)),
  Devices:
    pc(146, 24, 108, 70) + phone(48, 104, 40, 74) + laptop(282, 112, 86, 54) +
    dash('M146 70L92 110') + dash('M254 70L306 110') +
    at(68, 100, pop(check, 0.6)) + at(326, 104, pop(check, 1.2)),
  Mesh:
    [[200, 40], [80, 90], [320, 90], [130, 165], [270, 165]].map(([x, y]) => `<circle class="pa-node" cx="${x}" cy="${y}" r="16"/>`).join('') +
    dash('M200 40L80 90') + dash('M200 40L320 90') + dash('M80 90L130 165') + dash('M320 90L270 165') + dash('M130 165H270') + dash('M80 90H320') +
    ring(200, 40, 18, 0) + ring(130, 165, 18, 1) + ring(320, 90, 18, 2),
  Transfers:
    at(70, 50, doc) + bar(100, 46, 230, 0, 3) +
    at(70, 100, doc) + bar(100, 96, 230, 0.8, 4) +
    at(70, 150, doc) + bar(100, 146, 230, 1.6, 5),
  'Device files':
    phone(60, 60) + pc(230, 44) +
    dash('M108 82Q170 48 228 80') + dash('M228 118Q170 152 108 118') +
    at(168, 72, fly(48, 0, doc, { dur: 3 })) + at(168, 128, pop(folder, 1.2)),
  'Google Drive':
    '<path class="pa-fill" d="M135 138h134a34 34 0 0 0 6-67A50 50 0 0 0 176 58a38 38 0 0 0-41 80z"/>' +
    dash('M170 154V106') + dash('M230 106V154') +
    ring(200, 96, 22, 0) + ring(200, 96, 36, 1.2),
};

export function hasArt(id: PageId): boolean {
  return id in SCENES;
}

/** The scene for page `id`, drawn in its colours. */
export function PageArt({ id, className }: { id: PageId; className?: string }) {
  const scene = SCENES[id];
  if (!scene) return null;
  const [a, b] = PAGE[id].colors;
  return (
    <svg
      className={`page-art${className ? ` ${className}` : ''}`}
      style={{ '--pa1': a, '--pa2': b } as CSSProperties}
      viewBox="0 0 400 200"
      aria-hidden="true"
      // a fixed picture made here from constants, no outside text in it
      dangerouslySetInnerHTML={{ __html: `<ellipse class="pa-glow" cx="200" cy="104" rx="180" ry="86"/>${scene}` }}
    />
  );
}
