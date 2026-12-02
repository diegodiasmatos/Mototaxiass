# Lojas e empresas pelo nome — lote da Receita Federal (CNPJ, dados abertos)

Gera `seed/locais-lote-NN-receita.csv`, importado sozinho no app publicado (uma vez por arquivo).

Fonte: Cadastro Nacional da Pessoa Jurídica, **dados abertos** da Receita Federal (atualizado todo mês),
https://arquivos.receitafederal.gov.br — pasta pública `dados_abertos_cnpj` (WebDAV `public.php/webdav/AAAA-MM/`).

## Regras (o que entra)

- Município **7953** (código da Receita para Assis Chateaubriand) e situação cadastral **ATIVA**.
- Só atividades com **atendimento ao público** (comércio, alimentação, saúde, escolas, bancos, serviços,
  igrejas, órgãos públicos…; lista de CNAE em `filtrar.py`).
- Nome: **nome fantasia**; sem ele, a razão social — **só de pessoa jurídica**. Empresário individual/MEI e
  EIRELI sem nome fantasia ficam de fora (o nome seria o da própria pessoa, muitas vezes com endereço de casa).
- Posição: **logradouro + número** procurados na base do próprio app (números de casa do IBGE/CNEFE 2022).
  Número exato ou interpolado na mesma rua; sem número ou rua que não bate: **fica de fora** (nada inventado).
- Cada local leva a fonte: "situação ATIVA, **não conferido no local**". Estar ativo na Receita não garante que
  a loja está aberta naquele endereço.

## Refazer (mês novo)

```
./baixar.sh <pasta>                 # baixa Estabelecimentos0-9 e Empresas0-9 (~7 GB) e confere os zips
python3 -I extrair.py <pasta>       # guarda só Assis (zip64, sem depender do grep)
python3 -I filtrar.py <pasta>       # regras acima → estab.json
GEO_OFFLINE=1 DATA_DIR=<pasta-db> node geocodificar.ts estab.json <banco-com-a-base>.db saida.csv rel.json
```

Troque o mês em `baixar.sh` e salve como um arquivo novo em `seed/` (o importador cadastra só o que for novo e
marca possíveis duplicatas sem gravar).

## Lote 02 (dados de 2026-11)

13.781 estabelecimentos no município → 1.249 ativos de atendimento ao público com nome → **932 com posição**
(654 número exato, 288 interpolado; 158 sem número, 132 rua não encontrada, 17 número fora da rua) →
**869 novos** no app (16 já existiam, 47 possíveis duplicatas não gravadas).

Em 02/12/2026 os locais com posição **estimada** (número interpolado na rua) foram retirados a pedido do
responsável, por reclamações de localização errada: o lote passou a ter só número exato do IBGE (647 linhas)
e `seed/remover-lote-02-posicao-estimada.csv` retira os 285 do banco publicado (uma vez, com cópia antes).
O `geocodificar.ts` deve gerar só `exato` nos próximos lotes.
