// The subset of the 2D canvas API that the renderer uses. Drawing code takes
// this type instead of CanvasRenderingContext2D so tests can pass a small
// recording fake without a DOM. A real CanvasRenderingContext2D satisfies it.

export type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'quadraticCurveTo'
  | 'bezierCurveTo'
  | 'arc'
  | 'ellipse'
  | 'rect'
  | 'fill'
  | 'stroke'
  | 'fillRect'
  | 'clearRect'
  | 'translate'
  | 'rotate'
  | 'scale'
  | 'setTransform'
  | 'createLinearGradient'
  | 'createPattern'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'globalAlpha'
  | 'lineJoin'
  | 'lineCap'
>;

export type Point = { x: number; y: number };
