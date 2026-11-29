# Base de endereços × CTMGEO (SIGWeb de Assis Chateaubriand)

Situação em 29/11/2026. Nenhum dado do CTMGEO foi importado e a base do VAIRO não foi alterada.

## O que foi consultado

O acesso foi o de uma pessoa comum: duas aberturas do mapa público, `https://assis.ctmgeo.com.br/mapa/`, sem login e sem acionar ferramentas, e a leitura dos termos de uso.

| Item | O que se viu |
|---|---|
| Sistema | SIGWeb da CTMGEO Soluções em Geotecnologias Ltda. (Cascavel-PR), "Município de Assis Chateaubriand" |
| Conteúdo | Cadastro Imobiliário: lote com inscrição, utilização, área e testada. Camadas de bairros, lotes, rótulos de lotes, perímetro urbano, ortofoto 2022, postes, árvores, jazigos e lotes rurais |
| Consulta | Clique num lote do mapa ("Selecione um lote no mapa"), um por vez |
| Proteções | reCAPTCHA Enterprise na página; `noindex,nofollow`; área com login ("Acessar sua conta") |
| Servidor de mapas | GeoServer em `mapasv3.ctmgeo.com.br`, usado pelo próprio site para desenhar as camadas como imagens (WMS) |
| Exportação ou API pública | Nenhuma oferecida ao cidadão |

### Termos de uso

Fonte: https://www.ctmgeo.com.br/empresa/software/termos_uso

- A CTMGEO é titular da propriedade intelectual do software e dos "banco[s] de dados" da plataforma.
- O uso é "pessoal, individual e intransferível".
- É "vedado qualquer uso não autorizado, comercial ou não-comercial".
- Os termos não citam API, WMS/WFS nem exportação, e não explicam como pedir autorização.

## Por que não houve extração

O VAIRO é um uso comercial, os termos vedam o uso não autorizado e o site é protegido por CAPTCHA e marcado para não ser indexado. Por isso **não** houve:

- consulta lote a lote em série;
- consultas ao GeoServer fora da tela do mapa (WFS, GetFeatureInfo em massa);
- cópia de nomes de ruas, bairros ou números a partir do mapa.

Ler o mapa à mão para cada endereço também esbarraria na mesma vedação. A única via segura é a autorização formal, descrita abaixo.

## Base atual do VAIRO (sem mudança)

| Camada | Quantidade | Fonte |
|---|---|---|
| Números de imóveis com posição | 11.679 | IBGE, CNEFE 2022 |
| Ruas | 462 | IBGE, CNEFE 2022 |
| Bairros | 34 | IBGE, CNEFE 2022 |
| Locais (empresas, saúde, referências) | 60 | CNES/DATASUS e outras fontes públicas, situação "pronto" |

Limitações conhecidas:

- O CNEFE é de 2022. Loteamentos abertos depois disso e números novos podem faltar.
- Os 60 locais estão longe de cobrir o comércio da cidade.
- **Não há prova de cobertura completa**, nem de ruas nem de números.

Quando o endereço digitado não está na base, a busca recorre ao Google ou ao Mapbox, dentro do teto mensal. A busca no OpenStreetMap só roda quando a pessoa pede.

## Caminho para usar os dados com permissão

Os dados cadastrais são do Município. A CTMGEO opera o sistema. É preciso:

1. **Pedir à Prefeitura de Assis Chateaubriand**, pelo setor de Cadastro Imobiliário/Tributação ou pelo e-SIC (Lei 12.527/2011, LAI), os dados públicos de endereçamento.
2. **Obter autorização expressa de uso comercial** no aplicativo, por escrito, com:
   - a forma de citar a fonte;
   - a frequência de atualização permitida.
3. Se a Prefeitura indicar a CTMGEO para a entrega, pedir a ela:
   - o arquivo exportado (ou um acesso WFS/API autorizado, com credencial própria);
   - a confirmação da licença.

   Contato informado nos termos: contato@ctmgeo.com.br.

### O que pedir (só endereçamento, nada de dados pessoais)

| Dado | Campos | Uso no VAIRO |
|---|---|---|
| Logradouros (eixos) | nome oficial, tipo, CEP se houver | ruas e trajeto |
| Bairros e loteamentos | nome, polígono | busca por bairro e checagem de área |
| Lotes urbanos | número predial, logradouro, centro do lote (sem inscrição, proprietário ou valor) | rua + número |
| Pontos de referência públicos | nome, tipo, posição | busca por referência |

- **Formato:** GeoPackage, Shapefile ou CSV com coordenadas.
- **Projeção:** SIRGAS 2000, de preferência a UTM 22S usada no mapa (EPSG:31982), ou lat/long (EPSG:4674).

### Importação depois da autorização

A importação usa o caminho que já existe (`server/address-base.ts`, `server/seed.ts`), com backup automático antes de mudar a base:

- `fonte` = "Prefeitura de Assis Chateaubriand / SIGWeb CTMGEO (autorizado em DD/MM/AAAA)".
- Cada registro recebe uma situação: confirmado (bate com o CNEFE), não verificado (só nessa fonte), incompleto (sem número ou sem posição) e não encontrado.
- Empresas que só aparecem no mapa entram como **não verificadas**.
- Nenhum número ou CEP é preenchido por suposição.
- O importador já marca duplicatas, repetidos e pontos fora da área antes de gravar.

## Modelo de pedido (e-SIC / protocolo)

> À Prefeitura Municipal de Assis Chateaubriand – Setor de Cadastro Imobiliário
>
> Com base na Lei nº 12.527/2011, solicito cópia digital dos dados públicos de endereçamento urbano do Município: (1) logradouros, com nome oficial e CEP quando houver; (2) bairros e loteamentos, com seus limites; (3) números prediais com a localização aproximada de cada lote. Não peço dados pessoais nem fiscais (proprietário, inscrição, valor venal). Formato preferido: GeoPackage, Shapefile ou CSV, em SIRGAS 2000.
>
> Os dados serão usados para localizar endereços no aplicativo de mototáxi VAIRO, que atende o município. Por isso peço também autorização expressa para esse uso e informação sobre a forma de citar a fonte e a periodicidade de atualização.
>
> [Nome do responsável, CPF/CNPJ, contato]
