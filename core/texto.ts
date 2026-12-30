/** Para comparar nomes sem ligar para acento, caixa ou espaço nas pontas. */
export function simples(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** Texto que outra pessoa escreveu: uma linha só e tamanho limitado, para não se passar por outra coisa. */
export function deFora(texto: unknown, maximo = 120): string {
  if (typeof texto !== "string") return "";
  const letras = [...texto.replace(/[\s\p{Cc}\u200b\u202a-\u202e\u2066-\u2069]+/gu, " ").trim()];
  return letras.length > maximo ? `${letras.slice(0, maximo - 1).join("").trimEnd()}…` : letras.join("");
}
