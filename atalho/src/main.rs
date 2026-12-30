#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Barra da Capri no PC: uma janela sem moldura que abre a página `/atalho` do servidor.
//!
//! A página não recebe nenhum comando do Tauri. O único canal dela para cá é o título da janela.

use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, PhysicalPosition, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent, Wry,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt as _, ShortcutState};

type Falha = Box<dyn std::error::Error>;

const JANELA: &str = "barra";
const LARGURA: f64 = 816.0;
const ALTURA: f64 = 640.0;
const LOCAL: &str = "http://tauri.localhost/index.html";
const QUIETA: &str = "--quieta";
/// Atalho como o plugin entende e como aparece no menu. O primeiro é o padrão.
const TECLAS: [(&str, &str); 3] = [
    ("Ctrl+Space", "Ctrl + Espaço"),
    ("Ctrl+Shift+Space", "Ctrl + Shift + Espaço"),
    ("Alt+Space", "Alt + Espaço"),
];

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Ajustes {
    servidor: Option<Url>,
    tecla: usize,
}

struct Estado {
    ajustes: Mutex<Ajustes>,
    arquivo: PathBuf,
    /// A página do servidor já disse o próprio título, então carregou de verdade.
    ouvida: AtomicBool,
    /// A janela está, ou está indo, para a página do próprio programa. O endereço dela só muda depois.
    local: AtomicBool,
}

impl Estado {
    fn ir_para(&self, local: bool) {
        self.ouvida.store(false, Ordering::Relaxed);
        self.local.store(local, Ordering::Relaxed);
    }

    fn servidor(&self) -> Option<Url> {
        self.ajustes.lock().unwrap().servidor.clone()
    }

    fn mudar(&self, mudanca: impl FnOnce(&mut Ajustes)) -> Result<(), Falha> {
        let mut ajustes = self.ajustes.lock().unwrap();
        mudanca(&mut ajustes);
        if let Some(pasta) = self.arquivo.parent() {
            fs::create_dir_all(pasta)?;
        }
        fs::write(&self.arquivo, serde_json::to_vec_pretty(&*ajustes)?)?;
        Ok(())
    }
}

/// Só HTTPS, menos na própria máquina, e só a origem: caminho e parâmetros são descartados.
fn ler_endereco(texto: &str) -> Option<Url> {
    let texto = texto.trim();
    let url = if texto.contains("://") { Url::parse(texto) } else { Url::parse(&format!("https://{texto}")) }.ok()?;
    let da_maquina = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    let aceito = url.scheme() == "https" || (url.scheme() == "http" && da_maquina);
    if !aceito || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Url::parse(&url.origin().ascii_serialization()).ok()
}

fn eh_barra(url: &Url) -> bool {
    !eh_local(url) && url.path() == "/atalho"
}

fn eh_local(url: &Url) -> bool {
    url.host_str() == Some("tauri.localhost")
}

fn abrir_local(janela: &WebviewWindow, motivo: &str) -> Result<(), Falha> {
    let mut url = Url::parse(LOCAL)?;
    url.query_pairs_mut().append_pair("motivo", motivo);
    let estado = janela.state::<Estado>();
    estado.ir_para(true);
    if let Some(servidor) = estado.servidor() {
        url.query_pairs_mut().append_pair("servidor", &servidor.origin().ascii_serialization());
    }
    janela.navigate(url)?;
    Ok(())
}

/// Leva a janela para a barra no servidor ou, sem endereço, para a página que pergunta por ele.
fn carregar(janela: &WebviewWindow) -> Result<(), Falha> {
    let estado = janela.state::<Estado>();
    match estado.servidor() {
        Some(servidor) => {
            estado.ir_para(false);
            Ok(janela.navigate(servidor.join("/atalho")?)?)
        }
        None => abrir_local(janela, "novo"),
    }
}

/// Mostra a barra, tentando de novo o servidor se da última vez ele não respondeu.
fn mostrar(app: &AppHandle) -> Result<(), Falha> {
    let janela = app.get_webview_window(JANELA).ok_or("sem janela")?;
    let estado = janela.state::<Estado>();
    if !janela.is_visible()? && !estado.ouvida.load(Ordering::Relaxed) && estado.servidor().is_some() {
        carregar(&janela)?;
    }
    aparecer(app, &janela)
}

/// Põe a janela na tela em que está o mouse, por cima de tudo.
fn aparecer(app: &AppHandle, janela: &WebviewWindow) -> Result<(), Falha> {
    let mouse = app.cursor_position()?;
    let monitor = match app.monitor_from_point(mouse.x, mouse.y)? {
        Some(monitor) => Some(monitor),
        None => app.primary_monitor()?,
    };
    if let Some(monitor) = monitor {
        let (canto, tamanho, escala) = (monitor.position(), monitor.size(), monitor.scale_factor());
        let sobra = f64::from(tamanho.width) - LARGURA * escala;
        janela.set_position(PhysicalPosition::new(
            f64::from(canto.x) + sobra / 2.0,
            f64::from(canto.y) + f64::from(tamanho.height) * 0.16,
        ))?;
    }
    janela.show()?;
    janela.set_focus()?;
    Ok(())
}

fn alternar(app: &AppHandle) -> Result<(), Falha> {
    match app.get_webview_window(JANELA) {
        Some(janela) if janela.is_visible()? && janela.is_focused()? => Ok(janela.hide()?),
        _ => mostrar(app),
    }
}

/// Sair da janela esconde só a barra: no login o Windows Hello toma o foco, e o endereço se copia de outra janela.
fn perdeu_foco(janela: &WebviewWindow) -> Result<(), Falha> {
    if !janela.state::<Estado>().local.load(Ordering::Relaxed) && eh_barra(&janela.url()?) {
        janela.hide()?;
    }
    Ok(())
}

fn ouvir_titulo(janela: &WebviewWindow, titulo: &str) -> Result<(), Falha> {
    let local = eh_local(&janela.url()?);
    if let Some(endereco) = titulo.strip_prefix("Capri: ligar ").filter(|_| local) {
        return match ler_endereco(endereco) {
            Some(servidor) => {
                janela.state::<Estado>().mudar(|a| a.servidor = Some(servidor))?;
                carregar(janela)
            }
            None => abrir_local(janela, "invalido"),
        };
    }
    match titulo {
        "Capri: fechar" => janela.hide()?,
        "Capri" if !local => janela.state::<Estado>().ouvida.store(true, Ordering::Relaxed),
        _ => {}
    }
    Ok(())
}

fn criar_janela(app: &AppHandle) -> Result<(), Falha> {
    let pagina = match app.state::<Estado>().servidor() {
        Some(servidor) => WebviewUrl::External(servidor.join("/atalho")?),
        None => WebviewUrl::App("index.html".into()),
    };
    let dono = app.clone();
    let janela = WebviewWindowBuilder::new(app, JANELA, pagina)
        .title("Capri")
        .inner_size(LARGURA, ALTURA)
        .visible(false)
        .focused(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .on_navigation(move |url| {
            let servidor = dono.state::<Estado>().servidor();
            eh_local(url) || servidor.is_some_and(|s| s.origin() == url.origin())
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_document_title_changed(|janela, titulo| relatar(ouvir_titulo(&janela, &titulo)))
        .on_page_load(|janela, carga| {
            let estado = janela.state::<Estado>();
            let muda = !estado.ouvida.load(Ordering::Relaxed) && !estado.local.load(Ordering::Relaxed);
            if matches!(carga.event(), PageLoadEvent::Finished) && eh_barra(carga.url()) && muda {
                relatar(abrir_local(&janela, "sem-resposta"));
            }
        })
        .build()?;
    let alvo = janela.clone();
    janela.on_window_event(move |evento| match evento {
        WindowEvent::Focused(false) => relatar(perdeu_foco(&alvo)),
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            relatar(alvo.hide().map_err(Into::into));
        }
        _ => {}
    });
    Ok(())
}

/// Troca o atalho do teclado. Devolve `false` quando outro programa já usa a combinação.
fn registrar(app: &AppHandle, tecla: usize) -> Result<bool, Falha> {
    app.global_shortcut().unregister_all()?;
    Ok(app.global_shortcut().register(TECLAS[tecla].0).is_ok())
}

fn escolher_tecla(app: &AppHandle, tecla: usize) -> Result<(), Falha> {
    let estado = app.state::<Estado>();
    if registrar(app, tecla)? {
        return estado.mudar(|a| a.tecla = tecla);
    }
    let anterior = estado.ajustes.lock().unwrap().tecla;
    registrar(app, anterior)?;
    mostrar_local(app, "tecla-ocupada")
}

fn mostrar_local(app: &AppHandle, motivo: &str) -> Result<(), Falha> {
    let janela = app.get_webview_window(JANELA).ok_or("sem janela")?;
    abrir_local(&janela, motivo)?;
    aparecer(app, &janela)
}

fn criar_bandeja(app: &AppHandle) -> Result<(), Falha> {
    let atual = app.state::<Estado>().ajustes.lock().unwrap().tecla;
    let teclas = TECLAS
        .iter()
        .enumerate()
        .map(|(i, (_, nome))| CheckMenuItem::with_id(app, format!("tecla-{i}"), nome, true, i == atual, None::<&str>))
        .collect::<Result<Vec<CheckMenuItem<Wry>>, _>>()?;
    let submenu = Submenu::with_id(app, "teclas", "Atalho do teclado", true)?;
    for tecla in &teclas {
        submenu.append(tecla)?;
    }
    let ligado = app.autolaunch().is_enabled().unwrap_or(false);
    let iniciar = CheckMenuItem::with_id(app, "iniciar", "Abrir com o Windows", true, ligado, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "abrir", "Abrir", true, None::<&str>)?,
            &submenu,
            &iniciar,
            &MenuItem::with_id(app, "endereco", "Trocar endereço", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "sair", "Sair", true, None::<&str>)?,
        ],
    )?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().ok_or("sem ícone")?.clone())
        .tooltip("Capri")
        .menu(&menu)
        .on_menu_event(move |app, evento| {
            let feito = match evento.id().as_ref() {
                "abrir" => mostrar(app),
                "endereco" => mostrar_local(app, "trocar"),
                "iniciar" => {
                    let quer = iniciar.is_checked().unwrap_or(false);
                    let inicio = app.autolaunch();
                    if quer { inicio.enable() } else { inicio.disable() }.map_err(Into::into)
                }
                "sair" => {
                    app.exit(0);
                    Ok(())
                }
                id => {
                    let escolhida = id.strip_prefix("tecla-").and_then(|i| i.parse().ok());
                    let feito = escolhida.map_or(Ok(()), |tecla| escolher_tecla(app, tecla));
                    let valendo = app.state::<Estado>().ajustes.lock().unwrap().tecla;
                    for (i, tecla) in teclas.iter().enumerate() {
                        let _ = tecla.set_checked(i == valendo);
                    }
                    feito
                }
            };
            relatar(feito);
        })
        .build(app)?;
    Ok(())
}

fn relatar(feito: Result<(), Falha>) {
    if let Err(erro) = feito {
        eprintln!("capri: {erro}");
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| relatar(mostrar(app))))
        .plugin(tauri_plugin_autostart::Builder::new().arg(QUIETA).build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, evento| {
                    if evento.state() == ShortcutState::Pressed {
                        relatar(alternar(app));
                    }
                })
                .build(),
        )
        .setup(|app| {
            let app = app.handle();
            let arquivo = app.path().app_config_dir()?.join("ajustes.json");
            let mut ajustes: Ajustes =
                fs::read(&arquivo).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
            ajustes.servidor = ajustes.servidor.and_then(|s| ler_endereco(s.as_str()));
            ajustes.tecla = ajustes.tecla.min(TECLAS.len() - 1);
            let (tecla, novo) = (ajustes.tecla, ajustes.servidor.is_none());
            app.manage(Estado {
                ajustes: Mutex::new(ajustes),
                arquivo,
                ouvida: AtomicBool::new(false),
                local: AtomicBool::new(novo),
            });

            criar_janela(app)?;
            criar_bandeja(app)?;
            if !registrar(app, tecla)? {
                mostrar_local(app, "tecla-ocupada")?;
            } else if novo || !std::env::args().any(|a| a == QUIETA) {
                mostrar(app)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("a barra da Capri não abriu");
}

#[cfg(test)]
mod testes {
    use super::*;

    fn origem(texto: &str) -> Option<String> {
        ler_endereco(texto).map(|u| u.to_string())
    }

    #[test]
    fn endereco_aceita_https_e_a_propria_maquina() {
        assert_eq!(origem(" capri.exemplo.com "), Some("https://capri.exemplo.com/".into()));
        assert_eq!(origem("https://capri.exemplo.com/hoje?x=1#y"), Some("https://capri.exemplo.com/".into()));
        assert_eq!(origem("http://localhost:8787"), Some("http://localhost:8787/".into()));
    }

    #[test]
    fn endereco_recusa_o_resto() {
        for ruim in [
            "", "http://capri.exemplo.com", "file:///C:/x", "javascript://x", "https://a:b@capri.exemplo.com",
            "http://localhost.exemplo.com",
        ] {
            assert_eq!(origem(ruim), None, "{ruim}");
        }
    }
}
