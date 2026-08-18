#!/usr/bin/env python3
"""
Scrapes CCNA2 v7 (SRWE) exam question banks from the "Test Online" pages on
itexamanswers.net into a local JSON file for the personal quiz app.

These pages run on the WP-Pro-Quiz plugin, which renders every question and
its answer key into the page itself (all pagination/scoring happens
client-side), so the full item bank can be parsed directly from one page
fetch per module -- no need to simulate an interactive quiz session.

Run this yourself whenever you want to refresh the question bank:

    scraper/.venv/bin/python scraper/scrape.py
"""
import json
import re
import time
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote

import requests
from bs4 import BeautifulSoup

HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; personal-study-scraper/1.0)"}

SOURCES = [
    {
        "key": "1-4",
        "title": "Modules 1–4: Switching Concepts, VLANs, and InterVLAN Routing",
        "url": "https://itexamanswers.net/ccna-2-v7-modules-1-4-switching-concepts-vlans-and-intervlan-routing-test-online.html",
    },
    {
        "key": "5-6",
        "title": "Modules 5–6: Redundant Networks",
        "url": "https://itexamanswers.net/ccna-2-v7-modules-5-6-redundant-networks-test-online.html",
    },
    {
        "key": "7-9",
        "title": "Modules 7–9: Available and Reliable Networks",
        "url": "https://itexamanswers.net/ccna-2-v7-modules-7-9-available-and-reliable-networks-test-online.html",
    },
    {
        "key": "10-13",
        "title": "Modules 10–13: L2 Security and WLANs",
        "url": "https://itexamanswers.net/ccna-2-v7-modules-10-13-l2-security-and-wlans-test-online.html",
    },
    {
        "key": "14-16",
        "title": "Modules 14–16: Routing Concepts and Configuration",
        "url": "https://itexamanswers.net/ccna-2-v7-modules-14-16-routing-concepts-and-configuration-test-online.html",
    },
    {
        "key": "practice-final",
        "title": "SRWEv7 Practice Final Exam",
        "url": "https://itexamanswers.net/ccna-2-v7-0-srwev7-practice-final-test-online.html",
    },
    {
        "key": "final",
        "title": "SRWEv7 Final Exam",
        "url": "https://itexamanswers.net/ccna-2-v7-0-final-exam-answers-test-online.html",
    },
]


def clean_text(el):
    """
    Extract visible text, collapsing incidental horizontal whitespace but
    preserving intentional line breaks -- router CLI/exhibit output (often
    wrapped in <pre>) and multi-command answer choices both rely on real
    newlines in the source to stay readable as terminal-style text instead
    of collapsing into one run-on line.
    """
    # No separator/strip here: get_text(separator=" ") would replace the
    # real newline sitting at an element boundary (e.g. right before/after
    # a <pre> block) with a plain space, undoing exactly what we're trying
    # to preserve. Plain get_text() keeps whatever whitespace the source
    # already has between elements.
    text = el.get_text()
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"[ \t]*\n[ \t]*", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_balanced(s, start):
    """s[start] must be '{'. Returns the substring of the balanced {...} block."""
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "{":
            depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0:
                return s[start:i + 1]
    raise ValueError("unbalanced braces")


def extract_answer_key(soup):
    """
    WP-Pro-Quiz embeds each quiz's config (including the answer key) as a
    `data:text/javascript,...window.wpProQuizInitList.push({...})` script
    src. Inside that JS there's a `json: {"<questionId>": {"correct": [...]},
    ...}` object -- decode + balanced-brace-extract it directly since it's
    valid JSON once url-decoded.
    Returns {question_id (str): [0/1, ...]}.
    """
    key_map = {}
    for script in soup.find_all("script", src=True):
        src = script["src"]
        if not src.startswith("data:text/javascript,") or "wpProQuizInitList" not in src:
            continue
        decoded = unquote(src.split(",", 1)[1])
        for m in re.finditer(r'"?json"?\s*:\s*(\{)', decoded):
            try:
                blob = extract_balanced(decoded, m.start(1))
                data = json.loads(blob)
            except (ValueError, json.JSONDecodeError):
                continue
            for qid, info in data.items():
                if isinstance(info, dict) and "correct" in info:
                    key_map[str(qid)] = info["correct"]
    return key_map


def parse_choice_question(qdiv, ul, correct_flags):
    """type 'single' or 'multiple': correct_flags is a 0/1 flag per <li> position."""
    lis = sorted(
        ul.find_all("li", class_="wpProQuiz_questionListItem", recursive=False),
        key=lambda li: int(li.get("data-pos", 0)),
    )
    if not lis or len(lis) != len(correct_flags):
        return None
    choices = [clean_text(li) for li in lis]
    if any(not c for c in choices):
        return None
    correct = [i for i, flag in enumerate(correct_flags) if flag]
    if not correct:
        return None
    return {"type": "choice", "choices": choices, "correct": correct}


def parse_matching_question(qdiv, ul, correct_raw):
    """
    type 'matrix_sort_answer': a left column of prompts (each a
    wpProQuiz_maxtrixSortText) is matched against a shuffle-able pool of
    right-side option strings (wpProQuiz_sortStringItem). Each sort item
    carries a `data-correct` id, or a comma-separated *list* of ids when
    several options are interchangeable across several prompt slots (e.g.
    three "check MAC table" sub-steps that can occur in any order relative
    to each other, encoded as data-correct="0,2,4" on each of the three).
    The answer key's `correct` array holds, for each prompt in data-pos
    order, the id it targets -- which may resolve to more than one valid
    option index.

    Result `correct` is therefore a list of *lists*: one list of acceptable
    option indices per prompt, not a single index.
    """
    sort_container = qdiv.find("div", class_="wpProQuiz_matrixSortString")
    if not sort_container:
        return None
    sort_list = sort_container.find("ul", class_="wpProQuiz_sortStringList")
    if not sort_list:
        return None
    sort_items = sorted(
        sort_list.find_all("li", class_="wpProQuiz_sortStringItem", recursive=False),
        key=lambda li: int(li.get("data-pos", 0)),
    )
    if not sort_items:
        return None
    options = [clean_text(li) for li in sort_items]
    if any(not o for o in options):
        return None

    id_to_optidxs = defaultdict(list)
    try:
        for idx, li in enumerate(sort_items):
            for id_str in li["data-correct"].split(","):
                id_to_optidxs[int(id_str)].append(idx)
    except (ValueError, KeyError):
        return None

    prompt_lis = sorted(
        ul.find_all("li", class_="wpProQuiz_questionListItem", recursive=False),
        key=lambda li: int(li.get("data-pos", 0)),
    )
    prompts = []
    for li in prompt_lis:
        label = li.find("div", class_="wpProQuiz_maxtrixSortText")
        prompts.append(clean_text(label) if label else "")
    if not prompts or any(not p for p in prompts) or len(prompts) != len(correct_raw):
        return None

    try:
        correct = [sorted(set(id_to_optidxs[int(v)])) for v in correct_raw]
    except (KeyError, ValueError, TypeError):
        return None
    if any(not c for c in correct):
        return None

    return {"type": "matching", "prompts": prompts, "options": options, "correct": correct}


def scrape_source(src):
    resp = requests.get(src["url"], headers=HEADERS, timeout=30)
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "html.parser")

    answer_key = extract_answer_key(soup)
    if not answer_key:
        raise RuntimeError("no answer-key data found on page")

    questions = []
    for qdiv in soup.find_all("div", class_="wpProQuiz_question"):
        ul = qdiv.find("ul", class_="wpProQuiz_questionList")
        if not ul:
            continue
        qid = ul.get("data-question_id")
        qtype = ul.get("data-type")
        correct_raw = answer_key.get(qid)
        if correct_raw is None:
            continue

        text_div = qdiv.find("div", class_="wpProQuiz_question_text")
        if not text_div:
            continue
        qtext = clean_text(text_div)
        if not qtext:
            continue
        img = text_div.find("img")
        image_url = img["src"] if img and img.has_attr("src") else None

        try:
            if qtype == "matrix_sort_answer":
                parsed = parse_matching_question(qdiv, ul, correct_raw)
            else:
                parsed = parse_choice_question(qdiv, ul, correct_raw)
        except (ValueError, KeyError, TypeError):
            parsed = None
        if parsed is None:
            continue

        q = {
            "id": f"{src['key']}-{qid}",
            "number": len(questions) + 1,
            "text": qtext,
            "image": image_url,
            "explanation": None,
        }
        q.update(parsed)
        questions.append(q)

    return questions


def main():
    out = {"generatedFrom": "itexamanswers.net (CCNA2 v7 SRWE) - Test Online pages", "modules": {}}
    for src in SOURCES:
        print(f"Scraping {src['key']}: {src['url']}")
        try:
            qs = scrape_source(src)
        except Exception as e:
            print(f"  FAILED: {e}")
            continue
        print(f"  -> {len(qs)} questions")
        out["modules"][src["key"]] = {
            "title": src["title"],
            "url": src["url"],
            "questions": qs,
        }
        time.sleep(1)

    out_path = Path(__file__).resolve().parent.parent / "data" / "questions.json"
    out_path.parent.mkdir(exist_ok=True)
    out_path.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    total = sum(len(m["questions"]) for m in out["modules"].values())
    print(f"\nWrote {total} questions across {len(out['modules'])} modules to {out_path}")


if __name__ == "__main__":
    main()
