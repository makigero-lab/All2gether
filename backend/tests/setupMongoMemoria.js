/**
 * Com vários workers do jest em paralelo, o mongod em memória demora a arrancar e o
 * limite por omissão (10 s) falha por vezes («Instance failed to start within 10000ms»).
 * Sobe-se o limite de arranque para todos os testes.
 */
const { MongoMemoryServer } = require('mongodb-memory-server');

const criarOriginal = MongoMemoryServer.create.bind(MongoMemoryServer);
MongoMemoryServer.create = (opts = {}) =>
  criarOriginal({
    ...opts,
    instance: { launchTimeout: 60000, ...(opts.instance || {}) },
  });

// Os testes antigos de reservas usam datas fora da janela de B4 (-2/+3 anos); o teste
// dedicado (parceiroDatasHospedes.test.js) desliga isto para verificar o limite a sério.
process.env.DATAS_SEM_LIMITES = '1';

/**
 * O supertest abre a app numa porta livre ao acaso em `::` mas liga-se a 127.0.0.1. No macOS, outro
 * programa pode já estar à escuta nessa porta só em 127.0.0.1 (ex.: sessões do Claude Code): o pedido ia
 * parar a esse programa e o teste falhava ao acaso com 404/401. Ao abrir em 127.0.0.1, o sistema nunca
 * escolhe uma porta ocupada. Usa-se `_listen2` (interno do Node, síncrono) porque `listen(0, '127.0.0.1')`
 * só abre no ciclo seguinte e o supertest lê a porta logo a seguir; se um dia desaparecer, fica o `listen` normal.
 */
const net = require('net');
const listenOriginal = net.Server.prototype.listen;
net.Server.prototype.listen = function listen(...args) {
  const [porta, aoAbrir] = args;
  const simples = porta === 0 && args.length <= 2 && (aoAbrir === undefined || typeof aoAbrir === 'function');
  if (!simples || typeof this._listen2 !== 'function') return listenOriginal.apply(this, args);
  if (aoAbrir) this.once('listening', aoAbrir);
  this._listen2('127.0.0.1', 0, 4);
  return this;
};
