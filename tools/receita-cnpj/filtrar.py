"""Estabelecimentos ativos de Assis Chateaubriand (CNPJ, Receita Federal) com atendimento ao público.
Saída: estab.json com nome, endereço, CNAE e palavras-chave (sem coordenadas ainda)."""
import csv, json, glob, sys, re, unicodedata

D = sys.argv[1]
cnae = {r[0]: r[1] for r in csv.reader(open(f'{D}/cnaes.csv', encoding='utf-8'), delimiter=';')}

# atividades com atendimento ao público (prefixo do CNAE → palavras-chave em português)
PUBLICO = [
    ('4711', 'mercado supermercado mercadinho'), ('4712', 'mercado mercearia mercadinho conveniencia'),
    ('4721', 'padaria panificadora confeitaria'), ('4722', 'acougue carne'), ('4723', 'bebidas distribuidora'),
    ('4724', 'hortifruti verdurao frutas'), ('4729', 'loja produtos alimenticios'),
    ('4731', 'posto gasolina combustivel'), ('4732', 'lubrificantes'),
    ('474', 'material de construcao ferragem loja'), ('475', 'loja moveis eletro eletrodomesticos'),
    ('476', 'livraria papelaria loja'), ('4771', 'farmacia drogaria remedio'), ('4772', 'perfumaria cosmeticos'),
    ('4773', 'artigos medicos ortopedicos'), ('4774', 'otica oculos'), ('4781', 'loja roupas moda'),
    ('4782', 'loja calcados sapatos'), ('4783', 'joalheria relojoaria'), ('4789', 'loja'),
    ('4744', 'material de construcao'), ('4751', 'informatica'), ('4752', 'celular telefonia'),
    ('4753', 'eletrodomesticos'), ('4754', 'moveis'), ('4755', 'tecidos armarinho'), ('4756', 'instrumentos musicais'),
    ('4757', 'pecas eletrodomesticos'), ('4759', 'artigos para casa'), ('4761', 'livraria papelaria'),
    ('4762', 'discos'), ('4763', 'brinquedos esporte bicicleta'),
    ('4511', 'concessionaria carros'), ('4512', 'carros'), ('4520', 'mecanica oficina auto'), ('4530', 'autopecas pecas'),
    ('4541', 'motos concessionaria'), ('4542', 'motos'), ('4543', 'mecanica motos oficina'),
    ('5510', 'hotel hospedagem pousada'), ('5590', 'hospedagem pousada'),
    ('5611', 'restaurante lanchonete bar comida'), ('5612', 'lanches comida'), ('5620', 'marmitex comida restaurante'),
    ('1091', 'padaria panificadora confeitaria'), ('1053', 'sorveteria sorvete'),
    ('5310', 'correios agencia'), ('6421', 'banco agencia'), ('6422', 'banco agencia'), ('6423', 'banco'), ('6424', 'cooperativa de credito banco'),
    ('6434', 'agencia de fomento'), ('6911', 'advogado advocacia escritorio'), ('6920', 'contabilidade contador escritorio'),
    ('7500', 'veterinario pet clinica veterinaria'), ('7911', 'agencia de viagens turismo'), ('7711', 'locadora de veiculos'),
    ('8411', 'prefeitura orgao publico'), ('8412', 'orgao publico'), ('8413', 'orgao publico'), ('8421', 'orgao publico'),
    ('8423', 'justica forum'), ('8424', 'policia seguranca'), ('8425', 'defesa civil bombeiros'), ('8430', 'previdencia inss'),
    ('851', 'escola creche educacao infantil'), ('852', 'colegio escola ensino medio'), ('853', 'faculdade ensino superior'),
    ('854', 'escola tecnica curso'), ('855', 'escola'), ('859', 'curso escola idiomas autoescola'),
    ('861', 'hospital pronto atendimento'), ('862', 'clinica laboratorio exames'), ('863', 'clinica consultorio saude'),
    ('864', 'laboratorio exames clinica'), ('865', 'clinica fisioterapia saude'), ('866', 'saude'), ('869', 'saude'),
    ('871', 'casa de repouso asilo'), ('873', 'casa de repouso asilo'),
    ('9311', 'ginasio esporte quadra'), ('9312', 'clube esporte'), ('9313', 'academia ginastica'), ('9319', 'esporte'),
    ('9321', 'parque diversao'), ('9329', 'lazer diversao'), ('9001', 'eventos'), ('9102', 'museu'), ('9101', 'biblioteca'),
    ('9491', 'igreja templo'), ('9493', 'associacao clube'), ('9430', 'associacao'),
    ('951', 'assistencia tecnica conserto'), ('952', 'conserto reparos'),
    ('9601', 'lavanderia'), ('9602', 'salao cabeleireiro barbearia beleza estetica'), ('9603', 'funeraria'),
    ('9609', 'servicos'),
]
def tags_for(code):
    best = None
    for pre, t in PUBLICO:
        if code.startswith(pre) and (best is None or len(pre) > len(best[0])):
            best = (pre, t)
    return best[1] if best else None

SMALL = {'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'a', 'o'}
SIGLAS = {'ltda', 'me', 'epp', 'eireli', 'sa', 's/a', 'cia'}
def title(s):
    out = []
    for i, w in enumerate(s.lower().split()):
        if w in SIGLAS: continue
        if len(w) <= 3 and re.fullmatch(r'[a-z]+', w) and w not in SMALL and not re.search(r'[aeiou]', w):
            out.append(w.upper()); continue            # siglas sem vogal (CVC, BB…)
        out.append(w if (i and w in SMALL) else w[:1].upper() + w[1:])
    txt = ' '.join(acentua(w) for w in out)
    txt = re.sub(r'Xv', 'XV', txt)
    return re.sub(r'[\s&,-]+$', '', txt).strip(' -.')

ACENTOS = {w.split(':')[0]: w.split(':')[1] for w in """saude:saúde construcao:construção construcoes:construções farmacia:farmácia farmacias:farmácias confeccoes:confecções confeccao:confecção
deposito:depósito associacao:associação sao:são producao:produção producoes:produções clinica:clínica clinicas:clínicas medica:médica medico:médico medicos:médicos
eletricos:elétricos eletrica:elétrica eletrico:elétrico veiculos:veículos pecas:peças comercio:comércio servicos:serviços servico:serviço oculos:óculos otica:ótica
acougue:açougue cafe:café calcados:calçados moveis:móveis eletrodomesticos:eletrodomésticos odontologica:odontológica estetica:estética academia:academia
educacao:educação informatica:informática agropecuaria:agropecuária mecanica:mecânica automoveis:automóveis papelaria:papelaria cosmeticos:cosméticos
pao:pão lanchonete:lanchonete sorveteria:sorveteria panificadora:panificadora distribuidora:distribuidora fisioterapia:fisioterapia
paroquia:paróquia igreja:igreja evangelica:evangélica crista:cristã catolica:católica assembleia:assembleia deus:deus
municipal:municipal secretaria:secretaria publico:público publica:pública camara:câmara forum:fórum policia:polícia
escritorio:escritório advocacia:advocacia contabil:contábil contabilidade:contabilidade imoveis:imóveis tecnica:técnica
veterinaria:veterinária veterinario:veterinário saude:saúde laboratorio:laboratório analises:análises diagnostico:diagnóstico
utilidades:utilidades presentes:presentes material:material materiais:materiais agricola:agrícola agricolas:agrícolas
joao:joão jose:josé antonio:antônio maria:maria conceicao:conceição""".split()}
def acentua(w):
    k = w.lower(); v = ACENTOS.get(k)
    if not v: return w
    return v[:1].upper() + v[1:] if w[:1].isupper() else v
def norm(s):
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFD', s).encode('ascii', 'ignore').decode().lower()).strip()

src = json.load(open(f'{D}/assis_receita.json', encoding='utf-8'))
emp = src['empresas']
# nome pela razão social só para pessoa jurídica: empresário individual / MEI (2135) e EIRELI (2305, 2313)
# usam o nome da própria pessoa, muitas vezes com endereço de casa (LGPD) — esses só entram com nome fantasia
PESSOA_FISICA = {'2135', '2305', '2313'}
rows, vistos, por_razao = [], 0, 0
for r in src['estabelecimentos']:
    vistos += 1
    fantasia, situacao, cnae_p = r[4].strip(), r[5], r[11]
    if situacao != '02': continue                               # só ATIVA
    t = tags_for(cnae_p)
    if not t: continue
    nome = fantasia if len(fantasia) >= 3 and not re.fullmatch(r'[\d\s./-]+', fantasia) else ''
    if not nome:
        e = emp.get(r[0])
        if not e or e['natureza'] in PESSOA_FISICA: continue
        nome = re.sub(r'^\d{2}\.?\d{3}\.?\d{3}\s*', '', e['razao']).strip()      # tira CNPJ no início
        if len(nome) < 3: continue
        por_razao += 1
    rows.append({
        'cnpj': r[0] + r[1] + r[2], 'nome': title(nome), 'cnae': cnae_p, 'atividade': cnae.get(cnae_p, ''),
        'tags': t, 'tipo_log': r[13].strip(), 'logradouro': title(r[14].strip()), 'numero': r[15].strip(),
        'bairro': title(r[17].strip()), 'cep': r[18].strip(), 'inicio': r[10],
    })
json.dump(rows, open(f'{D}/estab.json', 'w', encoding='utf-8'), ensure_ascii=False)
print('estabelecimentos do município:', vistos, '| ativos de atendimento ao público com nome:', len(rows), '(pela razão social:', por_razao, ')')
