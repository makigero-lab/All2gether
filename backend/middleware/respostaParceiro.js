const { limparParaParceiro } = require('../utils/dadosParaParceiro');

/**
 * Para o role `parceiro`, toda a resposta JSON passa por limparParaParceiro (ver utils/dadosParaParceiro.js).
 * Decide no momento da resposta, porque o req.user só existe depois do middleware de auth de cada rota.
 */
function respostaParceiro(req, res, next) {
  const json = res.json.bind(res);
  res.json = (corpo) => {
    if (req.user && req.user.role === 'parceiro' && corpo && typeof corpo === 'object') {
      return json(limparParaParceiro(JSON.parse(JSON.stringify(corpo))));
    }
    return json(corpo);
  };
  next();
}

module.exports = respostaParceiro;
