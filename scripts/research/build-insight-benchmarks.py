"""Build Insight's annual benchmark snapshot from saved NYU Stern HTML.

Input URL: https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html
Usage: python3 scripts/research/build-insight-benchmarks.py /path/to/histretSP.html
No API keys, provider calls, or estimated returns. Refresh dates require review.
"""
import csv
import json
import sys
from html.parser import HTMLParser
from pathlib import Path

class TableParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows, self.row, self.cell = [], [], None
    def handle_starttag(self, tag, attrs):
        if tag == 'tr': self.row = []
        if tag in ('td', 'th'): self.cell = ''
    def handle_data(self, value):
        if self.cell is not None: self.cell += value
    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell is not None:
            self.row.append(' '.join(self.cell.split()))
            self.cell = None
        if tag == 'tr' and self.row: self.rows.append(self.row)

parser = TableParser()
parser.feed(Path(sys.argv[1]).read_text())
header = next(row for row in parser.rows if row[0] == 'Year')
assert 'S&P 500' in header[1] and 'Small cap' in header[2] and 'Gold' in header[7], 'Source schema changed'
rows = [row for row in parser.rows if row[0].isdigit() and 1972 <= int(row[0]) <= 2025]
data = [dict(year=int(row[0]), largeEquity=float(row[1].strip('%')) / 100,
             smallEquity=float(row[2].strip('%')) / 100, gold=float(row[7].strip('%')) / 100) for row in rows]
assert [row['year'] for row in data] == list(range(1972, 2026)), 'Missing or duplicate years'
root = Path(__file__).resolve().parents[2]
with (root / 'docs/research/data/nyu-annual-benchmarks-1972-2025.csv').open('w') as output:
    writer = csv.DictWriter(output, fieldnames=data[0].keys())
    writer.writeheader()
    writer.writerows(data)
(root / 'apps/wallet/src/feat/chain/utils/annualBenchmarks.ts').write_text(
    '// NYU Stern / Aswath Damodaran, annual USD returns, fetched 2026-12-15.\n'
    '// Source and reproducibility: docs/research/horizon-dependent-returns.md.\n'
    'export const ANNUAL_BENCHMARKS = ' + json.dumps(data, indent=2) + ' as const;\n')
print(f'Generated {len(data)} annual observations per benchmark')
