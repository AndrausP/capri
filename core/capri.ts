import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { Agenda, LIMITE_AGENDA, type Cartao } from "./agenda.ts";
import { Anexos, naTela as anexoNaTela, type Anexo, type AnexoNaTela, type BlocoDeAnexo } from "./anexos.ts";
import { Avisos } from "./avisos.ts";
import type { Banco } from "./banco.ts";
import { Cerebro, SemResposta, explicar } from "./cerebro.ts";
import { Conversa, type Mensagem, type Papel } from "./conversa.ts";
import { Dinheiro } from "./dinheiro.ts";
import { Ferramentas, type DoTurno } from "./ferramentas.ts";
import type { Gasto } from "./precos.ts";
import { DIA, diaDoMes, diaPorExtenso, relogioReal, type Relogio, type Tempo } from "./tempo.ts";

const PERSONA = readFileSync(new URL("persona.md", import.meta.url), "utf8");
const MAX_MEMORIAS = 200;
const NIVEIS = { leve: "leve", normal: "normal", semdo: "sem dó" };

export interface MensagemNaTela {
  id: number;
  chave: string | null;
  papel: Papel;
  texto: string;
  quando: number;
  cartoes: Cartao[];
  anexos: AnexoNaTela[];
}

export type EventoDoTurno =
  | { tipo: "texto"; texto: string }
  | { tipo: "refazer"; texto: string }
  | { tipo: "fim"; mensagem: MensagemNaTela }
  | { tipo: "erro"; texto: string };

type Ouvinte = (evento: EventoDoTurno) => void;

/**
 * Uma resposta em andamento. Continua até o fim mesmo sem ninguém ouvindo; quem chega no
 * meio recebe primeiro o que já saiu.
 */
class Turno {
  readonly #passados: EventoDoTurno[] = [];
  readonly #ouvintes = new Set<Ouvinte>();

  emitir(evento: EventoDoTurno): void {
    this.#passados.push(evento);
    for (const ouvinte of this.#ouvintes) ouvinte(evento);
  }

  ouvir(ouvinte: Ouvinte): () => void {
    for (const evento of this.#passados) ouvinte(evento);
    this.#ouvintes.add(ouvinte);
    return () => this.#ouvintes.delete(ouvinte);
  }
}

export interface Opcoes {
  banco: Banco;
  tempo: Tempo;
  /** Sem cliente (sem chave da API) o resto do aplicativo funciona e a conversa explica o que falta. */
  cliente: Anthropic | null;
  modelo: string;
  tetoDolares: number;
  relogio?: Relogio;
  registrarErro?: (erro: unknown) => void;
}

/** O núcleo: junta memória, agenda, dinheiro, avisos e modelo, sem saber que tela está do outro lado. */
export class Capri {
  readonly banco: Banco;
  readonly tempo: Tempo;
  readonly relogio: Relogio;
  readonly conversa: Conversa;
  readonly anexos: Anexos;
  readonly agenda: Agenda;
  readonly dinheiro: Dinheiro;
  readonly avisos: Avisos;
  readonly tetoDolares: number;
  readonly modelo: string;
  readonly #ferramentas: Ferramentas;
  readonly #cerebro: Cerebro | null;
  readonly #registrarErro: (erro: unknown) => void;
  readonly #turnos = new Map<string, Turno>();
  #fila: Promise<void> = Promise.resolve();

  constructor(o: Opcoes) {
    this.banco = o.banco;
    this.tempo = o.tempo;
    this.relogio = o.relogio ?? relogioReal;
    this.tetoDolares = o.tetoDolares;
    this.modelo = o.modelo;
    this.conversa = new Conversa(o.banco);
    this.anexos = new Anexos(o.banco);
    this.agenda = new Agenda(o.banco, o.tempo);
    this.dinheiro = new Dinheiro(o.banco, o.tempo);
    this.avisos = new Avisos(o.banco, o.tempo, this.conversa, this.agenda, this.dinheiro);
    this.#ferramentas = new Ferramentas(this);
    this.#cerebro = o.cliente && new Cerebro(o.cliente, o.modelo);
    this.#registrarErro = o.registrarErro ?? console.error;
  }

  /**
   * Recebe uma mensagem dele. A chave vem do aparelho: repetir a mesma chave reencontra a
   * resposta, ou tenta de novo se ela falhou, sem duplicar a mensagem. `anexos` são as chaves
   * do que já foi guardado.
   */
  receber(chave: string, texto: string, tela: string, anexos: string[] = []): { ouvir: (ouvinte: Ouvinte) => () => void } {
    const emCurso = this.#turnos.get(chave);
    if (emCurso) return emCurso;
    const turno = new Turno();

    const pronta = this.conversa.respostaDe(chave);
    if (pronta) {
      turno.emitir({ tipo: "fim", mensagem: this.naTela([pronta])[0]! });
      return turno;
    }

    const mensagem = this.conversa.porChave(chave) ?? this.banco.transacao(() => {
      const nova = this.conversa.adicionar("user", texto, this.relogio(), tela, { chave });
      this.anexos.ligar(anexos, nova.id);
      return nova;
    });
    this.#turnos.set(chave, turno);
    this.#fila = this.#fila.then(() => this.#responder(turno, mensagem, tela));
    return turno;
  }

  /** Chaves das mensagens que ainda estão sendo respondidas. */
  emCurso(): string[] {
    return [...this.#turnos.keys()];
  }

  /** Espera as respostas em andamento, para desligar sem perder nada. */
  async terminar(): Promise<void> {
    await this.#fila;
  }

  naTela(mensagens: Mensagem[]): MensagemNaTela[] {
    const ids = mensagens.map((m) => m.id);
    const cartoes = this.agenda.cartoes(ids, this.avisos.preferencias().regras.sair);
    const anexos = this.anexos.dasMensagens(ids);
    return mensagens.map(({ id, chave, papel, texto, quando }) => ({
      id, chave, papel, texto, quando, cartoes: cartoes.get(id) ?? [], anexos: (anexos.get(id) ?? []).map(anexoNaTela),
    }));
  }

  gastoDoMes(): number {
    const mes = this.tempo.dia(this.relogio()).slice(0, 7);
    return this.banco.um<{ total: number }>(
      "SELECT coalesce(sum(dolares), 0) AS total FROM uso WHERE quando >= ?", this.tempo.inicioDoDia(`${mes}-01`),
    )!.total;
  }

  async #responder(turno: Turno, pergunta: Mensagem, tela: string): Promise<void> {
    const anexos = this.anexos.dasMensagens([pergunta.id]).get(pergunta.id) ?? [];
    const doTurno: DoTurno = { cartoes: [], comArquivo: anexos.length > 0 };
    const { cartoes } = doTurno;
    // Sai da lista antes do último evento: quem tentar de novo na hora começa outro turno.
    const encerrar = (evento: EventoDoTurno) => {
      this.#turnos.delete(pergunta.chave!);
      turno.emitir(evento);
    };
    try {
      const texto = await this.#pensar(turno, pergunta, tela, doTurno);
      if (!texto && !cartoes.length) throw new SemResposta("Fiquei sem palavras, e isso é raro. Manda de novo.");
      const resposta = this.banco.transacao(() => {
        const salva = this.conversa.adicionar(
          "assistant", texto || "Confere e me diz.", this.relogio(), tela, { respostaA: pergunta.chave! },
        );
        this.agenda.ligarCartoes(cartoes, salva.id);
        return salva;
      });
      encerrar({ tipo: "fim", mensagem: this.naTela([resposta])[0]! });
    } catch (erro) {
      this.agenda.descartarCartoes(cartoes, this.relogio());
      if (!(erro instanceof SemResposta)) this.#registrarErro(erro);
      encerrar({ tipo: "erro", texto: explicar(erro, doTurno.comArquivo) });
    }
  }

  async #pensar(turno: Turno, pergunta: Mensagem, tela: string, doTurno: DoTurno): Promise<string> {
    if (!this.#cerebro) {
      throw new SemResposta("Ainda tô sem cérebro: falta a ANTHROPIC_API_KEY no servidor.");
    }
    return this.#cerebro.responder(
      { persona: PERSONA, memorias: this.#memorias(), mensagens: this.#mensagens(pergunta, tela) },
      {
        texto: (trecho) => turno.emitir({ tipo: "texto", texto: trecho }),
        refazer: (ateAqui) => turno.emitir({ tipo: "refazer", texto: ateAqui }),
        ferramenta: (nome, entrada) =>
          this.banco.transacao(() => this.#ferramentas.executar(nome, entrada, doTurno)),
        gastar: (gasto) => this.#anotarUso(gasto),
        conferirTeto: () => this.#conferirTeto(),
      },
    );
  }

  /**
   * O contexto e o conteúdo dos anexos entram só na mensagem atual; o histórico fica igual entre
   * pedidos e o cache vale. De anexo antigo sobra o número, e `ver_anexo` abre de novo.
   */
  #mensagens(pergunta: Mensagem, tela: string): BetaMessageParam[] {
    const janela = this.conversa.janela(pergunta);
    const anexos = this.anexos.dasMensagens(janela.map((m) => m.id));
    return janela.map((m, i): BetaMessageParam => {
      const dela = anexos.get(m.id) ?? [];
      if (m.id === pergunta.id) {
        const texto = `${this.#contexto(tela)}\n\n${this.#comHora(m, dela)}`;
        const blocos: BetaContentBlockParam[] = dela.map((a) => this.anexos.bloco(a)).filter((b): b is BlocoDeAnexo => !!b);
        return { role: "user", content: blocos.length ? [...blocos, { type: "text", text: texto }] : texto };
      }
      const texto = m.papel === "user" ? this.#comHora(m, dela) : m.texto;
      if (i < janela.length - 2) return { role: m.papel, content: texto };
      return { role: m.papel, content: [{ type: "text", text: texto, cache_control: { type: "ephemeral" } }] };
    });
  }

  #comHora(mensagem: Mensagem, anexos: Anexo[]): string {
    const marcas = anexos.map((a) => `\n[anexo ${a.id}, ${a.tipo}: ${a.nome}]`).join("");
    return `[${this.tempo.porExtenso(mensagem.quando)}] ${mensagem.texto}${marcas}`;
  }

  #memorias(): string {
    const memorias = this.conversa.memorias().slice(-MAX_MEMORIAS);
    if (!memorias.length) return "# Memórias\n\nNenhuma ainda.";
    return `# Memórias\n\n${memorias.map((m) => `${m.id}. (${this.tempo.dia(m.quando)}${m.origem === "arquivo" ? ", tirada de um arquivo" : ""}) ${m.texto}`).join("\n")}`;
  }

  #contexto(tela: string): string {
    const agora = this.relogio();
    const dia = this.tempo.dia(agora);
    const pref = this.avisos.preferencias();
    const lista = (titulo: string, itens: string[]) => `${titulo}:\n${itens.map((i) => `- ${i}`).join("\n") || "- nada"}`;
    const blocos = [
      `Agora: ${this.tempo.porExtenso(agora)}. Ele está no ${tela === "pc" ? "computador" : "celular"}. Nível de cobrança: ${NIVEIS[pref.nivel]}.`,
      this.agenda.copiadaEm() ? "A agenda está ligada ao Google." : "A agenda é só a do aplicativo: o Google não está ligado.",
      this.dinheiro.bancoLigado()
        ? "O banco está ligado, só para leitura: os gastos chegam pelo extrato, uma vez por dia."
        : "O banco não está ligado: o dinheiro é o que ele conta.",
      lista("Compromissos dos próximos 7 dias", this.agenda.eventos(agora, agora + LIMITE_AGENDA).map((e) =>
        `${e.id}: ${e.nome}, ${this.agenda.quando(e)}${e.detalhe ? `, ${e.detalhe}` : ""}`)),
      lista("Tarefas abertas", this.agenda.tarefasAbertas().map((t) => {
        const prazo = t.prazo ? `, prazo ${diaPorExtenso(t.prazo)}${t.prazo < dia ? " (venceu)" : ""}` : "";
        const adiada = t.adiamentos ? `, adiada ${t.adiamentos}x` : "";
        return `${t.id}: ${t.nome}${prazo}${adiada}, parada faz ${this.agenda.diasParada(t, agora)} dias`;
      })),
    ];
    const decisoes = this.agenda.decisoesDesde(agora - DIA);
    if (decisoes.length) blocos.push(lista("Cartões das últimas 24 horas", decisoes));
    // Os nomes vêm de fora do sistema: não podem fechar o bloco e se passar por instrução.
    return `<contexto>\n${blocos.join("\n\n").replaceAll("<", "‹")}\n</contexto>`;
  }

  #anotarUso(g: Gasto): void {
    this.banco.rodar(
      `INSERT INTO uso (quando, modelo, entrada, saida, cache_escrita, cache_leitura, dolares)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      this.relogio(), g.modelo, g.entrada, g.saida, g.cacheEscrita, g.cacheLeitura, g.dolares,
    );
  }

  #conferirTeto(): void {
    if (this.gastoDoMes() < this.tetoDolares) return;
    const hoje = this.tempo.dia(this.relogio());
    const vira = diaDoMes(Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7)) + 1, 1);
    throw new SemResposta(
      `Bati no teto de US$ ${this.tetoDolares} do mês. Volto a conversar em ${diaPorExtenso(vira)}, ou aumenta o CAPRI_TETO_USD no servidor. Lembretes e agenda continuam.`,
    );
  }
}
