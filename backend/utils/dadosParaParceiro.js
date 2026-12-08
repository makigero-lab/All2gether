/**
 * O que o proprietário (role `parceiro`) pode ver de uma tarefa. Um só sítio, aplicado a TODAS as respostas JSON
 * dos endpoints `/api/parceiro/*` (ver middleware/respostaParceiro.js), como o filtro da equipa.
 *
 *  - `observacoes` da tarefa é um campo partilhado: o gestor também o escreve (limpeza avulsa, notas internas).
 *    Só volta ao proprietário quando a tarefa nasceu de uma reserva/pedido DELE (`origem_parceiro === true`).
 *    Nas outras fica vazio (fail closed: sem a marca, não vai).
 */
function pareceTarefa(o) {
  return 'propriedade_id' in o && 'estado' in o && 'tipo' in o;
}

/** Percorre a resposta (já em JSON simples) e aplica as regras. Devolve uma cópia. */
function limparParaParceiro(valor) {
  if (Array.isArray(valor)) return valor.map(limparParaParceiro);
  if (!valor || typeof valor !== 'object') return valor;
  const o = {};
  for (const [k, v] of Object.entries(valor)) o[k] = limparParaParceiro(v);
  if (pareceTarefa(valor) && 'observacoes' in valor && valor.origem_parceiro !== true) o.observacoes = '';
  return o;
}

module.exports = { limparParaParceiro };
