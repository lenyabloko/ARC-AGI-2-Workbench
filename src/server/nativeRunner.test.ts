import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArcTask } from '../arc/types';
import {
  ensureNativePythonRuntime,
  getNativePythonEnv,
  inspectNativeSceneGraph,
  isNativeR7Available,
  mergePythonPath,
  probeNativeLexicon,
  runNativeClingoTask,
} from './nativeRunner';

async function buildMinimalR7Fixture(rootDir: string): Promise<void> {
  const brainDir = path.join(rootDir, 'work', 'r7', 'decl', 'brain');
  const fusedDir = path.join(brainDir, 'fused');
  const arcDir = path.join(rootDir, 'work', 'r7', 'decl', 'asp2', 'arc');

  await fs.mkdir(fusedDir, { recursive: true });
  await fs.mkdir(arcDir, { recursive: true });

  await fs.writeFile(
    path.join(fusedDir, 'abstractions.json'),
    JSON.stringify({ stub_task: 'film' }),
    'utf8'
  );
  await fs.writeFile(path.join(fusedDir, 'barrier.lp'), '% barrier', 'utf8');

  await fs.writeFile(
    path.join(arcDir, 'stub_task.json'),
    JSON.stringify({
      d0_in: { grid: [[0, 1], [1, 0]] },
      d0_out: { grid: [[1, 0], [0, 1]] },
      t0_in: { grid: [[0, 2], [2, 0]] },
    }),
    'utf8'
  );

  await fs.writeFile(
    path.join(brainDir, 'choose.py'),
    'def choose(task_path):\n    return "film"\n',
    'utf8'
  );

  await fs.writeFile(
    path.join(brainDir, 'gol_handler.py'),
    [
      'def with_words(lp_code, lexicon_code=None):',
      '    return (lexicon_code + "\\n" if lexicon_code else "") + lp_code',
      'def facts(h, grid_key):',
      '    return f"node(n0). read(n0, n1, aligned_row). % grid={grid_key}"',
    ].join('\n'),
    'utf8'
  );

  await fs.writeFile(
    path.join(brainDir, 'handler_server.py'),
    [
      'import json',
      'class Handler:',
      '    def __init__(self, task_path, abstraction="film"):',
      '        with open(task_path, "r", encoding="utf-8") as f:',
      '            self.task_data = json.load(f)',
      '        self.abstraction = abstraction',
      '    def open(self, grid_key):',
      '        return {',
      '            "delta": "none",',
      '            "stored": {"abs": self.abstraction},',
      '            "nodes": [',
      '                {"id": "n0", "level": "whole", "colours": [1], "cells": [[0, 1]], "shapes": ["dot"]},',
      '                {"id": "n1", "level": "whole", "colours": [1], "cells": [[1, 0]], "shapes": ["dot"]},',
      '            ],',
      '            "edges": [',
      '                ["n0", "n1", "aligned_row"],',
      '                ["n0", "n1", "same_color"],',
      '            ],',
      '        }',
      '    def emit_rendered(self, grid_key):',
      '        g = self.task_data[grid_key]["grid"]',
      '        return [[g[r][1 - c] for c in range(2)] for r in range(2)]',
      '    def diff_rendered(self, in_key, out_key):',
      '        return {"same": True, "summary": "exact match", "missing": [], "extra": [], "changed": []}',
    ].join('\n'),
    'utf8'
  );

  await fs.writeFile(
    path.join(brainDir, 'gol_brain.py'),
    [
      'import json, os',
      'import clingo',
      'def run(task_path, program, abstraction, handler):',
      '    ctl = clingo.Control()',
      '    ctl.add("base", [], "ok_clingo.")',
      '    ctl.ground([("base", [])])',
      '    ctl.solve()',
      '    trace_path = os.environ.get("GOL_TRACE")',
      '    if trace_path:',
      '        with open(trace_path, "w", encoding="utf-8") as tf:',
      '            tf.write(json.dumps({"pass": 0, "grid": "d0_in", "requests": ["r0"], "made": ["m0"]}) + "\\n")',
      '    return {"status": "settled", "ok": True}',
      'def run_picture(handler, grid_key, program, abstraction):',
      '    return handler.emit_rendered(grid_key)',
    ].join('\n'),
    'utf8'
  );

  await fs.writeFile(
    path.join(brainDir, 'gol_room_tools.py'),
    'def probe(task_id, lexicon, program):\n    return {"task_id": task_id, "words": 1}\n',
    'utf8'
  );
}

test('nativeRunner invokes Python native_bridge.py + real clingo for run, scene, and probe', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-native-bridge-'));
  const task: ArcTask = {
    id: 'stub_task',
    title: 'Stub Task',
    source: 'local',
    train: [{ input: [[0, 1], [1, 0]], output: [[1, 0], [0, 1]] }],
    test: [{ input: [[0, 2], [2, 0]] }],
  };

  try {
    assert.equal(await isNativeR7Available(tmpBase), false);
    await buildMinimalR7Fixture(tmpBase);
    assert.equal(await isNativeR7Available(tmpBase), true);

    const lpCode = '% words: flip_h\nemit(X) :- read(A, B, aligned_row).';
    const runReport = await runNativeClingoTask({
      task,
      lpCode,
      variant: 'fused',
      abstraction: 'auto',
      repoRoot: tmpBase,
    });

    assert.equal(runReport.ok, true);
    assert.equal(runReport.status, 'settled');
    assert.equal(runReport.abstraction, 'film');
    assert.equal(runReport.barrierUsed, true);
    assert.equal(runReport.report.allPassed, true);
    assert.equal(runReport.report.meanAccuracy, 100);
    assert.deepEqual(runReport.report.testPredictions[0], [[2, 0], [0, 2]]);
    assert.deepEqual(runReport.reads, ['aligned_row']);
    assert.deepEqual(runReport.words, ['flip_h']);
    assert.equal(runReport.tracePasses.length, 1);
    assert.equal(runReport.diffByPair[0]?.same, true);

    const scene = await inspectNativeSceneGraph({
      task,
      gridKey: 'd0_in',
      lpCode,
      repoRoot: tmpBase,
    });
    assert.equal(scene.gridKey, 'd0_in');
    assert.equal(scene.nodes.length, 2);
    assert.equal(scene.edges.length, 2);
    assert.deepEqual(scene.reads, ['aligned_row']);
    assert.ok(scene.aspFacts.includes('node(n0)'));

    const probed = await probeNativeLexicon({
      task,
      lpCode,
      lexiconCode: 'word(flip_h).',
      repoRoot: tmpBase,
    });
    assert.equal(probed.ok, true);
    assert.deepEqual(probed.probeResult, { task_id: 'stub_task', words: 1 });
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('nativeRunner works with real r7/arcgraph_v2/graph_diff.py Handler.ask RPC and gol_brain.run signature', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-r7-realproto-'));
  const task: ArcTask = {
    id: 'real_task_01',
    title: 'Real Protocol Task',
    source: 'local',
    train: [{ input: [[0, 1], [1, 0]], output: [[1, 0], [0, 1]] }],
    test: [{ input: [[0, 3], [3, 0]] }],
  };

  try {
    const brainDir = path.join(tmpBase, 'r7', 'decl', 'brain');
    const fusedDir = path.join(brainDir, 'fused');
    const arcgraphV2Dir = path.join(tmpBase, 'r7', 'arcgraph_v2');
    const arcDir = path.join(tmpBase, 'r7', 'decl', 'asp2', 'arc');

    await fs.mkdir(fusedDir, { recursive: true });
    await fs.mkdir(arcgraphV2Dir, { recursive: true });
    await fs.mkdir(arcDir, { recursive: true });

    await fs.writeFile(path.join(fusedDir, 'barrier.lp'), '% barrier\n', 'utf8');
    await fs.writeFile(
      path.join(fusedDir, 'abstractions.json'),
      JSON.stringify({ real_task_01: 'nbccg' }),
      'utf8'
    );
    await fs.writeFile(
      path.join(arcDir, 'real_task_01.json'),
      JSON.stringify({
        d0_in: [[0, 1], [1, 0]],
        d0_out: [[1, 0], [0, 1]],
        t0_in: [[0, 3], [3, 0]],
      }),
      'utf8'
    );

    await fs.writeFile(
      path.join(arcgraphV2Dir, 'graph_diff.py'),
      [
        'import json',
        'class Handler:',
        '    def __init__(self, grids, out, supervised=None):',
        '        self.grids = json.load(open(grids))',
        '        self.out_path = out',
        '        self.rendered = {}',
        '        self.abstraction = "nbccg"',
        '    def ask(self, req):',
        '        op = req.get("op")',
        '        if op == "choose":',
        '            self.abstraction = req.get("reading", ["nbccg"])[0]',
        '            return {"abstraction": self.abstraction}',
        '        if op == "attend":',
        '            return {"ok": True}',
        '        if op == "open":',
        '            return {',
        '                "scene": {"id": req.get("grid")},',
        '                "nodes": [',
        '                    {"id": "w0", "level": "whole", "colours": [1], "cells": [[0, 1]]},',
        '                    {"id": "w1", "level": "whole", "colours": [1], "cells": [[1, 0]]},',
        '                ],',
        '                "edges": [["w0", "w1", "lies"]],',
        '            }',
        '        if op == "emit_rendered":',
        '            gk = req["grid"]',
        '            alias = req["as"]',
        '            try:',
        '                existing = json.load(open(self.out_path))',
        '            except Exception:',
        '                existing = {}',
        '            g = self.grids[gk]',
        '            existing[alias] = [[g[r][1 - c] for c in range(2)] for r in range(2)]',
        '            json.dump(existing, open(self.out_path, "w"))',
        '            return {"ok": True}',
        '        return {}',
        '    def close(self):',
        '        pass',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(brainDir, 'gol_handler.py'),
      [
        'import os, re',
        'BARRIER = os.path.join(os.path.dirname(__file__), "fused", "barrier.lp")',
        'def with_words(lp_code):',
        '    return lp_code',
        'def reads_of(lp_code):',
        '    return re.findall(r"read\\(([a-z_]+)\\)", lp_code)',
        'def facts(sc, grid_key):',
        '    return [f"thing(\\"{grid_key}\\",\\"w0\\").", f"lies(\\"{grid_key}\\",\\"w0\\",\\"w1\\")."]',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(brainDir, 'gol_brain.py'),
      [
        'import json, os',
        'def run(program_path, grids, abstraction, out, supervised=None, emit_all=False, core_only=False, H=None):',
        '    tp = os.environ.get("GOL_TRACE")',
        '    if tp:',
        '        with open(tp, "a") as fh:',
        '            fh.write(json.dumps({"grid": "d0_in", "pass": 1, "requests": [["flip", "w0"]], "made": ["m0"]}) + "\\n")',
        '    if H is not None:',
        '        H.ask({"op": "emit_rendered", "grid": "t0_in", "as": "t0_out"})',
        '    return {"ok": True, "abstraction": abstraction, "verified": [True], "settled": ["settled"], "why": [], "reads": ["lies"], "notes": [{"settled": "settled"}]}',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(brainDir, 'gol_room_tools.py'),
      'def probe(lexicon, t, a):\n    return f"probe of lexicon.lp on {t} ({a})"\n',
      'utf8'
    );

    assert.equal(await isNativeR7Available(tmpBase), true);

    const lpCode = 'read(lies).\nflip(X) :- thing(P, X).';
    const runReport = await runNativeClingoTask({
      task,
      lpCode,
      variant: 'fused',
      abstraction: 'auto',
      repoRoot: tmpBase,
    });

    assert.equal(runReport.ok, true);
    assert.equal(runReport.abstraction, 'nbccg');
    assert.equal(runReport.report.allPassed, true);
    assert.deepEqual(runReport.report.testPredictions[0], [[3, 0], [0, 3]]);
    assert.deepEqual(runReport.reads, ['lies']);
    assert.equal(runReport.tracePasses.length, 1);

    const scene = await inspectNativeSceneGraph({
      task,
      gridKey: 'd0_in',
      lpCode,
      repoRoot: tmpBase,
    });
    assert.equal(scene.abstraction, 'nbccg');
    assert.equal(scene.nodes.length, 2);
    assert.equal(scene.edges[0]?.rel, 'lies');
    assert.ok(scene.aspFacts.includes('thing("d0_in","w0").'));

    const probed = await probeNativeLexicon({
      task,
      lpCode,
      lexiconCode: 'word(flip).',
      repoRoot: tmpBase,
    });
    assert.equal(probed.probeResult, 'probe of lexicon.lp on real_task_01 (nbccg)');
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('mergePythonPath and ensureNativePythonRuntime expose networkx/clingo/numpy to python3 -s', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const merged = mergePythonPath('/existing/a:/existing/b', ['/extra/one', '/existing/a']);
  assert.equal(merged, `/extra/one${path.delimiter}/existing/a${path.delimiter}/existing/b`);

  await ensureNativePythonRuntime();
  const pyEnv = getNativePythonEnv({ PATH: process.env.PATH });
  assert.equal(pyEnv.PYTHONUNBUFFERED, '1');
  assert.ok(pyEnv.PYTHONPATH && pyEnv.PYTHONPATH.length > 0);

  const { stdout } = await execFileAsync(
    'python3',
    ['-s', '-c', 'import clingo, networkx, numpy, matplotlib, PIL, scipy; print("ALL_OK")'],
    { env: pyEnv, timeout: 15_000 }
  );
  assert.equal(stdout.trim(), 'ALL_OK');
});

test('nativeRunner resolves scene attention reads via gol_brain.attention when reads_of is absent', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-r7-selatt-'));
  const task: ArcTask = {
    id: 'selatt_01',
    title: 'Selective Attention Task',
    source: 'local',
    train: [{ input: [[0, 1], [1, 0]], output: [[1, 0], [0, 1]] }],
    test: [{ input: [[0, 4], [4, 0]] }],
  };

  try {
    const brainDir = path.join(tmpBase, 'r7', 'decl', 'brain');
    const fusedDir = path.join(brainDir, 'fused');
    const arcgraphV2Dir = path.join(tmpBase, 'r7', 'arcgraph_v2');
    const arcDir = path.join(tmpBase, 'r7', 'decl', 'asp2', 'arc');

    await fs.mkdir(fusedDir, { recursive: true });
    await fs.mkdir(arcgraphV2Dir, { recursive: true });
    await fs.mkdir(arcDir, { recursive: true });

    await fs.writeFile(path.join(fusedDir, 'barrier.lp'), 'fact(selective_attention).\n', 'utf8');
    await fs.writeFile(
      path.join(fusedDir, 'abstractions.json'),
      JSON.stringify({ selatt_01: 'nbccg' }),
      'utf8'
    );
    await fs.writeFile(
      path.join(arcDir, 'selatt_01.json'),
      JSON.stringify({
        d0_in: [[0, 1], [1, 0]],
        d0_out: [[1, 0], [0, 1]],
        t0_in: [[0, 4], [4, 0]],
      }),
      'utf8'
    );

    await fs.writeFile(
      path.join(arcgraphV2Dir, 'graph_diff.py'),
      [
        'import json',
        'class Handler:',
        '    attended_log = []',
        '    def __init__(self, grids, out, supervised=None):',
        '        self.grids = json.load(open(grids))',
        '        self.out_path = out',
        '        self.attended = []',
        '    def ask(self, req):',
        '        op = req.get("op")',
        '        if op == "choose":',
        '            return {"abstraction": "nbccg"}',
        '        if op == "attend":',
        '            self.attended = list(req.get("read", []))',
        '            return {"ok": True}',
        '        if op == "open":',
        '            return {',
        '                "scene": {"id": req.get("grid")},',
        '                "nodes": [{"id": "w0", "level": "whole", "colours": [1], "cells": [[0, 1]]}],',
        '                "edges": [["w0", "w1", "adjacent", "t0"]] if "adjacent" in self.attended else [],',
        '            }',
        '        return {}',
        '    def close(self):',
        '        pass',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(brainDir, 'gol_handler.py'),
      [
        'import os',
        'BARRIER = os.path.join(os.path.dirname(__file__), "fused", "barrier.lp")',
        'def with_words(lp_code):',
        '    return lp_code',
        'def shown_as(names):',
        '    return sorted(n for n in names if n in ("adjacent", "aligned"))',
        'def facts(sc, grid_key):',
        '    return [f"thing(\\"{grid_key}\\",\\"w0\\")."]',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(brainDir, 'gol_brain.py'),
      [
        'import re',
        'import gol_handler as GH',
        'def attention(program):',
        '    if not re.search(r"(?m)^\\s*selective_attention\\s*\\.", program):',
        '        raise ValueError("the program does not state selective_attention")',
        '    names = set(re.findall(r"([a-z][a-z0-9_]*)\\s*\\(", program))',
        '    return names, GH.shown_as(names)',
        'def run(program_path, grids, abstraction, out, supervised=None, emit_all=False, core_only=False, H=None):',
        '    return {"ok": True, "abstraction": "nbccg", "verified": [True], "settled": ["settled"], "why": [], "reads": ["adjacent"], "notes": []}',
      ].join('\n'),
      'utf8'
    );

    const lpCode = 'selective_attention.\nkeep(P, X) :- adjacent(P, X, Y, W).';
    const scene = await inspectNativeSceneGraph({
      task,
      gridKey: 'd0_in',
      lpCode,
      repoRoot: tmpBase,
    });
    assert.deepEqual(scene.reads, ['adjacent']);
    assert.equal(scene.edges.length, 1);
    assert.equal(scene.edges[0]?.rel, 'adjacent');
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

