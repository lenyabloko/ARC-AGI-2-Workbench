#!/usr/bin/env python3
"""
Native r7 Bridge for ARC-AGI-2 Workbench.
Invokes real r7 Python modules (graph_diff, object_dsl, choose, gol_handler, gol_brain,
gol_room_tools) + Potassco Clingo (.lp + barrier.lp + lexicon.lp).
Reads JSON request from stdin, writes JSON response to stdout.
"""

import importlib
import inspect
import json
import os
import re
import sys
import tempfile
import time
import traceback


def _inject_pylibs_to_path_and_env():
    repo_pylibs = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".pylibs"))
    existing_env = [p for p in os.environ.get("PYTHONPATH", "").split(os.pathsep) if p]
    candidates = [*existing_env, "/tmp/r7_pylibs", repo_pylibs]
    ordered = []
    for d in candidates:
        if d and os.path.isdir(d) and d not in ordered:
            ordered.append(d)
    for d in reversed(ordered):
        if d not in sys.path:
            sys.path.insert(0, d)
    if ordered:
        os.environ["PYTHONPATH"] = os.pathsep.join(ordered)


_inject_pylibs_to_path_and_env()


def resolve_r7_paths(repo_root: str, hint_work_dir: str | None = None):
    candidates = []
    if hint_work_dir:
        candidates.append(hint_work_dir)
    if repo_root:
        candidates.append(os.path.join(repo_root, "work"))
        candidates.append(repo_root)
        try:
            for name in os.listdir(repo_root):
                sub = os.path.join(repo_root, name)
                if os.path.isdir(sub):
                    candidates.append(os.path.join(sub, "work"))
                    candidates.append(sub)
        except OSError:
            pass

    for work_dir in candidates:
        r7_dir = os.path.join(work_dir, "r7")
        brain_dir = os.path.join(r7_dir, "decl", "brain")
        if os.path.isdir(r7_dir) and os.path.isdir(brain_dir):
            return {
                "work_dir": work_dir,
                "r7_dir": r7_dir,
                "arcgraph_v2_dir": os.path.join(r7_dir, "arcgraph_v2"),
                "brain_dir": brain_dir,
                "fused_dir": os.path.join(brain_dir, "fused"),
                "asp2_dir": os.path.join(r7_dir, "decl", "asp2"),
                "arc_dir": os.path.join(r7_dir, "decl", "asp2", "arc"),
            }
    return None


def setup_sys_path(paths):
    for p in [
        paths["brain_dir"],
        paths["arcgraph_v2_dir"],
        paths["fused_dir"],
        paths["asp2_dir"],
        paths["r7_dir"],
        paths["work_dir"],
    ]:
        if p and os.path.isdir(p) and p not in sys.path:
            sys.path.insert(0, p)

    # Best-effort /home/claude/work symlink for hardcoded paths inside r7 scripts
    target = paths["work_dir"]
    link_path = "/home/claude/work"
    try:
        os.makedirs("/home/claude", exist_ok=True)
        if os.path.islink(link_path):
            if os.path.realpath(link_path) != os.path.realpath(target):
                os.unlink(link_path)
                os.symlink(target, link_path)
        elif not os.path.exists(link_path):
            os.symlink(target, link_path)
    except OSError:
        pass


def check_runtime_completeness(paths):
    missing = []
    has_gd = (
        os.path.isfile(os.path.join(paths["arcgraph_v2_dir"], "graph_diff.py"))
        or os.path.isfile(os.path.join(paths["brain_dir"], "graph_diff.py"))
        or os.path.isfile(os.path.join(paths["brain_dir"], "handler_server.py"))
    )
    if not has_gd:
        missing.append("r7/arcgraph_v2/graph_diff.py")
    if not os.path.isfile(os.path.join(paths["brain_dir"], "gol_handler.py")):
        missing.append("r7/decl/brain/gol_handler.py")
    if not os.path.isfile(os.path.join(paths["brain_dir"], "gol_brain.py")):
        missing.append("r7/decl/brain/gol_brain.py")
    return missing


def detect_arc_json_uses_grid_wrapper(arc_dir: str) -> bool:
    if not os.path.isdir(arc_dir):
        return False
    try:
        for fn in os.listdir(arc_dir):
            if fn.endswith(".json"):
                with open(os.path.join(arc_dir, fn), "r", encoding="utf-8") as f:
                    sample = json.load(f)
                if isinstance(sample, dict):
                    v = sample.get("d0_in")
                    if isinstance(v, dict) and "grid" in v:
                        return True
                    if isinstance(v, list):
                        return False
                break
    except Exception:
        pass
    return False


def build_task_json_payload(task: dict, wrap_grid: bool) -> dict:
    out = {}
    for i, pair in enumerate(task.get("train", [])):
        gin = pair.get("input")
        gout = pair.get("output")
        out[f"d{i}_in"] = {"grid": gin} if wrap_grid else gin
        if gout is not None:
            out[f"d{i}_out"] = {"grid": gout} if wrap_grid else gout
    for i, pair in enumerate(task.get("test", [])):
        gin = pair.get("input")
        gout = pair.get("output")
        out[f"t{i}_in"] = {"grid": gin} if wrap_grid else gin
        if gout is not None:
            out[f"t{i}_out"] = {"grid": gout} if wrap_grid else gout
    return out


def extract_grid_from_value(val):
    if isinstance(val, dict) and "grid" in val:
        val = val["grid"]
    if isinstance(val, list) and val and isinstance(val[0], list):
        return [[int(x) for x in row] for row in val]
    if hasattr(val, "tolist"):
        lst = val.tolist()
        if isinstance(lst, list) and lst and isinstance(lst[0], list):
            return [[int(x) for x in row] for row in lst]
    return None


def extract_reads_from_lp(lp_text: str):
    reads = []
    seen = set()
    # Match both read(A, B, rel) and r7's read(rel)
    for m in re.finditer(
        r"\bread\s*\(\s*(?:[^,)]+\s*,\s*[^,)]+\s*,\s*)?([a-zA-Z0-9_'\"-]+)(?:\s*,\s*[^)]+)?\)",
        lp_text or "",
    ):
        rel = m.group(1).strip("'\" ")
        if rel and not rel[0].isupper() and rel[0] != "_" and rel not in seen:
            seen.add(rel)
            reads.append(rel)
    return reads


def extract_words_header(lp_text: str):
    words = []
    seen = set()
    for line in (lp_text or "").splitlines():
        m = re.match(r"^\s*%\s*words\s*:\s*(.+)$", line, re.IGNORECASE)
        if m:
            for tok in re.split(r"[,\s]+", m.group(1).strip()):
                if tok and tok not in seen:
                    seen.add(tok)
                    words.append(tok)
    return words


def format_facts(raw_facts) -> str:
    if raw_facts is None:
        return ""
    if isinstance(raw_facts, (list, tuple)):
        return "\n".join(str(x) for x in raw_facts)
    return str(raw_facts)


def load_native_abstraction(paths, task_id: str, task_json_path: str, explicit: str | None):
    if explicit and explicit != "auto":
        return explicit

    abs_file = os.path.join(paths["fused_dir"], "abstractions.json")
    if os.path.isfile(abs_file):
        try:
            with open(abs_file, "r", encoding="utf-8") as f:
                abs_map = json.load(f)
            if isinstance(abs_map, dict) and task_id in abs_map:
                return str(abs_map[task_id])
        except Exception:
            pass

    try:
        choose = importlib.import_module("choose")
        if hasattr(choose, "choose"):
            res = choose.choose(task_json_path)
            if isinstance(res, dict):
                return str(res.get("abstraction") or res.get("name") or "film")
            if isinstance(res, tuple) and res:
                return str(res[0])
            if isinstance(res, str):
                return res
    except Exception:
        pass
    return "film"


def expand_lp_program(paths, lp_code: str, lexicon_code: str | None, variant: str):
    import gol_handler

    words = extract_words_header(lp_code)
    expanded = lp_code

    if variant in ("room", "scene") and lexicon_code:
        expanded = f"% --- room/scene lexicon ---\n{lexicon_code.strip()}\n\n{lp_code}"
        if hasattr(gol_handler, "with_words") and re.search(r"(?m)^% words:", expanded):
            try:
                sig = inspect.signature(gol_handler.with_words)
                if len(sig.parameters) >= 2:
                    expanded = gol_handler.with_words(expanded, lexicon_code)
                else:
                    expanded = gol_handler.with_words(expanded)
            except Exception:
                pass
    elif hasattr(gol_handler, "with_words"):
        try:
            sig = inspect.signature(gol_handler.with_words)
            if len(sig.parameters) >= 2 and lexicon_code:
                expanded = gol_handler.with_words(lp_code, lexicon_code)
            else:
                expanded = gol_handler.with_words(lp_code)
        except Exception:
            if lexicon_code:
                expanded = f"{lexicon_code.strip()}\n\n{lp_code}"

    reads = []
    try:
        gol_brain = importlib.import_module("gol_brain")
    except Exception:
        gol_brain = None

    if gol_brain is not None and hasattr(gol_brain, "attention"):
        candidate_prog = (
            expanded
            if re.search(r"(?m)^\s*selective_attention\s*\.", expanded)
            else f"selective_attention.\n{expanded}"
        )
        try:
            _attended, shown_reads = gol_brain.attention(candidate_prog)
            if isinstance(shown_reads, (list, tuple, set)):
                reads = [str(x) for x in shown_reads]
        except Exception:
            reads = []

    if not reads and hasattr(gol_handler, "reads_of"):
        try:
            r = gol_handler.reads_of(expanded)
            if isinstance(r, (list, tuple, set)):
                reads = [str(x) for x in r]
        except Exception:
            pass
    if not reads:
        reads = extract_reads_from_lp(expanded)

    return expanded, words, reads


def call_flexible(fn, **kwargs):
    sig = inspect.signature(fn)
    accepted = {}
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    for k, v in kwargs.items():
        if v is None:
            continue
        if k in sig.parameters or has_var_kw:
            accepted[k] = v
    return fn(**accepted)


def open_native_handler(paths, task_json_path: str, out_json_path: str, abstraction: str):
    """
    Returns (handler_instance, mode_str, choose_info_dict).
    mode_str == 'graph_diff' for real r7/arcgraph_v2/graph_diff.py (H.ask RPC).
    mode_str == 'handler_server' for standalone stub compatibility.
    """
    try:
        GD = importlib.import_module("graph_diff")
        H = GD.Handler(task_json_path, out_json_path, None)
        if hasattr(H, "ask"):
            a_, _, bg_ = (abstraction or "film").partition(":")
            req = {"op": "choose", "reading": [a_]}
            if bg_:
                req["background"] = bg_
            ch = H.ask(req)
            if isinstance(ch, dict) and ch.get("error"):
                raise RuntimeError(ch["error"])
            return H, "graph_diff", ch if isinstance(ch, dict) else {}
        return H, "handler_server", {"abstraction": abstraction}
    except ImportError:
        pass

    handler_server = importlib.import_module("handler_server")
    cls = getattr(handler_server, "Handler", None)
    if cls is None:
        raise RuntimeError("Neither graph_diff.Handler nor handler_server.Handler is available in r7.")

    sig = inspect.signature(cls.__init__)
    params = [p for p in sig.parameters.keys() if p != "self"]
    if not params:
        h = cls()
        if hasattr(h, "load"):
            call_flexible(h.load, path=task_json_path, task_path=task_json_path, abstraction=abstraction)
    else:
        kwargs = {}
        for p in params:
            if p in ("task_path", "path", "json_path", "task_file", "grids"):
                kwargs[p] = task_json_path
            elif p in ("abstraction", "abs_name"):
                kwargs[p] = abstraction
        if not kwargs:
            h = cls(task_json_path, abstraction) if len(params) >= 2 else cls(task_json_path)
        else:
            h = cls(**kwargs)
    return h, "handler_server", {"abstraction": abstraction}


def close_handler(h):
    if h is not None and hasattr(h, "close"):
        try:
            h.close()
        except Exception:
            pass


def normalize_scene_node(raw_node):
    if hasattr(raw_node, "__dict__") and not isinstance(raw_node, dict):
        d = dict(raw_node.__dict__)
    elif isinstance(raw_node, dict):
        d = raw_node
    else:
        return None

    node_id = str(d.get("id") or d.get("node_id") or d.get("name") or "")
    if not node_id:
        return None

    raw_cells = d.get("cells") or d.get("pixels") or d.get("pts") or d.get("points") or []
    cells = []
    if hasattr(raw_cells, "__iter__"):
        for pt in raw_cells:
            if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                cells.append([int(pt[0]), int(pt[1])])

    raw_bbox = d.get("bbox")
    bbox = None
    if isinstance(raw_bbox, (list, tuple)) and len(raw_bbox) >= 4:
        bbox = [int(raw_bbox[0]), int(raw_bbox[1]), int(raw_bbox[2]), int(raw_bbox[3])]
    elif cells:
        rs = [p[0] for p in cells]
        cs = [p[1] for p in cells]
        bbox = [min(rs), min(cs), max(rs), max(cs)]

    colours = d.get("colours")
    if colours is None:
        c_val = d.get("colour", d.get("color"))
        colours = [int(c_val)] if isinstance(c_val, (int, float)) else []
    else:
        colours = [int(x) for x in colours] if hasattr(colours, "__iter__") else []

    shapes = d.get("shapes") or d.get("shape") or []
    if isinstance(shapes, str):
        shapes = [shapes]
    else:
        shapes = [str(s) for s in shapes] if hasattr(shapes, "__iter__") else []

    frame_sides = d.get("frame_sides") or d.get("frameSides") or []
    frame_sides = [str(s) for s in frame_sides] if hasattr(frame_sides, "__iter__") else []

    extent = d.get("extent")
    extent_list = [int(x) for x in extent] if isinstance(extent, (list, tuple)) else None

    sym = d.get("symmetric") or []
    if isinstance(sym, bool):
        sym_list = ["symmetric"] if sym else []
    elif isinstance(sym, str):
        sym_list = [sym]
    elif hasattr(sym, "__iter__"):
        sym_list = [str(s) for s in sym]
    else:
        sym_list = []

    kinds = d.get("kinds") or []
    kinds_list = [str(s) for s in kinds] if hasattr(kinds, "__iter__") else []

    return {
        "id": node_id,
        "level": str(d.get("level") or "whole"),
        "colours": colours,
        "size": int(d.get("size") if d.get("size") is not None else len(cells)),
        "holes": int(d.get("holes") or 0),
        "shapes": shapes,
        "bbox": bbox,
        "cells": cells,
        "fillsBox": bool(d.get("fills_box") or d.get("fillsBox") or False),
        "touchesFrame": bool(d.get("touches_frame") or d.get("touchesFrame") or False),
        "frameSides": frame_sides,
        "extent": extent_list,
        "symmetric": sym_list,
        "kinds": kinds_list,
        "parentId": str(d.get("parent") or d.get("parentId")) if (d.get("parent") or d.get("parentId")) else None,
    }


def normalize_scene_edge(raw_edge):
    if isinstance(raw_edge, dict):
        return {
            "fromId": str(raw_edge.get("fromId") or raw_edge.get("a") or raw_edge.get("src") or ""),
            "toId": str(raw_edge.get("toId") or raw_edge.get("b") or raw_edge.get("dst") or ""),
            "rel": str(raw_edge.get("rel") or raw_edge.get("relation") or ""),
            "ways": [str(w) for w in raw_edge.get("ways", [])] if isinstance(raw_edge.get("ways"), (list, tuple)) else [],
        }
    if isinstance(raw_edge, (list, tuple)) and len(raw_edge) >= 3:
        ways = [str(w) for w in raw_edge[3:]] if len(raw_edge) > 3 else []
        return {
            "fromId": str(raw_edge[0]),
            "toId": str(raw_edge[1]),
            "rel": str(raw_edge[2]),
            "ways": ways,
        }
    return None


def inspect_scene(paths, task: dict, task_json_path: str, grid_key: str, abstraction: str, lp_code: str, lexicon_code: str | None, variant: str):
    import gol_handler

    out_fd, out_json_path = tempfile.mkstemp(prefix="r7_scene_out_", suffix=".json")
    os.close(out_fd)

    expanded, _words, reads = expand_lp_program(paths, lp_code or "", lexicon_code, variant)
    h = None
    try:
        h, mode, ch_info = open_native_handler(paths, task_json_path, out_json_path, abstraction)
        resolved_abs = str(ch_info.get("abstraction") or abstraction)

        if mode == "graph_diff":
            if reads:
                h.ask({"op": "attend", "read": reads})
            opened = h.ask({"op": "open", "grid": grid_key})
            if isinstance(opened, dict) and opened.get("error"):
                raise RuntimeError(opened["error"])
            try:
                asp_facts = format_facts(gol_handler.facts(opened, grid_key))
            except Exception as e:
                asp_facts = f"% gol_handler.facts unavailable: {e}"
        else:
            opened = h.open(grid_key) if hasattr(h, "open") else {}
            try:
                asp_facts = format_facts(gol_handler.facts(h, grid_key))
            except Exception:
                try:
                    asp_facts = format_facts(gol_handler.facts(opened, grid_key))
                except Exception as e:
                    asp_facts = f"% gol_handler.facts unavailable: {e}"

        nodes_raw = []
        edges_raw = []
        delta = ""
        stored = {}

        if isinstance(opened, dict):
            scene_sub = opened.get("scene") if isinstance(opened.get("scene"), dict) else {}
            nodes_raw = opened.get("nodes") or scene_sub.get("nodes") or []
            edges_raw = opened.get("edges") or scene_sub.get("edges") or []
            delta = str(opened.get("delta") or scene_sub.get("delta") or "")
            stored = (
                opened.get("stored")
                if isinstance(opened.get("stored"), dict)
                else (scene_sub.get("stored") if isinstance(scene_sub.get("stored"), dict) else {})
            )

        nodes = []
        for rn in nodes_raw:
            n = normalize_scene_node(rn)
            if n:
                if not n["cells"] and hasattr(h, "node_pixels"):
                    try:
                        pts = h.node_pixels(grid_key, n["id"])
                        n["cells"] = [[int(p[0]), int(p[1])] for p in pts]
                    except Exception:
                        pass
                nodes.append(n)

        edges = []
        for re_item in edges_raw:
            e = normalize_scene_edge(re_item)
            if e and e["fromId"] and e["toId"] and e["rel"]:
                edges.append(e)

        grid_obj = None
        if grid_key.startswith("d"):
            m = re.match(r"d(\d+)_(in|out)", grid_key)
            if m:
                pair = task["train"][int(m.group(1))]
                grid_obj = pair["input"] if m.group(2) == "in" else pair.get("output")
        elif grid_key.startswith("t"):
            m = re.match(r"t(\d+)_(in|out)", grid_key)
            if m:
                pair = task["test"][int(m.group(1))]
                grid_obj = pair["input"] if m.group(2) == "in" else pair.get("output")

        rows = len(grid_obj) if grid_obj else 0
        cols = len(grid_obj[0]) if (grid_obj and grid_obj[0]) else 0

        return {
            "gridKey": grid_key,
            "rows": rows,
            "cols": cols,
            "abstraction": resolved_abs,
            "delta": delta,
            "stored": stored,
            "reads": reads,
            "nodes": nodes,
            "edges": edges,
            "aspFacts": asp_facts,
        }
    finally:
        close_handler(h)
        try:
            os.unlink(out_json_path)
        except OSError:
            pass


def inspect_scene_bundle(paths, task: dict, task_json_path: str, grid_keys: list[str], abstraction: str, lp_code: str, lexicon_code: str | None, variant: str):
    import gol_handler

    out_fd, out_json_path = tempfile.mkstemp(prefix="r7_bundle_out_", suffix=".json")
    os.close(out_fd)

    _expanded, _words, reads = expand_lp_program(paths, lp_code or "", lexicon_code, variant)
    h = None
    try:
        h, mode, ch_info = open_native_handler(paths, task_json_path, out_json_path, abstraction)
        resolved_abs = str(ch_info.get("abstraction") or abstraction)

        if mode == "graph_diff" and reads:
            h.ask({"op": "attend", "read": reads})

        scenes = {}
        for gk in grid_keys:
            try:
                if mode == "graph_diff":
                    opened = h.ask({"op": "open", "grid": gk})
                    if isinstance(opened, dict) and opened.get("error"):
                        continue
                    asp_facts = format_facts(gol_handler.facts(opened, gk))
                else:
                    opened = h.open(gk) if hasattr(h, "open") else {}
                    asp_facts = format_facts(gol_handler.facts(opened, gk))

                grid_obj = None
                if gk.startswith("d"):
                    m = re.match(r"d(\d+)_(in|out)", gk)
                    if m:
                        pair = task["train"][int(m.group(1))]
                        grid_obj = pair["input"] if m.group(2) == "in" else pair.get("output")
                elif gk.startswith("t"):
                    m = re.match(r"t(\d+)_(in|out)", gk)
                    if m:
                        pair = task["test"][int(m.group(1))]
                        grid_obj = pair["input"] if m.group(2) == "in" else pair.get("output")

                delta = ""
                if isinstance(opened, dict):
                    scene_sub = opened.get("scene") if isinstance(opened.get("scene"), dict) else {}
                    delta = str(opened.get("delta") or scene_sub.get("delta") or "")

                scenes[gk] = {
                    "gridKey": gk,
                    "rows": len(grid_obj) if grid_obj else 0,
                    "cols": len(grid_obj[0]) if (grid_obj and grid_obj[0]) else 0,
                    "abstraction": resolved_abs,
                    "delta": delta,
                    "aspFacts": asp_facts,
                }
            except Exception:
                continue

        return {
            "abstraction": resolved_abs,
            "scenes": scenes,
        }
    finally:
        close_handler(h)
        try:
            os.unlink(out_json_path)
        except OSError:
            pass


def run_native_task(paths, task: dict, task_json_path: str, lp_code: str, lexicon_code: str | None, variant: str, abstraction: str):
    import clingo
    import gol_brain
    import gol_handler

    t0 = time.time()
    expanded, words, reads = expand_lp_program(paths, lp_code, lexicon_code, variant)

    barrier_path = getattr(gol_handler, "BARRIER", None) or os.path.join(paths["fused_dir"], "barrier.lp")
    barrier_used = bool(barrier_path and os.path.isfile(barrier_path))

    trace_fd, trace_path = tempfile.mkstemp(prefix="gol_trace_", suffix=".jsonl")
    os.close(trace_fd)
    old_trace = os.environ.get("GOL_TRACE")
    os.environ["GOL_TRACE"] = trace_path

    # For room/scene variants, include lexicon.lp directly in the program file passed to gol_brain.run
    program_text_for_brain = (
        f"% --- room/scene lexicon ---\n{lexicon_code.strip()}\n\n{lp_code}"
        if (variant in ("room", "scene") and lexicon_code)
        else lp_code
    )
    program_fd, program_path = tempfile.mkstemp(prefix="gol_prog_", suffix=".lp")
    os.close(program_fd)
    with open(program_path, "w", encoding="utf-8") as f:
        f.write(program_text_for_brain)

    out_fd, out_json_path = tempfile.mkstemp(prefix="gol_out_", suffix=".json")
    os.close(out_fd)

    status = "error"
    resolved_abs = abstraction
    train_predictions = []
    test_predictions = []
    diff_by_pair = {}
    sample_facts = ""
    code_error = None
    h = None

    try:
        has_graph_diff = False
        GD = None
        try:
            GD = importlib.import_module("graph_diff")
            has_graph_diff = hasattr(GD, "Handler")
        except ImportError:
            has_graph_diff = False

        if has_graph_diff and hasattr(gol_brain, "run"):
            sig = inspect.signature(gol_brain.run)
            run_kwargs = {}
            if "emit_all" in sig.parameters:
                run_kwargs["emit_all"] = True
            if "H" in sig.parameters:
                # Spawn a single GD.Handler and let gol_brain.run drive choose/attend/open once
                h = GD.Handler(task_json_path, out_json_path, None)
                run_kwargs["H"] = h

            overall = gol_brain.run(program_path, task_json_path, abstraction, out_json_path, **run_kwargs)

            if isinstance(overall, dict):
                if overall.get("abstraction"):
                    resolved_abs = str(overall["abstraction"])
                if overall.get("reads"):
                    reads = [str(r) for r in overall["reads"]]
                why_list = overall.get("why") or []
                if why_list and not overall.get("ok"):
                    code_error = "; ".join(str(w) for w in why_list)
                settled_list = overall.get("settled") or []
                if overall.get("ok"):
                    status = "settled"
                elif any(s == "oscillates" for s in settled_list):
                    status = "oscillates"
                elif any(s == "settled" for s in settled_list):
                    status = "partial"
                elif why_list:
                    status = "error"
                else:
                    status = "partial"

                verified_list = overall.get("verified") or []
                notes_list = overall.get("notes") or []

                # Reuse the same warm handler H (after gol_brain.run) to fetch d0_in facts & emit rendered demos
                if h is not None and hasattr(h, "ask"):
                    if hasattr(gol_handler, "facts"):
                        try:
                            sc_d0 = h.ask({"op": "open", "grid": "d0_in"})
                            if isinstance(sc_d0, dict) and "nodes" in sc_d0:
                                sample_facts = format_facts(gol_handler.facts(sc_d0, "d0_in"))
                        except Exception as e:
                            sample_facts = f"% gol_handler.facts(d0_in): {e}"

                    for idx in range(len(task.get("train", []))):
                        try:
                            h.ask({"op": "emit_rendered", "grid": f"d{idx}_in", "as": f"d{idx}_pred"})
                        except Exception:
                            pass

                out_data = {}
                try:
                    with open(out_json_path, "r", encoding="utf-8") as of:
                        out_data = json.load(of)
                except Exception:
                    out_data = {}

                preds_map = (
                    out_data.get("predictions")
                    if isinstance(out_data, dict) and isinstance(out_data.get("predictions"), dict)
                    else (out_data if isinstance(out_data, dict) else {})
                )

                for idx, pair in enumerate(task.get("train", [])):
                    note = notes_list[idx] if idx < len(notes_list) and isinstance(notes_list[idx], dict) else {}
                    is_verified = bool(verified_list[idx]) if idx < len(verified_list) else False
                    pred = extract_grid_from_value(preds_map.get(f"d{idx}_pred"))
                    if pred is None and is_verified and pair.get("output") is not None:
                        pred = pair["output"]

                    train_predictions.append({
                        "index": idx,
                        "predicted": pred,
                        "error": None if pred is not None or is_verified else code_error,
                    })

                    if not is_verified and ("differences" in note or "produced" in note):
                        diffs = note.get("differences") or []
                        produced = note.get("produced") or []
                        diff_by_pair[idx] = {
                            "same": False,
                            "summary": f"settled={note.get('settled', '?')} · {len(diffs)} difference(s)",
                            "missing": diffs,
                            "extra": produced,
                            "changed": [],
                        }
                    elif is_verified:
                        diff_by_pair[idx] = {
                            "same": True,
                            "summary": "exact match (verify_rendered)",
                            "missing": [],
                            "extra": [],
                            "changed": [],
                        }

                for idx in range(len(task.get("test", []))):
                    test_predictions.append(extract_grid_from_value(preds_map.get(f"t{idx}_out")))
        else:
            # Compatibility mode (handler_server stub)
            h, _mode, ch_info = open_native_handler(paths, task_json_path, out_json_path, abstraction)
            if ch_info.get("abstraction"):
                resolved_abs = str(ch_info["abstraction"])

            if hasattr(gol_handler, "facts"):
                try:
                    sample_facts = format_facts(gol_handler.facts(h, "d0_in"))
                except Exception as e:
                    sample_facts = f"% gol_handler.facts(d0_in): {e}"

            if hasattr(gol_brain, "run"):
                try:
                    overall = call_flexible(
                        gol_brain.run,
                        task_path=task_json_path,
                        program_path=program_path,
                        program=expanded,
                        lp_path=program_path,
                        abstraction=abstraction,
                        handler=h,
                    )
                    if isinstance(overall, dict):
                        status = str(overall.get("status") or ("settled" if overall.get("ok") else "partial"))
                except Exception as e:
                    code_error = str(e)

            for idx, pair in enumerate(task.get("train", [])):
                gk = f"d{idx}_in"
                pred = None
                pair_err = None
                try:
                    if hasattr(gol_brain, "run_picture"):
                        pic_res = call_flexible(
                            gol_brain.run_picture,
                            handler=h,
                            h=h,
                            grid_key=gk,
                            picture=gk,
                            key=gk,
                            program_path=program_path,
                            program=expanded,
                            abstraction=abstraction,
                        )
                        if isinstance(pic_res, dict):
                            pred = extract_grid_from_value(
                                pic_res.get("grid") or pic_res.get("rendered") or pic_res.get("output")
                            )
                        else:
                            pred = extract_grid_from_value(pic_res)

                    if pred is None and hasattr(h, "emit_rendered"):
                        pred = extract_grid_from_value(h.emit_rendered(gk))

                    if hasattr(h, "diff_rendered") and pair.get("output") is not None:
                        d_res = h.diff_rendered(gk, f"d{idx}_out")
                        if isinstance(d_res, dict):
                            diff_by_pair[idx] = {
                                "same": bool(d_res.get("same", False)),
                                "summary": str(d_res.get("summary") or ""),
                                "missing": d_res.get("missing") or [],
                                "extra": d_res.get("extra") or [],
                                "changed": d_res.get("changed") or [],
                            }
                except Exception as e:
                    pair_err = str(e)
                    if code_error is None:
                        code_error = pair_err
                train_predictions.append({"index": idx, "predicted": pred, "error": pair_err})

            for idx, _pair in enumerate(task.get("test", [])):
                gk = f"t{idx}_in"
                pred = None
                try:
                    if hasattr(gol_brain, "run_picture"):
                        pic_res = call_flexible(
                            gol_brain.run_picture,
                            handler=h,
                            h=h,
                            grid_key=gk,
                            picture=gk,
                            key=gk,
                            program_path=program_path,
                            program=expanded,
                            abstraction=abstraction,
                        )
                        if isinstance(pic_res, dict):
                            pred = extract_grid_from_value(
                                pic_res.get("grid") or pic_res.get("rendered") or pic_res.get("output")
                            )
                        else:
                            pred = extract_grid_from_value(pic_res)
                    if pred is None and hasattr(h, "emit_rendered"):
                        pred = extract_grid_from_value(h.emit_rendered(gk))
                except Exception:
                    pred = None
                test_predictions.append(pred)

            if status == "error" and any(p["predicted"] is not None for p in train_predictions):
                status = "settled"

    finally:
        close_handler(h)
        if old_trace is None:
            os.environ.pop("GOL_TRACE", None)
        else:
            os.environ["GOL_TRACE"] = old_trace
        for fp in (program_path, out_json_path):
            try:
                os.unlink(fp)
            except OSError:
                pass

    trace_passes = []
    try:
        with open(trace_path, "r", encoding="utf-8") as tf:
            for line in tf:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                trace_passes.append({
                    "passIndex": int(rec.get("pass", len(trace_passes))),
                    "gridKey": rec.get("grid") or rec.get("key"),
                    "requests": rec.get("requests") if isinstance(rec.get("requests"), list) else [],
                    "made": rec.get("made") if isinstance(rec.get("made"), list) else [],
                })
    except Exception:
        pass
    finally:
        try:
            os.unlink(trace_path)
        except OSError:
            pass

    elapsed_ms = int((time.time() - t0) * 1000)

    return {
        "ok": True,
        "status": status,
        "variant": variant,
        "abstraction": resolved_abs,
        "barrierUsed": barrier_used,
        "trainPredictions": train_predictions,
        "testPredictions": test_predictions,
        "tracePasses": trace_passes,
        "sampleFacts": sample_facts,
        "diffByPair": diff_by_pair,
        "reads": reads,
        "words": words,
        "expandedCode": expanded,
        "codeError": code_error,
        "solverVersion": f"clingo {getattr(clingo, '__version__', '5.x')} + r7 gol_brain",
        "solveTimeMs": elapsed_ms,
    }


def main():
    raw = sys.stdin.read()
    req = json.loads(raw or "{}")
    cmd = req.get("command", "run")
    repo_root = req.get("repoRoot", "")
    work_dir_hint = req.get("workDir")

    paths = resolve_r7_paths(repo_root, work_dir_hint)
    if not paths:
        sys.stdout.write(json.dumps({
            "ok": False,
            "hasNativeR7": False,
            "error": (
                "Native r7 runtime not yet synced. Open Drive Library -> "
                "Follow arc_backup/arc_extended_arga/docs (or Import -> Upload .tar.gz) "
                "to ingest repository_work*.tar.gz."
            ),
        }))
        return

    setup_sys_path(paths)

    missing_runtime = check_runtime_completeness(paths)
    if missing_runtime:
        sys.stdout.write(json.dumps({
            "ok": False,
            "hasNativeR7": False,
            "error": (
                f"Incomplete native r7 runtime (missing: {', '.join(missing_runtime)}). "
                "It looks like an incremental drop_store archive was synced without the base repository_work*.tar.gz. "
                "Sync repository_work_1202_1900.tar.gz first — incremental drop_store updates overlay on top cleanly."
            ),
        }))
        return

    task = req.get("task") or {}
    task_id = str(task.get("id") or "custom_task")
    safe_task_id = re.sub(r"[^a-zA-Z0-9._-]", "_", task_id) or "custom_task"
    lp_code = str(req.get("lpCode") or "")
    lexicon_code = req.get("lexiconCode")
    variant = str(req.get("variant") or "fused")
    requested_abs = req.get("abstraction") or "auto"
    grid_key = str(req.get("gridKey") or "d0_in")

    wrap_grid = detect_arc_json_uses_grid_wrapper(paths["arc_dir"])
    task_payload = build_task_json_payload(task, wrap_grid)

    # IMPORTANT: Preserve exact basename <task_id>.json so store_perception.py hits pre-warmed store_cache/
    tmp_dir = tempfile.mkdtemp(prefix="r7_task_")
    tmp_task_path = os.path.join(tmp_dir, f"{safe_task_id}.json")
    try:
        with open(tmp_task_path, "w", encoding="utf-8") as tf:
            json.dump(task_payload, tf)

        abstraction = load_native_abstraction(paths, task_id, tmp_task_path, requested_abs)

        if cmd == "scene":
            res = inspect_scene(
                paths, task, tmp_task_path, grid_key, abstraction, lp_code, lexicon_code, variant
            )
            res["ok"] = True
            res["hasNativeR7"] = True
            sys.stdout.write(json.dumps(res))
            return

        if cmd == "scene_bundle":
            grid_keys = req.get("gridKeys") or ["d0_in"]
            res = inspect_scene_bundle(
                paths, task, tmp_task_path, [str(g) for g in grid_keys], abstraction, lp_code, lexicon_code, variant
            )
            res["ok"] = True
            res["hasNativeR7"] = True
            sys.stdout.write(json.dumps(res))
            return

        if cmd == "probe":
            import gol_room_tools

            probe_fn = getattr(gol_room_tools, "probe", None)
            if not probe_fn:
                sys.stdout.write(json.dumps({"ok": False, "error": "gol_room_tools.probe not available"}))
                return

            sig = inspect.signature(probe_fn)
            params = list(sig.parameters.keys())
            if params == ["lexicon", "t", "a"] or (len(params) == 3 and "lexicon" in params and "t" in params):
                # Real r7 gol_room_tools.probe(lexicon, t, a) expects <ARC>/<task_id>.json to exist
                arc_file = os.path.join(paths["arc_dir"], f"{task_id}.json")
                created_temp_arc = False
                if not os.path.isfile(arc_file):
                    os.makedirs(paths["arc_dir"], exist_ok=True)
                    with open(arc_file, "w", encoding="utf-8") as af:
                        json.dump(task_payload, af)
                    created_temp_arc = True
                try:
                    result = probe_fn(lexicon_code or lp_code, task_id, abstraction)
                finally:
                    if created_temp_arc:
                        try:
                            os.unlink(arc_file)
                        except OSError:
                            pass
            else:
                result = call_flexible(
                    probe_fn,
                    task_path=tmp_task_path,
                    task_id=task_id,
                    lexicon=lexicon_code or lp_code,
                    program=lp_code,
                    abstraction=abstraction,
                )
            sys.stdout.write(json.dumps({"ok": True, "hasNativeR7": True, "probeResult": result}))
            return

        # Default: cmd == "run"
        res = run_native_task(
            paths, task, tmp_task_path, lp_code, lexicon_code, variant, abstraction
        )
        res["hasNativeR7"] = True
        sys.stdout.write(json.dumps(res))

    except Exception as exc:
        sys.stdout.write(json.dumps({
            "ok": False,
            "hasNativeR7": True,
            "error": str(exc),
            "traceback": traceback.format_exc(),
        }))
    finally:
        try:
            os.unlink(tmp_task_path)
        except OSError:
            pass
        try:
            os.rmdir(tmp_dir)
        except OSError:
            pass


if __name__ == "__main__":
    main()
