"""Breaks the vault's source in one place at a time, assembles it with geas, and writes Vault/MutantCode.lean.
Usage: mutants.py <wallet repo> <geas v0.3.3>"""
import pathlib, subprocess, sys, tempfile
src = (pathlib.Path(sys.argv[1]) / 'contracts/vault.geas').read_text()
root = pathlib.Path(__file__).resolve().parent.parent
def asm(text):
    with tempfile.TemporaryDirectory() as d:
        p = pathlib.Path(d) / 'vault.geas'; p.write_text(text)
        return bytes.fromhex(subprocess.run([str(pathlib.Path(sys.argv[2]).resolve()), '-no-nl', '-no-stackcheck', 'vault.geas'], cwd=d, capture_output=True, text=True, check=True).stdout.strip())
M = [
 ('oneKey', 'one key is enough', '\tpush 1\n\tlt  ', '\tpush 0\n\tlt  '),
 ('slotTwice', 'slot 1 is counted twice, slot 2 never', '%stored_signed(2)\n\tadd', '%stored_signed(1)\n\tadd'),
 ('anyFrame', 'any frame of the protocol approves, not only VERIFY', '\tpush 1                  ; VERIFY\n\teq\n\tjumpi @verify', '\tpop\n\tpush 1\n\tjumpi @verify'),
 ('otherVerifier', 'another verifier is asked', '0x81a3 ', '0x81a1 '),
 ('anybody', 'anybody may write a key, not only the account itself', '\tcaller\n\taddress\n\teq\n\tjumpi @replace', '\tpush 1\n\tjumpi @replace'),
 ('unsigned', 'the new key need not sign', '\t%signed()\n\tiszero\n\tjumpi @fail', '\t%signed()\n\tpop'),
 ('duplicate', 'the new key is not compared with slot 1', '\t%not_stored(1)\n', ''),
 ('fourthSlot', 'slot 3 is allowed', '\tpush 2\n\tpush 0\n\tcalldataload\n\tpush 248', '\tpush 3\n\tpush 0\n\tcalldataload\n\tpush 248'),
 ('anyLength', 'data of any length is taken', '\tpush 41\n\txor\n\tjumpi @fail', '\tpop'),
 ('wrongWord', 'the end of the key goes two slots too far', '\tpush 1\n\tadd\n\tsstore', '\tpush 5\n\tadd\n\tsstore'),
 ('door', 'a stranger can make the account DELEGATECALL', '\tjumpi @replace\n\tstop', '\tjumpi @replace\n\tpush 0\n\tpush 0\n\tpush 0\n\tpush 0\n\tcaller\n\tpush 0xffff\n\tdelegatecall\n\tstop'),
 ('allThree', 'all three keys are needed: a lost key locks the account', '\tpush 1\n\tlt  ', '\tpush 2\n\tlt  '),
]
good = asm(src)
code = (root / 'Vault/Code.lean').read_text()
assert ', '.join(f'0x{b:02x}' for b in good) == ' '.join(code[code.index('[') + 1:code.index(']')].split()), 'the source does not assemble to Vault/Code.lean'
out = 'import Vault.Evm\n/- Made by scripts/mutants.py: the vault broken on purpose, one place at a time. Do not edit. -/\nnamespace Vault.Mutant\n'
for name, what, a, b in M:
    assert src.count(a) == 1, (name, src.count(a))
    m = asm(src.replace(a, b)); assert m != good
    out += f'\n/-- {what} -/\ndef {name} : Bytes := [\n' + ',\n'.join('  ' + ', '.join(f'0x{x:02x}' for x in m[i:i + 16]) for i in range(0, len(m), 16)) + ']\n'
(root / 'Vault/MutantCode.lean').write_text(out + '\nend Vault.Mutant\n')
print(len(M), 'mutants; the source assembles to the proved bytes')
