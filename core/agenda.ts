import type { Banco } from "./banco.ts";
import { DIA, HORA, diaDaSemana, diaDoMes, diaPorExtenso, diasEntre, maiuscula, somarDias, type Tempo } from "./tempo.ts";

export interface Tarefa {
  id: number;
  nome: string;
  prazo: string | null;
  situacao: "aberta" | "feita" | "apagada";
  adiamentos: number;
  criada_em: number;
  mexida_em: number;
  feita_em: number | null;
}

export interface Evento {
  id: number;
  nome: string;
  detalhe: string;
  inicio: number;
  fim: number;
  avisar_min: number;
  dia_todo: number;
  /** Quantas outras pessoas o convite tem. */
  convidados: number;
}

/** Compromisso como veio do Google, já traduzido. */
export interface DoGoogle {
  google_id: string;
  nome: string;
  detalhe: string;
  inicio: number;
  fim: number;
  avisar_min: number;
  dia_todo: boolean;
  convidados: number;
}

export interface PorEnviar extends Evento {
  google_id: string;
  pendente: "criar" | "apagar";
}

export type Repetir = "nunca" | "dia" | "semana" | "mes";

export interface Lembrete {
  id: number;
  texto: string;
  quando: number;
  repetir: Repetir;
  dia_base: number;
  furar_silencio: number;
}

export interface Marcar {
  nome: string;
  detalhe: string;
  inicio: number;
  fim: number;
  avisar_min: number;
  /** Compromisso que sai da agenda quando este entra (remarcação). */
  substitui: number | null;
}

interface Acao {
  id: number;
  tipo: "marcar" | "desmarcar";
  dados: string;
  situacao: "proposta" | "confirmada" | "recusada";
  mensagem_id: number | null;
  criada_em: number;
  resolvida_em: number | null;
}

/** O cartão de confirmação como a tela mostra. */
export interface Cartao {
  id: number;
  tipo: Acao["tipo"];
  situacao: Acao["situacao"];
  titulo: string;
  quando: string;
  resultado: string;
}

/** Pedido que não dá para cumprir, com explicação que pode ser mostrada. */
export class NaoDa extends Error {}

export class Agenda {
  readonly #banco: Banco;
  readonly #tempo: Tempo;

  constructor(banco: Banco, tempo: Tempo) {
    this.#banco = banco;
    this.#tempo = tempo;
  }

  // Tarefas

  criarTarefa(nome: string, prazo: string | null, agora: number): number {
    return this.#banco.rodar(
      "INSERT INTO tarefas (nome, prazo, criada_em, mexida_em) VALUES (?, ?, ?, ?)",
      nome, prazo, agora, agora,
    ).id;
  }

  tarefasAbertas(): Tarefa[] {
    return this.#banco.todos(
      "SELECT * FROM tarefas WHERE situacao = 'aberta' ORDER BY prazo IS NULL, prazo, id",
    );
  }

  /** Abertas e as que ele concluiu hoje, na ordem em que entraram. */
  tarefasDeHoje(agora: number): Tarefa[] {
    return this.#banco.todos(
      `SELECT * FROM tarefas
        WHERE situacao = 'aberta' OR (situacao = 'feita' AND feita_em >= ?) ORDER BY id`,
      this.#tempo.inicioDoDia(this.#tempo.dia(agora)),
    );
  }

  concluirTarefa(id: number, agora: number): boolean {
    return this.#banco.rodar(
      "UPDATE tarefas SET situacao = 'feita', feita_em = ? WHERE id = ? AND situacao = 'aberta'",
      agora, id,
    ).mudou > 0;
  }

  reabrirTarefa(id: number): boolean {
    return this.#banco.rodar(
      "UPDATE tarefas SET situacao = 'aberta', feita_em = NULL WHERE id = ? AND situacao = 'feita'", id,
    ).mudou > 0;
  }

  adiarTarefa(id: number, prazo: string, agora: number): boolean {
    return this.#banco.rodar(
      `UPDATE tarefas SET prazo = ?, adiamentos = adiamentos + 1, mexida_em = ?
        WHERE id = ? AND situacao = 'aberta'`,
      prazo, agora, id,
    ).mudou > 0;
  }

  apagarTarefa(id: number): boolean {
    return this.#banco.rodar(
      "UPDATE tarefas SET situacao = 'apagada' WHERE id = ? AND situacao <> 'apagada'", id,
    ).mudou > 0;
  }

  /** Há quantos dias ninguém mexe na tarefa. */
  diasParada(tarefa: Tarefa, agora: number): number {
    return diasEntre(this.#tempo.dia(tarefa.mexida_em), this.#tempo.dia(agora));
  }

  // Compromissos: só entram ou saem da agenda por um cartão confirmado.

  eventos(de: number, ate: number): Evento[] {
    return this.#banco.todos(
      "SELECT * FROM eventos WHERE desmarcado = 0 AND inicio < ? AND fim > ? ORDER BY inicio, id",
      ate, de,
    );
  }

  evento(id: number): Evento | undefined {
    return this.#banco.um("SELECT * FROM eventos WHERE id = ? AND desmarcado = 0", id);
  }

  /** "Quarta, 30 de dezembro, 12:15 às 13:00", ou "Quarta, 30 de dezembro, dia todo". */
  quando({ inicio, fim, dia_todo }: { inicio: number; fim: number; dia_todo?: number }): string {
    if (!dia_todo) return this.#tempo.intervalo(inicio, fim);
    const [de, ate] = [this.#tempo.dia(inicio), this.#tempo.dia(fim - 1)];
    return maiuscula(`${diaPorExtenso(de)}${de === ate ? "" : ` até ${diaPorExtenso(ate)}`}, dia todo`);
  }

  proporMarcar(dados: Marcar, agora: number): number {
    return this.#propor("marcar", dados, agora);
  }

  proporDesmarcar(evento: Evento, agora: number): number {
    return this.#propor("desmarcar", evento, agora);
  }

  #propor(tipo: Acao["tipo"], dados: object, agora: number): number {
    return this.#banco.rodar(
      "INSERT INTO acoes (tipo, dados, criada_em) VALUES (?, ?, ?)", tipo, JSON.stringify(dados), agora,
    ).id;
  }

  ligarCartoes(ids: number[], mensagemId: number): void {
    for (const id of ids) this.#banco.rodar("UPDATE acoes SET mensagem_id = ? WHERE id = ?", mensagemId, id);
  }

  /** Cartão que ninguém chegou a ver, porque a resposta falhou no meio. */
  descartarCartoes(ids: number[], agora: number): void {
    for (const id of ids) {
      this.#banco.rodar(
        "UPDATE acoes SET situacao = 'recusada', resolvida_em = ? WHERE id = ? AND situacao = 'proposta'",
        agora, id,
      );
    }
  }

  /** Confirma ou recusa. Repetir o toque não muda nada: vale a primeira decisão. */
  resolver(id: number, confirmar: boolean, agora: number, avisoLigado: boolean): Cartao {
    return this.#banco.transacao(() => {
      const acao = this.#banco.um<Acao>("SELECT * FROM acoes WHERE id = ?", id);
      if (!acao) throw new NaoDa("Esse cartão não existe.");
      if (acao.situacao !== "proposta") return this.#cartao(acao, avisoLigado);
      if (confirmar) this.#executar(acao, agora);
      this.#banco.rodar(
        "UPDATE acoes SET situacao = ?, resolvida_em = ? WHERE id = ?",
        confirmar ? "confirmada" : "recusada", agora, id,
      );
      return this.#cartao(this.#banco.um<Acao>("SELECT * FROM acoes WHERE id = ?", id)!, avisoLigado);
    });
  }

  #executar(acao: Acao, agora: number): void {
    if (acao.tipo === "desmarcar") {
      this.#desmarcar((JSON.parse(acao.dados) as Evento).id);
      return;
    }
    const dados = JSON.parse(acao.dados) as Marcar;
    if (dados.inicio <= agora) throw new NaoDa("Esse horário já passou. Pede outro pra ela.");
    // Confirmado já dentro da janela do aviso: avisar agora seria repetir o que ele acabou de ler.
    if (dados.inicio - dados.avisar_min * 60 <= agora) {
      dados.avisar_min = 0;
      this.#banco.rodar("UPDATE acoes SET dados = ? WHERE id = ?", JSON.stringify(dados), acao.id);
    }
    if (dados.substitui !== null) this.#desmarcar(dados.substitui);
    this.#banco.rodar(
      `INSERT INTO eventos (nome, detalhe, inicio, fim, avisar_min, google_id, pendente)
       VALUES (?, ?, ?, ?, ?, lower(hex(randomblob(16))), 'criar')`,
      dados.nome, dados.detalhe, dados.inicio, dados.fim, dados.avisar_min,
    );
  }

  #desmarcar(id: number): void {
    this.#banco.rodar("UPDATE eventos SET desmarcado = 1, pendente = 'apagar' WHERE id = ?", id);
  }

  cartoes(mensagemIds: number[], avisoLigado: boolean): Map<number, Cartao[]> {
    const porMensagem = new Map<number, Cartao[]>();
    if (!mensagemIds.length) return porMensagem;
    const acoes = this.#banco.todos<Acao>(
      `SELECT * FROM acoes WHERE mensagem_id IN (${mensagemIds.map(() => "?").join()}) ORDER BY id`,
      ...mensagemIds,
    );
    for (const acao of acoes) {
      const lista = porMensagem.get(acao.mensagem_id!) ?? [];
      lista.push(this.#cartao(acao, avisoLigado));
      porMensagem.set(acao.mensagem_id!, lista);
    }
    return porMensagem;
  }

  /** O que ele decidiu nos cartões desde o momento dado, para o modelo ficar sabendo. */
  decisoesDesde(momento: number): string[] {
    return this.#banco.todos<Acao>(
      "SELECT * FROM acoes WHERE mensagem_id IS NOT NULL AND (criada_em >= ? OR resolvida_em >= ?) ORDER BY id",
      momento, momento,
    ).map((a) => {
      const dados = JSON.parse(a.dados) as Marcar & Partial<Evento>;
      const situacao = a.situacao === "proposta" ? "ainda sem resposta" : a.situacao;
      return `${a.tipo} "${dados.nome}", ${this.quando(dados)}: ${situacao}`;
    });
  }

  #cartao(acao: Acao, avisoLigado: boolean): Cartao {
    const dados = JSON.parse(acao.dados) as Marcar & Partial<Evento>;
    const dia = `${diaDaSemana(this.#tempo.dia(dados.inicio))}, ${dados.dia_todo ? "dia todo" : this.#tempo.hora(dados.inicio)}`;
    let resultado = "";
    if (acao.situacao === "recusada") {
      resultado = acao.tipo === "marcar" ? "Não marquei." : "Deixei na agenda.";
    } else if (acao.situacao === "confirmada") {
      resultado = acao.tipo === "desmarcar"
        ? `Desmarcado: ${dia}.${dados.convidados ? " Quem foi convidado não fica sabendo por mim, avisa a galera." : ""}`
        : `Marcado: ${dia}. ${this.#promessa(dados.avisar_min, avisoLigado)}`;
    }
    return {
      id: acao.id, tipo: acao.tipo, situacao: acao.situacao, titulo: dados.nome,
      quando: this.quando(dados), resultado,
    };
  }

  #promessa(minutos: number, avisoLigado: boolean): string {
    if (!avisoLigado) return "O aviso de sair tá desligado em Puxões, então essa é contigo.";
    if (minutos === 0) return "Tá em cima da hora, então nem vou avisar de novo.";
    return `Te aviso ${duracao(minutos)} antes, e não adianta silenciar.`;
  }

  // Cópia do Google. Aqui fica só o que falta levar e o que chegou; a rede é de quem chama.

  /** Compromissos futuros que o Google ainda não sabe que entraram ou saíram. */
  porEnviar(agora: number): PorEnviar[] {
    return this.#banco.todos(
      "SELECT * FROM eventos WHERE pendente IS NOT NULL AND google_id IS NOT NULL AND fim > ? ORDER BY id", agora,
    );
  }

  /** Só dá baixa no que foi mandado: ele pode ter desmarcado enquanto o pedido estava no caminho. */
  enviado({ id, pendente }: PorEnviar): void {
    this.#banco.rodar("UPDATE eventos SET pendente = NULL WHERE id = ? AND pendente = ?", id, pendente);
  }

  /**
   * Recebe tudo o que o Google tem entre dois momentos. O que não veio saiu de lá, menos o que
   * espera envio e o que acabou de ser mandado.
   */
  receber(eventos: DoGoogle[], de: number, ate: number, recemMandados: ReadonlySet<string>, agora: number): void {
    this.#banco.transacao(() => {
      this.#banco.gravar("agenda_copiada_em", String(agora));
      for (const e of eventos) {
        this.#banco.rodar(
          `INSERT INTO eventos (google_id, nome, detalhe, inicio, fim, avisar_min, dia_todo, convidados, de_fora)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT (google_id) DO UPDATE SET
             nome = excluded.nome, detalhe = excluded.detalhe, inicio = excluded.inicio, fim = excluded.fim,
             avisar_min = iif(de_fora, excluded.avisar_min, avisar_min),
             dia_todo = excluded.dia_todo, convidados = excluded.convidados, desmarcado = 0
           WHERE pendente IS NULL`,
          e.google_id, e.nome, e.detalhe, e.inicio, e.fim, e.avisar_min, e.dia_todo ? 1 : 0, e.convidados,
        );
      }
      const vieram = new Set(eventos.map((e) => e.google_id));
      const daqui = this.#banco.todos<{ id: number; google_id: string }>(
        `SELECT id, google_id FROM eventos
          WHERE desmarcado = 0 AND pendente IS NULL AND google_id IS NOT NULL AND inicio < ? AND fim > ?`,
        ate, de,
      );
      for (const { id, google_id } of daqui) {
        if (vieram.has(google_id) || recemMandados.has(google_id)) continue;
        this.#banco.rodar("UPDATE eventos SET desmarcado = 1 WHERE id = ?", id);
      }
    });
  }

  /** Última vez que a agenda do Google chegou; nulo quando não está ligada. */
  copiadaEm(): number | null {
    return Number(this.#banco.ler("agenda_copiada_em")) || null;
  }

  /** Desliga do Google: o que veio de lá some, e o que nasceu aqui fica pronto para uma próxima ligação. */
  separar(): void {
    this.#banco.transacao(() => {
      this.#banco.apagar("agenda_copiada_em");
      this.#banco.rodar("UPDATE eventos SET desmarcado = 1, pendente = NULL WHERE de_fora = 1");
      this.#banco.rodar("UPDATE eventos SET pendente = iif(desmarcado, NULL, 'criar') WHERE de_fora = 0");
    });
  }

  // Lembretes

  criarLembrete(texto: string, quando: number, repetir: Repetir, furarSilencio: boolean): number {
    return this.#banco.rodar(
      "INSERT INTO lembretes (texto, quando, repetir, dia_base, furar_silencio) VALUES (?, ?, ?, ?, ?)",
      texto, quando, repetir, Number(this.#tempo.dia(quando).slice(8)), furarSilencio ? 1 : 0,
    ).id;
  }

  lembretes(ate = Number.MAX_SAFE_INTEGER): Lembrete[] {
    return this.#banco.todos(
      "SELECT * FROM lembretes WHERE situacao = 'pendente' AND quando <= ? ORDER BY quando, id", ate,
    );
  }

  cancelarLembrete(id: number): boolean {
    return this.#banco.rodar(
      "UPDATE lembretes SET situacao = 'cancelado' WHERE id = ? AND situacao = 'pendente'", id,
    ).mudou > 0;
  }

  /** Encerra o lembrete entregue, ou passa para a próxima vez se ele se repete. */
  lembreteEntregue(lembrete: Lembrete, agora: number): void {
    if (lembrete.repetir === "nunca") {
      this.#banco.rodar("UPDATE lembretes SET situacao = 'entregue' WHERE id = ?", lembrete.id);
      return;
    }
    let quando = lembrete.quando;
    while (quando <= agora) quando = this.#proxima(quando, lembrete);
    this.#banco.rodar("UPDATE lembretes SET quando = ? WHERE id = ?", quando, lembrete.id);
  }

  #proxima(quando: number, lembrete: Lembrete): number {
    const [dia, hora] = [this.#tempo.dia(quando), this.#tempo.hora(quando)];
    const proximo = lembrete.repetir === "mes"
      ? diaDoMes(Number(dia.slice(0, 4)), Number(dia.slice(5, 7)) + 1, lembrete.dia_base)
      : somarDias(dia, lembrete.repetir === "semana" ? 7 : 1);
    return this.#tempo.deLocal(`${proximo}T${hora}`)!;
  }

  // Tela Hoje

  hoje(agora: number) {
    const dia = this.#tempo.dia(agora);
    const inicio = this.#tempo.inicioDoDia(dia);
    const fimDoDia = this.#tempo.inicioDoDia(somarDias(dia, 1));
    const eventos = this.eventos(inicio, fimDoDia);
    const comHora = eventos.filter((e) => !e.dia_todo);
    const diaTodo = eventos.find((e) => e.dia_todo)?.nome;
    const proximo = comHora.find((e) => e.fim > agora);
    const tarefas = this.tarefasDeHoje(agora);
    return {
      dia,
      titulo: comHora.length || !diaTodo
        ? this.#titulo(comHora.filter((e) => e.fim > agora), comHora.length, agora)
        : `${diaTodo}. Sem hora marcada, o\u00a0dia é teu.`,
      resumo: this.#resumo(tarefas, agora),
      eventos: eventos.map((e) => ({
        id: e.id, hora: e.dia_todo ? "dia todo" : this.#tempo.hora(e.inicio), nome: e.nome,
        info: this.#info(e, agora), proximo: e === proximo, passou: e.fim <= agora,
      })),
      tarefas: tarefas.map((t) => ({
        id: t.id, nome: t.nome, feita: t.situacao === "feita",
        prazo: t.situacao === "aberta" && t.prazo ? this.#prazo(t.prazo, dia) : "",
        atrasada: t.situacao === "aberta" && t.prazo !== null && t.prazo < dia,
      })),
    };
  }

  #titulo(faltam: Evento[], total: number, agora: number): string {
    if (total === 0) return "Agenda vazia. O\u00a0dia é todo teu.";
    if (faltam.length === 0) return "Agenda zerada por hoje. O resto é teu.";
    const ultimo = faltam.at(-1)!;
    const fim = horaFalada(this.#tempo.hora(ultimo.fim));
    if (faltam.length === 1) {
      return ultimo.inicio <= agora
        ? `Tá rolando ${ultimo.nome} até as ${fim}.`
        : `Só ${ultimo.nome} às ${horaFalada(this.#tempo.hora(ultimo.inicio))}. O resto é teu.`;
    }
    return `Dia cheio até as ${fim}. Depois é teu.`;
  }

  #resumo(tarefas: Tarefa[], agora: number): string {
    if (tarefas.length === 0) return "Nada na lista. Se tem coisa pendente, me conta antes que tu esqueça.";
    const abertas = tarefas.filter((t) => t.situacao === "aberta");
    if (abertas.length === 0) return "Zerou a lista. Hoje eu não tenho nem do que reclamar.";
    const parada = abertas.reduce((a, b) => (a.mexida_em <= b.mexida_em ? a : b));
    const dias = this.diasParada(parada, agora);
    if (dias >= 3) {
      const falta = abertas.length === 1 ? "Falta 1 coisa" : `Faltam ${abertas.length} coisas`;
      return `${falta} da lista. "${parada.nome}" tá parada faz ${dias} dias, viu?`;
    }
    return abertas.length === 1
      ? "Falta 1 coisa da lista. Essa sai rápido, bora."
      : `Faltam ${abertas.length} coisas da lista. Escolhe uma e vai.`;
  }

  #info(evento: Evento, agora: number): string {
    if (evento.dia_todo) return evento.detalhe;
    if (evento.fim <= agora) return "já foi";
    if (evento.inicio <= agora) return "agora";
    const faltam = Math.ceil((evento.inicio - agora) / 60);
    if (faltam <= 60) return `em ${faltam} min`;
    return evento.detalhe || duracao(Math.round((evento.fim - evento.inicio) / 60));
  }

  #prazo(prazo: string, hoje: string): string {
    const dias = diasEntre(hoje, prazo);
    if (dias < 0) return dias === -1 ? "venceu ontem" : `venceu faz ${-dias} dias`;
    if (dias === 0) return "é hoje";
    if (dias === 1) return "até amanhã";
    return dias < 7 ? `até ${diaDaSemana(prazo)}` : `até ${prazo.slice(8)}/${prazo.slice(5, 7)}`;
  }

  /** Mensagem da manhã; vazia quando não há nada para contar. */
  bomDia(agora: number): string {
    const { eventos, tarefas } = this.hoje(agora);
    const partes: string[] = [];
    const agendados = eventos.filter((e) => !e.passou);
    if (agendados.length) partes.push(`Hoje: ${agendados.map((e) => `${e.hora} ${e.nome}`).join(", ")}.`);
    const vencem = tarefas.filter((t) => !t.feita && (t.atrasada || t.prazo === "é hoje"));
    if (vencem.length) partes.push(`Pra não passar de hoje: ${vencem.map((t) => t.nome).join(", ")}.`);
    const outras = tarefas.filter((t) => !t.feita).length - vencem.length;
    if (outras) partes.push(outras === 1 ? "Mais 1 coisa na lista." : `Mais ${outras} coisas na lista.`);
    return partes.length ? `Bom dia. ${partes.join(" ")}` : "";
  }

  /** O que aconteceu hoje até agora: tarefas feitas e compromissos com hora que já acabaram. */
  feitoHoje(agora: number): { tarefas: string[]; compromissos: string[] } {
    const { eventos, tarefas } = this.hoje(agora);
    return {
      tarefas: tarefas.filter((t) => t.feita).map((t) => t.nome),
      compromissos: eventos.filter((e) => e.passou).map((e) => e.nome),
    };
  }
}

export const LIMITE_AGENDA = 7 * DIA;

export function duracao(minutos: number): string {
  if (minutos * 60 < HORA) return `${minutos} min`;
  const [h, m] = [Math.floor(minutos / 60), minutos % 60];
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "16:00" vira "16h", "19:30" vira "19h30". */
export function horaFalada(hora: string): string {
  return `${Number(hora.slice(0, 2))}h${hora.endsWith(":00") ? "" : hora.slice(3)}`;
}

