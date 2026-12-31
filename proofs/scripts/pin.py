"""Writes the sha256 of every file that check.sh uses into check.sh. Run it after an intended change, and read the change first."""
import hashlib, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
names = ['scripts/code.py', 'lakefile.toml', 'lake-manifest.json', 'lean-toolchain', 'Vault.lean'] + sorted(f'Vault/{p.name}' for p in (root / 'Vault').glob('*.lean'))
pins = ''.join(f'{hashlib.sha256((root / n).read_bytes()).hexdigest()}  {n}\n' for n in names)
text = (root / 'check.sh').read_text()
head, rest = text.split("<<'PINS'", 1)
first, rest = rest.split('\n', 1)
(root / 'check.sh').write_text(f"{head}<<'PINS'{first}\n{pins}PINS\n" + rest.split('PINS\n', 1)[1])
