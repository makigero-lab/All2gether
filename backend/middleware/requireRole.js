/**
 * Middleware de Controlo de Acesso por Role (RBAC) — All2gether
 *
 * Hierarquia (v1.29.0):
 *   admin  → Super Admin (dono da conta, gestão total)
 *   gestor → Gestor de Operações (gere equipa, aprova faltas, vê dashboard)
 *   staff  → Executante de limpezas (vê só as suas tarefas)
 *
 * Middlewares:
 *   isGestor — admin OU gestor (gestão operacional: propriedades, equipa, ausências)
 *   isAdmin  — só admin (ações sensíveis: criar admins, setup, etc.)
 *
 * Uso:
 *   const { isGestor, isAdmin } = require('../middleware/requireRole');
 *   router.patch('/ausencias/:id/estado', auth, isGestor, aprovar);
 *
 * Nota: o `auth` deve ser sempre chamado antes (injeta req.user com o role).
 */

/**
 * Cria um middleware que só deixa passar se o role do utilizador (req.user.role)
 * estiver na lista de roles permitidas.
 *
 * @param  {...string} rolesPermitidas — ex: 'admin', 'gestor'
 * @returns {Function} middleware Express
 */
function requireRole(...rolesPermitidas) {
  return (req, res, next) => {
    const role = req.user && req.user.role;

    if (!role) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    if (!rolesPermitidas.includes(role)) {
      return res.status(403).json({
        erro: `Acesso negado. Esta ação requer role: ${rolesPermitidas.join(' ou ')}.`,
      });
    }

    return next();
  };
}

/**
 * isGestor — permite admin e gestor.
 * O admin tem todas as permissões do gestor (para testes e supervisão).
 * Usado para: dashboard, propriedades, equipa, ausências, tarefas, webhooks, etc.
 */
const isGestor = requireRole('admin', 'gestor');

/**
 * isAdmin — ESTRITO. Só admin.
 * Usado para: criar outros admins, setup, configurações sensíveis.
 */
const isAdmin = requireRole('admin');

/**
 * isAdminOuSuporte — só o administrador, incluindo quando ele entra numa empresa por impersonação.
 * Nesse caso o token leva o role do gestor (ou do admin com role 'gestor' se não houver gestor ativo) mais `imp`
 * (id do admin, assinado pelo servidor e só emitido a admins), que `auth` expõe como `req.user.impersonado_por`.
 * Um gestor normal nunca tem `impersonado_por`. Usado nas ações sensíveis em rotas /api/gestor.
 */
const isAdminOuSuporte = (req, res, next) => {
  const u = req.user || {};
  if (!u.role) return res.status(401).json({ erro: 'Não autenticado.' });
  if (u.role === 'admin' || (u.role === 'gestor' && u.impersonado_por)) return next();
  return res.status(403).json({ erro: 'Acesso negado. Esta ação é só para o administrador.', codigo: 'SO_ADMIN' });
};

/**
 * isParceiro — só parceiro (utilizador externo B2B).
 * Usado para: portal de parceiros (criar propriedades manuais, agendar limpezas).
 * HF17 (Fase 3) — Portal de Parceiros.
 */
const isParceiro = requireRole('parceiro');

/**
 * isFornecedor — só fornecedor (lavandaria).
 * FIX (portal lavandaria) — Portal do Fornecedor para gestão de roupa.
 * Vê tarefas dos próximos 7 dias e marca roupa_entregue.
 */
const isFornecedor = requireRole('fornecedor');

// Atalhos legacy (compatibilidade — requireManager = isGestor).
const requireManager = isGestor;
const requireAdmin = isAdmin;
const requireStaff = requireRole('staff', 'gestor');

module.exports = {
  requireRole,
  isGestor,
  isAdmin,
  isAdminOuSuporte,
  isParceiro,
  isFornecedor,
  // Legacy (não quebrar código existente)
  requireManager,
  requireAdmin,
  requireStaff,
};
