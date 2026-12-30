import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import type { Cartao } from "../../core/agenda.ts";
import type { AnexoNaTela } from "../../core/anexos.ts";
import { ACEITOS, eNovo } from "../anexos.ts";
import { api, explicar } from "../api.ts";
import { Elo, ir } from "../caminho.tsx";
import { horaLocal, separador } from "../falas.ts";
import { papo, usePapo, type Pendente } from "../papo.ts";
import { Cabra, Certeza, Traco, useCor } from "../pecas.tsx";
import { useVozLigada, voz } from "../voz.ts";

const ATALHOS = ["Como tá hoje?", "Quanto gastei?"];
const LONGE_DO_FIM = 80;

export function Conversa() {
  useCor("#1F45D8");
  const { mensagens, pendentes, mais, carregou, erro, rascunho, anexos, preparando, erroDoAnexo } = usePapo();
  const rolagem = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const escolha = useRef<HTMLInputElement>(null);
  const falando = useVozLigada();
  const [erroDaVoz, setErroDaVoz] = useState("");
  const [aberto, setAberto] = useState<AnexoNaTela>();
  const noFim = useRef(true);
  const antes = useRef({ primeira: 0, altura: 0 });

  useEffect(() => {
    void papo.carregar();
    const seVisivel = () => void (document.visibilityState === "visible" && papo.carregar());
    document.addEventListener("visibilitychange", seVisivel);
    addEventListener("online", seVisivel);
    const relogio = setInterval(seVisivel, 30_000);
    const aviso = new URLSearchParams(location.search).get("aviso");
    if (aviso) {
      api("POST", `/avisos/${Number(aviso)}/aberto`).catch(() => {}); // Só estatística: não vale interromper.
      ir("/conversa", true);
    }
    return () => {
      document.removeEventListener("visibilitychange", seVisivel);
      removeEventListener("online", seVisivel);
      clearInterval(relogio);
    };
  }, []);

  useLayoutEffect(() => {
    const caixa = rolagem.current!;
    const primeira = mensagens[0]?.id ?? 0;
    if (noFim.current) caixa.scrollTop = caixa.scrollHeight;
    // Entraram antigas em cima: fica onde ele estava lendo.
    else if (primeira < antes.current.primeira) caixa.scrollTop += caixa.scrollHeight - antes.current.altura;
    antes.current = { primeira, altura: caixa.scrollHeight };
  }, [mensagens, pendentes]);

  useEffect(() => {
    const caixa = rolagem.current!;
    // O teclado e o campo que cresce encolhem a lista: quem estava no fim continua no fim.
    const olho = new ResizeObserver(() => { if (noFim.current) caixa.scrollTop = caixa.scrollHeight; });
    olho.observe(caixa);
    return () => olho.disconnect();
  }, []);

  useLayoutEffect(() => {
    const c = campo.current!;
    c.style.height = "auto";
    c.style.height = `${c.scrollHeight}px`;
  }, [rascunho]);

  function enviar(texto: string) {
    if (!texto.trim()) return;
    noFim.current = true;
    papo.enviar(texto.trim());
  }
  useEffect(() => {
    // Sem isso, soltar um arquivo na página troca o aplicativo pelo arquivo.
    const soltarAqui = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (e.type === "drop") void papo.anexar([...e.dataTransfer.files]);
    };
    addEventListener("dragover", soltarAqui);
    addEventListener("drop", soltarAqui);
    return () => {
      removeEventListener("dragover", soltarAqui);
      removeEventListener("drop", soltarAqui);
    };
  }, []);
  function enviarRascunho() {
    if (preparando || (!rascunho.trim() && !anexos.length)) return;
    noFim.current = true;
    papo.enviar(rascunho.trim(), true);
    papo.rascunhar("");
    campo.current!.focus();
  }
  function tecla(e: KeyboardEvent) {
    // No celular, Enter quebra a linha; no computador, manda.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !matchMedia("(pointer: fine)").matches) return;
    e.preventDefault();
    enviarRascunho();
  }

  const respondendo = pendentes.some((p) => !p.erro);
  const naLista = new Set(mensagens.map((m) => m.chave));
  let dia = "";
  return (
    <>
      <header className="topo azul conversa">
        <Cabra lado={48} />
        <div><h1>Capri</h1><p>{respondendo ? "escrevendo…" : "de olho no teu dia"}</p></div>
        {voz.existe && (
          <button
            className="sino"
            aria-pressed={falando}
            aria-label="Ler as respostas em voz alta"
            onClick={() => void voz.alternar().then(() => setErroDaVoz(""), (e) => setErroDaVoz(explicar(e)))}
          >
            <Traco lado={22}><path d={`M4 9v6h4l5 4V5L8 9z${falando ? "M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" : "M17 9.5l5 5M22 9.5l-5 5"}`} /></Traco>
          </button>
        )}
        <Elo href="/memorias" className="sino" aria-label="O que ela lembra">
          <Traco lado={22}><path d="M6 3h12v18l-6-4.5L6 21z" /></Traco>
        </Elo>
      </header>
      <div
        ref={rolagem}
        className="papo"
        role="log"
        aria-live="polite"
        aria-busy={respondendo}
        onScroll={(e) => {
          const c = e.currentTarget;
          noFim.current = c.scrollHeight - c.scrollTop - c.clientHeight < LONGE_DO_FIM;
        }}
      >
        {mais && (
          <button className="botao suave antigas" onClick={() => void papo.carregarAntigas()}>Ver mais antigas</button>
        )}
        {erro && <p className="erro" role="status">{erro}</p>}
        {carregou && mensagens.length === 0 && pendentes.length === 0 && (
          <div className="balao dela">Oi, eu sou a Capri. Me conta um compromisso, uma tarefa ou quanto tu tem na conta, e deixa que eu lembro por ti.</div>
        )}
        {mensagens.map((m) => {
          const novoDia = separador(m.quando);
          const mudou = novoDia !== dia;
          dia = novoDia;
          return (
            <div key={m.id} className="fala">
              {mudou && <h2 className="dia">{novoDia}</h2>}
              <Anexos itens={m.anexos} abrir={setAberto} />
              {m.texto && <Balao dele={m.papel === "user"} texto={m.texto} quando={m.quando} />}
              {m.cartoes.map((c) => <Confirmacao key={c.id} cartao={c} />)}
            </div>
          );
        })}
        {pendentes.map((p) => <Espera key={p.chave} pendente={p} mostrar={!naLista.has(p.chave)} />)}
      </div>
      <div className="escrever">
        <div className="atalhos">
          {ATALHOS.map((a) => <button key={a} onClick={() => enviar(a)}>{a}</button>)}
          <button onClick={() => { papo.rascunhar("Me lembra de "); campo.current!.focus(); }}>Me lembra de…</button>
        </div>
        <Escolhidos />
        {erroDaVoz && <p className="erro" role="alert">{erroDaVoz}</p>}
        {erroDoAnexo && <p className="erro" role="alert">{erroDoAnexo}</p>}
        <form onSubmit={(e) => { e.preventDefault(); enviarRascunho(); }}>
          <input
            ref={escolha}
            type="file"
            hidden
            multiple
            accept={ACEITOS}
            onChange={(e) => {
              void papo.anexar([...e.target.files!]);
              e.target.value = ""; // Escolher o mesmo arquivo de novo precisa valer.
            }}
          />
          <button type="button" className="clipe" aria-label="Anexar foto ou arquivo" onClick={() => escolha.current!.click()}>
            <Traco lado={22}><path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" /></Traco>
          </button>
          <textarea
            ref={campo}
            rows={1}
            maxLength={8000}
            value={rascunho}
            placeholder="Fala com a Capri"
            aria-label="Mensagem para a Capri"
            onChange={(e) => papo.rascunhar(e.target.value)}
            onKeyDown={tecla}
            onPaste={colar}
          />
          <button type="submit" aria-label="Enviar" disabled={preparando || (!rascunho.trim() && !anexos.length)}>
            <Traco lado={22} grosso={2.5}><path d="M12 20V5M5 11l7-7 7 7" /></Traco>
          </button>
        </form>
      </div>
      {aberto && <Visor anexo={aberto} fechar={() => setAberto(undefined)} />}
    </>
  );
}

/** Colar uma imagem ou um arquivo anexa; colar texto continua sendo texto. */
export function colar(e: ClipboardEvent): void {
  const arquivos = [...e.clipboardData.files];
  if (!arquivos.length || e.clipboardData.types.includes("text/plain")) return;
  e.preventDefault();
  void papo.anexar(arquivos);
}

/** O que vai junto com a próxima mensagem. */
export function Escolhidos() {
  const { anexos } = usePapo();
  if (!anexos.length) return null;
  return (
    <ul className="escolhidos">
      {anexos.map((a) => (
        <li key={a.chave}>
          {a.url ? <img src={a.url} alt={a.nome} /> : <span className="arquivo">{a.nome}</span>}
          <button type="button" aria-label={`Tirar ${a.nome}`} onClick={() => papo.tirarAnexo(a.chave)}>
            <Traco lado={14} grosso={3}><path d="M5 5l14 14M19 5L5 19" /></Traco>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Anexos({ itens, abrir }: { itens: AnexoNaTela[]; abrir?: (anexo: AnexoNaTela) => void }) {
  if (!itens.length) return null;
  return (
    <div className="anexos">
      {itens.map((a) => {
        const foto = a.tipo === "foto" && a.guardado;
        return (
          <button key={a.chave} disabled={!abrir || !a.guardado} aria-label={`Abrir ${a.nome}`} onClick={() => abrir?.(a)}>
            {foto
              ? <img src={eNovo(a) ? a.url : `/api/anexos/${a.chave}`} alt={a.nome} loading="lazy" />
              : <span className="arquivo">{a.nome}{!a.guardado && <small>não está mais guardado</small>}</span>}
          </button>
        );
      })}
    </div>
  );
}

function Visor({ anexo: { chave, tipo, nome }, fechar }: { anexo: AnexoNaTela; fechar: () => void }) {
  const janela = useRef<HTMLDialogElement>(null);
  const [erro, setErro] = useState("");
  useEffect(() => janela.current!.showModal(), []);
  return (
    <dialog ref={janela} className="visor" aria-label={nome} onClose={fechar}>
      {tipo === "foto" ? <img src={`/api/anexos/${chave}`} alt={nome} /> : <p className="arquivo">{nome}</p>}
      {erro && <p className="erro" role="alert">{erro}</p>}
      <div className="escolha">
        <button className="botao" onClick={() => janela.current!.close()}>Fechar</button>
        <Certeza pergunta="Apagar mesmo?" fazer={() => void papo.apagarAnexo(chave).then(fechar, (e) => setErro(explicar(e)))}>
          Apagar
        </Certeza>
      </div>
    </dialog>
  );
}

export function Balao({ dele, texto, quando }: { dele: boolean; texto: string; quando?: number }) {
  return (
    <div className={dele ? "balao dele" : "balao dela"} title={quando ? horaLocal(quando) : undefined}>
      <span className="so-leitor">{dele ? "Tu: " : "Capri: "}</span>{texto}
    </div>
  );
}

export function Espera({ pendente: { chave, texto, anexos, parcial, erro }, mostrar }: { pendente: Pendente; mostrar: boolean }) {
  return (
    <div className="fala">
      {mostrar && <Anexos itens={anexos} />}
      {mostrar && texto && <Balao dele texto={texto} />}
      {parcial && <Balao dele={false} texto={parcial} />}
      {!parcial && !erro && <div className="balao dela pensando" role="status" aria-label="Capri está pensando"><i /><i /><i /></div>}
      {erro && (
        <div className="falhou" role="alert">
          <span>{erro}</span>
          <button className="botao suave" onClick={() => papo.tentarDeNovo(chave)}>Tentar de novo</button>
        </div>
      )}
    </div>
  );
}

export function Confirmacao({ cartao }: { cartao: Cartao }) {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const marcar = cartao.tipo === "marcar";

  async function resolver(confirmar: boolean) {
    setOcupado(true);
    setErro("");
    try {
      await papo.resolver(cartao, confirmar);
      if (marcar && !confirmar) papo.enviar("Outro dia");
    } catch (e) {
      setErro(explicar(e));
    }
    setOcupado(false);
  }

  return (
    <section className="cartao" aria-label={marcar ? "Confirmar compromisso" : "Desmarcar compromisso"}>
      <div><h3>{cartao.titulo}</h3><p>{cartao.quando}</p></div>
      {cartao.situacao === "proposta" ? (
        <div className="escolha">
          <button className="botao" disabled={ocupado} onClick={() => void resolver(true)}>{marcar ? "Marcar" : "Desmarcar"}</button>
          <button className="botao suave" disabled={ocupado} onClick={() => void resolver(false)}>{marcar ? "Outro dia" : "Deixa quieto"}</button>
        </div>
      ) : <p className="resultado">{cartao.resultado}</p>}
      {erro && <p className="erro" role="alert">{erro}</p>}
    </section>
  );
}
