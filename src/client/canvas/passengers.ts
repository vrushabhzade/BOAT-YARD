import type { PassengerKind } from '../../shared/sim/types';
import type { Ctx2D } from './context';
import {
  cachedShape,
  hashSeed,
  makeRng,
  paperEllipse,
  paperShape,
  tracePolygon,
} from './paper';
import { PALETTE } from './palette';

// Paper-cutout Passengers and the Bonus cake. Each is drawn inside one cell
// whose top-left corner is (x, y), standing on the cell's bottom edge. Poses
// are chosen by replay/reactions.ts and differ as paper-cutout variations:
// - idle: dot eyes and a small smile.
// - cheer: a hop, raised arms, perked-up ears, "^" eyes and an open smile.
// - worried: wide eyes, raised brows, a frown and a sweat drop.
// - seasick: a green tint over the head, spiral eyes and a wobbly mouth.
// Cheering Passengers also get a few still scraps of paper confetti.

export type PassengerPose = 'idle' | 'cheer' | 'worried' | 'seasick';

export type PassengerDrawOptions = {
  pose: PassengerPose;
  grain: CanvasPattern | null;
  /** 1 faces right (toward the Far_Dock), −1 faces left. */
  facing?: 1 | -1;
  /** Visual seed (e.g. from the Passenger id) for the cheer confetti. */
  seed?: number;
};

/** Paper confetti pieces drawn around each cheering Passenger (Req 21.2). */
export const CONFETTI_PIECES = 5;

const CONFETTI_COLORS = [
  PALETTE.confettiRed,
  PALETTE.confettiYellow,
  PALETTE.confettiGreen,
  PALETTE.confettiBlue,
];

/**
 * Still paper confetti above a cheering Passenger: small seeded, rotated
 * paper scraps around the head at (hx, hy). Nothing moves, so it is the same
 * under reduced motion; the shapes are cached per seed and size.
 */
function drawConfetti(
  ctx: Ctx2D,
  hx: number,
  hy: number,
  size: number,
  seed: number
): void {
  for (let i = 0; i < CONFETTI_PIECES; i++) {
    const piece = cachedShape(`confetti:${seed}:${size}:${i}`, () => {
      const rng = makeRng(hashSeed(seed, 'confetti', i));
      const angle = Math.PI * (1.1 + rng() * 0.8);
      const dist = size * (0.38 + rng() * 0.22);
      const cx = Math.cos(angle) * dist;
      const cy = Math.sin(angle) * dist;
      const w = size * (0.05 + rng() * 0.03);
      const h = size * 0.035;
      const spin = rng() * Math.PI;
      const cos = Math.cos(spin);
      const sin = Math.sin(spin);
      return [
        [-w, -h],
        [w, -h],
        [w, h],
        [-w, h],
      ].map(([dx = 0, dy = 0]) => ({
        x: cx + dx * cos - dy * sin,
        y: cy + dx * sin + dy * cos,
      }));
    });
    ctx.save();
    ctx.translate(hx, hy);
    tracePolygon(ctx, piece);
    ctx.fillStyle =
      CONFETTI_COLORS[(seed + i) % CONFETTI_COLORS.length] ??
      PALETTE.confettiRed;
    ctx.fill();
    ctx.restore();
  }
}

type BodySpec = {
  body: string;
  /** Body half-width and half-height as fractions of the cell. */
  rx: number;
  ry: number;
  /** Head radius as a fraction of the cell. */
  head: number;
};

const BODIES: Readonly<Record<PassengerKind, BodySpec>> = Object.freeze({
  bunny: { body: PALETTE.bunny, rx: 0.24, ry: 0.2, head: 0.17 },
  frog: { body: PALETTE.frog, rx: 0.28, ry: 0.18, head: 0.18 },
  duck: { body: PALETTE.duck, rx: 0.22, ry: 0.16, head: 0.14 },
  cat: { body: PALETTE.cat, rx: 0.24, ry: 0.19, head: 0.16 },
  elephant: { body: PALETTE.elephant, rx: 0.4, ry: 0.27, head: 0.22 },
});

function shadowFor(size: number): number {
  return Math.max(1, Math.round(size * 0.04));
}

/**
 * Eyes per pose: round dots (idle), wide dots with highlights (worried),
 * happy "^" arcs (cheer) and dizzy spirals (seasick).
 */
function drawEyes(
  ctx: Ctx2D,
  fx: number,
  eyeY: number,
  eyeDx: number,
  eyeR: number,
  pose: PassengerPose
): void {
  ctx.strokeStyle = PALETTE.eye;
  ctx.fillStyle = PALETTE.eye;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, eyeR * 0.7);
  for (const side of [-1, 1]) {
    const ex = fx + side * eyeDx;
    ctx.beginPath();
    switch (pose) {
      case 'cheer':
        // Closed, smiling eyes.
        ctx.arc(
          ex,
          eyeY + eyeR * 0.6,
          eyeR * 1.3,
          1.15 * Math.PI,
          1.85 * Math.PI
        );
        ctx.stroke();
        break;
      case 'seasick': {
        // A small spiral: four quarter turns with a shrinking radius.
        const steps = 12;
        for (let s = 0; s <= steps; s++) {
          const a = (s / steps) * Math.PI * 3 * side;
          const rr = eyeR * 1.5 * (1 - s / (steps + 2));
          const px = ex + Math.cos(a) * rr;
          const py = eyeY + Math.sin(a) * rr;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        break;
      }
      case 'worried':
        ctx.arc(ex, eyeY, eyeR * 1.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = PALETTE.eyeShine;
        ctx.beginPath();
        ctx.arc(
          ex + eyeR * 0.4,
          eyeY - eyeR * 0.4,
          eyeR * 0.45,
          0,
          Math.PI * 2
        );
        ctx.fill();
        ctx.fillStyle = PALETTE.eye;
        break;
      case 'idle':
        ctx.arc(ex, eyeY, eyeR, 0, Math.PI * 2);
        ctx.fill();
        break;
    }
  }
}

function drawFace(
  ctx: Ctx2D,
  hx: number,
  hy: number,
  r: number,
  pose: PassengerPose,
  facing: number
): void {
  const eyeDx = r * 0.38;
  const eyeY = hy - r * 0.1;
  const eyeR = Math.max(1, r * 0.13);
  const fx = hx + facing * r * 0.12;
  drawEyes(ctx, fx, eyeY, eyeDx, eyeR, pose);
  ctx.fillStyle = PALETTE.cheek;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(
      fx + side * eyeDx * 1.35,
      hy + r * 0.25,
      eyeR * 1.1,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }

  ctx.strokeStyle = PALETTE.eye;
  ctx.lineWidth = Math.max(1, r * 0.1);
  ctx.lineCap = 'round';
  const mouthY = hy + r * 0.38;
  ctx.beginPath();
  switch (pose) {
    case 'cheer':
      // Open smile.
      ctx.arc(fx, mouthY - r * 0.08, r * 0.28, 0.1 * Math.PI, 0.9 * Math.PI);
      ctx.closePath();
      ctx.fillStyle = PALETTE.eye;
      ctx.fill();
      break;
    case 'worried':
      // Frown and brows raised toward the middle.
      ctx.arc(fx, mouthY + r * 0.14, r * 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      for (const side of [-1, 1]) {
        ctx.moveTo(fx + side * eyeDx * 0.5, eyeY - r * 0.36);
        ctx.lineTo(fx + side * eyeDx * 1.4, eyeY - r * 0.22);
      }
      ctx.stroke();
      break;
    case 'seasick':
      // Wobbly mouth.
      ctx.moveTo(fx - r * 0.3, mouthY);
      ctx.quadraticCurveTo(fx - r * 0.15, mouthY - r * 0.12, fx, mouthY);
      ctx.quadraticCurveTo(
        fx + r * 0.15,
        mouthY + r * 0.12,
        fx + r * 0.3,
        mouthY
      );
      ctx.stroke();
      break;
    case 'idle':
      ctx.arc(fx, mouthY - r * 0.12, r * 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
      ctx.stroke();
      break;
  }
}

function drawKindFeatures(
  ctx: Ctx2D,
  kind: PassengerKind,
  hx: number,
  hy: number,
  r: number,
  bodyX: number,
  bodyY: number,
  size: number,
  facing: number,
  grain: CanvasPattern | null,
  pose: PassengerPose
): void {
  const shadow = shadowFor(size);
  // Cheering perks the ears up and out; worry and seasickness droop them.
  const lift = pose === 'cheer' ? 0.2 : pose === 'idle' ? 0 : -0.12;
  const splay = pose === 'cheer' ? 0.35 : pose === 'idle' ? 0.15 : 0.45;
  switch (kind) {
    case 'bunny':
      for (const side of [-1, 1]) {
        const ex = hx + side * r * (0.45 + Math.max(0, lift));
        paperEllipse(
          ctx,
          ex,
          hy - r * (1.35 + lift),
          r * 0.28,
          r * 0.75,
          { fill: PALETTE.bunny, shadow, grain },
          side * splay
        );
        paperEllipse(
          ctx,
          ex,
          hy - r * (1.3 + lift),
          r * 0.12,
          r * 0.5,
          { fill: PALETTE.bunnyInner, edge: false },
          side * splay
        );
      }
      return;
    case 'frog':
      for (const side of [-1, 1]) {
        paperEllipse(
          ctx,
          hx + side * r * 0.5,
          hy - r * 0.8,
          r * 0.32,
          r * 0.3,
          { fill: PALETTE.frog, shadow, grain }
        );
      }
      paperEllipse(ctx, bodyX, bodyY + size * 0.03, size * 0.18, size * 0.1, {
        fill: PALETTE.frogBelly,
        edge: false,
      });
      return;
    case 'duck':
      paperEllipse(
        ctx,
        hx + facing * r * 1.05,
        hy + r * 0.15,
        r * 0.45,
        r * 0.2,
        { fill: PALETTE.duckBill, shadow, grain }
      );
      return;
    case 'cat':
      for (const side of [-1, 1]) {
        const ex = hx + side * r * 0.55;
        paperShape(
          ctx,
          (c) => {
            c.beginPath();
            c.moveTo(ex - r * 0.3, hy - r * 0.6);
            c.lineTo(
              ex + side * r * (0.1 + Math.max(0, -lift) * 2),
              hy - r * (1.25 + lift)
            );
            c.lineTo(ex + r * 0.3, hy - r * 0.6);
            c.closePath();
          },
          { fill: PALETTE.cat, shadow, grain }
        );
      }
      // Tail curling up behind the cat.
      ctx.strokeStyle = PALETTE.catStripe;
      ctx.lineWidth = Math.max(2, size * 0.06);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bodyX - facing * size * 0.22, bodyY);
      ctx.quadraticCurveTo(
        bodyX - facing * size * 0.4,
        bodyY - size * 0.1,
        bodyX - facing * size * 0.3,
        bodyY - size * 0.3
      );
      ctx.stroke();
      return;
    case 'elephant':
      paperEllipse(
        ctx,
        hx - facing * r * 0.7,
        hy + r * (0.1 - lift),
        r * 0.6,
        r * 0.75,
        { fill: PALETTE.elephantEar, shadow, grain },
        -facing * lift
      );
      // Trunk.
      ctx.strokeStyle = PALETTE.elephant;
      ctx.lineWidth = Math.max(3, r * 0.35);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hx + facing * r * 0.7, hy + r * 0.2);
      ctx.quadraticCurveTo(
        hx + facing * r * 1.4,
        hy + r * 0.6,
        hx + facing * r * 1.2,
        hy + r * 1.1
      );
      ctx.stroke();
      return;
  }
}

/** Draws one Passenger standing in the cell whose top-left corner is (x, y). */
export function drawPassenger(
  ctx: Ctx2D,
  kind: PassengerKind,
  x: number,
  y: number,
  size: number,
  opts: PassengerDrawOptions
): void {
  const spec = BODIES[kind];
  const facing = opts.facing ?? 1;
  const hop = opts.pose === 'cheer' ? size * 0.08 : 0;
  const shadow = shadowFor(size);
  const cx = x + size / 2;
  const bottom = y + size - hop;
  const bodyY = bottom - spec.ry * size;
  const r = spec.head * size;
  const hx = cx + facing * size * 0.1;
  const hy = bodyY - spec.ry * size * 0.6 - r * 0.6;

  // Arms: raised when cheering, otherwise tucked at the sides.
  if (opts.pose === 'cheer') {
    for (const side of [-1, 1]) {
      paperEllipse(
        ctx,
        cx + side * spec.rx * size * 0.95,
        bodyY - spec.ry * size * 0.9,
        size * 0.05,
        size * 0.12,
        { fill: spec.body, shadow, grain: opts.grain },
        side * -0.5
      );
    }
  }

  // Bunny ears, cat ears and tail, and elephant ears sit behind the body and
  // head; frog eyes and the duck's bill sit in front.
  if (kind === 'bunny' || kind === 'cat' || kind === 'elephant') {
    drawKindFeatures(
      ctx,
      kind,
      hx,
      hy,
      r,
      cx,
      bodyY,
      size,
      facing,
      opts.grain,
      opts.pose
    );
  }
  paperEllipse(ctx, cx, bodyY, spec.rx * size, spec.ry * size, {
    fill: spec.body,
    shadow,
    grain: opts.grain,
  });
  paperEllipse(ctx, hx, hy, r, r, {
    fill: spec.body,
    shadow,
    grain: opts.grain,
  });
  if (kind === 'frog' || kind === 'duck') {
    drawKindFeatures(
      ctx,
      kind,
      hx,
      hy,
      r,
      cx,
      bodyY,
      size,
      facing,
      opts.grain,
      opts.pose
    );
  }

  if (opts.pose === 'seasick') {
    ctx.fillStyle = PALETTE.seasick;
    ctx.beginPath();
    ctx.arc(hx, hy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  drawFace(ctx, hx, hy, r, opts.pose, facing);

  if (opts.pose === 'worried') {
    // A sweat drop beside the head.
    const dx = hx - facing * r * 1.1;
    const dy = hy - r * 0.4;
    ctx.fillStyle = PALETTE.sweat;
    ctx.beginPath();
    ctx.moveTo(dx, dy - r * 0.35);
    ctx.quadraticCurveTo(dx + r * 0.22, dy, dx, dy + r * 0.15);
    ctx.quadraticCurveTo(dx - r * 0.22, dy, dx, dy - r * 0.35);
    ctx.fill();
  }

  if (opts.pose === 'cheer') {
    drawConfetti(ctx, hx, hy, size, (opts.seed ?? 0) >>> 0);
  }
}

/** Draws the Bonus cake in the cell whose top-left corner is (x, y). */
export function drawCake(
  ctx: Ctx2D,
  x: number,
  y: number,
  size: number,
  grain: CanvasPattern | null
): void {
  const shadow = shadowFor(size);
  const left = x + size * 0.2;
  const w = size * 0.6;
  const bottom = y + size - size * 0.04;
  const h = size * 0.38;
  const top = bottom - h;
  paperShape(
    ctx,
    (c) => {
      c.beginPath();
      c.rect(left, top, w, h);
    },
    { fill: PALETTE.cakeSponge, shadow, grain }
  );
  // Icing with three drips.
  paperShape(
    ctx,
    (c) => {
      c.beginPath();
      c.moveTo(left - 1, top);
      c.lineTo(left + w + 1, top);
      c.lineTo(left + w + 1, top + h * 0.3);
      for (let i = 3; i >= 0; i--) {
        const dx = left + (w * i) / 3;
        c.quadraticCurveTo(
          dx + w / 12,
          top + h * (i % 2 === 0 ? 0.55 : 0.3),
          dx,
          top + h * 0.3
        );
      }
      c.closePath();
    },
    { fill: PALETTE.cakeIcing, grain }
  );
  paperEllipse(ctx, left + w / 2, top - size * 0.06, size * 0.07, size * 0.07, {
    fill: PALETTE.cakeCherry,
    shadow,
    grain,
  });
}
