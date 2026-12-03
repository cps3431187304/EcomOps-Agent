"""Build the agent's knowledge pack from the source DOCX.

Outputs (all UTF-8 JSON):
  src/data/kb.json     - retrieval chunks (section-level, tables inlined as markdown)
  src/data/rules.json  - structured rule tables used by deterministic tools
  src/data/kb.md       - human readable rendering

Usage: python scripts/build_kb.py <source.docx> <out_dir>
"""
import json
import re
import sys
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph

# --------------------------------------------------------------------------
# Table caption -> (json key, field names)
# --------------------------------------------------------------------------
TABLE_MAP = {
    "0-1": ("overview", ["part", "question", "output", "frequency"]),
    "0-2": ("version_log", ["version", "date", "change", "owner"]),
    "1-1": ("framework", ["layer", "docs", "constraint", "impact"]),
    "1-2": ("consumer_law", ["scene", "requirement", "action"]),
    "1-3": ("live_parties", ["party", "duty", "action"]),
    "1-4": ("unfair", ["type", "behavior", "compliant"]),
    "1-5": ("categories", ["category", "license", "redline", "fulfillment"]),
    "1-6": ("checklist", ["no", "item", "standard", "risk"]),
    "1-7": ("policy_timeline", ["date", "doc", "change", "impact"]),
    "1-8": ("roadmap90", ["phase", "time", "action", "deliverable"]),
    "2-1": ("profile_steps", ["step", "action", "problem"]),
    "2-2": ("tiers", ["level", "annual", "aov", "decision", "focus"]),
    "2-3": ("disc", ["type", "traits", "preference", "script", "taboo"]),
    "2-4": ("aesthetic", ["style", "visual", "tone", "fit"]),
    "2-5": ("profile_fields", ["dimension", "fields", "method"]),
    "2-6": ("profile_examples", ["dimension", "a", "b", "c"]),
    "2-7": ("lifecycle", ["stage", "judge", "goal", "action", "freq"]),
    "3-1": ("community_matrix", ["type", "goal", "size", "content", "kpi"]),
    "3-2": ("community_roles", ["role", "duty", "action", "kpi"]),
    "3-3": ("violation_ladder", ["level", "scenario", "action", "note"]),
    "3-4": ("daily_sop", ["time", "action", "content", "owner"]),
    "3-5": ("content_calendar", ["weekday", "theme", "form", "goal"]),
    "3-6": ("activities", ["name", "goal", "cost", "freq", "key"]),
    "3-7": ("fission", ["hook", "mechanism", "scene", "compliance"]),
    "3-8": ("funnel", ["stage", "user", "action", "tool", "kpi"]),
    "3-9": ("metrics", ["metric", "definition", "healthy", "firstcheck"]),
    "3-10": ("risk_list", ["risk", "trigger", "prevent", "respond"]),
    "4-1": ("case_fields", ["field", "desc"]),
    "4-2": ("luckin_sop", ["step", "action", "freq", "note"]),
    "4-3": ("objections", ["objection", "psychology", "reply", "taboo"]),
    "4-4": ("tickets", ["level", "scenario", "owner", "sla", "authority"]),
    "4-5": ("grai", ["step", "question", "output"]),
    "A-1": ("risk_terms", ["type", "examples", "replacement"]),
    "B-1": ("reply_templates", ["scene", "text"]),
}

TAG_DICT = {
    "合规": ["合规", "违法", "资质", "证", "处罚", "监管", "条例", "广告", "价格欺诈"],
    "直播": ["直播", "主播", "口播", "数字人"],
    "定价": ["原价", "划线价", "促销", "折扣", "明码标价", "价格"],
    "售后": ["退货", "退款", "售后", "运费", "发票", "发货", "物流"],
    "客户画像": ["画像", "标签", "分层", "DISC", "偏好", "生命周期"],
    "社群": ["社群", "群", "群规", "裂变", "活动", "SOP"],
    "案例": ["案例", "复盘", "瑞幸", "完美日记", "东方甄选", "三顿半", "泡泡玛特"],
    "异议": ["异议", "话术", "客户说", "太贵", "退货"],
    "客诉": ["客诉", "工单", "投诉", "升级", "舆情"],
    "数据": ["指标", "看板", "留存", "转化率", "入群率"],
}


def iter_blocks(doc):
    body = doc.element.body
    for child in body.iterchildren():
        if child.tag == qn("w:p"):
            yield Paragraph(child, doc)
        elif child.tag == qn("w:tbl"):
            yield Table(child, doc)


def table_rows(tbl, keep_newlines=False):
    rows = []
    for row in tbl.rows:
        if keep_newlines:
            cells = [c.text.strip() for c in row.cells]
        else:
            cells = [c.text.strip().replace("\n", " ") for c in row.cells]
        rows.append(cells)
    return rows


def table_to_md(rows):
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    norm = [r + [""] * (width - len(r)) for r in rows]
    out = ["| " + " | ".join(norm[0]) + " |", "|" + "---|" * width]
    out += ["| " + " | ".join(r) + " |" for r in norm[1:]]
    return "\n".join(out)


def to_records(rows, fields):
    if len(rows) < 2:
        return []
    recs = []
    for r in rows[1:]:
        rec = {}
        for i, f in enumerate(fields):
            rec[f] = r[i].strip() if i < len(r) else ""
        if any(rec.values()):
            recs.append(rec)
    return recs


def clean_heading(text):
    return re.sub(r"\s+", " ", text.replace("\u3000", " ")).strip()


def split_marker(text):
    """'① a ② b ③ c' -> ['a','b','c']"""
    parts = re.split(r"[①②③④⑤⑥⑦⑧⑨⑩]", text)
    return [p.strip(" 。;；") for p in parts if p.strip(" 。;；")]


def parse_case(title, paras):
    body = " ".join(paras)
    card = {
        "title": title,
        "background": "",
        "goal": "",
        "play": "",
        "result": "",
        "reuse": [],
        "raw": body,
    }
    # headings inside case paragraphs look like "背景。" "打法。" ...
    m = re.split(r"(背景|目标|打法|执行|结果|可复用点|复盘)[。：:]", body)
    # m = [pre, k1, v1, k2, v2, ...]
    for i in range(1, len(m) - 1, 2):
        key, val = m[i], m[i + 1].strip()
        if key == "背景":
            card["background"] = val
        elif key == "目标":
            card["goal"] = val
        elif key in ("打法", "执行"):
            card["play"] = (card["play"] + " " + val).strip()
        elif key == "结果":
            card["result"] = val
        elif key == "可复用点":
            card["reuse"] = split_marker(val)
        elif key == "复盘":
            card["replay"] = val
    if not card["reuse"]:
        card["reuse"] = split_marker(card["result"]) if "①" in card["result"] else []
    return card


def update_changelog(path, meta, chunks, tables_by_key):
    """维护版本台账：内容哈希变化才记一条，避免每次空跑都写入。"""
    import hashlib
    from datetime import date

    payload = json.dumps([c["text"] for c in chunks], ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]

    log = {"version": meta["version"], "entries": []}
    if path.exists():
        try:
            log = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass

    entries = log.get("entries", [])
    last_hash = entries[-1].get("hash") if entries else None
    table_count = sum(len(v) for v in tables_by_key.values() if isinstance(v, list))

    if digest != last_hash:
        entries.append(
            {
                "version": meta["version"],
                "date": date.today().isoformat(),
                "type": "构建" if last_hash is None else "更新",
                "summary": f"知识库编译：{len(chunks)} 个章节 / {table_count} 条规则记录 / 内容指纹 {digest}",
                "owner": meta.get("owner", "运营中心"),
                "source": "build",
                "hash": digest,
            }
        )
        log = {"version": meta["version"], "entries": entries}

    path.write_text(json.dumps(log, ensure_ascii=False, indent=1), encoding="utf-8")
    return log


def main(src_path, out_dir):
    doc = Document(src_path)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    chunks = []
    callouts = []
    tables_by_key = {}
    cases = []
    failures = []

    part = ""
    h1 = ""
    h2 = ""
    h3 = ""
    cur = None
    caption = ""
    pending_tables = []

    def flush():
        nonlocal cur
        if cur and (cur["text"].strip() or cur["tables"]):
            cur["text"] = re.sub(r"\n{3,}", "\n\n", cur["text"]).strip()
            cur["id"] = f"kb-{len(chunks) + 1:03d}"
            cur["tags"] = [t for t, kws in TAG_DICT.items() if any(k in cur["title"] + cur["text"] for k in kws)]
            cur["chars"] = len(cur["text"])
            chunks.append(cur)
        cur = None

    for blk in iter_blocks(doc):
        if isinstance(blk, Paragraph):
            text = blk.text.strip()
            style = blk.style.name if blk.style is not None else ""
            if not text:
                continue
            if re.match(r"^PART\s+\d+", text, re.I):
                flush()
                part = text.upper()
                continue
            level = None
            if style.startswith("Heading"):
                try:
                    level = int(style.split()[-1])
                except ValueError:
                    level = 1
            elif style.startswith("标题"):
                try:
                    level = int(style.replace("标题", "").strip())
                except ValueError:
                    level = 1
            if level == 1:
                flush()
                h1, h2, h3 = clean_heading(text), "", ""
                cur = {"part": part, "h1": h1, "h2": "", "h3": "", "title": h1,
                       "path": [h1], "text": "", "tables": []}
                caption = ""
                continue
            if level == 2:
                flush()
                h2, h3 = clean_heading(text), ""
                cur = {"part": part, "h1": h1, "h2": h2, "h3": "",
                       "title": h2, "path": [h1, h2], "text": "", "tables": []}
                caption = ""
                continue
            if level == 3:
                flush()
                h3 = clean_heading(text)
                cur = {"part": part, "h1": h1, "h2": h2, "h3": h3,
                       "title": h3, "path": [p for p in (h1, h2, h3) if p],
                       "text": "", "tables": []}
                caption = ""
                continue
            if cur is None:
                cur = {"part": part, "h1": h1, "h2": h2, "h3": h3,
                       "title": h2 or h1 or "概述", "path": [p for p in (h1, h2) if p],
                       "text": "", "tables": []}
            if re.match(r"^表\s*[0-9A-Z]+-[0-9]+", text):
                caption = text
                cur["text"] += "\n\n**" + text + "**\n"
                continue
            cur["text"] += "\n" + text
        else:
            rows = table_rows(blk)
            if not rows:
                continue
            width = max(len(r) for r in rows)
            if width == 1:
                raw_rows = table_rows(blk, keep_newlines=True)
                raw = "\n".join(r[0] for r in raw_rows if r and r[0])
                lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
                first = lines[0] if lines else raw[:24]
                rest = "\n".join(lines[1:]).strip()
                callouts.append({
                    "title": first,
                    "body": rest,
                    "section": (cur or {}).get("title", ""),
                    "part": part,
                })
                if cur:
                    cur["text"] += "\n> " + raw.replace("\n", "\n> ") + "\n"
                continue
            key = ""
            m = re.match(r"^表\s*([0-9A-Z]+-[0-9]+)", caption or "")
            if m:
                key = m.group(1)
            if cur is not None:
                cur["text"] += "\n" + table_to_md(rows) + "\n"
                cur["tables"].append(key or f"inline-{len(cur['tables'])}")
            pending_tables.append((key, rows))
            caption = ""
    flush()

    for key, rows in pending_tables:
        if key in TABLE_MAP:
            name, fields = TABLE_MAP[key]
            recs = to_records(rows, fields)
            if recs:
                tables_by_key.setdefault(name, []).extend(recs)

    # cases: H3 sections under 4.2 / 4.3
    for ch in chunks:
        if ch["h2"].startswith("4.2") and ch["h3"]:
            cases.append(parse_case(ch["h3"], [ch["text"]]))
        if ch["h2"].startswith("4.3") and ch["h3"]:
            failures.append(parse_case(ch["h3"], [ch["text"]]))

    # normalise risk terms: split examples by 、 ， ,
    for rec in tables_by_key.get("risk_terms", []):
        rec["examples"] = [e.strip() for e in re.split(r"[、，,；;]", rec.get("examples", "")) if e.strip()]
        rec["level"] = "high"

    # objection: add short key for matching
    for rec in tables_by_key.get("objections", []):
        rec["key"] = rec["objection"].strip("“”\"")

    meta = {
        "title": "电商运营知识库",
        "version": "V1.0",
        "updated": "2026-12",
        "owner": "电商运营中心",
        "audience": ["运营", "客服", "内容", "社群"],
        "sourceFile": Path(src_path).name,
        "parts": sorted({c["part"] for c in chunks if c["part"]}),
        "builtAt": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "chunkCount": len(chunks),
        "tableCount": len(pending_tables),
        "calloutCount": len(callouts),
    }

    kb = {"meta": meta, "chunks": chunks, "callouts": callouts}
    rules = {"meta": meta, "cases": cases, "failures": failures, **tables_by_key}

    (out / "kb.json").write_text(json.dumps(kb, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "rules.json").write_text(json.dumps(rules, ensure_ascii=False, indent=1), encoding="utf-8")

    changelog = update_changelog(out / "changelog.json", meta, chunks, tables_by_key)

    md = ["# " + meta["title"], "", f"> {meta['version']} · {meta['updated']} · {meta['owner']}", ""]
    for c in chunks:
        md.append(f"\n## [{' > '.join(c['path'])}]")
        md.append(c["text"])
    (out / "kb.md").write_text("\n".join(md), encoding="utf-8")

    report = {
        "chunks": len(chunks),
        "callouts": len(callouts),
        "tables": len(pending_tables),
        "cases": len(cases),
        "failures": len(failures),
        "ruleKeys": {k: (len(v) if isinstance(v, list) else v) for k, v in tables_by_key.items()},
        "totalChars": sum(len(c["text"]) for c in chunks),
    }
    (out / "_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    return report


if __name__ == "__main__":
    rep = main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "src/data")
    print(json.dumps(rep, ensure_ascii=False, indent=1))
