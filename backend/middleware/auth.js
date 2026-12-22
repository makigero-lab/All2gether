/**
 * Middleware de Autenticação (JWT) — All2gether
 *
 * Lê o token do header `Authorization: Bearer <token>`, verifica-o e injeta
 * o payload em `req.user` ({ id, role, empresa_id }).
 *
 * Comportamento (ESTRITO — sem fallback legacy):
 *   - Se o token for válido → `req.user` fica preenchido e o pedido continua.
 *   - Se faltar o header / token malformado / token inválido ou expirado →
 *     responde 401 e o pedido pára.
 *
 * v1.10.0: o fallback legacy `x-empresa-id` foi REMOVIDO. O frontend está
 * 100% com JWT, pelo que qualquer pedido sem token válido é recusado.
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Utilizador = require('../models/Utilizador');
const Empresa = require('../models/Empresa');

// SEGURANÇA (fail-closed): o segredo dos JWT é OBRIGATÓRIO (>= 32 caracteres) em qualquer ambiente, sem
// reserva escrita no código. Só nos testes automáticos (NODE_ENV=test), sem segredo definido, se gera um
// aleatório por processo (os testes assinam os tokens com o JWT_SECRET exportado daqui).
const MIN_SEGREDO_JWT = 32;
// Antigo valor de exemplo (público no repositório): nunca aceite, mesmo que alguém o tenha copiado para o .env.
const SEGREDOS_PUBLICOS = new Set(['all2gether-dev-secret-change-me']);

function resolverSegredoJwt(env = process.env) {
  const segredo = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET : '';
  // Valida sem os espaços das pontas, mas assina com o valor tal como está (não invalida os tokens já emitidos).
  const limpo = segredo.trim();
  if (limpo.length >= MIN_SEGREDO_JWT && !SEGREDOS_PUBLICOS.has(limpo)) return segredo;
  if (env.NODE_ENV === 'test') return crypto.randomBytes(48).toString('hex');
  throw new Error(
    `JWT_SECRET em falta, demasiado curto (mín. ${MIN_SEGREDO_JWT} caracteres) ou igual ao valor de exemplo. ` +
      'Defina-o no .env (local) ou nas variáveis de ambiente do servidor. Gerar com: ' +
      'node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
  );
}
const JWT_SECRET = resolverSegredoJwt();

function extrairToken(req) {
  const header = req.header('authorization') || req.header('Authorization');
  if (!header) return null;
  // Formato esperado: "Bearer <token>"
  const partes = header.split(' ');
  if (partes.length === 2 && /^bearer$/i.test(partes[0])) {
    return partes[1];
  }
  return null;
}

// Verificação ÚNICA do JWT (assinatura, expiração e algoritmo). Devolve o
// payload ou null. Partilhada com o limitador global (utils/limiteGlobal.js)
// para que ambos aceitem exatamente os mesmos tokens.
function verificarJwt(token) {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

// SEGURANÇA (A4): o JWT dura vários dias, por isso confirmamos a cada pedido, contra a BD, que o utilizador
// continua ativo, não foi eliminado, e que o perfil (role), a empresa e a versão da sessão do token continuam
// a ser os da BD (ex.: gestor passado a staff não continua a agir como gestor com o token antigo).
// Cache curta (30 s) para não sobrecarregar a BD; 0 em testes para resultados determinísticos.
const CACHE_TTL_MS = process.env.NODE_ENV === 'test' ? 0 : 30 * 1000;
const cacheUtilizadores = new Map(); // chave -> { valor, ate }

function guardarEmCache(chave, valor, agora) {
  if (CACHE_TTL_MS > 0) {
    if (cacheUtilizadores.size > 5000) cacheUtilizadores.clear();
    cacheUtilizadores.set(chave, { valor, ate: agora + CACHE_TTL_MS });
  }
  return valor;
}

/** Id de empresa normalizado: os tokens antigos podem trazer "undefined"/"null" em texto. */
function idOuNull(v) {
  if (v === undefined || v === null) return null;
  const s = String(v);
  return s === '' || s === 'undefined' || s === 'null' ? null : s;
}

/** Estado atual do utilizador na BD (ou null se não existir), com a mesma cache curta. */
async function estadoDoUtilizador(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const agora = Date.now();
  const chaveCache = `${String(id)}:u`;
  const emCache = cacheUtilizadores.get(chaveCache);
  if (emCache && emCache.ate > agora) return emCache.valor;

  const u = await Utilizador.findById(id).select('ativo eliminado_em role empresa_id sessao_versao').lean();
  let estado = null;
  if (u) {
    // Empresa desativada (ex.: eliminação agendada): os utilizadores não entram, nem com um JWT antigo.
    // O Super Admin fica de fora (e as sessões de suporte: ver sessaoValida).
    let empresaAtiva = true;
    if (u.role !== 'admin' && u.empresa_id) {
      const e = await Empresa.findById(u.empresa_id).select('ativa').lean();
      if (e && e.ativa === false) empresaAtiva = false;
    }
    estado = {
      ativo: u.ativo !== false && !u.eliminado_em,
      role: u.role,
      empresa_id: idOuNull(u.empresa_id),
      sessao_versao: Number(u.sessao_versao) || 0,
      empresaAtiva,
    };
  }
  return guardarEmCache(chaveCache, estado, agora);
}

/**
 * O token ainda corresponde ao utilizador da BD?
 *   - conta ativa e não eliminada; empresa ativa (exceto sessões de suporte);
 *   - role e empresa do token iguais aos da BD (a empresa não se exige ao Super Admin);
 *   - versão da sessão (`sv`, 0 nos tokens antigos) igual à da BD: sobe ao mudar password, email, role ou empresa.
 * Exceção: na sessão de suporte numa empresa sem gestor, o Super Admin entra com o PRÓPRIO id, role 'gestor'
 * e a empresa escolhida (superAdminController.impersonarGestor): aí o role/empresa do token diferem da BD de
 * propósito, e é o `adminDaImpersonacaoAtivo` que garante que continua a ser um admin ativo.
 */
function sessaoValida(payload, estado) {
  if (!estado || !estado.ativo) return false;
  const suporte = Boolean(payload.imp);
  if (!suporte && !estado.empresaAtiva) return false;
  const adminComOProprioId = suporte && String(payload.imp) === String(payload.id);
  if (!adminComOProprioId) {
    if (payload.role !== estado.role) return false;
    // O Super Admin (role 'admin' no token E na BD) trabalha sobre várias empresas por natureza: a empresa do
    // token não lhe dá mais poder do que o role já dá, por isso não se exige que seja a da BD.
    const superAdmin = estado.role === 'admin';
    if (!superAdmin && idOuNull(payload.empresa_id) !== estado.empresa_id) return false;
  }
  if ((Number(payload.sv) || 0) !== estado.sessao_versao) return false;
  return true;
}

/**
 * Sessão de suporte (impersonação): o token continua a valer 2 h, por isso confirma-se também que o ADMIN por trás
 * (`imp`) existe, está ativo, não foi eliminado e continua a ser admin. Mesma cache curta da verificação normal.
 */
async function adminDaImpersonacaoAtivo(impId) {
  if (!mongoose.isValidObjectId(impId)) return false;
  const agora = Date.now();
  const chaveCache = `${String(impId)}:imp`;
  const emCache = cacheUtilizadores.get(chaveCache);
  if (emCache && emCache.ate > agora) return emCache.valor;
  const u = await Utilizador.findById(impId).select('ativo eliminado_em role').lean();
  const ok = Boolean(u && u.role === 'admin' && u.ativo !== false && !u.eliminado_em);
  return guardarEmCache(chaveCache, ok, agora);
}

async function auth(req, res, next) {
  const token = extrairToken(req);

  if (!token) {
    return res.status(401).json({
      erro: 'Autenticação obrigatória. Envie Authorization: Bearer <token>.',
    });
  }

  const payload = verificarJwt(token);
  if (!payload) {
    return res.status(401).json({ erro: 'Token inválido ou expirado.' });
  }

  try {
    if (!sessaoValida(payload, await estadoDoUtilizador(payload.id)) || (payload.imp && !(await adminDaImpersonacaoAtivo(payload.imp)))) {
      return res.status(401).json({ erro: 'Sessão inválida. Inicie sessão novamente.' });
    }
  } catch (err) {
    console.error('❌ auth: falha a validar utilizador:', err.message);
    return res.status(503).json({ erro: 'Serviço temporariamente indisponível.' });
  }

  req.user = {
    id: payload.id,
    role: payload.role,
    empresa_id: payload.empresa_id,
    ...(payload.imp ? { impersonado_por: payload.imp } : {}),
  };
  return next();
}

module.exports = { auth, JWT_SECRET, extrairToken, verificarJwt, resolverSegredoJwt, sessaoValida };
