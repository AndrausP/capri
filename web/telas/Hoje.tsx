import { useState } from "react";
import type { Agenda } from "../../core/agenda.ts";
import { reais, type Dinheiro } from "../../core/dinheiro.ts";
import { diaPorExtenso, maiuscula } from "../../core/tempo.ts";
import { api, explicar, useDados } from "../api.ts";
import { Elo } from "../caminho.tsx";
import { ate } from "../falas.ts";
import { Azulejos, Cabra, Espera, SemRede, Traco, useCor } from "../pecas.tsx";
import { faltaInstalar } from "../push.ts";

type Resumo = ReturnType<Dinheiro["resumo"]>;
export type DadosDeHoje = ReturnType<Agenda["hoje"]> & { dinheiro: Pick<Resumo, "livre" | "porDia" | "pagamento"> };

export function Hoje() {
  useCor("#1F45D8");
  const { dados, erro, buscar, mudar } = useDados<DadosDeHoje>("/hoje");
  const [falha, setFalha] = useState("");
  if (!dados) return <Espera erro={erro} tentar={buscar} />;
  const { dia, titulo, resumo, eventos, tarefas, dinheiro } = dados;

  async function marcar(id: number, feita: boolean) {
    mudar({ ...dados!, tarefas: tarefas.map((t) => (t.id === id ? { ...t, feita } : t)) });
    try {
      await api("PUT", `/tarefas/${id}`, { feita });
      setFalha("");
    } catch (e) {
      setFalha(explicar(e));
    }
    await buscar();
  }

  return (
    <>
      <header className="topo azul hoje">
        <div className="linha">
          <Elo href="/conversa" className="marca"><Cabra lado={44} /><span>{maiuscula(diaPorExtenso(dia))}</span></Elo>
          <Elo href="/puxoes" className="sino" aria-label="Puxões e avisos">
            <Traco lado={22}><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20h4" /></Traco>
          </Elo>
        </div>
        <h1>{titulo}</h1>
        {resumo && <p>{resumo}</p>}
      </header>
      <Azulejos />
      <main className="corpo">
        <SemRede erro={erro} />
        {faltaInstalar && (
          <p className="dica">Toca em Compartilhar e depois em “Adicionar à Tela de Início”. Aí eu viro aplicativo e consigo te chamar.</p>
        )}
        {eventos.length > 0 && (
          <ol className="agenda" aria-label="Agenda de hoje">
            {eventos.map((e) => (
              <li key={e.id} className={e.passou ? "passou" : e.proximo ? "proximo" : undefined}>
                <time>{e.hora}</time>
                <div><strong>{e.nome}</strong>{e.info && <span>{e.info}</span>}</div>
              </li>
            ))}
          </ol>
        )}
        <section>
          <h2>Pra não deixar morrer</h2>
          {falha && <p className="erro" role="alert">{falha}</p>}
          {tarefas.length === 0 && (
            <p className="vazio">Nada na lista. <Elo href="/conversa">Me conta o que tu não pode esquecer.</Elo></p>
          )}
          <div className="tarefas">
            {tarefas.map((t) => (
              <button key={t.id} role="checkbox" aria-checked={t.feita} onClick={() => void marcar(t.id, !t.feita)}>
                <span className="caixa">{t.feita && <Traco lado={16} grosso={3.500}><path d="M5 12l5 5 9-10" /></Traco>}</span>
                <span className="nome">{t.nome}</span>
                {t.prazo && <span className={t.atrasada ? "prazo atrasada" : "prazo"}>{t.prazo}</span>}
              </button>
            ))}
          </div>
        </section>
        <Elo href="/dinheiro" className="resumo-dinheiro">
          {dinheiro.livre === null ? (
            <span><strong className="convite">Quanto dá pra gastar?</strong>Me conta teu saldo que eu faço a conta.</span>
          ) : (
            <>
              <span>Livre {ate(dinheiro.pagamento, dia)}<strong>{reais(dinheiro.livre)}</strong></span>
              <span>{dinheiro.livre > 0 ? `${reais(dinheiro.porDia!)} por dia` : "Acabou o que tinha"}</span>
            </>
          )}
        </Elo>
      </main>
    </>
  );
}
