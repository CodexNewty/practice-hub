#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
供配电技术复习题 (.doc) -> 结构化 JSON + 图片 提取脚本
依赖: pywin32 (Word COM), beautifulsoup4, Pillow
用法: python scripts/parse_doc.py [可选: .doc 文件路径]
"""

import os
import re
import sys
import json
import shutil
import tempfile
from pathlib import Path
from bs4 import BeautifulSoup, NavigableString, Tag
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DOC_PATH = PROJECT_ROOT.parent / "供配电技术复习题-参考题2026-2027-1（绿智）.doc"
DATA_DIR = PROJECT_ROOT / "data"
IMAGES_DIR = PROJECT_ROOT / "images"


def export_doc_to_html(doc_path: Path, export_dir: Path) -> Path:
    """使用 Word COM 将 .doc 导出为 Filtered HTML (wdFormatFilteredHTML=10)。"""
    import win32com.client

    if export_dir.exists():
        shutil.rmtree(export_dir)
    export_dir.mkdir(parents=True, exist_ok=True)
    html_path = export_dir / "doc.htm"

    word = win32com.client.Dispatch("Word.Application")
    word.Visible = False
    word.DisplayAlerts = 0
    doc = None
    try:
        doc = word.Documents.Open(str(doc_path.resolve()), ReadOnly=True)
        doc.SaveAs2(str(html_path.resolve()), FileFormat=10)
    finally:
        if doc is not None:
            doc.Close(False)
        word.Quit()
    return html_path


def load_html(html_path: Path) -> str:
    raw = html_path.read_bytes()
    for enc in ("gb18030", "utf-8", "gbk"):
        try:
            text = raw.decode(enc)
            if "供配电" in text or "选择题" in text:
                return text
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


class ImageManager:
    """管理导出图片的复制、分类（行内公式图 vs 大图/块级公式）及去重引用。"""

    def __init__(self, source_root: Path, dest_dir: Path):
        self.source_root = source_root
        self.dest_dir = dest_dir
        self.mapping: dict[str, str] = {}
        self.sizes: dict[str, tuple[int, int]] = {}
        self.used: set[str] = set()
        if dest_dir.exists():
            shutil.rmtree(dest_dir)
        dest_dir.mkdir(parents=True, exist_ok=True)

    def register(self, src_attr: str) -> tuple[str, str]:
        """返回 (相对路径, css_class)。"""
        rel = src_attr.replace("\\", "/").lstrip("./")
        if rel not in self.mapping:
            src_file = self.source_root / rel
            if not src_file.exists():
                return src_attr, "inline-formula"
            ext = src_file.suffix.lower() or ".png"
            out_name = f"img_{len(self.mapping) + 1:03d}{ext}"
            out_path = self.dest_dir / out_name
            shutil.copy2(src_file, out_path)
            try:
                with Image.open(out_path) as im:
                    w, h = im.size
            except Exception:
                w, h = (40, 24)
            self.mapping[rel] = f"images/{out_name}"
            self.sizes[rel] = (w, h)
        mapped = self.mapping[rel]
        self.used.add(mapped)
        w, h = self.sizes[rel]
        # 行内公式小图 vs 块级公式/电路配图
        if h <= 56 and w <= 260:
            cls = "inline-formula"
        elif h <= 60 and w <= 560:
            cls = "formula-block"
        else:
            cls = "question-figure"
        return mapped, cls


def node_to_clean_html(node, img_mgr: ImageManager, keep_underline=False) -> str:
    """将 BeautifulSoup 节点转换为干净的安全 HTML，保留图片、上下标。"""
    if isinstance(node, NavigableString):
        text = str(node).replace("\r", "").replace("\n", "")
        text = text.replace("\xa0", " ")
        return (
            text.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        )
    if not isinstance(node, Tag):
        return ""
    tag = node.name.lower()
    if tag == "img":
        src = node.get("src", "")
        mapped, cls = img_mgr.register(src)
        alt = "公式" if cls == "inline-formula" else ("公式推导" if cls == "formula-block" else "配图")
        w, h = img_mgr.sizes.get(src.replace("\\", "/").lstrip("./"), (0, 0))
        size_attr = f' data-w="{w}" data-h="{h}"' if w and h else ""
        return f'<img src="{mapped}" alt="{alt}" class="{cls}" loading="lazy"{size_attr}>'
    if tag == "br":
        return "<br>"
    inner = "".join(node_to_clean_html(c, img_mgr, keep_underline) for c in node.children)
    if tag in ("sup", "sub"):
        return f"<{tag}>{inner}</{tag}>"
    if tag == "u" and keep_underline:
        return f"<u>{inner}</u>"
    return inner


def clean_html_spaces(s: str) -> str:
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\s*<br>\s*", "<br>", s)
    return s.strip()


def strip_html(s: str) -> str:
    return re.sub(r"<[^>]+>", "", s).replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").strip()


def normalize_option_text(s: str) -> str:
    s = re.sub(r"^(?:&nbsp;|\s)+", "", s)
    s = re.sub(r"(?:&nbsp;|\s)+$", "", s)
    return re.sub(r"[ \t]+", " ", s).strip()


def split_options_from_html(html_str: str) -> list[tuple[str, str]]:
    """从一行或多行 HTML 中切分 A、B、C、D 选项（兼容 A. / A、 / A． / A)）。"""
    # 保护 <img ...> 内部不被误切
    placeholders: list[str] = []

    def protect(m):
        placeholders.append(m.group(0))
        return f"\x00TAG{len(placeholders) - 1}\x00"

    protected = re.sub(r"<[^>]+>", protect, html_str)
    # 匹配选项前缀：行首、空白、或紧贴前一个选项文本末尾（如 "...峰值B、..." / "...联结C、..."）的 A-D + 标点
    pattern = re.compile(r"(?:^|(?<=[\s\u3000\u4e00-\u9fff0-9a-zA-Z）\)%Ω℃]))([A-D])\s*[、.．\)）]\s*")
    raw_matches = list(pattern.finditer(protected))
    if not raw_matches:
        return []

    # 按 A -> B -> C -> D 递增顺序过滤，防止正文里的字母误匹配
    order = {"A": 0, "B": 1, "C": 2, "D": 3}
    matches = []
    expected = 0
    for m in raw_matches:
        letter = m.group(1)
        if order[letter] == expected:
            matches.append(m)
            expected += 1
        elif not matches:
            # 某些换行后从 C、 或 B、 开始
            matches.append(m)
            expected = order[letter] + 1
    if not matches:
        return []

    results = []
    for i, m in enumerate(matches):
        letter = m.group(1)
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(protected)
        chunk = protected[start:end]
        # 还原标签
        chunk = re.sub(r"\x00TAG(\d+)\x00", lambda x: placeholders[int(x.group(1))], chunk)
        results.append((letter, normalize_option_text(chunk)))
    return results


def parse_choice_block(paras: list[Tag], chapter: str, img_mgr: ImageManager, start_id: int, warnings: list[str]):
    items = []
    cur_q_html = ""
    cur_q_num = ""
    cur_opts: dict[str, str] = {}
    cur_ans: int | None = None

    def flush():
        nonlocal cur_q_html, cur_q_num, cur_opts, cur_ans, start_id
        if not cur_q_html and not cur_opts:
            return
        # 检查是否缺答案或选项
        opts_list = [cur_opts.get(k, "") for k in ("A", "B", "C", "D")]
        missing_opts = [k for k in ("A", "B", "C", "D") if not cur_opts.get(k, "").strip()]
        if cur_ans is None:
            warnings.append(f"[选择题] {chapter} 题号{cur_q_num} 未提取到答案: {strip_html(cur_q_html)[:45]}")
        if missing_opts:
            warnings.append(f"[选择题] {chapter} 题号{cur_q_num} 缺少选项 {missing_opts}: {strip_html(cur_q_html)[:45]}")
        items.append({
            "id": start_id,
            "chapter": chapter,
            "origNum": cur_q_num,
            "question": cur_q_html,
            "options": opts_list,
            "correctAnswer": cur_ans if cur_ans is not None else 0,
            "explanation": "",
        })
        start_id += 1
        cur_q_html = ""
        cur_q_num = ""
        cur_opts = {}
        cur_ans = None

    q_start_re = re.compile(r"^\s*(\d+)\s*[、.．]\s*")
    opt_start_re = re.compile(r"^\s*[A-D]\s*[、.．\)）]")

    for p in paras:
        raw_text = p.get_text().replace("\xa0", " ").replace("\r", "").replace("\n", "").strip()
        if not raw_text and not p.find("img"):
            continue
        html = clean_html_spaces("".join(node_to_clean_html(c, img_mgr) for c in p.children))

        m_q = q_start_re.match(raw_text)
        # 避免把 "1、..." 的题干误判成选项
        if m_q and not opt_start_re.match(raw_text):
            flush()
            cur_q_num = m_q.group(1)
            # 去掉 HTML 开头的题号
            q_html = re.sub(r"^\s*\d+\s*[、.．]\s*", "", html, count=1)
            # 提取题干括号内的正确答案（优先匹配最后一个含单个 A-D 的括号）
            ans_matches = list(re.finditer(r"([（(])\s*([A-D])\s*([）)])", q_html))
            if ans_matches:
                last_m = ans_matches[-1]
                cur_ans = ord(last_m.group(2)) - ord("A")
                q_html = q_html[:last_m.start()] + "（  ）" + q_html[last_m.end():]
            else:
                # 兼容极少数没有括号、直接写在句尾或中文括号里的答案
                m_tail = re.search(r"([（(])\s*([A-D])\s*$", q_html)
                if m_tail:
                    cur_ans = ord(m_tail.group(2)) - ord("A")
                    q_html = q_html[:m_tail.start()] + "（  ）"
            cur_q_html = clean_html_spaces(q_html)
            continue

        # 选项行
        if cur_q_html:
            parsed_opts = split_options_from_html(html)
            if parsed_opts:
                for letter, opt_html in parsed_opts:
                    if letter in ("A", "B", "C", "D") and opt_html:
                        cur_opts[letter] = opt_html
            else:
                # 可能是题干续行（含公式图片等）
                if not cur_opts:
                    cur_q_html = clean_html_spaces(cur_q_html + " " + html)
                else:
                    # 续接到最后一个已有选项
                    last_k = max(cur_opts.keys())
                    cur_opts[last_k] = clean_html_spaces(cur_opts[last_k] + " " + html)

    flush()
    return items, start_id


def merge_underline_segments(html_str: str) -> tuple[str, list[str]]:
    """合并相邻的 <u>...</u> 标签并提取填空答案列表。"""
    # 合并中间仅隔着空白的相邻 <u> 标签
    prev = None
    while prev != html_str:
        prev = html_str
        html_str = re.sub(r"</u>(\s*)<u>", r"\1", html_str)

    answers: list[str] = []

    def repl(m):
        inner_html = m.group(1)
        plain = strip_html(inner_html).replace("\xa0", " ").strip()
        # 过滤纯空白下划线
        if not plain:
            return "____"
        # 移除纯占位句号/标点之外的首尾空白
        answers.append(plain)
        return "____"

    replaced = re.sub(r"<u>(.*?)</u>", repl, html_str, flags=re.S)
    # 合并连续因空白产生的多个 ____（仅在纯空下划线相邻时）
    return clean_html_spaces(replaced), answers


def parse_fill_block(paras: list[Tag], chapter: str, img_mgr: ImageManager, start_id: int, warnings: list[str]):
    items = []
    q_start_re = re.compile(r"^\s*(\d+)\s*[、.．]\s*")

    # 先按题号分组（处理可能跨多行的填空题）
    grouped: list[tuple[str, str]] = []
    for p in paras:
        raw_text = p.get_text().replace("\xa0", " ").replace("\r", "").replace("\n", "").strip()
        if not raw_text and not p.find("img"):
            continue
        html = clean_html_spaces("".join(node_to_clean_html(c, img_mgr, keep_underline=True) for c in p.children))
        m_q = q_start_re.match(raw_text)
        if m_q:
            q_num = m_q.group(1)
            body_html = re.sub(r"^\s*\d+\s*[、.．]\s*", "", html, count=1)
            grouped.append((q_num, body_html))
        elif grouped:
            num, prev_html = grouped[-1]
            grouped[-1] = (num, prev_html + "<br>" + html)

    for q_num, raw_html in grouped:
        # 保留带高亮的完整答案文本（供浏览学习模式展示）
        display_html = re.sub(r"</u>(\s*)<u>", r"\1", raw_html)
        display_html = re.sub(
            r"<u>(.*?)</u>",
            lambda m: f'<span class="fill-answer-highlight">{m.group(1).strip()}</span>'
            if strip_html(m.group(1)).strip()
            else "____",
            display_html,
            flags=re.S,
        )

        question_html, answers = merge_underline_segments(raw_html)
        # 检查特例：如果答案为空且题干明显完整（如第3章第7题无下划线答案），记录警告
        if not answers:
            warnings.append(f"[填空题] {chapter} 题号{q_num} 未提取到下划线答案: {strip_html(raw_html)[:60]}")
        # 确保 ____ 数量与 answers 数量一致
        blank_count = question_html.count("____")
        if blank_count != len(answers) and answers:
            # 将多余的纯空白占位符还原或保留，仅警告
            warnings.append(f"[填空题] {chapter} 题号{q_num} 空位数({blank_count}) != 答案数({len(answers)})")

        items.append({
            "id": start_id,
            "chapter": chapter,
            "origNum": q_num,
            "question": question_html,
            "answers": answers,
            "displayAnswerText": display_html,
        })
        start_id += 1

    return items, start_id


def parse_subjective_block(paras: list[Tag], kind_label: str, img_mgr: ImageManager, warnings: list[str]):
    """解析简答题或计算题。"""
    items = []
    q_start_re = re.compile(r"^\s*(\d+)\s*[、.．\s]\s*")
    ans_start_re = re.compile(r"^\s*(?:答|解)\s*[:：]?\s*")

    groups: list[tuple[str, list[str]]] = []
    for p in paras:
        raw_text = p.get_text().replace("\xa0", " ").replace("\r", "").replace("\n", "").strip()
        if not raw_text and not p.find("img"):
            continue
        html = clean_html_spaces("".join(node_to_clean_html(c, img_mgr) for c in p.children))
        m_q = q_start_re.match(raw_text)
        # 注意：只有标点（、 . ．）或计算题里数字紧跟中文空格（如 "6 如某一工厂"）才作为题号
        is_q_sep = bool(m_q and (
            re.match(r"^\s*\d+\s*[、.．]", raw_text)
            or (kind_label == "计算题" and re.match(r"^\s*\d+\s+[\u4e00-\u9fff]", raw_text))
        ))
        # 避免把答案子项误判为新题目
        if is_q_sep and (not groups or "答" in "".join(groups[-1][1]) or "解" in "".join(groups[-1][1]) or int(m_q.group(1)) == int(groups[-1][0]) + 1):
            if groups and kind_label == "简答题":
                prev_num = int(groups[-1][0])
                cur_num = int(m_q.group(1))
                if cur_num <= prev_num and not raw_text.endswith(("？", "?", "。")) and len(raw_text) < 25:
                    groups[-1][1].append(html)
                    continue
                if cur_num != prev_num + 1 and cur_num <= 6 and not raw_text.endswith(("？", "?")):
                    groups[-1][1].append(html)
                    continue
            body_html = re.sub(r"^\s*\d+\s*[、.．\s]\s*", "", html, count=1)
            groups.append((m_q.group(1), [body_html]))
        elif groups:
            groups[-1][1].append(html)

    for idx, (orig_num, lines) in enumerate(groups, 1):
        # 查找答案起始行
        ans_idx = None
        for i, ln in enumerate(lines):
            plain = strip_html(ln).strip()
            if i >= 1 and (
                ans_start_re.match(plain)
                or (kind_label == "简答题" and re.match(r"^(?:[（(]?1[）)、.]|高压少油断路器|装单台变压器)", plain))
            ):
                if plain.startswith(("答", "解")):
                    ans_idx = i
                    break
                if ans_idx is None:
                    ans_idx = i
        if ans_idx is not None:
            problem = "<br>".join(lines[:ans_idx])
            solution_lines = lines[ans_idx:]
            # 去掉第一行开头的 "答：" / "解："（可选保留更清晰，去掉重复标签）
            solution_lines[0] = re.sub(r"^\s*(?:答|解)\s*[:：]\s*", "", solution_lines[0])
            solution = "<br>".join(solution_lines)
        else:
            problem = lines[0]
            solution = "<br>".join(lines[1:])
            if not solution:
                warnings.append(f"[{kind_label}] 题号{orig_num} 未找到参考答案: {strip_html(problem)[:50]}")

        items.append({
            "id": idx,
            "origNum": orig_num,
            "title": f"{kind_label} 第{idx}题",
            "problem": problem,
            "solution": solution,
        })

    return items


def parse_doc_html(html_path: Path):
    html = load_html(html_path)
    soup = BeautifulSoup(html, "html.parser")
    paras = soup.find_all("p")

    img_mgr = ImageManager(html_path.parent, IMAGES_DIR)
    warnings: list[str] = []

    choice_all = []
    fill_all = []
    short_paras: list[Tag] = []
    calc_paras: list[Tag] = []

    chapter = "未分章"
    mode = None
    buf: list[Tag] = []
    choice_id = 1
    fill_id = 1

    def flush_buf():
        nonlocal buf, choice_id, fill_id
        if not buf:
            return
        if mode == "choice":
            items, choice_id = parse_choice_block(buf, chapter, img_mgr, choice_id, warnings)
            choice_all.extend(items)
        elif mode == "fill":
            items, fill_id = parse_fill_block(buf, chapter, img_mgr, fill_id, warnings)
            fill_all.extend(items)
        elif mode == "short":
            short_paras.extend(buf)
        elif mode == "calc":
            calc_paras.extend(buf)
        buf = []

    for idx, p in enumerate(paras):
        t = p.get_text().replace("\xa0", " ").strip()
        # 跳过文档开头考试分值说明
        if idx < 8:
            continue
        if re.match(r"^第\s*\d+\s*章", t):
            flush_buf()
            chapter = re.sub(r"\s+", " ", t)
            mode = None
            continue
        if re.match(r"^一、\s*选择题", t):
            flush_buf()
            mode = "choice"
            continue
        if re.match(r"^二、\s*填空题", t):
            flush_buf()
            mode = "fill"
            continue
        if t == "简答题" and idx > 500:
            flush_buf()
            mode = "short"
            continue
        if t == "计算题" and idx > 600:
            flush_buf()
            mode = "calc"
            continue
        if mode:
            buf.append(p)
    flush_buf()

    short_all = parse_subjective_block(short_paras, "简答题", img_mgr, warnings)
    calc_all = parse_subjective_block(calc_paras, "计算题", img_mgr, warnings)

    # 后处理：计算题第1、8题的电路图在原 Word 中紧贴“解”或题干之后，确保其位于 problem 中
    for item in calc_all:
        if item["id"] in (1, 8):
            m_fig = re.search(r'<img [^>]*class="question-figure"[^>]*>', item["solution"])
            if m_fig and 'class="question-figure"' not in item["problem"]:
                fig_tag = m_fig.group(0)
                item["solution"] = item["solution"].replace(fig_tag, "", 1)
                item["problem"] = item["problem"] + "<br>" + fig_tag
        item["solution"] = re.sub(r"^(?:\s*解\s*[:：]?\s*|<br>\s*)+", "", item["solution"]).strip()

    # 写入 JSON
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for fname, data in [
        ("choice.json", choice_all),
        ("fill.json", fill_all),
        ("short_answer.json", short_all),
        ("calculation.json", calc_all),
    ]:
        (DATA_DIR / fname).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    # 如有解析警告，导出为可见清单便于人工复核
    warn_file = DATA_DIR / "parse_warnings.json"
    if warnings:
        warn_file.write_text(json.dumps(warnings, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"已导出待复核警告清单: {warn_file}")
    elif warn_file.exists():
        warn_file.unlink()

    # 统计报告
    print("=== 解析完成 ===")
    print(f"选择题: {len(choice_all)} 道")
    print(f"填空题: {len(fill_all)} 道")
    print(f"简答题: {len(short_all)} 道")
    print(f"计算题: {len(calc_all)} 道")
    print(f"导出图片: {len(img_mgr.used)} 张 -> {IMAGES_DIR}")
    print(f"警告数: {len(warnings)}")
    for w in warnings:
        print("  WARN:", w)


def main():
    doc_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_DOC_PATH
    if not doc_path.exists():
        print(f"错误: 找不到文档 {doc_path}")
        sys.exit(1)

    temp_dir = Path(tempfile.gettempdir()) / "gpd_doc_export"
    html_path = temp_dir / "doc.htm"
    if not html_path.exists() or len(sys.argv) > 1:
        print(f"正在通过 Word COM 导出 {doc_path.name} ...")
        html_path = export_doc_to_html(doc_path, temp_dir)
    else:
        print(f"复用已导出的 HTML: {html_path}")

    parse_doc_html(html_path)


if __name__ == "__main__":
    main()
