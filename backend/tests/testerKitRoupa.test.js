/** Sondas do @Tester ao kit de roupa (2026-12-08). Cada falha = achado. Nao faz parte do lote do Dev. */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');
jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7, lng: -9.1 }) }));
const app = require('../server');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Notificacao = require('../models/Notificacao');
const H = require('../utils/horario');
const K = require('../utils/kitRoupa');
const S = require('../utils/kitRoupaServico');
const { migrarKitRoupa } = require('../scripts/migrar-kit-roupa');
const { comoAdmin } = require('./helpersAdmin');

const PASS = 'teste123';
let mongod; let n = 0;
const hash = bcrypt.hashSync(PASS, 4);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: PASS })).body.token;
const dia = (o = 0) => H.somarDiasISO(H.hojeLisboa(), o);
const dataL = (o = 0, min = 600) => H.utcDeMinutosLocais(dia(o), min);
const esperar = async (fn, ms = 2500) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 50)); } };

async function cen(extraCasa = {}) {
  const e = await Empresa.create({ nome: 'T' + ++n });
  const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}${++n}@k.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true });
  const g = await mk('gestor', 'gestor'); const staff = await mk('staff', 'staff');
  const f1 = await mk('lav1', 'fornecedor'); const f2 = await mk('lav2', 'fornecedor'); const dono = await mk('dono', 'parceiro');
  const c1 = await Propriedade.create({ nome: 'C1' + n, empresa_id: e._id, ativo: true, tipologia: 2, capacidade_hospedes: 4, fornecedor_id: f1._id, parceiro_id: dono._id, ...extraCasa });
  const t = (p, x = {}) => Tarefa.create({ empresa_id: e._id, propriedade_id: p._id, origem: 'manual', data: dataL(0), tipo: 'limpeza', estado: 'atribuida', utilizador_id: staff._id, equipa_atribuida: [staff._id], hospedes: 4, ...x });
  return { e, g, staff, f1, f2, dono, c1, t, tokG: await login(g), tokS: await login(staff), tokF1: await login(f1), tokF2: await login(f2), tokP: await login(dono) };
}
const kit = (id, tok, body) => request(app).patch(`/api/fornecedor/tarefas/${id}/kit`).set(auth(tok)).send(body);
const kitG = (id, tok, body) => request(app).patch(`/api/gestor/tarefas/${id}/kit`).set(auth(tok)).send(body);
const lista = (tok) => request(app).get('/api/fornecedor/tarefas').set(auth(tok));
const regraG = async (c) => (await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokG))).body.regra;
const soma = (k) => k.linhas.reduce((a, l) => a + l.previsto, 0);

beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

const R = K.regraEfetiva(null);
const lav = { fornecedor_id: new mongoose.Types.ObjectId() };
const kp = (tar, casa, regra = R) => K.kitPrevisto({ tipo: 'limpeza', tipo_limpeza: 'normal', ...tar }, { ...lav, ...casa }, regra);
const q = (k, id) => (k.linhas.find((l) => l.peca_id === id) || { previsto: 0 }).previsto;

describe('A calculo', () => {
  test('T0 = 1 quarto', () => { const k = kp({ hospedes: 1 }, { tipologia: 0 }); expect(k.quartos).toBe(1); expect(q(k, 'cama')).toBe(1); expect(k.estimado).toBe(false); });
  test('T0 sem hospedes e sem capacidade: estimado, hospedes=2, sem_dados false (tem tipologia)', () => { const k = kp({}, { tipologia: 0 }); expect(k.hospedes).toBe(2); expect(k.estimado).toBe(true); });
  test('T3 com 6 hospedes = 3 camas, 6+6, 1 tapete = 16', () => { const k = kp({ hospedes: 6 }, { tipologia: 3 }); expect(soma(k)).toBe(16); });
  test('tipologia desconhecida, 5 hospedes -> 3 quartos estimado', () => { const k = kp({ hospedes: 5 }, { tipologia: null }); expect(k.quartos).toBe(3); expect(k.estimado).toBe(true); });
  test('tipologia desconhecida sem hospedes -> 1 quarto 2 hospedes sem_dados', () => { const k = kp({}, { tipologia: null }); expect([k.quartos, k.hospedes, k.sem_dados]).toEqual([1, 2, true]); });
  test('precedencia hospedes > pax > capacidade; 0/negativo/decimal/NaN ignorados', () => {
    expect(kp({ hospedes: 3, detalhes_reserva: { pax: 5 } }, { tipologia: 2, capacidade_hospedes: 8 }).hospedes).toBe(3);
    expect(kp({ hospedes: 0, detalhes_reserva: { pax: 5 } }, { tipologia: 2, capacidade_hospedes: 8 }).hospedes).toBe(5);
    expect(kp({ hospedes: -2, detalhes_reserva: { pax: 0 } }, { tipologia: 2, capacidade_hospedes: 8 }).hospedes).toBe(8);
    expect(kp({ hospedes: 2.5, detalhes_reserva: { pax: NaN } }, { tipologia: 2, capacidade_hospedes: 7 }).hospedes).toBe(7);
    expect(kp({ hospedes: '4' }, { tipologia: 2, capacidade_hospedes: 7 }).hospedes).toBe(7); // string nao e aceite (mongoose converte antes)
  });
  test('ajuste negativo nunca abaixo de 0 e linha a 0 desaparece; peca a 0 com +1 aparece', () => {
    const regra = { ...R, pecas: [...R.pecas.map((p) => ({ ...p })), { id: 'robao', nome: 'Roupao', nome_plural: 'Roupoes', por: 'hospede', qtd: 0, composicao: '', ordem: 9 }] };
    const k = kp({ hospedes: 2 }, { tipologia: 1, kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'tapete', delta: -20 }, { peca_id: 'banho', delta: -20 }, { peca_id: 'robao', delta: 1 }] } }, regra);
    expect(q(k, 'tapete')).toBe(0); expect(q(k, 'banho')).toBe(0); expect(q(k, 'robao')).toBe(1);
    expect(k.linhas.every((l) => l.previsto > 0)).toBe(true);
  });
  test('modo geral ignora deltas guardados', () => { expect(soma(kp({ hospedes: 2 }, { tipologia: 1, kit_roupa_ajuste: { modo: 'geral', deltas: [{ peca_id: 'cama', delta: 5 }] } }))).toBe(soma(kp({ hospedes: 2 }, { tipologia: 1 }))); });
  test('intermedia, tipo desconhecido, casa sem lavandaria, tipo!=limpeza -> null', () => {
    expect(kp({ tipo_limpeza: 'intermedia' }, { tipologia: 1 })).toBeNull();
    expect(kp({ tipo_limpeza: 'xyz' }, { tipologia: 1 })).toBeNull();
    expect(K.kitPrevisto({ tipo: 'limpeza' }, { tipologia: 1 }, R)).toBeNull();
    expect(K.kitPrevisto({ tipo: 'check_in' }, { ...lav, tipologia: 1 }, R)).toBeNull();
  });
  test('tipo_limpeza null/ausente conta como normal', () => { expect(K.kitPrevisto({ tipo: 'limpeza', tipo_limpeza: null, hospedes: 2 }, { ...lav, tipologia: 1 }, R)).not.toBeNull(); });
  test('limites: previsto <= 99 e tipologia/hospedes extremos produzem kit gravavel (quartos<=20, hospedes<=99)', () => {
    const hpq1 = { ...R, hospedes_por_quarto: 1 };
    const k = kp({ hospedes: 30 }, { tipologia: null }, hpq1); // 30 quartos
    expect(k.quartos).toBeLessThanOrEqual(20);
    const k2 = kp({ hospedes: 150 }, { tipologia: 2 });
    expect(k2.hospedes).toBeLessThanOrEqual(99);
  });
  test('regra gravada com tipos_limpeza vazio: ninguem leva kit (sem erro)', () => { const r = { ...R, tipos_limpeza: [] }; expect(K.kitPrevisto({ tipo: 'limpeza', hospedes: 2 }, { ...lav, tipologia: 1 }, r)).toBeNull(); });
});

describe('B lavandaria: isolamento e validacao', () => {
  test('outra lavandaria/staff/parceiro/anonimo/gestor de outra empresa', async () => {
    const c = await cen(); const o = await cen(); const t = await c.t(c.c1);
    expect((await kit(t._id, c.tokF2, { acao: 'entregar', rev: 0 })).status).toBe(404);
    expect((await kit(t._id, o.tokF1, { acao: 'entregar', rev: 0 })).status).toBe(404);
    expect((await kit(t._id, c.tokP, { acao: 'entregar', rev: 0 })).status).toBe(403);
    expect((await kit(t._id, c.tokS, { acao: 'entregar', rev: 0 })).status).toBe(403);
    expect((await request(app).patch(`/api/fornecedor/tarefas/${t._id}/kit`).send({ acao: 'entregar', rev: 0 })).status).toBe(401);
    expect((await kitG(t._id, o.tokG, { acao: 'entregar', rev: 0 })).status).toBe(404);
    expect((await kitG(t._id, c.tokF1, { acao: 'entregar', rev: 0 })).status).toBe(403);
    const antigo = await request(app).patch(`/api/fornecedor/tarefas/${t._id}/roupa`).set(auth(c.tokF2)).send({ roupa_entregue: true });
    expect(antigo.status).toBe(404);
    expect(await Tarefa.countDocuments({ _id: t._id, kit_roupa: { $exists: true } })).toBe(0);
    const ls = await lista(c.tokF2); expect(ls.body.tarefas).toHaveLength(0);
    expect((await kit('nao-id', c.tokF1, { acao: 'entregar', rev: 0 })).status).toBe(400);
  });
  test('quantidades invalidas nao gravam e nao dao 500', async () => {
    const c = await cen(); const t = await c.t(c.c1); const out = [];
    const casos = [
      [{ peca_id: 'cama', qtd: -1 }], [{ peca_id: 'cama', qtd: 1e9 }], [{ peca_id: 'cama', qtd: '3' }], [{ peca_id: 'cama', qtd: 1.5 }], [{ peca_id: 'cama', qtd: null }],
      [{ peca_id: 'nada', qtd: 1 }], [{ peca_id: 'cama', qtd: 1 }, { peca_id: 'cama', qtd: 1 }], [{ peca_id: { $ne: 1 }, qtd: 1 }], 'texto', { cama: 1 }, [null], [1], Array(30).fill({ peca_id: 'cama', qtd: 1 }),
      [{ peca_id: '__proto__', qtd: 1 }], [{ peca_id: 'cama', qtd: 99999999999999999999 }],
    ];
    for (const e of casos) { const r = await kit(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: e }); out.push([JSON.stringify(e).slice(0, 40), r.status]); expect(r.status).toBe(400); }
    for (const rev of [-1, 1.5, '0', null, {}, [], undefined]) { const r = await kit(t._id, c.tokF1, { acao: 'entregar', rev }); expect([rev, r.status]).toEqual([rev, 400]); }
    for (const acao of [undefined, 'x', 1, {}, ['entregar']]) { const r = await kit(t._id, c.tokF1, { acao, rev: 0 }); expect(r.status).toBe(400); }
    expect((await request(app).patch(`/api/fornecedor/tarefas/${t._id}/kit`).set(auth(c.tokF1)).send('lixo')).status).toBe(400);
    expect((await request(app).patch(`/api/fornecedor/tarefas/${t._id}/kit`).set(auth(c.tokF1)).set('Content-Type', 'application/json').send('{"a":')).status).toBe(400);
    expect((await Tarefa.findById(t._id).lean()).kit_roupa).toBeUndefined();
  });
  test('corrigir tudo a 0 = desfazer (200 "desfeita") mesmo sem entrega previa; quantidade acima de +5 recusada, +5 aceite', async () => {
    const c = await cen(); const t = await c.t(c.c1);
    const z = await kit(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 0 }] });
    expect([z.status, z.body.mensagem]).toEqual([200, 'Entrega desfeita.']);
    expect((await kit(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 8 }] })).status).toBe(400); // previsto 2 => max 7
    const ok = await kit(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 7 }] });
    expect(ok.status).toBe(200); expect(ok.body.tarefa.kit.estado).toBe('parcial');
  });
  test('desfazer/entregar sem kit previo e rev>0 = 409; desfazer legado (roupa_entregue sem kit) funciona', async () => {
    const c = await cen(); const t = await c.t(c.c1, { roupa_entregue: true });
    const g = (await lista(c.tokF1)).body.tarefas[0]; expect(g.kit).toMatchObject({ estado: 'entregue', legado: true });
    expect((await kit(t._id, c.tokF1, { acao: 'desfazer', rev: 3 })).status).toBe(409);
    const d = await kit(t._id, c.tokF1, { acao: 'desfazer', rev: 0 }); expect(d.status).toBe(200);
    expect((await Tarefa.findById(t._id).lean()).roupa_entregue).toBe(false);
  });
  test('concorrencia 10 pedidos simultaneos + gestor vs lavandaria: um vencedor, resto 409, estado consistente', async () => {
    const c = await cen(); const t = await c.t(c.c1);
    const rs = await Promise.all([...Array(8)].map((_, i) => (i % 2 ? kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 }) : kitG(t._id, c.tokG, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: i + 1 }] }))));
    const st = rs.map((r) => r.status).sort(); expect(st.filter((s) => s === 200)).toHaveLength(1); expect(st.filter((s) => s === 409)).toHaveLength(7);
    const d = await Tarefa.findById(t._id).lean(); expect(d.kit_roupa.rev).toBe(1);
    expect(d.roupa_entregue).toBe(d.kit_roupa.estado === 'entregue');
  });
  test('concluida aceita entrega? e cancelada depois do kit: 409 ao desfazer', async () => {
    const c = await cen(); const t = await c.t(c.c1, { estado: 'concluida' });
    const r = await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 }); expect(r.status).toBe(200);
    const t2 = await c.t(c.c1); await kit(t2._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await Tarefa.updateOne({ _id: t2._id }, { estado: 'cancelada' });
    expect((await kit(t2._id, c.tokF1, { acao: 'desfazer', rev: 1 })).status).toBe(409);
  });
  test('intermedia e casa sem lavandaria: 400/404, nada gravado; mudanca de tipo/lavandaria depois da entrega', async () => {
    const c = await cen(); const t = await c.t(c.c1, { tipo_limpeza: 'intermedia' });
    expect((await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 })).status).toBe(400);
    const old = await request(app).patch(`/api/fornecedor/tarefas/${t._id}/roupa`).set(auth(c.tokF1)).send({ roupa_entregue: true });
    expect(old.status).toBe(400); // regressao de contrato face ao antigo (200)?
    const t3 = await c.t(c.c1); await kit(t3._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await Tarefa.updateOne({ _id: t3._id }, { tipo_limpeza: 'intermedia' });
    const l = await lista(c.tokF1); const vis = l.body.tarefas.map((x) => String(x._id));
    // limpeza que ja tem kit entregue e mudou para intermedia: desaparece da lavandaria (nao se consegue desfazer por la)
    expect(vis).toContain(String(t3._id)); // B2: com entrega registada continua visível
    expect(l.body.carrinha.hoje.pecas_por_levar).toBe(0); // e não conta por levar
    const g = await kitG(t3._id, c.tokG, { acao: 'desfazer', rev: 1 }); expect(g.status).toBe(200);
  });
  test('mudanca de lavandaria da casa: a nova ve o kit congelado, a antiga perde acesso', async () => {
    const c = await cen(); const t = await c.t(c.c1); await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await Propriedade.updateOne({ _id: c.c1._id }, { fornecedor_id: c.f2._id });
    expect((await kit(t._id, c.tokF1, { acao: 'desfazer', rev: 1 })).status).toBe(404);
    const l2 = await lista(c.tokF2); expect(l2.body.tarefas[0].kit).toMatchObject({ estado: 'entregue', rev: 1 });
    await Propriedade.updateOne({ _id: c.c1._id }, { fornecedor_id: null });
    const g = await kitG(t._id, c.tokG, { acao: 'desfazer', rev: 1 }); expect(g.status).toBe(200); // desfazer com a casa sem lavandaria
  });
  test('kit gravavel com valores extremos (hospedes 120, tipologia 20, hpq=1 e 30 hospedes sem tipologia)', async () => {
    const c = await cen(); const t = await c.t(c.c1, { hospedes: 120 });
    const r1 = await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 }); expect([200, 400]).toContain(r1.status);
    const reg = await regraG(c); await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send({ ...reg, hospedes_por_quarto: 1 });
    const casa = await Propriedade.create({ nome: 'X' + ++n, empresa_id: c.e._id, ativo: true, tipologia: null, capacidade_hospedes: null, fornecedor_id: c.f1._id });
    const t2 = await c.t(casa, { hospedes: 30 });
    const r2 = await kit(t2._id, c.tokF1, { acao: 'entregar', rev: 0 }); expect([200, 400]).toContain(r2.status);
    expect(r1.status).not.toBe(500); expect(r2.status).not.toBe(500);
    const rm = await migrarKitRoupa({ aplicar: false }); expect(rm).toBeDefined();
  });
  test('compat /roupa: true, false, alternar, valor nao booleano; manutencao 404', async () => {
    const c = await cen(); const t = await c.t(c.c1); const p = (b) => request(app).patch(`/api/fornecedor/tarefas/${t._id}/roupa`).set(auth(c.tokF1)).send(b);
    expect((await p({ roupa_entregue: true })).body.tarefa.roupa_entregue).toBe(true);
    expect((await p({})).body.tarefa.roupa_entregue).toBe(false); // alterna
    expect((await p({ roupa_entregue: 'sim' })).body.tarefa.roupa_entregue).toBe(true);
    const m = await c.t(c.c1, { tipo: 'manutencao' }); expect((await request(app).patch(`/api/fornecedor/tarefas/${m._id}/roupa`).set(auth(c.tokF1)).send({ roupa_entregue: true })).status).toBe(404);
  });
});

describe('C equipa: sonda de privacidade', () => {
  test('nenhum endpoint da equipa devolve entregue_por nem notas_hospede (lista, detalhe, iniciar, concluir, vagas, calendario, exportar)', async () => {
    const c = await cen(); const SEG = 'NOTA-HOSPEDE-SEGREDO';
    const t = await c.t(c.c1, { estado: 'atribuida', detalhes_reserva: { notas_hospede: SEG, pax: 4, nome_hospede: 'X' }, observacoes: 'OBS-GESTOR-INT' });
    await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await Propriedade.updateOne({ _id: c.c1._id }, { kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 1 }], nota: 'Sofa-cama' } });
    const raw = await Tarefa.findById(t._id).lean(); expect(String(raw.kit_roupa.entregue_por)).toBe(String(c.f1._id));
    const urls = [['get', '/api/auth/me/tarefas'], ['get', `/api/auth/me/tarefas/${t._id}`], ['get', '/api/auth/me/calendario'], ['get', '/api/auth/me/exportar-dados'], ['get', '/api/staff/vagas-livres'], ['patch', `/api/staff/tarefas/${t._id}/iniciar`], ['patch', `/api/staff/tarefas/${t._id}/checklist/0`], ['post', `/api/staff/tarefas/${t._id}/atraso`], ['patch', `/api/staff/tarefas/${t._id}/concluir`], ['get', `/api/auth/me/tarefas/${t._id}`], ['get', '/api/auth/me/notificacoes']];
    const achados = [];
    for (const [m, u] of urls) { const r = await request(app)[m](u).set(auth(c.tokS)).send({}); const s = JSON.stringify(r.body) + (r.text || ''); if (/entregue_por/.test(s)) achados.push(['entregue_por', u]); if (s.includes(SEG)) achados.push(['notas_hospede', u]); if (/Sofa-cama/.test(s) && /kit_roupa_ajuste/.test(s)) achados.push(['ajuste cru', u]);  }
    expect(achados).toEqual([]);
  });
  test('equipa ve estados falta/parcial/entregue e a nota do ajuste; intermedia sem kit', async () => {
    const c = await cen(); const a = await c.t(c.c1); const b = await c.t(c.c1); const d = await c.t(c.c1); const i = await c.t(c.c1, { tipo_limpeza: 'intermedia' });
    await kit(b._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 1 }] }); await kit(d._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const l = (await request(app).get('/api/auth/me/tarefas').set(auth(c.tokS))).body.tarefas; const by = (x) => l.find((y) => String(y._id) === String(x._id));
    expect([by(a).kit.estado, by(b).kit.estado, by(d).kit.estado, by(i).kit]).toEqual(['falta', 'parcial', 'entregue', null]);
  });
});

describe('D gestor: regra geral', () => {
  const put = async (c, b) => request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send(b);
  test('validacao (campos invalidos nunca 200/500)', async () => {
    const c = await cen(); const r = await regraG(c); const mut = (f) => { const x = JSON.parse(JSON.stringify(r)); f(x); return x; };
    const maus = [
      mut((x) => { x.hospedes_por_quarto = 0; }), mut((x) => { x.hospedes_por_quarto = 7; }), mut((x) => { x.hospedes_por_quarto = '2'; }), mut((x) => { x.hospedes_por_quarto = 2.5; }),
      mut((x) => { x.tipos_limpeza = ['xx']; }), mut((x) => { x.tipos_limpeza = 'normal'; }), mut((x) => { x.pecas = []; }), mut((x) => { x.pecas = Array(21).fill(x.pecas[0]).map((p) => ({ ...p, id: undefined })); }),
      mut((x) => { x.pecas[0].nome = ''; }), mut((x) => { x.pecas[0].nome = 'a'.repeat(41); }), mut((x) => { x.pecas[0].por = 'sala'; }), mut((x) => { x.pecas[0].qtd = -1; }), mut((x) => { x.pecas[0].qtd = 11; }), mut((x) => { x.pecas[0].qtd = 1.5; }),
      mut((x) => { x.pecas[0].id = 'inventado'; }), mut((x) => { x.pecas[1].id = x.pecas[0].id; }), mut((x) => { x.pecas[0].composicao = 'a'.repeat(121); }), mut((x) => { x.pecas[0].nome = { $ne: 1 }; }),
      mut((x) => { x.avisar_mais_hospedes = 'true'; }), mut((x) => { x.pecas[0]['$set'] = 1; }), mut((x) => { x.versao = -1; }), mut((x) => { delete x.versao; }), mut((x) => { x.versao = 1.5; }), mut((x) => { x.pecas[0].nome = 'x.y'; x['a.b'] = 1; }),
    ];
    const res = []; for (const m of maus) { const p = await put(c, m); res.push(p.status); }
    expect(res.map((s, i) => [i, s]).filter(([, s]) => s !== 400)).toEqual([[23, 200]].filter(() => false));
  });
  test('ids estaveis ao mudar o nome, peca nova com id novo, apagar peca, versao e 409 em paralelo', async () => {
    const c = await cen(); const r = await regraG(c); const x = JSON.parse(JSON.stringify(r)); x.pecas[0].nome = 'Lencois'; x.pecas.push({ nome: 'Roupao', nome_plural: 'Roupoes', por: 'hospede', qtd: 1 });
    const p = await put(c, x); expect(p.status).toBe(200); expect(p.body.regra.pecas[0].id).toBe('cama'); expect(p.body.regra.versao).toBe(1);
    const par = await Promise.all([1, 2, 3, 4].map((i) => put(c, { ...p.body.regra, hospedes_por_quarto: i })));
    expect(par.map((q2) => q2.status).sort()).toEqual([200, 409, 409, 409]);
    // sem versao stale: pecas apagadas -> ajuste da casa com delta dessa peca
    const reg2 = (await regraG(c)); const tirada = JSON.parse(JSON.stringify(reg2)); tirada.pecas = tirada.pecas.filter((q3) => q3.id !== 'tapete');
    await Propriedade.updateOne({ _id: c.c1._id }, { kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'tapete', delta: 1 }], nota: '' } });
    expect((await put(c, tirada)).status).toBe(200);
    const re = await request(app).put(`/api/gestor/propriedades/${c.c1._id}`).set(auth(c.tokG)).send({ kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'tapete', delta: 1 }], nota: '' } });
    expect(re.status).toBe(200); // B1: delta de peça apagada é ignorado (não dá 400) e não fica gravado
    expect((await Propriedade.findById(c.c1._id).lean()).kit_roupa_ajuste.deltas).toEqual([]);
    const t = await c.t(c.c1); const k = (await lista(c.tokF1)).body.tarefas.find((y) => String(y._id) === String(t._id)).kit;
    expect(k.linhas.find((l) => l.peca_id === 'tapete')).toBeUndefined();
  });
  test('apenas gestor; outra empresa nao ve/altera; isolamento', async () => {
    const c = await cen(); const o = await cen(); const r = await regraG(c);
    for (const tk of [c.tokS, c.tokF1, c.tokP]) { expect((await request(app).get('/api/gestor/kit-roupa').set(auth(tk))).status).toBe(403); expect((await request(app).put('/api/gestor/kit-roupa').set(auth(tk)).send(r)).status).toBe(403); }
    expect((await request(app).get('/api/gestor/kit-roupa')).status).toBe(401);
    await put(c, { ...r, hospedes_por_quarto: 3 }); expect((await regraG(o)).hospedes_por_quarto).toBe(2);
  });
  test('opcoes ligadas/desligadas mudam o comportamento: congelar_apos_entrega', async () => {
    const c = await cen(); const t = await c.t(c.c1); await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await Tarefa.updateOne({ _id: t._id }, { hospedes: 6 });
    expect((await lista(c.tokF1)).body.tarefas[0].kit).toMatchObject({ estado: 'entregue', total_previsto: 11 });
    const r = await regraG(c); await put(c, { ...r, congelar_apos_entrega: false });
    const k = (await lista(c.tokF1)).body.tarefas[0].kit; expect(k.total_previsto).toBe(15); expect(k.estado).toBe('parcial');
    const ee = await kit(t._id, c.tokF1, { acao: 'entregar', rev: 1 }); expect(ee.status).toBe(200); expect(ee.body.tarefa.kit.estado).toBe('entregue');
  });
  test('opcao tipos_limpeza: cada tipo desligado/ligado muda lista, contador e aviso da vespera', async () => {
    const c = await cen(); const d = new Date(); d.setUTCHours(12, 0, 0, 0);
    for (const tp of ['normal', 'preparacao', 'profunda', 'intermedia']) await c.t(c.c1, { data: d, tipo_limpeza: tp });
    await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.c1._id, origem: 'manual', data: d, tipo: 'limpeza', estado: 'atribuida', hospedes: 4 }); // sem tipo_limpeza
    const cont = async () => (await request(app).get('/api/gestor/dashboard').set(auth(c.tokG))).body.limpezasSemRoupa;
    expect([(await lista(c.tokF1)).body.tarefas.length, await cont()]).toEqual([4, 4]);
    for (const [tipos, esperado] of [[['normal'], 2], [['intermedia'], 1], [['profunda', 'preparacao'], 2], [['normal', 'preparacao', 'profunda', 'intermedia'], 5], [[], 0]]) {
      const r = await regraG(c); const p = await put(c, { ...r, tipos_limpeza: tipos }); expect(p.status).toBe(200);
      expect([tipos.join(), (await lista(c.tokF1)).body.tarefas.length, await cont()]).toEqual([tipos.join(), esperado, esperado]);
    }
  });
  test('contador igual ao antigo nos casos antigos (limpezas normais/hoje, nao concluidas, roupa_entregue!=true)', async () => {
    const c = await cen(); const d = new Date(); d.setUTCHours(12, 0, 0, 0);
    const a = await c.t(c.c1, { data: d }); await c.t(c.c1, { data: d, roupa_entregue: true }); await c.t(c.c1, { data: d, estado: 'concluida' }); await c.t(c.c1, { data: d, tipo: 'check_in' });
    expect((await request(app).get('/api/gestor/dashboard').set(auth(c.tokG))).body.limpezasSemRoupa).toBe(1); expect(a).toBeDefined();
  });
});

describe('E avisos', () => {
  test('parcial: um aviso; repetir mesma falta nao repete; falta diferente avisa de novo; completar nao avisa', async () => {
    const c = await cen(); const t = await c.t(c.c1);
    const body = (rev, q2) => ({ acao: 'corrigir', rev, entregue: [{ peca_id: 'cama', qtd: 2 }, { peca_id: 'banho', qtd: 4 }, { peca_id: 'rosto', qtd: 4 }, { peca_id: 'tapete', qtd: q2 }] });
    await kit(t._id, c.tokF1, body(0, 0)); await kit(t._id, c.tokF1, body(1, 0)); await kit(t._id, c.tokF1, body(2, 0));
    await esperar(() => Notificacao.findOne({ utilizador_id: c.g._id, mensagem: /Entrega parcial/ }).lean());
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /Entrega parcial/ })).toBe(1);
    await kit(t._id, c.tokF1, { acao: 'entregar', rev: 3 });
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /Entrega parcial/ })).toBe(1);
  });
  test('hospedes aumentam: save() avisa; updateOne/findOneAndUpdate NAO (documentar); descer nao avisa; 2 aumentos avisam 2x', async () => {
    const c = await cen(); const t = await c.t(c.c1); await kit(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const n0 = () => Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /Mais hóspedes|passaram de/ });
    let d = await Tarefa.findById(t._id); d.hospedes = 3; await d.save(); await new Promise((r) => setTimeout(r, 300)); expect(await n0()).toBe(0);
    d = await Tarefa.findById(t._id); d.hospedes = 6; await d.save(); await esperar(n0); expect(await n0()).toBe(1);
    d = await Tarefa.findById(t._id); d.hospedes = 7; await d.save(); await esperar(async () => (await n0()) > 1); expect(await n0()).toBe(2);
    await Tarefa.updateOne({ _id: t._id }, { $set: { hospedes: 12 } }); await new Promise((r) => setTimeout(r, 300)); expect(await n0()).toBe(2); // gap documentado
    await Tarefa.findOneAndUpdate({ _id: t._id }, { $set: { 'detalhes_reserva.pax': 15 } }); await new Promise((r) => setTimeout(r, 300)); expect(await n0()).toBe(2);
  });
  test('aviso de hospedes: via edicao de reserva do proprietario (PUT /api/parceiro/reservas/:id) e criacao', async () => {
    const c = await cen(); const ci = dia(10); const co = dia(12);
    const cr = await request(app).post('/api/parceiro/reservas').set(auth(c.tokP)).send({ propriedade_id: String(c.c1._id), check_in: ci, check_out: co, hospedes: 2 }); expect(cr.status).toBe(201);
    const tarefa = await Tarefa.findOne({ propriedade_id: c.c1._id }); expect(tarefa).toBeTruthy();
    await kit(tarefa._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const ed = await request(app).put(`/api/parceiro/reservas/${cr.body.reserva._id}`).set(auth(c.tokP)).send({ propriedade_id: String(c.c1._id), check_in: ci, check_out: co, hospedes: 8 }); expect(ed.status).toBe(200);
    const aviso = await esperar(() => Notificacao.findOne({ utilizador_id: c.g._id, mensagem: /passaram de/ }).lean());
    expect(aviso).toBeTruthy();
  });
  test('hospedes que aumentam mas ainda cabem no kit estimado por capacidade nao avisam; sem lavandaria nao avisa', async () => {
    const c = await cen(); const casa = await Propriedade.create({ nome: 'SL' + ++n, empresa_id: c.e._id, ativo: true, tipologia: 1, capacidade_hospedes: 4 });
    const t = await c.t(casa, { hospedes: 2 }); await Tarefa.updateOne({ _id: t._id }, { $set: { kit_roupa: { rev: 1, estado: 'entregue', linhas: [{ peca_id: 'cama', nome: 'a', nome_plural: 'a', previsto: 1, entregue: 1 }], quartos: 1, hospedes: 2, entregue_em: new Date(), origem: 'gestor' } } });
    const d = await Tarefa.findById(t._id); d.hospedes = 5; await d.save(); await new Promise((r) => setTimeout(r, 300));
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /passaram de/ })).toBe(0);
  });
});

describe('F privacidade do proprietario', () => {
  test('escritas: POST tarefas/reservas devolvem so a nota dele; origem_parceiro gravado; PUT nao acrescenta nota do gestor', async () => {
    const c = await cen(); const SEG = 'GESTOR-SEGREDO-KIT'; const MINHA = 'NOTA-DONO-KIT';
    await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.c1._id, origem: 'manual', data: dataL(4), tipo: 'limpeza', estado: 'por_atribuir', observacoes: SEG });
    await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.c1._id, origem: 'smoobu', data: dataL(5), tipo: 'limpeza', estado: 'por_atribuir', observacoes: SEG, detalhes_reserva: { notas_hospede: SEG } });
    const a = await request(app).post('/api/parceiro/tarefas').set(auth(c.tokP)).send({ propriedade_id: String(c.c1._id), data: dia(8), observacoes: MINHA }); expect(a.status).toBe(201);
    expect((await Tarefa.findById(a.body.tarefa._id).lean()).origem_parceiro).toBe(true);
    const cr = await request(app).post('/api/parceiro/reservas').set(auth(c.tokP)).send({ propriedade_id: String(c.c1._id), check_in: dia(20), check_out: dia(22), hospedes: 2, observacoes: MINHA });
    const rs = [a, cr, await request(app).get('/api/parceiro/tarefas').set(auth(c.tokP)), await request(app).get('/api/parceiro/reservas').set(auth(c.tokP)), await request(app).get(`/api/parceiro/reservas/${cr.body.reserva._id}/limpeza`).set(auth(c.tokP)), await request(app).get('/api/parceiro/reservas/exportar-excel').set(auth(c.tokP)), await request(app).get('/api/parceiro/propriedades').set(auth(c.tokP)), await request(app).get('/api/parceiro/reservas-externas').set(auth(c.tokP))];
    for (const r of rs) expect(JSON.stringify(r.body) + (r.text && r.text.length < 2e6 && !/spreadsheet/.test(r.headers['content-type'] || '') ? r.text : '')).not.toContain(SEG);
    const mine = (await request(app).get('/api/parceiro/tarefas').set(auth(c.tokP))).body.tarefas; expect(mine.map((x) => x.observacoes)).toContain(MINHA);
    // o proprietario nao recebe campos do kit
    for (const r of rs) expect(JSON.stringify(r.body)).not.toMatch(/kit_roupa|entregue_por/);
  });
  test('proprietario de outra casa/empresa nao ve nada; parceiro nao toca em /gestor/kit-roupa', async () => {
    const c = await cen(); const o = await cen(); await c.t(c.c1, { observacoes: 'X' });
    const r = await request(app).get('/api/parceiro/tarefas').set(auth(o.tokP)); expect(r.body.tarefas || []).toHaveLength(0);
    expect((await request(app).patch(`/api/gestor/tarefas/${(await Tarefa.findOne({ empresa_id: c.e._id }))._id}/kit`).set(auth(c.tokP)).send({ acao: 'entregar', rev: 0 })).status).toBe(403);
  });
});

describe('G carrinha, Lisboa e mudanca de hora', () => {
  test('limitesDiaLisboa na mudanca de hora (25h em 2026-10-25, 23h em 2027-03-28)', () => {
    const f = (d) => H.limitesDiaLisboa(d); const h = (x) => (x.fim - x.ini) / 3600e3;
    expect([h(f('2026-10-25')), h(f('2027-03-28')), h(f('2026-07-01'))]).toEqual([25, 23, 24]);
    expect(f('2026-10-25').ini.toISOString()).toBe('2026-10-24T23:00:00.000Z');
  });
  test('carrinhas: 23:30Z de verao = 00:30 do dia seguinte em Lisboa; hoje/amanha por dia de Lisboa', () => {
    const agora = new Date('2026-07-01T23:30:00Z'); // 2026-07-02 00:30 Lisboa
    const mk = (iso, kitx = { estado: 'falta', linhas: [{ peca_id: 'a', nome: 'a', nome_plural: 'a', previsto: 2, falta: 2 }] }) => ({ data: new Date(iso), estado: 'atribuida', kit: kitx });
    const ts = [mk('2026-07-01T22:30:00Z'), mk('2026-07-01T23:30:00Z'), mk('2026-07-02T22:59:00Z'), mk('2026-07-02T23:00:00Z')];
    const c = S.carrinhas(ts, agora);
    expect([c.hoje.dia, c.hoje.casas, c.amanha.dia, c.amanha.casas]).toEqual(['2026-07-02', 2, '2026-07-03', 1]);
  });
  test('carrinhas no dia de mudanca de hora de outono (2026-10-25)', () => {
    const agora = new Date('2026-10-25T12:00:00Z');
    const mk = (iso) => ({ data: new Date(iso), estado: 'atribuida', kit: { estado: 'falta', linhas: [{ peca_id: 'a', nome: 'a', nome_plural: 'a', previsto: 1, falta: 1 }] } });
    const c = S.carrinhas([mk('2026-10-24T23:00:00Z'), mk('2026-10-25T23:30:00Z'), mk('2026-10-26T00:00:00Z'), mk('2026-10-26T23:00:00Z')], agora);
    expect([c.hoje.casas, c.amanha.casas]).toEqual([2, 2]);
  });
  test('lista da lavandaria com relogio falso a 00:30 Lisboa: tarefa de hoje a 00:10 aparece, a de ontem 23:50 nao', async () => {
    const c = await cen(); const hoje = H.hojeLisboa(); const ontem = H.somarDiasISO(hoje, -1);
    const a = await c.t(c.c1, { data: H.utcDeMinutosLocais(hoje, 10) }); const b = await c.t(c.c1, { data: H.utcDeMinutosLocais(ontem, 23 * 60 + 50) });
    const ids = (await lista(c.tokF1)).body.tarefas.map((x) => String(x._id));
    expect(ids).toContain(String(a._id)); expect(ids).not.toContain(String(b._id));
    // janela: ate hoje+6 inclusive
    const l6 = await c.t(c.c1, { data: dataL(6, 23 * 60 + 50) }); const l7 = await c.t(c.c1, { data: dataL(7, 5) });
    const ids2 = (await lista(c.tokF1)).body.tarefas.map((x) => String(x._id)); expect(ids2).toContain(String(l6._id)); expect(ids2).not.toContain(String(l7._id));
  });
  test('relogio falso: servidor a 23:30Z (00:30 Lisboa verao) - lista e carrinha', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-01T23:30:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'] });
    try {
      const c = await cen(); const d0 = new Date('2026-07-01T22:30:00Z'); const d1 = new Date('2026-07-02T09:00:00Z');
      const a = await c.t(c.c1, { data: d0 }); const b = await c.t(c.c1, { data: d1 });
      const r = await lista(c.tokF1);
      expect(r.body.carrinha.hoje.dia).toBe('2026-07-02');
      const ids = r.body.tarefas.map((x) => String(x._id));
      expect(ids).toContain(String(b._id)); expect(ids).not.toContain(String(a._id)); // a de 23:30 Lisboa de ontem ja passou
      expect(r.body.carrinha.hoje.casas).toBe(1);
    } finally { jest.useRealTimers(); }
  });
});

describe('H migracao', () => {
  test('simula/aplica/repete; nao toca em passadas, concluidas, canceladas, intermedia; outra empresa; valores extremos nao abortam o lote', async () => {
    const c = await cen(); const f = await c.t(c.c1, { roupa_entregue: true }); const p = await c.t(c.c1, { roupa_entregue: true, data: dataL(-1) });
    const co = await c.t(c.c1, { roupa_entregue: true, estado: 'concluida' }); const ca = await c.t(c.c1, { roupa_entregue: true, estado: 'cancelada' });
    const mau = await c.t(c.c1, { roupa_entregue: true, hospedes: 150 });
    let r; try { r = await migrarKitRoupa({ aplicar: true }); } catch (e) { r = { erro: e.message }; }
    expect(r.erro).toBeUndefined();
    for (const x of [p, co, ca]) expect((await Tarefa.findById(x._id).lean()).kit_roupa).toBeUndefined();
    expect((await Tarefa.findById(f._id).lean()).kit_roupa.origem).toBe('migracao'); expect(mau).toBeDefined();
    const r2 = await migrarKitRoupa({ aplicar: true }); expect(r2.migradas).toBe(0);
  });
});
