# Corridas pelo WhatsApp (API oficial da Meta)

O cliente manda mensagem para o número oficial da VAIRO e pede a corrida por lá.
Tudo passa pelo app: a corrida é criada igual à do app (mesmo preço, mesma área,
mesmo aceite), vai para os mototaxistas online (mais perto primeiro) e, se
ninguém aceitar, a VAIRO chama os mototaxistas pelo WhatsApp do cadastro.

Pagamento: **Pix** (Mercado Pago, já configurado em 💳 Pagamentos) ou **dinheiro**.
Cartão não aparece no WhatsApp.

## Como é a conversa

1. Cliente manda "oi" → aceita Termos e Privacidade (uma vez só).
2. Envia a localização (botão do WhatsApp) ou digita o endereço → escolhe na lista.
3. Mesmo para o destino (ou um destino recente).
4. Recebe o preço de cada categoria → escolhe → Pix ou Dinheiro.
5. Pix: recebe o QR Code e o copia e cola; a corrida só vai para os mototaxistas
   depois que o pagamento cai (a VAIRO confere no Mercado Pago a cada 10 s).
6. Quando um mototaxista aceita: nome, moto, placa, tempo estimado e o
   **código de embarque**. Recados escritos pelo cliente vão para o chat da corrida.
7. No fim: "Cheguei bem" / "Tive um problema" e a avaliação de 1 a 5.

"atendente" em qualquer momento passa a conversa para a central
(💬 WhatsApp → Conversas); o robô fica quieto até a central encerrar.

## Chamada dos mototaxistas pelo WhatsApp

Sem aceite no app depois do tempo configurado (padrão 45 s; sem ninguém online,
na hora), a VAIRO manda para os mototaxistas aprovados, livres e sem dívida acima
do limite (até 10, mais perto primeiro):

- nome da cliente, endereço e localização de embarque (link do mapa), destino;
- **✅ JÁ PAGO no Pix** ou **💵 Receber R$ X em DINHEIRO**;
- quanto ele recebe; botão **Aceitar corrida**.

O primeiro que toca leva (mesmo aceite do app, ele fica online). Os outros recebem
"Outro mototaxista já pegou". Depois ele segue pelo app (chegada, código, fim).

## Configurar na Meta (uma vez)

1. **business.facebook.com** → a empresa VAIRO verificada.
2. **developers.facebook.com** → Meus apps → Criar app → tipo *Empresa* →
   adicionar o produto **WhatsApp** e ligar à conta do WhatsApp Business.
3. WhatsApp → Configuração da API → adicionar o número da VAIRO
   (o número não pode estar em uso no app WhatsApp do celular ao mesmo tempo).
   Copie a **Identificação do número de telefone** → central, "ID do número".
4. **Token permanente**: Configurações do negócio → Usuários do sistema →
   Adicionar (Admin) → Atribuir ativos (o app, controle total) → Gerar token
   com as permissões `whatsapp_business_messaging` e
   `whatsapp_business_management`, validade "Nunca" → central, "Token de acesso".
5. Configurações do app → Básico → **Chave secreta do app** → central.
6. Central → 💬 WhatsApp: invente um **token de verificação** (ex.: `vairo-2026-xyz`),
   salve as 4 chaves e toque **Testar conexão**.
7. Meta → WhatsApp → Configuração → Webhook → Editar:
   URL = a "URL do webhook" da central (`https://SEU-DOMINIO/api/webhooks/whatsapp`),
   token = o mesmo do passo 6 → Verificar e salvar → **Gerenciar → assinar `messages`**.
8. Forma de pagamento na conta do WhatsApp Business (para mensagens pagas).
9. Teste com o simulador da central e depois com um celular de verdade.
10. Central → **Ligar atendimento**.

### Modelo da chamada do mototaxista

Precisa só para mototaxistas que não falaram com a VAIRO nas últimas 24 h
(regra da Meta). Gerenciador do WhatsApp → Modelos de mensagem → Criar:

- Nome: `nova_corrida_vairo` · Categoria: **Utilidade** · Idioma: Português (BR)
- Corpo:
  ```
  🏍️ Nova corrida VAIRO
  Cliente: {{1}}
  Embarque: {{2}}
  Destino: {{3}}
  {{4}}
  Você recebe: {{5}}

  Toque em Aceitar corrida para pegar. O primeiro que aceitar leva.
  ```
  (A Meta recusa modelo que começa ou termina com variável: por isso a última frase.)
- Botão: **Resposta rápida** → "Aceitar corrida".

Enquanto o modelo não for aprovado, só são chamados os mototaxistas que
mandaram mensagem para a VAIRO nas últimas 24 h (dica: peça para cada um mandar
"oi" para o número no início do turno — aí a chamada vem com botão e sem custo).

## Custos (Meta, Brasil, referência dez/2026 — confira em developers.facebook.com/docs/whatsapp/pricing)

- Respostas ao cliente dentro de 24 h da última mensagem dele (todo o pedido):
  **grátis** (mensagens de atendimento).
- Chamada do mototaxista por modelo de Utilidade (fora das 24 h): cerca de
  **R$ 0,04** por mensagem entregue. Dentro das 24 h: grátis.
- Marketing (não usado aqui): cerca de R$ 0,30.

A central mostra mensagens e falhas das últimas 24 h. O simulador não gera custo.

## Segurança

- O webhook só aceita mensagens com a assinatura da Meta (`X-Hub-Signature-256`).
- Chaves cifradas no banco; a central mostra só os 4 últimos caracteres.
- Mensagens repetidas da Meta são ignoradas (id único).
- Cada número tem fila própria (mensagens tratadas em ordem).
- Corridas do simulador chamam os mototaxistas só no simulador (nada sai).
