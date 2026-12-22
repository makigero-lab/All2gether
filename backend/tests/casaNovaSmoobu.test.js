/**
 * Casa desconhecida do Smoobu: importação automática com aviso (webhook e sincronização).
 * A API do Smoobu é simulada (`global.fetch`); nada chama o Smoobu real.
 *
 * Cobre: importação e aviso único; eventos em paralelo; ids inventados (memória, teto, aviso limitado);
 * confirmação da reserva no webhook; falhas (API em baixo, sem chave, chave ilegível) com aviso e
 * WebhookLog com empresa; recuperação pela sincronização; escolha da empresa (única, ambígua, nenhuma);
 * casa inativa; cancelamentos/mensagens/bloqueios; iCal; sincronização em massa (uma consulta por casa);
 * índice único; o caminho das casas que já existem não consulta a API.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../utils/geocoding', () => ({
  obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }),
}));

const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Utilizador = require('../models/Utilizador');
const WebhookLog = require('../models/WebhookLog');
const Notificacao = require('../models/Notificacao');
const FonteCalendario = require('../models/FonteCalendario');
const { processarWebhookSmoobu, sincronizarReservas, importarPropriedades } = require('../controllers/smoobuController');
const { retomarWebhooksPresos } = require('../jobs/sincronizacaoSmoobu');
const casaNova = require('../utils/casaNovaSmoobu');

let mongod, empresa, admin, gestor;
const fetchOriginal = global.fetch;

// ---- API do Smoobu simulada ----
let apts; // id -> corpo do apartamento (ausente = 404)
let reservas; // id -> corpo da reserva (ausente = 404)
let listaReservas; // reservas devolvidas por /api/reservations (sincronização)
let modo; // 'ok' | '503' | '401'
let chamadas;
const resposta = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const contar = (re) => chamadas.filter((u) => re.test(u)).length;
// Formato documentado do Smoobu: a lista só traz id e nome; o detalhe não traz id nem nome (traz type.name).
const paraDetalhe = (a) => {
  const { id, name, ...resto } = a;
  return { ...resto, type: { id: 1, name: `Tipo ${id}` }, timeZone: 'Europe/Lisbon', currency: 'EUR' };
};
const paraLista = (a) => ({ id: a.id, name: a.name });
const instalarFetch = () => {
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = String(url);
    chamadas.push(u);
    const chave = (init.headers && (init.headers['Api-Key'] || init.headers['X-API-Key'])) || '';
    if (modo === '503') return resposta(503, { erro: 'indisponivel' });
    if (modo === '401') return resposta(401, { erro: 'chave' });
    if (modo === 'detalhe503' && /\/api\/apartments\/\d+/.test(u)) return resposta(503, {});
    let m = /\/api\/apartments\/(\d+)/.exec(u);
    if (m) {
      const a = typeof apts[m[1]] === 'function' ? apts[m[1]](chave) : apts[m[1]];
      return a ? resposta(200, paraDetalhe(a)) : resposta(404, { erro: 'nao existe' });
    }
    m = /\/api\/reservations\/(\d+)/.exec(u);
    if (m) return reservas[m[1]] ? resposta(200, reservas[m[1]]) : resposta(404, {});
    if (/\/api\/reservations\?/.test(u)) return resposta(200, { bookings: listaReservas, page_count: 1 });
    if (/\/api\/apartments$/.test(u)) {
      const todas = Object.values(apts).map((a) => (typeof a === 'function' ? a(chave) : a)).filter(Boolean);
      return resposta(200, { apartments: todas.map(paraLista) });
    }
    return resposta(404, {});
  });
};

const apt = (id, extra = {}) => ({
  id: Number(id),
  name: `Casa Nova ${id}`,
  location: { street: 'Rua das Flores 10', zip: '1000-100', city: 'Lisboa' },
  rooms: { maxOccupancy: 6, bedrooms: 3 },
  ...extra,
});
const reservaApi = (id, aptId, extra = {}) => ({
  id: Number(id),
  type: 'reservation',
  arrival: '2031-09-10',
  departure: '2031-09-14',
  apartment: { id: Number(aptId), name: `Casa Nova ${aptId}` },
  'guest-name': 'Hospede Teste',
  adults: 2,
  children: 0,
  'is-blocked-booking': false,
  ...extra,
});
const evento = (id, aptId, action = 'newReservation') => ({ action, user: 1, data: reservaApi(id, aptId) });
const regista = (id, aptId, extra) => {
  reservas[id] = reservaApi(id, aptId, extra);
};

// Webhook em modo aberto: sem empresa identificada (como em produção hoje). `autenticado`: chegou com chave válida.
const receber = async (payload, { empresaId = null, restrita = null, autenticado = false } = {}) => {
  const log = await WebhookLog.create({ payload, status: 'recebido', empresa_id: empresaId || undefined, autenticado });
  await processarWebhookSmoobu(payload, log._id, empresaId, restrita, { autenticado });
  return WebhookLog.findById(log._id).lean();
};
// A retoma de webhooks presos (cron de 15 em 15 min), passado o tempo: a memória e o teto da hora já expiraram.
const retomar = async () => {
  casaNova.reiniciarParaTestes({ intervaloListaMs: 20 }); // passou o tempo: a lista e o teto da hora já expiraram
  await WebhookLog.collection.updateMany({ status: 'recebido' }, { $set: { updatedAt: new Date(Date.now() - 3600e3) } });
  return retomarWebhooksPresos({ limite: 500 });
};
const logDe = (id) => WebhookLog.findById(id).lean();
const sincronizar = async (lista, emp = empresa) => {
  listaReservas = lista;
  const out = { status: null, body: null };
  await sincronizarReservas(
    { user: { empresa_id: emp._id }, reconciliacao: true, pausaMs: 0 },
    { status: (c) => ({ json: (b) => { out.status = c; out.body = b; } }) }
  );
  return out;
};
const casasDe = (id) => Propriedade.find({ smoobu_id: String(id) });
const tarefasDe = (id) => Tarefa.find({ smoobu_reserva_id: String(id) });
const avisosDe = (user, re) => Notificacao.find({ utilizador_id: user._id, mensagem: re });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Propriedade.init();
  await Notificacao.init();
  await Tarefa.init();
});

afterAll(async () => {
  global.fetch = fetchOriginal;
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  delete process.env.SMOOBU_API_KEY;
  apts = {};
  reservas = {};
  listaReservas = [];
  chamadas = [];
  modo = 'ok';
  casaNova.reiniciarParaTestes({ intervaloListaMs: 20 });
  await Promise.all([Empresa, Propriedade, Tarefa, Utilizador, WebhookLog, Notificacao, FonteCalendario].map((m) => m.deleteMany({})));
  empresa = await Empresa.create({ nome: 'Empresa A', integracoes: { smoobu: { api_key: 'chave-a', ativo: true } } });
  admin = await Utilizador.create({ nome: 'Admin', email: 'admin@a.pt', password_hash: 'x', empresa_id: empresa._id, role: 'admin', ativo: true });
  gestor = await Utilizador.create({ nome: 'Gestor', email: 'gestor@a.pt', password_hash: 'x', empresa_id: empresa._id, role: 'gestor', ativo: true });
  await Utilizador.create({ nome: 'Ana', email: 'ana@a.pt', password_hash: 'x', empresa_id: empresa._id, role: 'staff', ativo: true, dias_folga: [] });
  instalarFetch();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('importação automática (webhook, sem empresa identificada)', () => {
  test('casa desconhecida: vai buscar à API, cria com as regras de importarPropriedades, cria a limpeza e avisa uma vez', async () => {
    apts['700'] = apt(700);
    regista(9001, 700);
    const log = await receber(evento(9001, 700));

    const casas = await casasDe(700);
    expect(casas).toHaveLength(1);
    const c = casas[0];
    expect(String(c.empresa_id)).toBe(String(empresa._id));
    expect(c).toMatchObject({ nome: 'Casa Nova 700', morada: 'Rua das Flores 10, 1000-100, Lisboa', tempo_limpeza_minutos: 45, capacidade_hospedes: 6, tipologia: 3, staff_necessario: 2 });
    expect(c.coordenadas.lat).toBeCloseTo(38.7223);
    expect(await tarefasDe(9001)).toHaveLength(1);
    expect(log.status).toBe('processado');
    expect(String(log.empresa_id)).toBe(String(empresa._id));

    for (const u of [admin, gestor]) {
      const av = await avisosDe(u, /^Casa nova importada do Smoobu: Casa Nova 700\. Confirma o tempo de limpeza \(45 min por omissão\) e a morada\./);
      expect(av).toHaveLength(1);
      expect(av[0].url).toBe('/gestor/propriedades');
    }
    expect(await Notificacao.countDocuments({})).toBe(2);
  });

  test('segundo evento da mesma casa: sem nova consulta ao apartamento e sem novo aviso', async () => {
    apts['700'] = apt(700);
    regista(9001, 700);
    regista(9002, 700);
    await receber(evento(9001, 700));
    expect(contar(/apartments\/700/)).toBe(1);
    await receber(evento(9002, 700));
    await receber(evento(9002, 700, 'updateReservation'));
    expect(contar(/apartments\/700/)).toBe(1);
    expect(await casasDe(700)).toHaveLength(1);
    expect(await tarefasDe(9002)).toHaveLength(1);
    expect(await Notificacao.countDocuments({})).toBe(2);
  });

  test('rajada: casa nova com 25 reservas (+5 repetidas), 30 eventos em paralelo sem chave: 25 de 25 limpezas, 2 chamadas', async () => {
    apts['701'] = apt(701);
    const evs = [];
    for (let i = 0; i < 25; i++) {
      const extra = { arrival: `2031-09-${String(1 + i).padStart(2, '0')}`, departure: `2031-09-${String(2 + i > 28 ? 28 : 2 + i).padStart(2, '0')}` };
      regista(9100 + i, 701, extra);
      evs.push({ action: 'newReservation', user: 1, data: reservaApi(9100 + i, 701, extra) });
    }
    for (let i = 0; i < 5; i++) evs.push(evs[i]);
    const logs = await Promise.all(evs.map((e) => receber(e)));
    expect(await casasDe(701)).toHaveLength(1);
    for (let i = 0; i < 25; i++) expect(await tarefasDe(9100 + i)).toHaveLength(1);
    expect(logs.every((l) => l.status === 'processado')).toBe(true);
    expect(contar(/apartments\/701/)).toBe(1); // a casa confirma-se uma só vez
    expect(contar(/reservations\/\d+/)).toBe(1);
    expect(await Notificacao.countDocuments({})).toBe(2);
  });

  test('rajada com chave válida (autenticado): uma lista e um detalhe, sem confirmar reservas', async () => {
    apts['702'] = apt(702);
    for (let i = 0; i < 12; i++) regista(9300 + i, 702);
    const logs = await Promise.all([...Array(12).keys()].map((i) => receber(evento(9300 + i, 702), { autenticado: true })));
    expect(logs.every((l) => l.status === 'processado' && String(l.empresa_id) === String(empresa._id))).toBe(true);
    expect(await Tarefa.countDocuments({})).toBe(12);
    expect(chamadas).toHaveLength(2); // uma lista (nome e pertença) e um detalhe (morada, capacidade, quartos)
  });

  test.each([true, false])('evento recebido sem empresa e processado já com a casa criada: o registo fica com a empresa (autenticado: %s)', async (autenticado) => {
    apts['702'] = apt(702);
    regista(9300, 702);
    regista(9301, 702);
    await receber(evento(9300, 702), { autenticado });
    const log = await receber(evento(9301, 702), { autenticado }); // empresaId null: na receção a casa ainda não existia
    expect(log.status).toBe('processado');
    expect(String(log.empresa_id)).toBe(String(empresa._id));
    expect(await tarefasDe(9301)).toHaveLength(1);
    // Evento repetido e alteração da mesma reserva, também recebidos sem empresa.
    for (const acao of ['newReservation', 'updateReservation']) {
      const l = await receber(evento(9301, 702, acao), { autenticado });
      expect(l.status).toBe('processado');
      expect(String(l.empresa_id)).toBe(String(empresa._id));
    }
    expect(await tarefasDe(9301)).toHaveLength(1);
  });

  test('se a primeira reserva não se confirmar, a seguinte confirma e cria a casa', async () => {
    apts['703'] = apt(703);
    regista(9400, 703); // real
    const [, real] = await Promise.all([receber(evento(9399, 703)), receber(evento(9400, 703))]);
    expect(await casasDe(703)).toHaveLength(1);
    expect(await tarefasDe(9400)).toHaveLength(1);
    expect(real.status).toBe('processado');
  });

  test('índice único: o mesmo smoobu_id na mesma empresa não se repete (outra empresa e casas manuais podem)', async () => {
    await Propriedade.create({ nome: 'A', empresa_id: empresa._id, smoobu_id: '5' });
    await expect(Propriedade.create({ nome: 'A2', empresa_id: empresa._id, smoobu_id: '5' })).rejects.toMatchObject({ code: 11000 });
    const outra = await Empresa.create({ nome: 'B' });
    await Propriedade.create({ nome: 'B', empresa_id: outra._id, smoobu_id: '5' });
    await Propriedade.create({ nome: 'M1', empresa_id: empresa._id });
    await Propriedade.create({ nome: 'M2', empresa_id: empresa._id });
    await Propriedade.create({ nome: 'M3', empresa_id: empresa._id, smoobu_id: null });
  });

  test('casa que já existe: o caminho não consulta o Smoobu nem avisa', async () => {
    await Propriedade.create({ nome: 'Casa Velha', empresa_id: empresa._id, smoobu_id: '555', ativo: true });
    const log = await receber(evento(9200, 555));
    expect(log.status).toBe('processado');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Notificacao.countDocuments({})).toBe(0);
    expect(await tarefasDe(9200)).toHaveLength(1);
  });
});

describe('segurança: ids inventados no webhook aberto', () => {
  test('id que não está na lista do Smoobu (sem chave): fecha logo em erro, sem empresa, sem retoma; nada mais é consultado', async () => {
    apts['100'] = apt(100); // há outras casas reais na conta
    const log = await receber(evento(9300, 999));
    expect(await casasDe(999)).toHaveLength(0);
    expect(await tarefasDe(9300)).toHaveLength(0);
    expect(log.status).toBe('erro');
    expect(log.empresa_id).toBeFalsy(); // um id inventado não enche /gestor/webhooks
    expect(log.erro_msg).toMatch(/não tem a casa 999/);
    expect(contar(/apartments$/)).toBe(1); // só a lista
    expect(contar(/apartments\/\d+/)).toBe(0);
    expect(await avisosDe(admin, /o Smoobu não reconhece essa casa/)).toHaveLength(1);
    expect((await retomar()).retomados).toBe(0);
    // repetir: não gera novo aviso
    await receber(evento(9301, 999));
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBe(1);
  });

  test('o mesmo id com chave válida: o erro é visível ao gestor (casa real que o Smoobu não devolve)', async () => {
    const log = await receber(evento(9310, 998), { autenticado: true });
    expect(log.status).toBe('erro');
    expect(String(log.empresa_id)).toBe(String(empresa._id));
  });

  test('120 eventos falsos: só a lista (no máximo uma por intervalo), nenhum erro visível ao dono e no máximo 1 aviso por pessoa; tudo se fecha sozinho', async () => {
    const t0 = Date.now();
    for (let i = 0; i < 120; i++) await receber(evento(9700 + i, 660000 + i));
    // só listas (nunca detalhe nem reserva), no máximo uma por intervalo mínimo (aqui 20 ms; em produção 60 s)
    expect(chamadas.every((u) => /\/api\/apartments$/.test(u))).toBe(true);
    expect(chamadas.length).toBeLessThanOrEqual(2 + Math.ceil((Date.now() - t0) / 20));
    expect(await Propriedade.countDocuments({})).toBe(0);
    expect(await Tarefa.countDocuments({})).toBe(0);
    expect(await WebhookLog.countDocuments({ empresa_id: empresa._id })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBeLessThanOrEqual(1);
    // retoma: os que o teto deixou de fora são consultados depois (e nunca se perdem em silêncio)
    for (let i = 0; i < 8; i++) await retomar(); // 20 consultas por hora simulada
    expect(await WebhookLog.countDocuments({ status: 'recebido' })).toBe(0);
    expect(await WebhookLog.countDocuments({ empresa_id: empresa._id })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBeLessThanOrEqual(1);
  });

  test('o teto só protege casas reais ainda não importadas: o que sobra fica retido, conta tentativas e fecha-se depois da retoma', async () => {
    const n = casaNova.TETO_CHAMADAS_HORA / 2 + 4; // cada casa gasta 2 chamadas (detalhe e reserva)
    for (let i = 0; i < n; i++) {
      apts[String(500 + i)] = apt(500 + i);
      regista(9100 + i, 500 + i);
    }
    const logs = [];
    for (let i = 0; i < n; i++) logs.push(await receber(evento(9100 + i, 500 + i)));
    const retidos = logs.filter((l) => l.status === 'recebido');
    expect(retidos).toHaveLength(4);
    expect(retidos.every((l) => l.tentativas === 1 && l.retido_sem_chave === true && String(l.empresa_id) === String(empresa._id))).toBe(true);
    // com chave, o teto não existe
    apts['599'] = apt(599);
    regista(9199, 599);
    expect((await receber(evento(9199, 599), { autenticado: true })).status).toBe('processado');
    await retomar();
    for (let i = 0; i < n; i++) expect(await tarefasDe(9100 + i)).toHaveLength(1);
  });

  test('estranho adivinha um id que ainda não existe: sem memória que o envenene, a casa real que nasce depois cria-se', async () => {
    await receber(evento(9001, 4242)); // não está na lista: erro
    apts['4242'] = apt(4242);
    regista(9002, 4242);
    await new Promise((r) => setTimeout(r, 400)); // passou o intervalo mínimo entre listas
    const semChave = await receber(evento(9002, 4242));
    expect(semChave.status).toBe('processado');
    expect(await casasDe(4242)).toHaveLength(1);
  });

  test('id que não é numérico não chega à API', async () => {
    const log = await receber({ action: 'newReservation', data: { ...reservaApi(9500, 1), apartment: { id: '../../x' } } });
    expect(log.status).toBe('erro');
    expect(log.empresa_id).toBeFalsy();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Propriedade.countDocuments({})).toBe(0);
  });

  test('casa real no Smoobu mas reserva que não existe (sem chave): nada se cria, tenta de novo e no fim há aviso', async () => {
    apts['602'] = apt(602);
    const log = await receber(evento(9600, 602));
    expect(await casasDe(602)).toHaveLength(0);
    expect(log.status).toBe('recebido');
    expect(log.erro_msg).toMatch(/Tentativa 1 de 5.*ainda não existe no Smoobu/);
    expect(log.empresa_id).toBeFalsy();
    for (let i = 0; i < casaNova.MAX_TENTATIVAS; i++) await retomar();
    const fim = await logDe(log._id);
    expect(fim.status).toBe('erro');
    expect(fim.empresa_id).toBeFalsy();
    expect(await casasDe(602)).toHaveLength(0);
    expect(await avisosDe(admin, /não foi possível confirmar a reserva no Smoobu/)).toHaveLength(1);
  });

  test('reserva que o Smoobu só mostra depois (404 e depois existe): a nova tentativa cria a casa e a limpeza', async () => {
    apts['603'] = apt(603);
    const log = await receber(evento(9610, 603));
    expect(log.status).toBe('recebido');
    regista(9610, 603);
    await retomar();
    expect((await logDe(log._id)).status).toBe('processado');
    expect(await tarefasDe(9610)).toHaveLength(1);
    expect(await Notificacao.countDocuments({ mensagem: /Casa nova importada/ })).toBe(2);
  });

  test('reserva de outra casa: não importa; cancelada ou bloqueada: processada sem erro e sem importar', async () => {
    apts['703b'] = undefined;
    apts['704'] = apt(704);
    regista(9620, 1234); // pertence a outra casa
    regista(9621, 704, { type: 'cancellation' });
    regista(9622, 704, { 'is-blocked-booking': true });
    const outra = await receber(evento(9620, 704));
    expect(outra.status).toBe('recebido'); // não confirma: tentativas e, no fim, aviso
    for (const id of [9621, 9622]) {
      const log = await receber(evento(id, 704));
      expect(log.status).toBe('processado');
      expect(log.erro_msg).toMatch(/não precisa de limpeza/);
    }
    expect(await casasDe(704)).toHaveLength(0);
    expect(await Notificacao.countDocuments({})).toBe(0);
  });

  test('cancelamentos, bloqueios e mensagens de casa desconhecida não consultam nem importam nada', async () => {
    const cancel = await receber(evento(9700, 705, 'cancelReservation'));
    const bloqueio = await receber({ action: 'newReservation', data: { ...reservaApi(9701, 705), 'is-blocked-booking': true } });
    const msg = await receber({ action: 'newMessage', data: { id: 1, message: { text: 'ola' }, apartment: { id: 705 } } });
    expect([cancel.status, bloqueio.status, msg.status]).toEqual(['processado', 'processado', 'processado']);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Propriedade.countDocuments({})).toBe(0);
  });
});

describe('falhas: tentar de novo sozinho; no fim, um aviso por empresa e causa', () => {
  const quatroCasas = async () => {
    for (let i = 0; i < 4; i++) {
      apts[String(710 + i)] = apt(710 + i);
      regista(9800 + i, 710 + i);
    }
  };

  test('API em baixo, 4 casas: fica por tentar (log com empresa); recupera sozinha quando a API volta', async () => {
    await quatroCasas();
    modo = '503';
    const logs = [];
    for (let i = 0; i < 4; i++) logs.push(await receber(evento(9800 + i, 710 + i), { autenticado: true }));
    for (const l of logs) {
      expect(l.status).toBe('recebido');
      expect(String(l.empresa_id)).toBe(String(empresa._id));
      expect(l.tentativas).toBe(1);
    }
    expect(await Notificacao.countDocuments({})).toBe(0); // ainda a tentar
    modo = 'ok';
    await retomar();
    for (let i = 0; i < 4; i++) {
      expect(await casasDe(710 + i)).toHaveLength(1);
      expect(await tarefasDe(9800 + i)).toHaveLength(1);
    }
    expect((await logDe(logs[0]._id)).status).toBe('processado');
  });

  test('API sempre em baixo, 4 casas: esgotadas as tentativas, log em erro e UM aviso por pessoa (não um por casa), texto por papel', async () => {
    await quatroCasas();
    modo = '503';
    const logs = [];
    for (let i = 0; i < 4; i++) logs.push(await receber(evento(9800 + i, 710 + i), { autenticado: true }));
    for (let i = 0; i < casaNova.MAX_TENTATIVAS; i++) await retomar();
    for (const l of logs) {
      const f = await logDe(l._id);
      expect(f.status).toBe('erro');
      expect(String(f.empresa_id)).toBe(String(empresa._id));
      expect(f.payload_minimo).toBe(true);
    }
    expect(await tarefasDe(9800)).toHaveLength(0);
    const doAdmin = await Notificacao.find({ utilizador_id: admin._id });
    const doGestor = await Notificacao.find({ utilizador_id: gestor._id });
    expect(doAdmin).toHaveLength(1);
    expect(doGestor).toHaveLength(1);
    expect(doAdmin[0].mensagem).toMatch(/\(limpeza a 14\/09\) da casa n\.º 71\d/);
    expect(doAdmin[0].mensagem).toMatch(/Configurações, Integrações e rotinas, «Importar propriedades» e depois «Sincronizar Limpezas»/);
    expect(doAdmin[0].url).toBe('/gestor/configuracoes/integracoes');
    expect(doGestor[0].mensagem).toMatch(/Pede ao administrador/);
    expect(doGestor[0].url).toBe('/gestor/webhooks');
    // e a sincronização recupera tudo
    modo = 'ok';
    const out = await sincronizar([9800, 9801, 9802, 9803].map((r, i) => reservaApi(r, 710 + i)));
    expect(out.body.criadas).toBe(4);
  });

  test('chave recusada ou ilegível, 4 casas: aviso imediato, um por pessoa; continua a tentar', async () => {
    await quatroCasas();
    await Empresa.collection.updateOne({ _id: empresa._id }, { $set: { 'integracoes.smoobu.api_key': 'v1:k1:aaaa:bbbb:cccc' } });
    const logs = [];
    for (let i = 0; i < 4; i++) logs.push(await receber(evento(9800 + i, 710 + i), { autenticado: true }));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(logs.every((l) => l.status === 'recebido' && /não consegue ler a chave/.test(l.erro_msg))).toBe(true);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBe(1);
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(1);
    expect((await Notificacao.findOne({ utilizador_id: admin._id })).mensagem).toMatch(/a chave do Smoobu falta, foi recusada ou não se consegue ler/);
  });

  test('401 do Smoobu: aviso da chave e recuperação quando a chave é corrigida', async () => {
    apts['720'] = apt(720);
    regista(9810, 720);
    modo = '401';
    const log = await receber(evento(9810, 720), { autenticado: true });
    expect(log.status).toBe('recebido');
    expect(await avisosDe(admin, /a chave do Smoobu falta, foi recusada/)).toHaveLength(1);
    modo = 'ok';
    await retomar();
    expect(await tarefasDe(9810)).toHaveLength(1);
  });

  test('sem chave nenhuma na empresa: não consulta, avisa e fica por tentar', async () => {
    await Empresa.updateOne({ _id: empresa._id }, { $set: { 'integracoes.smoobu.api_key': '' } });
    const log = await receber(evento(9820, 712), { autenticado: true });
    expect(log.status).toBe('recebido');
    expect(String(log.empresa_id)).toBe(String(empresa._id));
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('a casa é criada mas a limpeza falha (BD): o webhook é retomado e a limpeza nasce; sem duplicar a casa', async () => {
    apts['730'] = apt(730);
    regista(9830, 730);
    const orig = Tarefa.create.bind(Tarefa);
    let n = 0;
    jest.spyOn(Tarefa, 'create').mockImplementation((...a) => (n++ === 0 ? Promise.reject(new Error('BD caiu')) : orig(...a)));
    const log = await receber(evento(9830, 730), { autenticado: true });
    expect(log.status).toBe('recebido');
    await retomar();
    expect((await logDe(log._id)).status).toBe('processado');
    expect(await casasDe(730)).toHaveLength(1);
    expect(await tarefasDe(9830)).toHaveLength(1);
  });

  test('a criação da casa falha uma vez (BD): retomado e criado', async () => {
    apts['731'] = apt(731);
    regista(9831, 731);
    const orig = Propriedade.create.bind(Propriedade);
    let n = 0;
    jest.spyOn(Propriedade, 'create').mockImplementation((...a) => (n++ === 0 ? Promise.reject(new Error('BD caiu')) : orig(...a)));
    const log = await receber(evento(9831, 731), { autenticado: true });
    expect(log.status).toBe('recebido');
    await retomar();
    expect(await tarefasDe(9831)).toHaveLength(1);
  });

  test('o erro grava empresa_id mesmo com o webhook autenticado por uma empresa (restrita)', async () => {
    modo = '503';
    const log = await receber(evento(9840, 732), { empresaId: empresa._id, restrita: empresa._id, autenticado: true });
    expect(String(log.empresa_id)).toBe(String(empresa._id));
  });
});

describe('reserva existente mudada no Smoobu para uma casa que a app não conhece', () => {
  test('importa a casa nova e passa a limpeza para lá; entre casas conhecidas nada muda', async () => {
    const antiga = await Propriedade.create({ nome: 'Antiga', empresa_id: empresa._id, smoobu_id: '740', morada: 'Rua X', ativo: true });
    const conhecida = await Propriedade.create({ nome: 'Conhecida', empresa_id: empresa._id, smoobu_id: '742', morada: 'Rua Y', ativo: true });
    apts['741'] = apt(741);
    regista(9900, 740);
    await receber(evento(9900, 740));
    expect(String((await tarefasDe(9900))[0].propriedade_id)).toBe(String(antiga._id));
    // para uma casa conhecida
    regista(9900, 742);
    await receber(evento(9900, 742, 'updateReservation'));
    expect(String((await tarefasDe(9900))[0].propriedade_id)).toBe(String(conhecida._id));
    expect(chamadas).toHaveLength(0);
    // para uma casa desconhecida
    regista(9900, 741);
    const log = await receber(evento(9900, 741, 'updateReservation'));
    expect(log.status).toBe('processado');
    const t = await tarefasDe(9900);
    expect(t).toHaveLength(1);
    const nova = (await casasDe(741))[0];
    expect(String(t[0].propriedade_id)).toBe(String(nova._id));
    expect(await avisosDe(admin, /Casa nova importada do Smoobu: Casa Nova 741/)).toHaveLength(1);
  });

  test('se a casa nova não se consegue importar: a limpeza fica na casa antiga, o webhook é retomado e, no fim, há aviso', async () => {
    const antiga = await Propriedade.create({ nome: 'Antiga', empresa_id: empresa._id, smoobu_id: '750', morada: 'Rua X', ativo: true });
    regista(9910, 750);
    await receber(evento(9910, 750));
    modo = '503';
    const log = await receber(evento(9910, 751, 'updateReservation'), { autenticado: true });
    expect(log.status).toBe('recebido');
    expect(String((await tarefasDe(9910))[0].propriedade_id)).toBe(String(antiga._id));
    for (let i = 0; i < casaNova.MAX_TENTATIVAS; i++) await retomar();
    expect((await logDe(log._id)).status).toBe('erro');
    expect(await avisosDe(admin, /da casa n\.º 751/)).toHaveLength(1);
  });
});

describe('que empresa recebe a casa', () => {
  test('várias empresas ativas: só a que o Smoobu reconhece com a sua chave recebe a casa', async () => {
    const b = await Empresa.create({ nome: 'Empresa B', integracoes: { smoobu: { api_key: 'chave-b', ativo: true } } });
    await Utilizador.create({ nome: 'AdminB', email: 'admin@b.pt', password_hash: 'x', empresa_id: b._id, role: 'admin', ativo: true });
    apts['740'] = (chave) => (chave === 'chave-b' ? apt(740) : null);
    regista(9900, 740);
    const log = await receber(evento(9900, 740));
    const casas = await casasDe(740);
    expect(casas).toHaveLength(1);
    expect(String(casas[0].empresa_id)).toBe(String(b._id));
    expect(String(log.empresa_id)).toBe(String(b._id));
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBe(0);
  });

  test('várias empresas reconhecem a casa (mesma chave de recurso): ambígua, não cria e avisa as duas', async () => {
    process.env.SMOOBU_API_KEY = 'chave-env';
    await Empresa.updateOne({ _id: empresa._id }, { $set: { 'integracoes.smoobu.api_key': '' } });
    const b = await Empresa.create({ nome: 'Empresa B', integracoes: { smoobu: { api_key: '', ativo: true } } });
    const adminB = await Utilizador.create({ nome: 'AdminB', email: 'admin@b.pt', password_hash: 'x', empresa_id: b._id, role: 'admin', ativo: true });
    apts['741'] = apt(741);
    regista(9910, 741);
    const log = await receber(evento(9910, 741));
    expect(await casasDe(741)).toHaveLength(0);
    expect(log.status).toBe('erro');
    expect(log.empresa_id).toBeFalsy();
    expect(await avisosDe(admin, /da casa n\.º 741/)).toHaveLength(1);
    expect(await avisosDe(adminB, /da casa n\.º 741/)).toHaveLength(1);
  });

  test('nenhuma empresa com a integração ativa: não cria nem consulta', async () => {
    await Empresa.updateOne({ _id: empresa._id }, { $set: { 'integracoes.smoobu.ativo': false } });
    const log = await receber(evento(9920, 742));
    expect(log.status).toBe('erro');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Propriedade.countDocuments({})).toBe(0);
  });
});

describe('casas que já existem', () => {
  test('inativa: continua inativa, sem limpeza, sem consulta, sem aviso de casa nova', async () => {
    const c = await Propriedade.create({ nome: 'Casa Inativa', empresa_id: empresa._id, smoobu_id: '750', ativo: false });
    apts['750'] = apt(750);
    regista(9930, 750);
    const log = await receber(evento(9930, 750));
    expect(log.status).toBe('erro');
    expect(log.erro_msg).toMatch(/suspensa/);
    expect(await tarefasDe(9930)).toHaveLength(0);
    expect((await Propriedade.findById(c._id)).ativo).toBe(false);
    expect(await casasDe(750)).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(await Notificacao.countDocuments({})).toBe(0);

    const out = await sincronizar([reservaApi(9930, 750)]);
    expect(out.body.criadas).toBe(0);
    expect(await casasDe(750)).toHaveLength(1);
    expect(await tarefasDe(9930)).toHaveLength(0);
    expect(contar(/apartments\/750/)).toBe(0);
  });

  test('casa com calendário iCal (sem smoobu_id) nunca é ligada ao Smoobu: a casa nova é outra e sem fonte', async () => {
    const ical = await Propriedade.create({ nome: 'Casa Nova 760', empresa_id: empresa._id });
    const fonte = await FonteCalendario.create({ empresa_id: empresa._id, propriedade_id: ical._id, parceiro_id: admin._id, canal: 'airbnb', canal_chave: 'airbnb', estado: 'ativa' });
    apts['760'] = apt(760);
    regista(9940, 760);
    await receber(evento(9940, 760));
    const casas = await casasDe(760);
    expect(casas).toHaveLength(1);
    expect(String(casas[0]._id)).not.toBe(String(ical._id));
    expect((await Propriedade.findById(ical._id)).smoobu_id).toBeNull();
    expect((await FonteCalendario.findById(fonte._id)).estado).toBe('ativa');
    expect(await FonteCalendario.countDocuments({ propriedade_id: casas[0]._id })).toBe(0);
    // o aviso lembra o nome igual
    expect(await avisosDe(admin, /Já existe outra casa com este nome/)).toHaveLength(1);
  });
});

describe('sincronização em massa', () => {
  test('casa nova com muitas reservas: uma só consulta à casa, todas as limpezas criadas, um aviso agregado', async () => {
    apts['770'] = apt(770);
    apts['771'] = apt(771);
    const lista = [];
    for (let i = 0; i < 25; i++) lista.push(reservaApi(10000 + i, 770, { arrival: '2031-10-01', departure: `2031-10-${String(2 + (i % 20)).padStart(2, '0')}` }));
    lista.push(reservaApi(10100, 771), reservaApi(10101, 771));
    const out = await sincronizar(lista);
    expect(out.body).toMatchObject({ criadas: 27, erros: 0 });
    expect(contar(/apartments\/770/)).toBe(1);
    expect(contar(/apartments\/771/)).toBe(1);
    expect(await casasDe(770)).toHaveLength(1);
    expect(await Tarefa.countDocuments({})).toBe(27);
    const avisos = await Notificacao.find({ utilizador_id: admin._id });
    expect(avisos).toHaveLength(1);
    expect(avisos[0].mensagem).toMatch(/^2 casas novas importadas do Smoobu: .*Casa Nova 770/);
  });

  test('casa que o Smoobu não devolve: uma só consulta, erros contados, um só aviso', async () => {
    const lista = [10200, 10201, 10202, 10203].map((id) => reservaApi(id, 780));
    const out = await sincronizar(lista);
    expect(out.body).toMatchObject({ criadas: 0, erros: 4 });
    expect(contar(/apartments$/)).toBe(1); // a lista (não tem a casa): nem sequer se pede o detalhe
    expect(contar(/apartments\/780/)).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBe(1);
  });

  test('sincronização não confirma a reserva uma a uma (a origem é a própria API)', async () => {
    apts['790'] = apt(790);
    const out = await sincronizar([reservaApi(10300, 790), reservaApi(10301, 790)]);
    expect(out.body.criadas).toBe(2);
    expect(contar(/reservations\/\d+/)).toBe(0);
  });
});

describe('importarPropriedades continua igual (função comum)', () => {
  test('cria as casas novas com as mesmas regras e não duplica as que já existem', async () => {
    apts['800'] = apt(800);
    apts['801'] = apt(801, { rooms: { maxOccupancy: 2, bedrooms: 1 } });
    await Propriedade.create({ nome: 'Casa Existente', empresa_id: empresa._id, smoobu_id: '801', morada: 'Rua X', ativo: true });
    const out = { status: null, body: null };
    const res = { status: (c) => ({ json: (b) => { out.status = c; out.body = b; } }) };
    await importarPropriedades({ user: { empresa_id: empresa._id } }, res);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ criadas: 1, erros: 0 });
    const c = (await casasDe(800))[0];
    expect(c).toMatchObject({ nome: 'Casa Nova 800', tempo_limpeza_minutos: 45, capacidade_hospedes: 6, tipologia: 3 });
    expect(await casasDe(801)).toHaveLength(1);
    // «Importar propriedades» não avisa de casas novas (é o próprio admin que o pede)
    expect(await Notificacao.countDocuments({})).toBe(0);
  });
});

// ---- inundação de ids falsos: a lista de casas separa o real do inventado ----
describe('inundação de ids falsos (webhook aberto, sem chave)', () => {
  const orfaoDeCasaExistente = async () => {
    await Propriedade.create({ nome: 'Existente', empresa_id: empresa._id, smoobu_id: '555', morada: 'Rua X', ativo: true });
    const log = await WebhookLog.create({ payload: evento(6000, 555), status: 'recebido', autenticado: false });
    await WebhookLog.collection.updateOne({ _id: log._id }, { $set: { createdAt: new Date(Date.now() - 3600e3), updatedAt: new Date(Date.now() - 3600e3) } });
    return log;
  };

  test.each([[200], [1000]])('%i falsos seguidos de uma reserva real sem chave e de um órfão de casa existente: tudo fechado, nada preso', async (N) => {
    apts['777'] = apt(777);
    regista(6100, 777);
    const orfao = await orfaoDeCasaExistente();
    for (let i = 0; i < N; i++) await receber(evento(5000 + i, 700000 + i));
    const real = await receber(evento(6100, 777));
    expect(real.status).toBe('processado'); // criada no próprio evento
    expect(await tarefasDe(6100)).toHaveLength(1);
    expect(await Propriedade.countDocuments({ smoobu_id: { $ne: '555' } })).toBe(1);
    expect(await WebhookLog.countDocuments({ status: 'recebido', _id: { $ne: orfao._id } })).toBe(0);
    expect(await WebhookLog.countDocuments({ status: 'erro', empresa_id: empresa._id })).toBe(0); // nenhum falso visível ao dono
    const r = await retomar();
    expect(r.retomados).toBe(1); // o órfão, na 1.ª retoma
    expect((await logDe(orfao._id)).status).toBe('processado');
    expect(await tarefasDe(6000)).toHaveLength(1);
    expect(await WebhookLog.countDocuments({ status: 'recebido' })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id, mensagem: /não reconhece/ })).toBe(1);
  }, 120000);

  test('fluxo constante de 32 falsos por hora durante 3 dias: nada se acumula, nada visível, no máximo um aviso', async () => {
    for (let h = 0; h < 72; h++) {
      for (let i = 0; i < 32; i++) await receber(evento(1, 800000 + h * 100 + i));
      await retomar();
    }
    expect(await WebhookLog.countDocuments({ status: 'recebido' })).toBe(0);
    expect(await WebhookLog.countDocuments({ empresa_id: empresa._id })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBeLessThanOrEqual(1);
  }, 240000);

  test('Smoobu em baixo com inundação: os retidos têm limite, o excesso fecha em erro mínimo com UM aviso, e o órfão de casa existente passa na 1.ª retoma', async () => {
    apts['778'] = apt(778);
    regista(6200, 778);
    const orfao = await orfaoDeCasaExistente();
    modo = '503';
    const real = await receber(evento(6200, 778)); // real, mas não se distingue do falso enquanto a API está em baixo
    for (let i = 0; i < 120; i++) await receber(evento(1, 600000 + i));
    const retidos = await WebhookLog.countDocuments({ status: 'recebido', retido_sem_chave: true });
    expect(retidos).toBe(casaNova.MAX_RETIDOS_SEM_CHAVE);
    expect(await WebhookLog.countDocuments({ status: 'erro', payload_minimo: true })).toBe(121 - casaNova.MAX_RETIDOS_SEM_CHAVE);
    expect(await WebhookLog.countDocuments({ empresa_id: empresa._id })).toBe(0);
    expect(await Notificacao.countDocuments({ utilizador_id: admin._id })).toBe(1);
    expect(await Notificacao.countDocuments({ utilizador_id: gestor._id })).toBe(1);
    // 1.ª retoma, API ainda em baixo: o órfão passa (quota separada)
    const r = await retomar();
    expect(r.retomados).toBeGreaterThanOrEqual(1);
    expect((await logDe(orfao._id)).status).toBe('processado');
    // a API volta: os retidos fecham-se (falsos) e a real cria-se
    modo = 'ok';
    for (let i = 0; i < 4; i++) await retomar();
    expect(await WebhookLog.countDocuments({ status: 'recebido' })).toBe(0);
    expect((await logDe(real._id)).status).toBe('processado');
    expect(await tarefasDe(6200)).toHaveLength(1);
  }, 120000);

  test('log retido sem chave que chega ao fim da janela fecha-se em erro com aviso (nunca sai da janela em silêncio)', async () => {
    modo = '503';
    const log = await receber(evento(6300, 790), { empresaId: empresa._id });
    await WebhookLog.collection.updateOne({ _id: log._id }, { $set: { createdAt: new Date(Date.now() - 6.5 * 86400e3), tentativas: 3, retido_sem_chave: true } });
    await retomar();
    const f = await logDe(log._id);
    expect(f.status).toBe('erro');
    expect(f.retido_sem_chave).toBe(false);
    expect(await avisosDe(admin, /Pode haver mais reservas por tratar/)).toHaveLength(1);
  });
});

describe('urgência e textos dos avisos', () => {
  const amanha = () => new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });

  test('casa real (na lista) com limpeza para amanhã: avisa à primeira falha e continua a tentar; para daqui a meses, não', async () => {
    apts['810'] = apt(810);
    apts['811'] = apt(811);
    modo = 'detalhe503'; // a lista responde, o detalhe da casa não
    const longe = await receber(evento(9900, 811));
    expect(longe.status).toBe('recebido');
    expect(await Notificacao.countDocuments({})).toBe(0);
    const urgente = await receber({ action: 'newReservation', user: 1, data: reservaApi(9901, 810, { arrival: '2026-01-01', departure: amanha() }) });
    expect(urgente.status).toBe('recebido');
    expect(urgente.tentativas).toBe(1);
    expect(String(urgente.empresa_id)).toBe(String(empresa._id)); // casa na lista: real, log visível
    expect(await avisosDe(admin, /da casa n\.º 810/)).toHaveLength(1);
    modo = 'ok';
    regista(9901, 810, { departure: amanha() });
    regista(9900, 811);
    await retomar();
    expect(await tarefasDe(9901)).toHaveLength(1);
    expect(await tarefasDe(9900)).toHaveLength(1);
  });

  test('id que não está na lista nunca avisa por urgência (só o aviso diário de casa não reconhecida)', async () => {
    const log = await receber({ action: 'newReservation', user: 1, data: reservaApi(9910, 999, { departure: amanha() }) });
    expect(log.status).toBe('erro');
    const avisos = await Notificacao.find({ utilizador_id: admin._id });
    expect(avisos).toHaveLength(1);
    expect(avisos[0].mensagem).toMatch(/o Smoobu não reconhece essa casa/);
    expect(avisos[0].mensagem).toMatch(/Pode haver mais reservas por tratar/);
    expect(avisos[0].mensagem).toMatch(/Para recuperar todas: Configurações, Integrações e rotinas/);
  });

  test('log sem empresa (casa não reconhecida): o gestor não é mandado para uma página onde o evento não aparece', async () => {
    await receber(evento(9920, 998));
    const g = await Notificacao.findOne({ utilizador_id: gestor._id });
    expect(g.url).toBe('/gestor/propriedades');
    expect(g.mensagem).toMatch(/Pede ao administrador/);
    expect(g.mensagem).not.toMatch(/Webhooks/);
  });
});

// ---- formato documentado do Smoobu: nome da lista, morada/capacidade/quartos do detalhe ----
describe('nome, morada, capacidade e quartos (lista só com id e nome; detalhe sem id nem nome)', () => {
  const certa = (nome) => ({ nome, morada: 'Rua das Flores 10, 1000-100, Lisboa', capacidade_hospedes: 6, tipologia: 3, tempo_limpeza_minutos: 45 });
  const verificar = async (id, nome) => {
    const c = (await casasDe(id))[0];
    expect(c).toMatchObject(certa(nome));
    expect(c.nome).not.toMatch(/^Tipo /); // nunca type.name
    expect(c.nome).not.toBe(`Propriedade ${id}`);
    expect(await avisosDe(admin, new RegExp(`Casa nova importada do Smoobu: ${nome}\\.`))).toHaveLength(1);
  };

  test('webhook sem chave: o nome vem da lista, nunca do payload', async () => {
    apts['900'] = apt(900, { name: 'Vila do Sol' });
    regista(11000, 900);
    const ev = evento(11000, 900);
    ev.data.apartment.name = 'NOME FALSO DO ESTRANHO';
    const log = await receber(ev);
    expect(log.status).toBe('processado');
    await verificar(900, 'Vila do Sol');
  });

  test('webhook com chave: o nome vem da lista', async () => {
    apts['901'] = apt(901, { name: 'Casa do Mar' });
    regista(11001, 901);
    expect((await receber(evento(11001, 901), { autenticado: true })).status).toBe('processado');
    await verificar(901, 'Casa do Mar');
  });

  test('sincronização: o nome vem da lista', async () => {
    apts['902'] = apt(902, { name: 'Quinta Verde' });
    const out = await sincronizar([reservaApi(11002, 902)]);
    expect(out.body.criadas).toBe(1);
    await verificar(902, 'Quinta Verde');
  });

  test('o Smoobu não dá nome: fica «Propriedade <id>» (e não type.name)', async () => {
    apts['903'] = apt(903, { name: '' });
    regista(11003, 903);
    await receber(evento(11003, 903), { autenticado: true });
    expect((await casasDe(903))[0].nome).toBe('Propriedade 903');
  });

  test('evento com chave ou sincronização nunca esperam pelo intervalo da lista: se a cache não tem a casa, pedem uma nova logo', async () => {
    casaNova.reiniciarParaTestes({ intervaloListaMs: 60000 });
    apts['904'] = apt(904);
    await receber(evento(11010, 999999)); // sem chave, id falso: enche a cache com uma lista que NÃO tem a casa 905
    apts['905'] = apt(905, { name: 'Casa Tardia' });
    regista(11011, 905);
    const t0 = Date.now();
    expect((await receber(evento(11011, 905), { autenticado: true })).status).toBe('processado');
    await sincronizar([reservaApi(11012, 905)]);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect((await casasDe(905))[0].nome).toBe('Casa Tardia');
    expect(contar(/apartments$/)).toBe(2);
  });

  test('a casa tem de estar na lista da conta (o detalhe sozinho não prova a pertença): com chave, id fora da lista fecha em erro', async () => {
    apts['906'] = apt(906);
    global.fetch.mockImplementationOnce(async () => resposta(200, { apartments: [{ id: 1, name: 'Outra' }] }));
    const log = await receber(evento(11020, 906), { autenticado: true });
    expect(log.status).toBe('erro');
    expect(await casasDe(906)).toHaveLength(0);
    expect(contar(/apartments\/906/)).toBe(0); // nem se pede o detalhe
  });

  test('«Importar propriedades»: casas novas com morada, capacidade e quartos do detalhe, sem chamadas extra; existentes iguais', async () => {
    apts['910'] = apt(910, { name: 'Casa Nova Importada' });
    apts['911'] = apt(911, { name: 'Já Existia' });
    await Propriedade.create({ nome: 'Já Existia', empresa_id: empresa._id, smoobu_id: '911', morada: 'Rua Velha 1', capacidade_hospedes: 2, tipologia: 1, ativo: true });
    const out = { status: null, body: null };
    await importarPropriedades({ user: { empresa_id: empresa._id } }, { status: (c) => ({ json: (b) => { out.status = c; out.body = b; } }) });
    expect(out.body).toMatchObject({ criadas: 1, erros: 0 });
    const c = (await casasDe(910))[0];
    expect(c).toMatchObject({ nome: 'Casa Nova Importada', morada: 'Rua das Flores 10, 1000-100, Lisboa', capacidade_hospedes: 6, tipologia: 3 });
    expect(c.coordenadas.lat).not.toBeNull();
    expect(contar(/apartments\/910/)).toBe(1); // um só pedido de detalhe por casa nova
    const e = (await casasDe(911))[0];
    expect(e).toMatchObject({ nome: 'Já Existia', morada: 'Rua Velha 1', tipologia: 1 });
  });

  test('teto de eventos sem chave à espera da lista: o excesso fica retido (tentativa contada), sem mecanismo novo', async () => {
    casaNova.reiniciarParaTestes({ intervaloListaMs: 1500 });
    await receber(evento(11100, 800001)); // enche a cache
    const n = casaNova.MAX_EM_ESPERA + 25;
    const logs = await Promise.all([...Array(n).keys()].map((i) => receber(evento(11101 + i, 810000 + i))));
    const retidos = logs.filter((l) => l.status === 'recebido');
    expect(retidos.length).toBeGreaterThanOrEqual(1);
    expect(retidos.length).toBeLessThanOrEqual(25);
    expect(retidos.every((l) => l.tentativas === 1 && l.retido_sem_chave === true)).toBe(true);
    expect(logs.filter((l) => l.status === 'erro').length + retidos.length).toBe(n);
    expect(await WebhookLog.countDocuments({ empresa_id: empresa._id })).toBe(0); // nada visível ao dono
  }, 60000);
});
