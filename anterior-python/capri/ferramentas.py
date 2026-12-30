"""Ferramentas que o modelo pode chamar. Entrada inválida vira ErroFerramenta, que volta ao modelo."""
from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from zoneinfo import ZoneInfo

from .banco import Banco
from .tempo import por_extenso


class ErroFerramenta(Exception):
    pass


def _esquema(**propriedades: dict) -> dict:
    return {
        "type": "object",
        "properties": propriedades,
        "required": list(propriedades),
        "additionalProperties": False,
    }


DEFINICOES = [
    {
        "name": "guardar_memoria",
        "description": (
            "Guarda um fato duradouro sobre o Andraus: preferência, decisão, pessoa, rotina, "
            "prazo ou projeto. Use sem ele pedir quando o fato for útil em conversas futuras. "
            "Escreva uma frase completa, com datas absolutas. Para corrigir uma memória, guarde "
            "a nova e esqueça a antiga. Não guarde senha, token nem número de documento ou cartão."
        ),
        "input_schema": _esquema(texto={"type": "string"}),
    },
    {
        "name": "esquecer_memoria",
        "description": "Apaga uma memória pelo número que aparece na lista de memórias.",
        "input_schema": _esquema(id={"type": "integer"}),
    },
    {
        "name": "buscar",
        "description": (
            "Procura por palavras-chave em todas as memórias e conversas antigas. Use antes de "
            "dizer que não sabe ou não lembra de algo que ele possa ter contado."
        ),
        "input_schema": _esquema(consulta={"type": "string"}),
    },
    {
        "name": "criar_lembrete",
        "description": (
            "Agenda uma mensagem para o Andraus. Calcule a data a partir do horário da última "
            "mensagem dele. Se faltar o dia ou a hora e não der para deduzir, pergunte antes."
        ),
        "input_schema": _esquema(
            texto={"type": "string", "description": "O que lembrar, sem a data."},
            quando={
                "type": "string",
                "description": "Data e hora locais em ISO 8601, por exemplo 2027-01-08T09:00.",
            },
        ),
    },
    {
        "name": "listar_lembretes",
        "description": "Lista os lembretes pendentes, com número, data e texto.",
        "input_schema": _esquema(),
    },
    {
        "name": "cancelar_lembrete",
        "description": "Cancela um lembrete pendente pelo número.",
        "input_schema": _esquema(id={"type": "integer"}),
    },
]


class Ferramentas:
    def __init__(self, banco: Banco, fuso: ZoneInfo, relogio: Callable[[], datetime]):
        self.banco = banco
        self.fuso = fuso
        self.relogio = relogio

    def executar(self, nome: str, entrada: dict) -> str:
        definicao = next((d for d in DEFINICOES if d["name"] == nome), None)
        if definicao is None:
            raise ErroFerramenta(f"Ferramenta desconhecida: {nome}")
        campos = definicao["input_schema"]["properties"]
        if set(entrada) != set(campos):
            raise ErroFerramenta(f"Campos esperados: {', '.join(campos) or 'nenhum'}.")
        for campo, regra in campos.items():
            valor = entrada[campo]
            if regra["type"] == "integer" and type(valor) is not int:
                raise ErroFerramenta(f"{campo} precisa ser um número inteiro.")
            if regra["type"] == "string" and not (isinstance(valor, str) and valor.strip()):
                raise ErroFerramenta(f"{campo} precisa ser um texto não vazio.")
        return getattr(self, nome)(**entrada)

    def _local(self, momento: datetime) -> str:
        return por_extenso(momento.astimezone(self.fuso))

    def guardar_memoria(self, texto: str) -> str:
        return f"Memória {self.banco.guardar_memoria(texto.strip(), self.relogio())} guardada."

    def esquecer_memoria(self, id: int) -> str:
        if not self.banco.esquecer_memoria(id):
            raise ErroFerramenta(f"Não existe memória {id}.")
        return (
            f"Memória {id} apagada. O que foi dito na conversa continua no histórico, "
            "que a busca ainda alcança."
        )

    def buscar(self, consulta: str) -> str:
        achados = self.banco.buscar(consulta)
        if not achados:
            return "Nada encontrado."
        quem = {"user": "Andraus disse", "assistant": "você disse", "": "memória"}
        return "\n".join(
            f"- {self._local(r.quando)}, {quem[r.papel]}"
            f"{f' {r.id}' if tipo == 'memoria' else ''}: {r.texto}"
            for tipo, r in achados
        )

    def criar_lembrete(self, texto: str, quando: str) -> str:
        try:
            momento = datetime.fromisoformat(quando)
        except ValueError:
            raise ErroFerramenta("Data inválida. Use ISO 8601, como 2027-01-08T09:00.") from None
        if momento.tzinfo is None:
            momento = momento.replace(tzinfo=self.fuso)
        agora = self.relogio()
        if momento <= agora:
            raise ErroFerramenta(
                f"{self._local(momento)} já passou. Agora é {self._local(agora)}."
            )
        numero = self.banco.criar_lembrete(texto.strip(), momento)
        return f"Lembrete {numero} marcado para {self._local(momento)}."

    def listar_lembretes(self) -> str:
        pendentes = self.banco.lembretes_pendentes()
        if not pendentes:
            return "Nenhum lembrete pendente."
        return "\n".join(f"- {r.id}: {self._local(r.quando)}, {r.texto}" for r in pendentes)

    def cancelar_lembrete(self, id: int) -> str:
        if not self.banco.encerrar_lembrete(id, "cancelado"):
            raise ErroFerramenta(f"Não existe lembrete pendente {id}.")
        return f"Lembrete {id} cancelado."
