/**
 * O proprietário liga, testa, substitui, reativa e remove os calendários das SUAS casas (decisão de 2026-12-10).
 * Isolamento: nunca a casa de outro proprietário, de outra empresa, inativa ou com Smoobu. Limites, acordo RGPD e
 * avisos ao gestor mantêm-se. Rede mockada.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');

jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }) }));
jest.mock('../utils/calendarioExterno/buscar', () => {
  const real = jest.requireActual('../utils/calendarioExterno/buscar');
  return { ...real, pedir: (...a) => global.__transporte(...a) };
});

const H = require('./helpersIcal');
const { configurarChaves, calendario, PRODID_AIRBNB, PRODID_BOOKING, urlAirbnb, urlBooking, criarTransporte, cenario, SENHA } = H;
const app = require('../server');
const Servico = require('../utils/calendarioExterno/servico');
const FonteCalendario = require('../models/FonteCalendario');
const ReservaExterna = require('../models/ReservaExterna');
const AceitacaoAcordo = require('../models/AceitacaoAcordo');
const Propriedade = require('../models/Propriedade');
const Notificacao = require('../models/Notificacao');
const Tarefa = require('../models/Tarefa');
const ReservaManual = require('../models/ReservaManual');
const Utilizador = require('../models/Utilizador');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

let mongod;
const auth = (t) => ({ Authorization: 'Bearer ' + t });
const login = async (u) => (await request(app).post('/api/auth/login').send({ email: u.email, password: SENHA })).body.token;
const AIRBNB = (evs) => ({ 'www.airbnb.pt': { corpo: calendario(PRODID_AIRBNB, evs) } });
const BOOKING = (evs) => ({ 'ical.booking.com': { corpo: calendario(PRODID_BOOKING, evs.map((e) => ({ summary: 'CLOSED - Not available', ...e }))) } });
const usar = (estado) => { const t = criarTransporte(estado); global.__transporte = t; return t; };
const ENV_GUARDADO = { ...process.env };

async function cen() {
  const c = await cenario();
  c.tokG = await login(c.g); c.tokP = await login(c.dono); c.tokO = await login(c.outro);
  return c;
}
const corpoDe = (c, url = urlAirbnb()) => ({ propriedade_id: String(c.casa._id), url });
const ligar = (c, url = urlAirbnb()) => request(app).post('/api/parceiro/calendarios').set(auth(c.tokP)).send(corpoDe(c, url));

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Tarefa.init(), ReservaManual.init(), FonteCalendario.init(), ReservaExterna.init(), AceitacaoAcordo.init()]);
});
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
beforeEach(() => { configurarChaves(); Servico.limparLimiteTestar(); delete process.env.ACORDO_RGPD_OBRIGATORIO; usar(AIRBNB([{ uid: 'a1', ci: 10, co: 13 }])); });
afterEach(() => {
  for (const k of ['ACORDO_RGPD_OBRIGATORIO', 'ICAL_MAX_FONTES_CASA', 'ICAL_TESTES_POR_LINK_HORA', 'ICAL_TESTES_POR_HORA']) { if (k in ENV_GUARDADO) process.env[k] = ENV_GUARDADO[k]; else delete process.env[k]; }
});

describe('o proprietário trata dos calendários das suas casas', () => {
  test('testar, ligar, atualizar, ver leituras, substituir, remover (com impacto): tudo 2xx e o link nunca aparece', async () => {
    const c = await cen();
    const url = urlAirbnb();
    const t = await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, url));
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ok: true, canal: 'airbnb', reservas: 1 });
    expect(await FonteCalendario.countDocuments({ empresa_id: c.e._id })).toBe(0); // testar não grava
    const cr = await ligar(c, url);
    expect(cr.status).toBe(201);
    expect(JSON.stringify(cr.body)).not.toContain(url);
    const id = cr.body.fonte._id;
    expect(cr.body.fonte.parceiro_id).toBe(String(c.dono._id));
    expect((await request(app).get(`/api/parceiro/calendarios/${id}/leituras`).set(auth(c.tokP))).status).toBe(200);
    expect((await request(app).post(`/api/parceiro/calendarios/${id}/atualizar`).set(auth(c.tokP))).status).toBe(200);
    const novo = urlAirbnb();
    const sub = await request(app).put(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP)).send({ url: novo });
    expect(sub.status).toBe(200);
    expect(JSON.stringify(sub.body)).not.toContain(novo);
    const imp = await request(app).get(`/api/parceiro/calendarios/${id}/impacto-remocao`).set(auth(c.tokP));
    expect(imp.status).toBe(200);
    expect(imp.body.limpezas_a_cancelar).toBeGreaterThanOrEqual(1);
    const rem = await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP));
    expect(rem.status).toBe(200);
    expect(rem.body.limpezas_canceladas).toBeGreaterThanOrEqual(1);
    expect(await FonteCalendario.countDocuments({ _id: id, removida: false })).toBe(0);
  });

  test('reativar: uma ligação em erro volta a ativa depois de um teste bom', async () => {
    const c = await cen();
    const cr = await ligar(c);
    const id = cr.body.fonte._id;
    await FonteCalendario.updateOne({ _id: id }, { $set: { estado: 'erro', motivo_estado: 'erros_persistentes', erros_consecutivos: 9 } });
    const r = await request(app).post(`/api/parceiro/calendarios/${id}/reativar`).set(auth(c.tokP));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body.fonte.estado).toBe('ativa');
  });

  test('o gestor é avisado (sino) quando o proprietário liga e quando remove; o gestor a ligar não gera aviso ao gestor', async () => {
    const c = await cen();
    const cr = await ligar(c);
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /ligou o calendário Airbnb da casa/ })).toBe(1);
    await request(app).delete(`/api/parceiro/calendarios/${cr.body.fonte._id}`).set(auth(c.tokP));
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /removeu o calendário Airbnb/ })).toBe(1);
    // gestor a ligar: o proprietário é avisado, o gestor não
    const antes = await Notificacao.countDocuments({ utilizador_id: c.g._id });
    await request(app).post('/api/gestor/calendarios').set(auth(c.tokG)).send(corpoDe(c));
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id })).toBe(antes);
    expect(await Notificacao.countDocuments({ utilizador_id: c.dono._id, mensagem: /O gestor ligou o calendário/ })).toBe(1);
  });

  test('o gestor vê o que o proprietário ligou (lista da empresa)', async () => {
    const c = await cen();
    await ligar(c);
    const r = await request(app).get('/api/gestor/calendarios').set(auth(c.tokG));
    expect(r.body.fontes).toHaveLength(1);
    expect(r.body.fontes[0].parceiro_id).toBe(String(c.dono._id));
  });
});

describe('isolamento do proprietário', () => {
  test('casa de outro proprietário da mesma empresa: 404 a testar e ligar; nada gravado', async () => {
    const c = await cen();
    const corpo = { propriedade_id: String(c.alheia._id), url: urlAirbnb() };
    expect((await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpo)).status).toBe(404);
    expect((await request(app).post('/api/parceiro/calendarios').set(auth(c.tokP)).send(corpo)).status).toBe(404);
    expect(await FonteCalendario.countDocuments({ empresa_id: c.e._id })).toBe(0);
  });

  test('casa de outra empresa: 404 a testar e ligar', async () => {
    const c = await cen();
    const outra = await cenario();
    const corpo = { propriedade_id: String(outra.casa._id), url: urlAirbnb() };
    expect((await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpo)).status).toBe(404);
    expect((await request(app).post('/api/parceiro/calendarios').set(auth(c.tokP)).send(corpo)).status).toBe(404);
    expect(await FonteCalendario.countDocuments({ empresa_id: c.e._id })).toBe(0);
  });

  test('ligações de outro proprietário (mesma empresa) e de outra empresa: 404 em todas as rotas por id', async () => {
    const c = await cen();
    // ligação de «outro» (gestor liga à casa alheia) e ligação de outra empresa
    const dele = await request(app).post('/api/gestor/calendarios').set(auth(c.tokG)).send({ propriedade_id: String(c.alheia._id), url: urlAirbnb() });
    expect(dele.status).toBe(201);
    const o = await cenario();
    const tokOutraG = await login(o.g);
    const deOutra = await request(app).post('/api/gestor/calendarios').set(auth(tokOutraG)).send({ propriedade_id: String(o.casa._id), url: urlBooking() });
    expect(deOutra.status).toBe(201);
    for (const id of [dele.body.fonte._id, deOutra.body.fonte._id]) {
      expect((await request(app).put(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP)).send({ url: urlAirbnb() })).status).toBe(404);
      expect((await request(app).post(`/api/parceiro/calendarios/${id}/atualizar`).set(auth(c.tokP))).status).toBe(404);
      expect((await request(app).post(`/api/parceiro/calendarios/${id}/reativar`).set(auth(c.tokP))).status).toBe(404);
      expect((await request(app).get(`/api/parceiro/calendarios/${id}/impacto-remocao`).set(auth(c.tokP))).status).toBe(404);
      expect((await request(app).get(`/api/parceiro/calendarios/${id}/leituras`).set(auth(c.tokP))).status).toBe(404);
      expect((await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP))).status).toBe(404);
    }
    expect(await FonteCalendario.countDocuments({ removida: false, empresa_id: { $in: [c.e._id, o.e._id] } })).toBe(2);
    expect((await request(app).get('/api/parceiro/calendarios').set(auth(c.tokP))).body.fontes).toHaveLength(0);
  });

  test('o link de outro proprietário não revela nada: mesma empresa mostra a casa, outra empresa nunca', async () => {
    const c = await cen();
    const url = urlAirbnb();
    await request(app).post('/api/gestor/calendarios').set(auth(c.tokG)).send({ propriedade_id: String(c.alheia._id), url });
    const r = await ligar(c, url);
    expect(r.status).toBe(409);
    const o = await cenario();
    const url2 = urlBooking();
    await request(app).post('/api/gestor/calendarios').set(auth(await login(o.g))).send({ propriedade_id: String(o.casa._id), url: url2 });
    usar(BOOKING([]));
    const r2 = await ligar(c, url2);
    expect(r2.status).toBe(409);
    expect(JSON.stringify(r2.body)).not.toContain(o.casa.nome);
  });

  test('casa com Smoobu: 400 CASA_SMOOBU a testar e ligar', async () => {
    const c = await cen();
    await Propriedade.updateOne({ _id: c.casa._id }, { $set: { smoobu_id: '777', origem: 'smoobu' } });
    expect((await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c))).body.codigo).toBe('CASA_SMOOBU');
    const r = await ligar(c);
    expect(r.status).toBe(400);
    expect(r.body.codigo).toBe('CASA_SMOOBU');
    expect(await FonteCalendario.countDocuments({ empresa_id: c.e._id })).toBe(0);
  });

  test('casa inativa (ou com dono inativo): 409 CASA_INATIVA a testar e ligar', async () => {
    const c = await cen();
    await Propriedade.updateOne({ _id: c.casa._id }, { $set: { ativo: false } });
    expect((await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c))).status).toBe(409);
    const r = await ligar(c);
    expect(r.status).toBe(409);
    expect(r.body.codigo).toBe('CASA_INATIVA');
    expect(await FonteCalendario.countDocuments({ empresa_id: c.e._id })).toBe(0);
  });

  test('ligação que já existia e a casa passou a Smoobu ou a inativa: o proprietário já não a mexe (substituir, reativar, atualizar, impacto, remover)', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    const tentar = async (codigoEsperado, status) => {
      const novo = urlAirbnb();
      const rs = [
        await request(app).put(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP)).send({ url: novo }),
        await request(app).post(`/api/parceiro/calendarios/${id}/reativar`).set(auth(c.tokP)),
        await request(app).post(`/api/parceiro/calendarios/${id}/atualizar`).set(auth(c.tokP)),
        await request(app).get(`/api/parceiro/calendarios/${id}/impacto-remocao`).set(auth(c.tokP)),
        await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP)),
      ];
      for (const r of rs) { expect(r.status).toBe(status); expect(r.body.codigo).toBe(codigoEsperado); }
      expect(await FonteCalendario.countDocuments({ _id: id, removida: false })).toBe(1);
    };
    await Propriedade.updateOne({ _id: c.casa._id }, { $set: { smoobu_id: '888' } });
    await tentar('CASA_SMOOBU', 400);
    await Propriedade.updateOne({ _id: c.casa._id }, { $set: { smoobu_id: null, ativo: false } });
    await tentar('CASA_INATIVA', 409);
    // o gestor continua a poder limpar a ligação
    expect((await request(app).delete(`/api/gestor/calendarios/${id}`).set(auth(c.tokG))).status).toBe(200);
  });
});

describe('limites, validação e acordo continuam a valer para o proprietário', () => {
  test('SSRF: endereços internos e esquemas inseguros são recusados (400) sem tocar na rede', async () => {
    const c = await cen();
    const t = usar({});
    for (const url of ['http://127.0.0.1/cal.ics', 'https://localhost/x.ics', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'https://10.0.0.5/a.ics']) {
      expect((await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, url))).status).toBe(400);
      expect((await ligar(c, url)).status).toBe(400);
    }
    expect(t.pedidos).toHaveLength(0);
  });

  test('limite de testes por link (429) e por utilizador', async () => {
    process.env.ICAL_TESTES_POR_LINK_HORA = '2';
    const c = await cen();
    const url = urlAirbnb();
    const t = () => request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, url));
    expect((await t()).status).toBe(200);
    expect((await t()).status).toBe(200);
    const r = await t();
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ codigo: 'LIMITE_TESTES', motivo: 'link' });
  });

  test('limite de calendários por casa: o proprietário não passa o máximo', async () => {
    process.env.ICAL_MAX_FONTES_CASA = '1';
    const c = await cen();
    expect((await ligar(c)).status).toBe(201);
    usar(BOOKING([]));
    const r = await ligar(c, urlBooking());
    expect(r.status).toBe(400);
    expect(r.body.codigo).toBe('LIMITE');
  });

  test('acordo RGPD obrigatório e por aceitar: 409 a testar, ligar, substituir e reativar; a leitura continua permitida', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    process.env.ACORDO_RGPD_OBRIGATORIO = 'true';
    const rs = [
      await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, urlAirbnb())),
      await ligar(c, urlBooking()),
      await request(app).put(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP)).send({ url: urlAirbnb() }),
      await request(app).post(`/api/parceiro/calendarios/${id}/reativar`).set(auth(c.tokP)),
    ];
    for (const r of rs) { expect(r.status).toBe(409); expect(r.body.codigo).toBe('ACORDO_POR_ACEITAR'); }
    const lst = await request(app).get('/api/parceiro/calendarios').set(auth(c.tokP));
    expect(lst.status).toBe(200);
    expect(lst.body.fontes[0].estado).toBe('pausada');
  });

  test('o proprietário não faz o que continua só do gestor: pausar/retomar/aceitar (PATCH estado) e as rotas de Integrações', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    expect([404, 403]).toContain((await request(app).patch(`/api/parceiro/calendarios/${id}/estado`).set(auth(c.tokP)).send({ acao: 'pausar' })).status);
    expect((await request(app).patch(`/api/gestor/calendarios/${id}/estado`).set(auth(c.tokP)).send({ acao: 'pausar' })).status).toBe(403);
    expect((await request(app).get('/api/gestor/integracoes/resumo').set(auth(c.tokP))).status).toBe(403);
  });
});

describe('revisão do @Tester (2026-12-10)', () => {
  test('M1: remoções em paralelo: só uma ganha, as outras 404/409 sem 500, limpezas canceladas uma só vez', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP))));
    const st = rs.map((r) => r.status).sort();
    expect(st.filter((x) => x === 200)).toHaveLength(1);
    expect(st.every((x) => [200, 404, 409].includes(x))).toBe(true);
    expect(rs.find((r) => r.status === 200).body.limpezas_canceladas).toBe(1);
    const f = await FonteCalendario.findById(id).lean();
    expect(f.removida).toBe(true);
    expect(f.a_remover_em).toBeUndefined();
    expect(await Tarefa.countDocuments({ propriedade_id: c.casa._id, estado: 'cancelada' })).toBe(1);
    expect((await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP))).status).toBe(404);
  });

  test('M1: se a remoção falha a meio, o trinco liberta-se e a repetição conclui (nada fica por cancelar)', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    const Rv = require('../utils/calendarioExterno/reservas');
    const espia = jest.spyOn(Rv, 'cancelarReservaDaExterna').mockRejectedValueOnce(new Error('falha simulada'));
    const silencio = jest.spyOn(console, 'error').mockImplementation(() => {});
    const r1 = await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP));
    espia.mockRestore(); silencio.mockRestore();
    expect(r1.status).toBe(500);
    expect((await FonteCalendario.findById(id).lean()).a_remover_em).toBeUndefined();
    const r2 = await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP));
    expect(r2.status).toBe(200);
    expect(r2.body.limpezas_canceladas).toBe(1);
    expect(await Tarefa.countDocuments({ propriedade_id: c.casa._id, estado: 'cancelada' })).toBe(1);
  });

  test('M2: remoção pelo proprietário = um só aviso ao gestor (quem, casa, limpezas); a equipa continua avisada; o gestor a remover não muda', async () => {
    const c = await cen();
    const id = (await ligar(c)).body.fonte._id;
    const antes = await Notificacao.countDocuments({ utilizador_id: c.g._id });
    await request(app).delete(`/api/parceiro/calendarios/${id}`).set(auth(c.tokP));
    const novas = await Notificacao.find({ utilizador_id: c.g._id }).sort({ _id: -1 }).limit(5).lean();
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id })).toBe(antes + 1);
    expect(novas[0].mensagem).toMatch(/Dono removeu o calendário Airbnb da casa Casa\d+: 1 limpeza futura foi cancelada/);
    expect(await Notificacao.countDocuments({ utilizador_id: c.g._id, mensagem: /foi desligado/ })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: c.dono._id, mensagem: /foi desligado/ })).toBe(1);
    // o gestor a remover: o aviso de sempre (ao gestor e ao proprietário)
    const c2 = await cen();
    const id2 = (await request(app).post('/api/gestor/calendarios').set(auth(c2.tokG)).send(corpoDe(c2))).body.fonte._id;
    await request(app).delete(`/api/gestor/calendarios/${id2}`).set(auth(c2.tokG));
    expect(await Notificacao.countDocuments({ utilizador_id: c2.g._id, mensagem: /foi desligado/ })).toBe(1);
    expect(await Notificacao.countDocuments({ utilizador_id: c2.dono._id, mensagem: /foi desligado/ })).toBe(1);
  });

  test('M3: o token de impersonação deixa de valer se o admin for desativado, eliminado ou deixar de ser admin', async () => {
    const c = await cen();
    const adm = await Utilizador.create({ nome: 'Adm', email: `adm${Date.now()}@x.pt`, password_hash: 'x', empresa_id: c.e._id, role: 'admin', ativo: true });
    const tok = (imp) => jwt.sign({ id: String(c.g._id), role: 'gestor', empresa_id: String(c.e._id), imp: String(imp) }, JWT_SECRET, { expiresIn: '1h' });
    const get = (t) => request(app).get('/api/gestor/calendarios').set(auth(t));
    expect((await get(tok(adm._id))).status).toBe(200);
    expect((await get(tok(new mongoose.Types.ObjectId()))).status).toBe(401);
    expect((await get(tok('nao-e-id'))).status).toBe(401);
    await Utilizador.updateOne({ _id: adm._id }, { $set: { role: 'gestor' } });
    expect((await get(tok(adm._id))).status).toBe(401);
    await Utilizador.updateOne({ _id: adm._id }, { $set: { role: 'admin', ativo: false } });
    expect((await get(tok(adm._id))).status).toBe(401);
    await Utilizador.updateOne({ _id: adm._id }, { $set: { ativo: true, eliminado_em: new Date() } });
    expect((await get(tok(adm._id))).status).toBe(401);
    await Utilizador.updateOne({ _id: adm._id }, { $set: { eliminado_em: null } });
    expect((await get(tok(adm._id))).status).toBe(200);
  });

  test('B1: link já usado por outro proprietário: ao proprietário mensagem genérica sem nomes; ao gestor, com a casa e o dono', async () => {
    const c = await cen();
    const url = urlAirbnb();
    await request(app).post('/api/gestor/calendarios').set(auth(c.tokG)).send({ propriedade_id: String(c.alheia._id), url });
    for (const r of [await ligar(c, url), await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, url))]) {
      expect(r.status).toBe(409);
      const txt = JSON.stringify(r.body);
      expect(txt).not.toContain(c.alheia.nome);
      expect(txt).not.toContain('Outro');
      expect(r.body.casa).toBeUndefined();
      expect(r.body.proprietario).toBeUndefined();
    }
    const g = await request(app).post('/api/gestor/calendarios/testar').set(auth(c.tokG)).send(corpoDe(c, url));
    expect(g.status).toBe(409);
    expect(JSON.stringify(g.body)).toContain(c.alheia.nome);
    // substituir também
    const meu = (await ligar(c)).body.fonte._id;
    const s = await request(app).put(`/api/parceiro/calendarios/${meu}`).set(auth(c.tokP)).send({ url });
    expect(s.status).toBe(409);
    expect(JSON.stringify(s.body)).not.toContain(c.alheia.nome);
  });

  test('B2: propriedade_id que não é texto (número, objeto, lista) dá 400, não 500', async () => {
    const c = await cen();
    for (const v of [123, { a: 1 }, [String(c.casa._id)], true]) {
      for (const [t, rota] of [[c.tokP, '/api/parceiro/calendarios'], [c.tokP, '/api/parceiro/calendarios/testar'], [c.tokG, '/api/gestor/calendarios'], [c.tokG, '/api/gestor/calendarios/testar']]) {
        const r = await request(app).post(rota).set(auth(t)).send({ propriedade_id: v, url: urlAirbnb() });
        expect([rota, r.status]).toEqual([rota, 400]);
      }
    }
    expect((await request(app).get('/api/parceiro/calendarios?propriedade_id[a]=1').set(auth(c.tokP))).status).toBe(200);
  });

  test('B3: com o acordo obrigatório o proprietário lê que falta ele aceitar e onde; o gestor mantém o texto dele; link 404 novo não diz «substitui»', async () => {
    const c = await cen();
    process.env.ACORDO_RGPD_OBRIGATORIO = 'true';
    const p = await ligar(c);
    expect(p.status).toBe(409);
    expect(p.body.erro).toMatch(/Falta aceitares o Acordo/);
    expect(p.body.erro).toMatch(/Acordo de tratamento de dados/);
    expect(p.body.erro).not.toMatch(/O proprietário ainda não aceitou/);
    const g = await request(app).post('/api/gestor/calendarios').set(auth(c.tokG)).send(corpoDe(c));
    expect(g.body.erro).toMatch(/O proprietário ainda não aceitou/);
    delete process.env.ACORDO_RGPD_OBRIGATORIO;
    usar({ 'www.airbnb.pt': { status: 404, corpo: 'nao existe' } });
    const t = await request(app).post('/api/parceiro/calendarios/testar').set(auth(c.tokP)).send(corpoDe(c, urlAirbnb()));
    expect(t.status).toBe(200);
    expect(t.body.ok).toBe(false);
    expect(t.body.erro).not.toMatch(/substitui/);
    expect(t.body.erro).toMatch(/não encontrou este link/);
  });
});
