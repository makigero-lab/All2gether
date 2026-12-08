/**
 * Kit de roupa limpa — endpoints.
 *  Gestor:      GET/PUT /api/gestor/kit-roupa (regra geral), PATCH /api/gestor/tarefas/:id/kit (corrigir/desfazer)
 *  Lavandaria:  PATCH /api/fornecedor/tarefas/:id/kit (e o adaptador antigo /roupa, em fornecedorController)
 * A lógica vive em utils/kitRoupa.js (pura) e utils/kitRoupaServico.js (base de dados).
 */
const mongoose = require('mongoose');
const Empresa = require('../models/Empresa');
const K = require('../utils/kitRoupa');
const S = require('../utils/kitRoupaServico');
const { responderConflito } = require('../utils/concorrencia');
const { registarAuditoria } = require('../utils/auditoria');

function empresaDe(req, res) {
  const id = req.user && req.user.empresa_id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ erro: 'empresa_id em falta no token.' });
    return null;
  }
  return id;
}

exports.obterRegra = async (req, res) => {
  try {
    const empresaId = empresaDe(req, res);
    if (!empresaId) return;
    const regra = await S.carregarRegra(empresaId);
    return res.status(200).json({ regra, padrao: K.REGRA_PADRAO });
  } catch (err) {
    console.error('❌ kit.obterRegra:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

exports.guardarRegra = async (req, res) => {
  try {
    const empresaId = empresaDe(req, res);
    if (!empresaId) return;
    const atual = await S.carregarRegra(empresaId);
    const v = K.validarRegra(req.body, atual);
    if (v.erro) return res.status(400).json({ erro: v.erro });
    const versaoVista = req.body.versao;
    if (!Number.isInteger(versaoVista) || versaoVista < 0) return res.status(400).json({ erro: 'Versão em falta (atualiza a página).' });

    const filtro = { _id: empresaId };
    if (versaoVista === 0) filtro.kit_roupa = { $exists: false };
    else filtro['kit_roupa.versao'] = versaoVista;
    const r = await Empresa.updateOne(
      filtro,
      { $set: { kit_roupa: { ...v.valor, versao: versaoVista + 1, atualizado_em: new Date(), atualizado_por: req.user.id } } },
      { runValidators: true }
    );
    if (!r.matchedCount) return responderConflito(res, 'As configurações do kit acabaram de ser alteradas; atualiza a página.');
    registarAuditoria({
      utilizador_id: req.user.id, utilizador_nome: req.user.nome || 'Gestor', empresa_id: empresaId,
      acao: 'atualizar', recurso: 'kit_roupa', descricao: 'Regra do kit de roupa atualizada',
      detalhes: { pecas: v.valor.pecas.length, tipos: v.valor.tipos_limpeza },
    });
    return res.status(200).json({ regra: await S.carregarRegra(empresaId) });
  } catch (err) {
    console.error('❌ kit.guardarRegra:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

function responderRegisto(res, r) {
  if (r.status === 409 && r.body && r.body.codigo === 'CONFLITO_CONCORRENCIA') return responderConflito(res, r.body.erro);
  return res.status(r.status).json(r.body);
}

/** PATCH /api/gestor/tarefas/:id/kit */
exports.registarGestor = async (req, res) => {
  try {
    const empresaId = empresaDe(req, res);
    if (!empresaId) return;
    return responderRegisto(res, await S.registarEntrega({ tarefaId: req.params.id, empresaId, utilizador: req.user, corpo: req.body }));
  } catch (err) {
    console.error('❌ kit.registarGestor:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/** PATCH /api/fornecedor/tarefas/:id/kit */
exports.registarLavandaria = async (req, res) => {
  try {
    const empresaId = empresaDe(req, res);
    if (!empresaId) return;
    return responderRegisto(res, await S.registarEntrega({ tarefaId: req.params.id, empresaId, utilizador: req.user, fornecedorId: req.user.id, corpo: req.body }));
  } catch (err) {
    console.error('❌ kit.registarLavandaria:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};
