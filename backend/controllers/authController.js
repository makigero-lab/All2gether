/**
 * Auth Controller — All2gether
 *
 * Autenticação com JWT + bcrypt.
 *
 * Endpoint: POST /api/auth/login
 *   Recebe { email, password }, valida as credenciais e devolve um JWT
 *   com { id, role, empresa_id }.
 */

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const Utilizador = require('../models/Utilizador');
const Tarefa = require('../models/Tarefa');
const Ausencia = require('../models/Ausencia');
const Propriedade = require('../models/Propriedade');
const { JWT_SECRET } = require('../middleware/auth');
const { comMembro } = require('../utils/equipaTarefa');
const { moradaParaApi } = require('../utils/calendarioExterno/moradaCurta');

// Tempo de expiração do token (pode ser overridden por env).
const TOKEN_EXPIRACAO = process.env.JWT_EXPIRACAO || '7d';

/**
 * Junta `equipa_nomes` a cada tarefa: [{ _id, nome, responsavel }] (responsável
 * primeiro). Só o nome (sem contactos): é para o staff saber com quem trabalha.
 */
async function juntarNomesEquipa(tarefas, meuId = null) {
  const { idsEquipa } = require('../utils/equipaTarefa');
  const Utilizador = require('../models/Utilizador');
  const todos = new Set();
  for (const t of tarefas) idsEquipa(t).forEach((i) => todos.add(i));
  if (todos.size === 0) return tarefas.map((t) => ({ ...t, equipa_nomes: [] }));
  const us = await Utilizador.find({ _id: { $in: [...todos] } }).select('nome').lean();
  const nomes = new Map(us.map((u) => [String(u._id), u.nome]));
  return tarefas.map((t) => {
    const ids = idsEquipa(t);
    return {
      ...t,
      equipa_nomes: ids.map((id, i) => ({ _id: id, nome: nomes.get(id) || 'Colega', responsavel: i === 0, eu: !!meuId && String(meuId) === id })),
    };
  });
}

/**
 * POST /api/auth/login
 *
 * Body: { email, password }
 *
 * Resposta 200:
 *   {
 *     "token": "<jwt>",
 *     "utilizador": { "id", "nome", "email", "role", "empresa_id" }
 *   }
 *
 * Respostas de erro:
 *   400 — email/password em falta
 *   401 — credenciais inválidas / utilizador inativo / sem password definida
 *   500 — erro interno
 */
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res
        .status(400)
        .json({ erro: 'Email e password são obrigatórios.' });
    }

    // Procura o utilizador por email (único).
    const utilizador = await Utilizador.findOne({
      email: String(email).toLowerCase().trim(),
    });

    // Mensagem genérica para não revelar se o email existe ou não.
    const MSG_INVALIDAS = 'Credenciais inválidas.';

    if (!utilizador) {
      return res.status(401).json({ erro: MSG_INVALIDAS });
    }

    if (!utilizador.ativo) {
      return res
        .status(401)
        .json({ erro: 'Utilizador inativo. Contacta o gestor.' });
    }

    if (!utilizador.password_hash) {
      // Utilizador migrado sem password (ex.: criado antes do auth).
      return res.status(401).json({
        erro: 'Ainda não tem password definida. Contacta o gestor.',
      });
    }

    // Verifica a password contra a hash bcrypt.
    const passwordOk = await bcrypt.compare(password, utilizador.password_hash);
    if (!passwordOk) {
      return res.status(401).json({ erro: MSG_INVALIDAS });
    }

    // Prompt 116 — Bloqueia o login se a empresa estiver inativa (ativa: false).
    // O Super Admin (role 'admin') é exceção — pode sempre entrar para
    // reativar a empresa. O admin não tem empresa_id de operações.
    if (utilizador.role !== 'admin' && utilizador.empresa_id) {
      const Empresa = require('../models/Empresa');
      const empresa = await Empresa.findById(utilizador.empresa_id).select('ativa').lean();
      if (empresa && empresa.ativa === false) {
        return res.status(403).json({
          erro: 'A tua empresa está desativada. Contacta o suporte.',
        });
      }
    }

    // Gera o JWT com o payload essencial.
    const token = jwt.sign(
      {
        id: String(utilizador._id),
        role: utilizador.role,
        empresa_id: String(utilizador.empresa_id),
        sv: Number(utilizador.sessao_versao) || 0, // versão da sessão: ver middleware/auth.js
      },
      JWT_SECRET,
      { expiresIn: TOKEN_EXPIRACAO }
    );

    return res.status(200).json({
      token,
      utilizador: {
        id: String(utilizador._id),
        nome: utilizador.nome,
        email: utilizador.email,
        role: utilizador.role,
        empresa_id: String(utilizador.empresa_id),
      },
    });
  } catch (err) {
    console.error('❌ login:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * GET /api/auth/me  (requer JWT)
 * Devolve os dados do utilizador autenticado (a partir do token).
 *
 * Resposta 200: { utilizador: { id, nome, email, role, empresa_id } }
 */
exports.me = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }
    const utilizador = await Utilizador.findById(req.user.id).select(
      '-password_hash'
    );
    if (!utilizador) {
      return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    }
    return res.status(200).json({
      utilizador: {
        id: String(utilizador._id),
        nome: utilizador.nome,
        email: utilizador.email,
        role: utilizador.role,
        empresa_id: String(utilizador.empresa_id),
        // Só o do próprio (a rota usa o id do token).
        telefone: utilizador.telefone || '',
        // Sessão de suporte: o administrador entrou na empresa por impersonação (o ecrã trata-o como admin).
        ...(req.user.impersonado_por ? { sessao_admin: true } : {}),
      },
    });
  } catch (err) {
    console.error('❌ me:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * PATCH /api/auth/me  (requer JWT)
 * O utilizador atualiza o seu próprio telemóvel (qualquer perfil).
 * Body: { telefone: string }  (vazio apaga; máx. 30 caracteres)
 */
exports.atualizarMe = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }
    // Sessão de suporte (impersonação) não altera dados da conta de outra pessoa.
    if (req.user.impersonado_por) {
      return res.status(403).json({ erro: 'Numa sessão de suporte não é possível alterar o perfil.' });
    }
    const { telefone } = req.body || {};
    if (typeof telefone !== 'string') {
      return res.status(400).json({ erro: 'Telemóvel inválido.' });
    }
    const limpo = telefone.trim();
    if (limpo.length > 30) {
      return res.status(400).json({ erro: 'Telemóvel inválido (máximo 30 caracteres).' });
    }
    // Só dígitos, espaços e + - ( ). Vazio apaga.
    if (limpo && !/^[0-9 +()-]+$/.test(limpo)) {
      return res.status(400).json({ erro: 'Telemóvel inválido: usa só números, espaços e + - ( ).' });
    }
    const utilizador = await Utilizador.findByIdAndUpdate(
      req.user.id,
      { $set: { telefone: limpo } },
      { new: true }
    ).select('telefone');
    if (!utilizador) {
      return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    }
    return res.status(200).json({ telefone: utilizador.telefone || '' });
  } catch (err) {
    console.error('❌ atualizarMe:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * GET /api/auth/me/calendario (requer JWT)
 *
 * Devolve o calendário pessoal do utilizador autenticado:
 *   - Tarefas atribuídas a ele (a partir de hoje), com populate da propriedade.
 *   - Ausências dele (a partir de hoje).
 *
 * Resposta 200: { tarefas: [...], ausencias: [...] }
 */
exports.meuCalendario = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const utilizadorId = req.user.id;

    // Data de hoje em meia-noite UTC.
    const agora = new Date();
    const hoje = new Date(
      Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate())
    );

    // Tarefas do utilizador a partir de hoje (não canceladas).
    const tarefas = await Tarefa.find(comMembro({
      data: { $gte: hoje },
      estado: { $ne: 'cancelada' },
    }, utilizadorId))
      .populate({ path: 'propriedade_id', select: 'nome' })
      .sort({ data: 1 })
      // Listagem leve: as fotos (base64) só vão no detalhe/prova.
      .select('-fotos_conclusao -avarias.fotos')
      .lean();

    // Ausências do utilizador a partir de hoje.
    const ausencias = await Ausencia.find({
      utilizador_id: utilizadorId,
      data_fim: { $gte: hoje },
    })
      .sort({ data_inicio: 1 })
      .lean();

    return res.status(200).json({ tarefas: await juntarNomesEquipa(tarefas, utilizadorId), ausencias });
  } catch (err) {
    console.error('❌ meuCalendario:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * GET /api/auth/me/tarefas (requer JWT)
 *
 * Devolve as tarefas de HOJE do utilizador autenticado, com populate da
 * propriedade (nome, morada, coordenadas). Usado pelo /staff (mobile).
 *
 * Resposta 200: { tarefas: [...] }
 */
exports.minhasTarefas = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const agora = new Date();
    const hoje = new Date(
      Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate())
    );

    // Prompt 131 — Inclui tarefas dos últimos 30 dias + futuras, para o staff
    // poder navegar para dias anteriores e rever tarefas concluídas.
    const limitePassado = new Date(hoje.getTime() - 30 * 24 * 60 * 60 * 1000);

    const tarefas = await Tarefa.find(comMembro({
      data: { $gte: limitePassado },
      estado: { $ne: 'cancelada' },
    }, req.user.id))
      .populate({ path: 'propriedade_id', select: 'nome morada morada_estruturada coordenadas checklist capacidade_hospedes observacoes fornecedor_id tipologia kit_roupa_ajuste' })
      .sort({ data: 1 })
      // Listagem leve: as fotos (base64) só vão no detalhe/prova.
      .select('-fotos_conclusao -avarias.fotos')
      .lean();

    // Prompt 139 — Cálculo on-the-fly de tempo_viagem_minutos para tarefas
    // antigas (mesma lógica do getDadosCalendario).
    const { calcularTempoViagem } = require('../utils/scheduler');
    const tarefasComViagem = tarefas.map((t) => {
      if (t.tempo_viagem_minutos && Number(t.tempo_viagem_minutos) > 0) {
        return t;
      }
      if (!t.utilizador_id || !t.propriedade_id) {
        return { ...t, tempo_viagem_minutos: 0 };
      }
      const diaTarefa = new Date(t.data);
      const diaStr = diaTarefa.toISOString().slice(0, 10);
      const tarefaAnterior = tarefas.find((outra) => {
        if (String(outra._id) === String(t._id)) return false;
        if (!outra.utilizador_id || !outra.propriedade_id) return false;
        // (todas as tarefas desta lista são do próprio utilizador, responsável ou não)
        const diaOutra = new Date(outra.data).toISOString().slice(0, 10);
        return diaOutra === diaStr && new Date(outra.data).getTime() < diaTarefa.getTime();
      });
      if (tarefaAnterior && tarefaAnterior.propriedade_id?.coordenadas && t.propriedade_id?.coordenadas) {
        const viagem = calcularTempoViagem(
          tarefaAnterior.propriedade_id.coordenadas,
          t.propriedade_id.coordenadas
        );
        return { ...t, tempo_viagem_minutos: viagem };
      }
      return { ...t, tempo_viagem_minutos: 0 };
    });

    // Rua e localidade da casa para distinguir casas com o mesmo nome (a morada já é mostrada à staff).
    const comMorada = tarefasComViagem.map((t) => {
      const p = t.propriedade_id;
      if (!p || typeof p !== 'object') return t;
      const { morada_estruturada, ...resto } = p;
      return { ...t, propriedade_id: { ...resto, ...moradaParaApi(p) } };
    });
    // Kit de roupa limpa (só casas com lavandaria): o resultado, não a regra nem o ajuste.
    await require('../utils/kitRoupaServico').anexarKits(comMorada, req.user.empresa_id);
    return res.status(200).json({ tarefas: await juntarNomesEquipa(comMorada, req.user.id) });
  } catch (err) {
    console.error('❌ minhasTarefas:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * GET /api/auth/me/tarefas/:id (requer JWT)
 *
 * Devolve o detalhe de uma tarefa do utilizador autenticado.
 * Valida que a tarefa pertence ao utilizador.
 *
 * Resposta 200: { tarefa: { ... } }
 */
exports.minhaTarefaDetalhe = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ erro: 'Não autenticado.' });
    }

    const { id } = req.params;
    const mongoose = require('mongoose');
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ erro: 'ID inválido.' });
    }

    const tarefa = await Tarefa.findOne(comMembro({ _id: id }, req.user.id))
      // Prompt 114 — Inclui capacidade_hospedes para destaque no detalhe.
      // Prompt 133 — Inclui modelo_checklist_id e observacoes.
      .populate({ path: 'propriedade_id', select: 'nome morada coordenadas checklist capacidade_hospedes observacoes modelo_checklist_id fornecedor_id tipologia kit_roupa_ajuste' })
      .lean();

    if (!tarefa) {
      return res.status(404).json({ erro: 'Tarefa não encontrada.' });
    }

    // Prompt 135 — Se a tarefa não tem checklist_dinamica mas a propriedade
    // tem modelo_checklist_id, injeta o snapshot on-the-fly. Isto garante que
    // tarefas criadas antes de o modelo ser associado também mostram a
    // checklist dinâmica. O snapshot é guardado na tarefa para persistência.
    if (
      (!tarefa.checklist_dinamica || tarefa.checklist_dinamica.length === 0) &&
      tarefa.propriedade_id?.modelo_checklist_id
    ) {
      try {
        const ModeloChecklist = require('../models/ModeloChecklist');
        const modelo = await ModeloChecklist.findById(tarefa.propriedade_id.modelo_checklist_id).lean();
        if (modelo && Array.isArray(modelo.seccoes) && modelo.seccoes.length > 0) {
          tarefa.checklist_dinamica = modelo.seccoes.map((sec) => ({
            nome: sec.nome,
            items: (sec.items || []).map((item) => ({
              texto: item,
              concluido: false,
            })),
          }));
          // Persiste o snapshot na tarefa (para futuras visualizações não
          // precisarem de voltar a procurar o modelo).
          await Tarefa.updateOne(
            { _id: tarefa._id },
            { $set: { checklist_dinamica: tarefa.checklist_dinamica } }
          );
          console.log(`[minhaTarefaDetalhe] Checklist dinâmica injetada na tarefa ${tarefa._id} a partir do modelo ${modelo._id}.`);
        }
      } catch (chkErr) {
        console.error('⚠️  minhaTarefaDetalhe: erro ao injetar checklist dinâmica:', chkErr.message);
      }
    }

    // Prompt 139 — Cálculo on-the-fly de tempo_viagem_minutos se a tarefa não
    // tem o campo preenchido. Procura a tarefa anterior do mesmo staff no
    // mesmo dia e calcula a viagem Haversine.
    if ((!tarefa.tempo_viagem_minutos || Number(tarefa.tempo_viagem_minutos) === 0) && tarefa.propriedade_id?.coordenadas) {
      try {
        const { calcularTempoViagem, obterRangeDia } = require('../utils/scheduler');
        const range = obterRangeDia(new Date(tarefa.data));
        const tarefaAnterior = await Tarefa.findOne(comMembro({
          data: { $gte: range.start, $lt: tarefa.data },
          estado: { $nin: ['cancelada'] },
        }, req.user.id))
          .populate({ path: 'propriedade_id', select: 'coordenadas' })
          .sort({ data: -1 })
          .lean();
        if (tarefaAnterior && tarefaAnterior.propriedade_id?.coordenadas) {
          tarefa.tempo_viagem_minutos = calcularTempoViagem(
            tarefaAnterior.propriedade_id.coordenadas,
            tarefa.propriedade_id.coordenadas
          );
        } else {
          tarefa.tempo_viagem_minutos = 0;
        }
      } catch (viagemErr) {
        console.error('⚠️  minhaTarefaDetalhe: erro ao calcular tempo_viagem:', viagemErr.message);
        tarefa.tempo_viagem_minutos = tarefa.tempo_viagem_minutos || 0;
      }
    }

    await require('../utils/kitRoupaServico').anexarKits([tarefa], req.user.empresa_id);
    const [comEquipa] = await juntarNomesEquipa([tarefa], req.user.id);
    // Avarias por resolver nesta casa (reportadas noutras limpezas): aviso no detalhe.
    try {
      const pid = tarefa.propriedade_id && tarefa.propriedade_id._id;
      comEquipa.avarias_abertas_casa = pid && tarefa.tipo === 'limpeza'
        ? await require('../utils/avarias').avariasAbertasDaCasa(pid, tarefa._id)
        : [];
    } catch (e) {
      comEquipa.avarias_abertas_casa = [];
    }
    return res.status(200).json({ tarefa: comEquipa });
  } catch (err) {
    console.error('❌ minhaTarefaDetalhe:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * PATCH /api/auth/me/tarefas/:id/concluir (requer JWT)
 *
 * Marca uma tarefa como concluída. Guarda observações e checklist
 * preenchida pelo staff.
 *
 * Body: { observacoes?: string, checklist_concluida?: boolean }
 *
 * Resposta 200: { tarefa: { ... } }
 */
exports.concluirMinhaTarefa = (req, res) => {
  // Mesma regra do /api/staff/tarefas/:id/concluir (inclui as fotos obrigatórias): este
  // caminho não pode ser um atalho para concluir sem prova.
  return require('./staffController').concluirTarefa(req, res);
};

/* ------------------------------------------------------------------ */
/* Single Sign-On (SSO) com o portal Autocell                          */
/* ------------------------------------------------------------------ */

// Tokens SSO já consumidos (hash -> expiração). Em memória: protege contra
// reutilização dentro da janela de validade numa instância.
const tokensSsoUsados = new Map();
function registarTokenSsoUsado(token) {
  const agora = Date.now();
  for (const [h, ate] of tokensSsoUsados) {
    if (ate <= agora) tokensSsoUsados.delete(h);
  }
  const hash = require('crypto').createHash('sha256').update(String(token)).digest('hex');
  if (tokensSsoUsados.has(hash)) return false;
  tokensSsoUsados.set(hash, agora + 15 * 60 * 1000);
  return true;
}

/**
 * GET /api/auth/sso  (PÚBLICO — sem auth, validado por segredo partilhado)
 *
 * Single Sign-On: permite que o portal central "Autocell" inicie a sessão
 * de um administrador no All2gether sem re-pedir credenciais.
 *
 * Funciona em DOIS modos, consoante quem chama:
 *
 *  • Modo REDIRECT (padrão, retrocompatível) — acesso direto pelo browser:
 *      GET /api/auth/sso?token=<jwt_externo>
 *    Valida o token, define cookies httpOnly no backend e faz res.redirect
 *    para FRONTEND_URL/admin (ou /login?erro=sso_falhou em caso de erro).
 *    ⚠️ Só funciona se backend e frontend partilharem o mesmo domínio
 *    registável (cookie cross-origin não é guardado pelo browser em
 *    domínios diferentes — Render + Vercel têm este problema).
 *
 *  • Modo JSON (para proxy do Next.js) — quando o pedido inclui
 *    ?json=true OU o header Accept: application/json:
 *      GET /api/auth/sso?token=<jwt_externo>&json=true
 *    Valida o token e devolve { sucesso: true, token: <jwt_interno> } SEM
 *    definir cookies nem redirecionar. O frontend (proxy route Next.js)
 *    recebe este JSON, define os cookies no DOMÍNIO do frontend (que o
 *    browser aceita) e faz o redirect final para /admin. Esta é a solução
 *    para deploys cross-domain (backend Render + frontend Vercel).
 *
 * Fluxo completo (modo JSON, recomendado para produção):
 *   1. Autocell redireciona o browser para:
 *        https://app.all2gether.pt/api/auth/sso?token=<jwt_externo>
 *   2. A proxy route do Next.js faz fetch ao backend:
 *        GET https://all2gether.onrender.com/api/auth/sso?token=...&json=true
 *   3. O backend valida o JWT externo (AUTOCELL_SSO_SECRET), procura o
 *      admin por email, gera o JWT interno e devolve JSON.
 *   4. A proxy route do Next.js define os cookies httpOnly no domínio do
 *      frontend (all2gether_token + all2gether_admin_token) e redireciona
 *      para /admin.
 *
 * Segurança:
 *   - O JWT externo é validado com um segredo DIFERENTE do JWT_SECRET interno
 *     (AUTOCELL_SSO_SECRET). Isto isola a confiança: se o segredo SSO for
 *     comprometido, os tokens internos do All2gether continuam seguros.
 *   - Apenas role 'admin' é aceite via SSO (princípio do minimizar).
 *   - No modo REDIRECT, sameSite='lax' é obrigatório para que o cookie viaje
 *     no redirect top-level cross-origin.
 *   - No modo JSON, a proxy route do Next.js é responsável pelos cookies
 *     (mesmo domínio do frontend → sem restrições cross-origin).
 *
 * Query params:
 *   - token: JWT externo assinado pelo Autocell com AUTOCELL_SSO_SECRET.
 *   - json: se "true" (ou header Accept: application/json), devolve JSON em
 *     vez de redirect+cookies.
 *
 * Resposta (modo REDIRECT): redirect 302 para FRONTEND_URL/admin (sucesso)
 *   ou FRONTEND_URL/login?erro=sso_falhou (falha).
 * Resposta (modo JSON): 200 { sucesso: true, token: <jwt_interno> } ou
 *   401 { sucesso: false, erro: "..." }.
 */
exports.ssoLogin = async (req, res) => {
  const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
  const SSO_SECRET = process.env.AUTOCELL_SSO_SECRET;

  // Deteta o modo JSON: query ?json=true OU header Accept: application/json.
  // O proxy do Next.js usa este modo para poder definir os cookies no domínio
  // do frontend (não no do backend cross-origin).
  const acceptHeader = String(req.header('accept') || req.header('Accept') || '');
  const modoJson =
    String(req.query.json || '').toLowerCase() === 'true' ||
    acceptHeader.toLowerCase().includes('application/json');

  // Helpers de resposta consoante o modo.
  const responderErro = (motivo) => {
    console.warn(`⚠️  ssoLogin: ${motivo}`);
    if (modoJson) {
      return res.status(401).json({ sucesso: false, erro: 'sso_falhou' });
    }
    return res.redirect(302, `${FRONTEND_URL}/login?erro=sso_falhou`);
  };

  try {
    const token = req.query.token;

    // 1. Token em falta ou SSO desativado (segredo não configurado).
    if (!token || !SSO_SECRET) {
      return responderErro(
        !token
          ? 'token em falta na query string.'
          : 'AUTOCELL_SSO_SECRET não configurado.'
      );
    }

    // 2. Valida o JWT externo com o segredo partilhado do Autocell.
    // SEGURANÇA: só HS256 e idade máxima de 10 min (o Autocell emite tokens
    // de 5 min com iat; maxAge também rejeita tokens sem iat).
    let payload;
    try {
      payload = jwt.verify(token, SSO_SECRET, {
        algorithms: ['HS256'],
        maxAge: '10m',
      });
    } catch (err) {
      return responderErro(`token SSO inválido/expirado: ${err.message}`);
    }

    // Anti-replay: cada token SSO só pode ser usado uma vez.
    if (!registarTokenSsoUsado(token)) {
      return responderErro('token SSO já utilizado (replay).');
    }

    // 3. Extrai o email do payload (suporta email ou sub — convenção JWT).
    const email = String(payload.email || payload.sub || '').toLowerCase().trim();
    if (!email) {
      return responderErro('payload SSO sem email/sub.');
    }

    // 4. Procura o utilizador — apenas role 'admin' pode entrar via SSO.
    const utilizador = await Utilizador.findOne({ email, role: 'admin' });

    if (!utilizador || !utilizador.ativo) {
      return responderErro(`admin não encontrado/inativo para <${email}>.`);
    }

    // 5. Gera o JWT interno do All2gether (mesmo padrão do login normal).
    const tokenInterno = jwt.sign(
      {
        id: String(utilizador._id),
        role: utilizador.role,
        empresa_id: String(utilizador.empresa_id),
        sv: Number(utilizador.sessao_versao) || 0, // versão da sessão: ver middleware/auth.js
      },
      JWT_SECRET,
      { expiresIn: TOKEN_EXPIRACAO }
    );

    console.log(`✅ ssoLogin: admin <${email}> autenticado via SSO (Autocell) [modo ${modoJson ? 'JSON' : 'REDIRECT'}].`);

    // 6a. Modo JSON: devolve o token para a proxy route do Next.js definir
    //     os cookies no domínio do frontend (solução cross-domain).
    if (modoJson) {
      return res.status(200).json({ sucesso: true, token: tokenInterno });
    }

    // 6b. Modo REDIRECT (padrão, retrocompatível): define os cookies httpOnly
    //     no backend e redireciona para o /admin. Só funciona se backend e
    //     frontend partilharem o mesmo domínio registável.
    const opcoesCookie = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60, // 7 dias (em segundos)
    };

    // Cookie de sessão principal (lido pelo middleware do frontend).
    res.cookie('all2gether_token', tokenInterno, opcoesCookie);
    // Cookie de marcação de admin (conforme especificação do SSO). Também
    // usado como backup de impersonação: se este admin impersonar um gestor
    // depois, o token de admin já está guardado e o "Voltar a Admin" funciona.
    res.cookie('all2gether_admin_token', tokenInterno, opcoesCookie);

    // 7. Redireciona para o painel de administração do frontend.
    return res.redirect(302, `${FRONTEND_URL}/admin`);
  } catch (err) {
    console.error('❌ ssoLogin:', err.message);
    return responderErro(`erro interno: ${err.message}`);
  }
};

/* ------------------------------------------------------------------ */
/* Notificações Push (Web Push API) — v1.27.0                          */
/* ------------------------------------------------------------------ */

/**
 * GET /api/auth/me/push-vapid-public-key
 *
 * Devolve a chave pública VAPID para o frontend pedir a subscrição
 * do browser (PushManager.subscribe({ applicationServerKey })).
 *
 * Resposta 200: { publicKey: string }
 * Resposta 503: Web Push não configurado (chaves VAPID em falta).
 */
exports.pushVapidPublicKey = async (req, res) => {
  try {
    const { isConfigured, getPublicKey } = require('../utils/push');
    if (!isConfigured()) {
      return res.status(503).json({
        erro: 'Notificações push não configuradas no servidor.',
      });
    }
    return res.status(200).json({ publicKey: getPublicKey() });
  } catch (err) {
    console.error('❌ pushVapidPublicKey:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * POST /api/auth/me/push-subscribe
 *
 * Guarda a subscrição push gerada pelo browser no utilizador logado.
 * O frontend chama isto depois de obter a subscrição via:
 *   const sub = await registration.pushManager.subscribe({...});
 *   fetch('/api/auth/me/push-subscribe', { method: 'POST', body: sub })
 *
 * Body: { subscription: PushSubscription }
 *   - objeto com { endpoint, keys: { p256dh, auth }, expirationTime? }
 *
 * Resposta 200: { mensagem: 'Subscrição guardada com sucesso.' }
 * Resposta 400: subscription em falta ou inválida
 * Resposta 503: Web Push não configurado
 */
const HOSTS_PUSH = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
function endpointPushValido(endpoint) {
  try {
    const u = new URL(String(endpoint));
    return u.protocol === 'https:' && HOSTS_PUSH.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

exports.pushSubscribe = async (req, res) => {
  try {
    const { isConfigured } = require('../utils/push');
    if (!isConfigured()) {
      return res.status(503).json({
        erro: 'Notificações push não configuradas no servidor.',
      });
    }

    const { subscription } = req.body || {};

    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({
        erro: 'Subscrição inválida: falta o objeto subscription com endpoint.',
      });
    }

    // SEGURANÇA (SSRF): o servidor faz POST ao endpoint da subscrição; só
    // aceita https e serviços de push conhecidos.
    if (!endpointPushValido(subscription.endpoint)) {
      return res.status(400).json({ erro: 'Endpoint de push não permitido.' });
    }

    // Guarda a subscrição no utilizador logado.
    const utilizador = await Utilizador.findById(req.user.id);
    if (!utilizador) {
      return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    }

    utilizador.pushSubscription = subscription;
    await utilizador.save();

    return res.status(200).json({
      mensagem: 'Subscrição guardada com sucesso.',
    });
  } catch (err) {
    console.error('❌ pushSubscribe:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};

/**
 * POST /api/auth/me/push-unsubscribe
 *
 * Remove a subscrição push do utilizador (ex: user fez logout, ou o
 * browser reportou que a subscrição expirou).
 *
 * Resposta 200: { mensagem: 'Subscrição removida.' }
 */
exports.pushUnsubscribe = async (req, res) => {
  try {
    const utilizador = await Utilizador.findById(req.user.id);
    if (!utilizador) {
      return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    }

    utilizador.pushSubscription = null;
    await utilizador.save();

    return res.status(200).json({ mensagem: 'Subscrição removida.' });
  } catch (err) {
    console.error('❌ pushUnsubscribe:', err.message);
    return res.status(500).json({ erro: 'Erro interno do servidor.' });
  }
};
