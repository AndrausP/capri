import type { BetaUsage } from "@anthropic-ai/sdk/resources/beta/messages/messages";

interface Preco {
  entrada: number;
  saida: number;
  escritaCache: number;
  leituraCache: number;
}

const preco = (entrada: number, saida: number, leitura: number): Preco =>
  ({ entrada, saida, escritaCache: entrada * 1.25, leituraCache: entrada * leitura });

/** Dólares por milhão de tokens. Conferido em 2026-12: https://platform.claude.com/docs/en/about-claude/pricing */
const PRECOS: Record<string, Preco> = {
  "claude-opus-5-6": preco(4, 20, 0.05),
  "claude-sonnet-5-6": preco(2, 10, 0.05),
  "claude-haiku-5-5": preco(0.1, 0.5, 0.1),
};
const HAIKU_LONGO = preco(0.5, 2.5, 0.1);
const HAIKU_LIMITE = 100_000;
/** Modelo fora da tabela (reserva escolhida pela API): conta pelo mais caro para o teto não furar. */
const DESCONHECIDO = preco(10, 50, 0.1);

export const MODELOS = Object.keys(PRECOS);

export interface Gasto {
  modelo: string;
  entrada: number;
  saida: number;
  cacheEscrita: number;
  cacheLeitura: number;
  dolares: number;
}

/** Uma linha por tentativa: quando o modelo reserva entra, `usage` sozinho só mostra a última. */
export function gastos(modelo: string, uso: BetaUsage): Gasto[] {
  const tentativas = (uso.iterations ?? []).filter(
    (i) => i.type === "message" || i.type === "fallback_message",
  );
  const linhas = tentativas.length ? tentativas : [{ ...uso, model: modelo }];
  return linhas.map((l) => {
    const nome = l.model ?? modelo;
    const gasto = {
      modelo: nome,
      entrada: l.input_tokens,
      saida: l.output_tokens,
      cacheEscrita: l.cache_creation_input_tokens ?? 0,
      cacheLeitura: l.cache_read_input_tokens ?? 0,
    };
    return { ...gasto, dolares: custo(gasto) };
  });
}

function custo(g: Omit<Gasto, "dolares">): number {
  let p = PRECOS[g.modelo] ?? DESCONHECIDO;
  if (g.modelo === "claude-haiku-5-5" && g.entrada + g.cacheEscrita + g.cacheLeitura > HAIKU_LIMITE) p = HAIKU_LONGO;
  return (g.entrada * p.entrada + g.saida * p.saida
    + g.cacheEscrita * p.escritaCache + g.cacheLeitura * p.leituraCache) / 1e6;
}
