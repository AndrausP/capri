import { diaDaSemana, somarDias } from "../core/tempo.ts";

/** "até dia 5", "até amanhã", "só hoje": até quando o dinheiro precisa durar. */
export function ate(dia: string, hoje: string): string {
  if (dia === hoje) return "até hoje";
  if (dia === somarDias(hoje, 1)) return "até amanhã";
  return `até dia ${Number(dia.slice(8))}`;
}

/** "Aluguel, Internet e Fatura" */
export function lista(nomes: string[]): string {
  return new Intl.ListFormat("pt-BR").format(nomes);
}

const DIA_CURTO = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short", timeZone: "UTC" });
/** "30 dez" */
export function diaCurto(dia: string): string {
  return DIA_CURTO.format(new Date(`${dia}T00:00:00Z`)).replace(" de ", " ").replace(".", "");
}

/** Dia local de um momento, AAAA-MM-DD, no fuso do aparelho. */
export function diaLocal(momento: number): string {
  return new Date(momento * 1000).toLocaleDateString("en-CA");
}

export function horaLocal(momento: number): string {
  return new Date(momento * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** "Hoje", "Ontem", "sexta, 25 dez": separador de dias da conversa. */
export function separador(momento: number): string {
  const [dia, hoje] = [diaLocal(momento), diaLocal(Date.now() / 1000)];
  if (dia === hoje) return "Hoje";
  if (dia === somarDias(hoje, -1)) return "Ontem";
  return `${diaDaSemana(dia)}, ${diaCurto(dia)}`;
}
