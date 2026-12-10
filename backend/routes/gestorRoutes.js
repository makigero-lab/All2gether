/**
 * Rotas do Painel do Gestor de Operações — All2gether
 *
 * Prefixo montado em server.js: /api/gestor
 *
 * Endpoints:
 *   GET    /propriedades                   — lista propriedades/salas da empresa (PROTEGIDO)
 *   POST   /propriedades                   — cria propriedade/sala (PROTEGIDO)
 *   PUT    /propriedades/:id               — atualiza propriedade/sala (PROTEGIDO)
 *   PATCH  /propriedades/:id/estado        — alterna ativo/desativo (PROTEGIDO)
 *   GET    /equipa                         — lista utilizadores da empresa (PROTEGIDO)
 *   POST   /equipa                         — cria utilizador (PROTEGIDO)
 *   PUT    /equipa/:id                     — atualiza utilizador (PROTEGIDO)
 *   PATCH  /equipa/:id/estado              — alterna ativo/desativo (PROTEGIDO)
 *   DELETE /equipa/:id                     — elimina utilizador (PROTEGIDO)
 *   GET    /setup                          — bootstrap do "Cliente Zero" (PÚBLICO)
 *
 * Autenticação:
 *   - As rotas de propriedades e equipa são protegidas pelo middleware `auth`
 *     (JWT, com fallback legacy x-empresa-id durante a transição).
 *   - A rota /setup é PÚBLICA de propósito: é o endpoint de bootstrap que
 *     cria o primeiro utilizador (ainda não há token para a chamar). Em
 *     produção, deve ser desativada ou protegida por outro mecanismo após
 *     o setup inicial.
 */
const express = require('express');
const router = express.Router();

const { auth } = require('../middleware/auth');
const { isGestor, isAdmin, isAdminOuSuporte } = require('../middleware/requireRole');
const {
  getDashboard,
  getPropriedades,
  criarPropriedade,
  atualizarPropriedade,
  alternarEstadoPropriedade,
  eliminarPropriedade,
  getTarefas,
  getDadosCalendario,
  getEquipa,
  criarMembroEquipa,
  atualizarMembroEquipa,
  alternarEstadoMembro,
  impactoDesativarMembro,
  eliminarMembroEquipa,
  reportarFaltaSubita,
  registarBaixaProlongada,
  exportarTarefasCSV,
  getAuditoria,
  getWebhooks,
  reprocessarWebhook,
  // FIX (gestão de parceiros) — novo controller para listar parceiros B2B.
  getParceiros,
  // FIX (restrição lavandaria) — novo controller para listar fornecedores.
  getFornecedores,
  getContactoHospede,
} = require('../controllers/gestorController');
const { reportarAtrasoTarefa, criarTarefa, atribuirTarefa, reatribuirTarefa, atualizarEstadoTarefa, apagarTarefasFuturas, listarIndisponiveisData, autoAtribuirTarefas, criarTarefaEspontanea, listarDisponiveisTarefa, mudarDiaTarefa } = require('../controllers/tarefaController');
// CRUD de Modelos de Checklist (futuro: Modelos de Protocolo Clínico)
const { getProvaLimpeza, resolverAvaria } = require('../controllers/provaController');
const { listarModelos, criarModelo, obterModelo, atualizarModelo, apagarModelo } = require('../controllers/checklistController');
// Smoobu — importação/sincronização de propriedades (HF5) + reservas (HF7).
const { getPropriedadesSmoobu, importarPropriedades, sincronizarReservas, reconciliarCancelamentos } = require('../controllers/smoobuController');
// FIX (import/export excel) — Controller de importação/exportação de Excel.
const { exportarExcel } = require('../controllers/excelController');
const rgpd = require('../controllers/rgpdController');

// SEGURANÇA: a rota pública GET /setup foi removida (criava admin com password fixa).
// O admin inicial é criado por `seed-admin.js` (npm start / npm run seed:admin).

// Dashboard com dados reais.
router.get('/dashboard', auth, isGestor, getDashboard);

// Gestão de propriedades/salas da empresa. PROTEGIDO por JWT.
router.get('/propriedades', auth, isGestor, getPropriedades);
router.post('/propriedades', auth, isGestor, criarPropriedade);
router.put('/propriedades/:id', auth, isGestor, atualizarPropriedade);
// Pré-visualização da localização indicada à mão (devolve a morada sugerida do pino).
const localizacaoCtrl = require('../controllers/localizacaoController');
router.post('/propriedades/localizacao-manual/previsualizar', auth, isGestor, localizacaoCtrl.criarLimitePrevisualizacao(), localizacaoCtrl.previsualizarLocalizacaoManual);
router.patch('/propriedades/:id/estado', auth, isGestor, alternarEstadoPropriedade);
// FIX (hard-delete para admin) — DELETE com ?hard=true para hard-delete (só admin).
router.delete('/propriedades/:id', auth, isGestor, eliminarPropriedade);

// Aplica um checklist padrão a TODAS as propriedades ativas da empresa.
router.post('/propriedades/default-checklist', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const Propriedade = require('../models/Propriedade');
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }

    const CHECKLIST_PADRAO = [
      'Esvaziar lixo',
      'Trocar roupa da cama',
      'Trocar Toalhas',
      'Limpar chão',
      'Limpar vidros',
      'Limpar pó',
    ];

    const resultado = await Propriedade.updateMany(
      { empresa_id: empresaId },
      { $set: { checklist: CHECKLIST_PADRAO } }
    );

    return res.status(200).json({
      sucesso: true,
      message: `Checklist padrão aplicada a ${resultado.modifiedCount} propriedade(s).`,
      checklist: CHECKLIST_PADRAO,
      modificadas: resultado.modifiedCount,
      correspondidas: resultado.matchedCount,
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

// Smoobu — importação/sincronização de propriedades (HF5) + reservas (HF7).
// GET  /api/gestor/smoobu/propriedades — lista apartamentos do Smoobu (dropdown).
// POST /api/gestor/smoobu/propriedades — upsert em massa (cria novas + atualiza
//        morada/capacidade das existentes). Popula Propriedade.smoobu_id, essencial
//        para o webhook (HF4) fazer match de reservas → propriedades.
// POST /api/gestor/smoobu/sincronizar — backfill em massa de reservas (HF7):
//        puxa TODAS as reservas futuras do Smoobu (REST API + paginação) e
//        processa cada uma via processarReservaSmoobu (cria tarefas, cancela
//        reservas canceladas, idempotente). É o "motor" de sincronização.
router.get('/smoobu/propriedades', auth, isGestor, getPropriedadesSmoobu);
router.post('/smoobu/propriedades', auth, isAdminOuSuporte, importarPropriedades);
router.post('/smoobu/sincronizar', auth, isAdminOuSuporte, sincronizarReservas);
// Cancela limpezas de reservas já canceladas/bloqueadas no Smoobu cujo webhook foi ignorado.
router.post('/smoobu/reconciliar-cancelamentos', auth, isAdminOuSuporte, reconciliarCancelamentos);

// Calendário Geral de Operações — lista tarefas com filtro de datas.
router.get('/tarefas', auth, isGestor, getTarefas);

// Calendário Visual Avançado — endpoint unificado com filtros + populate.
router.get('/calendario/dados', auth, isGestor, getDadosCalendario);

// Exportação CSV de tarefas.
router.get('/tarefas/export', auth, isGestor, exportarTarefasCSV);

// FIX (import/export excel) — Exportação de reservas.
router.get('/reservas/exportar-excel', auth, isGestor, exportarExcel);

// Reportar atraso numa tarefa.
router.post('/tarefas/:id/atraso', auth, isGestor, reportarAtrasoTarefa);
// Prova da limpeza (fotos só ao abrir) e avarias (ciclo fechado).
router.get('/tarefas/:id/prova', auth, isGestor, getProvaLimpeza);
// Limpezas fechadas pelo sistema às 20:00 (por omissão últimos 7 dias).
router.get('/limpezas/fechadas-automaticamente', auth, isGestor, require('../controllers/fechoAutomaticoController').listarFechadasAutomaticamente);
router.patch('/tarefas/:id/avarias/:avariaId/resolver', auth, isGestor, resolverAvaria);

// Gestão manual de tarefas.
router.post('/tarefas', auth, isGestor, criarTarefa);
router.post('/tarefas/espontanea', auth, isGestor, criarTarefaEspontanea);
router.get('/tarefas/:id/disponiveis', auth, isGestor, listarDisponiveisTarefa);
router.patch('/tarefas/:id/data', auth, isGestor, mudarDiaTarefa);
router.patch('/tarefas/:id/atribuir', auth, isGestor, atribuirTarefa);
router.patch('/tarefas/:id/reatribuir', auth, isGestor, reatribuirTarefa);
router.patch('/tarefas/:id/estado', auth, isGestor, atualizarEstadoTarefa);

// Apagar tarefas futuras não concluídas (reset do calendário).
router.delete('/tarefas/futuras', auth, isAdminOuSuporte, apagarTarefasFuturas);

// Redistribuir limpezas futuras: simular (não escreve) e aplicar o mesmo plano (409 se os dados mudaram).
const redistribuir = require('../controllers/redistribuirController');
router.post('/tarefas/redistribuir/simular', auth, isAdminOuSuporte, redistribuir.simularRedistribuicao);
router.post('/tarefas/redistribuir/aplicar', auth, isAdminOuSuporte, redistribuir.aplicarRedistribuicao);

// Auto-atribuição em lote (corre o load balancer para todas as tarefas
// órfãs a partir de hoje).
router.post('/tarefas/auto-atribuir', auth, isGestor, autoAtribuirTarefas);

// Staff indisponíveis (férias/doença) numa data.
router.get('/tarefas/indisponiveis', auth, isGestor, listarIndisponiveisData);

// Gestão de equipa (utilizadores) da empresa. PROTEGIDO por JWT.
router.get('/equipa', auth, isGestor, getEquipa);
router.post('/equipa', auth, isGestor, criarMembroEquipa);
// FIX (gestão de parceiros) — rota dedicada para parceiros B2B.
router.get('/parceiros', auth, isGestor, getParceiros);
// Reservas dos proprietários marcadas pelo gestor em nome deles (mesma lógica que o portal do proprietário).
const gestorReservas = require('../controllers/gestorReservasController');
router.get('/parceiros/:id/propriedades', auth, isGestor, gestorReservas.listarPropriedades);
router.get('/parceiros/:id/reservas', auth, isGestor, gestorReservas.listarReservas);
router.post('/parceiros/:id/reservas', auth, isGestor, gestorReservas.criarReserva);
router.put('/parceiros/:id/reservas/:reservaId', auth, isGestor, gestorReservas.atualizarReserva);
router.delete('/parceiros/:id/reservas/:reservaId', auth, isGestor, gestorReservas.eliminarReserva);

// Calendários externos (Airbnb, Booking...) das casas da empresa: o gestor também pode ligá-los e decidir períodos.
const calGestor = require('../controllers/calendarioController').gestor;
const { protegerSegredo, setChaveSmoobu, estadoCredenciaisSmoobu, MSG_CREDENCIAIS_ILEGIVEIS } = require('../utils/segredoEmpresa');
router.get('/calendarios', auth, isGestor, calGestor.listar);
router.post('/calendarios/testar', auth, isGestor, calGestor.testar);
router.post('/calendarios', auth, isGestor, calGestor.criar);
router.put('/calendarios/:id', auth, isGestor, calGestor.substituir);
router.post('/calendarios/:id/atualizar', auth, isGestor, calGestor.atualizar);
router.post('/calendarios/:id/reativar', auth, isGestor, calGestor.reativar);
router.get('/calendarios/:id/impacto-remocao', auth, isGestor, calGestor.impacto);
router.delete('/calendarios/:id', auth, isGestor, calGestor.remover);
router.get('/calendarios/:id/leituras', auth, isGestor, calGestor.leituras);
router.patch('/calendarios/:id/estado', auth, isGestor, calGestor.estado);
router.get('/integracoes/resumo', auth, isGestor, calGestor.resumo);
router.get('/integracoes/contagem', auth, isGestor, calGestor.contagem);
router.get('/reservas-externas', auth, isGestor, calGestor.listarExternas);
router.post('/reservas-externas/lote', auth, isGestor, calGestor.lote);
router.post('/reservas-externas/:id/confirmar', auth, isGestor, calGestor.confirmar);
router.post('/reservas-externas/:id/bloqueio', auth, isGestor, calGestor.bloqueio);
router.post('/reservas-externas/:id/reabrir', auth, isGestor, calGestor.reabrir);

// FIX (restrição lavandaria) — rota dedicada para fornecedores (lavandarias).
router.get('/fornecedores', auth, isGestor, getFornecedores);
router.put('/equipa/:id', auth, isGestor, atualizarMembroEquipa);
router.patch('/equipa/:id/estado', auth, isGestor, alternarEstadoMembro);
router.get('/equipa/:id/impacto-desativar', auth, isGestor, impactoDesativarMembro);
router.delete('/equipa/:id', auth, isGestor, eliminarMembroEquipa);
// RGPD: exportar e apagar os dados pessoais de uma pessoa da equipa (art. 28.º, n.º 3, al. e).
router.get('/equipa/:id/exportar-dados', auth, isGestor, rgpd.exportarDadosMembro);
router.post('/equipa/:id/apagar-dados-pessoais', auth, isAdminOuSuporte, rgpd.apagarDadosMembro);

// Falta súbita — reatribuição de emergência.
router.post('/equipa/:id/falta-subita', auth, isGestor, reportarFaltaSubita);

// Baixa prolongada / férias — redistribuição de tarefas futuras.
router.post('/equipa/:id/baixa', auth, isGestor, registarBaixaProlongada);

// CRUD de Modelos de Checklist (futuro: Modelos de Protocolo Clínico).
router.get('/checklists', auth, isGestor, listarModelos);
router.post('/checklists', auth, isGestor, criarModelo);
router.get('/checklists/:id', auth, isGestor, obterModelo);
router.put('/checklists/:id', auth, isGestor, atualizarModelo);
router.delete('/checklists/:id', auth, isGestor, apagarModelo);

// Auditoria.
router.get('/auditoria', auth, isGestor, getAuditoria);

// Webhooks — logs de integrações externas (lista + reproccessamento manual).
router.get('/webhooks', auth, isGestor, getWebhooks);
// Email/telefone do hóspede: EXCLUSIVO do admin (RGPD), com registo em auditoria.
router.get('/tarefas/:id/contacto-hospede', auth, isAdmin, getContactoHospede);
router.post('/webhooks/:id/reprocessar', auth, isGestor, reprocessarWebhook);

// Kit de roupa limpa: regra geral da empresa e correção/anulação de uma entrega pelo gestor.
const kitRoupa = require('../controllers/kitRoupaController');
router.get('/kit-roupa', auth, isGestor, kitRoupa.obterRegra);
router.put('/kit-roupa', auth, isAdminOuSuporte, kitRoupa.guardarRegra);
router.patch('/tarefas/:id/kit', auth, isGestor, kitRoupa.registarGestor);

// Configurações do Gestor (tenant local).

// GET /api/gestor/configuracoes — devolve a configuração da empresa do gestor.
router.get('/configuracoes', auth, isGestor, async (req, res) => {
  try {
    const Empresa = require('../models/Empresa');
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }
    // FIX (status smoobu configs principais) — Inclui integracoes.smoobu no
    // select para a página principal de configurações poder mostrar o estado
    // real da integração (env var OU chave BD).
    const empresa = await Empresa.findById(empresaId)
      .select('nome nif morada telefone email integracoes.smoobu.api_key integracoes.smoobu.ativo integracoes.smoobu.ultima_sincronizacao integracoes.smoobu.ultimo_resultado +integracoes.smoobu.api_secret')
      .lean();
    if (!empresa) {
      return res.status(404).json({ erro: 'Empresa não encontrada.' });
    }
    const smoobu = empresa.integracoes?.smoobu || {};
    const temChaveBD = Boolean(smoobu.api_key && smoobu.api_key.trim());
    const cred = estadoCredenciaisSmoobu(smoobu, empresaId);
    return res.status(200).json({
      nome: empresa.nome,
      nif: empresa.nif || '',
      morada: empresa.morada || '',
      telefone: empresa.telefone || '',
      email: empresa.email || '',
      // FIX (status smoobu configs principais) — Estado real da integração
      // Smoobu: smoobu_ativo avalia estritamente a env var SMOOBU_API_KEY
      // (fonte de verdade quando o backend corre no Render) com fallback à
      // chave da BD. Isto resolve o bug em que o cliente via "Não configurada"
      // na página principal de configurações apesar de a API estar a funcionar.
      smoobu_api_key_mascarada: mascararApiKey(cred.chave),
      // Só verdadeiros se o valor existe E se consegue ler; `ilegivel` diz que há valor cifrado que o servidor não decifra.
      tem_api_key: cred.tem_chave,
      // O segredo nunca sai: só se existe (obrigatório no Smoobu desde 31/10/2026).
      tem_segredo: cred.tem_segredo,
      ilegivel: cred.ilegivel,
      mensagem_ilegivel: cred.ilegivel ? MSG_CREDENCIAIS_ILEGIVEIS : null,
      ultimo_resultado: smoobu.ultimo_resultado && smoobu.ultimo_resultado.em ? smoobu.ultimo_resultado : null,
      smoobu_ativo: Boolean(process.env.SMOOBU_API_KEY || temChaveBD),
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

/**
 * Se a chave ou o segredo guardados estão cifrados e ilegíveis, repor só um deles deixa o outro ilegível
 * (a ligação continuaria a falhar apesar de o ecrã dizer que existe). Devolve a mensagem de erro, ou null.
 * `novos`: { chave, segredo } = true se o pedido traz um valor novo (ou apaga) para esse campo.
 */
async function validarReposicaoCredenciais(empresaId, novos) {
  if (!novos.chave && !novos.segredo) return null;
  const Empresa = require('../models/Empresa');
  const emp = await Empresa.findById(empresaId).select('integracoes.smoobu.api_key +integracoes.smoobu.api_secret').lean();
  const e = estadoCredenciaisSmoobu(emp && emp.integracoes && emp.integracoes.smoobu, empresaId);
  if (!e.ilegivel) return null;
  const falta = [];
  if (e.chave_ilegivel && !novos.chave) falta.push('a chave');
  if (e.segredo_ilegivel && !novos.segredo) falta.push('o segredo');
  if (!falta.length) return null;
  return `A chave e o segredo do Smoobu estão guardados cifrados e o servidor não os consegue ler. Volta a escrever também ${falta.join(' e ')} do Smoobu (têm de ser repostos juntos), ou repõe as variáveis ICAL_CHAVES no Render.`;
}

// PUT /api/gestor/configuracoes — atualiza a configuração da empresa.
router.put('/configuracoes', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const Empresa = require('../models/Empresa');
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }
    const { nome, nif, morada, telefone, email, smoobu_api_key, smoobu_api_secret } = req.body || {};
    const update = {};
    const erroRepor = await validarReposicaoCredenciais(empresaId, {
      chave: typeof smoobu_api_key === 'string' && Boolean(smoobu_api_key.trim()),
      segredo: typeof smoobu_api_secret === 'string' && Boolean(smoobu_api_secret.trim()),
    });
    if (erroRepor) return res.status(400).json({ erro: erroRepor });
    // Chave e segredo do Smoobu (antes a página enviava a chave e ela era ignorada).
    if (typeof smoobu_api_key === 'string' && smoobu_api_key.trim()) {
      Object.assign(update, setChaveSmoobu(smoobu_api_key, empresaId));
      update['integracoes.smoobu.ativo'] = true;
    }
    if (typeof smoobu_api_secret === 'string' && smoobu_api_secret.trim()) {
      update['integracoes.smoobu.api_secret'] = protegerSegredo(smoobu_api_secret, empresaId, 'api_secret');
    }
    if (nome !== undefined) update.nome = String(nome).trim();
    if (nif !== undefined) update.nif = String(nif).trim();
    if (morada !== undefined) update.morada = String(morada).trim();
    if (telefone !== undefined) update.telefone = String(telefone).trim();
    if (email !== undefined) update.email = String(email).trim().toLowerCase();

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ erro: 'Nenhum campo para atualizar.' });
    }

    const empresa = await Empresa.findByIdAndUpdate(empresaId, { $set: update }, { new: true }).select('nome nif morada telefone email integracoes.smoobu.api_key integracoes.smoobu.ativo integracoes.smoobu.ultima_sincronizacao integracoes.smoobu.ultimo_resultado +integracoes.smoobu.api_secret').lean();
    if (!empresa) {
      return res.status(404).json({ erro: 'Empresa não encontrada.' });
    }
    // FIX (status smoobu configs principais) — Devolve também o estado do
    // Smoobu para o frontend atualizar a UI após guardar.
    const smoobu = empresa.integracoes?.smoobu || {};
    const temChaveBD = Boolean(smoobu.api_key && smoobu.api_key.trim());
    const cred = estadoCredenciaisSmoobu(smoobu, empresaId);
    return res.status(200).json({
      message: 'Configuração guardada com sucesso.',
      nome: empresa.nome,
      nif: empresa.nif || '',
      morada: empresa.morada || '',
      telefone: empresa.telefone || '',
      email: empresa.email || '',
      smoobu_api_key_mascarada: mascararApiKey(cred.chave),
      // Só verdadeiros se o valor existe E se consegue ler; `ilegivel` diz que há valor cifrado que o servidor não decifra.
      tem_api_key: cred.tem_chave,
      // O segredo nunca sai: só se existe (obrigatório no Smoobu desde 31/10/2026).
      tem_segredo: cred.tem_segredo,
      ilegivel: cred.ilegivel,
      mensagem_ilegivel: cred.ilegivel ? MSG_CREDENCIAIS_ILEGIVEIS : null,
      ultimo_resultado: smoobu.ultimo_resultado && smoobu.ultimo_resultado.em ? smoobu.ultimo_resultado : null,
      smoobu_ativo: Boolean(process.env.SMOOBU_API_KEY || temChaveBD),
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

// POST /api/gestor/configuracoes/forcar-daily-briefing — dispara para a empresa do gestor.
router.post('/configuracoes/forcar-daily-briefing', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const { executarBriefing } = require('../jobs/dailyBriefing');
    await executarBriefing();
    return res.status(200).json({ message: 'Daily Briefing executado.' });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro ao executar.' });
  }
});

// POST /api/gestor/configuracoes/forcar-agenda-amanha — dispara para a empresa do gestor.
router.post('/configuracoes/forcar-agenda-amanha', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const { executarAgendaAmanha } = require('../jobs/agendaAmanha');
    await executarAgendaAmanha();
    return res.status(200).json({ message: 'Agenda de Amanhã executada.' });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro ao executar.' });
  }
});

// ----------------------------------------------------------------
// HF6 — Configurações de Integrações e Rotinas (descentralizadas).
// ----------------------------------------------------------------
// A gestão da integração Smoobu (api_key, ativo) e das rotinas de
// sincronização (frequência, estado) passou a viver no All2gether.
// Estes endpoints permitem ao gestor configurar tudo no painel local,
// sem depender da Nave-Mãe (Autocell).

/**
 * Máscara a API key para o GET (nunca expor em claro).
 * Mostra só os últimos 4 chars: "••••••••1234".
 */
function mascararApiKey(chave) {
  if (!chave || typeof chave !== 'string') return '';
  if (chave.length <= 4) return '••••';
  return '••••••••' + chave.slice(-4);
}

// GET /api/gestor/configuracoes/integracoes — lê as configurações atuais.
router.get('/configuracoes/integracoes', auth, isGestor, async (req, res) => {
  try {
    const Empresa = require('../models/Empresa');
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }
    const empresa = await Empresa.findById(empresaId)
      .select('rotinas integracoes.smoobu.api_key integracoes.smoobu.ativo integracoes.smoobu.ultima_sincronizacao integracoes.smoobu.ultimo_resultado +integracoes.smoobu.api_secret')
      .lean();
    if (!empresa) {
      return res.status(404).json({ erro: 'Empresa não encontrada.' });
    }
    const smoobu = empresa.integracoes?.smoobu || {};
    const cred = estadoCredenciaisSmoobu(smoobu, empresaId);
    const rotinas = empresa.rotinas || {};
    return res.status(200).json({
      smoobu: {
        // NUNCA devolver a chave em claro — só mascarada + booleano `configurado`.
        api_key_mascarada: mascararApiKey(cred.chave),
        // `configurado`: há chave guardada (mesmo que cifrada e ilegível; ver `ilegivel`).
        configurado: Boolean(smoobu.api_key && smoobu.api_key.trim()),
        tem_api_key: cred.tem_chave,
        // O segredo nunca sai: só se existe E se consegue ler.
        tem_segredo: cred.tem_segredo,
        ilegivel: cred.ilegivel,
        mensagem_ilegivel: cred.ilegivel ? MSG_CREDENCIAIS_ILEGIVEIS : null,
        ativo: Boolean(smoobu.ativo),
        ultima_sincronizacao: smoobu.ultima_sincronizacao || null,
        ultimo_resultado: smoobu.ultimo_resultado && smoobu.ultimo_resultado.em ? smoobu.ultimo_resultado : null,
      },
      rotinas: {
        sincronizacao_automatica: Boolean(rotinas.sincronizacao_automatica),
        frequencia_horas: Number(rotinas.frequencia_horas) || 24,
      },
      // Indica se a env var fallback está ativa (para o frontend mostrar aviso
      // de que a chave da BD tem prioridade).
      env_var_ativa: Boolean(process.env.SMOOBU_API_KEY),
      // FIX (bug status smoobu) — smoobu_ativo avalia estritamente a env var
      // SMOOBU_API_KEY (fonte de verdade quando o backend corre no Render e a
      // API está a funcionar). Mantém-se o fallback à chave da BD para setups
      // multi-tenant que guardam a chave por empresa. Isto resolve o bug em que
      // o cliente via "Não configurada" apesar de a API estar a funcionar.
      smoobu_ativo: Boolean(
        process.env.SMOOBU_API_KEY || (smoobu.api_key && smoobu.api_key.trim())
      ),
      // FIX (google maps integration) — Indica se o Google Maps está configurado
      // (env var GOOGLE_MAPS_API_KEY no Render). O frontend usa este booleano
      // para mostrar/ocultar botões "Abrir no Google Maps" e links de navegação.
      google_maps_ativo: require('../utils/geocoding').googleMapsAtivo(),
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

// PUT /api/gestor/configuracoes/integracoes — atualiza as configurações.
//
// Body:
//   {
//     smoobu: {
//       api_key?: string,        // nova chave (opcional — se undefined, mantém)
//                               // se string vazia, limpa a chave.
//       ativo?: boolean,
//     },
//     rotinas: {
//       sincronizacao_automatica?: boolean,
//       frequencia_horas?: number,  // 1, 6, 12, 24
//     }
//   }
router.put('/configuracoes/integracoes', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const Empresa = require('../models/Empresa');
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }
    const { smoobu, rotinas } = req.body || {};

    const update = {};
    if (smoobu) {
      const erroRepor = await validarReposicaoCredenciais(empresaId, {
        chave: typeof smoobu.api_key === 'string',
        segredo: typeof smoobu.api_secret === 'string',
      });
      if (erroRepor) return res.status(400).json({ erro: erroRepor });
      if (typeof smoobu.api_key === 'string') {
        Object.assign(update, setChaveSmoobu(smoobu.api_key, empresaId));
      }
      // Segredo HMAC: undefined mantém, '' apaga.
      if (typeof smoobu.api_secret === 'string') {
        update['integracoes.smoobu.api_secret'] = protegerSegredo(smoobu.api_secret, empresaId, 'api_secret');
      }
      if (typeof smoobu.ativo === 'boolean') {
        update['integracoes.smoobu.ativo'] = smoobu.ativo;
      }
    }
    if (rotinas) {
      if (typeof rotinas.sincronizacao_automatica === 'boolean') {
        update['rotinas.sincronizacao_automatica'] = rotinas.sincronizacao_automatica;
      }
      if (rotinas.frequencia_horas !== undefined) {
        const freq = Number(rotinas.frequencia_horas);
        if (!Number.isFinite(freq) || freq < 1) {
          return res.status(400).json({ erro: 'frequencia_horas inválida (mínimo 1).' });
        }
        update['rotinas.frequencia_horas'] = Math.floor(freq);
      }
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ erro: 'Nenhum campo para atualizar.' });
    }

    const empresa = await Empresa.findByIdAndUpdate(
      empresaId,
      { $set: update },
      { new: true }
    )
      .select('rotinas integracoes.smoobu.api_key integracoes.smoobu.ativo integracoes.smoobu.ultima_sincronizacao integracoes.smoobu.ultimo_resultado +integracoes.smoobu.api_secret')
      .lean();

    if (!empresa) {
      return res.status(404).json({ erro: 'Empresa não encontrada.' });
    }

    const smoobuAtualizado = empresa.integracoes?.smoobu || {};
    const credAtual = estadoCredenciaisSmoobu(smoobuAtualizado, empresaId);
    const rotinasAtualizadas = empresa.rotinas || {};
    return res.status(200).json({
      message: 'Configurações de integrações guardadas com sucesso.',
      smoobu: {
        api_key_mascarada: mascararApiKey(credAtual.chave),
        configurado: Boolean(smoobuAtualizado.api_key && smoobuAtualizado.api_key.trim()),
        tem_api_key: credAtual.tem_chave,
        tem_segredo: credAtual.tem_segredo,
        ilegivel: credAtual.ilegivel,
        mensagem_ilegivel: credAtual.ilegivel ? MSG_CREDENCIAIS_ILEGIVEIS : null,
        ativo: Boolean(smoobuAtualizado.ativo),
        ultima_sincronizacao: smoobuAtualizado.ultima_sincronizacao || null,
      },
      rotinas: {
        sincronizacao_automatica: Boolean(rotinasAtualizadas.sincronizacao_automatica),
        frequencia_horas: Number(rotinasAtualizadas.frequencia_horas) || 24,
      },
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

// POST /api/gestor/configuracoes/integracoes/testar — testa a ligação ao Smoobu (só leitura).
router.post('/configuracoes/integracoes/testar', auth, isAdminOuSuporte, async (req, res) => {
  try {
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    const { testarLigacaoSmoobu } = require('../controllers/smoobuController');
    return res.status(200).json(await testarLigacaoSmoobu(empresaId));
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno.' });
  }
});

module.exports = router;
