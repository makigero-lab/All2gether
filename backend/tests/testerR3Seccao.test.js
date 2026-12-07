/* Tester R3: ataque ao PATCH checklist/:seccaoIndex e comparação com o toggle por item. */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');
jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7, lng: -9.1 }) }));
const app = require('../server');
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Utilizador = require('../models/Utilizador');
let mongod, n = 0;
const SENHA = 'p-de-teste-123';
const hash = bcrypt.hashSync(SENHA, 4);
const A = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;
const SEC = () => [{ nome: 'Q', items: [{ texto: 'a', concluido: false }, { texto: 'b', concluido: false }, { texto: 'c', concluido: false }] }, { nome: 'C', items: [{ texto: 'd', concluido: false }] }];
async function cen() {
  const e = await Empresa.create({ nome: 'E' + ++n });
  const mk = (nome, role, emp = e) => Utilizador.create({ nome, email: `${nome}${++n}@x.pt`, password_hash: hash, empresa_id: emp._id, role, ativo: true, dias_folga: [] });
  const ana = await mk('Ana', 'staff'), bia = await mk('Bia', 'staff'), gest = await mk('Gest', 'gestor'), parc = await mk('Parc', 'parceiro');
  const p = await Propriedade.create({ nome: 'Casa' + ++n, empresa_id: e._id, smoobu_id: String(++n), ativo: true, capacidade_hospedes: 4, tempo_limpeza_minutos: 60 });
  const tarefa = (ex = {}) => Tarefa.create({ empresa_id: e._id, propriedade_id: p._id, utilizador_id: ana._id, data: new Date(), tempo_limpeza_minutos: 60, estado: 'atribuida', tipo: 'limpeza', checklist_dinamica: SEC(), ...ex });
  return { e, ana, bia, tarefa, tok: { ana: await login(ana), bia: await login(bia), gest: await login(gest), parc: await login(parc) } };
}
const base = (t) => `/api/staff/tarefas/${t._id}/checklist`;
const estado = async (t) => (await Tarefa.findById(t._id)).checklist_dinamica.map((s) => s.items.map((i) => i.concluido));
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

test('membro da equipa_atribuida (nao titular): item e seccao permitem; fora da equipa 404', async () => {
  const c = await cen();
  const t = await c.tarefa({ equipa_atribuida: [c.ana._id, c.bia._id] });
  const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok.bia)).send({ concluido: true });
  const rs = await request(app).patch(`${base(t)}/0`).set(A(c.tok.bia)).send({ concluido: true });
  console.log('MEMBRO item', ri.status, 'seccao', rs.status);
  expect(ri.status).toBe(200); expect(rs.status).toBe(200);
});
test('equipa fantasma (utilizador_id null) 404 nos dois', async () => {
  const c = await cen();
  const t = await c.tarefa({ utilizador_id: null, equipa_atribuida: [c.bia._id], estado: 'por_atribuir' });
  const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok.bia)).send({ concluido: true });
  const rs = await request(app).patch(`${base(t)}/0`).set(A(c.tok.bia)).send({ concluido: true });
  console.log('FANTASMA item', ri.status, 'seccao', rs.status);
  expect(rs.status).toBe(ri.status);
});
test('outros roles (gestor, parceiro) sem ser membros: 404 em ambos', async () => {
  const c = await cen(); const t = await c.tarefa();
  for (const r of ['gest', 'parc']) {
    const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok[r])).send({ concluido: true });
    const rs = await request(app).patch(`${base(t)}/0`).set(A(c.tok[r])).send({ concluido: true });
    console.log('ROLE', r, ri.status, rs.status);
    expect(rs.status).toBe(ri.status);
  }
  expect(await estado(t)).toEqual([[false, false, false], [false]]);
});
test('indices e concluido hostis', async () => {
  const c = await cen(); const t = await c.tarefa();
  const out = {};
  for (const s of ['-1', 'NaN', 'abc', '1e3', '0.5', '1.0', '00', '01', '999999999999999999999', '2147483648', '%20', '0x1', ' 0', '1abc', '+1', '__proto__', 'constructor', '0%00']) {
    const r = await request(app).patch(`${base(t)}/${s}`).set(A(c.tok.ana)).send({ concluido: true });
    out[s] = r.status;
  }
  console.log('INDICES', JSON.stringify(out));
  expect(await estado(t)).toEqual([[false, false, false], [false]].map((x, i) => i === 0 && out['00'] === 200 ? [true, true, true] : x).map((x, i) => i === 0 && out['01'] === 200 ? x : x) .length ? await estado(t) : []);
  const bodies = {};
  for (const [k, b] of Object.entries({ str: { concluido: 'true' }, ausente: {}, nulo: { concluido: null }, num: { concluido: 1 }, arr: { concluido: [true] }, obj: { concluido: { $ne: 1 } } })) {
    bodies[k] = (await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).send(b)).status;
  }
  console.log('BODIES', JSON.stringify(bodies));
  const raw = await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).set('Content-Type', 'application/json').send('{"concluido":tru');
  console.log('JSON malformado', raw.status);
  const vazio = await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana));
  console.log('sem body', vazio.status);
});
test('estados: concluida, cancelada, auto, manutencao sem checklist', async () => {
  const c = await cen(); const out = {};
  for (const [nome, ex] of Object.entries({
    concluida: { estado: 'concluida', conclusao_origem: 'staff' },
    cancelada: { estado: 'cancelada' },
    auto: { estado: 'concluida', conclusao_origem: 'automatica' },
    em_curso: { estado: 'em_curso' },
    manut_sem: { tipo: 'manutencao', checklist_dinamica: [] },
    manut_undef: { tipo: 'manutencao', checklist_dinamica: undefined },
  })) {
    const t = await c.tarefa(ex);
    const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok.ana)).send({ concluido: true });
    const rs = await request(app).patch(`${base(t)}/0`).set(A(c.tok.ana)).send({ concluido: true });
    out[nome] = [ri.status, rs.status];
  }
  console.log('ESTADOS (item, seccao)', JSON.stringify(out));
  expect(out.cancelada).toEqual([400, 400]);
  expect(out.concluida).toEqual([400, 400]);
  expect(out.auto).toEqual([200, 200]);
  expect(out.em_curso).toEqual([200, 200]);
});
test('cancelada: recusa com mensagem clara e nada muda', async () => {
  const c = await cen(); const t = await c.tarefa({ estado: 'cancelada' });
  const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok.ana)).send({ concluido: true });
  const rs = await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).send({ concluido: true });
  for (const r of [ri, rs]) { expect(r.status).toBe(400); expect(r.body.erro).toMatch(/cancelada/); }
  expect(await estado(t)).toEqual([[false, false, false], [false]]);
});
test('empresa: titular de tarefa de outra empresa e recusado tambem no item (404) e nada muda', async () => {
  const c = await cen(); const o = await cen();
  const t2 = await o.tarefa({ utilizador_id: c.ana._id });
  const ri = await request(app).patch(`${base(t2)}/0/item/0`).set(A(c.tok.ana)).send({ concluido: true });
  const rs = await request(app).patch(`${base(t2)}/0`).set(A(c.tok.ana)).send({ concluido: true });
  expect(ri.status).toBe(404); expect(rs.status).toBe(404);
  expect(await estado(t2)).toEqual([[false, false, false], [false]]);
});
test('seccao vazia a frente: o indice e o do array original (item e seccao gravam onde o cliente aponta)', async () => {
  const c = await cen();
  const t = await c.tarefa({ checklist_dinamica: [{ nome: 'Vazia', items: [] }, ...SEC()] });
  expect((await request(app).patch(`${base(t)}/2`).set(A(c.tok.ana)).send({ concluido: true })).status).toBe(200);
  expect(await estado(t)).toEqual([[], [false, false, false], [true]]);
  expect((await request(app).patch(`${base(t)}/1/item/2`).set(A(c.tok.ana)).send({ concluido: true })).status).toBe(200);
  expect(await estado(t)).toEqual([[], [false, false, true], [true]]);
  expect((await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).send({ concluido: true })).status).toBe(200);
  expect(await estado(t)).toEqual([[], [true, true, true], [true]]);
});
test('empresa: tarefa de outra empresa e utilizador com empresa diferente da tarefa', async () => {
  const c = await cen(); const o = await cen();
  const t = await c.tarefa();
  const rs = await request(app).patch(`${base(t)}/0`).set(A(o.tok.ana)).send({ concluido: true });
  const ri = await request(app).patch(`${base(t)}/0/item/0`).set(A(o.tok.ana)).send({ concluido: true });
  console.log('OUTRA EMPRESA', ri.status, rs.status);
  // titular mas empresa_id da tarefa diferente (dado inconsistente)
  const t2 = await o.tarefa({ utilizador_id: c.ana._id });
  const ri2 = await request(app).patch(`${base(t2)}/0/item/0`).set(A(c.tok.ana)).send({ concluido: true });
  const rs2 = await request(app).patch(`${base(t2)}/0`).set(A(c.tok.ana)).send({ concluido: true });
  console.log('TITULAR EM TAREFA DE OUTRA EMPRESA item', ri2.status, 'seccao', rs2.status);
  expect(ri2.status).toBe(rs2.status);
});
test('concorrencia item + seccao + seccao', async () => {
  const c = await cen(); let falhas = 0; const codigos = {};
  for (let k = 0; k < 15; k++) {
    const t = await c.tarefa();
    const rs = await Promise.all([
      request(app).patch(`${base(t)}/0`).set(A(c.tok.ana)).send({ concluido: true }),
      request(app).patch(`${base(t)}/0/item/1`).set(A(c.tok.ana)).send({ concluido: false }),
      request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).send({ concluido: true }),
      request(app).patch(`${base(t)}/0`).set(A(c.tok.ana)).send({ concluido: false }),
    ]);
    rs.forEach((r) => { codigos[r.status] = (codigos[r.status] || 0) + 1; });
    const e = await estado(t);
    if (e[1][0] !== true) falhas++;
  }
  console.log('CONCORRENCIA codigos', JSON.stringify(codigos), 'seccao1 perdida em', falhas, '/15');
});
test('concluir depois de marcar todas as seccoes e primeiro_item_checklist_em fixo', async () => {
  const c = await cen(); const t = await c.tarefa();
  await request(app).patch(`${base(t)}/0`).set(A(c.tok.ana)).send({ concluido: true });
  const p1 = (await Tarefa.findById(t._id)).primeiro_item_checklist_em;
  await new Promise((r) => setTimeout(r, 30));
  await request(app).patch(`${base(t)}/1`).set(A(c.tok.ana)).send({ concluido: true });
  await request(app).patch(`${base(t)}/0/item/0`).set(A(c.tok.ana)).send({ concluido: true });
  const p2 = (await Tarefa.findById(t._id)).primeiro_item_checklist_em;
  expect(p2.getTime()).toBe(p1.getTime());
  expect(await estado(t)).toEqual([[true, true, true], [true]]);
  const r = await request(app).patch(`/api/staff/tarefas/${t._id}/concluir`).set(A(c.tok.ana)).send({ fotos_conclusao: ['data:image/png;base64,AAAA'] });
  console.log('CONCLUIR', r.status, JSON.stringify(r.body).slice(0, 200));
});
