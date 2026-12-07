/**
 * «Marcar todos» / «Desmarcar todos» de uma secção da checklist da equipa:
 * PATCH /api/staff/tarefas/:id/checklist/:seccaoIndex  { concluido }
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({
  obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }),
}));

const app = require('../server');
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Utilizador = require('../models/Utilizador');

let mongod;
let n = 0;
const SENHA = 'p-de-teste-123';
const hash = bcrypt.hashSync(SENHA, 4);
const auth = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;

const SECOES = () => [
  { nome: 'Quartos', items: [{ texto: 'a', concluido: false }, { texto: 'b', concluido: true }, { texto: 'c', concluido: false }] },
  { nome: 'Cozinha', items: [{ texto: 'd', concluido: false }] },
  { nome: 'Vazia', items: [] },
];

async function cenario() {
  const e = await Empresa.create({ nome: 'E' + ++n });
  const mk = (nome, role, emp = e) =>
    Utilizador.create({ nome, email: `${nome}${++n}@x.pt`, password_hash: hash, empresa_id: emp._id, role, ativo: true, dias_folga: [] });
  const ana = await mk('Ana', 'staff');
  const bia = await mk('Bia', 'staff');
  const p = await Propriedade.create({ nome: 'Casa' + ++n, empresa_id: e._id, smoobu_id: String(++n), ativo: true, capacidade_hospedes: 4, tempo_limpeza_minutos: 60 });
  const tarefa = (ex = {}) =>
    Tarefa.create({ empresa_id: e._id, propriedade_id: p._id, utilizador_id: ana._id, data: new Date(), tempo_limpeza_minutos: 60, estado: 'atribuida', tipo: 'limpeza', checklist_dinamica: SECOES(), ...ex });
  return { e, ana, bia, tarefa, tokAna: await login(ana), tokBia: await login(bia) };
}
const url = (t, s) => `/api/staff/tarefas/${t._id}/checklist/${s}`;
const marcados = async (t, s) => (await Tarefa.findById(t._id)).checklist_dinamica[s].items.map((i) => i.concluido);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Tarefa.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('Marcar todos / Desmarcar todos numa secção', () => {
  test('marca todos os itens só da secção pedida e grava primeiro_item_checklist_em', async () => {
    const c = await cenario();
    const t = await c.tarefa();
    const r = await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({ concluido: true });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ seccao: 'Quartos', concluido: true, total: 3 });
    expect(await marcados(t, 0)).toEqual([true, true, true]);
    expect(await marcados(t, 1)).toEqual([false]);
    expect((await Tarefa.findById(t._id)).primeiro_item_checklist_em).toBeInstanceOf(Date);
  });

  test('desmarca todos e mantém o primeiro_item_checklist_em já gravado', async () => {
    const c = await cenario();
    const antes = new Date('2040-01-01T10:00:00Z');
    const t = await c.tarefa({ primeiro_item_checklist_em: antes });
    await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({ concluido: true });
    const r = await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({ concluido: false });
    expect(r.status).toBe(200);
    expect(await marcados(t, 0)).toEqual([false, false, false]);
    expect((await Tarefa.findById(t._id)).primeiro_item_checklist_em.getTime()).toBe(antes.getTime());
  });

  test('desmarcar não grava primeiro_item_checklist_em; secção vazia também não', async () => {
    const c = await cenario();
    const t = await c.tarefa();
    await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({ concluido: false });
    expect((await Tarefa.findById(t._id)).primeiro_item_checklist_em ?? null).toBeNull();
    const r = await request(app).patch(url(t, 2)).set(auth(c.tokAna)).send({ concluido: true });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(0);
    expect((await Tarefa.findById(t._id)).primeiro_item_checklist_em ?? null).toBeNull();
  });

  test('recusa se a limpeza já está concluída; aceita se foi fechada pelo sistema', async () => {
    const c = await cenario();
    const feita = await c.tarefa({ estado: 'concluida', conclusao_origem: 'staff' });
    const r = await request(app).patch(url(feita, 0)).set(auth(c.tokAna)).send({ concluido: true });
    expect(r.status).toBe(400);
    expect(await marcados(feita, 0)).toEqual([false, true, false]);
    const auto = await c.tarefa({ estado: 'concluida', conclusao_origem: 'automatica' });
    const r2 = await request(app).patch(url(auto, 0)).set(auth(c.tokAna)).send({ concluido: true });
    expect(r2.status).toBe(200);
    expect(await marcados(auto, 0)).toEqual([true, true, true]);
  });

  test('só a própria pessoa da tarefa: outra pessoa da empresa recebe 404 e nada muda', async () => {
    const c = await cenario();
    const t = await c.tarefa();
    const r = await request(app).patch(url(t, 0)).set(auth(c.tokBia)).send({ concluido: true });
    expect(r.status).toBe(404);
    expect(await marcados(t, 0)).toEqual([false, true, false]);
  });

  test('pessoa de outra empresa recebe 404', async () => {
    const c = await cenario();
    const outra = await cenario();
    const t = await c.tarefa();
    const r = await request(app).patch(url(t, 0)).set(auth(outra.tokAna)).send({ concluido: true });
    expect(r.status).toBe(404);
  });

  test('pedidos inválidos: sem sessão 401; sem booleano, secção inexistente ou índice inválido 400', async () => {
    const c = await cenario();
    const t = await c.tarefa();
    expect((await request(app).patch(url(t, 0)).send({ concluido: true })).status).toBe(401);
    expect((await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({})).status).toBe(400);
    expect((await request(app).patch(url(t, 0)).set(auth(c.tokAna)).send({ concluido: 'sim' })).status).toBe(400);
    expect((await request(app).patch(url(t, 9)).set(auth(c.tokAna)).send({ concluido: true })).status).toBe(400);
    expect((await request(app).patch(url(t, 'x')).set(auth(c.tokAna)).send({ concluido: true })).status).toBe(400);
    expect((await request(app).patch(url(t, -1)).set(auth(c.tokAna)).send({ concluido: true })).status).toBe(400);
    expect((await request(app).patch(`/api/staff/tarefas/nao-e-id/checklist/0`).set(auth(c.tokAna)).send({ concluido: true })).status).toBe(400);
    expect(await marcados(t, 0)).toEqual([false, true, false]);
  });

  test('o toggle por item continua a funcionar', async () => {
    const c = await cenario();
    const t = await c.tarefa();
    const r = await request(app).patch(`${url(t, 0)}/item/0`).set(auth(c.tokAna)).send({ concluido: true });
    expect(r.status).toBe(200);
    expect(await marcados(t, 0)).toEqual([true, true, false]);
  });
});
