import { reais, type Dinheiro as Contas } from "../../core/dinheiro.ts";
import { nomeDoMes } from "../../core/tempo.ts";
import { useDados } from "../api.ts";
import { Elo, ir } from "../caminho.tsx";
import { ate, diaCurto, diaLocal, lista } from "../falas.ts";
import { papo } from "../papo.ts";
import { Espera, SemRede, Traco, useCor } from "../pecas.tsx";

type Resumo = ReturnType<Contas["resumo"]>;

function contar(rascunho: string) {
  papo.rascunhar(rascunho);
  ir("/conversa");
}

function falaDaMeta({ alvo, guardado, ate: prazo, porMes }: Resumo["metas"][number], hoje: string): string {
  if (guardado >= alvo) return "Batida. Tá liberado se achar.";
  if (!prazo) return `Faltam ${reais(alvo - guardado)}, sem pressa.`;
  const dia = prazo.slice(0, 4) === hoje.slice(0, 4) ? diaCurto(prazo) : `${diaCurto(prazo)} de ${prazo.slice(0, 4)}`;
  return porMes === null ? `O prazo era ${dia}. Faltam ${reais(alvo - guardado)}.` : `${reais(porMes)} por mês e chega lá até ${dia}.`;
}

export function Dinheiro() {
  useCor("#FFD84A");
  const { dados, erro, buscar } = useDados<Resumo>("/dinheiro");
  if (!dados) return <Espera erro={erro} tentar={buscar} />;
  const { mes, pagamento, livre, porDia, saldoDe, gasto, categorias, contas, metas, banco } = dados;
  const faturas = banco.filter((c) => c.tipo === "cartao" && c.centavos > 0);
  const descontadas = [
    ...contas.filter((c) => c.vence <= pagamento).map((c) => c.nome),
    ...faturas.filter((c) => c.vence === null || c.vence <= pagamento).map((c) => `Fatura ${c.nome}`),
  ];
  const vaiCair = [
    ...contas.map((c) => ({ chave: `c${c.id}`, nome: c.nome, vence: c.vence as string | null, centavos: c.centavos })),
    ...faturas.map((c) => ({ chave: c.id, nome: `Fatura ${c.nome}`, vence: c.vence, centavos: c.centavos })),
  ].sort((a, b) => (a.vence ?? "").localeCompare(b.vence ?? ""));
  const saldos = banco.filter((c) => c.tipo !== "cartao");
  const jaTirei = descontadas.length ? ` Já tirei da conta: ${lista(descontadas)}.` : "";

  return (
    <>
      <header className="topo amarelo dinheiro">
        {livre === null ? (
          <>
            <h1>Quanto dá pra gastar?</h1>
            <p className="valor frase">Não sei ainda.</p>
            <p>Me conta quanto tu tem na conta e o que vai cair. O resto da matemática é comigo.</p>
            <button className="botao" onClick={() => contar("Meu saldo é ")}>Contar pra Capri</button>
          </>
        ) : (
          <>
            <h1>Livre {ate(pagamento, diaLocal(Date.now() / 1000))}</h1>
            <p className="valor">{reais(livre)}</p>
            <p>{livre > 0 ? `Dá ${reais(porDia!)} por dia.${jaTirei} Não vem com história.` : `Já passou do que tinha.${jaTirei} Daqui até lá, só o essencial.`}</p>
          </>
        )}
      </header>
      <main className="corpo">
        <SemRede erro={erro} />
        <section>
          <div className="linha"><h2>Gasto em {nomeDoMes(mes)}</h2><strong>{reais(gasto)}</strong></div>
          {categorias.length === 0 && <p className="vazio">Nenhum gasto contado. Manda um “gastei 32 no mercado” na conversa.</p>}
          <ul className="gastos">
            {categorias.map(({ categoria, gasto, limite }) => {
              const passou = limite !== null && gasto > limite;
              return (
                <li key={categoria} className={passou ? "passou" : undefined}>
                  <span>{categoria}</span>
                  <span>{limite === null ? reais(gasto) : passou ? `${reais(gasto)}, passou ${reais(gasto - limite)}` : `${reais(gasto)} de ${reais(limite)}`}</span>
                  {limite !== null && <div className="barra" aria-hidden="true"><i style={{ width: `${passou ? 100 : (gasto / (limite || 1)) * 100}%` }} /></div>}
                </li>
              );
            })}
          </ul>
        </section>
        <section>
          <h2>Vai cair</h2>
          {vaiCair.length === 0 && <p className="vazio">Nenhuma conta fixa. Fala “aluguel 1200 todo dia 5” que eu desconto sozinha.</p>}
          <ul className="contas">
            {vaiCair.map((c) => <li key={c.chave}>{c.vence ? <time dateTime={c.vence}>{diaCurto(c.vence)}</time> : <span>aberta</span>}<span>{c.nome}</span><strong>{reais(c.centavos)}</strong></li>)}
          </ul>
        </section>
        <section>
          <h2>Metas</h2>
          {metas.length === 0 && <p className="vazio">Nada pra juntar ainda. Fala “quero 3000 pra viagem até julho” e me conta quando guardar.</p>}
          <ul className="gastos">
            {metas.map((m) => (
              <li key={m.id}>
                <span>{m.nome}</span>
                <span>{reais(m.guardado)} de {reais(m.alvo)}</span>
                <div className="barra" aria-hidden="true"><i style={{ width: `${Math.min(1, m.guardado / m.alvo) * 100}%` }} /></div>
                <small>{falaDaMeta(m, diaLocal(Date.now() / 1000))}</small>
              </li>
            ))}
          </ul>
        </section>
        {saldos.length > 0 && (
          <section>
            <h2>No banco</h2>
            <ul className="contas saldos">
              {saldos.map((c) => <li key={c.id}><span>{c.nome}{c.tipo === "poupanca" && <small> guardado, não conto como livre</small>}</span><strong>{reais(c.centavos)}</strong></li>)}
            </ul>
          </section>
        )}
        <p className="cadeado">
          <Traco lado={20}><path d="M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3" /></Traco>
          <span>
            {!saldoDe ? "Por enquanto eu só sei o que tu me conta. "
              : banco.length ? `Saldo lido do banco em ${diaCurto(saldoDe)}. ` : `Conta feita com o saldo que tu me passou em ${diaCurto(saldoDe)}. `}
            Pagar ou transferir, eu não consigo. <Elo href="/ligacoes">{banco.length ? "Ver ligação" : "Ligar meu banco"}</Elo>
          </span>
        </p>
      </main>
    </>
  );
}
