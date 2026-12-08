/**
 * Kit de roupa limpa: parte com base de dados (regra da empresa, leitura em lote, registo atómico, avisos).
 * O cálculo puro vive em utils/kitRoupa.js.
 */
const mongoose = require('mongoose');
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const K = require('./kitRoupa');
const H = require('./horario');
const { MSG_CONFLITO } = require('./concorrencia');

/** Campos da casa que o cálculo precisa (usar nos populate/select). */
const CAMPOS_CASA = 'nome fornecedor_id tipologia capacidade_hospedes kit_roupa_ajuste';

async function carregarRegra(empresaId) {
  const empresa = await Empresa.findById(empresaId).select('kit_roupa').lean();
  return K.regraEfetiva(empresa);
}

/**
 * Junta `kit` (DTO) a cada tarefa lean com `propriedade_id` populado (com CAMPOS_CASA).
 * A nota/ajuste da casa não segue para o cliente (só o resultado). Devolve a regra usada.
 */
async function anexarKits(tarefas, empresaId, regraDada) {
  const regra = regraDada || (await carregarRegra(empresaId));
  for (const t of tarefas) {
    const casa = t.propriedade_id && typeof t.propriedade_id === 'object' ? t.propriedade_id : null;
    t.kit = casa ? K.kitDaTarefa(t, casa, regra) : null;
    if (casa && casa.kit_roupa_ajuste !== undefined) delete casa.kit_roupa_ajuste;
  }
  return regra;
}

const texto = (kit) => kit.frase_falta;

async function avisarParcial({ tarefa, casa, kit }) {
  try {
    const { avisarGestores } = require('./notificar');
    const assinatura = kit.linhas.filter((l) => l.falta > 0).map((l) => `${l.peca_id}:${l.falta}`).join(',');
    await avisarGestores(
      tarefa.empresa_id,
      'Entrega parcial de roupa',
      `${casa.nome}: falta ${texto(kit)}.`,
      '/gestor/tarefas',
      { chave: `kit_parcial:${tarefa._id}:${assinatura}` }
    );
  } catch (e) {
    console.error('⚠️  kit parcial (aviso):', e.message);
  }
}

/**
 * Regista, corrige ou desfaz a entrega. `fornecedorId` (lavandaria) restringe às casas dela.
 * Devolve { status, body }. A escrita é um único updateOne condicional ao `rev` (409 se mudou entretanto).
 */
async function registarEntrega({ tarefaId, empresaId, utilizador, fornecedorId, corpo }) {
  if (!mongoose.isValidObjectId(tarefaId)) return { status: 400, body: { erro: 'ID de tarefa inválido.' } };
  const naoEncontrada = { status: 404, body: { erro: 'Tarefa não encontrada (ou não tens acesso a ela).' } };
  const tarefa = await Tarefa.findOne({ _id: tarefaId, empresa_id: empresaId, tipo: 'limpeza' }).lean();
  if (!tarefa) return naoEncontrada;
  const casa = await Propriedade.findOne({ _id: tarefa.propriedade_id, empresa_id: empresaId }).select(CAMPOS_CASA).lean();
  if (!casa) return naoEncontrada;
  if (fornecedorId && String(casa.fornecedor_id || '') !== String(fornecedorId)) return naoEncontrada;

  const regra = await carregarRegra(empresaId);
  const plano = K.planearEscrita({ tarefa, casa, regra, corpo });
  if (plano.erro) return { status: plano.status, body: { erro: plano.erro } };

  const filtro = { _id: tarefa._id, empresa_id: empresaId, estado: { $ne: 'cancelada' } };
  if (plano.rev === 0) filtro.kit_roupa = { $exists: false };
  else filtro['kit_roupa.rev'] = plano.rev;

  let r;
  if (plano.acao === 'desfazer') {
    r = await Tarefa.updateOne(filtro, { $unset: { kit_roupa: 1 }, $set: { roupa_entregue: false } });
  } else {
    const kit = {
      rev: plano.rev + 1,
      ...plano.kit,
      entregue_em: new Date(),
      entregue_por: utilizador && utilizador.id && mongoose.isValidObjectId(utilizador.id) ? utilizador.id : null,
      origem: fornecedorId ? 'lavandaria' : 'gestor',
    };
    r = await Tarefa.updateOne(filtro, { $set: { kit_roupa: kit, roupa_entregue: kit.estado === 'entregue' } }, { runValidators: true });
  }
  if (!r.matchedCount) return { status: 409, body: { erro: MSG_CONFLITO, codigo: 'CONFLITO_CONCORRENCIA' } };

  const depois = await Tarefa.findById(tarefa._id).lean();
  const dto = K.kitDaTarefa(depois, casa, regra);
  if (plano.acao === 'gravar' && plano.kit.estado === 'parcial' && dto) await avisarParcial({ tarefa, casa, kit: dto });
  return {
    status: 200,
    body: {
      mensagem: plano.acao === 'desfazer' ? 'Entrega desfeita.' : plano.kit.estado === 'entregue' ? 'Roupa marcada como entregue.' : 'Entrega parcial registada.',
      tarefa: { _id: depois._id, roupa_entregue: depois.roupa_entregue === true, kit: dto },
    },
  };
}

/** Hóspedes aumentaram depois de haver entrega: avisa o gestor e a lavandaria. O kit entregue não muda. */
async function avisarSeHospedesAumentaram(t) {
  if (!t || !t.kit_roupa || t.estado === 'cancelada') return false;
  const atual = [t.hospedes, t.detalhes_reserva && t.detalhes_reserva.pax].find((v) => Number.isInteger(v) && v > 0);
  if (!atual || atual <= (t.kit_roupa.hospedes || 0)) return false;
  const regra = await carregarRegra(t.empresa_id);
  if (!regra.avisar_mais_hospedes) return false;
  const casa = await Propriedade.findById(t.propriedade_id).select('nome fornecedor_id').lean();
  if (!casa || !casa.fornecedor_id) return false;
  const { avisarGestores, notificarSino } = require('./notificar');
  const msg = `${casa.nome}: os hóspedes passaram de ${t.kit_roupa.hospedes} para ${atual} depois da entrega da roupa. O kit entregue não mudou.`;
  const chave = `kit_hosp:${t._id}:${atual}`;
  await avisarGestores(t.empresa_id, 'Mais hóspedes depois da entrega', msg, '/gestor/tarefas', { chave });
  await notificarSino(casa.fornecedor_id, msg, { tipo: 'aviso', url: '/fornecedor/tarefas', empresa_id: t.empresa_id ? String(t.empresa_id) : null, chave });
  return true;
}

/**
 * Aviso aos gestores: casas com lavandaria, limpeza no intervalo, sem tipologia e sem hóspedes (kit estimado
 * às cegas). Uma vez por casa (chave). Respeita a opção «avisar_tipologia_em_falta» da empresa.
 */
async function avisarTipologiaEmFalta(inicio, fim) {
  const casas = await Propriedade.find({ fornecedor_id: { $ne: null }, ativo: true, tipologia: null }).select(CAMPOS_CASA + ' empresa_id').lean();
  if (casas.length === 0) return { avisadas: 0 };
  const porId = new Map(casas.map((c) => [String(c._id), c]));
  const tarefas = await Tarefa.find({ propriedade_id: { $in: casas.map((c) => c._id) }, tipo: 'limpeza', data: { $gte: inicio, $lt: fim }, estado: { $ne: 'cancelada' } })
    .select('propriedade_id tipo tipo_limpeza hospedes detalhes_reserva.pax empresa_id').lean();
  const regras = new Map();
  const { avisarGestores } = require('./notificar');
  const feitas = new Set();
  for (const t of tarefas) {
    const casa = porId.get(String(t.propriedade_id));
    if (!casa || feitas.has(String(casa._id))) continue;
    const ek = String(t.empresa_id);
    if (!regras.has(ek)) regras.set(ek, await carregarRegra(t.empresa_id));
    const regra = regras.get(ek);
    if (!regra.avisar_tipologia_em_falta || !K.levaKit(t, casa, regra)) continue;
    if (!K.hospedesEQuartos(t, casa, regra).sem_dados) continue;
    feitas.add(String(casa._id));
    await avisarGestores(t.empresa_id, 'Falta a tipologia da casa', `${casa.nome} não tem tipologia nem hóspedes: o kit de roupa é uma estimativa. Preenche a tipologia na casa.`, '/gestor/propriedades', { chave: `kit_tipologia:${casa._id}` });
  }
  return { avisadas: feitas.size };
}

/** Totais da carrinha de hoje e de amanhã (Lisboa) a partir da lista já com `kit`. */
function carrinhas(tarefas, agora = new Date()) {
  const hoje = H.hojeLisboa(agora);
  const amanha = H.somarDiasISO(hoje, 1);
  const dia = (d) => tarefas.filter((t) => H.hojeLisboa(new Date(t.data)) === d).map((t) => ({ tarefa: t, kit: t.kit }));
  return {
    hoje: { dia: hoje, ...K.totaisCarrinha(dia(hoje)) },
    amanha: { dia: amanha, ...K.totaisCarrinha(dia(amanha)) },
  };
}

module.exports = { CAMPOS_CASA, carregarRegra, anexarKits, registarEntrega, avisarSeHospedesAumentaram, avisarTipologiaEmFalta, carrinhas };
