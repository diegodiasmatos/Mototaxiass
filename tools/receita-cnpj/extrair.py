"""Lê os zips da Receita (com suporte a zip64), guarda só Assis Chateaubriand (município 7953)
e as empresas desses CNPJs. uso: python3 -I extrair.py <pasta>"""
import zipfile, io, csv, sys, glob, json
D = sys.argv[1]
def linhas(zpath):
    with zipfile.ZipFile(zpath) as z:
        name = z.namelist()[0]
        with z.open(name) as fh:
            for raw in io.TextIOWrapper(fh, encoding='latin-1', newline=''):
                yield raw.replace('\x00', '')
est, basicos = [], set()
for z in sorted(glob.glob(f'{D}/v2/Estabelecimentos*.zip')):
    n = 0
    for ln in linhas(z):
        if '"PR";"7953";' not in ln: continue
        r = next(csv.reader([ln], delimiter=';'))
        if len(r) >= 21 and r[19] == 'PR' and r[20] == '7953':
            est.append(r); basicos.add(r[0]); n += 1
    print(z.split('/')[-1], n, flush=True)
emp = {}
for z in sorted(glob.glob(f'{D}/v2/Empresas*.zip')):
    n = 0
    for ln in linhas(z):
        b = ln[1:9]
        if b in basicos:
            r = next(csv.reader([ln], delimiter=';'))
            emp[r[0]] = {'razao': r[1], 'natureza': r[2]}; n += 1
    print(z.split('/')[-1], n, flush=True)
json.dump({'estabelecimentos': est, 'empresas': emp}, open(f'{D}/assis_receita.json', 'w', encoding='utf-8'), ensure_ascii=False)
print('estabelecimentos', len(est), 'empresas', len(emp))
