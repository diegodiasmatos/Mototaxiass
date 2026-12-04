# Google Maps na VAIRO — passo a passo

O app já vem pronto para o Google Maps. Falta só criar as chaves no Google
e colar no painel. Com o Google ligado, o app passa a ter:

- o **mapa do Google** no app do passageiro e do mototaxista, no tema escuro
  ou claro do app;
- **rota de moto** de verdade (modo `TWO_WHEELER`), usada no preço e no
  tempo estimado;
- **busca de lojas e locais pelo nome**, limitada à área atendida;
- **endereço a partir do GPS** e **número de casa** no lugar certo.

O Mapbox e o OpenStreetMap continuam de reserva: se o Google falhar (chave
recusada, cota, sem rede), o app passa sozinho para eles.

Leva uns 15 minutos. Faça no computador.

---

## 1. Criar o projeto no Google Cloud

1. Entre em <https://console.cloud.google.com/> com a conta Google da empresa.
2. No topo, clique no seletor de projeto → **Novo projeto** → nome
   **VAIRO** → **Criar**. Confira se o projeto VAIRO está selecionado no topo.

## 2. Ativar o faturamento

1. Abra <https://console.cloud.google.com/billing>.
2. Crie uma **conta de faturamento** com um cartão e **vincule ao projeto
   VAIRO**.

O Google exige o cartão, mas tem uso gratuito por mês em cada serviço. Os
valores mudam de tempos em tempos: confira em
<https://mapsplatform.google.com/pricing/>.

O app também tem **tetos mensais próprios**, abaixo da cota grátis de cada
serviço (painel → 🗺️ Mapas → "💰 Consumo dos mapas"). Quando um teto é
atingido, aquele serviço passa para a alternativa gratuita até o mês virar.

## 3. Ativar as 4 APIs

Abra <https://console.cloud.google.com/apis/library>, procure cada uma pelo
nome e clique em **Ativar**:

| API | Para quê no app |
|---|---|
| **Maps JavaScript API** | desenhar o mapa no celular |
| **Routes API** | rota de moto, distância e tempo (preço da corrida) |
| **Places API (New)** | busca de lojas e locais pelo nome |
| **Geocoding API** | endereço a partir do GPS e número de casa |

Atenção: é a **Places API (New)**, não a "Places API" antiga.

## 4. Criar a chave do navegador (mapa)

1. Abra <https://console.cloud.google.com/apis/credentials>.
2. **Criar credenciais → Chave de API**. Copie a chave (começa com `AIza`).
3. Clique em **Editar chave de API** e configure:
   - **Nome:** `VAIRO navegador`.
   - **Restrições do aplicativo → Sites** → **Adicionar** →
     `https://assis-mototaxi.fly.dev/*`. **Todo endereço por onde o app é
     aberto precisa estar aqui**: se ele também abre por outro (domínio
     próprio, `…vercel.app`), adicione um item para cada um, sempre com `/*`
     no fim.
   - **Restrições de API → Restringir chave** → marque só
     **Maps JavaScript API**.
4. **Salvar**.

Essa chave vai para o celular de quem usa o app (o Google exige isso para
desenhar o mapa). A restrição por site impede que outra pessoa a use.

## 5. Criar a chave de servidor (rotas, busca, endereços)

1. Em Credenciais, **Criar credenciais → Chave de API** de novo.
2. **Editar chave de API**:
   - **Nome:** `VAIRO servidor`.
   - **Restrições do aplicativo → Nenhuma**. O servidor não tem endereço de
     site, então a restrição por site recusaria as chamadas.
   - **Restrições de API → Restringir chave** → marque **Routes API**,
     **Places API (New)** e **Geocoding API**.
3. **Salvar**.

Essa chave fica só no servidor e nunca vai para o celular.

## 6. Criar o alerta de orçamento

1. Abra <https://console.cloud.google.com/billing/budgets> → **Criar
   orçamento**.
2. Escolha o projeto VAIRO, um valor (ex.: **R$ 50 por mês**) e deixe os
   alertas de 50%, 90% e 100% marcados.

Você recebe um e-mail antes de qualquer surpresa na fatura.

## 7. Colar as chaves no painel da VAIRO

1. Entre no painel (`/admin`) → **🗺️ Mapas**.
2. Em **Passo 2 · Colar as chaves e escolher o mapa**:
   - **Chave do navegador (Google Maps):** a chave do item 4;
   - **Chave de servidor (Google):** a chave do item 5;
   - **Provedor de mapas:** deixe em **Automático**.
3. Clique em **Salvar chaves e configuração**. As chaves ficam cifradas no
   banco, e o painel mostra só o final delas.

## 8. Testar

1. No painel, **Passo 3 · Testar** → **Testar agora**. Tudo precisa aparecer
   com ✅: rotas, busca por nome e endereço do GPS.
2. No celular, feche e abra o app do passageiro. O mapa deve ser o do Google,
   e a busca deve achar lojas pelo nome.
3. Calcule uma corrida: a rota deve seguir as ruas.

## Se algo der errado

| O que aparece | Causa comum | O que fazer |
|---|---|---|
| Teste: "REQUEST_DENIED" ou "API key not valid" | chave errada ou API não ativada | confira a chave colada e se as 4 APIs estão ativadas (item 3) |
| Teste: "This API project is not authorized to use this API" | a API não está na lista de restrições da chave | edite a chave e marque a API (itens 4 e 5) |
| Teste: "Requests from referer ... are blocked" na rota/busca | a chave de servidor está com restrição de site | chave de servidor sem restrição de aplicativo (item 5) |
| Teste: "billing" / "BillingNotEnabled" | faturamento não vinculado | item 2 |
| Mapa cinza com "Esta página não carregou o Google Maps corretamente" | site não está na restrição da chave do navegador, ou falta a Maps JavaScript API | item 4: confira o endereço com `/*` no fim |
| No app: "Chave do Google Maps recusada…" ou "O endereço … não está liberado…" | o Google recusou a chave do navegador | o app mostra o motivo exato, e o painel (🗺️ Mapas → Passo 3) mostra o mesmo aviso com o endereço que precisa ser liberado |
| O app continua no mapa antigo | o celular está com a versão antiga | feche e abra o app; confira se o provedor está em "Automático" |

Mudanças nas chaves podem levar até **5 minutos** para valer no Google.

## Detalhes técnicos

- Integração do servidor: `server/google-maps.ts` (Routes API em modo
  motocicleta, Places API (New), Geocoding API).
- Mapa no navegador: adaptador do Google em `public/js/common.js`, com o
  estilo escuro/claro do app.
- O que fica guardado: só as rotas, por no máximo 30 dias, como o Google
  permite. Sugestões, lugares e endereços não são armazenados.
- Tetos mensais e consumo: `server/geo-usage.ts`.
