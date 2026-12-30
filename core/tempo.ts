// Datas no fuso do dono. No banco tudo é epoch em segundos (UTC); dias são texto AAAA-MM-DD.

const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

export const MINUTO = 60;
export const HORA = 3600;
export const DIA = 86400;

export type Relogio = () => number;
export const relogioReal: Relogio = () => Math.floor(Date.now() / 1000);

const doisDigitos = (n: number) => String(n).padStart(2, "0");

/** Soma dias a um dia AAAA-MM-DD, sem depender de fuso. */
export function somarDias(dia: string, dias: number): string {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + dias * DIA * 1000).toISOString().slice(0, 10);
}

export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / (DIA * 1000));
}

/** Dia válido no calendário: recusa 2027-02-30. */
export function diaValido(dia: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const data = new Date(`${dia}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === dia;
}

/** Mesmo dia do mês, limitado ao último dia: 31 em fevereiro vira 28 ou 29. */
export function diaDoMes(ano: number, mes: number, dia: number): string {
  const primeiro = new Date(Date.UTC(ano, mes - 1, 1));
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return `${primeiro.toISOString().slice(0, 7)}-${doisDigitos(Math.min(dia, ultimo))}`;
}

export class Tempo {
  readonly fuso: string;
  #formato: Intl.DateTimeFormat;

  constructor(fuso: string) {
    this.fuso = fuso;
    this.#formato = new Intl.DateTimeFormat("en-CA", {
      timeZone: fuso, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }

  #partes(momento: number): Record<string, string> {
    return Object.fromEntries(
      this.#formato.formatToParts(momento * 1000).map((p) => [p.type, p.value]),
    );
  }

  /** AAAA-MM-DD no fuso do dono. */
  dia(momento: number): string {
    const p = this.#partes(momento);
    return `${p.year}-${p.month}-${p.day}`;
  }

  /** HH:MM no fuso do dono. */
  hora(momento: number): string {
    const p = this.#partes(momento);
    return `${p.hour}:${p.minute}`;
  }

  /** Converte data e hora locais (AAAA-MM-DDTHH:MM) em epoch; null se não existir. */
  deLocal(texto: string): number | null {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(texto.trim());
    if (!m || !diaValido(m[1]!) || Number(m[2]) > 23 || Number(m[3]) > 59) return null;
    const comoUtc = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) / 1000;
    let momento = comoUtc;
    // Duas passadas bastam: a segunda corrige o palpite perto de uma troca de horário.
    for (let i = 0; i < 2; i++) momento = comoUtc - this.#desvio(momento);
    return momento;
  }

  #desvio(momento: number): number {
    const p = this.#partes(momento);
    const local = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
    return local / 1000 - momento;
  }

  inicioDoDia(dia: string): number {
    return this.deLocal(`${dia}T00:00`)!;
  }

  /** "segunda, 28 de dezembro de 2026, 10:00" */
  porExtenso(momento: number): string {
    const dia = this.dia(momento);
    return `${diaPorExtenso(dia)} de ${dia.slice(0, 4)}, ${this.hora(momento)}`;
  }

  /** "Quarta, 30 de dezembro, 12:15 às 13:00" */
  intervalo(inicio: number, fim: number): string {
    const [de, ate] = [this.dia(inicio), this.dia(fim)];
    const final = de === ate ? this.hora(fim) : `${this.hora(fim)} de ${diaPorExtenso(ate)}`;
    return `${maiuscula(diaPorExtenso(de))}, ${this.hora(inicio)} às ${final}`;
  }
}

/** "segunda, 28 de dezembro" */
export function diaPorExtenso(dia: string): string {
  const data = new Date(`${dia}T00:00:00Z`);
  return `${SEMANA[data.getUTCDay()]}, ${data.getUTCDate()} de ${MESES[data.getUTCMonth()]}`;
}

export function diaDaSemana(dia: string): string {
  return SEMANA[new Date(`${dia}T00:00:00Z`).getUTCDay()]!;
}

export function nomeDoMes(dia: string): string {
  return MESES[Number(dia.slice(5, 7)) - 1]!;
}

export function maiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}
