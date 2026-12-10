/**
 * Autenticação do webhook do Smoobu: segredo dedicado, limite de rejeições e aviso ao gestor.
 *
 * A documentação do Smoobu não prevê assinatura nem cabeçalhos nos webhooks: só se configura o URL. Por isso o segredo
 * dedicado (SMOOBU_WEBHOOK_SECRET) vai no URL, em `?key=<segredo>`, e é independente da chave da API do
 * Smoobu (que dá acesso à conta).
 *
 * Tudo aqui lê as variáveis de ambiente no momento da chamada (e não no arranque), para ser testável
 * e para a passagem aberto -> fechado não depender de ordem de carregamento.
 *
 * O segredo NUNCA se escreve em logs, no WebhookLog, em respostas nem em notificações.
 */
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const MIN_SEGREDO = 32;

/** Compara duas chaves em tempo constante (o resumo SHA-256 tem sempre o mesmo tamanho). */
function chavesIguais(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** SMOOBU_WEBHOOK_AUTH_DISABLED=true: o webhook aceita tudo (modo aberto). */
function authDesativada() {
  return String(process.env.SMOOBU_WEBHOOK_AUTH_DISABLED || '').toLowerCase() === 'true';
}

/** O segredo dedicado, ou null se não existir ou for curto demais (< 32 caracteres). */
function segredoWebhook() {
  const s = String(process.env.SMOOBU_WEBHOOK_SECRET || '').trim();
  return s.length >= MIN_SEGREDO ? s : null;
}

/** Arranque: avisa se SMOOBU_WEBHOOK_SECRET existe mas é curto (ignorado). Nunca mostra o valor. */
function avisarSegredoCurto() {
  const s = String(process.env.SMOOBU_WEBHOOK_SECRET || '').trim();
  if (s && s.length < MIN_SEGREDO) {
    console.warn(
      `⚠️  SMOOBU_WEBHOOK_SECRET tem só ${s.length} caracteres (mínimo ${MIN_SEGREDO}): foi IGNORADO. ` +
        'Gera um novo (ver docs/OPERACOES-CHAVES.md).'
    );
    return true;
  }
  return false;
}

/** true se a chave recebida é o segredo dedicado. Sem acesso à BD. */
function ehSegredoWebhook(chave) {
  const s = segredoWebhook();
  return Boolean(s && chave && chavesIguais(chave, s));
}

/**
 * Extrai a chave de API do pedido, procurando em vários headers plausíveis.
 *
 * O Smoobu permite configurar o header no painel de webhooks. Cobrimos os
 * headers mais comuns usados pelo Smoobu e por plataformas similares:
 *   - X-Smoobu-Api-Key         (header custom Smoobu)
 *   - Api-Key                   (header genérico, usado pelo Smoobu na REST API)
 *   - Authorization: Bearer     (standard OAuth/Bearer)
 *   - X-Smoobu-Webhook-Secret   (webhook secret do Smoobu)
 *   - Webhook-Secret            (variante genérica)
 *   - X-Webhook-Secret          (outra variante)
 *   - Smoobu-Api-Key            (variante sem prefixo X-)
 */
function extrairChaveWebhook(req) {
  const candidatos = [
    'X-Smoobu-Api-Key',
    'Api-Key',
    'X-Smoobu-Webhook-Secret',
    'Webhook-Secret',
    'X-Webhook-Secret',
    'Smoobu-Api-Key',
  ];
  for (const header of candidatos) {
    const valor = req.get(header);
    if (valor && valor.trim()) return valor.trim();
  }

  // Query string: o Smoobu não permite headers custom, mas deixa configurar o
  // URL do webhook. Ex.: https://api.../api/smoobu/webhook?key=<SMOOBU_WEBHOOK_SECRET>
  const qk = req.query && (req.query.key || req.query.secret);
  if (typeof qk === 'string' && qk.trim()) return qk.trim();

  // Authorization: Bearer <key> (standard).
  const auth = req.get('Authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }

  return null;
}

/**
 * Limitador de pedidos de /api/smoobu (por IP, 600 / 15 min), antes da autenticação.
 *  - Nunca conta pedidos com o segredo dedicado (skip, sem BD).
 *  - Em modo fechado só conta os pedidos que falham (4xx): um pedido aceite nunca gasta quota.
 *  - Em modo aberto conta todos, como antes.
 * `forcar` ativa o limite real em NODE_ENV=test; `limite` permite testar com valores pequenos.
 */
function criarLimitadorWebhook({ forcar = false, limite = 600 } = {}) {
  const desligado = process.env.NODE_ENV === 'test' && !forcar;
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: desligado ? Infinity : limite,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitos pedidos. Tente novamente mais tarde.' },
    skip: (req) => ehSegredoWebhook(extrairChaveWebhook(req)),
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => !authDesativada() && res.statusCode < 400,
  });
}

/* ------------------------------------------------------------------ */
/* Limite de rejeições (modo fechado)                                  */
/* ------------------------------------------------------------------ */

/**
 * Limita quantas rejeições (401) se GRAVAM na BD: um estranho a enviar lixo não pode encher o Atlas
 * (512 MB). Janela deslizante simples, em memória: por IP e no total. Só conta rejeições; os pedidos com
 * chave válida nunca passam por aqui. Se o servidor reiniciar o contador volta a zero (aceitável).
 */
function criarLimitadorRejeicoes({ porIp = 10, total = 50, janelaMs = 60 * 60 * 1000, agora = () => Date.now() } = {}) {
  let globais = [];
  const porEndereco = new Map();
  const recentes = (lista, t) => lista.filter((x) => t - x < janelaMs);

  return {
    /** true = pode gravar esta rejeição (e regista-a); false = já houve demasiadas, não gravar. */
    permitir(ip) {
      const t = agora();
      globais = recentes(globais, t);
      if (globais.length >= total) return false;
      const chave = String(ip || 'desconhecido');
      const doIp = recentes(porEndereco.get(chave) || [], t);
      if (doIp.length >= porIp) {
        porEndereco.set(chave, doIp);
        return false;
      }
      doIp.push(t);
      porEndereco.set(chave, doIp);
      globais.push(t);
      // Higiene: o mapa nunca cresce além do limite total de rejeições por janela.
      if (porEndereco.size > total * 2) {
        for (const [k, v] of porEndereco) if (recentes(v, t).length === 0) porEndereco.delete(k);
      }
      return true;
    },
    reiniciar() {
      globais = [];
      porEndereco.clear();
    },
  };
}

const limitadorRejeicoes = criarLimitadorRejeicoes();

/* ------------------------------------------------------------------ */
/* Aviso agregado ao gestor (modo fechado)                              */
/* ------------------------------------------------------------------ */

const avisadosHoje = new Set(); // `${empresaId}:${dia}`: aviso já confirmado na BD
const emCurso = new Set(); // envios a decorrer (evita 2 avisos com rejeições em paralelo)

const TEXTO_AVISO =
  'O Smoobu enviou um evento de uma das tuas casas e o servidor recusou-o (chave do webhook em falta ou errada). ' +
  'Reservas podem ter ficado por registar. O administrador deve rever o URL do webhook nas definições de API do ' +
  'Smoobu e depois carregar em "Sincronizar Limpezas", nas Configurações, para recuperar as reservas.';

/**
 * Empresa dona da casa a que o evento rejeitado se refere (por `smoobu_id`), ou null se a casa é desconhecida.
 * Uma só consulta, usada para o aviso e para o `empresa_id` do registo da rejeição. Nunca lança.
 */
async function empresaDaCasaRejeitada(smoobuPropId) {
  try {
    if (smoobuPropId == null || String(smoobuPropId).length > 40) return null;
    const Propriedade = require('../models/Propriedade');
    const casa = await Propriedade.findOne({ smoobu_id: String(smoobuPropId) }).select('empresa_id').lean();
    return (casa && casa.empresa_id) || null;
  } catch (e) {
    console.error('⚠️  empresaDaCasaRejeitada:', e.message);
    return null;
  }
}

/**
 * Avisa os gestores da empresa no sino de que o Smoobu enviou um evento recusado, no máximo 1 vez por dia e
 * empresa. Texto fixo (nada do pedido entra na mensagem). Nunca lança.
 * `avisarGestores` engole erros, por isso o dia só fica marcado depois de confirmar na BD que a notificação
 * existe; se o envio falhar, a rejeição seguinte tenta de novo. A BD também impede repetidos (chave única por
 * utilizador e dia) e um envio em curso bloqueia os pedidos em paralelo.
 *
 * @returns {Promise<boolean>} true se enviou o aviso agora
 */
async function avisarRejeicaoEmpresa(empresaId, { agora = new Date() } = {}) {
  const dia = agora.toISOString().slice(0, 10);
  const marca = `${empresaId}:${dia}`;
  if (avisadosHoje.has(marca) || emCurso.has(marca)) return false;
  emCurso.add(marca);
  try {
    const Notificacao = require('../models/Notificacao');
    const chave = `smoobu_webhook_recusado:${dia}`;
    // Higiene: só interessa o dia corrente.
    for (const m of avisadosHoje) if (!m.endsWith(`:${dia}`)) avisadosHoje.delete(m);
    if (await Notificacao.exists({ empresa_id: empresaId, chave })) {
      avisadosHoje.add(marca); // já avisado (ex.: antes de um reinício)
      return false;
    }
    const { avisarGestores } = require('./notificar');
    await avisarGestores(empresaId, 'Smoobu: evento recusado', TEXTO_AVISO, '/gestor/configuracoes/integracoes', { chave });
    if (await Notificacao.exists({ empresa_id: empresaId, chave })) {
      avisadosHoje.add(marca);
      return true;
    }
    return false; // falhou: não marca, tenta na próxima rejeição
  } catch (e) {
    console.error('⚠️  avisarRejeicaoEmpresa:', e.message);
    return false;
  } finally {
    emCurso.delete(marca);
  }
}

/** Atalho: procura a casa e avisa. @returns {Promise<boolean>} */
async function avisarRejeicaoPropriedadeConhecida(smoobuPropId, opcoes) {
  const empresaId = await empresaDaCasaRejeitada(smoobuPropId);
  return empresaId ? avisarRejeicaoEmpresa(empresaId, opcoes) : false;
}

function reiniciarEstadoParaTestes() {
  avisadosHoje.clear();
  emCurso.clear();
  limitadorRejeicoes.reiniciar();
}

module.exports = {
  MIN_SEGREDO,
  chavesIguais,
  authDesativada,
  segredoWebhook,
  avisarSegredoCurto,
  ehSegredoWebhook,
  extrairChaveWebhook,
  criarLimitadorRejeicoes,
  criarLimitadorWebhook,
  limitadorRejeicoes,
  empresaDaCasaRejeitada,
  avisarRejeicaoEmpresa,
  avisarRejeicaoPropriedadeConhecida,
  reiniciarEstadoParaTestes,
};
