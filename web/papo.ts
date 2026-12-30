import { useSyncExternalStore } from "react";
import type { Cartao } from "../core/agenda.ts";
import { MAX_ANEXOS, type AnexoNaTela } from "../core/anexos.ts";
import type { EventoDoTurno, MensagemNaTela } from "../core/capri.ts";
import { eNovo, preparar, soltar, subir, type AnexoNovo } from "./anexos.ts";
import { voz } from "./voz.ts";
import { api, explicar, Falha, pedir, SEM_REDE } from "./api.ts";

/** Mensagem dele que ainda não tem resposta guardada na tela. */
export interface Pendente {
  chave: string;
  texto: string;
  anexos: AnexoNaTela[];
  /** O que ela já escreveu até agora. */
  parcial: string;
  erro: string;
}

export interface EstadoDoPapo {
  mensagens: MensagemNaTela[];
  pendentes: Pendente[];
  mais: boolean;
  carregou: boolean;
  erro: string;
  rascunho: string;
  /** Anexos escolhidos para a próxima mensagem. */
  anexos: AnexoNovo[];
  preparando: boolean;
  erroDoAnexo: string;
}

interface Pagina {
  mensagens: MensagemNaTela[];
  mais: boolean;
  emCurso: string[];
}

const TENTATIVAS = 5;
/** O servidor dá sinal de vida a cada 15 s. Muito além disso, a conexão morreu calada. */
const SILENCIO_MAXIMO = 40_000;
const VAZIO: EstadoDoPapo = {
  mensagens: [], pendentes: [], mais: false, carregou: false, erro: "", rascunho: "", anexos: [], preparando: false, erroDoAnexo: "",
};
const tela = matchMedia("(pointer: fine)").matches ? "pc" : "celular";
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A conversa vive fora das telas: trocar de aba não interrompe a resposta. */
class Papo {
  #estado = VAZIO;
  #ouvintes = new Set<() => void>();
  #ativos = new Set<string>();
  #vez = 0;

  readonly assinar = (ouvinte: () => void) => {
    this.#ouvintes.add(ouvinte);
    return () => this.#ouvintes.delete(ouvinte);
  };
  readonly estado = () => this.#estado;

  #mudar(novo: Partial<EstadoDoPapo>): void {
    this.#estado = { ...this.#estado, ...novo };
    this.#ouvintes.forEach((o) => o());
  }

  esquecer(): void {
    this.#vez++;
    voz.calar();
    soltar([...this.#estado.anexos, ...this.#estado.pendentes.flatMap((p) => p.anexos)]);
    this.#mudar(VAZIO);
  }

  rascunhar(rascunho: string): void {
    this.#mudar({ rascunho });
  }

  async anexar(arquivos: File[]): Promise<void> {
    this.#mudar({ preparando: true, erroDoAnexo: "" });
    for (const arquivo of arquivos) {
      if (this.#estado.anexos.length >= MAX_ANEXOS) {
        this.#mudar({ erroDoAnexo: `Até ${MAX_ANEXOS} por mensagem.` });
        break;
      }
      try {
        const novo = await preparar(arquivo);
        this.#mudar({ anexos: [...this.#estado.anexos, novo] });
      } catch (e) {
        this.#mudar({ erroDoAnexo: explicar(e) });
      }
    }
    this.#mudar({ preparando: false });
  }

  tirarAnexo(chave: string): void {
    soltar(this.#estado.anexos.filter((a) => a.chave === chave));
    this.#mudar({ anexos: this.#estado.anexos.filter((a) => a.chave !== chave), erroDoAnexo: "" });
  }

  /** Apaga do servidor o conteúdo de um anexo já mandado. */
  async apagarAnexo(chave: string): Promise<void> {
    await api("DELETE", `/anexos/${chave}`);
    this.#mudar({
      mensagens: this.#estado.mensagens.map((m) => (m.anexos.some((a) => a.chave === chave)
        ? { ...m, anexos: m.anexos.map((a) => (a.chave === chave ? { ...a, guardado: false } : a)) } : m)),
    });
  }

  async carregar(): Promise<void> {
    const minha = ++this.#vez;
    try {
      const pagina = await api<Pagina>("GET", "/conversa");
      if (minha !== this.#vez) return;
      const primeira = pagina.mensagens[0]?.id ?? 0;
      const antigas = this.#estado.mensagens;
      // Se a página nova não encosta no que já estava aqui, sobraria um buraco no meio.
      const encosta = antigas.some((m) => m.id >= primeira);
      this.#mudar({
        mensagens: [...(encosta ? antigas.filter((m) => m.id < primeira) : []), ...pagina.mensagens],
        mais: encosta && antigas[0]!.id < primeira ? this.#estado.mais : pagina.mais,
        carregou: true,
        erro: "",
      });
      this.#retomar(pagina);
    } catch (e) {
      if (minha === this.#vez) this.#mudar({ erro: explicar(e) });
    }
  }

  /** Reencontra respostas que estavam saindo quando o aplicativo fechou ou perdeu a rede. */
  #retomar({ mensagens, emCurso }: Pagina): void {
    const ultima = mensagens.at(-1);
    for (const m of mensagens) {
      if (!m.chave || m.papel !== "user" || this.#estado.pendentes.some((p) => p.chave === m.chave)) continue;
      const respondendo = emCurso.includes(m.chave);
      if (!respondendo && m !== ultima) continue;
      this.#pendurar({ chave: m.chave, texto: m.texto, anexos: m.anexos, parcial: "", erro: respondendo ? "" : "Essa ficou sem resposta." });
      if (respondendo) void this.#transmitir(m.chave);
    }
    for (const p of this.#estado.pendentes) if (p.erro === SEM_REDE) void this.#transmitir(p.chave);
  }

  async carregarAntigas(): Promise<void> {
    const antes = this.#estado.mensagens[0]?.id;
    if (!antes) return;
    try {
      const pagina = await api<Pagina>("GET", `/conversa?antes=${antes}`);
      if (this.#estado.mensagens[0]?.id !== antes) return;
      this.#mudar({ mensagens: [...pagina.mensagens, ...this.#estado.mensagens], mais: pagina.mais });
    } catch (e) {
      this.#mudar({ erro: explicar(e) });
    }
  }

  /** Manda o texto; com `comAnexos`, também o que ele escolheu. */
  enviar(texto: string, comAnexos = false): void {
    voz.preparar();
    const chave = crypto.randomUUID();
    this.#pendurar({ chave, texto, anexos: comAnexos ? this.#estado.anexos : [], parcial: "", erro: "" });
    if (comAnexos) this.#mudar({ anexos: [], erroDoAnexo: "" });
    void this.#transmitir(chave);
  }

  tentarDeNovo(chave: string): void {
    void this.#transmitir(chave);
  }

  async resolver(cartao: Cartao, confirmar: boolean): Promise<void> {
    const novo = await api<Cartao>("POST", `/cartoes/${cartao.id}`, { confirmar });
    this.#vez++;
    this.#mudar({
      mensagens: this.#estado.mensagens.map((m) =>
        m.cartoes.some((c) => c.id === novo.id) ? { ...m, cartoes: m.cartoes.map((c) => (c.id === novo.id ? novo : c)) } : m),
    });
  }

  #pendurar(pendente: Pendente): void {
    this.#mudar({ pendentes: [...this.#estado.pendentes, pendente] });
  }

  #ajustar(chave: string, novo: Partial<Pendente>): void {
    this.#mudar({ pendentes: this.#estado.pendentes.map((p) => (p.chave === chave ? { ...p, ...novo } : p)) });
  }

  /** Repetir a mesma chave é seguro: o servidor reencontra a resposta em vez de fazer outra. */
  async #transmitir(chave: string): Promise<void> {
    if (this.#ativos.has(chave)) return;
    this.#ativos.add(chave);
    try {
      this.#ajustar(chave, { erro: "", parcial: "" });
      for (let tentativa = 1; ; tentativa++) {
        const pendente = this.#estado.pendentes.find((p) => p.chave === chave);
        if (!pendente) return;
        try {
          if (await this.#ouvir(pendente)) return;
        } catch (e) {
          if (e instanceof Falha) {
            // O servidor pode ter descartado um anexo que esperou demais: na próxima, sobe de novo.
            for (const a of pendente.anexos) if (eNovo(a)) a.subiu = false;
            return this.#ajustar(chave, { erro: e.message, parcial: "" });
          }
        }
        if (tentativa === TENTATIVAS) return this.#ajustar(chave, { erro: SEM_REDE, parcial: "" });
        await esperar(1500 * tentativa);
      }
    } finally {
      this.#ativos.delete(chave);
    }
  }

  /** Acompanha a resposta. Falso se a transmissão caiu antes do fim. */
  async #ouvir({ chave, texto, anexos }: Pendente): Promise<boolean> {
    for (const anexo of anexos) if (eNovo(anexo)) await subir(anexo);
    const corte = new AbortController();
    let vigia = setTimeout(() => corte.abort(), SILENCIO_MAXIMO);
    try {
      const resposta = await pedir("POST", "/conversa", { chave, texto, tela, anexos: anexos.map((a) => a.chave) }, corte.signal);
      let [sobra, parcial] = ["", ""];
      for await (const pedaco of ler(resposta.body!.pipeThrough(new TextDecoderStream()))) {
        clearTimeout(vigia);
        vigia = setTimeout(() => corte.abort(), SILENCIO_MAXIMO);
        const blocos = (sobra + pedaco).split("\n\n");
        sobra = blocos.pop()!;
        for (const bloco of blocos) {
          if (!bloco.startsWith("data: ")) continue; // Sinal de vida.
          const evento = JSON.parse(bloco.slice(6)) as EventoDoTurno;
          if (evento.tipo === "fim") {
            this.#concluir({ chave, texto, anexos }, evento.mensagem);
            return true;
          }
          if (evento.tipo === "erro") {
            this.#ajustar(chave, { erro: evento.texto, parcial: "" });
            return true;
          }
          parcial = evento.tipo === "texto" ? parcial + evento.texto : evento.texto;
          this.#ajustar(chave, { parcial });
        }
      }
      return false;
    } finally {
      clearTimeout(vigia);
    }
  }

  #concluir({ chave, texto, anexos }: Pick<Pendente, "chave" | "texto" | "anexos">, resposta: MensagemNaTela): void {
    const { mensagens, pendentes } = this.#estado;
    if (!pendentes.some((p) => p.chave === chave)) return; // Saiu da conta enquanto ela respondia.
    const pergunta: MensagemNaTela = {
      id: resposta.id - 0.5, chave, papel: "user", texto, quando: resposta.quando, cartoes: [],
      anexos: anexos.map(({ chave, tipo, nome, guardado }) => ({ chave, tipo, nome, guardado })),
    };
    this.#mudar({
      mensagens: [
        ...mensagens.filter((m) => m.id !== resposta.id),
        ...(mensagens.some((m) => m.chave === chave) ? [] : [pergunta]),
        resposta,
      ],
      pendentes: pendentes.filter((p) => p.chave !== chave),
    });
    soltar(anexos);
    voz.ler(resposta.texto);
    void this.carregar(); // Troca a pergunta provisória pela guardada e pega avisos que chegaram no meio.
  }
}

/** O Safari ainda não percorre um ReadableStream com for await. */
async function* ler(fluxo: ReadableStream<string>): AsyncGenerator<string> {
  const leitor = fluxo.getReader();
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) return;
    yield value;
  }
}

export const papo = new Papo();
export const usePapo = () => useSyncExternalStore(papo.assinar, papo.estado);
