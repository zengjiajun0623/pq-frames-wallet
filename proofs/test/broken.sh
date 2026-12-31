#!/usr/bin/env bash
# After test/run.sh with the same SEED: puts each broken contract into the model and counts how often the client disagrees. Each has to show.
set -euo pipefail
cd "$(dirname "$0")/.."
o=.lake/compare-${SEED:-1}
python3 - "$o" <<'P'
import pathlib, re, sys
o = pathlib.Path(sys.argv[1]); cases = (o / 'cases.txt').read_text()
codes = lambda f: {m[1]: ''.join(re.findall(r'0x([0-9a-f]{2})', m[2])) for m in re.finditer(r'def (\w+) : Bytes := \[(.*?)\]', pathlib.Path(f).read_text(), re.S)}
real = codes('Vault/Code.lean')['code']
for name, code in codes('Vault/MutantCode.lean').items(): (o / f'broken-{name}.txt').write_text(cases.replace(real, code))
P
for f in "$o"/broken-*.txt; do
  .lake/build/bin/replay "$f" > "$o/out.txt"
  echo "$(basename "$f" .txt): $(python3 test/diff.py "$o/cases.txt" "$o/out.txt" | tail -1)"
done
rm "$o"/broken-*.txt "$o/out.txt"
