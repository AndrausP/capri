import { useState } from "react";
import type { Memoria } from "../../core/conversa.ts";
import { api, explicar, useDados } from "../api.ts";
import { Elo } from "../caminho.tsx";
import { diaCurto, diaLocal } from "../falas.ts";
import { Certeza, Espera, SemRede, Traco, useCor } from "../pecas.tsx";
import { sair } from "../sessao.ts";

interface Dados {
  memorias: Memoria[];
  gasto: number;
  teto: number;
  modelo: string;
}

const dolares = (valor: number) => `US$ ${valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Memorias() {
  useCor("#1F45D8");
  const { dados, erro, buscar, mudar } = useDados<Dados>("/memorias");
  const [falha, setFalha] = useState("");
  if (!dados) return <Espera erro={erro} tentar={buscar} />;
  const { memorias, gasto, teto, modelo } = dados;

  async function esquecer(id: number) {
    try {
      await api("DELETE", `/memorias/${id}`);
      mudar({ ...dados!, memorias: memorias.filter((m) => m.id !== id) });
      setFalha("");
    } catch (e) {
      setFalha(explicar(e));
    }
  }

  return (
    <>
      <header className="topo azul memorias">
        <Elo href="/conversa" className="sino" aria-label="Voltar para a conversa"><Traco lado={22}><path d="M15 5l-7 7 7 7" /></Traco></Elo>
        <h1>O que ela lembra</h1>
      </header>
      <main className="corpo">
        <SemRede erro={erro} />
        {falha && <p className="erro" role="alert">{falha}</p>}
        {memorias.length === 0 && <p className="vazio">Nada guardado ainda. Conforme tu conversa, ela anota o que importa e aparece aqui.</p>}
        <ul className="lembrancas">
          {memorias.map((m) => (
            <li key={m.id}>
              <div><p>{m.texto}</p><small>{diaCurto(diaLocal(m.quando))}{m.origem === "arquivo" && ", de um arquivo"}</small></div>
              <Certeza pergunta="Esquecer mesmo?" rotulo={m.texto} fazer={() => void esquecer(m.id)}>Esquecer</Certeza>
            </li>
          ))}
        </ul>
        <section>
          <div className="linha"><h2>IA neste mês</h2><strong>{dolares(gasto)}</strong></div>
          <div className="barra" aria-hidden="true"><i style={{ width: `${Math.min(100, (gasto / (teto || 1)) * 100)}%` }} /></div>
          <p className="vazio">Teto de {dolares(teto)} no {modelo}. Bateu, ela para de responder até virar o mês; lembretes continuam.</p>
        </section>
        <Certeza pergunta="Sair mesmo?" fazer={() => void sair().catch((e) => setFalha(explicar(e)))}>Sair deste aparelho</Certeza>
      </main>
    </>
  );
}
