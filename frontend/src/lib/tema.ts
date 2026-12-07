/**
 * Tema claro/escuro (gestor, equipa, proprietário, lavandaria).
 *
 * A preferência vive no cookie `all2gether_theme`: "light", "dark" ou "system" (ausente = "system").
 * O tema aplica-se com a classe `dark` no <html>. O script SCRIPT_TEMA corre no <head> antes de pintar
 * (sem clarão) e o resto da app usa estas funções, que duplicam a mesma regra.
 * Funções puras (lerPreferencia, resolverEscuro) separadas das que tocam no DOM, para testar sem browser.
 */

export type PreferenciaTema = "system" | "light" | "dark";

export const COOKIE_TEMA = "all2gether_theme";
export const EVENTO_TEMA = "all2gether:tema";
const UM_ANO_S = 365 * 24 * 60 * 60;
export const COR_BARRA = { light: "#0B5D6B", dark: "#0B1216" } as const;

/** Lê a preferência de uma string de cookies (`document.cookie`). Valor desconhecido = "system". */
export function lerPreferencia(cookies: string): PreferenciaTema {
  const m = /(?:^|;\s*)all2gether_theme=([^;]*)/.exec(cookies || "");
  const v = m ? m[1] : "";
  return v === "dark" || v === "light" ? v : "system";
}

/** Decide se o tema efetivo é escuro. */
export function resolverEscuro(pref: PreferenciaTema, sistemaEscuro: boolean): boolean {
  return pref === "dark" || (pref === "system" && sistemaEscuro);
}

function sistemaEscuro(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Aplica o tema efetivo ao <html> (classe, color-scheme e cor da barra do browser). */
export function aplicarTema(pref: PreferenciaTema): boolean {
  const escuro = resolverEscuro(pref, sistemaEscuro());
  const raiz = document.documentElement;
  raiz.classList.toggle("dark", escuro);
  raiz.style.colorScheme = escuro ? "dark" : "light";
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", escuro ? COR_BARRA.dark : COR_BARRA.light));
  return escuro;
}

/** Guarda a preferência (cookie de 1 ano), aplica-a e avisa os controlos montados. */
export function guardarPreferencia(pref: PreferenciaTema): void {
  const seguro = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE_TEMA}=${pref}; max-age=${UM_ANO_S}; path=/; SameSite=Strict${seguro}`;
  aplicarTema(pref);
  window.dispatchEvent(new Event(EVENTO_TEMA));
}

/**
 * Script do <head>: o CSP do site já tem 'unsafe-inline' em script-src (o Next precisa dele), por isso não
 * é preciso nonce nem hash. Mantém a mesma regra de resolverEscuro. Em caso de erro não faz nada (claro).
 */
export const SCRIPT_TEMA =
  '(function(){try{var m=/(?:^|;\\s*)all2gether_theme=([^;]*)/.exec(document.cookie);var p=m?m[1]:"system";' +
  'var d=p==="dark"||(p!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);' +
  'var r=document.documentElement;if(d)r.classList.add("dark");r.style.colorScheme=d?"dark":"light";' +
  'var t=document.querySelector(\'meta[name="theme-color"]\');if(t)t.setAttribute("content",d?"' + COR_BARRA.dark + '":"' + COR_BARRA.light + '")}catch(e){}})();';
