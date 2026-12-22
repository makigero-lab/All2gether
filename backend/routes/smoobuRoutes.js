/**
 * Rotas: /api/smoobu
 *
 * Endpoint de receção de webhooks INBOUND do Smoobu (plataforma de
 * Alojamento Local). O Smoobu envia eventos de reserva (criação, atualização,
 * cancelamento) para este endpoint quando configurado no painel do Smoobu.
 *
 * HF3: criado o recetor/logger (auth SMOOBU_API_KEY + WebhookLog best-effort).
 * HF4: integrada a lógica de conversão de reservas em tarefas (controller
 *   smoobuController.js). Padrão anti-timeout do Smoobu: resposta 200
 *   IMEDIATA + processamento assíncrono via setImmediate.
 * HF6: autenticação descentralizada — a chave é validada contra
 *   `Empresa.integracoes.smoobu.api_key` (com `ativo: true`) em vez de
 *   apenas contra a env var. Fallback a env var mantido para
 *   retrocompatibilidade / dev. Permite multi-tenant no futuro (cada
 *   empresa com a sua chave Smoobu).
 *
 * Segurança (ver utils/smoobuWebhookAuth.js e docs/OPERACOES-CHAVES.md):
 *   - O Smoobu não assina webhooks nem deixa pôr cabeçalhos: só o URL. A chave vai em
 *     `?key=<SMOOBU_WEBHOOK_SECRET>` (segredo dedicado, >= 32 caracteres, comparação em tempo constante).
 *   - Formas de chave aceites: segredo dedicado; chave Smoobu de uma empresa (integracoes.smoobu.api_key,
 *     em claro ou HMAC); env var `SMOOBU_API_KEY`. Em cabeçalhos (X-Smoobu-Api-Key, Api-Key, Authorization:
 *     Bearer, X-Smoobu-Webhook-Secret, Webhook-Secret, X-Webhook-Secret, Smoobu-Api-Key) ou em `?key=`/`?secret=`.
 *   - MODO ABERTO (SMOOBU_WEBHOOK_AUTH_DISABLED=true): aceita tudo, como sempre; a chave só é verificada para
 *     registar `autenticado` no WebhookLog (a página do gestor mostra "Com chave"/"Sem chave").
 *   - MODO FECHADO: sem chave válida -> 401, com registo mínimo e limitado, e aviso no sino se o evento for
 *     de uma casa nossa. Se nenhuma empresa tiver chave nem houver env var, fora de produção o endpoint fica
 *     em modo dev (aceita + aviso). Nunca em produção.
 *   - O URL com a chave nunca se regista: nem em logs, nem no WebhookLog, nem em respostas.
 *
 * Robustez (anti-crash):
 *   - O payload é sempre gravado em `WebhookLog` num bloco try/catch —
 *     uma falha na BD NUNCA aborta o pedido (o Smoobu faria retry em cadeia).
 *   - Devolve sempre 200 para pedidos autenticados (webhook best practice —
 *     o Smoobu para de fazer retries em 2xx). Erros de processamento ficam
 *     registados em `WebhookLog.status = 'erro'` para reprocesso.
 *   - O processamento de conversão reserva→tarefa corre ASSINCRONAMENTE
 *     (setImmediate) depois do 200 ser enviado — o Smoobu cancela pedidos
 *     demorados (>~10s), pelo que NUNCA podemos bloquear a resposta.
 *
 * Rate limiting:
 *   - A rota `/api/smoobu` está ISENTA do limitador global de /api/ (ver utils/limiteGlobal.js). Tem o seu
 *     próprio limitador em server.js, que nunca conta pedidos com o segredo dedicado nem (em modo fechado)
 *     pedidos aceites; e a gravação de rejeições tem limite próprio (utils/smoobuWebhookAuth.js).
 */

const express = require('express');
const WebhookLog = require('../models/WebhookLog');
const Propriedade = require('../models/Propriedade');
const Empresa = require('../models/Empresa');
const { extrairDadosReserva } = require('../controllers/smoobuController');
const { hmacChave } = require('../utils/segredoEmpresa');

const {
  chavesIguais,
  authDesativada,
  ehSegredoWebhook,
  extrairChaveWebhook,
  limitadorRejeicoes,
  empresaDaCasaRejeitada,
  avisarRejeicaoEmpresa,
} = require('../utils/smoobuWebhookAuth');
const { minimizarPayload } = require('../utils/minimizarPayloadWebhook');

const router = express.Router();
// Aviso de webhook sem autenticação: uma vez por arranque.
let avisoAuthDesativada = false;

// Fallback (retrocompatibilidade / dev). Lida UMA VEZ no arranque.
const SMOOBU_API_KEY_ENV = process.env.SMOOBU_API_KEY;

// Rejeições (401) ficam no WebhookLog só uns dias: servem para diagnosticar um URL mal configurado.
const RETENCAO_REJEICOES_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Identifica a chave recebida (sem decidir o que fazer com ela). Formas aceites, por esta ordem:
 *   1. segredo dedicado do webhook (SMOOBU_WEBHOOK_SECRET), sem BD;
 *   2. chave Smoobu de uma empresa (em claro ou HMAC), NÃO exige `ativo` para autenticar
 *      (o `ativo` só decide se o evento é processado: origem 'empresa_desativada');
 *   3. env var SMOOBU_API_KEY.
 *
 * @returns {Promise<{ empresaId: import('mongoose').Types.ObjectId|null, origem: 'segredo'|'empresa'|'empresa_desativada'|'env' }|null>}
 */
async function identificarChave(chaveRecebida) {
  if (!chaveRecebida) return null;

  if (ehSegredoWebhook(chaveRecebida)) return { empresaId: null, origem: 'segredo' };

  try {
    // Chave em claro (formato antigo) OU o HMAC dela (chave guardada cifrada).
    const hmacRecebido = hmacChave(chaveRecebida);
    const empresa = await Empresa.findOne({
      ativa: true,
      apagada: false,
      $or: [
        { 'integracoes.smoobu.api_key': chaveRecebida },
        ...(hmacRecebido ? [{ 'integracoes.smoobu.api_key_hmac': hmacRecebido }] : []),
      ],
    })
      .select('_id integracoes.smoobu')
      .lean();
    if (empresa) {
      const smoobuAtivo = empresa.integracoes?.smoobu?.ativo === true;
      return { empresaId: empresa._id, origem: smoobuAtivo ? 'empresa' : 'empresa_desativada' };
    }
  } catch {
    // Se a query falhar, cai para o fallback.
  }

  if (SMOOBU_API_KEY_ENV && chavesIguais(chaveRecebida, SMOOBU_API_KEY_ENV)) {
    return { empresaId: null, origem: 'env' };
  }
  return null;
}

/**
 * Valida o pedido. Devolve sempre `autenticado` (a chave recebida é válida?), que fica no WebhookLog.
 *
 *   - MODO ABERTO (SMOOBU_WEBHOOK_AUTH_DISABLED=true): aceita sempre, com `origem: 'auth_desativada'` e
 *     sem empresa, EXATAMENTE como antes. A chave só é verificada para registar `autenticado`; uma chave
 *     válida não muda o processamento (por exemplo, uma empresa com integração desativada continua a
 *     ser processada como hoje).
 *   - MODO FECHADO: chave válida -> origem da chave; sem chave válida -> 'rejeitado' (401),
 *     exceto o modo dev (sem env var e sem empresas com chave, fora de produção).
 *
 * @returns {Promise<{ empresaId: import('mongoose').Types.ObjectId|null, origem: 'segredo'|'empresa'|'empresa_desativada'|'env'|'dev'|'auth_desativada'|'rejeitado', autenticado: boolean }>}
 */
async function validarChaveSmoobu(chaveRecebida) {
  const id = await identificarChave(chaveRecebida);
  const autenticado = Boolean(id);

  if (authDesativada()) return { empresaId: null, origem: 'auth_desativada', autenticado };
  if (id) return { ...id, autenticado: true };

  // Modo dev: sem env var E sem empresas com chave → aceita sem auth (só fora de produção).
  if (!SMOOBU_API_KEY_ENV && process.env.NODE_ENV !== 'production') {
    try {
      const algumaEmpresaComChave = await Empresa.exists({
        ativa: true,
        apagada: false,
        'integracoes.smoobu.api_key': { $ne: '', $exists: true },
      });
      if (!algumaEmpresaComChave) return { empresaId: null, origem: 'dev', autenticado: false };
    } catch {
      return { empresaId: null, origem: 'dev', autenticado: false };
    }
  }

  return { empresaId: null, origem: 'rejeitado', autenticado: false };
}

/**
 * Resolve o empresa_id a partir do payload (best-effort, para o WebhookLog).
 * Procura a propriedade pelo smoobu_id extraído do payload. Se não encontrar,
 * devolve null (o log fica sem empresa — não bloqueia o processamento).
 */
async function resolverEmpresaIdDoPayload(payload) {
  try {
    const { smoobuPropId } = extrairDadosReserva(payload);
    if (!smoobuPropId) return null;
    const prop = await Propriedade.findOne({ smoobu_id: smoobuPropId })
      .select('empresa_id')
      .lean();
    return prop?.empresa_id ?? null;
  } catch {
    return null;
  }
}

/**
 * POST /api/smoobu/webhook
 *
 * Recebe um evento do Smoobu, valida a autenticação, grava o payload no
 * `WebhookLog` (best-effort), devolve 200 IMEDIATO, e dispara o
 * processamento assíncrono de conversão reserva→tarefa via setImmediate.
 *
 * Respostas:
 *   - 200: payload recebido e gravado (processamento decorre em background).
 *   - 401: autenticação falhou (modo fechado). Grava-se no máximo um registo mínimo
 *          (sem o corpo do pedido), com limite por IP e total; ver utils/smoobuWebhookAuth.js.
 *   - 200 + warning: modo dev (sem empresas com chave E sem env var).
 */
router.post('/webhook', async (req, res) => {
  const payloadRecebido = req.body;
  const timestampRececao = new Date().toISOString();

  // 1. Autenticação (segredo dedicado, chave da empresa ou env var; ver validarChaveSmoobu).
  const chaveRecebida = extrairChaveWebhook(req);
  const auth = await validarChaveSmoobu(chaveRecebida);

  if (auth.origem === 'rejeitado') {
    // Modo fechado. O maior risco é a perda silenciosa de reservas: se o evento é de uma casa nossa,
    // avisa o gestor no sino (no máximo 1 por dia e empresa; texto fixo). Não depende do limite abaixo.
    let smoobuPropId = null;
    try {
      smoobuPropId = extrairDadosReserva(payloadRecebido).smoobuPropId;
    } catch {
      /* payload estranho: sem aviso */
    }
    // Uma só consulta: a empresa da casa serve para o aviso e para o registo (o gestor vê a rejeição).
    const empresaRejeitada = smoobuPropId ? await empresaDaCasaRejeitada(smoobuPropId) : null;
    if (empresaRejeitada) await avisarRejeicaoEmpresa(empresaRejeitada);

    // Só se grava e regista um número limitado de rejeições (por IP e no total): um estranho não pode
    // encher a BD nem os logs. Nunca se escreve a chave recebida nem o URL (tem ?key=).
    if (limitadorRejeicoes.permitir(req.ip)) {
      console.warn(
        `⚠️  [Smoobu Webhook] pedido recusado (chave ${chaveRecebida ? 'inválida' : 'em falta'}). ` +
          'Confirma o URL do webhook no Smoobu (ver docs/OPERACOES-CHAVES.md).'
      );
      try {
        await WebhookLog.create({
          // Só o mínimo (tipo do evento e ids); nunca o corpo inteiro de um pedido não autenticado.
          payload: minimizarPayload(payloadRecebido),
          payload_minimo: true,
          status: 'erro',
          autenticado: false,
          // Casa conhecida: fica visível ao gestor (diagnóstico). Nunca é retomada nem processada: status 'erro'.
          empresa_id: empresaRejeitada || undefined,
          expira_em: new Date(Date.now() + RETENCAO_REJEICOES_MS),
          erro_msg: 'Autenticação falhou: chave em falta ou inválida. Pedido recusado (401).',
        });
      } catch (logErr) {
        console.error('⚠️  [Smoobu Webhook] falha ao gravar WebhookLog (auth rejeitada):', logErr.message);
      }
    }
    return res.status(401).json({ erro: 'Autenticação inválida.' });
  }

  if (auth.origem === 'auth_desativada') {
    // Avisa só uma vez por arranque (antes repetia em cada webhook e enchia os logs).
    if (!avisoAuthDesativada) {
      avisoAuthDesativada = true;
      console.warn(
        '⚠️  [Smoobu Webhook] auth DESATIVADA via SMOOBU_WEBHOOK_AUTH_DISABLED=true — qualquer pessoa pode enviar eventos. Passa ao modo fechado (ver docs/OPERACOES-CHAVES.md).'
      );
    }
  } else if (auth.origem === 'dev') {
    console.warn(
      '⚠️  [Smoobu Webhook] sem auth configurada (nem empresas com chave nem SMOOBU_API_KEY) — modo dev, a aceitar sem autenticação.'
    );
  } else if (auth.origem === 'segredo') {
    // Segredo dedicado do webhook: sem log por pedido (é o caminho normal depois de fechar).
  } else if (auth.origem === 'env') {
    console.log(
      'ℹ️  [Smoobu Webhook] auth via env var SMOOBU_API_KEY (fallback — considera migrar para Configurações → Integrações).'
    );
  } else if (auth.origem === 'empresa') {
    console.log(
      `✅ [Smoobu Webhook] auth via empresa ${auth.empresaId} (integracoes.smoobu ativo).`
    );
  } else if (auth.origem === 'empresa_desativada') {
    console.log(
      `ℹ️  [Smoobu Webhook] auth via empresa ${auth.empresaId} (integracoes.smoobu DESATIVADA — payload aceite para log mas processamento saltado).`
    );
  }

  // 2. Resolve empresa_id (prioridade: auth.empresaId > match por propriedade).
  let empresaId = auth.empresaId;
  if (!empresaId) {
    empresaId = await resolverEmpresaIdDoPayload(payloadRecebido);
  }

  // 3. Grava o payload no WebhookLog (best-effort — NUNCA crasha o pedido).
  let webhookLogId = null;
  try {
    const log = await WebhookLog.create({
      payload: payloadRecebido,
      status: 'recebido',
      empresa_id: empresaId || undefined,
      // Em modo aberto indica se o pedido trouxe uma chave válida (não muda o processamento).
      autenticado: auth.autenticado,
    });
    webhookLogId = log._id;
    console.log(
      `📥 [Smoobu Webhook] payload recebido e gravado (WebhookLog=${log._id}${
        empresaId ? `, empresa=${empresaId}` : ''
      }).`
    );
  } catch (logErr) {
    // O log falhou, mas o pedido NÃO deve crashar — o Smoobu faria retry.
    console.error(
      '⚠️  [Smoobu Webhook] falha ao gravar WebhookLog:',
      logErr.message
    );
    return res.status(200).json({
      recebido: true,
      aviso: 'Payload recebido mas o registo de log falhou.',
      timestamp: timestampRececao,
    });
  }

  // 4. Devolve 200 IMEDIATO (anti-timeout do Smoobu). O processamento
  //    de conversão reserva→tarefa corre assincronamente via setImmediate.
  //    Isto é CRÍTICO: o Smoobu cancela pedidos demorados (>~10s) e faz
  //    retry, o que levaria a tarefas duplicadas. Respondendo 200 primeiro
  //    e processando depois, garantimos que o Smoobu não reenvia.
  res.status(200).json({
    recebido: true,
    log_id: webhookLogId,
    timestamp: timestampRececao,
  });

  // 4.b Se a integração Smoobu estiver DESATIVADA para esta empresa
  //     (toggle `ativo: false`), NÃO processa — só loga para auditoria.
  //     O webhook foi aceite (auth válida) mas o processamento é saltado.
  if (auth.origem === 'empresa_desativada') {
    try {
      await WebhookLog.findByIdAndUpdate(webhookLogId, {
        status: 'processado',
        erro_msg: 'Integração Smoobu desativada para esta empresa (toggle ativo=false). Payload aceite para auditoria mas não processado.',
      });
    } catch {
      /* não-crítico */
    }
    return;
  }

  // 5. Processamento assíncrono (fire-and-forget).
  //    setImmediate garante que o loop de eventos envia o 200 ANTES de
  //    iniciar o processamento pesado (load balancer, REST API do Smoobu,
  //    criação de tarefa, notificações).
  if (webhookLogId) {
    setImmediate(async () => {
      // require inline para evitar dependência circular no arranque e
      // permitir que o controller use os modelos já carregados.
      const { processarWebhookSmoobu } = require('../controllers/smoobuController');
      try {
        await processarWebhookSmoobu(
          payloadRecebido,
          webhookLogId,
          empresaId,
          // SEGURANÇA: só restringe quando a chave identificou a empresa.
          auth.empresaId || null,
          // Chave válida (também em modo aberto): evento de confiança para a importação de casas novas.
          { autenticado: auth.autenticado === true, recebidoEm: Date.parse(timestampRececao) }
        );
      } catch (err) {
        // Captura de segurança extra — processarWebhookSmoobu já tem o seu
        // próprio try/catch, mas isto garante que NUNCA há unhandledRejection.
        console.error(
          '❌ [Smoobu Webhook] erro não capturado no processamento assíncrono:',
          err.message
        );
        try {
          await WebhookLog.findByIdAndUpdate(webhookLogId, {
            status: 'erro',
            erro_msg: `Erro não capturado: ${err.message}`,
          });
        } catch {
          /* já fizemos o que podíamos */
        }
      }
    });
  }
});

module.exports = router;
