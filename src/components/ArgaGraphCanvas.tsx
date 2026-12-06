import React, { useMemo, useState } from 'react';
import { ARC_COLORS, NativeSceneEdge, NativeSceneGraph, NativeSceneNode } from '../arc/types';

export type NativeEdgeFilterMode = 'program' | 'spatial' | 'hierarchy' | 'all';

interface ArgaGraphCanvasProps {
  scene: NativeSceneGraph | null;
  hasNativeR7: boolean;
  loadingScene: boolean;
  sceneError: string | null;
  activeProgramReads: string[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onOpenDrive: () => void;
}

const FILTER_TABS: Array<{ id: NativeEdgeFilterMode; label: string }> = [
  { id: 'program', label: 'Program Reads' },
  { id: 'spatial', label: 'Spatial' },
  { id: 'hierarchy', label: 'Hierarchy' },
  { id: 'all', label: 'All' },
];

const SPATIAL_RELS = new Set([
  'adjacent',
  'touches',
  'touches_at_corner',
  'aligned_row',
  'aligned_col',
  'aligned',
  'left_of',
  'right_of',
  'above',
  'below',
  'overlaps',
  'diagonal',
]);

const HIERARCHY_RELS = new Set([
  'contains',
  'inside',
  'part_of',
  'has_part',
  'hole_of',
  'fills_box',
  'parent',
]);

function edgeStroke(rel: string): { stroke: string; dash?: string } {
  if (HIERARCHY_RELS.has(rel)) return { stroke: '#7C3AED' };
  if (rel.includes('corner') || rel.includes('diag')) return { stroke: '#0D9488', dash: '4 3' };
  if (rel.includes('aligned') || rel.includes('row') || rel.includes('col')) {
    return { stroke: '#0284C7', dash: '5 3' };
  }
  if (rel.includes('adj') || rel.includes('touch')) return { stroke: '#2563EB' };
  return { stroke: '#475569' };
}

interface PositionedNode {
  node: NativeSceneNode;
  x: number;
  y: number;
  radius: number;
}

function layoutNativeScene(
  scene: NativeSceneGraph,
  activeReads: string[],
  filter: NativeEdgeFilterMode,
  width = 380,
  height = 250
) {
  const padding = 28;
  const maxNodes = 28;
  const activeNodes =
    scene.nodes.length > maxNodes
      ? [...scene.nodes].sort((a, b) => b.size - a.size).slice(0, maxNodes)
      : scene.nodes;

  const truncatedCount = Math.max(0, scene.nodes.length - maxNodes);
  const gridRows = Math.max(1, scene.rows);
  const gridCols = Math.max(1, scene.cols);
  const usableW = Math.max(40, width - padding * 2);
  const usableH = Math.max(40, height - padding * 2);
  const minR = activeNodes.length > 14 ? 9 : 12;
  const maxR = activeNodes.length > 14 ? 15 : 19;

  const points = activeNodes.map((node, idx) => {
    const [minRow, minCol, maxRow, maxCol] = node.bbox ?? [0, 0, 0, 0];
    const cxGrid = (minCol + maxCol) / 2 + 0.5;
    const cyGrid = (minRow + maxRow) / 2 + 0.5;
    const ax = padding + (cxGrid / gridCols) * usableW;
    const ay = padding + (cyGrid / gridRows) * usableH;
    const angle = idx * 2.39996;
    const radius = Math.max(
      minR,
      Math.min(maxR, Math.round(minR + Math.sqrt(Math.max(1, node.size)) * 1.5))
    );
    return {
      node,
      ax,
      ay,
      x: ax + Math.cos(angle) * 1.5,
      y: ay + Math.sin(angle) * 1.5,
      radius,
    };
  });

  for (let iter = 0; iter < 36; iter++) {
    for (let i = 0; i < points.length; i++) {
      points[i].x += (points[i].ax - points[i].x) * 0.14;
      points[i].y += (points[i].ay - points[i].y) * 0.14;
      for (let j = i + 1; j < points.length; j++) {
        const dx = points[j].x - points[i].x;
        const dy = points[j].y - points[i].y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = points[i].radius + points[j].radius + 14;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const nx = dx / dist;
          const ny = dy / dist;
          points[i].x -= nx * push;
          points[i].y -= ny * push;
          points[j].x += nx * push;
          points[j].y += ny * push;
        }
      }
    }
    for (const pt of points) {
      const m = pt.radius + 10;
      pt.x = Math.max(m, Math.min(width - m, pt.x));
      pt.y = Math.max(m, Math.min(height - m, pt.y));
    }
  }

  const posById = new Map<string, PositionedNode>();
  const nodes: PositionedNode[] = points.map((pt) => {
    const entry: PositionedNode = {
      node: pt.node,
      x: Math.round(pt.x * 10) / 10,
      y: Math.round(pt.y * 10) / 10,
      radius: pt.radius,
    };
    posById.set(pt.node.id, entry);
    return entry;
  });

  const readSet = new Set(
    (activeReads.length > 0 ? activeReads : scene.reads).map((r) => r.toLowerCase())
  );

  const visibleEdges = scene.edges.filter((e) => {
    const relLower = e.rel.toLowerCase();
    // Always omit same_shape / same_color noise unless explicitly read in active .lp
    if ((relLower === 'same_shape' || relLower === 'same_color') && !readSet.has(relLower)) {
      return false;
    }
    if (filter === 'program') {
      if (readSet.size > 0) return readSet.has(relLower);
      return SPATIAL_RELS.has(relLower) || HIERARCHY_RELS.has(relLower);
    }
    if (filter === 'spatial') return SPATIAL_RELS.has(relLower);
    if (filter === 'hierarchy') return HIERARCHY_RELS.has(relLower);
    return true;
  });

  const edges = visibleEdges
    .map((edge) => {
      const src = posById.get(edge.fromId);
      const dst = posById.get(edge.toId);
      if (!src || !dst) return null;
      return {
        edge,
        x1: src.x,
        y1: src.y,
        x2: dst.x,
        y2: dst.y,
        directed: HIERARCHY_RELS.has(edge.rel.toLowerCase()),
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  return { width, height, nodes, edges, truncatedCount, readSet };
}

export const ArgaGraphCanvas: React.FC<ArgaGraphCanvasProps> = ({
  scene,
  hasNativeR7,
  loadingScene,
  sceneError,
  activeProgramReads,
  selectedNodeId,
  onSelectNode,
  onOpenDrive,
}) => {
  const [edgeFilter, setEdgeFilter] = useState<NativeEdgeFilterMode>('program');
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<NativeSceneEdge | null>(null);

  const layout = useMemo(() => {
    if (!scene) return null;
    return layoutNativeScene(scene, activeProgramReads, edgeFilter);
  }, [scene, activeProgramReads, edgeFilter]);

  const activeNodeId = hoveredNodeId ?? selectedNodeId;
  const activeNode = useMemo(
    () => layout?.nodes.find((n) => n.node.id === activeNodeId)?.node ?? null,
    [layout, activeNodeId]
  );

  const renderedEdges = useMemo(() => {
    if (!layout) return [];
    const pairCounts = new Map<string, number>();
    for (const item of layout.edges) {
      const key =
        item.edge.fromId < item.edge.toId
          ? `${item.edge.fromId}|${item.edge.toId}`
          : `${item.edge.toId}|${item.edge.fromId}`;
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
    const pairIdx = new Map<string, number>();
    return layout.edges.map((item, idx) => {
      const key =
        item.edge.fromId < item.edge.toId
          ? `${item.edge.fromId}|${item.edge.toId}`
          : `${item.edge.toId}|${item.edge.fromId}`;
      const total = pairCounts.get(key) ?? 1;
      const seen = pairIdx.get(key) ?? 0;
      pairIdx.set(key, seen + 1);

      const dx = item.x2 - item.x1;
      const dy = item.y2 - item.y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const offset = total > 1 ? (seen - (total - 1) / 2) * 22 : 0;
      const cx = (item.x1 + item.x2) / 2 + nx * offset;
      const cy = (item.y1 + item.y2) / 2 + ny * offset;
      const targetNode = layout.nodes.find((n) => n.node.id === item.edge.toId);
      const endOffset = item.directed && targetNode ? targetNode.radius + 4 : 0;
      const tx = endOffset > 0 ? item.x2 - (dx / len) * endOffset : item.x2;
      const ty = endOffset > 0 ? item.y2 - (dy / len) * endOffset : item.y2;

      return {
        ...item,
        key: `${item.edge.fromId}-${item.edge.toId}-${item.edge.rel}-${idx}`,
        d: offset === 0 ? `M ${item.x1} ${item.y1} L ${tx} ${ty}` : `M ${item.x1} ${item.y1} Q ${cx} ${cy} ${tx} ${ty}`,
      };
    });
  }, [layout]);

  const incidentNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeNodeId || !layout) return set;
    set.add(activeNodeId);
    for (const item of layout.edges) {
      if (item.edge.fromId === activeNodeId) set.add(item.edge.toId);
      if (item.edge.toId === activeNodeId) set.add(item.edge.fromId);
    }
    return set;
  }, [layout, activeNodeId]);

  if (!hasNativeR7) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-2">
        <p className="font-semibold">Native ARCGraph_v2 Runtime Not Synced</p>
        <p className="leading-relaxed">
          Sync <span className="font-mono">repository_work*.tar.gz</span> from{' '}
          <span className="font-mono">My Drive\arc_backup\arc_extended_arga\docs</span> (or Import
          → Upload .tar.gz) to render native <span className="font-mono">ARCGraph_v2</span> nodes,{' '}
          <span className="font-mono">read(...)</span> edges, and{' '}
          <span className="font-mono">gol_handler.facts</span>.
        </p>
        <button
          type="button"
          onClick={onOpenDrive}
          className="font-semibold text-blue-700 hover:underline"
        >
          Open Drive Library →
        </button>
      </div>
    );
  }

  return (
    <div className="pt-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-slate-800">ARCGraph_v2 Scene Graph</h3>
        <div
          className="flex items-center gap-0.5 rounded-md bg-slate-100 p-0.5"
          role="group"
          aria-label="Filter ARCGraph_v2 edges"
        >
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setEdgeFilter(tab.id)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                edgeFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loadingScene ? (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
          Building native ARCGraph_v2 scene...
        </div>
      ) : sceneError ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {sceneError}
        </div>
      ) : !layout || layout.nodes.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
          No ARCGraph_v2 object nodes in this scene.
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-50">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="block h-auto w-full select-none"
            role="img"
            aria-label={`ARCGraph_v2 graph with ${layout.nodes.length} nodes and ${renderedEdges.length} visible edges`}
            onClick={(e) => {
              if (e.target === e.currentTarget) onSelectNode(null);
            }}
          >
            <defs>
              <pattern id="native-grid-dots" width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="10" cy="10" r="0.8" fill="#CBD5E1" />
              </pattern>
              <marker
                id="native-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#7C3AED" />
              </marker>
            </defs>

            <rect
              width={layout.width}
              height={layout.height}
              fill="url(#native-grid-dots)"
              onClick={() => onSelectNode(null)}
            />

            {renderedEdges.map((item) => {
              const st = edgeStroke(item.edge.rel);
              const isIncident = activeNodeId
                ? item.edge.fromId === activeNodeId || item.edge.toId === activeNodeId
                : false;
              const isHover =
                hoveredEdge?.fromId === item.edge.fromId &&
                hoveredEdge?.toId === item.edge.toId &&
                hoveredEdge?.rel === item.edge.rel;
              const opacity = activeNodeId
                ? isIncident
                  ? 0.95
                  : 0.12
                : isHover
                ? 1
                : 0.72;

              return (
                <g key={item.key}>
                  <path
                    d={item.d}
                    fill="none"
                    stroke={st.stroke}
                    strokeWidth={isIncident || isHover ? 2 : 1.3}
                    strokeDasharray={st.dash}
                    strokeOpacity={opacity}
                    markerEnd={item.directed ? 'url(#native-arrow)' : undefined}
                    onMouseEnter={() => setHoveredEdge(item.edge)}
                    onMouseLeave={() => setHoveredEdge(null)}
                    className="cursor-pointer transition-opacity"
                  />
                  <path
                    d={item.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    onMouseEnter={() => setHoveredEdge(item.edge)}
                    onMouseLeave={() => setHoveredEdge(null)}
                    className="cursor-pointer"
                  />
                </g>
              );
            })}

            {layout.nodes.map(({ node, x, y, radius }) => {
              const primaryColor = node.colours[0] ?? 0;
              const colorSpec = ARC_COLORS[primaryColor] ?? ARC_COLORS[0];
              const isSelected = selectedNodeId === node.id;
              const isHovered = hoveredNodeId === node.id;
              const isDimmed = Boolean(activeNodeId && !incidentNodeIds.has(node.id));
              const isPart = node.level === 'part' || node.level === 'token';
              const shortLabel = node.id.replace(/^(obj_|n_)/, '').slice(0, 4);

              return (
                <g
                  key={node.id}
                  transform={`translate(${x}, ${y})`}
                  opacity={isDimmed ? 0.25 : 1}
                  onClick={() => onSelectNode(isSelected ? null : node.id)}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  className="cursor-pointer transition-opacity outline-none"
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.id} (${node.level}): ${node.size} cells`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectNode(isSelected ? null : node.id);
                    }
                  }}
                >
                  {(isSelected || isHovered) && (
                    <circle
                      r={radius + 4}
                      fill="none"
                      stroke="#2563EB"
                      strokeWidth={2}
                      strokeOpacity={isSelected ? 0.9 : 0.45}
                    />
                  )}
                  <circle
                    r={radius}
                    fill={colorSpec.hex}
                    stroke={isSelected ? '#2563EB' : '#0F172A'}
                    strokeDasharray={isPart ? '2 2' : undefined}
                    strokeWidth={isSelected ? 2 : 1.25}
                  />
                  <text
                    y={3.5}
                    textAnchor="middle"
                    fontSize={radius >= 13 ? '9.5' : '8'}
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                    fontWeight="700"
                    fill={colorSpec.textHex}
                    pointerEvents="none"
                  >
                    {shortLabel}
                  </text>
                  {(layout.nodes.length <= 16 || isSelected || isHovered) && (
                    <text
                      y={radius + 10}
                      textAnchor="middle"
                      fontSize="8"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                      fontWeight={isSelected ? '700' : '500'}
                      fill={isSelected ? '#1D4ED8' : '#475569'}
                      pointerEvents="none"
                    >
                      {node.id}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          <div className="space-y-1 border-t border-slate-200 bg-white px-3 py-2 text-[11px]">
            <div className="font-mono text-slate-700 truncate">
              {hoveredEdge
                ? `${hoveredEdge.fromId} --[${hoveredEdge.rel}${
                    hoveredEdge.ways?.length ? `:${hoveredEdge.ways.join(',')}` : ''
                  }]--> ${hoveredEdge.toId}`
                : activeNode
                ? `${activeNode.id} [${activeNode.level}] · colors [${activeNode.colours.join(
                    ','
                  )}] · ${activeNode.size}c · ${activeNode.holes} holes${
                    activeNode.fillsBox ? ' · fills_box' : ''
                  }`
                : `${scene?.abstraction ?? 'auto'} · ${layout.nodes.length} nodes · ${
                    renderedEdges.length
                  }/${scene?.edges.length ?? 0} edges${
                    edgeFilter === 'program' && layout.readSet.size > 0
                      ? ` (reads: ${Array.from(layout.readSet).join(', ')})`
                      : ''
                  }`}
              {layout.truncatedCount > 0 ? ` (+${layout.truncatedCount} hidden)` : ''}
            </div>
            {renderedEdges.length === 0 && (
              <p className="text-[10px] text-slate-400">
                {edgeFilter === 'program' && layout.readSet.size > 0
                  ? `Active read(...) relations [${Array.from(layout.readSet).join(', ')}] have 0 matches on this grid.`
                  : 'No edges in active filter.'}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
