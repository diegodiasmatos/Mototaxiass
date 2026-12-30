/**
 * Textos do robô do WhatsApp — padrão + personalização pela central.
 *
 * Cada texto tem um padrão aqui; a central (💬 WhatsApp → Mensagens do robô)
 * pode trocar qualquer um. O texto salvo fica em app_settings como
 * `wa_msg_<chave>`; vazio volta ao padrão.
 *
 * Variáveis entre chaves, ex.: {nome}. Variável vazia some; linha que fica
 * vazia por causa dela também some. *negrito* e _itálico_ do WhatsApp valem.
 */
import { getSetting, setSetting } from '../db.ts';

export interface WaText {
  key: string;
  group: string;
  label: string;
  vars: string[];
  text: string;
}

const G_INICIO = 'Início e pedido';
const G_PAG = 'Preço e pagamento';
const G_CORRIDA = 'Durante a corrida';
const G_OUTROS = 'Atendimento e avisos';
const G_MOTO = 'Mototaxista';

export const WA_TEXTS: WaText[] = [
  // ---------- início e pedido ----------
  { key: 'boas_vindas', group: G_INICIO, label: 'Primeira mensagem (primeiro contato)', vars: ['nome', 'cidade', 'termos', 'privacidade'],
    text: 'Olá, {nome}! 👋 Aqui é a *VAIRO*, o mototáxi de {cidade}.\n'
      + 'Você pede sua corrida por aqui mesmo, em menos de 1 minuto. 🏍️\n\n'
      + '_Ao pedir, você concorda com os Termos de Uso ({termos}) e a Política de Privacidade ({privacidade})._' },
  { key: 'pedir_nome', group: G_INICIO, label: 'Pergunta o nome do cliente (primeira corrida)', vars: [],
    text: '😊 *Como você gostaria de ser chamado(a)?*\n\nEscreva seu nome. É assim que o mototaxista vai te chamar na hora do embarque.' },
  { key: 'nome_invalido', group: G_INICIO, label: 'Nome não entendido', vars: [],
    text: 'Não consegui entender o nome. 🙏 Escreva só o seu nome, por exemplo: *Maria Silva*.' },
  { key: 'nome_ok', group: G_INICIO, label: 'Confirma o nome', vars: ['nome'],
    text: 'Prazer, {nome}! 🤝' },
  { key: 'pedir_embarque', group: G_INICIO, label: 'Pergunta onde o cliente está', vars: ['nome'],
    text: '📍 *Onde você está, {nome}?*\n\nToque em *Enviar localização* abaixo ou digite o endereço (rua e número, ou um lugar conhecido).' },
  { key: 'embarque_ok', group: G_INICIO, label: 'Confirma o local de embarque', vars: ['endereco'],
    text: '✅ Embarque: *{endereco}*' },
  { key: 'pedir_destino', group: G_INICIO, label: 'Pergunta o destino', vars: ['nome'],
    text: '🏁 *Para onde vamos?*\n\nEnvie a localização do destino ou digite o endereço.' },
  { key: 'destinos_recentes', group: G_INICIO, label: 'Oferece destinos recentes', vars: [],
    text: 'Ou toque em um destino recente:' },
  { key: 'destino_ok', group: G_INICIO, label: 'Confirma o destino', vars: ['endereco'],
    text: '✅ Destino: *{endereco}*' },
  { key: 'lista_embarque', group: G_INICIO, label: 'Lista de endereços encontrados (embarque)', vars: [],
    text: 'Achei estes lugares. Qual é o seu ponto de embarque?' },
  { key: 'lista_destino', group: G_INICIO, label: 'Lista de endereços encontrados (destino)', vars: [],
    text: 'Achei estes lugares. Qual é o destino?' },
  { key: 'cidade_sugerida', group: G_INICIO, label: 'Cidade reconhecida pelo nome (ex.: "Tupanci")', vars: ['cidade'],
    text: '🔎 Você quis dizer a cidade de *{cidade}*? Escolha abaixo. Se quiser um endereço exato lá, pode digitar a rua também.' },
  { key: 'nao_achei', group: G_INICIO, label: 'Endereço não encontrado', vars: ['busca'],
    text: '🤔 Não encontrei "{busca}".\n\nTente de outro jeito:\n• o nome de um lugar conhecido (ex.: *Rodoviária*, *Hospital*)\n• a rua e o bairro\n• o nome da cidade\n• ou envie a localização pelo 📎' },
  { key: 'lembrete_embarque', group: G_INICIO, label: 'Lembrete: falta o local de embarque', vars: [],
    text: 'Para continuar, toque em *Enviar localização* abaixo ou digite o endereço de onde você está (ex.: *Rua Paraná, 500* ou *Prefeitura*).' },
  { key: 'lembrete_destino', group: G_INICIO, label: 'Lembrete: falta o destino', vars: [],
    text: 'Para continuar, toque em *Enviar localização* abaixo ou digite o endereço do destino (ex.: *Rua Paraná, 500* ou *Rodoviária*).' },
  { key: 'lembrete_opcoes', group: G_INICIO, label: 'Lembrete: escolher um endereço da lista', vars: [],
    text: 'Toque em *Escolher* na mensagem acima e selecione o endereço certo. Se não estiver lá, digite de novo com o bairro.' },
  { key: 'preco_info', group: G_INICIO, label: 'Resposta a "quanto é?" (preço)', vars: ['base', 'km', 'por_km'],
    text: '💰 A corrida começa em *{base}* (até {km} km) + *{por_km}* por km a mais. Você vê o preço exato antes de confirmar.' },
  { key: 'parado_embarque', group: G_INICIO, label: 'Cliente parou em "Onde você está?" (lembrete único)', vars: ['nome'],
    text: '🙂 Ainda quer a moto, {nome}? É só tocar em *Enviar localização* abaixo.\n\nSe o botão não aparecer, digite onde você está, por exemplo: *Rua Paraná, 500* ou *Mercado Bom Dia*.' },
  { key: 'parado_destino', group: G_INICIO, label: 'Cliente parou em "Para onde vamos?" (lembrete único)', vars: ['nome'],
    text: '🙂 Falta só o destino, {nome}! Toque em *Enviar localização* abaixo ou digite para onde vai, por exemplo: *Rodoviária*.' },
  { key: 'parado_outros', group: G_INICIO, label: 'Cliente parou no meio do pedido (lembrete único)', vars: ['nome'],
    text: '🙂 Seu pedido está quase pronto, {nome}. Responda a mensagem acima para continuar, ou escreva *cancelar*.' },
  { key: 'midia_nao_entendo', group: G_INICIO, label: 'Cliente mandou áudio, foto ou figurinha', vars: [],
    text: 'Ainda não consigo ouvir áudios nem ver fotos. 🙏\nEnvie a localização pelo 📎 ou escreva o endereço. Para falar com a central, escreva *atendente*.' },
  { key: 'dica_inicio', group: G_INICIO, label: 'Mensagem fora de um pedido (ex.: "ok", "?")', vars: ['nome'],
    text: '🏍️ Quer chamar uma corrida? Mande *oi*.\nPara falar com a central, escreva *atendente*.' },
  { key: 'pedido_cancelado', group: G_INICIO, label: 'Cliente cancelou o pedido antes de confirmar', vars: ['nome'],
    text: 'Pedido cancelado. Quando quiser, é só mandar *oi*. 👋' },

  // ---------- preço e pagamento ----------
  { key: 'precos', group: G_PAG, label: 'Preço da corrida', vars: ['distancia', 'precos', 'motoristas'],
    text: '🏍️ *Sua corrida* · {distancia}\n\n{precos}\n\n{motoristas}\nEscolha uma opção:' },
  { key: 'motoristas_online', group: G_PAG, label: 'Mototaxistas online (linha do preço)', vars: ['quantidade'],
    text: '🟢 {quantidade} mototaxista(s) online agora.' },
  { key: 'motoristas_offline', group: G_PAG, label: 'Ninguém online (linha do preço)', vars: [],
    text: 'Assim que você confirmar, chamamos os mototaxistas.' },
  { key: 'forma_pagamento', group: G_PAG, label: 'Pergunta a forma de pagamento', vars: ['categoria', 'preco'],
    text: '💰 {categoria}: *{preco}*\n\nComo você vai pagar?' },
  { key: 'preco_mudou', group: G_PAG, label: 'Preço atualizado antes de confirmar', vars: [],
    text: 'O preço foi atualizado (mudou o horário ou a cotação venceu). Confira de novo:' },
  { key: 'pix_pagar', group: G_PAG, label: 'Pedido de pagamento do Pix', vars: ['valor'],
    text: '💠 *Pague {valor} no Pix* para chamarmos o mototaxista.\n\nUse o QR Code acima ou o *Pix copia e cola* abaixo:' },
  { key: 'pix_aguardando', group: G_PAG, label: 'Depois do Pix copia e cola', vars: [],
    text: 'Assim que o pagamento cair, avisamos aqui e chamamos o mototaxista. ⏳\nPara cancelar, escreva *cancelar*.' },
  { key: 'pix_recebido', group: G_PAG, label: 'Pix confirmado', vars: [],
    text: '✅ *Pix recebido!* Obrigado.' },
  { key: 'sem_pagamento', group: G_PAG, label: 'Nenhuma forma de pagamento disponível', vars: [],
    text: 'No momento não conseguimos receber pagamentos por aqui. Escreva *atendente* que a central te ajuda.' },

  // ---------- durante a corrida ----------
  { key: 'procurando', group: G_CORRIDA, label: 'Procurando mototaxista', vars: ['nome'],
    text: '🔎 Procurando o mototaxista mais perto de você…\nAvisamos aqui assim que alguém aceitar. Para cancelar, escreva *cancelar*.' },
  { key: 'motorista_aceitou', group: G_CORRIDA, label: 'Mototaxista aceitou', vars: ['motorista', 'avaliacao', 'moto', 'placa', 'tempo', 'codigo', 'pagamento'],
    text: '🏍️ *{motorista}* aceitou sua corrida! {avaliacao}\n'
      + 'Moto: {moto} · placa *{placa}*\n'
      + '{tempo}\n\n'
      + '🔐 Seu código de embarque: *{codigo}*\n'
      + 'Diga esse código ao mototaxista quando ele chegar. Só embarque depois de conferir a placa.\n\n'
      + '{pagamento}\n'
      + '💬 Para mandar recado ao mototaxista, é só escrever aqui.' },
  { key: 'tempo_chegada', group: G_CORRIDA, label: 'Tempo estimado (dentro de "aceitou")', vars: ['minutos'],
    text: '⏱️ Chega em cerca de {minutos} min.' },
  { key: 'pagamento_dinheiro', group: G_CORRIDA, label: 'Lembrete de pagamento em dinheiro', vars: ['valor'],
    text: '💵 Pagamento: *{valor} em dinheiro* direto ao mototaxista.' },
  { key: 'pagamento_pix', group: G_CORRIDA, label: 'Lembrete de corrida já paga', vars: [],
    text: '✅ Pagamento: já pago no Pix.' },
  { key: 'embarque_confirmado', group: G_CORRIDA, label: 'Embarque confirmado', vars: ['nome'],
    text: '✅ Embarque confirmado. Boa viagem, {nome}! 🏍️ Use o capacete.' },
  { key: 'confirmar_chegada', group: G_CORRIDA, label: 'Pergunta se chegou bem', vars: ['nome'],
    text: '🏁 O mototaxista informou que vocês chegaram. Está tudo certo, {nome}?' },
  { key: 'corrida_concluida', group: G_CORRIDA, label: 'Corrida concluída (pede avaliação)', vars: ['nome'],
    text: '🎉 Corrida concluída! Obrigado por viajar com a VAIRO, {nome}.\n\nComo foi o mototaxista?' },
  { key: 'avaliacao_obrigado', group: G_CORRIDA, label: 'Depois da avaliação', vars: ['nome'],
    text: 'Obrigado pela avaliação! 💛 Quando precisar de outra corrida, é só mandar *oi*.' },
  { key: 'corrida_cancelada', group: G_CORRIDA, label: 'Corrida cancelada', vars: ['motivo'],
    text: '❌ *Corrida cancelada.*\n{motivo}\nQuando quiser, é só mandar *oi*.' },
  { key: 'cancelada_pelo_cliente', group: G_CORRIDA, label: 'Cliente cancelou a corrida', vars: ['nome'],
    text: 'Corrida cancelada. Quando quiser, é só mandar *oi*. 👋' },
  { key: 'situacao_corrida', group: G_CORRIDA, label: 'Cliente escreve durante a corrida', vars: ['situacao'],
    text: 'Sua corrida: {situacao}\nPara falar com a central, escreva *atendente*.' },

  // ---------- atendimento ----------
  { key: 'atendente', group: G_OUTROS, label: 'Cliente pediu atendente', vars: ['nome'],
    text: '👩‍💼 Certo, {nome}! Um atendente da VAIRO vai responder por aqui em instantes.' },
  { key: 'ajuda_humana', group: G_OUTROS, label: 'Número de uma pessoa real (quando o cliente não consegue pedir ou dá erro)', vars: ['telefone', 'link'],
    text: '📞 Se preferir, fale com uma pessoa da VAIRO pelo WhatsApp: *{telefone}*\n{link}' },
  { key: 'erro', group: G_OUTROS, label: 'Erro inesperado', vars: [],
    text: '⚠️ Algo deu errado aqui. Tente de novo ou escreva *atendente*.' },

  // ---------- mototaxista ----------
  { key: 'mot_chamada', group: G_MOTO, label: 'Chamada de corrida (com botão Aceitar)', vars: ['cliente', 'embarque', 'mapa', 'destino', 'pagamento', 'valor'],
    text: '🏍️ *Nova corrida VAIRO*\n\n👤 Cliente: {cliente}\n📍 Embarque: {embarque}\n{mapa}\n🏁 Destino: {destino}\n\n{pagamento}\n💰 Você recebe: *{valor}*\n\nO primeiro que aceitar leva.' },
  { key: 'mot_aceita', group: G_MOTO, label: 'Corrida aceita pelo WhatsApp', vars: ['cliente', 'embarque', 'destino', 'pagamento', 'link'],
    text: '✅ *A corrida é sua!*\n\n👤 {cliente}\n📍 {embarque}\n🏁 {destino}\n{pagamento}\n\n'
      + 'Abra o app para ir até o cliente, avisar a chegada e digitar o *código de embarque* que ele vai te dizer: {link}' },
  { key: 'mot_janela', group: G_MOTO, label: 'Mototaxista mandou mensagem (ativa as chamadas por 24 h)', vars: ['nome'],
    text: '✅ Pronto, {nome}! Nas próximas *24 horas* as chamadas de corrida chegam aqui com o botão *Aceitar*, mesmo com o app fechado.\n\n'
      + 'Para continuar recebendo, mande uma mensagem por dia (ex.: "bom dia").\nPara pedir uma corrida como passageiro, escreva *passageiro*.' },
  { key: 'mot_tarde', group: G_MOTO, label: 'Outro mototaxista já pegou', vars: [],
    text: 'Outro mototaxista já pegou esta corrida. 👍 Fique de olho nas próximas!' },
  { key: 'mot_fora_cadastro', group: G_MOTO, label: 'Número fora do cadastro de mototaxistas', vars: [],
    text: 'Este número não está no cadastro de mototaxistas da VAIRO.' },
];

const BY_KEY = new Map(WA_TEXTS.map(t => [t.key, t]));
export const WA_TEXT_MAX = 1000;

export function waTextOverride(key: string): string {
  return getSetting(`wa_msg_${key}`) || '';
}

/** Texto final: personalizado (ou padrão) com as variáveis preenchidas. */
export function waText(key: string, vars: Record<string, string | number | null | undefined> = {}): string {
  const def = BY_KEY.get(key);
  if (!def) throw new Error(`texto do WhatsApp desconhecido: ${key}`);
  const tpl = waTextOverride(key) || def.text;
  const filled = tpl.split('\n').map(line => {
    let hadVar = false, allEmpty = true;
    const out = line.replace(/\{([a-z_]+)\}/g, (m, name) => {
      if (!def.vars.includes(name)) return m;
      hadVar = true;
      const v = vars[name];
      const s = v === null || v === undefined ? '' : String(v);
      if (s) allEmpty = false;
      return s;
    });
    // linha que só tinha variável vazia (ex.: tempo desconhecido) some
    return hadVar && allEmpty && !out.replace(/[\s·,.!:-]/g, '') ? null : out;
  }).filter(l => l !== null).join('\n');
  return filled
    .replace(/,\s*([!?.])/g, '$1')                       // "Olá, !" quando o nome é vazio
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Central: valida e salva (texto vazio ou igual ao padrão = volta ao padrão). */
export function setWaText(key: string, value: string): void {
  const def = BY_KEY.get(key);
  if (!def) throw new Error(`Mensagem desconhecida: ${key}`);
  const v = String(value ?? '').replace(/\r/g, '').trim();
  if (v.length > WA_TEXT_MAX) throw new Error(`"${def.label}": até ${WA_TEXT_MAX} caracteres.`);
  const unknown = [...v.matchAll(/\{([a-z_]+)\}/g)].map(m => m[1]).filter(n => !def.vars.includes(n));
  if (unknown.length) throw new Error(`"${def.label}": a variável {${unknown[0]}} não existe nesta mensagem. Use: ${def.vars.map(x => `{${x}}`).join(' ') || 'nenhuma'}.`);
  setSetting(`wa_msg_${key}`, v === def.text ? '' : v);
}
