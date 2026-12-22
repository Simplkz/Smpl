"""Builds the lawyer's package as one Word file and one HTML file (for printing to PDF).

Usage: python tools/lawyer-package/build.py <output directory>
Sources: docs/gate0/LAWYER_PACKAGE.md, PILOT_RULES.md, CONSENTS.md and section 5 of docs/PRIVACY_AND_COMPLIANCE.md.
Standard library only. The build stops if a source holds a 12-digit number (an IIN or a BIN).
"""
import html
import re
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

root = Path(__file__).resolve().parents[2]
out = Path(sys.argv[1])
name = 'Offerme-dlya-yurista'


def read(path):
    return (root / path).read_text(encoding='utf-8-sig').replace('\r\n', '\n')


def appendix(title, text):
    """The source's own title becomes the appendix heading; its other headings go one level down."""
    body = re.sub(r'\A# [^\n]*\n', '', text)
    fence, lines = False, []
    for line in body.split('\n'):
        if line.startswith('```'):
            fence = not fence
        lines.append('#' + line if not fence and re.match(r'#{1,4} ', line) else line)
    return f'\n# {title}\n' + '\n'.join(lines)


privacy = read('docs/PRIVACY_AND_COMPLIANCE.md')
banned = re.search(r'\n## 5\. [^\n]*\n(.*?)\n## 6\. ', privacy, re.S).group(1)
source = (read('docs/gate0/LAWYER_PACKAGE.md')
          + appendix('Приложение 1. Правила ручного пилота (черновик)', read('docs/gate0/PILOT_RULES.md'))
          + appendix('Приложение 2. Уведомление и согласия ручного пилота (черновик)', read('docs/gate0/CONSENTS.md'))
          + '\n# Приложение 3. Запрещённые категории ручного пилота (черновик)\n' + banned + '\n')
if re.search(r'(?<!\d)\d{12}(?!\d)', source):
    sys.exit('A 12-digit number in the sources: an IIN or a BIN must not get into the package')


def parse(text):
    blocks, para, lines, i = [], [], text.split('\n'), 0

    def flush():
        if para:
            blocks.append(('p', ' '.join(para)))
            para.clear()
    while i < len(lines):
        line = lines[i]
        if line.startswith('```'):
            flush()
            i += 1
            code = []
            while not lines[i].startswith('```'):
                code.append(lines[i])
                i += 1
            blocks.append(('code', code))
        elif m := re.match(r'(#{1,5}) (.*)', line):
            flush()
            blocks.append(('h', len(m[1]), m[2]))
        elif line.startswith('|'):
            flush()
            rows = []
            while i < len(lines) and lines[i].startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            blocks.append(('table', [r for r in rows if not all(re.fullmatch(r':?-+:?', c) for c in r)]))
            continue
        elif m := re.match(r'\s*(?:-|(\d+)\.) (.*)', line):
            flush()
            blocks.append(('li', f'{m[1]}.' if m[1] else '•', m[2]))
        elif line.startswith('>'):
            flush()
            blocks.append(('quote', line[1:].strip()))
        elif line.strip() in ('', '---'):
            flush()
        else:
            para.append(line.strip())
        i += 1
    flush()
    return blocks


def spans(text):
    """[(text, bold, address)]: bold, code marks and links; links to project files stay as plain text."""
    result = []
    for n, part in enumerate(re.split(r'\*\*(.+?)\*\*', text)):
        pos = 0
        for m in re.finditer(r'\[([^\]]+)\]\(([^)]+)\)', part):
            result.append((part[pos:m.start()], n % 2 == 1, None))
            result.append((m[1], n % 2 == 1, m[2] if m[2].startswith('https://') else None))
            pos = m.end()
        result.append((part[pos:], n % 2 == 1, None))
    return [(t.replace('`', ''), b, a) for t, b, a in result if t]


blocks = parse(source)
links = []


def run(text, bold, size=None):
    props = ('<w:b/>' if bold else '') + (f'<w:sz w:val="{size}"/>' if size else '')
    return f'<w:r>{f"<w:rPr>{props}</w:rPr>" if props else ""}<w:t xml:space="preserve">{escape(text)}</w:t></w:r>'


def runs(text, bold=False, size=None):
    xml = ''
    for t, b, address in spans(text):
        if address:
            links.append(address)
            xml += (f'<w:hyperlink r:id="link{len(links)}"><w:r><w:rPr><w:color w:val="1D4ED8"/>'
                    + (f'<w:sz w:val="{size}"/>' if size else '')
                    + f'<w:u w:val="single"/></w:rPr><w:t xml:space="preserve">{escape(t)}</w:t></w:r></w:hyperlink>')
        else:
            xml += run(t, b or bold, size)
    return xml


def par(content, props=''):
    return f'<w:p>{f"<w:pPr>{props}</w:pPr>" if props else ""}{content}</w:p>'


widths = {2: [35, 65], 3: [30, 30, 40], 4: [20, 25, 25, 30], 5: [26, 18, 16, 23, 17]}
page = 9638
body, first = '', True
for b in blocks:
    if b[0] == 'h':
        level = min(b[1], 4)
        body += par(runs(b[2]), f'<w:pStyle w:val="Heading{level}"/>'
                    + ('<w:pageBreakBefore/>' if level == 1 and not first else ''))
        first = False
    elif b[0] == 'p':
        body += par(runs(b[1]))
    elif b[0] == 'quote':
        body += par(runs(b[1]), '<w:pStyle w:val="Note"/>')
    elif b[0] == 'li':
        body += par(run(b[1], False) + '<w:r><w:tab/></w:r>' + runs(b[2]), '<w:pStyle w:val="Item"/>')
    elif b[0] == 'code':
        for line in b[1]:
            body += par(runs(line) if line else '', '<w:pStyle w:val="Sample"/>')
    else:
        share = [page * w // 100 for w in widths[len(b[1][0])]]
        body += ('<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="' + str(sum(share)) + '" w:type="dxa"/>'
                 '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>'
                 + ''.join(f'<w:gridCol w:w="{w}"/>' for w in share) + '</w:tblGrid>')
        for n, row in enumerate(b[1]):
            if len(row) != len(share):
                sys.exit(f'A table row has {len(row)} cells instead of {len(share)}: {row[0]}')
            body += '<w:tr><w:trPr><w:cantSplit/>' + ('<w:tblHeader/>' if n == 0 else '') + '</w:trPr>'
            for w, cell in zip(share, row):
                body += (f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/>'
                         + ('<w:shd w:val="clear" w:color="auto" w:fill="E8EDF7"/>' if n == 0 else '') + '</w:tcPr>'
                         + par(runs(cell, n == 0, 19), '<w:spacing w:before="40" w:after="40"/>') + '</w:tc>')
            body += '</w:tr>'
        body += '</w:tbl>' + par('')

ns = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')
head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
document = (f'{head}<w:document {ns}><w:body>{body}<w:sectPr><w:footerReference w:type="default" r:id="footer"/>'
            '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" '
            'w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>')


def style(sid, title, ppr, rpr='', kind='paragraph', extra=''):
    based = '<w:basedOn w:val="Normal"/>' if sid != 'Normal' and kind == 'paragraph' else ''
    default = ' w:default="1"' if sid == 'Normal' else ''
    return (f'<w:style w:type="{kind}"{default} w:styleId="{sid}"><w:name w:val="{title}"/>{based}'
            + (f'<w:pPr>{ppr}</w:pPr>' if ppr else '') + (f'<w:rPr>{rpr}</w:rPr>' if rpr else '') + extra + '</w:style>')


border = ''.join(f'<w:{s} w:val="single" w:sz="4" w:space="0" w:color="A9B4C8"/>'
                 for s in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
styles = (f'{head}<w:styles {ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" '
          'w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="21"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault></w:docDefaults>'
          + style('Normal', 'Normal', '<w:spacing w:after="110" w:line="269" w:lineRule="auto"/>')
          + ''.join(style(f'Heading{n}', f'heading {n}', f'<w:keepNext/><w:spacing w:before="{before}" w:after="110"/>'
                          f'<w:outlineLvl w:val="{n - 1}"/>', f'<w:b/><w:color w:val="1E2A4A"/><w:sz w:val="{size}"/>')
                    for n, before, size in ((1, 0, 36), (2, 320, 28), (3, 240, 24), (4, 180, 21)))
          + style('Item', 'Item', '<w:tabs><w:tab w:val="left" w:pos="425"/></w:tabs><w:spacing w:after="60"/>'
                  '<w:ind w:left="425" w:hanging="425"/>')
          + style('Note', 'Note', '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="A9B4C8"/></w:pBdr>'
                  '<w:ind w:left="227"/>', '<w:color w:val="44506A"/>')
          + style('Sample', 'Sample', '<w:shd w:val="clear" w:color="auto" w:fill="F4F6FA"/><w:spacing w:after="0"/>'
                  '<w:ind w:left="227"/>', '<w:sz w:val="19"/>')
          + style('Grid', 'Grid', '', kind='table', extra=f'<w:tblPr><w:tblBorders>{border}</w:tblBorders><w:tblCellMar>'
                  '<w:left w:w="85" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar></w:tblPr>')
          + '</w:styles>')
footer = (f'{head}<w:ftr {ns}>' + par(run('Offerme, материалы для юриста, 22.12.2026. Стр. ', False, 17)
          + '<w:r><w:rPr><w:sz w:val="17"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="17"/></w:rPr>'
          '<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:sz w:val="17"/></w:rPr>'
          '<w:fldChar w:fldCharType="end"/></w:r>') + '</w:ftr>')
office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
kind = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
parts = {
    '[Content_Types].xml': f'{head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    f'<Override PartName="/word/document.xml" ContentType="{kind}.document.main+xml"/>'
    f'<Override PartName="/word/styles.xml" ContentType="{kind}.styles+xml"/>'
    f'<Override PartName="/word/footer1.xml" ContentType="{kind}.footer+xml"/></Types>',
    '_rels/.rels': f'{head}<Relationships xmlns="{rels}"><Relationship Id="doc" Type="{office}/officeDocument" '
    'Target="word/document.xml"/></Relationships>',
    'word/document.xml': document, 'word/styles.xml': styles, 'word/footer1.xml': footer,
    'word/_rels/document.xml.rels': f'{head}<Relationships xmlns="{rels}">'
    f'<Relationship Id="styles" Type="{office}/styles" Target="styles.xml"/>'
    f'<Relationship Id="footer" Type="{office}/footer" Target="footer1.xml"/>'
    + ''.join(f'<Relationship Id="link{n}" Type="{office}/hyperlink" Target="{escape(a)}" TargetMode="External"/>'
              for n, a in enumerate(links, 1)) + '</Relationships>',
}
out.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out / f'{name}.docx', 'w', zipfile.ZIP_DEFLATED) as z:
    for path, xml in parts.items():
        z.writestr(path, xml)


def inline(text):
    result = ''
    for t, b, a in spans(text):
        t = html.escape(t)
        t = f'<a href="{html.escape(a)}">{t}</a>' if a else t
        result += f'<b>{t}</b>' if b else t
    return result


page_html = ''
for b in blocks:
    if b[0] == 'h':
        page_html += f'<h{b[1]}>{inline(b[2])}</h{b[1]}>'
    elif b[0] == 'p':
        page_html += f'<p>{inline(b[1])}</p>'
    elif b[0] == 'quote':
        page_html += f'<blockquote>{inline(b[1])}</blockquote>'
    elif b[0] == 'li':
        page_html += f'<div class="li"><span>{b[1]}</span><span>{inline(b[2])}</span></div>'
    elif b[0] == 'code':
        page_html += '<div class="code">' + '<br>'.join(inline(x) for x in b[1]) + '</div>'
    else:
        cols = ''.join(f'<col style="width:{w}%">' for w in widths[len(b[1][0])])
        page_html += f'<table><colgroup>{cols}</colgroup>' + ''.join(
            '<tr>' + ''.join(f'<{"th" if n == 0 else "td"}>{inline(c)}</{"th" if n == 0 else "td"}>' for c in row) + '</tr>'
            for n, row in enumerate(b[1])) + '</table>'
css = '''@page{size:A4;margin:18mm}body{font:10.5pt/1.4 Arial,sans-serif;color:#111}h1{font-size:18pt;break-before:page}
h1:first-of-type{break-before:auto}h2{font-size:14pt;margin:18pt 0 6pt}h3{font-size:12pt}h4{font-size:10.5pt}
h1,h2,h3,h4{color:#1e2a4a;break-after:avoid}p{margin:0 0 6pt}.li{display:flex;gap:6pt;margin:0 0 3pt}
.li span:first-child{flex:0 0 16pt}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:9.5pt;margin:0 0 10pt}
th,td{border:1px solid #a9b4c8;padding:3pt 4pt;text-align:left;vertical-align:top;overflow-wrap:break-word}th{background:#e8edf7}
tr{break-inside:avoid}blockquote{margin:0 0 6pt;padding-left:8pt;border-left:3px solid #a9b4c8;color:#44506a}
.code{background:#f4f6fa;padding:6pt;font-size:9.5pt;margin:0 0 8pt}'''
(out / f'{name}.html').write_text(f'<!doctype html><html lang="ru"><meta charset="utf-8"><title>Offerme: материалы для юриста'
                                  f'</title><style>{css}</style><body>{page_html}</body></html>', encoding='utf-8')
print(f'{len(blocks)} blocks, {len(links)} links -> {out / name}.docx and .html')
