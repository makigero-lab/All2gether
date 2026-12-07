/**
 * Limites da redistribuição das futuras (scripts/reatribuir-futuras.js): semana a atravessar o --desde, casas de
 * 2 pessoas, exclusivo, folga fixa, ausência aprovada, fixadas, em curso, concluída e desatribuída à mão.
 * Verifica as regras e que a 3.ª passagem = 2.ª.
 * Limitação conhecida (decisão 2026-12-07): uma limpeza fixada pelo gestor (hora) SEM pessoa recebe pessoa na 1.ª
 * passagem; o modelo não distingue pessoa posta pela automação da posta pelo gestor, por isso na 2.ª passagem ela
 * deixa de ser candidata e a 1.ª->2.ª pode ainda trocar algumas. Sem fixadas sem pessoa, 1.ª->2.ª = 0
 * (ver reatribuicaoConvergencia.test.js).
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
const { planear } = require('../scripts/reatribuir-futuras');
let mongod;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await Tarefa.init(); });
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
const eq = (t) => [...new Set([t.utilizador_id, ...(t.equipa_atribuida || [])].filter(Boolean).map(String))].sort().join(',');
const snap = async () => (await Tarefa.find({}).sort({ _id: 1 }).lean()).map((t) => `${t._id}|${eq(t)}|${t.data.toISOString()}|${t.estado}`);

test('limites: regras respeitadas e 3.ª passagem igual à 2.ª', async () => {
  const e = await Empresa.create({ nome: 'L' });
  const S = [];
  for (let i = 0; i < 6; i++) S.push(await Utilizador.create({ nome: 'S' + i, email: `s${i}@l.pt`, password_hash: 'x', empresa_id: e._id, role: 'staff', ativo: true, dias_folga: i === 2 ? [4] : [], exclusivo_preferenciais: i === 5 }));
  const mk = (i, lat, ex = {}) => Propriedade.create({ nome: 'C' + i, empresa_id: e._id, smoobu_id: 'c' + i, ativo: true, tempo_limpeza_minutos: 90, staff_necessario: 1, coordenadas: { lat, lng: -9.14 }, ...ex });
  const C = [await mk(0, 38.70), await mk(1, 38.70001), await mk(2, 38.72), await mk(3, 38.74, { staff_necessario: 2 }), await mk(4, 38.76, { equipa_preferencial: [S[5]._id, S[0]._id] }), await mk(5, 38.78)];
  await Ausencia.create({ empresa_id: e._id, utilizador_id: S[3]._id, data_inicio: new Date('2036-03-06T00:00:00Z'), data_fim: new Date('2036-03-07T00:00:00Z'), estado: 'aprovada', tipo: 'ferias' });
  // Confirma que a folga e a ausência são o que o teste diz: folga à quinta (06/03/2036) e ausência aprovada de S3.
  expect(new Date('2036-03-06T00:00:00Z').getUTCDay()).toBe(4);
  expect(S[2].dias_folga).toEqual([4]);
  expect(await Ausencia.countDocuments({ utilizador_id: S[3]._id, estado: 'aprovada' })).toBe(1);
  const dias = ['2036-03-03', '2036-03-04', '2036-03-05', '2036-03-06', '2036-03-07', '2036-03-08'];
  let k = 0; const ids = {};
  const base = (c, d, h, p, ex = {}) => Tarefa.create({ empresa_id: e._id, propriedade_id: c._id, utilizador_id: p._id, equipa_atribuida: [p._id], data: new Date(`${d}T${h}:00Z`), tempo_limpeza_minutos: 90, estado: 'atribuida', smoobu_reserva_id: 'R' + (k++), origem: 'smoobu', ...ex });
  for (const d of dias) for (const c of C) { if ((k % 3) === 2) { k++; continue; } await base(c, d, `${10 + (k % 4)}:00`, S[(k * 5) % 5]); }
  // casos especiais
  ids.fixa = (await base(C[2], '2036-03-07', '15:00', S[1], { data_ajustada_gestor: true }))._id;
  ids.fixaSemPessoa = (await Tarefa.create({ empresa_id: e._id, propriedade_id: C[5]._id, data: new Date('2036-03-07T11:00:00Z'), tempo_limpeza_minutos: 90, estado: 'por_atribuir', smoobu_reserva_id: 'RX', origem: 'smoobu', data_ajustada_gestor: true }))._id;
  ids.emCurso = (await base(C[1], '2036-03-06', '10:00', S[4], { estado: 'em_curso', iniciada_em: new Date('2036-03-06T10:05:00Z') }))._id;
  ids.concl = (await base(C[0], '2036-03-05', '10:00', S[4], { estado: 'concluida', iniciada_em: new Date('2036-03-05T10:00:00Z') }))._id;
  ids.desat = (await base(C[3], '2036-03-07', '12:00', S[2], { estado: 'por_atribuir', desatribuida_manual: true, utilizador_id: null, equipa_atribuida: [] }))._id;
  const intocadas = [ids.fixa, ids.emCurso, ids.concl, ids.desat].filter(Boolean);
  const prev = await Tarefa.find({ _id: { $in: intocadas } }).lean();
  const antigas = await Tarefa.find({ data: { $lt: new Date('2036-03-05T00:00:00Z') } }).lean();
  const desde = new Date('2036-03-05T00:00:00Z');
  const ss = [];
  for (let i = 0; i < 4; i++) { await planear(desde); ss.push(await snap()); }
  for (let i = 2; i < 4; i++) expect(ss[i].filter((x, j) => x !== ss[i - 1][j])).toEqual([]);
  const dep = await Tarefa.find({ _id: { $in: intocadas } }).lean();
  expect(dep.map((t) => [eq(t), t.data.toISOString(), t.estado])).toEqual(prev.map((t) => [eq(t), t.data.toISOString(), t.estado]));
  const ant2 = await Tarefa.find({ data: { $lt: new Date('2036-03-05T00:00:00Z') } }).lean();
  expect(ant2.map((t) => [eq(t), t.data.toISOString()])).toEqual(antigas.map((t) => [eq(t), t.data.toISOString()]));
  const fx = await Tarefa.findById(ids.fixaSemPessoa).lean();
  expect(fx.data.toISOString()).toBe('2036-03-07T11:00:00.000Z');
  const todas = await Tarefa.find({ estado: { $in: ['atribuida', 'em_curso'] } }).lean();
  const porPD = {};
  const casas = Object.fromEntries(C.map((c, i) => [String(c._id), i]));
  const falhas = [];
  for (const t of todas) {
    const dia = t.data.toISOString().slice(0, 10);
    for (const m of eq(t).split(',').filter(Boolean)) {
      (porPD[m + dia] = porPD[m + dia] || []).push(t);
      if (m === String(S[5]._id) && casas[String(t.propriedade_id)] !== 4 && t.data >= desde) falhas.push('exclusivo fora ' + t._id);
      if (m === String(S[2]._id) && dia === '2036-03-06' && t.estado === 'atribuida' && String(t._id) !== String(ids.desat)) falhas.push('folga ' + t._id);
      if (m === String(S[3]._id) && ['2036-03-06', '2036-03-07'].includes(dia) && t.data >= desde && !intocadas.some((x) => String(x) === String(t._id))) falhas.push('ausente ' + t._id);
    }
    const mins = t.data.getUTCHours() * 60 + t.data.getUTCMinutes() + 0; // inverno Lisboa = UTC
    if (t.data >= desde && t.estado === 'atribuida' && (mins < 600 || mins > 17 * 60 + 30 || mins + t.tempo_limpeza_minutos > 18 * 60)) falhas.push('horario ' + t._id + ' ' + mins);
  }
  for (const [kk, l] of Object.entries(porPD)) { if (kk.slice(-10) < '2036-03-05') continue; l.sort((a, b) => a.data - b.data); for (let i = 1; i < l.length; i++) if (l[i].data < l[i - 1].data.getTime() + 0 && false) 0; else if (l[i].data.getTime() < l[i - 1].data.getTime() + l[i - 1].tempo_limpeza_minutos * 60000) falhas.push('sobreposicao ' + l[i]._id); }
  expect(falhas).toEqual([]);
  // Não é um teste vazio: a pessoa de folga e a ausente trabalham noutros dias, a fixada sem pessoa recebeu alguém.
  const fim = await Tarefa.find({ data: { $gte: desde }, estado: 'atribuida' }).lean();
  expect(fim.some((t) => eq(t).includes(String(S[2]._id)))).toBe(true);
  expect(fim.some((t) => eq(t).includes(String(S[3]._id)))).toBe(true);
  expect(eq(await Tarefa.findById(ids.fixaSemPessoa).lean())).not.toBe('');
});
