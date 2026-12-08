/**
 * Kit de roupa limpa: regras e cálculo (funções puras, sem acesso à base de dados).
 *
 * O kit PREVISTO calcula-se na leitura (nunca se grava enquanto não há entrega); a ENTREGA registada
 * fica congelada em `Tarefa.kit_roupa` (previsto e entregue por peça, com o nome copiado).
 * `Tarefa.roupa_entregue` passa a significar «kit completo».
 *
 * Quem lê o kit (equipa, lavandaria, gestor) usa SEMPRE `kitDaTarefa`; quem escreve usa `planearEscrita`.
 */

const TIPOS_LIMPEZA = ['normal', 'intermedia', 'profunda', 'preparacao'];
const ID_PECA = /^[a-z0-9_-]{2,24}$/;
const MAX_HOSPEDES = 99;
const MAX_QUARTOS = 20;
const EXCESSO_MAXIMO = 5; // quantidade entregue até previsto + 5 (o ecrã sugere +3)

const REGRA_PADRAO = Object.freeze({
  versao: 0,
  hospedes_por_quarto: 2,
  tipos_limpeza: ['normal', 'preparacao', 'profunda'],
  avisar_tipologia_em_falta: true,
  congelar_apos_entrega: true,
  avisar_mais_hospedes: true,
  pecas: [
    { id: 'cama', nome: 'Jogo de cama', nome_plural: 'Jogos de cama', por: 'quarto', qtd: 1, composicao: 'lençol de baixo, capa de edredão e 2 fronhas', ordem: 0 },
    { id: 'banho', nome: 'Toalha de banho', nome_plural: 'Toalhas de banho', por: 'hospede', qtd: 1, composicao: '', ordem: 1 },
    { id: 'rosto', nome: 'Toalha de rosto', nome_plural: 'Toalhas de rosto', por: 'hospede', qtd: 1, composicao: '', ordem: 2 },
    { id: 'tapete', nome: 'Tapete de banho', nome_plural: 'Tapetes de banho', por: 'casa', qtd: 1, composicao: '', ordem: 3 },
  ],
});

const inteiro = (v) => typeof v === 'number' && Number.isInteger(v);
const positivo = (v) => inteiro(v) && v > 0;
const copiaPeca = (p) => ({ id: p.id, nome: p.nome, nome_plural: p.nome_plural, por: p.por, qtd: p.qtd, composicao: p.composicao || '', ordem: p.ordem || 0 });

/** Regra efetiva da empresa: a gravada ou, se nunca foi editada, a padrão. */
function regraEfetiva(empresa) {
  const k = empresa && empresa.kit_roupa;
  const base = REGRA_PADRAO;
  if (!k || !Array.isArray(k.pecas) || k.pecas.length === 0) {
    return { ...base, tipos_limpeza: [...base.tipos_limpeza], pecas: base.pecas.map(copiaPeca), gravada: false };
  }
  const bool = (v) => (typeof v === 'boolean' ? v : true);
  return {
    versao: k.versao || 0,
    hospedes_por_quarto: positivo(k.hospedes_por_quarto) ? k.hospedes_por_quarto : base.hospedes_por_quarto,
    tipos_limpeza: Array.isArray(k.tipos_limpeza) ? [...k.tipos_limpeza] : [...base.tipos_limpeza],
    avisar_tipologia_em_falta: bool(k.avisar_tipologia_em_falta),
    congelar_apos_entrega: bool(k.congelar_apos_entrega),
    avisar_mais_hospedes: bool(k.avisar_mais_hospedes),
    pecas: [...k.pecas].sort((a, b) => (a.ordem || 0) - (b.ordem || 0)).map(copiaPeca),
    gravada: true,
  };
}

function temChaveMongo(v) {
  if (Array.isArray(v)) return v.some(temChaveMongo);
  if (v && typeof v === 'object') return Object.keys(v).some((k) => k.startsWith('$') || k.includes('.')) || Object.values(v).some(temChaveMongo);
  return false;
}

function idNovo(existentes) {
  const crypto = require('crypto');
  for (;;) {
    const id = `p${crypto.randomBytes(4).toString('hex')}`;
    if (!existentes.has(id)) return id;
  }
}

/**
 * Valida o corpo das Configurações do kit. `regraAtual` é a regra efetiva (IDs existentes).
 * O cliente nunca escolhe IDs novos: envia o `id` das peças existentes e nenhum nas novas.
 * Devolve { erro } ou { valor } (sem `versao`: quem grava trata da concorrência).
 */
function validarRegra(corpo, regraAtual) {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return { erro: 'Pedido inválido.' };
  if (temChaveMongo(corpo)) return { erro: 'Pedido inválido.' };
  if (!inteiro(corpo.hospedes_por_quarto) || corpo.hospedes_por_quarto < 1 || corpo.hospedes_por_quarto > 6) {
    return { erro: 'Hóspedes por quarto: um número inteiro de 1 a 6.' };
  }
  if (!Array.isArray(corpo.tipos_limpeza) || corpo.tipos_limpeza.some((t) => !TIPOS_LIMPEZA.includes(t))) {
    return { erro: 'Tipos de limpeza inválidos.' };
  }
  for (const k of ['avisar_tipologia_em_falta', 'congelar_apos_entrega', 'avisar_mais_hospedes']) {
    if (typeof corpo[k] !== 'boolean') return { erro: `Opção «${k}» inválida.` };
  }
  if (!Array.isArray(corpo.pecas) || corpo.pecas.length < 1 || corpo.pecas.length > 20) {
    return { erro: 'O kit precisa de 1 a 20 peças.' };
  }
  const conhecidos = new Set((regraAtual.pecas || []).map((p) => p.id));
  const usados = new Set();
  const pecas = [];
  for (let i = 0; i < corpo.pecas.length; i++) {
    const p = corpo.pecas[i];
    if (!p || typeof p !== 'object') return { erro: 'Peça inválida.' };
    const nome = typeof p.nome === 'string' ? p.nome.trim() : '';
    const plural = typeof p.nome_plural === 'string' ? p.nome_plural.trim() : '';
    if (!nome || nome.length > 40 || !plural || plural.length > 40) return { erro: 'Cada peça precisa de nome e plural (até 40 carateres).' };
    if (!['quarto', 'hospede', 'casa'].includes(p.por)) return { erro: 'Peça com secção inválida.' };
    if (!inteiro(p.qtd) || p.qtd < 0 || p.qtd > 10) return { erro: 'Quantidade da peça: um número inteiro de 0 a 10.' };
    const composicao = p.composicao === undefined || p.composicao === null ? '' : p.composicao;
    if (typeof composicao !== 'string' || composicao.trim().length > 120) return { erro: 'Composição: até 120 carateres.' };
    let id;
    if (p.id !== undefined && p.id !== null && p.id !== '') {
      if (typeof p.id !== 'string' || !ID_PECA.test(p.id) || !conhecidos.has(p.id)) return { erro: 'Peça desconhecida (atualiza a página).' };
      id = p.id;
    }
    if (id && usados.has(id)) return { erro: 'Peça repetida.' };
    if (id) usados.add(id);
    pecas.push({ id, nome, nome_plural: plural, por: p.por, qtd: p.qtd, composicao: composicao.trim(), ordem: i });
  }
  const reservados = new Set([...conhecidos, ...usados]);
  for (const p of pecas) {
    if (!p.id) {
      p.id = idNovo(reservados);
      reservados.add(p.id);
    }
  }
  return {
    valor: {
      hospedes_por_quarto: corpo.hospedes_por_quarto,
      tipos_limpeza: [...new Set(corpo.tipos_limpeza)],
      avisar_tipologia_em_falta: corpo.avisar_tipologia_em_falta,
      congelar_apos_entrega: corpo.congelar_apos_entrega,
      avisar_mais_hospedes: corpo.avisar_mais_hospedes,
      pecas,
    },
  };
}

/** Valida o ajuste de uma casa. Devolve { erro } ou { valor } (valor === null limpa o ajuste). */
function validarAjuste(corpo, regra) {
  if (corpo === null) return { valor: null };
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo) || temChaveMongo(corpo)) return { erro: 'Ajuste do kit inválido.' };
  const modo = corpo.modo === 'ajustado' ? 'ajustado' : corpo.modo === 'geral' || corpo.modo === undefined ? 'geral' : null;
  if (!modo) return { erro: 'Ajuste do kit: modo inválido.' };
  const nota = corpo.nota === undefined || corpo.nota === null ? '' : corpo.nota;
  if (typeof nota !== 'string' || nota.trim().length > 300) return { erro: 'Nota do kit: até 300 carateres.' };
  const deltas = [];
  const lista = corpo.deltas === undefined ? [] : corpo.deltas;
  if (!Array.isArray(lista) || lista.length > 20) return { erro: 'Ajuste do kit: deltas inválidos.' };
  const ids = new Set((regra.pecas || []).map((p) => p.id));
  const vistos = new Set();
  for (const d of lista) {
    if (!d || typeof d.peca_id !== 'string') return { erro: 'Ajuste do kit inválido.' };
    if (!inteiro(d.delta) || d.delta < -20 || d.delta > 20) return { erro: 'Ajuste do kit: valor de -20 a +20.' };
    if (vistos.has(d.peca_id)) return { erro: 'Ajuste do kit: peça repetida.' };
    vistos.add(d.peca_id);
    // Peça que já não existe na regra: ignora-se (não dá erro).
    if (d.delta !== 0 && ids.has(d.peca_id)) deltas.push({ peca_id: d.peca_id, delta: d.delta });
  }
  return { valor: { modo, deltas, nota: nota.trim(), atualizado_em: new Date() } };
}

/**
 * Hóspedes e quartos usados no cálculo. Hóspedes: tarefa.hospedes > pax da reserva > capacidade da casa
 * (0 conta como desconhecido). Tipologia desconhecida: quartos = ceil(hóspedes / hóspedes_por_quarto);
 * sem hóspedes também: 1 quarto e `hospedes_por_quarto` hóspedes. Tudo isto marca «estimado».
 * `sem_dados` = nem tipologia nem hóspedes (pede aviso ao gestor).
 */
function hospedesEQuartos(tarefa, casa, regra) {
  const hpq = regra.hospedes_por_quarto;
  const cand = [tarefa && tarefa.hospedes, tarefa && tarefa.detalhes_reserva && tarefa.detalhes_reserva.pax, casa && casa.capacidade_hospedes];
  const h0 = cand.find(positivo);
  const tip = casa && inteiro(casa.tipologia) && casa.tipologia >= 0 ? casa.tipologia : null;
  let r;
  if (tip !== null) {
    const quartos = Math.max(1, tip);
    r = h0 === undefined ? { hospedes: quartos * hpq, quartos, estimado: true, sem_dados: false } : { hospedes: h0, quartos, estimado: false, sem_dados: false };
  } else if (h0 !== undefined) {
    r = { hospedes: h0, quartos: Math.max(1, Math.ceil(h0 / hpq)), estimado: true, sem_dados: false };
  } else {
    r = { hospedes: hpq, quartos: 1, estimado: true, sem_dados: true };
  }
  // Limites do esquema (Tarefa.kit_roupa): nunca passam daqui, para a entrega nunca dar 500.
  const limitado = r.hospedes > MAX_HOSPEDES || r.quartos > MAX_QUARTOS;
  return { ...r, hospedes: Math.min(r.hospedes, MAX_HOSPEDES), quartos: Math.min(r.quartos, MAX_QUARTOS), limitado };
}

/** A limpeza leva kit? Só `limpeza`, de uma casa com lavandaria, de um tipo escolhido na regra. */
function levaKit(tarefa, casa, regra) {
  return !!tarefa && tarefa.tipo === 'limpeza' && !!casa && !!casa.fornecedor_id && regra.tipos_limpeza.includes(tarefa.tipo_limpeza || 'normal');
}

/** Filtro Mongo («tipo_limpeza com kit») para os contadores e listas. Falta de campo conta como normal. */
function filtroTipoComKit(regra, { incluirComEntrega = false } = {}) {
  const tipos = regra.tipos_limpeza;
  const clausulas = [{ tipo_limpeza: { $in: tipos } }];
  if (tipos.includes('normal')) clausulas.push({ tipo_limpeza: { $exists: false } }, { tipo_limpeza: null });
  if (incluirComEntrega) clausulas.push({ kit_roupa: { $exists: true } });
  return { tipo: 'limpeza', $or: clausulas };
}

/** Kit previsto (sem entrega): linhas, quartos, hóspedes e etiquetas. Null se a limpeza não leva kit. */
function kitPrevisto(tarefa, casa, regra) {
  if (!levaKit(tarefa, casa, regra)) return null;
  const { hospedes, quartos, estimado, sem_dados, limitado } = hospedesEQuartos(tarefa, casa, regra);
  const aj = casa.kit_roupa_ajuste;
  const deltas = new Map();
  if (aj && aj.modo === 'ajustado' && Array.isArray(aj.deltas)) for (const d of aj.deltas) deltas.set(d.peca_id, d.delta);
  const linhas = [];
  for (const p of regra.pecas) {
    const mult = p.por === 'quarto' ? quartos : p.por === 'hospede' ? hospedes : 1;
    const q = Math.max(0, p.qtd * mult + (deltas.get(p.id) || 0));
    if (q > 0) linhas.push({ peca_id: p.id, nome: p.nome, nome_plural: p.nome_plural, previsto: Math.min(q, 99) });
  }
  const ajustado = [...deltas.values()].some((d) => d !== 0);
  return { linhas, quartos, hospedes, estimado, sem_dados, limitado, ajustado, nota: aj && aj.modo === 'ajustado' ? aj.nota || '' : '' };
}

const minuscula = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** «1 toalha de banho e 1 tapete» a partir de linhas com `falta`. */
function fraseFalta(linhas) {
  const partes = linhas.filter((l) => l.falta > 0).map((l) => `${l.falta} ${minuscula(l.falta === 1 ? l.nome : l.nome_plural)}`);
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} e ${partes[partes.length - 1]}`;
}

function derivarEstado(linhas) {
  const algumaEntregue = linhas.some((l) => l.entregue > 0);
  if (!algumaEntregue) return 'falta';
  return linhas.every((l) => l.entregue >= l.previsto) ? 'entregue' : 'parcial';
}

const soma = (linhas, campo) => linhas.reduce((a, l) => a + (l[campo] || 0), 0);

function composicaoDe(regra, id) {
  const p = regra.pecas.find((x) => x.id === id);
  return p && p.composicao ? p.composicao : '';
}

/**
 * DTO único do kit para os ecrãs. Null quando a limpeza não leva kit (ou está cancelada).
 *  - com entrega registada: linhas congeladas (ou recalculadas, se a regra não congelar), `rev` da entrega;
 *  - sem registo e `roupa_entregue` (entregas antigas): { estado: 'entregue', legado: true, linhas: null };
 *  - sem entrega: previsto calculado hoje, `rev` 0.
 */
function kitDaTarefa(tarefa, casa, regra) {
  if (!tarefa || tarefa.estado === 'cancelada') return null;
  const reg = tarefa.kit_roupa;
  const fresco = kitPrevisto(tarefa, casa, regra);
  if (reg && Array.isArray(reg.linhas) && reg.linhas.length > 0) {
    let linhas;
    let meta = { quartos: reg.quartos, hospedes: reg.hospedes, estimado: !!reg.estimado, ajustado: !!reg.ajustado };
    if (!regra.congelar_apos_entrega && fresco) {
      const entregue = new Map(reg.linhas.map((l) => [l.peca_id, l.entregue]));
      linhas = fresco.linhas.map((l) => ({ ...l, entregue: entregue.get(l.peca_id) || 0 }));
      meta = { quartos: fresco.quartos, hospedes: fresco.hospedes, estimado: fresco.estimado, ajustado: fresco.ajustado };
    } else {
      linhas = reg.linhas.map((l) => ({ peca_id: l.peca_id, nome: l.nome, nome_plural: l.nome_plural, previsto: l.previsto, entregue: l.entregue }));
    }
    linhas = linhas.map((l) => ({ ...l, falta: Math.max(0, l.previsto - l.entregue), composicao: composicaoDe(regra, l.peca_id) }));
    const estado = regra.congelar_apos_entrega ? reg.estado : derivarEstado(linhas);
    return {
      estado, legado: false, linhas, rev: reg.rev, ...meta, sem_dados: false,
      nota: casa && casa.kit_roupa_ajuste && casa.kit_roupa_ajuste.modo === 'ajustado' ? casa.kit_roupa_ajuste.nota || '' : '',
      total_previsto: soma(linhas, 'previsto'), total_entregue: soma(linhas, 'entregue'), total_falta: soma(linhas, 'falta'),
      frase_falta: fraseFalta(linhas), entregue_em: reg.entregue_em || null,
      // Entrega registada numa limpeza que entretanto passou a um tipo sem kit: visível, mas não conta por levar.
      fora_do_kit: !levaKit(tarefa, casa, regra), limitado: !!(fresco && fresco.limitado),
    };
  }
  if (!levaKit(tarefa, casa, regra)) return null;
  if (tarefa.roupa_entregue) {
    return { estado: 'entregue', legado: true, linhas: null, rev: 0, quartos: null, hospedes: null, estimado: false, ajustado: false, sem_dados: false, nota: '', total_previsto: 0, total_entregue: 0, total_falta: 0, frase_falta: '', entregue_em: null, fora_do_kit: false, limitado: false };
  }
  if (!fresco || fresco.linhas.length === 0) return null;
  const linhas = fresco.linhas.map((l) => ({ ...l, entregue: 0, falta: l.previsto, composicao: composicaoDe(regra, l.peca_id) }));
  return {
    estado: 'falta', legado: false, linhas, rev: 0, quartos: fresco.quartos, hospedes: fresco.hospedes, estimado: fresco.estimado,
    ajustado: fresco.ajustado, sem_dados: fresco.sem_dados, nota: fresco.nota,
    total_previsto: soma(linhas, 'previsto'), total_entregue: 0, total_falta: soma(linhas, 'previsto'),
    frase_falta: fraseFalta(linhas), entregue_em: null, fora_do_kit: false, limitado: !!fresco.limitado,
  };
}

/**
 * Planeia uma escrita da lavandaria ou do gestor (sem tocar na base de dados).
 * corpo: { acao: 'entregar' | 'corrigir' | 'desfazer', entregue?: [{ peca_id, qtd }], rev }
 * Devolve { erro, status } | { acao: 'desfazer', rev } | { acao: 'gravar', rev, kit } (sem entregue_em/por/origem).
 */
function planearEscrita({ tarefa, casa, regra, corpo }) {
  const falha = (status, erro) => ({ status, erro });
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo) || temChaveMongo(corpo)) return falha(400, 'Pedido inválido.');
  if (!['entregar', 'corrigir', 'desfazer'].includes(corpo.acao)) return falha(400, 'Ação inválida.');
  if (!inteiro(corpo.rev) || corpo.rev < 0) return falha(400, 'Versão (rev) inválida.');
  if (tarefa.estado === 'cancelada') return falha(409, 'Limpeza cancelada: não se regista entrega de roupa.');
  if (corpo.acao === 'desfazer') return { acao: 'desfazer', rev: corpo.rev };
  if (!levaKit(tarefa, casa, regra) && !(tarefa.kit_roupa && tarefa.kit_roupa.linhas)) return falha(400, 'Esta limpeza não leva kit de roupa.');

  const fresco = kitPrevisto(tarefa, casa, regra);
  const reg = tarefa.kit_roupa;
  const congelado = !!(reg && Array.isArray(reg.linhas) && reg.linhas.length > 0 && regra.congelar_apos_entrega);
  const base = congelado ? reg.linhas.map((l) => ({ peca_id: l.peca_id, nome: l.nome, nome_plural: l.nome_plural, previsto: l.previsto })) : fresco && fresco.linhas;
  if (!base || base.length === 0) return falha(400, 'Esta limpeza não leva kit de roupa.');
  const meta = congelado ? { quartos: reg.quartos, hospedes: reg.hospedes, estimado: !!reg.estimado, ajustado: !!reg.ajustado } : { quartos: fresco.quartos, hospedes: fresco.hospedes, estimado: fresco.estimado, ajustado: fresco.ajustado };

  let entregue;
  if (corpo.entregue === undefined || corpo.entregue === null) {
    if (corpo.acao === 'corrigir') return falha(400, 'Indica as quantidades entregues.');
    entregue = new Map(base.map((l) => [l.peca_id, l.previsto]));
  } else {
    if (!Array.isArray(corpo.entregue) || corpo.entregue.length > 20) return falha(400, 'Quantidades inválidas.');
    entregue = new Map();
    for (const e of corpo.entregue) {
      if (!e || typeof e.peca_id !== 'string' || !inteiro(e.qtd) || e.qtd < 0) return falha(400, 'Quantidades inválidas.');
      const linha = base.find((l) => l.peca_id === e.peca_id);
      if (!linha) return falha(400, 'Peça desconhecida neste kit.');
      if (e.qtd > linha.previsto + EXCESSO_MAXIMO) return falha(400, `Quantidade acima do previsto (máximo ${linha.previsto + EXCESSO_MAXIMO}).`);
      if (entregue.has(e.peca_id)) return falha(400, 'Peça repetida.');
      entregue.set(e.peca_id, e.qtd);
    }
  }
  const linhas = base.map((l) => ({ ...l, entregue: Math.min(entregue.get(l.peca_id) || 0, 99) }));
  if (soma(linhas, 'entregue') === 0) return { acao: 'desfazer', rev: corpo.rev };
  const estado = linhas.every((l) => l.entregue >= l.previsto) ? 'entregue' : 'parcial';
  return { acao: 'gravar', rev: corpo.rev, kit: { estado, linhas, ...meta } };
}

/** Totais da carrinha de um conjunto de tarefas (já filtradas ao dia): ignora canceladas, fechadas não contam por levar. */
function totaisCarrinha(itens) {
  const porPeca = new Map();
  let casasEntregues = 0;
  let casas = 0;
  let previstas = 0;
  let porLevar = 0;
  for (const { tarefa, kit } of itens) {
    if (!kit || tarefa.estado === 'cancelada') continue;
    casas++;
    if (kit.estado === 'entregue') casasEntregues++;
    if (!kit.linhas) continue;
    const aberta = tarefa.estado !== 'concluida' && !kit.fora_do_kit;
    for (const l of kit.linhas) {
      const e = porPeca.get(l.peca_id) || { peca_id: l.peca_id, nome: l.nome, nome_plural: l.nome_plural, previsto: 0, por_levar: 0 };
      e.previsto += l.previsto;
      if (aberta) e.por_levar += l.falta;
      porPeca.set(l.peca_id, e);
      previstas += l.previsto;
      if (aberta) porLevar += l.falta;
    }
  }
  return { casas, casas_entregues: casasEntregues, pecas_previstas: previstas, pecas_por_levar: porLevar, por_peca: [...porPeca.values()] };
}

module.exports = {
  MAX_HOSPEDES, MAX_QUARTOS, TIPOS_LIMPEZA, REGRA_PADRAO, ID_PECA, EXCESSO_MAXIMO,
  regraEfetiva, validarRegra, validarAjuste, hospedesEQuartos, levaKit, filtroTipoComKit,
  kitPrevisto, kitDaTarefa, planearEscrita, totaisCarrinha, fraseFalta, derivarEstado,
};
