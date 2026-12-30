import type { Agenda, Lembrete, Tarefa } from "./agenda.ts";
import { duracao } from "./agenda.ts";
import type { Banco } from "./banco.ts";
import type { Conversa } from "./conversa.ts";
import { reais, type Dinheiro } from "./dinheiro.ts";
import { DIA, HORA, MINUTO, somarDias, type Tempo } from "./tempo.ts";

export type Nivel = "leve" | "normal" | "semdo";
export type Regra = "parada" | "sair" | "limite" | "sumiu" | "manha" | "noite";

export interface Preferencias {
  nivel: Nivel;
  regras: Record<Regra, boolean>;
  silencio: { de: number; ate: number };
}

export interface Aviso {
  id: number;
  regra: string;
  texto: string;
  quando: number;
}

export const MAXIMO_POR_DIA = 5;
/** Depois disso o aviso perdeu a graça: fica só na conversa. */
const VALIDADE = 30 * MINUTO;
const ENTRE_PUXOES = 3 * HORA;
/** Puxão por tarefa parada só em horário de gente acordada e com tempo. */
const HORARIO_DE_PUXAO = { de: 9, ate: 21 };
const HORA_DO_SUMICO = 20;
const HORA_DA_NOITE = 21;

const PADRAO: Preferencias = {
  nivel: "normal",
  regras: { parada: true, sair: true, limite: true, sumiu: false, manha: true, noite: true },
  silencio: { de: 23, ate: 8 },
};

const POR_NIVEL: Record<Nivel, { diasParada: number; porDia: number }> = {
  leve: { diasParada: 5, porDia: 1 },
  normal: { diasParada: 3, porDia: 2 },
  semdo: { diasParada: 2, porDia: 3 },
};

/** Decide quando chamar o dono. Nada aqui usa o modelo: as regras são dele e o texto é fixo. */
export class Avisos {
  readonly #banco: Banco;
  readonly #tempo: Tempo;
  readonly #conversa: Conversa;
  readonly #agenda: Agenda;
  readonly #dinheiro: Dinheiro;

  constructor(banco: Banco, tempo: Tempo, conversa: Conversa, agenda: Agenda, dinheiro: Dinheiro) {
    this.#banco = banco;
    this.#tempo = tempo;
    this.#conversa = conversa;
    this.#agenda = agenda;
    this.#dinheiro = dinheiro;
  }

  preferencias(): Preferencias {
    const salvo = this.#banco.ler("puxoes");
    if (!salvo) return structuredClone(PADRAO);
    const dados = JSON.parse(salvo) as Partial<Preferencias>;
    return { ...PADRAO, ...dados, regras: { ...PADRAO.regras, ...dados.regras } };
  }

  salvarPreferencias(novas: Preferencias): void {
    this.#banco.gravar("puxoes", JSON.stringify(novas));
  }

  emSilencio(momento: number, { de, ate } = this.preferencias().silencio): boolean {
    const hora = Number(this.#tempo.hora(momento).slice(0, 2));
    return de <= ate ? hora >= de && hora < ate : hora >= de || hora < ate;
  }

  /** Cria os avisos que venceram. Cada um tem uma chave única, então rodar de novo não repete. */
  verificar(agora: number): void {
    this.#banco.transacao(() => {
      const pref = this.preferencias();
      const silencio = this.emSilencio(agora, pref.silencio);

      // Prometidos: ele pediu ou confirmou, então passam do limite do dia.
      for (const lembrete of this.#agenda.lembretes(agora)) {
        if (silencio && !lembrete.furar_silencio) continue;
        this.#criar("lembrete", `lembrete:${lembrete.id}:${lembrete.quando}`, this.#textoLembrete(lembrete, agora), agora);
        this.#agenda.lembreteEntregue(lembrete, agora);
      }
      if (pref.regras.sair) this.#avisarSaida(agora, pref.nivel);

      if (silencio) return;
      const dia = this.#tempo.dia(agora);
      if (pref.regras.manha && this.#hora(agora) < 12) this.#avisar(agora, "manha", `manha:${dia}`, () => this.#agenda.bomDia(agora));
      if (pref.regras.limite) {
        for (const { categoria, excesso } of this.#dinheiro.estourados(agora)) {
          this.#avisar(agora, "limite", `limite:${categoria}:${dia.slice(0, 7)}`,
            () => textoLimite(pref.nivel, categoria, excesso));
        }
      }
      if (pref.regras.sumiu) this.#avisarSumico(agora, dia, pref.nivel);
      if (pref.regras.noite) this.#contarDia(agora, dia, pref.silencio.de);
      if (pref.regras.parada) this.#puxar(agora, dia, pref.nivel);
    });
  }

  /** Uma ligação de fora parou e só ele resolve. Conta uma vez por queda, fora do horário de silêncio. */
  ligacaoCaiu(chave: string, texto: string, agora: number): void {
    if (!this.emSilencio(agora)) this.#criar("ligacao", `ligacao:${chave}`, texto, agora);
  }

  /** Avisos que ainda não saíram para o celular. */
  pendentes(agora: number): Aviso[] {
    this.#banco.rodar(
      "UPDATE avisos SET situacao = 'falhou' WHERE situacao = 'pendente' AND quando < ?", agora - VALIDADE,
    );
    return this.#banco.todos("SELECT * FROM avisos WHERE situacao = 'pendente' ORDER BY id");
  }

  marcar(id: number, situacao: "enviado" | "sem_aparelho"): void {
    this.#banco.rodar("UPDATE avisos SET situacao = ? WHERE id = ?", situacao, id);
  }

  aberto(id: number, agora: number): void {
    this.#banco.rodar("UPDATE avisos SET aberto_em = ? WHERE id = ? AND aberto_em IS NULL", agora, id);
  }

  enviadosHoje(agora: number): number {
    return this.#contar("quando >= ?", this.#tempo.inicioDoDia(this.#tempo.dia(agora)));
  }

  #avisarSaida(agora: number, nivel: Nivel): void {
    for (const evento of this.#agenda.eventos(agora, agora + DIA)) {
      if (evento.dia_todo || evento.inicio <= agora || evento.inicio - evento.avisar_min * MINUTO > agora) continue;
      const faltam = duracao(Math.ceil((evento.inicio - agora) / MINUTO));
      const empurrao = { leve: "Quando puder, já vai se ajeitando.", normal: "Bora se mexer.", semdo: "Levanta daí. Agora." }[nivel];
      // Com o horário na chave, compromisso que mudou de hora no Google avisa de novo.
      this.#criar("sair", `evento:${evento.id}:${evento.inicio}`,
        `${evento.nome} às ${this.#tempo.hora(evento.inicio)}. Faltam ${faltam}. ${empurrao}`, agora);
    }
  }

  #avisarSumico(agora: number, dia: string, nivel: Nivel): void {
    const ultima = this.#conversa.ultimaDele();
    if (ultima === undefined || this.#hora(agora) < HORA_DO_SUMICO) return;
    if (ultima >= this.#tempo.inicioDoDia(dia)) return;
    this.#avisar(agora, "sumiu", `sumiu:${dia}`, () => ({
      leve: "Passando pra saber como foi o dia. Me conta quando der.",
      normal: "Sumiu hoje, hein? Me conta como foi o dia.",
      semdo: "Me largou no vácuo o dia inteiro. Aparece e conta o que tu fez.",
    })[nivel]);
  }

  /** Conta o que ele fez no dia. Se ela já perguntou como foi, espera a resposta em vez de falar de novo. */
  #contarDia(agora: number, dia: string, silencio: number): void {
    // Quem se recolhe mais cedo recebe uma hora antes do silêncio.
    const hora = silencio > 12 && silencio <= HORA_DA_NOITE ? silencio - 1 : HORA_DA_NOITE;
    if (this.#hora(agora) < hora || this.#contar("chave = ?", `sumiu:${dia}`) > 0) return;
    this.#avisar(agora, "noite", `noite:${dia}`, () => {
      const { tarefas, compromissos } = this.#agenda.feitoHoje(agora);
      const gasto = this.#dinheiro.gastoNoDia(dia);
      const partes = [
        tarefas.length ? `Riscou da lista: ${tarefas.join(", ")}.` : "",
        compromissos.length ? `Teve: ${compromissos.join(", ")}.` : "",
        gasto ? `Gastou ${reais(gasto)}.` : "",
      ].filter(Boolean);
      return partes.length ? `Teu dia. ${partes.join(" ")}` : "";
    });
  }

  #puxar(agora: number, dia: string, nivel: Nivel): void {
    const hora = this.#hora(agora);
    if (hora < HORARIO_DE_PUXAO.de || hora >= HORARIO_DE_PUXAO.ate) return;
    const inicio = this.#tempo.inicioDoDia(dia);
    const { diasParada, porDia } = POR_NIVEL[nivel];
    if (this.#contar("regra = 'parada' AND quando >= ?", inicio) >= porDia) return;
    if (this.#contar("regra IN ('parada', 'sumiu', 'manha', 'limite') AND quando > ?", agora - ENTRE_PUXOES) > 0) return;

    const tarefa = this.#agenda.tarefasAbertas()
      .filter((t) => this.#agenda.diasParada(t, agora) >= diasParada || (t.prazo !== null && t.prazo < dia))
      .filter((t) => this.#contar("chave = ?", `parada:${t.id}:${dia}`) === 0)
      .sort((a, b) => a.mexida_em - b.mexida_em)[0];
    if (!tarefa) return;
    this.#avisar(agora, "parada", `parada:${tarefa.id}:${dia}`,
      () => textoParada(nivel, tarefa, this.#agenda.diasParada(tarefa, agora)));
  }

  /** Aviso por conta dela: respeita o limite do dia. */
  #avisar(agora: number, regra: Regra, chave: string, texto: () => string): void {
    if (this.enviadosHoje(agora) >= MAXIMO_POR_DIA) return;
    if (this.#contar("chave = ?", chave) > 0) return;
    const pronto = texto();
    if (pronto) this.#criar(regra, chave, pronto, agora);
  }

  #criar(regra: string, chave: string, texto: string, agora: number): void {
    const { mudou } = this.#banco.rodar(
      "INSERT INTO avisos (regra, chave, texto, quando) VALUES (?, ?, ?, ?) ON CONFLICT (chave) DO NOTHING",
      regra, chave, texto, agora,
    );
    if (mudou) this.#conversa.adicionar("assistant", texto, agora, "aviso");
  }

  #contar(condicao: string, valor: string | number): number {
    return this.#banco.um<{ n: number }>(`SELECT count(*) AS n FROM avisos WHERE ${condicao}`, valor)!.n;
  }

  #hora(momento: number): number {
    return Number(this.#tempo.hora(momento).slice(0, 2));
  }

  #textoLembrete(lembrete: Lembrete, agora: number): string {
    if (agora - lembrete.quando <= 5 * MINUTO) return `Lembrete: ${lembrete.texto}`;
    const [dia, hoje] = [this.#tempo.dia(lembrete.quando), this.#tempo.dia(agora)];
    const quando = dia === hoje ? "" : dia === somarDias(hoje, -1) ? "ontem " : `${dia.slice(8)}/${dia.slice(5, 7)} `;
    return `Lembrete: ${lembrete.texto} (era pra ${quando}${this.#tempo.hora(lembrete.quando)})`;
  }
}

function textoParada(nivel: Nivel, tarefa: Tarefa, dias: number): string {
  const tempo = dias < 1 ? "O prazo já passou" : dias === 1 ? "Já faz 1 dia" : `Já são ${dias} dias`;
  return {
    leve: `Oi! "${tarefa.nome}" ainda tá na lista. Quer ver isso hoje?`,
    normal: `Bora resolver "${tarefa.nome}"? ${tempo}${dias < 1 ? "" : " enrolando"}.`,
    semdo: `${tempo}, mano. "${tarefa.nome}". Para de enrolar e faz essa porra agora.`,
  }[nivel];
}

function textoLimite(nivel: Nivel, categoria: string, excesso: number): string {
  const passou = `${categoria} passou ${reais(excesso)} do combinado`;
  return {
    leve: `${passou}. Só pra tu ficar sabendo.`,
    normal: `${passou}. Segura a mão até virar o mês.`,
    semdo: `${passou}. Tu mesmo botou esse limite, lembra? Fecha essa carteira.`,
  }[nivel];
}
