# VAIRO Empresas — módulo de entregas (EM TESTE, PRIVADO)

> Desligado por padrão. Enquanto `emp_enabled` não for `1`, **só administradores
> e as contas de teste** enxergam o módulo. Para todo o resto as rotas e as
> páginas respondem **404**, como se não existissem. Não há botão, menu ou
> link no app de passageiros nem no de motoristas.
> Liberar para todos exige digitar `LIBERAR` na central do módulo.
> Cobrança real: **desativada**.

## Como testar

1. Entre no painel (`/admin`) → **📦 Empresas (teste)** (ou abra `/emp/admin`).
2. Em **Contas de teste**, adicione o e-mail de uma conta de passageiro sua
   (fará o papel de remetente) e de um motorista seu **aprovado**.
3. Com a conta de remetente: abra `/emp` e peça uma entrega. Os dois códigos
   aparecem **uma vez**.
4. Com a conta de motorista (online no app): abra `/emp/motorista`, aceite,
   faça "Cheguei", confira a embalagem, tire a foto, digite o código de
   retirada, leve, faça "Cheguei ao destino" e digite o código de entrega.
5. Quem recebe acompanha por `/emp/rastreio#<token>` (botão "Enviar código e
   acompanhamento").
6. Na central do módulo: pesquisa, detalhe com histórico, fotos, tentativas
   de código, ocorrências e ações (tudo na auditoria).

## Arquitetura

| Parte | Arquivo |
|---|---|
| Esquema próprio (tabelas `emp_*`, versão em `emp_schema`) | `server/empresas/schema.ts` |
| Regras: acesso, códigos, transporte, histórico | `server/empresas/core.ts` |
| Rotas HTTP (remetente, motociclista, rastreio, central) | `server/empresas/routes.ts` |
| Telas | `public/emp/` (`index`, `motorista`, `admin`, `rastreio`, `emp.css`, `emp.js`) |
| Testes | `tests/empresas.test.ts` |

Ligação mínima com o app (não altera nenhum comportamento existente):
`server/index.ts` (registra as rotas, cria as tabelas e tranca `/emp/*`),
`server/notification-catalog.ts` (tipos `emp_offer`, `emp_update`),
`public/admin.html` + `public/js/admin.js` (atalho só para administradores).

Reaproveita: login/sessão, papéis, cadastro e aprovação de motoristas,
validação de fotos, rota real (Google/Mapbox/OSRM), cobertura da cidade,
notificações e auditoria.

## Tabelas

- `emp_deliveries` — a entrega: remetente, destinatário, endereços, encomenda,
  preço, motociclista, **hash** dos dois códigos, validade, tentativas,
  bloqueio, horários de cada etapa, conferência da embalagem, chave de
  idempotência (`UNIQUE(sender_id, idem_key)`), token de rastreio.
- `emp_events` — histórico **só de inclusão** (etapas, códigos errados,
  ocorrências, decisões), com posição quando o aparelho informa.
- `emp_photos` — fotos de envio, retirada e entrega (arquivos fora da pasta
  pública, servidos só ao remetente, ao motociclista da entrega e à central).
- `emp_issues` — ocorrências e a decisão da central.
- `emp_testers` — contas autorizadas enquanto o módulo está desligado.

## Códigos de segurança

- Dois códigos de 6 dígitos (`crypto.randomInt`), sempre diferentes.
- Guardados só como **HMAC-SHA256** do segredo do servidor + entrega + tipo:
  o código de retirada não confirma entrega (e vice-versa) e não vale em
  outra entrega.
- Mostrados uma vez ao remetente. O motociclista nunca recebe o de entrega.
- 5 erros seguidos → espera de 10 min, cada erro no histórico, central avisada.
- Validade de 48 h; o código usado expira na hora.
- Novo código de retirada: o remetente, antes da retirada. Novo código de
  entrega: só a central (procedimento auditado).

## Estados

`aguardando_motorista → motorista_a_caminho → no_local_retirada →
em_transporte → no_destino → entregue`, mais `cancelada` (só antes da
retirada), `em_analise` (imprevisto depois da retirada, o motociclista
continua responsável), `em_devolucao → devolvida` (o remetente confirma).
Toda troca é um `UPDATE … WHERE status = …`: duas ações simultâneas nunca
valem as duas.

## O que ainda falta

- **Motociclista em entrega ainda pode receber chamada de passageiro**: o
  despacho de corridas não conhece as entregas. Corrigir exige mexer no
  despacho de corridas — fica para quando você autorizar.
- **Exclusão de conta (LGPD)**: a anonimização da central ainda não apaga os
  dados de entregas da pessoa.
- **Cobrança** (Pix/cartão/faturamento para empresas) e repasse ao motociclista.
- **Aviso automático ao destinatário** (SMS/WhatsApp): hoje o remetente
  compartilha o código e o link.
- Mapa ao vivo no rastreio (hoje: etapas e dados do motociclista).
- Prazo para entrega sem motociclista (cancelar sozinha) e raio de chamada.
- Política de guarda das fotos e do histórico.
- Revisão jurídica da política de produtos proibidos e da responsabilidade.
