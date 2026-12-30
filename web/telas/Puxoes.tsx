import { useEffect, useState } from "react";
import type { Nivel, Preferencias, Regra } from "../../core/avisos.ts";
import { api, explicar, useDados } from "../api.ts";
import { Elo } from "../caminho.tsx";
import { Cabra, Espera, SemRede, Traco, useCor } from "../pecas.tsx";
import { desligarPush, estadoPush, ligarPush, type EstadoPush } from "../push.ts";

interface Dados {
  preferencias: Preferencias;
  hoje: number;
  maximo: number;
  chavePush: string;
}

const NIVEIS: Record<Nivel, { nome: string; exemplo: string }> = {
  leve: { nome: "Leve", exemplo: "Oi! O e-mail da faculdade ainda tá na lista. Quer ver isso hoje?" },
  normal: { nome: "Normal", exemplo: "Bora responder o e-mail da faculdade? Já são 4 dias enrolando." },
  semdo: { nome: "Sem dó", exemplo: "Quatro dias, mano. É um e-mail. Abre essa porra e responde agora." },
};
const REGRAS: Record<Regra, string> = {
  parada: "Uma tarefa tá parada faz dias",
  sair: "Tá na hora de sair pra algo",
  limite: "Um gasto passou do combinado",
  sumiu: "Tu sumiu e não contou do dia",
  manha: "O dia tá começando: resumo da manhã",
  noite: "O dia tá acabando: o que tu fez hoje",
};
const HORAS = Array.from({ length: 24 }, (_, h) => h);

export function Puxoes() {
  useCor("#0E1B3D");
  const { dados, erro, buscar, mudar } = useDados<Dados>("/puxoes");
  const [falha, setFalha] = useState("");
  if (!dados) return <Espera erro={erro} tentar={buscar} />;
  const { preferencias, hoje, maximo, chavePush } = dados;
  const { nivel, regras, silencio } = preferencias;

  async function salvar(novo: Partial<Preferencias>) {
    const preferencias = { ...dados!.preferencias, ...novo };
    mudar({ ...dados!, preferencias });
    try {
      await api("PUT", "/puxoes", preferencias);
      setFalha("");
    } catch (e) {
      setFalha(`${explicar(e)} Não salvei.`);
      await buscar();
    }
  }

  return (
    <>
      <header className="topo tinta puxoes">
        <h1>Quanto ela pode pegar no teu pé?</h1>
        <div className="niveis" role="radiogroup" aria-label="Nível de cobrança">
          {(Object.keys(NIVEIS) as Nivel[]).map((n) => (
            <label key={n}>
              <input type="radio" name="nivel" checked={n === nivel} onChange={() => void salvar({ nivel: n })} />
              <span>{NIVEIS[n].nome}</span>
            </label>
          ))}
        </div>
        <div className="exemplo" aria-live="polite">
          <Cabra lado={40} />
          <div><span className="linha"><strong>Capri</strong><small>exemplo</small></span><p>{NIVEIS[nivel].exemplo}</p></div>
        </div>
      </header>
      <main className="corpo">
        <SemRede erro={erro} />
        {falha && <p className="erro" role="alert">{falha}</p>}
        <Notificacoes chave={chavePush} />
        <section>
          <h2>Ela te chama quando</h2>
          <div className="regras">
            {(Object.keys(REGRAS) as Regra[]).map((r) => (
              <button key={r} role="switch" aria-checked={regras[r]} onClick={() => void salvar({ regras: { ...regras, [r]: !regras[r] } })}>
                <span>{REGRAS[r]}</span><i />
              </button>
            ))}
          </div>
        </section>
        <section>
          <h2>Bico fechado</h2>
          <Relogio {...silencio} />
          <p className="silencio">
            Das <Hora rotulo="Início do silêncio" valor={silencio.de} mudar={(de) => void salvar({ silencio: { ...silencio, de } })} />
            {" às "}<Hora rotulo="Fim do silêncio" valor={silencio.ate} mudar={(ate) => void salvar({ silencio: { ...silencio, ate } })} />
            {" "}ela guarda tudo e te conta depois. Só escapa compromisso marcado e lembrete que tu mandar furar o silêncio.
          </p>
          <p className="silencio">
            No máximo {maximo} avisos por dia. Lembrete que tu pediu e compromisso marcado saem mesmo acima disso.{" "}
            Hoje: {hoje === 0 ? "nenhum ainda" : hoje}.
          </p>
        </section>
        <Elo href="/ligacoes" className="ligacao"><span><strong>Ligações</strong>Google Agenda, teu banco e a cópia de tudo.</span><Traco lado={20}><path d="M9 5l7 7-7 7" /></Traco></Elo>
      </main>
    </>
  );
}

function Hora({ rotulo, valor, mudar }: { rotulo: string; valor: number; mudar: (hora: number) => void }) {
  return (
    <select aria-label={rotulo} value={valor} onChange={(e) => mudar(Number(e.target.value))}>
      {HORAS.map((h) => <option key={h} value={h}>{h}h</option>)}
    </select>
  );
}

function Relogio({ de, ate }: { de: number; ate: number }) {
  const cortes = [...new Set([0, Math.min(de, ate), Math.max(de, ate), 24])];
  const calada = (h: number) => (de <= ate ? h >= de && h < ate : h >= de || h < ate);
  return (
    <div className="relogio" aria-hidden="true">
      {cortes.slice(0, -1).map((inicio, i) => {
        const horas = cortes[i + 1]! - inicio;
        return (
          <span key={inicio} className={calada(inicio) ? "calada" : undefined} style={{ flexGrow: horas }}>
            {horas >= 5 && (calada(inicio) ? "quieta" : "pode chamar")}
          </span>
        );
      })}
    </div>
  );
}

const SITUACAO: Record<EstadoPush, string> = {
  instalar: "No iPhone eu só consigo te chamar se estiver na tela de início: Compartilhar, depois “Adicionar à Tela de Início”.",
  sem: "Esse navegador não recebe aviso. Os puxões ficam só na conversa.",
  negado: "Tu bloqueou meus avisos nesse aparelho. Dá pra liberar nos ajustes do sistema, em Notificações.",
  desligado: "Nesse aparelho eu ainda não posso te chamar.",
  ligado: "Nesse aparelho os avisos tão ligados.",
};

function Notificacoes({ chave }: { chave: string }) {
  const [estado, setEstado] = useState<EstadoPush>();
  const [recado, setRecado] = useState("");
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => void estadoPush().then(setEstado), []);
  if (!estado) return null;

  async function fazer(acao: () => Promise<string>) {
    setOcupado(true);
    try {
      setRecado(await acao());
    } catch (e) {
      setRecado(explicar(e));
    }
    setEstado(await estadoPush());
    setOcupado(false);
  }

  return (
    <section className="avisos">
      <p>{SITUACAO[estado]}</p>
      {estado === "desligado" && (
        <button className="botao" disabled={ocupado} onClick={() => void fazer(async () => { await ligarPush(chave); return ""; })}>Deixar ela me chamar</button>
      )}
      {estado === "ligado" && (
        <div className="escolha">
          <button className="botao suave" disabled={ocupado} onClick={() => void fazer(async () => { await api("POST", "/push/testar"); return "Mandei um teste. Se não chegou em uns segundos, olha os ajustes de notificação."; })}>Testar</button>
          <button className="botao suave" disabled={ocupado} onClick={() => void fazer(async () => { await desligarPush(); return ""; })}>Desligar aqui</button>
        </div>
      )}
      {recado && <p role="status">{recado}</p>}
    </section>
  );
}
