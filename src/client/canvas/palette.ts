// Cheerful paper-craft palette. Every colour the canvas uses comes from here,
// so the contrast checks in task 8.1 can test the text pairs below.

export const PALETTE = Object.freeze({
  // Sky and banks
  skyTop: '#8fd3f4',
  skyBottom: '#d8f1ff',
  sun: '#ffd166',
  sunGlow: '#ffe8a3',
  cloud: '#ffffff',
  hillFar: '#b5dcae',
  hillNear: '#86c98a',
  bankGrass: '#6bb56f',

  // Water
  waterBack: '#4aa3df',
  waterMid: '#2f86c7',
  waterDeep: '#1d5f99',
  waterFront: 'rgba(74, 163, 223, 0.55)',
  foam: '#e8f7ff',

  // Docks and logs
  dockTop: '#c98b4f',
  dockSide: '#8a5a2e',
  dockPost: '#6b4423',
  log: '#9c6b3f',
  logEnd: '#d9a66b',

  // Parts
  plank: '#e0a96d',
  plankEdge: '#a86b32',
  plankGrain: '#c48446',
  barrel: '#b5651d',
  barrelHoop: '#5b3a1e',
  barrelShine: '#d98c45',
  sail: '#fff4e0',
  sailStripe: '#ef476f',
  mast: '#7a4b25',

  // Passengers
  bunny: '#f4f1ec',
  bunnyInner: '#f7b2c4',
  frog: '#7ed957',
  frogBelly: '#d4f5b0',
  duck: '#ffd23f',
  duckBill: '#ff8c42',
  cat: '#f4a259',
  catStripe: '#c56a2a',
  elephant: '#a7b4c2',
  elephantEar: '#d9a5b3',
  cake: '#fff0f5',
  cakeSponge: '#f3c98b',
  cakeIcing: '#ff8fab',
  cakeCherry: '#e63946',
  eye: '#2b2118',
  eyeShine: '#ffffff',
  cheek: '#ff9eb5',
  sweat: '#8ecae6',
  seasick: 'rgba(130, 196, 80, 0.55)',

  // Overlays and UI
  shadow: 'rgba(43, 33, 24, 0.22)',
  shadowSoft: 'rgba(43, 33, 24, 0.09)',
  confettiRed: '#ef476f',
  confettiYellow: '#ffd166',
  confettiGreen: '#06d6a0',
  confettiBlue: '#118ab2',
  paperEdge: 'rgba(255, 255, 255, 0.45)',
  gridLine: 'rgba(255, 255, 255, 0.6)',
  highlight: 'rgba(239, 71, 111, 0.45)',
  highlightEdge: '#ef476f',
  strain: '#2b2118',
  ink: '#2b2118',
  paper: '#fffaf0',
});

export type PaletteToken = keyof typeof PALETTE;

/** Foreground/background pairs used for text; each must reach 4.5:1 (Req 22.5, checked with a11y.ts). */
export const TEXT_PAIRS: ReadonlyArray<{
  name: string;
  fg: string;
  bg: string;
}> = Object.freeze([
  { name: 'ink-on-paper', fg: PALETTE.ink, bg: PALETTE.paper },
  { name: 'ink-on-sky', fg: PALETTE.ink, bg: PALETTE.skyBottom },
  { name: 'paper-on-deep-water', fg: PALETTE.paper, bg: PALETTE.waterDeep },
]);
