/**
 * Convergência da redistribuição das futuras (scripts/reatribuir-futuras.js, 2026-12-07):
 * correr o plano duas vezes sobre os mesmos dados tem de dar 0 trocas na 2.ª passagem.
 * Antes, a carga semanal (e a ordem no dia) dependiam do estado em que as limpezas dos outros dias/da hora
 * anterior estavam, por isso cada passagem dava um resultado diferente.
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
const { planear } = require('../scripts/reatribuir-futuras');

let mongod;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

const estado = async () => (await Tarefa.find({}).sort({ _id: 1 }).lean())
  .map((t) => `${t._id}|${[t.utilizador_id, ...(t.equipa_atribuida || [])].filter(Boolean).map(String).filter((v, i, s) => s.indexOf(v) === i).sort().join(',')}|${t.data.toISOString()}|${t.estado}`);

test('duas passagens seguidas sobre os mesmos dados: a 2.ª não troca ninguém nem hora', async () => {
  const e = await Empresa.create({ nome: 'Conv' });
  const staff = [];
  for (let i = 0; i < 5; i++) staff.push(await Utilizador.create({ nome: 'S' + i, email: `s${i}@conv.pt`, password_hash: 'x', empresa_id: e._id, role: 'staff', ativo: true, dias_folga: [] }));
  // Casas em 3 pontos (duas no mesmo prédio), uma delas com equipa preferida e uma de 2 pessoas.
  const mk = (i, lat, ex = {}) => Propriedade.create({ nome: 'C' + i, empresa_id: e._id, smoobu_id: 'c' + i, ativo: true, tempo_limpeza_minutos: 90, staff_necessario: 1, coordenadas: { lat, lng: -9.14 }, ...ex });
  const casas = [await mk(0, 38.70), await mk(1, 38.70001), await mk(2, 38.72), await mk(3, 38.74), await mk(4, 38.76, { staff_necessario: 2 }),
    await mk(5, 38.78, { equipa_preferencial: [staff[0]._id, staff[1]._id] })];
  const dias = ['2036-03-03', '2036-03-04', '2036-03-05', '2036-03-06', '2036-03-07']; // uma semana seg-sex
  let k = 0;
  for (const d of dias) for (const c of casas) {
    if ((k++ % 4) === 3) continue;
    // Estado de partida desordenado: pessoa e hora arbitrárias (como o que existia em produção).
    const p = staff[(k * 3) % 5];
    await Tarefa.create({ empresa_id: e._id, propriedade_id: c._id, utilizador_id: p._id, equipa_atribuida: [p._id], data: new Date(`${d}T${String(10 + (k % 4)).padStart(2, '0')}:00:00Z`), tempo_limpeza_minutos: 90, estado: 'atribuida', smoobu_reserva_id: 'R' + k, origem: 'smoobu' });
  }
  const desde = new Date('2036-03-01T00:00:00Z');
  await planear(desde);
  const a = await estado();
  await planear(desde);
  const b = await estado();
  await planear(desde);
  const c = await estado();
  expect(b.filter((x, i) => x !== a[i])).toEqual([]);
  expect(c.filter((x, i) => x !== b[i])).toEqual([]);
  expect(a.every((x) => x.endsWith('|atribuida'))).toBe(true);
});
