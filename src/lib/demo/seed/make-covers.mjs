/**
 * Draws the demo's pictures: one small SVG per project and board, from a few rules and a fixed seed.
 * Original work, no photographs. Run it after changing a drawing:
 *
 *   node src/lib/demo/seed/make-covers.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../../../../public/demo");
const TEAL = "#07e7cc";
const ORANGE = "#ff8c42";
const CLAY = "#e2725b";
const PALE = "#dbe7e6";
const S = 480;

/** Small deterministic generator (mulberry32), so a rerun changes nothing. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const n = (value) => Number(value.toFixed(1));
const range = (count) => Array.from({ length: count }, (_, i) => i);
const line = (d, colour, width = 2, opacity = 1) =>
  `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" opacity="${n(opacity * 10) / 10}"/>`;
const circle = (x, y, r, fill, opacity = 1) =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}" opacity="${opacity.toFixed(2)}"/>`;
const ring = (x, y, r, colour, width = 2, opacity = 1) =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="none" stroke="${colour}" stroke-width="${width}" opacity="${opacity.toFixed(2)}"/>`;
const wave = (y, height, length, phase) =>
  `M0 ${n(y)} ${range(Math.ceil(S / length) + 1)
    .map((i) => {
      const x = i * length - phase;
      return `Q${n(x + length / 4)} ${n(y - height)} ${n(x + length / 2)} ${n(y)} T${n(x + length)} ${n(y)}`;
    })
    .join(" ")}`;

const DRAWINGS = {
  /** Sea in fourteen lines, a low sun, one boat. */
  "covers/ferries": () => [
    circle(350, 150, 62, ORANGE, 0.85),
    ...range(14).map((i) =>
      line(
        wave(200 + i * 20, 5 + i * 0.9, 90 + i * 9, i * 23),
        i % 5 === 2 ? PALE : TEAL,
        1.6 + i * 0.14,
        0.35 + i * 0.045,
      ),
    ),
    `<path d="M92 196h112l-18 26h-78z" fill="${PALE}"/><path d="M120 196v-26h48v26M142 170v-24" stroke="${PALE}" stroke-width="5" fill="none"/>`,
  ],
  /** Loaves as rings on a tray, one missing. */
  "covers/bakery": () =>
    range(16)
      .filter((i) => i !== 6)
      .flatMap((i) => {
        const x = 78 + (i % 4) * 108;
        const y = 78 + Math.floor(i / 4) * 108;
        const colour = i % 5 === 0 ? CLAY : ORANGE;
        return [
          ring(x, y, 44, colour, 3, 0.9),
          ...range(3).map((j) => line(`M${x - 22 + j * 16} ${y - 16}q10 14 2 32`, colour, 3, 0.7)),
        ];
      }),
  /** Twelve rooms, seen through one another. */
  "covers/museum": () =>
    range(12).map((i) => {
      const w = 420 - i * 33;
      const x = (S - w) / 2 + i * 3;
      const y = 40 + i * 17;
      return line(
        `M${n(x)} ${S} V${n(y + w / 2)} A${n(w / 2)} ${n(w / 2)} 0 0 1 ${n(x + w)} ${n(y + w / 2)} V${S}`,
        i === 11 ? ORANGE : i % 4 === 0 ? PALE : TEAL,
        i === 11 ? 5 : 2,
        0.35 + i * 0.05,
      );
    }),
  /** Pages in the wind. */
  "covers/press": () =>
    range(18).map((i) => {
      const t = i / 17;
      const lift = Math.sin(t * Math.PI) * 170;
      return line(
        `M240 420 C${n(120 + t * 240)} ${n(360 - lift)} ${n(20 + t * 440)} ${n(330 - lift)} ${n(30 + t * 420)} ${n(230 - lift * 0.9)}`,
        i % 6 === 3 ? CLAY : PALE,
        2,
        0.35 + Math.sin(t * Math.PI) * 0.55,
      );
    }),
  /** Star trails around the pole, over a dome. */
  "covers/observatory": () => {
    const next = random(7);
    return [
      ...range(46).map((i) => {
        const r = 26 + i * 8.4;
        const from = next() * Math.PI * 2;
        const sweep = 0.35 + next() * 0.7;
        const at = (angle) => `${n(250 + Math.cos(angle) * r)} ${n(190 + Math.sin(angle) * r)}`;
        return line(
          `M${at(from)} A${n(r)} ${n(r)} 0 0 1 ${at(from + sweep)}`,
          i % 9 === 0 ? ORANGE : i % 3 === 0 ? TEAL : PALE,
          2,
          0.4 + next() * 0.6,
        );
      }),
      `<path d="M150 ${S}v-40a90 90 0 0 1 180 0v40z" fill="#0b1416"/>`,
      line(`M150 ${S}v-40a90 90 0 0 1 180 0v40M240 350v60`, PALE, 3, 0.9),
    ];
  },
  /** Two clocks, one hand. */
  "covers/timer": () => [
    ...[
      [190, TEAL],
      [290, ORANGE],
    ].flatMap(([x, colour]) => [
      ring(x, 240, 128, colour, 4, 0.95),
      ...range(24).map((i) => {
        const a = (i / 24) * Math.PI * 2;
        const inner = i % 6 === 0 ? 100 : 113;
        return line(
          `M${n(x + Math.cos(a) * inner)} ${n(240 + Math.sin(a) * inner)}L${n(x + Math.cos(a) * 120)} ${n(240 + Math.sin(a) * 120)}`,
          colour,
          2,
          0.7,
        );
      }),
    ]),
    line("M240 240V136", PALE, 6),
    circle(240, 240, 9, PALE),
  ],
  /** One stem, leaves by the golden angle. */
  "covers/sprig": () => [
    line("M240 460C230 340 260 220 236 60", TEAL, 4, 0.9),
    ...range(15).map((i) => {
      const y = 420 - i * 25;
      const side = i % 2 === 0 ? 1 : -1;
      const length = 150 - i * 7;
      const x = 238 + Math.sin(i / 2.4) * 8;
      const tip = `${n(x + side * length)} ${n(y - length * 0.45)}`;
      return `<path d="M${n(x)} ${y}Q${n(x + side * length * 0.35)} ${n(y - length * 0.65)} ${tip}Q${n(x + side * length * 0.7)} ${n(y + length * 0.12)} ${n(x)} ${y}" fill="${i === 4 ? CLAY : TEAL}" opacity="${(0.3 + i * 0.04).toFixed(2)}"/>`;
    }),
  ],
  /** A town at night: five windows are lit. */
  "covers/fleet": () => {
    const next = random(21);
    const lit = new Set([9, 26, 41, 58, 75]);
    return [
      circle(372, 96, 40, PALE, 0.9),
      circle(390, 84, 36, "#0a1012", 1),
      ...range(10).flatMap((column) => {
        const height = 150 + next() * 200;
        return range(9).map((row) => {
          const y = S - 40 - row * 36;
          if (y < S - height) return "";
          const on = lit.has(column * 9 + row) || (column * 7 + row * 5) % 23 === 0;
          return `<rect x="${24 + column * 44}" y="${n(y)}" width="28" height="22" rx="4" fill="${on ? ORANGE : TEAL}" opacity="${on ? 0.95 : (0.12 + next() * 0.22).toFixed(2)}"/>`;
        });
      }),
    ];
  },
  /** Bars that add up. */
  "covers/ledger": () => {
    const next = random(3);
    return range(15).map((i) => {
      const height = 60 + next() * 280;
      return `<rect x="${26 + i * 29}" y="${n(S - 40 - height)}" width="17" height="${n(height)}" rx="4" fill="${i === 10 ? CLAY : i % 4 === 1 ? PALE : TEAL}" opacity="${(0.35 + next() * 0.5).toFixed(2)}"/>`;
    });
  },
  /** A page made of pages. */
  "covers/site": () =>
    [
      [40, 60, 250, 150, TEAL],
      [310, 60, 130, 230, PALE],
      [40, 230, 120, 190, PALE],
      [180, 230, 110, 90, ORANGE],
      [180, 340, 260, 80, TEAL],
    ].flatMap(([x, y, w, h, colour]) => [
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${colour}" opacity="0.16"/>`,
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" stroke="${colour}" stroke-width="3" opacity="0.85"/>`,
      line(`M${x + 18} ${y + 28}h${n(w * 0.45)}M${x + 18} ${y + 46}h${n(w * 0.3)}`, colour, 5, 0.8),
    ]),
  /** Seven days, one circled. */
  "boards/week": () =>
    range(7).flatMap((i) => [
      circle(60 + i * 60, 240, 20, i === 3 ? CLAY : PALE, i === 3 ? 0.95 : 0.35),
      ...(i === 3 ? [ring(60 + i * 60, 240, 34, CLAY, 3, 0.9)] : []),
    ]),
  /** Three circles that share a middle. */
  "boards/bookings": () => [
    ring(200, 200, 110, TEAL, 5),
    ring(290, 200, 110, ORANGE, 5),
    ring(245, 280, 110, PALE, 5),
    circle(245, 228, 22, TEAL),
  ],
};

for (const [name, draw] of Object.entries(DRAWINGS)) {
  const file = join(OUT, `${name}.svg`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}"><rect width="${S}" height="${S}" fill="#0a1012"/>${draw().join("")}</svg>\n`,
  );
}
console.log(`${Object.keys(DRAWINGS).length} pictures in ${OUT}`);
