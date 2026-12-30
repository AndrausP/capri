"""Configuração. Variável de ambiente vale mais que o arquivo `config.env`.

O arquivo e o banco ficam em `~/.capri`, fora da pasta do projeto, porque a pasta pode estar
sincronizada com a nuvem e os dois guardam segredo ou conversa pessoal.
"""
from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from zoneinfo import ZoneInfo


class ErroConfig(Exception):
    pass


@dataclass(frozen=True)
class Config:
    telegram_token: str
    telegram_usuario: int
    modelo: str
    dados: Path
    # Sem chave, o SDK procura outra credencial da Anthropic na máquina.
    chave_api: str | None = None
    esforco: str = "low"
    fuso: ZoneInfo = ZoneInfo("America/Sao_Paulo")
    # Teto de chamadas à API por dia: protege a conta de um laço ou de uso fora do normal.
    limite_diario: int = 200


def pasta_padrao() -> Path:
    return Path(os.environ.get("CAPRI_DADOS") or Path.home() / ".capri")


def ler_arquivo(caminho: Path) -> dict[str, str]:
    if not caminho.exists():
        return {}
    valores = {}
    for linha in caminho.read_text(encoding="utf-8").splitlines():
        linha = linha.strip()
        if linha and not linha.startswith("#") and "=" in linha:
            chave, valor = linha.split("=", 1)
            valores[chave.strip()] = valor.strip()
    return valores


def gravar_arquivo(caminho: Path, valores: Mapping[str, str]) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    caminho.touch(mode=0o600)
    caminho.write_text("".join(f"{k}={v}\n" for k, v in valores.items()), encoding="utf-8")


def carregar(pasta: Path | None = None, ambiente: Mapping[str, str] | None = None) -> Config:
    pasta = pasta or pasta_padrao()
    ambiente = os.environ if ambiente is None else ambiente
    valores = {**ler_arquivo(pasta / "config.env"), **{k: v for k, v in ambiente.items() if v}}

    obrigatorias = ("CAPRI_TELEGRAM_TOKEN", "CAPRI_TELEGRAM_USUARIO", "CAPRI_MODELO")
    faltando = [nome for nome in obrigatorias if not valores.get(nome)]
    if faltando:
        raise ErroConfig(f"Falta configurar: {', '.join(faltando)}. Rode `capri configurar`.")
    try:
        return Config(
            telegram_token=valores["CAPRI_TELEGRAM_TOKEN"],
            telegram_usuario=int(valores["CAPRI_TELEGRAM_USUARIO"]),
            modelo=valores["CAPRI_MODELO"],
            dados=pasta,
            chave_api=valores.get("ANTHROPIC_API_KEY"),
            esforco=valores.get("CAPRI_ESFORCO", Config.esforco),
            fuso=ZoneInfo(valores["CAPRI_FUSO"]) if "CAPRI_FUSO" in valores else Config.fuso,
            limite_diario=int(valores.get("CAPRI_LIMITE_DIARIO", Config.limite_diario)),
        )
    except (ValueError, KeyError) as erro:
        raise ErroConfig(f"Configuração inválida: {erro}") from erro
