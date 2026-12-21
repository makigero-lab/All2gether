/**
 * Destinos de navegação vindos de fora (`?from=` do login, URL de uma notificação): só caminhos da própria app.
 *
 * Sem isto, `/login?from=https://evil.example` (ou `//evil.example`, `/\evil.example`) mandava a pessoa para
 * outro site depois de entrar, e `?from=javascript:...` corria código na origem da app.
 *
 * Regras (falha fechada: na dúvida, null):
 *  - texto, começa por `/` mas não por `//` nem `/\`;
 *  - sem `\` nem caracteres de controlo, também depois de descodificar (`/%5Cevil`, `/%2F%2Fevil`, `%0a`...);
 *  - resolvido contra uma origem fictícia, tem de continuar nessa origem (o browser não sai do site).
 * Devolve o caminho normalizado (`/gestor/../staff` → `/staff`), com query e âncora.
 *
 * Sem dependências: os testes (caminho-seguro.test.mjs) transpilam este ficheiro sozinho.
 */

const ORIGEM_FICTICIA = "https://app.invalid";
const MAX_COMPRIMENTO = 2048;
/** Barra invertida ou caracteres de controlo (C0, DEL e C1). */
function temProibidos(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c === 0x5c || c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

function suspeito(s: string): boolean {
  return temProibidos(s) || s.startsWith("//");
}

/** Caminho interno seguro, ou null. */
export function caminhoInterno(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  if (valor.length === 0 || valor.length > MAX_COMPRIMENTO) return null;
  if (!valor.startsWith("/") || suspeito(valor)) return null;

  // Descodifica até 3 vezes (codificação dupla): nenhuma forma pode esconder `\`, `//` ou controlo.
  let atual = valor;
  for (let i = 0; i < 3; i += 1) {
    let seguinte: string;
    try {
      seguinte = decodeURIComponent(atual);
    } catch {
      return null;
    }
    if (suspeito(seguinte)) return null;
    if (seguinte === atual) break;
    atual = seguinte;
  }

  let url: URL;
  try {
    url = new URL(valor, ORIGEM_FICTICIA);
  } catch {
    return null;
  }
  if (url.origin !== ORIGEM_FICTICIA) return null;
  const caminho = url.pathname + url.search + url.hash;
  return caminho.startsWith("/") && !caminho.startsWith("//") ? caminho : null;
}

/** O caminho (sem query) é a própria área ou está dentro dela? `/gestor` aceita `/gestor` e `/gestor/x`, não `/gestorx`. */
export function dentroDaArea(caminho: string, area: string): boolean {
  const so = caminho.split(/[?#]/)[0];
  return so === area || so.startsWith(area.endsWith("/") ? area : area + "/");
}

/**
 * Para onde ir depois do login: o `from` se for um caminho interno DENTRO da área do perfil
 * (`propria`, ex.: "/gestor"); caso contrário, a própria área.
 */
export function destinoAposLogin(from: unknown, propria: string): string {
  const caminho = caminhoInterno(from);
  return caminho && dentroDaArea(caminho, propria) ? caminho : propria;
}
