/**
 * Fecho do webhook do Smoobu (SMOOBU_WEBHOOK_SECRET):
 *  - modo aberto: aceita sempre como hoje e regista `autenticado` (com/sem chave);
 *  - modo fechado: segredo certo/errado/ausente, chaves antigas (empresa, env var, cabeçalhos);
 *  - rejeições: registo mínimo e limitado, sem afetar pedidos válidos; aviso agregado ao gestor;
 *  - o segredo nunca aparece em logs, WebhookLog, respostas nem notificações.
 */
process.env.SMOOBU_API_KEY = 'chave-env-antiga-do-smoobu';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const express = require('express');
const bcrypt = require('bcryptjs');

jest.mock('../utils/geocoding', () => ({
  obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }),
}));

const app = require('../server');
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Utilizador = require('../models/Utilizador');
const WebhookLog = require('../models/WebhookLog');
const Notificacao = require('../models/Notificacao');
const aut = require('../utils/smoobuWebhookAuth');

const SEGREDO = 'segredo-dedicado-do-webhook-0123456789abcdef-XYZ';
const CHAVE_EMPRESA = 'chave-empresa-antiga-smoobu';
const CHAVE_ENV = 'chave-env-antiga-do-smoobu';
const ERRADA = 'chave-errada-que-nao-existe-em-lado-nenhum';

let mongod, empresa, outraEmpresa, casa, gestor, tokenGestor;
let consola;
let seq = 9100;

const esperar = async () => {
  await new Promise((r) => setTimeout(r, 150));
  const limite = Date.now() + 10000;
  while (Date.now() < limite) {
    if ((await WebhookLog.countDocuments({ status: 'recebido' })) === 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
};

const reserva = (id, apt = 555) => ({
  id, type: 'reservation', arrival: '2031-05-10', departure: '2031-05-14',
  'created-at': '2031-01-01 10:00:00', modifiedAt: '2031-01-01 10:00:00',
  apartment: { id: apt, name: 'Casa Teste' }, channel: { id: 1, name: 'Airbnb' },
  'guest-name': 'Hospede Secreto', email: 'hospede.secreto@exemplo.pt', phone: '+351910000000',
  adults: 2, children: 0, 'is-blocked-booking': false,
});
const novoEvento = (apt = 555) => ({ action: 'newReservation', user: 1, data: reserva(++seq, apt) });

const enviar = ({ url = '/api/smoobu/webhook', headers = {}, corpo = novoEvento(), ip } = {}) => {
  let r = request(app).post(url);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  if (ip) r = r.set('X-Forwarded-For', ip);
  return r.send(corpo);
};

const logsDaConsola = () =>
  [...console.log.mock.calls, ...console.warn.mock.calls, ...console.error.mock.calls].map((c) => c.join(' ')).join('\n');

const abrir = () => { process.env.SMOOBU_WEBHOOK_AUTH_DISABLED = 'true'; };
const fechar = () => { process.env.SMOOBU_WEBHOOK_AUTH_DISABLED = 'false'; };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  empresa = await Empresa.create({ nome: 'Empresa A', integracoes: { smoobu: { api_key: CHAVE_EMPRESA, ativo: true } } });
  outraEmpresa = await Empresa.create({ nome: 'Empresa B (desativada)', integracoes: { smoobu: { api_key: 'chave-b-desativada', ativo: false } } });
  casa = await Propriedade.create({ nome: 'Casa Teste', empresa_id: empresa._id, smoobu_id: '555', ativo: true, capacidade_hospedes: 4 });
  await Propriedade.create({ nome: 'Casa B', empresa_id: outraEmpresa._id, smoobu_id: '888', ativo: true, capacidade_hospedes: 4 });
  const hash = await bcrypt.hash('password-de-teste-1', 10);
  gestor = await Utilizador.create({ nome: 'Gestor', email: 'gestor@seg.pt', password_hash: hash, empresa_id: empresa._id, role: 'gestor', ativo: true });
  const r = await request(app).post('/api/auth/login').send({ email: 'gestor@seg.pt', password: 'password-de-teste-1' });
  tokenGestor = r.body.token;
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  process.env.SMOOBU_WEBHOOK_SECRET = SEGREDO;
  fechar();
  aut.reiniciarEstadoParaTestes();
  await WebhookLog.deleteMany({});
  await Notificacao.deleteMany({});
  consola = [jest.spyOn(console, 'log'), jest.spyOn(console, 'warn'), jest.spyOn(console, 'error')];
  consola.forEach((s) => s.mockImplementation(() => {}));
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.SMOOBU_WEBHOOK_SECRET;
  delete process.env.SMOOBU_WEBHOOK_AUTH_DISABLED;
});

describe('modo aberto (SMOOBU_WEBHOOK_AUTH_DISABLED=true): aceita sempre, regista autenticado', () => {
  beforeEach(abrir);

  test('sem chave: 200, processa como hoje e fica "sem chave"', async () => {
    const corpo = novoEvento();
    const res = await enviar({ corpo });
    expect(res.status).toBe(200);
    await esperar();
    const log = await WebhookLog.findById(res.body.log_id);
    expect(log.autenticado).toBe(false);
    expect(log.status).toBe('processado');
    expect(await Tarefa.exists({ smoobu_reserva_id: String(corpo.data.id) })).toBeTruthy();
  });

  test('com o segredo (?key= e cabeçalho): 200 e "com chave"', async () => {
    const a = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` });
    const b = await enviar({ headers: { 'X-Webhook-Secret': SEGREDO } });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    await esperar();
    expect((await WebhookLog.findById(a.body.log_id)).autenticado).toBe(true);
    expect((await WebhookLog.findById(b.body.log_id)).autenticado).toBe(true);
  });

  test('chave antiga (empresa, env var) conta como "com chave"; chave errada não', async () => {
    const r1 = await enviar({ headers: { 'X-Smoobu-Api-Key': CHAVE_EMPRESA } });
    const r2 = await enviar({ url: `/api/smoobu/webhook?key=${CHAVE_ENV}` });
    const r3 = await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}` });
    for (const r of [r1, r2, r3]) expect(r.status).toBe(200);
    await esperar();
    expect((await WebhookLog.findById(r1.body.log_id)).autenticado).toBe(true);
    expect((await WebhookLog.findById(r2.body.log_id)).autenticado).toBe(true);
    expect((await WebhookLog.findById(r3.body.log_id)).autenticado).toBe(false);
  });

  test('uma chave válida NÃO muda o processamento: empresa com integração desativada continua a ser processada como hoje', async () => {
    const corpo = novoEvento(888);
    const res = await enviar({ corpo, headers: { 'X-Smoobu-Api-Key': 'chave-b-desativada' } });
    expect(res.status).toBe(200);
    await esperar();
    const log = await WebhookLog.findById(res.body.log_id);
    expect(log.autenticado).toBe(true);
    // Sem chave, o mesmo evento teria o mesmo desfecho (sem restrição por empresa): não foi saltado.
    expect(log.erro_msg || '').not.toMatch(/desativada/i);
    expect(await Tarefa.exists({ smoobu_reserva_id: String(corpo.data.id) })).toBeTruthy();
  });

  test('segredo curto (< 32) é ignorado: não conta como chave', async () => {
    process.env.SMOOBU_WEBHOOK_SECRET = 'curto-123';
    const res = await enviar({ url: '/api/smoobu/webhook?key=curto-123' });
    expect(res.status).toBe(200);
    await esperar();
    expect((await WebhookLog.findById(res.body.log_id)).autenticado).toBe(false);
  });
});

describe('modo fechado: segredo certo, errado e ausente', () => {
  test('segredo certo no URL (?key=), em ?secret= e nos cabeçalhos: 200, processa, autenticado', async () => {
    const corpo = novoEvento();
    const a = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}`, corpo });
    const b = await enviar({ url: `/api/smoobu/webhook?secret=${SEGREDO}` });
    const c = await enviar({ headers: { Authorization: `Bearer ${SEGREDO}` } });
    const d = await enviar({ headers: { 'X-Smoobu-Webhook-Secret': SEGREDO } });
    for (const r of [a, b, c, d]) expect(r.status).toBe(200);
    await esperar();
    for (const r of [a, b, c, d]) {
      const log = await WebhookLog.findById(r.body.log_id);
      expect(log.autenticado).toBe(true);
      expect(log.status).toBe('processado');
    }
    expect(await Tarefa.exists({ smoobu_reserva_id: String(corpo.data.id) })).toBeTruthy();
  });

  test('segredo errado ou ausente: 401, sem tarefa', async () => {
    const corpo = novoEvento();
    const errado = await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo });
    const ausente = await enviar({ corpo });
    const quaseCerto = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}x` });
    for (const r of [errado, ausente, quaseCerto]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ erro: 'Autenticação inválida.' });
    }
    expect(await Tarefa.exists({ smoobu_reserva_id: String(corpo.data.id) })).toBeFalsy();
  });

  test('sem SMOOBU_WEBHOOK_SECRET, ou com um curto, o segredo não abre a porta', async () => {
    delete process.env.SMOOBU_WEBHOOK_SECRET;
    expect((await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` })).status).toBe(401);
    process.env.SMOOBU_WEBHOOK_SECRET = 'curto-123';
    expect((await enviar({ url: '/api/smoobu/webhook?key=curto-123' })).status).toBe(401);
  });

  test('chaves antigas continuam a funcionar: empresa (cabeçalhos e ?key=) e env var', async () => {
    const res = [
      await enviar({ headers: { 'X-Smoobu-Api-Key': CHAVE_EMPRESA } }),
      await enviar({ headers: { 'Api-Key': CHAVE_EMPRESA } }),
      await enviar({ headers: { Authorization: `Bearer ${CHAVE_EMPRESA}` } }),
      await enviar({ url: `/api/smoobu/webhook?key=${CHAVE_EMPRESA}` }),
      await enviar({ headers: { 'X-Smoobu-Api-Key': CHAVE_ENV } }),
    ];
    for (const r of res) expect(r.status).toBe(200);
    await esperar();
    for (const r of res) expect((await WebhookLog.findById(r.body.log_id)).autenticado).toBe(true);
  });

  test('chave de empresa com integração desativada: aceite mas não processado (como antes)', async () => {
    const corpo = novoEvento(888);
    const res = await enviar({ corpo, headers: { 'X-Smoobu-Api-Key': 'chave-b-desativada' } });
    expect(res.status).toBe(200);
    await esperar();
    expect(await Tarefa.exists({ smoobu_reserva_id: String(corpo.data.id) })).toBeFalsy();
    expect((await WebhookLog.findById(res.body.log_id)).erro_msg).toMatch(/desativada/i);
  });
});

describe('rejeições: registo mínimo e limitado, sem afetar pedidos válidos', () => {
  test('o registo de uma rejeição só guarda o mínimo (sem hóspede, sem corpo, sem chave)', async () => {
    const corpo = novoEvento();
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo });
    const logs = await WebhookLog.find({}).lean();
    expect(logs).toHaveLength(1);
    const texto = JSON.stringify(logs[0]);
    expect(logs[0].status).toBe('erro');
    expect(logs[0].autenticado).toBe(false);
    expect(logs[0].erro_msg).toMatch(/^Autentica/);
    expect(String(logs[0].empresa_id)).toBe(String(empresa._id)); // casa conhecida (555)
    expect(texto).not.toMatch(/Hospede Secreto|hospede\.secreto|910000000|Casa Teste/);
    expect(texto).not.toContain(ERRADA);
    // Expira cedo (7 dias), não 30 dias depois do check-out de 2031.
    expect(logs[0].expira_em.getTime()).toBeLessThan(Date.now() + 8 * 86400000);
  });

  test('um corpo gigante de um estranho não enche a BD: 413 sem registo', async () => {
    const gigante = { action: 'x', lixo: 'a'.repeat(300 * 1024) };
    const res = await enviar({ corpo: gigante });
    expect(res.status).toBe(413);
    expect(await WebhookLog.countDocuments({})).toBe(0);
  });

  test('muitas rejeições do mesmo IP: só se gravam algumas; os válidos continuam a passar e a gravar', async () => {
    for (let i = 0; i < 25; i += 1) {
      const r = await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}${i}` });
      expect(r.status).toBe(401);
    }
    expect(await WebhookLog.countDocuments({ status: 'erro' })).toBe(10);
    // Já esgotado o limite de rejeições: um pedido válido do mesmo IP não é limitado.
    const ok = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` });
    const ok2 = await enviar({ headers: { 'X-Smoobu-Api-Key': CHAVE_EMPRESA } });
    expect(ok.status).toBe(200);
    expect(ok2.status).toBe(200);
    await esperar();
    expect((await WebhookLog.findById(ok.body.log_id)).status).toBe('processado');
    expect((await WebhookLog.findById(ok2.body.log_id)).status).toBe('processado');
  });

  test('limite total: mesmo com IPs diferentes, o total gravado é limitado', () => {
    const lim = aut.criarLimitadorRejeicoes({ porIp: 3, total: 5, janelaMs: 1000, agora: () => 0 });
    let gravadas = 0;
    for (let i = 0; i < 40; i += 1) if (lim.permitir(`10.0.0.${i}`)) gravadas += 1;
    expect(gravadas).toBe(5);
  });

  test('a janela passa: volta a permitir', () => {
    let t = 0;
    const lim = aut.criarLimitadorRejeicoes({ porIp: 1, total: 5, janelaMs: 1000, agora: () => t });
    expect(lim.permitir('1.1.1.1')).toBe(true);
    expect(lim.permitir('1.1.1.1')).toBe(false);
    t = 1500;
    expect(lim.permitir('1.1.1.1')).toBe(true);
  });
});

describe('limitador de pedidos de /api/smoobu (antes da autenticação)', () => {
  const montar = (aceitar) => {
    const a = express();
    a.use(aut.criarLimitadorWebhook({ forcar: true, limite: 2 }));
    a.post('/api/smoobu/webhook', (req, res) => res.status(aceitar(req) ? 200 : 401).json({}));
    return a;
  };

  test('modo fechado: o segredo nunca é limitado, os pedidos aceites não gastam quota, os falhados sim', async () => {
    const a = montar((req) => req.query.key === 'ok' || req.query.key === SEGREDO);
    for (let i = 0; i < 10; i += 1) expect((await request(a).post(`/api/smoobu/webhook?key=${SEGREDO}`)).status).toBe(200);
    for (let i = 0; i < 10; i += 1) expect((await request(a).post('/api/smoobu/webhook?key=ok')).status).toBe(200);
    const falhas = [];
    for (let i = 0; i < 5; i += 1) falhas.push((await request(a).post('/api/smoobu/webhook?key=mau')).status);
    expect(falhas).toEqual([401, 401, 429, 429, 429]);
    // O IP já esgotou a quota de falhas, mas o segredo continua a passar.
    expect((await request(a).post(`/api/smoobu/webhook?key=${SEGREDO}`)).status).toBe(200);
  });

  test('modo aberto: continua a contar tudo (protege o armazenamento), menos o segredo', async () => {
    abrir();
    const a = montar(() => true);
    const estados = [];
    for (let i = 0; i < 4; i += 1) estados.push((await request(a).post('/api/smoobu/webhook?key=x')).status);
    expect(estados).toEqual([200, 200, 429, 429]);
    expect((await request(a).post(`/api/smoobu/webhook?key=${SEGREDO}`)).status).toBe(200);
  });
});

describe('aviso agregado ao gestor (sino) quando se recusa um evento de uma casa nossa', () => {
  test('1 aviso por dia, com o que fazer, e só para a empresa da casa', async () => {
    for (let i = 0; i < 4; i += 1) await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}${i}`, ip: `9.9.9.${i}` });
    const avisos = await Notificacao.find({ utilizador_id: gestor._id }).lean();
    expect(avisos).toHaveLength(1);
    expect(avisos[0].mensagem).toMatch(/URL do webhook/);
    expect(avisos[0].mensagem).toMatch(/Sincronizar/);
    expect(avisos[0].tipo).toBe('aviso');
    expect(avisos[0].url).toBe('/gestor/configuracoes/integracoes');
    expect(await Notificacao.countDocuments({ utilizador_id: { $ne: gestor._id } })).toBe(0);
  });

  test('nem depois de reiniciar o contador em memória (a BD impede o repetido do mesmo dia)', async () => {
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}` });
    aut.reiniciarEstadoParaTestes();
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}` });
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(1);
  });

  test('de um dia para o outro volta a avisar', async () => {
    const amanha = new Date(Date.now() + 86400000);
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555')).toBe(true);
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555')).toBe(false);
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555', { agora: amanha })).toBe(true);
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(2);
  });

  test('propriedade desconhecida (ou sem id): nenhum aviso, um estranho não consegue fazer spam', async () => {
    for (let i = 0; i < 5; i += 1) await enviar({ corpo: novoEvento(70000 + i) });
    await enviar({ corpo: { action: 'x' } });
    expect(await Notificacao.countDocuments({})).toBe(0);
  });

  test('o texto do aviso é fixo: nada do pedido (nem a chave) entra na mensagem', async () => {
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo: { ...novoEvento(), nota: 'INJETADO' } });
    const todas = JSON.stringify(await Notificacao.find({}).lean());
    expect(todas).not.toContain('INJETADO');
    expect(todas).not.toContain(ERRADA);
  });

  test('em modo aberto não há avisos (nada é recusado)', async () => {
    abrir();
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}` });
    expect(await Notificacao.countDocuments({})).toBe(0);
  });
});

describe('o segredo nunca vai parar a logs, WebhookLog, respostas nem notificações', () => {
  test('percorre aceites, rejeitados, abertos e erros: nenhum sítio contém o segredo', async () => {
    const respostas = [];
    respostas.push(await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` }));
    respostas.push(await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}x`, ip: '8.8.8.8' }));
    respostas.push(await enviar({ headers: { 'X-Webhook-Secret': SEGREDO } }));
    respostas.push(await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}`, corpo: { action: 'x', lixo: 'a'.repeat(300 * 1024) } }));
    await request(app).post(`/api/smoobu/webhook?key=${SEGREDO}`).set('Content-Type', 'application/json').send('{partido');
    abrir();
    respostas.push(await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` }));
    await esperar();

    const bd = JSON.stringify(await WebhookLog.find({}).lean()) + JSON.stringify(await Notificacao.find({}).lean());
    const resp = respostas.map((r) => JSON.stringify(r.body) + JSON.stringify(r.headers)).join('\n');
    for (const alvo of [bd, resp, logsDaConsola()]) {
      expect(alvo).not.toContain(SEGREDO);
      expect(alvo).not.toContain(SEGREDO.slice(0, 20));
    }
  });

  test('a página do gestor devolve autenticado e a data do último evento com chave, sem chaves', async () => {
    abrir();
    const sem = await enviar();
    const com = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` });
    await esperar();
    const res = await request(app).get('/api/gestor/webhooks').set('Authorization', `Bearer ${tokenGestor}`);
    expect(res.status).toBe(200);
    const por = Object.fromEntries(res.body.webhooks.map((w) => [w._id, w.autenticado]));
    expect(por[sem.body.log_id]).toBe(false);
    expect(por[com.body.log_id]).toBe(true);
    const logCom = await WebhookLog.findById(com.body.log_id).lean();
    expect(new Date(res.body.ultimo_com_chave).getTime()).toBe(logCom.createdAt.getTime());
    expect(JSON.stringify(res.body)).not.toContain(SEGREDO);
  });

  test('registos antigos (sem o campo) aparecem sem estado e sem data de chave', async () => {
    await WebhookLog.collection.insertOne({
      payload: { action: 'newReservation' }, status: 'processado', empresa_id: empresa._id,
      createdAt: new Date(), updatedAt: new Date(), expira_em: new Date(Date.now() + 1e9),
    });
    const res = await request(app).get('/api/gestor/webhooks').set('Authorization', `Bearer ${tokenGestor}`);
    expect(res.body.webhooks[0].autenticado).toBeUndefined();
    expect(res.body.ultimo_com_chave).toBeNull();
  });
});

describe('arranque: segredo curto', () => {
  test('avisa e não mostra o valor', () => {
    process.env.SMOOBU_WEBHOOK_SECRET = 'curto-123';
    expect(aut.avisarSegredoCurto()).toBe(true);
    expect(logsDaConsola()).toMatch(/IGNORADO/);
    expect(logsDaConsola()).not.toContain('curto-123');
    process.env.SMOOBU_WEBHOOK_SECRET = SEGREDO;
    expect(aut.avisarSegredoCurto()).toBe(false);
  });
});

describe('aviso: falhas e pedidos em paralelo', () => {
  const notificar = require('../utils/notificar');

  test('se o primeiro envio falha (avisarGestores engole o erro), o dia não fica calado', async () => {
    const original = notificar.avisarGestores;
    const espia = jest.spyOn(notificar, 'avisarGestores').mockImplementationOnce(async () => {});
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555')).toBe(false);
    expect(await Notificacao.countDocuments({})).toBe(0);
    espia.mockImplementation(original);
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555')).toBe(true);
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(1);
    expect(await aut.avisarRejeicaoPropriedadeConhecida('555')).toBe(false);
  });

  test('rejeições em paralelo: no máximo 1 aviso', async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => enviar({ url: `/api/smoobu/webhook?key=${ERRADA}${i}`, ip: `7.7.7.${i}` }))
    );
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(1);
  });
});

describe('rejeições de casa conhecida: visíveis ao gestor, nunca processadas nem a esconder eventos reais', () => {
  const lista = () => request(app).get('/api/gestor/webhooks').set('Authorization', `Bearer ${tokenGestor}`);

  test('casa conhecida grava empresa_id; casa desconhecida não', async () => {
    const conhecida = await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo: novoEvento(555) });
    const desconhecida = await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo: novoEvento(70001) });
    expect(conhecida.status).toBe(401);
    expect(desconhecida.status).toBe(401);
    const logs = await WebhookLog.find({}).sort({ createdAt: 1 }).lean();
    expect(String(logs[0].empresa_id)).toBe(String(empresa._id));
    expect(logs[1].empresa_id).toBeFalsy();
    const res = await lista();
    expect(res.body.webhooks).toHaveLength(1);
    expect(res.body.webhooks[0].autenticado).toBe(false);
    expect(res.body.webhooks[0].erro_msg).toMatch(/^Autentica/);
  });

  test('um estranho com muitos pedidos não esconde os eventos reais (limites mantêm-se)', async () => {
    const real = await enviar({ url: `/api/smoobu/webhook?key=${SEGREDO}` });
    await esperar();
    for (let i = 0; i < 60; i += 1) await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}${i}`, ip: `6.6.${i}.1` });
    expect(await WebhookLog.countDocuments({ status: 'erro', autenticado: false })).toBe(50);
    const res = await lista();
    const ids = res.body.webhooks.map((w) => w._id);
    expect(ids).toContain(real.body.log_id);
    expect(res.body.webhooks.filter((w) => /^Autentica/.test(w.erro_msg || '')).length).toBeLessThanOrEqual(10);
  });

  test('um registo recusado nunca é retomado nem processado, nem conta como cancelamento anterior', async () => {
    const { retomarWebhooksPresos } = require('../jobs/sincronizacaoSmoobu');
    const id = ++seq;
    const cancel = { action: 'cancelReservation', user: 1, data: reserva(id) };
    await enviar({ url: `/api/smoobu/webhook?key=${ERRADA}`, corpo: cancel });
    const rec = await WebhookLog.findOne({}).lean();
    expect(String(rec.empresa_id)).toBe(String(empresa._id));
    // Mesmo velho, o job de webhooks presos só olha para 'recebido'.
    await WebhookLog.collection.updateOne({ _id: rec._id }, { $set: { updatedAt: new Date(Date.now() - 3600000) } });
    const r = await retomarWebhooksPresos();
    expect(r.retomados).toBe(0);
    expect((await WebhookLog.findById(rec._id)).status).toBe('erro');
    // A reserva real chega depois, com chave: a rejeição não a faz passar por cancelada.
    const ok = await enviar({
      url: `/api/smoobu/webhook?key=${SEGREDO}`,
      corpo: { action: 'newReservation', user: 1, data: reserva(id) },
    });
    expect(ok.status).toBe(200);
    await esperar();
    const t = await Tarefa.findOne({ smoobu_reserva_id: String(id) });
    expect(t).not.toBeNull();
    expect(t.estado).not.toBe('cancelada');
  });
});
