const { limparParaEquipa } = require('../utils/dadosParaEquipa');

/**
 * Para o role `staff`, toda a resposta JSON passa por limparParaEquipa (ver utils/dadosParaEquipa.js).
 * Decide no momento da resposta, porque o req.user só existe depois do middleware de auth de cada rota.
 * Gestor, proprietário e lavandaria não são afetados.
 */
function respostaEquipa(req, res, next) {
  const json = res.json.bind(res);
  res.json = (corpo) => {
    if (req.user && req.user.role === 'staff' && corpo && typeof corpo === 'object') {
      return json(limparParaEquipa(JSON.parse(JSON.stringify(corpo))));
    }
    return json(corpo);
  };
  next();
}

module.exports = respostaEquipa;
