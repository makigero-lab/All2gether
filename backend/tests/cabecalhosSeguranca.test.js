/**
 * Segurança (2026-12-21): a API não diz que é Express, não pode ser aberta dentro de outro site e não deixa o
 * browser adivinhar o tipo das respostas. Vale para JSON, erros e 404.
 */
const request = require('supertest');
const app = require('../server');

describe('cabeçalhos de segurança da API', () => {
  test.each(['/', '/rota-que-nao-existe', '/api/auth/me'])('%s', async (url) => {
    const r = await request(app).get(url);
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    // O 404 final do Express põe a sua própria CSP ("default-src 'none'", mais estrita); o X-Frame-Options cobre-o.
    expect(r.headers['content-security-policy']).toMatch(url === '/rota-que-nao-existe' ? /'none'/ : /^frame-ancestors 'none'$/);
  });
});
