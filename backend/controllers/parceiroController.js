/**
 * Parceiro Controller — All2gether (Fase 3 / HF17)
 *
 * Controller para o Portal de Parceiros B2B. Permite que utilizadores
 * externos (role 'parceiro') criem as suas próprias propriedades manuais
 * e agendem limpezas espontâneas sem depender do Smoobu.
 *
 * Rotas (montadas em /api/parceiro):
 *   POST /propriedades — criar casa manual
 *   POST /tarefas      — criar limpeza manual/espontânea
 *   GET  /propriedades — listar as suas propriedades
 *   GET  /tarefas      — listar as suas tarefas
 *
 * Segurança: todas as rotas são protegidas por auth + isParceiro.
 * O parceiro só pode ver/gerir propriedades e tarefas que ele criou
 * (filtro por parceiro_id = req.user.id).
 */

const { moradaParaApi } = require('../utils/calendarioExterno/moradaCurta');
const mongoose = require('mongoose');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const { localizarMorada } = require('../utils/localizacaoPropriedade');
const { derivarMoradaEstruturada, validarMorada } = require('../utils/morada');
/**
 * POST /api/parceiro/propriedades
 *
 * Cria uma propriedade manual associada ao parceiro autenticado.
 *
 * Body:
 *   nome: String (obrigatório)
 *   morada: String (obrigatório)
 *   tempo_limpeza_minutos: Number (opcional, default 45)
 *   capacidade_hospedes: Number (opcional)
 *
 * A propriedade é criada com:
 *   - origem: 'manual'
 *   - smoobu_id: null (não vem do Smoobu)
 *   - parceiro_id: req.user.id (o parceiro que a criou)
 *   - empresa_id: req.user.empresa_id (a empresa do parceiro)
 *   - coordenadas: geocoding automático via Nominatim (best-effort)
 */
async function criarPropriedade(req, res) {
  try {
    const parceiroId = req.user && req.user.id;
    const empresaId = req.user && req.user.empresa_id;
    if (!parceiroId || !empresaId) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const { nome, morada, tempo_limpeza_minutos, capacidade_hospedes } = req.body || {};

    if (!nome || !String(nome).trim()) {
      return res.status(400).json({ erro: 'nome é obrigatório.' });
    }
    if (morada === undefined || morada === null || (typeof morada === 'string' && !morada.trim())) {
      return res.status(400).json({ erro: 'morada é obrigatória.' });
    }
    const moradaValida = validarMorada(morada);
    if (!moradaValida.ok) return res.status(400).json({ erro: moradaValida.erro, codigo: 'MORADA_INVALIDA' });

    // Geocoding best-effort (não bloqueia se falhar).
    const loc = await localizarMorada(moradaValida.valor);

    const novaPropriedade = await Propriedade.create({
      nome: String(nome).trim(),
      morada: moradaValida.valor,
      morada_estruturada: derivarMoradaEstruturada(moradaValida.valor),
      geocoding_tentado_em: new Date(),
      coordenadas: loc.coordenadas,
      coordenadas_precisao: loc.coordenadas_precisao,
      morada_localizada: loc.morada_localizada,
      empresa_id: empresaId,
      tempo_limpeza_minutos: Number(tempo_limpeza_minutos) || 45,
      capacidade_hospedes: capacidade_hospedes != null ? Number(capacidade_hospedes) : null,
      origem: 'manual',
      smoobu_id: null,
      parceiro_id: parceiroId,
      ativo: true,
      // Pessoas por defeito: particular ou T2+ = 2 (tipologia/cliente_particular opcionais).
      ...(() => {
        const { lerCamposCasa, decidirPessoas } = require('../utils/pessoasCasa');
        const c = lerCamposCasa(req.body).set;
        return { ...c, ...decidirPessoas({ ...c, staff_necessario_manual: false }, undefined) };
      })(),
    });

    console.log(
      `🏠 [Parceiro] propriedade "${novaPropriedade.nome}" criada por parceiro ${parceiroId}.`
    );

    return res.status(201).json({ propriedade: novaPropriedade });
  } catch (err) {
    console.error('❌ parceiroController.criarPropriedade:', err.message);
    return res.status(500).json({ erro: 'Erro interno.' });
  }
}

/**
 * GET /api/parceiro/propriedades
 *
 * Lista as propriedades criadas pelo parceiro autenticado.
 */
async function listarPropriedades(req, res) {
  try {
    const parceiroId = req.user && req.user.id;
    if (!parceiroId) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const propriedades = await Propriedade.find({
      parceiro_id: parceiroId,
      ativo: true,
    })
      .select('nome morada morada_estruturada coordenadas tempo_limpeza_minutos capacidade_hospedes origem smoobu_id')
      .lean();

    // Acrescenta rua e localidade (só das casas dele) para o ecrã distinguir casas com o mesmo nome.
    return res.status(200).json({ propriedades: propriedades.map((p) => ({ ...p, ...moradaParaApi(p) })) });
  } catch (err) {
    console.error('❌ parceiroController.listarPropriedades:', err.message);
    return res.status(500).json({ erro: 'Erro interno.' });
  }
}

/**
 * POST /api/parceiro/tarefas
 *
 * Cria uma tarefa de limpeza manual/espontânea associada a uma propriedade
 * do parceiro. A tarefa fica com estado 'por_atribuir' — o gestor da empresa
 * é responsável por atribuir a um staff (ou o load balancer pode ser
 * invocado posteriormente).
 *
 * Body:
 *   propriedade_id: String (obrigatório — tem de pertencer ao parceiro)
 *   data: String "YYYY-MM-DD" (obrigatório)
 *   observacoes: String (opcional)
 *   tempo_limpeza_minutos: Number (opcional, usa o da propriedade se não vier)
 */
async function criarTarefa(req, res) {
  try {
    const parceiroId = req.user && req.user.id;
    const empresaId = req.user && req.user.empresa_id;
    if (!parceiroId || !empresaId) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const { propriedade_id, data, observacoes, tempo_limpeza_minutos } = req.body || {};

    if (!propriedade_id || !mongoose.isValidObjectId(propriedade_id)) {
      return res.status(400).json({ erro: 'propriedade_id é obrigatório e deve ser um ID válido.' });
    }
    if (!data) {
      return res.status(400).json({ erro: 'data é obrigatória (formato YYYY-MM-DD).' });
    }

    // Valida que a propriedade pertence ao parceiro.
    const propriedade = await Propriedade.findOne({
      _id: propriedade_id,
      parceiro_id: parceiroId,
      ativo: true,
    }).lean();

    if (!propriedade) {
      return res.status(404).json({
        erro: 'Propriedade não encontrada (ou não pertence a este proprietário).',
      });
    }

    // Valida a data.
    const dataTarefa = new Date(data);
    if (isNaN(dataTarefa.getTime())) {
      return res.status(400).json({ erro: 'data inválida.' });
    }

    // Cria a tarefa manual.
    const novaTarefa = await Tarefa.create({
      empresa_id: empresaId,
      propriedade_id: propriedade._id,
      smoobu_reserva_id: null, // tarefa manual — sem reserva Smoobu
      origem: 'manual',
      origem_parceiro: true, // pedido do próprio proprietário: as notas dele voltam-lhe e vão à equipa
      utilizador_id: null, // por atribuir — o gestor ou LB decide
      data: dataTarefa,
      tempo_limpeza_minutos: Number(tempo_limpeza_minutos) || propriedade.tempo_limpeza_minutos || 45,
      tipo: 'limpeza',
      estado: 'por_atribuir',
      observacoes: observacoes ? String(observacoes).trim() : '',
      checklist: propriedade.checklist || [],
    });

    console.log(
      `🧹 [Parceiro] tarefa manual ${novaTarefa._id} criada por parceiro ${parceiroId} ` +
        `para propriedade "${propriedade.nome}" em ${dataTarefa.toISOString().slice(0, 10)}.`
    );

    return res.status(201).json({ tarefa: novaTarefa });
  } catch (err) {
    console.error('❌ parceiroController.criarTarefa:', err.message);
    return res.status(500).json({ erro: 'Erro interno.' });
  }
}

/**
 * GET /api/parceiro/tarefas
 *
 * Lista as tarefas criadas pelo parceiro (via propriedades que lhe pertencem).
 */
async function listarTarefas(req, res) {
  try {
    const parceiroId = req.user && req.user.id;
    if (!parceiroId) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    // Busca os IDs das propriedades do parceiro.
    const propriedadesIds = await Propriedade.find({
      parceiro_id: parceiroId,
    })
      .select('_id')
      .lean();

    if (propriedadesIds.length === 0) {
      return res.status(200).json({ tarefas: [] });
    }

    const tarefas = await Tarefa.find({
      propriedade_id: { $in: propriedadesIds.map((p) => p._id) },
      origem: 'manual',
      // Manutenções (avarias reportadas pelo staff) são internas: o parceiro não as vê.
      tipo: { $ne: 'manutencao' },
    })
      .populate('propriedade_id', 'nome morada')
      // FIX (portal lavandaria) — Inclui hospedes (bug latente: não era enviado)
      // e os novos campos de roupa para o portal do fornecedor.
      .select('data estado tipo observacoes origem_parceiro hospedes tempo_limpeza_minutos origem roupa_entregue sacos_roupa_suja')
      .sort({ data: -1 })
      .lean();

    return res.status(200).json({ tarefas });
  } catch (err) {
    console.error('❌ parceiroController.listarTarefas:', err.message);
    return res.status(500).json({ erro: 'Erro interno.' });
  }
}


/* ================================================================== */
/* HF23 — Reservas Manuais (Portal do Parceiro)                       */
/* A lógica vive em utils/reservasParceiro.js (partilhada com o gestor */
/* e com a importação por iCal); aqui só ficam os handlers HTTP.      */
/* ================================================================== */

const R = require('../utils/reservasParceiro');

const enviar = (res, r) => res.status(r.status).json(r.body);

async function criarReserva(req, res) {
  const parceiroId = req.user && req.user.id;
  const empresaId = req.user && req.user.empresa_id;
  if (!parceiroId || !empresaId) return res.status(401).json({ erro: 'Não autenticado.' });
  return enviar(res, await R.criarReservaComLimpeza({ parceiroId, empresaId, body: req.body }));
}

async function listarReservas(req, res) {
  const parceiroId = req.user && req.user.id;
  if (!parceiroId) return res.status(401).json({ erro: 'Não autenticado.' });
  return enviar(res, await R.listarReservasServico(parceiroId));
}

async function atualizarReserva(req, res) {
  const parceiroId = req.user && req.user.id;
  return enviar(res, await R.atualizarReservaServico({ parceiroId, id: req.params.id, body: req.body }));
}

async function eliminarReserva(req, res) {
  const parceiroId = req.user && req.user.id;
  return enviar(res, await R.eliminarReservaServico({ parceiroId, id: req.params.id }));
}

module.exports = {
  limpezasDoDia: R.limpezasDoDia,
  textoDuplicada: R.textoDuplicada,
  validarDatas: R.validarDatas,
  criarPropriedade,
  listarPropriedades,
  criarTarefa,
  listarTarefas,
  criarReserva,
  listarReservas,
  atualizarReserva,
  eliminarReserva,
};
