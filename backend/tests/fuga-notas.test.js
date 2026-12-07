/** Tester 2026-12-07: nenhum endpoint acessível a staff pode devolver notas_hospede (Smoobu). */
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
const Notificacao = require('../models/Notificacao');
let mongod;
const SENHA = 'p-de-teste-123';
const hash = bcrypt.hashSync(SENHA, 4);
const auth = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;
const SEGREDO = 'SEGREDOHOSPEDE912345678';
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

test('sonda de fugas em todos os endpoints da equipa', async () => {
  const e = await Empresa.create({ nome: 'E1' });
  const mk = (nome, role) => Utilizador.create({ nome, email: `${nome}@x.pt`, password_hash: hash, empresa_id: e._id, role, ativo: true, dias_folga: [] });
  const ana = await mk('Ana', 'staff'); const bia = await mk('Bia', 'staff');
  const p = await Propriedade.create({ nome: 'Casa', empresa_id: e._id, smoobu_id: '9', ativo: true, capacidade_hospedes: 4, staff_necessario: 2, tempo_limpeza_minutos: 60 });
  const mkT = (extra) => { const d = new Date(); d.setUTCHours(10, 0, 0, 0); return Tarefa.create({
    empresa_id: e._id, propriedade_id: p._id, data: d, tempo_limpeza_minutos: 60, estado: 'atribuida', tipo: 'limpeza',
    detalhes_reserva: { pax: 2, nome_hospede: 'Joana', notas_hospede: SEGREDO },
    checklist_dinamica: [{ nome: 'Sala', items: [{ texto: 'a', concluido: false }, { texto: 'b', concluido: false }] }], ...extra }); };
  const t1 = await mkT({ utilizador_id: ana._id, equipa_atribuida: [ana._id], smoobu_reserva_id: 'R1' });
  const tVaga = await mkT({ utilizador_id: bia._id, equipa_atribuida: [bia._id], estado: 'atribuida', smoobu_reserva_id: 'R2', oferta_estado: 'aberta', oferta_dia: '2099-01-01', oferta_expira_em: new Date(Date.now() + 3600e3), pessoas_em_falta: 1 });
  await Notificacao.create({ utilizador_id: ana._id, empresa_id: e._id, mensagem: 'x', tipo: 'aviso', tarefa_id: t1._id });
  const tok = await login(ana);
  const R = {};
  const chk = async (nome, req) => { const r = await req; R[nome] = { status: r.status, corpo: r.status>=400 ? JSON.stringify(r.body).slice(0,120) : undefined, vaza: JSON.stringify(r.body).includes(SEGREDO) || /notas_hospede/.test(JSON.stringify(r.body)) }; };
  await chk('GET me/calendario', request(app).get('/api/auth/me/calendario?inicio=2000-01-01&fim=2100-01-01').set(auth(tok)));
  await chk('GET me/tarefas', request(app).get('/api/auth/me/tarefas').set(auth(tok)));
  await chk('GET me/tarefas/:id', request(app).get(`/api/auth/me/tarefas/${t1._id}`).set(auth(tok)));
  await chk('GET me/notificacoes', request(app).get('/api/auth/me/notificacoes').set(auth(tok)));
  await chk('GET me/exportar-dados', request(app).get('/api/auth/me/exportar-dados').set(auth(tok)));
  await chk('GET staff/vagas-livres', request(app).get('/api/staff/vagas-livres').set(auth(tok)));
  await chk('GET staff/ausencias', request(app).get('/api/staff/ausencias').set(auth(tok)));
  await chk('PATCH checklist item', request(app).patch(`/api/staff/tarefas/${t1._id}/checklist/0/item/0`).set(auth(tok)).send({}));
  await chk('PATCH checklist seccao', request(app).patch(`/api/staff/tarefas/${t1._id}/checklist/0`).set(auth(tok)).send({ concluido: true }));
  await chk('POST avaria', request(app).post(`/api/staff/tarefas/${t1._id}/avaria`).set(auth(tok)).send({ descricao: 'torneira' }));
  await chk('POST atraso', request(app).post(`/api/staff/tarefas/${t1._id}/atraso`).set(auth(tok)).send({ minutos_atraso: 10 }));
  await chk('PATCH iniciar', request(app).patch(`/api/staff/tarefas/${t1._id}/iniciar`).set(auth(tok)));
  const t2 = await mkT({ utilizador_id: ana._id, equipa_atribuida: [ana._id], smoobu_reserva_id: 'R3' });
  const t3 = await mkT({ utilizador_id: ana._id, equipa_atribuida: [ana._id], smoobu_reserva_id: 'R4' });
  const motivos = require('../controllers/staffInicioController');
  await chk('POST nao-consegui', request(app).post(`/api/staff/tarefas/${t2._id}/nao-consegui`).set(auth(tok)).send({ motivo: Object.keys(motivos.MOTIVOS_NAO_CONSEGUI || { sem_acesso: 1 })[0] }));
  await chk('PATCH concluir (auth)', request(app).patch(`/api/auth/me/tarefas/${t3._id}/concluir`).set(auth(tok)).send({ fotos_conclusao: ['https://x/a.jpg'] }));
  const t4 = await mkT({ utilizador_id: ana._id, equipa_atribuida: [ana._id], smoobu_reserva_id: 'R5' });
  await chk('PATCH concluir (staff)', request(app).patch(`/api/staff/tarefas/${t4._id}/concluir`).set(auth(tok)).send({ fotos_conclusao: ['https://x/a.jpg'] }));
  await chk('POST vagas aceitar', request(app).post(`/api/staff/vagas-livres/${tVaga._id}/aceitar`).set(auth(tok)).send({}));
  await chk('POST falta-hoje', request(app).post('/api/staff/falta-hoje').set(auth(tok)).send({}));
  console.log('RESULTADO_FUGAS ' + JSON.stringify(R, null, 1));
  const vazam = Object.entries(R).filter(([, v]) => v.vaza).map(([k]) => k);
  expect(vazam).toEqual([]);
});
