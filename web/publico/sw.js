// Guarda só a casca do aplicativo. Resposta da API nunca vai para o cache: é dado pessoal.
const CACHE = "capri-1";
const PAGINA = "/";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add(PAGINA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") e.respondWith(navegar(request));
  else if (url.pathname.startsWith("/assets/")) e.respondWith(arquivo(request));
});

/** Página: rede primeiro, para a versão nova chegar logo; sem rede, a última que abriu. */
async function navegar(request) {
  const cache = await caches.open(CACHE);
  try {
    const resposta = await fetch(request);
    if (resposta.ok) await cache.put(PAGINA, resposta.clone());
    return resposta;
  } catch {
    return (await cache.match(PAGINA)) ?? Response.error();
  }
}

/** Arquivo com nome único por versão: o que está no cache nunca fica velho. */
async function arquivo(request) {
  const cache = await caches.open(CACHE);
  const guardado = await cache.match(request);
  if (guardado) return guardado;
  const resposta = await fetch(request);
  if (resposta.ok) await cache.put(request, resposta.clone());
  return resposta;
}

self.addEventListener("push", (e) => {
  const { id, texto } = e.data.json();
  e.waitUntil(Promise.all([
    self.registration.showNotification("Capri", { body: texto, tag: `aviso-${id}`, icon: "/icone-192.png", data: { id } }),
    self.clients.matchAll({ type: "window" }).then((abas) => abas.forEach((a) => a.postMessage({ tipo: "aviso" }))),
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { id } = e.notification.data;
  const destino = id ? `/conversa?aviso=${id}` : "/puxoes";
  e.waitUntil((async () => {
    const [aba] = await self.clients.matchAll({ type: "window" });
    if (!aba) return self.clients.openWindow(destino);
    aba.postMessage({ tipo: "abrir", destino });
    return aba.focus();
  })());
});
