import React, { useState } from 'react';
import { ARC_COLORS, ArcGrid, DiffCoord } from '../arc/types';

interface ArcGridViewProps {
  grid: ArcGrid;
  label?: string;
  interactive?: boolean;
  showNumbers?: boolean;
  maxWidthPx?: number;
  cellSizePx?: number;
  diffCoords?: DiffCoord[];
  highlightCoords?: Array<[number, number]>;
  onCellInteract?: (r: number, c: number) => void;
  onPaintStrokeStart?: () => void;
}

export const ArcGridView: React.FC<ArcGridViewProps> = ({
  grid,
  label,
  interactive = false,
  showNumbers = false,
  maxWidthPx = 280,
  cellSizePx,
  diffCoords,
  highlightCoords,
  onCellInteract,
  onPaintStrokeStart,
}) => {
  const [isPainting, setIsPainting] = useState(false);
  const [hoverCoord, setHoverCoord] = useState<{ r: number; c: number; value: number } | null>(null);

  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;

  const maxDim = Math.max(rows, cols, 1);
  // Reserve 1px per grid gap + 4px border/padding overhead so rendered width never exceeds maxWidthPx
  const availableCellBudget = Math.max(maxDim * 3, maxWidthPx - (maxDim + 4));
  const computedCellSize =
    cellSizePx ?? Math.max(3, Math.min(34, Math.floor(availableCellBudget / maxDim)));

  const diffSet = new Set(diffCoords?.map((d) => `${d.r},${d.c}`) ?? []);
  const highlightSet = highlightCoords
    ? new Set(highlightCoords.map(([r, c]) => `${r},${c}`))
    : null;

  const handlePointerDown = (r: number, c: number) => {
    if (!interactive || !onCellInteract) return;
    onPaintStrokeStart?.();
    setIsPainting(true);
    onCellInteract(r, c);
  };

  const handlePointerEnter = (r: number, c: number, value: number) => {
    setHoverCoord({ r, c, value });
    if (interactive && isPainting && onCellInteract) {
      onCellInteract(r, c);
    }
  };

  return (
    <div
      className="inline-flex flex-col gap-1.5 select-none"
      onPointerUp={() => setIsPainting(false)}
      onPointerLeave={() => {
        setIsPainting(false);
        setHoverCoord(null);
      }}
    >
      {(label || interactive) && (
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
          {label ? (
            <span className="font-medium text-slate-700 whitespace-nowrap">{label}</span>
          ) : (
            <span />
          )}
          <span className="font-mono tabular-nums text-[11px] text-slate-500 whitespace-nowrap">
            {rows}×{cols}
            {hoverCoord ? ` · r${hoverCoord.r},c${hoverCoord.c} (${hoverCoord.value})` : ''}
          </span>
        </div>
      )}

      <div
        className={`inline-grid border border-slate-300 bg-slate-200 p-[1px] ${
          interactive ? 'cursor-crosshair' : ''
        }`}
        style={{
          gridTemplateColumns: `repeat(${cols}, ${computedCellSize}px)`,
          gap: '1px',
        }}
        role="grid"
        aria-label={label ? `${label} (${rows} by ${cols} grid)` : `ARC grid (${rows} by ${cols})`}
      >
        {grid.map((row, r) =>
          row.map((cell, c) => {
            const colorSpec = ARC_COLORS[cell] ?? ARC_COLORS[0];
            const coordKey = `${r},${c}`;
            const isDiff = diffSet.has(coordKey);
            const isHighlighted = highlightSet ? highlightSet.has(coordKey) : false;
            const isDimmed = highlightSet ? !isHighlighted : false;
            const key = `${r}-${c}`;
            const title = `r${r}, c${c}: ${colorSpec.name} (${cell})${isDiff ? ' — mismatch' : ''}`;

            if (interactive) {
              return (
                <button
                  key={key}
                  type="button"
                  onPointerDown={() => handlePointerDown(r, c)}
                  onPointerEnter={() => handlePointerEnter(r, c, cell)}
                  onFocus={() => setHoverCoord({ r, c, value: cell })}
                  title={title}
                  aria-label={title}
                  className={`relative flex items-center justify-center font-mono text-[11px] font-semibold focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    isDiff ? 'ring-2 ring-inset ring-red-600' : ''
                  }`}
                  style={{
                    width: `${computedCellSize}px`,
                    height: `${computedCellSize}px`,
                    backgroundColor: colorSpec.hex,
                    color: colorSpec.textHex,
                  }}
                >
                  {showNumbers && computedCellSize >= 14 ? cell : null}
                </button>
              );
            }

            return (
              <div
                key={key}
                onMouseEnter={() => setHoverCoord({ r, c, value: cell })}
                title={title}
                className={`relative flex items-center justify-center font-mono text-[10px] font-semibold ${
                  isDiff
                    ? 'ring-2 ring-inset ring-red-600'
                    : isHighlighted
                    ? 'ring-2 ring-inset ring-blue-500'
                    : ''
                } ${isDimmed ? 'opacity-35' : ''}`}
                style={{
                  width: `${computedCellSize}px`,
                  height: `${computedCellSize}px`,
                  backgroundColor: colorSpec.hex,
                  color: colorSpec.textHex,
                }}
              >
                {showNumbers && computedCellSize >= 14 ? cell : null}
                {isDiff && !showNumbers && computedCellSize >= 10 ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-white ring-1 ring-red-700" />
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
