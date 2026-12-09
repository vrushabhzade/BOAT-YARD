import { useEffect, useRef, useState } from 'react';
import type { Cell, RaftDesign, ResolvedWorld } from '../../shared/sim/types';
import {
  computeLayout,
  currentDpr,
  observeSize,
  type Layout,
} from '../canvas/layout';
import { createRenderer, type Renderer } from '../canvas/renderer';

// A still Build-view drawing of a design with some cells highlighted. The
// Result screen uses it to show where a Passenger fell from (Req 20.4). It
// never animates, so it needs no reduced-motion handling.

export type RaftSnapshotProps = {
  world: ResolvedWorld;
  design: RaftDesign;
  highlights: readonly Cell[];
  /** Text alternative for the drawing. */
  label: string;
};

function sameLayout(a: Layout | null, b: Layout): boolean {
  return (
    a !== null &&
    a.width === b.width &&
    a.height === b.height &&
    a.dpr === b.dpr
  );
}

export function RaftSnapshot({
  world,
  design,
  highlights,
  label,
}: RaftSnapshotProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) rendererRef.current = createRenderer(canvas);
    return () => {
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    return observeSize(wrap, ({ width }) => {
      const next = computeLayout(width, undefined, currentDpr());
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    });
  }, []);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !layout) return;
    renderer.resize(layout);
    renderer.drawBuild({
      world,
      design,
      highlights,
      reducedMotion: true,
      showGrid: true,
    });
  }, [world, design, highlights, layout]);

  return (
    <div ref={wrapRef} className="w-full">
      <canvas ref={canvasRef} className="block" role="img" aria-label={label} />
    </div>
  );
}
