"""Writes Vault/Code.lean from the wallet's build (vault/code.ts), or with --check fails if they differ.
Usage: code.py [--check] [wallet repo, default: the folder above this one]"""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if a != '--check']; repo = pathlib.Path(args[0]) if args else root.parent
# The whole file has to be these three lines: a search in it could be fooled by a comment or another spelling of a name.
m = re.fullmatch(r"/\*\* Made by contracts/build\.sh from contracts/\*\.geas\. Do not edit\. \*/\n"
                 r"export const RUNTIME = '0x([0-9a-f]+)';\nexport const CREATION = '0x([0-9a-f]+)';\n",
                 (repo / 'vault/code.ts').read_bytes().replace(b'\r\n', b'\n').decode())
if not m: sys.exit('vault/code.ts holds something else than its comment and the two lines')
code, creation = map(bytes.fromhex, m.groups())
if creation[28:] != code: sys.exit('the creation code does not end in the deployed code')
rows = [', '.join(f'0x{b:02x}' for b in code[i:i + 16]) for i in range(0, len(code), 16)]
text = ('import Vault.Evm\n/- Made by scripts/code.py from vault/code.ts of the wallet. Do not edit. -/\nnamespace Vault\n\n'
        f'/-- The deployed code of the vault: {len(code)} bytes. -/\ndef code : Bytes := [\n  ' + ',\n  '.join(rows) + ']\n\n'
        '/-- What the wallet puts in front of it to deploy it: 28 bytes. -/\ndef creationHead : Bytes := [\n  '
        + ',\n  '.join(', '.join(f'0x{b:02x}' for b in creation[:28][i:i + 16]) for i in range(0, 28, 16)) + ']\n\nend Vault\n')
out = root / 'Vault/Code.lean'
if '--check' in sys.argv:
    sys.exit(0 if out.read_text() == text else 'Vault/Code.lean is not the code the wallet deploys')
out.write_text(text)
