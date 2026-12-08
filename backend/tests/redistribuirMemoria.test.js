/**
 * O plano EM MEMÓRIA (utils/redistribuirFuturas.js + utils/dadosMotor.js) tem de dar o MESMO resultado que o motor sobre a base:
 * pessoas, equipa, hora, estado, viagem e motivo de cada limpeza, e só se escrevem as diferenças.
 * Cenário com semana a atravessar o período, casas de 2 pessoas, equipa preferida que não cabe (liberta capacidade),
 * exclusivo, folga, ausência, fixadas pelo gestor, em curso, concluída, manutenção e desatribuída à mão.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
jest.mock('../utils/geocoding', () => ({ obterCoordenadas: jest.fn().mockResolvedValue({ lat: 38.7223, lng: -9.1393 }) }));
jest.mock('../utils/distancia', () => {
  const real = jest.requireActual('../utils/distancia');
  return { ...real, calcularTempoViagemReal: jest.fn(async () => ({ minutos: 10, origem: 'haversine', distanciaKm: 1 })) };
});
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');
const Propriedade = require('../models/Propriedade');
const Tarefa = require('../models/Tarefa');
const Ausencia = require('../models/Ausencia');
const { planear, planearEmMemoria } = require('../utils/redistribuirFuturas');
const { idsEquipa } = require('../utils/equipaTarefa');

let mongod;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

const eq = (t) => idsEquipa(t).sort().join(',');
const fim = (t) => `${eq(t)}|${new Date(t.data).toISOString()}|${t.estado}|${t.tempo_viagem_minutos || 0}|${t.pessoas_em_falta || 0}|${t.motivo_nao_atribuicao || ''}`;

let n = 0;
async function cenario() {
  const x = ++n;
  const e = await Empresa.create({ nome: 'Mem' + x });
  const S = [];
  for (let i = 0; i < 6; i++) S.push(await Utilizador.create({ nome: 'S' + i, email: `s${i}_${x}@mem.pt`, password_hash: 'x', empresa_id: e._id, role: 'staff', ativo: true, dias_folga: i === 2 ? [4] : [], exclusivo_preferenciais: i === 5 }));
  const dono = await Utilizador.create({ nome: 'Dono', email: `dono${x}@mem.pt`, password_hash: 'x', empresa_id: e._id, role: 'parceiro', ativo: true });
  const mk = (i, lat, ex = {}) => Propriedade.create({ nome: 'C' + i, empresa_id: e._id, smoobu_id: `c${x}_${i}`, ativo: true, tempo_limpeza_minutos: 90, staff_necessario: 1, coordenadas: { lat, lng: -9.14 }, ...ex });
  const C = [await mk(0, 38.70), await mk(1, 38.70001), await mk(2, 38.72), await mk(3, 38.74, { staff_necessario: 2 }),
    await mk(4, 38.76, { equipa_preferencial: [S[5]._id, S[0]._id] }), await mk(5, 38.78), await mk(6, 38.80, { parceiro_id: dono._id }),
    await mk(7, 38.82, { equipa_preferencial: [S[1]._id] }), await mk(8, 38.84, { equipa_preferencial: [S[1]._id] }), await mk(9, 38.86, { equipa_preferencial: [S[1]._id] }),
    await mk(10, 38.88, { equipa_preferencial: [S[1]._id] }), await mk(11, 38.90, { equipa_preferencial: [S[1]._id] }), await mk(12, 38.92, { ativo: false })];
  await Ausencia.create({ empresa_id: e._id, utilizador_id: S[3]._id, data_inicio: new Date('2036-03-06T00:00:00Z'), data_fim: new Date('2036-03-07T00:00:00Z'), estado: 'aprovada', tipo: 'ferias' });
  const dias = ['2036-03-03', '2036-03-04', '2036-03-05', '2036-03-06', '2036-03-07', '2036-03-08', '2036-03-10'];
  let k = 0;
  const base = (c, d, h, p, ex = {}) => Tarefa.create({ empresa_id: e._id, propriedade_id: c._id, utilizador_id: p._id, equipa_atribuida: [p._id], data: new Date(`${d}T${h}:00Z`), tempo_limpeza_minutos: 90, estado: 'atribuida', smoobu_reserva_id: `R${x}_${k++}`, origem: 'smoobu', ...ex });
  for (const d of dias) for (const c of C.slice(0, 7)) { if ((k % 3) === 2) { k++; continue; } await base(c, d, `${10 + (k % 4)}:00`, S[(k * 5) % 5]); }
  // a equipa preferida (S1) não cabe: 5 casas de 90 min no mesmo dia -> liberta capacidade
  for (const c of C.slice(7, 12)) await base(c, '2036-03-05', '10:00', S[2]);
  await base(C[12], '2036-03-05', '10:00', S[3]); // casa inativa
  await base(C[2], '2036-03-07', '15:00', S[1], { data_ajustada_gestor: true });
  await Tarefa.create({ empresa_id: e._id, propriedade_id: C[5]._id, data: new Date('2036-03-07T11:00:00Z'), tempo_limpeza_minutos: 90, estado: 'por_atribuir', smoobu_reserva_id: `RX${x}`, origem: 'smoobu', data_ajustada_gestor: true });
  await base(C[1], '2036-03-06', '10:00', S[4], { estado: 'em_curso', iniciada_em: new Date('2036-03-06T10:05:00Z') });
  await base(C[0], '2036-03-05', '10:00', S[4], { estado: 'concluida', iniciada_em: new Date('2036-03-05T10:00:00Z') });
  await base(C[0], '2036-03-05', '14:00', S[4], { tipo: 'manutencao' });
  await base(C[3], '2036-03-07', '12:00', S[2], { estado: 'por_atribuir', desatribuida_manual: true, utilizador_id: null, equipa_atribuida: [] });
  return { e, S, C };
}

test('plano em memória = motor sobre a base; só se escrevem as diferenças; não escreve na base', async () => {
  const { e } = await cenario();
  const desde = new Date('2036-03-05T00:00:00Z');
  const ate = new Date('2036-03-11T00:00:00Z');
  const antes = await Tarefa.find({ empresa_id: e._id }).sort({ _id: 1 }).lean();

  const mem = await planearEmMemoria(e._id, desde, ate);
  const depoisLer = await Tarefa.find({ empresa_id: e._id }).sort({ _id: 1 }).lean();
  expect(depoisLer.map((t) => [fim(t), t.updatedAt.getTime()])).toEqual(antes.map((t) => [fim(t), t.updatedAt.getTime()])); // nada escrito
  expect(mem.plano.length).toBeGreaterThan(20);

  const base = await planear(desde, {}, { empresaId: e._id, ate });
  const final = new Map((await Tarefa.find({ empresa_id: e._id }).lean()).map((t) => [String(t._id), t]));
  for (const p of mem.plano) {
    const t = final.get(String(p.antes._id));
    expect(`${p.antes._id} ${fim({ ...p.depois, utilizador_id: p.depois.utilizador_id })}`).toBe(`${t._id} ${fim(t)}`);
  }
  expect(base.length).toBe(mem.plano.length);

  // As diferenças em memória são exatamente o que mudou na base, e nada mais (as fixadas, em curso, etc. nunca aparecem).
  const antesPorId = new Map(antes.map((t) => [String(t._id), t]));
  const mudaramNaBase = [...final.values()].filter((t) => fim(t) !== fim(antesPorId.get(String(t._id)))).map((t) => String(t._id)).sort();
  expect(mem.diferencas.map((d) => String(d.id)).sort()).toEqual(mudaramNaBase);
  expect(mudaramNaBase.length).toBeGreaterThan(0);
  const intocadas = antes.filter((t) => t.tipo === 'manutencao' || t.estado === 'em_curso' || t.estado === 'concluida' || t.desatribuida_manual || (t.data_ajustada_gestor && t.utilizador_id));
  for (const t of intocadas) expect(mudaramNaBase).not.toContain(String(t._id));
});

test('plano em memória: segunda passagem sobre o resultado dá 0 diferenças', async () => {
  const { e } = await cenario();
  const desde = new Date('2036-03-05T00:00:00Z');
  const ate = new Date('2036-03-11T00:00:00Z');
  for (let i = 0; i < 3; i++) {
    const m = await planearEmMemoria(e._id, desde, ate);
    for (const d of m.diferencas) await Tarefa.updateOne({ _id: d.id }, { $set: d.set });
    if (i >= 1) expect(m.diferencas.length).toBe(0);
  }
});

test('em memória nunca se chama o Google Maps: sem cache usa o Haversine e regista a falta', async () => {
  const real = jest.requireActual('../utils/distancia');
  const antes = process.env.GOOGLE_MAPS_API_KEY;
  const fetchAntes = global.fetch;
  process.env.GOOGLE_MAPS_API_KEY = 'chave-de-teste';
  global.fetch = jest.fn();
  try {
    const r = await real.calcularTempoViagemReal({ lat: 38.7, lng: -9.1 }, { lat: 38.8, lng: -9.2 }, new Date(Date.now() + 3600000), { soCache: true });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(r.origem).toBe('haversine');
    expect(r.semCache).toBe(true);
  } finally {
    if (antes === undefined) delete process.env.GOOGLE_MAPS_API_KEY; else process.env.GOOGLE_MAPS_API_KEY = antes;
    global.fetch = fetchAntes;
  }
});
