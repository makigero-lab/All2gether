/**
 * Segurança (2026-12-21, achado do @Tester): o JWT dura 7 dias e levava o role/empresa do momento do login.
 * Um gestor passado a staff continuava a criar utilizadores com o token antigo. Agora o middleware compara o
 * token com a BD a cada pedido (role, empresa e `sessao_versao`), sem partir a impersonação nem o Super Admin.
 * Também: segredo JWT sem reserva no código (resolverSegredoJwt).
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }), googleMapsAtivo: () => false }));

const app = require('../server');
const { JWT_SECRET, resolverSegredoJwt, sessaoValida } = require('../middleware/auth');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const { cenario, login, auth, hash } = require('./helpersLote');

let mongod;
let n = 0;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

// Ação só de gestor: criar um membro da equipa.
const criarMembro = (token) =>
  request(app).post('/api/gestor/equipa').set(auth(token)).send({ nome: 'Novo ' + ++n, email: `novo${n}@x.pt`, password: 'cavalo-bateria-agrafo-' + n, role: 'staff' });

async function superAdmin() {
  const sis = await Empresa.create({ nome: 'Sistema' + ++n });
  const a = await Utilizador.create({ nome: 'SA', email: `sa${++n}@x.pt`, password_hash: hash, empresa_id: sis._id, role: 'admin', ativo: true });
  return { a, sis, token: await login(app, a) };
}

describe('token antigo depois de mudar acessos', () => {
  test('utilizador sem mudanças continua a funcionar', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    expect((await criarMembro(c.token)).status).toBe(201);
    expect((await request(app).get('/api/auth/me').set(auth(c.token))).status).toBe(200);
  });

  test('gestor despromovido a staff: o token antigo deixa de valer (401), o novo login entra como staff', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const sa = await superAdmin();
    // O Super Admin muda o perfil pelo ecrã da equipa (mesma empresa: o admin pode mexer em gestores).
    await Utilizador.updateOne({ _id: sa.a._id }, { $set: { empresa_id: c.e._id } });
    const tokAdmin = await login(app, { email: sa.a.email });
    const r = await request(app).put(`/api/gestor/equipa/${c.g._id}`).set(auth(tokAdmin)).send({ role: 'staff' });
    expect(r.status).toBe(200);

    const antes = await criarMembro(c.token);
    expect(antes.status).toBe(401);
    expect((await request(app).get('/api/auth/me').set(auth(c.token))).status).toBe(401);

    const novo = await login(app, c.g);
    expect(jwt.decode(novo).role).toBe('staff');
    expect((await criarMembro(novo)).status).toBe(403);
  });

  test('mudança de perfil feita diretamente na BD (sem save) também é apanhada', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    await Utilizador.updateOne({ _id: c.g._id }, { $set: { role: 'staff' } });
    expect((await criarMembro(c.token)).status).toBe(401);
  });

  test('mudança de empresa: o token antigo deixa de valer (por save e diretamente na BD)', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const outra = await Empresa.create({ nome: 'Outra' + ++n });
    const g = await Utilizador.findById(c.g._id);
    g.empresa_id = outra._id;
    await g.save();
    expect((await criarMembro(c.token)).status).toBe(401);

    const d = await cenario(app, { extra: 0, sn: 1 });
    await Utilizador.updateOne({ _id: d.ana._id }, { $set: { empresa_id: outra._id } });
    const tokAna = jwt.sign({ id: String(d.ana._id), role: 'staff', empresa_id: String(d.e._id) }, JWT_SECRET, { expiresIn: '1h' });
    expect((await request(app).get('/api/auth/me').set(auth(tokAna))).status).toBe(401);
  });

  test('mudar a password termina as sessões antigas; a nova password entra', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const tokAna = await login(app, c.ana);
    const nova = 'outra-frase-bem-comprida';
    const r = await request(app).put(`/api/gestor/equipa/${c.ana._id}`).set(auth(c.token)).send({ password: nova });
    expect(r.status).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(tokAna))).status).toBe(401);
    const login2 = await request(app).post('/api/auth/login').send({ email: c.ana.email, password: nova });
    expect(login2.status).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(login2.body.token))).status).toBe(200);
    // O gestor que fez a mudança continua com a sua sessão.
    expect((await criarMembro(c.token)).status).toBe(201);
  });

  test('mudar o email também termina as sessões antigas; mudar o telefone não', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const tokBia = await login(app, c.bia);
    await request(app).patch('/api/auth/me').set(auth(tokBia)).send({ telefone: '912345678' });
    expect((await request(app).get('/api/auth/me').set(auth(tokBia))).status).toBe(200);
    const r = await request(app).put(`/api/gestor/equipa/${c.bia._id}`).set(auth(c.token)).send({ email: `bia.nova${++n}@x.pt` });
    expect(r.status).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(tokBia))).status).toBe(401);
  });

  test('token forjado com outro role não passa (assinatura válida, BD diz staff)', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const forjado = jwt.sign({ id: String(c.ana._id), role: 'gestor', empresa_id: String(c.e._id) }, JWT_SECRET, { expiresIn: '1h' });
    expect((await criarMembro(forjado)).status).toBe(401);
  });
});

describe('Super Admin e impersonação continuam a funcionar', () => {
  test('Super Admin pelo login normal', async () => {
    const sa = await superAdmin();
    expect((await request(app).get('/api/auth/me').set(auth(sa.token))).status).toBe(200);
    expect((await request(app).get('/api/admin/empresas').set(auth(sa.token))).status).toBe(200);
  });

  test('impersonação de uma empresa com gestor (token do gestor + imp)', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const sa = await superAdmin();
    const r = await request(app).post(`/api/admin/empresas/${c.e._id}/impersonar`).set(auth(sa.token));
    expect(r.status).toBe(200);
    const p = jwt.decode(r.body.token);
    expect(p.id).toBe(String(c.g._id));
    expect(p.imp).toBe(String(sa.a._id));
    expect((await criarMembro(r.body.token)).status).toBe(201);

    // O gestor impersonado muda de perfil: a sessão de suporte sobre ele também acaba.
    await Utilizador.updateOne({ _id: c.g._id }, { $set: { role: 'staff' } });
    expect((await criarMembro(r.body.token)).status).toBe(401);
  });

  test('impersonação de uma empresa SEM gestor (o admin entra com o próprio id, role gestor e a empresa escolhida)', async () => {
    const e = await Empresa.create({ nome: 'SemGestor' + ++n });
    const sa = await superAdmin();
    const r = await request(app).post(`/api/admin/empresas/${e._id}/impersonar`).set(auth(sa.token));
    expect(r.status).toBe(200);
    const p = jwt.decode(r.body.token);
    expect(p.id).toBe(String(sa.a._id));
    expect(p.role).toBe('gestor');
    expect(p.empresa_id).toBe(String(e._id));
    expect((await criarMembro(r.body.token)).status).toBe(201);

    // Se o admin deixar de ser admin, a sessão de suporte acaba.
    await Utilizador.updateOne({ _id: sa.a._id }, { $set: { role: 'gestor' } });
    expect((await criarMembro(r.body.token)).status).toBe(401);
  });
});

describe('sessao_versao no modelo', () => {
  test('sobe com password/email/role/empresa por save, não com outros campos; o login leva-a no token', async () => {
    const e = await Empresa.create({ nome: 'SV' + ++n });
    const u = await Utilizador.create({ nome: 'Rui', email: `rui${++n}@x.pt`, password_hash: hash, empresa_id: e._id, role: 'staff' });
    expect(u.sessao_versao).toBe(0);
    u.telefone = '911111111';
    await u.save();
    expect((await Utilizador.findById(u._id).lean()).sessao_versao).toBe(0);
    u.password_hash = await bcrypt.hash('mais-uma-frase-longa', 4);
    await u.save();
    expect((await Utilizador.findById(u._id).lean()).sessao_versao).toBe(1);
    // Documento lido sem o campo: o $inc não depende do valor em memória.
    const parcial = await Utilizador.findById(u._id).select('email');
    parcial.email = `rui.novo${++n}@x.pt`;
    await parcial.save();
    const naBd = await Utilizador.findById(u._id).lean();
    expect(naBd.sessao_versao).toBe(2);
    const tok = (await request(app).post('/api/auth/login').send({ email: naBd.email, password: 'mais-uma-frase-longa' })).body.token;
    expect(jwt.decode(tok).sv).toBe(2);
  });

  test('sessaoValida (unitário): tokens antigos sem sv valem enquanto a BD estiver a 0', () => {
    const est = { ativo: true, role: 'staff', empresa_id: 'e1', sessao_versao: 0, empresaAtiva: true };
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1' }, est)).toBe(true);
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1' }, { ...est, sessao_versao: 1 })).toBe(false);
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1', sv: 1 }, { ...est, sessao_versao: 1 })).toBe(true);
    expect(sessaoValida({ id: 'u', role: 'staff' }, est)).toBe(false); // sem empresa no token
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1' }, null)).toBe(false);
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1' }, { ...est, ativo: false })).toBe(false);
    expect(sessaoValida({ id: 'u', role: 'staff', empresa_id: 'e1' }, { ...est, empresaAtiva: false })).toBe(false);
  });
});

describe('segredo JWT sem reserva no código', () => {
  const BOM = 'x'.repeat(40);
  test('fora dos testes: recusa arrancar sem segredo, curto ou com o valor de exemplo antigo', () => {
    for (const NODE_ENV of ['production', 'development', undefined]) {
      expect(() => resolverSegredoJwt({ NODE_ENV })).toThrow(/JWT_SECRET/);
      expect(() => resolverSegredoJwt({ NODE_ENV, JWT_SECRET: 'curto' })).toThrow(/JWT_SECRET/);
      expect(() => resolverSegredoJwt({ NODE_ENV, JWT_SECRET: ' '.repeat(40) })).toThrow(/JWT_SECRET/);
      expect(() => resolverSegredoJwt({ NODE_ENV, JWT_SECRET: 'all2gether-dev-secret-change-me' })).toThrow(/JWT_SECRET/);
      expect(resolverSegredoJwt({ NODE_ENV, JWT_SECRET: BOM })).toBe(BOM);
    }
  });

  test('nos testes, sem segredo: um aleatório diferente em cada processo (nunca o antigo valor fixo)', () => {
    const a = resolverSegredoJwt({ NODE_ENV: 'test' });
    const b = resolverSegredoJwt({ NODE_ENV: 'test' });
    expect(a.length).toBeGreaterThanOrEqual(64);
    expect(a).not.toBe(b);
    expect(JWT_SECRET).not.toBe('all2gether-dev-secret-change-me');
    expect(resolverSegredoJwt({ NODE_ENV: 'test', JWT_SECRET: BOM })).toBe(BOM);
  });

  test('um token assinado com o antigo segredo de reserva é recusado', async () => {
    const c = await cenario(app, { extra: 0, sn: 1 });
    const velho = jwt.sign({ id: String(c.g._id), role: 'gestor', empresa_id: String(c.e._id) }, 'all2gether-dev-secret-change-me', { expiresIn: '1h' });
    expect((await request(app).get('/api/auth/me').set(auth(velho))).status).toBe(401);
  });
});
