/** O que a equipa recebe: sem notas do hóspede (Smoobu); notas do proprietário só quando a limpeza vem de uma reserva dele. */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }) }));

const app = require('../server');
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Utilizador = require('../models/Utilizador');
const { limparParaEquipa } = require('../utils/dadosParaEquipa');

let mongod;
const SENHA = 'p-de-teste-123';
const hash = bcrypt.hashSync(SENHA, 4);
const auth = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;

beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

describe('limparParaEquipa (função pura)', () => {
  const tarefa = (x) => ({ propriedade_id: 'p', estado: 'atribuida', tipo: 'limpeza', observacoes: 'Chave no cacifo', detalhes_reserva: { pax: 2, notas_hospede: 'segredo' }, ...x });
  test('remove notas_hospede em qualquer nível e preserva o resto', () => {
    const r = limparParaEquipa({ tarefas: [tarefa({ origem_parceiro: true })], outra: { notas_hospede: 'x', a: 1 } });
    expect(JSON.stringify(r)).not.toContain('segredo');
    expect(r.tarefas[0].detalhes_reserva).toEqual({ pax: 2 });
    expect(r.outra).toEqual({ a: 1 });
  });
  test('observacoes só passam como notas_proprietario quando origem_parceiro; nunca em bruto', () => {
    const dono = limparParaEquipa(tarefa({ origem_parceiro: true }));
    expect(dono.notas_proprietario).toBe('Chave no cacifo');
    expect('observacoes' in dono).toBe(false);
    const gestor = limparParaEquipa(tarefa({}));
    expect(gestor.notas_proprietario).toBeNull();
    expect('observacoes' in gestor).toBe(false);
    expect(limparParaEquipa(tarefa({ origem_parceiro: true, observacoes: '  ' })).notas_proprietario).toBeNull();
  });
  test('objetos que não são tarefas ficam como estão (ex.: propriedade com observacoes)', () => {
    expect(limparParaEquipa({ nome: 'Casa', observacoes: 'Regras de acesso' })).toEqual({ nome: 'Casa', observacoes: 'Regras de acesso' });
  });
});

describe('Endpoints', () => {
  test('equipa recebe notas do proprietário (reserva dele), não as do gestor nem as do Smoobu; o gestor vê tudo', async () => {
    const e = await Empresa.create({ nome: 'E1' });
    const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}@x.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true, dias_folga: [] });
    const g = await mk('gestor', 'gestor'); const ana = await mk('Ana', 'staff');
    const p = await Propriedade.create({ nome: 'Casa', empresa_id: e._id, smoobu_id: '9', ativo: true, capacidade_hospedes: 4, tempo_limpeza_minutos: 60 });
    const d = new Date(); d.setUTCHours(10, 0, 0, 0);
    const base = { empresa_id: e._id, propriedade_id: p._id, utilizador_id: ana._id, data: d, tempo_limpeza_minutos: 60, estado: 'atribuida', tipo: 'limpeza' };
    const smoobu = await Tarefa.create({ ...base, smoobu_reserva_id: 'R1', observacoes: 'INTERNA-GESTOR', detalhes_reserva: { pax: 2, nome_hospede: 'Joana', notas_hospede: 'NOTA-HOSPEDE' } });
    const dono = await Tarefa.create({ ...base, origem: 'manual', origem_parceiro: true, observacoes: 'NOTA-DONO' });
    const tokAna = await login(ana); const tokG = await login(g);

    const a = await request(app).get(`/api/auth/me/tarefas/${smoobu._id}`).set(auth(tokAna));
    expect(JSON.stringify(a.body)).not.toMatch(/NOTA-HOSPEDE|INTERNA-GESTOR/);
    expect(a.body.tarefa.notas_proprietario).toBeNull();
    expect(a.body.tarefa.detalhes_reserva.nome_hospede).toBe('Joana');
    const b = await request(app).get(`/api/auth/me/tarefas/${dono._id}`).set(auth(tokAna));
    expect(b.body.tarefa.notas_proprietario).toBe('NOTA-DONO');
    const lista = await request(app).get('/api/auth/me/tarefas').set(auth(tokAna));
    expect(JSON.stringify(lista.body)).not.toMatch(/NOTA-HOSPEDE|INTERNA-GESTOR/);

    const gestor = await request(app).get('/api/gestor/tarefas').set(auth(tokG));
    expect(JSON.stringify(gestor.body)).toMatch(/NOTA-HOSPEDE/);
    expect(JSON.stringify(gestor.body)).toMatch(/INTERNA-GESTOR/);
    expect((await Tarefa.findById(smoobu._id).lean()).detalhes_reserva.notas_hospede).toBe('NOTA-HOSPEDE');
  });
});
