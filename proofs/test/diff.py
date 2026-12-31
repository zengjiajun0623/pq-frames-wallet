"""Compares the chain's answers (test/compare.ts) with the model's (Replay.lean). Usage: diff.py cases.txt model.txt"""
import sys, collections
def blocks(path):
    b = []
    for l in open(path):
        l = l.rstrip('\n')
        if l == 'E': yield b; b = []
        else: b.append(l)
chain, model = list(blocks(sys.argv[1])), list(blocks(sys.argv[2]))
assert len(chain) == len(model), (len(chain), len(model))
count, bad = collections.Counter(), 0
for c, m in zip(chain, model):
    head = c[0].split()
    assert head[1] == m[0].split()[1]
    r = next(l for l in c if l.startswith('R '))
    want = [' '.join(r.split()[:2]) if 'refused' in r else r] + sorted(l for l in c if l.startswith('S '))
    got = [m[1]] + sorted(m[2:])
    norm = lambda ls: [ls[0]] + sorted(f'S {int(l.split()[1], 16):x} {l.split()[2]}' for l in ls[1:])
    if norm(want) != norm(got):
        bad += 1
        if bad <= 5: print('DIFFERENT', head[:3], '\n chain', norm(want), r, '\n model', norm(got))
    # nothing was written outside the accounts and slots that were compared
    seen = {(int(l.split()[1], 16), kv.split('=')[0]) for l in c if l[0] in 'SA' for kv in l.split()[-1].split(',')}
    for l in c:
        if l.startswith('W ') and l != 'W -':
            for x in l[2:].split(','):
                a, k = x.split(':')
                if (int(a, 16), k) not in seen: bad += 1; print('a write that was not compared', head[:3], x)
    kind = head[2]
    count[kind + ' tx'] += 1
    count[kind + (' refused' if 'refused' in r else ' accepted')] += 1
    if 'refused' not in r:
        s = r.split()[-1]
        count[kind + ' calls that succeed'] += s.count('1'); count[kind + ' calls that fail'] += s.count('0')
        before = {l.split()[1]: l.split()[-1] for l in c if l.startswith('A ')}
        after = {l.split()[1]: l.split()[-1] for l in c if l.startswith('S ')}
        srt = lambda x: sorted(x.split(','))
        count[kind + ' accounts whose storage changed'] += sum(srt(before[a]) != srt(after[a]) for a in after)
for k, v in sorted(count.items()): print(f'{v:6} {k}')
print(f'{len(chain)} transactions, {bad} differences')
sys.exit(bad > 0)
