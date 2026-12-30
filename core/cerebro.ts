import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaToolResultBlockParam, BetaToolUseBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { DEFINICOES, ErroFerramenta, type Saida } from "./ferramentas.ts";
import { gastos, type Gasto } from "./precos.ts";

const MAX_PASSOS = 10;
const MAX_TOKENS = 16_000;
const NOVAS_TENTATIVAS = 2;
/** Um PDF grande lido inteiro custaria dólares numa mensagem só. */
const MAX_ENTRADA_COM_ARQUIVO = 80_000;

/** Falha que ele precisa ver, já no texto que vai para a tela. */
export class SemResposta extends Error {}

export interface Pedido {
  persona: string;
  memorias: string;
  mensagens: BetaMessageParam[];
}

export interface Ligacoes {
  /** Trecho novo da resposta. */
  texto(trecho: string): void;
  /** O trecho mais recente foi perdido: a resposta volta a ser esta. */
  refazer(ateAqui: string): void;
  ferramenta(nome: string, entrada: unknown): Saida;
  gastar(gasto: Gasto): void;
  /** Lança SemResposta se o teto do mês já foi. */
  conferirTeto(): void;
}

/** Laço do agente: modelo, ferramentas, modelo de novo, até a resposta final. */
export class Cerebro {
  readonly #cliente: Anthropic;
  readonly #modelo: string;

  constructor(cliente: Anthropic, modelo: string) {
    this.#cliente = cliente;
    this.#modelo = modelo;
  }

  async responder(pedido: Pedido, ligacoes: Ligacoes): Promise<string> {
    const mensagens = [...pedido.mensagens];
    let resposta = "";

    for (let passo = 0; passo < MAX_PASSOS; passo++) {
      ligacoes.conferirTeto();
      if (temDocumento(mensagens)) await this.#conferirTamanho(pedido, mensagens);
      const separador = resposta ? "\n\n" : "";
      const mensagem = await this.#chamar(pedido, mensagens, resposta, separador, ligacoes);
      for (const gasto of gastos(this.#modelo, mensagem.usage)) ligacoes.gastar(gasto);

      const texto = mensagem.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
      if (mensagem.stop_reason === "refusal") {
        throw new SemResposta("O modelo se recusou a responder essa. Tenta falar de outro jeito.");
      }
      if (texto) resposta += separador + texto;

      const devolver = paraDevolver(mensagem.content);
      if (mensagem.stop_reason === "pause_turn") {
        mensagens.push({ role: "assistant", content: devolver });
        continue;
      }
      // Fora de tool_use, uma chamada no conteúdo está cortada ou é de um modelo que foi trocado.
      if (mensagem.stop_reason !== "tool_use") return resposta;

      const chamadas = devolver.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
      mensagens.push(
        { role: "assistant", content: devolver },
        { role: "user", content: chamadas.map((c) => resultado(c, ligacoes)) },
      );
    }
    throw new SemResposta("Me enrolei nessa e parei antes de rodar em círculo. Tenta pedir em partes.");
  }

  /** A contagem é de graça; o pedido, não. */
  async #conferirTamanho(pedido: Pedido, mensagens: BetaMessageParam[]): Promise<void> {
    const { input_tokens } = await this.#cliente.beta.messages.countTokens({
      model: this.#modelo, system: `${pedido.persona}\n\n${pedido.memorias}`, messages: mensagens,
    });
    if (input_tokens <= MAX_ENTRADA_COM_ARQUIVO) return;
    throw new SemResposta("Esse arquivo é comprido demais: ler tudo sairia caro. Me manda só as páginas que interessam.");
  }

  async #chamar(
    pedido: Pedido, mensagens: BetaMessageParam[], ateAqui: string, separador: string, ligacoes: Ligacoes,
  ): Promise<BetaMessage> {
    for (let tentativa = 0; ; tentativa++) {
      const fluxo = this.#cliente.beta.messages.stream({
        model: this.#modelo,
        max_tokens: MAX_TOKENS,
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        cache_control: { type: "ephemeral" },
        tools: DEFINICOES,
        system: [
          { type: "text", text: pedido.persona, cache_control: { type: "ephemeral" } },
          { type: "text", text: pedido.memorias },
        ],
        messages: mensagens,
      });
      let comecou = false;
      fluxo.on("text", (trecho) => {
        ligacoes.texto(comecou ? trecho : separador + trecho);
        comecou = true;
      });
      try {
        return await fluxo.finalMessage();
      } catch (erro) {
        // Erro da API o SDK já tentou de novo. Sobra a conexão que caiu no meio e o JSON quebrado.
        if (erro instanceof Anthropic.APIError || tentativa >= NOVAS_TENTATIVAS) throw erro;
        if (comecou) ligacoes.refazer(ateAqui);
      }
    }
  }
}

function temDocumento(mensagens: BetaMessageParam[]): boolean {
  const tem = (blocos: { type: string }[]) => blocos.some((b) => b.type === "document");
  return mensagens.some(({ content }) => Array.isArray(content) && (tem(content)
    || content.some((b) => b.type === "tool_result" && Array.isArray(b.content) && tem(b.content))));
}

function resultado(chamada: BetaToolUseBlock, ligacoes: Ligacoes): BetaToolResultBlockParam {
  const base = { type: "tool_result", tool_use_id: chamada.id } as const;
  try {
    return { ...base, content: ligacoes.ferramenta(chamada.name, chamada.input) };
  } catch (erro) {
    if (!(erro instanceof ErroFerramenta)) throw erro;
    return { ...base, content: erro.message, is_error: true };
  }
}

/**
 * Quando a API troca de modelo no meio da resposta, o que veio antes da troca só volta como texto.
 * O bloco `fallback` precisa ficar no lugar em que apareceu.
 */
function paraDevolver(conteudo: BetaContentBlock[]): BetaContentBlockParam[] {
  const troca = conteudo.findLastIndex((b) => b.type === "fallback");
  return conteudo.filter((b, i) => i >= troca || b.type === "text" || b.type === "fallback") as BetaContentBlockParam[];
}

/** Traduz a falha para algo que ele entenda na tela. */
export function explicar(erro: unknown, comArquivo = false): string {
  if (erro instanceof SemResposta) return erro.message;
  if (erro instanceof Anthropic.AuthenticationError || erro instanceof Anthropic.PermissionDeniedError) {
    return "A chave da API foi recusada. Confere a ANTHROPIC_API_KEY no servidor.";
  }
  if (erro instanceof Anthropic.APIError && erro.status === 402) return "A conta da API tá com problema de pagamento ou sem crédito. Confere no Console da Claude.";
  if (comArquivo && erro instanceof Anthropic.BadRequestError) {
    return "A API recusou essa mensagem, e desconfio do arquivo: pode estar com senha ou corrompido. O motivo exato ficou no registro do servidor.";
  }
  if (erro instanceof Anthropic.RateLimitError) return "A API pediu pra ir mais devagar. Tenta de novo em um minuto.";
  if (erro instanceof Anthropic.APIConnectionError) return "O servidor não conseguiu falar com a API do Claude. Tenta de novo já já.";
  if (erro instanceof Anthropic.APIError && (erro.status ?? 0) >= 500) return "A API do Claude tá fora do ar ou lotada. Tenta de novo já já.";
  return "Deu erro aqui do meu lado. O motivo ficou no registro do servidor.";
}
