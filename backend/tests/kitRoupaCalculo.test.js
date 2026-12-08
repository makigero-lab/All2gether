/** Kit de roupa limpa: cálculo puro (utils/kitRoupa.js), sem base de dados. */
const K = require('../utils/kitRoupa');

const regra = () => K.regraEfetiva(null);
const casa = (x = {}) => ({ fornecedor_id: 'forn', tipologia: 2, capacidade_hospedes: null, ...x });
const tarefa = (x = {}) => ({ tipo: 'limpeza', estado: 'atribuida', tipo_limpeza: 'normal', hospedes: 4, ...x });
const mapa = (kit) => Object.fromEntries(kit.linhas.map((l) => [l.peca_id, l.previsto]));

describe('regra por omissão', () => {
  test('1 jogo de cama por quarto, 1+1 toalhas por hóspede, 1 tapete; intermédia fora', () => {
    const r = regra();
    expect(r.hospedes_por_quarto).toBe(2);
    expect(r.tipos_limpeza).toEqual(['normal', 'preparacao', 'profunda']);
    expect(r.pecas.map((p) => p.id)).toEqual(['cama', 'banho', 'rosto', 'tapete']);
    expect(r.congelar_apos_entrega && r.avisar_mais_hospedes && r.avisar_tipologia_em_falta).toBe(true);
  });
});

describe('cálculo do kit previsto', () => {
  test('T0 conta como 1 quarto', () => {
    const k = K.kitPrevisto(tarefa({ hospedes: 2 }), casa({ tipologia: 0 }), regra());
    expect(mapa(k)).toEqual({ cama: 1, banho: 2, rosto: 2, tapete: 1 });
    expect(k.estimado).toBe(false);
  });
  test('T3 com 6 hóspedes = 16 peças', () => {
    const k = K.kitPrevisto(tarefa({ hospedes: 6 }), casa({ tipologia: 3 }), regra());
    expect(mapa(k)).toEqual({ cama: 3, banho: 6, rosto: 6, tapete: 1 });
    expect(k.linhas.reduce((a, l) => a + l.previsto, 0)).toBe(16);
  });
  test('tipologia desconhecida: 1 quarto por 2 hóspedes (para cima), estimado', () => {
    const k = K.kitPrevisto(tarefa({ hospedes: 3 }), casa({ tipologia: null }), regra());
    expect(k.quartos).toBe(2);
    expect(k.estimado).toBe(true);
    expect(k.sem_dados).toBe(false);
    expect(mapa(k).cama).toBe(2);
  });
  test('sem tipologia nem hóspedes: 1 quarto e 2 hóspedes, estimado, sem_dados', () => {
    const k = K.kitPrevisto(tarefa({ hospedes: null }), casa({ tipologia: null }), regra());
    expect(k).toMatchObject({ quartos: 1, hospedes: 2, estimado: true, sem_dados: true });
  });
  test('0 hóspedes conta como desconhecido; usa o pax da reserva e depois a capacidade', () => {
    expect(K.hospedesEQuartos(tarefa({ hospedes: 0, detalhes_reserva: { pax: 5 } }), casa({ tipologia: 3 }), regra()).hospedes).toBe(5);
    expect(K.hospedesEQuartos(tarefa({ hospedes: 0 }), casa({ tipologia: 3, capacidade_hospedes: 7 }), regra()).hospedes).toBe(7);
  });
  test('tipologia conhecida sem hóspedes: estima hóspedes pelos quartos', () => {
    const h = K.hospedesEQuartos(tarefa({ hospedes: null }), casa({ tipologia: 2 }), regra());
    expect(h).toMatchObject({ hospedes: 4, quartos: 2, estimado: true });
  });
  test('ajuste por casa soma; delta que daria negativo fica 0; peça a 0 com +1 aparece', () => {
    const r = regra();
    r.pecas.push({ id: 'sofa', nome: 'Lençol de sofá-cama', nome_plural: 'Lençóis de sofá-cama', por: 'casa', qtd: 0, composicao: '', ordem: 4 });
    const aj = { modo: 'ajustado', nota: 'Sofá-cama', deltas: [{ peca_id: 'cama', delta: 1 }, { peca_id: 'tapete', delta: -5 }, { peca_id: 'sofa', delta: 1 }] };
    const k = K.kitPrevisto(tarefa({ hospedes: 4 }), casa({ tipologia: 2, kit_roupa_ajuste: aj }), r);
    expect(mapa(k)).toEqual({ cama: 3, banho: 4, rosto: 4, sofa: 1 }); // tapete 0 desaparece
    expect(k.ajustado).toBe(true);
    expect(k.nota).toBe('Sofá-cama');
  });
  test('modo geral ignora os deltas guardados', () => {
    const aj = { modo: 'geral', deltas: [{ peca_id: 'cama', delta: 1 }] };
    expect(mapa(K.kitPrevisto(tarefa(), casa({ kit_roupa_ajuste: aj }), regra())).cama).toBe(2);
  });
  test('intermédia não leva kit; configurável; casa sem lavandaria e manutenção também não', () => {
    expect(K.kitPrevisto(tarefa({ tipo_limpeza: 'intermedia' }), casa(), regra())).toBeNull();
    const r = regra();
    r.tipos_limpeza = ['intermedia'];
    expect(K.kitPrevisto(tarefa({ tipo_limpeza: 'intermedia' }), casa(), r)).not.toBeNull();
    expect(K.kitPrevisto(tarefa({ tipo_limpeza: 'normal' }), casa(), r)).toBeNull();
    expect(K.kitPrevisto(tarefa(), casa({ fornecedor_id: null }), regra())).toBeNull();
    expect(K.kitPrevisto(tarefa({ tipo: 'manutencao' }), casa(), regra())).toBeNull();
  });
  test('tipo_limpeza em falta conta como normal', () => {
    expect(K.kitPrevisto(tarefa({ tipo_limpeza: undefined }), casa(), regra())).not.toBeNull();
  });
  test('hóspedes por quarto configurável', () => {
    const r = regra();
    r.hospedes_por_quarto = 3;
    expect(K.hospedesEQuartos(tarefa({ hospedes: 7 }), casa({ tipologia: null }), r).quartos).toBe(3);
  });
});

describe('kitDaTarefa (DTO)', () => {
  test('sem entrega: previsto, rev 0, estado falta; cancelada = null', () => {
    const d = K.kitDaTarefa(tarefa(), casa(), regra());
    expect(d).toMatchObject({ estado: 'falta', rev: 0, total_previsto: 11 });
    expect(K.kitDaTarefa(tarefa({ estado: 'cancelada' }), casa(), regra())).toBeNull();
  });
  test('legado (roupa_entregue sem kit_roupa): entregue sem linhas', () => {
    expect(K.kitDaTarefa(tarefa({ roupa_entregue: true }), casa(), regra())).toMatchObject({ estado: 'entregue', legado: true, linhas: null });
  });
  test('depois da entrega o kit fica congelado (muda regra, ajuste e hóspedes)', () => {
    const t = tarefa();
    const plano = K.planearEscrita({ tarefa: t, casa: casa(), regra: regra(), corpo: { acao: 'entregar', rev: 0 } });
    t.kit_roupa = { rev: 1, ...plano.kit, entregue_em: new Date() };
    const r2 = regra();
    r2.pecas[0].qtd = 3;
    t.hospedes = 10;
    const d = K.kitDaTarefa(t, casa({ kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 4 }] } }), r2);
    expect(d.total_previsto).toBe(11);
    expect(d.estado).toBe('entregue');
  });
  test('sem congelar, o previsto acompanha e a falta aparece', () => {
    const t = tarefa();
    const plano = K.planearEscrita({ tarefa: t, casa: casa(), regra: regra(), corpo: { acao: 'entregar', rev: 0 } });
    t.kit_roupa = { rev: 1, ...plano.kit, entregue_em: new Date() };
    t.hospedes = 6;
    const r = regra();
    r.congelar_apos_entrega = false;
    const d = K.kitDaTarefa(t, casa(), r);
    expect(d.estado).toBe('parcial');
    expect(d.total_falta).toBe(4);
  });
});

describe('planearEscrita', () => {
  const t = () => tarefa();
  test('entrega completa, parcial e soma 0 = desfazer', () => {
    const p1 = K.planearEscrita({ tarefa: t(), casa: casa(), regra: regra(), corpo: { acao: 'entregar', rev: 0 } });
    expect(p1.kit.estado).toBe('entregue');
    const p2 = K.planearEscrita({ tarefa: t(), casa: casa(), regra: regra(), corpo: { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 2 }, { peca_id: 'banho', qtd: 3 }] } });
    expect(p2.kit.estado).toBe('parcial');
    expect(p2.kit.linhas.find((l) => l.peca_id === 'tapete').entregue).toBe(0);
    const p3 = K.planearEscrita({ tarefa: t(), casa: casa(), regra: regra(), corpo: { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 0 }] } });
    expect(p3.acao).toBe('desfazer');
  });
  test('recusos: peça desconhecida, excesso, chaves $, cancelada, sem kit, rev inválido', () => {
    const base = { tarefa: t(), casa: casa(), regra: regra() };
    expect(K.planearEscrita({ ...base, corpo: { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'xx', qtd: 1 }] } }).status).toBe(400);
    expect(K.planearEscrita({ ...base, corpo: { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 8 }] } }).status).toBe(400);
    expect(K.planearEscrita({ ...base, corpo: { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 7 }] } }).acao).toBe('gravar'); // previsto 2 + 5
    expect(K.planearEscrita({ ...base, corpo: { acao: 'entregar', rev: 0, x: { $ne: 1 } } }).status).toBe(400);
    expect(K.planearEscrita({ ...base, corpo: { acao: 'entregar', rev: -1 } }).status).toBe(400);
    expect(K.planearEscrita({ ...base, corpo: { acao: 'corrigir', rev: 0 } }).status).toBe(400);
    expect(K.planearEscrita({ ...base, tarefa: tarefa({ estado: 'cancelada' }), corpo: { acao: 'entregar', rev: 0 } }).status).toBe(409);
    expect(K.planearEscrita({ ...base, tarefa: tarefa({ tipo_limpeza: 'intermedia' }), corpo: { acao: 'entregar', rev: 0 } }).status).toBe(400);
  });
  test('o previsto fica o da 1.ª entrega ao corrigir', () => {
    const t1 = t();
    const p = K.planearEscrita({ tarefa: t1, casa: casa(), regra: regra(), corpo: { acao: 'entregar', rev: 0 } });
    t1.kit_roupa = { rev: 1, ...p.kit, entregue_em: new Date() };
    t1.hospedes = 8;
    const c = K.planearEscrita({ tarefa: t1, casa: casa(), regra: regra(), corpo: { acao: 'corrigir', rev: 1, entregue: [{ peca_id: 'cama', qtd: 1 }] } });
    expect(c.kit.linhas.find((l) => l.peca_id === 'banho').previsto).toBe(4);
  });
});

describe('validarRegra / validarAjuste', () => {
  const ok = () => ({ hospedes_por_quarto: 2, tipos_limpeza: ['normal'], avisar_tipologia_em_falta: true, congelar_apos_entrega: true, avisar_mais_hospedes: false,
    pecas: [{ id: 'cama', nome: 'Jogo', nome_plural: 'Jogos', por: 'quarto', qtd: 1 }, { nome: 'Roupão', nome_plural: 'Roupões', por: 'hospede', qtd: 1 }] });
  test('gera IDs no servidor e mantém os existentes', () => {
    const v = K.validarRegra(ok(), regra());
    expect(v.valor.pecas[0].id).toBe('cama');
    expect(v.valor.pecas[1].id).toMatch(/^p[0-9a-f]{8}$/);
  });
  test('recusa ID desconhecido, duplicado, tipos errados e chaves $', () => {
    const a = ok(); a.pecas[1].id = 'inventado';
    expect(K.validarRegra(a, regra()).erro).toBeTruthy();
    const b = ok(); b.pecas[1].id = 'cama';
    expect(K.validarRegra(b, regra()).erro).toBeTruthy();
    const c = ok(); c.tipos_limpeza = ['x'];
    expect(K.validarRegra(c, regra()).erro).toBeTruthy();
    const d = ok(); d.pecas[0].qtd = '1';
    expect(K.validarRegra(d, regra()).erro).toBeTruthy();
    const e = ok(); e.pecas[0].nome = { $gt: '' };
    expect(K.validarRegra(e, regra()).erro).toBeTruthy();
    expect(K.validarRegra(null, regra()).erro).toBeTruthy();
  });
  test('ajuste: valida peças e limites; null limpa', () => {
    const r = regra();
    expect(K.validarAjuste(null, r).valor).toBeNull();
    expect(K.validarAjuste({ modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 1 }], nota: 'x' }, r).valor.deltas).toHaveLength(1);
    expect(K.validarAjuste({ modo: 'ajustado', deltas: [{ peca_id: 'zz', delta: 1 }] }, r).valor.deltas).toEqual([]); // peça apagada: ignora
    expect(K.validarAjuste({ modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 99 }] }, r).erro).toBeTruthy();
    expect(K.validarAjuste({ modo: 'ajustado', nota: 'a'.repeat(301) }, r).erro).toBeTruthy();
  });
});

describe('totais da carrinha', () => {
  test('ignora canceladas e concluídas por levar', () => {
    const mk = (x) => { const t = tarefa(x); return { tarefa: t, kit: K.kitDaTarefa(t, casa(), regra()) }; };
    const tot = K.totaisCarrinha([mk({}), mk({ estado: 'concluida' }), mk({ estado: 'cancelada' })]);
    expect(tot).toMatchObject({ casas: 2, pecas_previstas: 22, pecas_por_levar: 11 });
  });
});
