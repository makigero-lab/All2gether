/**
 * Fornecedor Controller — Portal da Lavandaria (FIX: portal lavandaria).
 *
 * O fornecedor (lavandaria) vê as tarefas dos próximos 7 dias de TODAS as
 * propriedades da sua empresa, e regista o kit de roupa limpa entregue em cada
 * limpeza (utils/kitRoupa.js); `roupa_entregue` significa «kit completo».
 *
 * Segurança: o filtro é estritamente por `empresa_id = req.user.empresa_id`.
 * O fornecedor não vê tarefas de outras empresas (multi-tenant isolation).
 */

const mongoose = require('mongoose');
const Tarefa = require('../models/Tarefa');
const Propriedade = require('../models/Propriedade');
const H = require('../utils/horario');
const K = require('../utils/kitRoupa');
const S = require('../utils/kitRoupaServico');
const { responderConflito } = require('../utils/concorrencia');

/* ------------------------------------------------------------------ */
/* GET /api/fornecedor/tarefas — Lista tarefas dos próximos 7 dias     */
/* (dia de Lisboa) com o kit de cada limpeza e a carrinha de hoje/amanhã */
/* ------------------------------------------------------------------ */
exports.listarTarefas = async (req, res) => {
  try {
    const fornecedorId = req.user && req.user.id;
    const empresaId = req.user && req.user.empresa_id;
    if (!fornecedorId || !empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }

    // O fornecedor só vê tarefas das propriedades que lhe estão explicitamente atribuídas (não é global).
    const propriedadesAtribuidas = await Propriedade.find({
      fornecedor_id: fornecedorId,
      empresa_id: empresaId,
      ativo: true,
    })
      .select('_id')
      .lean();

    const propriedadeIds = propriedadesAtribuidas.map((p) => p._id);

    if (propriedadeIds.length === 0) {
      return res.status(200).json({ tarefas: [], carrinha: null });
    }

    // Hoje e os 6 dias seguintes, pelo dia de calendário de Lisboa (não o de UTC).
    const agora = new Date();
    const hoje = H.hojeLisboa(agora);
    const inicio = H.limitesDiaLisboa(hoje).ini;
    const fim = H.limitesDiaLisboa(H.somarDiasISO(hoje, 7)).ini;

    const regra = await S.carregarRegra(empresaId);
    // Só limpezas que levam kit (mesmo critério do contador do gestor e do aviso da véspera).
    const tarefas = await Tarefa.find({
      empresa_id: empresaId,
      propriedade_id: { $in: propriedadeIds },
      data: { $gte: inicio, $lt: fim },
      estado: { $ne: 'cancelada' },
      ...K.filtroTipoComKit(regra, { incluirComEntrega: true }), // com entrega registada fica visível, mesmo que o tipo mude
    })
      .populate({
        path: 'propriedade_id',
        select: 'morada ' + S.CAMPOS_CASA,
      })
      .select(
        'data estado tipo tipo_limpeza hospedes detalhes_reserva.pax roupa_entregue kit_roupa sacos_roupa_suja propriedade_id tempo_limpeza_minutos'
      )
      .sort({ data: 1 })
      .lean();

    await S.anexarKits(tarefas, empresaId, regra);
    for (const t of tarefas) {
      // A lavandaria vê o resultado (kit), não quem registou nem a auditoria.
      if (t.kit_roupa) delete t.kit_roupa.entregue_por;
      if (t.detalhes_reserva) delete t.detalhes_reserva;
    }

    return res.status(200).json({ tarefas, carrinha: S.carrinhas(tarefas, agora) });
  } catch (err) {
    console.error('❌ fornecedor.listarTarefas:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/* ------------------------------------------------------------------ */
/* PATCH /api/fornecedor/tarefas/:id/roupa — adaptador do contrato antigo */
/* { roupa_entregue: true } = kit completo; false = desfazer; sem valor = alternar. */
/* ------------------------------------------------------------------ */
exports.marcarRoupaEntregue = async (req, res) => {
  try {
    const empresaId = req.user && req.user.empresa_id;
    if (!empresaId) {
      return res.status(400).json({ erro: 'empresa_id em falta no token.' });
    }
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ erro: 'ID de tarefa inválido.' });
    }
    const atual = await Tarefa.findOne({ _id: id, empresa_id: empresaId }).select('roupa_entregue kit_roupa.rev').lean();
    if (!atual) return res.status(404).json({ erro: 'Tarefa não encontrada (ou não tens acesso a ela).' });
    const quer = typeof req.body?.roupa_entregue === 'boolean' ? req.body.roupa_entregue : !atual.roupa_entregue;
    const r = await S.registarEntrega({
      tarefaId: id,
      empresaId,
      utilizador: req.user,
      fornecedorId: req.user.id,
      corpo: { acao: quer ? 'entregar' : 'desfazer', rev: (atual.kit_roupa && atual.kit_roupa.rev) || 0 },
    });
    if (r.status === 409 && r.body.codigo === 'CONFLITO_CONCORRENCIA') return responderConflito(res, r.body.erro);
    return res.status(r.status).json(r.body);
  } catch (err) {
    console.error('❌ fornecedor.marcarRoupaEntregue:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};
