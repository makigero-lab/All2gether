/** Token de «admin a entrar na empresa por impersonação»: o do gestor, mais `imp` (um admin real e ativo, como o emite POST /api/admin/empresas/:id/impersonar). */
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');
const Empresa = require('../models/Empresa');
const Utilizador = require('../models/Utilizador');

let adminId = null;
async function adminReal() {
  if (adminId && (await Utilizador.exists({ _id: adminId }))) return adminId;
  const e = await Empresa.create({ nome: 'Sistema-imp' });
  const a = await Utilizador.create({ nome: 'AdminImp', email: `adminimp${Date.now()}@x.pt`, password_hash: 'x', empresa_id: e._id, role: 'admin', ativo: true });
  adminId = a._id;
  return adminId;
}

async function comoAdmin(tokenDoGestor) {
  const p = jwt.decode(tokenDoGestor);
  return jwt.sign({ id: p.id, role: p.role, empresa_id: p.empresa_id, imp: String(await adminReal()) }, JWT_SECRET, { expiresIn: '1h' });
}

module.exports = { comoAdmin };
