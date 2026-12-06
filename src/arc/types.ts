export type ArcColor = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ArcGrid = number[][];

export interface ArcPair {
  input: ArcGrid;
  output?: ArcGrid;
}

export type TaskSource = 'builtin' | 'arc2_eval' | 'arc2_train' | 'local' | 'drive';

export interface ArcTask {
  id: string;
  title: string;
  category?: string;
  source: TaskSource;
  driveFileId?: string;
  driveFileName?: string;
  train: ArcPair[];
  test: ArcPair[];
}

export interface DiffCoord {
  r: number;
  c: number;
  predicted: number | null;
  expected: number | null;
}

export interface VerificationPairResult {
  index: number;
  passed: boolean;
  dimensionMatch: boolean;
  exactMatch: boolean;
  cellAccuracy: number;
  totalCells: number;
  matchingCells: number;
  diffCoords: DiffCoord[];
  predicted: ArcGrid | null;
  error?: string;
}

export interface VerificationReport {
  passedCount: number;
  totalCount: number;
  allPassed: boolean;
  meanAccuracy: number;
  pairs: VerificationPairResult[];
  testPredictions: (ArcGrid | null)[];
  codeError?: string;
}

export type NativeProgramVariantKind = 'fused' | 'room' | 'scene';

export interface NativeTaskProgramVariant {
  variant: NativeProgramVariantKind;
  label: string;
  programPath: string;
  lexiconPath?: string;
  abstraction?: string;
  programCode: string;
  lexiconCode?: string;
  expandedCode?: string;
  reads: string[];
  words: string[];
  readingMd?: string;
  gapsMd?: string;
  reportJson?: unknown;
}

export interface NativeTaskCatalogEntry {
  taskId: string;
  abstraction?: string;
  abstractionDescription?: string;
  variants: NativeTaskProgramVariant[];
  hasFusedLp: boolean;
  hasRoom: boolean;
  hasScene: boolean;
}

export interface NativeTracePass {
  passIndex: number;
  gridKey?: string;
  requests: Array<Record<string, unknown>>;
  made: Array<Record<string, unknown>>;
}

export interface NativeDiffResult {
  same: boolean;
  summary?: string;
  missing?: unknown[];
  extra?: unknown[];
  changed?: unknown[];
}

export interface NativeRunReport {
  ok: boolean;
  status: string;
  variant?: NativeProgramVariantKind;
  abstraction: string;
  barrierUsed: boolean;
  report: VerificationReport;
  tracePasses: NativeTracePass[];
  sampleFacts: string;
  diffByPair: Record<number, NativeDiffResult>;
  reads: string[];
  words: string[];
  solverVersion: string;
  solveTimeMs: number;
  probeResult?: unknown;
}

export interface NativeSceneNode {
  id: string;
  level: string;
  colours: number[];
  size: number;
  holes: number;
  shapes: string[];
  bbox?: [number, number, number, number];
  cells: Array<[number, number]>;
  fillsBox?: boolean;
  touchesFrame?: boolean;
  frameSides?: string[];
  extent?: number[];
  symmetric?: string[];
  kinds?: string[];
  parentId?: string;
}

export interface NativeSceneEdge {
  fromId: string;
  toId: string;
  rel: string;
  ways?: string[];
}

export interface NativeSceneGraph {
  gridKey?: string;
  rows: number;
  cols: number;
  abstraction: string;
  delta: string;
  stored: Record<string, unknown>;
  reads: string[];
  nodes: NativeSceneNode[];
  edges: NativeSceneEdge[];
  aspFacts: string;
}

export interface SynthesisIteration {
  round: number;
  hypothesis: string;
  observations: string[];
  code: string;
  verification: VerificationReport;
  durationMs: number;
  nativeRun?: NativeRunReport;
}

export interface SynthesisResponse {
  taskId: string;
  model: string;
  solverKind?: 'native' | 'gemini';
  usedRuleName?: string;
  usedEdgeRelations?: string[];
  iterations: SynthesisIteration[];
  bestCode: string;
  bestHypothesis: string;
  allTrainPassed: boolean;
  attempt1Predictions: (ArcGrid | null)[];
  attempt2Predictions: (ArcGrid | null)[];
  nativeRun?: NativeRunReport;
}

export interface TestAttemptPair {
  attempt_1: ArcGrid;
  attempt_2: ArcGrid;
}

export type TaskStatus = 'unsolved' | 'draft' | 'train_verified' | 'exact_match';

export interface TaskAttemptState {
  taskId: string;
  testAttempts: TestAttemptPair[];
  activeCode?: string;
  activeHypothesis?: string;
  activeVariant?: NativeProgramVariantKind;
  solverKind?: 'native' | 'gemini';
  lastVerification?: VerificationReport;
  nativeRun?: NativeRunReport;
  iterations?: SynthesisIteration[];
  updatedAt: number;
}

export type SubmissionPayload = Record<string, TestAttemptPair[]>;

export type ArcColorSpec = {
  id: ArcColor;
  name: string;
  hex: string;
  textHex: string;
};

export interface ArgaBBox {
  minR: number;
  minC: number;
  maxR: number;
  maxC: number;
  width: number;
  height: number;
}

export interface ArgaNode {
  id: string;
  color: number;
  size: number;
  bbox: ArgaBBox;
  cells: Array<[number, number]>;
  touchesBorder: boolean;
  isRectangular: boolean;
}

export type ArgaEdgeRelation =
  | 'adjacent'
  | 'aligned_row'
  | 'aligned_col'
  | 'contains'
  | 'same_shape'
  | 'same_color';

export interface ArgaEdge {
  fromId: string;
  toId: string;
  relation: ArgaEdgeRelation;
}

export interface ArgaGraphSummary {
  connectivity: 4 | 8;
  rows: number;
  cols: number;
  nodes: ArgaNode[];
  edges: ArgaEdge[];
  invariants: string[];
}

export interface RepoFileItem {
  id: string;
  name: string;
  path: string;
  extension: string;
  source: 'drive' | 'local';
  content?: string;
  pinnedForSolver: boolean;
  sizeBytes?: number;
  mimeType?: string;
  driveFileId?: string;
}

export const ARC_COLORS: ArcColorSpec[] = [
  { id: 0, name: 'Black', hex: '#111827', textHex: '#F8FAFC' },
  { id: 1, name: 'Blue', hex: '#1E93FF', textHex: '#FFFFFF' },
  { id: 2, name: 'Red', hex: '#F93C31', textHex: '#FFFFFF' },
  { id: 3, name: 'Green', hex: '#4FCC30', textHex: '#0F172A' },
  { id: 4, name: 'Yellow', hex: '#FFDC00', textHex: '#0F172A' },
  { id: 5, name: 'Gray', hex: '#94A3B8', textHex: '#0F172A' },
  { id: 6, name: 'Magenta', hex: '#E53AA3', textHex: '#FFFFFF' },
  { id: 7, name: 'Orange', hex: '#FF851B', textHex: '#0F172A' },
  { id: 8, name: 'Cyan', hex: '#87D8F1', textHex: '#0F172A' },
  { id: 9, name: 'Maroon', hex: '#921231', textHex: '#FFFFFF' },
];
