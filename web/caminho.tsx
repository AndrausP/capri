import { useSyncExternalStore, type ComponentProps } from "react";

const ouvintes = new Set<() => void>();
const avisar = () => ouvintes.forEach((o) => o());
addEventListener("popstate", avisar);

export function ir(destino: string, trocar = false): void {
  history[trocar ? "replaceState" : "pushState"](null, "", destino);
  avisar();
}

export function useCaminho(): string {
  return useSyncExternalStore((o) => {
    ouvintes.add(o);
    return () => ouvintes.delete(o);
  }, () => location.pathname);
}

/** Link entre telas, sem recarregar a página. */
export function Elo({ href, onClick, ...resto }: ComponentProps<"a"> & { href: string }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        onClick?.(e);
        ir(href);
      }}
      {...resto}
    />
  );
}
