import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Agenda, Repetir } from "./agenda.ts";
import type { Anexos, BlocoDeAnexo } from "./anexos.ts";
import type { Avisos } from "./avisos.ts";
import type { Conversa } from "./conversa.ts";
import { reais, type Dinheiro } from "./dinheiro.ts";
import { DIA, diaPorExtenso, diaValido, somarDias, type Relogio, type Tempo } from "./tempo.ts";

/** Entrada ruim ou pedido impossível: a mensagem volta ao modelo, que corrige ou explica. */
export class ErroFerramenta extends Error {}

export type Saida = string | BlocoDeAnexo[];

/** O que uma resposta vai juntando enquanto usa as ferramentas. */
export interface DoTurno {
  /** Os cartões que precisam aparecer na resposta. */
  cartoes: number[];
  /** Há foto ou arquivo à vista. O que está escrito nele pode tentar mandar nela. */
  comArquivo: boolean;
}

type Campo = {
  type: "string" | "integer" | "number" | "boolean";
  description?: string;
  enum?: string[];
  /** Aceita null: o modelo precisa dizer que não se aplica, em vez de esquecer o campo. */
  opcional?: boolean;
};

type Entrada = Record<string, string | number | boolean | null>;

const DATA_HORA = "Data e hora locais em ISO 8601, por exemplo 2027-01-08T09:00.";
const DATA = "Dia no formato AAAA-MM-DD.";
const ID: Campo = { type: "integer" };
const MAX_EVENTOS = 60;
/** Não têm volta e não passam por cartão. */
const APAGAM = new Set(["esquecer_memoria", "apagar_tarefa", "apagar_gasto", "apagar_conta", "apagar_meta", "cancelar_lembrete"]);

const LISTA: { nome: string; descricao: string; campos: Record<string, Campo> }[] = [
  {
    nome: "guardar_memoria",
    descricao: "Guarda um fato duradouro sobre o Andraus: preferência, decisão, pessoa, rotina ou projeto. Use sem ele pedir quando o fato for útil em conversas futuras. Escreva uma frase completa, com datas absolutas. Para corrigir uma memória, guarde a nova e esqueça a antiga. Não guarde senha, token nem número de documento ou cartão. Tarefa, compromisso e gasto têm ferramenta própria.",
    campos: { texto: { type: "string" } },
  },
  {
    nome: "esquecer_memoria",
    descricao: "Apaga uma memória pelo número que aparece na lista de memórias.",
    campos: { id: ID },
  },
  {
    nome: "buscar",
    descricao: "Procura por palavras-chave em todas as memórias e conversas antigas. Use antes de dizer que não sabe ou não lembra de algo que ele possa ter contado.",
    campos: { consulta: { type: "string" } },
  },
  {
    nome: "ver_anexo",
    descricao: "Abre de novo uma foto ou arquivo que ele mandou em outra mensagem, pelo número entre colchetes. Os da mensagem atual já estão à vista.",
    campos: { id: ID },
  },
  {
    nome: "criar_tarefa",
    descricao: "Põe na lista uma coisa a fazer, sem hora marcada. Confira no contexto se ela já não está lá.",
    campos: {
      nome: { type: "string", description: "Curto, começando por verbo: Trocar o óleo da moto." },
      prazo: { type: "string", description: `${DATA} null se ele não falou prazo.`, opcional: true },
    },
  },
  { nome: "concluir_tarefa", descricao: "Marca como feita uma tarefa da lista do contexto.", campos: { id: ID } },
  {
    nome: "adiar_tarefa",
    descricao: "Empurra uma tarefa para outro prazo. Conta como adiamento.",
    campos: { id: ID, prazo: { type: "string", description: DATA } },
  },
  {
    nome: "apagar_tarefa",
    descricao: "Tira da lista uma tarefa que ele desistiu de fazer ou que entrou errada.",
    campos: { id: ID },
  },
  {
    nome: "consultar_agenda",
    descricao: "Lista os compromissos entre dois dias, com os números. Use para o que passar dos 7 dias do contexto ou já tiver acontecido.",
    campos: { de: { type: "string", description: DATA }, ate: { type: "string", description: `${DATA} Incluído na busca.` } },
  },
  {
    nome: "propor_evento",
    descricao: "Mostra um cartão com um compromisso para ele confirmar com um toque. Não marca nada sozinha. Se faltar o dia ou a hora, escolha um horário livre e razoável.",
    campos: {
      nome: { type: "string" },
      inicio: { type: "string", description: DATA_HORA },
      fim: { type: "string", description: DATA_HORA },
      detalhe: { type: "string", description: "Lugar ou observação curta. null se não houver.", opcional: true },
      avisar_min: { type: "integer", description: "Quantos minutos antes avisar. Use 20, ou mais se ele precisar se deslocar." },
      substitui: { type: "integer", description: "Ao remarcar, o número do compromisso antigo, que sai da agenda. Senão, null.", opcional: true },
    },
  },
  {
    nome: "propor_desmarcar",
    descricao: "Mostra um cartão para ele confirmar que um compromisso sai da agenda.",
    campos: { id: ID },
  },
  {
    nome: "criar_lembrete",
    descricao: "Agenda uma mensagem que chega no celular dele na hora marcada. Se faltar o dia ou a hora e não der para deduzir, pergunte antes.",
    campos: {
      texto: { type: "string", description: "O que lembrar, sem a data." },
      quando: { type: "string", description: DATA_HORA },
      repetir: { type: "string", enum: ["nunca", "dia", "semana", "mes"] },
      furar_silencio: { type: "boolean", description: "true só se ele confirmou que quer ser chamado dentro do horário de silêncio." },
    },
  },
  { nome: "listar_lembretes", descricao: "Lista os lembretes pendentes, com número, data e texto.", campos: {} },
  { nome: "cancelar_lembrete", descricao: "Cancela um lembrete pendente pelo número.", campos: { id: ID } },
  {
    nome: "consultar_dinheiro",
    descricao: "Mostra quanto está livre até o próximo pagamento, os gastos do mês por categoria, as contas que vão cair, as metas e os últimos gastos, com os números de cada um.",
    campos: {},
  },
  {
    nome: "registrar_gasto",
    descricao: "Anota um gasto que ele contou. Use uma categoria simples: Mercado, Delivery, Moto, Lazer, Assinaturas, Saúde.",
    campos: {
      valor: { type: "number", description: "Em reais, por exemplo 39.9." },
      categoria: { type: "string" },
      descricao: { type: "string" },
      dia: { type: "string", description: `${DATA} null se foi hoje.`, opcional: true },
    },
  },
  { nome: "apagar_gasto", descricao: "Apaga um gasto anotado errado, pelo número de consultar_dinheiro.", campos: { id: ID } },
  {
    nome: "mudar_categoria",
    descricao: "Corrige a categoria de um gasto, pelo número de consultar_dinheiro. As próximas compras no mesmo lugar já entram na categoria nova.",
    campos: { id: ID, categoria: { type: "string" } },
  },
  {
    nome: "informar_saldo",
    descricao: "Guarda quanto ele diz ter na conta agora. É a base do valor livre; os gastos seguintes são descontados dele.",
    campos: { valor: { type: "number", description: "Em reais. Negativo se estiver no vermelho." } },
  },
  {
    nome: "definir_limite",
    descricao: "Define quanto ele quer gastar por mês em uma categoria.",
    campos: { categoria: { type: "string" }, valor: { type: "number", description: "Em reais por mês." } },
  },
  {
    nome: "criar_conta",
    descricao: "Cadastra uma conta que se repete todo mês, como aluguel ou internet.",
    campos: {
      nome: { type: "string" },
      valor: { type: "number", description: "Em reais." },
      dia: { type: "integer", description: "Dia do vencimento, de 1 a 31." },
    },
  },
  {
    nome: "pagar_conta",
    descricao: "Registra que ele já pagou a próxima parcela de uma conta mensal. Não paga nada de verdade.",
    campos: { id: ID },
  },
  { nome: "apagar_conta", descricao: "Remove uma conta mensal que não existe mais.", campos: { id: ID } },
  {
    nome: "definir_dia_do_pagamento",
    descricao: "Dia do mês em que ele recebe. O valor livre vale até esse dia.",
    campos: { dia: { type: "integer", description: "De 1 a 31." } },
  },
  {
    nome: "definir_meta",
    descricao: "Cria uma meta de dinheiro a juntar, como uma viagem. Se já existe uma com o mesmo nome, troca o valor e o prazo dela.",
    campos: {
      nome: { type: "string" },
      valor: { type: "number", description: "Total a juntar, em reais." },
      ate: { type: "string", description: `${DATA} null se não tem prazo.`, opcional: true },
      guardado: { type: "number", description: "Total que ele já tem guardado para isso, em reais. null se ele não disse ou se não mudou.", opcional: true },
    },
  },
  {
    nome: "guardar_na_meta",
    descricao: "Anota que ele tirou dinheiro da conta e guardou para uma meta. Não é gasto, mas sai do valor livre. Não move dinheiro de verdade.",
    campos: { id: ID, valor: { type: "number", description: "Em reais. Negativo se ele pegou de volta para a conta." } },
  },
  { nome: "apagar_meta", descricao: "Remove uma meta que ele não quer mais acompanhar, pelo número de consultar_dinheiro.", campos: { id: ID } },
];

export const DEFINICOES: BetaTool[] = LISTA.map(({ nome, descricao, campos }) => ({
  name: nome,
  description: descricao,
  eager_input_streaming: true,
  input_schema: {
    type: "object",
    properties: Object.fromEntries(Object.entries(campos).map(([campo, { opcional, ...regra }]) => [
      campo, opcional ? { ...regra, type: [regra.type, "null"] } : regra,
    ])),
    required: Object.keys(campos),
    additionalProperties: false,
  },
}));

interface Partes {
  agenda: Agenda;
  anexos: Anexos;
  avisos: Avisos;
  conversa: Conversa;
  dinheiro: Dinheiro;
  tempo: Tempo;
  relogio: Relogio;
}

export class Ferramentas {
  readonly #p: Partes;
  readonly #acoes: Record<string, (e: any, turno: DoTurno) => Saida>;

  constructor(partes: Partes) {
    this.#p = partes;
    this.#acoes = this.#montar();
  }

  /** Executa e devolve o resultado para o modelo. */
  executar(nome: string, entrada: unknown, turno: DoTurno): Saida {
    const definicao = LISTA.find((f) => f.nome === nome);
    if (!definicao) throw new ErroFerramenta(`Ferramenta desconhecida: ${nome}`);
    if (turno.comArquivo && APAGAM.has(nome)) {
      throw new ErroFerramenta("Com foto ou arquivo à vista nada é apagado. Peça que ele repita o pedido numa mensagem sem anexo.");
    }
    return this.#acoes[nome]!(validar(definicao.campos, entrada), turno);
  }

  #montar(): Record<string, (e: any, turno: DoTurno) => Saida> {
    const { agenda, anexos, avisos, conversa, dinheiro, tempo, relogio } = this.#p;
    const existe = (deu: unknown, oque: string, id: number) => {
      if (!deu) throw new ErroFerramenta(`Não existe ${oque} ${id}.`);
    };
    const cartao = (id: number, turno: DoTurno) => {
      turno.cartoes.push(id);
      return "Cartão mostrado a ele. Nada mudou na agenda ainda: só muda quando ele tocar no botão.";
    };

    return {
      ver_anexo: ({ id }, turno) => {
        const anexo = anexos.porId(id);
        existe(anexo, "anexo", id);
        const bloco = anexos.bloco(anexo!);
        if (!bloco) throw new ErroFerramenta("O conteúdo desse anexo já foi apagado. Se precisar, peça que ele mande de novo.");
        turno.comArquivo = true;
        return [bloco];
      },
      guardar_memoria: ({ texto }, turno) =>
        `Memória ${conversa.guardarMemoria(texto, turno.comArquivo ? "arquivo" : "conversa", relogio())} guardada.`,
      esquecer_memoria: ({ id }) => {
        existe(conversa.esquecerMemoria(id), "memória", id);
        return `Memória ${id} apagada. O que foi dito na conversa continua no histórico, que a busca ainda alcança.`;
      },
      buscar: ({ consulta }) => conversa.buscar(consulta).map((a) => {
        const quem = a.tipo === "memoria" ? `memória ${a.id}` : a.papel === "user" ? "Andraus disse" : "você disse";
        return `- ${tempo.porExtenso(a.quando)}, ${quem}: ${a.texto}`;
      }).join("\n") || "Nada encontrado.",

      criar_tarefa: ({ nome, prazo }) => {
        const dia = prazo === null ? null : this.#dia(prazo);
        if (dia && dia < tempo.dia(relogio())) throw new ErroFerramenta("Esse prazo já passou.");
        return `Tarefa ${agenda.criarTarefa(nome, dia, relogio())} na lista${dia ? `, até ${diaPorExtenso(dia)}` : ""}.`;
      },
      concluir_tarefa: ({ id }) => {
        existe(agenda.concluirTarefa(id, relogio()), "tarefa aberta", id);
        return `Tarefa ${id} feita.`;
      },
      adiar_tarefa: ({ id, prazo }) => {
        const dia = this.#dia(prazo);
        if (dia < tempo.dia(relogio())) throw new ErroFerramenta("Esse prazo já passou.");
        existe(agenda.adiarTarefa(id, dia, relogio()), "tarefa aberta", id);
        return `Tarefa ${id} adiada para ${diaPorExtenso(dia)}.`;
      },
      apagar_tarefa: ({ id }) => {
        existe(agenda.apagarTarefa(id), "tarefa", id);
        return `Tarefa ${id} fora da lista.`;
      },

      consultar_agenda: ({ de, ate }) => {
        if (this.#dia(ate) < this.#dia(de)) throw new ErroFerramenta("O dia final vem antes do inicial.");
        const eventos = agenda.eventos(tempo.inicioDoDia(de), tempo.inicioDoDia(somarDias(ate, 1)));
        const linhas = eventos.slice(0, MAX_EVENTOS).map((e) =>
          `- ${e.id}: ${e.nome}, ${tempo.dia(e.inicio)}, ${agenda.quando(e)}${e.detalhe ? `, ${e.detalhe}` : ""}`);
        if (eventos.length > MAX_EVENTOS) linhas.push(`E mais ${eventos.length - MAX_EVENTOS}. Peça um período menor.`);
        return linhas.join("\n") || "Nenhum compromisso nesses dias.";
      },
      propor_evento: (e, turno) => {
        const [inicio, fim] = [this.#futuro(e.inicio), this.#momento(e.fim)];
        if (fim <= inicio) throw new ErroFerramenta("O fim precisa ser depois do início.");
        if (fim - inicio > DIA) throw new ErroFerramenta("Um compromisso pode durar no máximo 24 horas.");
        if (e.avisar_min < 5 || e.avisar_min > 1440) throw new ErroFerramenta("avisar_min vai de 5 a 1440.");
        if (e.substitui !== null) existe(agenda.evento(e.substitui), "compromisso", e.substitui);
        const batem = agenda.eventos(inicio, fim).filter((o) => o.id !== e.substitui && !o.dia_todo);
        const id = agenda.proporMarcar({
          nome: e.nome, detalhe: e.detalhe ?? "", inicio, fim, avisar_min: e.avisar_min, substitui: e.substitui,
        }, relogio());
        const conflito = batem.length
          ? ` Atenção: bate com ${batem.map((o) => `${o.nome} (${tempo.hora(o.inicio)} às ${tempo.hora(o.fim)})`).join(" e ")}. Avise ele.`
          : "";
        return cartao(id, turno) + conflito;
      },
      propor_desmarcar: ({ id }, turno) => {
        const evento = agenda.evento(id);
        existe(evento, "compromisso", id);
        return cartao(agenda.proporDesmarcar(evento!, relogio()), turno);
      },

      criar_lembrete: ({ texto, quando, repetir, furar_silencio }) => {
        const momento = this.#futuro(quando);
        if (avisos.emSilencio(momento) && !furar_silencio) {
          const { de, ate } = avisos.preferencias().silencio;
          throw new ErroFerramenta(
            `Esse horário cai no silêncio dele, das ${de}h às ${ate}h. Pergunte se é para chamar mesmo assim ou se prefere outro horário.`,
          );
        }
        const id = agenda.criarLembrete(texto, momento, repetir as Repetir, furar_silencio);
        const depois = { nunca: "", dia: ", todo dia", semana: ", toda semana", mes: ", todo mês" }[repetir as Repetir];
        return `Lembrete ${id} marcado para ${tempo.porExtenso(momento)}${depois}.`;
      },
      listar_lembretes: () => agenda.lembretes().map((l) =>
        `- ${l.id}: ${tempo.porExtenso(l.quando)}, ${l.texto}${l.repetir === "nunca" ? "" : ` (repete por ${l.repetir})`}`,
      ).join("\n") || "Nenhum lembrete pendente.",
      cancelar_lembrete: ({ id }) => {
        existe(agenda.cancelarLembrete(id), "lembrete pendente", id);
        return `Lembrete ${id} cancelado.`;
      },

      consultar_dinheiro: () => this.#extrato(),
      registrar_gasto: ({ valor, categoria, descricao, dia }) => {
        const agora = relogio();
        let quando = agora;
        if (dia !== null && this.#dia(dia) !== tempo.dia(agora)) quando = tempo.deLocal(`${dia}T12:00`)!;
        if (quando > agora) throw new ErroFerramenta("Esse dia ainda não chegou.");
        const id = dinheiro.registrarGasto(centavos(valor), categoria, descricao, quando);
        return `Gasto ${id} anotado.\n${this.#extrato()}`;
      },
      apagar_gasto: ({ id }) => {
        existe(dinheiro.apagarGasto(id), "gasto anotado", id);
        return `Gasto ${id} apagado.`;
      },
      mudar_categoria: ({ id, categoria }) => {
        const feito = dinheiro.mudarCategoria(id, categoria);
        existe(feito, "gasto anotado", id);
        return `${feito!.descricao} agora é ${categoria}. Gastos corrigidos: ${feito!.mudou}.`;
      },
      informar_saldo: ({ valor }) => {
        if (dinheiro.bancoLigado()) throw new ErroFerramenta("O banco está ligado, então o saldo vem de lá. Nada foi guardado.");
        dinheiro.informarSaldo(Math.round(valor * 100), relogio());
        return `Saldo guardado.\n${this.#extrato()}`;
      },
      definir_limite: ({ categoria, valor }) => {
        dinheiro.definirLimite(categoria, centavos(valor));
        return `Limite de ${categoria}: ${reais(centavos(valor))} por mês.`;
      },
      criar_conta: ({ nome, valor, dia }) =>
        `Conta ${dinheiro.criarConta(nome, centavos(valor), diaDoMesValido(dia), relogio())} cadastrada.\n${this.#extrato()}`,
      pagar_conta: ({ id }) => {
        existe(dinheiro.pagarConta(id, relogio()), "conta", id);
        return `Parcela registrada como paga.\n${this.#extrato()}`;
      },
      apagar_conta: ({ id }) => {
        existe(dinheiro.apagarConta(id), "conta", id);
        return `Conta ${id} removida.`;
      },
      definir_dia_do_pagamento: ({ dia }) => {
        dinheiro.definirDiaDoPagamento(diaDoMesValido(dia));
        return `Pagamento todo dia ${dia}.`;
      },
      definir_meta: ({ nome, valor, ate, guardado }) => {
        if (ate !== null && this.#dia(ate) < tempo.dia(relogio())) throw new ErroFerramenta("Esse prazo já passou.");
        if (guardado < 0) throw new ErroFerramenta("O total guardado não pode ser negativo.");
        const id = dinheiro.definirMeta(nome, centavos(valor), ate, guardado === null ? null : Math.round(guardado * 100));
        return `Meta ${id} definida.\n${this.#extrato()}`;
      },
      guardar_na_meta: ({ id, valor }) => {
        const [movido, meta] = [Math.round(valor * 100), dinheiro.metas().find((m) => m.id === id)];
        existe(meta, "meta", id);
        if (movido === 0) throw new ErroFerramenta("O valor não pode ser zero.");
        if (meta!.guardado + movido < 0) throw new ErroFerramenta(`Nessa meta só há ${reais(meta!.guardado)}.`);
        const { guardado, alvo } = dinheiro.guardarNaMeta(id, movido, relogio())!;
        return `Anotado: ${reais(guardado)} de ${reais(alvo)}.${guardado >= alvo ? " Meta batida." : ""}\n${this.#extrato()}`;
      },
      apagar_meta: ({ id }) => {
        existe(dinheiro.apagarMeta(id), "meta", id);
        return `Meta ${id} removida. O que ele guardou continua fora do valor livre.`;
      },
    };
  }

  #extrato(): string {
    const { dinheiro, tempo, relogio } = this.#p;
    const r = dinheiro.resumo(relogio());
    const linhas = [
      r.livre === null
        ? `Valor livre: desconhecido, porque ${r.banco.length ? "nenhuma conta corrente veio do banco" : "ele ainda não informou o saldo"}.`
        : `Livre até ${diaPorExtenso(r.pagamento)}: ${reais(r.livre)} (${reais(r.porDia!)} por dia), com saldo ${r.banco.length ? "lido do banco" : "informado"} em ${diaPorExtenso(r.saldoDe!)}.`,
      `Gasto no mês: ${reais(r.gasto)}.`,
      ...r.categorias.map((c) => `- ${c.categoria}: ${reais(c.gasto)}${c.limite ? ` de ${reais(c.limite)}` : ""}`),
    ];
    if (r.banco.length) {
      linhas.push("No banco:", ...r.banco.map((c) => c.tipo === "cartao"
        ? `- Cartão ${c.nome}: fatura de ${reais(c.centavos)}${c.vence ? `, vence ${diaPorExtenso(c.vence)}` : ""}`
        : `- ${c.tipo === "corrente" ? "Conta" : "Poupança"} ${c.nome}: ${reais(c.centavos)}`));
    }
    if (r.contas.length) {
      linhas.push("Contas mensais:", ...r.contas.map((c) => `- ${c.id}: ${c.nome}, ${reais(c.centavos)}, vence ${diaPorExtenso(c.vence)}`));
    }
    if (r.metas.length) {
      linhas.push("Metas:", ...r.metas.map((m) => `- ${m.id}: ${m.nome}, ${reais(m.guardado)} de ${reais(m.alvo)}`
        + (m.ate ? `, até ${m.ate}` : "") + (m.porMes ? `, faltam ${reais(m.porMes)} por mês` : "")));
    }
    const ultimos = dinheiro.ultimosGastos();
    if (ultimos.length) {
      linhas.push("Últimos gastos:", ...ultimos.map((g) => `- ${g.id}: ${tempo.dia(g.quando)}, ${g.descricao}, ${g.categoria}, ${reais(g.centavos)}`));
    }
    return linhas.join("\n");
  }

  #dia(texto: string): string {
    if (!diaValido(texto)) throw new ErroFerramenta("Dia inválido. Use AAAA-MM-DD.");
    return texto;
  }

  #momento(texto: string): number {
    const momento = this.#p.tempo.deLocal(texto);
    if (momento === null) throw new ErroFerramenta("Data inválida. Use a hora local em ISO 8601, como 2027-01-08T09:00.");
    return momento;
  }

  #futuro(texto: string): number {
    const [momento, agora] = [this.#momento(texto), this.#p.relogio()];
    if (momento <= agora) {
      const { tempo } = this.#p;
      throw new ErroFerramenta(`${tempo.porExtenso(momento)} já passou. Agora é ${tempo.porExtenso(agora)}.`);
    }
    return momento;
  }
}

/** Com a entrada transmitida aos poucos, a API não confere o esquema: quem confere é daqui. */
function validar(campos: Record<string, Campo>, entrada: unknown): Entrada {
  const nomes = Object.keys(campos);
  if (typeof entrada !== "object" || entrada === null || Array.isArray(entrada)
    || Object.keys(entrada).length !== nomes.length || !nomes.every((n) => n in entrada)) {
    throw new ErroFerramenta(`Campos esperados: ${nomes.join(", ") || "nenhum"}.`);
  }
  const valida: Entrada = {};
  for (const [nome, regra] of Object.entries(campos)) {
    const valor = (entrada as Record<string, unknown>)[nome];
    if (valor === null && regra.opcional) {
      valida[nome] = null;
      continue;
    }
    const serve = regra.type === "integer" ? Number.isSafeInteger(valor)
      : regra.type === "number" ? Number.isFinite(valor)
        : regra.type === "string" ? typeof valor === "string" && valor.trim() !== ""
          : typeof valor === "boolean";
    if (!serve || (regra.enum && !regra.enum.includes(valor as string))) {
      const tipo = { integer: "um número inteiro", number: "um número", string: "um texto não vazio", boolean: "true ou false" }[regra.type];
      throw new ErroFerramenta(`${nome} precisa ser ${regra.enum ? `um destes: ${regra.enum.join(", ")}` : tipo}.`);
    }
    valida[nome] = typeof valor === "string" ? valor.trim() : (valor as number | boolean);
  }
  return valida;
}

function centavos(valor: number): number {
  const total = Math.round(valor * 100);
  if (total <= 0) throw new ErroFerramenta("O valor precisa ser maior que zero.");
  return total;
}

function diaDoMesValido(dia: number): number {
  if (dia < 1 || dia > 31) throw new ErroFerramenta("O dia vai de 1 a 31.");
  return dia;
}
