import pytest

from capri.banco import BLOCO
from capri.ferramentas import ErroFerramenta, Ferramentas

from .conftest import FUSO


@pytest.fixture
def ferramentas(banco, relogio):
    return Ferramentas(banco, FUSO, relogio)


def test_busca_ignora_acento_e_caixa_e_aceita_pontuacao(ferramentas, banco, relogio):
    ferramentas.guardar_memoria("O médico do Andraus atende na Paulista.")
    banco.salvar_mensagem("user", "marquei o MEDICO pra terça", relogio())
    achados = ferramentas.buscar('"medico" OR (*')
    assert "memória 1: O médico" in achados and "Andraus disse: marquei" in achados
    assert ferramentas.buscar("?!") == "Nada encontrado."


def test_memoria_esquecida_some_da_lista_e_da_busca(ferramentas, banco):
    ferramentas.guardar_memoria("Gosta de abacaxi.")
    ferramentas.esquecer_memoria(1)
    assert banco.memorias(10) == [] and ferramentas.buscar("abacaxi") == "Nada encontrado."
    with pytest.raises(ErroFerramenta):
        ferramentas.esquecer_memoria(1)


@pytest.mark.parametrize("nome, entrada", [
    ("apagar_tudo", {}),
    ("cancelar_lembrete", {"id": "1"}),
    ("cancelar_lembrete", {}),
    ("guardar_memoria", {"texto": "  "}),
    ("listar_lembretes", {"extra": 1}),
    ("criar_lembrete", {"texto": "x", "quando": "sexta às 9"}),
    ("criar_lembrete", {"texto": "x", "quando": "2027-01-06T14:30"}),
])
def test_entrada_invalida_vira_erro_para_o_modelo(ferramentas, banco, nome, entrada):
    with pytest.raises(ErroFerramenta):
        ferramentas.executar(nome, entrada)
    assert banco.lembretes_pendentes() == []


def test_lembrete_cancelado_nao_e_entregue(ferramentas, banco, relogio):
    ferramentas.criar_lembrete("x", "2027-01-06T15:00")
    ferramentas.cancelar_lembrete(1)
    relogio.avancar(hours=1)
    assert banco.lembretes_pendentes(ate=relogio()) == []


def test_janela_de_conversa_anda_em_blocos(banco, relogio):
    inicios = []
    for numero in range(1, BLOCO * 3 + 1):
        banco.salvar_mensagem("user", str(numero), relogio())
        janela = banco.conversa_recente()
        assert janela[-1].texto == str(numero) and len(janela) < BLOCO * 2
        inicios.append(janela[0].texto)
    assert set(inicios) == {"1", str(BLOCO + 1), str(BLOCO * 2 + 1)}
