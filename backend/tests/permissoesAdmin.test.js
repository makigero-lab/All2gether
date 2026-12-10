/**
 * Ações sensíveis só para o administrador (2026-12-10): o gestor recebe 403 no servidor; o admin e o admin a
 * entrar na empresa por impersonação (token com role 'gestor' + imp) passam. O trabalho diário do gestor não muda.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }), googleMapsAtivo: () => false }));

const app = require('../server');
const { JWT_SECRET } = require('../middleware/auth');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const { cenario, auth, hash } = require('./helpersLote');
const { configurarChaves } = require('./helpersIcal');

let mongod;
let n = 0;
beforeAll(async () => { configurarChaves(); mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

const sign = (p) => jwt.sign(p, JWT_SECRET, { expiresIn: '1h' });

async function montar() {
  const c = await cenario(app, { extra: 0, sn: 1 });
  const sis = await Empresa.create({ nome: 'Sistema' + ++n });
  const admin = await Utilizador.create({ nome: 'SA', email: `sa${++n}@x.pt`, password_hash: hash, empresa_id: sis._id, role: 'admin', ativo: true });
  return {
    c,
    tokG: c.token,
    tokAdmin: sign({ id: String(admin._id), role: 'admin', empresa_id: String(c.e._id) }),
    // Impersonação com um gestor ativo: o token é o do gestor, mais `imp` (o admin por trás).
    tokImp: sign({ id: String(c.g._id), role: 'gestor', empresa_id: String(c.e._id), imp: String(admin._id) }),
  };
}

const ROTAS = (c) => [
  ['post', '/api/gestor/tarefas/redistribuir/simular', {}],
  ['post', '/api/gestor/tarefas/redistribuir/aplicar', { token: 'x' }],
  ['put', '/api/gestor/configuracoes', { nome: 'Empresa X' }],
  ['put', '/api/gestor/configuracoes/integracoes', {}],
  ['post', '/api/gestor/configuracoes/integracoes/testar', {}],
  ['post', '/api/gestor/configuracoes/forcar-daily-briefing', {}],
  ['post', '/api/gestor/configuracoes/forcar-agenda-amanha', {}],
  ['post', '/api/gestor/smoobu/propriedades', {}],
  ['post', '/api/gestor/propriedades/default-checklist', {}],
  ['post', `/api/gestor/equipa/${c.ana._id}/apagar-dados-pessoais`, {}],
  ['put', '/api/gestor/kit-roupa', {}],
  // Recuperação do Smoobu e limpeza em massa: o admin entra sempre na empresa por impersonação.
  ['post', '/api/gestor/smoobu/sincronizar', {}],
  ['post', '/api/gestor/smoobu/reconciliar-cancelamentos', {}],
  ['delete', '/api/gestor/tarefas/futuras', {}],
];

describe('ações sensíveis: gestor 403, admin e admin por impersonação passam', () => {
  test('gestor recebe 403 com código SO_ADMIN em todas as rotas, sem token 401', async () => {
    const m = await montar();
    for (const [metodo, url, corpo] of ROTAS(m.c)) {
      const r = await request(app)[metodo](url).set(auth(m.tokG)).send(corpo);
      expect([metodo, url, r.status]).toEqual([metodo, url, 403]);
      expect(r.body.codigo).toBe('SO_ADMIN');
      expect([metodo, url, (await request(app)[metodo](url).send(corpo)).status]).toEqual([metodo, url, 401]);
    }
  });

  test('admin e admin a entrar na empresa por impersonação não são recusados por permissão', async () => {
    const m = await montar();
    for (const tok of [m.tokAdmin, m.tokImp]) {
      for (const [metodo, url, corpo] of ROTAS(m.c)) {
        if (url.includes('forcar-')) continue; // dispara notificações reais: o acesso fica provado pelas outras rotas
        const r = await request(app)[metodo](url).set(auth(tok)).send(corpo);
        expect([metodo, url, r.body.codigo === 'SO_ADMIN' || r.status === 403]).toEqual([metodo, url, false]);
      }
    }
  });

  test('forcar-*: o admin passa a permissão (não é 403)', async () => {
    const m = await montar();
    for (const u of ['forcar-daily-briefing', 'forcar-agenda-amanha']) {
      const r = await request(app).post(`/api/gestor/configuracoes/${u}`).set(auth(m.tokImp)).send({});
      expect(r.status).not.toBe(403);
    }
  });

  test('o que o gestor usa todos os dias continua a funcionar (leituras e ajustes por casa)', async () => {
    const m = await montar();
    for (const url of ['/api/gestor/configuracoes', '/api/gestor/configuracoes/integracoes', '/api/gestor/kit-roupa', '/api/gestor/propriedades', '/api/gestor/tarefas', '/api/gestor/equipa']) {
      const r = await request(app).get(url).set(auth(m.tokG));
      expect([url, r.status]).toEqual([url, 200]);
    }
  });

  test('/api/auth/me diz que a sessão é de administrador só na impersonação', async () => {
    const m = await montar();
    expect((await request(app).get('/api/auth/me').set(auth(m.tokImp))).body.utilizador.sessao_admin).toBe(true);
    expect((await request(app).get('/api/auth/me').set(auth(m.tokG))).body.utilizador.sessao_admin).toBeUndefined();
  });
});
