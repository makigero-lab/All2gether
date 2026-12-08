/**
 * Acesso a dados do motor de atribuição (UM só sítio).
 *
 * O motor (`atribuicaoAutomatica`, `loadBalancer`, `scheduler`, `casaAtiva`) lê a agenda, as pessoas, as ausências e as casas
 * através das funções deste módulo. Por defeito cada função faz exatamente a consulta ao Mongo que já fazia.
 * Dentro de `correrEmMemoria(store, fn)` (AsyncLocalStorage) as MESMAS funções respondem a partir de uma cache carregada
 * de uma vez (`carregarStore`), e as escritas do planeamento ficam em memória: as regras do motor não mudam, só deixa de
 * haver uma ida à base por limpeza (eram ~79 comandos Mongo por limpeza; com 20 ms de RTT isso são minutos).
 *
 * Na redistribuição das limpezas futuras, o plano é feito em memória e só as diferenças vão para a base (ver redistribuirFuturas.js).
 */
const { AsyncLocalStorage } = require('async_hooks');
const { comMembro } = require('./equipaTarefa');

const als = new AsyncLocalStorage();
const memoria = () => als.getStore() || null;
const S = (v) => (v === null || v === undefined ? null : String(v && v._id ? v._id : v));
const T = (d) => new Date(d).getTime();
const noDia = (t, range) => T(t.data) >= T(range.start) && T(t.data) < T(range.end);
const semCancelada = (t) => t.estado !== 'cancelada';

/** Campos da tarefa que o planeamento pode alterar (os únicos que se escrevem no fim). */
const CAMPOS_PLANO = ['utilizador_id', 'equipa_atribuida', 'estado', 'data', 'tempo_viagem_minutos', 'pessoas_em_falta', 'motivo_nao_atribuicao', 'oferta_estado'];
const FALTA = Symbol('sem-valor');
const copiar = (t) => ({ ...t, equipa_atribuida: Array.isArray(t.equipa_atribuida) ? [...t.equipa_atribuida] : t.equipa_atribuida });

function correrEmMemoria(store, fn) { return als.run(store, fn); }

/* Índices em memória: limpezas por pessoa (membro = responsável ou da equipa, como `comMembro`), na ordem de carga. */
function membrosDe(t) {
  const resp = S(t.utilizador_id);
  if (resp === null) return [];
  const out = [resp];
  for (const x of t.equipa_atribuida || []) { const k = S(x); if (!out.includes(k)) out.push(k); }
  return out;
}
/** Põe/atualiza a limpeza nos índices (chamar sempre que o plano a altera). */
function indexar(m, t) {
  const antigos = t.__m || [];
  const novos = membrosDe(t);
  for (const u of antigos) if (!novos.includes(u)) m.porPessoa.get(u)?.delete(t);
  for (const u of novos) { if (!m.porPessoa.has(u)) m.porPessoa.set(u, new Set()); m.porPessoa.get(u).add(t); }
  t.__m = novos;
}
/** Limpezas da pessoa, pela ordem original de carga (o desempate de ordenações igual ao varrimento linear). */
function daPessoa(m, uid) {
  const set = m.porPessoa.get(S(uid));
  return set ? [...set].sort((a, b) => a.__ord - b.__ord) : [];
}

/* ------------------------------ leituras ------------------------------ */

async function propriedadePorId(id, select = null) {
  const m = memoria();
  if (m) return m.propriedades.get(S(id)) || null;
  const Propriedade = require('../models/Propriedade');
  const q = Propriedade.findById(id);
  if (select) q.select(select);
  return q.lean();
}

async function utilizadorPorId(id, select = null) {
  const m = memoria();
  if (m) return m.utilizadores.get(S(id)) || null;
  const Utilizador = require('../models/Utilizador');
  const q = Utilizador.findById(id);
  if (select) q.select(select);
  return q.lean();
}

async function staffAtivos(empresaId) {
  const m = memoria();
  if (m) return (m.staff = m.staff || [...m.utilizadores.values()]).filter((u) => u.role === 'staff' && u.ativo === true && (u.eliminado_em === null || u.eliminado_em === undefined) && S(u.empresa_id) === S(empresaId));
  const Utilizador = require('../models/Utilizador');
  return Utilizador.find({ empresa_id: empresaId, role: 'staff', ativo: true, eliminado_em: null }).lean();
}

/** Ids (distintos) das pessoas com ausência ativa que cobre parte do dia. */
async function ausentesNoDia(ids, range) {
  const ESTADOS = ['aprovada', 'pendente_emergencia'];
  const m = memoria();
  if (m) {
    const alvo = new Set(ids.map(S));
    const out = new Map();
    for (const a of m.ausencias) {
      if (alvo.has(S(a.utilizador_id)) && ESTADOS.includes(a.estado) && T(a.data_inicio) < T(range.end) && T(a.data_fim) >= T(range.start)) out.set(S(a.utilizador_id), a.utilizador_id);
    }
    return [...out.values()];
  }
  const Ausencia = require('../models/Ausencia');
  return Ausencia.find({ utilizador_id: { $in: ids }, estado: { $in: ESTADOS }, data_inicio: { $lt: range.end }, data_fim: { $gte: range.start } }).distinct('utilizador_id');
}

/** Limpezas (não canceladas) da pessoa nesse dia, com as coordenadas da casa (para o «mesmo prédio»). */
async function tarefasDaPessoaNoDia(uid, range) {
  const m = memoria();
  if (m) {
    return daPessoa(m, uid).filter((t) => noDia(t, range) && semCancelada(t)).map((t) => {
      const p = m.propriedades.get(S(t.propriedade_id));
      return { _id: t._id, propriedade_id: p ? { _id: p._id, coordenadas: p.coordenadas } : null };
    });
  }
  const Tarefa = require('../models/Tarefa');
  return Tarefa.find(comMembro({ data: { $gte: range.start, $lt: range.end }, estado: { $nin: ['cancelada'] } }, uid))
    .select('propriedade_id').populate({ path: 'propriedade_id', select: 'coordenadas' }).lean();
}

async function contarDaPessoaNaCasaNoDia(uid, propriedadeId, range) {
  const m = memoria();
  if (m) {
    const casa = S(propriedadeId);
    return daPessoa(m, uid).filter((t) => S(t.propriedade_id) === casa && noDia(t, range) && semCancelada(t)).length;
  }
  const Tarefa = require('../models/Tarefa');
  return Tarefa.countDocuments(comMembro({ propriedade_id: propriedadeId, data: { $gte: range.start, $lt: range.end }, estado: { $nin: ['cancelada'] } }, uid));
}

/** Minutos de limpeza da pessoa na semana [inicio, fim) (inclui concluídas; não canceladas). */
async function minutosNaSemana(empresaId, uid, inicio, fim) {
  const m = memoria();
  if (m) {
    let total = 0;
    for (const t of daPessoa(m, uid)) {
      if (S(t.empresa_id) === S(empresaId) && T(t.data) >= T(inicio) && T(t.data) < T(fim) && semCancelada(t)) total += typeof t.tempo_limpeza_minutos === 'number' ? t.tempo_limpeza_minutos : 0;
    }
    return total;
  }
  const Tarefa = require('../models/Tarefa');
  const { oid } = require('./loadBalancer');
  const res = await Tarefa.aggregate([
    { $match: { empresa_id: oid(empresaId), $or: [{ utilizador_id: oid(uid) }, { utilizador_id: { $ne: null }, equipa_atribuida: oid(uid) }], data: { $gte: inicio, $lt: fim }, estado: { $nin: ['cancelada'] } } },
    { $group: { _id: null, total: { $sum: '$tempo_limpeza_minutos' } } },
  ]);
  return res.length > 0 ? res[0].total : 0;
}

/** Agenda (limpezas lean, com a casa populada: coordenadas e nome) de uma pessoa num dia, por hora, no máximo 50. */
async function agendaDaPessoa(uid, range, excluirTarefaId = null) {
  const m = memoria();
  if (m) {
    return daPessoa(m, uid)
      .filter((t) => noDia(t, range) && semCancelada(t) && (!excluirTarefaId || S(t._id) !== S(excluirTarefaId)))
      .sort((a, b) => T(a.data) - T(b.data))
      .slice(0, 50)
      .map((t) => {
        const p = m.propriedades.get(S(t.propriedade_id));
        return { ...t, propriedade_id: p ? { _id: p._id, coordenadas: p.coordenadas, nome: p.nome } : null };
      });
  }
  const Tarefa = require('../models/Tarefa');
  const filtro = { data: { $gte: range.start, $lt: range.end }, estado: { $nin: ['cancelada'] } };
  if (excluirTarefaId) filtro._id = { $ne: excluirTarefaId };
  return Tarefa.find(comMembro(filtro, uid)).populate({ path: 'propriedade_id', select: 'coordenadas nome' }).sort({ data: 1 }).limit(50).lean();
}

/** Tempo de viagem entre duas casas. Em memória nunca chama o Google Maps: usa a cache ou o Haversine (e conta as faltas). */
async function tempoViagem(origem, destino, dataRef) {
  const { calcularTempoViagemReal } = require('./distancia');
  const m = memoria();
  if (!m) return calcularTempoViagemReal(origem, destino, dataRef);
  const r = await calcularTempoViagemReal(origem, destino, dataRef, { soCache: true });
  if (r && r.semCache) m.viagensSemCache++;
  return r;
}

/* ------------------------- libertar capacidade (VIP) ------------------------- */

/**
 * A última limpeza (atribuída, do mesmo dia, que o gestor não fixou) desta pessoa, para libertar capacidade.
 * Em memória só se libertam limpezas do próprio plano: as restantes (manutenções, fixadas, etc.) ficam como estão.
 */
async function tarefaParaLibertar(empresaId, uid, range) {
  const m = memoria();
  if (m) {
    const lista = daPessoa(m, uid).filter((t) => m.candidatas.has(S(t._id)) && S(t.empresa_id) === S(empresaId) && noDia(t, range) && t.estado === 'atribuida' && t.data_ajustada_gestor !== true);
    lista.sort((a, b) => T(b.data) - T(a.data));
    return lista[0] || null;
  }
  const Tarefa = require('../models/Tarefa');
  return Tarefa.findOne(comMembro({ empresa_id: empresaId, data: { $gte: range.start, $lt: range.end }, estado: 'atribuida', data_ajustada_gestor: { $ne: true } }, uid)).sort({ data: -1 });
}

async function gravarTarefa(doc) {
  const m = memoria();
  if (m) { m.sujas.add(S(doc._id)); indexar(m, doc); return; }
  await doc.save();
}

/* ------------------------------ escritas do plano ------------------------------ */

async function atualizarTarefas(ids, set) {
  const m = memoria();
  if (m) { for (const id of ids) { const t = m.porId.get(S(id)); Object.assign(t, set); m.sujas.add(S(id)); indexar(m, t); } return; }
  const Tarefa = require('../models/Tarefa');
  await Tarefa.updateMany({ _id: { $in: ids } }, { $set: set });
}

async function atualizarTarefa(id, set) {
  const m = memoria();
  if (m) { const t = m.porId.get(S(id)); Object.assign(t, set); m.sujas.add(S(id)); indexar(m, t); return; }
  const Tarefa = require('../models/Tarefa');
  await Tarefa.updateOne({ _id: id }, { $set: set });
}

/** Em memória: define as limpezas que o plano pode alterar (as replaneadas; nunca as fixadas pelo gestor). */
function marcarReplaneadas(ids) {
  const m = memoria();
  if (m) m.candidatas = new Set(ids.map(S));
}

/* ------------------------------ store em memória ------------------------------ */

const PROJ_TAREFA = 'empresa_id propriedade_id utilizador_id equipa_atribuida data estado tipo tempo_limpeza_minutos tempo_viagem_minutos data_ajustada_gestor desatribuida_manual iniciada_em pessoas_em_falta motivo_nao_atribuicao oferta_estado updatedAt';
const PROJ_TAREFA_CAND = '-fotos_conclusao -avarias.fotos -fotos';
const PROJ_UTILIZADOR = 'empresa_id role ativo eliminado_em dias_folga folgas_rotativas exclusivo_preferenciais propriedades_alocadas nome';
const PROJ_PROPRIEDADE = 'empresa_id nome coordenadas ativo parceiro_id equipa_preferencial funcionario_preferencial_id staff_necessario tempo_limpeza_minutos';

/**
 * Carrega de uma vez tudo o que o motor lê para planear [desde, ate): as limpezas do período e das semanas completas que
 * entram na carga semanal (mais o dia anterior), as pessoas, as ausências e as casas da empresa.
 * `candidatas` são as limpezas a replanear (documentos lean completos); ficam no store como cópias, para o plano as alterar
 * sem tocar nos originais (que servem de «antes»).
 */
async function carregarStore({ empresaId, desde, ate, candidatas, session = null }) {
  const Tarefa = require('../models/Tarefa');
  const Utilizador = require('../models/Utilizador');
  const Ausencia = require('../models/Ausencia');
  const Propriedade = require('../models/Propriedade');
  const dia = 86400000;
  const ini = new Date(desde);
  const segunda = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth(), ini.getUTCDate() - ((ini.getUTCDay() + 6) % 7)));
  const de = new Date(segunda.getTime() - dia);
  const ultimo = new Date((ate ? new Date(ate).getTime() : ini.getTime() + dia) - dia);
  const proxSegunda = new Date(Date.UTC(ultimo.getUTCFullYear(), ultimo.getUTCMonth(), ultimo.getUTCDate() + (7 - ((ultimo.getUTCDay() + 6) % 7))));
  const com = (q) => (session ? q.session(session) : q);

  // Em sequência: uma sessão de transação não aceita comandos em paralelo.
  const tarefas = await com(Tarefa.find({ empresa_id: empresaId, data: { $gte: de, $lt: proxSegunda } }).select(PROJ_TAREFA).lean());
  const utilizadores = await com(Utilizador.find({ empresa_id: empresaId }).select(PROJ_UTILIZADOR).lean());
  const propriedades = await com(Propriedade.find({ empresa_id: empresaId }).select(PROJ_PROPRIEDADE).lean());
  const ausencias = await com(Ausencia.find({
    utilizador_id: { $in: utilizadores.map((u) => u._id) },
    estado: { $in: ['aprovada', 'pendente_emergencia'] },
    data_inicio: { $lt: proxSegunda },
    data_fim: { $gte: de },
  }).select('utilizador_id estado data_inicio data_fim').lean());

  const porCand = new Map(candidatas.map((t) => [S(t._id), t]));
  const lista = tarefas.map((t) => copiar(porCand.get(S(t._id)) || t));
  const presentes = new Set(lista.map((t) => S(t._id)));
  for (const t of candidatas) if (!presentes.has(S(t._id))) lista.push(copiar(t)); // candidata fora da janela (não devia acontecer)
  const porId = new Map(lista.map((t) => [S(t._id), t]));
  const store = {
    tarefas: lista,
    porPessoa: new Map(),
    porId,
    candidatas: new Set(), // só as REPLANEADAS (ver marcarReplaneadas): as fixadas pelo gestor ficam congeladas
    utilizadores: new Map(utilizadores.map((u) => [S(u._id), u])),
    propriedades: new Map(propriedades.map((p) => [S(p._id), p])),
    ausencias,
    originais: new Map(lista.map((t) => [S(t._id), copiar(t)])),
    sujas: new Set(),
    viagensSemCache: 0,
  };
  lista.forEach((t, i) => { t.__ord = i; indexar(store, t); });
  return store;
}

const mesmoValor = (a, b, campo) => {
  if (campo === 'equipa_atribuida') return (a || []).map(S).join() === (b || []).map(S).join();
  if (campo === 'data') return (a ? T(a) : null) === (b ? T(b) : null);
  if (campo === 'utilizador_id') return S(a) === S(b);
  return (a === undefined ? null : a) === (b === undefined ? null : b);
};

/** Estado final de uma limpeza no plano (só os campos que o plano mexe). */
function estadoFinal(store, id) {
  const t = store.porId.get(S(id));
  return { utilizador_id: t.utilizador_id || null, equipa_atribuida: t.equipa_atribuida || [], estado: t.estado, data: t.data, tempo_viagem_minutos: t.tempo_viagem_minutos || 0, pessoas_em_falta: t.pessoas_em_falta || 0, motivo_nao_atribuicao: t.motivo_nao_atribuicao ?? null };
}

/** Só as diferenças: { id, antes, set } por limpeza cujos campos do plano mudaram. */
function diferencas(store) {
  const out = [];
  // Garantia: nada fora do plano se grava (nem para dar lugar à equipa preferida).
  const fora = [...store.sujas].filter((id) => !store.candidatas.has(id));
  if (fora.length) {
    console.error(`❌ [redistribuir] o plano tocou em ${fora.length} limpeza(s) fora das replaneadas: ${fora.join(', ')}. Nada é gravado.`);
    throw new Error('O plano alterou limpezas fora do plano; nada foi gravado.');
  }
  for (const id of store.sujas) {
    const orig = store.originais.get(id);
    const cur = store.porId.get(id);
    const set = {};
    for (const c of CAMPOS_PLANO) if (!mesmoValor(orig[c], cur[c], c)) set[c] = cur[c] === undefined ? null : cur[c];
    if (Object.keys(set).length) out.push({ id: cur._id, antes: orig, set });
  }
  return out;
}

module.exports = {
  correrEmMemoria, carregarStore, marcarReplaneadas, diferencas, estadoFinal, CAMPOS_PLANO, FALTA, PROJ_TAREFA_CAND,
  propriedadePorId, utilizadorPorId, staffAtivos, ausentesNoDia, tarefasDaPessoaNoDia, contarDaPessoaNaCasaNoDia,
  minutosNaSemana, agendaDaPessoa, tempoViagem, tarefaParaLibertar, gravarTarefa, atualizarTarefas, atualizarTarefa,
};
