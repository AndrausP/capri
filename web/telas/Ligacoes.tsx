import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Deposito } from "../../servidor/deposito.ts";
import type { Google } from "../../servidor/google.ts";
import type { Pluggy } from "../../servidor/pluggy.ts";
import { api, explicar, pedir, useDados } from "../api.ts";
import { Elo, ir } from "../caminho.tsx";
import { diaCurto, diaLocal, horaLocal } from "../falas.ts";
import { Certeza, Espera, SemRede, Traco, useCor } from "../pecas.tsx";

interface Dados {
  google: ReturnType<Google["situacao"]>;
  banco: ReturnType<Pluggy["situacao"]>;
  copia: ReturnType<Deposito["situacao"]>;
}

const VOLTAS: Record<string, string> = {
  ok: "Fechou, já tô vendo tua agenda.",
  invalido: "Esse pedido venceu. Toca em conectar de novo.",
  recusado: "Tu não deixou, então não conectei nada.",
  "sem-permissao": "Faltou marcar a permissão da agenda na tela do Google. Conecta de novo e deixa ela marcada.",
  falhou: "O Google não respondeu direito. Tenta de novo daqui a pouco.",
};

function quando(momento: number): string {
  const [dia, hoje] = [diaLocal(momento), diaLocal(Date.now() / 1000)];
  return dia === hoje ? `hoje às ${horaLocal(momento)}` : `${diaCurto(dia)} às ${horaLocal(momento)}`;
}

/** Trava os botões enquanto faz e guarda o que deu errado. */
function useAcao() {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  async function fazer(acao: () => Promise<unknown>) {
    setOcupado(true);
    setErro("");
    try {
      await acao();
    } catch (e) {
      setErro(explicar(e));
    }
    setOcupado(false);
  }
  return { ocupado, erro, fazer };
}

export function Ligacoes() {
  useCor("#0E1B3D");
  const { dados, erro, buscar } = useDados<Dados>("/ligacoes");
  const [volta, setVolta] = useState("");
  useEffect(() => {
    const fim = new URLSearchParams(location.search).get("google");
    if (!fim) return;
    setVolta(VOLTAS[fim] ?? "");
    ir("/ligacoes", true);
  }, []);
  if (!dados) return <Espera erro={erro} tentar={buscar} />;

  return (
    <>
      <header className="topo tinta memorias">
        <Elo href="/puxoes" className="sino" aria-label="Voltar para os puxões"><Traco lado={22}><path d="M15 5l-7 7 7 7" /></Traco></Elo>
        <h1>Ligações</h1>
      </header>
      <main className="corpo">
        <SemRede erro={erro} />
        {volta && <p className="dica" role="status">{volta}</p>}
        <AgendaDoGoogle google={dados.google} buscar={buscar} />
        <Banco banco={dados.banco} buscar={buscar} />
        <CopiaAutomatica copia={dados.copia} buscar={buscar} />
        <Copia />
      </main>
    </>
  );
}

function Fora({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
}

function Campo({ rotulo, dica, ...campo }: { rotulo: string; dica?: string; name: string; type?: string; minLength?: number; autoComplete?: string }) {
  return (
    <label className="campo">
      <span>{rotulo}</span>
      <input required autoComplete="off" autoCapitalize="off" spellCheck={false} {...campo} />
      {dica && <small>{dica}</small>}
    </label>
  );
}

/** Lê os campos de um formulário pelo nome, sem espaços sobrando. */
function campos(e: FormEvent<HTMLFormElement>): (nome: string) => string {
  e.preventDefault();
  const dados = new FormData(e.currentTarget);
  return (nome) => {
    const valor = String(dados.get(nome) ?? "");
    // A senha vale como foi escrita: é assim que ela vai ser digitada para abrir a cópia.
    return nome === "senha" || nome === "repete" ? valor : valor.trim();
  };
}

function AgendaDoGoogle({ google, buscar }: { google: Dados["google"]; buscar: () => Promise<void> }) {
  const { ocupado, erro, fazer } = useAcao();
  const [trocando, setTrocando] = useState(false);
  const [copiei, setCopiei] = useState(false);
  const pedirChaves = !google.temChaves || trocando;

  const conectar = () => fazer(async () => {
    location.href = (await api<{ url: string }>("POST", "/ligacoes/google/entrar", {})).url;
  });
  const guardar = (e: FormEvent<HTMLFormElement>) => {
    const campo = campos(e);
    void fazer(async () => {
      location.href = (await api<{ url: string }>("PUT", "/ligacoes/google", { id: campo("id"), segredo: campo("segredo") })).url;
    });
  };
  const desligar = () => fazer(async () => {
    await api("DELETE", "/ligacoes/google");
    setTrocando(false);
    await buscar();
  });

  return (
    <section>
      <h2>Google Agenda</h2>
      {google.ligado && !google.vencido && (
        <p className="situacao boa">
          Ligada.{google.atualizadoEm ? ` Olhei ${quando(google.atualizadoEm)}.` : " Tô lendo pela primeira vez."}
          {google.esperando > 0 && ` ${google.esperando === 1 ? "Uma mudança tua ainda não chegou" : `${google.esperando} mudanças tuas ainda não chegaram`} lá, eu continuo tentando.`}
        </p>
      )}
      {google.vencido && <p className="situacao ruim">O Google cortou meu acesso. Conecta de novo que eu mando o que ficou esperando.</p>}
      {!google.ligado && !pedirChaves && <p className="vazio">As chaves tão guardadas. Falta só tu me deixar entrar.</p>}
      {pedirChaves && (
        <>
          <p className="vazio">Eu leio teus compromissos e só marco o que tu confirmar no cartão. É uma configuração só, no Google:</p>
          <ol className="passos">
            <li><Fora href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">Ativa a API do Google Agenda</Fora> num projeto teu.</li>
            <li>Em <Fora href="https://console.cloud.google.com/auth/audience">Público-alvo</Fora>, escolhe Externo e publica o app. Sem publicar, o acesso cai a cada 7 dias.</li>
            <li>
              Em <Fora href="https://console.cloud.google.com/auth/clients">Clientes</Fora>, cria um do tipo “Aplicativo da Web” com este URI de redirecionamento:
              <span className="copiar">
                <code>{google.volta}</code>
                <button className="botao suave" onClick={() => void navigator.clipboard.writeText(google.volta).then(() => setCopiei(true), () => {})}>{copiei ? "Copiado" : "Copiar"}</button>
              </span>
            </li>
            <li>Cola aqui o que ele te der.</li>
          </ol>
          <form className="chaves" onSubmit={guardar}>
            <Campo rotulo="ID do cliente" name="id" dica="Termina em .apps.googleusercontent.com" />
            <Campo rotulo="Chave secreta do cliente" name="segredo" type="password" />
            <button className="botao" disabled={ocupado}>Guardar e conectar</button>
          </form>
        </>
      )}
      <div className="acoes">
        {google.temChaves && !pedirChaves && (!google.ligado || google.vencido) && <button className="botao" disabled={ocupado} onClick={() => void conectar()}>Conectar</button>}
        {google.temChaves && !google.ligado && <button className="botao suave" disabled={ocupado} onClick={() => setTrocando(!trocando)}>{trocando ? "Deixa como tá" : "Trocar as chaves"}</button>}
        {google.ligado && <Certeza pergunta="Desligar mesmo?" rotulo="Google Agenda" fazer={() => void desligar()}>Desligar</Certeza>}
      </div>
      {erro && <p className="erro" role="alert">{erro}</p>}
    </section>
  );
}

function Banco({ banco, buscar }: { banco: Dados["banco"]; buscar: () => Promise<void> }) {
  const { ocupado, erro, fazer } = useAcao();
  const [trocando, setTrocando] = useState(false);
  const mostrarForm = !banco.ligado || trocando;

  const guardar = (e: FormEvent<HTMLFormElement>) => {
    const campo = campos(e);
    void fazer(async () => {
      await api("PUT", "/ligacoes/banco", { id: campo("id"), segredo: campo("segredo"), conexoes: campo("conexoes").split(/[\s,;]+/).filter(Boolean) });
      setTrocando(false);
      await buscar();
    });
  };
  const ler = () => fazer(async () => {
    try {
      await api("POST", "/ligacoes/banco/ler", {});
    } finally {
      await buscar();
    }
  });
  const desligar = () => fazer(async () => {
    await api("DELETE", "/ligacoes/banco");
    setTrocando(false);
    await buscar();
  });

  return (
    <section>
      <h2>Teu banco</h2>
      {banco.ligado && (
        <>
          <p className={banco.problema ? "situacao ruim" : "situacao boa"}>
            {banco.problema ?? `Ligado.${banco.lidoEm ? ` Li o extrato ${quando(banco.lidoEm)}.` : ""}`}
          </p>
          <ul className="conexoes">
            {banco.conexoes.map((c) => <li key={c.id}><strong>{c.nome}</strong><span className={c.problema ? "erro" : undefined}>{c.problema ?? "em dia"}</span></li>)}
          </ul>
          {banco.venceEm && <p className="vazio">O segredo da Pluggy vale até {diaCurto(diaLocal(banco.venceEm))}. Eu aviso antes de acabar.</p>}
        </>
      )}
      {mostrarForm && (
        <>
          <p className="vazio">Eu só leio saldo e compras. Pagar ou transferir não existe em mim, nem com tua chave na mão.</p>
          <ol className="passos">
            <li>Entra no <Fora href="https://meu.pluggy.ai">Meu Pluggy</Fora> e autoriza teus bancos.</li>
            <li>Abre <strong>Acesso à API</strong>, ativa e escolhe as conexões (<Fora href="https://meu.pluggy.ai/api-guide">o guia deles</Fora>).</li>
            <li>Cola aqui o Client ID, o Client Secret e o itemId de cada banco.</li>
          </ol>
          <form className="chaves" onSubmit={guardar}>
            <Campo rotulo="Client ID" name="id" />
            <Campo rotulo="Client Secret" name="segredo" type="password" />
            <label className="campo">
              <span>itemId dos bancos</span>
              <textarea name="conexoes" rows={3} required autoCapitalize="off" spellCheck={false} />
              <small>Um por linha, até 5.</small>
            </label>
            <button className="botao" disabled={ocupado}>{ocupado ? "Conferindo…" : "Conferir e ligar"}</button>
          </form>
        </>
      )}
      <div className="acoes">
        {banco.ligado && !trocando && <button className="botao suave" disabled={ocupado} onClick={() => void ler()}>{ocupado ? "Lendo…" : "Ler agora"}</button>}
        {banco.ligado && <button className="botao suave" disabled={ocupado} onClick={() => setTrocando(!trocando)}>{trocando ? "Deixa como tá" : "Trocar as chaves"}</button>}
        {banco.ligado && !trocando && <Certeza pergunta="Apagar o extrato?" rotulo="Banco" fazer={() => void desligar()}>Desligar</Certeza>}
      </div>
      {erro && <p className="erro" role="alert">{erro}</p>}
    </section>
  );
}

function CopiaAutomatica({ copia, buscar }: { copia: Dados["copia"]; buscar: () => Promise<void> }) {
  const { ocupado, erro, fazer } = useAcao();
  const [trocando, setTrocando] = useState(false);
  const [diferentes, setDiferentes] = useState(false);

  const guardar = (e: FormEvent<HTMLFormElement>) => {
    const campo = campos(e);
    setDiferentes(campo("senha") !== campo("repete"));
    if (campo("senha") !== campo("repete")) return;
    void fazer(async () => {
      await api("PUT", "/ligacoes/copia", { endereco: campo("endereco"), id: campo("id"), segredo: campo("segredo"), senha: campo("senha") });
      setTrocando(false);
      await buscar();
    });
  };
  const enviar = () => fazer(async () => {
    try {
      await api("POST", "/ligacoes/copia/enviar", {});
    } finally {
      await buscar();
    }
  });
  const desligar = () => fazer(async () => {
    await api("DELETE", "/ligacoes/copia");
    setTrocando(false);
    await buscar();
  });

  return (
    <section>
      <h2>Cópia todo dia</h2>
      {copia.ligado && (
        <p className={copia.problema ? "situacao ruim" : "situacao boa"}>
          {copia.problema ?? "Ligada."}{copia.enviadaEm && ` A última foi ${quando(copia.enviadaEm)}, para ${copia.onde}.`}
        </p>
      )}
      {(!copia.ligado || trocando) && (
        <>
          <p className="vazio">Se o servidor pifar, tu não perde nada: todo dia eu tranco tudo com a tua senha e mando para um depósito teu. Guardo um mês.</p>
          <ol className="passos">
            <li>Cria um balde privado no <Fora href="https://dash.cloudflare.com/?to=/:account/r2/overview">Cloudflare R2</Fora>, no Backblaze B2 ou em outro compatível com S3.</li>
            <li>Cria uma chave que só valha nesse balde: no R2, permissão Object Read &amp; Write; no B2, Write Only.</li>
            <li>Cola aqui e escolhe a senha. Anota ela: sem a senha, a cópia não abre.</li>
          </ol>
          <form className="chaves" onSubmit={guardar}>
            <Campo rotulo="Endereço do balde" name="endereco" dica="Tipo https://conta.r2.cloudflarestorage.com/meu-balde" />
            <Campo rotulo="ID da chave" name="id" />
            <Campo rotulo="Segredo da chave" name="segredo" type="password" />
            <Campo rotulo="Senha da cópia" name="senha" type="password" autoComplete="new-password" minLength={12} dica="Pelo menos 12 caracteres." />
            <Campo rotulo="Repete a senha" name="repete" type="password" autoComplete="new-password" minLength={12} />
            <button className="botao" disabled={ocupado}>{ocupado ? "Mandando a primeira…" : "Testar e ligar"}</button>
          </form>
          {diferentes && <p className="erro" role="alert">As duas senhas não batem.</p>}
        </>
      )}
      <div className="acoes">
        {copia.ligado && !trocando && <button className="botao suave" disabled={ocupado} onClick={() => void enviar()}>{ocupado ? "Mandando…" : "Mandar agora"}</button>}
        {copia.ligado && <button className="botao suave" disabled={ocupado} onClick={() => setTrocando(!trocando)}>{trocando ? "Deixa como tá" : "Trocar o depósito"}</button>}
        {copia.ligado && !trocando && <Certeza pergunta="Parar de mandar?" rotulo="Cópia todo dia" fazer={() => void desligar()}>Desligar</Certeza>}
      </div>
      {erro && <p className="erro" role="alert">{erro}</p>}
    </section>
  );
}

function Copia() {
  const { ocupado, erro, fazer } = useAcao();
  const [recado, setRecado] = useState("");

  const baixar = (e: FormEvent<HTMLFormElement>) => {
    const formulario = e.currentTarget;
    const campo = campos(e);
    setRecado("");
    if (campo("senha") !== campo("repete")) return setRecado("As duas senhas não batem.");
    void fazer(async () => {
      const resposta = await pedir("POST", "/copia", { senha: campo("senha") });
      const nome = /filename="([^"]+)"/.exec(resposta.headers.get("Content-Disposition") ?? "")?.[1] ?? "copia.capri";
      await entregar(new File([await resposta.blob()], nome, { type: "application/octet-stream" }));
      formulario.reset();
      setRecado(`Pronto: ${nome}. Guarda fora do servidor.`);
    });
  };

  return (
    <section>
      <h2>Cópia na mão</h2>
      <p className="vazio">Um arquivo com a conversa, a agenda, o dinheiro e as chaves, trancado com a tua senha. Sem ela ninguém abre, nem eu: anota num lugar seguro.</p>
      <form className="chaves" onSubmit={baixar}>
        <Campo rotulo="Senha da cópia" name="senha" type="password" autoComplete="new-password" minLength={12} dica="Pelo menos 12 caracteres." />
        <Campo rotulo="Repete a senha" name="repete" type="password" autoComplete="new-password" minLength={12} />
        <button className="botao" disabled={ocupado}>{ocupado ? "Trancando…" : "Baixar cópia"}</button>
      </form>
      {recado && <p role="status">{recado}</p>}
      {erro && <p className="erro" role="alert">{erro}</p>}
    </section>
  );
}

/** No celular abre o compartilhar, que deixa escolher a pasta; no computador, baixa. */
async function entregar(arquivo: File): Promise<void> {
  if (!matchMedia("(pointer: fine)").matches && navigator.canShare?.({ files: [arquivo] })) {
    try {
      return await navigator.share({ files: [arquivo] });
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(arquivo);
  link.download = arquivo.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
