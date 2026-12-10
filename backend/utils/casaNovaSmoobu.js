/**
 * Casa desconhecida no Smoobu: importação automática com aviso ao gestor/admin.
 *
 * Quando chega uma reserva (webhook ou sincronização) de uma casa que ainda não existe na app,
 * `resolverCasaNova` vai buscá-la à API do Smoobu COM A NOSSA CHAVE, cria-a (mesmas regras de
 * «Importar propriedades») e devolve-a para a limpeza ser criada. Nada se cria a partir do payload:
 * só o que a API confirma. Se não for possível, lança `ErroCasaSmoobu` e quem chamou decide:
 *   - webhook: se o erro for passageiro (`retomavel`) o WebhookLog fica 'recebido' com `tentativas`
 *     e a retoma de webhooks presos (cada 15 min) tenta de novo; esgotadas as tentativas fica 'erro'
 *     e há aviso no sino (`avisarFalhas`). Uma reserva real nunca fica sem limpeza em silêncio.
 *   - sincronização: acumula as falhas e envia os avisos no fim.
 *
 * Eventos de confiança (`opcoes.origemApi` da sincronização ou `opcoes.autenticado`, webhook com chave
 * válida): não passam pelo teto de consultas nem pela memória de ids desconhecidos e não confirmam a
 * reserva. Os outros (webhook aberto, sem chave) podem ser de um estranho: só id numérico, teto de
 * consultas por hora, memória curta de ids que o Smoobu não reconhece e confirmação da reserva.
 *
 * Eventos sem chave: uma só LISTA das casas da empresa (GET /api/apartments) distingue as casas reais das
 * inventadas. A lista é obtida depois de o evento chegar (partilhada entre pedidos em paralelo, no máximo
 * uma por minuto; quem chega entretanto espera pela próxima). Um id que não está na lista fecha logo em
 * 'erro', sem empresa e sem retoma. Só as casas da lista seguem para detalhe, confirmação da reserva e
 * criação, e o teto de consultas protege só esses passos.
 *
 * Estado em memória (mínimo): fila por casa (uma só confirmação e criação por casa; as reservas que
 * esperam encontram-na depois), a última lista de casas por chave e o contador do teto por hora.
 */
const Empresa = require('../models/Empresa');
const Propriedade = require('../models/Propriedade');
const Utilizador = require('../models/Utilizador');
const { avisarGestores, notificarUtilizador } = require('./notificar');

const IDADE_MAX_LISTA_MS = 5 * 60 * 1000;
const JANELA_HORA_MS = 60 * 60 * 1000;
const TETO_CHAMADAS_HORA = 20; // chamadas à API por ids desconhecidos vindos de eventos sem chave
const MAX_EMPRESAS_CANDIDATAS = 5;
const MAX_TENTATIVAS = 5; // webhook: 1.ª tentativa + retomas de 15 em 15 min (o teto de consultas também conta)
const MAX_EM_ESPERA = 100; // eventos sem chave à espera da lista (cada um guarda o seu payload em memória)
const MAX_RETIDOS_SEM_CHAVE = 50; // eventos sem chave de casa desconhecida à espera de retoma (o excesso fecha em erro)
let intervaloListaMs = 60 * 1000; // intervalo mínimo entre atualizações da lista de casas

const URL_PROPRIEDADES = '/gestor/propriedades';
const URL_INTEGRACOES = '/gestor/configuracoes/integracoes';
const URL_WEBHOOKS_GESTOR = '/gestor/webhooks';
const COMO_RECUPERAR =
  'Para recuperar todas: Configurações, Integrações e rotinas, «Importar propriedades» e depois «Sincronizar Limpezas».';

const memoria = {
  chamadas: [], // timestamps das chamadas à API de casas reais ainda não importadas (eventos sem chave)
  filas: new Map(), // id -> cauda da fila da casa
  listas: new Map(), // chave da API -> { iniciou, promise, falhou }
  aEspera: 0, // eventos sem chave à espera de uma lista mais recente
};

function reiniciarParaTestes(opcoes = {}) {
  memoria.chamadas.length = 0;
  memoria.filas.clear();
  memoria.listas.clear();
  memoria.aEspera = 0;
  intervaloListaMs = opcoes.intervaloListaMs ?? 60 * 1000;
}

/** Causa do aviso (agrupa os avisos por empresa e dia). */
const CAUSA = {
  falha: 'api',
  limite: 'api',
  credenciais: 'chave',
  nao_existe: 'casa',
  reserva_inexistente: 'reserva',
  ambigua: 'empresa',
};
const RETOMAVEIS = ['falha', 'limite', 'credenciais', 'reserva_inexistente'];
const PARTILHAVEIS = ['falha', 'limite', 'credenciais']; // quem esperava na fila falha pelo mesmo motivo
const AVISO_JA = ['credenciais', 'nao_existe', 'ambigua']; // pedem uma pessoa já, sem esperar pelas tentativas

class ErroCasaSmoobu extends Error {
  /**
   * @param {'id_invalido'|'sem_empresa'|'ambigua'|'nao_existe'|'falha'|'credenciais'|'reserva_inexistente'|'reserva_sem_limpeza'|'limite'} codigo
   * @param {string} mensagem texto para o WebhookLog (pt-PT)
   * @param {{ empresaIds?: any[], empresaIdLog?: any, real?: boolean }} [extra] empresaIds: a quem avisar;
   *   empresaIdLog: empresa do WebhookLog (só quando se sabe que a casa é real: a lista do Smoobu tem-na, ou o
   *   evento trouxe chave); real: a casa é real (permite aviso por urgência)
   */
  constructor(codigo, mensagem, extra = {}) {
    super(mensagem);
    this.name = 'ErroCasaSmoobu';
    this.codigo = codigo;
    this.empresaIds = extra.empresaIds || [];
    this.empresaIdLog = extra.empresaIdLog || null;
    this.real = Boolean(extra.real);
    this.retomavel = RETOMAVEIS.includes(codigo);
    this.partilhavel = PARTILHAVEIS.includes(codigo);
    this.avisoJa = AVISO_JA.includes(codigo);
    this.causa = CAUSA[codigo] || null;
    this.casaId = null;
  }
}

const diaLisboa = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
const ddmm = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? `${m[3]}/${m[2]}` : null;
};
const nomeSeguro = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Conta uma chamada à API por um id desconhecido (evento sem chave). false = teto da hora atingido. */
function gastarChamada(agora = Date.now()) {
  while (memoria.chamadas.length && memoria.chamadas[0] <= agora - JANELA_HORA_MS) memoria.chamadas.shift();
  if (memoria.chamadas.length >= TETO_CHAMADAS_HORA) return false;
  memoria.chamadas.push(agora);
  return true;
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Casas da empresa no Smoobu (id -> nome, a listagem `GET /api/apartments`), partilhada por chave.
 * - Evento SEM chave: a lista tem de ser posterior ao evento; senão espera-se pelo intervalo mínimo e pede-se
 *   outra (no máximo MAX_EM_ESPERA eventos à espera: o excesso falha como «Smoobu não respondeu», no caminho
 *   normal dos retidos). Uma lista falhada só vale durante o intervalo.
 * - Evento de CONFIANÇA (chave válida ou sincronização): nunca espera. Serve a lista em cache se já tem a casa
 *   ou é posterior ao evento; senão pede logo uma nova.
 * @returns {Promise<{ tipo: 'ok', casas: Map<string, string> } | { tipo: 'recusada'|'erro' }>}
 */
async function listaDeCasas(cred, id, recebidoEm, confiavel, deps) {
  const pedir = (agora) => {
    const nova = { iniciou: agora, falhou: false, promise: null };
    nova.promise = deps.listarApartamentosSmoobu(cred).then((r) => {
      if (r.tipo !== 'ok') nova.falhou = true;
      return r;
    });
    memoria.listas.set(cred.chave, nova);
    return nova.promise;
  };
  if (confiavel) {
    const agora = Date.now();
    const e = memoria.listas.get(cred.chave);
    if (e && !e.falhou && e.iniciou >= recebidoEm) return e.promise;
    if (e && !e.falhou && agora - e.iniciou < IDADE_MAX_LISTA_MS) {
      const r = await e.promise;
      if (r.tipo === 'ok' && r.casas.has(id)) return r;
    }
    return pedir(Date.now());
  }
  let esperou = false; // espera uma só vez (limita o tempo mesmo que o relógio do sistema mude)
  for (;;) {
    const agora = Date.now();
    const e = memoria.listas.get(cred.chave);
    // Lista falhada (API em baixo): serve durante o intervalo (a seguir tenta-se de novo), sem fazer esperar ninguém.
    const serve = e && (e.falhou ? agora - e.iniciou < intervaloListaMs : e.iniciou >= Math.max(recebidoEm, agora - IDADE_MAX_LISTA_MS));
    if (serve) return e.promise;
    const espera = e ? e.iniciou + intervaloListaMs - agora : 0;
    if (espera > 0 && !esperou) {
      if (memoria.aEspera >= MAX_EM_ESPERA) return { tipo: 'erro' };
      esperou = true;
      memoria.aEspera++;
      try {
        await dormir(Math.min(espera, intervaloListaMs));
      } finally {
        memoria.aEspera--;
      }
      continue; // outro pedido pode ter atualizado a lista entretanto
    }
    return pedir(agora);
  }
}

/** Uma casa de cada vez: quem chega depois espera e, se a anterior falhou por causa da API, falha igual (sem nova chamada). */
async function emFila(id, fn) {
  const anterior = memoria.filas.get(id) || Promise.resolve();
  const atual = anterior.then(
    () => fn(),
    (e) => (e && e.partilhavel ? Promise.reject(e) : fn())
  );
  memoria.filas.set(id, atual);
  try {
    return await atual;
  } finally {
    if (memoria.filas.get(id) === atual) memoria.filas.delete(id);
  }
}

/** Empresas onde a casa pode estar: a restrita, ou as ativas com integração Smoobu ligada. */
async function empresasCandidatas(empresaRestrita) {
  if (empresaRestrita) return [{ _id: empresaRestrita }];
  return Empresa.find({ ativa: true, apagada: false, 'integracoes.smoobu.ativo': true })
    .select('_id')
    .sort({ _id: 1 })
    .limit(MAX_EMPRESAS_CANDIDATAS + 1)
    .lean();
}

/**
 * Consulta uma casa com a chave de uma empresa. Evento sem chave: primeiro a lista de casas (um id que não
 * está nela é falso ou desconhecido e nada mais se consulta); só as casas da lista gastam o teto e vão a detalhe.
 */
async function consultarCasa({ id, cred, confiavel, recebidoEm, deps }) {
  // A lista é a autoridade em todos os caminhos: confirma que a casa é desta conta e dá-lhe o nome
  // (o detalhe do Smoobu não traz id nem nome da casa).
  const l = await listaDeCasas(cred, id, recebidoEm, confiavel, deps);
  if (l.tipo !== 'ok') return { tipo: l.tipo === 'recusada' ? 'recusada' : 'erro' };
  if (!l.casas.has(id)) return { tipo: 'nao_existe' };
  if (!confiavel && !gastarChamada()) return { tipo: 'limite', real: true };
  const r = await deps.buscarApartamentoSmoobu(cred, id);
  if (r.tipo !== 'ok') return { ...r, real: true };
  // Nome só da lista (nunca do payload do evento nem de type.name do detalhe); sem nome, «Propriedade <id>».
  return { ...r, apt: { ...r.apt, id, name: l.casas.get(id) || undefined }, real: true };
}

/** Que empresa tem esta casa no Smoobu? (consulta com a chave de cada candidata). */
async function procurarCasa({ id, empresaRestrita, confiavel, recebidoEm, deps }) {
  const candidatas = await empresasCandidatas(empresaRestrita);
  if (candidatas.length === 0) {
    throw new ErroCasaSmoobu('sem_empresa', `Casa Smoobu ${id} desconhecida e não há nenhuma empresa com a integração Smoobu ativa para a importar. Reserva sem limpeza.`);
  }
  if (candidatas.length > MAX_EMPRESAS_CANDIDATAS) {
    throw new ErroCasaSmoobu('ambigua', `Casa Smoobu ${id} desconhecida e há demasiadas empresas possíveis para a associar. Reserva sem limpeza.`);
  }
  const idsCandidatas = candidatas.map((c) => c._id);
  const empresaUnica = candidatas.length === 1 ? candidatas[0]._id : null;

  const resultados = [];
  const porChave = new Map(); // empresas com a mesma chave (env) dão a mesma resposta: uma só consulta
  for (const emp of candidatas) {
    const cred = await deps.obterApiKeySmoobu(emp._id);
    if (!cred.chave || cred.ilegivel) {
      resultados.push({ emp, tipo: 'credenciais', ilegivel: Boolean(cred.ilegivel) });
      continue;
    }
    let r = porChave.get(cred.chave);
    if (!r) {
      r = await consultarCasa({ id, cred, confiavel, recebidoEm, deps });
      porChave.set(cred.chave, r);
    }
    resultados.push({ emp, cred, ...r });
  }

  const achadas = resultados.filter((r) => r.tipo === 'ok');
  if (achadas.length === 1) return { empresaId: achadas[0].emp._id, cred: achadas[0].cred, apt: achadas[0].apt };
  if (achadas.length > 1) {
    throw new ErroCasaSmoobu('ambigua', `Casa Smoobu ${id} reconhecida por mais do que uma empresa: não é possível saber a quem pertence. Reserva sem limpeza.`, { empresaIds: achadas.map((a) => a.emp._id), real: true });
  }

  // A casa é real se o evento trouxe chave ou se a lista do Smoobu a tem: só então o erro fica visível ao gestor.
  const reais = resultados.filter((r) => r.real);
  const real = confiavel || reais.length > 0;
  const empresaIdLog = confiavel ? empresaUnica : reais.length === 1 ? reais[0].emp._id : null;
  const extra = { empresaIds: idsCandidatas, empresaIdLog, real };

  if (resultados.every((r) => r.tipo === 'nao_existe')) {
    throw new ErroCasaSmoobu('nao_existe', `O Smoobu não tem a casa ${id}: não foi importada. Reserva sem limpeza.`, extra);
  }
  if (resultados.some((r) => r.tipo === 'limite')) {
    throw new ErroCasaSmoobu('limite', `Casa Smoobu ${id} desconhecida: limite de consultas ao Smoobu por hora atingido. Nova tentativa mais tarde.`, extra);
  }
  if (resultados.every((r) => ['credenciais', 'recusada', 'nao_existe'].includes(r.tipo))) {
    const ilegivel = resultados.some((r) => r.ilegivel);
    throw new ErroCasaSmoobu(
      'credenciais',
      `Casa Smoobu ${id} desconhecida e não foi possível importá-la: ${ilegivel ? 'o servidor não consegue ler a chave do Smoobu' : 'a chave do Smoobu falta ou foi recusada'}. Reserva sem limpeza.`,
      extra
    );
  }
  throw new ErroCasaSmoobu('falha', `Casa Smoobu ${id} desconhecida e não foi possível importá-la: o Smoobu não respondeu. Reserva sem limpeza.`, extra);
}

/** Só eventos sem chave: a reserva existe no Smoobu, é desta casa e pede limpeza. */
async function confirmarReserva({ id, reservaId, encontrada, deps }) {
  const empresaIds = [encontrada.empresaId];
  const real = { empresaIds, real: true }; // a casa está na lista do Smoobu; a reserva em si pode ser inventada
  if (!reservaId || !/^\d{1,15}$/.test(String(reservaId))) {
    throw new ErroCasaSmoobu('reserva_inexistente', `Casa Smoobu ${id} desconhecida e o evento não traz uma reserva válida: nada foi importado.`, real);
  }
  if (!gastarChamada()) {
    throw new ErroCasaSmoobu('limite', `Casa Smoobu ${id} desconhecida: limite de consultas ao Smoobu por hora atingido. Nova tentativa mais tarde.`, { ...real, empresaIdLog: encontrada.empresaId });
  }
  const r = await deps.buscarReservaSmoobu(encontrada.cred, String(reservaId));
  // 404 pode ser só atraso do Smoobu a mostrar a reserva: passageiro (nova tentativa) antes de desistir.
  if (r.tipo === 'nao_existe') {
    throw new ErroCasaSmoobu('reserva_inexistente', `Casa Smoobu ${id} desconhecida e a reserva ${reservaId} ainda não existe no Smoobu: nada foi importado.`, real);
  }
  if (r.tipo !== 'ok') {
    throw new ErroCasaSmoobu('falha', `Casa Smoobu ${id} desconhecida e não foi possível confirmar a reserva ${reservaId} no Smoobu. Reserva sem limpeza.`, { ...real, empresaIdLog: encontrada.empresaId });
  }
  const reserva = r.reserva;
  const aptReserva = reserva?.apartment?.id ?? reserva?.apartment_id ?? reserva?.apartmentId;
  if (aptReserva == null || String(aptReserva) !== String(id)) {
    throw new ErroCasaSmoobu('reserva_inexistente', `A reserva ${reservaId} não pertence à casa Smoobu ${id}: nada foi importado.`, real);
  }
  const extra = deps.extrairDadosReserva({ data: reserva });
  const cancelada = /cancel/i.test(String(extra.tipoReserva ?? '')) || /cancel/i.test(String(reserva.status ?? reserva.bookingStatus ?? ''));
  if (cancelada || extra.bloqueada) {
    throw new ErroCasaSmoobu('reserva_sem_limpeza', `Casa Smoobu ${id} desconhecida e a reserva ${reservaId} está ${cancelada ? 'cancelada' : 'bloqueada'} no Smoobu: não precisa de limpeza, nada foi importado.`, { ...real, empresaIdLog: encontrada.empresaId });
  }
}

async function criarCasa({ empresaId, id, apt, opcoes, deps }) {
  let casa;
  try {
    casa = await deps.criarCasaDoSmoobu({ empresaId, apt, smoobuId: id });
  } catch (e) {
    if (e && e.code === 11000) {
      const outra = await Propriedade.findOne({ empresa_id: empresaId, smoobu_id: id });
      if (outra) return outra;
    }
    throw e;
  }
  opcoes.casaImportada = true; // se a limpeza falhar a seguir, o webhook também é retomado
  await anunciarCasaNova(empresaId, casa, opcoes);
  return casa;
}

async function existeCasaComMesmoNome(empresaId, casa) {
  try {
    return Boolean(await Propriedade.exists({ empresa_id: empresaId, _id: { $ne: casa._id }, nome: casa.nome }).collation({ locale: 'pt', strength: 2 }));
  } catch {
    return false;
  }
}

/** Aviso «casa nova»: uma vez por casa (chave). Na sincronização acumula e envia-se um só no fim. */
async function anunciarCasaNova(empresaId, casa, opcoes = {}) {
  const item = { empresaId, id: String(casa._id), nome: nomeSeguro(casa.nome), duplicadoNome: await existeCasaComMesmoNome(empresaId, casa) };
  if (Array.isArray(opcoes.casasNovas)) opcoes.casasNovas.push(item);
  else await enviarAvisoCasasNovas([item]);
}

const SUFIXO_CASA = 'Confirma o tempo de limpeza (45 min por omissão) e a morada.';
const AVISO_NOME_IGUAL = ' Já existe outra casa com este nome: confirma que não é a mesma.';

/** Envia o aviso das casas novas (agrupadas por empresa; admin e gestores, ambos podem editar casas). Nunca lança. */
async function enviarAvisoCasasNovas(itens) {
  try {
    const porEmpresa = new Map();
    for (const it of itens) {
      if (!porEmpresa.has(String(it.empresaId))) porEmpresa.set(String(it.empresaId), { empresaId: it.empresaId, lista: [] });
      const grupo = porEmpresa.get(String(it.empresaId));
      if (!grupo.lista.some((x) => x.id === it.id)) grupo.lista.push(it);
    }
    for (const { empresaId, lista } of porEmpresa.values()) {
      const igual = lista.some((x) => x.duplicadoNome) ? AVISO_NOME_IGUAL : '';
      const texto =
        lista.length === 1
          ? `Casa nova importada do Smoobu: ${lista[0].nome}. ${SUFIXO_CASA}${igual}`
          : `${lista.length} casas novas importadas do Smoobu: ${lista.slice(0, 5).map((x) => x.nome).join(', ')}${lista.length > 5 ? '…' : ''}. ${SUFIXO_CASA.replace('Confirma', 'Confirma em cada uma')}${igual}`;
      const chave = `smoobu-casa-nova:${lista.map((x) => x.id).sort().join('+')}`.slice(0, 200);
      await avisarGestores(empresaId, '🏠 Casa nova importada do Smoobu', texto, URL_PROPRIEDADES, { chave, mensagem: texto });
    }
  } catch (e) {
    console.error('⚠️  [Smoobu] aviso de casa nova:', e.message);
  }
}

const MOTIVO = {
  api: 'o Smoobu não respondeu ou recusou o pedido',
  chave: 'a chave do Smoobu falta, foi recusada ou não se consegue ler',
  casa: 'o Smoobu não reconhece essa casa',
  reserva: 'não foi possível confirmar a reserva no Smoobu',
  empresa: 'não foi possível saber a que empresa pertence a casa',
  tarefa: 'a casa foi importada mas a limpeza não se conseguiu criar',
};

/**
 * Avisos «reserva sem limpeza», UM por empresa, causa e dia (não um por casa), com texto e ligação
 * adequados a cada destinatário: o admin tem os passos e a página das integrações; o gestor pede ao admin
 * e abre a página dos webhooks. Nunca lança.
 * @param {{ id: string, dia?: string|null, causa: string, empresaIds: any[], visivel?: boolean }[]} itens
 */
async function avisarFalhas(itens) {
  try {
    const hoje = diaLisboa();
    const grupos = new Map();
    for (const it of itens) {
      if (!MOTIVO[it.causa]) continue;
      for (const emp of it.empresaIds || []) {
        const k = `${emp}|${it.causa}`;
        if (!grupos.has(k)) grupos.set(k, { empresaId: emp, causa: it.causa, itens: [], visivel: false });
        const g = grupos.get(k);
        if (!g.itens.some((x) => x.id === it.id)) g.itens.push(it);
        if (it.visivel) g.visivel = true;
      }
    }
    for (const g of grupos.values()) {
      const ex = g.itens[0];
      const quando = ddmm(ex.dia);
      const o = g.itens.length === 1 ? `Chegou do Smoobu uma reserva${quando ? ` (limpeza a ${quando})` : ''} da casa n.º ${ex.id}` : `Chegaram do Smoobu reservas de ${g.itens.length} casas sem limpeza criada (ex.: casa n.º ${ex.id}${quando ? `, limpeza a ${quando}` : ''})`;
      // Um só aviso por dia e causa: não diz que falhou só esta casa.
      const base = `${o}: ${MOTIVO[g.causa]}. A limpeza não foi criada. Pode haver mais reservas por tratar.`;
      const admin = `${base} ${COMO_RECUPERAR}`;
      // A página dos webhooks só mostra o evento se a casa for conhecida como real (o log tem empresa).
      const gestor = `${base} Pede ao administrador para ir a Configurações, Integrações e rotinas, «Importar propriedades» e depois «Sincronizar Limpezas» (recupera todas).${g.visivel ? ' O evento está em Webhooks.' : ''}`;
      const urlGestor = g.visivel ? URL_WEBHOOKS_GESTOR : URL_PROPRIEDADES;
      const chave = `smoobu-sem-limpeza:${g.empresaId}:${g.causa}:${hoje}`;
      const pessoas = await Utilizador.find({ empresa_id: g.empresaId, role: { $in: ['gestor', 'admin'] }, ativo: true, eliminado_em: null }).select('_id role').lean();
      for (const p of pessoas) {
        const ehAdmin = p.role === 'admin';
        const texto = ehAdmin ? admin : gestor;
        await notificarUtilizador(String(p._id), '⚠️ Reserva sem limpeza', texto, ehAdmin ? URL_INTEGRACOES : urlGestor, { criarInApp: true, tipo: 'aviso', chave, mensagem: texto });
      }
    }
  } catch (e) {
    console.error('⚠️  [Smoobu] avisos de reserva sem limpeza:', e.message);
  }
}

/**
 * Devolve a Propriedade da casa Smoobu (importando-a se a API a confirmar) ou lança ErroCasaSmoobu.
 * Uma casa de cada vez: as reservas que esperam encontram a casa criada pela primeira.
 *
 * @param {{
 *   smoobuId: string, reservaId?: string|null, empresaRestrita?: any, opcoes?: object,
 *   deps: { obterApiKeySmoobu: Function, buscarApartamentoSmoobu: Function, buscarReservaSmoobu: Function,
 *     criarCasaDoSmoobu: Function, extrairDadosReserva: Function }
 * }} args
 */
async function resolverCasaNova({ smoobuId, reservaId = null, empresaRestrita = null, opcoes = {}, deps }) {
  if (!/^\d{1,15}$/.test(String(smoobuId))) {
    throw new ErroCasaSmoobu('id_invalido', `Propriedade Smoobu "${String(smoobuId).slice(0, 30)}" não encontrada e o id não é válido: nada foi importado.`);
  }
  const id = String(smoobuId);
  const confiavel = Boolean(opcoes.origemApi || opcoes.autenticado);
  const recebidoEm = Number(opcoes.recebidoEm) || Date.now();
  const porExecucao = opcoes.casasDesconhecidas instanceof Map ? opcoes.casasDesconhecidas : null;
  const marcar = (e) => {
    e.casaId = id;
    return e;
  };

  // Sincronização: a mesma casa desconhecida só é consultada uma vez por execução.
  if (porExecucao && porExecucao.has(id)) throw porExecucao.get(id);

  try {
    return await emFila(id, async () => {
      // Já criada (pela reserva que esperava à frente, por «Importar propriedades»...): caminho das casas existentes.
      const existente = await Propriedade.findOne({ smoobu_id: id, ...(empresaRestrita ? { empresa_id: empresaRestrita } : {}) });
      if (existente) {
        opcoes.empresaIdLog = existente.empresa_id;
        return existente;
      }

      const encontrada = await procurarCasa({ id, empresaRestrita, confiavel, recebidoEm, deps });
      if (!confiavel) await confirmarReserva({ id, reservaId, encontrada, deps });
      const casa = await criarCasa({ empresaId: encontrada.empresaId, id, apt: encontrada.apt, opcoes, deps });
      opcoes.empresaIdLog = encontrada.empresaId; // casa real e confirmada: o log fica visível ao gestor
      return casa;
    });
  } catch (err) {
    let erro = err;
    if (!(erro instanceof ErroCasaSmoobu)) {
      // Falha ao criar (BD, validação...): importação falhada, passageira.
      erro = new ErroCasaSmoobu('falha', `Casa Smoobu ${id} desconhecida e a importação falhou: ${String(err && err.message).slice(0, 200)}. Reserva sem limpeza.`, {
        empresaIds: opcoes.empresaIdLog ? [opcoes.empresaIdLog] : [],
        empresaIdLog: opcoes.empresaIdLog || null,
        real: Boolean(opcoes.empresaIdLog),
      });
    }
    marcar(erro);
    if (erro.empresaIdLog) opcoes.empresaIdLog = erro.empresaIdLog;
    if (porExecucao) porExecucao.set(id, erro);
    throw erro;
  }
}

module.exports = {
  resolverCasaNova,
  ErroCasaSmoobu,
  enviarAvisoCasasNovas,
  avisarFalhas,
  reiniciarParaTestes,
  MAX_TENTATIVAS,
  MAX_RETIDOS_SEM_CHAVE,
  MAX_EM_ESPERA,
  TETO_CHAMADAS_HORA,
};
