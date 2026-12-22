/**
 * Segurança (2026-12-21, achado do @Tester): o mínimo de 10 caracteres aceitava Password123, 1234567890,
 * aaaaaaaaaa, qwertyuiop e password12. Agora utils/validarPassword.js recusa passwords comuns (lista local
 * SecLists top 10 000 + palavras portuguesas), padrões triviais e o email/nome da pessoa, nos 3 sítios onde
 * se define uma password (criar e editar membro da equipa; criar utilizador pelo Super Admin).
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }), googleMapsAtivo: () => false }));

const app = require('../server');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const { validarPassword, MENSAGENS } = require('../utils/validarPassword');
const { cenario, login, auth, hash } = require('./helpersLote');

let mongod;
let n = 0;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

describe('validarPassword (unitário)', () => {
  test.each([
    ['Password123', MENSAGENS.comum],
    ['PASSWORD123', MENSAGENS.comum],
    ['1234567890', MENSAGENS.comum],
    ['aaaaaaaaaa', MENSAGENS.comum],
    ['qwertyuiop', MENSAGENS.comum],
    ['password12', MENSAGENS.comum],
    ['QwErTyUiOp', MENSAGENS.comum],
    ['Dragon2024!', MENSAGENS.comum], // palavra comum + números/símbolos
    ['benfica1904', MENSAGENS.comum], // palavra portuguesa da lista local
    ['palavrapasse', MENSAGENS.comum],
    ['bbbbbbbbbbbb', MENSAGENS.padrao],
    ['ababababababab', MENSAGENS.padrao],
    ['123123123123', MENSAGENS.padrao],
    ['zyxwvutsrqpo', MENSAGENS.padrao],
    ['9876543210987', MENSAGENS.padrao],
    ['vvvvvvvv#7', MENSAGENS.padrao],
    ['xkxkxkxkxk1', MENSAGENS.padrao],
    ['lmnopqrs99', MENSAGENS.padrao],
    ['curta', MENSAGENS.curta],
    ['123456789', MENSAGENS.curta],
    ['', MENSAGENS.obrigatoria],
    ['           ', MENSAGENS.obrigatoria],
    ['é'.repeat(37), MENSAGENS.longa], // 74 bytes: o bcrypt cortaria em silêncio
  ])('recusa %j', (pw, msg) => {
    expect(validarPassword(pw)).toEqual({ ok: false, erro: msg });
  });

  test('recusa valores que não são texto', () => {
    for (const v of [undefined, null, 1234567890123, {}, ['abcdefghijkl']]) expect(validarPassword(v).ok).toBe(false);
  });

  test('recusa a password que contém o email ou o nome da pessoa', () => {
    expect(validarPassword('marta.sousa!!2025', { email: 'marta.sousa@x.pt' })).toEqual({ ok: false, erro: MENSAGENS.pessoal });
    expect(validarPassword('OlaFernandes#77', { nome: 'Rita Fernandes' })).toEqual({ ok: false, erro: MENSAGENS.pessoal });
    expect(validarPassword('OlaFernandes#77', { nome: 'Rita Gomes' }).ok).toBe(true);
  });

  test.each(['cavalo bateria agrafo', 'Tr0ub4dor&3x', 'p-de-teste-123', 'limoeiro-azul-de-julho', 'ação-pão-coração-limão'])('aceita %j', (pw) => {
    expect(validarPassword(pw)).toEqual({ ok: true });
  });

  test('a lista local tem as ~10 000 passwords da fonte pública', () => {
    const fs = require('fs');
    const linhas = fs.readFileSync(require('path').join(__dirname, '..', 'utils', 'dados', 'passwords-comuns.txt'), 'utf8').split('\n').filter(Boolean);
    expect(linhas.length).toBeGreaterThanOrEqual(9900);
  });
});

describe('nas rotas', () => {
  test('gestor a criar um membro: recusa Password123 com mensagem clara; aceita uma frase', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    for (const pw of ['Password123', '1234567890', 'aaaaaaaaaa', 'qwertyuiop', 'password12']) {
      const r = await request(app).post('/api/gestor/equipa').set(auth(c.token)).send({ nome: 'Novo', email: `novo${++n}@x.pt`, password: pw, role: 'staff' });
      expect(r.status).toBe(400);
      expect(r.body.erro).toMatch(/comum|previsível/);
    }
    expect(await Utilizador.countDocuments({ empresa_id: c.e._id, nome: 'Novo' })).toBe(0);
    const ok = await request(app).post('/api/gestor/equipa').set(auth(c.token)).send({ nome: 'Novo', email: `novo${++n}@x.pt`, password: 'limoeiro-azul-de-julho', role: 'staff' });
    expect(ok.status).toBe(201);
  });

  test('gestor a editar: recusa a password comum ANTES de gravar qualquer outra alteração', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const hashAntes = (await Utilizador.findById(c.ana._id).lean()).password_hash;
    const r = await request(app).put(`/api/gestor/equipa/${c.ana._id}`).set(auth(c.token)).send({ nome: 'Ana Mudada', password: 'Password123', propriedades_alocadas: [String(c.p._id)] });
    expect(r.status).toBe(400);
    expect(r.body.erro).toBe(MENSAGENS.comum);
    const depois = await Utilizador.findById(c.ana._id).lean();
    expect(depois.nome).toBe('Ana');
    expect(depois.password_hash).toBe(hashAntes);
    expect((depois.propriedades_alocadas || []).map(String)).not.toContain(String(c.p._id));
  });

  test('Super Admin a criar o gestor de uma empresa: recusa 1234567890', async () => {
    const sis = await Empresa.create({ nome: 'Sistema' + ++n });
    const a = await Utilizador.create({ nome: 'SA', email: `sa${++n}@x.pt`, password_hash: hash, empresa_id: sis._id, role: 'admin', ativo: true });
    const tok = await login(app, a);
    const emp = await Empresa.create({ nome: 'Cliente' + ++n });
    const url = `/api/admin/empresas/${emp._id}/utilizadores`;
    const mau = await request(app).post(url).set(auth(tok)).send({ nome: 'G', email: `g${++n}@x.pt`, password: '1234567890', role: 'gestor' });
    expect(mau.status).toBe(400);
    expect(mau.body.erro).toBe(MENSAGENS.comum);
    const bom = await request(app).post(url).set(auth(tok)).send({ nome: 'G', email: `g${++n}@x.pt`, password: 'limoeiro-azul-de-julho', role: 'gestor' });
    expect(bom.status).toBe(201);
  });
});
