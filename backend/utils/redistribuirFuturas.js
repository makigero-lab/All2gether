/**
 * Redistribuição das limpezas futuras (motor real, planeado EM MEMÓRIA).
 *
 * `planear` refaz a atribuição das limpezas futuras que ainda não começaram e que o gestor não fixou
 * (ver `scripts/reatribuir-futuras.js` para as regras). Tem dois modos:
 *  - sobre a ligação atual (o script, sobre uma CÓPIA da base): lê e escreve na base como sempre;
 *  - EM MEMÓRIA (`planearEmMemoria`, usado pela aplicação): carrega de uma vez as limpezas do período e das semanas que contam
 *    para a carga, as pessoas, as ausências e as casas, planeia com o MESMO motor sem idas à base (ver `dadosMotor.js`) e devolve
 *    só as diferenças. O Google Maps nunca é chamado (cache ou Haversine).
 *      simular = planear em memória (não escreve nada, nem precisa de transação);
 *      aplicar = transação CURTA: lê (snapshot), planeia, confere o hash com o que o gestor viu e grava só as diferenças num
 *                `bulkWrite`. Se alguma limpeza mudou entretanto, o Mongo dá conflito de escrita, a transação repete,
 *                o plano já é outro e o hash recusa (409). Tudo ou nada.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');

const H = require('./horario');
const { ORIGENS, reservasPorTarefa, origemDaLimpeza, fixadaPeloGestor } = require('./origemLimpeza');
const dados = require('./dadosMotor');

const hh = (d) => (H.temHoraReal(d) ? H.hhmm(H.minutosLocais(d)) : '00:00');
const dia = (d) => new Date(d).toISOString().slice(0, 10);
const ESTADOS_CANDIDATOS = ['atribuida', 'por_atribuir', 'nao_atribuida'];
/** Plano em memória: se demorar mais do que isto, pára com uma mensagem clara em vez de prender o servidor. */
const LIMITE_PLANO_MS = 30000;

class ErroRedistribuir extends Error {
  constructor(status, codigo, mensagem) { super(mensagem); this.status = status; this.codigo = codigo; }
}

function filtroCandidatas(desde, empresaId = null, ate = null) {
  const data = { $gte: desde };
  if (ate) data.$lt = ate;
  const f = {
    tipo: 'limpeza',
    estado: { $in: ESTADOS_CANDIDATOS },
    iniciada_em: null,
    desatribuida_manual: { $ne: true },
    data,
  };
  if (empresaId) f.empresa_id = empresaId;
  return f;
}

/** Amanhã (Lisboa) à meia-noite UTC: o período por defeito. */
function amanha(agora = new Date()) {
  const hojeLx = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(agora);
  return new Date(new Date(`${hojeLx}T00:00:00Z`).getTime() + 86400000);
}

/** Candidatas (lean) da empresa/período. */
const lerCandidatas = (desde, empresaId, ate, { session = null, leve = false } = {}) => {
  const Tarefa = require('../models/Tarefa');
  const q = Tarefa.find(filtroCandidatas(desde, empresaId, ate));
  if (leve) q.select(dados.PROJ_TAREFA_CAND);
  if (session) q.session(session);
  return q.lean();
};

/**
 * Plano com o motor real, na ligação (ou sessão) atual: lê e escreve na base. Usado pelo script, sobre uma cópia.
 * `opcoes`: { empresaId, ate, prazoMs }. `info` recebe contagens por origem.
 */
async function planear(desde, info = {}, opcoes = {}) {
  const todas = await lerCandidatas(desde, opcoes.empresaId, opcoes.ate);
  return planearCore({ todas, info, prazoMs: opcoes.prazoMs });
}

/**
 * Corpo do plano. `todas` são as candidatas (lean, intocadas: servem de «antes»). `props` (Map) vem do store em memória; sem ele
 * lê-se da base. `ceder`: devolve o controlo ao servidor entre limpezas (o plano em memória é só CPU).
 */
async function planearCore({ todas, info = {}, prazoMs = null, props = null, ceder = false }) {
  const Propriedade = require('../models/Propriedade');
  const { planearAtribuicao } = require('./atribuicaoAutomatica');
  const { idsEquipa } = require('./equipaTarefa');
  const limite = prazoMs ? Date.now() + prazoMs : null;

  // As que o gestor fixou à mão ficam como estão (e continuam a ocupar a agenda).
  const reservas = await reservasPorTarefa(todas);
  info.porOrigem = Object.fromEntries(ORIGENS.map((o) => [o, { total: 0, fixadas_pelo_gestor: 0, a_preencher_a_hora_fixa: 0, recalculadas: 0, mudam: 0 }]));
  const origemDe = new Map();
  const horaFixaDe = new Set();
  const cands = [];
  for (const t of todas) {
    const reserva = reservas.get(String(t._id));
    const o = origemDaLimpeza(t, reserva);
    origemDe.set(String(t._id), o);
    info.porOrigem[o].total++;
    if (fixadaPeloGestor(t, reserva, H.temHoraReal)) {
      info.porOrigem[o].fixadas_pelo_gestor++;
      // Limitação: depois de receber pessoa na 1.ª passagem, esta limpeza deixa de ser candidata (o modelo não distingue
      // pessoa posta pela automação da posta pelo gestor), pelo que a 1.ª->2.ª passagem pode ainda trocar algumas; a 3.ª = 2.ª.
      // Fixada e sem pessoa: procura-se quem caiba à hora que o gestor pôs (a hora nunca muda).
      if (!t.utilizador_id && !(t.equipa_atribuida && t.equipa_atribuida.length) && H.temHoraReal(t.data)) {
        info.porOrigem[o].a_preencher_a_hora_fixa++;
        horaFixaDe.add(String(t._id));
        cands.push(t);
      }
    } else { info.porOrigem[o].recalculadas++; cands.push(t); }
  }
  info.origemDe = origemDe;
  if (!props) props = new Map((await Propriedade.find({ _id: { $in: [...new Set(cands.map((t) => String(t.propriedade_id)))] } }).lean()).map((p) => [String(p._id), p]));
  const porDia = new Map();
  for (const t of cands) {
    const k = `${t.empresa_id}|${dia(t.data)}`;
    porDia.set(k, [...(porDia.get(k) || []), t]);
  }
  // Limpa TODAS as candidatas de uma vez, antes de planear o primeiro dia. Se cada dia só limpasse as suas, a carga
  // semanal (e o «mesmo prédio»/rotação) de um dia contava as limpezas dos outros dias no estado em que estavam
  // (já refeitas, ou ainda as antigas): o resultado dependia do ponto de partida e nunca convergia.
  // Assim o plano só depende do que não muda (fixadas, em curso, ausências), e repetir dá o mesmo.
  dados.marcarReplaneadas(cands.map((t) => t._id)); // em memória, só estas podem ser alteradas (também ao libertar capacidade)
  await dados.atualizarTarefas(cands.map((t) => t._id), { utilizador_id: null, equipa_atribuida: [], pessoas_em_falta: 0, estado: 'por_atribuir', motivo_nao_atribuicao: null });
  const plano = [];
  for (const k of [...porDia.keys()].sort((a, b) => a.split('|')[1].localeCompare(b.split('|')[1]))) {
    const lista = porDia.get(k);
    // Casas com mais pessoas primeiro; depois a hora SÓ se o gestor a fixou (as outras horas são resultado do motor
    // numa passagem anterior e mudariam a ordem de uma passagem para a seguinte); por fim o id.
    const horaDe = (t) => (horaFixaDe.has(String(t._id)) ? new Date(t.data).getTime() : 0);
    lista.sort((a, b) => {
      const sa = Number(props.get(String(a.propriedade_id))?.staff_necessario) || 1;
      const sb = Number(props.get(String(b.propriedade_id))?.staff_necessario) || 1;
      return sb - sa || horaDe(a) - horaDe(b) || String(a._id).localeCompare(String(b._id));
    });
    for (const t of lista) {
      if (limite && Date.now() > limite) throw new ErroRedistribuir(422, 'PLANO_DEMASIADO_LONGO', 'O período é demasiado grande para redistribuir de uma vez. Escolhe um período mais curto (campo "Até").');
      if (ceder) await new Promise((r) => setImmediate(r));
      const prop = props.get(String(t.propriedade_id));
      const novo = { utilizador_id: null, equipa_atribuida: [], estado: 'por_atribuir', data: t.data, tempo_viagem_minutos: 0, pessoas_em_falta: 0, motivo_nao_atribuicao: 'Propriedade não encontrada' };
      if (prop) {
        const p = await planearAtribuicao({ empresaId: t.empresa_id, propriedade: prop, dia: new Date(`${dia(t.data)}T00:00:00Z`), tempoLimpeza: t.tempo_limpeza_minutos || prop.tempo_limpeza_minutos || 45, ...(horaFixaDe.has(String(t._id)) ? { horaFixa: new Date(t.data), tarefaId: t._id } : {}) });
        Object.assign(novo, {
          utilizador_id: p.utilizador_id || null,
          equipa_atribuida: p.equipa_atribuida || [],
          estado: p.estado,
          data: p.estado === 'atribuida' ? p.data : t.data,
          tempo_viagem_minutos: p.tempo_viagem_minutos || 0,
          pessoas_em_falta: p.faltam || 0,
          motivo_nao_atribuicao: p.estado === 'atribuida' ? null : p.motivo_nao_atribuicao,
        });
      }
      if (!novo.utilizador_id) { novo.equipa_atribuida = []; novo.pessoas_em_falta = 0; }
      const grava = { ...novo };
      // Equipa completa: a oferta de vaga que estivesse aberta já não faz sentido.
      if (novo.estado === 'atribuida' && !novo.pessoas_em_falta && t.oferta_estado === 'aberta') grava.oferta_estado = 'fechada';
      await dados.atualizarTarefa(t._id, grava);
      plano.push({ antes: t, depois: { ...novo, equipa: idsEquipa(novo) } });
    }
  }
  return plano;
}

/**
 * Plano em memória: uma leitura (em bloco) e nenhuma escrita. Com `session`, as leituras fazem parte da transação.
 * Devolve { plano, diferencas, viagensSemCache }; `plano[].depois` é o estado FINAL de cada limpeza.
 */
async function planearEmMemoria(empresaId, desde, ate, { session = null } = {}) {
  const { idsEquipa } = require('./equipaTarefa');
  const todas = await lerCandidatas(desde, empresaId, ate, { session, leve: true });
  const store = await dados.carregarStore({ empresaId, desde, ate, candidatas: todas, session });
  const info = {};
  const plano = await dados.correrEmMemoria(store, () => planearCore({ todas, info, prazoMs: LIMITE_PLANO_MS, props: store.propriedades, ceder: true }));
  // O estado final pode diferir do que o plano devolveu na hora (uma limpeza planeada pode ser libertada para dar lugar à equipa preferida).
  for (const p of plano) { const f = dados.estadoFinal(store, p.antes._id); p.depois = { ...f, equipa: idsEquipa(f) }; }
  return { plano, diferencas: dados.diferencas(store), viagensSemCache: store.viagensSemCache, info };
}

const equipaAntes = (a) => [...new Set([a.utilizador_id, ...(a.equipa_atribuida || [])].filter(Boolean).map(String))];

/** O que mudou numa limpeza (pessoa, hora, ou só estado). */
function diferenca(a, d) {
  const eA = equipaAntes(a).sort().join();
  const eD = [...new Set((d.equipa || []).map(String))].sort().join();
  const pessoa = eA !== eD;
  const hora = hh(a.data) !== hh(d.data);
  return { pessoa, hora, estado: a.estado !== d.estado, mudou: pessoa || hora || a.estado !== d.estado };
}

/**
 * Impressão digital do plano: o que cada limpeza era (id, casa, estado, dia/hora, equipa, duração) e o que passa a ser.
 * Só entram campos que contam para o plano (marcar a checklist, por exemplo, não muda o hash). Se entre a simulação e a
 * aplicação chegou uma reserva, mudou uma limpeza, uma ausência ou uma casa, o plano muda e o hash também.
 */
function hashPlano(plano, desde, ate) {
  const h = crypto.createHash('sha256');
  h.update(`${dia(desde)}|${ate ? dia(ate) : ''}\n`);
  const eq = (ids) => [...new Set((ids || []).map(String))].sort().join();
  const linhas = plano.map(({ antes: a, depois: d }) => [
    String(a._id), String(a.propriedade_id), a.estado, new Date(a.data).toISOString(), eq(equipaAntes(a)), a.tempo_limpeza_minutos || 0, a.data_ajustada_gestor ? 1 : 0,
    d.estado, new Date(d.data).toISOString(), eq(d.equipa), d.pessoas_em_falta || 0,
  ].join('|')).sort();
  h.update(linhas.join('\n'));
  return h.digest('hex');
}

/** Nomes das pessoas e das casas de um plano (só da empresa dada). */
async function nomesDoPlano(plano, empresaId) {
  const Utilizador = require('../models/Utilizador');
  const Propriedade = require('../models/Propriedade');
  const ids = new Set();
  for (const { antes, depois } of plano) { equipaAntes(antes).forEach((i) => ids.add(i)); (depois.equipa || []).forEach((i) => ids.add(String(i))); }
  const us = await Utilizador.find({ empresa_id: empresaId, _id: { $in: [...ids] } }).select('nome').lean();
  const ps = await Propriedade.find({ empresa_id: empresaId, _id: { $in: [...new Set(plano.map((p) => String(p.antes.propriedade_id)))] } }).select('nome').lean();
  return {
    pessoas: new Map(us.map((u) => [String(u._id), u.nome])),
    casas: new Map(ps.map((p) => [String(p._id), p.nome])),
  };
}

/** Resumo, lista das mudanças e totais por pessoa, para mostrar ao gestor. */
function resumirPlano(plano, { pessoas, casas }) {
  const nomeDe = (id) => pessoas.get(String(id)) || 'Pessoa removida';
  const nomes = (ids) => ids.map(nomeDe);
  const mudancas = [];
  const porPessoa = new Map();
  const toca = (id) => { const k = String(id); if (!porPessoa.has(k)) porPessoa.set(k, { id: k, nome: nomeDe(k), entra: 0, sai: 0, muda_hora: 0 }); return porPessoa.get(k); };
  let mudamPessoa = 0; let mudamHora = 0; let semNinguem = 0; let perdemEquipa = 0;
  for (const { antes: a, depois: d } of plano) {
    const eA = equipaAntes(a);
    const eD = [...new Set((d.equipa || []).map(String))];
    const dif = diferenca(a, d);
    if (d.estado !== 'atribuida') semNinguem++;
    if (a.estado === 'atribuida' && d.estado !== 'atribuida') perdemEquipa++;
    if (!dif.mudou) continue;
    if (dif.pessoa) mudamPessoa++; else if (dif.hora) mudamHora++;
    for (const m of eA) if (!eD.includes(m)) toca(m).sai++;
    for (const m of eD) if (!eA.includes(m)) toca(m).entra++;
    for (const m of eD) if (eA.includes(m) && dif.hora) toca(m).muda_hora++;
    mudancas.push({
      id: String(a._id), dia: dia(a.data), casa: casas.get(String(a.propriedade_id)) || 'Casa',
      de: nomes(eA), para: nomes(eD), hora_antes: hh(a.data), hora_depois: hh(d.data),
      estado_antes: a.estado, estado_depois: d.estado, muda_pessoa: dif.pessoa, muda_hora: dif.hora,
    });
  }
  mudancas.sort((x, y) => x.dia.localeCompare(y.dia) || x.hora_depois.localeCompare(y.hora_depois) || x.casa.localeCompare(y.casa));
  const afetadas = [...porPessoa.values()].sort((x, y) => x.nome.localeCompare(y.nome));
  return {
    resumo: {
      candidatas: plano.length,
      mudam: mudancas.length,
      mudam_de_pessoa: mudamPessoa,
      mudam_so_de_hora: mudamHora,
      ficam_sem_ninguem: semNinguem,
      perdem_a_equipa_que_tinham: perdemEquipa,
      pessoas_afetadas: afetadas.length,
    },
    mudancas,
    por_pessoa: afetadas,
  };
}

/** Um texto por pessoa (só quem mudou): saiu, entrou, ou a hora mudou. */
function avisosDoPlano(plano, casas) {
  const avisos = new Map();
  const juntar = (id, txt) => { const l = avisos.get(String(id)) || []; if (!l.includes(txt)) avisos.set(String(id), [...l, txt]); };
  for (const { antes: a, depois: d } of plano) {
    const eA = equipaAntes(a);
    const eD = [...new Set((d.equipa || []).map(String))];
    const casa = casas.get(String(a.propriedade_id)) || 'uma casa';
    const dTxt = new Date(a.data).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
    for (const m of eA) if (!eD.includes(m)) juntar(m, `saíste da limpeza de ${casa} (${dTxt})`);
    for (const m of eD) if (!eA.includes(m)) juntar(m, `nova limpeza: ${casa} a ${dTxt} às ${hh(d.data)}`);
    for (const m of eD) if (eA.includes(m) && hh(a.data) !== hh(d.data)) juntar(m, `${casa} a ${dTxt} passou para as ${hh(d.data)}`);
  }
  return avisos;
}

/** Simula: plano em memória. Não escreve nada. */
async function simular(empresaId, desde, ate = null) {
  const r = await planearEmMemoria(empresaId, desde, ate);
  const nomes = await nomesDoPlano(r.plano, empresaId);
  return { ...resumirPlano(r.plano, nomes), hash: hashPlano(r.plano, desde, ate), desde: dia(desde), ate: ate ? dia(ate) : null, viagens_sem_cache: r.viagensSemCache };
}

/**
 * Aplica: transação curta. Lê (snapshot), planeia em memória, confere o hash com o que o gestor viu e grava só as diferenças
 * num bulkWrite. Tudo ou nada; se uma limpeza mudou entretanto, conflito de escrita -> a transação repete -> o hash já não bate -> 409.
 */
async function aplicar(empresaId, desde, ate, hashEsperado) {
  const Tarefa = require('../models/Tarefa');
  let r = null;
  let hash = null;
  try {
    await mongoose.connection.transaction(async (session) => {
      r = await planearEmMemoria(empresaId, desde, ate, { session });
      hash = hashPlano(r.plano, desde, ate);
      if (hash !== hashEsperado) throw new ErroRedistribuir(409, 'PLANO_DESATUALIZADO', 'Os dados mudaram desde a simulação (uma reserva, uma limpeza, uma ausência ou uma casa). Simula de novo.');
      if (r.diferencas.length) {
        const res = await Tarefa.bulkWrite(r.diferencas.map((d) => ({ updateOne: { filter: { _id: d.id }, update: { $set: d.set } } })), { session, ordered: true });
        if (res.matchedCount !== r.diferencas.length) throw new ErroRedistribuir(409, 'PLANO_DESATUALIZADO', 'Uma limpeza foi apagada durante o cálculo. Simula de novo.');
      }
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  } catch (e) {
    if (e instanceof ErroRedistribuir) throw e;
    if (e && e.hasErrorLabel && e.hasErrorLabel('TransientTransactionError')) throw new ErroRedistribuir(409, 'PLANO_DESATUALIZADO', 'Os dados mudaram durante a aplicação. Simula de novo.');
    if (e && /Transaction numbers are only allowed|replica set/i.test(e.message || '')) throw new ErroRedistribuir(503, 'SEM_TRANSACOES', 'A base de dados não suporta transações.');
    throw e;
  }
  const nomes = await nomesDoPlano(r.plano, empresaId);
  return { plano: r.plano, hash, nomes, escritas: r.diferencas.length, viagens_sem_cache: r.viagensSemCache, ...resumirPlano(r.plano, nomes) };
}

module.exports = { planear, planearEmMemoria, simular, aplicar, hashPlano, resumirPlano, avisosDoPlano, diferenca, filtroCandidatas, amanha, ErroRedistribuir, LIMITE_PLANO_MS };
