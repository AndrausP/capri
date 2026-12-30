import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Elo } from "./caminho.tsx";

const NAV = [
  { href: "/", nome: "Hoje", desenho: <><circle cx="12" cy="12" r="4.500" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M19 5l-1.500 1.500M6.500 17.500L5 19" /></> },
  { href: "/conversa", nome: "Conversa", desenho: <path d="M4 5h16v12H11l-5 4v-4H4z" /> },
  { href: "/dinheiro", nome: "Dinheiro", desenho: <path d="M3 7h18v12H3zM3 7l12-4v4M16 13h2" /> },
  { href: "/puxoes", nome: "Puxões", desenho: <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20h4" /> },
];

export function Navegacao({ caminho }: { caminho: string }) {
  return (
    <nav className="nav" aria-label="Principal">
      {NAV.map(({ href, nome, desenho }) => (
        <Elo key={href} href={href} aria-current={caminho === href ? "page" : undefined}>
          <Traco>{desenho}</Traco>
          {nome}
        </Elo>
      ))}
    </nav>
  );
}

export function Traco({ children, lado = 24, grosso = 2 }: { children: ReactNode; lado?: number; grosso?: number }) {
  return (
    <svg className="traco" width={lado} height={lado} viewBox="0 0 24 24" strokeWidth={grosso} aria-hidden="true">{children}</svg>
  );
}

export function Cabra({ lado }: { lado: number }) {
  return (
    <svg width={lado} height={lado} viewBox="0 0 44 44" aria-hidden="true">
      <rect width="44" height="44" rx="14" fill="#FFD84A" />
      <path d="M19.500 15C19 10 16 6 10 5.500M24.500 15C25 10 28 6 34 5.500" fill="none" stroke="#0E1B3D" strokeWidth="3.600" strokeLinecap="round" />
      <path d="M16 16C11 15 6.500 18 5 23.500C10 24.500 14 23 16.500 20ZM28 16C33 15 37.500 18 39 23.500C34 24.500 30 23 27.500 20Z" fill="#fff" />
      <path d="M19 30L22 40.500L25 30Z" fill="#0E1B3D" />
      <path d="M15.500 15.500Q22 12 28.500 15.500L26.500 30Q25.500 34 22 34Q18.500 34 17.500 30Z" fill="#fff" />
      <circle cx="18.500" cy="22" r="1.700" fill="#0E1B3D" />
      <circle cx="25.500" cy="22" r="1.700" fill="#0E1B3D" />
      <path d="M20.500 30h3" stroke="#0E1B3D" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Azulejos({ quantos = 9 }: { quantos?: number }) {
  return (
    <div className="azulejos" aria-hidden="true">
      {Array.from({ length: quantos }, (_, i) => (
        <svg key={i} viewBox="0 0 40 40">
          <rect width="40" height="40" fill="#F7FAFF" />
          <path d="M20 20Q22 5 4 4Q5 22 20 20ZM20 20Q35 22 36 4Q18 5 20 20ZM20 20Q18 35 36 36Q35 18 20 20ZM20 20Q5 18 4 36Q22 35 20 20Z" fill="#1F45D8" />
          <path d="M20 0l5 6-5 6-5-6zM20 28l5 6-5 6-5-6zM0 20l6-5 6 5-6 5zM28 20l6-5 6 5-6 5z" fill="#8FB1FF" />
          <circle cx="20" cy="20" r="4.500" fill="#FFD84A" />
        </svg>
      ))}
    </div>
  );
}

/** O que aparece enquanto a tela não tem dados: nada no começo, o erro se não vier. */
export function Espera({ erro, tentar }: { erro: string; tentar: () => void }) {
  return (
    <div className="espera" role="status">
      {erro && <><p>{erro}</p><button className="botao" onClick={tentar}>Tentar de novo</button></>}
    </div>
  );
}

/** Aviso de que os dados na tela podem estar velhos. */
export function SemRede({ erro }: { erro: string }) {
  return erro ? <p className="sem-rede" role="status">{erro} Mostrando o que eu já tinha.</p> : null;
}

/** Botão que só faz no segundo toque. */
export function Certeza({ children, pergunta, fazer, rotulo }: { children: ReactNode; pergunta: string; fazer: () => void; rotulo?: string }) {
  const [armado, setArmado] = useState(false);
  useEffect(() => {
    if (!armado) return;
    const relogio = setTimeout(() => setArmado(false), 4000);
    return () => clearTimeout(relogio);
  }, [armado]);
  return (
    <button
      className={armado ? "botao perigo" : "botao suave"}
      aria-label={rotulo && `${armado ? pergunta : children}: ${rotulo}`}
      onClick={() => (armado ? fazer() : setArmado(true))}
    >
      {armado ? pergunta : children}
    </button>
  );
}

/** Cor da barra do sistema e do fundo que aparece ao esticar a página. */
export function useCor(cor: string): void {
  useLayoutEffect(() => {
    document.querySelector('meta[name="theme-color"]')!.setAttribute("content", cor);
    document.documentElement.style.backgroundColor = cor;
  }, [cor]);
}
