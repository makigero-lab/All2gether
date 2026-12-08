#!/usr/bin/env node
/**
 * Migração do kit de roupa limpa: as limpezas FUTURAS (de hoje em diante, abertas) que já têm
 * `roupa_entregue: true` mas nenhum `kit_roupa` passam a ter o kit completo registado (origem 'migracao'),
 * calculado com a regra atual da empresa e o ajuste da casa. Assim a equipa e a lavandaria veem as quantidades.
 *
 * - As passadas (concluídas, canceladas ou antes de hoje) ficam como estão: leem-se como «Entregue» sem quantidades.
 * - Empresa e Propriedade não precisam de migração (sem campo = regra padrão / regra geral).
 * - IDEMPOTENTE: só toca em tarefas sem `kit_roupa` (filtro também no updateOne). SIMULA por defeito;
 *   só escreve com --aplicar. Reverter: o código antigo ignora `kit_roupa` e `roupa_entregue` continua certo.
 * - Faz cópia de segurança da BD ANTES de aplicar em produção.
 *
 * Uso (a URI vem do ambiente, nunca da linha de comandos):
 *   MONGODB_URI=... node scripts/migrar-kit-roupa.js            # simulação
 *   MONGODB_URI=... node scripts/migrar-kit-roupa.js --aplicar  # escreve
 */
const mongoose = require('mongoose');
const Tarefa = require('../models/Tarefa');
const Propriedade = require('../models/Propriedade');
const Empresa = require('../models/Empresa');
const K = require('../utils/kitRoupa');
const H = require('../utils/horario');

async function migrarKitRoupa({ aplicar = false, agora = new Date() } = {}) {
  const desde = H.limitesDiaLisboa(H.hojeLisboa(agora)).ini;
  const alvo = await Tarefa.find({
    roupa_entregue: true,
    kit_roupa: { $exists: false },
    tipo: 'limpeza',
    estado: { $nin: ['cancelada', 'concluida'] },
    data: { $gte: desde },
  }).lean();
  const r = { aplicado: !!aplicar, encontradas: alvo.length, migradas: 0, saltadas: 0, jaMigradas: 0 };
  const regras = new Map();
  const casas = new Map();
  for (const t of alvo) {
    try {
      const ek = String(t.empresa_id);
      if (!regras.has(ek)) regras.set(ek, K.regraEfetiva(await Empresa.findById(t.empresa_id).select('kit_roupa').lean()));
      const ck = String(t.propriedade_id);
      if (!casas.has(ck)) casas.set(ck, await Propriedade.findById(t.propriedade_id).select('fornecedor_id tipologia capacidade_hospedes kit_roupa_ajuste').lean());
      const kit = K.kitPrevisto(t, casas.get(ck), regras.get(ek));
      if (!kit || kit.linhas.length === 0) { r.saltadas++; continue; }
      if (!aplicar) { r.migradas++; continue; }
      const u = await Tarefa.updateOne(
        { _id: t._id, kit_roupa: { $exists: false } },
        { $set: { kit_roupa: {
          rev: 1, estado: 'entregue', linhas: kit.linhas.map((l) => ({ ...l, entregue: l.previsto })),
          quartos: kit.quartos, hospedes: kit.hospedes, estimado: kit.estimado, ajustado: kit.ajustado,
          entregue_em: t.updatedAt || new Date(), entregue_por: null, origem: 'migracao',
        } } },
        { runValidators: true, timestamps: false }
      );
      if (u.modifiedCount) r.migradas++; else r.jaMigradas++;
    } catch (e) {
      r.saltadas++; // falhou nesta tarefa (dados fora dos limites, etc.): não aborta o lote
    }
  }
  return r;
}

async function main() {
  const uri = process.env.MONGODB_URI || process.env.SRC_URI;
  if (!uri) { console.error('Falta MONGODB_URI (ou SRC_URI) no ambiente.'); process.exit(1); }
  const aplicar = process.argv.includes('--aplicar');
  await mongoose.connect(uri);
  try {
    const r = await migrarKitRoupa({ aplicar });
    console.log(aplicar ? 'APLICADO' : 'SIMULAÇÃO (nada foi escrito; usa --aplicar para escrever)');
    console.log(`Limpezas futuras com roupa entregue e sem kit: ${r.encontradas}`);
    console.log(`${aplicar ? 'Migradas' : 'A migrar'}: ${r.migradas} | saltadas (sem kit aplicável): ${r.saltadas} | já migradas: ${r.jaMigradas}`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch((e) => { console.error('Erro:', e.message); process.exit(1); });

module.exports = { migrarKitRoupa };
