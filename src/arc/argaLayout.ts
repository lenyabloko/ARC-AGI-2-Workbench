import { ArgaEdge, ArgaGraphSummary, ArgaNode } from './types';

export interface PositionedArgaNode {
  node: ArgaNode;
  x: number;
  y: number;
  radius: number;
}

export interface PositionedArgaEdge {
  edge: ArgaEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  directed: boolean;
}

export type EdgeFilterMode = 'program' | 'key' | 'topo' | 'align' | 'match' | 'all';

export function filterArgaEdges(
  edges: ArgaEdge[],
  mode: EdgeFilterMode,
  nodeCount: number,
  customProgramEdges?: ArgaEdge[]
): ArgaEdge[] {
  if (mode === 'program') {
    if (customProgramEdges !== undefined) {
      return customProgramEdges;
    }
    // Fallback when no deterministic program matched: show topological & alignment edges only (no same_color/same_shape)
    return edges.filter(
      (e) =>
        e.relation === 'contains' ||
        e.relation === 'adjacent' ||
        e.relation === 'aligned_col' ||
        e.relation === 'aligned_row'
    );
  }
  if (mode === 'topo') {
    return edges.filter((e) => e.relation === 'contains' || e.relation === 'adjacent');
  }
  if (mode === 'align') {
    return edges.filter((e) => e.relation === 'aligned_row' || e.relation === 'aligned_col');
  }
  if (mode === 'match') {
    return edges.filter((e) => e.relation === 'same_color' || e.relation === 'same_shape');
  }
  if (mode === 'key') {
    // Essential structural edges (excludes same_color noise)
    const topo = edges.filter(
      (e) => e.relation === 'contains' || e.relation === 'adjacent'
    );
    const align = edges.filter(
      (e) => e.relation === 'aligned_col' || e.relation === 'aligned_row'
    );
    const shape = nodeCount <= 12 ? edges.filter((e) => e.relation === 'same_shape') : [];

    const combined = [...topo, ...align, ...shape];
    return combined.length <= 32 ? combined : [...topo, ...align.slice(0, 20), ...shape];
  }
  return edges;
}

export function computeArgaGraphLayout(
  summary: ArgaGraphSummary,
  options?: {
    width?: number;
    height?: number;
    padding?: number;
    maxNodes?: number;
    edgeFilter?: EdgeFilterMode;
    customProgramEdges?: ArgaEdge[];
  }
): {
  width: number;
  height: number;
  nodes: PositionedArgaNode[];
  edges: PositionedArgaEdge[];
  truncatedNodeCount: number;
} {
  const width = options?.width ?? 380;
  const height = options?.height ?? 260;
  const padding = options?.padding ?? 28;
  const maxNodes = options?.maxNodes ?? 28;
  const edgeFilter = options?.edgeFilter ?? 'program';

  const allNodes = summary.nodes;
  const truncatedNodeCount = Math.max(0, allNodes.length - maxNodes);
  // Keep largest/most prominent nodes if truncated so graph remains legible
  const activeNodes =
    allNodes.length > maxNodes
      ? [...allNodes].sort((a, b) => b.size - a.size).slice(0, maxNodes)
      : allNodes;

  const gridRows = Math.max(1, summary.rows);
  const gridCols = Math.max(1, summary.cols);
  const usableW = Math.max(40, width - padding * 2);
  const usableH = Math.max(40, height - padding * 2);
  const baseMinR = activeNodes.length > 14 ? 9 : 12;
  const baseMaxR = activeNodes.length > 14 ? 15 : 19;

  const points = activeNodes.map((node, idx) => {
    const cxGrid = (node.bbox.minC + node.bbox.maxC) / 2 + 0.5;
    const cyGrid = (node.bbox.minR + node.bbox.maxR) / 2 + 0.5;
    const ax = padding + (cxGrid / gridCols) * usableW;
    const ay = padding + (cyGrid / gridRows) * usableH;
    // Tiny deterministic spiral nudge so identical centroids separate cleanly
    const angle = idx * 2.39996;
    const x = ax + Math.cos(angle) * 1.5;
    const y = ay + Math.sin(angle) * 1.5;
    const radius = Math.max(
      baseMinR,
      Math.min(baseMaxR, Math.round(baseMinR + Math.sqrt(node.size) * 1.6))
    );
    return { node, ax, ay, x, y, radius };
  });

  // Deterministic spring-to-grid-anchor + pairwise repulsion to eliminate overlapping nodes
  const iterations = 36;
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < points.length; i++) {
      // Gentle pull back toward spatial grid centroid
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
      const margin = pt.radius + 10;
      pt.x = Math.max(margin, Math.min(width - margin, pt.x));
      pt.y = Math.max(margin, Math.min(height - margin, pt.y));
    }
  }

  const posById = new Map<string, PositionedArgaNode>();
  const positionedNodes: PositionedArgaNode[] = points.map((pt) => {
    const entry: PositionedArgaNode = {
      node: pt.node,
      x: Math.round(pt.x * 10) / 10,
      y: Math.round(pt.y * 10) / 10,
      radius: pt.radius,
    };
    posById.set(pt.node.id, entry);
    return entry;
  });

  const visibleEdges = filterArgaEdges(
    summary.edges,
    edgeFilter,
    activeNodes.length,
    options?.customProgramEdges
  );
  const positionedEdges: PositionedArgaEdge[] = [];
  for (const edge of visibleEdges) {
    const src = posById.get(edge.fromId);
    const dst = posById.get(edge.toId);
    if (!src || !dst) continue;
    positionedEdges.push({
      edge,
      x1: src.x,
      y1: src.y,
      x2: dst.x,
      y2: dst.y,
      directed: edge.relation === 'contains',
    });
  }

  return {
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges,
    truncatedNodeCount,
  };
}
