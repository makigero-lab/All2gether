/**
 * Kit de roupa limpa: API (lavandaria, gestor, equipa), congelar, avisos, concorrência, permissões, contador e migração.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }) }));

const app = require('../server');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Notificacao = require('../models/Notificacao');
const H = require('../utils/horario');
const { migrarKitRoupa } = require('../scripts/migrar-kit-roupa');
const { avisarTipologiaEmFalta } = require('../utils/kitRoupaServico');
const { comoAdmin } = require('./helpersAdmin');

const PASS = 'teste123';
let mongod;
let n = 0;
const hash = bcrypt.hashSync(PASS, 4);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: PASS })).body.token;
const diaLisboa = (off = 0) => H.somarDiasISO(H.hojeLisboa(), off);
const dataLisboa = (off = 0, min = 600) => H.utcDeMinutosLocais(diaLisboa(off), min);
const dataUtcHoje = () => { const d = new Date(); d.setUTCHours(10, 0, 0, 0); return d; };
const esperar = async (fn, ms = 3000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 50)); } };

async function cenario() {
  const e = await Empresa.create({ nome: 'Kit' + ++n });
  const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}${++n}@k.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true });
  const g = await mk('gestor', 'gestor');
  const staff = await mk('staff', 'staff');
  const f1 = await mk('lav1', 'fornecedor');
  const f2 = await mk('lav2', 'fornecedor');
  const casa = (nome, extra = {}) => Propriedade.create({ nome: nome + n, empresa_id: e._id, ativo: true, tipologia: 2, capacidade_hospedes: 4, ...extra });
  const c1 = await casa('Casa1', { fornecedor_id: f1._id });
  const c2 = await casa('Casa2', { fornecedor_id: f2._id });
  const cSem = await casa('SemLav');
  const t = (p, x = {}) => Tarefa.create({ empresa_id: e._id, propriedade_id: p._id, origem: 'manual', data: dataLisboa(0), tipo: 'limpeza', estado: 'atribuida', utilizador_id: staff._id, equipa_atribuida: [staff._id], hospedes: 4, ...x });
  return { e, g, staff, f1, f2, c1, c2, cSem, t, tokG: await login(g), tokS: await login(staff), tokF1: await login(f1), tokF2: await login(f2) };
}
const lista = (c, tok = c.tokF1) => request(app).get('/api/fornecedor/tarefas').set(auth(tok));
const kitPatch = (id, tok, body) => request(app).patch(`/api/fornecedor/tarefas/${id}/kit`).set(auth(tok)).send(body);

beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

describe('lista da lavandaria', () => {
  test('mostra o kit, a carrinha de hoje e de amanhã; sem intermédia, manutenção, cancelada nem outras lavandarias', async () => {
    const c = await cenario();
    const t1 = await c.t(c.c1);
    await c.t(c.c1, { tipo_limpeza: 'intermedia' });
    await c.t(c.c1, { tipo: 'manutencao' });
    await c.t(c.c1, { tipo: 'check_in' });
    await c.t(c.c1, { estado: 'cancelada' });
    await c.t(c.c2);
    const amanha = await c.t(c.c1, { data: dataLisboa(1), hospedes: 2 });
    const r = await lista(c);
    expect(r.status).toBe(200);
    expect(r.body.tarefas.map((t) => String(t._id)).sort()).toEqual([String(t1._id), String(amanha._id)].sort());
    const kit = r.body.tarefas.find((t) => String(t._id) === String(t1._id)).kit;
    expect(kit).toMatchObject({ estado: 'falta', total_previsto: 11, rev: 0 });
    expect(r.body.tarefas[0].detalhes_reserva).toBeUndefined();
    expect(r.body.carrinha.hoje).toMatchObject({ dia: diaLisboa(0), casas: 1, pecas_previstas: 11, pecas_por_levar: 11 });
    expect(r.body.carrinha.amanha).toMatchObject({ dia: diaLisboa(1), casas: 1, pecas_previstas: 7 }); // T2, 2 hóspedes: 2+2+2+1
  });

  test('o «hoje» é o de Lisboa: 00:30 de Lisboa conta como hoje', async () => {
    const c = await cenario();
    const t = await c.t(c.c1, { data: H.utcDeMinutosLocais(diaLisboa(0), 30) });
    const r = await lista(c);
    expect(r.body.tarefas.map((x) => String(x._id))).toContain(String(t._id));
    expect(r.body.carrinha.hoje.casas).toBe(1);
  });

  test('tipos de limpeza com kit são configuráveis (intermédia ligada)', async () => {
    const c = await cenario();
    await c.t(c.c1, { tipo_limpeza: 'intermedia' });
    const reg = (await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokG))).body.regra;
    const put = await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send({ ...reg, tipos_limpeza: ['normal', 'intermedia'] });
    expect(put.status).toBe(200);
    expect((await lista(c)).body.tarefas).toHaveLength(1);
  });
});

describe('registar entrega', () => {
  test('entrega completa, correção, desfazer, e o roupa_entregue acompanha', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const a = await kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    expect(a.status).toBe(200);
    expect(a.body.tarefa).toMatchObject({ roupa_entregue: true, kit: { estado: 'entregue', rev: 1 } });
    const doc = await Tarefa.findById(t._id).lean();
    expect(doc.kit_roupa).toMatchObject({ origem: 'lavandaria', estado: 'entregue' });
    expect(String(doc.kit_roupa.entregue_por)).toBe(String(c.f1._id));
    const b = await kitPatch(t._id, c.tokF1, { acao: 'corrigir', rev: 1, entregue: [{ peca_id: 'cama', qtd: 2 }, { peca_id: 'banho', qtd: 3 }, { peca_id: 'rosto', qtd: 4 }, { peca_id: 'tapete', qtd: 1 }] });
    expect(b.body.tarefa.kit).toMatchObject({ estado: 'parcial', rev: 2, total_falta: 1, frase_falta: '1 toalha de banho' });
    expect((await Tarefa.findById(t._id).lean()).roupa_entregue).toBe(false);
    const d = await kitPatch(t._id, c.tokF1, { acao: 'desfazer', rev: 2 });
    expect(d.status).toBe(200);
    const fim = await Tarefa.findById(t._id).lean();
    expect(fim.kit_roupa).toBeUndefined();
    expect(fim.roupa_entregue).toBe(false);
  });

  test('entrega parcial avisa o gestor no sino (uma vez por assinatura); a falta não passa à visita seguinte', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const seguinte = await c.t(c.c1, { data: dataLisboa(2) });
    const corpo = { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 2 }, { peca_id: 'banho', qtd: 4 }, { peca_id: 'rosto', qtd: 4 }] };
    expect((await kitPatch(t._id, c.tokF1, corpo)).status).toBe(200);
    const aviso = await esperar(() => Notificacao.findOne({ utilizador_id: c.g._id, mensagem: /Entrega parcial/ }).lean());
    expect(aviso.mensagem).toMatch(/falta 1 tapete/);
    await kitPatch(t._id, c.tokF1, { ...corpo, rev: 1 }); // mesma falta: não repete
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /Entrega parcial/ })).toBe(1);
    const r = await lista(c);
    expect(r.body.tarefas.find((x) => String(x._id) === String(seguinte._id)).kit).toMatchObject({ estado: 'falta', total_previsto: 11 });
  });

  test('o kit entregue fica congelado quando mudam hóspedes, regra e ajuste; mais hóspedes avisam gestor e lavandaria', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    await kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const doc = await Tarefa.findById(t._id);
    doc.hospedes = 8;
    await doc.save();
    await Propriedade.updateOne({ _id: c.c1._id }, { $set: { kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 3 }] } } });
    const reg = (await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokG))).body.regra;
    reg.pecas[0].qtd = 4;
    await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send(reg);
    const r = await lista(c);
    expect(r.body.tarefas[0].kit).toMatchObject({ estado: 'entregue', total_previsto: 11 });
    expect(await esperar(() => Notificacao.findOne({ utilizador_id: c.g._id, mensagem: /passaram de 4 para 8/ }).lean())).toBeTruthy();
    expect(await esperar(() => Notificacao.findOne({ utilizador_id: c.f1._id, mensagem: /passaram de 4 para 8/ }).lean())).toBeTruthy();
  });

  test('o aviso de mais hóspedes pode ser desligado nas Configurações', async () => {
    const c = await cenario();
    const reg = (await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokG))).body.regra;
    await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send({ ...reg, avisar_mais_hospedes: false });
    const t = await c.t(c.c1);
    await kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const doc = await Tarefa.findById(t._id);
    doc.hospedes = 9;
    await doc.save();
    await new Promise((r) => setTimeout(r, 400));
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /passaram/ })).toBe(0);
  });

  test('concorrência: rev antigo = 409; dois pedidos com o mesmo rev = um 200 e um 409', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const [a, b] = await Promise.all([kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 }), kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const velho = await kitPatch(t._id, c.tokF1, { acao: 'desfazer', rev: 0 });
    expect(velho.status).toBe(409);
    expect(velho.body.codigo).toBe('CONFLITO_CONCORRENCIA');
    expect((await kitPatch(t._id, c.tokF1, { acao: 'desfazer', rev: 1 })).status).toBe(200);
  });

  test('validação: peça desconhecida, excesso, chaves $, cancelada recusada; 404 noutra lavandaria', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    expect((await kitPatch(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'zzz', qtd: 1 }] })).status).toBe(400);
    expect((await kitPatch(t._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 99 }] })).status).toBe(400);
    expect((await kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: { $gt: 0 } })).status).toBe(400);
    expect((await kitPatch(t._id, c.tokF2, { acao: 'entregar', rev: 0 })).status).toBe(404);
    expect((await Tarefa.findById(t._id).lean()).kit_roupa).toBeUndefined();
    const canc = await c.t(c.c1, { estado: 'cancelada' });
    expect((await kitPatch(canc._id, c.tokF1, { acao: 'entregar', rev: 0 })).status).toBe(409);
    const legado = await request(app).patch(`/api/fornecedor/tarefas/${canc._id}/roupa`).set(auth(c.tokF1)).send({ roupa_entregue: true });
    expect(legado.status).toBe(409);
    expect((await Tarefa.findById(canc._id).lean()).roupa_entregue).toBe(false);
    expect((await kitPatch(t._id, c.tokS, { acao: 'entregar', rev: 0 })).status).toBe(403);
    expect((await kitPatch(t._id, c.tokG, { acao: 'entregar', rev: 0 })).status).toBe(403);
  });

  test('endpoint antigo /roupa continua a funcionar (kit completo / desfazer)', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const r1 = await request(app).patch(`/api/fornecedor/tarefas/${t._id}/roupa`).set(auth(c.tokF1)).send({ roupa_entregue: true });
    expect(r1.status).toBe(200);
    expect((await Tarefa.findById(t._id).lean()).kit_roupa.estado).toBe('entregue');
    const r2 = await request(app).patch(`/api/fornecedor/tarefas/${t._id}/roupa`).set(auth(c.tokF1)).send({ roupa_entregue: false });
    expect(r2.status).toBe(200);
    expect((await Tarefa.findById(t._id).lean()).roupa_entregue).toBe(false);
  });

  test('o gestor também corrige (origem gestor)', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const r = await request(app).patch(`/api/gestor/tarefas/${t._id}/kit`).set(auth(c.tokG)).send({ acao: 'entregar', rev: 0 });
    expect(r.status).toBe(200);
    expect((await Tarefa.findById(t._id).lean()).kit_roupa.origem).toBe('gestor');
  });
});

describe('equipa: vê o kit mas não quem o registou', () => {
  test('lista e detalhe têm `kit` e nenhum entregue_por; casa sem lavandaria não tem kit', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const sem = await c.t(c.cSem);
    await kitPatch(t._id, c.tokF1, { acao: 'entregar', rev: 0 });
    const l = await request(app).get('/api/auth/me/tarefas').set(auth(c.tokS));
    expect(JSON.stringify(l.body)).not.toMatch(/entregue_por/);
    expect(l.body.tarefas.find((x) => String(x._id) === String(t._id)).kit).toMatchObject({ estado: 'entregue' });
    expect(l.body.tarefas.find((x) => String(x._id) === String(sem._id)).kit).toBeNull();
    expect(l.body.tarefas[0].propriedade_id.kit_roupa_ajuste).toBeUndefined();
    const d = await request(app).get(`/api/auth/me/tarefas/${t._id}`).set(auth(c.tokS));
    expect(d.body.tarefa.kit.total_previsto).toBe(11);
    expect(JSON.stringify(d.body)).not.toMatch(/entregue_por/);
  });
});

describe('configurações do gestor', () => {
  test('GET devolve a regra padrão; PUT grava com versão; versão velha = 409; inválido = 400; staff 403', async () => {
    const c = await cenario();
    const g = await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokG));
    expect(g.body.regra).toMatchObject({ versao: 0, gravada: false, hospedes_por_quarto: 2 });
    const corpo = { ...g.body.regra };
    corpo.pecas = [...corpo.pecas, { nome: 'Roupão', nome_plural: 'Roupões', por: 'hospede', qtd: 1 }];
    const p = await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send(corpo);
    expect(p.status).toBe(200);
    expect(p.body.regra.versao).toBe(1);
    expect(p.body.regra.pecas).toHaveLength(5);
    const novoId = p.body.regra.pecas[4].id;
    expect(novoId).toMatch(/^p[0-9a-f]{8}$/);
    const velho = await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send(corpo);
    expect(velho.status).toBe(409);
    expect((await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c.tokG))).send({ ...p.body.regra, hospedes_por_quarto: 9 })).status).toBe(400);
    expect((await request(app).get('/api/gestor/kit-roupa').set(auth(c.tokS))).status).toBe(403);
    expect((await request(app).put('/api/gestor/kit-roupa').set(auth(c.tokF1)).send(corpo)).status).toBe(403);
  });

  test('ajuste da casa via PUT /propriedades/:id (e null volta à regra geral)', async () => {
    const c = await cenario();
    const t = await c.t(c.c1);
    const aj = { modo: 'ajustado', deltas: [{ peca_id: 'cama', delta: 1 }], nota: 'Sofá-cama' };
    const r = await request(app).put(`/api/gestor/propriedades/${c.c1._id}`).set(auth(c.tokG)).send({ kit_roupa_ajuste: aj });
    expect(r.status).toBe(200);
    const k = (await lista(c)).body.tarefas.find((x) => String(x._id) === String(t._id)).kit;
    expect(k).toMatchObject({ total_previsto: 12, ajustado: true, nota: 'Sofá-cama' });
    expect((await request(app).put(`/api/gestor/propriedades/${c.c1._id}`).set(auth(c.tokG)).send({ kit_roupa_ajuste: { modo: 'ajustado', deltas: [{ peca_id: 'nao', delta: 99 }] } })).status).toBe(400);
    expect((await request(app).put(`/api/gestor/propriedades/${c.c1._id}`).set(auth(c.tokG)).send({ kit_roupa_ajuste: null })).status).toBe(200);
    expect((await lista(c)).body.tarefas[0].kit.total_previsto).toBe(11);
  });
});

describe('contador «Sem roupa entregue» do gestor', () => {
  test('conta em falta e em parte, não as entregues nem as intermédias nem as canceladas', async () => {
    const c = await cenario();
    const dia = dataUtcHoje();
    const a = await c.t(c.c1, { data: dia });
    const b = await c.t(c.c1, { data: dia });
    await c.t(c.c1, { data: dia });
    await c.t(c.c1, { data: dia, tipo_limpeza: 'intermedia' });
    await c.t(c.c1, { data: dia, estado: 'cancelada' });
    await c.t(c.cSem, { data: dia });
    await kitPatch(a._id, c.tokF1, { acao: 'entregar', rev: 0 });
    await kitPatch(b._id, c.tokF1, { acao: 'corrigir', rev: 0, entregue: [{ peca_id: 'cama', qtd: 1 }] });
    const r = await request(app).get('/api/gestor/dashboard').set(auth(c.tokG));
    expect(r.body.limpezasSemRoupa).toBe(2);
  });
});

describe('aviso da tipologia em falta', () => {
  test('casa sem tipologia nem hóspedes: um aviso por casa; desligável', async () => {
    const c = await cenario();
    const casa = await Propriedade.create({ nome: 'Sem tipologia' + n, empresa_id: c.e._id, ativo: true, tipologia: null, capacidade_hospedes: null, fornecedor_id: c.f1._id });
    await c.t(casa, { data: dataUtcHoje(), hospedes: null });
    const ini = new Date(dataUtcHoje().getTime() - 3600e3);
    const fim = new Date(dataUtcHoje().getTime() + 3600e3);
    expect((await avisarTipologiaEmFalta(ini, fim)).avisadas).toBe(1);
    await avisarTipologiaEmFalta(ini, fim);
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /Falta a tipologia/ })).toBe(1);
    const c2 = await cenario();
    const casa2 = await Propriedade.create({ nome: 'S2' + n, empresa_id: c2.e._id, ativo: true, tipologia: null, fornecedor_id: c2.f1._id });
    await c2.t(casa2, { data: dataUtcHoje(), hospedes: null });
    const reg = (await request(app).get('/api/gestor/kit-roupa').set(auth(c2.tokG))).body.regra;
    await request(app).put('/api/gestor/kit-roupa').set(auth(await comoAdmin(c2.tokG))).send({ ...reg, avisar_tipologia_em_falta: false });
    await avisarTipologiaEmFalta(ini, fim);
    expect(await Notificacao.countDocuments({ utilizador_id: c2.g._id, mensagem: /Falta a tipologia/ })).toBe(0);
  });
});

describe('migração', () => {
  test('simulação não escreve; aplicar migra só as futuras abertas; segunda execução não muda nada', async () => {
    const c = await cenario();
    const futura = await c.t(c.c1, { roupa_entregue: true });
    const passada = await c.t(c.c1, { roupa_entregue: true, data: dataLisboa(-3) });
    const concluida = await c.t(c.c1, { roupa_entregue: true, estado: 'concluida' });
    const intermedia = await c.t(c.c1, { roupa_entregue: true, tipo_limpeza: 'intermedia' });
    const sim = await migrarKitRoupa({ aplicar: false });
    expect(sim).toMatchObject({ aplicado: false, encontradas: 2, migradas: 1, saltadas: 1 });
    expect((await Tarefa.findById(futura._id).lean()).kit_roupa).toBeUndefined();
    const ap = await migrarKitRoupa({ aplicar: true });
    expect(ap).toMatchObject({ encontradas: 2, migradas: 1, saltadas: 1 });
    const f = await Tarefa.findById(futura._id).lean();
    expect(f.kit_roupa).toMatchObject({ rev: 1, estado: 'entregue', origem: 'migracao', entregue_por: null });
    expect(f.kit_roupa.linhas.every((l) => l.entregue === l.previsto)).toBe(true);
    expect(f.roupa_entregue).toBe(true);
    for (const x of [passada, concluida, intermedia]) expect((await Tarefa.findById(x._id).lean()).kit_roupa).toBeUndefined();
    const de_novo = await migrarKitRoupa({ aplicar: true });
    expect(de_novo).toMatchObject({ encontradas: 1, migradas: 0, saltadas: 1 });
    expect((await Tarefa.findById(futura._id).lean()).kit_roupa.rev).toBe(1);
  });
});
