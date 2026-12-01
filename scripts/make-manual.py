#!/usr/bin/env python3
"""Prints the user manual, docs/How-to-use-KAM-TEAM-HRIS.pdf.

    npm run docs:manual

The words come from app/js/help-content.js — the same text the ? button in
the application shows — so the printed manual and the in-app guide cannot
drift apart. Nothing here is written twice: to change the manual, change the
guide and run this again.

Needs reportlab (pip install reportlab) and node on the PATH.
"""
import json
import subprocess
import sys
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate, Frame, ListFlowable, ListItem, PageBreak, PageTemplate,
    Paragraph, Spacer, Table, TableStyle,
)

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "How-to-use-KAM-TEAM-HRIS.pdf"

# KAM TEAM: orange chevron on near-black, as in app/css/app.css.
BRAND = colors.HexColor("#f26522")
INK = colors.HexColor("#121826")
MUTED = colors.HexColor("#5b6678")
RULE = colors.HexColor("#dfe4ec")
PANEL = colors.HexColor("#f8fafc")


def topics():
    """Reads the guide out of the browser module, without a browser."""
    script = (
        "import('./app/js/help-content.js')"
        ".then(m => console.log(JSON.stringify(m.HELP_TOPICS)))"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "--no-warnings", "-e", script],
        cwd=ROOT, capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit(f"Could not read the guide:\n{result.stderr.strip()}")
    return json.loads(result.stdout)


def styles():
    base = getSampleStyleSheet()
    make = lambda name, **kw: ParagraphStyle(name, parent=base["Normal"], **kw)
    return {
        "cover_title": make("cover_title", fontName="Helvetica-Bold", fontSize=26,
                            leading=31, textColor=INK, spaceAfter=6),
        "cover_sub": make("cover_sub", fontSize=12, leading=17, textColor=MUTED),
        "h1": make("h1", fontName="Helvetica-Bold", fontSize=17, leading=21,
                   textColor=INK, spaceBefore=4, spaceAfter=3),
        "h2": make("h2", fontName="Helvetica-Bold", fontSize=9.5, leading=12,
                   textColor=MUTED, spaceBefore=14, spaceAfter=6),
        "body": make("body", fontSize=10, leading=14.5, textColor=INK,
                     alignment=TA_LEFT, spaceAfter=5),
        "intro": make("intro", fontSize=10.5, leading=15.5, textColor=MUTED,
                      spaceAfter=4),
        "step": make("step", fontSize=10, leading=14.5, textColor=INK,
                     spaceAfter=4),
        "button": make("button", fontName="Helvetica-Bold", fontSize=9.5,
                       leading=13, textColor=INK),
        "what": make("what", fontSize=9.5, leading=13.5, textColor=MUTED),
        "note": make("note", fontSize=9.5, leading=13.5, textColor=MUTED,
                     spaceAfter=4),
        "toc": make("toc", fontSize=10.5, leading=17, textColor=INK),
    }


def rule(width):
    bar = Table([[""]], colWidths=[width], rowHeights=[0.6])
    bar.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), RULE)]))
    return bar


def buttons_table(rows, s, width):
    """Two columns: the button as it appears, and what pressing it does."""
    data = [[Paragraph(name, s["button"]), Paragraph(what, s["what"])] for name, what in rows]
    table = Table(data, colWidths=[width * 0.28, width * 0.72], hAlign="LEFT")
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BACKGROUND", (0, 0), (0, -1), PANEL),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, RULE),
        ("BOX", (0, 0), (-1, -1), 0.5, RULE),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    return table


def numbered(items, s):
    return ListFlowable(
        [ListItem(Paragraph(text, s["step"]), leftIndent=16) for text in items],
        bulletType="1", bulletFontName="Helvetica-Bold", bulletFontSize=10,
        leftIndent=16, bulletColor=BRAND,
    )


def bulleted(items, s):
    return ListFlowable(
        [ListItem(Paragraph(text, s["note"]), leftIndent=14) for text in items],
        bulletType="bullet", bulletColor=BRAND, leftIndent=14, bulletFontSize=8,
    )


def furniture(canvas, doc):
    """The thin brand rule at the top of every page, and the page number."""
    canvas.saveState()
    canvas.setFillColor(BRAND)
    canvas.rect(doc.leftMargin, A4[1] - 16 * mm, doc.width, 1.6, stroke=0, fill=1)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(doc.leftMargin, A4[1] - 13 * mm, "KAM TEAM HRIS — How to use this program")
    canvas.drawRightString(A4[0] - doc.rightMargin, 12 * mm, str(canvas.getPageNumber()))
    canvas.restoreState()


def build():
    s = styles()
    doc = BaseDocTemplate(
        str(OUT), pagesize=A4,
        leftMargin=20 * mm, rightMargin=20 * mm, topMargin=22 * mm, bottomMargin=18 * mm,
        title="How to use KAM TEAM HRIS", author="KAM TEAM",
        subject="User manual for the KAM TEAM Human Resource Information System",
    )
    frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="body")
    doc.addPageTemplates([PageTemplate(id="page", frames=[frame], onPage=furniture)])

    guide = topics()
    story = []

    # ------------------------------ cover ------------------------------
    story += [
        Spacer(1, 40 * mm),
        Paragraph("How to use this program", s["cover_title"]),
        Paragraph("KAM TEAM HRIS — Human Resource Information System", s["cover_sub"]),
        Spacer(1, 8 * mm), rule(doc.width), Spacer(1, 8 * mm),
        Paragraph(
            "A guide to every screen and every button on it. You do not need to read it "
            "in order: find the screen you are on, and read that page. The same guide is "
            "in the program itself — press the <b>?</b> beside your name at the top right "
            "and it opens on the screen you are looking at.",
            s["body"]),
        Spacer(1, 6 * mm),
        Paragraph(
            "You only see the screens your role allows. If something described here is not "
            "on your screen, your role does not have that permission — nothing is broken.",
            s["body"]),
        Spacer(1, 14 * mm),
        Paragraph("Signing in", s["h2"]),
        Paragraph(
            "Open the address your administrator gave you. Type your <b>username</b> — not "
            "your email address — and your HRIS password, then press Sign in. If you were "
            "given a temporary password, the program asks you to choose your own before "
            "letting you work.",
            s["body"]),
        PageBreak(),
    ]

    # ----------------------------- contents -----------------------------
    story += [Paragraph("Contents", s["h1"]), rule(doc.width), Spacer(1, 5 * mm)]
    for number, topic in enumerate(guide, start=1):
        story.append(Paragraph(f"{number}.&nbsp;&nbsp;{topic['title']}", s["toc"]))
    story.append(PageBreak())

    # ------------------------------ topics ------------------------------
    for number, topic in enumerate(guide, start=1):
        story += [
            Paragraph(f"{number}. {topic['title']}", s["h1"]),
            rule(doc.width),
            Spacer(1, 4 * mm),
            Paragraph(topic["intro"], s["intro"]),
        ]
        if topic.get("steps"):
            story += [Paragraph("STEP BY STEP", s["h2"]), numbered(topic["steps"], s)]
        if topic.get("buttons"):
            story += [
                Paragraph("WHAT EACH BUTTON DOES", s["h2"]),
                buttons_table(topic["buttons"], s, doc.width),
            ]
        if topic.get("notes"):
            story += [Paragraph("WORTH KNOWING", s["h2"]), bulleted(topic["notes"], s)]
        if number < len(guide):
            story.append(PageBreak())

    doc.build(story)
    print(f"Wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB, {len(guide)} sections)")


if __name__ == "__main__":
    build()
