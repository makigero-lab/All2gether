/**
 * Privacidade do proprietário: as observações internas do gestor (tarefa.observacoes de limpezas que não vieram de uma
 * reserva/pedido do proprietário) nunca lhe chegam; as notas que ele próprio escreveu voltam-lhe.
 * Inclui uma sonda sobre TODOS os endpoints GET de /api/parceiro.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7, lng: -9.1 }) }));

const app = require('../server');
const parceiroRoutes = require('../routes/parceiroRoutes');
const { limparParaParceiro } = require('../utils/dadosParaParceiro');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');

const SEGREDO = 'NOTA-INTERNA-DO-GESTOR-xyz';
const MINHA = 'MINHA-NOTA-DO-PROPRIETARIO-abc';
let mongod;
const hash = bcrypt.hashSync('teste123', 4);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: 'teste123' })).body.token;
const dia = (o) => new Date(Date.now() + o * 86400000).toISOString().slice(0, 10);

beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

test('filtro: observacoes só com origem_parceiro; recursivo; não mexe noutros campos', () => {
  const r = limparParaParceiro({ tarefas: [
    { propriedade_id: 'a', estado: 'atribuida', tipo: 'limpeza', observacoes: 'interna' },
    { propriedade_id: 'a', estado: 'atribuida', tipo: 'limpeza', observacoes: 'minha', origem_parceiro: true },
    { observacoes: 'de uma reserva (não é tarefa)' },
  ] });
  expect(r.tarefas[0].observacoes).toBe('');
  expect(r.tarefas[1].observacoes).toBe('minha');
  expect(r.tarefas[2].observacoes).toBe('de uma reserva (não é tarefa)');
});

test('sonda: nenhum GET do proprietário deixa passar a nota do gestor; a dele volta', async () => {
  const e = await Empresa.create({ nome: 'PP' });
  const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}@p.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true });
  const g = await mk('gestor', 'gestor');
  const dono = await mk('dono', 'parceiro');
  const casa = await Propriedade.create({ nome: 'Casa P', empresa_id: e._id, ativo: true, parceiro_id: dono._id, capacidade_hospedes: 4, smoobu_id: '777' });
  const tokG = await login(g);
  const tokP = await login(dono);
  // limpeza avulsa do gestor com nota interna (origem manual, sem origem_parceiro)
  await Tarefa.create({ empresa_id: e._id, propriedade_id: casa._id, origem: 'manual', data: new Date(`${dia(5)}T10:00:00Z`), tipo: 'limpeza', estado: 'por_atribuir', observacoes: SEGREDO });
  const viaGestor = await request(app).post('/api/gestor/tarefas').set(auth(tokG)).send({ propriedade_id: String(casa._id), data: dia(6), tipo: 'limpeza', observacoes: SEGREDO });
  expect(viaGestor.status).toBe(201);
  // pedido do próprio proprietário, com nota dele
  const dele = await request(app).post('/api/parceiro/tarefas').set(auth(tokP)).send({ propriedade_id: String(casa._id), data: dia(7), observacoes: MINHA });
  expect(dele.status).toBe(201);
  const reserva = await request(app).post('/api/parceiro/reservas').set(auth(tokP)).send({ propriedade_id: String(casa._id), check_in: dia(10), check_out: dia(12), hospedes: 2, observacoes: MINHA });
  expect(reserva.status).toBe(201);
  const idReserva = String((reserva.body.reserva && reserva.body.reserva._id) || '000000000000000000000000');

  const gets = [];
  for (const layer of parceiroRoutes.stack) {
    if (layer.route && layer.route.methods.get) gets.push(layer.route.path);
  }
  expect(gets.length).toBeGreaterThanOrEqual(6);
  let leuTarefas = null;
  for (const path of gets) {
    if (/exportar/.test(path)) continue;
    const url = '/api/parceiro' + path.replace(/:[a-zA-Z]+/g, idReserva);
    const r = await request(app).get(url).set(auth(tokP));
    expect(JSON.stringify(r.body) + (r.text || '')).not.toContain(SEGREDO);
    if (path === '/tarefas') leuTarefas = r.body;
  }
  // as notas do próprio proprietário continuam a voltar-lhe
  const obs = leuTarefas.tarefas.map((t) => t.observacoes);
  expect(obs).toContain(MINHA);
  expect(obs.filter((o) => o === SEGREDO)).toHaveLength(0);
  // o gestor continua a ver a sua nota
  const doGestor = await request(app).get('/api/gestor/tarefas').set(auth(tokG));
  expect(JSON.stringify(doGestor.body)).toContain(SEGREDO);
  // o POST do proprietário também passa pelo filtro (a resposta é a tarefa dele)
  expect(dele.body.tarefa.observacoes).toBe(MINHA);
});
