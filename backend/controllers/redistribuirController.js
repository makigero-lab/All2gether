/**
 * Redistribuir limpezas futuras (gestor/admin da empresa): simular (não escreve nada) e aplicar o MESMO plano.
 * A lógica vive em utils/redistribuirFuturas.js; aqui só ficam o pedido, o lock, os avisos e a auditoria.
 */
const mongoose = require('mongoose');
const R = require('../utils/redistribuirFuturas');
const { obterLock, libertarLock } = require('../utils/lockEmpresa');
const { responderSeConflito } = require('../utils/concorrencia');
const { registarAuditoria } = require('../utils/auditoria');

const MAX_LINHAS = 500;
const RE_DIA = /^\d{4}-\d{2}-\d{2}$/;

const diaValido = (s) => typeof s === 'string' && RE_DIA.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const ptDia = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const somarMes = (d) => { const x = new Date(d.getTime()); x.setUTCMonth(x.getUTCMonth() + 1); return x; };

/**
 * `desde` (por defeito amanhã; nunca antes de amanhã e no máximo 1 mês à frente) e `ate` (por defeito desde + 1 mês,
 * nunca mais do que isso). Os dias vêm sempre como AAAA-MM-DD.
 */
function lerPeriodo(body = {}) {
  const minimo = R.amanha();
  const maximoDesde = somarMes(minimo);
  let desde = minimo;
  if (body.desde !== undefined && body.desde !== null && body.desde !== '') {
    if (!diaValido(body.desde)) return { erro: 'Data inicial inválida.' };
    desde = new Date(`${body.desde}T00:00:00Z`);
    if (desde < minimo) return { erro: `O período começa amanhã (${ptDia(minimo.toISOString().slice(0, 10))}): as limpezas de hoje não se redistribuem.` };
    if (desde > maximoDesde) return { erro: `A redistribuição só vai até 1 mês à frente (${ptDia(maximoDesde.toISOString().slice(0, 10))}).` };
  }
  // Limite: desde + 1 mês (não faz sentido redistribuir mais à frente). Sem `ate`, usa-se o limite.
  const limiteDia = somarMes(desde).toISOString().slice(0, 10);
  let ateDia = limiteDia;
  if (body.ate !== undefined && body.ate !== null && body.ate !== '') {
    if (!diaValido(body.ate)) return { erro: 'Data final inválida.' };
    if (body.ate > limiteDia) return { erro: `A redistribuição vai no máximo até 1 mês à frente (${ptDia(limiteDia)}).` };
    ateDia = body.ate;
  }
  const ate = new Date(new Date(`${ateDia}T00:00:00Z`).getTime() + 86400000); // inclui o dia final
  if (ate <= desde) return { erro: 'A data final tem de ser igual ou depois da inicial.' };
  return { desde, ate, ateDia, limiteDia };
}

const fazerToken = (desde, ateDia, hash) => Buffer.from(JSON.stringify({ d: desde, a: ateDia || null, h: hash })).toString('base64url');
function lerToken(token) {
  try {
    const o = JSON.parse(Buffer.from(String(token || ''), 'base64url').toString('utf8'));
    if (!diaValido(o.d) || (o.a && !diaValido(o.a)) || !/^[0-9a-f]{64}$/.test(String(o.h))) return null;
    return o;
  } catch { return null; }
}

function responderErro(res, e, rotulo) {
  if (e instanceof R.ErroRedistribuir) return res.status(e.status).json({ erro: e.message, codigo: e.codigo });
  if (responderSeConflito(res, e)) return true;
  console.error(`❌ ${rotulo}:`, e.message);
  return res.status(500).json({ erro: 'Erro interno do servidor.' });
}

const empresaDoPedido = (req, res) => {
  const id = req.user && req.user.empresa_id;
  if (!id || !mongoose.isValidObjectId(id)) { res.status(400).json({ erro: 'empresa_id em falta ou inválido no token.' }); return null; }
  return String(id);
};

/** POST /api/gestor/tarefas/redistribuir/simular — nada é escrito (plano em memória, sem transação nem lock). */
exports.simularRedistribuicao = async (req, res) => {
  const empresaId = empresaDoPedido(req, res);
  if (!empresaId) return;
  const p = lerPeriodo(req.body);
  if (p.erro) return res.status(400).json({ erro: p.erro });
  try {
    const r = await R.simular(empresaId, p.desde, p.ate);
    return res.json({
      token: fazerToken(r.desde, p.ateDia, r.hash),
      desde: r.desde, ate: p.ateDia, limite_ate: p.limiteDia,
      resumo: r.resumo,
      viagens_sem_cache: r.viagens_sem_cache || 0,
      por_pessoa: r.por_pessoa,
      mudancas: r.mudancas.slice(0, MAX_LINHAS),
      mudancas_truncadas: r.mudancas.length > MAX_LINHAS,
    });
  } catch (e) {
    return responderErro(res, e, 'simularRedistribuicao');
  }
};

/** POST /api/gestor/tarefas/redistribuir/aplicar { token, avisar } — aplica o plano que foi simulado, ou 409. */
exports.aplicarRedistribuicao = async (req, res) => {
  const empresaId = empresaDoPedido(req, res);
  if (!empresaId) return;
  const tk = lerToken(req.body && req.body.token);
  if (!tk) return res.status(400).json({ erro: 'Falta simular primeiro (token inválido).' });
  if (req.body.avisar !== undefined && typeof req.body.avisar !== 'boolean') return res.status(400).json({ erro: '"avisar" tem de ser verdadeiro ou falso.' });
  if (new Date(`${tk.d}T00:00:00Z`) < R.amanha()) return res.status(400).json({ erro: 'A simulação expirou (já passou um dia). Simula de novo.', codigo: 'SIMULACAO_EXPIRADA' });
  const p = lerPeriodo({ desde: tk.d, ate: tk.a });
  if (p.erro) return res.status(400).json({ erro: p.erro });
  const avisar = req.body.avisar !== false;
  const chave = `vagas:${empresaId}`;
  const dono = await obterLock(chave, { ttlMs: 2 * 60 * 1000, esperaMs: 3000 });
  if (!dono) return res.status(409).json({ erro: 'Há outra atribuição ou redistribuição a decorrer. Tenta daqui a um minuto.', codigo: 'OCUPADO' });
  try {
    const r = await R.aplicar(empresaId, p.desde, p.ate, tk.h);
    const mudadas = r.plano.filter(({ antes, depois }) => R.diferenca(antes, depois).mudou);

    // Ofertas de vaga: as que estavam abertas numa limpeza que mudou fecham-se e reabrem-se se ainda houver vaga.
    const { reabrirOferta } = require('../utils/ofertaVaga');
    for (const { antes } of mudadas) if (antes.oferta_estado === 'aberta') await reabrirOferta(antes._id);

    // Avisos: só a quem saiu, entrou ou mudou de hora (um aviso por pessoa).
    let avisadas = 0;
    if (avisar) {
      const { notificarUtilizador } = require('../utils/notificar');
      const avisos = R.avisosDoPlano(mudadas, r.nomes.casas);
      for (const [id, txts] of avisos) {
        await notificarUtilizador(id, '🗓️ Limpezas reorganizadas', txts.slice(0, 6).join('; ') + (txts.length > 6 ? `; e mais ${txts.length - 6}.` : '.'), '/staff', { tipo: 'tarefa_reatribuida', criarInApp: true, empresa_id: empresaId });
        avisadas++;
      }
    }
    await registarAuditoria({
      utilizador_id: req.user.id,
      utilizador_nome: req.user.nome || 'Gestor',
      empresa_id: empresaId,
      acao: 'redistribuir_limpezas_futuras',
      recurso: 'tarefa',
      descricao: `Redistribuídas as limpezas futuras (desde ${p.desde.toISOString().slice(0, 10)}): mudaram ${r.resumo.mudam} de ${r.resumo.candidatas}, ${r.resumo.pessoas_afetadas} pessoa(s) afetada(s)${avisar ? `, ${avisadas} avisada(s)` : ', sem avisos'}.`,
      detalhes: { ...r.resumo, desde: p.desde.toISOString().slice(0, 10), ate: p.ateDia, avisadas, hash: r.hash },
    });
    return res.json({ mensagem: `Redistribuição aplicada: mudaram ${r.resumo.mudam} limpezas.`, resumo: r.resumo, avisadas });
  } catch (e) {
    return responderErro(res, e, 'aplicarRedistribuicao');
  } finally {
    await libertarLock(chave, dono);
  }
};
