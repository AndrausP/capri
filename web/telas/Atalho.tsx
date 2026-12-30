import { useEffect, useRef, useState } from "react";
import { reais } from "../../core/dinheiro.ts";
import { useDados } from "../api.ts";
import { ate } from "../falas.ts";
import { fecharJanela } from "../janela.ts";
import { papo, usePapo } from "../papo.ts";
import { Cabra, useCor } from "../pecas.tsx";
import { Balao, colar, Confirmacao, Escolhidos, Espera } from "./Conversa.tsx";
import type { DadosDeHoje } from "./Hoje.tsx";

/** Voltou depois disso, a pergunta anterior já não interessa. */
const ESQUECE = 3 * 60_000;

/** A barra que abre com Ctrl + Espaço: uma pergunta por vez, na mesma conversa do celular. */
export function Atalho() {
  useCor("transparent");
  const { mensagens, pendentes, erro, anexos, preparando, erroDoAnexo } = usePapo();
  const { dados: hoje, buscar } = useDados<DadosDeHoje>("/hoje");
  const [pedido, setPedido] = useState("");
  /** Última mensagem antes da pergunta feita aqui; vazio, nada foi perguntado nesta abertura. */
  const [desde, setDesde] = useState<number>();
  const campo = useRef<HTMLInputElement>(null);
  const resposta = useRef<HTMLDivElement>(null);
  const saiu = useRef(0);

  const ultima = mensagens.at(-1)?.id ?? 0;
  const respondendo = pendentes.some((p) => !p.erro);
  const novas = desde === undefined ? [] : mensagens.filter((m) => m.id > desde);
  const troca = novas.slice(Math.max(0, novas.findLastIndex((m) => m.papel === "user")));

  const abriu = useRef(() => {});
  abriu.current = () => {
    void papo.carregar();
    void buscar();
    if (saiu.current && Date.now() - saiu.current > ESQUECE && !respondendo) {
      setDesde(undefined);
      setPedido("");
    }
    campo.current!.select();
  };
  useEffect(() => {
    const abrir = () => abriu.current();
    const sair = () => { saiu.current = Date.now(); };
    abrir();
    addEventListener("focus", abrir);
    addEventListener("blur", sair);
    const relogio = setInterval(() => void papo.carregar(), 30_000);
    return () => {
      removeEventListener("focus", abrir);
      removeEventListener("blur", sair);
      clearInterval(relogio);
    };
  }, []);

  useEffect(() => {
    const caixa = resposta.current;
    if (caixa) caixa.scrollTop = caixa.scrollHeight;
  }, [mensagens, pendentes]);

  function enviar() {
    if ((!pedido.trim() && !anexos.length) || preparando || respondendo) return;
    setDesde(ultima);
    papo.enviar(pedido.trim(), true);
    campo.current!.select();
  }

  const falas = troca.filter((m) => m.papel === "assistant");
  const temResposta = desde !== undefined && (falas.length > 0 || pendentes.length > 0);
  return (
    <main className="atalho" onPointerDown={(e) => { if (e.target === e.currentTarget) fecharJanela(); }}>
      <div className="barra-pc">
        <form onSubmit={(e) => { e.preventDefault(); enviar(); }}>
          <Cabra lado={52} />
          <input
            ref={campo}
            value={pedido}
            maxLength={8000}
            placeholder="Fala com a Capri"
            aria-label="Pedido para a Capri"
            autoComplete="off"
            onChange={(e) => setPedido(e.target.value)}
            onPaste={colar}
          />
          <button type="button" className="esc" aria-label="Fechar" onClick={fecharJanela}>Esc</button>
        </form>
        <Escolhidos />
        <div ref={resposta} className="resposta" aria-live="polite" aria-busy={respondendo}>
          {erro && <p className="erro" role="status">{erro}</p>}
          {erroDoAnexo && <p className="erro" role="alert">{erroDoAnexo}</p>}
          {temResposta ? (
            <>
              {falas.map((m) => (
                <div key={m.id} className="fala">
                  {m.texto && <Balao dele={false} texto={m.texto} quando={m.quando} />}
                  {m.cartoes.map((c) => <Confirmacao key={c.id} cartao={c} />)}
                </div>
              ))}
              {pendentes.map((p) => <Espera key={p.chave} pendente={p} mostrar={false} />)}
            </>
          ) : hoje && (
            <p className="de-hoje">
              <strong>{hoje.titulo}</strong>
              {hoje.dinheiro.livre !== null && <span>Livre {ate(hoje.dinheiro.pagamento, hoje.dia)}: {reais(hoje.dinheiro.livre)}</span>}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
