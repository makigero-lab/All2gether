/**
 * Redistribuir limpezas futuras (gestor): simular não escreve, aplicar faz o que a simulação mostrou, converge,
 * 409 quando os dados mudam, exclusões, isolamento entre empresas, permissões e avisos só a quem mudou.
 * Usa um replica set em memória (as transações precisam dele).
 */
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }) }));
jest.mock('../utils/distancia', () => {
  const real = jest.requireActual('../utils/distancia');
  return { ...real, calcularTempoViagemReal: jest.fn(async () => ({ minutos: 10, origem: 'haversine', distanciaKm: 1 })) };
});

const app = require('../server');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Notificacao = require('../models/Notificacao');
const Auditoria = require('../models/Auditoria');
const { comoAdmin } = require('./helpersAdmin');

let rs; let n = 0;
const SENHA = 'p-de-teste-123';
const hash = bcrypt.hashSync(SENHA, 4);
const auth = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;
const SIM = '/api/gestor/tarefas/redistribuir/simular';
const APL = '/api/gestor/tarefas/redistribuir/aplicar';

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(rs.getUri());
  await Tarefa.init();
});
afterAll(async () => { await mongoose.disconnect(); await rs.stop(); });

const dia = (off) => new Date(Date.now() + off * 86400000).toISOString().slice(0, 10);
const eq = (t) => [...new Set([t.utilizador_id, ...(t.equipa_atribuida || [])].filter(Boolean).map(String))].sort().join(',');

async function cenario() {
  const e = await Empresa.create({ nome: 'Red' + ++n });
  const mk = (nome, role, x = {}) => Utilizador.create({ nome, email: `${nome}${++n}@red.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true, dias_folga: [], ...x });
  const gestor = await mk('gestor', 'gestor');
  const staff = [];
  for (let i = 0; i < 4; i++) staff.push(await mk('S' + i, 'staff'));
  const casas = [];
  for (let i = 0; i < 5; i++) casas.push(await Propriedade.create({ nome: 'Casa' + i + '_' + n, empresa_id: e._id, smoobu_id: 'c' + n + i, ativo: true, tempo_limpeza_minutos: 90, staff_necessario: 1, coordenadas: { lat: 38.7 + i * 0.02, lng: -9.14 } }));
  // Estado de partida desordenado: toda a gente na mesma pessoa/hora.
  const tarefas = [];
  let k = 0;
  for (const off of [3, 4, 5]) for (const c of casas) {
    tarefas.push(await Tarefa.create({ empresa_id: e._id, propriedade_id: c._id, utilizador_id: staff[0]._id, equipa_atribuida: [staff[0]._id], data: new Date(`${dia(off)}T10:00:00Z`), tempo_limpeza_minutos: 90, estado: 'atribuida', smoobu_reserva_id: `R${n}_${k++}`, origem: 'smoobu' }));
  }
  return { e, gestor, staff, casas, tarefas, tok: await comoAdmin(await login(gestor)) };
}
const estado = async (e) => (await Tarefa.find({ empresa_id: e._id }).sort({ _id: 1 }).lean()).map((t) => `${t._id}|${eq(t)}|${t.data.toISOString()}|${t.estado}|${t.updatedAt.getTime()}`);

describe('redistribuir limpezas futuras', () => {
  test('simular não escreve nada (nem updatedAt) e devolve contagens e token', async () => {
    const c = await cenario();
    const antes = await estado(c.e);
    const r = await request(app).post(SIM).set(auth(c.tok)).send({});
    expect(r.status).toBe(200);
    expect(r.body.token).toBeTruthy();
    expect(r.body.resumo.candidatas).toBe(15);
    expect(r.body.resumo.mudam).toBeGreaterThan(0);
    expect(r.body.resumo.mudam_de_pessoa + r.body.resumo.mudam_so_de_hora).toBe(r.body.resumo.mudam);
    expect(r.body.mudancas).toHaveLength(r.body.resumo.mudam);
    expect(r.body.mudancas[0]).toEqual(expect.objectContaining({ dia: expect.any(String), casa: expect.any(String), de: expect.any(Array), para: expect.any(Array), hora_antes: expect.any(String), hora_depois: expect.any(String) }));
    expect(await estado(c.e)).toEqual(antes);
    expect(await Notificacao.countDocuments({ empresa_id: c.e._id })).toBe(0);
    expect(await Auditoria.countDocuments({ empresa_id: c.e._id, acao: 'redistribuir_limpezas_futuras' })).toBe(0);
  });

  test('aplicar faz o que a simulação mostrou, e simular outra vez dá 0 mudanças', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    const esperado = Object.fromEntries(s.body.mudancas.map((m) => [m.id, m]));
    const a = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: false });
    expect(a.status).toBe(200);
    expect(a.body.resumo.mudam).toBe(s.body.resumo.mudam);
    const nomes = new Map((await Utilizador.find({ empresa_id: c.e._id }).lean()).map((u) => [String(u._id), u.nome]));
    const casas = new Map(c.casas.map((p) => [String(p._id), p.nome]));
    for (const t of await Tarefa.find({ _id: { $in: Object.keys(esperado) } }).lean()) {
      const m = esperado[String(t._id)];
      expect(eq(t).split(',').filter(Boolean).map((i) => nomes.get(i)).sort()).toEqual([...m.para].sort());
      expect(casas.get(String(t.propriedade_id))).toBe(m.casa);
      expect(t.data.toISOString().slice(0, 10)).toBe(m.dia); // o dia nunca muda
    }
    const s2 = await request(app).post(SIM).set(auth(c.tok)).send({});
    expect(s2.body.resumo.mudam).toBe(0);
    const a2 = await request(app).post(APL).set(auth(c.tok)).send({ token: s2.body.token, avisar: false });
    expect(a2.status).toBe(200);
    expect(a2.body.resumo.mudam).toBe(0);
    const aud = await Auditoria.findOne({ empresa_id: c.e._id, acao: 'redistribuir_limpezas_futuras' }).lean();
    expect(aud).toBeTruthy();
    expect(String(aud.utilizador_id)).toBe(String(c.gestor._id));
  });

  test('409 se os dados mudaram entre a simulação e a aplicação; nada é escrito', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.casas[0]._id, data: new Date(`${dia(6)}T00:00:00Z`), tempo_limpeza_minutos: 90, estado: 'por_atribuir', smoobu_reserva_id: 'NOVA' + n, origem: 'smoobu' });
    const antes = await estado(c.e);
    const a = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token });
    expect(a.status).toBe(409);
    expect(a.body.codigo).toBe('PLANO_DESATUALIZADO');
    expect(await estado(c.e)).toEqual(antes);
    // Simular de novo e aplicar já funciona.
    const s2 = await request(app).post(SIM).set(auth(c.tok)).send({});
    expect((await request(app).post(APL).set(auth(c.tok)).send({ token: s2.body.token, avisar: false })).status).toBe(200);
  });

  test('token inválido e datas inválidas dão 400; hoje fica de fora', async () => {
    const c = await cenario();
    expect((await request(app).post(APL).set(auth(c.tok)).send({ token: 'lixo' })).status).toBe(400);
    expect((await request(app).post(SIM).set(auth(c.tok)).send({ desde: dia(0) })).status).toBe(400);
    expect((await request(app).post(SIM).set(auth(c.tok)).send({ desde: 'amanha' })).status).toBe(400);
    expect((await request(app).post(SIM).set(auth(c.tok)).send({ desde: dia(3), ate: dia(2) })).status).toBe(400);
  });

  test('limite de 1 mês: ate além de desde + 1 mês dá 400; sem ate usa o limite', async () => {
    const c = await cenario();
    const lim = new Date(`${dia(1)}T00:00:00Z`); lim.setUTCMonth(lim.getUTCMonth() + 1);
    const limDia = lim.toISOString().slice(0, 10);
    const depois = new Date(lim.getTime() + 86400000).toISOString().slice(0, 10);
    expect((await request(app).post(SIM).set(auth(c.tok)).send({ ate: depois })).status).toBe(400);
    const ok = await request(app).post(SIM).set(auth(c.tok)).send({ ate: limDia });
    expect(ok.status).toBe(200);
    const sem = await request(app).post(SIM).set(auth(c.tok)).send({});
    expect(sem.body.ate).toBe(limDia);
    expect(sem.body.limite_ate).toBe(limDia);
    // Uma limpeza para lá do limite fica de fora.
    await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.casas[0]._id, utilizador_id: c.staff[0]._id, equipa_atribuida: [c.staff[0]._id], data: new Date(`${depois}T10:00:00Z`), tempo_limpeza_minutos: 90, estado: 'atribuida', smoobu_reserva_id: 'LONGE' + n, origem: 'smoobu' });
    expect((await request(app).post(SIM).set(auth(c.tok)).send({})).body.resumo.candidatas).toBe(15);
  });

  test('hash só conta o que importa ao plano: marcar a checklist entre simular e aplicar não dá 409; só se escrevem as diferenças', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    const mudam = new Set(s.body.mudancas.map((m) => m.id));
    const naoMuda = c.tarefas.find((t) => !mudam.has(String(t._id)));
    const toque = c.tarefas[0];
    await Tarefa.updateOne({ _id: toque._id }, { $set: { checklist_dinamica: [{ nome: 'Q', items: [{ texto: 'a', concluido: true }] }] } }); // mexe no updatedAt
    const antesNaoMuda = naoMuda ? (await Tarefa.findById(naoMuda._id).lean()).updatedAt.getTime() : null;
    const a = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: false });
    expect(a.status).toBe(200);
    if (naoMuda) expect((await Tarefa.findById(naoMuda._id).lean()).updatedAt.getTime()).toBe(antesNaoMuda); // nada escrito onde nada mudou
    expect((await Tarefa.findById(toque._id).lean()).checklist_dinamica[0].items[0].concluido).toBe(true);
  });

  test('avisar tem de ser booleano; token expirado e desde para lá de 1 mês dão 400 com mensagem própria', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    const r1 = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: 'nao' });
    expect(r1.status).toBe(400);
    expect(await Auditoria.countDocuments({ empresa_id: c.e._id, acao: 'redistribuir_limpezas_futuras' })).toBe(0);
    const velho = Buffer.from(JSON.stringify({ d: dia(-1), a: null, h: 'a'.repeat(64) })).toString('base64url');
    const r2 = await request(app).post(APL).set(auth(c.tok)).send({ token: velho });
    expect(r2.status).toBe(400);
    expect(r2.body.codigo).toBe('SIMULACAO_EXPIRADA');
    const longe = new Date(Date.now() + 70 * 86400000).toISOString().slice(0, 10);
    const r3 = await request(app).post(SIM).set(auth(c.tok)).send({ desde: longe });
    expect(r3.status).toBe(400);
    expect(r3.body.erro).toMatch(/\d{2}\/\d{2}\/\d{4}/); // datas em pt-PT
    expect(r3.body.erro).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    const r4 = await request(app).post(SIM).set(auth(c.tok)).send({ ate: dia(80) });
    expect(r4.status).toBe(400);
    expect(r4.body.erro).toMatch(/\d{2}\/\d{2}\/\d{4}/);
  });

  test('aceitar uma vaga fechada pela redistribuição não diz que outra pessoa a aceitou', async () => {
    const c = await cenario();
    const t = c.tarefas[0];
    await Tarefa.updateOne({ _id: t._id }, { $set: { utilizador_id: null, equipa_atribuida: [], estado: 'por_atribuir', oferta_estado: 'fechada', oferta_dia: dia(3) } });
    const r = await request(app).post(`/api/staff/vagas-livres/${t._id}/aceitar`).set(auth(await login(c.staff[1]))).send({});
    expect(r.status).toBe(409);
    expect(r.body.codigo).toBe('OFERTA_FECHADA');
    expect(r.body.erro).not.toMatch(/outra pessoa/);
  });

  test('exclusões: hoje, em curso, concluída, cancelada, manutenção, desatribuída à mão, fixada pelo gestor, avulsa com pessoa', async () => {
    const c = await cenario();
    const base = (extra) => Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.casas[1]._id, utilizador_id: c.staff[1]._id, equipa_atribuida: [c.staff[1]._id], data: new Date(`${dia(4)}T14:00:00Z`), tempo_limpeza_minutos: 60, estado: 'atribuida', smoobu_reserva_id: 'X' + ++n, origem: 'smoobu', ...extra });
    const ex = [
      await base({ data: new Date(`${dia(0)}T14:00:00Z`) }),
      await base({ estado: 'em_curso', iniciada_em: new Date() }),
      await base({ estado: 'concluida' }),
      await base({ estado: 'cancelada' }),
      await base({ tipo: 'manutencao' }),
      await base({ estado: 'por_atribuir', utilizador_id: null, equipa_atribuida: [], desatribuida_manual: true }),
      await base({ data_ajustada_gestor: true }),
      await Tarefa.create({ empresa_id: c.e._id, propriedade_id: c.casas[2]._id, utilizador_id: c.staff[2]._id, equipa_atribuida: [c.staff[2]._id], data: new Date(`${dia(4)}T16:00:00Z`), tempo_limpeza_minutos: 60, estado: 'atribuida' }),
    ];
    const antes = await Tarefa.find({ _id: { $in: ex.map((t) => t._id) } }).sort({ _id: 1 }).lean();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    expect(s.body.resumo.candidatas).toBe(15); // só as 15 do cenário
    const a = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: false });
    expect(a.status).toBe(200);
    const dep = await Tarefa.find({ _id: { $in: ex.map((t) => t._id) } }).sort({ _id: 1 }).lean();
    expect(dep.map((t) => [eq(t), t.data.toISOString(), t.estado, t.updatedAt.getTime()])).toEqual(antes.map((t) => [eq(t), t.data.toISOString(), t.estado, t.updatedAt.getTime()]));
  });

  test('empresas isoladas: outra empresa não é lida nem escrita', async () => {
    const c1 = await cenario();
    const c2 = await cenario();
    const antes2 = await estado(c2.e);
    const s = await request(app).post(SIM).set(auth(c1.tok)).send({});
    expect(s.body.resumo.candidatas).toBe(15);
    expect(JSON.stringify(s.body)).not.toContain(String(c2.staff[0]._id));
    await request(app).post(APL).set(auth(c1.tok)).send({ token: s.body.token, avisar: false });
    expect(await estado(c2.e)).toEqual(antes2);
    // O token de uma empresa não serve noutra (o plano é recalculado na empresa de quem pede).
    const r = await request(app).post(APL).set(auth(c2.tok)).send({ token: s.body.token, avisar: false });
    expect(r.status).toBe(409);
    expect(await estado(c2.e)).toEqual(antes2);
  });

  test('permissões: staff 403, sem login 401', async () => {
    const c = await cenario();
    const tokS = await login(c.staff[0]);
    expect((await request(app).post(SIM).set(auth(tokS)).send({})).status).toBe(403);
    expect((await request(app).post(APL).set(auth(tokS)).send({ token: 'x' })).status).toBe(403);
    expect((await request(app).post(SIM).send({})).status).toBe(401);
  });

  test('avisos: só vão a quem mudou, e não se avisar=false', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    const afetadas = new Set(s.body.por_pessoa.map((p) => p.id));
    expect(afetadas.size).toBeGreaterThan(0);
    const a = await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: true });
    expect(a.status).toBe(200);
    expect(a.body.avisadas).toBe(afetadas.size);
    const notifs = await Notificacao.find({ empresa_id: c.e._id }).lean();
    const destinatarios = new Set(notifs.map((x) => String(x.utilizador_id)));
    expect([...destinatarios].sort()).toEqual([...afetadas].sort());
    // Segunda aplicação sem mudanças: ninguém é avisado de novo.
    const antes = await Notificacao.countDocuments({ empresa_id: c.e._id });
    const s2 = await request(app).post(SIM).set(auth(c.tok)).send({});
    await request(app).post(APL).set(auth(c.tok)).send({ token: s2.body.token, avisar: true });
    expect(await Notificacao.countDocuments({ empresa_id: c.e._id })).toBe(antes);
  });

  test('avisar=false não avisa ninguém', async () => {
    const c = await cenario();
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: false });
    expect(await Notificacao.countDocuments({ empresa_id: c.e._id })).toBe(0);
  });

  test('oferta de vaga aberta numa limpeza que passa a ter equipa fecha-se', async () => {
    const c = await cenario();
    await Tarefa.updateOne({ _id: c.tarefas[0]._id }, { $set: { oferta_estado: 'aberta', oferta_dia: dia(3), oferta_expira_em: new Date(Date.now() + 86400000), estado: 'por_atribuir', utilizador_id: null, equipa_atribuida: [] } });
    const s = await request(app).post(SIM).set(auth(c.tok)).send({});
    await request(app).post(APL).set(auth(c.tok)).send({ token: s.body.token, avisar: false });
    const t = await Tarefa.findById(c.tarefas[0]._id).lean();
    expect(t.estado).toBe('atribuida');
    expect(t.oferta_estado).not.toBe('aberta');
  });
});

describe('libertar capacidade nunca toca fora do plano', () => {
  test('limpeza fixada pelo gestor (avulsa com pessoa) fica intacta e o plano mostrado = aplicado', async () => {
    const e = await Empresa.create({ nome: 'Vip' + ++n });
    const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}${++n}@vip.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true, dias_folga: [] });
    const g = await mk('g', 'gestor');
    const S = [];
    for (let i = 0; i < 3; i++) S.push(await mk('S' + i, 'staff'));
    const casaVip = await Propriedade.create({ nome: 'CasaVIP', empresa_id: e._id, smoobu_id: 'v1' + n, ativo: true, tempo_limpeza_minutos: 120, staff_necessario: 1, coordenadas: { lat: 38.7, lng: -9.1 }, equipa_preferencial: [S[0]._id] });
    const casaB = await Propriedade.create({ nome: 'CasaB', empresa_id: e._id, smoobu_id: 'v2' + n, ativo: true, tempo_limpeza_minutos: 360, staff_necessario: 1, coordenadas: { lat: 38.8, lng: -9.2 } });
    const d = dia(4);
    const man = await Tarefa.create({ empresa_id: e._id, propriedade_id: casaB._id, utilizador_id: S[0]._id, equipa_atribuida: [], data: new Date(`${d}T10:00:00Z`), tempo_limpeza_minutos: 360, estado: 'atribuida' });
    await Tarefa.create({ empresa_id: e._id, propriedade_id: casaVip._id, utilizador_id: S[1]._id, data: new Date(`${d}T10:00:00Z`), tempo_limpeza_minutos: 120, estado: 'atribuida', smoobu_reserva_id: 'V' + n, origem: 'smoobu' });
    const tok = await comoAdmin(await login(g));
    const antes = await Tarefa.findById(man._id).lean();
    await new Promise((r) => setTimeout(r, 20));
    const marca = new Date();
    const s = await request(app).post(SIM).set(auth(tok)).send({});
    expect(s.status).toBe(200);
    const a = await request(app).post(APL).set(auth(tok)).send({ token: s.body.token, avisar: false });
    expect(a.status).toBe(200);
    expect(a.body.resumo.mudam).toBe(s.body.resumo.mudam);
    const dep = await Tarefa.findById(man._id).lean();
    expect(String(dep.utilizador_id)).toBe(String(S[0]._id));
    expect(dep.estado).toBe('atribuida');
    expect(dep.updatedAt.getTime()).toBe(antes.updatedAt.getTime());
    // só a candidata do plano pode ter sido escrita (a fixada, nunca)
    const mudadasBase = (await Tarefa.find({ empresa_id: e._id, updatedAt: { $gt: marca } }).lean()).map((t) => String(t._id)).sort();
    expect(mudadasBase).not.toContain(String(man._id));
    expect(mudadasBase.length).toBeLessThanOrEqual(1);
  });
});
