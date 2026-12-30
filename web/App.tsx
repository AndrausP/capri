import { useEffect } from "react";
import { useCaminho } from "./caminho.tsx";
import { Navegacao } from "./pecas.tsx";
import { conferirPush } from "./push.ts";
import { Atalho } from "./telas/Atalho.tsx";
import { Conversa } from "./telas/Conversa.tsx";
import { Dinheiro } from "./telas/Dinheiro.tsx";
import { Entrar } from "./telas/Entrar.tsx";
import { Hoje } from "./telas/Hoje.tsx";
import { Ligacoes } from "./telas/Ligacoes.tsx";
import { Memorias } from "./telas/Memorias.tsx";
import { Puxoes } from "./telas/Puxoes.tsx";

/** Telas sem lugar na barra de baixo acendem a tela de onde saem. */
const DENTRO_DE: Record<string, string> = { "/memorias": "/conversa", "/ligacoes": "/puxoes" };

export function App() {
  const caminho = useCaminho();
  const dentro = caminho !== "/entrar" && caminho !== "/atalho";
  useEffect(() => {
    if (dentro) conferirPush().catch(() => {}); // Sem rede agora: confere na próxima vez que abrir.
  }, [dentro]);

  if (caminho === "/entrar") return <Entrar />;
  if (caminho === "/atalho") return <Atalho />;
  return (
    <div className="app">
      {caminho === "/conversa" ? <div key="c" className="tela fixa"><Conversa /></div> : (
        <div key={caminho} className="tela">
          {caminho === "/dinheiro" ? <Dinheiro />
            : caminho === "/puxoes" ? <Puxoes />
            : caminho === "/ligacoes" ? <Ligacoes />
            : caminho === "/memorias" ? <Memorias />
            : <Hoje />}
        </div>
      )}
      <Navegacao caminho={DENTRO_DE[caminho] ?? caminho} />
    </div>
  );
}
