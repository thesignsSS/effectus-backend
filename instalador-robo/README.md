# Instalador do robô CAIXA Aqui

Para pôr o robô em um computador novo, **uma vez só**. Depois o robô busca as
versões novas no GitHub sozinho (ver `robo-caixaaqui/README.md`).

1. Um administrador abre o site em Propostas → "Entrar no CAIXA Aqui" →
   "Adicionar computador", dá um nome ao computador e baixa o instalador dele.
2. Quem vai instalar dá dois cliques no arquivo e segue: Avançar → Instalar → Concluir.
   Se o Windows avisar que não reconhece o aplicativo: "Mais informações" →
   "Executar assim mesmo".

O `Instalar-Robo-CAIXA.bat` desta pasta é só o **modelo**: o servidor põe nele um
código que vale uma vez e 24 horas. O instalador troca o código pela chave daquele
computador. O administrador pode cancelar essa chave na mesma janela do site.

Instala em `%USERPROFILE%\effectus`. Se parar no meio, é só abrir de novo.
O que aconteceu fica em `%TEMP%\instalar-robo-caixa.log`.

## Testar sem instalar

Com `ROBO_TESTE_PASTA` e `ROBO_TESTE_SERVIDOR` definidos, o instalador monta tudo
nessa pasta, sem instalar programas, sem atalho e sem ligar o robô. Com o
argumento `teste`, roda sem janela.
